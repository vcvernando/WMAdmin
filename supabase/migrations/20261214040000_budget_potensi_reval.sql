-- Potensi reval per cut-off (dari file Revaluasi Stok) per snapshot dan per SKU
alter table public.budget_snapshot add column if not exists potensi_reval numeric(18,2);
alter table public.budget_item add column if not exists potensi numeric(18,2);
