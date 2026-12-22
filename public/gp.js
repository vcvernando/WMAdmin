// Modul 🧮 GP Calculation
// Pembuat (HS/ADV/MRP) membuat GP → Tim Admin melengkapi HPP, mencetak, mencatat TTD → diserahkan ke Finance.
// HPP hanya terbaca setelah akun berizin memasukkan PASSWORD HPP (dijaga di database: gp_hpp_terbuka()).
(() => {
  "use strict";
  const W = window.WM;
  const P = window.GPParse;
  if (!W || !W.registerModule || !P) return;
  const { sb, toast, esc, authError, isoToday, fmtDate, fmtDateShort, fmtDateTime, exportXlsx } = W;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const DAY = 86400000;
  const JABO = "Jabodetabek";
  const nf = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 });
  const rp = (v) => (v == null || !Number.isFinite(+v) ? "–" : nf.format(Math.round(+v)));
  const pct = (v) => (v == null || !Number.isFinite(v) ? "–" : `${nf1.format(v * 100)}%`);
  const dash = `<span class="muted">–</span>`;
  const short = (iso) => (iso ? fmtDateShort(iso) : "");
  const numIn = (v) => { const n = P.num(v); return Number.isFinite(n) && n > 0 ? n : 0; };

  const STATUS = {
    "Draft": "b-gray", "Diajukan": "b-blue", "Diproses Admin": "b-blue", "Dicetak": "b-purple", "Proses TTD": "b-orange",
    "Signed": "b-green", "Diserahkan Finance": "b-green", "Batal": "b-gray",
  };
  const AKTIF = ["Draft", "Diajukan", "Diproses Admin", "Dicetak", "Proses TTD", "Signed"];
  // batas hari di satu status sebelum ditandai "perlu perhatian"
  const LATE = { "Diajukan": 1, "Diproses Admin": 2, "Dicetak": 3, "Proses TTD": 4, "Signed": 2 };
  const LATE_TXT = { "Diajukan": "menunggu Tim Admin", "Diproses Admin": "diproses admin", "Dicetak": "dicetak, belum TTD", "Proses TTD": "proses TTD", "Signed": "Signed, belum ke Finance" };

  const st = {
    loaded: false, loading: false,
    akses: null, boleh: false, passwordAda: false, terbuka: null, terkunci: null,
    cfg: null, kodes: [], items: [], itemMap: new Map(), hpp: new Map(),
    headers: [], lines: [], lineHpp: new Map(),
    q: "", by: "", status: "", view: "aktif", kpi: "", tab: "list", sumPer: "", sumBasis: "selesai",
  };
  let lockTimer = null;
  const me = () => W.me();
  const isAdmin = () => me()?.role === "admin";
  const isTim = () => st.akses === "tim_admin";
  // izin per kemampuan (gp_izin_saya): admin bisa atur per akun di Kelola Akun & Akses
  const can = (k) => (st.izin ? !!st.izin[k] : isTim());
  const seeHpp = () => st.boleh && !!st.terbuka && st.terbuka > new Date();
  const noGp = (h) => (h.revisi ? `${h.no_gp}-R${h.revisi}` : h.no_gp);

  // =====================================================================
  // DOM utama
  // =====================================================================
  const layout = document.createElement("div");
  layout.className = "layout no-rem gp-layout";
  layout.id = "gpLayout";
  layout.hidden = true;
  layout.innerHTML = `
    <main class="main">
      <div class="gp-banner no-print" id="gpBanner"></div>
      <section class="card gp-notif no-print" id="gpNotif" hidden></section>
      <nav class="card bud-subnav no-print"><div class="tabs" id="gpTabs" role="tablist">
        <button class="tab" data-gtab="list">🧮 GP berjalan</button><button class="tab" data-gtab="selesai">✅ GP selesai (di Finance)</button><button class="tab" data-gtab="sum">📊 Summary</button></div>
        <div class="bud-subnav-r" id="gpSumCtl" hidden><label class="bud-snap">Periode <select id="gpSumPer"></select></label><label class="bud-snap">Hitung <select id="gpSumBasis"><option value="selesai">GP selesai saja</option><option value="semua">Semua GP (kecuali batal)</option></select></label></div></nav>
      <section class="gp-sum" id="gpSum" hidden></section>
      <section class="kpis gp-kpis" id="gpKpis"></section>
      <section class="card filters no-print" id="gpFilters">
        <div class="filter-row gp-filter-row">
          <label class="search"><span aria-hidden="true">🔍</span><input id="gpQ" type="search" placeholder="Cari No GP, customer, project, PO, item…" autocomplete="off" /></label>
          <select id="gpView" title="Tampilan">
            <option value="aktif">Masih berjalan</option><option value="all">Semua GP</option><option value="selesai">Diserahkan ke Finance</option><option value="batal">Batal</option>
          </select>
          <select id="gpStatus" title="Status"></select>
          <select id="gpBy" title="Pembuat"></select>
        </div>
      </section>
      <section class="card flow grow" id="gpListCard">
        <header class="card-head">
          <h3 id="gpListTitle">🧮 Daftar GP <span class="count" id="gpCount"></span></h3>
          <div class="legend"><span class="hint">Klik baris untuk membuka GP · ⚠ = tertahan terlalu lama di satu status</span></div>
        </header>
        <div class="tab-pane">
          <div class="table-wrap scroll">
            <table class="listing gp-table" id="gpTable"></table>
            <p class="empty" id="gpEmpty" hidden>Belum ada GP yang cocok dengan filter.</p>
          </div>
        </div>
      </section>
    </main>`;
  $("#app").appendChild(layout);

  const actions = document.createElement("span");
  actions.className = "act-group";
  actions.id = "gpActions";
  actions.hidden = true;
  actions.innerHTML = `
    <button class="btn primary" data-gact="new">＋ GP Baru</button>
    <button class="btn ghost" data-gact="refresh" title="Muat ulang data">⟳</button>
    <button class="btn ghost" data-gact="ongkir" data-more="Alat" data-ml="🚚 Kalkulator ongkir" title="Kalkulator ongkir ke semua tujuan">🚚 Ongkir</button>
    <button class="btn ghost" data-gact="ttd" title="Simpan tanda tangan digital Anda (otomatis menempel di kotak IAM saat GP diajukan)">✍ TTD saya</button>
    <button class="btn ghost" data-gact="xlsx" data-more="Data" data-ml="⬇ Unduh daftar GP (Excel)" title="Unduh daftar GP (.xlsx) sesuai filter">⬇ Excel</button>
    <button class="btn ghost" data-gact="unggah" data-tim data-more="Data" data-ml="⬆ Unggah item list / ledger" title="Unggah item list / item ledger (Excel)">⬆ Unggah data</button>
    <button class="btn ghost" data-gact="set" data-tim data-more="Pengaturan" data-ml="⚙ Pengaturan GP" title="Batas laba bersih, asuransi, packing, tarif ongkir, approver">⚙</button>
    <button class="btn ghost" data-gact="tg" data-admin data-more="Pengaturan" data-ml="🔔 Notifikasi Telegram" title="Notifikasi Telegram ke grup Tim Admin">🔔 Telegram</button>
    <button class="btn ghost" data-gact="pass" data-admin data-more="Pengaturan" data-ml="🔒 Password HPP" title="Buat / ganti password HPP">🔒 Password HPP</button>`;
  $("#actAnchor").before(actions);

  const asOf = document.createElement("span");
  asOf.id = "gpAsOf";
  asOf.hidden = true;
  $("#asOf").parentElement.appendChild(asOf);

  const printBox = document.createElement("div");
  printBox.id = "gpPrint";
  document.body.appendChild(printBox);

  function modal(id, cls, inner) {
    const m = document.createElement("div");
    m.className = "modal no-print gp-modal";
    m.id = id;
    m.hidden = true;
    m.innerHTML = `<div class="modal-panel ${cls}">${inner}</div>`;
    document.body.appendChild(m);
    m.addEventListener("click", (e) => {
      if (e.target !== m && !e.target.closest("[data-gclose]")) return;
      if (m.beforeClose) return m.beforeClose();
      m.hidden = true;
    });
    return m;
  }
  const head = (title, id = "") => `<header class="modal-head"><h2 ${id ? `id="${id}"` : ""}>${title}</h2><button type="button" class="close" data-gclose aria-label="Tutup">✕</button></header>`;

  const mForm = modal("gpFormModal", "gp-panel", `<form id="gpForm" novalidate class="gp-form"></form>`);
  const mTtd = modal("gpTtdModal", "narrow", `${head("✍ Tanda tangan saya", "gpTtdTitle")}
    <div class="form-grid one gp-ttdm">
      <p class="hint" id="gpTtdIntro"></p>
      <div class="gp-ttdm-tabs"><button type="button" class="btn light sm on" data-tm="gambar">Gambar di layar</button><button type="button" class="btn light sm" data-tm="unggah">Unggah foto</button></div>
      <div data-tp="unggah" hidden><input type="file" id="gpTtdFile" accept="image/png,image/jpeg" />
        <p class="hint">Foto tanda tangan di kertas putih, tinta gelap. Latar putih otomatis dibuat transparan.</p></div>
      <canvas id="gpTtdCanvas" width="600" height="220"></canvas>
      <div class="gp-ttdm-row"><span class="hint" id="gpTtdHint">Tanda tangan di kotak pakai jari / mouse / touchpad</span><button type="button" class="btn light sm" data-tm-clear>Hapus coretan</button></div>
      <div class="gp-ttdm-prev"><span class="hint">Tersimpan:</span><div id="gpTtdPrev"></div></div>
      <p class="hint" id="gpTtdOleh"></p>
      <p class="auth-msg" id="gpTtdMsg" role="alert"></p>
      <footer class="modal-foot"><button type="button" class="btn light danger" data-tm-del>Hapus tanda tangan</button><span style="flex:1"></span><button type="button" class="btn light" data-gclose>Tutup</button><button type="button" class="btn primary" data-tm-save>Simpan</button></footer>
    </div>`);
  const mBuka = modal("gpBukaModal", "narrow", `${head("🔒 Buka HPP")}
    <form id="gpBukaForm" class="form-grid one" novalidate>
      <p class="hint">Masukkan password HPP. HPP terbuka di akun ini selama beberapa jam, lalu terkunci lagi otomatis. 5 kali salah = dikunci 15 menit.</p>
      <label>Password HPP<input name="pw" type="password" autocomplete="off" required /></label>
      <p class="auth-msg" id="gpBukaMsg" role="alert"></p>
      <footer class="modal-foot"><button type="button" class="btn light" data-gclose>Batal</button><button type="submit" class="btn primary">Buka HPP</button></footer>
    </form>`);
  const mPass = modal("gpPassModal", "narrow", `${head("🔒 Password HPP")}
    <form id="gpPassForm" class="form-grid one" novalidate>
      <p class="hint" id="gpPassInfo"></p>
      <label id="gpPassLamaWrap">Password lama <span class="hint">password HPP lama, atau password login akun admin Anda</span><input name="lama" type="password" autocomplete="off" /></label>
      <label>Password HPP baru <span class="hint">min. 8 karakter, campur huruf &amp; angka</span><input name="baru" type="password" autocomplete="new-password" required /></label>
      <label>Ulangi password baru<input name="baru2" type="password" autocomplete="new-password" required /></label>
      <p class="auth-msg" id="gpPassMsg" role="alert"></p>
      <footer class="modal-foot"><button type="button" class="btn light" data-gclose>Batal</button><button type="submit" class="btn primary">Simpan password</button></footer>
    </form>`);
  const mOngkir = modal("gpOngkirModal", "wide", `${head("🚚 Kalkulator ongkir")}<div id="gpOngkirBody" class="gp-ongkir"></div>`);
  const mUnggah = modal("gpUnggahModal", "wide", `${head("⬆ Unggah item list / item ledger")}<div id="gpUnggahBody" class="gp-unggah"></div>`);
  const mSet = modal("gpSetModal", "wide", `${head("⚙ Pengaturan GP")}<form id="gpSetForm" novalidate class="gp-set"></form>`);
  const mTg = modal("gpTgModal", "narrow", `${head("🔔 Notifikasi Telegram")}<div class="form-grid one gp-tg" id="gpTgBody"></div>`);
  const mPrev = modal("gpPrevModal", "gp-prev-panel", `${head("👁 Preview cetak", "gpPrevTitle")}
    <p class="hint" id="gpPrevNote"></p>
    <div class="gp-prev-wrap"><div class="gp-prev-page" id="gpPrevPage"></div></div>
    <footer class="modal-foot"><button type="button" class="btn light" data-gclose>Tutup</button><button type="button" class="btn primary" id="gpPrevPrint">🖨 Cetak / Simpan PDF</button></footer>`);
  const mKeluar = modal("gpKeluarModal", "gp-keluar-panel", `${head("Tutup form GP?")}
    <p id="gpKeluarTxt">Ada perubahan yang belum disimpan.</p>
    <footer class="modal-foot gp-keluar-foot"><button type="button" class="btn light" data-gclose>Kembali ke form</button>
      <button type="button" class="btn light danger" data-keluar="buang">Keluar tanpa menyimpan</button>
      <button type="button" class="btn primary" data-keluar="simpan" id="gpKeluarSimpan">Simpan draft</button></footer>`);

  // =====================================================================
  // DATA
  // =====================================================================
  async function fetchAll(table, select, orderCol) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      let q = sb.from(table).select(select).range(from, from + 999);
      if (orderCol) q = q.order(orderCol, { ascending: true });
      const { data, error } = await q;
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) break;
    }
    return out;
  }

  // Mode "Lihat sebagai": status & izin GP mengikuti akun yang ditiru (data tetap dibaca dengan sesi admin)
  async function hppStatus() {
    const r = await sb.rpc("gp_hpp_status");
    const p = W.viewAsReal?.() ? me() : null;
    if (r.error || !p) return r;
    const d = { ...r.data };
    d.akses = p.role === "admin" ? "tim_admin" : p.gp_peran || null;
    d.izin = d.akses ? W.gpIzinOf(p) : {};
    d.boleh = !!d.akses && !!d.izin.hpp_lihat;
    d.superadmin = !!p.superadmin;
    if (!d.boleh) d.terbuka_sampai = null;
    return { data: d, error: null };
  }
  async function refreshStatus() {
    const { data, error } = await hppStatus();
    if (error) throw error;
    st.akses = data.akses || null;
    st.boleh = !!data.boleh;
    st.izin = data.izin || null;
    st.super = !!data.superadmin;
    st.passwordAda = !!data.password_ada;
    st.terbuka = data.terbuka_sampai ? new Date(data.terbuka_sampai) : null;
    st.terkunci = data.terkunci_sampai ? new Date(data.terkunci_sampai) : null;
    clearTimeout(lockTimer);
    if (st.terbuka) {
      const ms = st.terbuka - new Date();
      if (ms > 0 && ms < 2 ** 31) lockTimer = setTimeout(() => { st.terbuka = null; clearHpp(); render(); toast("HPP terkunci lagi. Masukkan password HPP untuk membuka."); }, ms + 500);
    }
  }
  function clearHpp() { st.hpp = new Map(); st.lineHpp = new Map(); st.acuan = new Map(); }

  async function load() {
    if (st.loading) return;
    st.loading = true;
    $("#gpAsOf").textContent = "memuat…";
    try {
      await refreshStatus();
      applyActions();
      if (!st.akses) { st.loaded = true; render(); return; }
      const [cfg, items, headers, lines] = await Promise.all([
        sb.from("gp_pengaturan").select("*").eq("id", 1).maybeSingle().then((r) => { if (r.error) throw r.error; return r.data; }),
        fetchAll("gp_item", "no,search_desc,deskripsi,kategori,merek,satuan,kat_berat,stok", "no"),
        fetchAll("gp_header", "*", "id"),
        fetchAll("gp_line", "id,gp_id,urut,item_no,search_desc,deskripsi,qty,harga_jual,kat_berat,note", "id"),
      ]);
      st.cfg = cfg;
      st.kodes = [];
      if (isTim()) { const r = await sb.rpc("gp_daftar_kode"); st.kodes = r.data || []; }
      st.items = items;
      st.itemMap = new Map(items.map((i) => [i.no, i]));
      // Pembuat hanya melihat GP dengan kode sales-nya; Tim Admin melihat semua
      const kodeSaya = me()?.gp_kode;
      st.headers = !can("semua_gp") ? headers.filter((h) => h.kode === kodeSaya) : headers;
      const ids = new Set(st.headers.map((h) => h.id));
      st.lines = lines.filter((l) => ids.has(l.gp_id));
      await loadHpp();
      if (me()?.gp_peran === "pembuat" && !W.viewAsReal?.()) { await ttdLoad(true); applyActions(); }
      st.loaded = true;
      $("#gpAsOf").textContent = `GP · dimuat ${fmtDateTime(new Date().toISOString())}`;
      render();
    } catch (err) {
      $("#gpAsOf").textContent = "gagal memuat";
      $("#gpTable").innerHTML = `<tbody><tr><td><div class="error">${esc(authError(err))}</div></td></tr></tbody>`;
    } finally {
      st.loading = false;
    }
  }

  async function loadHpp() {
    clearHpp();
    if (!seeHpp()) return;
    const [hpp, lh, ac] = await Promise.all([
      fetchAll("gp_item_hpp", "item_no,qty_sisa,nilai_sisa,hpp,tanggal_data", "item_no"),
      fetchAll("gp_line_hpp", "line_id,gp_id,hpp,manual", "line_id"),
      fetchAll("gp_item_acuan", "item_no,avg_ledger,unit_cost", "item_no").catch(() => []),
    ]);
    st.hpp = new Map(hpp.map((r) => [r.item_no, r]));
    st.lineHpp = new Map(lh.map((r) => [r.line_id, r]));
    st.acuan = new Map(ac.map((r) => [r.item_no, r]));
  }
  // HPP estimate otomatis: Unit Cost item list (harga average) → cadangan rata-rata stok → average ledger terakhir
  const SRC_TXT = { uc: "Unit Cost (average)", stok: "rata-rata stok (Unit Cost kosong)", avg: "average ledger (Unit Cost kosong)" };
  function acuanOf(no) {
    const a = st.acuan?.get(no);
    if (a && +a.unit_cost > 1) return { hpp: +a.unit_cost, src: "uc" };
    const h = st.hpp.get(no);
    if (h && h.hpp != null) return { hpp: +h.hpp, src: "stok" };
    if (a && +a.avg_ledger > 1) return { hpp: +a.avg_ledger, src: "avg" };
    return null;
  }

  // =====================================================================
  // HITUNG: ongkir, packing, asuransi, GP
  // =====================================================================
  const tarifOf = (tujuan) => (st.cfg?.tarif || []).find((t) => t.tujuan === tujuan) || null;
  const beratList = () => st.cfg?.berat || [];

  // items: [{k: indeks kategori berat, q: qty}]
  function hitungOngkir(items, tujuan, moda, pakaiVol) {
    const t = tarifOf(tujuan);
    if (!t) return { na: true, biaya: 0, ditagih: 0, aktual: 0, volume: 0, jabo: false, waktu: "", min: 0, tarif: 0 };
    const jabo = tujuan === JABO;
    const div = moda === "udara" ? 6000 : 4000;
    let aktual = 0, volume = 0;
    for (const it of items) {
      const b = beratList()[it.k]; const q = Math.max(0, +it.q || 0);
      if (!b) continue;
      aktual += q * (jabo ? +b.karton : +b.kayu);
      volume += (q * +b.p * +b.l * +b.t) / div;
    }
    const vol = pakaiVol && !jabo;
    const tarif = moda === "udara" ? +t.udara : +t.laut;
    const adaBarang = items.some((i) => beratList()[i.k] && +i.q > 0);
    const ditagih = adaBarang ? Math.ceil(Math.max(aktual, vol ? volume : 0, +t.min || 0)) : 0;
    return {
      t, jabo, aktual, volume, vol, min: +t.min || 0, ditagih, tarif, na: !tarif,
      biaya: tarif ? ditagih * tarif : 0, biayaTanpaVol: tarif && adaBarang ? Math.ceil(Math.max(aktual, +t.min || 0)) * tarif : 0,
      waktu: moda === "udara" ? t.waktu_udara : t.waktu,
    };
  }
  function hitungPacking(items) {
    const rate = +st.cfg?.packing_per_m3 || 0, min = +st.cfg?.packing_min || 0;
    let total = 0, m3 = 0, peti = 0;
    for (const it of items) {
      const b = beratList()[it.k]; const q = Math.max(0, +it.q || 0);
      if (!b || !q) continue;
      const v = (+b.p * +b.l * +b.t) / 1e6;
      m3 += q * v; peti += q; total += q * Math.max(v * rate, min);
    }
    return { total: Math.round(total), m3, peti };
  }
  // Baris jasa / teskom / lisensi / langganan tidak ikut dasar asuransi
  const JASA_RE = /(jasa|servi[cs]e|teskom|tes\s*kom|testing|commissioning|licen[cs]|lisensi|subscription|langganan|instalasi|installation)/i;
  // Baris GL: jasa / non-item (konfigurasi, teskom, instalasi, dst.) tanpa No. Item; deskripsi, qty, harga & HPP diketik manual
  const GL_NO = "GL";
  const isGL = (l) => (l?.item_no || "").toUpperCase() === GL_NO;
  // Item baru: barang yang belum ada di Navision / item list (belum pernah PO), HPP diisi manual; nanti diganti ke No. Item asli lewat revisi
  const BARU_NO = "BARU";
  const isBaru = (l) => (l?.item_no || "").toUpperCase() === BARU_NO;
  const isManualLine = (l) => isGL(l) || isBaru(l);
  // item list yang Search Desc-nya sama dengan item baru (sudah masuk Navision)
  const baruCocok = (l) => (isBaru(l) && l.search_desc ? st.items.find((it) => nrmS(it.search_desc) === nrmS(l.search_desc)) || null : null);
  const nrmS = (v) => String(v ?? "").trim().toUpperCase().replace(/[\s\-_./]+/g, "");
  const isJasa = (l) => isGL(l) || JASA_RE.test([l.search_desc, l.deskripsi, st.itemMap.get(l.item_no)?.kategori].filter(Boolean).join(" "));
  const dppBarang = (lines) => lines.reduce((a, l) => a + (isJasa(l) ? 0 : (+l.qty || 0) * (+l.harga_jual || 0)), 0);
  const asuransiOf = (dpp, on) => (on ? Math.max(dpp * (+st.cfg?.asuransi_persen || 0), +st.cfg?.asuransi_min || 0) : 0);

  // ringkasan satu GP dari baris + biaya (header tersimpan, atau form)
  function ringkas(lines, b) {
    const dpp = lines.reduce((a, l) => a + (+l.qty || 0) * (+l.harga_jual || 0), 0);
    const ada = lines.filter((l) => l.hpp != null);
    const kurang = lines.length - ada.length;
    const hppT = ada.reduce((a, l) => a + (+l.qty || 0) * (+l.hpp || 0), 0);
    const gp = dpp - hppT;
    const ops = (b.ongkir_pembeli ? 0 : +b.biaya_kirim || 0) + (+b.biaya_packing || 0) + (+b.biaya_asuransi || 0) + (+b.biaya_insentif || 0) + (+b.biaya_instalasi || 0) + (+b.biaya_lain || 0);
    // pendapatan lain-lain (mis. Credit Note support principal) menambah laba bersih, terpisah dari biaya
    const pend = (+b.pend_cn || 0) + (+b.pend_lain || 0);
    const net = gp - ops + pend;
    const cof = +st.cfg?.cost_of_fund || 0;
    return {
      dpp, hppT, gp, ops, pend, net, kurang, gpPct: dpp ? gp / dpp : null, netPct: dpp ? net / dpp : null,
      rCogs: hppT ? net / hppT : null, rOpex: hppT + ops ? net / (hppT + ops) : null, rCof: hppT + ops ? net / ((hppT + ops) * (1 + cof)) : null,
      ppn: dpp * (+st.cfg?.ppn_persen || 0), ceo: dpp > 0 && kurang === 0 && net / dpp < (+st.cfg?.batas_laba_bersih || 0),
    };
  }

  // =====================================================================
  // DASHBOARD
  // =====================================================================
  // ---------- Deteksi GP kembar ----------
  const nrm = (v) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  const itemKey = (lines) => [...new Set(lines.map((l) => nrm(l.item_no || l.search_desc)).filter(Boolean))].sort().join("|");
  // cand: {id?, customer, project_code, no_po, lines}; hasil: [{g, alasan}]
  function cariKembar(cand) {
    const po = nrm(cand.no_po), cu = nrm(cand.customer), pc = nrm(cand.project_code), ik = itemKey(cand.lines || []);
    if (!po && !cu) return [];
    const out = [];
    for (const h of st.headers) {
      if (h.id === cand.id || h.status === "Batal") continue;
      const why = [];
      if (po && nrm(h.no_po) === po) why.push("No PO sama");
      else if (po && nrm(h.no_po)) continue; // No PO berbeda = order berbeda
      if (cu && pc && nrm(h.customer) === cu && nrm(h.project_code) === pc) why.push("customer & project sama");
      if (cu && ik && nrm(h.customer) === cu && itemKey(st.lines.filter((l) => l.gp_id === h.id)) === ik) why.push("customer & barang sama");
      if (why.length) out.push({ g: h, alasan: why.join(", ") });
    }
    return out;
  }
  const daysSince = (iso) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / DAY) : 0);
  function enrich(h) {
    const lines = st.lines.filter((l) => l.gp_id === h.id).map((l) => ({ ...l, hpp: st.lineHpp.get(l.id)?.hpp ?? null }));
    const r = ringkas(lines, h);
    const umur = daysSince(h.status_at);
    const late = LATE[h.status] != null && umur >= LATE[h.status];
    const hay = [h.no_gp, h.customer, h.project_code, h.deskripsi, h.no_po, h.sales, h.dibuat_nama, h.kode, h.status,
      ...lines.flatMap((l) => [l.search_desc, l.deskripsi, l.item_no])].filter(Boolean).join(" ").toLowerCase();
    const kembar = h.status === "Batal" || h.status === "Diserahkan Finance" ? [] : cariKembar({ ...h, lines });
    const baru = h.status === "Batal" ? [] : lines.filter(isBaru);
    const baruSiap = baru.filter((l) => baruCocok(l));
    return { ...h, lines, r, umur, late, hay, kembar, baru, baruSiap };
  }

  const KPI = [
    { k: "draft", label: "Draft", accent: "#5f6b7a", f: (g) => g.status === "Draft" },
    { k: "admin", label: "Di Tim Admin", accent: "#1f5eff", f: (g) => g.status === "Diajukan" || g.status === "Diproses Admin" },
    { k: "cetak", label: "Dicetak, belum TTD", accent: "#7a3ff2", f: (g) => g.status === "Dicetak" },
    { k: "ttd", label: "Proses TTD", accent: "#d9730d", f: (g) => g.status === "Proses TTD" },
    { k: "signed", label: "Signed, belum diterima Finance", accent: "#1e8e4f", f: (g) => g.status === "Signed" },
    { k: "fin", label: "Diterima Finance", accent: "#1e8e4f", f: (g) => g.status === "Diserahkan Finance" },
    { k: "ceo", label: "Laba bersih < 10% · ajukan CEO", accent: "#c62828", hpp: true, f: (g) => g.r.ceo && g.status !== "Batal" && g.status !== "Diserahkan Finance" },
    { k: "late", label: "Perlu perhatian", accent: "#d9730d", f: (g) => g.late || g.kembar.length || g.baruSiap.length },
  ];

  function filtered(all) {
    const kf = KPI.find((x) => x.k === st.kpi);
    const terms = st.q.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((g) => {
      if (kf) { if (!kf.f(g)) return false; }
      else if (st.view === "aktif" && !AKTIF.includes(g.status)) return false;
      else if (st.view === "selesai" && g.status !== "Diserahkan Finance") return false;
      else if (st.view === "batal" && g.status !== "Batal") return false;
      if (st.status && g.status !== st.status) return false;
      if (st.by && g.kode !== st.by) return false;
      for (const t of terms) if (!g.hay.includes(t)) return false;
      return true;
    }).sort((a, b) => b.id - a.id);
  }

  function renderBanner() {
    const parts = [];
    if (!st.boleh) parts.push(`<span class="gp-chip lock">🔒 Akun ini tidak melihat HPP. Kolom HPP &amp; laba kotor diisi Tim Admin.</span>`);
    else if (!st.passwordAda) parts.push(isAdmin()
      ? `<span class="gp-chip warn">Password HPP belum dibuat.</span><button class="btn primary sm" data-gact="pass">Buat password HPP</button>`
      : `<span class="gp-chip warn">Password HPP belum dibuat admin. HPP belum bisa dibuka.</span>`);
    else if (seeHpp() && st.super) parts.push(`<span class="gp-chip open" title="Superadmin: HPP selalu terbuka">🔓 HPP terbuka</span>`);
    else if (seeHpp()) parts.push(`<span class="gp-chip open">🔓 HPP terbuka sampai ${String(st.terbuka.getHours()).padStart(2, "0")}:${String(st.terbuka.getMinutes()).padStart(2, "0")}</span><button class="btn light sm" data-gact="kunci">Kunci sekarang</button>`);
    else parts.push(`<span class="gp-chip lock">🔒 HPP terkunci${st.terkunci ? ` · percobaan salah, coba lagi pukul ${String(st.terkunci.getHours()).padStart(2, "0")}:${String(st.terkunci.getMinutes()).padStart(2, "0")}` : ""}</span><button class="btn primary sm" data-gact="buka">Buka HPP</button>`);
    const it = st.cfg?.item_tanggal, lt = st.cfg?.ledger_tanggal;
    const chip = (label, tgl) => { const d = daysSince(tgl + "T00:00:00"); return `<span class="gp-chip ${d > 14 ? "warn" : ""}" title="${label} per ${fmtDate(tgl)}${d > 14 ? ` · ${d} hari lalu, perlu diperbarui` : ""}">${label} <b>${fmtDate(tgl)}</b>${d > 14 ? ` · ${d} hari lalu` : ""}</span>`; };
    if (!it) parts.push(`<span class="gp-chip warn">Belum ada item list (Unit Cost = HPP estimate).${isTim() ? "" : " Tim Admin perlu mengunggahnya."}</span>${isTim() ? `<button class="btn light sm" data-gact="unggah">Unggah sekarang</button>` : ""}`);
    else {
      const c = st.cfg, d = daysSince(it + "T00:00:00"), auto = /^auto/i.test(c.item_oleh || "");
      const nx = new Date(); nx.setDate(nx.getDate() + ((8 - nx.getDay()) % 7 || (nx.getHours() < 11 ? 0 : 7)));
      const tip = [`HPP estimate pakai Item List data ${fmtDate(it)}`, c.item_file ? `File: ${c.item_file}` : "",
        c.item_oleh ? `${auto ? "Update otomatis" : `Diunggah ${c.item_oleh}`}${c.item_diunggah_at ? ` ${fmtDateTime(c.item_diunggah_at)}` : ""}` : "",
        `Otomatis berikutnya Senin ${fmtDate(`${nx.getFullYear()}-${String(nx.getMonth() + 1).padStart(2, "0")}-${String(nx.getDate()).padStart(2, "0")}`)} ±11.00`].filter(Boolean).join("\n");
      parts.push(`<span class="gp-chip gp-itemchip ${d > 7 ? "warn" : ""}" title="${esc(tip)}">📄 Item List <b>${fmtDate(it)}</b>${d > 7 ? ` · ${d} hari lalu` : ""}${auto ? " · 🤖 auto" : ""} <span class="gp-info" aria-hidden="true">ⓘ</span></span>`);
    }
    if (lt) parts.push(chip("📦 Stok ledger", lt));
    if (st.akses === "finance") parts.push(`<span class="gp-chip" title="Akses Finance: melihat semua GP &amp; konfirmasi terima dokumen">👁 Akses Finance</span>`);
    if (!can("semua_gp") && me()?.gp_kode) parts.push(`<span class="gp-chip">GP kode <strong>${esc(me().gp_kode)}</strong></span>`);
    if (!me()?.gp_kode && !isTim() && can("buat")) parts.push(`<span class="gp-chip warn">Akun Anda belum punya kode GP, jadi belum bisa membuat GP. ${isAdmin() ? "Isi kode Anda di 👥 Kelola Akun &amp; Akses → kolom GP Calculation." : "Minta admin mengisinya di Kelola Akun &amp; Akses."}</span>`);
    if (me()?.gp_peran === "pembuat" && can("buat") && TT.loaded && !TT.img && !window.WM.viewAsReal?.())
      parts.push(`<span class="gp-chip warn">✍ Tanda tangan digital Anda belum disimpan. Wajib sebelum mengajukan GP (menempel otomatis di kotak IAM).</span><button class="btn primary sm" data-gact="ttd">Simpan tanda tangan</button>`);
    $("#gpBanner").innerHTML = parts.join("");
  }

  function render() {
    if (!st.loaded) return;
    if (!st.akses) {
      $("#gpBanner").innerHTML = `<span class="gp-chip warn">Akun Anda belum punya akses GP Calculation. Minta admin mengatur kategori GP (HS · ADV / MRP / Tim Admin) di 👥 Kelola Akun &amp; Akses.</span>`;
      $("#gpKpis").innerHTML = ""; $("#gpTable").innerHTML = ""; $("#gpCount").textContent = ""; $("#gpEmpty").hidden = true;
      return;
    }
    renderBanner();
    const all = st.headers.map(enrich);
    $$("#gpTabs [data-gtab]").forEach((b) => b.classList.toggle("on", b.dataset.gtab === st.tab));
    const sum = st.tab === "sum";
    $("#gpSum").hidden = !sum; $("#gpSumCtl").hidden = !sum;
    $("#gpKpis").hidden = sum || st.tab === "selesai"; $("#gpFilters").hidden = sum; $("#gpListCard").hidden = sum;
    if (sum) return renderSummary(all);
    if (st.tab === "selesai") { st.kpi = ""; st.view = "selesai"; }
    else if (st.view === "selesai") st.view = "aktif";
    $("#gpView").hidden = st.tab === "selesai";
    $("#gpListTitle").firstChild.textContent = st.tab === "selesai" ? "✅ GP selesai · sudah diserahkan ke Finance " : "🧮 Daftar GP ";
    const kpis = KPI.filter((x) => !x.hpp || seeHpp());
    if (!kpis.some((x) => x.k === st.kpi)) st.kpi = "";
    $("#gpKpis").innerHTML = kpis.map((x) => `<button class="kpi ${st.kpi === x.k ? "active" : ""}" data-gkpi="${x.k}" style="--accent:${x.accent}">
      <div class="label">${x.label}</div><div class="value">${all.filter(x.f).length}</div></button>`).join("");
    const kodes = [...new Set(st.headers.map((h) => h.kode))].sort();
    fillSelect("#gpBy", kodes, "Semua pembuat", st.by);
    $("#gpBy").hidden = !can("semua_gp");
    fillSelect("#gpStatus", Object.keys(STATUS), "Semua status", st.status);
    $("#gpView").value = st.view;
    $("#gpView").disabled = !!st.kpi;
    const rows = filtered(all);
    $("#gpCount").textContent = `${rows.length} dari ${all.length}`;
    const see = seeHpp();
    $("#gpTable").innerHTML = `<colgroup><col style="width:150px" /><col style="width:84px" /><col /><col style="width:130px" /><col style="width:112px" />${see ? `<col style="width:104px" />` : ""}<col style="width:206px" /><col style="width:150px" /></colgroup>
      <thead><tr><th>No. GP</th><th>Dibuat</th><th>Customer / Project</th><th>No PO</th><th class="num">DPP (Rp)</th>${see ? `<th class="num">% Laba bersih</th>` : ""}<th>Status &amp; progres</th><th>Perhatian</th></tr></thead>
      <tbody>${rows.map((g) => rowHtml(g, see)).join("")}</tbody>`;
    $("#gpEmpty").hidden = rows.length > 0;
  }

  // Progres: Diajukan → Dicetak → TTD DGM/GM → TTD Dir → Diterima Finance
  const URUT = ["Draft", "Diajukan", "Diproses Admin", "Dicetak", "Proses TTD", "Signed", "Diserahkan Finance"];
  function progres(g) {
    const i = URUT.indexOf(g.status);
    const steps = [
      ["Aju", "Diajukan ke Tim Admin", i >= 1, g.tgl_diajukan],
      ["Cetak", "Dicetak", i >= 3, g.tgl_cetak],
      ["DGM", "TTD DGM / GM", !!g.ttd_dgm || i >= 5, g.ttd_dgm],
      ["Dir", "TTD Director", !!g.ttd_dir || i >= 5, g.ttd_dir],
      ["Fin", "Diterima Finance", i >= 6, g.tgl_serah_finance],
    ];
    const next = steps.findIndex((x) => !x[2]);
    const cap = g.status === "Batal" ? "Dibatalkan" : g.status === "Draft" ? (g.dibuat_admin ? "Menunggu persetujuan PIC" : "Draft, belum diajukan")
      : next === 0 ? "" : next === 1 ? "Menunggu dicetak Tim Admin" : next === 2 || next === 3 ? `Menunggu TTD ${[!steps[2][2] && "DGM/GM", !steps[3][2] && "Dir"].filter(Boolean).join(" & ")}`
      : next === 4 ? "Menunggu diterima Finance" : `✔ Diterima ${g.tgl_serah_finance ? short(g.tgl_serah_finance) : ""}${g.penerima_finance ? ` · ${g.penerima_finance}` : ""}`;
    const bar = g.status === "Batal" ? "" : `<ol class="gp-steps">${steps.map(([l, t, ok, d], k) =>
      `<li class="${ok ? "ok" : k === next ? "now" : ""}" title="${esc(t)}: ${ok ? (d ? fmtDate(String(d).slice(0, 10)) : "selesai") : "belum"}"><i></i>${l}</li>`).join("")}</ol>`;
    const terima = can("terima") && ["Dicetak", "Proses TTD", "Signed"].includes(g.status)
      ? `<label class="gp-serah" title="Centang bila dokumen fisik GP sudah diterima Finance"><input type="checkbox" data-serah="${g.id}" /> Terima</label>` : "";
    return `<div class="gp-prog"><div class="gp-prog-h"><span class="badge ${STATUS[g.status]}">${esc(g.status)}</span>${terima}</div>${bar}${cap ? `<span class="sub2 ell" title="${esc(cap)}">${esc(cap)}</span>` : ""}</div>`;
  }
  function rowHtml(g, see) {
    let net = "";
    if (see) {
      if (!g.lines.length) net = dash;
      else if (g.r.kurang) net = `<span class="badge b-orange" title="${g.r.kurang} barang belum ada HPP">HPP belum lengkap</span>`;
      else net = g.r.ceo ? `<span class="badge b-red">${pct(g.r.netPct)} · CEO</span>` : pct(g.r.netPct);
    }
    return `<tr data-gid="${g.id}">
      <td><strong class="mono-sm">${esc(noGp(g))}</strong></td>
      <td>${short(g.created_at.slice(0, 10))}<span class="ell sub2">${esc(g.kode)}</span></td>
      <td><span class="ell" title="${esc(g.customer)}"><strong>${esc(g.customer || "–")}</strong></span><span class="ell sub2" title="${esc(g.deskripsi)}">${esc([g.project_code, g.deskripsi].filter(Boolean).join(" · ") || "")}</span></td>
      <td><span class="ell mono-sm" title="${esc(g.no_po || "")}">${esc((g.no_po || "").trim() || "–")}</span></td>
      <td class="num">${g.lines.length ? rp(g.r.dpp) : dash}</td>
      ${see ? `<td class="num">${net}</td>` : ""}
      <td>${progres(g)}</td>
      <td>${g.late ? `<span class="gp-late">⚠ ${g.umur} hari ${LATE_TXT[g.status]}</span>` : ""}${g.kembar.length ? `<span class="gp-late gp-kembar" title="${esc(g.kembar.map((k) => `${noGp(k.g)}: ${k.alasan}`).join("\n"))}">⚠ Potensi kembar: ${esc(g.kembar.map((k) => noGp(k.g)).join(", "))}</span>` : ""}${g.baru.length ? (g.baruSiap.length
        ? `<span class="gp-late gp-baru-siap" title="${esc(g.baruSiap.map((l) => `${l.search_desc} → ${baruCocok(l).no}`).join("\n"))}">🆕 ${g.baruSiap.length} item baru sudah ada di item list · revisi ke No. Item</span>`
        : `<span class="gp-baru-tag" title="${esc(g.baru.map((l) => l.search_desc).join("\n"))}">🆕 ${g.baru.length} item baru (belum di Navision)</span>`) : ""}</td>
    </tr>`;
  }
  // ---------- Summary ----------
  const BLN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const perOf = (g) => (g.tgl_serah_finance || g.tgl_cetak || g.created_at || "").slice(0, 7);
  const perLbl = (p) => (p.length === 7 ? `${BLN[+p.slice(5) - 1]} ${p.slice(0, 4)}` : p.length === 4 ? `Tahun ${p}` : "Semua periode");
  function renderSummary(all) {
    const base = all.filter((g) => (st.sumBasis === "selesai" ? g.status === "Diserahkan Finance" : g.status !== "Batal"));
    const pers = [...new Set(base.map(perOf).filter(Boolean))].sort().reverse();
    const years = [...new Set(pers.map((p) => p.slice(0, 4)))];
    if (st.sumPer && ![...pers, ...years].includes(st.sumPer)) st.sumPer = "";
    $("#gpSumPer").innerHTML = `<option value="">Semua periode</option>${years.map((y) => `<option value="${y}">Tahun ${y}</option>`).join("")}${pers.map((p) => `<option value="${p}">${perLbl(p)}</option>`).join("")}`;
    $("#gpSumPer").value = st.sumPer; $("#gpSumBasis").value = st.sumBasis;
    const rows = base.filter((g) => !st.sumPer || perOf(g).startsWith(st.sumPer));
    const see = seeHpp();
    const tot = (xs) => xs.reduce((a, g) => ({ n: a.n + 1, dpp: a.dpp + (g.r.dpp || 0), hpp: a.hpp + (g.r.hppT || 0), gp: a.gp + (g.r.gp || 0), net: a.net + (g.r.net || 0), ceo: a.ceo + (g.r.ceo ? 1 : 0) }), { n: 0, dpp: 0, hpp: 0, gp: 0, net: 0, ceo: 0 });
    const T = tot(rows);
    const grp = (key) => { const m = new Map(); rows.forEach((g) => { const k = key(g) || "–"; if (!m.has(k)) m.set(k, []); m.get(k).push(g); }); return [...m].map(([k, xs]) => [k, tot(xs)]).sort((a, b) => b[1].dpp - a[1].dpp); };
    const tbl = (title, label, data, lim = 15) => `<section class="card flow"><header class="card-head"><h3>${title}</h3></header><div class="table-wrap"><table class="listing gp-sumt"><thead><tr><th>${label}</th><th class="num">GP</th><th class="num">DPP (Rp)</th>${see ? `<th class="num">Laba kotor</th><th class="num">Laba bersih</th><th class="num">% bersih</th>` : ""}</tr></thead><tbody>${data.slice(0, lim).map(([k, t]) => `<tr><td>${esc(k)}</td><td class="num">${t.n}</td><td class="num">${rp(t.dpp)}</td>${see ? `<td class="num">${rp(t.gp)}</td><td class="num">${rp(t.net)}</td><td class="num">${t.dpp ? pct(t.net / t.dpp) : "–"}</td>` : ""}</tr>`).join("")}</tbody></table></div></section>`;
    const rs = (v) => (Math.abs(v) >= 1e9 ? `${nf1.format(v / 1e9)} M` : Math.abs(v) >= 1e6 ? `${nf1.format(v / 1e6)} jt` : rp(v));
    const kp = (l, v, a) => `<div class="kpi" style="--accent:${a}"><div class="label">${l}</div><div class="value">${v}</div></div>`;
    const proses = all.filter((g) => ["Dicetak", "Proses TTD", "Signed"].includes(g.status)).length;
    $("#gpSum").innerHTML = `<div class="kpis gp-kpis">${kp(`Jumlah GP (${perLbl(st.sumPer)})`, nf.format(T.n), "#1f5eff")}${kp("Total DPP", `Rp ${rs(T.dpp)}`, "#1f5eff")}
        ${see ? kp("Laba kotor", `Rp ${rs(T.gp)} · ${T.dpp ? pct(T.gp / T.dpp) : "–"}`, "#1e8e4f") + kp("Laba bersih", `Rp ${rs(T.net)} · ${T.dpp ? pct(T.net / T.dpp) : "–"}`, "#1e8e4f") + kp("Laba bersih < batas (CEO)", T.ceo, "#c62828")
          : kp("Laba", "🔒 buka HPP", "#5f6b7a")}${kp("Dicetak, belum ke Finance", proses, "#d9730d")}</div>
      <div class="gp-sum-grid">${tbl("📅 Per bulan", "Bulan", grp(perOf).sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([k, t]) => [perLbl(k), t]), 24)}${tbl("👤 Per pembuat / sales", "Kode", grp((g) => g.kode))}
        ${tbl("🏢 Top customer", "Customer", grp((g) => g.customer))}${tbl("📁 Per project code", "Project", grp((g) => g.project_code))}</div>`;
  }

  function fillSelect(sel, values, allLabel, cur) {
    $(sel).innerHTML = `<option value="">${allLabel}</option>` + values.map((v) => `<option${v === cur ? " selected" : ""}>${esc(v)}</option>`).join("");
  }

  function applyActions() {
    $$("[data-tim]", actions).forEach((b) => (b.hidden = !isTim()));
    $$("[data-admin]", actions).forEach((b) => (b.hidden = !isAdmin()));
    $('[data-gact="new"]', actions).hidden = !st.akses || !can("buat");
    const bt = $('[data-gact="ttd"]', actions);
    bt.hidden = !st.akses || !can("buat") || me()?.gp_peran !== "pembuat";
    bt.classList.toggle("warn-dot", !bt.hidden && TT.loaded && !TT.img);
    bt.textContent = !bt.hidden && TT.loaded && !TT.img ? "✍ Simpan TTD" : "✍ TTD saya";
    $('[data-gact="ongkir"]', actions).hidden = !st.akses || !can("ongkir");
    $('[data-gact="unggah"]', actions).hidden = !can("unggah");
    $('[data-gact="xlsx"]', actions).hidden = !st.akses;
  }

  // =====================================================================
  // FORM GP
  // =====================================================================
  let F = null; // state form yang sedang dibuka

  function openForm(id) {
    if (!st.cfg) return toast("Data GP belum termuat.", "err");
    const h = id ? st.headers.find((x) => x.id === id) : null;
    if (id && !h) return toast("GP tidak ditemukan.", "err");
    const lines = h ? st.lines.filter((l) => l.gp_id === h.id).sort((a, b) => a.urut - b.urut).map((l) => {
      const lh = st.lineHpp.get(l.id);
      return { item_no: l.item_no, search_desc: l.search_desc, deskripsi: l.deskripsi, qty: +l.qty, harga_jual: +l.harga_jual, kat_berat: l.kat_berat, note: l.note || "", hpp: lh ? +lh.hpp : null, manual: lh ? lh.manual : false };
    }) : [];
    F = {
      id: h?.id || null,
      h: h ? { ...h } : { status: "Draft", kode: me()?.gp_kode || st.kodes[0]?.kode || (isTim() ? "__baru" : undefined), dibuat_oleh: me()?.id, dibuat_nama: me()?.nama, revisi: 0, moda: "laut", berat_volume: true, asuransi: null, tujuan: "",
        biaya_insentif: 0, biaya_instalasi: 0, biaya_lain: 0, pend_cn: 0, pend_cn_ket: "", pend_lain: 0, pend_lain_ket: "" },
      lines,
      logs: [],
      tab: h ? "barang" : "info",
    };
    prefillHpp();
    renderForm();
    readHeaderFields();
    F.snap = formSnap();
    mForm.hidden = false;
    if (F.id) loadLogs(F.id); else isiNomor();
  }

  // ---------- Tutup form: tanya dulu bila ada perubahan belum disimpan ----------
  const formSnap = () => JSON.stringify([{ ...F.h, no_gp_baru: null }, F.lines.map((l) => ({ ...l, src: null }))]);
  function tutupForm() {
    if (!F || mForm.hidden) return;
    if (!canEdit()) { mForm.hidden = true; return; }
    readHeaderFields();
    if (formSnap() === F.snap) { mForm.hidden = true; return; }
    const draft = !F.id || F.h.status === "Draft";
    $("#gpKeluarTxt").textContent = draft
      ? "Ada isian yang belum disimpan. Simpan sebagai draft supaya bisa dilanjutkan nanti?"
      : "Ada perubahan yang belum disimpan. Simpan perubahan sebelum menutup?";
    $("#gpKeluarSimpan").textContent = draft ? "Simpan draft" : "Simpan perubahan";
    mKeluar.hidden = false;
    $("#gpKeluarSimpan").focus();
  }
  mForm.beforeClose = tutupForm;
  mKeluar.addEventListener("click", (e) => {
    const a = e.target.closest("[data-keluar]")?.dataset.keluar;
    if (!a) return;
    mKeluar.hidden = true;
    if (a === "buang") mForm.hidden = true;
    else if (a === "simpan") simpan({});
  });

  // No. GP untuk GP baru: diisi nomor berikutnya (bisa diubah; nomor lebih besar menjadi titik lanjut urutan)
  async function isiNomor(paksa = false) {
    if (!F || F.id) return;
    if (F.noEdited && !paksa) return;
    const kode = F.h.kode === "__baru" ? (F.h.pic_kode || "").trim().toUpperCase() : F.h.kode;
    if (!kode) return;
    const { data, error } = await sb.rpc("gp_nomor_berikut", { p_kode: kode });
    if (error || !data || !F || F.id) return;
    F.h.no_gp_baru = data;
    F.noEdited = false;
    const el = $('#gpForm [name="no_gp_baru"]'); if (el) el.value = data;
  }

  // Barang yang belum punya HPP (mis. GP buatan MRP) diisi Unit Cost (cadangan: rata-rata stok / average ledger); sisanya manual
  function prefillHpp() {
    if (!F || !seeHpp() || !canEdit()) return;
    for (const l of F.lines) {
      if (l.hpp != null) continue;
      const ac = acuanOf(l.item_no);
      if (ac) { l.hpp = ac.hpp; l.manual = ac.src !== "uc"; l.src = ac.src; }
    }
  }

  async function loadLogs(id) {
    const { data } = await sb.from("gp_log").select("*").eq("gp_id", id).order("id", { ascending: false });
    if (!F || F.id !== id) return;
    F.logs = data || [];
    const el = $("#gpfLog");
    if (el) el.innerHTML = F.logs.length ? F.logs.map((l) => `<li><span class="muted">${fmtDateTime(l.created_at)}</span> · <strong>${esc(l.aksi)}</strong>${l.oleh_nama ? ` · ${esc(l.oleh_nama)}` : ""}${l.catatan ? ` — ${esc(l.catatan)}` : ""}</li>`).join("") : `<li class="muted">Belum ada riwayat.</li>`;
  }

  const canEdit = () => {
    if (!F) return false;
    const s = F.h.status;
    if (s === "Batal") return false;
    if (!F.id) return can("buat") && (isTim() || !!me()?.gp_kode);
    if (s !== "Draft") return can("ubah_setelah");
    if (!can("ubah_draft")) return false;
    if (isTim() || can("semua_gp") && can("ubah_setelah")) return true;
    return F.h.dibuat_oleh === me()?.id || (!!me()?.gp_kode && F.h.kode === me().gp_kode);
  };
  const hppEditable = (l) => seeHpp() && canEdit() && (can("ubah_setelah") || (can("hpp_manual") && (l.hpp == null || l.manual)));
  const formItems = () => F.lines.filter((l) => l.kat_berat != null && beratList()[l.kat_berat]).map((l) => ({ k: l.kat_berat, q: l.qty }));

  // biaya otomatis (kirim, packing, asuransi) mengikuti barang & tujuan
  function hitungBiaya() {
    const h = F.h;
    const dppAs = dppBarang(F.lines);
    const nJasa = F.lines.filter(isJasa).length;
    const o = hitungOngkir(formItems(), h.tujuan, h.moda, h.berat_volume !== false);
    const pk = hitungPacking(formItems());
    const jabo = h.tujuan === JABO;
    const asurOn = h.asuransi == null ? !!h.tujuan && !jabo : h.asuransi;
    const packOn = h.packing == null ? !!h.tujuan && !jabo : h.packing;
    return {
      o, pk, jabo, asurOn, packOn, dppAs, nJasa,
      biaya_kirim: h.ongkir_manual ? Math.max(0, +h.biaya_kirim || 0) : o.biaya, ongkir_manual: !!h.ongkir_manual, ongkir_pembeli: !!h.ongkir_pembeli,
      biaya_packing: packOn ? pk.total : 0, biaya_asuransi: Math.round(asuransiOf(dppAs, asurOn)),
      biaya_insentif: +h.biaya_insentif || 0, biaya_instalasi: +h.biaya_instalasi || 0, biaya_lain: +h.biaya_lain || 0,
      pend_cn: +h.pend_cn || 0, pend_lain: +h.pend_lain || 0,
    };
  }

  function renderForm() {
    const h = F.h, ed = canEdit(), see = seeHpp();
    const dis = ed ? "" : "disabled";
    const v = (k) => esc(h[k] ?? "");
    const statusBadge = `<span class="badge ${STATUS[h.status] || "b-gray"}">${esc(h.status)}</span>`;
    const title = F.id ? `GP ${esc(noGp(h))}` : `GP baru <span class="hint" id="gpfNoHint">nomor ${esc(`GP-${h.kode || "?"}-${new Date().getFullYear()}-…`)} terbit saat disimpan</span>`;
    let banner = "";
    if (st.boleh && !see) banner = `<div class="gp-fbanner lock">🔒 HPP terkunci. Buka HPP untuk melihat &amp; mengisi HPP${ed ? " dan menyimpan GP" : ""}. <button type="button" class="btn primary sm" data-fact="buka">Buka HPP</button></div>`;
    else if (!st.boleh) banner = `<div class="gp-fbanner lock">🔒 Kolom HPP estimate &amp; laba kotor diisi Tim Admin setelah GP diajukan.</div>`;
    if (F.id && !ed && h.status !== "Batal" && !isTim()) banner += `<div class="gp-fbanner">GP sudah diajukan, perubahan dilakukan oleh Tim Admin.</div>`;
    if (F.id && h.status === "Draft" && h.dibuat_admin) banner += me()?.gp_peran === "pembuat"
      ? `<div class="gp-fbanner warn">✍ GP ini dibuatkan ${esc(h.dibuat_admin)} (Tim Admin) atas nama Anda. Periksa isinya, lalu klik <b>Setujui &amp; ajukan</b> untuk menandatangani secara digital.</div>`
      : `<div class="gp-fbanner">⏳ Menunggu persetujuan &amp; tanda tangan digital ${esc(h.dibuat_nama || h.kode)}.</div>`;
    if (F.id && h.ttd_iam_manual && h.status !== "Draft") banner += `<div class="gp-fbanner">Diproses tanpa TTD digital: kotak IAM ditandatangani fisik di dokumen cetak.</div>`;
    if (F.id && isTim() && ["Dicetak", "Proses TTD", "Signed", "Diserahkan Finance"].includes(h.status)) banner += `<div class="gp-fbanner warn">GP ini sudah dicetak. Menyimpan perubahan membuat revisi R${(h.revisi || 0) + 1}: versi lama disimpan, GP perlu dicetak &amp; ditandatangani ulang, lalu diserahkan lagi ke Finance.</div>`;

    $("#gpForm").innerHTML = `
      <header class="modal-head gp-fhead"><h2>${title}</h2>${F.id && isAdmin() ? `<button type="button" class="btn light sm gp-nomor-btn" data-fact="nomor" title="Admin: ubah nomor GP (mis. salah ketik / dobel). Tercatat di riwayat, Selling PO ikut ter-update.">✏ Ubah nomor</button>` : ""}${F.id ? statusBadge : ""}
        <span class="hint">${F.id ? `Dibuat ${esc(h.dibuat_nama || h.kode)} · ${fmtDateTime(h.created_at)}${h.diproses_nama ? ` · diproses ${esc(h.diproses_nama)}` : ""}` : (isTim() ? `Diisi oleh ${esc(me()?.nama || "")}` : `Pembuat: ${esc(me()?.nama || "")}`)}</span>
        <button type="button" class="close" data-gclose aria-label="Tutup">✕</button></header>
      ${banner}<div id="gpfDup"></div>
      <nav class="gp-ftabs" role="tablist">
        <button type="button" class="tab" data-ftab="info" role="tab">📝 Info GP</button>
        <button type="button" class="tab" data-ftab="barang" role="tab">📦 Barang <span class="count" id="gpfNBrg"></span></button>
        <button type="button" class="tab" data-ftab="biaya" role="tab">💰 Biaya &amp; Laba</button>
        ${F.id ? `<button type="button" class="tab" data-ftab="proses" role="tab">🧾 Proses &amp; Riwayat</button>` : ""}
        <span class="gp-ftab-sum" id="gpfTabSum"></span>
      </nav>
      <div class="gp-fpane" data-fpane="info">
      <div class="form-grid gp-hgrid">
        ${!F.id && isTim() ? `<label class="span2">Dibuat untuk (PIC) <span class="hint">nomor GP mengikuti kode PIC</span><select name="kode">${
          [...new Map([...(me()?.gp_kode ? [{ kode: me().gp_kode, nama: `${me().nama} (saya)` }] : []), ...st.kodes].map((k) => [k.kode, k])).values()]
            .map((k) => `<option value="${esc(k.kode)}"${k.kode === h.kode ? " selected" : ""}>${esc(k.kode)} · ${esc(k.nama)}</option>`).join("")}
          <option value="__baru"${h.kode === "__baru" ? " selected" : ""}>＋ PIC baru…</option></select></label>
        <label class="gp-picbaru" ${h.kode === "__baru" ? "" : "hidden"}>Kode PIC baru <span class="hint">2–5 huruf</span><input name="pic_kode" maxlength="5" value="${esc(h.pic_kode || "")}" style="text-transform:uppercase" /></label>
        <label class="gp-picbaru" ${h.kode === "__baru" ? "" : "hidden"}>Nama PIC baru<input name="pic_nama" value="${esc(h.pic_nama || "")}" /></label>` : ""}
        ${!F.id ? `<label>No. GP <span class="hint">otomatis · bisa diubah</span><input name="no_gp_baru" value="${esc(h.no_gp_baru || "")}" placeholder="GP-${esc(h.kode && h.kode !== "__baru" ? h.kode : "KODE")}-${new Date().getFullYear()}-…" autocomplete="off" style="text-transform:uppercase" /></label>` : ""}
        <label class="span2">Name Customer<input name="customer" value="${v("customer")}" ${dis} list="gpDlCust" autocomplete="off" /></label>
        <label class="gp-req">Project Code <span class="req">* wajib</span><input name="project_code" value="${v("project_code")}" ${dis} required placeholder="⚠ wajib diisi" class="${(F.h.project_code || "").trim() ? "" : "gp-miss"}" /><span class="gp-req-msg" ${(F.h.project_code || "").trim() ? "hidden" : ""}>⚠ Project Code belum diisi</span></label>
        <label>No PO / SPK<input name="no_po" value="${v("no_po")}" ${dis} /></label>
        <label class="span2">Description<input name="deskripsi" value="${v("deskripsi")}" ${dis} /></label>
        <label>Termin<input name="termin" value="${v("termin")}" ${dis} placeholder="mis. TOP 30 hari" /></label>
        <label>Deadline<input name="deadline" type="date" value="${v("deadline")}" ${dis} /></label>
        <label>Wapu / Non Wapu<select name="wapu" ${dis}><option value="">–</option>${["Non Wapu", "Wapu"].map((x) => `<option${h.wapu === x ? " selected" : ""}>${x}</option>`).join("")}</select></label>
      </div>
      <datalist id="gpDlCust">${[...new Set(st.headers.map((x) => x.customer).filter(Boolean))].map((x) => `<option value="${esc(x)}">`).join("")}</datalist>
      <label class="gp-note">Catatan<textarea name="catatan" rows="2" ${dis}>${esc(h.catatan || "")}</textarea></label>
      <div class="gp-fnext"><button type="button" class="btn light" data-ftab="barang">Lanjut ke Barang →</button></div>
      </div>
      <div class="gp-fpane" data-fpane="barang">
      ${ed ? `<div class="gp-ppnmode" id="gpfPpn">${ppnToggle()}</div>` : ""}
      ${ed ? `<div class="gp-search"><span aria-hidden="true">🔍</span><input id="gpfSearch" type="search" autocomplete="off" placeholder="Cari barang dari Search Desc, deskripsi, atau No. Item, lalu Enter" aria-controls="gpfSugg" aria-expanded="false" /><ul class="gp-sugg" id="gpfSugg" role="listbox" hidden></ul></div>
        <div class="gp-glbar"><button type="button" class="btn light sm" data-addgl title="Untuk jasa konfigurasi, teskom, instalasi, dll. yang tidak punya No. Item">➕ Baris GL (jasa / non-item)</button><button type="button" class="btn light sm" data-addbaru title="Barang yang belum ada di Navision (belum pernah PO), HPP estimate diisi manual. Setelah item terdaftar, ganti ke No. Item lewat revisi.">🆕 Item baru (belum di Navision)</button><span class="hint">Deskripsi, harga jual &amp; HPP diisi manual.</span></div>
        <div class="gp-swapbar" id="gpfSwap" hidden></div>` : ""}
      <div class="table-wrap gp-lines-wrap"><table class="gp-lines" id="gpfLines"></table></div>
      <div class="gp-fnext"><button type="button" class="btn light" data-ftab="biaya">Lanjut ke Biaya &amp; Laba →</button></div>
      </div>
      <div class="gp-fpane" data-fpane="biaya">
      <div class="gp-panels"><div class="gp-panel" id="gpfOps"></div><div class="gp-panel" id="gpfSum"></div></div>
      </div>
      <div class="gp-fpane" data-fpane="proses">
      <section id="gpfProses"></section>
      ${F.id ? `<div class="gp-log"><h3>Riwayat</h3><ol id="gpfLog"><li class="muted">Memuat…</li></ol></div>` : ""}
      </div>
      <p class="auth-msg" id="gpfMsg" role="alert"></p>
      <footer class="modal-foot gp-foot" id="gpfFoot"></footer>
      <section class="gp-inline-prev" id="gpfPrev" hidden></section>`;
    renderLines();
    renderProses();
    renderFoot();
    goTab(F.tab);
    if (F.logs.length) loadLogs(F.id);
  }
  function goTab(t) {
    if (!F) return;
    if (t === "proses" && !F.id) t = "info";
    F.tab = t;
    $$("#gpForm [data-fpane]").forEach((p) => (p.hidden = p.dataset.fpane !== t));
    $$("#gpForm .gp-ftabs [data-ftab]").forEach((b) => { b.classList.toggle("on", b.dataset.ftab === t); b.setAttribute("aria-selected", String(b.dataset.ftab === t)); });
  }

  function katOptions(cur) {
    return `<option value="">– tanpa ongkir –</option>` + beratList().map((b, i) => `<option value="${i}"${+cur === i && cur != null ? " selected" : ""}>${esc(b.nama)}</option>`).join("");
  }

  // Harga jual diketik include / exclude PPN (disimpan tetap sebagai harga sebelum PPN = DPP)
  const ppnF = () => 1 + (+st.cfg?.ppn_persen || 0);
  const isIncl = () => (F && F.incl != null ? F.incl : localStorage.getItem("gpHargaIncl") === "1");
  function ppnToggle() {
    const inc = isIncl(), p = nf1.format((ppnF() - 1) * 100);
    return `<span class="gp-ppn-l">Harga jual diketik:</span>
      <div class="tabs gp-ppn-tabs" role="radiogroup"><button type="button" class="tab ${inc ? "" : "on"}" data-incl="0" aria-pressed="${!inc}">Exclude PPN (DPP)</button><button type="button" class="tab ${inc ? "on" : ""}" data-incl="1" aria-pressed="${inc}">Include PPN ${p}%</button></div>
      <span class="hint">${inc ? `Angka yang diketik dibagi ${ppnF().toFixed(2).replace(".", ",")} → DPP. Perhitungan GP tetap pakai DPP.` : `Angka yang diketik = harga sebelum PPN.`}</span>`;
  }

  function renderLines() {
    const ed = canEdit(), see = seeHpp();
    const rows = F.lines.map((l, i) => {
      const gl = isGL(l), baru = isBaru(l), cocok = baru ? baruCocok(l) : null;
      const it = gl || baru ? null : st.itemMap.get(l.item_no);
      const stok = it ? +it.stok : null;
      const sub = (+l.qty || 0) * (+l.harga_jual || 0);
      const hsub = l.hpp == null ? null : (+l.qty || 0) * l.hpp;
      const gpu = l.hpp == null ? null : (+l.harga_jual || 0) - l.hpp;
      const gps = hsub == null ? null : sub - hsub;
      const hppCell = hppEditable(l)
        ? `<input class="gp-num hpp${l.hpp == null || l.manual ? " need" : ""}" type="number" min="0" step="1000" data-li="${i}" data-lk="hpp" value="${l.hpp ?? ""}" placeholder="isi HPP" aria-label="HPP baris ${i + 1}" />${(l.src === "stok" || l.src === "avg") ? `<small class="gp-src">${SRC_TXT[l.src]}</small>` : ""}`
        : rp(l.hpp);
      const hppCols = see
        ? `<td class="num">${hppCell}</td><td class="num">${rp(hsub)}</td><td class="num">${rp(gpu)}</td><td class="num">${rp(gps)}</td><td class="num">${sub && gps != null ? pct(gps / sub) : "–"}</td>`
        : (i === 0 ? `<td class="gp-locked" colspan="5" rowspan="${F.lines.length}">🔒 ${st.boleh ? "HPP terkunci" : "diisi Tim Admin"}</td>` : "");
      return `<tr>
        <td class="num">${i + 1}</td>
        <td class="gp-item">${gl ? (ed
            ? `<span class="badge b-purple gp-glbadge">GL</span><input class="gp-txt gp-gldesc${l.search_desc ? "" : " need"}" data-li="${i}" data-lk="search_desc" value="${esc(l.search_desc || "")}" placeholder="Deskripsi, mis. Jasa konfigurasi" aria-label="Deskripsi GL baris ${i + 1}" maxlength="120" />
               <input class="gp-txt gp-gldet" data-li="${i}" data-lk="deskripsi" value="${esc(l.deskripsi || "")}" placeholder="Detail (opsional), mis. Teskom 3 ruang meeting" aria-label="Detail GL baris ${i + 1}" maxlength="250" />`
            : `<b>${esc(l.search_desc || "–")}</b><small>${esc(l.deskripsi || "")}${l.deskripsi ? " · " : ""}<span class="badge b-purple">GL</span></small>`)
          : baru ? (ed
            ? `<span class="badge b-orange gp-glbadge" title="Belum ada No. Item di Navision">🆕 ITEM BARU</span><input class="gp-txt gp-gldesc${l.search_desc ? "" : " need"}" data-li="${i}" data-lk="search_desc" value="${esc(l.search_desc || "")}" placeholder="Search Desc / tipe, mis. MAXHUB XT65" aria-label="Tipe item baru baris ${i + 1}" maxlength="120" />
               <input class="gp-txt gp-gldet" data-li="${i}" data-lk="deskripsi" value="${esc(l.deskripsi || "")}" placeholder="Deskripsi, mis. Interactive Flat Panel 65&quot;" aria-label="Deskripsi item baru baris ${i + 1}" maxlength="250" />`
            : `<b>${esc(l.search_desc || "–")}</b><small>${esc(l.deskripsi || "")}${l.deskripsi ? " · " : ""}<span class="badge b-orange">🆕 item baru</span></small>`)
            + (cocok ? `<div class="gp-baru-cocok">✅ Sudah ada di item list: <b>${esc(cocok.no)}</b> · ${esc(cocok.search_desc || "")}${ed ? ` <button type="button" class="btn light sm" data-lswap="${i}" data-sno2="${esc(cocok.no)}">Pakai item ini</button>` : ""}</div>` : "")
            + (ed ? `<button type="button" class="btn light sm gp-swapbtn" data-lswap="${i}" title="Item sudah terdaftar di Navision? Ganti baris ini ke No. Item asli">🔄 Ganti ke No. Item</button>` : "")
          : `<b>${esc(l.search_desc || l.item_no || "–")}</b><small>${esc(l.deskripsi || "")}${l.item_no ? ` · ${esc(l.item_no)}` : ""}</small>`}
          ${gl ? "" : ed ? `<select class="gp-kat" data-li="${i}" data-lk="kat_berat" title="Kategori berat untuk ongkir & packing">${katOptions(l.kat_berat)}</select>`
               : (l.kat_berat != null && beratList()[l.kat_berat] ? `<small class="muted">Ongkir: ${esc(beratList()[l.kat_berat].nama)}</small>` : "")}</td>
        <td class="num">${gl ? `<span class="muted" title="Baris GL tidak memakai stok">jasa</span>` : baru ? `<span class="badge b-orange" title="Belum ada di Navision">belum ada</span>` : stok == null ? dash : stok > 0 ? nf.format(stok) : `<span class="badge b-orange">tanpa stok</span>`}</td>
        <td class="num">${ed ? `<input class="gp-num qty" type="number" min="0" step="1" data-li="${i}" data-lk="qty" value="${l.qty}" aria-label="Qty baris ${i + 1}" />` : nf.format(l.qty)}</td>
        <td class="num">${ed ? `<input class="gp-num price${l.harga_jual ? "" : " need"}" type="number" min="0" step="1" data-li="${i}" data-lk="harga_jual" value="${l.harga_jual ? (isIncl() ? Math.round(l.harga_jual * ppnF()) : +(+l.harga_jual).toFixed(2)) : 0}" aria-label="Harga jual baris ${i + 1} ${isIncl() ? "include" : "exclude"} PPN" />
          ${l.harga_jual ? `<span class="gp-ppn-hint">${isIncl() ? `= DPP ${rp(l.harga_jual)}` : `incl PPN ${rp(l.harga_jual * ppnF())}`}</span>` : ""}` : rp(l.harga_jual)}</td>
        <td class="num">${rp(sub)}</td>${hppCols}
        <td>${ed ? `<input class="gp-txt" data-li="${i}" data-lk="note" value="${esc(l.note || "")}" aria-label="Note baris ${i + 1}" />` : esc(l.note || "")}</td>
        <td>${ed ? `<button type="button" class="gp-del" data-ldel="${i}" aria-label="Hapus baris ${i + 1}">×</button>` : ""}</td>
      </tr>`;
    }).join("");
    const r = ringkas(F.lines, hitungBiaya());
    $("#gpfLines").innerHTML = `<thead><tr><th class="num">No</th><th>Barang</th><th class="num">Stok</th><th class="num">Qty</th><th class="num">Harga jual / unit</th><th class="num">Sub-total</th>
      ${see ? `<th class="num">HPP estimate / unit</th><th class="num">HPP sub-total</th><th class="num">Laba kotor / unit</th><th class="num">Laba kotor sub-total</th><th class="num">%GP</th>` : `<th colspan="5">HPP estimate &amp; laba kotor</th>`}
      <th>Note</th><th></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="13" class="muted">Belum ada barang.${canEdit() ? " Cari dari Search Desc di atas." : ""}</td></tr>`}
      <tr class="gp-tot"><td colspan="5">Total Packages (DPP)</td><td class="num">${rp(r.dpp)}</td>${see ? `<td></td><td class="num">${rp(r.hppT)}</td><td></td><td class="num">${rp(r.gp)}</td><td class="num">${pct(r.gpPct)}</td>` : `<td colspan="5"></td>`}<td colspan="2"></td></tr></tbody>`;
    renderPanels();
    renderDup();
    renderFoot();
  }

  // Peringatan potensi GP kembar (GP baru / Draft): dorong revisi GP lama
  function dupForm() {
    if (!F || (F.id && F.h.status !== "Draft") || !canEdit()) return [];
    return cariKembar({ id: F.id, customer: F.h.customer, project_code: F.h.project_code, no_po: F.h.no_po, lines: F.lines });
  }
  function renderDup() {
    const box = $("#gpfDup"); if (!box) return;
    const d = dupForm();
    const html = d.length ? `<div class="gp-fbanner warn gp-dup"><div>⚠ <b>Potensi GP kembar.</b> Sudah ada GP yang mirip. Kalau ini perubahan dari GP lama (harga, qty, barang), <b>revisi GP lama</b> saja supaya nomor GP tidak dobel.</div>
      <ul>${d.map(({ g, alasan }) => `<li><b>${esc(noGp(g))}</b> · ${esc(g.customer || "–")}${g.project_code ? ` · ${esc(g.project_code)}` : ""}${g.no_po ? ` · PO ${esc(g.no_po)}` : ""} · <span class="badge ${STATUS[g.status] || "b-gray"}">${esc(g.status)}</span> <span class="sub2">(${esc(alasan)})</span>
        <button type="button" class="btn light sm" data-fact="dupopen" data-dupid="${g.id}">Buka &amp; revisi ${esc(noGp(g))}</button></li>`).join("")}</ul></div>` : "";
    if (box.innerHTML !== html) box.innerHTML = html; // jangan gambar ulang bila sama (tombol tetap bisa diklik)
  }

  function renderPanels() {
    const h = F.h, ed = canEdit(), see = seeHpp(), dis = ed ? "" : "disabled";
    const b = hitungBiaya();
    const tujuanOpt = `<option value="">– pilih tujuan –</option>` + (st.cfg.tarif || []).map((t) => `<option${t.tujuan === h.tujuan ? " selected" : ""}>${esc(t.tujuan)}</option>`).join("");
    const o = b.o;
    const kirimInfo = !h.tujuan ? "pilih tujuan kirim" : o.na ? "tidak ada tarif udara untuk tujuan ini" : !formItems().length ? "belum ada barang dengan kategori berat"
      : `${b.jabo ? "karton" : "kayu"} · ${nf.format(o.ditagih)} kg ditagih × Rp ${rp(o.tarif)} · ${o.waktu} hari`;
    const pkInfo = b.packOn ? `estimasi acuan · ${b.pk.peti} peti · ${nf1.format(b.pk.m3)} m³` : b.jabo && h.packing == null ? "tidak perlu untuk Jabodetabek" : "tanpa packing kayu";
    const asInfo = b.asurOn ? `${nf1.format((+st.cfg.asuransi_persen || 0) * 100)}% × DPP barang Rp ${rp(b.dppAs)}${b.nJasa ? ` (tanpa ${b.nJasa} baris jasa/teskom/lisensi)` : ""}, min. Rp ${rp(st.cfg.asuransi_min)}` : b.jabo && h.asuransi == null ? "tidak perlu untuk Jabodetabek" : "tidak diasuransikan";
    const ops = (b.ongkir_pembeli ? 0 : b.biaya_kirim) + b.biaya_packing + b.biaya_asuransi + b.biaya_insentif + b.biaya_instalasi + b.biaya_lain;
    const kirimNote = [b.ongkir_manual ? `diubah manual${+o.biaya > 0 ? ` · hitungan sistem Rp ${rp(o.biaya)}` : ""}` : kirimInfo, b.ongkir_pembeli ? "ditanggung pembeli · tidak masuk biaya" : ""].filter(Boolean).join(" · ");
    $("#gpfOps").innerHTML = `<h3>Biaya operasional</h3>
      <div class="gp-kv"><span>Tujuan kirim</span><span><select data-hk="tujuan" ${dis}>${tujuanOpt}</select></span></div>
      <div class="gp-kv"><span>Moda</span><span><select data-hk="moda" ${dis}><option value="laut"${h.moda !== "udara" ? " selected" : ""}>Laut / Darat</option><option value="udara"${h.moda === "udara" ? " selected" : ""}>Udara</option></select>
        <label class="check sm"><input type="checkbox" data-hk="berat_volume" ${h.berat_volume !== false ? "checked" : ""} ${dis} /> berat volume</label></span></div>
      <div class="gp-kv"><span>Biaya pengiriman<small>${esc(kirimNote)}</small></span><span class="gp-kirim${b.ongkir_pembeli ? " pembeli" : ""}">${ed
          ? `<input class="gp-num" type="number" min="0" step="10000" data-hk="biaya_kirim" value="${b.biaya_kirim}" aria-label="Biaya pengiriman" />${b.ongkir_manual ? `<button type="button" class="btn light sm" data-fact="ongkir-auto" title="Kembali ke hitungan sistem">↺ otomatis</button>` : ""}`
          : rp(b.biaya_kirim)}</span></div>
      <div class="gp-kv"><span>Ongkir ditanggung pembeli<small>biaya kirim tidak mengurangi laba</small></span><span><label class="check sm"><input type="checkbox" data-hk="ongkir_pembeli" ${b.ongkir_pembeli ? "checked" : ""} ${dis} /> ya</label></span></div>
      <div class="gp-kv"><span>Packing kayu<small>${esc(pkInfo)}</small></span><span><label class="check sm"><input type="checkbox" data-hk="packing" ${b.packOn ? "checked" : ""} ${dis} /> ${rp(b.biaya_packing)}</label></span></div>
      <div class="gp-kv"><span>Asuransi<small>${esc(asInfo)}</small></span><span><label class="check sm"><input type="checkbox" data-hk="asuransi" ${b.asurOn ? "checked" : ""} ${dis} /> ${rp(b.biaya_asuransi)}</label></span></div>
      ${[["biaya_insentif", "Cadangan insentif"], ["biaya_instalasi", "Instalasi & teknisi"], ["biaya_lain", "Biaya lain-lain"]].map(([k, lb]) =>
        `<div class="gp-kv"><span>${lb}</span><span>${ed ? `<input class="gp-num" type="number" min="0" step="10000" data-hk="${k}" value="${+h[k] || 0}" aria-label="${lb}" />` : rp(h[k])}</span></div>`).join("")}
      <div class="gp-kv total"><span>Total biaya operasional</span><span>${rp(ops)}</span></div>
      ${!(F.pendOn || +h.pend_cn || +h.pend_lain || h.pend_cn_ket || h.pend_lain_ket) ? (ed ? `<div class="gp-pend-add"><button type="button" class="btn light sm" data-fact="pend-on" title="Mis. Credit Note support dari principal yang menutup minus">➕ Tambah pendapatan lain-lain / CN principal</button></div>` : "") : `
      <h3 class="gp-pend-h">Pendapatan lain-lain <small>menambah laba bersih</small>${ed ? `<button type="button" class="btn light sm gp-pend-del" data-fact="pend-off" title="Hapus bagian pendapatan lain-lain">✕ Hapus</button>` : ""}</h3>
      ${[["pend_cn", "Credit Note support principal", "principal / no. CN, mis. Samsung CN-2026-014"], ["pend_lain", "Pendapatan lain-lain", "keterangan, mis. rebate / komisi"]].map(([k, lb, ph]) =>
        `<div class="gp-kv gp-pend"><span>${lb}${ed ? `<input class="gp-txt gp-pend-ket" data-hk="${k}_ket" value="${esc(h[k + "_ket"] || "")}" placeholder="${ph}" maxlength="120" aria-label="Keterangan ${lb}" />` : h[k + "_ket"] ? `<small>${esc(h[k + "_ket"])}</small>` : ""}</span>
          <span>${ed ? `<input class="gp-num" type="number" min="0" step="10000" data-hk="${k}" value="${+h[k] || 0}" aria-label="${lb}" />` : rp(h[k])}</span></div>`).join("")}
      <div class="gp-kv total gp-pend-tot"><span>Total pendapatan lain-lain</span><span>+ ${rp(b.pend_cn + b.pend_lain)}</span></div>`}`;

    const r = ringkas(F.lines, b);
    const batas = +st.cfg.batas_laba_bersih || 0;
    if (see) {
      const pill = !F.lines.length ? "" : r.kurang ? `<span class="badge b-orange">${r.kurang} barang belum ada HPP · GP belum final</span>`
        : r.ceo ? `<span class="badge b-red">Laba bersih ${pct(r.netPct)} &lt; ${pct(batas)} · ajukan ke CEO</span>`
        : `<span class="badge b-green">Laba bersih ${pct(r.netPct)} ≥ ${pct(batas)} · approval normal</span>`;
      $("#gpfSum").innerHTML = `<h3>Ringkasan GP</h3>
        <div class="gp-kv"><span>Total penjualan (DPP)</span><span>${rp(r.dpp)}</span></div>
        <div class="gp-kv"><span>PPN ${nf1.format((+st.cfg.ppn_persen || 0) * 100)}%</span><span>${rp(r.ppn)}</span></div>
        <div class="gp-kv"><span>Total HPP estimate</span><span>${rp(r.hppT)}</span></div>
        <div class="gp-kv"><span>Laba kotor (GP)</span><span>${rp(r.gp)} · ${pct(r.gpPct)}</span></div>
        <div class="gp-kv"><span>Biaya operasional</span><span>− ${rp(r.ops)}</span></div>
        ${r.pend ? `<div class="gp-kv gp-pend-sum"><span>Pendapatan lain-lain${F.h.pend_cn ? "<small>termasuk Credit Note principal</small>" : ""}</span><span>+ ${rp(r.pend)}</span></div>` : ""}
        <div class="gp-kv total"><span>Laba bersih proyek</span><span>${rp(r.net)}</span></div>
        <div class="gp-kv"><span>Net GP ÷ Sales · batas ${pct(batas)}</span><span>${pct(r.netPct)}</span></div>
        <div class="gp-kv"><span>Net GP ÷ COGS</span><span>${pct(r.rCogs)}</span></div>
        <div class="gp-kv"><span>Net GP ÷ (COGS + Opex)</span><span>${pct(r.rOpex)}</span></div>
        <div class="gp-kv"><span>… termasuk cost of fund ${nf1.format((+st.cfg.cost_of_fund || 0) * 100)}%</span><span>${pct(r.rCof)}</span></div>
        <div class="gp-pills">${pill}</div>`;
    } else {
      $("#gpfSum").innerHTML = `<h3>Ringkasan</h3>
        <div class="gp-kv"><span>Total penjualan (DPP)</span><span>${rp(r.dpp)}</span></div>
        <div class="gp-kv"><span>PPN ${nf1.format((+st.cfg.ppn_persen || 0) * 100)}%</span><span>${rp(r.ppn)}</span></div>
        <div class="gp-kv total"><span>Total + PPN</span><span>${rp(r.dpp + r.ppn)}</span></div>
        <div class="gp-kv"><span>Biaya operasional</span><span>${rp(r.ops)}</span></div>
        <div class="gp-pills"><span class="badge b-purple">${st.boleh ? "Buka HPP untuk melihat laba" : "HPP &amp; laba kotor diisi Tim Admin"}</span></div>`;
    }
    const nb = $("#gpfNBrg"); if (nb) nb.textContent = F.lines.length ? `(${F.lines.length})` : "";
    const ts = $("#gpfTabSum");
    if (ts) ts.innerHTML = F.lines.length ? `DPP <b>Rp ${rp(r.dpp)}</b>${see && !r.kurang ? ` · Laba bersih <b class="${r.ceo ? "gp-neg" : "gp-pos"}">${pct(r.netPct)}</b>` : see && r.kurang ? ` · <span class="gp-neg">${r.kurang} HPP kosong</span>` : ""}` : "";
  }

  function renderProses() {
    const h = F.h, box = $("#gpfProses");
    if (!F.id || !["Dicetak", "Proses TTD", "Signed", "Diserahkan Finance"].includes(h.status)) { box.innerHTML = ""; return; }
    const tim = can("serah"), fin = can("terima");
    const cfg = st.cfg;
    const d = (k) => esc(h[k] || "");
    const ttdEd = tim && h.status !== "Diserahkan Finance";
    box.innerHTML = `<div class="gp-proses">
      <div><h3>Tanda tangan</h3>
        <div class="gp-ttd-grid">
          <label>DGM / GM <span class="hint">${esc(cfg.approver_dgm || "")}</span><input type="date" name="ttd_dgm" value="${d("ttd_dgm")}" ${ttdEd ? "" : "disabled"} /></label>
          <label>Director <span class="hint">${esc(cfg.approver_dir || "")}</span><input type="date" name="ttd_dir" value="${d("ttd_dir")}" ${ttdEd ? "" : "disabled"} /></label>
        </div>
        ${ttdEd ? `<button type="button" class="btn light" data-fact="ttd">Simpan tanggal TTD</button>` : ""}
        <p class="hint">Dicetak ${h.tgl_cetak ? fmtDateTime(h.tgl_cetak) : "–"}${h.tgl_signed ? ` · Signed ${fmtDate(h.tgl_signed)}` : ""}</p></div>
      <div><h3>Diterima Finance</h3>
        ${h.status === "Diserahkan Finance" ? `<p>Diterima ${fmtDate(h.tgl_serah_finance)} oleh <strong>${esc(h.penerima_finance)}</strong></p>`
          : fin ? `<div class="gp-ttd-grid"><label>Tanggal terima<input type="date" name="serah_tgl" value="${isoToday()}" /></label><label class="span2">Diterima oleh <span class="hint">(kosong = nama akun Anda)</span><input name="serah_penerima" placeholder="${esc(me()?.nama || "Tim Finance")}" /></label></div>
            <button type="button" class="btn primary" data-fact="serah">✔ Dokumen fisik sudah diterima</button>`
          : `<p class="hint">Dikonfirmasi oleh Finance setelah dokumen fisik GP diterima.</p>`}</div></div>`;
  }

  // GP dibuat Tim Admin untuk PIC lain => PIC yang menyetujui & menandatangani
  function atasNama() {
    const h = F.h, m = me();
    if (!m || m.gp_peran === "pembuat" || !isTim()) return false;
    if (F.id) return !!h.dibuat_oleh && h.dibuat_oleh !== m.id;
    const kode = h.kode === "__baru" ? (h.pic_kode || "").toUpperCase() : h.kode;
    return !!kode && kode !== m.gp_kode;
  }

  function renderFoot() {
    const h = F.h, ed = canEdit(), tim = can("ubah_setelah");
    const own = h.dibuat_oleh === me()?.id || (!!me()?.gp_kode && h.kode === me().gp_kode);
    const btn = [];
    btn.push(`<button type="button" class="btn light" data-gclose>Tutup</button>`);
    if (F.id && isAdmin()) btn.push(`<button type="button" class="btn light danger" data-fact="hapus">Hapus</button>`);
    if (F.id && h.status !== "Batal" && h.status !== "Diserahkan Finance" && (tim || (own && ["Draft", "Diajukan"].includes(h.status)))) btn.push(`<button type="button" class="btn light danger" data-fact="batal">Batalkan GP</button>`);
    if (F.id && tim && ["Diajukan", "Diproses Admin"].includes(h.status)) btn.push(`<button type="button" class="btn light" data-fact="kembalikan">Kembalikan ke pembuat</button>`);
    if (ed) {
      if (!F.id || h.status === "Draft") {
        btn.push(`<button type="button" class="btn light" data-fact="simpan">Simpan draft</button>`);
        if (atasNama()) {
          btn.push(`<button type="button" class="btn light" data-fact="simpan" title="PIC mendapat notifikasi untuk memeriksa, menyetujui &amp; menandatangani digital">Simpan &amp; minta TTD digital PIC</button>`);
          if (can("cetak")) btn.push(`<button type="button" class="btn primary" data-fact="ajukanmanual" title="Tanpa TTD digital: kotak IAM ditandatangani fisik oleh PIC di dokumen cetak">🖨 Simpan &amp; cetak (TTD fisik)</button>`);
        } else btn.push(`<button type="button" class="btn primary" data-fact="ajukan">${F.id && h.dibuat_admin && me()?.gp_peran === "pembuat" ? "✍ Setujui &amp; ajukan (TTD digital)" : "Simpan &amp; ajukan ke Tim Admin"}</button>`);
      } else {
        const rev = ["Dicetak", "Proses TTD", "Signed", "Diserahkan Finance"].includes(h.status);
        btn.push(`<button type="button" class="btn light" data-fact="simpan">${rev ? `Simpan revisi R${(h.revisi || 0) + 1}` : "Simpan"}</button>`);
        if (can("cetak")) btn.push(`<button type="button" class="btn primary" data-fact="cetak">${rev ? "Simpan revisi &amp; preview cetak" : "Simpan &amp; preview cetak"}</button>`);
      }
    }
    if (F.id && st.super && h.status === "Diserahkan Finance") btn.push(`<button type="button" class="btn light danger" data-fact="bukakunci" title="Superadmin: tarik GP dari Finance supaya bisa direvisi">🔓 Buka kunci</button>`);
    if (F.id && can("cetak") && ["Dicetak", "Proses TTD", "Signed", "Diserahkan Finance"].includes(h.status)) btn.push(`<button type="button" class="btn light" data-fact="cetakulang">🖨 Cetak ulang (tanpa perubahan)</button>`);
    btn.splice(1, 0,`<button type="button" class="btn light" data-fact="preview">👁 Preview GP</button>`);
    $("#gpfFoot").innerHTML = btn.join("");
  }

  // ---------- Event form ----------
  function readHeaderFields() {
    const f = $("#gpForm");
    for (const k of ["no_gp_baru", "kode", "pic_kode", "pic_nama", "customer", "project_code", "no_po", "deskripsi", "termin", "deadline", "sales", "wapu", "kurs", "catatan"]) {
      const el = f.elements[k];
      if (el) F.h[k] = el.value;
    }
  }

  $("#gpForm").addEventListener("input", (e) => {
    if (e.target.name !== "project_code") return;
    const ok = !!e.target.value.trim();
    e.target.classList.toggle("gp-miss", !ok);
    const m = e.target.parentElement.querySelector(".gp-req-msg"); if (m) m.hidden = ok;
  });
  $("#gpForm").addEventListener("change", (e) => {
    const t = e.target;
    if (["customer", "project_code", "no_po"].includes(t.name)) { readHeaderFields(); renderDup(); }
    if ((t.name === "kode" || t.name === "pic_kode") && !F.id) {
      readHeaderFields();
      $$(".gp-picbaru").forEach((el) => (el.hidden = F.h.kode !== "__baru"));
      const k = F.h.kode === "__baru" ? (F.h.pic_kode || "").toUpperCase() || "?" : F.h.kode;
      const el = $("#gpfNoHint"); if (el) el.textContent = `nomor GP-${k}-${new Date().getFullYear()}-… terbit saat disimpan`;
      const inp = $('#gpForm [name="no_gp_baru"]'); if (inp) inp.placeholder = `GP-${k}-${new Date().getFullYear()}-…`;
      renderFoot();
      isiNomor(true);
      return;
    }
    if (t.name === "no_gp_baru" && !F.id) {
      t.value = t.value.trim().toUpperCase();
      F.h.no_gp_baru = t.value;
      F.noEdited = !!t.value;
      if (!t.value) isiNomor(true);
      return;
    }
    if (t.dataset.lk) {
      const l = F.lines[+t.dataset.li]; const k = t.dataset.lk;
      if (k === "note" || k === "search_desc" || k === "deskripsi") { l[k] = t.value; if (k === "search_desc") t.classList.toggle("need", !t.value.trim()); }
      else if (k === "kat_berat") l.kat_berat = t.value === "" ? null : +t.value;
      else if (k === "hpp") { l.hpp = t.value === "" ? null : Math.max(0, +t.value || 0); const ac = acuanOf(l.item_no); l.manual = !(ac && ac.src === "uc" && ac.hpp === l.hpp); l.src = ac && ac.hpp === l.hpp ? ac.src : "manual"; }
      else if (k === "harga_jual") { const v = Math.max(0, +t.value || 0); l.harga_jual = isIncl() ? Math.round((v / ppnF()) * 100) / 100 : v; }
      else l[k] = Math.max(0, +t.value || 0);
      if (!["note", "search_desc", "deskripsi"].includes(k)) { readHeaderFields(); renderLines(); }
      return;
    }
    if (t.dataset.hk) {
      const k = t.dataset.hk;
      if (k === "tujuan") { F.h.tujuan = t.value; F.h.asuransi = null; F.h.packing = null; }
      else if (k === "packing") F.h.packing = t.checked;
      else if (k === "moda") F.h.moda = t.value;
      else if (k === "berat_volume") F.h.berat_volume = t.checked;
      else if (k === "asuransi") F.h.asuransi = t.checked;
      else if (k === "ongkir_pembeli") F.h.ongkir_pembeli = t.checked;
      else if (/_ket$/.test(k)) { F.h[k] = t.value; return; }
      else if (k === "biaya_kirim") { F.h.biaya_kirim = Math.max(0, +t.value || 0); F.h.ongkir_manual = true; }
      else F.h[k] = Math.max(0, +t.value || 0);
      readHeaderFields();
      renderPanels();
    }
  });
  $("#gpForm").addEventListener("click", (e) => {
    const ft = e.target.closest("[data-ftab]");
    if (ft) { goTab(ft.dataset.ftab); ft.closest(".modal-panel")?.scrollTo?.({ top: 0 }); return; }
    const inc = e.target.closest("[data-incl]");
    if (inc) { F.incl = inc.dataset.incl === "1"; localStorage.setItem("gpHargaIncl", F.incl ? "1" : "0"); $("#gpfPpn").innerHTML = ppnToggle(); renderLines(); return; }
    const del = e.target.closest("[data-ldel]");
    if (del) { readHeaderFields(); F.lines.splice(+del.dataset.ldel, 1); renderLines(); return; }
    const a = e.target.closest("[data-fact]")?.dataset.fact;
    if (!a) return;
    readHeaderFields();
    if (a === "buka") return openBuka(() => { if (!F) return; if (F.id) openForm(F.id); else { prefillHpp(); renderForm(); } });
    if (a === "simpan") return simpan({});
    if (a === "dupopen") {
      const id = +e.target.closest("[data-dupid]").dataset.dupid;
      if (!F.id && !confirm("Data GP baru yang belum disimpan akan ditutup (tidak disimpan). Buka GP lama untuk direvisi?")) return;
      return openForm(id);
    }
    if (a === "ajukan") return simpan({ ajukan: true });
    if (a === "ajukanmanual") {
      if (!confirm("Proses & cetak tanpa tanda tangan digital PIC? Kotak IAM ditandatangani fisik di dokumen cetak. Tercatat di riwayat GP.")) return;
      return simpan({ ajukan: true, tanpaTtd: true, cetak: true });
    }
    if (a === "bukakunci") return aksiStatus("buka_kunci");
    if (a === "cetak") return simpan({ cetak: true });
    if (a === "cetakulang") return previewSaved(F.id);
    if (a === "preview") return previewForm();
    if (a === "ongkir-auto") { F.h.ongkir_manual = false; renderPanels(); return; }
    if (a === "preview-tutup") { $("#gpfPrev").hidden = true; return; }
    if (a === "batal" || a === "kembalikan") return aksiStatus(a);
    if (a === "ttd") return simpanTtd();
    if (a === "serah") return serah();
    if (a === "hapus") return hapus();
    if (a === "pend-on") { readHeaderFields(); F.pendOn = true; renderPanels(); $("#gpfOps [data-hk='pend_cn_ket']")?.focus(); return; }
    if (a === "pend-off") { readHeaderFields(); F.pendOn = false; Object.assign(F.h, { pend_cn: 0, pend_cn_ket: "", pend_lain: 0, pend_lain_ket: "" }); renderPanels(); return; }
    if (a === "nomor") return ubahNomor();
  });
  $("#gpForm").addEventListener("submit", (e) => e.preventDefault());

  // ---------- Pencarian Search Desc ----------
  let sRes = [], sAct = 0;
  function cariItem(q) {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const out = [];
    for (const it of st.items) {
      const hay = `${it.search_desc || ""} ${it.deskripsi || ""} ${it.no}`.toLowerCase();
      if (terms.every((t) => hay.includes(t))) {
        const sd = (it.search_desc || "").toLowerCase();
        out.push({ it, score: (sd.startsWith(terms[0]) ? 0 : sd.includes(terms[0]) ? 1 : 2) - (+it.stok > 0 ? 0.5 : 0) });
      }
    }
    return out.sort((a, b) => a.score - b.score).slice(0, 12).map((x) => x.it);
  }
  function renderSugg() {
    const inp = $("#gpfSearch"), ul = $("#gpfSugg");
    if (!inp || !ul) return;
    const q = inp.value.trim();
    if (!q) { ul.hidden = true; inp.setAttribute("aria-expanded", "false"); return; }
    sRes = cariItem(q);
    sAct = Math.min(sAct, Math.max(0, sRes.length - 1));
    const see = seeHpp();
    ul.innerHTML = sRes.length ? sRes.map((it, i) => {
      const ac = acuanOf(it.no);
      const meta = `${+it.stok > 0 ? `stok ${nf.format(it.stok)}` : "tanpa stok"}${see ? ` · HPP ${ac ? `${rp(ac.hpp)}${ac.src !== "uc" ? ` (${ac.src === "avg" ? "avg ledger" : "rata-rata stok"})` : ""}` : "isi manual"}` : ""}`;
      return `<li><button type="button" role="option" data-sno="${esc(it.no)}" class="${i === sAct ? "act" : ""}"><span class="sd">${esc(it.search_desc || it.no)}</span><span class="ds">${esc(it.deskripsi || "")}</span><span class="mt">${meta}</span></button></li>`;
    }).join("") : `<li class="empty">${st.items.length ? "Tidak ada barang yang cocok." : "Data item belum diunggah Tim Admin."}</li>`;
    if (F?.swap == null) ul.innerHTML += `<li><button type="button" class="gp-sugg-gl" data-sgl="${esc(q)}"><span class="sd">➕ Tambah sebagai baris GL</span><span class="ds">“${esc(q)}” — jasa / non-item, harga &amp; HPP diisi manual</span></button></li>
      <li><button type="button" class="gp-sugg-gl gp-sugg-baru" data-sbaru="${esc(q)}"><span class="sd">🆕 Tambah sebagai item baru</span><span class="ds">“${esc(q)}” — barang belum ada di Navision, HPP diisi manual</span></button></li>`;
    ul.hidden = false; inp.setAttribute("aria-expanded", "true");
  }
  function addGL(desc = "") {
    readHeaderFields();
    F.lines.push({ item_no: GL_NO, search_desc: desc, deskripsi: "", qty: 1, harga_jual: 0, kat_berat: null, note: "", hpp: null, manual: true, src: "manual" });
    const inp = $("#gpfSearch"); if (inp) inp.value = ""; const ul = $("#gpfSugg"); if (ul) ul.hidden = true;
    renderLines();
    const el = desc ? $$("#gpfLines input.price") : $$("#gpfLines input.gp-gldesc");
    el[el.length - 1]?.focus();
  }
  function addBaru(desc = "") {
    readHeaderFields();
    F.lines.push({ item_no: BARU_NO, search_desc: desc, deskripsi: "", qty: 1, harga_jual: 0, kat_berat: null, note: "", hpp: null, manual: true, src: "manual" });
    const inp = $("#gpfSearch"); if (inp) inp.value = ""; const ul = $("#gpfSugg"); if (ul) ul.hidden = true;
    renderLines();
    const el = $$("#gpfLines input.gp-gldet"); el[el.length - 1]?.focus();
  }
  // ganti baris item baru ke No. Item asli (setelah terdaftar di Navision / item list)
  function startSwap(i) {
    F.swap = i;
    const l = F.lines[i], bar = $("#gpfSwap"), inp = $("#gpfSearch");
    if (bar) { bar.hidden = false; bar.innerHTML = `🔄 Pilih No. Item pengganti untuk baris ${i + 1} <b>${esc(l.search_desc || "")}</b> dari pencarian di atas. <button type="button" class="btn light sm" data-swapbatal>Batal</button>`; }
    if (inp) { inp.value = l.search_desc || ""; inp.focus(); sAct = 0; renderSugg(); }
  }
  function endSwap() { F.swap = null; const bar = $("#gpfSwap"); if (bar) { bar.hidden = true; bar.innerHTML = ""; } }
  function swapItem(i, no) {
    const it = st.itemMap.get(no), l = F.lines[i]; if (!it || !l) return;
    readHeaderFields();
    const ac = seeHpp() ? acuanOf(no) : null;
    let hpp = l.hpp, manual = l.manual, src = l.src;
    if (ac && (l.hpp == null || confirm(`Pakai HPP estimate dari item list (${rp(ac.hpp)}) untuk ${it.search_desc || no}?\n\nOK = pakai HPP item list · Batal = tetap HPP manual ${rp(l.hpp)}`))) { hpp = ac.hpp; manual = ac.src !== "uc"; src = ac.src; }
    F.lines[i] = { ...l, item_no: it.no, search_desc: it.search_desc, deskripsi: it.deskripsi, kat_berat: l.kat_berat ?? it.kat_berat, hpp, manual, src,
      note: [l.note, `ex item baru: ${l.search_desc}`].filter(Boolean).join(" · ").slice(0, 200) };
    endSwap();
    const inp = $("#gpfSearch"); if (inp) inp.value = ""; const ul = $("#gpfSugg"); if (ul) ul.hidden = true;
    renderLines();
    toast(`Baris ${i + 1} diganti ke ${it.no}. Simpan GP untuk menyimpan revisinya.`);
  }
  function addItem(no) {
    if (F.swap != null) return swapItem(F.swap, no);
    const it = st.itemMap.get(no); if (!it) return;
    readHeaderFields();
    const ac = seeHpp() ? acuanOf(no) : null;
    F.lines.push({ item_no: it.no, search_desc: it.search_desc, deskripsi: it.deskripsi, qty: 1, harga_jual: 0, kat_berat: it.kat_berat, note: "",
      hpp: ac ? ac.hpp : null, manual: !!ac && ac.src !== "uc", src: ac?.src });
    const inp = $("#gpfSearch"); inp.value = ""; $("#gpfSugg").hidden = true;
    renderLines();
    const price = $$("#gpfLines input.price"); price[price.length - 1]?.focus();
  }
  $("#gpForm").addEventListener("input", (e) => { if (e.target.id === "gpfSearch") { sAct = 0; renderSugg(); } });
  $("#gpForm").addEventListener("keydown", (e) => {
    if (e.target.id !== "gpfSearch") { if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); e.target.blur(); } return; }
    const ul = $("#gpfSugg");
    if (e.key === "Enter") { e.preventDefault(); if (!ul.hidden && sRes[sAct]) addItem(sRes[sAct].no); return; }
    if (ul.hidden) return;
    if (e.key === "ArrowDown") { e.preventDefault(); sAct = Math.min(sAct + 1, sRes.length - 1); renderSugg(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sAct = Math.max(sAct - 1, 0); renderSugg(); }
    else if (e.key === "Escape") { e.stopPropagation(); ul.hidden = true; }
  });
  $("#gpForm").addEventListener("mousedown", (e) => {
    const b = e.target.closest("[data-sno]"); if (b) { e.preventDefault(); addItem(b.dataset.sno); return; }
    const g = e.target.closest("[data-sgl]"); if (g) { e.preventDefault(); addGL(g.dataset.sgl); return; }
    const n = e.target.closest("[data-sbaru]"); if (n) { e.preventDefault(); addBaru(n.dataset.sbaru); }
  });
  $("#gpForm").addEventListener("click", (e) => {
    if (e.target.closest("[data-addgl]")) return addGL();
    if (e.target.closest("[data-addbaru]")) return addBaru();
    if (e.target.closest("[data-swapbatal]")) { endSwap(); const inp = $("#gpfSearch"); if (inp) inp.value = ""; const ul = $("#gpfSugg"); if (ul) ul.hidden = true; return; }
    const sw = e.target.closest("[data-lswap]");
    if (sw) { const i = +sw.dataset.lswap; return sw.dataset.sno2 ? swapItem(i, sw.dataset.sno2) : startSwap(i); }
  });
  $("#gpForm").addEventListener("focusout", (e) => { if (e.target.id === "gpfSearch") setTimeout(() => { const ul = $("#gpfSugg"); if (ul) ul.hidden = true; }, 150); });

  // ---------- Simpan & aksi ----------
  const fmsg = (t, kind = "err") => { const el = $("#gpfMsg"); if (el) { el.textContent = t || ""; el.className = `auth-msg ${t ? kind : ""}`; } };
  function busy(on) { $$("#gpfFoot button, #gpfProses button").forEach((b) => (b.disabled = on)); }

  async function simpan({ ajukan = false, cetak: andCetak = false, tanpaTtd = false }) {
    fmsg("");
    if (st.boleh && !seeHpp()) return fmsg("HPP terkunci. Klik Buka HPP dulu, lalu simpan.");
    if (!F.id && F.h.kode === "__baru" && (!/^[A-Za-z]{2,5}$/.test((F.h.pic_kode || "").trim()) || !(F.h.pic_nama || "").trim())) return fmsg("Isi kode PIC baru (2–5 huruf) dan namanya.");
    if (!(F.h.project_code || "").trim()) {
      goTab("info");
      $("#gpForm").elements.project_code?.focus();
      if (ajukan || andCetak || (F.id && F.h.status !== "Draft")) return fmsg("⚠ Project Code wajib diisi sebelum GP diajukan / dicetak.");
      if (!confirm("Project Code masih kosong (wajib diisi sebelum GP diajukan). Tetap simpan sebagai draft?")) return;
    }
    if (!F.lines.length && (ajukan || andCetak)) { goTab("barang"); return fmsg("Tambahkan minimal 1 barang."); }
    F.lines.forEach((l) => { if (isGL(l)) { l.search_desc = (l.search_desc || "").trim(); l.deskripsi = (l.deskripsi || "").trim(); l.kat_berat = null; } });
    if (F.lines.some((l) => isGL(l) && !l.search_desc)) { goTab("barang"); return fmsg("Isi deskripsi untuk setiap baris GL (mis. Jasa konfigurasi)."); }
    F.lines.forEach((l) => { if (isBaru(l)) { l.search_desc = (l.search_desc || "").trim(); l.deskripsi = (l.deskripsi || "").trim(); } });
    if (F.lines.some((l) => isBaru(l) && !l.search_desc)) { goTab("barang"); return fmsg("Isi Search Desc / tipe untuk setiap item baru."); }
    if (ajukan && F.lines.some((l) => !(+l.harga_jual > 0))) { goTab("barang"); return fmsg("Isi harga jual semua barang sebelum mengajukan."); }
    if (ajukan && !tanpaTtd && me()?.gp_peran === "pembuat" && !(await ttdLoad())) {
      TT.after = () => simpan({ ajukan: true });
      fmsg("Simpan tanda tangan digital Anda dulu. GP akan langsung diajukan setelah tanda tangan disimpan.");
      return openTtd();
    }
    if (andCetak && F.lines.some((l) => l.hpp == null)) { goTab("barang"); return fmsg("Lengkapi HPP semua barang sebelum mencetak."); }
    if (!F.id || (ajukan && F.h.status === "Draft")) {
      const d = dupForm();
      if (d.length && !confirm(`⚠ Potensi GP kembar dengan ${d.map(({ g, alasan }) => `${noGp(g)} (${alasan})`).join(", ")}.\n\nKalau ini perubahan dari GP lama, sebaiknya Batal lalu klik "Buka & revisi" supaya nomor GP tidak dobel.\n\nOK = tetap ${F.id ? "ajukan" : "buat GP baru"}.`)) { renderDup(); return; }
    }
    const rev = F.id && isTim() && ["Dicetak", "Proses TTD", "Signed", "Diserahkan Finance"].includes(F.h.status);
    if (rev && !confirm(`Simpan sebagai revisi R${(F.h.revisi || 0) + 1}? Versi lama disimpan, GP perlu dicetak & ditandatangani ulang, lalu diserahkan lagi ke Finance.`)) return;
    const b = hitungBiaya();
    const h = F.h;
    const payload = {
      id: F.id, kode: F.id ? undefined : (h.kode === "__baru" ? (h.pic_kode || "").trim().toUpperCase() : h.kode),
      no_gp: F.id ? undefined : (h.no_gp_baru || "").trim().toUpperCase(),
      pic_nama: !F.id && h.kode === "__baru" ? (h.pic_nama || "").trim() : undefined, customer: h.customer, project_code: h.project_code, deskripsi: h.deskripsi, termin: h.termin, deadline: h.deadline || "",
      sales: h.sales, no_po: h.no_po, bendera: h.bendera, wapu: h.wapu, kurs: h.kurs === "" || h.kurs == null ? "" : String(P.num(h.kurs)),
      tujuan: h.tujuan, moda: h.moda || "laut", berat_volume: h.berat_volume !== false, asuransi: h.asuransi, packing: h.packing ?? null,
      biaya_kirim: b.biaya_kirim, ongkir_manual: b.ongkir_manual, ongkir_pembeli: b.ongkir_pembeli, biaya_packing: b.biaya_packing, biaya_asuransi: b.biaya_asuransi,
      biaya_insentif: b.biaya_insentif, biaya_instalasi: b.biaya_instalasi, biaya_lain: b.biaya_lain,
      pend_cn: b.pend_cn, pend_cn_ket: (h.pend_cn_ket || "").trim(), pend_lain: b.pend_lain, pend_lain_ket: (h.pend_lain_ket || "").trim(), berat_ditagih: b.o.ditagih || "",
      catatan: h.catatan,
      lines: F.lines.map((l) => ({ item_no: l.item_no, search_desc: l.search_desc, deskripsi: l.deskripsi, qty: +l.qty || 0, harga_jual: +l.harga_jual || 0,
        kat_berat: l.kat_berat, note: l.note, ...(seeHpp() ? { hpp: l.hpp, manual: !!l.manual } : {}) })),
    };
    busy(true);
    const { data, error } = await sb.rpc("gp_simpan", { p: payload });
    if (error) { busy(false); return fmsg(authError(error)); }
    let label = `${data.no_gp}${data.revisi ? `-R${data.revisi}` : ""}`;
    if (ajukan) {
      const r = await sb.rpc("gp_aksi", { p_id: data.id, p_aksi: "ajukan", p_data: tanpaTtd ? { tanpa_ttd: true } : {} });
      if (r.error) { busy(false); await load(); openForm(data.id); return fmsg(`Tersimpan, tapi gagal diajukan: ${authError(r.error)}`); }
      toast(`${label} diajukan ke Tim Admin.`);
    } else toast(!F.id && atasNama() ? `${label} tersimpan. PIC mendapat notifikasi untuk menyetujui & mengajukan.` : `${label} tersimpan.`);
    mForm.hidden = true;
    await load();
    if (andCetak) previewSaved(data.id);
  }

  async function aksiStatus(aksi) {
    const tanya = { batal: "Batalkan GP ini? Nomor tetap tercatat dengan status Batal.", kembalikan: "Kembalikan GP ke pembuat untuk diperbaiki?",
      buka_kunci: "Buka kunci GP ini? Status kembali ke sebelum diserahkan ke Finance supaya bisa direvisi. Tercatat di riwayat." }[aksi];
    if (!confirm(tanya)) return;
    const catatan = prompt({ kembalikan: "Catatan untuk pembuat (opsional):", batal: "Alasan pembatalan (opsional):", buka_kunci: "Alasan buka kunci (opsional):" }[aksi]) || "";
    busy(true);
    const { error } = await sb.rpc("gp_aksi", { p_id: F.id, p_aksi: aksi, p_data: { catatan } });
    busy(false);
    if (error) return fmsg(authError(error));
    toast({ batal: "GP dibatalkan.", kembalikan: "GP dikembalikan ke pembuat.", buka_kunci: "Kunci GP dibuka." }[aksi]);
    mForm.hidden = true;
    load();
  }

  async function simpanTtd() {
    const f = $("#gpForm").elements;
    busy(true);
    const { data, error } = await sb.rpc("gp_aksi", { p_id: F.id, p_aksi: "ttd", p_data: { dgm: f.ttd_dgm.value, dir: f.ttd_dir.value } });
    busy(false);
    if (error) return fmsg(authError(error));
    toast(data.status === "Signed" ? "Tanda tangan lengkap · status Signed." : "Tanggal tanda tangan disimpan.");
    const id = F.id; await load(); openForm(id);
  }

  async function serah() {
    const f = $("#gpForm").elements;
    const penerima = f.serah_penerima.value.trim();
    busy(true);
    const { error } = await sb.rpc("gp_aksi", { p_id: F.id, p_aksi: "serah", p_data: { tanggal: f.serah_tgl.value, penerima } });
    busy(false);
    if (error) return fmsg(authError(error));
    toast("GP tercatat diterima Finance.");
    mForm.hidden = true;
    load();
  }

  // Admin: ubah nomor GP yang sudah terbit
  async function ubahNomor() {
    const lama = F.h.no_gp;
    let baru = prompt(`Nomor GP baru untuk ${noGp(F.h)}:\n(tanpa akhiran revisi -R; revisi ditambahkan otomatis)`, lama);
    if (baru == null) return;
    baru = baru.trim().toUpperCase().replace(/\s+/g, "");
    if (!baru || baru === lama) return;
    if (/-R\d+$/.test(baru)) return fmsg("Jangan tulis akhiran revisi (-R1, -R2); revisi ditambahkan otomatis.");
    const dobel = st.headers.find((h) => h.id !== F.id && (h.no_gp || "").toUpperCase() === baru);
    if (dobel) return fmsg(`Nomor ${baru} sudah dipakai GP lain (${dobel.customer || "-"}). Pilih nomor lain.`);
    const alasan = prompt(`Alasan ubah nomor ${lama} → ${baru}:\n(tercatat di riwayat GP)`, "");
    if (alasan == null) return;
    if (!alasan.trim()) return fmsg("Isi alasan perubahan nomor GP.");
    const { error } = await sb.rpc("gp_ubah_nomor", { p_id: F.id, p_no: baru, p_alasan: alasan.trim() });
    if (error) return fmsg(authError(error));
    toast(`Nomor GP diubah: ${lama} → ${baru}. Selling PO ikut diperbarui.`);
    const id = F.id; await load(); openForm(id);
  }

  async function hapus() {
    if (!confirm(`Hapus permanen ${noGp(F.h)} beserta barang & riwayatnya? Nomor tidak dipakai ulang. Untuk pembatalan biasa, pakai Batalkan GP.`)) return;
    const { error } = await sb.from("gp_header").delete().eq("id", F.id);
    if (error) return fmsg(authError(error));
    toast("GP dihapus.");
    mForm.hidden = true;
    load();
  }

  // =====================================================================
  // CETAK (PDF lewat dialog print browser)
  // =====================================================================
  // ---------- Preview sebelum cetak ----------
  let prevId = null;
  function openPreview(g, { id = null, note = "" } = {}) {
    prevId = id;
    $("#gpPrevPage").innerHTML = printHtml(g);
    $("#gpPrevNote").textContent = note;
    const canPrint = !!id && can("cetak") && seeHpp() && !["Draft", "Batal"].includes(g.status);
    $("#gpPrevPrint").hidden = !canPrint;
    mPrev.hidden = false;
  }
  // GP tersimpan (dipakai "Simpan & cetak" dan "Cetak ulang")
  function previewSaved(id) {
    const h = st.headers.find((x) => x.id === id);
    if (!h) return;
    openPreview(enrich(h), { id, note: "Periksa isi GP. Klik Cetak / Simpan PDF bila sudah benar; status berubah menjadi Dicetak." });
  }
  // Dari isi form saat ini (boleh belum disimpan)
  function previewForm() {
    readHeaderFields();
    const b = hitungBiaya();
    const lines = F.lines.map((l, i) => ({ ...l, urut: i + 1 }));
    const g = { ...F.h, ...b, berat_ditagih: b.o.ditagih || null, no_gp: F.h.no_gp || F.h.no_gp_baru || `GP-${F.h.kode === "__baru" ? (F.h.pic_kode || "?").toUpperCase() : F.h.kode || "?"}-${new Date().getFullYear()}-…`,
      revisi: F.h.revisi || 0, lines, r: ringkas(lines, b) };
    const box = $("#gpfPrev");
    box.innerHTML = `<div class="gp-inline-head"><h3>👁 Preview GP</h3><span class="hint">dari isi form saat ini${seeHpp() ? "" : " · HPP tidak ditampilkan (HPP terkunci / tidak berizin)"}</span>
      <button type="button" class="btn light sm" data-fact="preview-tutup">Tutup preview</button></div>
      <div class="gp-prev-wrap"><div class="gp-prev-page">${printHtml(g)}</div></div>`;
    box.hidden = false;
    box.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  $("#gpPrevPrint").addEventListener("click", async () => {
    if (!prevId) return;
    mPrev.hidden = true;
    mForm.hidden = true;
    await cetak(prevId);
  });

  async function cetak(id) {
    if (!seeHpp()) { toast("Buka HPP dulu untuk mencetak.", "err"); return; }
    const h0 = st.headers.find((x) => x.id === id);
    if (!h0) return;
    const { error } = await sb.rpc("gp_aksi", { p_id: id, p_aksi: "cetak", p_data: {} });
    if (error) { toast(authError(error), "err"); return; }
    await load();
    const h = st.headers.find((x) => x.id === id);
    const g = enrich(h);
    printBox.innerHTML = printHtml(g);
    fitPrint();
    document.body.classList.add("gp-printing");
    // Nama file PDF = nomor GP (browser memakai judul halaman sebagai nama file)
    const oldTitle = document.title;
    document.title = noGp(g).replace(/[\\/:*?"<>|]+/g, "-");
    const done = () => { document.body.classList.remove("gp-printing"); document.title = oldTitle; window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    setTimeout(() => { window.print(); setTimeout(done, 1000); }, 50);
  }

  // Muat 1 lembar A4 landscape (area cetak 277 × 190 mm): perkecil bila perlu, kecuali barangnya sangat banyak
  function fitPrint() {
    const el = printBox.querySelector(".gpp");
    if (!el) return;
    el.style.zoom = "";
    const old = printBox.style.cssText;
    // area cetak: A4 landscape 297x210mm, padding 11/9mm, zoom 0.94 (lihat CSS #gpPrint) => lebar layout ~292mm, tinggi ~205mm
    printBox.style.cssText = "display:block;position:absolute;left:-10000px;top:0;width:292mm;padding:0";
    const mm = printBox.offsetWidth / 292;
    const h = el.scrollHeight, maxH = 200 * mm;
    printBox.style.cssText = old;
    if (h <= maxH) return;
    const z = maxH / h;
    el.style.zoom = String(z >= 0.62 ? z : 0.8);
  }
  W.gpFitPrint = fitPrint;

  // Layout mengikuti sheet "Form GP" (Excel): banner GP calculation, kolom data di kanan,
  // tabel abu-abu, Resume ratios kiri + biaya operasional kanan, kotak Approved By.
  function printHtml(g) {
    const cfg = st.cfg, r = g.r;
    const lines = [...g.lines].sort((a, b) => a.urut - b.urut);
    const fd = (d) => (d ? fmtDate(d) : "");
    const ppnP = +cfg.ppn_persen || 0;
    const fv = (k, v, hl) => `<th>${k}</th><td class="${hl ? "hl" : ""}">${esc(v || "")}</td>`;
    const kirimX = [g.tujuan ? `${g.tujuan}${g.berat_ditagih && !g.ongkir_manual ? `, ${nf.format(g.berat_ditagih)} kg` : ""}` : "", g.ongkir_pembeli ? `ditanggung pembeli, Rp ${rp(g.biaya_kirim)} tidak dihitung` : ""].filter(Boolean).join(" · ");
    const ops = [["Biaya pengiriman", g.ongkir_pembeli ? 0 : g.biaya_kirim, kirimX], ["Packing kayu", g.biaya_packing], ["Asuransi", g.biaya_asuransi],
      ["Cadangan insentive", g.biaya_insentif], ["Instalasi & teknisi", g.biaya_instalasi], ["Biaya lain-lain", g.biaya_lain]]
      .filter(([, v], i) => i < 4 || +v);
    const sign = [["IAM", g.ttd_iam_img ? (g.ttd_iam_nama || g.kode) : g.kode, g.ttd_iam_img, g.ttd_iam_at], ["DGM / GM", cfg.approver_dgm || ""], ["Director", cfg.approver_dir || ""]];
    const no = noGp(g), dash = no.indexOf("-");
    const rows = lines.map((l, i) => {
      const sub = l.qty * l.harga_jual, hs = l.hpp == null ? null : l.qty * l.hpp, gp = hs == null ? null : sub - hs;
      return `<tr><td class="c">${i + 1}</td><td class="c">${esc(l.search_desc || l.item_no || "")}</td><td class="c">${esc(l.deskripsi || "")}</td><td class="c">${nf.format(l.qty)}</td>
        <td class="n">${rp(l.harga_jual)}</td><td class="n">${rp(sub)}</td><td class="n">${rp(l.hpp)}</td><td class="n">${rp(hs)}</td>
        <td class="n">${l.hpp == null ? "–" : rp(l.harga_jual - l.hpp)}</td><td class="n">${rp(gp)}</td>
        <td class="c">${sub && gp != null ? pct(gp / sub) : "–"}</td><td class="c">${r.net && gp != null ? pct(gp / r.net) : "–"}</td><td>${esc(l.note || "")}</td></tr>`;
    });
    for (let i = lines.length; i < Math.max(3, Math.min(10, lines.length)); i++) rows.push(`<tr class="e"><td class="c">${i + 1}</td>${"<td></td>".repeat(12)}</tr>`);
    return `<div class="gpp gpx">
      <div class="gpx-no"><b>${esc(dash > 0 ? no.slice(0, dash + 1) : "GP-")}</b><b>${esc(dash > 0 ? no.slice(dash + 1) : no)}</b>
        <span>Revisi ${g.revisi || 0} · ${esc(g.status || "")}</span></div>
      <div class="gpx-top">
        <div class="gpx-banner">GP calculation</div>
        <table class="gpx-f"><colgroup><col style="width:13%"><col style="width:18%"><col style="width:14%"><col style="width:16%"><col style="width:18%"><col style="width:21%"></colgroup>
          <tr>${fv("Name Customer", g.customer, 1)}${fv("Project Code", g.project_code)}${fv("Tanggal Cetak GP", fd(g.tgl_cetak || new Date().toISOString()), 1)}</tr>
          <tr>${fv("Description", g.deskripsi)}${fv("Termin", g.termin)}${fv("Tanggal Revisi GP", fd(g.tgl_revisi))}</tr>
          <tr>${fv("Kurs IDR USD", g.kurs ? nf.format(g.kurs) : "")}${fv("Deadline", fd(g.deadline))}${fv("Sales", g.sales || g.kode, 1)}</tr>
          <tr>${fv("Bendera", g.bendera)}${fv("Wapu/Non Wapu", g.wapu)}${fv("NO PO/SPK", g.no_po, 1)}</tr>
        </table>
      </div>
      <table class="gpp-t gpx-t"><colgroup><col style="width:3%"><col style="width:9%"><col style="width:19%"><col style="width:4%"><col span="6" style="width:8.6%"><col style="width:4.5%"><col style="width:4.5%"><col></colgroup><thead>
        <tr><th rowspan="2">No</th><th rowspan="2">Search Desc.</th><th rowspan="2">Description</th><th rowspan="2">Qty</th><th colspan="2">Harga Jual</th><th colspan="2">HPP (Estimate)</th><th colspan="2">Laba Kotor (GP)</th><th colspan="2">%GP</th><th rowspan="2">Note</th></tr>
        <tr><th>Unit</th><th>Sub-total</th><th>Unit</th><th>Sub-total</th><th>Unit</th><th>Sub-total</th><th>Unit</th><th>to Total</th></tr></thead>
        <tbody>${rows.join("")}
          <tr class="b"><td colspan="5" class="c">Total Packages ( DPP )</td><td class="n rp"><span>Rp</span><span>${rp(r.dpp)}</span></td><td></td><td class="n rp"><span>Rp</span><span>${rp(r.hppT)}</span></td><td></td><td class="n rp"><span>Rp</span><span>${rp(r.gp)}</span></td><td class="c">${pct(r.gpPct)}</td><td colspan="2"></td></tr>
          <tr class="b"><td colspan="5" class="c">Total +Ppn ${nf1.format(ppnP * 100)}%</td><td class="n rp"><span>Rp</span><span>${rp(r.dpp * (1 + ppnP))}</span></td><td></td><td class="n rp"><span>Rp</span><span>${rp(r.hppT * (1 + ppnP))}</span></td><td colspan="5"></td></tr>
        </tbody></table>
      <div class="gpx-bottom">
        <div class="gpx-res"><h4>Resume ratios Net GP to</h4>
          <div><span>Sales</span><i>:</i><b>${pct(r.netPct)}</b></div>
          <div><span>COGS</span><i>:</i><b>${pct(r.rCogs)}</b></div>
          <div><span>COGS + Operating exp.</span><i>:</i><b>${pct(r.rOpex)}</b></div>
          <div><span>COGS + Operating exp.</span><i>:</i><b>${pct(r.rCof)}</b><em>inc. cost of fund ${nf1.format((+cfg.cost_of_fund || 0) * 100)}%</em></div></div>
        <div class="gpx-ops">
          <table>${ops.map(([k, v, x]) => `<tr><th>${k}${x ? `<i>${esc(x)}</i>` : ""}</th><td class="rp"><span>Rp</span><span>${+v ? rp(v) : "-"}</span></td></tr>`).join("")}</table>
          <div class="gpx-tot"><span>Operational Cost, Total</span><b class="rp"><span>Rp</span><span>${rp(r.ops)}</span></b></div>
          ${r.pend ? `<table class="gpx-pend">${[["Credit Note support principal", g.pend_cn, g.pend_cn_ket], ["Pendapatan lain-lain", g.pend_lain, g.pend_lain_ket]].filter(([, v]) => +v)
            .map(([k, v, x]) => `<tr><th>${k}${x ? `<i>${esc(x)}</i>` : ""}</th><td class="rp"><span>Rp</span><span>${rp(v)}</span></td></tr>`).join("")}</table>
          <div class="gpx-tot inc"><span>Other Income, Total</span><b class="rp"><span>Rp</span><span>${rp(r.pend)}</span></b></div>` : ""}
          <div class="gpx-tot net"><span>Laba Bersih Proyek / Net Profit Project</span><b class="rp"><span>Rp</span><span>${rp(r.net)}</span></b></div>
        </div>
      </div>
      <div class="gpx-sign"><div>Approved By,</div>
        <table><tr>${sign.map(([k]) => `<th>${k}</th>`).join("")}</tr><tr class="s">${sign.map(([, , img, at]) => `<td>${img ? `<img src="${img}" alt="" /><i>Signed digitally ${esc(fmtDateTime(at))}</i>` : ""}</td>`).join("")}</tr>
        <tr>${sign.map(([, v]) => `<td>${esc(v || "")}</td>`).join("")}</tr></table></div>
      <div class="gpp-foot"><span>Dicetak dari WM Admin · ${fmtDateTime(new Date().toISOString())} · ${esc(me()?.nama || "")}${cfg.item_tanggal ? ` · HPP per ${fmtDate(cfg.item_tanggal)}` : ""}</span></div>
    </div>`;
  }


  // =====================================================================
  // TANDA TANGAN DIGITAL PEMBUAT (kotak IAM)
  // =====================================================================
  const TT = { img: null, oleh: null, loaded: false, dirty: false, target: null };
  const ttdCv = () => $("#gpTtdCanvas");
  async function ttdLoad(force) {
    if (TT.loaded && !force) return TT.img;
    const { data } = await sb.from("gp_ttd_saya").select("img, diset_oleh").maybeSingle();
    TT.img = data?.img || null; TT.oleh = data?.diset_oleh || null; TT.loaded = true;
    return TT.img;
  }
  // tanda tangan akun lain (admin, dari Kelola Akun)
  async function ttdLoadUser(uid) {
    const { data } = await sb.rpc("gp_ttd_status");
    return (data || []).find((r) => r.user_id === uid) || null;
  }
  function ttdClear() { const c = ttdCv(); c.getContext("2d").clearRect(0, 0, c.width, c.height); TT.dirty = false; }
  function ttdMode(m) {
    $$("[data-tm]", mTtd).forEach((b) => b.classList.toggle("on", b.dataset.tm === m));
    $('[data-tp="unggah"]', mTtd).hidden = m !== "unggah";
    $("#gpTtdHint").textContent = m === "unggah" ? "Pratinjau hasil unggahan" : "Tanda tangan di kotak pakai jari / mouse / touchpad";
  }
  async function openTtd(target = null, after = null) {
    TT.target = target; if (after) TT.after = after;
    $("#gpTtdMsg").textContent = ""; ttdClear(); ttdMode(target ? "unggah" : "gambar"); $("#gpTtdFile").value = "";
    $("#gpTtdTitle").textContent = target ? `✍ Tanda tangan ${target.nama}` : "✍ Tanda tangan saya";
    $("#gpTtdIntro").innerHTML = target
      ? `Simpankan tanda tangan <b>${esc(target.nama)}</b> (mis. dari foto tanda tangan di kertas). Akan menempel otomatis di kotak <b>IAM</b> saat ia mengajukan GP. Tercatat disimpan oleh Anda; pemilik akun bisa menggantinya sendiri.`
      : `Tanda tangan ini otomatis menempel di kotak <b>IAM</b> setiap kali Anda mengajukan GP. Hanya Anda (dan admin) yang bisa melihat &amp; menggantinya.`;
    $("#gpTtdPrev").innerHTML = `<span class="hint">memuat…</span>`; $("#gpTtdOleh").textContent = "";
    mTtd.hidden = false;
    let img, oleh, at;
    if (target) { const r = await ttdLoadUser(target.id); img = r?.img; oleh = r?.diset_oleh; at = r?.updated_at; }
    else { img = await ttdLoad(true); oleh = TT.oleh; }
    $("#gpTtdPrev").innerHTML = img ? `<img src="${img}" alt="tanda tangan tersimpan" />` : `<span class="hint">belum ada</span>`;
    $("#gpTtdOleh").textContent = img ? [oleh ? `Disimpankan oleh ${oleh}` : target ? "Disimpan sendiri oleh pemilik akun" : "", at ? fmtDateTime(at) : ""].filter(Boolean).join(" · ") : "";
    $("[data-tm-del]", mTtd).hidden = !img;
  }
  W.gpOpenTtd = openTtd;
  document.addEventListener("wm:logout", () => { TT.img = TT.oleh = TT.target = null; TT.loaded = false; });
  (function ttdDraw() {
    const c = ttdCv(); const x = c.getContext("2d"); let on = false;
    const pos = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
    c.addEventListener("pointerdown", (e) => { on = true; c.setPointerCapture(e.pointerId); const [a, b] = pos(e); x.beginPath(); x.moveTo(a, b); x.lineTo(a + 0.1, b + 0.1);
      x.lineWidth = 3.2; x.lineCap = x.lineJoin = "round"; x.strokeStyle = "#0b1f5c"; x.stroke(); TT.dirty = true; e.preventDefault(); });
    c.addEventListener("pointermove", (e) => { if (!on) return; const [a, b] = pos(e); x.lineTo(a, b); x.stroke(); e.preventDefault(); });
    ["pointerup", "pointercancel", "pointerleave"].forEach((t) => c.addEventListener(t, () => { on = false; }));
  })();
  $("#gpTtdFile").addEventListener("change", (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    const im = new Image();
    im.onload = () => {
      const c = ttdCv(), x = c.getContext("2d"); ttdClear();
      const k = Math.min(c.width / im.width, c.height / im.height);
      const w = im.width * k, h = im.height * k;
      x.drawImage(im, (c.width - w) / 2, (c.height - h) / 2, w, h);
      const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
      // latar terang -> transparan, tinta -> biru tua
      for (let i = 0; i < p.length; i += 4) {
        const l = 0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2];
        if (p[i + 3] === 0 || l > 170) { p[i + 3] = 0; continue; }
        p[i] = 11; p[i + 1] = 31; p[i + 2] = 92; p[i + 3] = Math.min(255, Math.round((170 - l) * 2.2) + 60);
      }
      x.putImageData(d, 0, 0); TT.dirty = true; URL.revokeObjectURL(im.src);
    };
    im.src = URL.createObjectURL(f);
  });
  function ttdExport() {
    const c = ttdCv(), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 20) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0 || (x1 - x0) < 15) return null;
    const pad = 6; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(c.width - 1, x1 + pad); y1 = Math.min(c.height - 1, y1 + pad);
    const w = x1 - x0 + 1, h = y1 - y0 + 1, k = Math.min(1, 400 / w, 150 / h);
    const o = document.createElement("canvas"); o.width = Math.round(w * k); o.height = Math.round(h * k);
    o.getContext("2d").drawImage(c, x0, y0, w, h, 0, 0, o.width, o.height);
    return o.toDataURL("image/png");
  }
  mTtd.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-tm],[data-tm-clear],[data-tm-save],[data-tm-del]"); if (!t) return;
    const msg = $("#gpTtdMsg");
    if (t.dataset.tm) return ttdMode(t.dataset.tm);
    if (t.hasAttribute("data-tm-clear")) { $("#gpTtdFile").value = ""; return ttdClear(); }
    let img = "";
    if (t.hasAttribute("data-tm-save")) {
      img = ttdExport();
      if (!img) { msg.textContent = "Kotak masih kosong. Buat tanda tangan atau unggah foto dulu."; msg.className = "auth-msg err"; return; }
    } else if (!confirm(TT.target ? `Hapus tanda tangan digital ${TT.target.nama}? GP yang sudah diajukan tidak berubah.` : "Hapus tanda tangan digital Anda? GP yang sudah diajukan tidak berubah.")) return;
    t.disabled = true;
    const tg = TT.target;
    const { error } = tg ? await sb.rpc("gp_ttd_admin", { p_user: tg.id, p_img: img }) : await sb.rpc("gp_ttd_simpan", { p_img: img });
    t.disabled = false;
    if (error) { msg.textContent = authError(error); msg.className = "auth-msg err"; return; }
    if (!tg) { TT.img = img || null; TT.oleh = null; TT.loaded = true; applyActions(); if (st.loaded) renderBanner(); }
    mTtd.hidden = true;
    toast(img ? (tg ? `Tanda tangan ${tg.nama} disimpan.` : "Tanda tangan disimpan. Akan menempel otomatis saat GP diajukan.") : "Tanda tangan dihapus.");
    if (tg) { TT.target = null; const cb = TT.after; TT.after = null; cb?.(); return; }
    if (TT.after) { const cb = TT.after; TT.after = null; if (img) cb(); }
  });


  // =====================================================================
  // NOTIFIKASI TELEGRAM (admin): token bot di Vault, grup tujuan, tes
  // =====================================================================
  const TG = { st: null, grup: null };
  async function openTg() {
    mTg.hidden = false;
    $("#gpTgBody").innerHTML = `<p class="hint">Memuat…</p>`;
    const { data, error } = await sb.rpc("gp_tg_status");
    if (error) { $("#gpTgBody").innerHTML = `<p class="auth-msg err">${esc(authError(error))}</p>`; return; }
    TG.st = data; TG.grup = null; renderTg();
  }
  function renderTg(msg = "", err = false) {
    const s = TG.st;
    $("#gpTgBody").innerHTML = `
      <p class="hint">Notifikasi ke satu grup Telegram hanya untuk: GP <b>diajukan</b>, <b>dicetak</b>, <b>diterima Finance</b>, <b>revisi</b>, diterima Finance (revisi), dan <b>pengingat</b> bila GP belum diproses (jam kerja Sen–Jum 08.00–17.00). <b>HPP &amp; laba tidak pernah dikirim.</b></p>
      <h3 class="sec-title">1. Token bot ${s.token_ada ? `<span class="badge b-green">tersimpan</span>` : `<span class="badge b-orange">belum</span>`}</h3>
      <p class="hint">Buat bot lewat <b>@BotFather</b> → /newbot → salin token. Token disimpan terenkripsi di server &amp; tidak bisa dilihat lagi dari aplikasi.</p>
      <div class="gp-tg-row"><input type="password" id="gpTgTok" autocomplete="off" placeholder="${s.token_ada ? "isi untuk mengganti token" : "123456789:AA..."}" /><button type="button" class="btn light" data-tg="tok">Simpan token</button></div>
      <h3 class="sec-title">2. Grup tujuan ${s.chat_id ? `<span class="badge b-green">${esc(s.chat_nama || s.chat_id)}</span>` : `<span class="badge b-orange">belum</span>`}</h3>
      <p class="hint">Tambahkan bot ke grup Tim Admin, kirim satu pesan apa saja di grup, lalu klik <b>Cari grup</b>.</p>
      <div class="gp-tg-row"><button type="button" class="btn light" data-tg="cari" ${s.token_ada ? "" : "disabled"}>🔎 Cari grup</button></div>
      ${TG.grup ? (TG.grup.length ? `<ul class="gp-tg-list">${TG.grup.map((g) => `<li><label><input type="radio" name="gpTgGrup" value="${esc(g.id)}" data-nama="${esc(g.nama || "")}" ${g.id === s.chat_id ? "checked" : ""} /> ${esc(g.nama || g.id)}</label></li>`).join("")}</ul>`
        : `<p class="hint">Belum ada grup terdeteksi. Pastikan bot sudah masuk grup &amp; ada pesan baru di grup, lalu cari lagi.</p>`) : ""}
      <h3 class="sec-title">3. Pengaturan</h3>
      <label class="check"><input type="checkbox" id="gpTgAktif" ${s.aktif ? "checked" : ""} /> Notifikasi aktif</label>
      <label>Pengingat bila GP belum diproses setelah (jam kerja)<input type="number" id="gpTgJam" min="1" max="48" value="${+s.ingat_jam || 3}" /></label>
      ${s.terakhir?.length ? `<details><summary class="hint">Pesan terakhir</summary><ul class="gp-tg-log">${s.terakhir.map((l) => `<li><span class="sub2">${fmtDateTime(l.dibuat_at)} · ${esc(l.jenis)}</span> ${esc((l.pesan || "").replace(/<[^>]+>/g, ""))}</li>`).join("")}</ul></details>` : ""}
      <p class="auth-msg ${err ? "err" : ""}" role="alert">${esc(msg)}</p>
      <footer class="modal-foot"><button type="button" class="btn light" data-tg="tes" ${s.token_ada && s.chat_id ? "" : "disabled"}>Kirim pesan tes</button><span style="flex:1"></span><button type="button" class="btn light" data-gclose>Tutup</button><button type="button" class="btn primary" data-tg="simpan">Simpan</button></footer>`;
  }
  mTg.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-tg]"); if (!b) return;
    const a = b.dataset.tg; b.disabled = true;
    try {
      if (a === "tok") {
        const t = $("#gpTgTok").value.trim(); if (!t) { b.disabled = false; return renderTg("Tempel token bot dulu.", true); }
        const { error } = await sb.rpc("gp_tg_set_token", { p_token: t });
        if (error) return renderTg(authError(error), true);
        TG.st.token_ada = true; return renderTg("Token tersimpan. Lanjut cari grup.");
      }
      if (a === "cari") {
        const { data: req, error } = await sb.rpc("gp_tg_cari_grup");
        if (error) return renderTg(authError(error), true);
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, 1000));
          const { data: h, error: e2 } = await sb.rpc("gp_tg_hasil", { p_req: req });
          if (e2) return renderTg(authError(e2), true);
          if (h?.siap) { if (h.error) return renderTg(h.error, true); TG.grup = h.grup || []; return renderTg(TG.grup.length ? "Pilih grup, lalu Simpan." : ""); }
        }
        return renderTg("Telegram belum menjawab, coba lagi.", true);
      }
      if (a === "simpan") {
        const r = $('input[name="gpTgGrup"]:checked', mTg);
        const chat = r ? r.value : TG.st.chat_id, nama = r ? r.dataset.nama : TG.st.chat_nama;
        const aktif = $("#gpTgAktif").checked, jam = +$("#gpTgJam").value || 3;
        const { error } = await sb.rpc("gp_tg_set_grup", { p_chat: chat || "", p_nama: nama || "", p_aktif: aktif, p_ingat_jam: jam });
        if (error) return renderTg(authError(error), true);
        Object.assign(TG.st, { chat_id: chat, chat_nama: nama, aktif, ingat_jam: jam });
        return renderTg(chat ? "Tersimpan. Klik Kirim pesan tes untuk mencoba." : "Tersimpan (grup belum dipilih).");
      }
      if (a === "tes") {
        const { error } = await sb.rpc("gp_tg_tes");
        if (error) return renderTg(authError(error), true);
        return renderTg("Pesan tes dikirim. Cek grup Telegram.");
      }
    } finally { b.disabled = false; }
  });

  // =====================================================================
  // PASSWORD HPP
  // =====================================================================
  let afterBuka = null;
  function openBuka(cb) {
    afterBuka = cb || null;
    $("#gpBukaForm").reset();
    $("#gpBukaMsg").textContent = "";
    mBuka.hidden = false;
    setTimeout(() => $("#gpBukaForm").elements.pw.focus(), 0);
  }
  $("#gpBukaForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = e.target.elements.pw.value;
    const btn = $("#gpBukaForm button[type=submit]"); btn.disabled = true;
    const { data, error } = await sb.rpc("gp_buka_hpp", { p_password: pw });
    btn.disabled = false;
    e.target.elements.pw.value = "";
    if (error || !data?.ok) {
      const el = $("#gpBukaMsg"); el.textContent = error ? authError(error) : data.pesan; el.className = "auth-msg err";
      return;
    }
    mBuka.hidden = true;
    toast("HPP terbuka.");
    await load();
    const cb = afterBuka; afterBuka = null;
    if (cb) cb();
  });
  async function kunci() {
    await sb.rpc("gp_kunci_hpp");
    st.terbuka = null; clearHpp();
    toast("HPP dikunci.");
    render();
  }

  function openPass() {
    $("#gpPassForm").reset();
    $("#gpPassMsg").textContent = "";
    $("#gpPassLamaWrap").hidden = !st.passwordAda;
    $("#gpPassInfo").textContent = st.passwordAda
      ? "Mengganti password HPP mengunci HPP di semua akun; semua perlu memasukkan password baru. Bagikan password baru hanya ke HS, ADV, dan Tim Admin."
      : "Buat password HPP. Password ini dibutuhkan HS, ADV, dan Tim Admin untuk membuka HPP. Akun MRP tetap tidak bisa melihat HPP walau tahu password ini.";
    mPass.hidden = false;
  }
  $("#gpPassForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const m = (t, k = "err") => { const el = $("#gpPassMsg"); el.textContent = t; el.className = `auth-msg ${k}`; };
    if (f.baru.value.length < 8 || !/[A-Za-z]/.test(f.baru.value) || !/\d/.test(f.baru.value)) return m("Password HPP minimal 8 karakter dan berisi huruf & angka.");
    if (f.baru.value !== f.baru2.value) return m("Ulangi password tidak sama.");
    if (st.passwordAda && !f.lama.value) return m("Isi password lama (password HPP lama atau password login Anda).");
    const { error } = await sb.rpc("gp_set_password_hpp", { p_lama: f.lama.value || null, p_baru: f.baru.value });
    if (error) return m(authError(error));
    e.target.reset();
    mPass.hidden = true;
    toast("Password HPP tersimpan. HPP terbuka di akun Anda.");
    load();
  });

  // =====================================================================
  // KALKULATOR ONGKIR (mandiri)
  // =====================================================================
  const K = { items: [{ k: 2, q: 1 }], tujuan: "", moda: "laut", vol: true };
  function openOngkir() {
    if (!st.cfg) return;
    if (!K.tujuan) K.tujuan = (st.cfg.tarif[0] || {}).tujuan || "";
    renderOngkir();
    mOngkir.hidden = false;
  }
  function renderOngkir() {
    const B = beratList();
    const r = hitungOngkir(K.items, K.tujuan, K.moda, K.vol);
    const pk = hitungPacking(K.items);
    $("#gpOngkirBody").innerHTML = `<div class="gp-calc">
      <div class="gp-calc-ctl">
        <span class="lbl">Barang (berat packing kayu · berat karton)</span>
        ${K.items.map((it, i) => `<div class="gp-calc-row"><select data-ki="${i}" data-kk="k">${B.map((b, j) => `<option value="${j}"${j === it.k ? " selected" : ""}>${esc(b.nama)} · ${nf1.format(b.kayu)} / ${nf1.format(b.karton)} kg</option>`).join("")}</select>
          <input type="number" min="0" step="1" value="${it.q}" data-ki="${i}" data-kk="q" aria-label="Jumlah unit" /><button type="button" class="gp-del" data-kdel="${i}" aria-label="Hapus">×</button></div>`).join("")}
        <div><button type="button" class="btn light" data-kadd>＋ Tambah barang</button></div>
        <label class="lbl">Tujuan<select data-kh="tujuan">${(st.cfg.tarif || []).map((t) => `<option${t.tujuan === K.tujuan ? " selected" : ""}>${esc(t.tujuan)}</option>`).join("")}</select></label>
        <div class="gp-radio"><label><input type="radio" name="gpkm" value="laut" ${K.moda === "laut" ? "checked" : ""} data-kh="moda" /> Laut / Darat</label><label><input type="radio" name="gpkm" value="udara" ${K.moda === "udara" ? "checked" : ""} data-kh="moda" /> Udara</label></div>
        <label class="check"><input type="checkbox" data-kh="vol" ${K.vol ? "checked" : ""} /> Hitung berat volume (P×L×T ÷ 4.000 laut/darat, ÷ 6.000 udara)</label>
      </div>
      <div class="gp-calc-res">${r.na ? `<div class="hint">${esc(K.tujuan)}</div><div class="big">n/a</div><p class="hint">Tidak ada tarif udara untuk tujuan ini. Pilih Laut / Darat.</p>`
        : `<div class="hint">${esc(K.tujuan)} · zona ${esc(r.t.zona)} · ${K.moda === "udara" ? "Udara" : "Laut / Darat"}</div>
        <div class="big">Rp ${rp(r.biaya)}</div><div class="hint">Estimasi ${esc(r.waktu)} hari · konfirmasi ke ekspedisi sebelum penawaran final</div>
        <div class="gp-kv"><span>Packing</span><span>${r.jabo ? "Karton (Jabodetabek)" : "Kayu"}</span></div>
        <div class="gp-kv"><span>Berat aktual</span><span>${nf1.format(r.aktual)} kg</span></div>
        <div class="gp-kv"><span>Berat volume</span><span>${r.vol ? `${nf1.format(r.volume)} kg` : "tidak dihitung"}</span></div>
        <div class="gp-kv"><span>Minimum charge</span><span>${r.min} kg</span></div>
        <div class="gp-kv total"><span>Berat ditagih</span><span>${nf.format(r.ditagih)} kg × Rp ${rp(r.tarif)}</span></div>
        ${r.jabo ? `<p class="hint">Jabodetabek: tanpa packing kayu dan tanpa asuransi.</p>` : `<div class="gp-kv"><span>Estimasi packing kayu<small>${pk.peti} peti · ${nf1.format(pk.m3)} m³</small></span><span>Rp ${rp(pk.total)}</span></div>`}`}
      </div></div>
      <div class="table-wrap gp-calc-tbl"><table><thead><tr><th>Tujuan</th><th>Zona</th><th>Packing</th><th class="num">Laut/Darat (Rp)</th><th>Waktu</th><th class="num">Udara (Rp)</th><th>Waktu</th></tr></thead>
        <tbody>${(st.cfg.tarif || []).map((t) => { const l = hitungOngkir(K.items, t.tujuan, "laut", K.vol), u = hitungOngkir(K.items, t.tujuan, "udara", K.vol);
          return `<tr data-ktuj="${esc(t.tujuan)}" class="${t.tujuan === K.tujuan ? "sel" : ""}"><td>${esc(t.tujuan)}</td><td>${esc(t.zona)}</td><td>${t.tujuan === JABO ? "Karton" : "Kayu"}</td><td class="num">${rp(l.biaya)}</td><td>${esc(t.waktu)} hr</td><td class="num">${u.na ? "n/a" : rp(u.biaya)}</td><td>${u.na ? "–" : `${esc(t.waktu_udara)} hr`}</td></tr>`; }).join("")}</tbody></table></div>`;
  }
  $("#gpOngkirBody").addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.kk) K.items[+t.dataset.ki][t.dataset.kk] = t.dataset.kk === "k" ? +t.value : Math.max(0, +t.value || 0);
    else if (t.dataset.kh === "tujuan") K.tujuan = t.value;
    else if (t.dataset.kh === "moda") K.moda = t.value;
    else if (t.dataset.kh === "vol") K.vol = t.checked;
    renderOngkir();
  });
  $("#gpOngkirBody").addEventListener("click", (e) => {
    if (e.target.closest("[data-kadd]")) { K.items.push({ k: 0, q: 1 }); renderOngkir(); return; }
    const d = e.target.closest("[data-kdel]"); if (d) { K.items.splice(+d.dataset.kdel, 1); renderOngkir(); return; }
    const tr = e.target.closest("tr[data-ktuj]"); if (tr) { K.tujuan = tr.dataset.ktuj; renderOngkir(); }
  });

  // =====================================================================
  // UNGGAH ITEM LIST / ITEM LEDGER (Tim Admin)
  // =====================================================================
  const XLSX_SRC = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    return new Promise((resolve, reject) => {
      const sc = document.createElement("script");
      sc.src = XLSX_SRC;
      sc.onload = () => resolve(window.XLSX);
      sc.onerror = () => reject(new Error("Library Excel gagal dimuat. Cek koneksi internet lalu coba lagi."));
      document.head.appendChild(sc);
    });
  }
  let U = null; // hasil baca file
  function openUnggah() {
    U = null;
    renderUnggah();
    mUnggah.hidden = false;
  }
  function renderUnggah(msgText = "", kind = "err") {
    const c = st.cfg || {};
    let prev = "";
    if (U) {
      const parts = [];
      if (U.items) {
        const baru = U.items.filter((i) => !st.itemMap.has(i.no)).length;
        const kat = U.items.filter((i) => i.kat_berat != null).length;
        parts.push(`<div class="gp-up-card"><h3>Item list <span class="hint">sheet "${esc(U.itemSheet)}"</span></h3>
          <div class="gp-kv"><span>Item terbaca (yang Blocked dilewati)</span><span>${nf.format(U.items.length)}</span></div>
          <div class="gp-kv"><span>Item baru</span><span>${nf.format(baru)}</span></div>
          <div class="gp-kv"><span>Sudah ada (diperbarui)</span><span>${nf.format(U.items.length - baru)}</span></div>
          <div class="gp-kv"><span>Kategori berat terdeteksi otomatis</span><span>${nf.format(kat)}</span></div>
          <p class="hint">Search Desc, deskripsi, kategori & merek diperbarui. Unit Cost (harga average) dipakai sebagai HPP estimate.</p>
          ${U.items.some((i) => i.unit_cost != null) ? `<div class="gp-kv"><span>Unit Cost &gt; Rp 1 = HPP estimate</span><span>${nf.format(U.items.filter((i) => i.unit_cost > 1).length)}</span></div>` : ""}
          ${!U.items.some((i) => i.unit_cost != null) || seeHpp() ? `<button type="button" class="btn primary" data-uact="item">Simpan item list</button>`
            : `<p class="gp-fbanner lock">🔒 File berisi Unit Cost. Buka HPP dulu untuk menyimpan. <button type="button" class="btn primary sm" data-uact="buka">Buka HPP</button></p>`}</div>`);
      }
      if (U.ledger) {
        const L = U.ledger, stok = L.filter((x) => x.qty > 0);
        const valid = stok.filter((x) => x.nilai / x.qty > 1);
        let cmp = "";
        if (seeHpp() && st.hpp.size) {
          const nb = new Map(stok.map((x) => [x.no, x]));
          const baruStok = stok.filter((x) => !st.hpp.has(x.no)).length;
          const habis = [...st.hpp.keys()].filter((k) => !nb.has(k)).length;
          const berubah = stok.filter((x) => { const o = st.hpp.get(x.no); const n = x.nilai / x.qty; return o && o.hpp != null && n > 1 && Math.abs(n - o.hpp) / o.hpp > 0.1; });
          U.ringkasan = { baru_berstok: baruStok, habis, berubah_10: berubah.length };
          cmp = `<div class="gp-kv total"><span>Dibanding data ${c.ledger_tanggal ? fmtDate(c.ledger_tanggal) : "sebelumnya"}</span><span></span></div>
            <div class="gp-kv"><span>Item baru ber-stok</span><span>${baruStok}</span></div>
            <div class="gp-kv"><span>Stok habis</span><span>${habis}</span></div>
            <div class="gp-kv"><span>HPP berubah &gt; 10%</span><span>${berubah.length}</span></div>
            ${berubah.length ? `<details><summary class="hint">Lihat daftar</summary><ul class="gp-up-list">${berubah.slice(0, 50).map((x) => { const o = st.hpp.get(x.no); const it = st.itemMap.get(x.no);
              return `<li>${esc(it?.search_desc || x.no)}: ${rp(o.hpp)} → ${rp(x.nilai / x.qty)}</li>`; }).join("")}</ul></details>` : ""}`;
        } else U.ringkasan = {};
        parts.push(`<div class="gp-up-card"><h3>Item ledger <span class="hint">sheet "${esc(U.ledgerSheet)}"</span></h3>
          <div class="gp-kv"><span>Item terbaca</span><span>${nf.format(L.length)}</span></div>
          <div class="gp-kv"><span>Item ber-stok</span><span>${nf.format(stok.length)} item · ${nf.format(stok.reduce((a, x) => a + x.qty, 0))} unit</span></div>
          <div class="gp-kv"><span>HPP rata-rata valid</span><span>${nf.format(valid.length)}</span></div>
          <div class="gp-kv"><span>Nilai sisa ≤ Rp 1 (dianggap tanpa HPP)</span><span>${nf.format(stok.length - valid.length)}</span></div>
          ${cmp}
          <p class="hint">HPP = nilai sisa ÷ qty sisa per item. Data stok &amp; HPP lama diganti seluruhnya; GP yang sudah tersimpan tidak berubah.</p>
          ${seeHpp() ? `<button type="button" class="btn primary" data-uact="ledger">Simpan item ledger (ganti data lama)</button>`
            : `<p class="gp-fbanner lock">🔒 Buka HPP dulu untuk menyimpan item ledger. <button type="button" class="btn primary sm" data-uact="buka">Buka HPP</button></p>`}</div>`);
      }
      if (!U.items && !U.ledger) parts.push(`<p class="auth-msg err">File tidak dikenali. Butuh sheet item list (kolom No., Search Description, Description) atau item ledger (kolom No. Item / Row Labels, Remaining Quantity, Cost Amount Remaining).</p>`);
      prev = `<div class="gp-up-grid">${parts.join("")}</div>`;
    }
    $("#gpUnggahBody").innerHTML = `
      <div class="form-grid three">
        <label class="span2">File Excel (.xlsx)<input type="file" id="gpUpFile" accept=".xlsx,.xls,.xlsm" /></label>
        <label>Tanggal data<input type="date" id="gpUpTgl" value="${esc(U?.tanggal || isoToday())}" /></label>
      </div>
      <p class="hint">Satu file boleh berisi item list dan item ledger sekaligus (seperti file Form GP). Sistem mengenali sheet dari judul kolomnya. File Excel tidak disimpan; yang disimpan hanya angka per item, dan data lama diganti.
      ${c.item_tanggal ? ` Item list terakhir: ${fmtDate(c.item_tanggal)}.` : ""}${c.ledger_tanggal ? ` Item ledger terakhir: ${fmtDate(c.ledger_tanggal)}.` : ""}</p>
      ${prev}
      <p class="auth-msg ${msgText ? kind : ""}" id="gpUpMsg">${esc(msgText)}</p>
      <div id="gpUpLog"></div>`;
    loadUnggahLog();
  }
  async function loadUnggahLog() {
    const { data } = await sb.from("gp_unggah_log").select("*").order("id", { ascending: false }).limit(8);
    const el = $("#gpUpLog"); if (!el || !data?.length) return;
    el.innerHTML = `<h3 class="sec-title">Riwayat unggah</h3><div class="table-wrap"><table class="users"><thead><tr><th>Waktu</th><th>Jenis</th><th>Tanggal data</th><th>File</th><th class="num">Item</th><th>Oleh</th></tr></thead><tbody>
      ${data.map((r) => `<tr><td>${fmtDateTime(r.created_at)}</td><td>${r.jenis === "ledger" ? "Item ledger" : "Item list"}</td><td>${r.tanggal_data ? fmtDate(r.tanggal_data) : "–"}</td><td>${esc(r.nama_file || "")}</td><td class="num">${nf.format(r.jumlah || 0)}</td><td>${esc(r.diunggah_nama || "")}</td></tr>`).join("")}</tbody></table></div>`;
  }
  $("#gpUnggahBody").addEventListener("change", async (e) => {
    if (e.target.id !== "gpUpFile") return;
    const file = e.target.files[0]; if (!file) return;
    const um = (t, k = "err") => { const el = $("#gpUpMsg"); el.textContent = t; el.className = `auth-msg ${k}`; };
    um("Membaca file…", "ok");
    try {
      const X = await loadXlsx();
      const wb = X.read(await file.arrayBuffer(), { type: "array" });
      U = { ...P.parseWorkbook(X, wb, file.name), fileName: file.name };
      if (!U.tanggal) U.tanggal = $("#gpUpTgl").value || isoToday();
      renderUnggah();
    } catch (err) { um(`Gagal membaca file: ${err.message || err}`); }
  });
  $("#gpUnggahBody").addEventListener("click", async (e) => {
    const a = e.target.closest("[data-uact]")?.dataset.uact; if (!a || !U) return;
    if (a === "buka") return openBuka(() => { if (!mUnggah.hidden) renderUnggah(); });
    const tgl = $("#gpUpTgl").value;
    if (!tgl) return renderUnggah("Isi tanggal data.");
    U.tanggal = tgl;
    e.target.disabled = true;
    if (a === "item") {
      const { data, error } = await sb.rpc("gp_unggah_item", { p_rows: U.items, p_nama_file: U.fileName, p_tanggal: tgl });
      if (error) { e.target.disabled = false; return renderUnggah(authError(error)); }
      U.items = null;
      await load();
      renderUnggah(`Item list tersimpan: ${data.baru} baru, ${data.diperbarui} diperbarui.`, "ok");
    } else if (a === "ledger") {
      if (!confirm(`Ganti seluruh data stok & HPP dengan item ledger per ${fmtDate(tgl)}?`)) { e.target.disabled = false; return; }
      const { data, error } = await sb.rpc("gp_unggah_ledger", { p_rows: U.ledger, p_nama_file: U.fileName, p_tanggal: tgl, p_ringkasan: U.ringkasan || {} });
      if (error) { e.target.disabled = false; return renderUnggah(authError(error)); }
      U.ledger = null;
      await load();
      renderUnggah(`Item ledger tersimpan: ${data.item} item, ${data.berstok} ber-stok.`, "ok");
    }
  });

  // =====================================================================
  // PENGATURAN (Tim Admin)
  // =====================================================================
  function openSet() {
    const c = st.cfg; if (!c) return;
    const p100 = (v) => Math.round((+v || 0) * 10000) / 100;
    $("#gpSetForm").innerHTML = `
      <div class="form-grid three">
        <label>Batas laba bersih (%) <span class="hint">di bawahnya ajukan ke CEO</span><input name="batas_laba_bersih" type="number" step="0.1" min="0" value="${p100(c.batas_laba_bersih)}" /></label>
        <label>Asuransi (% DPP)<input name="asuransi_persen" type="number" step="0.01" min="0" value="${p100(c.asuransi_persen)}" /></label>
        <label>Asuransi minimum (Rp)<input name="asuransi_min" type="number" step="1000" min="0" value="${+c.asuransi_min}" /></label>
        <label>Packing kayu (Rp per m³ peti)<input name="packing_per_m3" type="number" step="10000" min="0" value="${+c.packing_per_m3}" /></label>
        <label>Packing kayu minimum (Rp per peti)<input name="packing_min" type="number" step="10000" min="0" value="${+c.packing_min}" /></label>
        <label>PPN (%)<input name="ppn_persen" type="number" step="0.01" min="0" value="${p100(c.ppn_persen)}" /></label>
        <label>Cost of fund (%)<input name="cost_of_fund" type="number" step="0.1" min="0" value="${p100(c.cost_of_fund)}" /></label>
        <label>HPP terbuka (jam) <span class="hint">setelah password HPP</span><input name="hpp_jam_berlaku" type="number" step="1" min="1" max="24" value="${+c.hpp_jam_berlaku}" /></label>
        <span></span>
        <label>Approver DGM / GM<input name="approver_dgm" value="${esc(c.approver_dgm || "")}" /></label>
        <label>Approver Director<input name="approver_dir" value="${esc(c.approver_dir || "")}" /></label>
      </div>
      <h3 class="sec-title">Tarif ongkir per tujuan <span class="hint">Rp/kg, isi dari penawaran ekspedisi · udara 0 = tidak tersedia</span></h3>
      <div class="table-wrap gp-set-tbl"><table><thead><tr><th>Tujuan</th><th>Zona</th><th class="num">Laut/Darat</th><th>Waktu (hr)</th><th class="num">Udara</th><th>Waktu udara</th><th class="num">Min. kg</th></tr></thead>
        <tbody>${(c.tarif || []).map((t, i) => `<tr><td>${esc(t.tujuan)}</td><td>${esc(t.zona)}</td>
          <td><input type="number" min="0" step="50" data-tr="${i}" data-tk="laut" value="${+t.laut}" /></td><td><input data-tr="${i}" data-tk="waktu" value="${esc(t.waktu)}" /></td>
          <td><input type="number" min="0" step="50" data-tr="${i}" data-tk="udara" value="${+t.udara}" /></td><td><input data-tr="${i}" data-tk="waktu_udara" value="${esc(t.waktu_udara)}" /></td>
          <td><input type="number" min="0" step="1" data-tr="${i}" data-tk="min" value="${+t.min}" /></td></tr>`).join("")}</tbody></table></div>
      <h3 class="sec-title">Berat & dimensi per kategori barang <span class="hint">dipakai untuk ongkir & packing</span></h3>
      <div class="table-wrap gp-set-tbl"><table><thead><tr><th>Kategori</th><th class="num">Packing kayu (kg)</th><th class="num">Karton (kg)</th><th class="num">P (cm)</th><th class="num">L (cm)</th><th class="num">T (cm)</th></tr></thead>
        <tbody>${(c.berat || []).map((b, i) => `<tr><td>${esc(b.nama)}</td>${["kayu", "karton", "p", "l", "t"].map((k) => `<td><input type="number" min="0" step="0.5" data-br="${i}" data-bk="${k}" value="${+b[k]}" /></td>`).join("")}</tr>`).join("")}</tbody></table></div>
      <p class="auth-msg" id="gpSetMsg" role="alert"></p>
      <footer class="modal-foot"><button type="button" class="btn light" data-gclose>Batal</button><button type="submit" class="btn primary">Simpan pengaturan</button></footer>`;
    mSet.hidden = false;
  }
  $("#gpSetForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target.elements, c = st.cfg;
    const n = (k) => Math.max(0, +f[k].value || 0);
    const tarif = c.tarif.map((t, i) => {
      const g = (k) => $(`[data-tr="${i}"][data-tk="${k}"]`, e.target).value;
      return { ...t, laut: Math.max(0, +g("laut") || 0), waktu: g("waktu").trim(), udara: Math.max(0, +g("udara") || 0), waktu_udara: g("waktu_udara").trim(), min: Math.max(0, +g("min") || 0) };
    });
    const berat = c.berat.map((b, i) => {
      const o = { ...b };
      for (const k of ["kayu", "karton", "p", "l", "t"]) o[k] = Math.max(0, +$(`[data-br="${i}"][data-bk="${k}"]`, e.target).value || 0);
      return o;
    });
    const upd = {
      batas_laba_bersih: n("batas_laba_bersih") / 100, asuransi_persen: n("asuransi_persen") / 100, asuransi_min: n("asuransi_min"),
      packing_per_m3: n("packing_per_m3"), packing_min: n("packing_min"), ppn_persen: n("ppn_persen") / 100, cost_of_fund: n("cost_of_fund") / 100,
      hpp_jam_berlaku: Math.min(24, Math.max(1, Math.round(n("hpp_jam_berlaku")) || 8)),
      approver_dgm: f.approver_dgm.value.trim() || null, approver_dir: f.approver_dir.value.trim() || null,
      tarif, berat, diubah_oleh: me()?.id, diubah_at: new Date().toISOString(),
    };
    const { error } = await sb.from("gp_pengaturan").update(upd).eq("id", 1);
    if (error) { const el = $("#gpSetMsg"); el.textContent = authError(error); el.className = "auth-msg err"; return; }
    mSet.hidden = true;
    toast("Pengaturan GP tersimpan.");
    load();
  });

  // =====================================================================
  // EXCEL
  // =====================================================================
  function exportList() {
    const see = seeHpp();
    const rows = filtered(st.headers.map(enrich));
    const cols = [["no", "No. GP"], ["status", "Status"], ["created_at", "Tgl dibuat", { type: "date" }], ["kode", "Pembuat"], ["customer", "Customer"],
      ["project_code", "Project code"], ["deskripsi", "Deskripsi"], ["no_po", "No PO/SPK"], ["sales", "Sales"], ["tujuan", "Tujuan kirim"],
      ["dpp", "DPP (Rp)", { type: "num" }], ["ops", "Biaya operasional (Rp)", { type: "num" }]];
    if (see) cols.push(["hpp", "Total HPP (Rp)", { type: "num" }], ["gp", "Laba kotor (Rp)", { type: "num" }], ["net", "Laba bersih (Rp)", { type: "num" }], ["netPct", "% Laba bersih"], ["ceo", "Ajukan CEO"]);
    cols.push(["tgl_cetak", "Dicetak", { type: "date" }], ["ttd_dgm", "TTD DGM/GM", { type: "date" }], ["ttd_dir", "TTD Director", { type: "date" }],
      ["tgl_signed", "Signed", { type: "date" }], ["tgl_serah_finance", "Serah Finance", { type: "date" }], ["penerima_finance", "Penerima Finance"]);
    exportXlsx(`GP Calculation ${isoToday()}.xlsx`, [{
      name: "Daftar GP", title: `Daftar GP · diekspor ${fmtDateTime(new Date().toISOString())}`, cols, rows,
      get: (g, k) => ({ no: noGp(g), created_at: g.created_at?.slice(0, 10), tgl_cetak: g.tgl_cetak?.slice(0, 10), dpp: g.r.dpp, ops: g.r.ops, hpp: g.r.hppT,
        gp: g.r.gp, net: g.r.net, netPct: g.r.netPct == null ? "" : Math.round(g.r.netPct * 1000) / 10, ceo: g.r.ceo ? "Ya" : "" }[k] ?? g[k]),
    }]);
  }

  // =====================================================================
  // EVENT
  // =====================================================================
  function onAction(a) {
    if (a === "new") {
      if (!me()?.gp_kode && !isTim()) {
        return toast(isTim()
          ? "Belum ada PIC dengan kode GP. Isi kode (mis. HS, ADV, MRP) untuk akun PIC di 👥 Kelola Akun & Akses → kolom GP Calculation."
          : "Akun Anda belum punya kode GP. Minta admin mengisinya di Kelola Akun & Akses.", "err");
      }
      return openForm(null);
    }
    if (a === "ttd") return openTtd();
    if (a === "ongkir") return openOngkir();
    if (a === "unggah") return openUnggah();
    if (a === "set") return openSet();
    if (a === "pass") return openPass();
    if (a === "tg") return openTg();
    if (a === "refresh") return load();
    if (a === "xlsx") return exportList();
    if (a === "buka") return openBuka();
    if (a === "kunci") return kunci();
  }
  actions.addEventListener("click", (e) => { const a = e.target.closest("[data-gact]")?.dataset.gact; if (a) onAction(a); });
  $("#gpBanner").addEventListener("click", (e) => { const a = e.target.closest("[data-gact]")?.dataset.gact; if (a) onAction(a); });
  $("#gpKpis").addEventListener("click", (e) => { const k = e.target.closest("[data-gkpi]")?.dataset.gkpi; if (!k) return; st.kpi = st.kpi === k ? "" : k; render(); });
  let qt;
  $("#gpQ").addEventListener("input", (e) => { clearTimeout(qt); qt = setTimeout(() => { st.q = e.target.value; render(); }, 150); });
  $("#gpView").addEventListener("change", (e) => { st.view = e.target.value; render(); });
  $("#gpTabs").addEventListener("click", (e) => { const t = e.target.closest("[data-gtab]")?.dataset.gtab; if (t) { st.tab = t; render(); } });
  $("#gpSumPer").addEventListener("change", (e) => { st.sumPer = e.target.value; render(); });
  $("#gpSumBasis").addEventListener("change", (e) => { st.sumBasis = e.target.value; render(); });
  $("#gpStatus").addEventListener("change", (e) => { st.status = e.target.value; render(); });
  $("#gpBy").addEventListener("change", (e) => { st.by = e.target.value; render(); });
  $("#gpTable").addEventListener("click", (e) => {
    if (e.target.closest(".gp-serah")) return;
    const tr = e.target.closest("tr[data-gid]"); if (tr) openForm(+tr.dataset.gid);
  });
  $("#gpTable").addEventListener("change", async (e) => {
    const cb = e.target.closest("[data-serah]"); if (!cb) return;
    const g = st.headers.find((h) => h.id === +cb.dataset.serah);
    if (!confirm(`Konfirmasi dokumen fisik GP ${g ? noGp(g) : ""} sudah DITERIMA Finance hari ini?`)) { cb.checked = false; return; }
    cb.disabled = true;
    const { error } = await sb.rpc("gp_aksi", { p_id: +cb.dataset.serah, p_aksi: "serah", p_data: { tanggal: isoToday() } });
    if (error) { cb.checked = false; cb.disabled = false; return toast(authError(error), "err"); }
    toast("GP tercatat diterima Finance ✔");
    load();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    for (const m of [mKeluar, mPrev, mBuka, mPass, mOngkir, mUnggah, mSet, mTg]) if (!m.hidden) { m.hidden = true; return; }
    if (!mForm.hidden) { e.preventDefault(); tutupForm(); }
  });
  // Tab GP hanya tampil untuk admin dan akun yang diberi peran GP
  // Menu GP di sidebar diatur purchase.js (W.refreshNav) dari peran GP akun
  document.addEventListener("wm:profile", () => {
    st.loaded = false;
    if (!layout.hidden) load();
  });
  document.addEventListener("wm:logout", () => {
    st.loaded = false; st.akses = null; st.headers = []; st.lines = []; st.items = []; st.itemMap = new Map(); clearHpp(); st.terbuka = null;
    clearTimeout(lockTimer);
    for (const m of [mForm, mKeluar, mPrev, mBuka, mPass, mOngkir, mUnggah, mSet]) m.hidden = true;
  });

  // =====================================================================
  // NOTIFIKASI: GP baru diajukan (untuk akun dengan izin "notif", default Tim Admin)
  // =====================================================================
  const NT = { timer: null, list: [], seen: null, known: null, izin: null };
  const seenKey = () => `gpNotifSeen:${me()?.id || ""}`;
  async function notifCheck() {
    if (!me() || !W.aksesOf?.("gp")) return notifRender();
    try {
      if (!NT.izin) { const r = await hppStatus(); NT.izin = r.data?.izin || {}; }
      NT.pic = !NT.izin.notif && me()?.gp_peran === "pembuat";
      NT.fin = !NT.izin.notif && !NT.pic && !!NT.izin.terima;
      if (!NT.izin.notif && !NT.pic && !NT.fin) { NT.list = []; return notifRender(); }
      const q = sb.from("gp_header").select("id,no_gp,revisi,kode,dibuat_nama,dibuat_admin,customer,project_code,tgl_diajukan,tgl_cetak,created_at,status");
      const { data: raw, error } = NT.pic
        ? await q.eq("status", "Draft").eq("dibuat_oleh", me().id).not("dibuat_admin", "is", null).order("created_at", { ascending: false }).limit(50)
        : NT.fin ? await q.in("status", ["Dicetak", "Proses TTD", "Signed"]).order("tgl_cetak", { ascending: false }).limit(50)
        : await q.eq("status", "Diajukan").order("tgl_diajukan", { ascending: false }).limit(50);
      if (error) return;
      const data = NT.pic ? raw.map((g) => ({ ...g, tgl_diajukan: g.created_at })) : NT.fin ? raw.map((g) => ({ ...g, tgl_diajukan: g.tgl_cetak })) : raw;
      NT.seen = NT.seen ?? (localStorage.getItem(seenKey()) || "");
      const baru = data.filter((g) => !NT.known?.has(g.id));
      if (NT.known && baru.length && document.visibilityState) toast(NT.fin ? `🔔 ${baru.length} GP sudah dicetak, siap diterima Finance: ${baru.map((g) => g.no_gp).join(", ")}` : NT.pic ? `🔔 ${baru.length} GP dibuatkan Tim Admin, menunggu persetujuan Anda: ${baru.map((g) => g.no_gp).join(", ")}` : `🔔 ${baru.length} GP baru diajukan: ${baru.map((g) => `${g.no_gp} (${g.dibuat_nama || g.kode})`).join(", ")}`);
      NT.known = new Set(data.map((g) => g.id));
      NT.list = data;
      notifRender();
      if (!layout.hidden && baru.length && st.loaded) load();
    } catch { /* abaikan, coba lagi nanti */ }
  }
  const notifUnseen = () => NT.list.filter((g) => (g.tgl_diajukan || "") > (NT.seen || ""));
  function notifRender() {
    const badge = $("#gpNotifBadge");
    const n = notifUnseen().length;
    if (badge) { badge.textContent = n; badge.hidden = !n; }
    const box = $("#gpNotif");
    if (!box) return;
    if (!NT.list.length || !(NT.izin?.notif || NT.pic || NT.fin)) { box.hidden = true; return; }
    const un = new Set(notifUnseen().map((g) => g.id));
    box.hidden = false;
    const open = NT.open ?? false; // default dilipat: cukup 1 baris ringkasan, buka bila perlu
    const judul = NT.fin ? "sudah dicetak, menunggu diterima Finance" : NT.pic ? "dibuatkan Tim Admin, menunggu persetujuan &amp; TTD Anda" : "menunggu Tim Admin";
    const sekilas = NT.list.slice(0, 3).map((g) => esc(g.revisi ? `${g.no_gp}-R${g.revisi}` : g.no_gp)).join(", ") + (NT.list.length > 3 ? ` +${NT.list.length - 3}` : "");
    box.innerHTML = `<details class="gp-notif-d" ${open ? "open" : ""}><summary class="gp-notif-h"><strong>🔔 ${NT.list.length} GP ${judul}</strong>${un.size ? ` <span class="badge b-red">${un.size} baru</span>` : ""}
        <span class="gp-notif-peek sub2">${sekilas}</span>
        ${un.size ? `<button type="button" class="btn light sm" data-nseen>Tandai sudah dilihat</button>` : ""}<span class="gp-notif-tg" aria-hidden="true"></span></summary>
      <ul>${NT.list.slice(0, 6).map((g) => `<li class="${un.has(g.id) ? "new" : ""}" data-nopen="${g.id}"><b>${esc(g.revisi ? `${g.no_gp}-R${g.revisi}` : g.no_gp)}</b> · ${esc(NT.pic ? `dari ${g.dibuat_admin}` : g.dibuat_nama || g.kode)} · ${esc(g.customer || "–")}${g.project_code ? ` · ${esc(g.project_code)}` : ""}
        <span class="sub2">${g.tgl_diajukan ? fmtDateTime(g.tgl_diajukan) : ""}</span></li>`).join("")}${NT.list.length > 6 ? `<li class="sub2">+${NT.list.length - 6} lainnya${NT.pic || NT.fin ? "" : ` — lihat KPI "Di Tim Admin"`}</li>` : ""}</ul></details>`;
    const det = box.querySelector("details");
    det.querySelector("summary").addEventListener("click", (e) => { if (!e.target.closest("[data-nseen]")) NT.open = !det.open; });
  }
  function notifSeen() {
    NT.seen = NT.list.reduce((m, g) => ((g.tgl_diajukan || "") > m ? g.tgl_diajukan : m), NT.seen || "");
    localStorage.setItem(seenKey(), NT.seen);
    notifRender();
  }
  $("#gpLayout").addEventListener("click", (e) => {
    if (e.target.closest("[data-nseen]")) { e.preventDefault(); return notifSeen(); }
    const o = e.target.closest("[data-nopen]"); if (o) { notifSeen(); openForm(+o.dataset.nopen); }
  });
  function notifStart() {
    clearInterval(NT.timer);
    NT.izin = null; NT.known = null; NT.seen = null; NT.list = [];
    notifCheck();
    NT.timer = setInterval(notifCheck, 60000);
  }
  document.addEventListener("wm:login", () => setTimeout(notifStart, 500));
  document.addEventListener("wm:logout", () => { clearInterval(NT.timer); NT.list = []; NT.izin = null; notifRender(); });
  if (me()) setTimeout(notifStart, 500);

  W.registerModule("gp", {
    title: "GP Calculation", layout, actions, asOf,
    show: () => { if (!st.loaded) load(); },
  });
})();
