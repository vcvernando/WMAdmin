# WM Admin — Selling PO

Dashboard **Selling PO** (pengganti tab *Selling PO* & *Selling PO - Aktif* di Google Sheet
"Update Penjualan COS : Daily"). Static site di Vercel, **Supabase adalah data utama** (sync dari Google Sheet sudah dimatikan).

## Fitur
- Login (username atau email) & Register (Nama, Email, Telepon, Password min. 6 karakter). Akun baru **menunggu persetujuan admin**;
  admin melihat banner + angka di tombol **✅ Approve Akun**, lalu klik Approve/Tolak (fungsi `admin_set_user`). Approve sekaligus mengonfirmasi email akun
- Layout 16:9: satu layar penuh tanpa scroll halaman (tabel & reminder scroll di dalam kartunya sendiri)
- **Reminder Pengiriman**: target kirim otomatis = *Request date + 5 hari kerja* (Senin–Jumat; libur nasional belum dihitung).
  Target boleh dimundurkan lewat Edit hanya dengan *Alasan belum bisa dikirim*. Kotak: Terlambat / Hari ini / H-1..H-3 / Ditunda (ada alasan).
  Reminder aktif sampai *Ceklis Selesai* dicentang (PO canceled tidak diingatkan)
- Kolom Aksi: View, Edit (semua akun disetujui), **✔ Selesai** (muncul untuk PO yang sudah *Terkirim* tapi belum dicentang; langsung mencentang Ceklis Selesai tanpa membuka form, dengan konfirmasi bila No PO/COS/No. GP belum lengkap), Hapus (khusus admin); tombol ＋ Tambah PO
- **🔑 Password** (semua pengguna): ganti password sendiri; wajib isi password sekarang, password baru min. 8 karakter berisi huruf & angka
- **⚙ Tampilan** (tab Daftar PO): pilih kolom tabel (Request date, Request by, Customer, COS/GP, Progres, Target kirim, Status, Umur; No PO wajib)
  dan bagian dashboard (KPI, Filter, panel Reminder, legenda). Pilihan disimpan per browser; Progres/Notes default tampil hanya di layar >= 1440px
- KPI: Total aktif, Belum ada COS, Belum posting COS, Belum ada No. GP, Perlu cek, Dicentang belum lengkap, Umur > 30 hari, Total PO (klik = filter)
- Mini pie chart: Status, Request by, Kelengkapan dokumen; bar chart PO per bulan (klik = filter)
- Pencarian teks di semua kolom (tekan `/` untuk fokus ke kotak cari)
- Filter: tampilan (Aktif/Semua/Selesai), status, request by, customer, bulan, rentang tanggal, chip (Belum ada COS, Belum posting COS, Belum ada No. GP, Unit indent, Perlu cek, Umur > 30 hari)
- Ringkasan per Request by (ikut filter, klik baris = filter)
- Tabel lengkap dengan sort per kolom, warna baris seperti sheet, detail per PO (klik baris)
- Print (A4 landscape, mencetak sesuai filter) dan export CSV

## Menu & hak akses per akun
- **Sidebar kiri** (bisa diciutkan jadi ikon, tersimpan per browser; di HP jadi menu ☰): Operasional (Selling PO, COS Retur),
  Pembelian & Finance (PO Pembelian & Bayar, GP Calculation), Admin (👥 Kelola Akun & Akses + angka akun menunggu). Profil, Ganti password, Keluar di bawah.
  Menu hanya menampilkan modul yang boleh dibuka akun tersebut; label **lihat** = akses baca saja (tombol tambah/edit disembunyikan, badge 👁 Hanya lihat).
- **👥 Kelola Akun & Akses** (admin): KPI akun, tab Menunggu/Aktif/Ditolak/Semua, pencarian. Penjelasan hak akses ada langsung di pengaturan tiap akun (tooltip tombol —/Lihat/Edit, rincian kemampuan kategori GP). Per akun:
  - Hak akses modul Selling PO / COS Retur / PO Pembelian & Bayar / Budget Stok: **— / Lihat / Edit** (+ preset), disimpan di `profiles.akses` lewat `admin_set_akses`.
  - Kategori **GP Calculation** sesuai matriks hak akses GP: **HS · ADV** (pembuat + HPP), **MRP** (pembuat tanpa HPP), **Tim Admin**; plus kode GP.
  - Approve (menyimpan akses dulu), Tolak / Nonaktifkan, Jadikan admin / user.
