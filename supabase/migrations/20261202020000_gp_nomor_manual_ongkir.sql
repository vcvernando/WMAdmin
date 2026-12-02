-- No. GP bisa diisi/diubah saat membuat GP (default = nomor berikutnya). Nomor manual menaikkan counter
-- ke nomor terbesar, jadi GP berikutnya lanjut dari nomor terakhir.
-- Ongkir ditanggung pembeli: biaya kirim tetap dicatat (bisa diubah manual) tapi tidak dihitung sebagai biaya.

alter table public.gp_header
  add column if not exists ongkir_pembeli boolean not null default false,
  add column if not exists ongkir_manual boolean not null default false;

create or replace function public.gp_nomor_berikut(p_kode text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_kode text := upper(btrim(coalesce(p_kode, ''))); v_tahun int := extract(year from (now() at time zone 'Asia/Jakarta'))::int; v_seq int;
begin
  if public.gp_akses() is null then return null; end if;
  if public.gp_akses() <> 'tim_admin' and v_kode is distinct from (select gp_kode from public.profiles where id = (select auth.uid())) then return null; end if;
  if v_kode !~ '^[A-Z]{2,5}$' then return null; end if;
  select coalesce(terakhir, 0) + 1 into v_seq from public.gp_counter where kode = v_kode and tahun = v_tahun;
  v_seq := coalesce(v_seq, 1);
  while exists (select 1 from public.gp_header where no_gp = format('GP-%s-%s-%s', v_kode, v_tahun, lpad(v_seq::text, 3, '0'))) loop v_seq := v_seq + 1; end loop;
  return format('GP-%s-%s-%s', v_kode, v_tahun, lpad(v_seq::text, 3, '0'));
end; $$;
revoke execute on function public.gp_nomor_berikut(text) from public, anon;
grant execute on function public.gp_nomor_berikut(text) to authenticated;

create or replace function public.gp_simpan(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_akses text := public.gp_akses();
  v_hpp boolean := public.gp_hpp_terbuka();
  v_prof public.profiles;
  v_id bigint := nullif(p ->> 'id', '')::bigint;
  v_h public.gp_header;
  v_tahun int := extract(year from (now() at time zone 'Asia/Jakarta'))::int;
  v_seq int;
  v_rev boolean := false;
  v_kode text;
  v_owner public.profiles;
  v_no text := nullif(upper(btrim(coalesce(p ->> 'no_gp', ''))), '');
  v_m text[];
  v_l jsonb;
  v_line bigint;
  v_i int := 0;
begin
  if v_akses is null then raise exception 'Akun Anda belum punya akses GP Calculation. Minta admin mengatur peran GP di Approve Akun.'; end if;
  if public.gp_boleh_hpp() and not v_hpp then raise exception 'HPP masih terkunci. Buka HPP (password HPP) dulu sebelum menyimpan.'; end if;
  select * into v_prof from public.profiles where id = v_uid;

  if v_id is null then
    -- Tim Admin boleh membuat GP atas nama pembuat lain (p.kode); pembuat selalu memakai kodenya sendiri
    v_kode := case when v_akses = 'tim_admin' then coalesce(nullif(upper(btrim(p ->> 'kode')), ''), v_prof.gp_kode) else v_prof.gp_kode end;
    if v_kode is null then raise exception 'Pilih kode GP (atas nama siapa GP ini dibuat).'; end if;
    if v_kode !~ '^[A-Z]{2,5}$' then raise exception 'Kode PIC 2–5 huruf, mis. HS.'; end if;
    select * into v_owner from public.profiles where gp_kode = v_kode and status = 'approved';
    -- PIC belum punya akun: catat di gp_pic (nama dari form atau daftar)
    if v_owner.id is null then
      insert into public.gp_pic (kode, nama) values (v_kode, coalesce(nullif(btrim(p ->> 'pic_nama'), ''), v_kode))
        on conflict (kode) do update set nama = coalesce(nullif(btrim(p ->> 'pic_nama'), ''), public.gp_pic.nama);
      select nama into v_owner.nama from public.gp_pic where kode = v_kode;
    end if;
    if v_no is not null then
      -- nomor diisi manual: format GP-KODE-TAHUN-NNN, kode harus sama dengan PIC, belum dipakai.
      -- Urutan berikutnya lanjut dari nomor terbesar (counter = maks).
      v_m := regexp_match(v_no, '^GP-([A-Z]{2,5})-(\d{4})-(\d{1,4})$');
      if v_m is null then raise exception 'Format No. GP harus GP-KODE-TAHUN-NOMOR, mis. GP-%-%-108.', v_kode, v_tahun; end if;
      if v_m[1] <> v_kode then raise exception 'Kode di No. GP (%) harus sama dengan kode PIC (%).', v_m[1], v_kode; end if;
      v_seq := v_m[3]::int;
      if v_seq < 1 then raise exception 'Nomor urut GP minimal 1.'; end if;
      v_no := format('GP-%s-%s-%s', v_kode, v_m[2], lpad(v_seq::text, 3, '0'));
      if exists (select 1 from public.gp_header where no_gp = v_no) then raise exception 'No. GP % sudah dipakai.', v_no; end if;
      insert into public.gp_counter as c (kode, tahun, terakhir) values (v_kode, v_m[2]::int, v_seq)
        on conflict (kode, tahun) do update set terakhir = greatest(c.terakhir, excluded.terakhir);
    else
      insert into public.gp_counter as c (kode, tahun, terakhir) values (v_kode, v_tahun, 1)
        on conflict (kode, tahun) do update set terakhir = c.terakhir + 1
        returning terakhir into v_seq;
      v_no := format('GP-%s-%s-%s', v_kode, v_tahun, lpad(v_seq::text, 3, '0'));
      -- lewati nomor yang sudah terpakai manual
      while exists (select 1 from public.gp_header where no_gp = v_no) loop
        update public.gp_counter set terakhir = terakhir + 1 where kode = v_kode and tahun = v_tahun returning terakhir into v_seq;
        v_no := format('GP-%s-%s-%s', v_kode, v_tahun, lpad(v_seq::text, 3, '0'));
      end loop;
    end if;
    insert into public.gp_header (no_gp, kode, dibuat_oleh, dibuat_nama, updated_by)
      values (v_no, v_kode, coalesce(v_owner.id, v_uid), v_owner.nama, v_uid)
      returning * into v_h;
    insert into public.gp_log (gp_id, aksi, status, oleh_nama)
      values (v_h.id, case when v_owner.id is not distinct from v_uid then 'Dibuat' else format('Dibuat oleh %s atas nama %s', v_prof.nama, v_owner.nama) end, v_h.status, v_prof.nama);
  else
    select * into v_h from public.gp_header where id = v_id for update;
    if not found then raise exception 'GP tidak ditemukan.'; end if;
    if v_h.status = 'Batal' then raise exception 'GP ini sudah dibatalkan.'; end if;
    if v_akses <> 'tim_admin' then
      if v_h.dibuat_oleh is distinct from v_uid and v_h.kode is distinct from v_prof.gp_kode then raise exception 'Hanya pembuat atau Tim Admin yang bisa mengubah GP ini.'; end if;
      if v_h.status <> 'Draft' then raise exception 'GP sudah diajukan. Perubahan dilakukan oleh Tim Admin.'; end if;
    elsif v_h.status in ('Dicetak', 'Proses TTD', 'Signed', 'Diserahkan Finance') then
      insert into public.gp_versi (gp_id, revisi, data) values (v_h.id, v_h.revisi, public.gp_snapshot(v_h.id));
      v_rev := true;
    end if;
  end if;

  update public.gp_header set
    customer = nullif(btrim(p ->> 'customer'), ''),
    project_code = nullif(btrim(p ->> 'project_code'), ''),
    deskripsi = nullif(btrim(p ->> 'deskripsi'), ''),
    termin = nullif(btrim(p ->> 'termin'), ''),
    deadline = nullif(p ->> 'deadline', '')::date,
    sales = nullif(btrim(p ->> 'sales'), ''),
    no_po = nullif(btrim(p ->> 'no_po'), ''),
    bendera = nullif(btrim(p ->> 'bendera'), ''),
    wapu = nullif(btrim(p ->> 'wapu'), ''),
    kurs = nullif(p ->> 'kurs', '')::numeric,
    tujuan = nullif(btrim(p ->> 'tujuan'), ''),
    moda = coalesce(nullif(p ->> 'moda', ''), 'laut'),
    berat_volume = coalesce((p ->> 'berat_volume')::boolean, true),
    asuransi = (p ->> 'asuransi')::boolean,
    biaya_kirim = greatest(coalesce(nullif(p ->> 'biaya_kirim', '')::numeric, 0), 0),
    ongkir_pembeli = coalesce((p ->> 'ongkir_pembeli')::boolean, false),
    ongkir_manual = coalesce((p ->> 'ongkir_manual')::boolean, false),
    biaya_packing = greatest(coalesce(nullif(p ->> 'biaya_packing', '')::numeric, 0), 0),
    biaya_asuransi = greatest(coalesce(nullif(p ->> 'biaya_asuransi', '')::numeric, 0), 0),
    biaya_insentif = greatest(coalesce(nullif(p ->> 'biaya_insentif', '')::numeric, 0), 0),
    biaya_instalasi = greatest(coalesce(nullif(p ->> 'biaya_instalasi', '')::numeric, 0), 0),
    biaya_lain = greatest(coalesce(nullif(p ->> 'biaya_lain', '')::numeric, 0), 0),
    berat_ditagih = nullif(p ->> 'berat_ditagih', '')::numeric,
    catatan = nullif(btrim(p ->> 'catatan'), ''),
    revisi = revisi + case when v_rev then 1 else 0 end,
    tgl_revisi = case when v_rev then (now() at time zone 'Asia/Jakarta')::date else tgl_revisi end,
    status = case when v_rev then 'Diproses Admin'
                  when v_akses = 'tim_admin' and status = 'Diajukan' then 'Diproses Admin' else status end,
    tgl_cetak = case when v_rev then null else tgl_cetak end,
    ttd_iam = case when v_rev then null else ttd_iam end,
    ttd_dgm = case when v_rev then null else ttd_dgm end,
    ttd_dir = case when v_rev then null else ttd_dir end,
    tgl_signed = case when v_rev then null else tgl_signed end,
    tgl_serah_finance = case when v_rev then null else tgl_serah_finance end,
    penerima_finance = case when v_rev then null else penerima_finance end,
    diproses_oleh = case when v_akses = 'tim_admin' and dibuat_oleh is distinct from v_uid then v_uid else diproses_oleh end,
    diproses_nama = case when v_akses = 'tim_admin' and dibuat_oleh is distinct from v_uid then v_prof.nama else diproses_nama end,
    updated_at = now(),
    updated_by = v_uid
  where id = v_h.id
  returning * into v_h;

  delete from public.gp_line where gp_id = v_h.id;
  for v_l in select * from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) loop
    v_i := v_i + 1;
    insert into public.gp_line (gp_id, urut, item_no, search_desc, deskripsi, qty, harga_jual, kat_berat, note)
    values (v_h.id, v_i, nullif(btrim(v_l ->> 'item_no'), ''), nullif(btrim(v_l ->> 'search_desc'), ''), nullif(btrim(v_l ->> 'deskripsi'), ''),
      greatest(coalesce(nullif(v_l ->> 'qty', '')::numeric, 0), 0), greatest(coalesce(nullif(v_l ->> 'harga_jual', '')::numeric, 0), 0),
      nullif(v_l ->> 'kat_berat', '')::smallint, nullif(btrim(v_l ->> 'note'), ''))
    returning id into v_line;
    if v_hpp and nullif(v_l ->> 'hpp', '') is not null then
      insert into public.gp_line_hpp (line_id, gp_id, hpp, manual)
      values (v_line, v_h.id, greatest((v_l ->> 'hpp')::numeric, 0), coalesce((v_l ->> 'manual')::boolean, false));
    end if;
  end loop;

  insert into public.gp_log (gp_id, aksi, status, oleh_nama)
  values (v_h.id, case when v_rev then format('Revisi R%s (versi lama disimpan, perlu cetak & TTD ulang)', v_h.revisi) else 'Disimpan' end, v_h.status, v_prof.nama);
  return jsonb_build_object('id', v_h.id, 'no_gp', v_h.no_gp, 'revisi', v_h.revisi, 'status', v_h.status);
end; $$;

-- Tanda tangan cukup DGM/GM + Director (kolom IAM dihapus dari form)
create or replace function public.gp_aksi(p_id bigint, p_aksi text, p_data jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_akses text := public.gp_akses();
  v_nama text;
  v_h public.gp_header;
  v_catatan text := nullif(btrim(coalesce(p_data ->> 'catatan', '')), '');
  v_aksi text;
  v_iam date; v_dgm date; v_dir date;
begin
  if v_akses is null then raise exception 'Akun Anda belum punya akses GP Calculation.'; end if;
  select nama into v_nama from public.profiles where id = v_uid;
  select * into v_h from public.gp_header where id = p_id for update;
  if not found then raise exception 'GP tidak ditemukan.'; end if;

  if p_aksi = 'ajukan' then
    if v_h.status <> 'Draft' then raise exception 'Hanya GP berstatus Draft yang bisa diajukan.'; end if;
    if v_akses <> 'tim_admin' and v_h.dibuat_oleh is distinct from v_uid and v_h.kode is distinct from (select gp_kode from public.profiles where id = v_uid) then raise exception 'Hanya pembuat yang bisa mengajukan GP ini.'; end if;
    if not exists (select 1 from public.gp_line where gp_id = p_id) then raise exception 'Tambahkan minimal 1 barang sebelum mengajukan.'; end if;
    update public.gp_header set status = 'Diajukan', tgl_diajukan = now(), updated_at = now(), updated_by = v_uid where id = p_id returning * into v_h;
    v_aksi := 'Diajukan ke Tim Admin';
  elsif p_aksi = 'kembalikan' then
    if v_akses <> 'tim_admin' then raise exception 'Hanya Tim Admin yang bisa mengembalikan GP.'; end if;
    if v_h.status not in ('Diajukan', 'Diproses Admin') then raise exception 'GP yang sudah dicetak tidak bisa dikembalikan; edit saja untuk membuat revisi.'; end if;
    update public.gp_header set status = 'Draft', updated_at = now(), updated_by = v_uid where id = p_id returning * into v_h;
    v_aksi := 'Dikembalikan ke pembuat';
  elsif p_aksi = 'batal' then
    if v_h.status in ('Batal', 'Diserahkan Finance') then raise exception 'GP ini tidak bisa dibatalkan.'; end if;
    if v_akses <> 'tim_admin' and ((v_h.dibuat_oleh is distinct from v_uid and v_h.kode is distinct from (select gp_kode from public.profiles where id = v_uid)) or v_h.status not in ('Draft', 'Diajukan')) then
      raise exception 'Pembuat hanya bisa membatalkan GP yang masih Draft atau Diajukan.';
    end if;
    update public.gp_header set status = 'Batal', updated_at = now(), updated_by = v_uid where id = p_id returning * into v_h;
    v_aksi := 'Dibatalkan';
  elsif p_aksi = 'cetak' then
    if v_akses <> 'tim_admin' then raise exception 'Hanya Tim Admin yang bisa mencetak GP.'; end if;
    if not public.gp_hpp_terbuka() then raise exception 'Buka HPP dulu (password HPP) sebelum mencetak.'; end if;
    if v_h.status in ('Draft', 'Batal') then raise exception 'GP berstatus % tidak bisa dicetak.', v_h.status; end if;
    update public.gp_header set tgl_cetak = now(),
      status = case when status in ('Diajukan', 'Diproses Admin') then 'Dicetak' else status end,
      updated_at = now(), updated_by = v_uid
      where id = p_id returning * into v_h;
    v_aksi := format('Dicetak (R%s)', v_h.revisi);
  elsif p_aksi = 'ttd' then
    if v_akses <> 'tim_admin' then raise exception 'Hanya Tim Admin yang mencatat tanda tangan.'; end if;
    if v_h.status not in ('Dicetak', 'Proses TTD', 'Signed') then raise exception 'Cetak GP dulu sebelum mencatat tanda tangan.'; end if;
    v_iam := nullif(p_data ->> 'iam', '')::date; v_dgm := nullif(p_data ->> 'dgm', '')::date; v_dir := nullif(p_data ->> 'dir', '')::date;
    update public.gp_header set ttd_iam = v_iam, ttd_dgm = v_dgm, ttd_dir = v_dir,
      tgl_signed = case when v_dgm is not null and v_dir is not null then greatest(v_dgm, v_dir) end,
      status = case when v_dgm is not null and v_dir is not null then 'Signed'
                    when coalesce(v_dgm, v_dir) is not null then 'Proses TTD' else 'Dicetak' end,
      updated_at = now(), updated_by = v_uid
      where id = p_id returning * into v_h;
    v_aksi := 'Tanda tangan dicatat';
  elsif p_aksi = 'serah' then
    if v_akses <> 'tim_admin' then raise exception 'Hanya Tim Admin yang mencatat serah ke Finance.'; end if;
    if v_h.status <> 'Signed' then raise exception 'GP harus Signed (tanda tangan lengkap) sebelum diserahkan ke Finance.'; end if;
    if nullif(btrim(coalesce(p_data ->> 'penerima', '')), '') is null then raise exception 'Isi nama penerima di Finance.'; end if;
    update public.gp_header set status = 'Diserahkan Finance',
      tgl_serah_finance = coalesce(nullif(p_data ->> 'tanggal', '')::date, (now() at time zone 'Asia/Jakarta')::date),
      penerima_finance = btrim(p_data ->> 'penerima'), updated_at = now(), updated_by = v_uid
      where id = p_id returning * into v_h;
    v_aksi := format('Diserahkan ke Finance (%s)', v_h.penerima_finance);
  else
    raise exception 'Aksi tidak dikenal: %', p_aksi;
  end if;

  insert into public.gp_log (gp_id, aksi, status, catatan, oleh_nama) values (p_id, v_aksi, v_h.status, v_catatan, v_nama);
  return jsonb_build_object('id', v_h.id, 'status', v_h.status);
end; $$;

