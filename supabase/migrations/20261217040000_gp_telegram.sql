-- GP: notifikasi Telegram ke grup Tim Admin.
-- Token bot disimpan di Supabase Vault (diisi admin dari aplikasi, tidak pernah dikirim balik ke browser).
-- Pesan hanya berisi nomor GP, PIC, customer, project, No PO, deadline. HPP & laba TIDAK pernah dikirim.
create extension if not exists pg_net;
create extension if not exists pg_cron;

alter table public.gp_pengaturan
  add column if not exists tg_chat_id text,
  add column if not exists tg_chat_nama text,
  add column if not exists tg_aktif boolean not null default true,
  add column if not exists tg_ingat_jam int not null default 4,
  add column if not exists app_url text not null default 'https://wmadmin.vercel.app';
alter table public.gp_header add column if not exists tg_ingat_at timestamptz;

create table if not exists public.gp_tg_log (
  id bigint generated always as identity primary key,
  dibuat_at timestamptz not null default now(),
  jenis text not null,
  gp_id bigint,
  req_id bigint,
  pesan text
);
alter table public.gp_tg_log enable row level security;
drop policy if exists gp_tg_log_admin on public.gp_tg_log;
create policy gp_tg_log_admin on public.gp_tg_log for select to authenticated using ((select public.is_admin()));
revoke insert, update, delete on public.gp_tg_log from anon, authenticated;

