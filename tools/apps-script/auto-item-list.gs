/**
 * WM Admin — Update HPP estimate (Unit Cost) otomatis dari Google Drive.
 *
 * Setiap Senin ±11.00 & ±14.00 WIB script ini mencari file "Item List IVP ADMKT …xlsx" terbaru
 * di folder Drive, membaca kolom No. / Search Description / Description / Unit Cost, serta stok
 * (Inventory, Qty. on Sales Order, Qty. on Purch. Order, Qty. On PO Indent) untuk menu Outstanding Unit, lalu
 * mengirimnya ke WM Admin (sama seperti upload manual di menu GP Calc).
 * File yang sudah pernah diproses dilewati, jadi aman dijalankan berkali-kali.
 *
 * PEMASANGAN (sekali saja) — lihat tools/apps-script/README.md
 *   1. Tempel file ini di script.google.com (proyek baru), aktifkan layanan "Drive API".
 *   2. Project Settings → Script Properties → tambah WM_TOKEN = token dari admin (token tidak ditulis di kode).
 *   3. Jalankan pasangJadwal() sekali. Selesai.
 */

const FOLDER_ID = '1hFV_kcwiAbgxUJpv077nprs0Ha1uX1Me';
const NAMA_FILE = /^item list ivp admkt.*\.xlsx$/i;
const MAKS_UMUR_HARI = 4;          // file lebih lama dari ini dianggap "belum ada upload baru"
const SUPABASE_URL = 'https://ojllwkcprvlskoyqzjsq.supabase.co';
const SUPABASE_KEY = 'sb_publishable_NHwnYTdEs5G4F5FXz2Ot4w_hs24rPpt'; // kunci publik (sama dengan di aplikasi)

/** Jalankan sekali: buat jadwal Senin ±11.00 dan ±14.00 WIB (cadangan bila file masuk telat). */
function pasangJadwal() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  [11, 14].forEach((jam) =>
    ScriptApp.newTrigger('updateHppMingguan').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(jam).inTimezone('Asia/Jakarta').create());
  Logger.log('Jadwal terpasang: Senin 11.00 & 14.00 WIB.');
}

function updateHppMingguan() {
  const token = PropertiesService.getScriptProperties().getProperty('WM_TOKEN');
  if (!token) throw new Error('Token belum diisi. Tambahkan Script Property WM_TOKEN di Project Settings.');

  // 1. File item list terbaru
  let file = null;
  const it = DriveApp.getFolderById(FOLDER_ID).getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (!NAMA_FILE.test(f.getName())) continue;
    if (!file || f.getLastUpdated() > file.getLastUpdated()) file = f;
  }
  if (!file) return lapor('Tidak ada file "Item List IVP ADMKT …xlsx" di folder.', true);
  const umur = (Date.now() - file.getLastUpdated().getTime()) / 864e5;
  if (umur > MAKS_UMUR_HARI) return lapor(`Belum ada Item List baru minggu ini. File terakhir: ${file.getName()}.`, isJadwalTerakhir());

  // 2. Konversi sementara ke Google Sheet untuk dibaca
  const tmp = Drive.Files.copy({ name: 'tmp-wmadmin-' + file.getName(), mimeType: MimeType.GOOGLE_SHEETS }, file.getId());
  let rows;
  try { rows = bacaItem(SpreadsheetApp.openById(tmp.id)); }
  finally { DriveApp.getFileById(tmp.id).setTrashed(true); }
  if (!rows.length) return lapor(`Kolom item list tidak dikenali di ${file.getName()}.`, true);

  // 3. Kirim ke WM Admin
  const m = file.getName().match(/(20\d{2})-(\d{2})-(\d{2})/);
  const tanggal = m ? `${m[1]}-${m[2]}-${m[3]}` : Utilities.formatDate(file.getLastUpdated(), 'Asia/Jakarta', 'yyyy-MM-dd');
  const res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/rpc/gp_unggah_item_auto', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { apikey: SUPABASE_KEY },
    payload: JSON.stringify({ p_token: token, p_rows: rows, p_nama_file: file.getName(), p_tanggal: tanggal }),
  });
  const body = res.getContentText();
  if (res.getResponseCode() >= 300) return lapor(`Gagal update HPP dari ${file.getName()}: ${body}`, true);
  const j = JSON.parse(body);
  if (j.lewati) { Logger.log('Sudah pernah diproses: ' + file.getName()); return; }
  lapor(`HPP estimate ter-update dari ${file.getName()} (data ${tanggal}): ${j.diperbarui} item diperbarui, ${j.baru} item baru, ${j.unit_cost} unit cost.`, false);
}

