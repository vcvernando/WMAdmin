// Panel admin: 👥 Kelola Akun & Akses (khusus admin = super admin).
// - Approve / tolak akun baru, jadikan admin / user
// - Panel "Atur akses akun": per akun, modul satu per satu (— / Lihat / Edit) + fitur di dalam modul (tampil / sembunyi)
//   (profiles.akses, RPC admin_set_akses; fitur tersembunyi = akses.sembunyi)
// - GP Calculation: kategori HS · ADV / MRP / Tim Admin + kode sales (gp_peran + gp_lihat_hpp, RPC gp_set_user)
(() => {
  const W = window.WM;
  const { sb, toast, esc, authError, fmtDateTime } = W;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const MODS = [
    { key: "selling", label: "Selling PO", ico: "📦" },
    { key: "retur", label: "COS Retur", ico: "↩" },
    { key: "pay", label: "PO Pembelian & Bayar", ico: "🧾" },
  ];
  const LEVELS = [["", "—", "Tidak tampil: menu & data tidak bisa dibuka"], ["lihat", "Lihat", "Hanya membaca data"], ["edit", "Edit", "Membaca, menambah & mengubah data"]];
  const LV_TXT = { "": "—", lihat: "Lihat", edit: "Edit" };
  const GP_OPS = [
    ["", "— Tidak tampil"],
    ["hs", "Pembuat + lihat HPP (HS · ADV)"],
    ["mrp", "Pembuat tanpa HPP (MRP)"],
    ["tim_admin", "Tim Admin (semua GP)"],
  ];
  const GP_SHORT = { "": "—", hs: "HS · ADV", mrp: "MRP", tim_admin: "Tim Admin" };
  const PRESETS = {
    semua_edit: { label: "Semua modul: Edit", akses: { selling: "edit", retur: "edit", pay: "edit" } },
    semua_lihat: { label: "Semua modul: Lihat", akses: { selling: "lihat", retur: "lihat", pay: "lihat" } },
    sales: { label: "Sales: Selling PO lihat", akses: { selling: "lihat" } },
    admin_ops: { label: "Admin operasional: Selling & Retur edit", akses: { selling: "edit", retur: "edit" } },
    purchasing: { label: "Purchasing: PO Pembelian edit", akses: { pay: "edit", selling: "lihat" } },
    kosong: { label: "Kosongkan semua", akses: {} },
  };
  // Matriks hak akses GP Calculation (ditegakkan di gp.js + RLS gp_*)
  const GP_MATRIX = [
    ["Buat GP & ajukan ke Tim Admin", "y", "y", "y"],
    ["Ubah GP sendiri selama Draft", "y", "y", "y"],
    ["Lihat HPP estimate & laba kotor", "y", "n", "y"],
    ["Isi HPP manual (barang tanpa stok)", "GP sendiri", "n", "y"],
    ["Ubah GP setelah diajukan / revisi", "n", "n", "y"],
    ["Cetak PDF untuk tanda tangan", "n", "n", "y"],
    ["Catat TTD & serah ke Finance", "n", "n", "y"],
    ["Daftar & dashboard GP", "kode sendiri", "kode sendiri, tanpa %GP", "semua"],
    ["Kalkulator ongkir", "y", "y", "y"],
    ["Unggah data stok/HPP & tarif ongkir", "n", "n", "y"],
  ];
  const FITUR = W.FITUR || [];
  const fiturOf = (mod) => FITUR.filter((f) => f.mod === mod);

  const st = { rows: [], draft: new Map(), tab: "", q: "", loaded: false, hasAkses: true, hasFitur: true, busy: new Set(), sel: null };

  // ---------- Layout ----------
  const layout = document.createElement("div");
  layout.className = "layout adm-layout";
  layout.id = "admLayout";
  layout.hidden = true;
  layout.innerHTML = `
    <main class="main">
      <section class="kpis adm-kpis" id="admKpis"></section>
      <div class="adm-warn" id="admWarn" hidden></div>
      <section class="card filters no-print">
        <div class="adm-filter">
          <label class="search"><span aria-hidden="true">🔍</span>
            <input id="admQ" type="search" placeholder="Cari nama, email, username, telepon, kode GP…" autocomplete="off" /></label>
          <div class="tabs" id="admTabs" role="tablist"></div>
        </div>
      </section>
      <section class="card flow grow">
        <header class="card-head">
          <h3>Daftar akun <span class="count" id="admCount"></span></h3>
          <span class="hint">Klik akun untuk mengatur modul &amp; fitur satu per satu di panel kanan.</span>
        </header>
        <div class="tab-pane">
          <div class="table-wrap scroll">
            <table class="adm-table" id="admTable"></table>
            <p class="empty" id="admEmpty" hidden>Tidak ada akun yang cocok.</p>
          </div>
        </div>
      </section>
    </main>
    <aside class="card reminder adm-panel no-print" id="admPanel"></aside>`;
  $("#app").appendChild(layout);
  const panel = $("#admPanel", layout);

  const actions = document.createElement("span");
  actions.className = "act-group";
  actions.id = "admActions";
  actions.hidden = true;
  actions.innerHTML = `<button class="btn ghost" data-aact="refresh" title="Muat ulang daftar akun">⟳ Muat ulang</button>`;
  $("#actAnchor").before(actions);

  const asOf = document.createElement("span");
  asOf.id = "admAsOf";
  asOf.hidden = true;
  $("#asOf").parentElement.appendChild(asOf);

  // ---------- Data ----------
  const isAdminRow = (u) => u.role === "admin";
  const cleanAkses = (a) => {
    const o = {};
    for (const m of MODS) if (a && (a[m.key] === "lihat" || a[m.key] === "edit")) o[m.key] = a[m.key];
    return o;
  };
  const cleanHide = (a) => (Array.isArray(a?.sembunyi) ? [...new Set(a.sembunyi)].sort() : []);
  const sameAkses = (a, b) => MODS.every((m) => (a[m.key] || "") === (b[m.key] || ""));
  const sameHide = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const orig = (u) => ({ akses: cleanAkses(u.akses), hide: cleanHide(u.akses), gp: W.gpKategori(u), kode: u.gp_kode || "" });
  const cur = (u) => st.draft.get(u.id) || orig(u);
  const dirty = (u) => {
    const d = st.draft.get(u.id); if (!d) return false;
    const o = orig(u);
    return !sameAkses(d.akses, o.akses) || !sameHide(d.hide, o.hide) || d.gp !== o.gp || d.kode !== o.kode;
  };
  const setDraft = (u, patch) => {
    const d = { ...cur(u), ...patch };
    d.akses = { ...d.akses };
    d.hide = [...new Set(d.hide)].sort();
    st.draft.set(u.id, d);
  };
  const byId = (id) => st.rows.find((x) => x.id === id);

  async function load() {
    $("#admTable").innerHTML = `<tbody><tr><td class="loading">Memuat akun…</td></tr></tbody>`;
    const { data, error } = await sb.from("profiles").select("*").order("created_at", { ascending: false });
    if (error) {
      $("#admTable").innerHTML = `<tbody><tr><td><div class="error">${esc(authError(error))}</div></td></tr></tbody>`;
      return;
    }
    st.rows = data || [];
    st.hasAkses = !st.rows.length || "akses" in st.rows[0];
    st.draft.clear();
    st.loaded = true;
    const adaPending = st.rows.some((u) => u.status === "pending");
    if (!st.tab || (st.tab === "pending" && !adaPending)) st.tab = adaPending ? "pending" : "approved";
    if (st.sel && !byId(st.sel)) st.sel = null;
    asOf.textContent = `${st.rows.length} akun · dimuat ${fmtDateTime(new Date().toISOString())}`;
    $("#admWarn").hidden = st.hasAkses && st.hasFitur;
    $("#admWarn").innerHTML = !st.hasAkses
      ? `⚠ Kolom hak akses modul belum ada di database (migrasi <code>20261201010000_akses_modul.sql</code> belum diterapkan).
         Pengaturan modul belum bisa disimpan; semua akun disetujui masih punya akses penuh. Kategori GP tetap bisa diatur.`
      : `⚠ Pengaturan fitur (tampil / sembunyi) belum tersimpan di database: migrasi <code>20261204020000_akses_fitur.sql</code> belum diterapkan.
         Tingkat modul (— / Lihat / Edit) tetap tersimpan.`;
    W.refreshPendingCount?.();
    render();
  }

  // ---------- Render ----------
  const STATUS = { pending: ["Menunggu", "b-orange"], approved: ["Aktif", "b-green"], rejected: ["Ditolak", "b-gray"] };
  const noAksesRow = (u) => u.status === "approved" && !isAdminRow(u) && !u.gp_peran && !Object.keys(cleanAkses(u.akses)).length;
  function counts() {
    const c = { pending: 0, approved: 0, rejected: 0, admin: 0, gp: 0, noAkses: 0 };
    for (const u of st.rows) {
      c[u.status]++;
      if (u.status !== "approved") continue;
      if (isAdminRow(u)) c.admin++;
      if (W.gpKategori(u)) c.gp++;
      if (st.hasAkses && noAksesRow(u)) c.noAkses++;
    }
    return c;
  }

  function render() {
    const c = counts();
    const kpis = [
      { key: "all", label: "Total akun", v: st.rows.length, accent: "var(--brand)" },
      { key: "pending", label: "Menunggu approve", v: c.pending, accent: "var(--orange)" },
      { key: "approved", label: "Aktif", v: c.approved, accent: "var(--green)" },
      { key: "admin", label: "Admin", v: c.admin, accent: "var(--purple)" },
      { key: "gp", label: "Punya akses GP", v: c.gp, accent: "var(--blue)" },
      { key: "noakses", label: "Aktif tanpa akses modul", v: c.noAkses, accent: "var(--red)" },
    ];
    $("#admKpis").innerHTML = kpis.map((x) => `
      <button class="kpi ${st.tab === x.key ? "active" : ""}" data-akpi="${x.key}" style="--accent:${x.accent}" title="${esc(x.label)}">
        <div class="label">${esc(x.label)}</div><div class="value">${x.v}</div>
      </button>`).join("");

    const tabs = [["pending", `Menunggu${c.pending ? ` <span class="pill">${c.pending}</span>` : ""}`], ["approved", "Aktif"], ["rejected", "Ditolak"], ["all", "Semua"]];
    $("#admTabs").innerHTML = tabs.map(([k, l]) => `<button class="tab ${st.tab === k ? "on" : ""}" data-atab="${k}" role="tab">${l}</button>`).join("");

    const q = st.q.trim().toLowerCase();
    const list = st.rows.filter((u) => {
      if (st.tab === "pending" || st.tab === "approved" || st.tab === "rejected") { if (u.status !== st.tab) return false; }
      else if (st.tab === "admin") { if (!(u.status === "approved" && isAdminRow(u))) return false; }
      else if (st.tab === "gp") { if (!(u.status === "approved" && W.gpKategori(u))) return false; }
      else if (st.tab === "noakses") { if (!noAksesRow(u)) return false; }
      if (!q) return true;
      return [u.nama, u.email, u.username, u.telepon, u.gp_kode].some((v) => (v || "").toLowerCase().includes(q));
    }).sort((a, b) => ({ pending: 0, approved: 1, rejected: 2 }[a.status] - { pending: 0, approved: 1, rejected: 2 }[b.status]) || (a.nama || "").localeCompare(b.nama || ""));

    // akun terpilih otomatis: yang pertama di daftar
    if (!st.sel || !list.some((u) => u.id === st.sel)) st.sel = list[0]?.id || st.sel;

    $("#admCount").textContent = `${list.length}`;
    $("#admEmpty").hidden = !!list.length;
    $("#admTable").innerHTML = list.length ? `
      <thead><tr>
        <th>Akun &amp; status</th>
        <th>Ringkasan akses</th>
        <th class="adm-act-col">Aksi</th>
      </tr></thead>
      <tbody>${list.map(rowHtml).join("")}</tbody>` : "";
    renderPanel();
  }

  function summaryChips(u) {
    if (isAdminRow(u)) return `<div class="adm-sum"><span class="sum-chip lv-admin">Semua modul &amp; fitur (admin)</span>${u.gp_kode ? `<span class="sum-chip">GP kode ${esc(u.gp_kode)}</span>` : ""}</div>`;
    const d = cur(u);
    const chips = MODS.map((m) => `<span class="sum-chip lv-${d.akses[m.key] || "none"}" title="${esc(m.label)}: ${LV_TXT[d.akses[m.key] || ""]}">${m.ico} ${esc(m.label)} · ${LV_TXT[d.akses[m.key] || ""]}</span>`);
    chips.push(`<span class="sum-chip ${d.gp ? "lv-edit" : "lv-none"}">🧮 GP · ${GP_SHORT[d.gp]}${d.kode ? ` (${esc(d.kode)})` : ""}</span>`);
    if (d.hide.length) chips.push(`<span class="sum-chip warn" title="${esc(d.hide.map((k) => FITUR.find((f) => f.key === k)?.label || k).join(", "))}">🙈 ${d.hide.length} fitur disembunyikan</span>`);
    return `<div class="adm-sum">${chips.join("")}</div>`;
  }

  function rowHtml(u) {
    const self = u.id === W.me()?.id;
    const admin = isAdminRow(u);
    const [stLabel, stCls] = STATUS[u.status] || ["?", "b-gray"];
    const initials = (u.nama || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
    const busy = st.busy.has(u.id);
    const btns = [];
    if (u.status === "pending") {
      btns.push(`<button class="btn primary" data-do="approve" data-u="${u.id}" ${busy ? "disabled" : ""}>✓ Approve</button>`);
      btns.push(`<button class="btn light" data-do="reject" data-u="${u.id}" ${busy ? "disabled" : ""}>✕ Tolak</button>`);
    } else if (u.status === "rejected") {
      btns.push(`<button class="btn primary" data-do="approve" data-u="${u.id}" ${busy ? "disabled" : ""}>✓ Approve</button>`);
    } else {
      btns.push(`<button class="btn light" data-do="pilih" data-u="${u.id}">⚙ Atur akses</button>`);
      if (!self) btns.push(admin
        ? `<button class="btn light" data-do="user" data-u="${u.id}">Jadikan user</button>`
        : `<button class="btn light" data-do="admin" data-u="${u.id}">Jadikan admin</button>`);
      if (!self) btns.push(`<button class="btn light danger-t" data-do="reject" data-u="${u.id}" title="Cabut akses: akun tidak bisa masuk dashboard">Nonaktifkan</button>`);
    }
    return `<tr class="${u.status === "pending" ? "row-yellow" : ""} ${dirty(u) ? "row-dirty" : ""} ${st.sel === u.id ? "row-sel" : ""}" data-row="${u.id}">
      <td><div class="adm-user"><span class="avatar ${admin ? "adm" : ""}">${esc(initials || "?")}</span><div>
        <strong>${esc(u.nama)}</strong>${self ? ` <span class="muted">(Anda)</span>` : ""}
        <div class="sub2">${esc(u.username || u.email)}${u.telepon ? ` · ${esc(u.telepon)}` : ""}</div>
        <div class="adm-badges"><span class="badge ${stCls}">${stLabel}</span><span class="badge ${admin ? "b-purple" : "b-blue"}">${admin ? "Admin" : "User"}</span></div>
        ${dirty(u) ? `<div class="sub2 adm-dirty">● belum disimpan</div>` : ""}</div></div></td>
      <td>${summaryChips(u)}</td>
      <td><div class="acts adm-acts">${btns.join("")}</div></td>
    </tr>`;
  }

  // ---------- Panel kanan: atur akses akun ----------
  function guideHtml() {
    return `<details class="adm-guide-d">
      <summary>📘 Panduan tingkat akses &amp; matriks GP</summary>
      <ul class="adm-levels">
        <li><span class="lv lv-none">—</span> menu tidak tampil, data tidak bisa dibaca</li>
        <li><span class="lv lv-lihat">Lihat</span> baca, filter &amp; unduh; tombol tambah/edit disembunyikan</li>
        <li><span class="lv lv-edit">Edit</span> baca, tambah &amp; ubah data</li>
        <li><span class="lv lv-admin">Admin</span> semua modul + hapus data + kelola akun</li>
      </ul>
      <table class="adm-matrix">
        <thead><tr><th>Kemampuan GP</th><th>HS · ADV</th><th>MRP</th><th>Tim Admin</th></tr></thead>
        <tbody>${GP_MATRIX.map((r) => `<tr><td>${esc(r[0])}</td>${r.slice(1).map((v) => `<td>${v === "y" ? `<span class="mx-y">✓</span>` : v === "n" ? `<span class="mx-n">✗</span>` : `<span class="mx-p">${esc(v)}</span>`}</td>`).join("")}</tr>`).join("")}</tbody>
      </table>
      <p class="hint">Fitur yang disembunyikan hanya menyembunyikan menu / tombol. Batas data tetap mengikuti tingkat modul (— / Lihat / Edit).</p>
    </details>`;
  }

  function fiturList(u, d, mod, level) {
    const list = fiturOf(mod);
    if (!list.length) return "";
    return `<div class="ap-fitur">${list.map((f) => {
      const need = !level ? "Modul tidak tampil" : f.edit && level !== "edit" ? "Butuh akses Edit" : "";
      const on = !d.hide.includes(f.key);
      return `<label class="ap-f ${need ? "off" : ""}" title="${esc(need || (on ? "Tampil" : "Disembunyikan"))}">
        <input type="checkbox" data-f="${f.key}" ${on && !need ? "checked" : ""} ${need || !st.hasFitur ? "disabled" : ""} />
        <span>${esc(f.label)}</span>${need ? `<em>${esc(need)}</em>` : ""}</label>`;
    }).join("")}</div>`;
  }

  function renderPanel() {
    const u = st.sel && byId(st.sel);
    if (!u) {
      panel.innerHTML = `<header class="card-head"><h3>⚙ Atur akses akun</h3></header>
        <div class="scroll ap-body"><p class="muted">Pilih akun di daftar untuk mengatur modul &amp; fitur yang bisa ia lihat.</p>${guideHtml()}</div>`;
      return;
    }
    const d = cur(u);
    const admin = isAdminRow(u);
    const self = u.id === W.me()?.id;
    const busy = st.busy.has(u.id);
    const lock = !st.hasAkses;
    const initials = (u.nama || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
    const visible = admin ? [...MODS.map((m) => m.label), "GP Calculation", "Kelola Akun"] : [...MODS.filter((m) => d.akses[m.key]).map((m) => m.label), ...(d.gp ? ["GP Calculation"] : [])];
    const others = st.rows.filter((x) => x.id !== u.id && x.status === "approved" && !isAdminRow(x));

    const modCards = admin ? `<div class="ap-admin">✔ Admin melihat semua modul &amp; fitur, bisa menghapus data dan mengelola akun.
        Untuk membatasi, klik <strong>Jadikan user</strong> di daftar.</div>`
      : MODS.map((m) => {
        const lv = d.akses[m.key] || "";
        return `<section class="ap-mod ${lv ? "" : "is-off"}">
          <header><span class="ap-mt">${m.ico} ${esc(m.label)}</span>
            <div class="seg" role="group" aria-label="Akses ${esc(m.label)}">${LEVELS.map(([v, l, t]) =>
              `<button type="button" class="${lv === v ? `on lv-${v || "none"}` : ""}" data-m="${m.key}" data-v="${v}" title="${esc(t)}" ${lock ? "disabled" : ""}>${l}</button>`).join("")}</div></header>
          ${fiturList(u, d, m.key, lv)}
        </section>`;
      }).join("");

    const gpCard = `<section class="ap-mod ${d.gp ? "" : "is-off"}">
        <header><span class="ap-mt">🧮 GP Calculation</span></header>
        <div class="adm-gp">
          ${admin ? `<span class="badge b-purple">Tim Admin (semua GP)</span>`
            : `<select data-gp aria-label="Akses GP Calculation">${GP_OPS.map(([v, l]) => `<option value="${v}" ${d.gp === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`}
          <input data-kode value="${esc(d.kode)}" maxlength="5" placeholder="kode sales" aria-label="Kode sales GP" title="Kode sales GP, mis. HS. Pembuat hanya melihat GP dengan kode ini." class="${(d.gp === "hs" || d.gp === "mrp") && !d.kode ? "need" : ""}" />
        </div>
        ${admin ? "" : fiturList(u, d, "gp", d.gp ? "edit" : "")}
      </section>`;

    panel.innerHTML = `
      <header class="ap-head">
        <span class="avatar ${admin ? "adm" : ""}">${esc(initials)}</span>
        <div class="ap-who"><strong>${esc(u.nama)}</strong>${self ? ` <span class="muted">(Anda)</span>` : ""}
          <span class="sub2">${esc(u.username || u.email)} · ${admin ? "Admin" : "User"} · ${(STATUS[u.status] || ["?"])[0]}</span></div>
      </header>
      <div class="scroll ap-body">
        ${admin ? "" : `<div class="ap-tools">
          <select data-preset ${lock ? "disabled" : ""} aria-label="Preset hak akses"><option value="">⚡ Preset…</option>
            ${Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join("")}</select>
          <select data-copy ${lock || !others.length ? "disabled" : ""} aria-label="Salin akses dari akun lain"><option value="">⧉ Salin dari akun…</option>
            ${others.map((x) => `<option value="${x.id}">${esc(x.nama)}</option>`).join("")}</select>
        </div>`}
        ${modCards}
        ${gpCard}
        <div class="ap-preview"><span class="hint">Menu yang tampil di sidebar akun ini:</span>
          <div>${visible.length ? visible.map((v) => `<span class="sum-chip lv-edit">${esc(v)}</span>`).join("") : `<span class="sum-chip lv-none">Tidak ada modul</span>`}</div></div>
        ${guideHtml()}
      </div>
      <footer class="ap-foot">
        ${u.status === "approved"
          ? `<button class="btn primary" data-do="save" data-u="${u.id}" ${dirty(u) && !busy ? "" : "disabled"}>💾 Simpan akses</button>
             <button class="btn light" data-do="undo" data-u="${u.id}" ${dirty(u) ? "" : "disabled"}>↺ Batal</button>`
          : `<button class="btn primary" data-do="approve" data-u="${u.id}" ${busy ? "disabled" : ""}>✓ Simpan &amp; Approve</button>`}
        ${dirty(u) ? `<span class="adm-dirty">● belum disimpan</span>` : ""}
      </footer>`;
  }

  // ---------- Simpan ----------
  const GP_MAP = { "": [null, false], hs: ["pembuat", true], mrp: ["pembuat", false], tim_admin: ["tim_admin", true] };
  function validate(u, d) {
    if (!isAdminRow(u) && (d.gp === "hs" || d.gp === "mrp") && !d.kode) return "Kategori HS · ADV / MRP wajib punya kode GP (2–5 huruf, mis. HS, ADV, MRP).";
    if (d.kode && !/^[A-Z]{2,5}$/.test(d.kode)) return "Kode GP 2–5 huruf, mis. HS, ADV, MRP.";
    return "";
  }

  async function persist(u) {
    const d = cur(u), o = orig(u);
    const err = validate(u, d);
    if (err) throw new Error(err);
    if (st.hasAkses && !isAdminRow(u) && (!sameAkses(d.akses, o.akses) || !sameHide(d.hide, o.hide))) {
      const payload = { ...d.akses };
      if (d.hide.length) payload.sembunyi = d.hide;
      const { data, error } = await sb.rpc("admin_set_akses", { p_id: u.id, p_akses: payload });
      if (error) throw error;
      const saved = cleanHide(data?.akses);
      if (!sameHide(saved, d.hide)) {
        st.hasFitur = false;
        toast("Tingkat modul tersimpan, tetapi pengaturan fitur belum (migrasi akses_fitur belum diterapkan).", "err");
      }
    }
    if (d.gp !== o.gp || d.kode !== o.kode) {
      const [peran, hpp] = isAdminRow(u) ? [u.gp_peran || null, true] : GP_MAP[d.gp];
      const { error } = await sb.rpc("gp_set_user", { p_id: u.id, p_kode: d.kode || null, p_peran: peran, p_lihat_hpp: hpp });
      if (error) throw error;
    }
  }

  async function afterChange(u) {
    if (u.id === W.me()?.id) {
      const { data } = await sb.from("profiles").select("*").eq("id", u.id).maybeSingle();
      if (data) W.setMe(data);
    }
    await load();
  }

  function pilih(id) {
    st.sel = id; render();
    if (matchMedia("(max-width: 1099px)").matches) panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function doAction(b) {
    const id = b.dataset.u, act = b.dataset.do;
    const u = byId(id); if (!u) return;
    if (act === "pilih") { pilih(id); return; }
    if (act === "undo") { st.draft.delete(id); render(); return; }
    if (act === "reject") {
      const t = u.status === "pending" ? "Tolak pendaftaran akun ini?" : `Nonaktifkan akun ${u.nama}? Pemilik akun tidak bisa masuk dashboard sampai di-approve lagi.`;
      if (!confirm(t)) return;
    }
    if (act === "admin" && !confirm(`Jadikan ${u.nama} admin? Admin punya semua akses, bisa menghapus data, dan mengelola akun.`)) return;
    if (act === "user" && !confirm(`Turunkan ${u.nama} menjadi user? Hak akses modul mengikuti pengaturan di panel Atur akses.`)) return;
    if (act === "approve") {
      st.sel = id;
      const d = cur(u);
      const err = validate(u, d);
      if (err) return toast(err, "err");
      const none = !isAdminRow(u) && !d.gp && (!st.hasAkses || !Object.keys(d.akses).length);
      if (none && st.hasAkses && !confirm("Belum ada modul yang dipilih untuk akun ini (atur di panel kanan). Approve tanpa akses?")) { render(); return; }
    }

    st.busy.add(id); render();
    try {
      if (act === "save" || act === "approve") await persist(u);
      if (act !== "save") {
        const { error } = await sb.rpc("admin_set_user", { p_id: id, p_action: act });
        if (error) throw error;
      }
      toast({
        save: `Hak akses ${u.nama} tersimpan.`,
        approve: `${u.nama} disetujui. Akun sudah bisa Sign in sesuai hak aksesnya.`,
        reject: u.status === "pending" ? "Pendaftaran ditolak." : `${u.nama} dinonaktifkan.`,
        admin: `${u.nama} sekarang admin.`, user: `${u.nama} sekarang user.`,
      }[act]);
      st.busy.delete(id);
      await afterChange(u);
    } catch (e) {
      st.busy.delete(id);
      render();
      toast(`Gagal: ${authError(e)}`, "err");
    }
  }

  // ---------- Events ----------
  $("#admTable").addEventListener("click", (e) => {
    const b = e.target.closest("[data-do]");
    if (b) { doAction(b); return; }
    const tr = e.target.closest("tr[data-row]");
    if (tr && st.sel !== tr.dataset.row) pilih(tr.dataset.row);
  });
  panel.addEventListener("click", (e) => {
    const u = st.sel && byId(st.sel); if (!u) return;
    const seg = e.target.closest(".seg button[data-m]");
    if (seg) {
      const a = { ...cur(u).akses };
      if (seg.dataset.v) a[seg.dataset.m] = seg.dataset.v; else delete a[seg.dataset.m];
      setDraft(u, { akses: a }); render(); return;
    }
    const b = e.target.closest("[data-do]");
    if (b) doAction(b);
  });
  panel.addEventListener("change", (e) => {
    const u = st.sel && byId(st.sel); if (!u) return;
    const t = e.target;
    if (t.matches("[data-f]")) {
      const hide = new Set(cur(u).hide);
      if (t.checked) hide.delete(t.dataset.f); else hide.add(t.dataset.f);
      setDraft(u, { hide: [...hide] }); render(); return;
    }
    if (t.matches("[data-preset]")) {
      const p = PRESETS[t.value];
      if (p) { setDraft(u, { akses: { ...p.akses } }); render(); }
      return;
    }
    if (t.matches("[data-copy]")) {
      const src = byId(t.value);
      if (src && confirm(`Salin akses modul, fitur & kategori GP dari ${src.nama} ke ${u.nama}? (Kode sales tidak ikut disalin.)`)) {
        const o = cur(src);
        setDraft(u, { akses: { ...o.akses }, hide: [...o.hide], gp: o.gp });
      }
      render(); return;
    }
    if (t.matches("select[data-gp]")) {
      const patch = { gp: t.value };
      if (t.value === "mrp" && !cur(u).kode) patch.kode = "MRP";
      setDraft(u, patch); render();
    }
  });
  panel.addEventListener("input", (e) => {
    const t = e.target; if (!t.matches("[data-kode]")) return;
    const u = st.sel && byId(st.sel); if (!u) return;
    t.value = t.value.toUpperCase().replace(/[^A-Z]/g, "");
    setDraft(u, { kode: t.value });
    // perbarui tombol tanpa render ulang supaya fokus input tidak hilang
    const save = panel.querySelector('[data-do="save"]'); if (save) save.disabled = !dirty(u);
    const undo = panel.querySelector('[data-do="undo"]'); if (undo) undo.disabled = !dirty(u);
    t.classList.toggle("need", (cur(u).gp === "hs" || cur(u).gp === "mrp") && !t.value);
    $(`#admTable tr[data-row="${u.id}"]`)?.classList.toggle("row-dirty", dirty(u));
  });
  $("#admTabs").addEventListener("click", (e) => { const t = e.target.closest("[data-atab]"); if (t) { st.tab = t.dataset.atab; render(); } });
  $("#admKpis").addEventListener("click", (e) => { const k = e.target.closest("[data-akpi]")?.dataset.akpi; if (k) { st.tab = k; render(); } });
  let qt;
  $("#admQ").addEventListener("input", (e) => { clearTimeout(qt); qt = setTimeout(() => { st.q = e.target.value; render(); }, 150); });
  actions.addEventListener("click", (e) => { if (e.target.closest("[data-aact=refresh]")) load(); });

  window.addEventListener("beforeunload", (e) => {
    if (!layout.hidden && st.rows.some(dirty)) { e.preventDefault(); e.returnValue = ""; }
  });
  document.addEventListener("wm:logout", () => { st.rows = []; st.draft.clear(); st.loaded = false; st.tab = ""; st.sel = null; });

  W.registerModule("admin", {
    title: "Kelola Akun & Akses", layout, actions, asOf,
    show: () => { if (!st.loaded) load(); else W.refreshPendingCount?.(); },
  });
})();
