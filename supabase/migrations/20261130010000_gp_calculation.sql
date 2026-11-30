-- =====================================================================
-- GP Calculation
--  * peran GP per akun (kode HS/ADV/MRP, pembuat / tim admin, izin lihat HPP)
--  * master item + stok & HPP rata-rata dari item ledger (diunggah berkala, data lama diganti)
--  * GP: header, baris, HPP per baris (tabel terpisah), versi revisi, log
--  * nomor otomatis GP-<KODE>-<TAHUN>-<NNN> per pembuat per tahun
--  * PASSWORD HPP: HPP hanya bisa dibaca setelah akun yang berizin memasukkan password HPP
--    (berlaku beberapa jam, 5x salah = terkunci 15 menit). Hash bcrypt, tidak bisa dibaca siapa pun.
-- Semua perubahan data GP lewat fungsi (RPC) agar aturan status & HPP dijaga di database.
-- =====================================================================

-- ---------- Profil: peran GP ----------
alter table public.profiles
  add column if not exists gp_kode text,
  add column if not exists gp_peran text,
  add column if not exists gp_lihat_hpp boolean not null default false;
alter table public.profiles
  add constraint profiles_gp_kode_chk check (gp_kode is null or gp_kode ~ '^[A-Z]{2,5}$'),
  add constraint profiles_gp_peran_chk check (gp_peran is null or gp_peran in ('pembuat', 'tim_admin'));
create unique index if not exists profiles_gp_kode_key on public.profiles (gp_kode) where gp_kode is not null;

-- ---------- Password HPP (tidak ada grant: hanya fungsi yang bisa membaca) ----------
create table public.gp_hpp_kunci (
  id smallint primary key default 1 check (id = 1),
  hash text not null,
  diubah_oleh uuid references auth.users (id) on delete set null,
  diubah_at timestamptz not null default now()
);
create table public.gp_hpp_sesi (
  user_id uuid primary key references auth.users (id) on delete cascade,
  berlaku_sampai timestamptz,
  gagal smallint not null default 0,
  terkunci_sampai timestamptz
);
alter table public.gp_hpp_kunci enable row level security;
alter table public.gp_hpp_sesi enable row level security;
revoke all on public.gp_hpp_kunci, public.gp_hpp_sesi from anon, authenticated;

-- ---------- Pengaturan (1 baris) ----------
create table public.gp_pengaturan (
  id smallint primary key default 1 check (id = 1),
  batas_laba_bersih numeric not null default 0.10,
  asuransi_persen numeric not null default 0.002,
  asuransi_min numeric not null default 60000,
  packing_per_m3 numeric not null default 1000000,
  packing_min numeric not null default 100000,
  ppn_persen numeric not null default 0.11,
  cost_of_fund numeric not null default 0.015,
  hpp_jam_berlaku smallint not null default 8 check (hpp_jam_berlaku between 1 and 24),
  approver_iam text,
  approver_dgm text default 'RE / RG',
  approver_dir text default 'JY',
  tarif jsonb not null default '[]'::jsonb,
  berat jsonb not null default '[]'::jsonb,
  item_tanggal date,
  ledger_tanggal date,
  diubah_oleh uuid references auth.users (id) on delete set null,
  diubah_at timestamptz not null default now()
);

-- ---------- Nomor otomatis ----------
create table public.gp_counter (
  kode text not null,
  tahun int not null,
  terakhir int not null default 0,
  primary key (kode, tahun)
);
-- lanjut dari nomor terakhir yang tercatat di Selling PO (2026)
insert into public.gp_counter (kode, tahun, terakhir) values ('HS', 2026, 107), ('ADV', 2026, 16), ('MRP', 2026, 18);

