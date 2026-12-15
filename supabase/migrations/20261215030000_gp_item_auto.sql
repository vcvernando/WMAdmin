-- Update HPP estimate (Unit Cost item list) otomatis dari Google Drive lewat Apps Script.
-- Akses pakai token rahasia: hanya hash bcrypt yang disimpan di database. Tanpa token yang cocok, fungsi menolak.
create table if not exists public.gp_auto_token (
  id smallint primary key default 1 check (id = 1),
  hash text not null,
  dibuat_at timestamptz not null default now(),
  terakhir_pakai timestamptz
);
alter table public.gp_auto_token enable row level security; -- tanpa policy: tidak bisa dibaca dari aplikasi/anon

create or replace function public.gp_unggah_item_auto(p_token text, p_rows jsonb, p_nama_file text, p_tanggal date)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_hash text; v_baru int; v_ubah int; v_uc int;
begin
  select hash into v_hash from public.gp_auto_token where id = 1;
  if v_hash is null or extensions.crypt(coalesce(p_token, ''), v_hash) <> v_hash then
    perform pg_sleep(1);
    raise exception 'Token tidak valid.';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) < 50 then
    raise exception 'Data item list terlalu sedikit (%), dibatalkan.', coalesce(jsonb_array_length(p_rows), 0);
  end if;
  if exists (select 1 from public.gp_unggah_log where jenis = 'item' and nama_file = p_nama_file) then
    return jsonb_build_object('lewati', true, 'pesan', 'File ini sudah pernah diproses.');
  end if;

  with x as (
    select distinct on (btrim(r.no)) btrim(r.no) as no, nullif(btrim(r.search_desc), '') as search_desc, nullif(btrim(r.deskripsi), '') as deskripsi,
      nullif(btrim(r.kategori), '') as kategori, nullif(btrim(r.merek), '') as merek, nullif(btrim(r.satuan), '') as satuan
    from jsonb_to_recordset(p_rows) as r(no text, search_desc text, deskripsi text, kategori text, merek text, satuan text)
    where nullif(btrim(r.no), '') is not null
  ), up as (
    insert into public.gp_item as i (no, search_desc, deskripsi, kategori, merek, satuan, diperbarui_at)
    select no, search_desc, deskripsi, kategori, merek, satuan, now() from x
    on conflict (no) do update set search_desc = excluded.search_desc, deskripsi = excluded.deskripsi, kategori = excluded.kategori,
      merek = excluded.merek, satuan = excluded.satuan, diperbarui_at = now()
    returning (xmax = 0) as baru
  ) select count(*) filter (where baru), count(*) filter (where not baru) into v_baru, v_ubah from up;

  with u as (
    select distinct on (btrim(r.no)) btrim(r.no) as no, r.unit_cost
    from jsonb_to_recordset(p_rows) as r(no text, unit_cost numeric)
    where nullif(btrim(r.no), '') is not null and r.unit_cost is not null
  ), ins as (
    insert into public.gp_item_acuan as a (item_no, unit_cost, diperbarui_at)
    select no, case when unit_cost > 1 then unit_cost end, now() from u
    on conflict (item_no) do update set unit_cost = excluded.unit_cost, diperbarui_at = now()
    returning 1
  ) select count(*) into v_uc from ins;

  update public.gp_pengaturan set item_tanggal = coalesce(p_tanggal, current_date) where id = 1;
  update public.gp_auto_token set terakhir_pakai = now() where id = 1;
  insert into public.gp_unggah_log (jenis, tanggal_data, nama_file, jumlah, ringkasan, diunggah_nama)
  values ('item', p_tanggal, p_nama_file, v_baru + v_ubah, jsonb_build_object('baru', v_baru, 'diperbarui', v_ubah, 'unit_cost', v_uc, 'otomatis', true), 'Auto (Google Drive)');
  return jsonb_build_object('baru', v_baru, 'diperbarui', v_ubah, 'unit_cost', v_uc);
end; $$;

revoke all on function public.gp_unggah_item_auto(text, jsonb, text, date) from public;
grant execute on function public.gp_unggah_item_auto(text, jsonb, text, date) to anon, authenticated;
