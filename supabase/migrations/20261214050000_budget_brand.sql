-- 🎯 Budget per brand: batas nilai stok per brand (Manufacturer Code) untuk audit purchasing.
create table public.budget_brand (
  merek text primary key check (length(trim(merek)) > 0),
  budget numeric(18,2) not null check (budget >= 0),
  catatan text,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null
);
create trigger budget_brand_set_updated_at before update on public.budget_brand
  for each row execute function public.set_updated_at();
alter table public.budget_brand enable row level security;
revoke all on public.budget_brand from anon, authenticated;
grant select, insert, update, delete on public.budget_brand to authenticated;
create policy "budget_brand: baca (akses)" on public.budget_brand
  for select to authenticated using ((select public.akses_modul('budget')));
create policy "budget_brand: tambah (akses edit)" on public.budget_brand
  for insert to authenticated with check ((select public.akses_modul('budget', true)));
create policy "budget_brand: ubah (akses edit)" on public.budget_brand
  for update to authenticated using ((select public.akses_modul('budget', true))) with check ((select public.akses_modul('budget', true)));
create policy "budget_brand: hapus (akses edit)" on public.budget_brand
  for delete to authenticated using ((select public.akses_modul('budget', true)));
