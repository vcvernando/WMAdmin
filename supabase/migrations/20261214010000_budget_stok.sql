-- 💰 Budget Stok (audit purchasing): pantau nilai stok mingguan / bulanan terhadap batas book value.
--   Sisa budget belanja = book value (default Rp 20 M) - nilai stok saat ini.
--   Akses modul "budget" lewat profiles.akses (Lihat / Edit); ubah book value & hapus snapshot khusus admin.

create table public.budget_pengaturan (
  id int primary key default 1 check (id = 1),
  book_value numeric(18,2) not null default 20000000000 check (book_value > 0),
  ambang_waspada numeric(5,2) not null default 90 check (ambang_waspada between 1 and 100),  -- % pemakaian untuk status Waspada
  catatan text,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null
);
insert into public.budget_pengaturan (id) values (1);

create table public.budget_snapshot (
  id bigint generated always as identity primary key,
  tanggal date not null unique,                 -- tanggal data stok (posisi stok per tanggal ini)
  nilai_stok numeric(18,2) not null check (nilai_stok >= 0),
  qty_total numeric(18,2),
  jml_item int,
  book_value numeric(18,2) not null,            -- batas yang berlaku saat snapshot disimpan
  komitmen numeric(18,2) check (komitmen is null or komitmen >= 0),  -- PO pembelian belum masuk gudang (opsional)
  sumber text not null default 'unggah' check (sumber in ('unggah', 'manual')),
  nama_file text,
  catatan text,
  rincian jsonb not null default '{}'::jsonb,   -- {kategori:[{k,nilai,qty,n}], merek:[], lokasi:[], top:[{no,desc,kategori,merek,qty,nilai}], lokasi_keluar:[]}
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_nama text,
  updated_at timestamptz not null default now()
);
create index budget_snapshot_tanggal_idx on public.budget_snapshot (tanggal desc);
create trigger budget_snapshot_set_updated_at before update on public.budget_snapshot
  for each row execute function public.set_updated_at();

alter table public.budget_pengaturan enable row level security;
alter table public.budget_snapshot enable row level security;
revoke all on public.budget_pengaturan, public.budget_snapshot from anon, authenticated;
grant select, update on public.budget_pengaturan to authenticated;
grant select, insert, update, delete on public.budget_snapshot to authenticated;

create policy "budget_pengaturan: baca (akses)" on public.budget_pengaturan
  for select to authenticated using ((select public.akses_modul('budget')));
create policy "budget_pengaturan: ubah (admin)" on public.budget_pengaturan
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "budget_snapshot: baca (akses)" on public.budget_snapshot
  for select to authenticated using ((select public.akses_modul('budget')));
create policy "budget_snapshot: tambah (akses edit)" on public.budget_snapshot
  for insert to authenticated with check ((select public.akses_modul('budget', true)));
create policy "budget_snapshot: ubah (akses edit)" on public.budget_snapshot
  for update to authenticated using ((select public.akses_modul('budget', true))) with check ((select public.akses_modul('budget', true)));
create policy "budget_snapshot: hapus (admin)" on public.budget_snapshot
  for delete to authenticated using ((select public.is_admin()));

-- admin_set_akses: terima modul "budget"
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
    if v_k in ('selling', 'pay', 'retur', 'budget') and v_v in ('lihat', 'edit') then
      v_clean := v_clean || jsonb_build_object(v_k, v_v);
    end if;
  end loop;
  update public.profiles set akses = v_clean where id = p_id returning * into v_row;
  if v_row.id is null then raise exception 'Akun tidak ditemukan.'; end if;
  return jsonb_build_object('id', v_row.id, 'akses', v_row.akses);
end; $$;
