// 📋 Outstanding Unit — barang yang sudah ada PO customer (SO di ERP / GP aktif) tapi stok gudang tidak cukup.
// Data stok dari Item List mingguan (Drive, Senin pagi): Inventory, Qty. on Sales Order, Qty. on Purch. Order, Qty. On PO Indent.
// Hanya baca, tanpa harga. Sumber: RPC outstanding_unit().
(() => {
  const W = window.WM;
  if (!W || !W.registerModule) return;
  const { sb, esc, authError } = W;
  const $ = (s, r = document) => r.querySelector(s);

  const st = { loaded: false, info: null, items: [], q: "", status: "", merek: "", open: new Set(), kpi: "" };
  const nf = (n) => Number(n || 0).toLocaleString("id-ID", { maximumFractionDigits: 2 });
  const tgl = (d) => (d ? new Date(d).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" }) : "-");

  // ---------- Layout ----------
  const layout = document.createElement("div");
  layout.className = "layout single ou-layout";
  layout.id = "ouLayout";
  layout.hidden = true;
  layout.innerHTML = `
    <main class="main">
      <section class="kpis" id="ouKpis"></section>
      <div class="ou-info" id="ouInfo"></div>
      <section class="card filters no-print">
        <div class="filter-row ou-filter">
          <label class="search"><span aria-hidden="true">🔍</span>
            <input id="ouQ" type="search" placeholder="Cari item, deskripsi, customer, No PO, No GP…" autocomplete="off" /></label>
          <select id="ouStatus" aria-label="Status">
            <option value="">Semua status</option>
            <option value="nopo">Belum ada PO beli</option>
            <option value="kurangpo">PO beli kurang</option>
            <option value="tunggu">Menunggu barang PO</option>
          </select>
          <select id="ouMerek" aria-label="Merek"><option value="">Semua merek</option></select>
          <button type="button" class="btn light" id="ouReset">Reset</button>
        </div>
      </section>
      <section class="card flow grow">
        <header class="card-head">
          <h3>Outstanding unit <span class="count" id="ouCount"></span></h3>
          <span class="hint">Kebutuhan = terbesar antara Qty SO (ERP) dan qty GP aktif yang belum terkirim. Klik baris untuk lihat GP / customer.</span>
        </header>
        <div class="table-wrap scroll">
          <table class="listing ou-table" id="ouTable">
            <thead><tr>
              <th>Item</th><th>Merek</th><th class="num">Stok</th><th class="num">Qty SO</th><th class="num">Qty GP</th>
              <th class="num">Kurang</th><th class="num">PO beli</th><th>Status PO</th><th>Customer / GP</th>
            </tr></thead>
            <tbody></tbody>
          </table>
          <p class="empty" id="ouEmpty" hidden>Tidak ada outstanding unit. Semua PO customer tertutup stok. 🎉</p>
        </div>
      </section>
    </main>`;
  $("#app").appendChild(layout);

  const actions = document.createElement("span");
  actions.className = "act-group";
  actions.id = "ouActions";
  actions.hidden = true;
  actions.innerHTML = `<button class="btn ghost" data-ouact="refresh" title="Muat ulang">⟳ Muat ulang</button>
    <button class="btn ghost" data-ouact="csv" data-more="Data" title="Unduh daftar (CSV)">⬇ CSV</button>`;
  $("#actAnchor").before(actions);

  const asOf = document.createElement("span");
  asOf.id = "ouAsOf";
  asOf.hidden = true;
  $("#asOf").parentElement.appendChild(asOf);

  // ---------- Hitungan ----------
  function calc(it) {
    const butuh = Math.max(+it.qty_so || 0, +it.qty_gp || 0);
    const stok = +it.inventory || 0;
    const kurang = Math.max(0, butuh - stok);
    const masuk = (+it.qty_po || 0) + (+it.qty_indent || 0);
    const status = masuk <= 0 ? "nopo" : masuk < kurang ? "kurangpo" : "tunggu";
    return { ...it, butuh, kurang, masuk, status, sisa: Math.max(0, kurang - masuk) };
  }
  const STATUS = {
    nopo: ["Belum ada PO beli", "b-red"],
    kurangpo: ["PO beli kurang", "b-orange"],
    tunggu: ["Menunggu barang PO", "b-blue"],
  };

  async function load() {
    $("#ouTable tbody").innerHTML = `<tr><td colspan="9" class="loading">Memuat…</td></tr>`;
    const { data, error } = await sb.rpc("outstanding_unit");
    if (error) {
      $("#ouTable tbody").innerHTML = `<tr><td colspan="9"><div class="error">${esc(authError(error))}</div></td></tr>`;
      return;
    }
    st.info = data?.info || null;
    st.items = (data?.items || []).map(calc);
    st.loaded = true;
    const mereks = [...new Set(st.items.map((x) => x.merek).filter(Boolean))].sort();
    $("#ouMerek").innerHTML = `<option value="">Semua merek</option>` + mereks.map((m) => `<option ${m === st.merek ? "selected" : ""}>${esc(m)}</option>`).join("");
    W.navBadge?.("outstanding", st.items.filter((x) => x.status === "nopo").length, "Outstanding unit belum ada PO beli");
    render();
  }

  function filtered() {
    const q = st.q.trim().toLowerCase();
    return st.items.filter((x) => {
      if (st.status && x.status !== st.status) return false;
      if (st.kpi === "stok0" && +x.inventory > 0) return false;
      if (st.kpi === "nopo" && x.status === "tunggu") return false;
      if (st.merek && x.merek !== st.merek) return false;
      if (!q) return true;
      const hay = [x.no, x.search_desc, x.deskripsi, x.merek, ...x.gp.flatMap((g) => [g.no_gp, g.customer, g.project, g.no_po, g.sales])].join(" ").toLowerCase();
      return hay.includes(q);
    });
  }

  function render() {
    const all = st.items;
    const k = {
      item: all.length,
      unit: all.reduce((s, x) => s + x.kurang, 0),
      nopo: all.filter((x) => x.status !== "tunggu").length,
      stok0: all.filter((x) => +x.inventory <= 0).length,
      tunggu: all.filter((x) => x.status === "tunggu").length,
    };
    const kp = [
      ["", "Item kurang stok", k.item, "var(--orange)"],
      ["unit", "Total unit kurang", nf(k.unit), "var(--red)"],
      ["nopo", "Belum / kurang PO beli", k.nopo, "var(--red)"],
      ["stok0", "Stok gudang 0", k.stok0, "var(--purple)"],
      ["tunggu", "Menunggu barang PO", k.tunggu, "var(--blue)"],
    ];
    const act = st.kpi || st.status;
    $("#ouKpis").innerHTML = kp.map(([key, label, v, accent]) => `
      <button class="kpi ${act === key && key ? "active" : ""}" data-oukpi="${key}" style="--accent:${accent}" title="${esc(label)}">
        <div class="label">${esc(label)}</div><div class="value">${v}</div></button>`).join("");

    const inf = st.info;
    $("#ouInfo").innerHTML = inf
      ? `📄 Stok per <strong>${tgl(inf.tanggal)}</strong> dari <span class="mono-sm">${esc(inf.nama_file || "-")}</span> · diperbarui otomatis tiap item list Senin masuk.`
      : `⚠ Data stok belum ada. Unggah Item List (GP Calc → Data → Unggah item list) atau tunggu update otomatis Senin.`;
    asOf.textContent = inf ? `Stok per ${tgl(inf.tanggal)}` : "";

    const list = filtered();
    $("#ouCount").textContent = list.length !== all.length ? `${list.length} dari ${all.length}` : `${all.length}`;
    $("#ouEmpty").hidden = !!list.length || !st.loaded;
    $("#ouTable tbody").innerHTML = list.map((x) => {
      const [sl, sc] = STATUS[x.status];
      const open = st.open.has(x.no);
      const cust = [...new Set(x.gp.map((g) => g.customer).filter(Boolean))];
      const gpTxt = x.gp.length
        ? `${esc(cust.slice(0, 2).join(", "))}${cust.length > 2 ? ` +${cust.length - 2}` : ""} <span class="muted">· ${x.gp.length} GP</span>`
        : `<span class="muted">Hanya di SO ERP</span>`;
      const flags = [
        +x.qty_gp > +x.qty_so ? `<span class="badge b-yellow" title="Qty GP lebih besar dari Qty SO di ERP">GP belum masuk SO</span>` : "",
        x.sisa > 0 && x.status === "kurangpo" ? `<span class="muted">kurang ${nf(x.sisa)} lagi</span>` : "",
      ].filter(Boolean).join(" ");
      const det = open ? `<tr class="ou-det"><td colspan="9">${detail(x)}</td></tr>` : "";
      return `<tr data-ou="${esc(x.no)}" class="${open ? "on" : ""}">
        <td><strong>${esc(x.search_desc || x.no)}</strong><div class="muted sm">${/^BARU:/.test(x.no) ? `<span class="badge b-orange">🆕 belum di Navision</span>` : esc(x.no)}${x.deskripsi ? ` · ${esc(x.deskripsi)}` : ""}</div></td>
        <td>${esc(x.merek || "-")}</td>
        <td class="num">${nf(x.inventory)}</td>
        <td class="num">${nf(x.qty_so)}</td>
        <td class="num">${x.qty_gp ? nf(x.qty_gp) : "-"}</td>
        <td class="num"><strong class="ou-kurang">${nf(x.kurang)}</strong></td>
        <td class="num">${x.masuk ? nf(x.masuk) : "-"}${+x.qty_indent ? `<div class="muted sm">indent ${nf(x.qty_indent)}</div>` : ""}</td>
        <td><span class="badge ${sc}">${sl}</span>${flags ? `<div class="sm">${flags}</div>` : ""}</td>
        <td>${gpTxt}</td>
      </tr>${det}`;
    }).join("");
  }

  function detail(x) {
    const head = `<div class="ou-sum">Butuh <strong>${nf(x.butuh)}</strong> · stok <strong>${nf(x.inventory)}</strong> · kurang <strong>${nf(x.kurang)}</strong> · PO beli ${nf(x.qty_po)}${+x.qty_indent ? ` + indent ${nf(x.qty_indent)}` : ""}</div>`;
    if (!x.gp.length) return head + `<p class="muted">Belum ada GP aktif untuk item ini di WM Admin — kebutuhan berasal dari Qty on Sales Order di ERP.</p>`;
    return head + `<div class="ou-gp">${x.gp.map((g) => `<div class="ou-gp-row">
      <span class="mono-sm">${esc(g.no_gp)}${g.revisi ? `-R${g.revisi}` : ""}</span>
      <span><strong>${esc(g.customer || "-")}</strong>${g.project ? ` · ${esc(g.project)}` : ""}</span>
      <span>PO ${esc(g.no_po || "-")}</span>
      <span class="muted">${esc(g.sales || "-")} · ${tgl(g.tgl)}</span>
      <span class="ou-gp-qty">Qty <strong>${nf(g.qty)}</strong></span></div>`).join("")}</div>`;
  }

  function exportCsv() {
    const rows = [["No Item", "Search Desc", "Deskripsi", "Merek", "Stok", "Qty SO", "Qty GP", "Kurang", "PO beli", "Indent", "Status", "GP", "Customer", "No PO"]];
    for (const x of filtered()) rows.push([x.no, x.search_desc, x.deskripsi, x.merek, x.inventory, x.qty_so, x.qty_gp, x.kurang, x.qty_po, x.qty_indent, STATUS[x.status][0],
      x.gp.map((g) => g.no_gp).join("; "), [...new Set(x.gp.map((g) => g.customer))].join("; "), [...new Set(x.gp.map((g) => g.no_po).filter(Boolean))].join("; ")]);
    const csv = rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
    a.download = `outstanding-unit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- Event ----------
  let qt;
  $("#ouQ").addEventListener("input", (e) => { clearTimeout(qt); qt = setTimeout(() => { st.q = e.target.value; render(); }, 150); });
  $("#ouStatus").addEventListener("change", (e) => { st.status = e.target.value; st.kpi = ""; render(); });
  $("#ouMerek").addEventListener("change", (e) => { st.merek = e.target.value; render(); });
  $("#ouReset").addEventListener("click", () => { st.q = st.status = st.merek = st.kpi = ""; $("#ouQ").value = ""; $("#ouStatus").value = ""; $("#ouMerek").value = ""; render(); });
  $("#ouKpis").addEventListener("click", (e) => {
    const b = e.target.closest("[data-oukpi]"); if (!b) return;
    const k = b.dataset.oukpi;
    st.kpi = ""; st.status = "";
    if (k === "tunggu") st.status = "tunggu";
    else if (k === "nopo" || k === "stok0") st.kpi = k;
    $("#ouStatus").value = st.status;
    render();
  });
  $("#ouTable tbody").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-ou]"); if (!tr) return;
    const no = tr.dataset.ou;
    st.open.has(no) ? st.open.delete(no) : st.open.add(no);
    render();
  });
  actions.addEventListener("click", (e) => {
    const a = e.target.closest("[data-ouact]")?.dataset.ouact;
    if (a === "refresh") load(); else if (a === "csv") exportCsv();
  });
  document.addEventListener("wm:logout", () => { st.loaded = false; st.items = []; st.info = null; st.open.clear(); });
  // badge sidebar sejak login, tanpa harus buka menunya
  document.addEventListener("wm:login", () => { if (W.aksesOf?.("outstanding")) setTimeout(() => { if (!st.loaded) load(); }, 1500); });

  W.registerModule("outstanding", {
    title: "Outstanding Unit", layout, actions, asOf,
    show: () => { if (!st.loaded) load(); else render(); },
  });
})();