-- ---------- Master item & stok/HPP ----------
create table public.gp_item (
  no text primary key,
  search_desc text,
  deskripsi text,
  kategori text,
  merek text,
  satuan text,
  kat_berat smallint,
  stok numeric not null default 0,
  diperbarui_at timestamptz not null default now()
);
create table public.gp_item_hpp (
  item_no text primary key,
  qty_sisa numeric not null,
  nilai_sisa numeric not null,
  -- rata-rata tertimbang; nilai <= Rp 1 dianggap belum ada HPP
  hpp numeric generated always as (
    case when qty_sisa > 0 and nilai_sisa / qty_sisa > 1 then round(nilai_sisa / qty_sisa, 2) end
  ) stored,
  tanggal_data date not null
);
create table public.gp_unggah_log (
  id bigint generated always as identity primary key,
  jenis text not null check (jenis in ('item', 'ledger')),
  tanggal_data date,
  nama_file text,
  jumlah int,
  ringkasan jsonb,
  diunggah_oleh uuid default auth.uid() references auth.users (id) on delete set null,
  diunggah_nama text,
  created_at timestamptz not null default now()
);

-- ---------- GP ----------
create table public.gp_header (
  id bigint generated always as identity primary key,
  no_gp text not null unique,
  revisi int not null default 0,
  status text not null default 'Draft' check (status in
    ('Draft', 'Diajukan', 'Diproses Admin', 'Dicetak', 'Proses TTD', 'Signed', 'Diserahkan Finance', 'Batal')),
  status_at timestamptz not null default now(),
  kode text not null,
  dibuat_oleh uuid references auth.users (id) on delete set null,
  dibuat_nama text,
  customer text,
  project_code text,
  deskripsi text,
  termin text,
  deadline date,
  sales text,
  no_po text,
  bendera text,
  wapu text,
  kurs numeric,
  tujuan text,
  moda text not null default 'laut' check (moda in ('laut', 'udara')),
  berat_volume boolean not null default true,
  asuransi boolean,                       -- null = otomatis (Jabodetabek tanpa asuransi)
  biaya_kirim numeric not null default 0,
  biaya_packing numeric not null default 0,
  biaya_asuransi numeric not null default 0,
  biaya_insentif numeric not null default 0,
  biaya_instalasi numeric not null default 0,
  biaya_lain numeric not null default 0,
  berat_ditagih numeric,
  catatan text,
  tgl_diajukan timestamptz,
  diproses_oleh uuid references auth.users (id) on delete set null,
  diproses_nama text,
  tgl_cetak timestamptz,
  ttd_iam date,
  ttd_dgm date,
  ttd_dir date,
  tgl_signed date,
  tgl_serah_finance date,
  penerima_finance text,
  tgl_revisi date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
create index gp_header_status_idx on public.gp_header (status);

create table public.gp_line (
  id bigint generated always as identity primary key,
  gp_id bigint not null references public.gp_header (id) on delete cascade,
  urut int not null,
  item_no text,
  search_desc text,
  deskripsi text,
  qty numeric not null default 1 check (qty >= 0),
  harga_jual numeric not null default 0 check (harga_jual >= 0),
  kat_berat smallint,
  note text
);
create index gp_line_gp_idx on public.gp_line (gp_id);

-- HPP per baris: tabel terpisah, hanya terbaca dengan HPP terbuka
create table public.gp_line_hpp (
  line_id bigint primary key references public.gp_line (id) on delete cascade,
  gp_id bigint not null references public.gp_header (id) on delete cascade,
  hpp numeric not null check (hpp >= 0),
  manual boolean not null default false
);
create index gp_line_hpp_gp_idx on public.gp_line_hpp (gp_id);

create table public.gp_versi (
  id bigint generated always as identity primary key,
  gp_id bigint not null references public.gp_header (id) on delete cascade,
  revisi int not null,
  data jsonb not null,
  dibuat_oleh uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index gp_versi_gp_idx on public.gp_versi (gp_id);

create table public.gp_log (
  id bigint generated always as identity primary key,
  gp_id bigint not null references public.gp_header (id) on delete cascade,
  aksi text not null,
  status text,
  catatan text,
  oleh uuid default auth.uid() references auth.users (id) on delete set null,
  oleh_nama text,
  created_at timestamptz not null default now()
);
create index gp_log_gp_idx on public.gp_log (gp_id);

create or replace function public.gp_status_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status is distinct from old.status then new.status_at := now(); end if;
  return new;
end; $$;
create trigger gp_header_status_at before update on public.gp_header
for each row execute function public.gp_status_at();

-- ---------- Fungsi akses ----------
-- 'tim_admin' (admin WM Admin atau peran tim_admin), 'pembuat', atau null
create or replace function public.gp_akses()
returns text language sql stable security definer set search_path = '' as $$
  select case when p.role = 'admin' then 'tim_admin' else p.gp_peran end
  from public.profiles p where p.id = (select auth.uid()) and p.status = 'approved';
$$;

-- punya izin melihat HPP (belum tentu sudah memasukkan password HPP)
create or replace function public.gp_boleh_hpp()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.status = 'approved'
      and (p.role = 'admin' or p.gp_peran = 'tim_admin' or (p.gp_peran = 'pembuat' and p.gp_lihat_hpp))
  );
$$;

-- izin + password HPP sudah dimasukkan dan masih berlaku
create or replace function public.gp_hpp_terbuka()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.gp_boleh_hpp() and exists (
    select 1 from public.gp_hpp_sesi s where s.user_id = (select auth.uid()) and s.berlaku_sampai > now()
  );
$$;

-- ---------- RLS ----------
alter table public.gp_pengaturan enable row level security;
alter table public.gp_counter enable row level security;
alter table public.gp_item enable row level security;
alter table public.gp_item_hpp enable row level security;
alter table public.gp_unggah_log enable row level security;
alter table public.gp_header enable row level security;
alter table public.gp_line enable row level security;
alter table public.gp_line_hpp enable row level security;
alter table public.gp_versi enable row level security;
alter table public.gp_log enable row level security;

revoke all on public.gp_pengaturan, public.gp_counter, public.gp_item, public.gp_item_hpp, public.gp_unggah_log,
  public.gp_header, public.gp_line, public.gp_line_hpp, public.gp_versi, public.gp_log from anon, authenticated;

grant select on public.gp_pengaturan, public.gp_item, public.gp_item_hpp, public.gp_unggah_log,
  public.gp_header, public.gp_line, public.gp_line_hpp, public.gp_versi, public.gp_log to authenticated;
grant update (batas_laba_bersih, asuransi_persen, asuransi_min, packing_per_m3, packing_min, ppn_persen, cost_of_fund,
  hpp_jam_berlaku, approver_iam, approver_dgm, approver_dir, tarif, berat, diubah_oleh, diubah_at)
  on public.gp_pengaturan to authenticated;
grant delete on public.gp_header to authenticated;

create policy "gp_pengaturan: anggota GP baca" on public.gp_pengaturan
  for select to authenticated using ((select public.gp_akses()) is not null);
create policy "gp_pengaturan: tim admin ubah" on public.gp_pengaturan
  for update to authenticated using ((select public.gp_akses()) = 'tim_admin') with check ((select public.gp_akses()) = 'tim_admin');
create policy "gp_item: anggota GP baca" on public.gp_item
  for select to authenticated using ((select public.gp_akses()) is not null);
create policy "gp_item_hpp: HPP terbuka" on public.gp_item_hpp
  for select to authenticated using ((select public.gp_hpp_terbuka()));
create policy "gp_unggah_log: tim admin baca" on public.gp_unggah_log
  for select to authenticated using ((select public.gp_akses()) = 'tim_admin');
create policy "gp_header: anggota GP baca" on public.gp_header
  for select to authenticated using ((select public.gp_akses()) is not null);
create policy "gp_header: admin hapus" on public.gp_header
  for delete to authenticated using ((select public.is_admin()));
create policy "gp_line: anggota GP baca" on public.gp_line
  for select to authenticated using ((select public.gp_akses()) is not null);
create policy "gp_line_hpp: HPP terbuka" on public.gp_line_hpp
  for select to authenticated using ((select public.gp_hpp_terbuka()));
create policy "gp_versi: HPP terbuka" on public.gp_versi
  for select to authenticated using ((select public.gp_hpp_terbuka()));
create policy "gp_log: anggota GP baca" on public.gp_log
  for select to authenticated using ((select public.gp_akses()) is not null);

-- ---------- Password HPP ----------
create or replace function public.gp_hpp_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_s public.gp_hpp_sesi;
begin
  select * into v_s from public.gp_hpp_sesi where user_id = (select auth.uid());
  return jsonb_build_object(
    'akses', public.gp_akses(),
    'boleh', public.gp_boleh_hpp(),
    'password_ada', exists (select 1 from public.gp_hpp_kunci),
    'terbuka_sampai', case when public.gp_boleh_hpp() and v_s.berlaku_sampai > now() then v_s.berlaku_sampai end,
    'terkunci_sampai', case when v_s.terkunci_sampai > now() then v_s.terkunci_sampai end
  );
end; $$;

-- Mengembalikan {ok, pesan, berlaku_sampai}. Tidak memakai raise agar hitungan salah tetap tersimpan.
create or replace function public.gp_buka_hpp(p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_hash text;
  v_s public.gp_hpp_sesi;
  v_jam int;
  v_sisa int;
begin
  if not public.gp_boleh_hpp() then
    return jsonb_build_object('ok', false, 'pesan', 'Akun Anda tidak punya izin melihat HPP.');
  end if;
  select hash into v_hash from public.gp_hpp_kunci where id = 1;
  if v_hash is null then
    return jsonb_build_object('ok', false, 'pesan', 'Password HPP belum dibuat. Admin perlu membuatnya dulu di menu 🔒 Password HPP.');
  end if;
  insert into public.gp_hpp_sesi (user_id) values (v_uid) on conflict (user_id) do nothing;
  select * into v_s from public.gp_hpp_sesi where user_id = v_uid for update;
  if v_s.terkunci_sampai > now() then
    return jsonb_build_object('ok', false, 'pesan', format('Terlalu banyak percobaan salah. Coba lagi setelah pukul %s.',
      to_char(v_s.terkunci_sampai at time zone 'Asia/Jakarta', 'HH24:MI')));
  end if;
  if extensions.crypt(coalesce(p_password, ''), v_hash) = v_hash then
    select hpp_jam_berlaku into v_jam from public.gp_pengaturan where id = 1;
    update public.gp_hpp_sesi
      set berlaku_sampai = now() + make_interval(hours => coalesce(v_jam, 8)), gagal = 0, terkunci_sampai = null
      where user_id = v_uid returning * into v_s;
    return jsonb_build_object('ok', true, 'berlaku_sampai', v_s.berlaku_sampai);
  end if;
  v_sisa := 4 - v_s.gagal;
  update public.gp_hpp_sesi
    set gagal = case when v_sisa <= 0 then 0 else gagal + 1 end,
        terkunci_sampai = case when v_sisa <= 0 then now() + interval '15 minutes' end,
        berlaku_sampai = null
    where user_id = v_uid;
  return jsonb_build_object('ok', false, 'pesan', case when v_sisa <= 0
    then 'Password HPP salah 5 kali. Akun ini dikunci 15 menit.'
    else format('Password HPP salah. Sisa %s percobaan sebelum dikunci 15 menit.', v_sisa) end);
end; $$;

create or replace function public.gp_kunci_hpp()
returns void language sql security definer set search_path = '' as $$
  update public.gp_hpp_sesi set berlaku_sampai = null where user_id = (select auth.uid());
$$;

-- Admin membuat / mengganti password HPP. Bila sudah ada, wajib password HPP lama ATAU password login admin.
-- Mengganti password mengunci HPP untuk semua akun (harus memasukkan password baru).
create or replace function public.gp_set_password_hpp(p_lama text, p_baru text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_hash text;
  v_jam int;
begin
  if not public.is_admin() then raise exception 'Hanya admin yang bisa mengatur password HPP.'; end if;
  if coalesce(length(p_baru), 0) < 8 or p_baru !~ '[A-Za-z]' or p_baru !~ '[0-9]' then
    raise exception 'Password HPP minimal 8 karakter dan berisi huruf & angka.';
  end if;
  select hash into v_hash from public.gp_hpp_kunci where id = 1;
  if v_hash is not null and not (
    extensions.crypt(coalesce(p_lama, ''), v_hash) = v_hash
    or exists (select 1 from auth.users u where u.id = v_uid and u.encrypted_password = extensions.crypt(coalesce(p_lama, ''), u.encrypted_password))
  ) then
    raise exception 'Password lama salah. Isi password HPP lama, atau password login akun admin Anda.';
  end if;
  insert into public.gp_hpp_kunci (id, hash, diubah_oleh, diubah_at)
  values (1, extensions.crypt(p_baru, extensions.gen_salt('bf', 10)), v_uid, now())
  on conflict (id) do update set hash = excluded.hash, diubah_oleh = excluded.diubah_oleh, diubah_at = excluded.diubah_at;
  update public.gp_hpp_sesi set berlaku_sampai = null where berlaku_sampai is not null;
  select hpp_jam_berlaku into v_jam from public.gp_pengaturan where id = 1;
  insert into public.gp_hpp_sesi (user_id, berlaku_sampai) values (v_uid, now() + make_interval(hours => coalesce(v_jam, 8)))
  on conflict (user_id) do update set berlaku_sampai = excluded.berlaku_sampai, gagal = 0, terkunci_sampai = null;
  return jsonb_build_object('ok', true);
end; $$;

-- ---------- Admin: peran GP per akun ----------
create or replace function public.gp_set_user(p_id uuid, p_kode text, p_peran text, p_lihat_hpp boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_kode text := nullif(upper(btrim(coalesce(p_kode, ''))), '');
        v_peran text := nullif(btrim(coalesce(p_peran, '')), '');
begin
  if not public.is_admin() then raise exception 'Hanya admin yang bisa mengatur peran GP.'; end if;
  if v_kode is not null and v_kode !~ '^[A-Z]{2,5}$' then raise exception 'Kode GP 2–5 huruf, mis. HS, ADV, MRP.'; end if;
  if v_peran is not null and v_peran not in ('pembuat', 'tim_admin') then raise exception 'Peran GP tidak dikenal.'; end if;
  if exists (select 1 from public.profiles where gp_kode = v_kode and id <> p_id) then
    raise exception 'Kode GP % sudah dipakai akun lain.', v_kode;
  end if;
  update public.profiles
    set gp_kode = v_kode, gp_peran = v_peran, gp_lihat_hpp = coalesce(p_lihat_hpp, false) and v_peran is not null
    where id = p_id;
  if not found then raise exception 'Akun tidak ditemukan.'; end if;
  if not coalesce(p_lihat_hpp, false) or v_peran is null then
    update public.gp_hpp_sesi set berlaku_sampai = null where user_id = p_id;
  end if;
end; $$;

-- ---------- Unggah item list (tim admin) ----------
-- p_rows: [{no, search_desc, deskripsi, kategori, merek, satuan, kat_berat}]
create or replace function public.gp_unggah_item(p_rows jsonb, p_nama_file text, p_tanggal date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_baru int; v_ubah int; v_nama text;
begin
  if public.gp_akses() is distinct from 'tim_admin' then raise exception 'Hanya Tim Admin yang bisa mengunggah data.'; end if;
  with x as (
    select distinct on (btrim(r.no)) btrim(r.no) as no, nullif(btrim(r.search_desc), '') as search_desc, nullif(btrim(r.deskripsi), '') as deskripsi,
      nullif(btrim(r.kategori), '') as kategori, nullif(btrim(r.merek), '') as merek, nullif(btrim(r.satuan), '') as satuan, r.kat_berat
    from jsonb_to_recordset(p_rows) as r(no text, search_desc text, deskripsi text, kategori text, merek text, satuan text, kat_berat smallint)
    where nullif(btrim(r.no), '') is not null
  ), up as (
    insert into public.gp_item as i (no, search_desc, deskripsi, kategori, merek, satuan, kat_berat, diperbarui_at)
    select no, search_desc, deskripsi, kategori, merek, satuan, kat_berat, now() from x
    on conflict (no) do update set search_desc = excluded.search_desc, deskripsi = excluded.deskripsi, kategori = excluded.kategori,
      merek = excluded.merek, satuan = excluded.satuan, kat_berat = coalesce(excluded.kat_berat, i.kat_berat), diperbarui_at = now()
    returning (xmax = 0) as baru
  )
  select count(*) filter (where baru), count(*) filter (where not baru) into v_baru, v_ubah from up;
  select nama into v_nama from public.profiles where id = (select auth.uid());
  update public.gp_pengaturan set item_tanggal = coalesce(p_tanggal, current_date) where id = 1;
  insert into public.gp_unggah_log (jenis, tanggal_data, nama_file, jumlah, ringkasan, diunggah_nama)
  values ('item', p_tanggal, p_nama_file, v_baru + v_ubah, jsonb_build_object('baru', v_baru, 'diperbarui', v_ubah), v_nama);
  return jsonb_build_object('baru', v_baru, 'diperbarui', v_ubah);
end; $$;

-- ---------- Unggah item ledger (tim admin, HPP terbuka) ----------
-- p_rows: [{no, qty, nilai}] (boleh entri mentah, dijumlahkan per item). Data lama DIGANTI seluruhnya.
create or replace function public.gp_unggah_ledger(p_rows jsonb, p_nama_file text, p_tanggal date, p_ringkasan jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_stok int; v_item int; v_nama text;
begin
  if public.gp_akses() is distinct from 'tim_admin' then raise exception 'Hanya Tim Admin yang bisa mengunggah data.'; end if;
  if not public.gp_hpp_terbuka() then raise exception 'Buka HPP dulu (password HPP) sebelum mengunggah item ledger.'; end if;
  if p_tanggal is null then raise exception 'Tanggal data wajib diisi.'; end if;

  drop table if exists pg_temp._gp_ledger;
  create temp table _gp_ledger on commit drop as
    select btrim(r.no) as no, sum(coalesce(r.qty, 0)) as qty, sum(coalesce(r.nilai, 0)) as nilai
    from jsonb_to_recordset(p_rows) as r(no text, qty numeric, nilai numeric)
    where nullif(btrim(r.no), '') is not null
    group by btrim(r.no);
  if not exists (select 1 from pg_temp._gp_ledger) then raise exception 'File tidak berisi data item ledger.'; end if;

  delete from public.gp_item_hpp where true;
  insert into public.gp_item_hpp (item_no, qty_sisa, nilai_sisa, tanggal_data)
    select no, qty, nilai, p_tanggal from pg_temp._gp_ledger where qty > 0;
  get diagnostics v_stok = row_count;
  insert into public.gp_item (no) select no from pg_temp._gp_ledger on conflict (no) do nothing;
  update public.gp_item i set stok = coalesce(l.qty, 0), diperbarui_at = now()
    from (select i2.no, greatest(l2.qty, 0) as qty from public.gp_item i2 left join pg_temp._gp_ledger l2 on l2.no = i2.no) l
    where l.no = i.no and i.stok is distinct from coalesce(l.qty, 0);
  select count(*) into v_item from pg_temp._gp_ledger;
  select nama into v_nama from public.profiles where id = (select auth.uid());
  update public.gp_pengaturan set ledger_tanggal = p_tanggal where id = 1;
  insert into public.gp_unggah_log (jenis, tanggal_data, nama_file, jumlah, ringkasan, diunggah_nama)
  values ('ledger', p_tanggal, p_nama_file, v_item, coalesce(p_ringkasan, '{}'::jsonb) || jsonb_build_object('item_berstok', v_stok), v_nama);
  return jsonb_build_object('item', v_item, 'berstok', v_stok);
end; $$;

-- ---------- Snapshot (untuk versi revisi) ----------
create or replace function public.gp_snapshot(p_id bigint)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'header', to_jsonb(h),
    'lines', coalesce((select jsonb_agg(to_jsonb(l) || jsonb_build_object('hpp', lh.hpp, 'manual', lh.manual) order by l.urut)
      from public.gp_line l left join public.gp_line_hpp lh on lh.line_id = l.id where l.gp_id = h.id), '[]'::jsonb))
  from public.gp_header h where h.id = p_id;
$$;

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
  v_l jsonb;
  v_line bigint;
  v_i int := 0;
begin
  if v_akses is null then raise exception 'Akun Anda belum punya akses GP Calculation. Minta admin mengatur peran GP di Approve Akun.'; end if;
  if public.gp_boleh_hpp() and not v_hpp then raise exception 'HPP masih terkunci. Buka HPP (password HPP) dulu sebelum menyimpan.'; end if;
  select * into v_prof from public.profiles where id = v_uid;

  if v_id is null then
    if v_prof.gp_kode is null then raise exception 'Akun Anda belum punya kode GP (mis. HS). Minta admin mengisinya di Approve Akun.'; end if;
    insert into public.gp_counter as c (kode, tahun, terakhir) values (v_prof.gp_kode, v_tahun, 1)
      on conflict (kode, tahun) do update set terakhir = c.terakhir + 1
      returning terakhir into v_seq;
    insert into public.gp_header (no_gp, kode, dibuat_oleh, dibuat_nama, updated_by)
      values (format('GP-%s-%s-%s', v_prof.gp_kode, v_tahun, lpad(v_seq::text, 3, '0')), v_prof.gp_kode, v_uid, v_prof.nama, v_uid)
      returning * into v_h;
    insert into public.gp_log (gp_id, aksi, status, oleh_nama) values (v_h.id, 'Dibuat', v_h.status, v_prof.nama);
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

-- ---------- Aksi status ----------
-- p_aksi: ajukan | kembalikan | batal | cetak | ttd | serah
-- p_data: {catatan, iam, dgm, dir, tanggal, penerima}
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
    if v_akses <> 'tim_admin' and v_h.dibuat_oleh is distinct from v_uid then raise exception 'Hanya pembuat yang bisa mengajukan GP ini.'; end if;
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
    if v_akses <> 'tim_admin' and (v_h.dibuat_oleh is distinct from v_uid or v_h.status not in ('Draft', 'Diajukan')) then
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
      tgl_signed = case when v_iam is not null and v_dgm is not null and v_dir is not null then greatest(v_iam, v_dgm, v_dir) end,
      status = case when v_iam is not null and v_dgm is not null and v_dir is not null then 'Signed'
                    when coalesce(v_iam, v_dgm, v_dir) is not null then 'Proses TTD' else 'Dicetak' end,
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

-- ---------- Hak eksekusi fungsi ----------
revoke execute on function public.gp_akses(), public.gp_boleh_hpp(), public.gp_hpp_terbuka(), public.gp_hpp_status(),
  public.gp_buka_hpp(text), public.gp_kunci_hpp(), public.gp_set_password_hpp(text, text), public.gp_set_user(uuid, text, text, boolean),
  public.gp_unggah_item(jsonb, text, date), public.gp_unggah_ledger(jsonb, text, date, jsonb), public.gp_snapshot(bigint),
  public.gp_simpan(jsonb), public.gp_aksi(bigint, text, jsonb), public.gp_status_at() from public, anon;
revoke execute on function public.gp_snapshot(bigint) from authenticated;
grant execute on function public.gp_akses(), public.gp_boleh_hpp(), public.gp_hpp_terbuka(), public.gp_hpp_status(),
  public.gp_buka_hpp(text), public.gp_kunci_hpp(), public.gp_set_password_hpp(text, text), public.gp_set_user(uuid, text, text, boolean),
  public.gp_unggah_item(jsonb, text, date), public.gp_unggah_ledger(jsonb, text, date, jsonb),
  public.gp_simpan(jsonb), public.gp_aksi(bigint, text, jsonb) to authenticated;

-- ---------- Data awal pengaturan: tarif ongkir per tujuan & berat produk (dari Form GP Call 24 Nov 2026) ----------
insert into public.gp_pengaturan (id, tarif, berat)
select 1,
  (select jsonb_agg(jsonb_build_object('tujuan', t.tujuan, 'zona', t.zona, 'laut', z.laut, 'waktu', z.waktu, 'udara', z.udara,
     'waktu_udara', z.waktu_udara, 'min', z.min) order by t.urut)
   from (values
     (1, 'Jabodetabek', 'Jawa'), (2, 'Jawa Barat (luar Bodebek)', 'Jawa'), (3, 'Banten (luar Tangerang)', 'Jawa'), (4, 'Jawa Tengah', 'Jawa'),
     (5, 'DI Yogyakarta', 'Jawa'), (6, 'Jawa Timur', 'Jawa'),
     (7, 'Aceh', 'Sumatra'), (8, 'Sumatera Utara', 'Sumatra'), (9, 'Sumatera Barat', 'Sumatra'), (10, 'Riau', 'Sumatra'), (11, 'Kepulauan Riau', 'Sumatra'),
     (12, 'Jambi', 'Sumatra'), (13, 'Sumatera Selatan', 'Sumatra'), (14, 'Bengkulu', 'Sumatra'), (15, 'Lampung', 'Sumatra'), (16, 'Kepulauan Bangka Belitung', 'Sumatra'),
     (17, 'Bali', 'Bali-Nusra'), (18, 'Nusa Tenggara Barat', 'Bali-Nusra'), (19, 'Nusa Tenggara Timur', 'Bali-Nusra'),
     (20, 'Kalimantan Barat', 'Kalimantan'), (21, 'Kalimantan Tengah', 'Kalimantan'), (22, 'Kalimantan Selatan', 'Kalimantan'), (23, 'Kalimantan Timur', 'Kalimantan'),
     (24, 'Kalimantan Utara', 'Kalimantan'),
     (25, 'Sulawesi Utara', 'Sulawesi'), (26, 'Sulawesi Tengah', 'Sulawesi'), (27, 'Sulawesi Selatan', 'Sulawesi'), (28, 'Sulawesi Tenggara', 'Sulawesi'),
     (29, 'Gorontalo', 'Sulawesi'), (30, 'Sulawesi Barat', 'Sulawesi'),
     (31, 'Maluku', 'Maluku'), (32, 'Maluku Utara', 'Maluku'),
     (33, 'Papua', 'Papua'), (34, 'Papua Barat', 'Papua'), (35, 'Papua Barat Daya', 'Papua'), (36, 'Papua Tengah', 'Papua'), (37, 'Papua Pegunungan', 'Papua'),
     (38, 'Papua Selatan', 'Papua')
   ) as t (urut, tujuan, zona)
   join (values
     ('Jawa', 2000, '1–4', 0, '', 50), ('Sumatra', 3750, '5–10', 12500, '1–2', 50), ('Bali-Nusra', 4500, '6–10', 13500, '1–3', 50),
     ('Kalimantan', 4050, '3–9', 46000, '1–2', 30), ('Sulawesi', 4500, '7–14', 25000, '2–3', 50), ('Maluku', 7550, '10–18', 76000, '2–3', 50),
     ('Papua', 10000, '12–20', 22500, '2–4', 30)
   ) as z (zona, laut, waktu, udara, waktu_udara, min) on z.zona = t.zona),
  (select jsonb_agg(jsonb_build_object('nama', b.nama, 'kayu', b.kayu, 'karton', b.karton, 'p', b.p, 'l', b.l, 't', b.t) order by b.urut)
   from (values
     (0, 'IFP 65"', 65, 47.5, 165, 25, 105), (1, 'IFP 75"', 80, 60, 185, 25, 115), (2, 'IFP 86"', 107.5, 81.5, 210, 30, 130),
     (3, 'Video Wall 49" (per unit)', 31, 23.5, 125, 27, 80), (4, 'Video Wall 55" (per unit)', 41.5, 31.5, 140, 30, 90),
     (5, 'LED Indoor kabinet 500×500 mm', 12, 8.5, 55, 55, 15), (6, 'LED Indoor kabinet 500×1000 mm', 19.5, 15, 105, 55, 15),
     (7, 'Kiosk 55" (floor standing)', 105, 82.5, 90, 80, 180),
     (8, 'Proyektor Portable (3.000–7.000 lm)', 14, 9, 60, 45, 35), (9, 'Proyektor Instalasi Standar (5.000–8.000 lm)', 31.5, 22.5, 70, 55, 40),
     (10, 'Proyektor Large Venue (10.000+ lm)', 82.5, 60, 90, 65, 50),
     (11, 'Layar Manual Pull Down 70"–100"', 16, 11, 260, 15, 16), (12, 'Layar Manual Pull Down 120"–150"', 21, 15, 335, 15, 16),
     (13, 'Layar Motorized 100"–120"', 24, 17.5, 335, 15, 18), (14, 'Layar Motorized 150"', 28.5, 20.5, 340, 16, 18),
     (15, 'Layar Tripod 70"–100"', 12.5, 9, 110, 15, 15)
   ) as b (urut, nama, kayu, karton, p, l, t));
