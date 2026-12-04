-- Selling PO:
--  1) PO konsinyasi (unit dari stok konsi / cabang): kolom konsi, terdeteksi otomatis dari kata "konsi/konsinyasi/consign".
--     COS & posting COS diinput manual (auto posting, tidak ada email COS); countdown kirim diganti reminder "input COS konsi".
--  2) Cancel PO langsung dari dashboard: canceled + alasan, otomatis selesai (hilang dari tampilan aktif).
--  3) COS double: "data terbaru menang".
--     - Email membawa COS / posting COS yang LEBIH BARU (nomor lebih besar) untuk PO yang sudah punya COS lain
--       -> COS lama diganti, nilai lama dicatat di notes.
--     - Nomor COS yang dipakai ulang oleh PO yang lebih baru -> dilepas dari PO lama (dicatat di notes PO lama).

alter table public.selling_po
  add column if not exists konsi boolean not null default false,
  add column if not exists canceled boolean not null default false,
  add column if not exists alasan_cancel text,
  add column if not exists canceled_at timestamptz,
  add column if not exists canceled_by uuid references auth.users (id) on delete set null;

-- ---------- Konsi: deteksi otomatis ----------
create or replace function public.teks_konsi(p text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p, '') ~* '(konsi|konsinyasi|consign)';
$$;

create or replace function public.selling_po_auto_flag()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' and not new.konsi
     and public.teks_konsi(concat_ws(' ', new.no_po, new.project, new.details, new.progres, new.notes)) then
    new.konsi := true;
  end if;
  if new.canceled and not coalesce(old.canceled, false) then
    new.canceled_at := coalesce(new.canceled_at, now());
    new.canceled_by := coalesce(new.canceled_by, auth.uid());
    new.selesai := true;
  elsif not new.canceled and coalesce(old.canceled, false) then
    new.canceled_at := null; new.canceled_by := null;
  end if;
  return new;
end; $$;

drop trigger if exists selling_po_auto_flag on public.selling_po;
create trigger selling_po_auto_flag before insert or update on public.selling_po
for each row execute function public.selling_po_auto_flag();

update public.selling_po set konsi = true
where not konsi and public.teks_konsi(concat_ws(' ', no_po, project, details, progres, notes));

-- PO lama yang sudah dicentang dan berisi kata Cancel = canceled
update public.selling_po set canceled = true, alasan_cancel = coalesce(alasan_cancel, 'Cancel (data lama)')
where not canceled and selesai and concat_ws(' ', cos, posting_cos, no_gp, progres, notes) ~* 'cancel';

-- ---------- Nomor dokumen COS / posting COS ----------
-- p_jenis 'cos' = IH-SOTP-2611-0013, 'post' = IH-SITP-2611-P0014
create or replace function public.dok_tokens(p text, p_jenis text)
returns text[] language sql immutable set search_path = '' as $$
  select case when coalesce(p, '') ~* 'cancel' then '{}'::text[] else coalesce(array(
    select distinct m[1] from regexp_matches(upper(regexp_replace(coalesce(p, ''), '\s+', '', 'g')),
      case p_jenis when 'cos' then '([A-Z]{2,4}-SO[A-Z]{2}-\d{4}-\d{4})' else '([A-Z]{2,4}-SI[A-Z]{2}-\d{4}-P?\d{4})' end, 'g') m
    order by 1), '{}'::text[]) end;
$$;

create or replace function public.tambah_catatan(p_old text, p_new text)
returns text language sql immutable set search_path = '' as $$
  select case when coalesce(btrim(p_old), '') = '' then p_new else p_old || E'\n' || p_new end;
$$;

-- Lepas nomor COS / posting COS milik PO p_id dari PO lain yang LEBIH LAMA (nomor dipakai ulang untuk transaksi baru).
-- Mengembalikan jumlah PO lama yang diperbarui.
create or replace function public.selling_po_lepas_dok(p_id bigint)
returns int language plpgsql security definer set search_path = '' as $$
declare r public.selling_po; o record; v_n int := 0; v_tgl text := to_char(now() at time zone 'Asia/Jakarta', 'DD Mon YYYY');
        v_cos text[]; v_post text[]; v_keep text[]; v_drop text[];