create or replace function public.gp_tg_esc(t text)
returns text language sql immutable set search_path to '' as $$
  select replace(replace(replace(coalesce(t, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
$$;

create or replace function public.gp_tg_token()
returns text language sql stable security definer set search_path to '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'gp_telegram_token' limit 1;
$$;
revoke all on function public.gp_tg_token() from public, anon, authenticated;

-- Kirim pesan ke grup (atau p_chat). Tidak pernah menggagalkan transaksi pemanggil.
create or replace function public.gp_tg_kirim(p_text text, p_jenis text default 'info', p_gp bigint default null, p_chat text default null)
returns bigint language plpgsql security definer set search_path to '' as $$
declare v_tok text := public.gp_tg_token(); v_chat text; v_aktif boolean; v_req bigint;
begin
  select coalesce(p_chat, tg_chat_id), tg_aktif into v_chat, v_aktif from public.gp_pengaturan where id = 1;
  if v_tok is null or v_chat is null or (p_chat is null and not v_aktif) then return null; end if;
  select net.http_post(
    url := 'https://api.telegram.org/bot' || v_tok || '/sendMessage',
    body := jsonb_build_object('chat_id', v_chat, 'text', p_text, 'parse_mode', 'HTML', 'disable_web_page_preview', true),
    headers := '{"Content-Type": "application/json"}'::jsonb) into v_req;
  insert into public.gp_tg_log (jenis, gp_id, req_id, pesan) values (p_jenis, p_gp, v_req, left(p_text, 500));
  return v_req;
exception when others then
  insert into public.gp_tg_log (jenis, gp_id, pesan) values ('error', p_gp, left(sqlerrm, 500));
  return null;
end; $$;
revoke all on function public.gp_tg_kirim(text, text, bigint, text) from public, anon, authenticated;

-- ---------- Pengaturan dari aplikasi (admin) ----------
create or replace function public.gp_tg_set_token(p_token text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_id uuid; v_tok text := btrim(coalesce(p_token, ''));
begin
  if not public.is_admin() then raise exception 'Hanya admin yang bisa mengatur bot Telegram.'; end if;
  select id into v_id from vault.secrets where name = 'gp_telegram_token';
  if v_tok = '' then
    if v_id is not null then delete from vault.secrets where id = v_id; end if;
    return jsonb_build_object('ok', true, 'hapus', true);
  end if;
  if v_tok !~ '^[0-9]{6,}:[A-Za-z0-9_-]{30,}$' then raise exception 'Format token bot tidak valid (contoh 123456789:AA...).'; end if;
  if v_id is null then perform vault.create_secret(v_tok, 'gp_telegram_token', 'Token bot Telegram notifikasi GP');
  else perform vault.update_secret(v_id, v_tok); end if;
  return jsonb_build_object('ok', true);
end; $$;

create or replace function public.gp_tg_status()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare c public.gp_pengaturan;
begin
  if not public.is_admin() then raise exception 'Hanya admin.'; end if;
  select * into c from public.gp_pengaturan where id = 1;
  return jsonb_build_object('token_ada', public.gp_tg_token() is not null, 'chat_id', c.tg_chat_id, 'chat_nama', c.tg_chat_nama,
    'aktif', c.tg_aktif, 'ingat_jam', c.tg_ingat_jam,
    'terakhir', (select jsonb_agg(x) from (select dibuat_at, jenis, left(pesan, 80) pesan from public.gp_tg_log order by id desc limit 5) x));
end; $$;

-- Cari grup: minta getUpdates (asinkron), lalu baca hasilnya dengan gp_tg_hasil(req)
create or replace function public.gp_tg_cari_grup()
returns bigint language plpgsql security definer set search_path to '' as $$
declare v_tok text := public.gp_tg_token();
begin
  if not public.is_admin() then raise exception 'Hanya admin.'; end if;
  if v_tok is null then raise exception 'Simpan token bot dulu.'; end if;
  return net.http_get(url := 'https://api.telegram.org/bot' || v_tok || '/getUpdates');
end; $$;

create or replace function public.gp_tg_hasil(p_req bigint)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare r record; v jsonb;
begin
  if not public.is_admin() then raise exception 'Hanya admin.'; end if;
  select status_code, content, error_msg into r from net._http_response where id = p_req;
  if not found then return jsonb_build_object('siap', false); end if;
  if r.status_code is distinct from 200 then
    return jsonb_build_object('siap', true, 'error', coalesce(r.error_msg, 'Telegram menolak (kode ' || r.status_code || '). Cek token bot.'));
  end if;
  select coalesce(jsonb_agg(distinct jsonb_build_object('id', (c ->> 'id'), 'nama', coalesce(c ->> 'title', c ->> 'first_name'), 'tipe', c ->> 'type')), '[]')
    into v
    from jsonb_array_elements(r.content::jsonb -> 'result') u,
         lateral (select coalesce(u -> 'message' -> 'chat', u -> 'my_chat_member' -> 'chat') c) x
    where c is not null and c ->> 'type' in ('group', 'supergroup');
  return jsonb_build_object('siap', true, 'grup', v);
end; $$;

create or replace function public.gp_tg_set_grup(p_chat text, p_nama text, p_aktif boolean default true, p_ingat_jam int default 4)
returns jsonb language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'Hanya admin.'; end if;
  update public.gp_pengaturan set tg_chat_id = nullif(btrim(coalesce(p_chat, '')), ''), tg_chat_nama = nullif(btrim(coalesce(p_nama, '')), ''),
    tg_aktif = coalesce(p_aktif, true), tg_ingat_jam = greatest(1, least(48, coalesce(p_ingat_jam, 4)))
    where id = 1;
  return jsonb_build_object('ok', true);
end; $$;

create or replace function public.gp_tg_tes()
returns bigint language plpgsql security definer set search_path to '' as $$
declare v bigint;
begin
  if not public.is_admin() then raise exception 'Hanya admin.'; end if;
  v := public.gp_tg_kirim('✅ <b>Tes notifikasi GP</b>' || chr(10) || 'Bot WM Admin terhubung ke grup ini. Notifikasi GP baru, proses, cetak & pengingat akan muncul di sini.', 'tes');
  if v is null then raise exception 'Belum bisa kirim: cek token bot & grup.'; end if;
  return v;
end; $$;

revoke all on function public.gp_tg_set_token(text), public.gp_tg_status(), public.gp_tg_cari_grup(), public.gp_tg_hasil(bigint),
  public.gp_tg_set_grup(text, text, boolean, int), public.gp_tg_tes() from public, anon;
grant execute on function public.gp_tg_set_token(text), public.gp_tg_status(), public.gp_tg_cari_grup(), public.gp_tg_hasil(bigint),
  public.gp_tg_set_grup(text, text, boolean, int), public.gp_tg_tes() to authenticated;

-- ---------- Pesan per perubahan status GP ----------
create or replace function public.gp_tg_info(h public.gp_header)
returns text language sql stable security definer set search_path to '' as $$
  select '<b>' || public.gp_tg_esc(h.no_gp || case when h.revisi > 0 then '-R' || h.revisi else '' end) || '</b>'
    || ' · ' || public.gp_tg_esc(coalesce(h.dibuat_nama, h.kode))
    || chr(10) || public.gp_tg_esc(coalesce(h.customer, '–')) || coalesce(' · ' || public.gp_tg_esc(nullif(h.project_code, '')), '')
    || coalesce(chr(10) || 'PO ' || public.gp_tg_esc(nullif(btrim(h.no_po), '')), '')
    || coalesce(chr(10) || 'Deadline ' || to_char(h.deadline, 'DD-MM-YYYY'), '');
$$;

create or replace function public.gp_header_tg()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_oleh text; v_url text; v_txt text; v_jenis text;
begin
  select nama into v_oleh from public.profiles where id = (select auth.uid());
  select app_url into v_url from public.gp_pengaturan where id = 1;
  if new.status is distinct from old.status then
    v_jenis := new.status;
    v_txt := case new.status
      when 'Diajukan' then '🔔 <b>GP baru diajukan</b> — mohon diproses Tim Admin'
      when 'Diproses Admin' then '✅ GP diproses ' || public.gp_tg_esc(coalesce(v_oleh, 'Tim Admin'))
      when 'Dicetak' then '🖨 GP dicetak ' || public.gp_tg_esc(coalesce(v_oleh, 'Tim Admin')) || ', menunggu tanda tangan'
      when 'Signed' then '✍️ GP sudah ditandatangani lengkap, siap diserahkan ke Finance'
      when 'Diserahkan Finance' then '📥 GP diterima Finance (' || public.gp_tg_esc(coalesce(new.penerima_finance, v_oleh, 'Finance')) || ')'
      when 'Batal' then '⛔ GP dibatalkan ' || public.gp_tg_esc(coalesce(v_oleh, ''))
      when 'Draft' then case when old.status in ('Diajukan', 'Diproses Admin') then '↩️ GP dikembalikan ke PIC oleh ' || public.gp_tg_esc(coalesce(v_oleh, 'Tim Admin')) || ' untuk diperbaiki' end
    end;
  elsif new.dibuat_admin is not null and old.dibuat_admin is null and new.status = 'Draft' then
    v_jenis := 'atas_nama';
    v_txt := '✍️ GP dibuatkan ' || public.gp_tg_esc(new.dibuat_admin) || ' atas nama ' || public.gp_tg_esc(coalesce(new.dibuat_nama, new.kode)) || ' — menunggu persetujuan PIC';
  end if;
  if v_txt is null then return null; end if;
  if new.status = 'Diajukan' and new.ttd_iam_manual then v_txt := v_txt || chr(10) || '<i>tanpa TTD digital (IAM tanda tangan fisik)</i>'; end if;
  perform public.gp_tg_kirim(v_txt || chr(10) || public.gp_tg_info(new) || chr(10) || '<a href="' || v_url || '">Buka WM Admin</a>', v_jenis, new.id);
  return null;
exception when others then
  return null; -- notifikasi tidak boleh menggagalkan penyimpanan GP
end; $$;
revoke all on function public.gp_header_tg() from public, anon, authenticated;

drop trigger if exists gp_header_tg on public.gp_header;
create trigger gp_header_tg after update of status, dibuat_admin on public.gp_header
  for each row execute function public.gp_header_tg();

-- ---------- Pengingat (pg_cron, tiap 30 menit jam kerja) ----------
create or replace function public.gp_tg_pengingat()
returns void language plpgsql security definer set search_path to '' as $$
declare c public.gp_pengaturan; v_list text; v_ids bigint[];
begin
  select * into c from public.gp_pengaturan where id = 1;
  if c.tg_chat_id is null or not c.tg_aktif then return; end if;
  -- 1) GP diajukan tapi belum diproses lebih dari N jam
  select string_agg('• ' || public.gp_tg_esc(h.no_gp) || ' · ' || public.gp_tg_esc(coalesce(h.dibuat_nama, h.kode)) || ' · '
           || public.gp_tg_esc(coalesce(h.customer, '–')) || ' (' || floor(extract(epoch from now() - h.tgl_diajukan) / 3600) || ' jam)', chr(10) order by h.tgl_diajukan),
         array_agg(h.id)
    into v_list, v_ids
    from public.gp_header h
    where h.status = 'Diajukan' and h.tgl_diajukan < now() - make_interval(hours => c.tg_ingat_jam)
      and (h.tg_ingat_at is null or h.tg_ingat_at < now() - make_interval(hours => c.tg_ingat_jam));
  if v_list is not null then
    perform public.gp_tg_kirim('⏰ <b>Pengingat: GP belum diproses</b>' || chr(10) || v_list || chr(10) || '<a href="' || c.app_url || '">Buka WM Admin</a>', 'pengingat');
    update public.gp_header set tg_ingat_at = now() where id = any (v_ids);
  end if;
  -- 2) deadline besok / hari ini tapi GP belum dicetak (sekali per hari, jam 08.xx WIB)
  if extract(hour from now() at time zone 'Asia/Jakarta') = 8 and extract(minute from now() at time zone 'Asia/Jakarta') < 30 then
    select string_agg('• ' || public.gp_tg_esc(h.no_gp) || ' · ' || public.gp_tg_esc(coalesce(h.customer, '–')) || ' · deadline ' || to_char(h.deadline, 'DD-MM') || ' · ' || h.status, chr(10) order by h.deadline)
      into v_list
      from public.gp_header h
      where h.status in ('Draft', 'Diajukan', 'Diproses Admin') and h.deadline <= (now() at time zone 'Asia/Jakarta')::date + 1;
    if v_list is not null then
      perform public.gp_tg_kirim('📅 <b>Deadline dekat, GP belum dicetak</b>' || chr(10) || v_list || chr(10) || '<a href="' || c.app_url || '">Buka WM Admin</a>', 'deadline');
    end if;
  end if;
end; $$;
revoke all on function public.gp_tg_pengingat() from public, anon, authenticated;

-- Senin–Sabtu 08.00–17.30 WIB (= 01.00–10.30 UTC)
select cron.unschedule(jobid) from cron.job where jobname = 'gp-telegram-pengingat';
select cron.schedule('gp-telegram-pengingat', '*/30 1-10 * * 1-6', 'select public.gp_tg_pengingat()');
