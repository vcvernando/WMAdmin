# Update HPP estimate otomatis (Google Apps Script)

Setiap **Senin ±11.00 WIB** (cadangan ±14.00) script mengambil file `Item List IVP ADMKT …xlsx` terbaru
dari folder Drive, lalu memperbarui Unit Cost / HPP estimate di menu GP Calc — sama seperti upload manual.

- File yang sudah pernah diproses dilewati.
- Bila belum ada file baru (umur > 4 hari) sampai jadwal 14.00 → email pemberitahuan.
- Berhasil / gagal → email ringkasan ke pemilik script.

## Pasang (sekali, ±5 menit)
1. Buka https://script.google.com → **New project**, beri nama `WM Admin – HPP otomatis`.
2. Hapus isi `Code.gs`, tempel seluruh isi `auto-item-list.gs`.
3. Menu kiri **Services (+)** → pilih **Drive API** → Add.
4. ⚙️ **Project Settings**:
   - Time zone: `(GMT+07:00) Jakarta`
   - **Script Properties → Add**: `WM_TOKEN` = token dari admin WM Admin.
5. Pilih fungsi `pasangJadwal` → **Run** → izinkan akses (Drive, email, koneksi luar).
6. Uji sekali: pilih `updateHppMingguan` → **Run**, cek **Execution log** dan email.

## Keamanan
- Token hanya disimpan di Script Properties akun Anda; database hanya menyimpan hash bcrypt-nya.
- Fungsi `gp_unggah_item_auto` hanya bisa *menulis* item list; tidak bisa membaca HPP.
- Ganti token: admin menjalankan SQL di Supabase
  `update gp_auto_token set hash = extensions.crypt('<token baru>', extensions.gen_salt('bf',10)) where id=1;`
  lalu perbarui `WM_TOKEN` di Script Properties.
- Matikan otomatisasi: hapus trigger di menu ⏰ **Triggers** Apps Script, atau `delete from gp_auto_token;`.
