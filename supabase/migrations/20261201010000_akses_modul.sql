-- Hak akses per akun per modul (diatur admin di panel 👥 Kelola Akun).
--   profiles.akses = {"selling": "edit" | "lihat", "pay": ..., "retur": ...}
--   modul yang tidak tercantum = tidak ada akses. Admin selalu punya semua akses.
--   GP Calculation tetap memakai gp_peran / gp_lihat_hpp (lihat 20261130010000_gp_calculation.sql).
-- Kompatibel ke belakang: akun yang sudah disetujui sebelum migrasi ini mendapat "edit" di semua modul,
-- jadi tidak ada yang kehilangan akses saat migrasi diterapkan. Akun baru mulai tanpa akses sampai admin mengaturnya.

alter table public.profiles
  add column if not exists akses jsonb not null default '{}'::jsonb;

alter table public.profiles
  drop constraint if exists profiles_akses_chk;
alter table public.profiles
  add constraint profiles_akses_chk check (jsonb_typeof(akses) = 'object');

update public.profiles
set akses = '{"selling": "edit", "pay": "edit", "retur": "edit"}'::jsonb
where status = 'approved' and akses = '{}'::jsonb;

-- true bila akun login boleh membaca (p_edit = false) / mengubah (p_edit = true) modul p_mod
create or replace function public.akses_modul(p_mod text, p_edit boolean default false)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.status = 'approved'
      and (
        p.role = 'admin'
        or (p.akses ->> p_mod) = 'edit'
        or (not p_edit and (p.akses ->> p_mod) = 'lihat')
      )
  );
$$;
revoke execute on function public.akses_modul(text, boolean) from public, anon;
grant execute on function public.akses_modul(text, boolean) to authenticated;

-- Admin mengatur hak akses akun lain (nilai yang tidak dikenal dibuang).
create or replace function public.admin_set_akses(p_id uuid, p_akses jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_clean jsonb := '{}'::jsonb; v_k text; v_v text; v_row public.profiles;
begin
  if not public.is_admin() then
    raise exception 'Hanya admin yang boleh mengatur hak akses.' using errcode = '42501';
  end if;
  if p_akses is null or jsonb_typeof(p_akses) <> 'object' then
    raise exception 'Format hak akses tidak valid.';
  end if;
  for v_k, v_v in select key, value from jsonb_each_text(p_akses) loop
    if v_k in ('selling', 'pay', 'retur') and v_v in ('lihat', 'edit') then
      v_clean := v_clean || jsonb_build_object(v_k, v_v);
    end if;
  end loop;

  update public.profiles set akses = v_clean where id = p_id returning * into v_row;
  if v_row.id is null then raise exception 'Akun tidak ditemukan.'; end if;
  return jsonb_build_object('id', v_row.id, 'akses', v_row.akses);
end; $$;
revoke execute on function public.admin_set_akses(uuid, jsonb) from public, anon;
grant execute on function public.admin_set_akses(uuid, jsonb) to authenticated;

-- ---------- RLS per modul ----------
-- Selling PO
drop policy if exists "selling_po: baca (disetujui)" on public.selling_po;
drop policy if exists "selling_po: tambah (disetujui)" on public.selling_po;
drop policy if exists "selling_po: ubah (disetujui)" on public.selling_po;
create policy "selling_po: baca (akses)" on public.selling_po
  for select to authenticated using ((select public.akses_modul('selling')));
create policy "selling_po: tambah (akses edit)" on public.selling_po
  for insert to authenticated with check ((select public.akses_modul('selling', true)));
create policy "selling_po: ubah (akses edit)" on public.selling_po
  for update to authenticated using ((select public.akses_modul('selling', true))) with check ((select public.akses_modul('selling', true)));

-- PO Pembelian & Bayar: vendors, payment_requests, po_principal, payment_sync_log
drop policy if exists "vendors: baca (disetujui)" on public.vendors;
drop policy if exists "vendors: tambah (disetujui)" on public.vendors;
drop policy if exists "vendors: ubah (disetujui)" on public.vendors;
create policy "vendors: baca (akses)" on public.vendors for select to authenticated using ((select public.akses_modul('pay')));
create policy "vendors: tambah (akses edit)" on public.vendors for insert to authenticated with check ((select public.akses_modul('pay', true)));
create policy "vendors: ubah (akses edit)" on public.vendors for update to authenticated using ((select public.akses_modul('pay', true))) with check ((select public.akses_modul('pay', true)));

drop policy if exists "payment: baca (disetujui)" on public.payment_requests;
drop policy if exists "payment: tambah (disetujui)" on public.payment_requests;
drop policy if exists "payment: ubah (disetujui)" on public.payment_requests;
create policy "payment: baca (akses)" on public.payment_requests for select to authenticated using ((select public.akses_modul('pay')));
create policy "payment: tambah (akses edit)" on public.payment_requests for insert to authenticated with check ((select public.akses_modul('pay', true)));
create policy "payment: ubah (akses edit)" on public.payment_requests for update to authenticated using ((select public.akses_modul('pay', true))) with check ((select public.akses_modul('pay', true)));

drop policy if exists "payment_sync_log: baca (disetujui)" on public.payment_sync_log;
create policy "payment_sync_log: baca (akses)" on public.payment_sync_log for select to authenticated using ((select public.akses_modul('pay')));

drop policy if exists "po_principal: baca (disetujui)" on public.po_principal;
drop policy if exists "po_principal: tambah (disetujui)" on public.po_principal;
drop policy if exists "po_principal: ubah (disetujui)" on public.po_principal;
create policy "po_principal: baca (akses)" on public.po_principal for select to authenticated using ((select public.akses_modul('pay')));
create policy "po_principal: tambah (akses edit)" on public.po_principal for insert to authenticated with check ((select public.akses_modul('pay', true)));
create policy "po_principal: ubah (akses edit)" on public.po_principal for update to authenticated using ((select public.akses_modul('pay', true))) with check ((select public.akses_modul('pay', true)));

-- COS Retur
drop policy if exists "cos_retur: baca (disetujui)" on public.cos_retur;
drop policy if exists "cos_retur: tambah (disetujui)" on public.cos_retur;
drop policy if exists "cos_retur: ubah (disetujui)" on public.cos_retur;
create policy "cos_retur: baca (akses)" on public.cos_retur for select to authenticated using ((select public.akses_modul('retur')));
create policy "cos_retur: tambah (akses edit)" on public.cos_retur for insert to authenticated with check ((select public.akses_modul('retur', true)));
create policy "cos_retur: ubah (akses edit)" on public.cos_retur for update to authenticated using ((select public.akses_modul('retur', true))) with check ((select public.akses_modul('retur', true)));

-- Hapus tetap khusus admin (policy lama "...: hapus (admin)" tidak diubah).
-- sync_log & tracker_sync_log (hanya waktu sinkron terakhir) tetap untuk semua akun disetujui.