- RLS per modul memakai `akses_modul(modul, edit)` (migrasi `20261201010000_akses_modul.sql`). Akun yang sudah disetujui sebelum migrasi
  otomatis mendapat Edit di semua modul; akun baru mulai tanpa akses sampai diatur admin. Hapus data tetap khusus admin.

## Aturan status (sama dengan logika tab "Selling PO - Aktif")
| Status | Kondisi |
|---|---|
| Canceled | sudah dicentang dan dokumen lengkap, **serta** ada kata "Cancel" di COS/Posting COS/GP/progres/notes (PO cancel yang belum dicentang tetap dihitung aktif, sama seperti sheet) |
| Selesai | Ceklis admin ✔ dan No PO, COS, No. GP terisi |
| Dicentang belum lengkap | Ceklis ✔ tapi No PO/COS/No. GP kosong (baris merah) |
| Belum ada COS | belum dicentang, COS kosong / "BELUM ADA COS" |
| Belum ada No. GP | belum dicentang, No. GP kosong |
| Proses | belum dicentang, dokumen lengkap |

"Non GP", "-", "tidak ada nomer GP" dihitung sebagai No. GP terisi.

Format Request Date yang dikenali saat sync: `11 Jul 2025` / `1 Agu 2026`, `11/07/2025` (hari/bulan/tahun), `2025-07-11`.
Format lain disimpan sebagai tanggal kosong (PO tidak punya umur dan tidak masuk grafik per bulan).

## Struktur
```
public/            # file yang di-deploy (index.html, app.js, purchase.js, tracker.js, gp.js, gp-parse.js, styles.css, config.js)
supabase/migrations/  # skema tabel, fungsi ingest email + RLS
vercel.json
```

## Keamanan (RLS)
| Siapa | selling_po | profiles |
|---|---|---|
| Belum login (anon) | tidak bisa apa-apa | tidak bisa apa-apa |
| Login, status *pending/rejected* | tidak bisa membaca | hanya profil sendiri |
| Login, *approved* (user) | baca, tambah, edit | hanya profil sendiri |
| Login, *approved* (admin) | baca, tambah, edit, **hapus** | semua; setujui/tolak, ubah peran |

Akun username (mis. `admin`) memakai email sintetis `<username>@wmadmin.local` (lihat `USERNAME_DOMAIN` di `public/config.js`).
Fungsi `sync_selling_po` sekarang selalu gagal dengan pesan "sync dinonaktifkan" agar job lama tidak menimpa data.

## Alur data dari email
```
Outlook -> macro log CSV (laptop) -> tugas terjadwal Cowork "Update PO Penjualan -> Supabase"
        -> public.ingest_selling_po() -> Supabase (data utama) -> dashboard
```
Prompt tugas & cara membuatnya: [`docs/tugas-email-ke-supabase.md`](docs/tugas-email-ke-supabase.md).
Waktu email terakhir yang diproses disimpan di `sync_log.email_terakhir` (pengganti tab "Log Proses").

`ingest_selling_po(rows, source, email_terakhir, catatan)` hanya menambah PO baru dan mengisi kolom yang masih kosong.
Isian dashboard, Ceklis Selesai, target kirim, dan alasan tidak pernah ditimpa; PO yang dihapus admin (`selling_po_deleted`)
tidak diimpor ulang; data dari email tanpa No PO yang jelas ditolak (dilaporkan "perlu cek") agar tidak ganda.
Fungsi ini tidak bisa dipanggil dari browser.

## Peringatan COS / PO double (tab 📦 Selling PO)
Dashboard menandai **⚠ Double?** (KPI *Kemungkinan double*, chip filter, baris merah muda) bila:
- No PO yang sama tercatat di lebih dari satu baris;
- satu nomor COS (IH-SOTP/SONP-…) atau nomor posting COS (IH-SITP-…) dipakai lebih dari satu PO;
- satu baris berisi lebih dari satu nomor COS (1 PO dengan 2 COS).
Saat Tambah/Edit PO, admin diperingatkan sebelum menyimpan No PO / COS yang sudah dipakai. Bila memang bukan double
(mis. 1 PO dikirim bertahap dengan 2 GP), buka View → **Sudah dicek, bukan double** (kolom `cek_double_ok`, berlaku untuk baris-baris terkait).

