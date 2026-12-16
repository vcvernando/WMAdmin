-- GP: tanda tangan digital pembuat (kotak IAM).
-- Pembuat menyimpan gambar tanda tangan sekali (gp_ttd_saya, hanya pemilik yang bisa baca/ubah).
-- Saat pembuat mengajukan GP, gambar disalin ke gp_header (snapshot) + waktu & nama.
-- Dikembalikan ke pembuat / revisi setelah cetak => tanda tangan digital dihapus, menempel lagi saat diajukan ulang.
-- GP yang dibuat Tim Admin atas nama PIC disimpan sebagai Draft; PIC menyetujui & mengajukan (TTD menempel).
-- Superadmin: akun dilindungi, boleh "ajukan tanpa TTD digital", buka kunci GP yang sudah di Finance, HPP selalu terbuka.

-- ---------- Superadmin ----------
alter table public.profiles add column if not exists superadmin boolean not null default false;
update public.profiles set superadmin = true where id = '86ad412c-368c-4917-87c8-936f6a7d0a89' and role = 'admin';

create or replace function public.is_superadmin()
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and status = 'approved' and role = 'admin' and superadmin);
$$;
revoke all on function public.is_superadmin() from public, anon;
grant execute on function public.is_superadmin() to authenticated;

-- Lindungi akun superadmin: hanya superadmin yang boleh mengubah/menghapus akun superadmin,
-- mengangkat admin baru, atau memberi/mencabut status superadmin. (auth.uid() null = server/migrasi.)
create or replace function public.profiles_lindungi_super()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if (select auth.uid()) is null or public.is_superadmin() then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    if old.superadmin then raise exception 'Akun superadmin tidak bisa dihapus.' using errcode = '42501'; end if;
    return old;
  end if;
  if old.superadmin and (new.role, new.status, new.superadmin, new.akses, new.gp_peran, new.gp_kode, new.gp_izin)
      is distinct from (old.role, old.status, old.superadmin, old.akses, old.gp_peran, old.gp_kode, old.gp_izin)
      and new.id <> (select auth.uid()) then
    raise exception 'Akun superadmin hanya bisa diubah oleh superadmin.' using errcode = '42501';
  end if;
  if new.superadmin is distinct from old.superadmin then raise exception 'Hanya superadmin yang bisa mengatur status superadmin.' using errcode = '42501'; end if;
  if new.role = 'admin' and old.role is distinct from 'admin' then raise exception 'Hanya superadmin yang bisa mengangkat admin baru.' using errcode = '42501'; end if;
  return new;
end; $$;
drop trigger if exists profiles_lindungi_super on public.profiles;
create trigger profiles_lindungi_super before update or delete on public.profiles
  for each row execute function public.profiles_lindungi_super();

-- HPP selalu terbuka untuk superadmin (tanpa password HPP)
create or replace function public.gp_hpp_terbuka()
returns boolean language sql stable security definer set search_path to '' as $$
  select public.gp_boleh_hpp() and (public.is_superadmin() or exists (
    select 1 from public.gp_hpp_sesi s where s.user_id = (select auth.uid()) and s.berlaku_sampai > now()));
$$;
do $m$
declare d text := pg_get_functiondef('public.gp_hpp_status'::regproc);
begin
  if position('superadmin' in d) > 0 then return; end if;
  if position($$'izin', public.gp_izin_saya(),$$ in d) = 0 then raise exception 'gp_hpp_status: pola tidak ditemukan'; end if;
  d := replace(d, $$'izin', public.gp_izin_saya(),$$, $$'izin', public.gp_izin_saya(), 'superadmin', public.is_superadmin(),$$);
  d := replace(d, $$'terbuka_sampai', case when public.gp_boleh_hpp() and v_s.berlaku_sampai > now() then v_s.berlaku_sampai end,$$,
    $$'terbuka_sampai', case when public.gp_boleh_hpp() and public.is_superadmin() then now() + interval '1 day' when public.gp_boleh_hpp() and v_s.berlaku_sampai > now() then v_s.berlaku_sampai end,$$);
  execute d;
end $m$;

create table if not exists public.gp_ttd_saya (
  user_id uuid primary key references auth.users (id) on delete cascade,
  img text not null,
  updated_at timestamptz not null default now()
);
alter table public.gp_ttd_saya enable row level security;
drop policy if exists gp_ttd_saya_own on public.gp_ttd_saya;
create policy gp_ttd_saya_own on public.gp_ttd_saya for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on public.gp_ttd_saya from anon, authenticated;

alter table public.gp_header
  add column if not exists ttd_iam_img text,
  add column if not exists ttd_iam_at timestamptz,
  add column if not exists ttd_iam_nama text,
  add column if not exists ttd_iam_manual boolean not null default false,
  add column if not exists dibuat_admin text;

create or replace function public.gp_ttd_simpan(p_img text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := (select auth.uid());
begin
  if v_uid is null or public.gp_akses() is null then raise exception 'Akun Anda belum punya akses GP Calculation.'; end if;
  if p_img is null or p_img = '' then
    delete from public.gp_ttd_saya where user_id = v_uid;
    return jsonb_build_object('ok', true, 'hapus', true);
  end if;
  if p_img !~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/=]+$' then raise exception 'Format gambar tanda tangan tidak valid.'; end if;
  if length(p_img) > 400000 then raise exception 'Gambar tanda tangan terlalu besar.'; end if;
  insert into public.gp_ttd_saya (user_id, img, updated_at) values (v_uid, p_img, now())
    on conflict (user_id) do update set img = excluded.img, updated_at = now();
  return jsonb_build_object('ok', true);
