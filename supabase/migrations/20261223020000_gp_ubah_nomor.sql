-- Admin bisa mengubah nomor GP yang sudah terbit (mis. salah ketik / dobel).
-- Cek nomor tidak dipakai GP lain, tercatat di riwayat GP; Selling PO ikut ter-update lewat trigger sync.
create or replace function public.gp_ubah_nomor(p_id bigint, p_no text, p_alasan text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_lama text; v_baru text := upper(regexp_replace(btrim(coalesce(p_no, '')), '\s+', '', 'g')); v_nama text;
begin
  if not public.is_admin() then raise exception 'Hanya admin yang bisa mengubah nomor GP.'; end if;
  if nullif(btrim(coalesce(p_alasan, '')), '') is null then raise exception 'Isi alasan perubahan nomor GP.'; end if;
  if v_baru !~ '^[A-Z0-9][A-Z0-9./-]{2,39}$' then raise exception 'Format nomor GP tidak valid (huruf, angka, - . /; 3–40 karakter).'; end if;
  if v_baru ~ '-R[0-9]+$' then raise exception 'Jangan tulis akhiran revisi (-R1, -R2); revisi ditambahkan otomatis.'; end if;
  select no_gp into v_lama from public.gp_header where id = p_id for update;
  if v_lama is null then raise exception 'GP tidak ditemukan.'; end if;
  if v_lama = v_baru then return jsonb_build_object('ok', true, 'sama', true); end if;
  if exists (select 1 from public.gp_header where upper(no_gp) = v_baru and id <> p_id) then
    raise exception 'Nomor % sudah dipakai GP lain.', v_baru;
  end if;
  select coalesce(nullif(nama, ''), 'Admin') into v_nama from public.profiles where id = (select auth.uid());
  update public.gp_header set no_gp = v_baru, updated_at = now(), updated_by = (select auth.uid()) where id = p_id;
  insert into public.gp_log (gp_id, aksi, status, catatan, oleh, oleh_nama)
  select p_id, 'Ubah nomor GP', h.status, v_lama || ' → ' || v_baru || ' · ' || btrim(p_alasan), (select auth.uid()), v_nama
  from public.gp_header h where h.id = p_id;
  return jsonb_build_object('ok', true, 'lama', v_lama, 'baru', v_baru);
end; $$;
revoke all on function public.gp_ubah_nomor(bigint, text, text) from public, anon;
grant execute on function public.gp_ubah_nomor(bigint, text, text) to authenticated;
