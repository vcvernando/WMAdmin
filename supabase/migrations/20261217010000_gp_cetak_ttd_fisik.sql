-- GP: Tim Admin (izin "cetak") boleh memproses & mencetak GP tanpa tanda tangan digital pembuat;
-- kotak IAM ditandatangani fisik. Sebelumnya hanya superadmin.
do $m$
declare d text := pg_get_functiondef('public.gp_aksi'::regproc);
  a text := $a$if not public.is_superadmin() then raise exception 'Hanya superadmin yang bisa mengajukan GP tanpa tanda tangan digital.'; end if;$a$;
  a2 text := $a$if not (public.is_superadmin() or public.gp_izin('cetak')) then raise exception 'Hanya Tim Admin (izin cetak) yang bisa memproses GP tanpa tanda tangan digital.'; end if;$a$;
  b text := $b$'Tanpa TTD digital (override superadmin), IAM tanda tangan manual'$b$;
  b2 text := $b$'Tanpa TTD digital, IAM ditandatangani fisik'$b$;
begin
  if position(a2 in d) > 0 then return; end if;
  if position(a in d) = 0 or position(b in d) = 0 then raise exception 'gp_aksi: pola tidak ditemukan'; end if;
  execute replace(replace(d, a, a2), b, b2);
end $m$;