end; $$;
revoke all on function public.gp_ttd_simpan(text) from public, anon;
grant execute on function public.gp_ttd_simpan(text) to authenticated;

-- gp_aksi: ajukan menempelkan TTD (wajib untuk peran pembuat), kembalikan menghapusnya
do $m$
declare d text := pg_get_functiondef('public.gp_aksi'::regproc);
  a text := $a$    update public.gp_header set status = 'Diajukan', tgl_diajukan = now(), updated_at = now(), updated_by = v_uid where id = p_id returning * into v_h;$a$;
  a2 text := $a$    if coalesce((p_data ->> 'tanpa_ttd')::boolean, false) then
      if not public.is_superadmin() then raise exception 'Hanya superadmin yang bisa mengajukan GP tanpa tanda tangan digital.'; end if;
      v_manual := true;
    elsif v_h.dibuat_oleh is distinct from v_uid and (select gp_peran from public.profiles where id = v_uid) is distinct from 'pembuat' then
      raise exception 'GP atas nama % harus disetujui & diajukan oleh PIC-nya (tanda tangan digital). Simpan sebagai draft, PIC akan mendapat notifikasi.', v_h.dibuat_nama;
    end if;
    if not v_manual and (select gp_peran from public.profiles where id = v_uid) = 'pembuat' then
      select img into v_img from public.gp_ttd_saya where user_id = v_uid;
      if v_img is null then raise exception 'Simpan tanda tangan digital Anda dulu (tombol "Tanda tangan saya") sebelum mengajukan GP.'; end if;
    end if;
    update public.gp_header set status = 'Diajukan', tgl_diajukan = now(), updated_at = now(), updated_by = v_uid,
      ttd_iam_img = v_img, ttd_iam_manual = v_manual, ttd_iam_at = case when v_img is not null then now() end, ttd_iam_nama = case when v_img is not null then v_nama end
      where id = p_id returning * into v_h;
    if v_img is not null then v_catatan := concat_ws(' · ', 'Ditandatangani digital oleh ' || v_nama, v_catatan); end if;
    if v_manual then v_catatan := concat_ws(' · ', 'Tanpa TTD digital (override superadmin), IAM tanda tangan manual', v_catatan); end if;$a$;
  b text := $b$    update public.gp_header set status = 'Draft', updated_at = now(), updated_by = v_uid where id = p_id returning * into v_h;$b$;
  c text;
  b2 text := $b$    update public.gp_header set status = 'Draft', ttd_iam_img = null, ttd_iam_at = null, ttd_iam_nama = null, ttd_iam_manual = false, updated_at = now(), updated_by = v_uid where id = p_id returning * into v_h;$b$;
begin
  if position('v_img' in d) > 0 then return; end if;
  if position(a in d) = 0 or position(b in d) = 0 then raise exception 'gp_aksi: pola tidak ditemukan'; end if;
  d := replace(replace(d, a, a2), b, b2);
  d := replace(d, '  v_iam date; v_dgm date; v_dir date;', '  v_iam date; v_dgm date; v_dir date;' || chr(10) || '  v_img text; v_manual boolean := false;');
  c := $c$  else
    raise exception 'Aksi tidak dikenal: %', p_aksi;$c$;
  if position(c in d) = 0 then raise exception 'gp_aksi: pola else tidak ditemukan'; end if;
  d := replace(d, c, $c$  elsif p_aksi = 'buka_kunci' then
    if not public.is_superadmin() then raise exception 'Hanya superadmin yang bisa membuka kunci GP yang sudah diserahkan ke Finance.'; end if;
    if v_h.status <> 'Diserahkan Finance' then raise exception 'Hanya GP berstatus Diserahkan Finance yang bisa dibuka kuncinya.'; end if;
    update public.gp_header set status = case when ttd_dgm is not null and ttd_dir is not null then 'Signed'
        when coalesce(ttd_dgm, ttd_dir) is not null then 'Proses TTD' else 'Dicetak' end,
      tgl_serah_finance = null, penerima_finance = null, updated_at = now(), updated_by = v_uid
      where id = p_id returning * into v_h;
    v_aksi := 'Kunci dibuka superadmin (ditarik dari Finance)';
$c$ || c);
  execute d;
end $m$;

-- gp_simpan: revisi setelah cetak menghapus TTD digital juga
do $m$
declare d text := pg_get_functiondef('public.gp_simpan'::regproc);
  a text := 'ttd_iam = case when v_rev then null else ttd_iam end,';
  l text := $l$format('Dibuat oleh %s atas nama %s', v_prof.nama, v_owner.nama) end, v_h.status, v_prof.nama);$l$;
begin
  if position('ttd_iam_img' in d) > 0 then return; end if;
  if position(a in d) = 0 or position(l in d) = 0 then raise exception 'gp_simpan: pola tidak ditemukan'; end if;
  d := replace(d, l, l || chr(10) || '    if v_owner.id <> v_uid then update public.gp_header set dibuat_admin = v_prof.nama where id = v_h.id; end if;');
  d := replace(d, a, a || ' ttd_iam_img = case when v_rev then null else ttd_iam_img end, ttd_iam_at = case when v_rev then null else ttd_iam_at end, ttd_iam_nama = case when v_rev then null else ttd_iam_nama end, ttd_iam_manual = case when v_rev then false else ttd_iam_manual end,');
  execute d;
end $m$;
