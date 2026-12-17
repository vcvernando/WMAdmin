-- GP -> Selling PO: begitu GP tersimpan dengan No PO, kolom "No. GP" di Selling PO (baris dengan No PO yang sama)
-- otomatis terisi nomor GP dari sistem (termasuk revisi, mis. GP-MRP-2026-019-R1). Beberapa GP aktif untuk PO yang sama
-- digabung dengan koma. GP Batal tidak dihitung; bila tidak ada GP aktif, isian lama di Selling PO dibiarkan.
create or replace function public.gp_sync_selling_po(p_po text)
returns void language plpgsql security definer set search_path to '' as $$
declare v_po text := upper(btrim(coalesce(p_po, ''))); v_gp text;
begin
  if v_po = '' then return; end if;
  select string_agg(h.no_gp || case when h.revisi > 0 then '-R' || h.revisi else '' end, ', ' order by h.id)
    into v_gp
    from public.gp_header h
    where upper(btrim(coalesce(h.no_po, ''))) = v_po and h.status <> 'Batal';
  if v_gp is null then return; end if;
  update public.selling_po s set no_gp = v_gp, updated_at = now()
    where upper(btrim(coalesce(s.no_po, ''))) = v_po and s.no_gp is distinct from v_gp;
end; $$;
revoke all on function public.gp_sync_selling_po(text) from public, anon, authenticated;

create or replace function public.gp_header_sync_selling()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then perform public.gp_sync_selling_po(old.no_po); end if;
  if tg_op in ('INSERT', 'UPDATE') then perform public.gp_sync_selling_po(new.no_po); end if;
  return null;
end; $$;
revoke all on function public.gp_header_sync_selling() from public, anon, authenticated;

drop trigger if exists gp_header_sync_selling on public.gp_header;
create trigger gp_header_sync_selling after insert or delete or update of no_po, no_gp, revisi, status on public.gp_header
  for each row execute function public.gp_header_sync_selling();

-- isi awal untuk GP yang sudah ada
select public.gp_sync_selling_po(po) from (select distinct no_po po from public.gp_header where no_po is not null) x;

-- Satu GP bisa mencantumkan beberapa PO ("A & B", "A, B", "A; B", "A dan B")
create or replace function public.gp_po_list(p text)
returns text[] language sql immutable set search_path to '' as $$
  select coalesce(array_agg(distinct t) filter (where t <> ''), '{}')
  from unnest(regexp_split_to_array(upper(coalesce(p, '')), '\s*(&|,|;|\sDAN\s)\s*')) u(x), btrim(x) t;
$$;

create or replace function public.gp_sync_selling_po(p_po text)
returns void language plpgsql security definer set search_path to '' as $$
declare v_po text; v_gp text;
begin
  foreach v_po in array public.gp_po_list(p_po) loop
    select string_agg(h.no_gp || case when h.revisi > 0 then '-R' || h.revisi else '' end, ', ' order by h.id)
      into v_gp
      from public.gp_header h
      where v_po = any (public.gp_po_list(h.no_po)) and h.status <> 'Batal';
    continue when v_gp is null;
    update public.selling_po s set no_gp = v_gp, updated_at = now()
      where upper(btrim(coalesce(s.no_po, ''))) = v_po and s.no_gp is distinct from v_gp;
  end loop;
end; $$;
revoke all on function public.gp_sync_selling_po(text) from public, anon, authenticated;

select public.gp_sync_selling_po(no_po) from public.gp_header where no_po is not null;
