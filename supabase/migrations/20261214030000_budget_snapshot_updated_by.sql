-- Trigger set_updated_at() mengisi updated_by; kolomnya belum ada di budget_snapshot
-- sehingga setiap UPDATE (timpa snapshot, ubah komitmen) gagal.
alter table public.budget_snapshot add column if not exists updated_by uuid;