## Laporan Excel
Tombol **⬇ Excel** di setiap tab mengunduh `.xlsx` sesuai filter yang sedang aktif (tanggal sebagai tanggal Excel, auto-filter, judul & waktu ekspor):
Selling PO (+ sheet *Cek Double*), PO Pembelian & Bayar (+ sheet *Tagihan*), COS Retur. Library SheetJS dimuat saat tombol diklik.

## PO Pembelian & Bayar (tab 🧾)
Gabungan tracker PO Principal + pembayaran vendor: satu baris = satu PO ke principal/vendor, beserta tagihan & jadwal bayarnya
(satu PO bisa punya beberapa tagihan: barang, freight, surveyor, bea cukai). Tagihan otomatis ditautkan ke PO lewat No PO (`find_po_id`).
- **PO internal** (KIM, ABCD, ISI, Servisindo/ISS; atau vendor yang ditandai internal di 🏢) = potong-potongan antar company, TOP 30,
  **disembunyikan default** & tanpa peringatan. Lihat lewat filter *PO internal* / *Semua PO*.
- **Termin** per PO / vendor / tagihan: `TOP`, `CBD`, `Exwork`, `DP`. Vendor eksternal yang termin-nya belum diisi dianggap CBD (tanda `CBD?`).
  - **CBD / Exwork**: bayar sebelum barang dikirim/diambil. Begitu PI/invoice diterima → wajib diajukan; rencana bayar = Kamis minggu berikutnya
    setelah PI diterima. Faktur/SJ tidak dipersyaratkan. PO berstatus PO Dikirim / Konfirmasi Principal / Pembayaran dengan tagihan belum lunas
    = **Tertahan bayar (CBD)**.
  - **TOP**: jatuh tempo = tanggal dasar (default barang diterima gudang) + TOP → Kamis terdekat; paling cepat Kamis minggu berikutnya setelah
    dokumen fisik lengkap (invoice + faktur pajak + surat jalan).
- **Auto update** (trigger database, berlaku untuk dashboard & tugas email):
  - TOP (hari) diisi tapi termin kosong → termin **TOP** (di tagihan maupun PO).
  - Termin/TOP **PO diubah** → tagihan yang belum dibayar & masih mengikuti nilai lama PO ikut berubah.
    Termin/TOP **diisi di tagihan** → termin/TOP PO yang masih kosong ikut terisi.
  - Status tagihan ikut tanggal: *Tgl dibayar* → Dibayar; *Tgl diajukan* → Diajukan; *Rencana bayar* (dari finance, setelah diajukan) → Dijadwalkan.
    Hanya saat tanggalnya baru diisi/diubah, jadi status yang diubah manual tidak dipaksa balik.
  - Cegah dobel: No invoice yang sudah ada → form menawarkan membuka tagihan lama (isian baru dipindahkan ke sana);
    nominal sama di PO yang sama / nomor invoice mirip (akhiran -01, /002) → konfirmasi dulu.
- Peringatan: Tertahan bayar (CBD), Terlewat / lewat jatuh tempo, Siap belum diajukan, Dokumen belum lengkap, Bayar minggu ini, Perlu cek,
  > 7 hari tanpa update, Siap dicentang selesai (status akhir & semua tagihan lunas). Jadwal bayar dilihat lewat KPI / chip (Bayar minggu ini, Terlewat, Siap belum diajukan); panel kanan Jadwal Bayar sudah dihapus.
- Data dari email: `ingest_po_principal()` + `set_po_termin()` (docs/tugas-email-po-principal-retur.md, Prompt A) dan
  `ingest_payment_requests()` (docs/tugas-email-pembayaran.md).

## GP Calculation (tab 🧮)
Pengganti file *Form GP Call*. Alur: **Draft** (pembuat) → **Diajukan** → **Diproses Admin** → **Dicetak** → **Proses TTD** (DGM/GM → Director)
→ **Signed** → **Diserahkan Finance**. GP yang sudah dicetak dan diubah Tim Admin otomatis menjadi revisi `-R1`, `-R2` (versi lama disimpan di `gp_versi`)
dan perlu dicetak, ditandatangani, serta diserahkan ulang. **Batal** tetap tercatat; nomor tidak dipakai ulang.
- **Peran** (✅ Approve Akun → kolom *GP Calculation*): kode GP (HS/ADV/MRP), *Pembuat* atau *Tim Admin*, dan izin **HPP**.
  Admin WM Admin otomatis Tim Admin. Tab GP hanya tampil untuk admin dan akun yang diberi peran GP.
