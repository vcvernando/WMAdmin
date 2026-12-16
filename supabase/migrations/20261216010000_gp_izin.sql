-- Hak akses GP per kemampuan (bisa diubah admin per akun) + peran Finance (lihat saja).
alter table public.profiles add column if not exists gp_izin jsonb not null default '{}'::jsonb;
alter table public.profiles drop constraint if exists profiles_gp_peran_chk;
alter table public.profiles add constraint profiles_gp_peran_chk check (gp_peran is null or gp_peran in ('pembuat', 'tim_admin', 'finance'));

-- Default per kategori: hs = pembuat + lihat HPP, mrp = pembuat tanpa HPP, tim_admin, finance (lihat saja)
create or replace function public.gp_izin_default(p_kat text, p_cap text) returns boolean
language sql immutable set search_path to '' as $$
  select coalesce((('{
    "buat":         {"hs":true, "mrp":true, "tim_admin":true, "finance":false},
    "ubah_draft":   {"hs":true, "mrp":true, "tim_admin":true, "finance":false},
    "hpp_lihat":    {"hs":true, "mrp":false,"tim_admin":true, "finance":true},
    "hpp_manual":   {"hs":true, "mrp":false,"tim_admin":true, "finance":false},
    "ubah_setelah": {"hs":false,"mrp":false,"tim_admin":true, "finance":false},
    "cetak":        {"hs":false,"mrp":false,"tim_admin":true, "finance":false},
    "serah":        {"hs":false,"mrp":false,"tim_admin":true, "finance":false},
    "semua_gp":     {"hs":false,"mrp":false,"tim_admin":true, "finance":true},
    "ongkir":       {"hs":true, "mrp":true, "tim_admin":true, "finance":true},
    "unggah":       {"hs":false,"mrp":false,"tim_admin":true, "finance":false},
    "notif":        {"hs":false,"mrp":false,"tim_admin":true, "finance":false}
  }'::jsonb -> p_cap ->> p_kat))::boolean, false);
$$;

create or replace function public.gp_kategori(p public.profiles) returns text
language sql stable set search_path to '' as $$
  select case when p.gp_peran = 'pembuat' then (case when p.gp_lihat_hpp then 'hs' else 'mrp' end) else p.gp_peran end;
$$;

create or replace function public.gp_izin(p_cap text) returns boolean
language sql stable security definer set search_path to '' as $$
  select coalesce((select case when p.role = 'admin' then true
      when p.gp_peran is null then false
      else coalesce((p.gp_izin ->> p_cap)::boolean, public.gp_izin_default(public.gp_kategori(p), p_cap)) end
    from public.profiles p where p.id = (select auth.uid()) and p.status = 'approved'), false);
$$;

create or replace function public.gp_izin_saya() returns jsonb
language sql stable security definer set search_path to '' as $$
  select coalesce(jsonb_object_agg(c, public.gp_izin(c)), '{}'::jsonb)
  from unnest(array['buat','ubah_draft','hpp_lihat','hpp_manual','ubah_setelah','cetak','serah','semua_gp','ongkir','unggah','notif']) c;
$$;

-- akses: finance tetap dikenali sebagai anggota GP
create or replace function public.gp_boleh_hpp() returns boolean
language sql stable security definer set search_path to '' as $$
  select public.gp_akses() is not null and public.gp_izin('hpp_lihat');
$$;

create or replace function public.gp_set_izin(p_id uuid, p_izin jsonb) returns void
language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'Hanya admin yang bisa mengatur akses GP.'; end if;
  if jsonb_typeof(coalesce(p_izin, '{}'::jsonb)) <> 'object' then raise exception 'Format izin salah.'; end if;
  update public.profiles set gp_izin = coalesce(p_izin, '{}'::jsonb) where id = p_id;
  if not found then raise exception 'Akun tidak ditemukan.'; end if;
  if not coalesce((p_izin ->> 'hpp_lihat')::boolean, true) then update public.gp_hpp_sesi set berlaku_sampai = null where user_id = p_id; end if;
end; $$;
grant execute on function public.gp_set_izin(uuid, jsonb) to authenticated;
grant execute on function public.gp_izin_saya() to authenticated;
grant execute on function public.gp_izin(text) to authenticated;

-- gp_set_user: terima peran finance
do $m$ declare d text := pg_get_functiondef('public.gp_set_user(uuid,text,text,boolean)'::regprocedure);
begin
  d := replace(d, $q$v_peran not in ('pembuat', 'tim_admin')$q$, $q$v_peran not in ('pembuat', 'tim_admin', 'finance')$q$);
  if d not like '%''finance''%' then raise exception 'patch gp_set_user gagal'; end if;
  execute d;
end $m$;

-- gp_hpp_status: sertakan izin akun
do $m$ declare d text := pg_get_functiondef('public.gp_hpp_status()'::regprocedure);
begin
  d := replace(d, $q$'boleh', public.gp_boleh_hpp(),$q$, $q$'boleh', public.gp_boleh_hpp(), 'izin', public.gp_izin_saya(),$q$);
  if d not like '%gp_izin_saya%' then raise exception 'patch gp_hpp_status gagal'; end if;
  execute d;
end $m$;

-- gp_aksi: cek izin per aksi
do $m$ declare d text := pg_get_functiondef('public.gp_aksi(bigint,text,jsonb)'::regprocedure);
begin
  d := replace(d, $q$if v_akses <> 'tim_admin' then raise exception 'Hanya Tim Admin yang bisa mengembalikan GP.'; end if;$q$,
                  $q$if not public.gp_izin('ubah_setelah') then raise exception 'Akun Anda tidak diizinkan mengembalikan GP.'; end if;$q$);
  d := replace(d, $q$if v_akses <> 'tim_admin' then raise exception 'Hanya Tim Admin yang bisa mencetak GP.'; end if;$q$,
                  $q$if not public.gp_izin('cetak') then raise exception 'Akun Anda tidak diizinkan mencetak GP.'; end if;$q$);
  d := replace(d, $q$if v_akses <> 'tim_admin' then raise exception 'Hanya Tim Admin yang mencatat tanda tangan.'; end if;$q$,
                  $q$if not public.gp_izin('serah') then raise exception 'Akun Anda tidak diizinkan mencatat tanda tangan.'; end if;$q$);
  d := replace(d, $q$if v_akses <> 'tim_admin' then raise exception 'Hanya Tim Admin yang mencatat serah ke Finance.'; end if;$q$,
                  $q$if not public.gp_izin('serah') then raise exception 'Akun Anda tidak diizinkan mencatat serah ke Finance.'; end if;$q$);
  d := replace(d, $q$if p_aksi = 'ajukan' then$q$, $q$if p_aksi = 'ajukan' then
    if not public.gp_izin('buat') then raise exception 'Akun Anda tidak diizinkan mengajukan GP.'; end if;$q$);
  d := replace(d, $q$elsif p_aksi = 'batal' then$q$, $q$elsif p_aksi = 'batal' then
    if not (public.gp_izin('ubah_setelah') or public.gp_izin('ubah_draft')) then raise exception 'Akun Anda tidak diizinkan membatalkan GP.'; end if;$q$);
  if (length(d) - length(replace(d, 'gp_izin(', ''))) / 8 < 6 then raise exception 'patch gp_aksi gagal'; end if;
  execute d;
end $m$;

-- gp_simpan: cek izin buat / ubah
do $m$ declare d text := pg_get_functiondef('public.gp_simpan(jsonb)'::regprocedure);
begin
  d := replace(d, $q$  select * into v_prof from public.profiles where id = v_uid;
$q$, $q$  select * into v_prof from public.profiles where id = v_uid;
  if v_id is null and not public.gp_izin('buat') then raise exception 'Akun Anda hanya bisa melihat GP (tidak diizinkan membuat GP).'; end if;
  if v_id is not null then
    if (select status from public.gp_header where id = v_id) = 'Draft' then
      if not public.gp_izin('ubah_draft') then raise exception 'Akun Anda hanya bisa melihat GP (tidak diizinkan mengubah GP).'; end if;
    elsif not public.gp_izin('ubah_setelah') then raise exception 'Akun Anda tidak diizinkan mengubah GP yang sudah diajukan.'; end if;
  end if;
$q$);
  if d not like '%tidak diizinkan membuat GP%' then raise exception 'patch gp_simpan gagal'; end if;
  execute d;
end $m$;

-- unggah data
do $m$ declare f text; d text;
begin
  foreach f in array array['public.gp_unggah_item(jsonb,text,date)', 'public.gp_unggah_ledger(jsonb,text,date,jsonb)'] loop
    d := pg_get_functiondef(f::regprocedure);
    d := replace(d, $q$public.gp_akses() is distinct from 'tim_admin'$q$, $q$not public.gp_izin('unggah')$q$);
    if d not like '%gp_izin(''unggah'')%' then raise exception 'patch % gagal', f; end if;
    execute d;
  end loop;
end $m$;

-- Nia (Finance): lihat saja
update public.profiles set gp_peran = 'finance', gp_lihat_hpp = true where nama = 'Nia' and gp_peran = 'tim_admin';
