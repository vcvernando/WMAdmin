// Perapian tampilan lintas modul:
// - tombol sekunder di header (data-more) masuk menu "⋯ Lainnya"
// - di HP, filter dilipat di balik tombol "Filter (n)"
// - badge peringatan di sidebar
(() => {
  const W = window.WM;
  if (!W) return;
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  // ---------- Menu ⋯ Lainnya ----------
  function moreMenu(group) {
    const items = $$(":scope > [data-more]", group);
    if (!items.length || group.querySelector(".more-wrap")) return;
    const wrap = document.createElement("span");
    wrap.className = "more-wrap";
    wrap.innerHTML = `<button type="button" class="btn ghost more-btn" aria-haspopup="menu" aria-expanded="false" title="Menu lainnya">⋯<span class="more-lbl"> Lainnya</span></button><div class="more-pop" role="menu" hidden></div>`;
    const pop = wrap.lastElementChild;
    let grp = null;
    items.forEach((b) => {
      const g = b.dataset.more;
      if (g && g !== grp) {
        const h = document.createElement("div");
        h.className = "more-h";
        h.textContent = g;
        pop.appendChild(h);
        grp = g;
      }
      b.classList.add("more-item");
      b.setAttribute("role", "menuitem");
      if (b.dataset.ml) b.innerHTML = b.dataset.ml;
      pop.appendChild(b);
    });
    group.appendChild(wrap);
  }
  function syncHeads(pop) {
    $$(".more-h", pop).forEach((h) => {
      let n = h.nextElementSibling, any = false;
      while (n && !n.classList.contains("more-h")) { if (!n.hidden) any = true; n = n.nextElementSibling; }
      h.hidden = !any;
    });
  }
  function closeMenus(except) {
    $$(".more-pop").forEach((p) => {
      if (p === except) return;
      p.hidden = true;
      p.previousElementSibling?.setAttribute("aria-expanded", "false");
    });
  }
  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".more-btn");
    if (btn) {
      const pop = btn.nextElementSibling;
      closeMenus(pop);
      syncHeads(pop);
      pop.hidden = !pop.hidden;
      btn.setAttribute("aria-expanded", String(!pop.hidden));
      return;
    }
    // pilih item / klik di luar => tutup (setelah handler modul berjalan)
    setTimeout(() => closeMenus(), 0);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); });

  // ---------- Filter dilipat di HP ----------
  function activeCount(card) {
    let n = 0;
    $$("select", card).forEach((s) => { if (!s.hidden && !s.disabled && s.selectedIndex > 0) n++; });
    $$("input[type=date]", card).forEach((i) => { if (i.value) n++; });
    n += $$(".chip.on", card).length;
    return n;
  }
  const fltCards = [];
  function filterToggle(card) {
    const row = card.querySelector(".filter-row");
    if (!row || card.classList.contains("has-flt")) return;
    if (!row.querySelector("select") && !card.querySelector(".chips")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn light flt-btn";
    const search = row.querySelector(".search");
    if (search) search.after(btn); else row.prepend(btn);
    card.classList.add("has-flt");
    btn.addEventListener("click", () => { card.classList.toggle("open"); updFlt(); });
    fltCards.push({ card, btn });
  }
  let fltT;
  function updFlt() {
    clearTimeout(fltT);
    fltT = setTimeout(() => fltCards.forEach(({ card, btn }) => {
      const n = activeCount(card);
      btn.innerHTML = `Filter${n ? ` <b class="flt-n">${n}</b>` : ""} <span aria-hidden="true">${card.classList.contains("open") ? "▴" : "▾"}</span>`;
      btn.setAttribute("aria-expanded", String(card.classList.contains("open")));
    }), 30);
  }
  document.addEventListener("click", updFlt);
  document.addEventListener("change", updFlt);

  // ---------- Badge peringatan di sidebar ----------
  W.navBadge = (mod, n, title) => {
    const item = document.querySelector(`#sideNav .sb-item[data-module="${mod}"]`);
    if (!item) return;
    let p = item.querySelector(".nav-warn");
    if (!p) {
      p = document.createElement("span");
      p.className = "pill nav-warn";
      item.appendChild(p);
    }
    p.textContent = n;
    p.title = title || "";
    p.hidden = !n;
  };

  function enhance() {
    $$(".act-group").forEach(moreMenu);
    $$(".card.filters").forEach(filterToggle);
    updFlt();
  }
  W.uiEnhance = enhance;
  enhance();
  document.addEventListener("wm:login", () => setTimeout(enhance, 0));
})();
