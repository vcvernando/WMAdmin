// GP Calculation: membaca file Excel export (item list & item ledger) dan menebak kategori berat barang.
// Dipakai di browser (window.GPParse) dan bisa diuji di Node (module.exports).
(function (root) {
  "use strict";

  const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const num = (v) => {
    if (typeof v === "number") return Number.isFinite(v) ? v : 0;
    if (v == null || v === "") return 0;
    const s = String(v).trim().replace(/\s/g, "");
    // 1.234.567,89 (format Indonesia) atau 1,234,567.89
    const n = /,\d{1,2}$/.test(s) ? Number(s.replace(/\./g, "").replace(",", ".")) : Number(s.replace(/,/g, ""));
    return Number.isFinite(n) ? n : 0;
  };

  // Cari baris judul (maks 15 baris pertama) yang memuat semua kolom wajib
  function findHeader(rows, need) {
    for (let r = 0; r < Math.min(rows.length, 15); r++) {
      const cells = (rows[r] || []).map(norm);
      const idx = {};
      for (const [key, test] of Object.entries(need)) {
        const i = cells.findIndex((c) => c && test(c));
        if (i < 0) { idx.__miss = true; break; }
        idx[key] = i;
      }
      if (!idx.__miss) return { row: r, idx };
    }
    return null;
  }

  const ITEM_COLS = {
    no: (c) => c === "no." || c === "no" || c === "no. item" || c === "item no." || c === "item no" || c === "nomor item",
    search_desc: (c) => c === "search description" || c === "search desc" || c === "search desc." || c === "searc desc",
    deskripsi: (c) => c === "description" || c === "deskripsi" || c === "desc",
  };
  const ITEM_OPT = {
    kategori: (c) => c === "item category code" || c === "item category" || c === "kategori",
    merek: (c) => c === "manufacturer code" || c === "manufacture code" || c === "merek" || c === "brand",
    satuan: (c) => c === "base unit of measure" || c === "satuan" || c === "uom",
    blocked: (c) => c === "blocked",
    unit_cost: (c) => c === "unit cost",
    inventory: (c) => c === "inventory",
    qty_so: (c) => c === "qty. on sales order" || c === "qty on sales order",
    qty_po: (c) => c === "qty. on purch. order" || c === "qty on purch. order" || c === "qty. on purchase order",
    qty_indent: (c) => c === "qty. on po indent" || c === "qty on po indent",
  };
  const LEDGER_COLS = {
    no: (c) => c === "row labels" || c === "item no." || c === "item no" || c === "no. item" || c === "no." || c === "no",
    qty: (c) => /remaining quantity|remaining qty|qty sisa/.test(c),
    nilai: (c) => /cost amount remaining|cost amount \(remaining\)|nilai sisa/.test(c),
  };

  function readSheet(XLSX, ws) {
    return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
  }

  function parseItems(rows, head) {
    const opt = {};
    const cells = (rows[head.row] || []).map(norm);
    for (const [k, t] of Object.entries(ITEM_OPT)) { const i = cells.findIndex((c) => c && t(c)); if (i >= 0) opt[k] = i; }
    const out = [];
    for (let r = head.row + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const no = String(row[head.idx.no] ?? "").trim();
      if (!no) continue;
      if (opt.blocked != null && (row[opt.blocked] === true || norm(row[opt.blocked]) === "true" || norm(row[opt.blocked]) === "ya")) continue;
      const it = {
        no,
        search_desc: String(row[head.idx.search_desc] ?? "").trim(),
        deskripsi: String(row[head.idx.deskripsi] ?? "").trim(),
        kategori: opt.kategori != null ? String(row[opt.kategori] ?? "").trim() : "",
        merek: opt.merek != null ? String(row[opt.merek] ?? "").trim() : "",
        satuan: opt.satuan != null ? String(row[opt.satuan] ?? "").trim() : "",
      };
      if (opt.unit_cost != null) it.unit_cost = num(row[opt.unit_cost]);
      // stok & outstanding (menu Outstanding Unit)
      for (const k of ["inventory", "qty_so", "qty_po", "qty_indent"]) if (opt[k] != null) it[k] = num(row[opt[k]]);
      it.kat_berat = guessKatBerat(it);
      out.push(it);
    }
    return out;
  }

  function parseLedger(rows, head) {
    const agg = new Map();
    const avgCol = (rows[head.row] || []).map(norm).findIndex((c) => /average of cost amount per unit|cost amount per unit|harga rata/.test(c || ""));
    for (let r = head.row + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const no = String(row[head.idx.no] ?? "").trim();
      if (!no || /^grand total$|^total$/i.test(no)) continue;
      const a = agg.get(no) || { no, qty: 0, nilai: 0 };
      a.qty += num(row[head.idx.qty]);
      a.nilai += num(row[head.idx.nilai]);
      if (avgCol >= 0) a.avg = Math.max(a.avg || 0, num(row[avgCol]));
      agg.set(no, a);
    }
    return [...agg.values()].map((a) => ({ no: a.no, qty: Math.round(a.qty * 1e4) / 1e4, nilai: Math.round(a.nilai * 100) / 100,
      ...(a.avg > 1 ? { avg: Math.round(a.avg * 100) / 100 } : {}) }));
  }

  // Tanggal data dari nama sheet / file, mis. "24 November 2026" atau "Upd 24 nov 2026"
  const BULAN = { jan: 1, feb: 2, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, agu: 8, agt: 8, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, des: 12, dec: 12 };
  function guessDate(...texts) {
    for (const t of texts) {
      const m = String(t || "").toLowerCase().match(/(\d{1,2})[\s_-]+([a-z]{3})[a-z]*[\s_-]+(20\d{2})/);
      if (m && BULAN[m[2]]) return `${m[3]}-${String(BULAN[m[2]]).padStart(2, "0")}-${String(m[1]).padStart(2, "0")}`;
    }
    return "";
  }

  // Hasil: { items, itemSheet, ledger, ledgerSheet, tanggal }
  function parseWorkbook(XLSX, wb, fileName) {
    const res = { items: null, itemSheet: "", ledger: null, ledgerSheet: "", tanggal: "" };
    for (const name of wb.SheetNames) {
      const rows = readSheet(XLSX, wb.Sheets[name]);
      if (!res.ledger) {
        const h = findHeader(rows, LEDGER_COLS);
        if (h) { res.ledger = parseLedger(rows, h); res.ledgerSheet = name; continue; }
      }
      if (!res.items) {
        const h = findHeader(rows, ITEM_COLS);
        if (h) { res.items = parseItems(rows, h); res.itemSheet = name; res.tanggal = res.tanggal || guessDate(name); }
      }
    }
    res.tanggal = res.tanggal || guessDate(fileName);
    return res;
  }

  // ---------- Tebak kategori berat (indeks ke daftar berat di pengaturan) ----------
  // 0 IFP 65 · 1 IFP 75 · 2 IFP 86 · 3 VW 49 · 4 VW 55 · 5 LED 500×500 · 6 LED 500×1000 · 7 Kiosk 55
  // 8 Proyektor portable · 9 Proyektor instalasi · 10 Proyektor large venue
  // 11 Layar manual 70–100 · 12 Layar manual 120–150 · 13 Layar motorized 100–120 · 14 Layar motorized 150 · 15 Layar tripod
  function guessKatBerat(it) {
    const kat = String(it.kategori || "").toUpperCase().trim();
    const t = `${it.search_desc || ""} ${it.deskripsi || ""}`.toUpperCase();
    if (/BRACKET|MOUNT|\bSTAND\b|TROLLEY|CABLE|KABEL|REMOTE|LAMP|\bLENS|\bLENSA|ADAPTER|CONTROLLER|RECEIVER|SENDER|\bOPS\b|\bPC\b|SOFTWARE|LICENSE|LISENSI|MODULE|SPARE|\bPEN\b|CASE\b/.test(t)) return null;
    const size = (re) => { const m = t.match(re); return m ? Number(m[1]) : null; };
    if (/KIOSK/.test(t)) return 7;
    if (/VIDEO ?WALL|\bVW\b/.test(t)) { const s = size(/\b(4[69]|5[05])\b/); return s && s < 52 ? 3 : 4; }
    if (/\bLED\b/.test(t) && /CABINET|KABINET|\bP\d(\.\d+)?\b|PITCH/.test(t)) return /1000|500 ?X ?1000/.test(t) ? 6 : 5;
    if (kat === "FL PANEL" || kat === "FL PA-TKDN" || /INTERACTIVE|\bIFP\b|FLAT ?PANEL|TOUCH ?SCREEN|SMART ?BOARD|DISPLAY/.test(t)) {
      const s = size(/\b(\d{2,3})\s*(?:"|''|INCH|IN\b|”)/) ?? size(/\b(55|65|75|86|98)\b/);
      if (s == null || s < 50 || s > 120) return null;
      return s >= 85 ? 2 : s >= 70 ? 1 : 0;
    }
    if (kat === "PROJ" || /PROJECTOR|PROYEKTOR/.test(t)) {
      const m = t.match(/(\d{1,2})[.,]?(\d{3})\s*(?:ANSI\s*)?(?:LM|LUMEN|ANSI)/);
      const lm = m ? Number(m[1] + m[2]) : null;
      if (lm == null) return 9;
      return lm >= 10000 ? 10 : lm >= 5000 ? 9 : 8;
    }
    if (kat === "SCREEN" || /SCREEN|LAYAR/.test(t)) {
      const s = size(/\b(\d{2,3})\s*(?:"|''|INCH|IN\b|”)/);
      if (/TRIPOD|PORTABLE/.test(t)) return 15;
      if (/MOTOR|ELECTRIC|ELEKTRIK|ELECTROL/.test(t)) return s && s >= 130 ? 14 : 13;
      if (s == null) return null;
      return s >= 110 ? 12 : 11;
    }
    return null;
  }

  const api = { parseWorkbook, guessKatBerat, guessDate, num };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GPParse = api;
})(typeof window !== "undefined" ? window : globalThis);