begin
  if auth.uid() is not null and not public.akses_modul('selling', true) then
    raise exception 'Tidak punya akses edit Selling PO.' using errcode = '42501';
  end if;
  select * into r from public.selling_po where id = p_id;
  if r.id is null or r.canceled then return 0; end if;
  v_cos := public.dok_tokens(r.cos, 'cos');
  v_post := public.dok_tokens(r.posting_cos, 'post');
  if cardinality(v_cos) = 0 and cardinality(v_post) = 0 then return 0; end if;

  for o in
    select p.* from public.selling_po p
    where p.id <> r.id and not p.canceled
      and (public.dok_tokens(p.cos, 'cos') && v_cos or public.dok_tokens(p.posting_cos, 'post') && v_post)
      and public.po_key(p.no_po) is distinct from public.po_key(r.no_po)
      and (coalesce(p.request_date, date '1900-01-01'), p.id) < (coalesce(r.request_date, date '1900-01-01'), r.id)
  loop
    v_drop := array(select unnest(public.dok_tokens(o.cos, 'cos')) intersect select unnest(v_cos));
    v_keep := array(select unnest(public.dok_tokens(o.cos, 'cos')) except select unnest(v_cos) order by 1);
    if cardinality(v_drop) > 0 then
      update public.selling_po set
        cos = nullif(array_to_string(v_keep, ' / '), ''),
        notes = public.tambah_catatan(notes, format('[%s] COS %s dipakai ulang untuk PO %s (data terbaru) – dilepas dari PO ini.',
                  v_tgl, array_to_string(v_drop, ', '), coalesce(r.no_po, '#' || r.id)))
      where id = o.id;
    end if;
    v_drop := array(select unnest(public.dok_tokens(o.posting_cos, 'post')) intersect select unnest(v_post));
    v_keep := array(select unnest(public.dok_tokens(o.posting_cos, 'post')) except select unnest(v_post) order by 1);
    if cardinality(v_drop) > 0 then
      update public.selling_po set
        posting_cos = nullif(array_to_string(v_keep, ' / '), ''),
        notes = public.tambah_catatan(notes, format('[%s] Posting COS %s dipakai ulang untuk PO %s (data terbaru) – dilepas dari PO ini.',
                  v_tgl, array_to_string(v_drop, ', '), coalesce(r.no_po, '#' || r.id)))
      where id = o.id;
    end if;
    v_n := v_n + 1;
  end loop;
  return v_n;
end; $$;

