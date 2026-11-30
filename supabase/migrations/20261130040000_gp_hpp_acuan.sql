-- HPP acuan untuk barang tanpa stok: harga average terakhir dari item ledger dan Unit Cost dari item list.
-- Urutan pakai di form: rata-rata stok (gp_item_hpp) → average ledger terakhir → Unit Cost (> Rp 1).
-- Data biaya = sensitif: hanya terbaca dengan HPP terbuka, dan hanya bisa diunggah Tim Admin dengan HPP terbuka.
create table public.gp_item_acuan (
  item_no text primary key,
  avg_ledger numeric,
  unit_cost numeric,
  diperbarui_at timestamptz not null default now()
);
alter table public.gp_item_acuan enable row level security;
revoke all on public.gp_item_acuan from anon, authenticated;
grant select on public.gp_item_acuan to authenticated;
create policy "gp_item_acuan: HPP terbuka" on public.gp_item_acuan
  for select to authenticated using ((select public.gp_hpp_terbuka()));

-- Item list: kolom unit_cost (opsional) disimpan ke gp_item_acuan, wajib HPP terbuka bila ada.
create or replace function public.gp_unggah_item(p_rows jsonb, p_nama_file text, p_tanggal date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_baru int; v_ubah int; v_nama text; v_uc int := 0;
begin
  if public.gp_akses() is distinct from 'tim_admin' then raise exception 'Hanya Tim Admin yang bisa mengunggah data.'; end if;
  if exists (select 1 from jsonb_array_elements(p_rows) e where (e ->> 'unit_cost') is not null) and not public.gp_hpp_terbuka() then
    raise exception 'Buka HPP dulu (password HPP) sebelum mengunggah item list yang berisi Unit Cost.';
  end if;
  with x as (
    select distinct on (btrim(r.no)) btrim(r.no) as no, nullif(btrim(r.search_desc), '') as search_desc, nullif(btrim(r.deskripsi), '') as deskripsi,
      nullif(btrim(r.kategori), '') as kategori, nullif(btrim(r.merek), '') as merek, nullif(btrim(r.satuan), '') as satuan, r.kat_berat
    from jsonb_to_recordset(p_rows) as r(no text, search_desc text, deskripsi text, kategori text, merek text, satuan text, kat_berat smallint)
    where nullif(btrim(r.no), '') is not null
  ), up as (
    insert into public.gp_item as i (no, search_desc, deskripsi, kategori, merek, satuan, kat_berat, diperbarui_at)
    select no, search_desc, deskripsi, kategori, merek, satuan, kat_berat, now() from x
    on conflict (no) do update set search_desc = excluded.search_desc, deskripsi = excluded.deskripsi, kategori = excluded.kategori,
      merek = excluded.merek, satuan = excluded.satuan, kat_berat = coalesce(excluded.kat_berat, i.kat_berat), diperbarui_at = now()
    returning (xmax = 0) as baru
  )
  select count(*) filter (where baru), count(*) filter (where not baru) into v_baru, v_ubah from up;

  with u as (
    select distinct on (btrim(r.no)) btrim(r.no) as no, r.unit_cost
    from jsonb_to_recordset(p_rows) as r(no text, unit_cost numeric)
    where nullif(btrim(r.no), '') is not null and r.unit_cost is not null
  ), ins as (
    insert into public.gp_item_acuan as a (item_no, unit_cost, diperbarui_at)
    select no, case when unit_cost > 1 then unit_cost end, now() from u
    on conflict (item_no) do update set unit_cost = excluded.unit_cost, diperbarui_at = now()
    returning 1
  ) select count(*) into v_uc from ins;

  select nama into v_nama from public.profiles where id = (select auth.uid());
  update public.gp_pengaturan set item_tanggal = coalesce(p_tanggal, current_date) where id = 1;
  insert into public.gp_unggah_log (jenis, tanggal_data, nama_file, jumlah, ringkasan, diunggah_nama)
  values ('item', p_tanggal, p_nama_file, v_baru + v_ubah, jsonb_build_object('baru', v_baru, 'diperbarui', v_ubah, 'unit_cost', v_uc), v_nama);
  return jsonb_build_object('baru', v_baru, 'diperbarui', v_ubah, 'unit_cost', v_uc);
end; $$;

-- Item ledger: selain stok, simpan harga average per item (termasuk yang stoknya 0) sebagai acuan.
create or replace function public.gp_unggah_ledger(p_rows jsonb, p_nama_file text, p_tanggal date, p_ringkasan jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_stok int; v_item int; v_nama text;
begin
  if public.gp_akses() is distinct from 'tim_admin' then raise exception 'Hanya Tim Admin yang bisa mengunggah data.'; end if;
  if not public.gp_hpp_terbuka() then raise exception 'Buka HPP dulu (password HPP) sebelum mengunggah item ledger.'; end if;
  if p_tanggal is null then raise exception 'Tanggal data wajib diisi.'; end if;

  drop table if exists pg_temp._gp_ledger;
  create temp table _gp_ledger on commit drop as
    select btrim(r.no) as no, sum(coalesce(r.qty, 0)) as qty, sum(coalesce(r.nilai, 0)) as nilai, max(r.avg) as avg
    from jsonb_to_recordset(p_rows) as r(no text, qty numeric, nilai numeric, avg numeric)
    where nullif(btrim(r.no), '') is not null
    group by btrim(r.no);
  if not exists (select 1 from pg_temp._gp_ledger) then raise exception 'File tidak berisi data item ledger.'; end if;

  delete from public.gp_item_hpp where true;
  insert into public.gp_item_hpp (item_no, qty_sisa, nilai_sisa, tanggal_data)
    select no, qty, nilai, p_tanggal from pg_temp._gp_ledger where qty > 0;
  get diagnostics v_stok = row_count;
  insert into public.gp_item (no) select no from pg_temp._gp_ledger on conflict (no) do nothing;
  update public.gp_item i set stok = coalesce(l.qty, 0), diperbarui_at = now()
    from (select i2.no, greatest(l2.qty, 0) as qty from public.gp_item i2 left join pg_temp._gp_ledger l2 on l2.no = i2.no) l
    where l.no = i.no and i.stok is distinct from coalesce(l.qty, 0);
  -- average terakhir: dari stok bila ada, selain itu kolom "Average of Cost Amount Per Unit"
  insert into public.gp_item_acuan as a (item_no, avg_ledger, diperbarui_at)
    select no, case when qty > 0 and nilai / qty > 1 then round(nilai / qty, 2) when avg > 1 then avg end, now()
    from pg_temp._gp_ledger
    where (qty > 0 and nilai / qty > 1) or avg > 1
  on conflict (item_no) do update set avg_ledger = excluded.avg_ledger, diperbarui_at = now();
  select count(*) into v_item from pg_temp._gp_ledger;
  select nama into v_nama from public.profiles where id = (select auth.uid());
  update public.gp_pengaturan set ledger_tanggal = p_tanggal where id = 1;
  insert into public.gp_unggah_log (jenis, tanggal_data, nama_file, jumlah, ringkasan, diunggah_nama)
  values ('ledger', p_tanggal, p_nama_file, v_item, coalesce(p_ringkasan, '{}'::jsonb) || jsonb_build_object('item_berstok', v_stok), v_nama);
  return jsonb_build_object('item', v_item, 'berstok', v_stok);
end; $$;
