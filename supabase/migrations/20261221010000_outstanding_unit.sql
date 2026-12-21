-- Outstanding Unit: barang yang sudah ada PO customer / GP tapi stok gudang tidak cukup.
-- Sumber stok: Item List mingguan (Drive) kolom Inventory, Qty. on Sales Order, Qty. on Purch. Order, Qty. On PO Indent.
-- Tidak ada harga / HPP di sini.

create table if not exists public.item_stok (
  no text primary key,
  search_desc text,
  deskripsi text,
  merek text,
  kategori text,
  inventory numeric not null default 0,
  qty_so numeric not null default 0,
  qty_po numeric not null default 0,
  qty_indent numeric not null default 0
);
alter table public.item_stok enable row level security; -- dibaca lewat fungsi outstanding_unit()

create table if not exists public.item_stok_info (
  id smallint primary key default 1 check (id = 1),
  tanggal date,
  nama_file text,
  jumlah int,
  diperbarui_at timestamptz
);
alter table public.item_stok_info enable row level security;

-- Isi ulang stok dari baris item list. Dilewati bila baris tidak membawa kolom inventory (format lama).
create or replace function public.item_stok_isi(p_rows jsonb, p_nama_file text, p_tanggal date)
returns int language plpgsql security definer set search_path to '' as $$
declare v int;
begin
  if not exists (select 1 from jsonb_array_elements(p_rows) e where e ? 'inventory') then return null; end if;
  delete from public.item_stok where true;
  insert into public.item_stok (no, search_desc, deskripsi, merek, kategori, inventory, qty_so, qty_po, qty_indent)
  select distinct on (btrim(r.no)) btrim(r.no), nullif(btrim(r.search_desc), ''), nullif(btrim(r.deskripsi), ''),
    nullif(btrim(r.merek), ''), nullif(btrim(r.kategori), ''),
    coalesce(r.inventory, 0), coalesce(r.qty_so, 0), coalesce(r.qty_po, 0), coalesce(r.qty_indent, 0)
  from jsonb_to_recordset(p_rows) as r(no text, search_desc text, deskripsi text, merek text, kategori text,
    inventory numeric, qty_so numeric, qty_po numeric, qty_indent numeric)
  where nullif(btrim(r.no), '') is not null;
  get diagnostics v = row_count;
  insert into public.item_stok_info (id, tanggal, nama_file, jumlah, diperbarui_at)
  values (1, coalesce(p_tanggal, current_date), p_nama_file, v, now())
  on conflict (id) do update set tanggal = excluded.tanggal, nama_file = excluded.nama_file, jumlah = excluded.jumlah, diperbarui_at = now();
  return v;
end; $$;
revoke all on function public.item_stok_isi(jsonb, text, date) from public, anon, authenticated;

-- Pemicu: setiap item list diunggah (manual / otomatis), stok ikut diperbarui.
do $$
declare d text;
begin
  -- manual
  select pg_get_functiondef('public.gp_unggah_item(jsonb, text, date)'::regprocedure) into d;
  if position('item_stok_isi' in d) = 0 then
    d := replace(d, '  update public.gp_pengaturan set item_tanggal',
      '  perform public.item_stok_isi(p_rows, p_nama_file, p_tanggal);' || chr(10) || '  update public.gp_pengaturan set item_tanggal');
    execute d;
  end if;
  -- otomatis (Apps Script)
  select pg_get_functiondef('public.gp_unggah_item_auto(text, jsonb, text, date)'::regprocedure) into d;
  if position('item_stok_isi' in d) = 0 then
    d := replace(d, '  update public.gp_pengaturan set item_tanggal',
      '  perform public.item_stok_isi(p_rows, p_nama_file, p_tanggal);' || chr(10) || '  update public.gp_pengaturan set item_tanggal');
    execute d;
  end if;
end $$;

-- Daftar outstanding: Qty SO (ERP) atau qty GP aktif > Inventory.
create or replace function public.outstanding_unit()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_info jsonb; v_items jsonb;
begin
  if not (public.is_admin() or public.akses_modul('selling') or public.gp_akses() is not null) then
    raise exception 'Tidak punya akses.';
  end if;
  select to_jsonb(i) - 'id' into v_info from public.item_stok_info i where id = 1;

  with gp_aktif as (
    select distinct on (h.no_gp) h.*
    from public.gp_header h
    where h.status not in ('Draft', 'Batal')
    order by h.no_gp, h.revisi desc
  ), gp_buka as (
    select g.* from gp_aktif g
    where g.status <> 'Batal'
      and not (
        exists (select 1 from public.selling_po s where s.no_gp ilike '%' || g.no_gp || '%')
        and not exists (select 1 from public.selling_po s where s.no_gp ilike '%' || g.no_gp || '%'
                        and not coalesce(s.terkirim, false) and not coalesce(s.selesai, false))
      )
  ), gl as (
    select btrim(l.item_no) as no, l.qty, g.no_gp, g.revisi, g.customer, g.project_code, g.no_po, g.sales, g.dibuat_nama,
      coalesce(g.tgl_diajukan, g.created_at) as tgl, l.search_desc, l.deskripsi
    from public.gp_line l join gp_buka g on g.id = l.gp_id
    where nullif(btrim(l.item_no), '') is not null and coalesce(l.qty, 0) > 0
      and coalesce(l.search_desc, '') || ' ' || coalesce(l.deskripsi, '') !~*
        '(jasa|servi[cs]e|teskom|tes\s*kom|testing|commissioning|licen[cs]|lisensi|subscription|langganan|instalasi|installation)'
  ), gagg as (
    select no, sum(qty) as qty_gp, max(search_desc) as search_desc, max(deskripsi) as deskripsi,
      jsonb_agg(jsonb_build_object('no_gp', no_gp, 'revisi', revisi, 'customer', customer, 'project', project_code,
        'no_po', no_po, 'sales', coalesce(sales, dibuat_nama), 'qty', qty, 'tgl', tgl) order by tgl) as gp
    from gl group by no
  ), gab as (
    select coalesce(s.no, g.no) as no,
      coalesce(s.search_desc, g.search_desc) as search_desc, coalesce(s.deskripsi, g.deskripsi) as deskripsi,
      s.merek, s.kategori, (s.no is not null) as ada_di_list,
      coalesce(s.inventory, 0) as inventory, coalesce(s.qty_so, 0) as qty_so,
      coalesce(s.qty_po, 0) as qty_po, coalesce(s.qty_indent, 0) as qty_indent,
      coalesce(g.qty_gp, 0) as qty_gp, coalesce(g.gp, '[]'::jsonb) as gp
    from public.item_stok s full join gagg g on g.no = s.no
    where (s.no is null or s.qty_so > 0 or g.no is not null)
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by (greatest(x.qty_so, x.qty_gp) - x.inventory) desc, x.no), '[]'::jsonb) into v_items
  from gab x
  where greatest(x.qty_so, x.qty_gp) > x.inventory
    and coalesce(x.search_desc, '') || ' ' || coalesce(x.deskripsi, '') !~*
      '(jasa|servi[cs]e|teskom|tes\s*kom|testing|commissioning|licen[cs]|lisensi|subscription|langganan|instalasi|installation)';

  return jsonb_build_object('info', v_info, 'items', v_items);
end; $$;
revoke all on function public.outstanding_unit() from public, anon;
grant execute on function public.outstanding_unit() to authenticated;
