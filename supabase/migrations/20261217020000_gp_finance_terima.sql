-- GP: penerimaan dokumen GP oleh Finance (izin baru "terima").
-- Finance (Nia) yang mengklik "Terima"; Tim Admin tidak lagi mencatat serah. Izin "serah" kini hanya untuk catat TTD.
create or replace function public.gp_izin_default(p_kat text, p_cap text)
returns boolean language sql immutable set search_path to '' as $$
  select coalesce((('{
    "buat":         {"hs":true, "mrp":true, "tim_admin":true, "finance":false},
    "ubah_draft":   {"hs":true, "mrp":true, "tim_admin":true, "finance":false},
    "hpp_lihat":    {"hs":true, "mrp":false,"tim_admin":true, "finance":true},
    "hpp_manual":   {"hs":true, "mrp":false,"tim_admin":true, "finance":false},
    "ubah_setelah": {"hs":false,"mrp":false,"tim_admin":true, "finance":false},
    "cetak":        {"hs":false,"mrp":false,"tim_admin":true, "finance":false},
    "serah":        {"hs":false,"mrp":false,"tim_admin":true, "finance":false},
    "terima":       {"hs":false,"mrp":false,"tim_admin":false,"finance":true},
    "semua_gp":     {"hs":false,"mrp":false,"tim_admin":true, "finance":true},
    "ongkir":       {"hs":true, "mrp":true, "tim_admin":true, "finance":true},
    "unggah":       {"hs":false,"mrp":false,"tim_admin":true, "finance":false},
    "notif":        {"hs":false,"mrp":false,"tim_admin":true, "finance":false}
  }'::jsonb -> p_cap ->> p_kat))::boolean, false);
$$;

create or replace function public.gp_izin_saya()
returns jsonb language sql stable security definer set search_path to '' as $$
  select coalesce(jsonb_object_agg(c, public.gp_izin(c)), '{}'::jsonb)
  from unnest(array['buat','ubah_draft','hpp_lihat','hpp_manual','ubah_setelah','cetak','serah','terima','semua_gp','ongkir','unggah','notif']) c;
$$;

do $m$
declare d text := pg_get_functiondef('public.gp_aksi'::regproc);
  a text := $a$if not public.gp_izin('serah') then raise exception 'Akun Anda tidak diizinkan mencatat serah ke Finance.'; end if;$a$;
  a2 text := $a$if not public.gp_izin('terima') then raise exception 'Penerimaan GP dicatat oleh Finance (akun dengan izin terima).'; end if;$a$;
  b text := $b$coalesce(nullif(btrim(coalesce(p_data ->> 'penerima', '')), ''), 'Tim Finance')$b$;
  b2 text := $b$coalesce(nullif(btrim(coalesce(p_data ->> 'penerima', '')), ''), v_nama, 'Tim Finance')$b$;
  c text := $c$format('Diserahkan ke Finance (%s)', v_h.penerima_finance)$c$;
  c2 text := $c$format('Diterima Finance (%s)', v_h.penerima_finance)$c$;
begin
  if position(a2 in d) > 0 then return; end if;
  if position(a in d) = 0 or position(b in d) = 0 or position(c in d) = 0 then raise exception 'gp_aksi: pola tidak ditemukan'; end if;
  execute replace(replace(replace(d, a, a2), b, b2), c, c2);
end $m$;