function bacaItem(ss) {
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
  const num = (v) => {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    const s = String(v == null ? '' : v).trim().replace(/\s/g, '');
    if (!s) return 0;
    const n = /,\d{1,2}$/.test(s) ? Number(s.replace(/\./g, '').replace(',', '.')) : Number(s.replace(/,/g, ''));
    return isFinite(n) ? n : 0;
  };
  const COL = {
    no: (c) => ['no.', 'no', 'no. item', 'item no.', 'item no', 'nomor item'].includes(c),
    search_desc: (c) => ['search description', 'search desc', 'search desc.', 'searc desc'].includes(c),
    deskripsi: (c) => ['description', 'deskripsi', 'desc'].includes(c),
  };
  const OPT = {
    kategori: (c) => ['item category code', 'item category', 'kategori'].includes(c),
    merek: (c) => ['manufacturer code', 'manufacture code', 'merek', 'brand'].includes(c),
    satuan: (c) => ['base unit of measure', 'satuan', 'uom'].includes(c),
    blocked: (c) => c === 'blocked',
    unit_cost: (c) => c === 'unit cost',
    inventory: (c) => c === 'inventory',
    qty_so: (c) => ['qty. on sales order', 'qty on sales order'].includes(c),
    qty_po: (c) => ['qty. on purch. order', 'qty on purch. order', 'qty. on purchase order'].includes(c),
    qty_indent: (c) => ['qty. on po indent', 'qty on po indent'].includes(c),
  };
  for (const sh of ss.getSheets()) {
    const data = sh.getDataRange().getValues();
    for (let r = 0; r < Math.min(data.length, 15); r++) {
      const cells = data[r].map(norm), idx = {};
      if (!Object.keys(COL).every((k) => (idx[k] = cells.findIndex((c) => c && COL[k](c))) >= 0)) continue;
      Object.keys(OPT).forEach((k) => { const i = cells.findIndex((c) => c && OPT[k](c)); if (i >= 0) idx[k] = i; });
      if (idx.unit_cost == null) return [];
      const out = [];
      for (let i = r + 1; i < data.length; i++) {
        const row = data[i], no = String(row[idx.no] || '').trim();
        if (!no) continue;
        if (idx.blocked != null && (row[idx.blocked] === true || ['true', 'ya'].includes(norm(row[idx.blocked])))) continue;
        const g = (k) => (idx[k] != null ? String(row[idx[k]] || '').trim() : '');
        const it = { no, search_desc: g('search_desc'), deskripsi: g('deskripsi'), kategori: g('kategori'), merek: g('merek'), satuan: g('satuan'), unit_cost: num(row[idx.unit_cost]) };
        // stok & outstanding untuk menu Outstanding Unit
        ['inventory', 'qty_so', 'qty_po', 'qty_indent'].forEach((k) => { if (idx[k] != null) it[k] = num(row[idx[k]]); });
        out.push(it);
      }
      return out;
    }
  }
  return [];
}

// Email hanya dikirim saat berhasil, gagal, atau di jadwal terakhir (14.00) bila belum ada file baru.
function lapor(pesan, kirimEmail) {
  Logger.log(pesan);
  if (kirimEmail !== false || /ter-update/.test(pesan)) MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'WM Admin · Update HPP estimate', pesan);
}
function isJadwalTerakhir() {
  return Number(Utilities.formatDate(new Date(), 'Asia/Jakarta', 'H')) >= 14;
}
