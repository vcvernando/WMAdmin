-- GP: pendapatan lain-lain (mis. Credit Note support dari principal) dipisah dari biaya operasional.
-- Laba bersih = Laba kotor − Biaya operasional + Pendapatan lain-lain.
alter table public.gp_header
  add column if not exists pend_cn numeric not null default 0,
  add column if not exists pend_cn_ket text,
  add column if not exists pend_lain numeric not null default 0,
  add column if not exists pend_lain_ket text;

do $mig$
declare d text := pg_get_functiondef('public.gp_simpan(jsonb)'::regprocedure);
begin
  if position('pend_cn' in d) = 0 then
    d := replace(d, $a$    biaya_lain = greatest(coalesce(nullif(p ->> 'biaya_lain', '')::numeric, 0), 0),$a$,
      $b$    biaya_lain = greatest(coalesce(nullif(p ->> 'biaya_lain', '')::numeric, 0), 0),
    pend_cn = greatest(coalesce(nullif(p ->> 'pend_cn', '')::numeric, 0), 0),
    pend_cn_ket = nullif(btrim(p ->> 'pend_cn_ket'), ''),
    pend_lain = greatest(coalesce(nullif(p ->> 'pend_lain', '')::numeric, 0), 0),
    pend_lain_ket = nullif(btrim(p ->> 'pend_lain_ket'), ''),$b$);
    if position('pend_cn' in d) = 0 then raise exception 'gp_simpan: pola biaya_lain tidak ditemukan'; end if;
    execute d;
  end if;
end $mig$;
