-- Item baru (belum di Navision) di GP: item_no = 'BARU', HPP manual; diganti ke No. Item asli lewat revisi.
-- Outstanding Unit: item baru dikelompokkan per Search Desc (kunci 'BARU:<search desc>').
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
    select case when upper(btrim(l.item_no)) = 'BARU' then 'BARU:' || upper(btrim(coalesce(l.search_desc, '?'))) else btrim(l.item_no) end as no, l.qty, g.no_gp, g.revisi, g.customer, g.project_code, g.no_po, g.sales, g.dibuat_nama,
      coalesce(g.tgl_diajukan, g.created_at) as tgl, l.search_desc, l.deskripsi
    from public.gp_line l join gp_buka g on g.id = l.gp_id
    where nullif(btrim(l.item_no), '') is not null and upper(btrim(l.item_no)) <> 'GL' and coalesce(l.qty, 0) > 0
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
