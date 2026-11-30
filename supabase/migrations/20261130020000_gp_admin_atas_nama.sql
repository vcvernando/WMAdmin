-- Tim Admin bisa membuat GP atas nama pembuat (kode HS/ADV/MRP) tanpa kode sendiri
-- ---------- Simpan GP ----------
-- p: {id?, customer, project_code, deskripsi, termin, deadline, sales, no_po, bendera, wapu, kurs, tujuan, moda, berat_volume,
--     asuransi, biaya_*, berat_ditagih, catatan, lines: [{item_no, search_desc, deskripsi, qty, harga_jual, kat_berat, note, hpp, manual}]}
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
    select * into v_owner from public.profiles where gp_kode = v_kode;
    if v_owner.id is null then raise exception 'Kode GP % belum dipakai akun mana pun. Isi kodenya di Approve Akun.', v_kode; end if;
    insert into public.gp_counter as c (kode, tahun, terakhir) values (v_kode, v_tahun, 1)
      on conflict (kode, tahun) do update set terakhir = c.terakhir + 1
      returning terakhir into v_seq;
    insert into public.gp_header (no_gp, kode, dibuat_oleh, dibuat_nama, updated_by)
      values (format('GP-%s-%s-%s', v_kode, v_tahun, lpad(v_seq::text, 3, '0')), v_kode, v_owner.id, v_owner.nama, v_uid)
      returning * into v_h;
    insert into public.gp_log (gp_id, aksi, status, oleh_nama)
      values (v_h.id, case when v_owner.id = v_uid then 'Dibuat' else format('Dibuat oleh %s atas nama %s', v_prof.nama, v_owner.nama) end, v_h.status, v_prof.nama);
  else
    select * into v_h from public.gp_header where id = v_id for update;
    if not found then raise exception 'GP tidak ditemukan.'; end if;
    if v_h.status = 'Batal' then raise exception 'GP ini sudah dibatalkan.'; end if;
    if v_akses <> 'tim_admin' then
      if v_h.dibuat_oleh is distinct from v_uid then raise exception 'Hanya pembuat atau Tim Admin yang bisa mengubah GP ini.'; end if;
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


-- ---------- Daftar kode GP (untuk Tim Admin membuat GP atas nama pembuat) ----------
create or replace function public.gp_daftar_kode()
returns table (kode text, nama text) language sql stable security definer set search_path = '' as $$
  select p.gp_kode, p.nama from public.profiles p
  where p.gp_kode is not null and p.status = 'approved' and public.gp_akses() = 'tim_admin'
  order by p.gp_kode;
$$;
revoke execute on function public.gp_daftar_kode() from public, anon;
grant execute on function public.gp_daftar_kode() to authenticated;

