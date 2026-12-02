-- Pembuat (HS · ADV / MRP) hanya bisa membaca GP dengan kode sales-nya sendiri.
-- Tim Admin & admin tetap membaca semua GP.

create or replace function public.gp_boleh_baca(p_kode text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case public.gp_akses()
    when 'tim_admin' then true
    when 'pembuat' then p_kode is not null and p_kode = (select gp_kode from public.profiles where id = (select auth.uid()))
    else false end;
$$;
revoke execute on function public.gp_boleh_baca(text) from public, anon;
grant execute on function public.gp_boleh_baca(text) to authenticated;

drop policy if exists "gp_header: anggota GP baca" on public.gp_header;
create policy "gp_header: baca sesuai kode" on public.gp_header
  for select to authenticated using (public.gp_boleh_baca(kode));

drop policy if exists "gp_line: anggota GP baca" on public.gp_line;
create policy "gp_line: baca sesuai kode" on public.gp_line
  for select to authenticated using (exists (select 1 from public.gp_header h where h.id = gp_id and public.gp_boleh_baca(h.kode)));

drop policy if exists "gp_line_hpp: HPP terbuka" on public.gp_line_hpp;
create policy "gp_line_hpp: HPP terbuka & sesuai kode" on public.gp_line_hpp
  for select to authenticated using ((select public.gp_hpp_terbuka())
    and exists (select 1 from public.gp_header h where h.id = gp_id and public.gp_boleh_baca(h.kode)));

drop policy if exists "gp_versi: HPP terbuka" on public.gp_versi;
create policy "gp_versi: HPP terbuka & sesuai kode" on public.gp_versi
  for select to authenticated using ((select public.gp_hpp_terbuka())
    and exists (select 1 from public.gp_header h where h.id = gp_id and public.gp_boleh_baca(h.kode)));

drop policy if exists "gp_log: anggota GP baca" on public.gp_log;
create policy "gp_log: baca sesuai kode" on public.gp_log
  for select to authenticated using (exists (select 1 from public.gp_header h where h.id = gp_id and public.gp_boleh_baca(h.kode)));
