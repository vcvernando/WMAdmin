-- Hak akses per fitur (diatur super admin di 👥 Kelola Akun & Akses → panel "Atur akses akun").
--   profiles.akses.sembunyi = ["selling.analitik", "pay.vendor", ...] = fitur yang disembunyikan untuk akun ini.
--   Tingkat modul (— / Lihat / Edit) tetap di akses.selling / akses.pay / akses.retur dan ditegakkan RLS (akses_modul).
--   Fitur yang disembunyikan = menu / tombol tidak tampil di dashboard (data tetap mengikuti tingkat modul).

create or replace function public.admin_set_akses(p_id uuid, p_akses jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_clean jsonb := '{}'::jsonb; v_k text; v_v text; v_row public.profiles; v_hide jsonb;
begin
  if not public.is_admin() then
    raise exception 'Hanya admin yang boleh mengatur hak akses.' using errcode = '42501';
  end if;
  if p_akses is null or jsonb_typeof(p_akses) <> 'object' then
    raise exception 'Format hak akses tidak valid.';
  end if;
  for v_k, v_v in select key, value from jsonb_each_text(p_akses) loop
    if v_k in ('selling', 'pay', 'retur') and v_v in ('lihat', 'edit') then
      v_clean := v_clean || jsonb_build_object(v_k, v_v);
    end if;
  end loop;
  if jsonb_typeof(p_akses -> 'sembunyi') = 'array' then
    select coalesce(jsonb_agg(distinct x order by x), '[]'::jsonb) into v_hide
    from jsonb_array_elements_text(p_akses -> 'sembunyi') x
    where x ~ '^[a-z]{2,12}\.[a-z_]{2,24}$';
    if jsonb_array_length(v_hide) > 0 then v_clean := v_clean || jsonb_build_object('sembunyi', v_hide); end if;
  end if;

  update public.profiles set akses = v_clean where id = p_id returning * into v_row;
  if v_row.id is null then raise exception 'Akun tidak ditemukan.'; end if;
  return jsonb_build_object('id', v_row.id, 'akses', v_row.akses);
end; $$;
revoke execute on function public.admin_set_akses(uuid, jsonb) from public, anon;
grant execute on function public.admin_set_akses(uuid, jsonb) to authenticated;
