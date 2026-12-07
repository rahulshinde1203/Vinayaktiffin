/* Vinayak Tiffin Service — customer page + admin dashboard
   Data lives in Google Sheets through a Google Apps Script web app. */

/* ====== PASTE YOUR APPS SCRIPT WEB APP URL HERE ====== */
const API_URL = "https://script.google.com/macros/s/AKfycbzxxo_yBuzKAe0WlIwJ1TobLTAK_mq8-loAm95zWk5JoQ3AH4rzsS6jWk2Tx44Ipopf/exec";
/* ===================================================== */

(() => {
  "use strict";

  /* ---------- helpers ---------- */
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rupee = (n) => "₹" + Number(n || 0).toLocaleString("en-IN");
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const parse = (s) => { const [y, m, d] = String(s).split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
  const nice = (s, long) => parse(s).toLocaleDateString("en-IN", long ? { weekday: "long", day: "numeric", month: "long" } : { weekday: "short", day: "numeric", month: "short" });
  const time12 = (t) => { const [h, m] = String(t || "21:00").split(":").map(Number); return ((h % 12) || 12) + ":" + pad(m) + (h < 12 ? " am" : " pm"); };
  const store = {
    get(k, s) { try { return (s ? sessionStorage : localStorage).getItem(k) || ""; } catch (e) { return ""; } },
    set(k, v, s) { try { (s ? sessionStorage : localStorage).setItem(k, v); } catch (e) {} },
    del(k, s) { try { (s ? sessionStorage : localStorage).removeItem(k); } catch (e) {} }
  };
  const itemsText = (items) => items.map((i) => esc(i.name) + " × " + i.qty).join(", ");

  async function api(action, data = {}) {
    if (!/^https:\/\/script\.google\.com\//.test(API_URL)) throw new Error("Setup needed: paste the Apps Script URL into script.js.");
    let res;
    try {
      res = await fetch(API_URL, { method: "POST", body: JSON.stringify({ action, ...data }) });
    } catch (e) {
      throw new Error("No internet connection. Please try again.");
    }
    const j = await res.json().catch(() => ({ ok: false, error: "Server error. Please try again." }));
    if (!j.ok) throw new Error(j.error || "Something went wrong.");
    return j.data;
  }

  let toastTimer;
  function toast(msg, err) {
    const t = $("toast");
    t.textContent = msg;
    t.className = "toast show" + (err ? " err" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.className = "toast"), 3200);
  }

  function confirmBox(title, html, yesText) {
    return new Promise((resolve) => {
      $("modal-title").textContent = title;
      $("modal-body").innerHTML = html;
      $("modal-yes").textContent = yesText || "OK";
      $("modal").hidden = false;
      const done = (v) => { $("modal").hidden = true; $("modal-yes").onclick = $("modal-no").onclick = $("modal").onclick = null; resolve(v); };
      $("modal-yes").onclick = () => done(true);
      $("modal-no").onclick = () => done(false);
      $("modal").onclick = (e) => { if (e.target === $("modal")) done(false); };
    });
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("modal").hidden) $("modal-no").click(); });

  async function busy(btn, fn) {
    const label = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spin"></span>';
    try { return await fn(); }
    finally { btn.disabled = false; btn.innerHTML = label; }
  }

  function linesHtml(items, total) {
    return '<ul class="lines">' +
      items.map((i) => `<li><span>${esc(i.name)} × ${i.qty}</span><span>${rupee(i.price * i.qty)}</span></li>`).join("") +
      `<li class="sum"><span>Total · cash on delivery</span><span>${rupee(total)}</span></li></ul>`;
  }

  /* =====================================================
     CUSTOMER
     ===================================================== */
  const C = { cfg: null, qty: {}, current: null, editing: false, mobile: "", looked: "", history: [], cfgReady: null };
  const readJSON = (k) => { try { return JSON.parse(store.get(k) || "null"); } catch (e) { return null; } };

  async function customerInit() {
    $("customer").hidden = false;
    $("c-mobile").value = store.get("vt-mobile");
    $("c-name").value = store.get("vt-name");
    // 1) show the last saved menu instantly (if it is still for tomorrow)
    const cached = readJSON("vt-cfg");
    if (cached && cached.date === addDays(ymd(new Date()), 1)) { C.cfg = cached; showConfig(); }
    // 2) fetch fresh menu; the mobile lookup starts at the same time
    C.cfgReady = api("config");
    checkMobile();
    try {
      C.cfg = await C.cfgReady;
      store.set("vt-cfg", JSON.stringify(C.cfg));
    } catch (e) {
      if (C.cfg) return;
      $("c-when").textContent = "Couldn’t load the menu.";
      $("c-menu").innerHTML = `<div class="empty"><b>Menu not available</b>${esc(e.message)}</div>`;
      return;
    }
    showConfig();
  }

  function showConfig() {
    document.title = C.cfg.name;
    document.querySelectorAll(".brand").forEach((b) => { if (b.closest("#customer")) b.textContent = C.cfg.name; });
    $("c-when").textContent = "Lunch for " + nice(C.cfg.date, true);
    $("c-menu-date").textContent = nice(C.cfg.date);
    const st = $("c-status");
    if (C.cfg.open) { st.textContent = "Order by " + time12(C.cfg.cutoff) + " today"; st.className = "chip"; }
    else { st.textContent = "Orders for tomorrow closed at " + time12(C.cfg.cutoff); st.className = "chip no"; }
    renderMenu();
    if (C.current) renderExisting();
  }

  function renderMenu() {
    if (!C.cfg) return;
    const menu = C.cfg.menu || [];
    if (!menu.length) {
      $("c-menu").innerHTML = '<div class="empty"><b>Menu coming soon</b>Tomorrow’s menu hasn’t been added yet. Please check back later.</div>';
      updateBar();
      return;
    }
    const locked = !C.cfg.open || (C.current && !C.editing);
    $("c-menu").innerHTML = menu.map((m) => {
      const q = C.qty[m.id] || 0;
      return `<div class="dish${q ? " on" : ""}">
        <div><b>${esc(m.name)}</b>${m.description ? `<p>${esc(m.description)}</p>` : ""}<p class="price">${rupee(m.price)}</p></div>
        ${locked ? "" : `<div class="qty">
          <button type="button" data-id="${esc(m.id)}" data-n="-1" aria-label="Remove one ${esc(m.name)}"${q ? "" : " hidden"}>−</button>
          <output>${q || ""}</output>
          <button type="button" class="add" data-id="${esc(m.id)}" data-n="1" aria-label="Add one ${esc(m.name)}">+</button>
        </div>`}
      </div>`;
    }).join("");
    updateBar();
  }

  $("c-menu").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-id]");
    if (!b) return;
    const id = b.dataset.id;
    C.qty[id] = Math.max(0, Math.min(20, (C.qty[id] || 0) + Number(b.dataset.n)));
    renderMenu();
  });

  function chosen() {
    return (C.cfg?.menu || []).filter((m) => C.qty[m.id] > 0).map((m) => ({ id: m.id, name: m.name, price: m.price, qty: C.qty[m.id] }));
  }

  function updateBar() {
    const items = chosen();
    const total = items.reduce((t, i) => t + i.price * i.qty, 0);
    const count = items.reduce((t, i) => t + i.qty, 0);
    const btn = $("c-submit");
    if (C.current && !C.editing) {
      $("c-total").textContent = rupee(C.current.total);
      $("c-count").textContent = "Order placed for tomorrow";
      btn.textContent = "Placed ✓";
      btn.disabled = true;
      return;
    }
    $("c-total").textContent = rupee(total);
    $("c-count").textContent = !C.cfg?.open ? "Ordering closed" : count ? count + " item" + (count > 1 ? "s" : "") : "Choose your tiffin";
    btn.textContent = C.editing ? "Update order" : "Place order";
    btn.disabled = !C.cfg?.open || !count;
  }

  /* mobile lookup */
  $("c-mobile").addEventListener("input", () => {
    const v = $("c-mobile").value.replace(/\D/g, "").slice(0, 10);
    if ($("c-mobile").value !== v) $("c-mobile").value = v;
    checkMobile();
  });

  function checkMobile() {
    const v = $("c-mobile").value;
    const hint = $("c-mobile-hint");
    if (v.length < 10) {
      C.mobile = ""; C.looked = "";
      if (C.current) { C.current = null; C.editing = false; $("c-existing").hidden = true; renderMenu(); }
      $("c-history-card").hidden = true;
      hint.textContent = "We use it to find your order and order history.";
      return;
    }
    if (!/^[6-9]\d{9}$/.test(v)) { hint.textContent = "Please enter a valid 10-digit mobile number."; return; }
    C.mobile = v;
    if (C.looked !== v) lookup();
  }

  function applyLookup(r) {
    if (r.name && !$("c-name").value.trim()) $("c-name").value = r.name;
    C.current = r.current;
    C.history = r.history || [];
    C.editing = false;
    $("c-mobile-hint").textContent = C.history.length ? "Welcome back! Your past orders are below." : "New here? Choose your tiffin below.";
    if (C.cfg) { renderExisting(); renderMenu(); }
    renderHistory(C.history);
  }

  async function lookup() {
    const mobile = C.mobile;
    C.looked = mobile;
    const cached = readJSON("vt-look");
    if (cached && cached.mobile === mobile) applyLookup(cached.r);
    else $("c-mobile-hint").innerHTML = '<span class="spin"></span> Checking your orders…';
    try {
      const r = await api("lookup", { mobile });
      if (C.cfgReady) await C.cfgReady.catch(() => {});
      if (mobile !== C.mobile) return;
      store.set("vt-mobile", mobile);
      store.set("vt-look", JSON.stringify({ mobile, r }));
      applyLookup(r);
    } catch (e) {
      if (mobile === C.mobile) { C.looked = ""; $("c-mobile-hint").textContent = e.message; }
    }
  }

  // update the screen from the server's reply, without asking again
  function afterChange(o) {
    C.qty = {};
    C.history = [o, ...C.history.filter((h) => h.id !== o.id)];
    applyLookup({ current: o.status === "cancelled" ? null : o, history: C.history, name: o.name });
    store.set("vt-look", JSON.stringify({ mobile: C.mobile, r: { current: C.current, history: C.history, name: o.name } }));
  }

  function renderExisting() {
    const box = $("c-existing");
    if (!C.current) { box.hidden = true; return; }
    box.hidden = false;
    $("c-existing-body").innerHTML =
      `<p class="muted">${nice(C.current.date, true)} · Order ${esc(C.current.id)}</p>` + linesHtml(C.current.items, C.current.total) +
      (C.cfg.open ? `<p class="hint">You can change or cancel until ${time12(C.cfg.cutoff)} today.</p>` : `<p class="hint">Ordering is closed, so this order can no longer be changed.</p>`);
    $("c-modify").hidden = $("c-cancel").hidden = !C.cfg.open;
    $("c-modify").textContent = C.editing ? "Keep as it was" : "Modify order";
  }

  function renderHistory(list) {
    const past = list.filter((o) => !C.current || o.id !== C.current.id);
    $("c-history-card").hidden = !past.length;
    $("c-history").innerHTML = past.map((o) => {
      const chip = o.status === "cancelled" ? '<span class="chip no">Cancelled</span>'
        : o.paid ? '<span class="chip ok">Paid</span>' : '<span class="chip">Cash due</span>';
      return `<div class="h-item${o.status === "cancelled" ? " cancelled" : ""}">
        <div class="h-top"><b>${nice(o.date)}</b>${chip}</div>
        <p>${itemsText(o.items)}</p>
        <p><b class="price">${rupee(o.total)}</b></p>
      </div>`;
    }).join("");
  }

  $("c-modify").addEventListener("click", () => {
    C.editing = !C.editing;
    C.qty = {};
    if (C.editing) C.current.items.forEach((i) => (C.qty[i.id] = i.qty));
    renderExisting();
    renderMenu();
    if (C.editing) $("c-menu-card").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  $("c-cancel").addEventListener("click", async () => {
    const ok = await confirmBox("Cancel tomorrow’s order?", linesHtml(C.current.items, C.current.total), "Yes, cancel");
    if (!ok) return;
    try {
      const o = await busy($("c-cancel"), () => api("cancel", { mobile: C.mobile }));
      toast("Your order is cancelled.");
      afterChange(o);
    } catch (e) { toast(e.message, true); }
  });

  $("c-submit").addEventListener("click", async () => {
    const name = $("c-name").value.trim();
    if (!C.mobile) { toast("Please enter your mobile number.", true); $("c-mobile").focus(); return; }
    if (!name) { toast("Please enter your name.", true); $("c-name").focus(); return; }
    const items = chosen();
    if (!items.length) return;
    const total = items.reduce((t, i) => t + i.price * i.qty, 0);
    const ok = await confirmBox(
      (C.editing ? "Update" : "Confirm") + " order for " + nice(C.cfg.date),
      `<p class="muted">${esc(name)} · +91 ${esc(C.mobile)}</p>` + linesHtml(items, total),
      C.editing ? "Update order" : "Place order"
    );
    if (!ok) return;
    try {
      const o = await busy($("c-submit"), () => api("place", { mobile: C.mobile, name, items: items.map((i) => ({ id: i.id, qty: i.qty })) }));
      store.set("vt-name", name);
      toast(C.editing ? "Order updated!" : "Order placed! Pay " + rupee(o.total) + " in cash on delivery.");
      afterChange(o);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) { toast(e.message, true); }
  });

  /* =====================================================
     ADMIN
     ===================================================== */
  const A = { pin: "", info: null, tab: "orders", orders: [] };

  function adminInit() {
    $("admin").hidden = false;
    document.title = "Admin · Vinayak Tiffin";
    const pin = store.get("vt-pin", true);
    if (pin) adminLogin(pin, true);
    else $("a-pin").focus();
  }

  const aapi = (action, data = {}) => api(action, { pin: A.pin, ...data });

  async function adminLogin(pin, silent) {
    try {
      const info = await api("login", { pin });
      A.pin = pin; A.info = info;
      store.set("vt-pin", pin, true);
      $("a-login").hidden = true;
      $("a-app").hidden = false;
      $("a-brand").textContent = info.name;
      $("o-date").value = info.tomorrow;
      $("m-date").value = info.tomorrow;
      $("k-month").value = info.today.slice(0, 7);
      fillSettings();
      showTab("orders");
    } catch (e) {
      store.del("vt-pin", true);
      if (!silent) toast(e.message, true);
      $("a-pin").value = "";
      $("a-pin").focus();
    }
  }

  $("a-login-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button");
    busy(btn, () => adminLogin($("a-pin").value.trim()));
  });

  $("a-logout").addEventListener("click", () => {
    store.del("vt-pin", true);
    A.pin = "";
    $("a-app").hidden = true;
    $("a-login").hidden = false;
    $("a-pin").value = "";
  });

  document.querySelector(".tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]");
    if (b) showTab(b.dataset.tab);
  });

  function showTab(tab) {
    A.tab = tab;
    document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === tab));
    ["orders", "menu", "cash", "settings"].forEach((t) => ($("t-" + t).hidden = t !== tab));
    if (tab === "orders") loadOrders();
    if (tab === "menu") loadMenu();
    if (tab === "cash") loadCash();
    window.scrollTo(0, 0);
  }

  const stat = (label, value, cls) => `<div class="stat ${cls || ""}"><small>${label}</small><b>${value}</b></div>`;

  /* orders */
  async function loadOrders() {
    const date = $("o-date").value;
    $("o-list").innerHTML = '<p class="muted"><span class="spin"></span> Loading orders…</p>';
    try {
      A.orders = await aapi("orders", { date });
      if ($("o-date").value === date) renderOrders();
    } catch (e) {
      $("o-list").innerHTML = `<div class="card empty"><b>Couldn’t load</b>${esc(e.message)}</div>`;
    }
  }

  function renderOrders() {
    const active = A.orders.filter((o) => o.status !== "cancelled");
    const total = active.reduce((t, o) => t + o.total, 0);
    const got = active.filter((o) => o.paid).reduce((t, o) => t + o.total, 0);
    $("o-stats").innerHTML =
      stat("Orders", active.length, "hi") + stat("Total", rupee(total)) +
      stat("Cash received", rupee(got)) + stat("Pending", rupee(total - got), total - got ? "warn" : "");

    const cook = {};
    active.forEach((o) => o.items.forEach((i) => (cook[i.name] = (cook[i.name] || 0) + i.qty)));
    const names = Object.keys(cook);
    $("o-cook").innerHTML = names.length ? names.map((n) => `<span>${esc(n)}<b>× ${cook[n]}</b></span>`).join("") : '<p class="muted">Nothing to cook yet.</p>';

    const list = [...active, ...A.orders.filter((o) => o.status === "cancelled")];
    $("o-list").innerHTML = list.length ? list.map((o) => {
      const cancelled = o.status === "cancelled";
      return `<div class="o-card${cancelled ? " cancelled" : o.paid ? " paid" : ""}">
        <div class="o-head">
          <div><b>${esc(o.name)}</b><a href="tel:+91${esc(o.mobile)}">+91 ${esc(o.mobile)}</a></div>
          ${cancelled ? '<span class="chip no">Cancelled</span>' : o.status === "modified" ? '<span class="chip">Modified</span>' : ""}
        </div>
        <p class="o-items">${itemsText(o.items)}</p>
        <div class="o-foot">
          <span class="amt">${rupee(o.total)}</span>
          ${cancelled ? "" : `<button type="button" class="btn sm pay-btn${o.paid ? " on" : ""}" data-pay="${esc(o.id)}">${o.paid ? "Paid ✓" : "Mark paid"}</button>`}
        </div>
      </div>`;
    }).join("") : '<div class="card empty"><b>No orders yet</b>Orders for this date will show here.</div>';
  }

  $("o-date").addEventListener("change", loadOrders);
  $("o-refresh").addEventListener("click", loadOrders);

  $("o-list").addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-pay]");
    if (!b) return;
    const o = A.orders.find((x) => x.id === b.dataset.pay);
    if (!o) return;
    const next = !o.paid;
    try {
      await busy(b, () => aapi("setPaid", { id: o.id, paid: next }));
      o.paid = next;
      renderOrders();
      toast(next ? rupee(o.total) + " received from " + o.name : "Marked as not paid");
    } catch (err) { toast(err.message, true); }
  });

  /* menu */
  let menuRows = [];

  async function loadMenu(fromDate) {
    const date = fromDate || $("m-date").value;
    $("m-items").innerHTML = '<p class="muted"><span class="spin"></span> Loading menu…</p>';
    try {
      const items = await aapi("getMenu", { date });
      menuRows = fromDate ? items.map((i) => ({ ...i, id: "" })) : items;
      if (!menuRows.length && !fromDate) menuRows = [{ id: "", name: "", description: "", price: "" }];
      renderMenuEditor();
      if (fromDate) toast(items.length ? "Copied " + items.length + " items. Tap Save menu." : "No menu on " + nice(fromDate), !items.length);
    } catch (e) {
      $("m-items").innerHTML = `<p class="muted">${esc(e.message)}</p>`;
    }
  }

  function renderMenuEditor() {
    $("m-items").innerHTML = menuRows.map((m, i) => `<div class="m-item" data-i="${i}">
      <input data-f="name" value="${esc(m.name)}" placeholder="Item name, e.g. Full thali" aria-label="Item name">
      <input data-f="description" class="desc" value="${esc(m.description)}" placeholder="What’s inside (optional)" aria-label="Description">
      <input data-f="price" type="number" inputmode="numeric" min="0" value="${esc(m.price)}" placeholder="₹ Price" aria-label="Price">
      <button type="button" class="m-del" aria-label="Remove item">×</button>
    </div>`).join("") || '<p class="muted">No items. Tap “Add item”.</p>';
  }

  $("m-items").addEventListener("input", (e) => {
    const row = e.target.closest(".m-item");
    if (row) menuRows[row.dataset.i][e.target.dataset.f] = e.target.value;
  });
  $("m-items").addEventListener("click", (e) => {
    if (!e.target.closest(".m-del")) return;
    menuRows.splice(Number(e.target.closest(".m-item").dataset.i), 1);
    renderMenuEditor();
  });
  $("m-add").addEventListener("click", () => {
    menuRows.push({ id: "", name: "", description: "", price: "" });
    renderMenuEditor();
    const inputs = $("m-items").querySelectorAll('input[data-f="name"]');
    inputs[inputs.length - 1].focus();
  });
  $("m-date").addEventListener("change", () => loadMenu());
  $("m-copy").addEventListener("click", () => loadMenu(addDays($("m-date").value, -1)));

  $("m-save").addEventListener("click", async () => {
    const items = menuRows.filter((m) => String(m.name).trim());
    const bad = items.find((m) => m.price === "" || !(Number(m.price) >= 0));
    if (bad) { toast("Add a price for " + bad.name, true); return; }
    try {
      const saved = await busy($("m-save"), () => aapi("saveMenu", { date: $("m-date").value, items }));
      menuRows = saved.length ? saved : [{ id: "", name: "", description: "", price: "" }];
      renderMenuEditor();
      toast("Menu saved for " + nice($("m-date").value));
    } catch (e) { toast(e.message, true); }
  });

  /* cash */
  async function loadCash() {
    const [y, m] = $("k-month").value.split("-").map(Number);
    if (!y) return;
    const from = y + "-" + pad(m) + "-01";
    const to = ymd(new Date(y, m, 0));
    $("k-table").innerHTML = '<tr><td class="muted"><span class="spin"></span> Loading…</td></tr>';
    try {
      const days = await aapi("summary", { from, to });
      const sum = days.reduce((s, d) => ({ orders: s.orders + d.orders, expected: s.expected + d.expected, received: s.received + d.received }), { orders: 0, expected: 0, received: 0 });
      $("k-stats").innerHTML =
        stat("Orders", sum.orders, "hi") + stat("Total sales", rupee(sum.expected)) +
        stat("Cash received", rupee(sum.received)) + stat("Pending", rupee(sum.expected - sum.received), sum.expected - sum.received ? "warn" : "");
      $("k-table").innerHTML = days.length
        ? `<thead><tr><th>Date</th><th>Orders</th><th>Total</th><th>Received</th><th>Pending</th></tr></thead><tbody>` +
          days.map((d) => `<tr><td>${nice(d.date)}</td><td>${d.orders}</td><td>${rupee(d.expected)}</td><td>${rupee(d.received)}</td><td class="${d.pending ? "warn" : ""}">${rupee(d.pending)}</td></tr>`).join("") +
          `</tbody><tfoot><tr><td>Total</td><td>${sum.orders}</td><td>${rupee(sum.expected)}</td><td>${rupee(sum.received)}</td><td class="warn">${rupee(sum.expected - sum.received)}</td></tr></tfoot>`
        : '<tr><td class="muted">No orders in this month.</td></tr>';
    } catch (e) {
      $("k-table").innerHTML = `<tr><td class="muted">${esc(e.message)}</td></tr>`;
    }
  }
  $("k-month").addEventListener("change", loadCash);

  /* settings */
  function fillSettings() {
    $("s-name").value = A.info.name;
    $("s-cutoff").value = A.info.cutoff;
    $("s-pin").value = "";
  }
  $("s-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const newPin = $("s-pin").value.trim();
    if (newPin && !/^\d{4,8}$/.test(newPin)) { toast("PIN must be 4 to 8 digits.", true); return; }
    try {
      const info = await busy(e.target.querySelector("button[type=submit]"), () =>
        aapi("saveSettings", { name: $("s-name").value.trim(), cutoff: $("s-cutoff").value, newPin }));
      A.info = { ...A.info, ...info };
      if (newPin) { A.pin = newPin; store.set("vt-pin", newPin, true); }
      $("a-brand").textContent = info.name;
      fillSettings();
      toast("Settings saved");
    } catch (err) { toast(err.message, true); }
  });

  /* ---------- start ---------- */
  function route() {
    const isAdmin = location.hash === "#admin";
    $("customer").hidden = isAdmin;
    $("admin").hidden = !isAdmin;
    if (isAdmin && !A.started) { A.started = true; adminInit(); }
    if (!isAdmin && !C.started) { C.started = true; customerInit(); }
  }
  window.addEventListener("hashchange", route);
  route();
})();
