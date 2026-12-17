-- Telegram GP diringkas: hanya Diajukan, Dicetak, Diterima Finance, Revisi, Diterima Finance (revisi),
-- dan pengingat bila GP Diajukan belum diproses lebih dari 3 JAM KERJA (Senin–Jumat 08.00–17.00 WIB).

-- Jumlah jam kerja (Sen–Jum 08.00–17.00 WIB) antara dua waktu
create or replace function public.gp_jam_kerja(p_dari timestamptz, p_sampai timestamptz)
returns numeric language sql stable set search_path to '' as $$
  with w as (select p_dari at time zone 'Asia/Jakarta' a, p_sampai at time zone 'Asia/Jakarta' b)
  select coalesce(sum(greatest(0, extract(epoch from least(w.b, d + time '17:00') - greatest(w.a, d + time '08:00')) / 3600)), 0)::numeric
  from w, generate_series(w.a::date, w.b::date, interval '1 day') d
  where extract(isodow from d) between 1 and 5 and w.b > w.a;
$$;

update public.gp_pengaturan set tg_ingat_jam = 3 where id = 1;
alter table public.gp_pengaturan alter column tg_ingat_jam set default 3;

create or replace function public.gp_header_tg()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_oleh text; v_url text; v_txt text; v_jenis text;
begin
  select nama into v_oleh from public.profiles where id = (select auth.uid());
  select app_url into v_url from public.gp_pengaturan where id = 1;
  if new.revisi > old.revisi then
    v_jenis := 'revisi';
    v_txt := '📝 <b>GP direvisi menjadi R' || new.revisi || '</b> oleh ' || public.gp_tg_esc(coalesce(v_oleh, 'Tim Admin')) || ' — perlu dicetak &amp; ditandatangani ulang';
  elsif new.status is distinct from old.status then
    v_jenis := new.status;
    v_txt := case new.status
      when 'Diajukan' then '🔔 <b>GP baru diajukan</b> — mohon diproses Tim Admin'
      when 'Dicetak' then '🖨 <b>GP dicetak</b> oleh ' || public.gp_tg_esc(coalesce(v_oleh, 'Tim Admin')) || case when new.revisi > 0 then ' (revisi R' || new.revisi || ')' else '' end
      when 'Diserahkan Finance' then '📥 <b>GP diterima Finance' || case when new.revisi > 0 then ' (revisi R' || new.revisi || ')' else '' end || '</b> — '
        || public.gp_tg_esc(coalesce(new.penerima_finance, v_oleh, 'Finance'))
    end;
  end if;
  if v_txt is null then return null; end if;
  if new.status = 'Diajukan' and v_jenis = 'Diajukan' and new.ttd_iam_manual then v_txt := v_txt || chr(10) || '<i>tanpa TTD digital (IAM tanda tangan fisik)</i>'; end if;
  perform public.gp_tg_kirim(v_txt || chr(10) || public.gp_tg_info(new) || chr(10) || '<a href="' || v_url || '">Buka WM Admin</a>', v_jenis, new.id);
  return null;
exception when others then
  return null;
end; $$;
revoke all on function public.gp_header_tg() from public, anon, authenticated;

drop trigger if exists gp_header_tg on public.gp_header;
create trigger gp_header_tg after update of status, revisi on public.gp_header
  for each row execute function public.gp_header_tg();

create or replace function public.gp_tg_pengingat()
returns void language plpgsql security definer set search_path to '' as $$
declare c public.gp_pengaturan; v_list text; v_ids bigint[];
begin
  select * into c from public.gp_pengaturan where id = 1;
  if c.tg_chat_id is null or not c.tg_aktif then return; end if;
  select string_agg('• ' || public.gp_tg_esc(h.no_gp) || ' · ' || public.gp_tg_esc(coalesce(h.dibuat_nama, h.kode)) || ' · '
           || public.gp_tg_esc(coalesce(h.customer, '–')) || ' (' || round(public.gp_jam_kerja(h.tgl_diajukan, now()), 1) || ' jam kerja)', chr(10) order by h.tgl_diajukan),
         array_agg(h.id)
    into v_list, v_ids
    from public.gp_header h
    where h.status = 'Diajukan'
      and public.gp_jam_kerja(h.tgl_diajukan, now()) >= c.tg_ingat_jam
      and (h.tg_ingat_at is null or public.gp_jam_kerja(h.tg_ingat_at, now()) >= c.tg_ingat_jam);
  if v_list is not null then
    perform public.gp_tg_kirim('⏰ <b>Pengingat: GP belum diproses &gt; ' || c.tg_ingat_jam || ' jam kerja</b>' || chr(10) || v_list || chr(10) || '<a href="' || c.app_url || '">Buka WM Admin</a>', 'pengingat');
    update public.gp_header set tg_ingat_at = now() where id = any (v_ids);
  end if;
end; $$;
revoke all on function public.gp_tg_pengingat() from public, anon, authenticated;

-- Senin–Jumat 08.00–17.30 WIB (= 01.00–10.30 UTC), tiap 30 menit
select cron.unschedule(jobid) from cron.job where jobname = 'gp-telegram-pengingat';
select cron.schedule('gp-telegram-pengingat', '*/30 1-10 * * 1-5', 'select public.gp_tg_pengingat()');
