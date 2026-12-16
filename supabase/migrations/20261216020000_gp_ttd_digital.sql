-- GP: tanda tangan digital pembuat (kotak IAM).
-- Pembuat menyimpan gambar tanda tangan sekali (gp_ttd_saya, hanya pemilik yang bisa baca/ubah).
-- Saat pembuat mengajukan GP, gambar disalin ke gp_header (snapshot) + waktu & nama.
-- Dikembalikan ke pembuat / revisi setelah cetak => tanda tangan digital dihapus, menempel lagi saat diajukan ulang.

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
  add column if not exists ttd_iam_nama text;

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
  a2 text := $a$    if (select gp_peran from public.profiles where id = v_uid) = 'pembuat' then
      select img into v_img from public.gp_ttd_saya where user_id = v_uid;
      if v_img is null then raise exception 'Simpan tanda tangan digital Anda dulu (tombol "Tanda tangan saya") sebelum mengajukan GP.'; end if;
    end if;
    update public.gp_header set status = 'Diajukan', tgl_diajukan = now(), updated_at = now(), updated_by = v_uid,
      ttd_iam_img = v_img, ttd_iam_at = case when v_img is not null then now() end, ttd_iam_nama = case when v_img is not null then v_nama end
      where id = p_id returning * into v_h;
    if v_img is not null then v_catatan := concat_ws(' · ', 'Ditandatangani digital oleh ' || v_nama, v_catatan); end if;$a$;
  b text := $b$    update public.gp_header set status = 'Draft', updated_at = now(), updated_by = v_uid where id = p_id returning * into v_h;$b$;
  b2 text := $b$    update public.gp_header set status = 'Draft', ttd_iam_img = null, ttd_iam_at = null, ttd_iam_nama = null, updated_at = now(), updated_by = v_uid where id = p_id returning * into v_h;$b$;
begin
  if position('v_img' in d) > 0 then return; end if;
  if position(a in d) = 0 or position(b in d) = 0 then raise exception 'gp_aksi: pola tidak ditemukan'; end if;
  d := replace(replace(d, a, a2), b, b2);
  d := replace(d, '  v_iam date; v_dgm date; v_dir date;', '  v_iam date; v_dgm date; v_dir date;' || chr(10) || '  v_img text;');
  execute d;
end $m$;

-- gp_simpan: revisi setelah cetak menghapus TTD digital juga
do $m$
declare d text := pg_get_functiondef('public.gp_simpan'::regproc);
  a text := 'ttd_iam = case when v_rev then null else ttd_iam end,';
begin
  if position('ttd_iam_img' in d) > 0 then return; end if;
  if position(a in d) = 0 then raise exception 'gp_simpan: pola tidak ditemukan'; end if;
  d := replace(d, a, a || ' ttd_iam_img = case when v_rev then null else ttd_iam_img end, ttd_iam_at = case when v_rev then null else ttd_iam_at end, ttd_iam_nama = case when v_rev then null else ttd_iam_nama end,');
  execute d;
end $m$;