-- 1 PO berisi beberapa COS / posting COS: simpan nomor terbaru (terbesar), nomor lama pindah ke notes.
create or replace function public.selling_po_cos_terbaru(p_id bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.selling_po; v_cos text[]; v_post text[]; v_tgl text := to_char(now() at time zone 'Asia/Jakarta', 'DD Mon YYYY');
begin
  if not public.akses_modul('selling', true) then
    raise exception 'Tidak punya akses edit Selling PO.' using errcode = '42501';
  end if;
  select * into r from public.selling_po where id = p_id;
  if r.id is null then raise exception 'PO tidak ditemukan.'; end if;
  v_cos := public.dok_tokens(r.cos, 'cos');
  v_post := public.dok_tokens(r.posting_cos, 'post');
  if cardinality(v_cos) > 1 then
    update public.selling_po set cos = v_cos[cardinality(v_cos)],
      notes = public.tambah_catatan(notes, format('[%s] COS lama %s diganti COS terbaru %s (nomor lama dipakai transaksi lain).',
                v_tgl, array_to_string(v_cos[1:cardinality(v_cos) - 1], ', '), v_cos[cardinality(v_cos)]))
    where id = p_id;
  end if;
  if cardinality(v_post) > 1 then
    update public.selling_po set posting_cos = v_post[cardinality(v_post)],
      notes = public.tambah_catatan(notes, format('[%s] Posting COS lama %s diganti posting terbaru %s.',
                v_tgl, array_to_string(v_post[1:cardinality(v_post) - 1], ', '), v_post[cardinality(v_post)]))
    where id = p_id;
  end if;
  return jsonb_build_object('cos', cardinality(v_cos) > 1, 'posting', cardinality(v_post) > 1,
                            'lepas', public.selling_po_lepas_dok(p_id));
end; $$;

-- Email membawa COS / posting lebih baru untuk PO yang sudah punya nomor lain -> ganti, catat nomor lama.
create or replace function public.selling_po_ganti_dok(p_id bigint, p_cos text, p_post text, p_sumber text)
returns boolean language plpgsql set search_path = '' as $$
declare r public.selling_po; v_new text[]; v_old text[]; v_changed boolean := false;
        v_tgl text := to_char(now() at time zone 'Asia/Jakarta', 'DD Mon YYYY');
begin
  select * into r from public.selling_po where id = p_id;
  if r.id is null or r.canceled or r.cek_double_ok then return false; end if;
  v_new := public.dok_tokens(p_cos, 'cos'); v_old := public.dok_tokens(r.cos, 'cos');
  if cardinality(v_new) > 0 and cardinality(v_old) > 0 and not (v_new <@ v_old)
     and v_new[cardinality(v_new)] > v_old[cardinality(v_old)] then
    update public.selling_po set cos = btrim(p_cos),
      notes = public.tambah_catatan(notes, format('[%s] COS diganti dari %s: %s -> %s (nomor lama dipakai transaksi lain).',
                v_tgl, coalesce(p_sumber, 'email'), array_to_string(v_old, ', '), array_to_string(v_new, ', ')))
    where id = p_id;
    v_changed := true;
  end if;
  v_new := public.dok_tokens(p_post, 'post'); v_old := public.dok_tokens(r.posting_cos, 'post');
  if cardinality(v_new) > 0 and cardinality(v_old) > 0 and not (v_new <@ v_old)
     and v_new[cardinality(v_new)] > v_old[cardinality(v_old)] then
    update public.selling_po set posting_cos = btrim(p_post),
      notes = public.tambah_catatan(notes, format('[%s] Posting COS diganti dari %s: %s -> %s.',
                v_tgl, coalesce(p_sumber, 'email'), array_to_string(v_old, ', '), array_to_string(v_new, ', ')))
    where id = p_id;
    v_changed := true;
  end if;
  return v_changed;
end; $$;

revoke execute on function public.selling_po_lepas_dok(bigint) from public, anon;
revoke execute on function public.selling_po_cos_terbaru(bigint) from public, anon;
revoke execute on function public.selling_po_ganti_dok(bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.selling_po_lepas_dok(bigint) to authenticated;
grant execute on function public.selling_po_cos_terbaru(bigint) to authenticated;

-- ---------- Email ingest: COS terbaru menang ----------
create or replace function public.ingest_selling_po(rows jsonb, p_source text default 'Email otomatis'::text,
  p_email_terakhir timestamptz default null, p_catatan text default null)
returns jsonb language plpgsql set search_path = '' as $function$
declare
  s record; t public.selling_po; v_key text; v_id bigint;
  v_ins int := 0; v_upd int := 0; v_skip_del int := 0; v_conflict int := 0; v_total int := 0; v_nokey int := 0;
  v_ganti int := 0; v_lepas int := 0;
  v_conflicts jsonb := '[]'::jsonb; v_inserted jsonb := '[]'::jsonb; v_updated jsonb := '[]'::jsonb; v_nokeys jsonb := '[]'::jsonb;
begin
  for s in
    select (e->>'sheet_row')::int as sheet_row,
      public.parse_id_date(e->>'request_date') as request_date,
      nullif(btrim(e->>'request_by'), '') as request_by, nullif(btrim(e->>'no_po'), '') as no_po,
      nullif(btrim(e->>'customer'), '') as customer, nullif(btrim(e->>'project'), '') as project,
      nullif(btrim(e->>'details'), '') as details, nullif(btrim(e->>'cos'), '') as cos,
      nullif(btrim(e->>'posting_cos'), '') as posting_cos, nullif(btrim(e->>'no_gp'), '') as no_gp,
      nullif(btrim(e->>'progres'), '') as progres, nullif(btrim(e->>'notes'), '') as notes,
      coalesce(upper(e->>'selesai') = 'TRUE', false) as selesai,
      public.parse_nilai(e->>'nilai_po') as nilai_po
    from jsonb_array_elements(rows) e
  loop
    if s.no_po is null and s.customer is null then continue; end if;
    v_total := v_total + 1;
    v_key := public.po_key(s.no_po);
    t := null; v_id := null;

    if s.sheet_row is null and v_key is null then
      v_nokey := v_nokey + 1;
      v_nokeys := v_nokeys || jsonb_build_object('no_po', s.no_po, 'customer', s.customer);
      continue;
    end if;

    if s.sheet_row is not null then
      select * into t from public.selling_po p where p.sheet_row = s.sheet_row
        and (v_key is null or public.po_key(p.no_po) is null or public.po_key(p.no_po) = v_key)
      limit 1;
    end if;
    if t.id is null and v_key is not null then
      select * into t from public.selling_po p where public.po_key(p.no_po) = v_key order by p.id limit 1;
    end if;

    if t.id is null then
      if s.sheet_row is not null and exists (select 1 from public.selling_po p where p.sheet_row = s.sheet_row) then
        v_conflict := v_conflict + 1;
        v_conflicts := v_conflicts || jsonb_build_object('sheet_row', s.sheet_row, 'no_po', s.no_po);
        continue;
      end if;
      if exists (select 1 from public.selling_po_deleted d
                 where (v_key is not null and public.po_key(d.no_po) = v_key)
                    or (s.sheet_row is not null and d.sheet_row = s.sheet_row and v_key is null)) then
        v_skip_del := v_skip_del + 1;
        continue;
      end if;
      insert into public.selling_po (sheet_row, request_date, request_by, no_po, customer, project, details,
                                     cos, posting_cos, no_gp, progres, notes, selesai, nilai_po)
      values (s.sheet_row, s.request_date, s.request_by, s.no_po, s.customer, s.project, s.details,
              s.cos, s.posting_cos, s.no_gp, s.progres, s.notes, s.selesai, s.nilai_po)
      returning id into v_id;
      v_ins := v_ins + 1;
      v_inserted := v_inserted || jsonb_build_object('sheet_row', s.sheet_row, 'no_po', s.no_po, 'customer', s.customer);
    else
      v_id := t.id;
      update public.selling_po p set
        sheet_row    = coalesce(p.sheet_row, s.sheet_row),
        request_date = coalesce(p.request_date, s.request_date),
        request_by   = coalesce(nullif(btrim(p.request_by), ''), s.request_by),
        no_po        = coalesce(nullif(btrim(p.no_po), ''), s.no_po),
        customer     = coalesce(nullif(btrim(p.customer), ''), s.customer),
        project      = coalesce(nullif(btrim(p.project), ''), s.project),
        details      = coalesce(nullif(btrim(p.details), ''), s.details),
        cos          = coalesce(nullif(btrim(p.cos), ''), s.cos),
        posting_cos  = coalesce(nullif(btrim(p.posting_cos), ''), s.posting_cos),
        no_gp        = coalesce(nullif(btrim(p.no_gp), ''), s.no_gp),
        progres      = coalesce(nullif(btrim(p.progres), ''), s.progres),
        notes        = coalesce(nullif(btrim(p.notes), ''), s.notes),
        nilai_po     = coalesce(p.nilai_po, s.nilai_po)
      where p.id = t.id
        and (p.sheet_row, p.request_date, p.request_by, p.no_po, p.customer, p.project, p.details,
             p.cos, p.posting_cos, p.no_gp, p.progres, p.notes, p.nilai_po)
            is distinct from
            (coalesce(p.sheet_row, s.sheet_row), coalesce(p.request_date, s.request_date),
             coalesce(nullif(btrim(p.request_by), ''), s.request_by), coalesce(nullif(btrim(p.no_po), ''), s.no_po),
             coalesce(nullif(btrim(p.customer), ''), s.customer), coalesce(nullif(btrim(p.project), ''), s.project),
             coalesce(nullif(btrim(p.details), ''), s.details), coalesce(nullif(btrim(p.cos), ''), s.cos),
             coalesce(nullif(btrim(p.posting_cos), ''), s.posting_cos), coalesce(nullif(btrim(p.no_gp), ''), s.no_gp),
             coalesce(nullif(btrim(p.progres), ''), s.progres), coalesce(nullif(btrim(p.notes), ''), s.notes),
             coalesce(p.nilai_po, s.nilai_po));
      if found then
        v_upd := v_upd + 1;
        v_updated := v_updated || jsonb_build_object('id', t.id, 'no_po', coalesce(t.no_po, s.no_po));
      end if;
      -- COS / posting COS lebih baru dari email menggantikan nomor lama
      if public.selling_po_ganti_dok(t.id, s.cos, s.posting_cos, p_source) then
        v_ganti := v_ganti + 1;
        if not found then v_updated := v_updated || jsonb_build_object('id', t.id, 'no_po', coalesce(t.no_po, s.no_po), 'cos_diganti', true); end if;
      end if;
    end if;
    -- Nomor COS yang dipakai ulang PO ini dilepas dari PO lama
    if v_id is not null then v_lepas := v_lepas + public.selling_po_lepas_dok(v_id); end if;
  end loop;

  insert into public.sync_log (source, rows_in_sheet, inserted, updated, deleted, email_terakhir, catatan)
  values (p_source, v_total, v_ins, v_upd, 0, p_email_terakhir, p_catatan);

  return jsonb_build_object('rows', v_total, 'inserted', v_ins, 'updated', v_upd,
    'cos_diganti', v_ganti, 'cos_dilepas_dari_po_lama', v_lepas,
    'skipped_deleted', v_skip_del, 'conflicts', v_conflict, 'tanpa_no_po', v_nokey,
    'inserted_po', v_inserted, 'updated_po', v_updated, 'conflict_rows', v_conflicts, 'tanpa_no_po_rows', v_nokeys);
end; $function$;
