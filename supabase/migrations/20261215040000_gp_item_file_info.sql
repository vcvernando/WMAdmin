-- Info file item list terakhir (nama file, pengunggah) untuk ditampilkan di dashboard GP.
alter table public.gp_pengaturan add column if not exists item_file text, add column if not exists item_oleh text, add column if not exists item_diunggah_at timestamptz;
create or replace function public.gp_log_item_info() returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.jenis = 'item' then
    update public.gp_pengaturan set item_file = new.nama_file, item_oleh = new.diunggah_nama, item_diunggah_at = now() where id = 1;
  end if;
  return new;
end; $$;
drop trigger if exists gp_log_item_info on public.gp_unggah_log;
create trigger gp_log_item_info after insert on public.gp_unggah_log for each row execute function public.gp_log_item_info();
update public.gp_pengaturan p set item_file = l.nama_file, item_oleh = l.diunggah_nama, item_diunggah_at = l.created_at
from (select * from public.gp_unggah_log where jenis = 'item' order by id desc limit 1) l where p.id = 1;
