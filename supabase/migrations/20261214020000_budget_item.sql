-- Budget Stok: simpan semua item per snapshot (cari per SKU / search desc, per brand, dan cek revaluasi HPP antar snapshot).
create table public.budget_item (
  id bigint generated always as identity primary key,
  snapshot_id bigint not null references public.budget_snapshot (id) on delete cascade,
  no text not null,
  search_desc text,
  deskripsi text,
  kategori text,
  merek text,                -- Manufacturer Code / brand
  qty numeric(18,4) not null default 0,
  nilai numeric(18,2) not null default 0,
  unique (snapshot_id, no)
);
create index budget_item_no_idx on public.budget_item (no);
create index budget_item_merek_idx on public.budget_item (snapshot_id, merek);
alter table public.budget_item enable row level security;
revoke all on public.budget_item from anon, authenticated;
grant select, insert, delete on public.budget_item to authenticated;
create policy "budget_item: baca (akses)" on public.budget_item for select to authenticated using ((select public.akses_modul('budget')));
create policy "budget_item: tambah (akses edit)" on public.budget_item for insert to authenticated with check ((select public.akses_modul('budget', true)));
create policy "budget_item: hapus (akses edit)" on public.budget_item for delete to authenticated using ((select public.akses_modul('budget', true)));