- **Admin / Tim Admin** bisa membuat GP untuk PIC lain (pilihan *Dibuat untuk (PIC)*; nomor mengikuti kode PIC, PIC tetap tercatat sebagai pembuat) dan mengedit semua GP.
- **Pembuat hanya melihat GP dengan kode sales-nya** (mis. HS); Tim Admin & admin melihat semua. Akses GP diatur di 👥 Kelola Akun → baris *🧮 GP Calculation* (kategori + kode sales).
- **Nomor otomatis** `GP-<KODE>-<TAHUN>-<NNN>` per pembuat per tahun (`gp_counter`, fungsi `gp_simpan`); 2026 lanjut dari HS 107, ADV 016, MRP 018.
- **Password HPP**: HPP (`gp_item_hpp`, `gp_line_hpp`, `gp_versi`) hanya terbaca lewat RLS `gp_hpp_terbuka()`, yaitu akun berizin HPP yang sudah
  memasukkan password HPP (berlaku 8 jam, bisa diubah; 5x salah = dikunci 15 menit; terkunci lagi saat Keluar). Password dibuat/diganti admin
  (🔒 Password HPP); mengganti password mengunci HPP di semua akun. Akun tanpa izin HPP (MRP) tidak menerima angka HPP sama sekali:
  kolom HPP estimate & laba kotor diisi Tim Admin.
- **HPP estimate** = **Unit Cost** di item list (harga average). Bila Unit Cost kosong / ≤ Rp 1: rata-rata stok item ledger (Σ Cost Amount Remaining ÷ Σ Remaining Quantity), lalu average ledger terakhir.
  Barang tanpa stok diisi manual. HPP disimpan per baris GP (snapshot), jadi unggahan berikutnya tidak mengubah GP lama.
- **⬆ Unggah data** (Tim Admin): satu file Excel berisi item list dan/atau item ledger, dikenali dari judul kolom. Pratinjau dulu, lalu simpan.
  Item list di-upsert per No. Item; item ledger **mengganti** seluruh data stok & HPP (file tidak disimpan, riwayat di `gp_unggah_log`).
- **Biaya**: ongkir per tujuan (38 tujuan, Jabodetabek terpisah) dengan berat aktual vs berat volume vs minimum charge; packing kayu =
  volume peti × tarif acuan per m³ (min. per peti); asuransi 0,2% × DPP min. Rp 60.000; **Jabodetabek tanpa packing kayu & asuransi** (berat karton).
  Batas **laba bersih (setelah semua biaya) ÷ DPP < 10%** ditandai *ajukan ke CEO*. Semua angka ada di ⚙ Pengaturan (`gp_pengaturan`).
  Biaya pengiriman bisa diubah manual (↺ kembali ke hitungan sistem) dan bisa ditandai **ongkir ditanggung pembeli**: angkanya tetap tercatat di GP tapi tidak mengurangi laba.
  Packing kayu & asuransi bisa dicentang/tidak. Dasar asuransi = DPP barang saja: baris jasa, teskom, lisensi, langganan, instalasi tidak dihitung.
- **Cetak**: PDF A4 landscape 1 lembar (diperkecil otomatis bila perlu; hanya GP dengan barang sangat banyak yang lebih dari 1 lembar), hanya Tim Admin dengan HPP terbuka.
- Migrasi: `supabase/migrations/20261130010000_gp_calculation.sql`. Logika baca Excel: `public/gp-parse.js`; modul: `public/gp.js`.

## 💰 Budget Stok (Audit Purchasing)
Pantau nilai stok per **minggu / bulan** terhadap **book value** (default Rp 20 M). **Sisa budget belanja = book value − nilai stok**;
bila komitmen PO pembelian yang belum masuk gudang diisi, ditampilkan juga *sisa setelah komitmen*.
- **⬆ Unggah stok**: Excel item ledger (No. Item, Remaining Quantity, Cost Amount Remaining; opsional Location Code) atau item list
  (Inventory × Unit Cost). Lokasi milik entitas lain / titipan bisa dikeluarkan sebelum disimpan. Kategori/merek diambil dari file atau item list GP.
  Disimpan sebagai satu snapshot per tanggal data (total + ringkasan per kategori/merek/lokasi + 300 item terbesar); file tidak disimpan.
