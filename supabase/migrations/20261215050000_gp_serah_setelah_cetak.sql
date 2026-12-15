-- Serah ke Finance boleh langsung setelah dicetak (dokumen fisik diserahkan untuk TTD/arsip Finance).
-- Penerima opsional (default "Tim Finance").
do $m$
declare d text := pg_get_functiondef('public.gp_aksi(bigint,text,jsonb)'::regprocedure);
begin
  d := replace(d, $q$if v_h.status <> 'Signed' then raise exception 'GP harus Signed (tanda tangan lengkap) sebelum diserahkan ke Finance.'; end if;
    if nullif(btrim(coalesce(p_data ->> 'penerima', '')), '') is null then raise exception 'Isi nama penerima di Finance.'; end if;$q$,
    $q$if v_h.status not in ('Dicetak', 'Proses TTD', 'Signed') then raise exception 'Cetak GP dulu sebelum diserahkan ke Finance.'; end if;$q$);
  d := replace(d, $q$penerima_finance = btrim(p_data ->> 'penerima'),$q$,
    $q$penerima_finance = coalesce(nullif(btrim(coalesce(p_data ->> 'penerima', '')), ''), 'Tim Finance'),$q$);
  if d not like '%Cetak GP dulu sebelum diserahkan%' or d not like '%''Tim Finance''%' then raise exception 'patch gp_aksi gagal'; end if;
  execute d;
end $m$;
