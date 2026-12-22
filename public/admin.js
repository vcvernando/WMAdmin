// Panel admin: 👥 Kelola Akun & Akses (khusus role admin).
// - Approve / tolak akun baru, jadikan admin / user
// - Hak akses per modul: Selling PO, COS Retur, PO Pembelian & Bayar = Tidak ada / Lihat / Edit (profiles.akses, RPC admin_set_akses)
// - Kategori GP Calculation sesuai matriks hak akses GP: HS · ADV, MRP, Tim Admin (gp_peran + gp_lihat_hpp, RPC gp_set_user)
(() => {
  const W = window.WM;
  const { sb, toast, esc, authError, fmtDateTime } = W;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const MODS = [
    { key: "selling", label: "Selling PO", ico: "📦" },
    { key: "retur", label: "COS Retur", ico: "↩" },
    { key: "pay", label: "PO Pembelian & Bayar", ico: "🧾" },
    { key: "budget", label: "Budget Stok", ico: "💰" },
  ];
  const LEVELS = [["", "—", "Tidak ada akses: menu tidak tampil, data tidak bisa dibaca"], ["lihat", "Lihat", "Hanya baca: lihat, filter & unduh Excel; tombol tambah/edit disembunyikan"], ["edit", "Edit", "Baca, tambah & ubah data (hapus data tetap khusus admin)"]];
  const GP_OPS = [
    ["", "— Tidak ada akses"],
    ["hs", "Pembuat + lihat HPP (HS · ADV)"],
    ["mrp", "Pembuat tanpa HPP (MRP)"],
    ["tim_admin", "Tim Admin (semua GP)"],
    ["finance", "Finance (lihat saja)"],
  ];
  const PRESETS = {
    semua_edit: { label: "Semua modul: Edit", akses: { selling: "edit", retur: "edit", pay: "edit", budget: "edit" } },
    semua_lihat: { label: "Semua modul: Lihat", akses: { selling: "lihat", retur: "lihat", pay: "lihat", budget: "lihat" } },
    sales: { label: "Sales: Selling PO lihat", akses: { selling: "lihat" } },
    admin_ops: { label: "Admin operasional: Selling & Retur edit", akses: { selling: "edit", retur: "edit" } },
    purchasing: { label: "Purchasing: PO Pembelian edit", akses: { pay: "edit", selling: "lihat", budget: "lihat" } },
    audit: { label: "Audit purchasing: Budget Stok edit, lainnya lihat", akses: { budget: "edit", pay: "lihat", selling: "lihat", retur: "lihat" } },
    kosong: { label: "Kosongkan semua", akses: {} },
  };
  // Izin GP per kemampuan. Default per kategori = gp_izin_default() di database; admin bisa ubah per akun (profiles.gp_izin).
  const GP_CAPS = [
    ["buat", "Buat GP & ajukan ke Tim Admin", { hs: 1, mrp: 1, tim_admin: 1, finance: 0 }],
    ["ubah_draft", "Ubah GP selama Draft", { hs: 1, mrp: 1, tim_admin: 1, finance: 0 }],
    ["hpp_lihat", "Lihat HPP estimate & laba", { hs: 1, mrp: 0, tim_admin: 1, finance: 1 }],
    ["hpp_manual", "Isi HPP manual (barang tanpa stok)", { hs: 1, mrp: 0, tim_admin: 1, finance: 0 }],
    ["ubah_setelah", "Ubah GP setelah diajukan / revisi", { hs: 0, mrp: 0, tim_admin: 1, finance: 0 }],
    ["cetak", "Cetak PDF untuk tanda tangan", { hs: 0, mrp: 0, tim_admin: 1, finance: 0 }],
    ["serah", "Catat tanggal TTD (DGM/GM, Director)", { hs: 0, mrp: 0, tim_admin: 1, finance: 0 }],
    ["terima", "Terima GP di Finance (konfirmasi dokumen diterima)", { hs: 0, mrp: 0, tim_admin: 0, finance: 1 }],
    ["semua_gp", "Lihat semua GP (bukan hanya kode sendiri)", { hs: 0, mrp: 0, tim_admin: 1, finance: 1 }],
    ["ongkir", "Kalkulator ongkir", { hs: 1, mrp: 1, tim_admin: 1, finance: 1 }],
    ["unggah", "Unggah data stok/HPP & tarif ongkir", { hs: 0, mrp: 0, tim_admin: 1, finance: 0 }],
    ["notif", "Notifikasi GP baru diajukan", { hs: 0, mrp: 0, tim_admin: 1, finance: 0 }],
  ];
  const capVal = (kat, izin, k) => { const c = GP_CAPS.find((x) => x[0] === k); return izin && k in izin ? !!izin[k] : !!c[2][kat]; };
  // izin GP efektif sebuah akun (sama dengan gp_izin() di database) — dipakai mode "Lihat sebagai"
  W.gpIzinOf = (p) => Object.fromEntries(GP_CAPS.map(([k]) => [k, p?.role === "admin" ? true : !p?.gp_peran ? false : capVal(W.gpKategori(p), p.gp_izin, k)]));
  // Checklist izin GP yang bisa diubah admin (✓ default kategori, ✎ = diubah khusus akun ini)
  function gpInfo(kat, izin, uid) {
    if (!kat) return `<div class="adm-gpinfo muted">Tanpa akses GP: menu GP Calculation tidak tampil.</div>`;
    const on = GP_CAPS.filter(([k]) => capVal(kat, izin, k)).length;
    const custom = Object.keys(izin || {}).filter((k) => GP_CAPS.some((c) => c[0] === k && !!c[2][kat] !== !!izin[k])).length;
    return `<details class="adm-gpinfo" ${st.open.has(uid) ? "open" : ""} data-gpdet="${uid}"><summary>Bisa ${on} · tidak bisa ${GP_CAPS.length - on}${custom ? ` · ✎ ${custom} diubah` : ""} — atur akses</summary>
      <ul class="adm-caps">${GP_CAPS.map(([k, l, def]) => { const v = capVal(kat, izin, k), ch = !!def[kat] !== v;
        return `<li><label class="${ch ? "ch" : ""}"><input type="checkbox" data-cap="${k}" data-u="${uid}" ${v ? "checked" : ""} /> ${esc(l)}${ch ? ` <span class="adm-ch" title="Berbeda dari default kategori">✎</span>` : ""}</label></li>`; }).join("")}</ul>
      ${custom ? `<button type="button" class="btn light sm" data-capreset="${uid}">↺ Kembalikan ke default kategori</button>` : ""}
      ${kat === "hs" || kat === "mrp" ? `<p class="hint">Wajib kode sales; tanpa "Lihat semua GP" hanya melihat &amp; membuat GP dengan kode itu.</p>` : ""}</details>`;
  }

  const st = { open: new Set(), rows: [], draft: new Map(), tab: "", q: "", loaded: false, hasAkses: true, busy: new Set() };

  // ---------- Layout ----------
  const layout = document.createElement("div");
  layout.className = "layout single adm-layout";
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
          <span class="hint">Ubah hak akses lalu klik <strong>Simpan</strong>. Akun baru: atur akses dulu, lalu <strong>Approve</strong>.</span>
        </header>
        <div class="tab-pane">
          <div class="table-wrap scroll">
            <table class="adm-table" id="admTable"></table>
            <p class="empty" id="admEmpty" hidden>Tidak ada akun yang cocok.</p>
          </div>
        </div>
      </section>
    </main>`;
  $("#app").appendChild(layout);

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
  const sameAkses = (a, b) => MODS.every((m) => (a[m.key] || "") === (b[m.key] || ""));
  const orig = (u) => ({ akses: cleanAkses(u.akses), gp: W.gpKategori(u) === "tim_admin" && isAdminRow(u) ? "tim_admin" : W.gpKategori(u), kode: u.gp_kode || "", izin: { ...(u.gp_izin || {}) } });
  const cur = (u) => st.draft.get(u.id) || orig(u);
  const dirty = (u) => {
    const d = st.draft.get(u.id); if (!d) return false;
    const o = orig(u);
    return !sameAkses(d.akses, o.akses) || d.gp !== o.gp || d.kode !== o.kode || JSON.stringify(d.izin || {}) !== JSON.stringify(o.izin || {});
  };
  const setDraft = (u, patch) => {
    const d = { ...cur(u), ...patch };
    d.akses = { ...d.akses };
    st.draft.set(u.id, d);
  };

  async function load() {
    $("#admTable").innerHTML = `<tbody><tr><td class="loading">Memuat akun…</td></tr></tbody>`;
    const { data, error } = await sb.from("profiles").select("*").order("created_at", { ascending: false });
    if (error) {
      $("#admTable").innerHTML = `<tbody><tr><td><div class="error">${esc(authError(error))}</div></td></tr></tbody>`;
      return;
    }
    st.rows = data || [];
    const tt = await sb.rpc("gp_ttd_status");
    st.ttd = new Map((tt.data || []).map((r) => [r.user_id, r]));
    st.hasAkses = !st.rows.length || "akses" in st.rows[0];
    st.draft.clear();
    st.loaded = true;
    const adaPending = st.rows.some((u) => u.status === "pending");
    if (!st.tab || (st.tab === "pending" && !adaPending)) st.tab = adaPending ? "pending" : "approved";
    asOf.textContent = `${st.rows.length} akun · dimuat ${fmtDateTime(new Date().toISOString())}`;
    $("#admWarn").hidden = st.hasAkses;
    $("#admWarn").innerHTML = `⚠ Kolom hak akses modul belum ada di database (migrasi <code>20261201010000_akses_modul.sql</code> belum diterapkan).
      Pengaturan modul Selling / Retur / PO Pembelian belum bisa disimpan; semua akun disetujui masih punya akses penuh. Kategori GP tetap bisa diatur.`;
    W.refreshPendingCount?.();
    render();
  }

  // ---------- Render ----------
  const STATUS = { pending: ["Menunggu", "b-orange"], approved: ["Aktif", "b-green"], rejected: ["Ditolak", "b-gray"] };
  function counts() {
    const c = { pending: 0, approved: 0, rejected: 0, admin: 0, gp: 0, noAkses: 0 };
    for (const u of st.rows) {
      c[u.status]++;
      if (u.status !== "approved") continue;
      if (isAdminRow(u)) c.admin++;
      if (W.gpKategori(u)) c.gp++;
      if (!isAdminRow(u) && !u.gp_peran && st.hasAkses && !Object.keys(cleanAkses(u.akses)).length) c.noAkses++;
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
      else if (st.tab === "noakses") { if (!(u.status === "approved" && !isAdminRow(u) && !u.gp_peran && !Object.keys(cleanAkses(u.akses)).length)) return false; }
      if (!q) return true;
      return [u.nama, u.email, u.username, u.telepon, u.gp_kode].some((v) => (v || "").toLowerCase().includes(q));
    }).sort((a, b) => ({ pending: 0, approved: 1, rejected: 2 }[a.status] - { pending: 0, approved: 1, rejected: 2 }[b.status]) || (a.nama || "").localeCompare(b.nama || ""));

    $("#admCount").textContent = `${list.length}`;
    $("#admEmpty").hidden = !!list.length;
    $("#admTable").innerHTML = list.length ? `
      <thead><tr>
        <th>Akun &amp; status</th>
        <th>Hak akses modul <span class="hint">— tidak ada · <b>Lihat</b> baca &amp; unduh · <b>Edit</b> baca, tambah, ubah · arahkan kursor ke tombol untuk penjelasan</span></th>
        <th class="adm-act-col">Aksi</th>
      </tr></thead>
      <tbody>${list.map(rowHtml).join("")}</tbody>` : "";
  }

  // tanda tangan digital kotak IAM (akun pembuat GP)
  function ttdHtml(u) {
    if (u.gp_peran !== "pembuat") return "";
    const t = st.ttd?.get(u.id);
    const info = t ? `<span class="badge b-green">✓ tersimpan</span> <span class="hint">${t.diset_oleh ? `oleh ${esc(t.diset_oleh)} · ` : ""}${esc(fmtDateTime(t.updated_at))}</span>`
      : `<span class="badge b-red">belum ada</span> <span class="hint">belum bisa mengajukan GP dengan TTD digital</span>`;
    return `<div class="adm-ttd"><span>✍ TTD IAM:</span> ${t ? `<img src="${t.img}" alt="TTD ${esc(u.nama)}" />` : ""}${info}
      <button type="button" class="btn light sm" data-do="ttd" data-u="${u.id}" title="Simpankan / ganti tanda tangan digital akun ini (mis. dari foto)">${t ? "Ganti" : "Simpankan TTD"}</button></div>`;
  }

  function rowHtml(u) {
    const self = u.id === W.me()?.id;
    const d = cur(u);
    const admin = isAdminRow(u);
    const [stLabel, stCls] = STATUS[u.status] || ["?", "b-gray"];
    const initials = (u.nama || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
    const busy = st.busy.has(u.id);

    const aksesCell = admin
      ? `<div class="adm-all">${u.superadmin ? "👑 Superadmin · akun dilindungi, override TTD digital &amp; buka kunci GP, HPP selalu terbuka · " : ""}✔ Semua modul (admin) · termasuk hapus data, kelola akun &amp; ubah book value budget</div>
         <div class="adm-mod adm-mod-gp"><span class="adm-mlabel">🧮 GP Calculation</span><div class="adm-gp"><span class="badge b-purple">Tim Admin (semua GP)</span>
           <input data-kode="${u.id}" value="${esc(d.kode)}" maxlength="5" placeholder="kode sales" aria-label="Kode sales GP" /></div></div>`
      : `<div class="adm-akses ${st.hasAkses ? "" : "off"}">
          ${MODS.map((m) => `<div class="adm-mod"><span class="adm-mlabel">${m.ico} ${esc(m.label)}</span>
            <div class="seg" role="group" aria-label="Akses ${esc(m.label)}">${LEVELS.map(([v, l, t]) =>
              `<button type="button" class="${(d.akses[m.key] || "") === v ? `on lv-${v || "none"}` : ""}" data-u="${u.id}" data-m="${m.key}" data-v="${v}" title="${esc(t)}" ${st.hasAkses ? "" : "disabled"}>${l}</button>`).join("")}</div></div>`).join("")}
          <div class="adm-mod adm-mod-gp"><span class="adm-mlabel">🧮 GP Calculation</span>
            <div class="adm-gp">
              <select data-gp="${u.id}" aria-label="Akses GP Calculation" title="Pembuat hanya melihat & membuat GP dengan kode sales-nya. Tim Admin melihat semua GP.">${GP_OPS.map(([v, l]) => `<option value="${v}" ${d.gp === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
              <input data-kode="${u.id}" value="${esc(d.kode)}" maxlength="5" placeholder="kode sales" aria-label="Kode sales GP" title="Kode sales GP, mis. HS. Pembuat hanya melihat GP dengan kode ini." class="${(d.gp === "hs" || d.gp === "mrp") && !d.kode ? "need" : ""}" />
            </div>${gpInfo(d.gp, d.izin, u.id)}${ttdHtml(u)}</div>
          <select class="adm-preset" data-preset="${u.id}" ${st.hasAkses ? "" : "disabled"} aria-label="Preset hak akses">
            <option value="">⚡ Terapkan preset…</option>
            ${Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join("")}
          </select>
        </div>`;

    const btns = [];
    if (u.status === "pending") {
      btns.push(`<button class="btn primary" data-do="approve" data-u="${u.id}" ${busy ? "disabled" : ""}>✓ Approve</button>`);
      btns.push(`<button class="btn light" data-do="reject" data-u="${u.id}" ${busy ? "disabled" : ""}>✕ Tolak</button>`);
    } else if (u.status === "rejected") {
      btns.push(`<button class="btn primary" data-do="approve" data-u="${u.id}" ${busy ? "disabled" : ""}>✓ Approve</button>`);
    } else {
      btns.push(`<button class="btn primary" data-do="save" data-u="${u.id}" ${dirty(u) && !busy ? "" : "disabled"}>💾 Simpan</button>`);
      if (dirty(u)) btns.push(`<button class="btn light" data-do="undo" data-u="${u.id}" title="Batalkan perubahan">↺</button>`);
      if (u.id !== W.me()?.id) btns.push(`<button class="btn light" data-do="viewas" data-u="${u.id}" title="Lihat tampilan aplikasi seperti akun ini (hanya lihat, perubahan disimpan dulu bila ada)">👁 Lihat sebagai</button>`);
      const meSuper = !!W.me()?.superadmin;
      if (!self && !u.superadmin && (admin || meSuper)) btns.push(admin
        ? `<button class="btn light" data-do="user" data-u="${u.id}">Jadikan user</button>`
        : `<button class="btn light" data-do="admin" data-u="${u.id}" title="Hanya superadmin yang bisa mengangkat admin">Jadikan admin</button>`);
      if (!self && !u.superadmin) btns.push(`<button class="btn light danger-t" data-do="reject" data-u="${u.id}" title="Cabut akses: akun tidak bisa masuk dashboard">Nonaktifkan</button>`);
    }

    return `<tr class="${u.status === "pending" ? "row-yellow" : ""} ${dirty(u) ? "row-dirty" : ""}" data-row="${u.id}">
      <td><div class="adm-user"><span class="avatar ${admin ? "adm" : ""}">${esc(initials || "?")}</span><div>
        <strong>${esc(u.nama)}</strong>${u.superadmin ? ` <span class="badge b-purple" title="Superadmin">👑 Superadmin</span>` : ""}${self ? ` <span class="muted">(Anda)</span>` : ""}
        <div class="sub2">${esc(u.username || u.email)}${u.telepon ? ` · ${esc(u.telepon)}` : ""}</div>
        <div class="adm-badges"><span class="badge ${stCls}">${stLabel}</span><span class="badge ${admin ? "b-purple" : "b-blue"}">${admin ? "Admin" : "User"}</span></div>
        <div class="sub2" title="${u.approved_at && u.status === "approved" ? `Disetujui ${fmtDateTime(u.approved_at)}` : ""}">Daftar ${fmtDateTime(u.created_at)}</div>
        ${dirty(u) ? `<div class="sub2 adm-dirty">● belum disimpan</div>` : ""}</div></div></td>
      <td>${aksesCell}</td>
      <td><div class="acts adm-acts">${btns.join("")}</div></td>
    </tr>`;
  }

  // ---------- Simpan ----------
  const GP_MAP = { "": [null, false], hs: ["pembuat", true], mrp: ["pembuat", false], tim_admin: ["tim_admin", true], finance: ["finance", true] };
  function validate(u, d) {
    if (!isAdminRow(u) && (d.gp === "hs" || d.gp === "mrp") && !d.kode) return "Kategori HS · ADV / MRP wajib punya kode GP (2–5 huruf, mis. HS, ADV, MRP).";
    if (d.kode && !/^[A-Z]{2,5}$/.test(d.kode)) return "Kode GP 2–5 huruf, mis. HS, ADV, MRP.";
    return "";
  }

  async function persist(u) {
    const d = cur(u), o = orig(u);
    const err = validate(u, d);
    if (err) throw new Error(err);
    if (st.hasAkses && !isAdminRow(u) && !sameAkses(d.akses, o.akses)) {
      const { error } = await sb.rpc("admin_set_akses", { p_id: u.id, p_akses: d.akses });
      if (error) throw error;
    }
    if (d.gp !== o.gp || d.kode !== o.kode) {
      const [peran, hpp] = isAdminRow(u) ? [u.gp_peran || null, true] : GP_MAP[d.gp];
      const { error } = await sb.rpc("gp_set_user", { p_id: u.id, p_kode: d.kode || null, p_peran: peran, p_lihat_hpp: hpp });
      if (error) throw error;
    }
    if (!isAdminRow(u) && JSON.stringify(d.izin || {}) !== JSON.stringify(o.izin || {})) {
      const { error } = await sb.rpc("gp_set_izin", { p_id: u.id, p_izin: d.izin || {} });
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

  async function doAction(b) {
    const id = b.dataset.u, act = b.dataset.do;
    const u = st.rows.find((x) => x.id === id); if (!u) return;
    if (act === "undo") { st.draft.delete(id); render(); return; }
    if (act === "ttd") {
      if (!W.gpOpenTtd) return toast("Modul GP belum dimuat.", "err");
      W.gpOpenTtd({ id: u.id, nama: u.nama || u.email }, load); return;
    }
    if (act === "viewas") {
      if (dirty(u) && !confirm("Ada perubahan akses yang belum disimpan. Lanjut tanpa menyimpan? (tampilan memakai akses yang sudah tersimpan)")) return;
      W.viewAs(u); return;
    }
    if (act === "reject") {
      const t = u.status === "pending" ? "Tolak pendaftaran akun ini?" : `Nonaktifkan akun ${u.nama}? Pemilik akun tidak bisa masuk dashboard sampai di-approve lagi.`;
      if (!confirm(t)) return;
    }
    if (act === "admin" && !confirm(`Jadikan ${u.nama} admin? Admin punya semua akses, bisa menghapus data, dan mengelola akun.`)) return;
    if (act === "user" && !confirm(`Turunkan ${u.nama} menjadi user? Hak akses modul mengikuti pengaturan di baris ini.`)) return;
    if (act === "approve") {
      const d = cur(u);
      const err = validate(u, d);
      if (err) return toast(err, "err");
      const none = !isAdminRow(u) && !d.gp && (!st.hasAkses || !Object.keys(d.akses).length);
      if (none && st.hasAkses && !confirm("Belum ada hak akses modul yang dipilih. Approve tanpa akses? (Akun bisa masuk tapi tidak melihat modul apa pun.)")) return;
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
  const rowOf = (el) => st.rows.find((x) => x.id === el.dataset.u || x.id === el.dataset.gp || x.id === el.dataset.kode || x.id === el.dataset.preset);
  $("#admTable").addEventListener("click", (e) => {
    const seg = e.target.closest(".seg button[data-m]");
    if (seg) {
      const u = rowOf(seg); if (!u) return;
      const a = { ...cur(u).akses };
      if (seg.dataset.v) a[seg.dataset.m] = seg.dataset.v; else delete a[seg.dataset.m];
      setDraft(u, { akses: a }); render(); return;
    }
    const cr = e.target.closest("[data-capreset]");
    if (cr) { const u = rowOf({ dataset: { u: cr.dataset.capreset } }); if (u) { st.open.add(u.id); setDraft(u, { izin: {} }); render(); } return; }
    const det = e.target.closest("summary")?.parentElement;
    if (det?.dataset.gpdet) { setTimeout(() => (det.open ? st.open.add(det.dataset.gpdet) : st.open.delete(det.dataset.gpdet)), 0); }
    const b = e.target.closest("[data-do]");
    if (b) doAction(b);
  });
  $("#admTable").addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.cap) {
      const u = rowOf(t); if (!u) return;
      const d = cur(u), c = GP_CAPS.find((x) => x[0] === t.dataset.cap), izin = { ...(d.izin || {}) };
      if (!!c[2][d.gp] === t.checked) delete izin[c[0]]; else izin[c[0]] = t.checked;
      st.open.add(u.id); setDraft(u, { izin }); render(); return;
    }
    if (t.dataset.preset) {
      const u = rowOf(t); const p = PRESETS[t.value];
      if (u && p) { setDraft(u, { akses: { ...p.akses } }); render(); }
      return;
    }
    if (t.dataset.gp !== undefined && t.matches("select")) {
      const u = rowOf(t); if (!u) return;
      const patch = { gp: t.value, izin: {} };
      if (t.value === "mrp" && !cur(u).kode) patch.kode = "MRP";
      setDraft(u, patch); render();
    }
  });
  $("#admTable").addEventListener("input", (e) => {
    const t = e.target; if (t.dataset.kode === undefined) return;
    const u = rowOf(t); if (!u) return;
    t.value = t.value.toUpperCase().replace(/[^A-Z]/g, "");
    setDraft(u, { kode: t.value });
    // perbarui tombol tanpa render ulang supaya fokus input tidak hilang
    const tr = t.closest("tr");
    tr.classList.toggle("row-dirty", dirty(u));
    const save = tr.querySelector('[data-do="save"]'); if (save) save.disabled = !dirty(u);
    t.classList.toggle("need", (cur(u).gp === "hs" || cur(u).gp === "mrp") && !t.value);
  });
  $("#admTabs").addEventListener("click", (e) => { const t = e.target.closest("[data-atab]"); if (t) { st.tab = t.dataset.atab; render(); } });
  $("#admKpis").addEventListener("click", (e) => { const k = e.target.closest("[data-akpi]")?.dataset.akpi; if (k) { st.tab = k; render(); } });
  let qt;
  $("#admQ").addEventListener("input", (e) => { clearTimeout(qt); qt = setTimeout(() => { st.q = e.target.value; render(); }, 150); });
  actions.addEventListener("click", (e) => { if (e.target.closest("[data-aact=refresh]")) load(); });

  window.addEventListener("beforeunload", (e) => {
    if (!layout.hidden && st.rows.some(dirty)) { e.preventDefault(); e.returnValue = ""; }
  });
  document.addEventListener("wm:logout", () => { st.rows = []; st.draft.clear(); st.loaded = false; st.tab = ""; });

  W.registerModule("admin", {
    title: "Kelola Akun & Akses", layout, actions, asOf,
    show: () => { if (!st.loaded) load(); else W.refreshPendingCount?.(); },
  });
})();
