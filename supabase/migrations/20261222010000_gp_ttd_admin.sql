-- Tanda tangan digital IAM: admin bisa melihat siapa yang sudah menyimpan & membantu menyimpankan
-- (mis. dari foto tanda tangan di kertas). Tercatat siapa yang menyimpankan; pemilik bisa mengganti sendiri kapan saja.
alter table public.gp_ttd_saya add column if not exists diset_oleh text;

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
  insert into public.gp_ttd_saya (user_id, img, updated_at, diset_oleh) values (v_uid, p_img, now(), null)
    on conflict (user_id) do update set img = excluded.img, updated_at = now(), diset_oleh = null;
  return jsonb_build_object('ok', true);
end; $$;

-- Admin menyimpankan / menghapus tanda tangan akun pembuat GP
create or replace function public.gp_ttd_admin(p_user uuid, p_img text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_nama text;
begin
  if not public.is_admin() then raise exception 'Hanya admin.'; end if;
  if not exists (select 1 from public.profiles where id = p_user and gp_peran is not null) then
    raise exception 'Akun ini belum punya akses GP Calculation.';
  end if;
  if p_img is null or p_img = '' then
    delete from public.gp_ttd_saya where user_id = p_user;
    return jsonb_build_object('ok', true, 'hapus', true);
  end if;
  if p_img !~ '^data:image/(png|jpeg);base64,[A-Za-z0-9+/=]+$' then raise exception 'Format gambar tanda tangan tidak valid.'; end if;
  if length(p_img) > 400000 then raise exception 'Gambar tanda tangan terlalu besar.'; end if;
  select coalesce(nullif(nama, ''), 'Admin') into v_nama from public.profiles where id = (select auth.uid());
  insert into public.gp_ttd_saya (user_id, img, updated_at, diset_oleh) values (p_user, p_img, now(), v_nama)
    on conflict (user_id) do update set img = excluded.img, updated_at = now(), diset_oleh = excluded.diset_oleh;
  return jsonb_build_object('ok', true);
end; $$;
revoke all on function public.gp_ttd_admin(uuid, text) from public, anon;
grant execute on function public.gp_ttd_admin(uuid, text) to authenticated;

-- Status tanda tangan semua akun (admin): gambar ikut dikirim agar admin bisa memeriksa hasilnya
create or replace function public.gp_ttd_status()
returns table (user_id uuid, img text, updated_at timestamptz, diset_oleh text)
language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'Hanya admin.'; end if;
  return query select t.user_id, t.img, t.updated_at, t.diset_oleh from public.gp_ttd_saya t;
end; $$;
revoke all on function public.gp_ttd_status() from public, anon;
grant execute on function public.gp_ttd_status() to authenticated;