- Satu dashboard dengan submenu: **Ringkasan** (grafik, simulasi, catatan audit) · **Rekap periode** · **Kategori** · **Brand** · **Lokasi** · **SKU** · **Naik terbesar**; pilih *Data per* tanggal di kanan.
- Menu terpisah **🔁 Reval HPP** (ikut akses Budget Stok): pilih data & pembanding, filter Reval/Average, brand, cari SKU, unduh Excel.
- Reval HPP tab **🏷 Potensi reval (cut-off)**: daftar SKU berpotensi reval (dari file Revaluasi Stok), KPI potensi / nilai setelah reval / sisa budget setelah reval, plus **📋 Ringkasan revaluasi** (sheet Ringkasan + Catatan & Rekomendasi file Drive: fakta utama, per tahap aging, kategori, brand, sumber aging, lokasi, angka temuan) yang tersimpan di `rincian.reval` tiap unggahan.
- **Pergerakan stok** (Ringkasan): tiap unggahan baru dibandingkan dengan data sebelumnya per SKU → stok masuk (pembelian/barang baru, memakai budget), stok keluar (penjualan/pemakaian, membebaskan budget), perubahan HPP (reval/average), dan perubahan potensi reval.
- Tab **🎯 Budget brand**: budget per brand (tabel `budget_brand`, diisi akun akses Edit) + kalkulator *Rencana beli*; urut nilai stok terbesar → terkecil, status Aman / Waspada (≥ ambang) / Lewat budget, peringatan bila rencana PO membuat brand atau total stok melewati budget/book value.
- File **Revaluasi_Stok_IVP** (Google Drive) bisa langsung diunggah: sheet "Data Stok & Reval" dipakai, kolom *Qty Stok Efektif / Nilai Buku Efektif / Potensi Reval Efektif* (sudah dikurangi penjualan) diutamakan, tanggal data dibaca dari isi file. KPI menampilkan potensi reval & sisa budget setelah reval.
- Semua SKU per snapshot disimpan di `budget_item` (migrasi `20261214020000_budget_item.sql`). Tab rincian:
  **Brand** (Manufacturer Code: nilai, jumlah SKU, porsi, perubahan vs snapshot sebelumnya; klik = SKU brand itu),
  **SKU** (cari No. item / Search Description + filter brand; klik SKU = riwayat qty, nilai & HPP/unit per snapshot),
  **Reval** (SKU yang HPP/unit-nya berubah vs snapshot sebelumnya + dampaknya ke nilai stok; *Reval* = qty sama tapi HPP berubah, *Average* = HPP berubah karena barang masuk/keluar).
- **＋ Input manual**: nilai stok tanpa file. Komitmen & catatan bisa diubah dari tabel rekap.
- Grafik tren vs garis book value & ambang waspada (default 90%), rekap per periode, rincian per kategori/merek/lokasi, *naik terbesar* vs snapshot sebelumnya,
  **simulasi pembelian** (sisa budget bila PO baru diterbitkan) dan catatan audit (over budget, data basi, perkiraan budget habis).
- Status: Aman / Waspada (≥ ambang) / Over budget. **⚙ Book value** & hapus snapshot khusus admin. Akses modul `budget` (Lihat/Edit) di 👥 Kelola Akun.
- Migrasi: `supabase/migrations/20261214010000_budget_stok.sql`; modul: `public/budget.js`.

## COS Retur (tab ↩)
Pengganti tab COS Retur di Google Sheet "Tracker PO Principal & COS Retur" (data awal: 33 retur).
- Setiap kasus retur dipantau sampai dicentang **✔ Selesai**. Perlu perhatian: Perlu Cek, Pending, > 7 hari tanpa update,
  status akhir yang belum dicentang. Filter tindakan, pencarian, CSV, Tambah/Edit/View, Hapus (admin).
- Data dari email: `ingest_cos_retur()` (docs/tugas-email-po-principal-retur.md, Prompt B). W disimpan di `tracker_sync_log`.
