// Modul 💰 Budget Stok (audit purchasing).
// Nilai stok dipantau per minggu / bulan terhadap batas book value (default Rp 20 M):
//   Sisa budget belanja = book value - nilai stok.   Sisa setelah komitmen = sisa - PO pembelian yang belum masuk gudang.
// Data: unggah Excel item ledger (No. Item, Remaining Quantity, Cost Amount Remaining; opsional Location Code)
//       atau item list (Inventory × Unit Cost), atau input manual. Satu snapshot per tanggal data.
(() => {
  "use strict";
  const W = window.WM;
  if (!W || !W.registerModule) return;
  const { sb, toast, esc, authError, isoToday, fmtDate, fmtDateShort, fmtDateTime } = W;
  const $ = (s, el = document) => el.querySelector(s);
  const DAY = 86400000;
  const TOP_N = 300;

  const nf = new Intl.NumberFormat("id-ID");
  const rp = (v) => (v == null ? "–" : `Rp ${nf.format(Math.round(v))}`);
  // Rp 12,35 M / Rp 850 jt
  const rpS = (v) => {
    if (v == null) return "–";
    const a = Math.abs(v), s = v < 0 ? "−" : "";
    if (a >= 1e9) return `${s}Rp ${(a / 1e9).toLocaleString("id-ID", { maximumFractionDigits: 2 })} M`;
    if (a >= 1e6) return `${s}Rp ${(a / 1e6).toLocaleString("id-ID", { maximumFractionDigits: 1 })} jt`;
    return `${s}Rp ${nf.format(Math.round(a))}`;
  };
  const pct = (v) => `${(v ?? 0).toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`;
  const delta = (v) => (v == null ? "–" : `${v > 0 ? "▲ " : v < 0 ? "▼ " : ""}${rpS(Math.abs(v))}`);

  const st = { tab: "ringkasan", rv: { mode: "pot", cmp: "", jenis: "", brand: "", q: "" }, cache: new Map(), brand: "", skuQ: "", loaded: false, cfg: null, rows: [], bb: new Map(), plan: new Map(), bbQ: "", bbOnly: false, per: "minggu", sel: null, dim: "kategori", up: null };
  const canEdit = () => W.aksesOf("budget") === "edit";
  const isAdmin = () => W.me()?.role === "admin";

  // ---------- Periode ----------
  const toD = (iso) => new Date(iso + "T00:00:00");
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  function weekKey(isoDate) { // Senin minggu itu
    const d = toD(isoDate); const wd = (d.getDay() + 6) % 7;
    return iso(new Date(d - wd * DAY));
  }
  const BLN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const perKey = (t) => (st.per === "bulan" ? t.slice(0, 7) : weekKey(t));
  const perLabel = (k) => {
    if (st.per === "bulan") { const [y, m] = k.split("-"); return `${BLN[+m - 1]} ${y}`; }
    const a = toD(k), b = new Date(a.getTime() + 6 * DAY);
    return a.getMonth() === b.getMonth() ? `${a.getDate()}–${b.getDate()} ${BLN[b.getMonth()]} ${String(b.getFullYear()).slice(2)}`
      : `${a.getDate()} ${BLN[a.getMonth()]}–${b.getDate()} ${BLN[b.getMonth()]}`;
  };
  // Snapshot terakhir per periode, urut lama -> baru, dengan perubahan vs periode sebelumnya
  function periods() {
    const m = new Map();
    for (const r of [...st.rows].sort((a, b) => a.tanggal.localeCompare(b.tanggal))) m.set(perKey(r.tanggal), r);
    const list = [...m.entries()].map(([k, r]) => ({ k, label: perLabel(k), r }));
    list.forEach((p, i) => { p.chg = i ? p.r.nilai_stok - list[i - 1].r.nilai_stok : null; });
    return list;
  }

  function statusOf(r) {
    const bv = +(st.cfg?.book_value || r.book_value);
    const used = (+r.nilai_stok / bv) * 100;
    const usedK = ((+r.nilai_stok + (+r.komitmen || 0)) / bv) * 100;
    const amb = +(st.cfg?.ambang_waspada || 90);
    const lv = usedK > 100 || used > 100 ? "over" : usedK >= amb ? "waspada" : "aman";
    return { bv, used, usedK, sisa: bv - r.nilai_stok, sisaK: bv - r.nilai_stok - (+r.komitmen || 0), lv };
  }
  const LV = {
    aman: { label: "Aman", badge: "b-green", ico: "✓" },
    waspada: { label: "Waspada", badge: "b-orange", ico: "!" },
    over: { label: "Over budget", badge: "b-red", ico: "✕" },
  };
  const lvBadge = (lv) => `<span class="badge ${LV[lv].badge}">${LV[lv].ico} ${LV[lv].label}</span>`;

  // ---------- DOM ----------
  const layout = document.createElement("div");
  layout.className = "layout bud-layout";
  layout.id = "budLayout";
  layout.hidden = true;
  layout.className = "layout single bud-layout";
  const TABS = [["ringkasan", "📊 Ringkasan"], ["rekap", "🗓 Rekap periode"], ["kategori", "🏷 Kategori"], ["merek", "🏭 Brand"], ["bb", "🎯 Budget brand"], ["lokasi", "📍 Lokasi"], ["sku", "📦 SKU"], ["naik", "📈 Naik terbesar"]];
  layout.innerHTML = `
    <main class="main bud-main">
      <section class="kpis bud-kpis" id="budKpis"></section>
      <nav class="card bud-subnav no-print">
        <div class="tabs" id="budTab" role="tablist">${TABS.map(([k, l]) => `<button class="tab" data-tab="${k}" role="tab">${l}</button>`).join("")}</div>
        <div class="bud-subnav-r">
          <div class="tabs" id="budPer" role="tablist"><button class="tab" data-per="minggu">Mingguan</button><button class="tab" data-per="bulan">Bulanan</button></div>
          <label class="bud-snap" id="budSnapWrap">Data per <select id="budSnap"></select></label>
        </div>
      </nav>
      <div class="bud-pane bud-ring" data-pane="ringkasan">
        <section class="card bud-chart-card">
          <header class="card-head"><h3>📈 Nilai stok vs book value</h3><span class="hint">Klik titik untuk memilih data</span></header>
          <div id="budChart" class="bud-chart"></div>
        </section>
        <aside class="card bud-side">
          <header class="card-head"><h3>🧮 Simulasi pembelian</h3></header>
          <div class="bud-sim">
            <label>Nilai PO / rencana beli (Rp)<input id="budSimIn" inputmode="numeric" placeholder="mis. 350000000 atau 350 jt" autocomplete="off" /></label>
            <div id="budSimOut" class="bud-sim-out"></div>
          </div>
          <header class="card-head"><h3>⚠ Catatan audit</h3></header>
          <div class="scroll" id="budNotes"></div>
        </aside>
        <section class="card bud-mov" id="budMov"></section>
      </div>
      <section class="card flow bud-pane" data-pane="rekap">
        <header class="card-head"><h3>🗓 Rekap per periode <span class="count" id="budCount"></span></h3>
          <span class="hint">Klik baris untuk memilih data, lalu buka Kategori / Brand / SKU</span></header>
        <div class="table-wrap scroll"><table class="listing bud-table" id="budTable"></table>
          <p class="empty" id="budEmpty" hidden>Belum ada data stok. Klik <strong>⬆ Unggah stok</strong> atau <strong>＋ Input manual</strong>.</p></div>
      </section>
      <section class="card flow bud-pane" data-pane="rinci">
        <header class="card-head"><h3 id="budRTitle"></h3><span class="hint" id="budSelLbl"></span></header>
        <div class="scroll bud-rinci" id="budRinci"></div>
      </section>
    </main>`;
  $("#app").appendChild(layout);

  const actions = document.createElement("span");
  actions.className = "act-group";
  actions.id = "budActions";
  actions.hidden = true;
  actions.innerHTML = `<button class="btn primary" data-bact="up" data-bedit>⬆ Unggah stok</button>
    <button class="btn light" data-bact="manual" data-bedit>＋ Input manual</button>
    <button class="btn ghost" data-bact="refresh" title="Muat ulang">⟳</button>
    <button class="btn ghost" data-bact="set" data-badmin data-more="Pengaturan" data-ml="⚙ Book value &amp; ambang" title="Book value & ambang waspada">⚙ Book value</button>
    <button class="btn ghost" data-bact="xlsx" data-more="Data" data-ml="⬇ Unduh rekap Excel" title="Unduh rekap Excel">⬇ Excel</button>`;
  $("#actAnchor").before(actions);

  const asOf = document.createElement("span");
  asOf.id = "budAsOf";
  asOf.hidden = true;
  $("#asOf").parentElement.appendChild(asOf);

  const modal = document.createElement("div");
  modal.className = "modal no-print";
  modal.hidden = true;
  modal.innerHTML = `<div class="modal-panel wide"><header class="modal-head"><h2 id="budMTitle"></h2><button type="button" class="close" data-close aria-label="Tutup">✕</button></header>
    <div id="budMBody"></div></div>`;
  document.body.appendChild(modal);
  modal.addEventListener("click", (e) => { if (e.target === modal || e.target.closest("[data-close]")) modal.hidden = true; });
  const openModal = (title, html) => { $("#budMTitle").textContent = title; $("#budMBody").innerHTML = html; modal.hidden = false; };

  // ---------- Data ----------
  async function load() {
    $("#budTable").innerHTML = `<tbody><tr><td class="loading">Memuat data…</td></tr></tbody>`;
    const [c, s] = await Promise.all([
      sb.from("budget_pengaturan").select("*").eq("id", 1).maybeSingle(),
      sb.from("budget_snapshot").select("*").order("tanggal", { ascending: false }),
    ]);
    const bbRes = await sb.from("budget_brand").select("merek,budget,catatan");
    st.bb = new Map((bbRes.data || []).map((x) => [x.merek, { budget: +x.budget, catatan: x.catatan || "" }]));
    const err = c.error || s.error;
    if (err) {
      $("#budTable").innerHTML = `<tbody><tr><td><div class="error">${esc(/relation|does not exist|schema cache/i.test(err.message) ? "Tabel budget belum ada (migrasi 20261214010000_budget_stok.sql belum diterapkan)." : authError(err))}</div></td></tr></tbody>`;
      return;
    }
    st.cfg = c.data || { book_value: 20e9, ambang_waspada: 90 };
    st.rows = (s.data || []).map((r) => ({ ...r, nilai_stok: +r.nilai_stok, komitmen: r.komitmen == null ? null : +r.komitmen, potensi_reval: r.potensi_reval == null ? null : +r.potensi_reval, book_value: +r.book_value }));
    st.loaded = true;
    if (!st.rows.find((r) => r.id === st.sel)) st.sel = st.rows[0]?.id ?? null;
    rvCtx = null;
    asOf.textContent = st.rows.length ? `Data stok terakhir: ${fmtDate(st.rows[0].tanggal)}` : "Belum ada data stok";
    render();
  }

  // ---------- Render ----------
  function render() {
    $$("#budPer [data-per]").forEach((b) => b.classList.toggle("on", b.dataset.per === st.per));
    renderNav();
    actions.querySelectorAll("[data-bedit]").forEach((b) => (b.hidden = !canEdit()));
    actions.querySelector("[data-badmin]").hidden = !isAdmin();
    renderKpis();
    if (st.tab === "ringkasan") { renderChart(); renderSim(); renderNotes(); renderMov(); }
    else if (st.tab === "rekap") renderTable();
    else renderRinci();
    if (!rvLayout.hidden) renderRv();
  }
  const RT = { kategori: "🏷 Nilai stok per kategori", merek: "🏭 Nilai stok per brand (Manufacturer Code)", lokasi: "📍 Nilai stok per lokasi", sku: "📦 Nilai stok per SKU", bb: "🎯 Budget & kalkulator per brand", naik: "📈 SKU dengan kenaikan nilai terbesar" };
  function snapOpts(sel, filter = () => true) {
    return st.rows.filter(filter).map((r) => `<option value="${r.id}" ${r.id === sel ? "selected" : ""}>${esc(fmtDate(r.tanggal))}${r.sumber === "manual" ? " (manual)" : ""}</option>`).join("");
  }
  function renderNav() {
    $$("#budTab [data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === st.tab));
    $$(".bud-pane", layout).forEach((p) => (p.hidden = p.dataset.pane !== (["ringkasan", "rekap"].includes(st.tab) ? st.tab : "rinci")));
    $("#budPer").hidden = !["ringkasan", "rekap"].includes(st.tab);
    $("#budSnapWrap").hidden = ["ringkasan", "rekap"].includes(st.tab) || !st.rows.length;
    $("#budSnap").innerHTML = snapOpts(st.sel);
    st.dim = st.tab;
    $("#budRTitle").textContent = RT[st.tab] || "";
  }
  function $$(s, el = document) { return [...el.querySelectorAll(s)]; }

  function renderKpis() {
    const bv = +st.cfg.book_value, last = st.rows[0];
    const P = periods(), lastP = P[P.length - 1];
    const s = last ? statusOf(last) : null;
    const acc = { aman: "var(--green)", waspada: "var(--orange)", over: "var(--red)" };
    const k = [
      { l: "Book value (batas)", v: rpS(bv), t: rp(bv), a: "var(--brand)" },
      { l: `Nilai stok${last ? ` · ${fmtDateShort(last.tanggal)}` : ""}`, v: last ? rpS(last.nilai_stok) : "–", t: last ? rp(last.nilai_stok) : "", a: "var(--purple)" },
      { l: "Sisa budget belanja", v: s ? rpS(s.sisa) : "–", t: s ? rp(s.sisa) : "", a: s ? acc[s.lv] : "var(--gray)" },
      { l: "Pemakaian budget", v: s ? pct(s.used) : "–", t: s ? `${LV[s.lv].label} · ambang waspada ${pct(+st.cfg.ambang_waspada)}` : "", a: s ? acc[s.lv] : "var(--gray)", meter: s ? Math.min(100, s.used) : 0 },
      { l: `Perubahan ${st.per === "bulan" ? "bulan" : "minggu"} ini`, v: lastP?.chg != null ? `${lastP.chg > 0 ? "+" : lastP.chg < 0 ? "−" : ""}${rpS(Math.abs(lastP.chg)).replace("Rp ", "")}` : "–", t: lastP?.chg != null ? `${lastP.chg > 0 ? "Stok bertambah (belanja > keluar)" : "Stok berkurang"} vs periode sebelumnya` : "Perlu ≥ 2 periode", a: lastP?.chg > 0 ? "var(--orange)" : "var(--green)" },
      { l: "Komitmen PO belum masuk", v: last?.komitmen != null ? rpS(last.komitmen) : "–", t: "PO pembelian yang sudah terbit tapi barang belum masuk gudang", a: "var(--blue)" },
      { l: "Sisa setelah komitmen", v: s && last.komitmen != null ? rpS(s.sisaK) : "–", t: s ? rp(s.sisaK) : "", a: s ? acc[s.lv] : "var(--gray)" },
    ];
    if (last?.potensi_reval != null) k.push(
      { l: "Potensi reval (cut-off)", v: rpS(last.potensi_reval), t: `${rp(last.potensi_reval)} · nilai stok setelah reval ${rp(last.nilai_stok - last.potensi_reval)}`, a: "var(--purple)" },
      { l: "Sisa budget setelah reval", v: rpS(bv - (last.nilai_stok - last.potensi_reval)), t: "Book value − (nilai stok − potensi reval): ruang belanja bila reval cut-off dibukukan", a: "var(--green)" });
    $("#budKpis").innerHTML = k.map((x) => `<div class="kpi" style="--accent:${x.a}" title="${esc(x.t)}"><div class="label">${esc(x.l)}</div><div class="value">${esc(x.v)}</div>
      ${x.meter != null ? `<div class="bud-meter" role="meter" aria-valuenow="${x.meter}" aria-valuemin="0" aria-valuemax="100"><span style="width:${x.meter}%;background:${x.a}"></span><i style="left:${Math.min(100, +st.cfg.ambang_waspada)}%"></i></div>` : ""}</div>`).join("");
  }

  // Grafik garis satu seri (nilai stok) + garis batas book value & ambang waspada; hover = tooltip
  function renderChart() {
    const P = periods(), box = $("#budChart");
    if (!P.length) { box.innerHTML = `<p class="empty">Grafik muncul setelah ada data stok.</p>`; return; }
    const wBox = box.clientWidth || 800, H = 260, padL = 62, padR = 16, padT = 12, padB = 24;
    const bv = +st.cfg.book_value, amb = bv * (+st.cfg.ambang_waspada / 100);
    const maxV = Math.max(bv, ...P.map((p) => p.r.nilai_stok)) * 1.08;
    const x = (i) => padL + (P.length === 1 ? (wBox - padL - padR) / 2 : (i * (wBox - padL - padR)) / (P.length - 1));
    const y = (v) => padT + (1 - v / maxV) * (H - padT - padB);
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxV);
    const line = P.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.r.nilai_stok).toFixed(1)}`).join("");
    const area = `${line}L${x(P.length - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`;
    const step = Math.ceil(P.length / Math.max(1, Math.floor((wBox - padL) / 90)));
    box.innerHTML = `<svg viewBox="0 0 ${wBox} ${H}" width="100%" height="${H}" role="img" aria-label="Tren nilai stok terhadap book value">
      ${ticks.map((t) => `<line x1="${padL}" x2="${wBox - padR}" y1="${y(t)}" y2="${y(t)}" class="bud-grid-l"/><text x="${padL - 6}" y="${y(t) + 3}" class="bud-ax" text-anchor="end">${esc(rpS(t).replace("Rp ", ""))}</text>`).join("")}
      <line x1="${padL}" x2="${wBox - padR}" y1="${y(bv)}" y2="${y(bv)}" class="bud-lim"/><text x="${wBox - padR}" y="${y(bv) - 4}" class="bud-ax bud-lim-t" text-anchor="end">Book value ${esc(rpS(bv))}</text>
      <line x1="${padL}" x2="${wBox - padR}" y1="${y(amb)}" y2="${y(amb)}" class="bud-amb"/><text x="${wBox - padR}" y="${y(amb) + 11}" class="bud-ax bud-amb-t" text-anchor="end">Waspada ${pct(+st.cfg.ambang_waspada)}</text>
      <path d="${area}" class="bud-area"/><path d="${line}" class="bud-line"/>
      ${P.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.r.nilai_stok)}" r="4" class="bud-dot lv-${statusOf(p.r).lv} ${p.r.id === st.sel ? "sel" : ""}"/>`).join("")}
      ${P.map((p, i) => (i % step === 0 || i === P.length - 1 ? `<text x="${x(i)}" y="${H - 6}" class="bud-ax" text-anchor="middle">${esc(st.per === "bulan" ? p.label : fmtDateShort(p.k).replace(/ \d\d$/, ""))}</text>` : "")).join("")}
      ${P.map((p, i) => { const w = P.length === 1 ? 60 : (wBox - padL - padR) / (P.length - 1); return `<rect x="${x(i) - w / 2}" y="${padT}" width="${w}" height="${H - padT - padB}" fill="transparent" data-pi="${i}" data-id="${p.r.id}"/>`; }).join("")}
      <line id="budCross" class="bud-cross" y1="${padT}" y2="${H - padB}" x1="-9" x2="-9"/>
    </svg><div class="bud-tip" id="budTip" hidden></div>`;
    const svg = $("svg", box), tip = $("#budTip");
    svg.addEventListener("mousemove", (e) => {
      const r = e.target.closest("[data-pi]"); if (!r) { tip.hidden = true; return; }
      const p = P[+r.dataset.pi], s = statusOf(p.r);
      $("#budCross").setAttribute("x1", x(+r.dataset.pi)); $("#budCross").setAttribute("x2", x(+r.dataset.pi));
      tip.innerHTML = `<strong>${esc(p.label)}</strong><div>Data ${esc(fmtDate(p.r.tanggal))}</div><div>Stok <b>${esc(rpS(p.r.nilai_stok))}</b> · ${pct(s.used)}</div>
        <div>Sisa budget <b>${esc(rpS(s.sisa))}</b></div>${p.chg != null ? `<div>Perubahan ${esc(delta(p.chg))}</div>` : ""}<div>${lvBadge(s.lv)}</div>`;
      tip.hidden = false;
      const bx = box.getBoundingClientRect();
      const left = Math.min(e.clientX - bx.left + 12, bx.width - 200);
      tip.style.left = `${left}px`; tip.style.top = `${Math.max(0, e.clientY - bx.top - 40)}px`;
    });
    svg.addEventListener("mouseleave", () => { tip.hidden = true; $("#budCross").setAttribute("x1", -9); $("#budCross").setAttribute("x2", -9); });
    svg.addEventListener("click", (e) => { const r = e.target.closest("[data-id]"); if (r) { st.sel = +r.dataset.id; renderChart(); renderKpis(); } });
  }

  function renderTable() {
    const P = periods().reverse();
    $("#budCount").textContent = `(${P.length} ${st.per === "bulan" ? "bulan" : "minggu"})`;
    $("#budEmpty").hidden = !!P.length;
    $("#budTable").innerHTML = P.length ? `<colgroup><col /><col style="width:76px" /><col style="width:80px" /><col style="width:70px" /><col style="width:74px" />${canEdit() ? `<col class="no-print" style="width:62px" />` : ""}</colgroup>
      <thead><tr><th>Periode</th><th class="num">Nilai stok</th><th class="num">Perubahan</th>
      <th class="num">Sisa budget</th><th>Pakai</th>${canEdit() ? `<th class="no-print act-col"></th>` : ""}</tr></thead>
      <tbody>${P.map((p) => { const s = statusOf(p.r); return `<tr data-id="${p.r.id}" class="${p.r.id === st.sel ? "row-sel" : ""}">
        <td><span class="ell">${esc(p.label)}</span><span class="ell sub2">${esc(fmtDateShort(p.r.tanggal))}${p.r.sumber === "manual" ? " · manual" : ""}</span></td>
        <td class="num" title="${esc(rp(p.r.nilai_stok))}">${esc(rpS(p.r.nilai_stok))}</td>
        <td class="num ${p.chg > 0 ? "bud-up" : p.chg < 0 ? "bud-down" : ""}">${esc(delta(p.chg))}</td>
        <td class="num" title="${esc(rp(s.sisa))}">${esc(rpS(s.sisa))}</td><td><span class="badge ${LV[s.lv].badge}" title="${LV[s.lv].label}">${LV[s.lv].ico} ${pct(s.used)}</span></td>
        ${canEdit() ? `<td class="no-print"><div class="acts"><button class="act edit" data-bedit-id="${p.r.id}" title="Ubah komitmen / catatan">${W.ICON?.edit || "✎"}</button>${isAdmin() ? `<button class="act del" data-bdel="${p.r.id}" title="Hapus snapshot">${W.ICON?.del || "🗑"}</button>` : ""}</div></td>` : ""}
      </tr>`; }).join("")}</tbody>` : "";
  }

  // Semua SKU per snapshot (budget_item), di-cache; snapshot lama tanpa budget_item memakai rincian.top
  async function itemsOf(r) {
    if (!r) return null;
    if (st.cache.has(r.id)) return st.cache.get(r.id);
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from("budget_item").select("no,search_desc,deskripsi,kategori,merek,qty,nilai,potensi").eq("snapshot_id", r.id).order("nilai", { ascending: false }).range(from, from + 999);
      if (error || !data) break;
      out.push(...data.map((d) => ({ no: d.no, desc: d.search_desc || d.deskripsi || "", deskripsi: d.deskripsi || "", kategori: d.kategori || "", merek: d.merek || "", qty: +d.qty, nilai: +d.nilai, pot: d.potensi == null ? null : +d.potensi })));
      if (data.length < 1000) break;
    }
    const v = out.length ? { full: true, list: out } : r.rincian?.top ? { full: false, list: r.rincian.top } : null;
    st.cache.set(r.id, v);
    return v;
  }
  const prevOf = (r) => st.rows.find((x) => x.tanggal < r.tanggal && x.sumber === "unggah");
  const uc = (x) => (x && x.qty > 0 ? x.nilai / x.qty : null);

  // Pergerakan nilai stok antara dua data per SKU:
  //  qty naik  → stok masuk (pembelian/barang baru) dinilai HPP baru; qty turun → stok keluar (penjualan/pemakaian) dinilai HPP lama;
  //  sisanya = perubahan HPP pada qty yang tetap ada (reval / average). masuk − keluar + HPP = selisih nilai stok.
  function moves(a, b) {
    const pm = new Map(b.map((t) => [t.no, t])), seen = new Set();
    const m = { masuk: 0, keluar: 0, hpp: 0, qIn: 0, qOut: 0, nIn: 0, nOut: 0, nHpp: 0, pot0: 0, pot1: 0, hasPot: false };
    for (const t of a) {
      const o = pm.get(t.no); seen.add(t.no);
      if (t.pot != null) { m.pot1 += t.pot; m.hasPot = true; }
      if (!o) { m.masuk += t.nilai; m.qIn += t.qty; m.nIn++; continue; }
      const u0 = uc(o) ?? 0, u1 = uc(t) ?? u0, dq = t.qty - o.qty;
      if (dq > 0) { m.masuk += dq * u1; m.qIn += dq; m.nIn++; m.hpp += o.qty * (u1 - u0); }
      else { if (dq < 0) { m.keluar += -dq * u0; m.qOut += -dq; m.nOut++; } m.hpp += t.qty * (u1 - u0); }
      if (Math.abs(u1 - u0) > Math.max(1, u0 * 0.005) && t.qty > 0 && o.qty > 0) m.nHpp++;
    }
    for (const o of b) { if (o.pot != null) m.pot0 += o.pot; if (!seen.has(o.no)) { m.keluar += o.nilai; m.qOut += o.qty; m.nOut++; } }
    return m;
  }
  async function renderMov() {
    const box = $("#budMov"), cur = st.rows.find((r) => r.id === st.sel) || st.rows[0], prev = cur && prevOf(cur);
    const head = `<header class="card-head"><h3>🔄 Pergerakan stok${cur ? ` · data ${esc(fmtDate(cur.tanggal))}` : ""}</h3>${prev ? `<span class="hint">dibanding ${esc(fmtDate(prev.tanggal))}</span>` : ""}</header>`;
    if (!cur) { box.innerHTML = ""; return; }
    if (!prev) {
      box.innerHTML = `${head}<p class="hint bud-mov-note">Ini data pertama. Saat data stok berikutnya diunggah, di sini terlihat otomatis: <b>stok masuk</b> (pembelian / barang baru → sisa budget berkurang), <b>stok keluar</b> (penjualan / pemakaian → nilai stok, book value terpakai &amp; potensi reval ikut turun), dan <b>perubahan HPP / reval</b>.${cur.potensi_reval != null ? ` Potensi reval saat ini ${esc(rp(cur.potensi_reval))}.` : ""}</p>`;
      return;
    }
    box.innerHTML = `${head}<p class="loading">Menghitung…</p>`;
    const [a, b] = await Promise.all([itemsOf(cur), itemsOf(prev)]);
    if ((st.rows.find((r) => r.id === st.sel) || st.rows[0]) !== cur) return;
    if (!a?.full || !b?.full) { box.innerHTML = `${head}<p class="hint bud-mov-note">Rincian per SKU tidak lengkap untuk salah satu data; unggah ulang agar pergerakan bisa dihitung.</p>`; return; }
    const m = moves(a.list, b.list), net = cur.nilai_stok - prev.nilai_stok;
    const row = (ico, l, sub, v, cls) => `<div class="bud-mov-row"><span class="bud-mov-ico">${ico}</span><div><div>${l}</div><div class="sub2">${sub}</div></div><b class="${cls}">${esc(v)}</b></div>`;
    box.innerHTML = `${head}<div class="bud-mov-grid">
      ${row("⬆", "Stok masuk (pembelian / barang baru)", `${nf.format(m.qIn)} unit · ${nf.format(m.nIn)} SKU — memakai budget`, `+${rpS(m.masuk)}`, "bud-up")}
      ${row("⬇", "Stok keluar (penjualan / pemakaian)", `${nf.format(m.qOut)} unit · ${nf.format(m.nOut)} SKU — membebaskan budget`, `−${rpS(m.keluar)}`, "bud-down")}
      ${row("🔁", "Perubahan HPP (reval / average)", `${nf.format(m.nHpp)} SKU — detail di menu Reval HPP`, delta(m.hpp), m.hpp > 0 ? "bud-up" : "bud-down")}
      ${row("＝", "<b>Perubahan nilai stok</b>", `sisa budget ${net > 0 ? "berkurang" : "bertambah"} ${esc(rpS(Math.abs(net)))}`, delta(net), net > 0 ? "bud-up" : "bud-down")}
      ${m.hasPot && cur.potensi_reval != null && prev.potensi_reval != null ? row("🏷", "Potensi reval (cut-off)", `${esc(rpS(prev.potensi_reval))} → ${esc(rpS(cur.potensi_reval))} · turun bila barang lama terjual`, delta(cur.potensi_reval - prev.potensi_reval), "") : ""}
    </div>`;
  }

  // ---------- 🎯 Budget per brand + kalkulator ----------
  // Status per brand: (nilai stok + rencana beli) / budget brand → Aman / Waspada (≥ ambang) / Lewat budget (> 100%)
  function bbRows(r) {
    const stok = new Map((r.rincian?.merek || []).map((m) => [m.k, m]));
    const names = new Set([...stok.keys(), ...st.bb.keys()]);
    const amb = +st.cfg.ambang_waspada;
    return [...names].map((k) => {
      const m = stok.get(k), b = st.bb.get(k), plan = st.plan.get(k) || 0, nilai = m ? +m.nilai : 0;
      const after = nilai + plan, budget = b ? b.budget : null;
      const used = budget ? (after / budget) * 100 : null, usedNow = budget ? (nilai / budget) * 100 : null;
      const lv = budget == null ? "none" : used > 100 ? "over" : used >= amb ? "waspada" : "aman";
      return { k, nilai, qty: m ? +m.qty : 0, n: m ? m.n : 0, budget, plan, after, sisa: budget == null ? null : budget - nilai, sisaAfter: budget == null ? null : budget - after, used, usedNow, lv, catatan: b?.catatan || "" };
    }).sort((a, b) => b.nilai - a.nilai || a.k.localeCompare(b.k));
  }
  const BBLV = { aman: ["b-green", "✅ Aman"], waspada: ["b-orange", "⚠ Waspada"], over: ["b-red", "⛔ Lewat budget"], none: ["b-gray", "Belum diset"] };
  function renderBB(box, r) {
    const all = bbRows(r), ed = canEdit(), q = st.bbQ.trim().toLowerCase();
    const list = all.filter((x) => (!st.bbOnly || x.budget != null) && (!q || x.k.toLowerCase().includes(q)));
    const withB = all.filter((x) => x.budget != null), bv = +st.cfg.book_value;
    const totB = withB.reduce((a, x) => a + x.budget, 0), totPlan = all.reduce((a, x) => a + x.plan, 0);
    const over = withB.filter((x) => x.lv === "over"), was = withB.filter((x) => x.lv === "waspada");
    const overNow = withB.filter((x) => x.usedNow > 100);
    const totalAfter = r.nilai_stok + totPlan;
    const warn = [];
    const sudah = over.filter((x) => x.usedNow > 100), akan = over.filter((x) => x.usedNow <= 100);
    const fmtO = (l) => `${l.slice(0, 6).map((x) => `${esc(x.k)} (${pct(x.used)}, lebih ${esc(rpS(-x.sisaAfter))})`).join(", ")}${l.length > 6 ? "…" : ""}`;
    if (akan.length) warn.push(["b-red", `⛔ Rencana beli membuat ${akan.length} brand melewati budget: ${fmtO(akan)}. Kurangi / tunda PO-nya.`]);
    if (sudah.length) warn.push(["b-red", `⛔ ${sudah.length} brand sudah melewati budget${totPlan ? " (termasuk rencana)" : ""}: ${fmtO(sudah)}. Tahan pembelian brand ini.`]);
    if (was.length) warn.push(["b-orange", `⚠ ${was.length} brand mendekati budget (≥ ${pct(+st.cfg.ambang_waspada)}): ${was.slice(0, 6).map((x) => `${esc(x.k)} ${pct(x.used)}`).join(", ")}${was.length > 6 ? "…" : ""}`]);
    if (totPlan && totalAfter > bv) warn.push(["b-red", `⛔ Total rencana beli ${esc(rpS(totPlan))} membuat nilai stok ${esc(rpS(totalAfter))} melewati book value ${esc(rpS(bv))}.`]);
    if (totB > bv) warn.push(["b-orange", `⚠ Jumlah budget semua brand (${esc(rpS(totB))}) lebih besar dari book value (${esc(rpS(bv))}).`]);
    const kp = [
      { l: `Budget dialokasikan · ${withB.length} brand`, v: rpS(totB), a: "var(--brand)", t: `${pct(bv ? (totB / bv) * 100 : 0)} dari book value ${rp(bv)}` },
      { l: "Belum dialokasikan", v: rpS(bv - totB), a: bv - totB < 0 ? "var(--red)" : "var(--gray)", t: "Book value − total budget brand" },
      { l: "Rencana beli (kalkulator)", v: totPlan ? rpS(totPlan) : "–", a: "var(--blue)", t: totPlan ? `Nilai stok setelah beli ${rp(totalAfter)} · sisa budget total ${rp(bv - totalAfter)}` : "Isi kolom Rencana beli" },
      { l: "Brand lewat / waspada", v: `${over.length} / ${was.length}`, a: over.length ? "var(--red)" : was.length ? "var(--orange)" : "var(--green)", t: `Saat ini (tanpa rencana) lewat budget: ${overNow.length}` },
    ];
    box.innerHTML = `<div class="bb-kpis">${kp.map((x) => `<div class="kpi" style="--accent:${x.a}" title="${esc(x.t)}"><div class="label">${esc(x.l)}</div><div class="value">${esc(x.v)}</div></div>`).join("")}</div>
      ${warn.length ? `<div class="bb-warn">${warn.map(([c, t]) => `<div class="bb-w ${c}">${t}</div>`).join("")}</div>` : ""}
      <div class="bb-tools">
        <input type="search" id="bbQ" placeholder="Cari brand…" value="${esc(st.bbQ)}" autocomplete="off" />
        <label class="bb-chk"><input type="checkbox" id="bbOnly" ${st.bbOnly ? "checked" : ""}/> Hanya brand yang punya budget</label>
        ${totPlan ? `<button class="btn ghost" id="bbClear">✕ Kosongkan rencana</button>` : ""}
        ${ed ? `<span class="bb-add"><input id="bbNewK" placeholder="Brand baru (tanpa stok)" autocomplete="off" /><input id="bbNewV" placeholder="Budget, mis. 1,5 M" inputmode="decimal" autocomplete="off" /><button class="btn light" id="bbNewBtn">＋ Tambah</button></span>` : ""}
      </div>
      <p class="hint">Urut nilai stok terbesar → terkecil (data ${esc(fmtDate(r.tanggal))}). Budget brand ${ed ? "diisi langsung di tabel (tersimpan otomatis; kosongkan untuk menghapus)" : "hanya bisa diubah akun dengan akses Edit"}. Kolom <b>Rencana beli</b> = kalkulator: isi nilai PO yang akan dibuat untuk cek apakah brand tersebut masih masuk budget (tidak disimpan). Format: 350000000 / 350 jt / 1,2 M.</p>
      <div class="table-wrap"><table class="listing bb-table"><colgroup><col style="width:34px" /><col /><col style="width:110px" /><col style="width:130px" /><col style="width:110px" /><col style="width:130px" /><col style="width:120px" /><col style="width:150px" /></colgroup>
      <thead><tr><th class="num">#</th><th>Brand</th><th class="num">Nilai stok</th><th class="num">Budget brand</th><th class="num">Sisa budget</th><th class="num">Rencana beli</th><th class="num">Sisa setelah beli</th><th>Pemakaian</th></tr></thead>
      <tbody>${list.map((x, i) => `<tr class="bb-${x.lv}" data-bb="${esc(x.k)}">
        <td class="num sub2">${i + 1}</td>
        <td><span class="ell"><strong>${esc(x.k)}</strong></span><span class="ell sub2">${nf.format(x.qty)} unit · ${nf.format(x.n)} SKU · ${pct(r.nilai_stok ? (x.nilai / r.nilai_stok) * 100 : 0)} dari stok</span></td>
        <td class="num" title="${esc(rp(x.nilai))}">${esc(rpS(x.nilai))}</td>
        <td class="num">${ed ? `<input class="bb-in" data-bbset="${esc(x.k)}" value="${x.budget == null ? "" : esc(nf.format(x.budget))}" placeholder="– set –" inputmode="decimal" title="${esc(x.budget == null ? "Belum ada budget" : rp(x.budget))}" />` : esc(x.budget == null ? "–" : rpS(x.budget))}</td>
        <td class="num ${x.sisa != null && x.sisa < 0 ? "bud-up" : ""}" title="${esc(x.sisa == null ? "" : rp(x.sisa))}">${esc(x.sisa == null ? "–" : (x.sisa < 0 ? "−" : "") + rpS(Math.abs(x.sisa)))}</td>
        <td class="num"><input class="bb-in" data-bbplan="${esc(x.k)}" value="${x.plan ? esc(nf.format(x.plan)) : ""}" placeholder="0" inputmode="decimal" /></td>
        <td class="num ${x.sisaAfter != null && x.sisaAfter < 0 ? "bud-up" : ""}" title="${esc(x.sisaAfter == null ? "" : rp(x.sisaAfter))}">${esc(x.sisaAfter == null ? (x.plan ? "budget belum diset" : "–") : (x.sisaAfter < 0 ? "−" : "") + rpS(Math.abs(x.sisaAfter)))}</td>
        <td>${x.budget == null ? `<span class="badge b-gray">Belum diset</span>` : `<div class="bb-meter"><span style="width:${Math.min(100, x.used)}%" class="${x.lv}"></span>${x.plan ? `<i style="left:${Math.min(100, x.usedNow)}%"></i>` : ""}</div><span class="badge ${BBLV[x.lv][0]}">${BBLV[x.lv][1]} ${pct(x.used)}</span>`}</td>
      </tr>`).join("") || `<tr><td colspan="8" class="empty">Tidak ada brand.</td></tr>`}</tbody>
      <tfoot><tr><th></th><th>Total (${list.length} brand)</th><th class="num">${esc(rpS(list.reduce((a, x) => a + x.nilai, 0)))}</th><th class="num">${esc(rpS(list.reduce((a, x) => a + (x.budget || 0), 0)))}</th><th></th><th class="num">${esc(rpS(list.reduce((a, x) => a + x.plan, 0)))}</th><th></th><th></th></tr></tfoot></table></div>`;
  }
  async function saveBB(k, txt) {
    k = String(k || "").trim(); if (!k) return;
    const t = String(txt ?? "").trim();
    if (!t) {
      if (!st.bb.has(k)) return;
      const { error } = await sb.from("budget_brand").delete().eq("merek", k);
      if (error) return toast(authError(error));
      st.bb.delete(k); toast(`Budget ${k} dihapus.`);
    } else {
      const v = parseNominal(t);
      if (v == null) { toast("Budget harus berupa angka (mis. 1500000000 / 1,5 M / 750 jt)."); renderRinci(); return; }
      const { error } = await sb.from("budget_brand").upsert({ merek: k, budget: v }, { onConflict: "merek" });
      if (error) return toast(authError(error));
      st.bb.set(k, { ...(st.bb.get(k) || {}), budget: v }); toast(`Budget ${k}: ${rp(v)}.`);
    }
    renderRinci();
  }

  async function renderRinci() {
    const r = st.rows.find((x) => x.id === st.sel), box = $("#budRinci");
    $("#budSelLbl").textContent = r ? `data per ${fmtDate(r.tanggal)}` : "";
    if (!r) { box.innerHTML = `<p class="empty">Pilih periode.</p>`; return; }
    const R = r.rincian || {}, dim = st.dim;
    if (r.sumber === "manual") { box.innerHTML = `<p class="empty">Snapshot input manual: tidak ada rincian per item.${r.catatan ? `<br>Catatan: ${esc(r.catatan)}` : ""}</p>`; return; }
    if (dim === "bb") return renderBB(box, r);
    if (["sku", "naik", "merek"].includes(dim)) {
      box.innerHTML = `<p class="loading">Memuat item…</p>`;
      const prev = prevOf(r);
      const [cur, old] = await Promise.all([itemsOf(r), dim === "sku" ? null : itemsOf(prev)]);
      if (st.sel !== r.id || st.dim !== dim) return; // sudah pindah
      if (!cur) { box.innerHTML = `<p class="empty">Tidak ada rincian item.</p>`; return; }
      const partial = cur.full ? "" : `<p class="hint">Snapshot ini diunggah sebelum fitur SKU: hanya ${cur.list.length} item terbesar. Unggah ulang file-nya untuk data lengkap.</p>`;
      const pm = old ? new Map(old.list.map((t) => [t.no, t])) : new Map();
      if (dim === "merek") return renderBrand(box, cur, old, prev, partial);
      if (dim === "sku") return renderSku(box, cur, pm, partial);
      if (!old) { box.innerHTML = `<p class="empty">Butuh snapshot unggahan sebelumnya untuk membandingkan.</p>`; return; }
      if (dim === "naik") {
        const list = cur.list.map((t) => ({ ...t, d: t.nilai - (pm.get(t.no)?.nilai || 0), baru: !pm.has(t.no) })).filter((t) => t.d > 0).sort((a, b) => b.d - a.d).slice(0, 100);
        box.innerHTML = `<p class="hint">Dibanding ${esc(fmtDate(prev.tanggal))} · kenaikan nilai stok terbesar per SKU (cek apakah pembelian ini sesuai rencana).</p>${partial}` + itemTable(list, true);
        return;
      }
    }
    const g = R[dim] || [];
    if (!g.length) { box.innerHTML = `<p class="empty">File yang diunggah tidak punya kolom ${dim === "lokasi" ? "Location Code" : "kategori"}.</p>`; return; }
    box.innerHTML = bars(g) + (R.lokasi_keluar?.length && dim === "lokasi" ? `<p class="hint">Lokasi tidak dihitung: ${esc(R.lokasi_keluar.join(", "))}</p>` : "");
  }
  function bars(g) {
    const max = Math.max(...g.map((x) => x.nilai), 1), tot = g.reduce((a, x) => a + x.nilai, 0) || 1;
    return `<ul class="bud-bars">${g.slice(0, 40).map((x) => `<li title="${esc(rp(x.nilai))} · ${nf.format(x.qty || 0)} unit · ${nf.format(x.n || 0)} item">
      <span class="bud-bl">${esc(x.k || "(kosong)")}</span><span class="bud-bt"><span style="width:${(x.nilai / max) * 100}%"></span></span>
      <span class="bud-bv">${esc(rpS(x.nilai))} <span class="sub2">${pct((x.nilai / tot) * 100)}</span></span></li>`).join("")}</ul>`;
  }
  const grpBy = (list) => {
    const m = new Map();
    for (const x of list) { const k = x.merek || "(tanpa brand)"; const g = m.get(k) || { k, nilai: 0, qty: 0, n: 0 }; g.nilai += x.nilai; g.qty += x.qty; g.n++; m.set(k, g); }
    return m;
  };
  function renderBrand(box, cur, old, prev, partial) {
    const now = grpBy(cur.list), was = old ? grpBy(old.list) : new Map();
    const tot = [...now.values()].reduce((a, x) => a + x.nilai, 0) || 1;
    const list = [...now.values()].sort((a, b) => b.nilai - a.nilai);
    if (list.length === 1 && list[0].k === "(tanpa brand)") { box.innerHTML = `<p class="empty">Belum ada data brand. Sertakan kolom Manufacturer Code di file, atau unggah item list di GP Calculation.</p>`; return; }
    box.innerHTML = `${partial}<p class="hint">Manufacturer Code · klik brand untuk melihat SKU-nya${prev ? ` · perubahan vs ${esc(fmtDate(prev.tanggal))}` : ""}.</p>
      <table class="listing bud-items bud-brand"><colgroup><col /><col style="width:52px" /><col style="width:80px" /><col style="width:48px" />${prev ? `<col style="width:80px" />` : ""}</colgroup>
      <thead><tr><th>Brand</th><th class="num">SKU</th><th class="num">Nilai</th><th class="num">Porsi</th>${prev ? `<th class="num">Perubahan</th>` : ""}</tr></thead><tbody>
      ${list.map((g) => { const d = prev ? g.nilai - (was.get(g.k)?.nilai || 0) : null; return `<tr data-brand="${esc(g.k)}" title="${esc(rp(g.nilai))} · ${nf.format(g.qty)} unit">
        <td><strong>${esc(g.k)}</strong><span class="bud-bt"><span style="width:${(g.nilai / list[0].nilai) * 100}%"></span></span></td><td class="num">${nf.format(g.n)}</td>
        <td class="num">${esc(rpS(g.nilai))}</td><td class="num">${pct((g.nilai / tot) * 100)}</td>
        ${prev ? `<td class="num ${d > 0 ? "bud-up" : d < 0 ? "bud-down" : ""}">${esc(delta(d))}</td>` : ""}</tr>`; }).join("")}</tbody></table>`;
  }
  function renderSku(box, cur, pm, partial) {
    const brands = [...new Set(cur.list.map((x) => x.merek).filter(Boolean))].sort();
    const q = st.skuQ.trim().toLowerCase();
    const list = cur.list.filter((x) => (!st.brand || (x.merek || "") === st.brand) && (!q || `${x.no} ${x.desc} ${x.deskripsi || ""}`.toLowerCase().includes(q)));
    const tot = list.reduce((a, x) => a + x.nilai, 0);
    const keep = document.activeElement?.id === "budSkuQ";
    box.innerHTML = `<div class="bud-skubar"><label class="search"><span aria-hidden="true">🔍</span><input id="budSkuQ" type="search" placeholder="Cari No. item / search desc…" value="${esc(st.skuQ)}" autocomplete="off" /></label>
      <select id="budSkuBrand"><option value="">Semua brand</option>${brands.map((b) => `<option ${b === st.brand ? "selected" : ""}>${esc(b)}</option>`).join("")}</select></div>
      ${partial}<p class="hint">${nf.format(list.length)} SKU · ${esc(rpS(tot))} · klik SKU untuk riwayat nilai &amp; HPP per snapshot.</p>
      ${itemTable(list.slice(0, 300).map((t) => ({ ...t, baru: pm.size && !pm.has(t.no) })), false, true)}${list.length > 300 ? `<p class="hint">Menampilkan 300 dari ${nf.format(list.length)}; persempit pencarian.</p>` : ""}`;
    if (keep) { const i = $("#budSkuQ"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
  }
  // =====================================================================
  // 🔁 Reval HPP (menu terpisah): SKU yang HPP/unit-nya berubah antar dua data stok
  // =====================================================================
  const rvLayout = document.createElement("div");
  rvLayout.className = "layout single bud-layout";
  rvLayout.id = "rvLayout";
  rvLayout.hidden = true;
  rvLayout.innerHTML = `
    <main class="main bud-main">
      <nav class="card bud-subnav no-print"><div class="tabs" id="rvMode" role="tablist">
        <button class="tab" data-rvmode="pot">🏷 Potensi reval (cut-off)</button><button class="tab" data-rvmode="hpp">🔁 Perubahan HPP antar data</button></div></nav>
      <section class="kpis rv-kpis" id="rvKpis"></section>
      <section class="card rv-sum" id="rvSum" hidden></section>
      <section class="card filters no-print">
        <div class="rv-filter">
          <label class="bud-snap">Data per <select id="rvSnap"></select></label>
          <label class="bud-snap">dibanding <select id="rvCmp"></select></label>
          <select id="rvJenis" title="Jenis perubahan"><option value="">Reval + Average</option><option value="reval">Reval saja (qty tetap)</option><option value="avg">Average saja</option></select>
          <select id="rvBrand" title="Brand"></select>
          <label class="search"><span aria-hidden="true">🔍</span><input id="rvQ" type="search" placeholder="Cari No. item / search desc…" autocomplete="off" /></label>
        </div>
      </section>
      <section class="card flow grow">
        <header class="card-head"><h3 id="rvTitle">🔁 SKU dengan perubahan HPP/unit <span class="count" id="rvCount"></span></h3>
          <span class="hint" id="rvHint"><b>Reval</b> = qty sama tapi HPP berubah (revaluasi) · <b>Average</b> = HPP berubah karena barang masuk/keluar dengan harga lain · klik SKU untuk riwayat</span></header>
        <div class="table-wrap scroll bud-rinci" id="rvBody"></div>
      </section>
    </main>`;
  $("#app").appendChild(rvLayout);
  const rvActions = document.createElement("span");
  rvActions.className = "act-group"; rvActions.id = "rvActions"; rvActions.hidden = true;
  rvActions.innerHTML = `<button class="btn ghost" data-rvact="refresh" title="Muat ulang">⟳</button><button class="btn ghost" data-rvact="xlsx" title="Unduh daftar reval (Excel)">⬇ Excel</button>`;
  $("#actAnchor").before(rvActions);
  const rvAsOf = document.createElement("span");
  rvAsOf.id = "rvAsOf"; rvAsOf.hidden = true;
  $("#asOf").parentElement.appendChild(rvAsOf);

  let rvList = [], rvCtx = null;
  // ---------- Potensi reval per cut-off (dari file Revaluasi Stok) ----------
  let potCtx = null;
  const fmtCell = (h, v) => {
    if (v == null || v === "") return "–";
    if (typeof v !== "number") return esc(String(v));
    if (/\(rp\)/i.test(h)) return `<span title="${esc(rp(v))}">${esc(rpS(v))}</span>`;
    if (/%|porsi/i.test(h)) return pct(v * 100);
    if (/^(baris|qty|total baris|jumlah)/i.test(h.trim())) return nf.format(Math.round(v * 100) / 100);
    if (/\(rp\)|nilai|potensi/i.test(h)) return `<span title="${esc(rp(v))}">${esc(rpS(v))}</span>`;
    return nf.format(Math.round(v * 100) / 100);
  };
  // Ringkasan + catatan dari file (rincian.reval): fakta utama, tabel per tahap/kategori/brand/sumber aging/lokasi, angka temuan
  function renderRvSum(cur) {
    const box = $("#rvSum"), S = cur?.rincian?.reval;
    if (!S) { box.hidden = true; return; }
    box.hidden = false;
    const tbl = (b, open) => `<details class="rv-blk" ${open ? "open" : ""}><summary>${esc(b.title)} <span class="sub2">(${b.rows.length} baris)</span></summary>
      <div class="table-wrap"><table class="listing rv-sumt"><thead><tr>${b.cols.map((c, i) => `<th class="${i ? "num" : ""}">${esc(c)}</th>`).join("")}</tr></thead>
      <tbody>${b.rows.map((r) => `<tr>${r.map((v, i) => `<td class="${i ? "num" : ""}">${i ? fmtCell(b.cols[i], v) : esc(String(v ?? ""))}</td>`).join("")}</tr>`).join("")}</tbody>
      ${b.total ? `<tfoot><tr>${b.total.map((v, i) => `<th class="${i ? "num" : ""}">${i ? fmtCell(b.cols[i], v) : esc(String(v ?? ""))}</th>`).join("")}</tr></tfoot>` : ""}</table></div></details>`;
    box.innerHTML = `<header class="card-head"><h3>📋 Ringkasan revaluasi${S.judul ? ` · ${esc(S.judul)}` : ""}</h3><span class="hint">${esc(S.sub || "")}</span></header>
      <div class="rv-facts">${(S.fakta || []).map(([k, v]) => `<div class="gp-kv"><span>${esc(k)}</span><span>${fmtCell(k, v)}</span></div>`).join("")}</div>
      ${(S.blok || []).map((b, i) => tbl(b, i === 0)).join("")}
      ${S.temuan?.length ? `<details class="rv-blk"><summary>Angka kunci temuan <span class="sub2">(${S.temuan.length})</span></summary><div class="rv-facts">${S.temuan.map(([k, v]) => `<div class="gp-kv"><span>${esc(k)}</span><span>${fmtCell(k, v)}</span></div>`).join("")}</div></details>` : ""}
      ${S.catatan?.length ? `<details class="rv-blk"><summary>Catatan &amp; rekomendasi <span class="sub2">(${S.catatan.length})</span></summary><div class="rv-notes">${S.catatan.map(([h, t]) => (h ? `<h4>${esc(h)}</h4>` : `<p>${esc(t)}</p>`)).join("")}</div></details>` : ""}`;
  }
  async function renderPot() {
    const box = $("#rvBody"), ps = st.rows.filter((r) => r.potensi_reval != null);
    $("#rvTitle").innerHTML = `🏷 SKU berpotensi reval <span class="count" id="rvCount"></span>`;
    $("#rvHint").innerHTML = `Potensi = nilai buku sekarang − nilai setelah tahap reval berikutnya (skema Memo 01/CEO/II/2022) · klik SKU untuk riwayat`;
    $("#rvCmp").closest("label").hidden = true; $("#rvJenis").hidden = true;
    rvAsOf.textContent = ps.length ? `Potensi reval per data ${fmtDate(ps[0].tanggal)}` : "Belum ada data potensi reval";
    if (!ps.length) { $("#rvKpis").innerHTML = ""; $("#rvSum").hidden = true; $("#rvSnap").innerHTML = ""; $("#rvBrand").innerHTML = ""; box.innerHTML = `<p class="empty">Belum ada data potensi reval. Unggah file <b>Revaluasi_Stok_IVP</b> dari menu 💰 Budget Stok.</p>`; return; }
    const cur = ps.find((r) => r.id === st.rv.snap) || ps[0]; st.rv.snap = cur.id;
    $("#rvSnap").innerHTML = snapOpts(cur.id, (r) => r.potensi_reval != null);
    renderRvSum(cur);
    if (potCtx?.id !== cur.id) {
      box.innerHTML = `<p class="loading">Memuat item…</p>`;
      const a = await itemsOf(cur);
      if (st.rv.snap !== cur.id) return;
      potCtx = { id: cur.id, cur, list: (a?.list || []).filter((t) => t.pot > 0.5).map((t) => ({ ...t, after: t.nilai - t.pot, pp: t.nilai ? (t.pot / t.nilai) * 100 : 0 })).sort((x, y) => y.pot - x.pot) };
    }
    const L = potCtx.list, bv = +st.cfg.book_value;
    const brands = [...new Set(L.map((x) => x.merek).filter(Boolean))].sort();
    $("#rvBrand").innerHTML = `<option value="">Semua brand</option>${brands.map((x) => `<option ${x === st.rv.brand ? "selected" : ""}>${esc(x)}</option>`).join("")}`;
    const q = st.rv.q.trim().toLowerCase();
    const list = L.filter((t) => (!st.rv.brand || t.merek === st.rv.brand) && (!q || `${t.no} ${t.desc} ${t.deskripsi || ""}`.toLowerCase().includes(q)));
    const sum = (l, k) => l.reduce((a, x) => a + x[k], 0), P = cur.potensi_reval, after = cur.nilai_stok - P;
    const full = L.filter((t) => t.after <= t.qty + 1);
    const byB = new Map(); for (const t of L) byB.set(t.merek || "(kosong)", (byB.get(t.merek || "(kosong)") || 0) + t.pot);
    const topB = [...byB].sort((a, b) => b[1] - a[1])[0];
    const kp = [
      { l: "Potensi reval (cut-off)", v: rpS(P), a: "var(--purple)", t: rp(P) },
      { l: "Nilai buku sekarang", v: rpS(cur.nilai_stok), a: "var(--brand)", t: rp(cur.nilai_stok) },
      { l: "Nilai setelah reval", v: rpS(after), a: "var(--blue)", t: `${rp(after)} · turun ${pct(cur.nilai_stok ? (P / cur.nilai_stok) * 100 : 0)}` },
      { l: "Sisa budget setelah reval", v: rpS(bv - after), a: "var(--green)", t: `Sekarang ${rp(bv - cur.nilai_stok)}` },
      { l: `SKU berpotensi · ${nf.format(full.length)} jadi Rp 1`, v: nf.format(L.length), a: "var(--orange)", t: "SKU yang nilainya turun di cut-off; sebagian turun ke Rp 1/unit (umur ≥ 36 bln)" },
      { l: `Brand terbesar${topB ? ` · ${topB[0]}` : ""}`, v: topB ? rpS(topB[1]) : "–", a: "var(--red)", t: "Prioritaskan penjualan barang lama brand ini sebelum cut-off" },
    ];
    $("#rvKpis").innerHTML = kp.map((x) => `<div class="kpi" style="--accent:${x.a}" title="${esc(x.t || "")}"><div class="label">${esc(x.l)}</div><div class="value">${esc(x.v)}</div></div>`).join("");
    $("#rvCount").textContent = `(${nf.format(list.length)} SKU · ${rpS(sum(list, "pot"))})`;
    box.innerHTML = `<table class="listing bud-items rv-table"><colgroup><col /><col style="width:110px" /><col style="width:54px" /><col style="width:96px" /><col style="width:96px" /><col style="width:96px" /><col style="width:120px" /></colgroup>
      <thead><tr><th>Item</th><th>Brand</th><th class="num">Qty</th><th class="num">Nilai buku</th><th class="num">Potensi reval</th><th class="num">Setelah reval</th><th>Turun</th></tr></thead><tbody>
      ${list.slice(0, 500).map((t) => `<tr data-sku="${esc(t.no)}"><td><span class="ell"><strong>${esc(t.no)}</strong>${t.after <= t.qty + 1 ? ` <span class="badge b-red">→ Rp 1</span>` : ""}</span><span class="ell sub2">${esc(t.desc || "")}</span></td>
        <td><span class="ell">${esc(t.merek || "–")}</span><span class="ell sub2">${esc(t.kategori || "")}</span></td><td class="num">${nf.format(t.qty)}</td>
        <td class="num" title="${esc(rp(t.nilai))}">${esc(rpS(t.nilai))}</td><td class="num bud-down" title="${esc(rp(t.pot))}">−${esc(rpS(t.pot))}</td>
        <td class="num" title="${esc(rp(t.after))}">${esc(rpS(t.after))}</td>
        <td><div class="bb-meter"><span class="${t.pp >= 99 ? "over" : t.pp >= 50 ? "waspada" : ""}" style="width:${Math.min(100, t.pp)}%"></span></div><span class="sub2">${pct(t.pp)}</span></td></tr>`).join("") || `<tr><td colspan="7" class="empty">Tidak ada SKU yang cocok.</td></tr>`}</tbody>
      <tfoot><tr><th>Total</th><th></th><th class="num">${nf.format(sum(list, "qty"))}</th><th class="num">${esc(rpS(sum(list, "nilai")))}</th><th class="num">−${esc(rpS(sum(list, "pot")))}</th><th class="num">${esc(rpS(sum(list, "after")))}</th><th></th></tr></tfoot></table>
      ${list.length > 500 ? `<p class="hint">Menampilkan 500 dari ${nf.format(list.length)}; gunakan filter / Excel.</p>` : ""}`;
    potCtx.view = list;
  }

  async function renderRv() {
    $$("#rvMode [data-rvmode]").forEach((b) => b.classList.toggle("on", b.dataset.rvmode === st.rv.mode));
    if (st.rv.mode === "pot") return renderPot();
    $("#rvSum").hidden = true;
    $("#rvTitle").innerHTML = `🔁 SKU dengan perubahan HPP/unit <span class="count" id="rvCount"></span>`;
    $("#rvHint").innerHTML = `<b>Reval</b> = qty sama tapi HPP berubah (revaluasi) · <b>Average</b> = HPP berubah karena barang masuk/keluar dengan harga lain · klik SKU untuk riwayat`;
    $("#rvCmp").closest("label").hidden = false; $("#rvJenis").hidden = false;
    const up = st.rows.filter((r) => r.sumber === "unggah");
    const box = $("#rvBody");
    rvAsOf.textContent = up.length ? `${up.length} data stok hasil unggah` : "Belum ada data stok";
    if (up.length < 2) {
      $("#rvKpis").innerHTML = ""; $("#rvSnap").innerHTML = snapOpts(up[0]?.id); $("#rvCmp").innerHTML = "";
      box.innerHTML = `<p class="empty">Butuh minimal 2 data stok hasil unggah (tanggal berbeda) untuk melihat perubahan HPP. Unggah data berikutnya dari menu 💰 Budget Stok. Sementara itu, lihat tab <b>🏷 Potensi reval (cut-off)</b>.</p>`; return;
    }
    let cur = up.find((r) => r.id === st.rv.snap) || up[0];
    let cmp = up.find((r) => r.id === st.rv.cmp && r.tanggal < cur.tanggal) || up.find((r) => r.tanggal < cur.tanggal);
    if (!cmp) { cur = up[0]; cmp = up[1]; }
    st.rv.snap = cur.id; st.rv.cmp = cmp.id;
    $("#rvSnap").innerHTML = snapOpts(cur.id, (r) => r.sumber === "unggah" && r.tanggal > up[up.length - 1].tanggal);
    $("#rvCmp").innerHTML = snapOpts(cmp.id, (r) => r.sumber === "unggah" && r.tanggal < cur.tanggal);
    const key = `${cur.id}-${cmp.id}`;
    if (rvCtx?.key !== key) {
      box.innerHTML = `<p class="loading">Memuat item…</p>`;
      const [a, b] = await Promise.all([itemsOf(cur), itemsOf(cmp)]);
      if (st.rv.snap !== cur.id || st.rv.cmp !== cmp.id) return;
      const pm = new Map((b?.list || []).map((t) => [t.no, t]));
      rvList = [];
      for (const t of a?.list || []) {
        const o = pm.get(t.no), x = uc(o), y = uc(t);
        if (x == null || y == null || Math.abs(y - x) / x < 0.005) continue;
        rvList.push({ ...t, qtyOld: o.qty, ucOld: x, ucNew: y, impact: t.qty * (y - x), murni: Math.abs(t.qty - o.qty) < 1e-6 });
      }
      rvList.sort((p, q) => Math.abs(q.impact) - Math.abs(p.impact));
      rvCtx = { key, cur, cmp, partial: !(a?.full && b?.full) };
    }
    const brands = [...new Set(rvList.map((x) => x.merek).filter(Boolean))].sort();
    $("#rvBrand").innerHTML = `<option value="">Semua brand</option>${brands.map((x) => `<option ${x === st.rv.brand ? "selected" : ""}>${esc(x)}</option>`).join("")}`;
    const q = st.rv.q.trim().toLowerCase();
    const list = rvList.filter((t) => (!st.rv.jenis || (st.rv.jenis === "reval") === t.murni) && (!st.rv.brand || t.merek === st.rv.brand)
      && (!q || `${t.no} ${t.desc} ${t.deskripsi || ""}`.toLowerCase().includes(q)));
    const sum = (l) => l.reduce((a, x) => a + x.impact, 0);
    const M = rvList.filter((x) => x.murni), up2 = rvList.filter((x) => x.impact > 0), dn = rvList.filter((x) => x.impact < 0);
    const kp = [
      { l: "SKU berubah HPP", v: nf.format(rvList.length), a: "var(--brand)" },
      { l: "Dampak total ke nilai stok", v: delta(sum(rvList)), a: sum(rvList) > 0 ? "var(--orange)" : "var(--green)", t: rp(sum(rvList)) },
      { l: `Reval (qty tetap) · ${nf.format(M.length)} SKU`, v: delta(sum(M)), a: "var(--purple)", t: rp(sum(M)) },
      { l: `Average · ${nf.format(rvList.length - M.length)} SKU`, v: delta(sum(rvList) - sum(M)), a: "var(--gray)" },
      { l: `HPP naik · ${nf.format(up2.length)} SKU`, v: delta(sum(up2)), a: "var(--orange)" },
      { l: `HPP turun · ${nf.format(dn.length)} SKU`, v: delta(sum(dn)), a: "var(--green)" },
    ];
    $("#rvKpis").innerHTML = kp.map((x) => `<div class="kpi" style="--accent:${x.a}" title="${esc(x.t || "")}"><div class="label">${esc(x.l)}</div><div class="value">${esc(x.v)}</div></div>`).join("");
    $("#rvCount").textContent = `(${nf.format(list.length)})`;
    box.innerHTML = `${rvCtx.partial ? `<p class="hint">Salah satu data diunggah sebelum fitur SKU (hanya item terbesar). Unggah ulang untuk perbandingan lengkap.</p>` : ""}
      <table class="listing bud-items rv-table"><colgroup><col /><col style="width:110px" /><col style="width:74px" /><col style="width:200px" /><col style="width:96px" /></colgroup>
      <thead><tr><th>Item</th><th>Brand</th><th class="num">Qty lama → baru</th><th class="num">HPP/unit ${esc(fmtDateShort(rvCtx.cmp.tanggal))} → ${esc(fmtDateShort(rvCtx.cur.tanggal))}</th><th class="num">Dampak</th></tr></thead><tbody>
      ${list.slice(0, 500).map((t) => `<tr data-sku="${esc(t.no)}"><td><span class="ell"><strong>${esc(t.no)}</strong> <span class="badge ${t.murni ? "b-purple" : "b-gray"}">${t.murni ? "Reval" : "Average"}</span></span><span class="ell sub2">${esc(t.desc || "")}</span></td>
        <td><span class="ell">${esc(t.merek || "–")}</span></td><td class="num">${nf.format(t.qtyOld)} → ${nf.format(t.qty)}</td>
        <td class="num">${esc(rpS(t.ucOld))} → ${esc(rpS(t.ucNew))} <span class="sub2">${t.ucNew > t.ucOld ? "+" : ""}${pct(((t.ucNew - t.ucOld) / t.ucOld) * 100)}</span></td>
        <td class="num ${t.impact > 0 ? "bud-up" : "bud-down"}">${esc(delta(t.impact))}</td></tr>`).join("") || `<tr><td colspan="5" class="empty">Tidak ada perubahan HPP yang cocok.</td></tr>`}</tbody></table>
      ${list.length > 500 ? `<p class="hint">Menampilkan 500 dari ${nf.format(list.length)}; gunakan filter / Excel.</p>` : ""}`;
    rvList.view = list;
  }
  $("#rvMode").addEventListener("click", (e) => { const b = e.target.closest("[data-rvmode]"); if (b) { st.rv.mode = b.dataset.rvmode; st.rv.brand = ""; st.rv.snap = ""; renderRv(); } });
  $("#rvSnap").addEventListener("change", (e) => { st.rv.snap = +e.target.value; st.rv.cmp = ""; renderRv(); });
  $("#rvCmp").addEventListener("change", (e) => { st.rv.cmp = +e.target.value; renderRv(); });
  $("#rvJenis").addEventListener("change", (e) => { st.rv.jenis = e.target.value; renderRv(); });
  $("#rvBrand").addEventListener("change", (e) => { st.rv.brand = e.target.value; renderRv(); });
  let rq; $("#rvQ").addEventListener("input", (e) => { clearTimeout(rq); rq = setTimeout(() => { st.rv.q = e.target.value; renderRv(); }, 200); });
  $("#rvBody").addEventListener("click", (e) => { const k = e.target.closest("[data-sku]"); if (k) openSkuHist(k.dataset.sku); });
  rvActions.addEventListener("click", (e) => {
    const a = e.target.closest("[data-rvact]")?.dataset.rvact;
    if (a === "refresh") { rvCtx = null; potCtx = null; st.cache.clear(); load(); }
    if (a === "xlsx" && st.rv.mode === "pot" && potCtx) return W.exportXlsx(`potensi-reval-${potCtx.cur.tanggal}.xlsx`, [{
      name: "Potensi reval", title: `Potensi reval per cut-off · data ${fmtDate(potCtx.cur.tanggal)}`, rows: potCtx.view || potCtx.list,
      cols: [["no", "No. Item"], ["desc", "Search desc"], ["merek", "Brand"], ["kategori", "Kategori"], ["qty", "Qty"], ["nilai", "Nilai buku"], ["pot", "Potensi reval"], ["after", "Nilai setelah reval"]],
      get: (x, k) => (["nilai", "pot", "after"].includes(k) ? Math.round(x[k]) : x[k]),
    }]);
    if (a === "xlsx" && st.rv.mode === "hpp" && rvCtx) W.exportXlsx(`reval-hpp-${rvCtx.cmp.tanggal}-vs-${rvCtx.cur.tanggal}.xlsx`, [{
      name: "Reval HPP", title: `Perubahan HPP/unit ${fmtDate(rvCtx.cmp.tanggal)} → ${fmtDate(rvCtx.cur.tanggal)}`, rows: rvList.view || rvList,
      cols: [["no", "No. Item"], ["desc", "Search desc"], ["merek", "Brand"], ["kategori", "Kategori"], ["jenis", "Jenis"], ["qtyOld", "Qty lama"], ["qty", "Qty baru"],
        ["ucOld", "HPP/unit lama"], ["ucNew", "HPP/unit baru"], ["impact", "Dampak nilai"]],
      get: (x, k) => (k === "jenis" ? (x.murni ? "Reval" : "Average") : k === "ucOld" || k === "ucNew" || k === "impact" ? Math.round(x[k]) : x[k]),
    }]);
  });

  async function openSkuHist(no) {
    openModal(`📦 Riwayat ${no}`, `<p class="loading">Memuat…</p>`);
    const { data, error } = await sb.from("budget_item").select("snapshot_id,search_desc,deskripsi,kategori,merek,qty,nilai").eq("no", no);
    if (error) { $("#budMBody").innerHTML = `<div class="error">${esc(authError(error))}</div>`; return; }
    const by = new Map((data || []).map((d) => [d.snapshot_id, d]));
    const hist = [...st.rows].filter((r) => r.sumber === "unggah").sort((a, b) => a.tanggal.localeCompare(b.tanggal)).map((r) => {
      const d = by.get(r.id) || (st.cache.get(r.id)?.full ? null : r.rincian?.top?.find((t) => t.no === no));
      return { r, d: d ? { qty: +d.qty, nilai: +d.nilai } : by.size || st.cache.get(r.id)?.full ? { qty: 0, nilai: 0 } : null };
    }).filter((h) => h.d);
    const info = data?.[0] || {};
    $("#budMBody").innerHTML = `<p><strong>${esc(info.search_desc || "")}</strong> ${esc(info.deskripsi || "")}<br><span class="hint">${esc([info.kategori, info.merek].filter(Boolean).join(" · "))}</span></p>
      <table class="listing bud-items"><thead><tr><th>Tanggal data</th><th class="num">Qty</th><th class="num">Nilai</th><th class="num">HPP/unit</th><th class="num">Perubahan nilai</th></tr></thead><tbody>
      ${hist.reverse().map((h, i, A) => { const p = A[i + 1]?.d; const dv = p ? h.d.nilai - p.nilai : null; const u = uc(h.d), pu = uc(p);
        return `<tr><td>${esc(fmtDate(h.r.tanggal))}</td><td class="num">${nf.format(h.d.qty)}</td><td class="num">${esc(rp(h.d.nilai))}</td>
        <td class="num">${u != null ? esc(rp(u)) : "–"}${u != null && pu != null && Math.abs(u - pu) / pu >= 0.005 ? ` <span class="badge ${h.d.qty === p.qty ? "b-purple" : "b-gray"}">${h.d.qty === p.qty ? "reval" : "avg"}</span>` : ""}</td>
        <td class="num ${dv > 0 ? "bud-up" : dv < 0 ? "bud-down" : ""}">${esc(delta(dv))}</td></tr>`; }).join("") || `<tr><td colspan="5" class="empty">Tidak ada data.</td></tr>`}</tbody></table>
      <footer class="modal-foot"><button type="button" class="btn light" data-close>Tutup</button></footer>`;
  }

  const itemTable = (list, naik, click) => `<table class="listing bud-items"><colgroup><col /><col style="width:22%" /><col style="width:52px" /><col style="width:76px" />${naik ? `<col style="width:72px" />` : ""}</colgroup><thead><tr><th>Item</th><th>Kategori / merek</th><th class="num">Qty</th><th class="num">Nilai</th>${naik ? `<th class="num">Naik</th>` : ""}</tr></thead><tbody>
    ${list.map((t) => `<tr ${click || naik ? `data-sku="${esc(t.no)}"` : ""}><td><span class="ell" title="${esc(t.desc)}"><strong>${esc(t.no)}</strong>${t.baru ? ` <span class="badge b-blue">baru</span>` : ""}</span><span class="ell sub2">${esc(t.desc || "")}</span></td>
      <td><span class="ell sub2">${esc([t.kategori, t.merek].filter(Boolean).join(" · ") || "–")}</span></td><td class="num">${nf.format(t.qty || 0)}</td><td class="num">${esc(rpS(t.nilai))}</td>
      ${naik ? `<td class="num bud-up">${esc(rpS(t.d))}</td>` : ""}</tr>`).join("") || `<tr><td colspan="5" class="empty">Tidak ada.</td></tr>`}</tbody></table>`;

  function renderSim() {
    const last = st.rows[0], out = $("#budSimOut");
    const v = parseNominal($("#budSimIn").value);
    if (!last) { out.innerHTML = `<p class="hint">Butuh data stok dulu.</p>`; return; }
    const s = statusOf(last), base = s.sisaK;
    if (v == null) { out.innerHTML = `<p class="hint">Sisa budget saat ini <strong>${esc(rpS(s.sisa))}</strong>${last.komitmen != null ? `, setelah komitmen PO <strong>${esc(rpS(s.sisaK))}</strong>` : ""}. Masukkan nilai rencana pembelian untuk cek apakah masih masuk budget.</p>`; return; }
    const after = base - v, usedAfter = ((s.bv - after) / s.bv) * 100;
    const lv = after < 0 ? "over" : usedAfter >= +st.cfg.ambang_waspada ? "waspada" : "aman";
    out.innerHTML = `<div class="gp-kv"><span>Sisa saat ini${last.komitmen != null ? " (setelah komitmen)" : ""}</span><span>${esc(rpS(base))}</span></div>
      <div class="gp-kv"><span>Rencana beli</span><span>− ${esc(rpS(v))}</span></div>
      <div class="gp-kv total"><span>Sisa setelah beli</span><span>${esc(rpS(after))}</span></div>
      <div class="gp-kv"><span>Pemakaian</span><span>${pct(usedAfter)}</span></div><div>${lvBadge(lv)}</div>
      ${lv === "over" ? `<p class="auth-msg err">Melebihi book value ${esc(rpS(-after))}. Perlu persetujuan / tunda pembelian lain.</p>` : lv === "waspada" ? `<p class="auth-msg warn">Masuk zona waspada; pastikan stok lama terjual dulu.</p>` : ""}`;
  }

  function renderNotes() {
    const n = [], last = st.rows[0];
    if (!last) { $("#budNotes").innerHTML = `<p class="hint">Unggah item ledger mingguan (mis. tiap Senin) agar tren & sisa budget terbaca.</p>`; return; }
    const s = statusOf(last), umur = Math.floor((toD(isoToday()) - toD(last.tanggal)) / DAY);
    if (s.lv === "over") n.push(["b-red", `Nilai stok melebihi book value ${rpS(-s.sisa)}. Hentikan PO baru di luar pesanan customer.`]);
    else if (s.lv === "waspada") n.push(["b-orange", `Pemakaian ${pct(s.usedK)} (≥ ambang ${pct(+st.cfg.ambang_waspada)}). Prioritaskan PO yang sudah ada pesanan customer.`]);
    else n.push(["b-green", `Masih aman: sisa budget ${rpS(s.sisa)}.`]);
    if (umur > 7) n.push(["b-yellow", `Data stok terakhir ${umur} hari lalu (${fmtDate(last.tanggal)}). Unggah data terbaru.`]);
    if (last.komitmen == null) n.push(["b-gray", "Komitmen PO pembelian (barang belum masuk) belum diisi untuk snapshot terakhir; sisa budget bisa terlihat lebih besar dari sebenarnya."]);
    const P = periods();
    const naik = P.slice(-3).filter((p) => p.chg > 0);
    if (P.length >= 3 && naik.length === 3) n.push(["b-orange", `Nilai stok naik 3 ${st.per === "bulan" ? "bulan" : "minggu"} berturut-turut (+${rpS(naik.reduce((a, p) => a + p.chg, 0))}).`]);
    const avg = P.length > 1 ? P.slice(1).reduce((a, p) => a + Math.max(0, p.chg), 0) / (P.length - 1) : 0;
    if (avg > 0 && s.sisa > 0) n.push(["b-blue", `Rata-rata kenaikan ${rpS(avg)}/${st.per === "bulan" ? "bulan" : "minggu"}: dengan laju ini budget habis ± ${Math.ceil(s.sisa / avg)} ${st.per === "bulan" ? "bulan" : "minggu"} lagi.`]);
    $("#budNotes").innerHTML = `<ul class="bud-notes">${n.map(([b, t]) => `<li><span class="badge ${b}">●</span> ${esc(t)}</li>`).join("")}</ul>`;
  }

  // ---------- Unggah ----------
  const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const num = (v) => window.GPParse ? window.GPParse.num(v) : (+v || 0);
  const COL = {
    no: (c) => ["row labels", "item no.", "item no", "no. item", "no.", "no", "nomor item"].includes(c),
    qty: (c) => /remaining quantity|remaining qty|qty sisa|^sum of remaining quantity$|^inventory$|^stok$|^qty$|quantity on hand/.test(c),
    nilai: (c) => /cost amount remaining|cost amount \(remaining\)|nilai sisa|inventory value|nilai stok|cost amount \(actual\)|^nilai buku total/.test(c),
    // file Revaluasi Stok: kolom "efektif" = setelah dikurangi penjualan sesudah tanggal data
    qtyEf: (c) => /^qty stok efektif/.test(c),
    nilaiEf: (c) => /^nilai buku efektif/.test(c),
    pot: (c) => /^potensi reval total/.test(c),
    potEf: (c) => /^potensi reval efektif/.test(c),
    unit: (c) => c === "unit cost",
    lokasi: (c) => c === "location code" || c === "lokasi" || c === "location" || c === "kode lokasi",
    kategori: (c) => c === "item category code" || c === "item category" || c === "kategori",
    merek: (c) => c === "manufacturer code" || c === "manufacture code" || c === "merek" || c === "brand",
    desc: (c) => c === "description" || c === "deskripsi" || c === "item description",
    sdesc: (c) => c === "search description" || c === "search desc" || c === "search desc." || c === "searc desc",
  };
  function parseWb(X, wb, fileName) {
    let best = null; const items = new Map();
    for (const name of wb.SheetNames) {
      const rows = X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false });
      for (let h = 0; h < Math.min(rows.length, 15); h++) {
        const cells = (rows[h] || []).map(norm), idx = {};
        for (const k of Object.keys(COL)) { const i = cells.findIndex((c) => c && COL[k](c)); if (i >= 0) idx[k] = i; }
        if (idx.no == null) continue;
        // item list (untuk kategori/merek/deskripsi)
        if (idx.desc == null && idx.sdesc != null) idx.desc = idx.sdesc;
        if (idx.desc != null && (idx.kategori != null || idx.merek != null)) {
          for (let r = h + 1; r < rows.length; r++) {
            const no = String(rows[r]?.[idx.no] ?? "").trim(); if (!no) continue;
            items.set(no, { sdesc: idx.sdesc != null ? String(rows[r][idx.sdesc] ?? "").trim() : "", desc: idx.desc != null ? String(rows[r][idx.desc] ?? "").trim() : "", kategori: idx.kategori != null ? String(rows[r][idx.kategori] ?? "").trim() : "", merek: idx.merek != null ? String(rows[r][idx.merek] ?? "").trim() : "" });
          }
        }
        if (idx.qtyEf != null && idx.nilaiEf != null) { idx.qty = idx.qtyEf; idx.nilai = idx.nilaiEf; if (idx.potEf != null) idx.pot = idx.potEf; }
        const valOk = idx.nilai != null || (idx.unit != null && idx.qty != null);
        // prioritas: sheet dengan potensi reval > sheet dengan nilai > qty × unit cost (sheet penjualan tidak menimpa sheet stok)
        const score = idx.qty != null && valOk ? (idx.pot != null ? 3 : idx.nilai != null ? 2 : 1) : 0;
        if (score && (!best || score > best.score)) best = { name, rows, h, idx, score };
        break;
      }
    }
    if (!best) return null;
    const { rows, h, idx } = best, lines = [];
    for (let r = h + 1; r < rows.length; r++) {
      const row = rows[r] || [], no = String(row[idx.no] ?? "").trim();
      if (!no || /^(grand )?total$/i.test(no)) continue;
      const qty = num(row[idx.qty]);
      const nilai = idx.nilai != null ? num(row[idx.nilai]) : qty * num(row[idx.unit]);
      if (!qty && !nilai) continue;
      const g = (k) => (idx[k] != null ? String(row[idx[k]] ?? "").trim() : "");
      lines.push({ no, qty, nilai, pot: idx.pot != null ? num(row[idx.pot]) : 0, lokasi: g("lokasi"), kategori: g("kategori"), merek: g("merek"), desc: g("desc"), sdesc: g("sdesc") });
    }
    const lok = [...new Set(lines.map((l) => l.lokasi).filter(Boolean))].sort();
    // tanggal data dari isi file (mis. "Tanggal data stok" di sheet Ringkasan / Parameter file Revaluasi)
    let tglIsi = null;
    for (const name of wb.SheetNames) {
      if (tglIsi) break;
      const rr = X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false }).slice(0, 12);
      for (const row of rr) {
        const i = (row || []).findIndex((c) => typeof c === "string" && /^tanggal data|^posisi stok/i.test(c.trim()));
        const v = i >= 0 ? row.slice(i + 1).find((c) => c != null && c !== "") : null;
        if (typeof v === "number" && v > 40000 && v < 60000) { tglIsi = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5).toISOString().slice(0, 10); break; }
        if (v instanceof Date) { tglIsi = v.toISOString().slice(0, 10); break; }
      }
    }
    const reval = parseRevalSum(X, wb);
    return { reval, sheet: best.name, lines, items, lokasi: lok, keluar: new Set(), fileName, tanggal: tglIsi || window.GPParse?.guessDate(best.name, fileName) || isoToday(), viaUnit: idx.nilai == null, adaPot: idx.pot != null };
  }
  // Sheet "Ringkasan" (+ "Catatan & Rekomendasi") file Revaluasi Stok → disimpan di rincian.reval
  function parseRevalSum(X, wb) {
    const nm = wb.SheetNames.find((n) => /^ringkasan/i.test(n.trim()));
    if (!nm) return null;
    const rows = X.utils.sheet_to_json(wb.Sheets[nm], { header: 1, raw: true, defval: null, blankrows: false }).map((r) => (r || []).filter((c) => c != null && c !== ""));
    const out = { judul: "", sub: "", fakta: [], blok: [], temuan: [], catatan: [] };
    const val = (v, k = "") => (v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "number" && /tanggal/i.test(k) && v > 40000 && v < 60000 ? new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5).toISOString().slice(0, 10) : v);
    let i = 0;
    if (rows[0]?.length === 1) { out.judul = String(rows[0][0]).replace(/^ringkasan\s*/i, "").trim(); i = 1; }
    if (rows[1]?.length === 1 && /cut-off/i.test(rows[1][0])) { out.sub = String(rows[1][0]).replace(/\s+\|\s+/g, " · "); i = 2; }
    for (; i < rows.length; i++) {
      const r = rows[i];
      if (r.length === 1 && rows[i + 1]?.length > 2 && rows[i + 1].every((c) => typeof c === "string")) {
        const b = { title: String(r[0]), cols: rows[i + 1].map(String), rows: [] };
        for (i += 2; i < rows.length && rows[i].length > 1; i++) {
          const rr = rows[i].map(val);
          if (/^total$/i.test(String(rr[0]).trim())) { b.total = rr; break; }
          if (rr.slice(1).every((v) => !v)) continue;
          b.rows.push(rr);
        }
        out.blok.push(b); continue;
      }
      if (!out.blok.length) for (let k = 0; k + 1 < r.length; k += 2) if (typeof r[k] === "string") out.fakta.push([r[k], val(r[k + 1], r[k])]);
    }
    const cn = wb.SheetNames.find((n) => /^catatan/i.test(n.trim()));
    if (cn) {
      const cr = X.utils.sheet_to_json(wb.Sheets[cn], { header: 1, raw: true, defval: null, blankrows: false }).map((r) => (r || []).filter((c) => c != null && c !== ""));
      let sec = "";
      for (const r of cr.slice(1)) {
        if (r.length === 1 && typeof r[0] === "string" && /^[A-Z]\.\s/.test(r[0])) { sec = r[0]; out.catatan.push([sec, ""]); continue; }
        if (/angka kunci/i.test(sec) && r.length === 2 && typeof r[1] === "number") { out.temuan.push([String(r[0]), r[1]]); continue; }
        const t = r.length >= 2 ? String(r[1]) : String(r[0] ?? "");
        if (t) out.catatan.push(["", t]);
      }
    }
    return out.fakta.length || out.blok.length ? out : null;
  }
  function summarize(U) {
    const L = U.lines.filter((l) => !U.keluar.has(l.lokasi));
    const per = new Map();
    for (const l of L) {
      const it = U.items.get(l.no) || {};
      const a = per.get(l.no) || { no: l.no, qty: 0, nilai: 0, pot: 0, sdesc: l.sdesc || it.sdesc || "", desc: l.desc || it.desc || "", kategori: l.kategori || it.kategori || "", merek: l.merek || it.merek || "" };
      a.qty += l.qty; a.nilai += l.nilai; a.pot += l.pot || 0; per.set(l.no, a);
    }
    const items = [...per.values()].filter((a) => a.qty > 0 || a.nilai > 0);
    const grp = (f, src = items) => {
      const m = new Map();
      for (const x of src) { const k = f(x) || "(kosong)"; const g = m.get(k) || { k, nilai: 0, qty: 0, n: 0 }; g.nilai += x.nilai; g.qty += x.qty; g.n++; m.set(k, g); }
      return [...m.values()].map((g) => ({ ...g, nilai: Math.round(g.nilai), qty: Math.round(g.qty * 100) / 100 })).sort((a, b) => b.nilai - a.nilai);
    };
    const r2 = (v) => Math.round(v);
    return {
      items, nilai: items.reduce((a, x) => a + x.nilai, 0), pot: U.adaPot ? items.reduce((a, x) => a + x.pot, 0) : null, qty: items.reduce((a, x) => a + x.qty, 0), n: items.length,
      rincian: {
        kategori: items.some((x) => x.kategori) ? grp((x) => x.kategori) : [],
        merek: items.some((x) => x.merek) ? grp((x) => x.merek) : [],
        lokasi: U.lokasi.length ? grp((x) => x.lokasi, L.map((l) => ({ ...l }))) : [],
        top: [...items].sort((a, b) => b.nilai - a.nilai).slice(0, TOP_N).map((x) => ({ no: x.no, desc: x.sdesc || x.desc, kategori: x.kategori, merek: x.merek, nilai: r2(x.nilai), qty: Math.round(x.qty * 100) / 100 })),
        lokasi_keluar: [...U.keluar],
        ...(U.reval ? { reval: U.reval } : {}),
      },
    };
  }
  async function enrichFromGp(U) {
    // kategori/merek dari item list GP (bila akun boleh membaca); diam bila tidak boleh
    const need = [...new Set(U.lines.filter((l) => (!l.merek || !l.sdesc) && !U.items.get(l.no)?.merek).map((l) => l.no))];
    for (let i = 0; i < need.length && i < 6000; i += 500) {
      const { data, error } = await sb.from("gp_item").select("no,search_desc,deskripsi,kategori,merek").in("no", need.slice(i, i + 500));
      if (error) return;
      for (const d of data || []) U.items.set(d.no, { ...(U.items.get(d.no) || {}), sdesc: d.search_desc || "", desc: d.deskripsi || "", kategori: d.kategori || "", merek: d.merek || "" });
    }
  }

  const XLSX_SRC = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    return new Promise((res, rej) => { const sc = document.createElement("script"); sc.src = XLSX_SRC; sc.onload = () => res(window.XLSX); sc.onerror = () => rej(new Error("Gagal memuat pembaca Excel.")); document.head.appendChild(sc); });
  }

  function openUp() {
    st.up = null;
    openModal("⬆ Unggah data stok", `<div class="form-grid three">
      <label class="span2">File Excel item ledger / item list<input type="file" id="budFile" accept=".xlsx,.xls,.xlsm" /></label>
      <label>Tanggal data<input type="date" id="budTgl" value="${isoToday()}" /></label>
      <label>Komitmen PO belum masuk (Rp) <span class="hint">opsional</span><input id="budKom" inputmode="numeric" placeholder="mis. 1,2 M" /></label>
      <label class="span2">Catatan<input id="budCat" placeholder="mis. stok per Senin, setelah opname" /></label></div>
      <p class="hint">Kolom yang dikenali: <b>No. Item</b>, <b>Remaining Quantity</b>, <b>Cost Amount Remaining</b> (atau Inventory × Unit Cost); opsional <b>Location Code</b>, kategori, merek. File GP (item list + item ledger) juga bisa. Sertakan <b>Search Description</b> & <b>Manufacturer Code</b> (atau item list di sheet lain) agar bisa dicari per SKU & brand. File tidak disimpan; yang disimpan qty & nilai per SKU.</p>
      <div id="budPrev"></div><p class="auth-msg" id="budUpMsg"></p>
      <footer class="modal-foot"><button type="button" class="btn light" data-close>Batal</button><button type="button" class="btn primary" id="budUpSave" disabled>Simpan snapshot</button></footer>`);
  }
  function renderPrev() {
    const U = st.up, box = $("#budPrev"); if (!U) { box.innerHTML = ""; return; }
    const S = summarize(U), bv = +st.cfg.book_value;
    box.innerHTML = `<div class="gp-up-card"><h3>Sheet "${esc(U.sheet)}"${U.viaUnit ? ` <span class="hint">nilai = qty × Unit Cost</span>` : ""}</h3>
      <div class="gp-kv"><span>Item ber-stok</span><span>${nf.format(S.n)} item · ${nf.format(Math.round(S.qty))} unit</span></div>
      <div class="gp-kv total"><span>Nilai stok</span><span>${esc(rp(S.nilai))}</span></div>
      <div class="gp-kv"><span>Sisa budget (book value ${esc(rpS(bv))})</span><span>${esc(rp(bv - S.nilai))}</span></div>
      ${S.pot != null ? `<div class="gp-kv"><span>Potensi reval (cut-off)</span><span>${esc(rp(S.pot))}</span></div><div class="gp-kv"><span>Sisa budget setelah reval</span><span>${esc(rp(bv - S.nilai + S.pot))}</span></div>` : ""}
      ${U.lokasi.length ? `<p class="hint">Lokasi yang dihitung (hilangkan centang untuk lokasi milik entitas lain / titipan):</p><div class="bud-lok">${U.lokasi.map((l) => `<label class="check"><input type="checkbox" data-lok="${esc(l)}" ${U.keluar.has(l) ? "" : "checked"}/> ${esc(l)}</label>`).join("")}</div>` : ""}
      ${st.rows.some((r) => r.tanggal === $("#budTgl").value) ? `<p class="auth-msg warn">Snapshot tanggal ini sudah ada dan akan ditimpa.</p>` : ""}</div>`;
    $("#budUpSave").disabled = false;
  }

  function openManual(r) {
    openModal(r ? `✎ Snapshot ${fmtDate(r.tanggal)}` : "＋ Input nilai stok manual", `<form id="budManForm" class="form-grid three" novalidate>
      <label>Tanggal data<input type="date" name="tanggal" value="${esc(r?.tanggal || isoToday())}" ${r ? "disabled" : ""} required /></label>
      <label>Nilai stok (Rp)<input name="nilai_stok" inputmode="numeric" value="${r ? esc(nf.format(r.nilai_stok)) : ""}" ${r?.sumber === "unggah" ? "disabled" : ""} required /></label>
      <label>Komitmen PO belum masuk (Rp)<input name="komitmen" inputmode="numeric" value="${r?.komitmen != null ? esc(nf.format(r.komitmen)) : ""}" /></label>
      <label class="span3">Catatan<input name="catatan" value="${esc(r?.catatan || "")}" /></label>
      <p class="auth-msg span3" id="budManMsg"></p>
      <footer class="modal-foot span3"><button type="button" class="btn light" data-close>Batal</button><button type="submit" class="btn primary">Simpan</button></footer></form>`);
    $("#budManForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target, m = (t) => { $("#budManMsg").textContent = t; $("#budManMsg").className = "auth-msg err span3"; };
      const kom = f.komitmen.value.trim() ? parseNominal(f.komitmen.value) : null;
      if (f.komitmen.value.trim() && kom == null) return m("Komitmen harus angka.");
      let q;
      if (r) q = sb.from("budget_snapshot").update({ komitmen: kom, catatan: f.catatan.value.trim() || null, ...(r.sumber === "manual" ? { nilai_stok: parseNominal(f.nilai_stok.value) } : {}) }).eq("id", r.id);
      else {
        const v = parseNominal(f.nilai_stok.value);
        if (v == null) return m("Isi nilai stok.");
        if (!f.tanggal.value) return m("Isi tanggal data.");
        if (st.rows.some((x) => x.tanggal === f.tanggal.value)) return m("Snapshot tanggal ini sudah ada. Ubah dari tabel rekap.");
        q = sb.from("budget_snapshot").insert({ tanggal: f.tanggal.value, nilai_stok: v, komitmen: kom, book_value: +st.cfg.book_value, sumber: "manual", catatan: f.catatan.value.trim() || null, created_nama: W.me()?.nama });
      }
      const { error } = await q;
      if (error) return m(authError(error));
      modal.hidden = true; toast("Snapshot tersimpan."); load();
    });
  }

  function openSet() {
    openModal("⚙ Book value & ambang", `<form id="budSetForm" class="form-grid three" novalidate>
      <label class="span2">Book value / batas nilai stok (Rp)<input name="book_value" inputmode="numeric" value="${esc(nf.format(+st.cfg.book_value))}" /></label>
      <label>Ambang waspada (%)<input name="ambang_waspada" type="number" min="1" max="100" step="1" value="${esc(+st.cfg.ambang_waspada)}" /></label>
      <label class="span3">Catatan (dasar angka, mis. memo direksi)<input name="catatan" value="${esc(st.cfg.catatan || "")}" /></label>
      <p class="hint span3">Terakhir diubah ${esc(fmtDateTime(st.cfg.updated_at))}. Snapshot lama tetap menyimpan book value saat itu.</p>
      <p class="auth-msg span3" id="budSetMsg"></p>
      <footer class="modal-foot span3"><button type="button" class="btn light" data-close>Batal</button><button type="submit" class="btn primary">Simpan</button></footer></form>`);
    $("#budSetForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target, bv = parseNominal(f.book_value.value), am = +f.ambang_waspada.value;
      const m = (t) => { $("#budSetMsg").textContent = t; $("#budSetMsg").className = "auth-msg err span3"; };
      if (!bv) return m("Isi book value.");
      if (!(am >= 1 && am <= 100)) return m("Ambang 1–100%.");
      const { error } = await sb.from("budget_pengaturan").update({ book_value: bv, ambang_waspada: am, catatan: f.catatan.value.trim() || null, updated_at: new Date().toISOString(), updated_by: W.me()?.id }).eq("id", 1);
      if (error) return m(authError(error));
      modal.hidden = true; toast("Book value tersimpan."); load();
    });
  }

  async function saveUp() {
    const U = st.up; if (!U) return;
    const tgl = $("#budTgl").value, m = (t) => { $("#budUpMsg").textContent = t; $("#budUpMsg").className = "auth-msg err"; };
    if (!tgl) return m("Isi tanggal data.");
    const komTxt = $("#budKom").value.trim(), kom = komTxt ? parseNominal(komTxt) : null;
    if (komTxt && kom == null) return m("Komitmen harus angka.");
    const old = st.rows.find((r) => r.tanggal === tgl);
    if (old && !confirm(`Timpa snapshot ${fmtDate(tgl)}?`)) return;
    const S = summarize(U);
    const rec = { tanggal: tgl, nilai_stok: Math.round(S.nilai * 100) / 100, qty_total: Math.round(S.qty * 100) / 100, jml_item: S.n, book_value: +st.cfg.book_value, potensi_reval: S.pot == null ? null : Math.round(S.pot * 100) / 100,
      komitmen: kom ?? old?.komitmen ?? null, sumber: "unggah", nama_file: U.fileName, catatan: $("#budCat").value.trim() || old?.catatan || null, rincian: S.rincian, created_nama: W.me()?.nama };
    $("#budUpSave").disabled = true;
    const res = old ? await sb.from("budget_snapshot").update(rec).eq("id", old.id).select("id").single() : await sb.from("budget_snapshot").insert(rec).select("id").single();
    if (res.error) { $("#budUpSave").disabled = false; return m(authError(res.error)); }
    const sid = res.data?.id ?? old?.id;
    m("Menyimpan rincian per SKU…");
    if (old) await sb.from("budget_item").delete().eq("snapshot_id", sid);
    const rowsI = S.items.map((x) => ({ snapshot_id: sid, no: x.no, search_desc: x.sdesc || null, deskripsi: x.desc || null, kategori: x.kategori || null, merek: x.merek || null,
      qty: Math.round(x.qty * 1e4) / 1e4, nilai: Math.round(x.nilai * 100) / 100, potensi: U.adaPot ? Math.round(x.pot * 100) / 100 : null }));
    for (let i = 0; i < rowsI.length; i += 1000) {
      const { error } = await sb.from("budget_item").insert(rowsI.slice(i, i + 1000));
      if (error) { $("#budUpSave").disabled = false; return m(`Snapshot tersimpan, tapi rincian SKU gagal: ${authError(error)}. Unggah ulang.`); }
    }
    st.cache.delete(sid);
    modal.hidden = true; toast(`Snapshot ${fmtDate(tgl)} tersimpan: ${rpS(S.nilai)}.`); st.sel = null; await load();
  }

  function parseNominal(t) {
    let s = String(t ?? "").trim().toLowerCase().replace(/^(rp\.?|idr)\s*/, "");
    let mult = 1;
    if (/(jt|juta)\s*$/.test(s)) { mult = 1e6; s = s.replace(/\s*(jt|juta)\s*$/, ""); }
    else if (/(m|miliar|milyar)\s*$/.test(s)) { mult = 1e9; s = s.replace(/\s*(m|miliar|milyar)\s*$/, ""); }
    s = s.replace(/\s/g, "");
    if (!s || /[^0-9.,]/.test(s)) return null;
    const d = s.lastIndexOf("."), c = s.lastIndexOf(",");
    if (d >= 0 && c >= 0) s = c > d ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
    else if (c >= 0) s = /,\d{1,2}$/.test(s) && s.indexOf(",") === c ? s.replace(",", ".") : s.replace(/,/g, "");
    else if (d >= 0) s = /\.\d{1,2}$/.test(s) && s.indexOf(".") === d ? s : s.replace(/\./g, "");
    const n = Number(s) * mult;
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
  }

  function exportX() {
    const P = periods().reverse();
    const r = st.rows.find((x) => x.id === st.sel);
    const sheets = [{
      name: `Rekap ${st.per === "bulan" ? "bulanan" : "mingguan"}`, title: `Budget stok · book value ${rp(+st.cfg.book_value)}`,
      rows: P.map((p) => ({ ...p, ...statusOf(p.r) })),
      cols: [["label", "Periode"], ["tgl", "Tanggal data", { type: "date" }], ["nilai", "Nilai stok"], ["chg", "Perubahan"], ["bv", "Book value"], ["sisa", "Sisa budget"],
        ["used", "Pakai %"], ["kom", "Komitmen PO"], ["sisaK", "Sisa setelah komitmen"], ["lvl", "Status"], ["cat", "Catatan"]],
      get: (x, k) => ({ tgl: x.r.tanggal, nilai: x.r.nilai_stok, kom: x.r.komitmen, used: Math.round(x.used * 10) / 10, lvl: LV[x.lv].label, cat: x.r.catatan, sisaK: x.r.komitmen != null ? x.sisaK : null }[k] ?? x[k]),
    }];
    if (r?.rincian?.top) sheets.push({ name: `Top item ${r.tanggal}`, rows: r.rincian.top, cols: [["no", "No. Item"], ["desc", "Deskripsi"], ["kategori", "Kategori"], ["merek", "Merek"], ["qty", "Qty"], ["nilai", "Nilai"]] });
    W.exportXlsx(`budget-stok-${isoToday()}.xlsx`, sheets);
  }

  // ---------- Events ----------
  actions.addEventListener("click", (e) => {
    const a = e.target.closest("[data-bact]")?.dataset.bact; if (!a) return;
    if (a === "refresh") load(); else if (a === "up") openUp(); else if (a === "manual") openManual(null); else if (a === "set") openSet(); else if (a === "xlsx") exportX();
  });
  $("#budPer").addEventListener("click", (e) => { const b = e.target.closest("[data-per]"); if (b) { st.per = b.dataset.per; render(); } });
  $("#budTab").addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) { st.tab = b.dataset.tab; render(); } });
  $("#budSnap").addEventListener("change", (e) => { st.sel = +e.target.value; render(); });
  $("#budTable").addEventListener("click", async (e) => {
    const ed = e.target.closest("[data-bedit-id]"), del = e.target.closest("[data-bdel]");
    if (ed) return openManual(st.rows.find((r) => r.id === +ed.dataset.beditId));
    if (del) {
      const r = st.rows.find((x) => x.id === +del.dataset.bdel);
      if (!r || !confirm(`Hapus snapshot ${fmtDate(r.tanggal)} (${rpS(r.nilai_stok)})?`)) return;
      const { error } = await sb.from("budget_snapshot").delete().eq("id", r.id);
      if (error) return toast(authError(error), "err");
      toast("Snapshot dihapus."); return load();
    }
    const tr = e.target.closest("tr[data-id]"); if (tr) { st.sel = +tr.dataset.id; renderTable(); toast(`Data ${fmtDate(st.rows.find((x) => x.id === st.sel).tanggal)} dipilih. Buka Kategori / Brand / SKU untuk rinciannya.`); }
  });
  $("#budSimIn").addEventListener("input", renderSim);
  $("#budRinci").addEventListener("click", (e) => {
    const b = e.target.closest("[data-brand]");
    if (b) { st.brand = b.dataset.brand === "(tanpa brand)" ? "" : b.dataset.brand; st.skuQ = ""; st.tab = "sku"; render(); return; }
    const k = e.target.closest("[data-sku]"); if (k) openSkuHist(k.dataset.sku);
  });
  let sq;
  $("#budRinci").addEventListener("input", (e) => { if (e.target.id === "budSkuQ") { clearTimeout(sq); sq = setTimeout(() => { st.skuQ = e.target.value; renderRinci(); }, 200); } });
  $("#budRinci").addEventListener("change", (e) => {
    const t = e.target;
    if (t.id === "budSkuBrand") { st.brand = t.value; renderRinci(); }
    else if (t.id === "bbOnly") { st.bbOnly = t.checked; renderRinci(); }
    else if (t.dataset.bbset != null) saveBB(t.dataset.bbset, t.value);
    else if (t.dataset.bbplan != null) {
      const v = t.value.trim() ? parseNominal(t.value) : 0;
      if (v == null) { toast("Rencana beli harus angka."); t.value = ""; return; }
      if (v) st.plan.set(t.dataset.bbplan, v); else st.plan.delete(t.dataset.bbplan);
      renderRinci();
    }
  });
  $("#budRinci").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.classList.contains("bb-in")) e.target.blur(); });
  let bq; $("#budRinci").addEventListener("input", (e) => { if (e.target.id === "bbQ") { clearTimeout(bq); bq = setTimeout(() => { st.bbQ = e.target.value; renderRinci().then(() => { const i = $("#bbQ"); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }); }, 250); } });
  $("#budRinci").addEventListener("click", (e) => {
    if (e.target.id === "bbClear") { st.plan.clear(); renderRinci(); }
    else if (e.target.id === "bbNewBtn") { const k = $("#bbNewK").value.trim().toUpperCase(), v = $("#bbNewV").value; if (!k || !v.trim()) return toast("Isi nama brand dan budget."); saveBB(k, v); }
  });
  $("#budMBody").addEventListener("change", async (e) => {
    if (e.target.id === "budFile") {
      const file = e.target.files[0]; if (!file) return;
      const msgEl = $("#budUpMsg"); msgEl.textContent = "Membaca file…"; msgEl.className = "auth-msg ok";
      try {
        const X = await loadXlsx();
        const U = parseWb(X, X.read(await file.arrayBuffer(), { type: "array" }), file.name);
        if (!U) { msgEl.textContent = "Kolom tidak dikenali. Butuh No. Item + Remaining Quantity + Cost Amount Remaining (atau Inventory + Unit Cost)."; msgEl.className = "auth-msg err"; return; }
        await enrichFromGp(U);
        st.up = U; $("#budTgl").value = U.tanggal || $("#budTgl").value; msgEl.textContent = ""; renderPrev();
      } catch (err) { msgEl.textContent = `Gagal membaca file: ${err.message || err}`; msgEl.className = "auth-msg err"; }
      return;
    }
    if (e.target.dataset.lok != null && st.up) { e.target.checked ? st.up.keluar.delete(e.target.dataset.lok) : st.up.keluar.add(e.target.dataset.lok); renderPrev(); }
    if (e.target.id === "budTgl" && st.up) renderPrev();
  });
  $("#budMBody").addEventListener("click", (e) => { if (e.target.id === "budUpSave") saveUp(); });
  let rt; window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { if (!layout.hidden && st.loaded && st.tab === "ringkasan") renderChart(); }, 200); });
  document.addEventListener("wm:logout", () => { st.loaded = false; st.rows = []; });

  W.registerModule("reval", {
    title: "Reval HPP", layout: rvLayout, actions: rvActions, asOf: rvAsOf,
    show: () => { if (!st.loaded) load(); else renderRv(); },
  });
  W.registerModule("budget", {
    title: "Budget Stok (Audit Purchasing)", layout, actions, asOf,
    show: () => { if (!st.loaded) load(); else render(); },
  });
})();
