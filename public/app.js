(() => {
  "use strict";

  const CFG = window.WM_CONFIG;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const DAY = 86400000;
  const FIELDS = ["request_date", "request_by", "no_po", "customer", "project", "details", "cos", "posting_cos", "no_gp", "target_kirim", "rencana_kirim", "bast",
    "estimasi_biaya_kirim", "alasan_tunda", "progres", "notes", "terkirim", "selesai", "konsi"];
  const SLA_HARI_KERJA = 5; // target kirim otomatis = Request date + 5 hari kerja (Sen–Jum)
  const SLA_COS_KONSI = 2;  // PO konsi: COS & posting COS (auto posting, tanpa email) diinput manual maks. 2 hari kerja

  // ---------- Supabase (sesi di localStorage bila "Remember me", selain itu sessionStorage) ----------
  const REMEMBER_KEY = "wm-remember";
  const remember = () => { try { return localStorage.getItem(REMEMBER_KEY) !== "0"; } catch (_) { return true; } };
  const authStorage = {
    getItem(k) { try { return localStorage.getItem(k) ?? sessionStorage.getItem(k); } catch (_) { return null; } },
    setItem(k, v) {
      try {
        if (remember()) { localStorage.setItem(k, v); sessionStorage.removeItem(k); }
        else { sessionStorage.setItem(k, v); localStorage.removeItem(k); }
      } catch (_) { /* abaikan */ }
    },
    removeItem(k) { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch (_) { /* abaikan */ } },
  };
  const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY, {
    auth: { storage: authStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  // Status & warna (konsisten di chart, badge, legend)
  const STATUS = {
    "Belum ada COS":        { color: "#d9730d", badge: "b-orange", order: 1 },
    "Belum ada No. GP":     { color: "#f2a541", badge: "b-orange", order: 2 },
    "Proses":               { color: "#1f5eff", badge: "b-blue",   order: 3 },
    "Dicentang belum lengkap": { color: "#c62828", badge: "b-red", order: 4 },
    "Selesai":              { color: "#1e8e4f", badge: "b-green",  order: 5 },
    "Canceled":             { color: "#9aa3af", badge: "b-gray",   order: 6 },
  };
  const PALETTE = ["#1f5eff", "#d9730d", "#1e8e4f", "#7a3ff2", "#c62828", "#0e9aa7", "#a68a00", "#e05297", "#5f6b7a"];

  // Reminder pengiriman: aktif sampai Ceklis Selesai dicentang
  const KIRIM = {
    late:  { label: "Terlambat",        color: "#c62828", badge: "b-red" },
    today: { label: "Kirim hari ini",   color: "#d9730d", badge: "b-orange" },
    soon:  { label: "H-1 s/d H-3",      color: "#a68a00", badge: "b-yellow" },
    tunda: { label: "Ditunda (ada alasan)", color: "#7a3ff2", badge: "b-purple" },
    none:  { label: "Tanpa Request date", color: "#5f6b7a", badge: "b-gray" },
    later: { label: "Terjadwal (> H-3)", color: "#1f5eff", badge: "b-blue" },
    terkirim: { label: "Sudah terkirim", color: "#1e8e4f", badge: "b-green" },
  };

  const state = {
    rows: [],
    view: "aktif",
    q: "",
    status: "",
    by: "",
    customer: "",
    month: "",
    from: "",
    to: "",
    kirim: "",
    tab: "list",
    flags: new Set(),
    sort: { key: "request_date", dir: "desc" },
  };
  let me = null;          // profil pengguna yang login
  let sessionUserId = null;
  let editingId = null;   // null = tambah PO

  // =====================================================================
  // AUTH
  // =====================================================================
  function showScreen(name) {
    $("#authScreen").hidden = name !== "auth";
    $("#pendingScreen").hidden = name !== "pending";
    $("#shell").hidden = name !== "app";
    document.body.classList.toggle("in-app", name === "app");
  }

  function showAuthForm(which) {
    $("#loginForm").hidden = which !== "login";
    $("#registerForm").hidden = which !== "register";
    $("#recoverForm").hidden = which !== "recover";
    ["#loginMsg", "#registerMsg", "#recoverMsg"].forEach((s) => msg(s, ""));
    const first = { login: "#loginUser", register: "#regNama", recover: "#newPass" }[which];
    setTimeout(() => $(first)?.focus(), 0);
  }

  function msg(sel, text, kind = "err") {
    const el = $(sel);
    el.textContent = text || "";
    el.className = `auth-msg ${text ? kind : ""}`;
  }

  function authError(err) {
    const m = (err && (err.message || err.error_description)) || String(err);
    if (/invalid login credentials/i.test(m)) return "Username/email atau password salah.";
    if (/email not confirmed/i.test(m)) return "Email belum dikonfirmasi. Buka link konfirmasi di inbox Anda.";
    if (/already registered|already exists/i.test(m)) return "Email ini sudah terdaftar. Silakan Sign in.";
    if (/password should be at least/i.test(m)) return "Password terlalu pendek.";
    if (/rate limit|too many/i.test(m)) return "Terlalu banyak percobaan. Coba lagi beberapa menit lagi.";
    if (/failed to fetch|network/i.test(m)) return "Tidak bisa terhubung ke server. Periksa koneksi internet.";
    return m;
  }

  const toEmail = (u) => {
    const v = u.trim().toLowerCase();
    return v.includes("@") ? v : `${v}@${CFG.USERNAME_DOMAIN}`;
  };

  async function onSession(session) {
    const uid = session?.user?.id || null;
    if (!uid) {
      sessionUserId = null; me = null;
      showScreen("auth"); showAuthForm("login");
      return;
    }
    if (uid === sessionUserId && me) return;
    sessionUserId = uid;
    const { data: prof, error } = await sb.from("profiles").select("*").eq("id", uid).maybeSingle();
    if (error || !prof) {
      me = null;
      setPending("Profil belum tersedia", error ? authError(error) : "Profil akun belum dibuat. Hubungi admin.");
      return;
    }
    if (prof.status !== "approved") {
      me = null;
      if (prof.status === "rejected") setPending("Akun ditolak", "Pendaftaran akun ini tidak disetujui admin. Hubungi admin bila ini keliru.");
      else setPending("Menunggu persetujuan admin", `Halo ${prof.nama}, akun Anda sudah terdaftar. Admin perlu menyetujui akun ini sebelum Anda bisa melihat data.`);
      return;
    }
    me = prof;
    renderWho();
    showScreen("app");
    document.dispatchEvent(new CustomEvent("wm:login", { detail: me }));
    if (aksesOf("selling")) await load();
    if (me.role === "admin") {
      refreshPendingCount();
      clearInterval(pendingTimer);
      pendingTimer = setInterval(refreshPendingCount, 60000);
    }
  }

  // ---------- Hak akses per modul ----------
  // selling / pay / retur: profiles.akses {"selling": "edit"|"lihat", ...}; admin = semua.
  // gp: peran GP (pembuat / tim_admin). admin: hanya role admin.
  // Kolom akses belum ada (migrasi akses_modul belum diterapkan) = perilaku lama: semua modul edit.
  const AKSES_MODUL = ["selling", "pay", "retur"];
  function aksesOf(mod, p = me) {
    if (!p) return null;
    if (p.role === "admin") return "edit";
    if (mod === "admin") return null;
    if (mod === "gp") return p.gp_peran ? "edit" : null;
    if (!AKSES_MODUL.includes(mod)) return null;
    if (!p.akses || typeof p.akses !== "object") return "edit";
    const v = p.akses[mod];
    return v === "edit" || v === "lihat" ? v : null;
  }
  const GP_KATEGORI = { tim_admin: "Tim Admin", hs: "HS · ADV", mrp: "MRP" };
  function gpKategori(p) {
    if (!p) return "";
    if (p.role === "admin" || p.gp_peran === "tim_admin") return "tim_admin";
    if (p.gp_peran === "pembuat") return p.gp_lihat_hpp ? "hs" : "mrp";
    return "";
  }
  // ---------- Hak akses per fitur (menu / tombol di dalam modul) ----------
  // Super admin menyembunyikan fitur per akun lewat profiles.akses.sembunyi. edit = hanya berarti untuk akses Edit.
  const FITUR = [
    { key: "selling.kpi", mod: "selling", label: "Kartu KPI ringkasan", sel: "#kpis" },
    { key: "selling.analitik", mod: "selling", label: "Tab Analitik (grafik & ringkasan)", sel: '.tab[data-tab="analytics"]' },
    { key: "selling.excel", mod: "selling", label: "Unduh Excel", sel: "#btnCsv" },
    { key: "selling.print", mod: "selling", label: "Print laporan", sel: "#btnPrint" },
    { key: "selling.tambah", mod: "selling", label: "Tambah PO", sel: "#btnAdd", edit: true },
    { key: "selling.cancel", mod: "selling", label: "Cancel PO", sel: '[data-act="cancel"], [data-act="uncancel"]', edit: true },
    { key: "selling.double", mod: "selling", label: "Selesaikan COS double", sel: '[data-act="cosbaru"], [data-act="lepas"], [data-act="dblok"]', edit: true },
    { key: "retur.excel", mod: "retur", label: "Unduh Excel", sel: '[data-tact="csv"]' },
    { key: "retur.tambah", mod: "retur", label: "Tambah retur", sel: '[data-tact="add"]', edit: true },
    { key: "pay.jadwal", mod: "pay", label: "Panel Jadwal Bayar", sel: "#paySide", extra: "#payLayout { grid-template-columns: minmax(0, 1fr) !important; }" },
    { key: "pay.excel", mod: "pay", label: "Unduh Excel", sel: "#payCsv" },
    { key: "pay.po", mod: "pay", label: "Tambah PO pembelian", sel: "#payAddPo", edit: true },
    { key: "pay.tagihan", mod: "pay", label: "Tambah / bayar tagihan", sel: '#payAdd, [data-pact="addpay"], [data-pact="paid"]', edit: true },
    { key: "pay.vendor", mod: "pay", label: "Master vendor", sel: "#payVendors", edit: true },
    { key: "gp.ongkir", mod: "gp", label: "Kalkulator ongkir", sel: '[data-gact="ongkir"]' },
    { key: "gp.excel", mod: "gp", label: "Unduh Excel daftar GP", sel: '[data-gact="xlsx"]' },
  ];
  const hiddenFitur = (p = me) => (p && p.role !== "admin" && Array.isArray(p.akses?.sembunyi) ? p.akses.sembunyi : []);
  const fiturOn = (key, p = me) => !hiddenFitur(p).includes(key);
  function applyFitur() {
    let el = document.getElementById("fiturStyle");
    if (!el) { el = document.createElement("style"); el.id = "fiturStyle"; document.head.appendChild(el); }
    const off = FITUR.filter((f) => !fiturOn(f.key));
    el.textContent = off.map((f) => `${f.sel} { display: none !important; }${f.extra ? `\n${f.extra}` : ""}`).join("\n");
    if (!fiturOn("selling.analitik") && state.tab === "analytics") { state.tab = "list"; render(); }
  }

  function renderWho() {
    if (!me) return;
    applyFitur();
    $("#who").textContent = me.nama;
    const gp = gpKategori(me);
    $("#whoRole").textContent = [me.role === "admin" ? "Admin" : "User", gp && me.role !== "admin" ? `GP ${GP_KATEGORI[gp]}` : ""].filter(Boolean).join(" · ");
    $("#sbAvatar").textContent = (me.nama || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
  }

  function setPending(title, text) {
    $("#pendingTitle").textContent = title;
    $("#pendingText").textContent = text;
    showScreen("pending");
  }

  function bindAuth() {
    $$("[data-goto]").forEach((b) => b.addEventListener("click", () => showAuthForm(b.dataset.goto)));
    $$("[data-toggle]").forEach((b) => b.addEventListener("click", () => {
      const inp = $(`#${b.dataset.toggle}`);
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      b.textContent = show ? "HIDE" : "SHOW";
    }));
    $("#remember").checked = remember();

    $("#loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const user = $("#loginUser").value, pass = $("#loginPass").value;
      if (!user.trim() || !pass) return msg("#loginMsg", "Isi username/email dan password.");
      try { localStorage.setItem(REMEMBER_KEY, $("#remember").checked ? "1" : "0"); } catch (_) { /* abaikan */ }
      const btn = $("#loginForm button[type=submit]"); btn.disabled = true;
      msg("#loginMsg", "");
      const { data, error } = await sb.auth.signInWithPassword({ email: toEmail(user), password: pass });
      btn.disabled = false;
      if (error) return msg("#loginMsg", authError(error));
      $("#loginPass").value = "";
      await onSession(data.session);
    });

    $("#btnForgot").addEventListener("click", async () => {
      const u = $("#loginUser").value.trim();
      if (!u || !u.includes("@")) return msg("#loginMsg", "Ketik email Anda di kolom Username / Email, lalu klik Lupa password. Akun username (mis. admin) direset oleh admin.");
      const { error } = await sb.auth.resetPasswordForEmail(u, { redirectTo: location.origin + location.pathname });
      if (error) return msg("#loginMsg", authError(error));
      msg("#loginMsg", "Link reset password sudah dikirim ke email Anda.", "ok");
    });

    $("#registerForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const nama = $("#regNama").value.trim();
      const email = $("#regEmail").value.trim().toLowerCase();
      const telepon = $("#regTelp").value.trim().replace(/\s+/g, " ");
      const telDigits = telepon.replace(/\D/g, "");
      const p1 = $("#regPass").value, p2 = $("#regPass2").value;
      if (!nama || !email || !telepon || !p1) return msg("#registerMsg", "Semua kolom wajib diisi.");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.endsWith(`@${CFG.USERNAME_DOMAIN}`)) return msg("#registerMsg", "Format email tidak valid.");
      if (!/^[+0-9][0-9\s().-]*$/.test(telepon) || telDigits.length < 8 || telDigits.length > 15) return msg("#registerMsg", "Nomor telepon tidak valid. Contoh: 0812 3456 7890 atau +62 812 3456 7890.");
      if (p1.length < 6) return msg("#registerMsg", "Password minimal 6 karakter.");
      if (p1 !== p2) return msg("#registerMsg", "Ulangi password tidak sama.");
      const btn = $("#registerForm button[type=submit]"); btn.disabled = true;
      const { data, error } = await sb.auth.signUp({
        email, password: p1,
        options: { data: { nama, telepon }, emailRedirectTo: location.origin + location.pathname },
      });
      btn.disabled = false;
      if (error) return msg("#registerMsg", authError(error));
      $("#registerForm").reset();
      if (data.session) return onSession(data.session);
      showAuthForm("login");
      $("#loginUser").value = email;
      msg("#loginMsg", "Pendaftaran berhasil. Akun Anda menunggu persetujuan admin. Setelah disetujui, Anda bisa langsung Sign in dengan email & password ini.", "ok");
    });

    $("#recoverForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const p = $("#newPass").value;
      if (p.length < 6) return msg("#recoverMsg", "Password minimal 6 karakter.");
      const { error } = await sb.auth.updateUser({ password: p });
      if (error) return msg("#recoverMsg", authError(error));
      $("#newPass").value = "";
      const { data } = await sb.auth.getSession();
      sessionUserId = null;
      await onSession(data.session);
      toast("Password berhasil diganti.");
    });

    $$("[data-logout]").forEach((b) => b.addEventListener("click", async () => {
      await sb.rpc("gp_kunci_hpp"); // kunci HPP GP Calculation sebelum keluar (abaikan bila gagal)
      await sb.auth.signOut();
      state.rows = [];
      document.dispatchEvent(new CustomEvent("wm:logout"));
      onSession(null);
    }));
    $("#btnPendingRefresh").addEventListener("click", async () => {
      const { data } = await sb.auth.getSession();
      sessionUserId = null;
      onSession(data.session);
    });
  }

  // =====================================================================
  // DATA
  // =====================================================================
  async function fetchAll() {
    const out = [];
    const page = 1000;
    for (let from = 0; ; from += page) {
      const { data, error } = await sb.from(CFG.TABLE).select("*").order("id", { ascending: true }).range(from, from + page - 1);
      if (error) throw error;
      out.push(...data);
      if (data.length < page) return out;
    }
  }

  async function load() {
    $("#listing tbody").innerHTML = `<tr><td colspan="11" class="loading">Memuat data…</td></tr>`;
    try {
      const data = await fetchAll();
      state.rows = data.map(enrich);
      $("#asOf").textContent = `${state.rows.length} PO · Supabase · dimuat ${fmtDateTime(new Date().toISOString())}`;
      buildOptions();
      render();
      const late = state.rows.filter((r) => r.kirim === "late").length;
      const today = state.rows.filter((r) => r.kirim === "today").length;
      if (late || today) toast(`🚚 ${late} PO terlambat kirim, ${today} PO harus dikirim hari ini.`, late ? "err" : "");
    } catch (err) {
      $("#listing tbody").innerHTML = `<tr><td colspan="11"><div class="error">Gagal memuat data: ${esc(authError(err))}</div></td></tr>`;
    }
  }

  const blank = (v) => v == null || !String(v).trim();
  const has = (v, re) => !blank(v) && re.test(v);

  // ATURAN status = sama dengan rumus tab "Selling PO - Aktif" di Google Sheet:
  //  - lengkap  : No PO, COS, dan No. GP terisi
  //  - aktif    : (No PO atau Customer terisi) DAN (Ceklis Selesai belum dicentang ATAU belum lengkap)
  //  - merah    : dicentang tapi belum lengkap
  //  - kuning   : progres mengandung "perlu cek"
  // REMINDER kirim: semua PO yang Ceklis Selesai belum dicentang (dan tidak canceled),
  //  dihitung dari Target kirim: terlambat / hari ini / H-1..H-3 / > H-3 / belum ada target.
  function enrich(r) {
    const noPo = blank(r.no_po);
    const noCos = blank(r.cos);
    const noPosting = blank(r.posting_cos);
    const noGp = blank(r.no_gp);
    const cek = has(r.progres, /perlu cek/i);
    const cekNote = has(r.notes, /perlu cek/i) || /^\s*\?\s*$/.test(r.progres || "") || /^\s*\?\s*$/.test(r.notes || "");
    const indent = has(r.notes, /indent/i) || has(r.details, /indent/i) || has(r.progres, /indent/i);
    const cancelText = [r.cos, r.posting_cos, r.no_gp, r.progres, r.notes].some((v) => has(v, /cancel/i));
    const cancelFlag = !!r.canceled;            // dibatalkan lewat tombol ⛔ Cancel PO
    const canceled = cancelFlag || cancelText;
    const konsi = !!r.konsi;                    // unit dari stok konsinyasi / cabang
    const complete = !noPo && !noCos && !noGp;
    const listed = !noPo || !blank(r.customer);
    const aktif = listed && !cancelFlag && (!r.selesai || !complete);
    const ditolak = !cancelFlag && r.selesai && !complete;
    // Ada kata "cancel" tapi belum dibatalkan resmi -> minta konfirmasi
    const cancelHint = aktif && cancelText && !cancelFlag;

    let status;
    if (cancelFlag) status = "Canceled";
    else if (ditolak) status = "Dicentang belum lengkap";
    else if (!aktif && canceled) status = "Canceled";
    else if (!aktif) status = "Selesai";
    else if (noCos) status = "Belum ada COS";
    else if (noGp) status = "Belum ada No. GP";
    else status = "Proses";

    const today = startOfToday();
    const d = r.request_date ? new Date(r.request_date + "T00:00:00") : null;
    const age = aktif && d ? Math.floor((today - d) / DAY) : null;
    const month = d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` : "";

    const autoTarget = r.request_date ? addWorkdays(r.request_date, SLA_HARI_KERJA) : null;
    const target = r.target_kirim || autoTarget;
    const targetAuto = !r.target_kirim && !!autoTarget;
    const tunda = !blank(r.alasan_tunda);
    let kirim = "", sisa = null;
    // PO konsi: unit sudah ada di cabang, tidak ada pengiriman -> tanpa countdown kirim
    if (listed && !r.selesai && !canceled && !r.terkirim && !konsi) {
      if (!target) kirim = "none";
      else {
        sisa = Math.round((new Date(target + "T00:00:00") - today) / DAY);
        kirim = sisa < 0 ? "late" : sisa === 0 ? "today" : sisa <= 3 ? "soon" : "later";
      }
    }

    // PO konsi: reminder input COS & posting COS manual
    let konsiCos = "", konsiSisa = null, konsiTarget = null;
    if (konsi && aktif && (noCos || noPosting)) {
      konsiTarget = r.request_date ? addWorkdays(r.request_date, SLA_COS_KONSI) : null;
      if (!konsiTarget) konsiCos = "none";
      else {
        konsiSisa = Math.round((new Date(konsiTarget + "T00:00:00") - today) / DAY);
        konsiCos = konsiSisa < 0 ? "late" : konsiSisa === 0 ? "today" : "soon";
      }
    }

    let tone = "";
    if (ditolak) tone = "row-red";
    else if (aktif && cek) tone = "row-yellow";

    const hay = [r.request_by, r.no_po, r.customer, r.project, r.details, r.cos, r.posting_cos, r.no_gp, r.progres, r.notes, status, r.rencana_kirim, r.bast,
      target ? fmtDate(target) : "", r.alasan_tunda]
      .filter(Boolean).join(" \u0001 ").toLowerCase();

    return { ...r, status, aktif, ditolak, noPo, noCos, noPosting, noGp, cek, cekNote, indent, canceled, cancelFlag, cancelHint, konsi, konsiCos, konsiSisa, konsiTarget,
      age, month, kirim, sisa, target, targetAuto, autoTarget, tunda, tone, hay: hay + (konsi ? " \u0001 konsi konsinyasi" : ""), _d: d };
  }

  function startOfToday() { const t = new Date(); t.setHours(0, 0, 0, 0); return t; }

  // ---------- Peringatan COS / PO double ----------
  // Ditandai bila: No PO sama tercatat > 1 baris, 1 COS dipakai > 1 PO, 1 baris berisi > 1 COS,
  // atau 1 nomor posting COS dipakai > 1 PO. Admin bisa menandai "sudah dicek, bukan double" (cek_double_ok).
  const normDoc = (s) => (s || "").replace(/\s+/g, "").toUpperCase();
  const COS_RE = /[A-Z]{2,4}-SO[A-Z]{2}-\d{4}-\d{4}/g;
  const POST_RE = /[A-Z]{2,4}-SI[A-Z]{2}-\d{4}-P?\d{4}/g;
  function docTokens(v, re) {
    if (blank(v) || /cancel/i.test(v)) return [];
    const m = normDoc(v).match(re);
    return m ? [...new Set(m)] : [normDoc(v)];
  }
  function markDoubles(rows) {
    const label = (r) => `${r.no_po || "(tanpa No PO)"}${r.customer ? ` – ${r.customer}` : ""}`;
    rows.forEach((r) => { r.dbl = []; r.dblWith = new Set(); r.cosToks = r.cancelFlag ? [] : docTokens(r.cos, COS_RE); r.postToks = r.cancelFlag ? [] : docTokens(r.posting_cos, POST_RE); });
    const add = (r, text, others) => { if (!r.dbl.includes(text)) r.dbl.push(text); others.forEach((o) => r.dblWith.add(o.id)); };
    const group = (keyOf) => {
      const m = new Map();
      rows.forEach((r) => keyOf(r).forEach((k) => { if (!m.has(k)) m.set(k, []); m.get(k).push(r); }));
      return m;
    };
    // 1) No PO sama di lebih dari satu baris
    for (const [, g] of group((r) => (r.noPo || r.cancelFlag ? [] : [normDoc(r.no_po)]))) {
      if (g.length < 2) continue;
      const cosSet = new Set(g.flatMap((r) => r.cosToks));
      g.forEach((r) => {
        const others = g.filter((o) => o !== r);
        add(r, `No PO sama tercatat ${g.length}x${cosSet.size > 1 ? ` dengan ${cosSet.size} COS berbeda (${[...cosSet].join(", ")})` : ""}`
          + ` – baris lain: ${others.map((o) => `${o.request_date ? fmtDateShort(o.request_date) : "tanpa tanggal"}${o.no_gp ? `, GP ${o.no_gp}` : ""}`).join("; ")}`, others);
      });
    }
    // 2) satu COS / posting COS dipakai lebih dari satu PO
    const shared = (toksOf, name) => {
      for (const [tok, g] of group(toksOf)) {
        const pos = new Set(g.map((r) => (r.noPo ? `#${r.id}` : normDoc(r.no_po))));
        if (pos.size < 2) continue;
        g.forEach((r) => {
          const others = g.filter((o) => (o.noPo ? `#${o.id}` : normDoc(o.no_po)) !== (r.noPo ? `#${r.id}` : normDoc(r.no_po)));
          add(r, `${name} ${tok} juga dipakai PO ${others.map(label).join("; ")}`, others);
        });
      }
    };
    shared((r) => r.cosToks, "COS");
    shared((r) => r.postToks, "Posting COS");
    // 3) satu baris berisi lebih dari satu COS
    rows.forEach((r) => { if (r.cosToks.length > 1) add(r, `1 PO berisi ${r.cosToks.length} COS: ${r.cosToks.join(", ")}`, []); });
    rows.forEach((r) => { r.double = r.dbl.length > 0 && !r.cek_double_ok; });
  }

  // Tambah n hari kerja (lewati Sabtu & Minggu). Libur nasional belum dihitung.
  function addWorkdays(iso, n) {
    const d = new Date(iso + "T00:00:00");
    let left = n;
    while (left > 0) {
      d.setDate(d.getDate() + 1);
      const w = d.getDay();
      if (w !== 0 && w !== 6) left--;
    }
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function kirimText(r) {
    if (!r.kirim) return "";
    if (r.kirim === "none") return "Tanpa Request date";
    if (r.kirim === "late") return `Terlambat ${-r.sisa} hr`;
    if (r.kirim === "today") return "Hari ini";
    return `H-${r.sisa}`;
  }
  function konsiText(r) {
    if (!r.konsiCos) return "";
    if (r.konsiCos === "none") return "Input COS (tanpa Request date)";
    if (r.konsiCos === "late") return `Input COS terlambat ${-r.konsiSisa} hr`;
    if (r.konsiCos === "today") return "Input COS hari ini";
    return `Input COS H-${r.konsiSisa}`;
  }
  function konsiBadge(r) {
    if (!r.konsiCos) return "";
    const b = { late: "b-red", today: "b-orange", soon: "b-yellow", none: "b-gray" }[r.konsiCos];
    return `<span class="badge ${b}" title="PO konsi: COS & posting COS auto posting (tanpa email), input manual maks. ${SLA_COS_KONSI} hari kerja">${konsiText(r)}</span>`;
  }
  function kirimBadge(r) {
    if (!r.kirim) return "";
    if (r.kirim === "later") return `<span class="badge b-blue">H-${r.sisa}</span>`;
    return `<span class="badge ${KIRIM[r.kirim].badge}">${kirimText(r)}</span>`;
  }

  // ---------- Filtering ----------
  function filtered({ ignore = [] } = {}) {
    const q = state.q.trim().toLowerCase();
    const terms = q ? q.split(/\s+/) : [];
    return state.rows.filter((r) => {
      if (!ignore.includes("view")) {
        if (state.view === "aktif" && !r.aktif) return false;
        if (state.view === "selesai" && r.status !== "Selesai") return false;
        if (state.view === "canceled" && r.status !== "Canceled") return false;
      }
      if (!ignore.includes("status") && state.status && r.status !== state.status) return false;
      if (!ignore.includes("by") && state.by && (r.request_by || "(kosong)") !== state.by) return false;
      if (state.customer && (r.customer || "") !== state.customer) return false;
      if (!ignore.includes("month") && state.month && r.month !== state.month) return false;
      if (state.from && (!r.request_date || r.request_date < state.from)) return false;
      if (state.to && (!r.request_date || r.request_date > state.to)) return false;
      if (state.kirim === "terkirim" ? !(r.terkirim && !r.selesai) : state.kirim === "tunda" ? !(r.kirim && r.tunda) : state.kirim && r.kirim !== state.kirim) return false;
      for (const f of state.flags) {
        if (f === "noCos" && !(r.aktif && r.noCos)) return false;
        if (f === "noGp" && !(r.aktif && r.noGp)) return false;
        if (f === "noPosting" && !(r.aktif && r.noPosting)) return false;
        if (f === "indent" && !r.indent) return false;
        if (f === "cek" && !r.cek) return false;
        if (f === "old" && !(r.age != null && r.age > 30)) return false;
        if (f === "double" && !r.double) return false;
        if (f === "konsi" && !r.konsi) return false;
        if (f === "konsiCos" && !r.konsiCos) return false;
        if (f === "cancelHint" && !r.cancelHint) return false;
      }
      for (const t of terms) if (!r.hay.includes(t)) return false;
      return true;
    });
  }

  function sorted(rows) {
    const { key, dir } = state.sort;
    const m = dir === "asc" ? 1 : -1;
    const val = (r) => {
      if (key === "status") return STATUS[r.status]?.order ?? 99;
      if (key === "age") return r.age ?? -1;
      if (key === "target") return r.target ?? "";
      return (r[key] ?? "").toString().toLowerCase();
    };
    return [...rows].sort((a, b) => {
      const x = val(a), y = val(b);
      if (x === y) return (a.id - b.id) * m;
      if (x === "" || x == null) return 1;
      if (y === "" || y == null) return -1;
      return (x > y ? 1 : -1) * m;
    });
  }

  // =====================================================================
  // RENDER
  // =====================================================================
  function render() {
    markDoubles(state.rows);
    const rows = filtered();
    renderKpis();
    renderStatusChart(filtered({ ignore: ["status"] }));
    renderByChart(filtered({ ignore: ["by"] }));
    renderDocsChart(rows);
    renderMonthChart(filtered({ ignore: ["month"] }));
    renderSummary(rows);
    renderTable(sorted(rows));
    renderPrintMeta(rows);
    syncControls();
  }

  function renderKpis() {
    const all = state.rows;
    const aktif = all.filter((r) => r.aktif);
    const aktifCust = aktif.filter((r) => !blank(r.customer));
    const k = [
      { key: "aktif", label: "Total aktif", value: aktifCust.length, accent: "#1f5eff" },
      { key: "noCos", label: "Belum ada COS", value: aktifCust.filter((r) => r.noCos).length, accent: "#d9730d" },
      { key: "noPosting", label: "Belum posting COS", value: aktifCust.filter((r) => r.noPosting).length, accent: "#f2a541" },
      { key: "noGp", label: "Belum ada No. GP", value: aktifCust.filter((r) => r.noGp).length, accent: "#e8890c" },
      { key: "cek", label: "Perlu cek", value: aktif.filter((r) => r.cek).length, accent: "#a68a00" },
      { key: "red", label: "Dicentang blm lengkap", value: all.filter((r) => r.ditolak).length, accent: "#c62828" },
      { key: "old", label: "Umur > 30 hari", value: aktif.filter((r) => r.age != null && r.age > 30).length, accent: "#8b1d1d" },
      { key: "late", label: "Terlambat kirim", value: all.filter((r) => r.kirim === "late").length, accent: "#c62828", title: "PO belum terkirim melewati target kirim (PO konsi tidak dihitung)" },
      { key: "konsiCos", label: "Konsi: COS belum input", value: all.filter((r) => r.konsiCos).length, accent: "#0e9aa7", title: `PO konsi (auto posting, tanpa email COS) yang COS / posting COS-nya belum diinput manual. Target ${SLA_COS_KONSI} hari kerja dari Request date` },
      { key: "double", label: "⚠ Kemungkinan double", value: all.filter((r) => r.double).length, accent: "#b3261e", title: "No PO / COS / posting COS tercatat lebih dari sekali (semua PO, termasuk selesai)" },
    ];
    const activeKey = currentKpiKey();
    $("#kpis").innerHTML = k.map((x) => `
      <button class="kpi ${activeKey === x.key ? "active" : ""}" data-kpi="${x.key}" style="--accent:${x.accent}" title="${esc(x.title || x.label)}">
        <div class="label">${x.label}</div>
        <div class="value">${x.value}</div>
      </button>`).join("");
  }

  function currentKpiKey() {
    const f = [...state.flags];
    const noOther0 = !state.by && !state.customer && !state.month && !state.q && !state.from && !state.to;
    if (noOther0 && state.kirim === "late" && !f.length && !state.status && state.view === "aktif") return "late";
    if (noOther0 && !state.kirim && state.view === "all" && !state.status && f.length === 1 && f[0] === "double") return "double";
    const noOther = noOther0 && !state.kirim;
    if (!noOther) return "";
    if (state.view === "all" && !f.length && state.status === "Dicentang belum lengkap") return "red";
    if (state.status) return "";
    if (state.view === "all" && !f.length) return "all";
    if (state.view === "aktif" && !f.length) return "aktif";
    if (state.view === "aktif" && f.length === 1) return f[0];
    return "";
  }

  function applyKpi(key) {
    resetFilters(false);
    if (key === "all") state.view = "all";
    else if (key === "aktif") state.view = "aktif";
    else if (key === "red") { state.view = "all"; state.status = "Dicentang belum lengkap"; }
    else if (key === "late") { state.view = "aktif"; state.kirim = "late"; state.sort = { key: "target", dir: "asc" }; }
    else if (key === "double") { state.view = "all"; state.flags.add("double"); state.sort = { key: "no_po", dir: "asc" }; }
    else { state.view = "aktif"; state.flags.add(key); }
    state.tab = "list";
    render();
  }

  // ---------- Charts ----------
  function donut(el, items, { total, centerLabel, onPick, selected }) {
    const size = 116, r = 44, w = 18, c = size / 2;
    const sum = items.reduce((s, i) => s + i.value, 0);
    let svg = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img">`;
    if (!sum) {
      svg += `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="#e3e7ee" stroke-width="${w}"/>`;
    } else {
      let a0 = -Math.PI / 2;
      items.forEach((it, i) => {
        if (!it.value) return;
        const frac = it.value / sum;
        const dim = selected && selected !== it.key ? "dim" : "";
        if (frac >= 0.9999) {
          svg += `<circle data-i="${i}" class="${dim}" cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${it.color}" stroke-width="${w}"><title>${esc(it.label)}: ${it.value}</title></circle>`;
          return;
        }
        const a1 = a0 + frac * Math.PI * 2;
        const large = a1 - a0 > Math.PI ? 1 : 0;
        const p = (a) => `${(c + r * Math.cos(a)).toFixed(2)} ${(c + r * Math.sin(a)).toFixed(2)}`;
        svg += `<path data-i="${i}" class="${dim}" d="M ${p(a0)} A ${r} ${r} 0 ${large} 1 ${p(a1)}" fill="none" stroke="${it.color}" stroke-width="${w}"><title>${esc(it.label)}: ${it.value} (${Math.round(frac * 100)}%)</title></path>`;
        a0 = a1;
      });
    }
    svg += `<text x="${c}" y="${c + 2}" text-anchor="middle" class="donut-center">${total ?? sum}</text>`;
    svg += `<text x="${c}" y="${c + 16}" text-anchor="middle" class="donut-sub">${esc(centerLabel || "PO")}</text></svg>`;

    const legend = `<ul class="legend-list">${items.map((it, i) => `
      <li data-i="${i}" class="${selected === it.key ? "sel" : ""}">
        <span class="sw" style="background:${it.color}"></span>
        <span class="nm" title="${esc(it.label)}">${esc(it.label)}</span>
        <span class="vl">${it.value}${sum ? ` · ${Math.round((it.value / sum) * 100)}%` : ""}</span>
      </li>`).join("")}</ul>`;

    el.innerHTML = svg + legend;
    if (onPick) $$("[data-i]", el).forEach((n) => n.addEventListener("click", () => onPick(items[+n.dataset.i])));
  }

  function renderStatusChart(rows) {
    const counts = countBy(rows, (r) => r.status);
    const items = Object.keys(STATUS).filter((k) => counts[k]).map((k) => ({ key: k, label: k, value: counts[k], color: STATUS[k].color }));
    donut($("#chartStatus"), items, {
      centerLabel: "PO", selected: state.status,
      onPick: (it) => { state.status = state.status === it.key ? "" : it.key; if (state.status && state.view === "aktif" && (it.key === "Selesai" || it.key === "Canceled")) state.view = "all"; render(); },
    });
  }

  function renderByChart(rows) {
    const counts = countBy(rows, (r) => r.request_by || "(kosong)");
    const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const top = entries.slice(0, 7);
    const rest = entries.slice(7).reduce((s, e) => s + e[1], 0);
    const items = top.map(([k, v], i) => ({ key: k, label: k, value: v, color: PALETTE[i % PALETTE.length] }));
    if (rest) items.push({ key: "__rest", label: `Lainnya (${entries.length - 7})`, value: rest, color: "#c5ccd6" });
    donut($("#chartBy"), items, {
      centerLabel: "PO", selected: state.by,
      onPick: (it) => { if (it.key === "__rest") return; state.by = state.by === it.key ? "" : it.key; render(); },
    });
  }

  function renderDocsChart(rows) {
    const aktif = rows.filter((r) => r.aktif);
    donut($("#chartDocs"), [
      { key: "ok", label: "COS & No. GP lengkap", value: aktif.filter((r) => !r.noCos && !r.noGp).length, color: "#1e8e4f" },
      { key: "noCos", label: "Belum ada COS", value: aktif.filter((r) => r.noCos).length, color: "#d9730d" },
      { key: "noGp", label: "COS ada, No. GP belum", value: aktif.filter((r) => !r.noCos && r.noGp).length, color: "#f2a541" },
    ], {
      centerLabel: "aktif",
      selected: [...state.flags].find((f) => f === "noCos" || f === "noGp") || "",
      onPick: (it) => { state.flags.delete("noCos"); state.flags.delete("noGp"); if (it.key !== "ok") state.flags.add(it.key); render(); },
    });
  }

  function renderMonthChart(rows) {
    const map = {};
    rows.forEach((r) => {
      if (!r.month) return;
      map[r.month] ??= { open: 0, done: 0 };
      if (r.aktif) map[r.month].open++; else map[r.month].done++;
    });
    const keys = Object.keys(map).sort();
    const max = Math.max(1, ...keys.map((k) => map[k].open + map[k].done));
    const el = $("#chartMonth");
    if (!keys.length) { el.innerHTML = `<p class="muted">Tidak ada data.</p>`; return; }
    el.innerHTML = keys.map((k) => {
      const { open, done } = map[k];
      const h = ((open + done) / max) * 100;
      const [y, m] = k.split("-");
      return `<div class="bar ${state.month === k ? "sel" : ""}" data-m="${k}" title="${MONTHS[+m - 1]} ${y}: ${open + done} PO (${open} aktif)">
        <span class="v">${open + done}</span>
        <div class="stack" style="height:${Math.max(4, h)}px"><div class="seg-done" style="flex:${done}"></div><div class="seg-open" style="flex:${open}"></div></div>
        <span class="m">${MONTHS[+m - 1]} ${y.slice(2)}</span>
      </div>`;
    }).join("");
    if (!$("#barsLegend")) {
      el.insertAdjacentHTML("afterend", `<div class="bars-legend" id="barsLegend"><span><i style="background:#d9730d"></i>Aktif</span><span><i style="background:#9db7ff"></i>Selesai / canceled</span></div>`);
    }
    $$(".bar", el).forEach((b) => b.addEventListener("click", () => { state.month = state.month === b.dataset.m ? "" : b.dataset.m; render(); }));
  }

  function renderSummary(rows) {
    const groups = {};
    rows.forEach((r) => {
      const k = r.request_by || "(kosong)";
      groups[k] ??= { total: 0, aktif: 0, selesai: 0, noCos: 0, noGp: 0, late: 0, ages: [] };
      const g = groups[k];
      g.total++;
      if (r.aktif) g.aktif++;
      if (r.status === "Selesai") g.selesai++;
      if (r.aktif && r.noCos) g.noCos++;
      if (r.aktif && r.noGp) g.noGp++;
      if (r.kirim === "late") g.late++;
      if (r.age != null) g.ages.push(r.age);
    });
    const list = Object.entries(groups).sort((a, b) => b[1].aktif - a[1].aktif || b[1].total - a[1].total);
    const maxAktif = Math.max(1, ...list.map(([, g]) => g.aktif));
    const tot = list.reduce((t, [, g]) => {
      ["total", "aktif", "selesai", "noCos", "noGp", "late"].forEach((f) => (t[f] += g[f]));
      t.ages.push(...g.ages);
      return t;
    }, { total: 0, aktif: 0, selesai: 0, noCos: 0, noGp: 0, late: 0, ages: [] });
    const avg = (a) => (a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length) : "–");
    const mx = (a) => (a.length ? Math.max(...a) : "–");
    const hr = (a) => (a.length ? " hr" : "");

    $("#summaryTable").innerHTML = `
      <thead><tr>
        <th>Request by</th><th class="num">Total</th><th class="num">Aktif</th><th class="num">Selesai</th>
        <th class="num">Belum COS</th><th class="num">Belum GP</th><th class="num">Terlambat kirim</th>
        <th class="num">Rata² umur aktif</th><th class="num">Umur tertua</th>
      </tr></thead>
      <tbody>${list.map(([k, g]) => `
        <tr data-by="${esc(k)}" class="${state.by === k ? "sel" : ""}">
          <td><strong>${esc(k)}</strong></td>
          <td class="num">${g.total}</td>
          <td class="num">${g.aktif}<span class="mini-bar" style="width:${(g.aktif / maxAktif) * 60}px"></span></td>
          <td class="num">${g.selesai}</td>
          <td class="num ${g.noCos ? "missing" : ""}">${g.noCos}</td>
          <td class="num ${g.noGp ? "missing" : ""}">${g.noGp}</td>
          <td class="num ${g.late ? "missing" : ""}">${g.late}</td>
          <td class="num">${avg(g.ages)}${hr(g.ages)}</td>
          <td class="num">${mx(g.ages)}${hr(g.ages)}</td>
        </tr>`).join("")}
      </tbody>
      <tfoot><tr>
        <td>Total</td><td class="num">${tot.total}</td><td class="num">${tot.aktif}</td><td class="num">${tot.selesai}</td>
        <td class="num">${tot.noCos}</td><td class="num">${tot.noGp}</td><td class="num">${tot.late}</td>
        <td class="num">${avg(tot.ages)}${hr(tot.ages)}</td><td class="num">${mx(tot.ages)}${hr(tot.ages)}</td>
      </tr></tfoot>`;
    $$("#summaryTable tbody tr").forEach((tr) => tr.addEventListener("click", () => {
      state.by = state.by === tr.dataset.by ? "" : tr.dataset.by; render();
    }));
  }

  const ICON = {
    view: `<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>`,
    edit: `<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
    del: `<svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>`,
  };
  const dash = `<span class="muted">–</span>`;

  function renderTable(rows) {
    $("#rowCount").textContent = `(${rows.length})`;
    $("#empty").hidden = rows.length > 0;
    const isAdmin = me?.role === "admin";
    $("#listing tbody").innerHTML = rows.map((r) => {
      const tags = [
        r.indent ? `<span class="badge b-purple">Indent</span>` : "",
        r.cek || r.cekNote ? `<span class="badge b-yellow">Perlu cek</span>` : "",
        r.double ? `<span class="badge b-red" title="${esc(r.dbl.join("\n"))}">⚠ Double?</span>` : "",
        r.konsi ? `<span class="badge b-teal" title="Unit dari stok konsinyasi / cabang">Konsi</span>` : "",
        r.cancelHint ? `<span class="badge b-gray" title="Ada kata cancel di data. Buka View → ⛔ Cancel PO untuk menyelesaikan">Cancel?</span>` : "",
      ].join("");
      const prog = [r.progres, r.notes].filter((v) => !blank(v)).join(" · ");
      const docOrange = r.aktif && (r.noCos || r.noGp || r.noPosting);
      return `<tr class="${r.double && !r.tone ? "row-dbl" : r.tone}" data-id="${r.id}">
        <td class="c-date">${r.request_date ? fmtDateShort(r.request_date) : `<span class="missing">–</span>`}</td>
        <td class="c-by"><span class="ell" title="${esc(r.request_by)}">${blank(r.request_by) ? dash : esc(r.request_by)}</span></td>
        <td class="po c-po"><span class="ell" title="${esc(r.no_po)}">${r.noPo ? `<span class="missing">Belum ada</span>` : esc(r.no_po)}</span></td>
        <td class="c-cust"><span class="ell" title="${esc(r.customer)}">${blank(r.customer) ? dash : esc(r.customer)}</span>
            <span class="ell sub2" title="${esc(r.project)}">${esc(r.project || "")}</span></td>
        <td class="c-docs ${docOrange ? "cell-orange" : ""}">
            <span class="ell" title="COS ${esc(r.cos)}${r.posting_cos ? ` · posting ${esc(r.posting_cos)}` : ""}">${r.noCos ? `<span class="missing">COS belum</span>` : esc(r.cos)}</span>
            <span class="ell sub2" title="No. GP ${esc(r.no_gp)}">${r.noGp ? `<span class="missing">GP belum</span>` : `GP ${esc(r.no_gp)}`}</span></td>
        <td class="c-prog"><div class="clip2" title="${esc(prog)}">${prog ? esc(prog) : dash}</div></td>
        ${r.konsi ? `<td class="c-target" title="PO konsi: unit sudah di cabang, tanpa countdown kirim. COS & posting COS input manual maks. ${SLA_COS_KONSI} hari kerja"><span class="sub2">Konsi · tanpa kirim</span>${r.konsiCos ? `<div>${konsiBadge(r)}</div>` : r.aktif ? `<div><span class="badge b-green">COS lengkap</span></div>` : ""}</td>` : `<td class="c-target" title="${r.targetAuto ? `Otomatis: Request date + ${SLA_HARI_KERJA} hari kerja` : r.tunda ? `Ditunda: ${esc(r.alasan_tunda)}` : "Target manual"}">${r.target ? fmtDateShort(r.target) : dash}${r.targetAuto ? `<span class="sub2"> auto</span>` : ""}${r.kirim ? `<div>${kirimBadge(r)}${r.tunda ? ` <span class="badge b-purple">Ditunda</span>` : ""}</div>` : ""}${r.terkirim ? `<div><span class="badge b-green">✔ Terkirim</span></div>` : ""}${!blank(r.rencana_kirim) && !r.terkirim ? `<span class="ell sub2" title="Rencana kirim: ${esc(r.rencana_kirim)}">${esc(r.rencana_kirim)}</span>` : ""}${!blank(r.bast) ? `<span class="ell sub2" title="BAST">BAST ${/^\d{4}-\d{2}-\d{2}$/.test(r.bast) ? fmtDateShort(r.bast) : esc(r.bast)}</span>` : ""}</td>`}
        <td class="c-status"><span class="badge ${STATUS[r.status].badge}">${r.status}</span>${tags ? `<div class="tags">${tags}</div>` : ""}</td>
        <td class="num c-age ${r.age > 30 ? "age-old" : ""}">${r.age != null ? `${r.age}hr` : dash}</td>
        <td class="no-print"><div class="acts">
          <button class="act view" data-act="view" title="View">${ICON.view}</button>
          <button class="act edit" data-act="edit" title="Edit">${ICON.edit}</button>
          ${isAdmin ? `<button class="act del" data-act="del" title="Hapus">${ICON.del}</button>` : ""}
        </div></td>
      </tr>`;
    }).join("");
    $$("#listing thead th").forEach((th) => {
      th.classList.remove("sorted-asc", "sorted-desc");
      if (th.dataset.sort === state.sort.key) th.classList.add(`sorted-${state.sort.dir}`);
    });
  }

  function renderPrintMeta(rows) {
    const parts = [];
    parts.push(`Tampilan: ${{ aktif: "PO aktif", all: "Semua PO", selesai: "PO selesai", canceled: "PO canceled" }[state.view]}`);
    if (state.status) parts.push(`Status: ${state.status}`);
    if (state.by) parts.push(`Request by: ${state.by}`);
    if (state.customer) parts.push(`Customer: ${state.customer}`);
    if (state.month) { const [y, m] = state.month.split("-"); parts.push(`Bulan: ${MONTHS[+m - 1]} ${y}`); }
    if (state.from || state.to) parts.push(`Tanggal: ${state.from ? fmtDate(state.from) : "…"} s/d ${state.to ? fmtDate(state.to) : "…"}`);
    if (state.kirim) parts.push(`Kirim: ${KIRIM[state.kirim].label}`);
    const flagNames = { noCos: "Belum ada COS", noPosting: "Belum posting COS", noGp: "Belum ada No. GP", indent: "Unit indent", cek: "Perlu cek", old: "Umur > 30 hari" };
    state.flags.forEach((f) => parts.push(flagNames[f]));
    if (state.q) parts.push(`Cari: "${state.q}"`);
    $("#printMeta").textContent = `${parts.join(" · ")} — ${rows.length} PO · dicetak ${fmtDateTime(new Date().toISOString())}`;
  }

  // =====================================================================
  // CONTROLS
  // =====================================================================
  function buildOptions() {
    const uniq = (f) => [...new Set(state.rows.map(f).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    fill("#fStatus", Object.keys(STATUS), "Semua status");
    fill("#fBy", uniq((r) => r.request_by || "(kosong)"), "Semua request by");
    fill("#fCustomer", uniq((r) => r.customer), "Semua customer");
    const months = [...new Set(state.rows.map((r) => r.month).filter(Boolean))].sort().reverse();
    $("#fMonth").innerHTML = `<option value="">Semua bulan</option>` +
      months.map((m) => { const [y, mm] = m.split("-"); return `<option value="${m}">${MONTHS[+mm - 1]} ${y}</option>`; }).join("");
    $("#dlBy").innerHTML = uniq((r) => r.request_by).map((v) => `<option value="${esc(v)}">`).join("");
    $("#dlCustomer").innerHTML = uniq((r) => r.customer).map((v) => `<option value="${esc(v)}">`).join("");
  }
  function fill(sel, values, allLabel) {
    $(sel).innerHTML = `<option value="">${allLabel}</option>` + values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
  }

  function syncControls() {
    $("#q").value = state.q;
    $("#fView").value = state.view;
    $("#fStatus").value = state.status;
    $("#fBy").value = state.by;
    $("#fCustomer").value = state.customer;
    $("#fMonth").value = state.month;
    $("#fFrom").value = state.from;
    $("#fTo").value = state.to;
    $("#fKirim").value = state.kirim;
    $$("#flagChips [data-flag]").forEach((b) => b.classList.toggle("on", state.flags.has(b.dataset.flag)));
    $$(".tab").forEach((t) => t.classList.toggle("on", t.dataset.tab === state.tab));
    $("#paneList").hidden = state.tab !== "list";
    $("#paneAnalytics").hidden = state.tab !== "analytics";
    $("#legendList").hidden = state.tab !== "list" || !secOn("legend");
    saveState();
  }

  function resetFilters(doRender = true) {
    Object.assign(state, { view: "aktif", q: "", status: "", by: "", customer: "", month: "", from: "", to: "", kirim: "" });
    state.flags.clear();
    if (doRender) render();
  }

  function bind() {
    let t;
    $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value; render(); }, 150); });
    $("#fView").addEventListener("change", (e) => { state.view = e.target.value; render(); });
    $("#fStatus").addEventListener("change", (e) => {
      state.status = e.target.value;
      if ((state.status === "Selesai" || state.status === "Canceled") && state.view === "aktif") state.view = "all";
      render();
    });
    $("#fBy").addEventListener("change", (e) => { state.by = e.target.value; render(); });
    $("#fCustomer").addEventListener("change", (e) => { state.customer = e.target.value; render(); });
    $("#fMonth").addEventListener("change", (e) => { state.month = e.target.value; render(); });
    $("#fFrom").addEventListener("change", (e) => { state.from = e.target.value; render(); });
    $("#fTo").addEventListener("change", (e) => { state.to = e.target.value; render(); });
    $$("#flagChips [data-flag]").forEach((b) => b.addEventListener("click", () => {
      const f = b.dataset.flag;
      state.flags.has(f) ? state.flags.delete(f) : state.flags.add(f);
      render();
    }));
    $("#btnReset").addEventListener("click", () => resetFilters());
    $("#kpis").addEventListener("click", (e) => { const k = e.target.closest("[data-kpi]"); if (k) applyKpi(k.dataset.kpi); });
    $$(".tab").forEach((tb) => tb.addEventListener("click", () => { state.tab = tb.dataset.tab; render(); }));

    $("#fKirim").addEventListener("change", (e) => {
      state.kirim = e.target.value;
      if (state.kirim) { state.view = "aktif"; state.tab = "list"; state.sort = { key: "target", dir: "asc" }; }
      render();
    });

    $$("#listing thead th[data-sort]").forEach((th) => th.addEventListener("click", () => {
      const key = th.dataset.sort;
      state.sort = { key, dir: state.sort.key === key && state.sort.dir === "asc" ? "desc" : "asc" };
      renderTable(sorted(filtered()));
      saveState();
    }));
    $("#listing tbody").addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-id]"); if (!tr) return;
      const id = +tr.dataset.id;
      const act = e.target.closest("[data-act]")?.dataset.act || "view";
      if (act === "edit") openForm(id);
      else if (act === "del") deletePo(id);
      else openDrawer(id);
    });

    $("#drawer").addEventListener("click", (e) => { if (e.target.id === "drawer") closeDrawer(); });
    $("#drawerClose").addEventListener("click", closeDrawer);
    $("#drawerBody").addEventListener("click", (e) => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      const id = +b.dataset.id;
      if (b.dataset.act === "open") { openDrawer(id); return; }
      if (b.dataset.act === "dblok") { toggleDoubleOk(id); return; }
      if (b.dataset.act === "cosbaru" || b.dataset.act === "lepas") { docAction(b.dataset.act, id); return; }
      if (b.dataset.act === "cancel" || b.dataset.act === "uncancel") { setCancel(id, b.dataset.act === "cancel"); return; }
      closeDrawer();
      if (b.dataset.act === "edit") openForm(id); else deletePo(id);
    });

    // modal GP (.gp-modal) mengatur tutupnya sendiri (form GP menanyakan simpan draft dulu)
    $$(".modal:not(.gp-modal)").forEach((m) => {
      m.addEventListener("click", (e) => { if (e.target === m || e.target.closest("[data-close]")) m.hidden = true; });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { closeDrawer(); $$(".modal:not(.gp-modal)").forEach((m) => (m.hidden = true)); }
      const tag = document.activeElement?.tagName;
      if (e.key === "/" && !$("#layout").hidden && !$("#shell").hidden && !["INPUT", "TEXTAREA", "SELECT"].includes(tag)) { e.preventDefault(); $("#q").focus(); }
    });

    $("#btnAdd").addEventListener("click", () => openForm(null));
    $("#poForm").addEventListener("submit", savePo);
    $("#btnPrint").addEventListener("click", () => { renderPrintMeta(filtered()); window.print(); });
    $("#btnCsv").addEventListener("click", exportCsv);
    $("#btnRefresh").addEventListener("click", load);
    $("#btnPass").addEventListener("click", openPass);
    $("#passForm").addEventListener("submit", savePass);
    $("#pendingBannerBtn").addEventListener("click", () => window.WM.setModule?.("admin"));
  }

  // ---------- View ----------
  function openDrawer(id) {
    const r = state.rows.find((x) => x.id === id);
    if (!r) return;
    const f = (label, v) => `<dt>${label}</dt><dd>${blank(v) ? dash : esc(v)}</dd>`;
    $("#drawerBody").innerHTML = `
      <h2>${esc(r.no_po || "No PO belum ada")}</h2>
      <span class="badge ${STATUS[r.status].badge}">${r.status}</span>
      ${kirimBadge(r)}${konsiBadge(r)}
      ${r.konsi ? `<span class="badge b-teal">Konsi</span>` : ""}
      ${r.indent ? `<span class="badge b-purple">Indent</span>` : ""}
      ${r.cek || r.cekNote ? `<span class="badge b-yellow">Perlu cek</span>` : ""}
      ${r.double ? `<span class="badge b-red">⚠ Kemungkinan double</span>` : ""}
      ${r.cancelFlag ? `<div class="info-box gray"><strong>⛔ PO dibatalkan</strong>${r.canceled_at ? ` · ${fmtDateTime(r.canceled_at)}` : ""}<div>${esc(r.alasan_cancel || "–")}</div></div>` : ""}
      ${r.cancelHint ? `<div class="info-box gray">Ada kata <strong>cancel</strong> di data PO ini. Bila memang batal, klik <strong>⛔ Cancel PO</strong> agar PO selesai &amp; hilang dari tampilan aktif.</div>` : ""}
      ${r.konsi && r.aktif ? `<div class="info-box teal"><strong>PO konsinyasi</strong> – unit sudah terjual dari stok konsi / cabang, tidak ada pengiriman.
        COS auto posting, nomor COS tidak dikirim lewat email → isi <strong>COS</strong> &amp; <strong>posting COS</strong> manual${r.konsiTarget ? ` (target ${fmtDate(r.konsiTarget)})` : ""}.
        <ul class="konsi-cek">
          <li class="${r.noCos ? "" : "ok"}">COS ${r.noCos ? "belum diinput" : esc(r.cos)}</li>
          <li class="${r.noPosting ? "" : "ok"}">Posting COS ${r.noPosting ? "belum diinput" : esc(r.posting_cos)}</li>
          <li class="${r.noGp ? "" : "ok"}">No. GP ${r.noGp ? "belum ada" : esc(r.no_gp)}</li>
        </ul>
        <span class="hint">Cek juga: SN unit sesuai stok konsi cabang &amp; perlu tidaknya replenish stok konsi.</span></div>` : ""}
      ${r.dbl.length ? `<div class="dbl-box">
        <h4>${r.cek_double_ok ? "✔ Sudah dicek: bukan double" : "⚠ Kemungkinan COS / PO double"}</h4>
        <ul>${r.dbl.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
        ${[...r.dblWith].length ? `<div>Lihat: ${[...r.dblWith].map((oid) => { const o = state.rows.find((x) => x.id === oid); return o ? `<button class="link" data-act="open" data-id="${o.id}">${esc(o.no_po || "#" + o.id)}${o.request_date ? ` (${fmtDateShort(o.request_date)})` : ""}</button>` : ""; }).join(" · ")}</div>` : ""}
        <div class="drawer-actions small">
          ${r.cosToks.length > 1 || r.postToks.length > 1 ? `<button class="btn primary" data-act="cosbaru" data-id="${r.id}" title="Simpan nomor COS / posting terbaru, nomor lama dipindah ke notes">↻ Pakai COS terbaru (${esc((r.cosToks.length > 1 ? r.cosToks : r.postToks).slice(-1)[0])})</button>` : ""}
          ${newestShared(r) ? `<button class="btn primary" data-act="lepas" data-id="${newestShared(r).id}" title="Nomor COS dipakai ulang: PO terbaru memakai nomor ini, nomor dilepas dari PO lama (dicatat di notes)">↻ Update data lama: COS milik PO terbaru (${esc(newestShared(r).no_po || "#" + newestShared(r).id)})</button>` : ""}
          <button class="btn light" data-act="dblok" data-id="${r.id}">${r.cek_double_ok ? "↺ Tampilkan peringatan lagi" : "✔ Sudah dicek, bukan double"}</button>
        </div>
      </div>` : ""}
      <dl>
        ${f("Request date", r.request_date ? fmtDate(r.request_date) : "")}
        ${f("Request by", r.request_by)}
        ${f("Customer", r.customer)}
        ${f("Project", r.project)}
        ${f("Details", r.details)}
        ${f("COS", r.cos)}
        ${f("Nomor posting COS", r.posting_cos)}
        ${f("No. GP", r.no_gp)}
        ${r.konsi ? f("Pengiriman", "Tidak ada (unit dari stok konsi / cabang)") : f("Target kirim", r.target ? `${fmtDate(r.target)}${r.targetAuto ? ` (otomatis, ${SLA_HARI_KERJA} hari kerja)` : " (manual)"}${r.kirim ? ` · ${kirimText(r)}` : ""}` : "")}
        ${r.konsi ? "" : f("Rencana / status kirim", r.rencana_kirim)}
        ${r.konsi ? "" : f("Terkirim", r.terkirim ? "✔ Sudah terkirim / jasa selesai" : "Belum")}
        ${f("BAST", r.bast && /^\d{4}-\d{2}-\d{2}$/.test(r.bast) ? fmtDate(r.bast) : r.bast)}
        ${f("Estimasi biaya kirim", r.estimasi_biaya_kirim != null ? `Rp ${Number(r.estimasi_biaya_kirim).toLocaleString("id-ID")}` : "")}
        ${r.konsi ? "" : f("Alasan belum bisa kirim", r.alasan_tunda)}
        ${f("Progres / Unit indent", r.progres)}
        ${f("Notes", r.notes)}
        ${f("Jenis PO", r.konsi ? "Konsinyasi (stok konsi / cabang)" : "Reguler")}
        ${f("Ceklis Selesai", r.selesai ? "✔ Selesai (dicentang)" : "Belum")}
        ${f("Umur PO", r.age != null ? `${r.age} hari` : "")}
        ${f("Terakhir diubah", fmtDateTime(r.updated_at))}
      </dl>
      <div class="drawer-actions">
        <button class="btn primary" data-act="edit" data-id="${r.id}">✎ Edit</button>
        ${r.cancelFlag
          ? `<button class="btn light" data-act="uncancel" data-id="${r.id}">↺ Batalkan cancel</button>`
          : `<button class="btn light danger-t" data-act="cancel" data-id="${r.id}" title="PO batal: langsung selesai & hilang dari tampilan aktif">⛔ Cancel PO</button>`}
        ${me?.role === "admin" ? `<button class="btn danger" data-act="del" data-id="${r.id}">🗑 Hapus</button>` : ""}
      </div>`;
    $("#drawer").classList.add("open");
    $("#drawer").setAttribute("aria-hidden", "false");
  }
  function closeDrawer() { $("#drawer").classList.remove("open"); $("#drawer").setAttribute("aria-hidden", "true"); }

  // PO terbaru (request date, lalu id) di antara PO yang memakai COS / posting COS yang sama dengan r
  function newestShared(r) {
    const group = [r, ...[...r.dblWith].map((i) => state.rows.find((x) => x.id === i)).filter(Boolean)]
      .filter((x) => x.cosToks.some((t) => r.cosToks.includes(t)) || x.postToks.some((t) => r.postToks.includes(t)));
    const pos = new Set(group.map((x) => normDoc(x.no_po) || `#${x.id}`));
    if (pos.size < 2) return null;
    return group.sort((a, b) => (a.request_date || "").localeCompare(b.request_date || "") || a.id - b.id).slice(-1)[0];
  }

  async function reloadIds(ids) {
    const { data, error } = await sb.from(CFG.TABLE).select("*").in("id", ids);
    if (error) throw error;
    data.forEach((d) => { const i = state.rows.findIndex((x) => x.id === d.id); if (i >= 0) state.rows[i] = enrich(d); });
    markDoubles(state.rows);
  }

  async function docAction(kind, id) {
    const r = state.rows.find((x) => x.id === id); if (!r) return;
    const affected = [id, ...r.dblWith];
    if (kind === "cosbaru") {
      if (!confirm(`PO ${r.no_po || ""} berisi lebih dari satu nomor COS / posting.\nSimpan nomor TERBARU saja? Nomor lama dipindah ke Notes (dipakai transaksi lain).`)) return;
      const { error } = await sb.rpc("selling_po_cos_terbaru", { p_id: id });
      if (error) return toast(`Gagal: ${authError(error)}`, "err");
    } else {
      if (!confirm(`Nomor COS / posting yang sama dipakai PO terbaru ${r.no_po || "#" + id}.\nLepas nomor itu dari PO lama? (PO lama dicatat di Notes dan kembali "Belum ada COS" bila tidak ada COS lain.)`)) return;
      const { data, error } = await sb.rpc("selling_po_lepas_dok", { p_id: id });
      if (error) return toast(`Gagal: ${authError(error)}`, "err");
      if (!data) toast("Tidak ada PO lama yang perlu diubah.");
    }
    try { await reloadIds([...new Set(affected)]); } catch (e) { return toast(`Gagal memuat ulang: ${authError(e)}`, "err"); }
    render(); openDrawer(id);
    toast("Data diperbarui dengan nomor terbaru.");
  }

  async function setCancel(id, on) {
    const r = state.rows.find((x) => x.id === id); if (!r) return;
    let patch;
    if (on) {
      const alasan = prompt(`Cancel PO ${r.no_po || ""}?\nPO langsung dianggap selesai & hilang dari tampilan aktif.\n\nAlasan cancel:`, "");
      if (alasan === null) return;
      if (!alasan.trim()) return toast("Isi alasan cancel.", "err");
      const tgl = new Date().toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
      patch = { canceled: true, selesai: true, alasan_cancel: alasan.trim(), notes: [r.notes, `[${tgl}] CANCEL oleh ${me?.nama || "-"}: ${alasan.trim()}`].filter((v) => !blank(v)).join("\n") };
    } else {
      if (!confirm(`Aktifkan lagi PO ${r.no_po || ""}? Ceklis Selesai ikut dibuka.`)) return;
      patch = { canceled: false, selesai: false };
    }
    const { data, error } = await sb.from(CFG.TABLE).update(patch).eq("id", id).select().single();
    if (error) return toast(`Gagal: ${/canceled|column/i.test(error.message) ? "kolom cancel belum ada di database (migrasi belum diterapkan)" : authError(error)}`, "err");
    const i = state.rows.findIndex((x) => x.id === id); if (i >= 0) state.rows[i] = enrich(data);
    markDoubles(state.rows);
    render();
    if (on) { closeDrawer(); toast(`PO ${r.no_po || ""} dibatalkan dan disembunyikan dari tampilan aktif.`); }
    else { openDrawer(id); toast("PO aktif lagi."); }
  }

  async function toggleDoubleOk(id) {
    const r = state.rows.find((x) => x.id === id);
    if (!r) return;
    const next = !r.cek_double_ok;
    const ids = [id, ...r.dblWith];
    const names = [...new Set(ids.map((i) => state.rows.find((x) => x.id === i)?.no_po || `#${i}`))].join(", ");
    if (next && !confirm(`Tandai ${ids.length} baris terkait (${names}) sudah dicek dan BUKAN double?\n(mis. 1 PO dikirim bertahap dengan GP berbeda). Peringatannya akan disembunyikan.`)) return;
    const { data, error } = await sb.from(CFG.TABLE).update({ cek_double_ok: next }).in("id", ids).select();
    if (error) return toast(`Gagal: ${authError(error)}`, "err");
    data.forEach((d) => { const i = state.rows.findIndex((x) => x.id === d.id); if (i >= 0) state.rows[i] = enrich(d); });
    render();
    openDrawer(id);
    toast(next ? "Ditandai bukan double." : "Peringatan double ditampilkan lagi.");
  }

  // ---------- Tambah / Edit ----------
  function openForm(id) {
    editingId = id;
    const r = id ? state.rows.find((x) => x.id === id) : null;
    const form = $("#poForm");
    form.reset();
    FIELDS.forEach((k) => {
      const el = form.elements[k];
      if (!el) return;
      if (el.type === "checkbox") el.checked = !!r?.[k];
      else el.value = r ? (r[k] ?? "") : (k === "request_date" ? isoToday() : "");
    });
    $("#poModalTitle").textContent = r ? `Edit PO ${r.no_po || ""}`.trim() : "Tambah PO";
    msg("#poMsg", "");
    $("#poModal").hidden = false;
    setTimeout(() => form.elements[r ? "target_kirim" : "no_po"].focus(), 0);
  }

  async function savePo(e) {
    e.preventDefault();
    const form = $("#poForm");
    const rec = {};
    FIELDS.forEach((k) => {
      const el = form.elements[k];
      if (el.type === "checkbox") rec[k] = el.checked;
      else { const v = el.value.trim(); rec[k] = v === "" ? null : v; }
    });
    if (!rec.no_po && !rec.customer) return msg("#poMsg", "Isi minimal No PO atau Customer.");
    if (state.rows.length && !("konsi" in state.rows[0])) delete rec.konsi; // migrasi konsi belum diterapkan
    if (rec.estimasi_biaya_kirim != null) {
      const n = Number(String(rec.estimasi_biaya_kirim).replace(/[^\d,]/g, "").replace(",", "."));
      if (!Number.isFinite(n)) return msg("#poMsg", "Estimasi biaya kirim harus angka, mis. 350000.");
      rec.estimasi_biaya_kirim = n;
    }
    const auto = rec.request_date ? addWorkdays(rec.request_date, SLA_HARI_KERJA) : null;
    if (!rec.konsi && rec.target_kirim && auto && rec.target_kirim > auto && !rec.alasan_tunda && !rec.rencana_kirim) {
      return msg("#poMsg", `Target kirim melewati ${SLA_HARI_KERJA} hari kerja (maks. ${fmtDate(auto)}). Isi "Alasan belum bisa dikirim".`);
    }
    if (rec.selesai && (!rec.no_po || !rec.cos || !rec.no_gp)) {
      if (!confirm("No PO / COS / No. GP belum lengkap. Tetap centang Selesai? (PO akan tampil merah: Dicentang belum lengkap)")) return;
    }
    const clash = [];
    const others = state.rows.filter((x) => x.id !== editingId);
    if (rec.no_po) {
      const same = others.filter((x) => !x.noPo && normDoc(x.no_po) === normDoc(rec.no_po));
      if (same.length) clash.push(`No PO ${rec.no_po} sudah ada (${same.map((x) => `COS ${x.cos || "–"}, ${x.request_date ? fmtDate(x.request_date) : "tanpa tanggal"}`).join("; ")})`);
    }
    const cosToks = docTokens(rec.cos, COS_RE);
    if (cosToks.length > 1) clash.push(`Kolom COS berisi ${cosToks.length} nomor: ${cosToks.join(", ")}`);
    for (const t of cosToks) {
      const used = others.filter((x) => x.cosToks?.includes(t) && normDoc(x.no_po) !== normDoc(rec.no_po));
      if (used.length) clash.push(`COS ${t} sudah dipakai PO ${used.map((x) => `${x.no_po || "(tanpa No PO)"} – ${x.customer || ""}`).join("; ")}`);
    }
    if (clash.length && !confirm(`⚠ Kemungkinan double:\n- ${clash.join("\n- ")}\n\nCek lagi sebelum menyimpan. Tetap simpan?`)) return;
    const btn = $("#poSave"); btn.disabled = true;
    const wasEdit = !!editingId;
    const q = wasEdit
      ? sb.from(CFG.TABLE).update(rec).eq("id", editingId).select().single()
      : sb.from(CFG.TABLE).insert(rec).select().single();
    const { data, error } = await q;
    btn.disabled = false;
    if (error) return msg("#poMsg", `Gagal menyimpan: ${authError(error)}`);
    const row = enrich(data);
    const i = state.rows.findIndex((x) => x.id === row.id);
    if (i >= 0) state.rows[i] = row; else state.rows.push(row);
    $("#poModal").hidden = true;
    buildOptions();
    render();
    toast(wasEdit ? "PO berhasil diperbarui." : "PO baru berhasil ditambahkan.");
  }

  async function deletePo(id) {
    const r = state.rows.find((x) => x.id === id);
    if (!r || me?.role !== "admin") return;
    if (!confirm(`Hapus PO ${r.no_po || "(tanpa No PO)"} – ${r.customer || ""}?\nData yang dihapus tidak bisa dikembalikan.`)) return;
    const { data, error } = await sb.from(CFG.TABLE).delete().eq("id", id).select("id");
    if (error) return toast(`Gagal menghapus: ${authError(error)}`, "err");
    if (!data?.length) return toast("PO tidak terhapus (tidak ada izin atau sudah dihapus).", "err");
    state.rows = state.rows.filter((x) => x.id !== id);
    buildOptions();
    render();
    toast("PO dihapus.");
  }

  // ---------- Ganti password (semua pengguna) ----------
  async function openPass() {
    $("#passForm").reset();
    msg("#passMsg", "");
    const { data } = await sb.auth.getUser();
    const email = data?.user?.email || "";
    const uname = me?.username;
    $("#passWho").textContent = `Akun: ${uname ? `${uname} (login dengan username)` : email}`;
    $("#passModal").hidden = false;
    setTimeout(() => $("#passForm").elements.old.focus(), 0);
  }

  async function savePass(e) {
    e.preventDefault();
    const f = $("#passForm").elements;
    const oldP = f.old.value, p1 = f.new1.value, p2 = f.new2.value;
    if (!oldP || !p1) return msg("#passMsg", "Isi password sekarang dan password baru.");
    if (p1.length < 8 || !/[A-Za-z]/.test(p1) || !/[0-9]/.test(p1)) return msg("#passMsg", "Password baru minimal 8 karakter dan harus berisi huruf dan angka.");
    if (p1 !== p2) return msg("#passMsg", "Ulangi password baru tidak sama.");
    if (p1 === oldP) return msg("#passMsg", "Password baru harus berbeda dari password sekarang.");
    const btn = $("#passSave"); btn.disabled = true;
    const { data: u } = await sb.auth.getUser();
    // pastikan password sekarang benar sebelum mengganti
    const { error: e1 } = await sb.auth.signInWithPassword({ email: u?.user?.email, password: oldP });
    if (e1) { btn.disabled = false; return msg("#passMsg", /invalid login/i.test(e1.message) ? "Password sekarang salah." : authError(e1)); }
    const { error: e2 } = await sb.auth.updateUser({ password: p1 });
    btn.disabled = false;
    if (e2) return msg("#passMsg", authError(e2));
    $("#passModal").hidden = true;
    toast("Password berhasil diganti. Gunakan password baru saat Sign in berikutnya.");
  }

  // ---------- Pengguna (admin) ----------
  let pendingTimer;
  async function refreshPendingCount() {
    if (me?.role !== "admin") return;
    const { count } = await sb.from("profiles").select("id", { count: "exact", head: true }).eq("status", "pending");
    $("#pendingCount").hidden = !count;
    $("#pendingCount").textContent = count || "";
    $("#pendingBanner").hidden = !count;
    $("#pendingBannerText").textContent = count ? `${count} akun baru menunggu persetujuan Anda.` : "";
  }

  // ---------- CSV ----------
  // ---------- Laporan Excel ----------
  // Library SheetJS dimuat hanya saat tombol Excel diklik.
  const XLSX_SRC = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
  let xlsxLoading = null;
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    xlsxLoading = xlsxLoading || new Promise((resolve, reject) => {
      const sc = document.createElement("script");
      sc.src = XLSX_SRC;
      sc.onload = () => resolve(window.XLSX);
      sc.onerror = () => { xlsxLoading = null; reject(new Error("Library Excel gagal dimuat. Cek koneksi internet lalu coba lagi.")); };
      document.head.appendChild(sc);
    });
    return xlsxLoading;
  }
  const excelSerial = (iso) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / DAY; };
  // sheets: [{ name, title, cols: [[key, label, { type: "date" | "num", w }]], rows, get(r, key) }]
  async function exportXlsx(filename, sheets) {
    let X;
    try { X = await loadXlsx(); } catch (err) { toast(err.message, "err"); return; }
    const wb = X.utils.book_new();
    for (const sh of sheets) {
      const head = sh.cols.map((c) => c[1]);
      const body = sh.rows.map((r) => sh.cols.map(([k, , o]) => {
        let v = sh.get ? sh.get(r, k) : r[k];
        if (v == null || v === "") return null;
        if (o?.type === "date") return typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? excelSerial(v) : v;
        if (typeof v === "boolean") return v ? "Ya" : "";
        return v;
      }));
      const top = sh.title ? [[sh.title], []] : [];
      const ws = X.utils.aoa_to_sheet([...top, head, ...body]);
      const hr = top.length;
      sh.cols.forEach(([, , o], c) => {
        if (o?.type !== "date") return;
        for (let i = 0; i < body.length; i++) {
          const cell = ws[X.utils.encode_cell({ r: hr + 1 + i, c })];
          if (cell && cell.t === "n") cell.z = "d mmm yyyy";
        }
      });
      ws["!cols"] = sh.cols.map(([, label, o], c) => ({
        wch: o?.w || Math.min(48, Math.max(label.length + 2, o?.type === "date" ? 12 : 6,
          ...body.slice(0, 300).map((row) => String(row[c] ?? "").length + 1))),
      }));
      ws["!autofilter"] = { ref: X.utils.encode_range({ s: { r: hr, c: 0 }, e: { r: hr + Math.max(body.length, 1), c: head.length - 1 } }) };
      X.utils.book_append_sheet(wb, ws, sh.name.slice(0, 31));
    }
    X.writeFile(wb, filename);
  }

  function exportCsv() {
    markDoubles(state.rows);
    const rows = sorted(filtered());
    const D = { type: "date" };
    const cols = [
      ["request_date", "Request Date", D], ["request_by", "Request by"], ["no_po", "No PO"], ["customer", "Customer"],
      ["project", "Project"], ["details", "Details", { w: 40 }], ["cos", "COS"], ["posting_cos", "Nomor Posting COS"],
      ["no_gp", "No. GP"], ["target", "Target kirim", D], ["targetSrc", "Sumber target"], ["kirimText", "Reminder kirim"], ["rencana_kirim", "Rencana / status kirim"],
      ["terkirimTxt", "Terkirim"], ["bast", "BAST"], ["estimasi_biaya_kirim", "Estimasi biaya kirim", { type: "num" }], ["alasan_tunda", "Alasan belum bisa kirim"],
      ["progres", "Progres / Unit indent", { w: 40 }], ["notes", "Notes", { w: 40 }],
      ["selesai", "Selesai (Admin)"], ["status", "Status"], ["age", "Umur (hari)"], ["dblText", "⚠ Kemungkinan double", { w: 60 }],
    ];
    const get = (r, k) => (k === "selesai" ? (r.selesai ? "Ya" : "Tidak") : k === "kirimText" ? kirimText(r) : k === "terkirimTxt" ? (r.terkirim ? "Ya" : "")
      : k === "estimasi_biaya_kirim" ? (r.estimasi_biaya_kirim == null ? null : Number(r.estimasi_biaya_kirim))
      : k === "targetSrc" ? (r.target ? (r.targetAuto ? "Otomatis 5 hari kerja" : "Manual") : "")
      : k === "dblText" ? (r.double ? r.dbl.join(" | ") : r.dbl.length ? "Sudah dicek, bukan double" : "") : r[k]);
    renderPrintMeta(rows);
    const filt = ($("#printMeta")?.textContent || "").split(" — ")[0].trim();
    const stamp = `diekspor ${fmtDateTime(new Date().toISOString())} oleh ${me?.nama || me?.username || "-"}`;
    const dbl = state.rows.filter((r) => r.dbl.length).sort((a, b) => normDoc(a.no_po).localeCompare(normDoc(b.no_po)));
    exportXlsx(`selling-po-${isoToday()}.xlsx`, [
      { name: "Selling PO", title: `Selling PO – ${rows.length} PO · ${stamp}${filt ? ` · ${filt}` : ""}`, cols, rows, get },
      {
        name: "Cek Double", title: `Kemungkinan COS / PO double – ${dbl.filter((r) => r.double).length} perlu dicek · ${stamp}`,
        cols: [["no_po", "No PO"], ["customer", "Customer"], ["request_date", "Request Date", D], ["cos", "COS"], ["posting_cos", "Posting COS"],
          ["no_gp", "No. GP"], ["selesai", "Selesai (Admin)"], ["dblText", "Peringatan", { w: 80 }], ["cekOk", "Sudah dicek admin"]],
        rows: dbl,
        get: (r, k) => (k === "dblText" ? r.dbl.join(" | ") : k === "cekOk" ? (r.cek_double_ok ? "Ya, bukan double" : "Belum") : k === "selesai" ? (r.selesai ? "Ya" : "Tidak") : r[k]),
      },
    ]);
  }

  // ---------- Utils ----------
  let toastTimer;
  function toast(text, kind = "") {
    const el = $("#toast");
    el.textContent = text;
    el.className = `toast ${kind}`;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), kind === "err" ? 6000 : 3500);
  }
  function countBy(rows, f) { return rows.reduce((m, r) => { const k = f(r); m[k] = (m[k] || 0) + 1; return m; }, {}); }
  function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
  function isoToday() { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; }
  function fmtDate(iso) { const [y, m, d] = iso.slice(0, 10).split("-"); return `${+d} ${MONTHS[+m - 1]} ${y}`; }
  function fmtDateShort(iso) { const [y, m, d] = iso.slice(0, 10).split("-"); return `${+d} ${MONTHS[+m - 1]} ${y.slice(2)}`; }
  function fmtDateTime(iso) {
    if (!iso) return "–";
    const d = new Date(iso);
    return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function saveState() {
    try {
      localStorage.setItem("wm-selling-po", JSON.stringify({ ...state, rows: undefined, flags: [...state.flags] }));
    } catch (_) { /* abaikan */ }
  }
  function restoreState() {
    try {
      const s = JSON.parse(localStorage.getItem("wm-selling-po") || "null");
      if (!s) return;
      ["view", "status", "by", "customer", "month", "from", "to", "sort", "kirim", "tab"].forEach((k) => { if (s[k] !== undefined) state[k] = s[k]; });
      state.flags = new Set(s.flags || []);
    } catch (_) { /* abaikan */ }
  }

  // ---------- Pilihan tampilan (kolom & bagian dashboard), per browser ----------
  const VIEW_KEY = "wm-view";
  const VIEW_COLS = [
    ["date", "Request date"], ["by", "Request by"], ["po", "No PO", true], ["cust", "Customer / Project"],
    ["docs", "COS / No. GP"], ["prog", "Progres / Notes"], ["target", "Target kirim"],
    ["status", "Status"], ["age", "Umur"],
  ];
  const VIEW_SECS = [
    ["kpi", "Kotak KPI"], ["filters", "Filter & pencarian"], ["legend", "Legenda warna"],
  ];
  let view = { cols: {}, secs: {} };
  function loadView() {
    try { const v = JSON.parse(localStorage.getItem(VIEW_KEY) || "null"); if (v) view = { cols: v.cols || {}, secs: v.secs || {} }; } catch (_) { /* abaikan */ }
  }
  function saveView() { try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch (_) { /* abaikan */ } }
  // Semua kolom default tampil (panel kanan sudah dihapus, kolom Progres/Notes muat di layar laptop)
  const colOn = (k) => (k in view.cols ? view.cols[k] : true);
  const secOn = (k) => (k in view.secs ? view.secs[k] : true);

  function applyView() {
    let css = "";
    VIEW_COLS.forEach(([k]) => {
      if (!(k in view.cols)) return;
      css += view.cols[k]
        ? `.listing td.c-${k}, .listing th.c-${k} { display: table-cell !important; } .listing col.c-${k} { display: table-column !important; }\n`
        : `.listing .c-${k} { display: none !important; }\n`;
    });
    $("#viewStyle").textContent = css;
    $("#kpis").hidden = !secOn("kpi");
    $("#filtersCard").hidden = !secOn("filters");
    $("#legendList").hidden = !secOn("legend") || state.tab !== "list";
    renderViewMenu();
  }

  function renderViewMenu() {
    const box = (group, [k, label, locked]) => {
      const on = group === "cols" ? colOn(k) : secOn(k);
      return `<label class="check vp-item"><input type="checkbox" data-group="${group}" data-k="${k}" ${on ? "checked" : ""} ${locked ? "disabled" : ""}/> ${label}${locked ? ' <span class="hint">(wajib)</span>' : ""}</label>`;
    };
    $("#vpCols").innerHTML = VIEW_COLS.map((c) => box("cols", c)).join("");
    $("#vpSecs").innerHTML = VIEW_SECS.map((c) => box("secs", c)).join("");
  }

  function bindView() {
    const pop = $("#viewPop"), btn = $("#btnView");
    const close = () => { pop.hidden = true; btn.setAttribute("aria-expanded", "false"); };
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      pop.hidden = !pop.hidden;
      btn.setAttribute("aria-expanded", String(!pop.hidden));
      if (!pop.hidden) renderViewMenu();
    });
    pop.addEventListener("click", (e) => e.stopPropagation());
    document.addEventListener("click", close);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    pop.addEventListener("change", (e) => {
      const i = e.target.closest("input[data-k]"); if (!i) return;
      view[i.dataset.group][i.dataset.k] = i.checked;
      saveView();
      applyView();
    });
    $("#vpReset").addEventListener("click", () => { view = { cols: {}, secs: {} }; saveView(); applyView(); });
  }

  // Dipakai modul lain (purchase.js, tracker.js)
  window.WM = {
    sb, me: () => me, toast, esc, msg, authError, isoToday, fmtDate, fmtDateShort, fmtDateTime, ICON, exportXlsx,
    aksesOf, gpKategori, GP_KATEGORI, AKSES_MODUL, refreshPendingCount, renderWho, FITUR, fiturOn, hiddenFitur,
    loadSelling: () => load(),
    // dipanggil admin.js setelah profil sendiri berubah
    setMe: (p) => { if (me && p && p.id === me.id) { Object.assign(me, p); renderWho(); document.dispatchEvent(new CustomEvent("wm:profile", { detail: me })); } },
  };

  // ---------- Start ----------
  restoreState();
  loadView();
  bindAuth();
  bind();
  bindView();
  applyView();
  sb.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") { showScreen("auth"); showAuthForm("recover"); return; }
    if (event === "SIGNED_OUT") { onSession(null); return; }
    if (event === "INITIAL_SESSION") setTimeout(() => onSession(session), 0);
  });
})();
