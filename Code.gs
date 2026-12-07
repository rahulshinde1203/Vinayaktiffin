/**
 * Vinayak Tiffin Service — Google Sheets backend
 * Paste this whole file into Extensions → Apps Script of your Google Sheet.
 * Run setup() once, then Deploy → New deployment → Web app (Anyone).
 */

const TZ = 'Asia/Kolkata';
const HEAD = {
  Menu: ['date', 'itemId', 'name', 'description', 'price'],
  Orders: ['orderId', 'date', 'name', 'mobile', 'itemsJson', 'items', 'total', 'status', 'paid', 'createdAt', 'updatedAt'],
  Settings: ['key', 'value']
};
const TEXT_COLS = { Menu: ['A:B'], Orders: ['A:D', 'J:K'], Settings: ['A:B'] };
const ADMIN = ['login', 'getMenu', 'saveMenu', 'saveSettings', 'orders', 'setPaid', 'summary'];
const WRITES = ['place', 'cancel', 'saveMenu', 'saveSettings', 'setPaid'];
const CACHE = CacheService.getScriptCache();

/* ---------- one-time setup ---------- */
function setup() {
  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone(TZ);
  Object.keys(HEAD).forEach(n => {
    const s = ss.getSheetByName(n) || ss.insertSheet(n);
    if (s.getLastRow() === 0) {
      TEXT_COLS[n].forEach(a => s.getRange(a).setNumberFormat('@'));
      s.appendRow(HEAD[n]);
      s.setFrozenRows(1);
      s.getRange(1, 1, 1, HEAD[n].length).setFontWeight('bold');
    }
  });
  const cur = settings();
  if (!cur.name) setSetting('name', 'Vinayak Tiffin Service');
  if (!cur.cutoff) setSetting('cutoff', '21:00');
  if (!cur.pin) setSetting('pin', '1234');
}

/* ---------- web entry points ---------- */
function doGet() {
  return ContentService.createTextOutput('Vinayak Tiffin API is running.');
}

function doPost(e) {
  let out;
  const lock = LockService.getScriptLock();
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const fn = API[req.action];
    if (!fn) throw new Error('Unknown action');
    if (ADMIN.indexOf(req.action) > -1 && String(req.pin || '') !== settings().pin) throw new Error('Wrong PIN');
    if (WRITES.indexOf(req.action) > -1) lock.waitLock(20000);
    out = { ok: true, data: fn(req) };
  } catch (err) {
    out = { ok: false, error: err.message };
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- API ---------- */
const API = {
  /* customer */
  config() {
    const s = settings(), w = windowInfo(s);
    return { name: s.name, cutoff: s.cutoff, date: w.date, open: w.open, today: w.today, menu: menuFor(w.date) };
  },

  lookup(r) {
    const mobile = checkMobile(r.mobile), w = windowInfo(settings());
    const list = rows('Orders').filter(o => str(o.mobile) === mobile).map(pub)
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
    const current = list.find(o => o.date === w.date && o.status !== 'cancelled') || null;
    return { current, name: list.length ? list[0].name : '', history: list.slice(0, 30) };
  },

  place(r) {
    const s = settings(), w = windowInfo(s);
    if (!w.open) throw new Error('Orders for tomorrow closed at ' + s.cutoff + '.');
    const mobile = checkMobile(r.mobile);
    const name = String(r.name || '').trim().slice(0, 60);
    if (!name) throw new Error('Please enter your name.');
    const menu = menuFor(w.date);
    if (!menu.length) throw new Error('Menu for tomorrow is not available yet.');
    const items = [];
    (r.items || []).forEach(x => {
      const m = menu.find(i => i.id === String(x.id));
      const q = Math.floor(Number(x.qty));
      if (m && q > 0 && q <= 20) items.push({ id: m.id, name: m.name, price: m.price, qty: q });
    });
    if (!items.length) throw new Error('Please choose at least one item.');
    const total = items.reduce((t, i) => t + i.price * i.qty, 0);
    const stamp = now();
    const sh = sheet('Orders');
    const old = rows('Orders').find(o => str(o.mobile) === mobile && str(o.date) === w.date && o.status !== 'cancelled');
    const o = old ? pub(old) : { id: newId(w.date), date: w.date, createdAt: stamp, paid: false };
    Object.assign(o, { name, mobile, items, total, status: old ? 'modified' : 'placed', updatedAt: stamp });
    if (old) sh.getRange(old._row, 1, 1, HEAD.Orders.length).setValues([toRow(o)]);
    else sh.appendRow(toRow(o));
    return o;
  },

  cancel(r) {
    const s = settings(), w = windowInfo(s);
    if (!w.open) throw new Error('Too late to cancel — cutoff was ' + s.cutoff + '.');
    const mobile = checkMobile(r.mobile);
    const old = rows('Orders').find(o => str(o.mobile) === mobile && str(o.date) === w.date && o.status !== 'cancelled');
    if (!old) throw new Error('No order found for tomorrow.');
    const o = pub(old);
    o.status = 'cancelled'; o.updatedAt = now();
    sheet('Orders').getRange(old._row, 1, 1, HEAD.Orders.length).setValues([toRow(o)]);
    return o;
  },

  /* admin */
  login() {
    const s = settings(), w = windowInfo(s);
    return { name: s.name, cutoff: s.cutoff, tomorrow: w.date, today: w.today };
  },

  getMenu(r) { return menuFor(checkDate(r.date)); },

  saveMenu(r) {
    const date = checkDate(r.date);
    const items = (r.items || []).map(x => ({
      id: String(x.id || '').trim() || Utilities.getUuid().slice(0, 8),
      name: String(x.name || '').trim().slice(0, 60),
      description: String(x.description || '').trim().slice(0, 140),
      price: Number(x.price)
    })).filter(x => x.name);
    items.forEach(x => { if (!(x.price >= 0)) throw new Error('Price missing for ' + x.name); });
    const sh = sheet('Menu');
    CACHE.remove('menu_' + date);
    rows('Menu').filter(m => str(m.date) === date).map(m => m._row).sort((a, b) => b - a).forEach(n => sh.deleteRow(n));
    if (items.length) {
      const start = sh.getLastRow() + 1;
      sh.getRange(start, 1, items.length, 5).setValues(items.map(x => [date, x.id, x.name, x.description, x.price]));
    }
    CACHE.remove('menu_' + date);
    return menuFor(date);
  },

  saveSettings(r) {
    if (r.name !== undefined) {
      const n = String(r.name).trim().slice(0, 60);
      if (!n) throw new Error('Service name cannot be empty.');
      setSetting('name', n);
    }
    if (r.cutoff !== undefined) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(r.cutoff)) throw new Error('Cutoff must look like 21:00.');
      setSetting('cutoff', r.cutoff);
    }
    if (r.newPin) {
      if (!/^\d{4,8}$/.test(r.newPin)) throw new Error('PIN must be 4 to 8 digits.');
      setSetting('pin', r.newPin);
    }
    return API.login();
  },

  orders(r) {
    const date = checkDate(r.date);
    return rows('Orders').filter(o => str(o.date) === date).map(pub)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  setPaid(r) {
    const o = rows('Orders').find(x => str(x.orderId) === String(r.id));
    if (!o) throw new Error('Order not found.');
    sheet('Orders').getRange(o._row, 9).setValue(r.paid ? 'yes' : 'no');
    return { id: String(r.id), paid: !!r.paid };
  },

  summary(r) {
    const from = checkDate(r.from), to = checkDate(r.to);
    const days = {};
    rows('Orders').forEach(x => {
      const o = pub(x);
      if (o.date < from || o.date > to || o.status === 'cancelled') return;
      const d = days[o.date] || (days[o.date] = { date: o.date, orders: 0, expected: 0, received: 0 });
      d.orders++; d.expected += o.total; if (o.paid) d.received += o.total;
    });
    return Object.keys(days).sort().map(k => Object.assign(days[k], { pending: days[k].expected - days[k].received }));
  }
};

/* ---------- helpers ---------- */
function sheet(n) {
  const s = SpreadsheetApp.getActive().getSheetByName(n);
  if (!s) throw new Error('Sheet "' + n + '" missing — run setup() first.');
  return s;
}
function rows(n) {
  const v = sheet(n).getDataRange().getValues();
  const h = v.shift() || [];
  return v.map((r, i) => { const o = { _row: i + 2 }; h.forEach((k, j) => { o[k] = r[j]; }); return o; });
}
function str(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return String(v === null || v === undefined ? '' : v).trim();
}
function settings() {
  const hit = CACHE.get('settings');
  if (hit) return JSON.parse(hit);
  const o = {};
  try {
    rows('Settings').forEach(r => {
      o[str(r.key)] = r.value instanceof Date ? Utilities.formatDate(r.value, TZ, 'HH:mm') : str(r.value);
    });
  } catch (e) {}
  if (o.pin) CACHE.put('settings', JSON.stringify(o), 600);
  return o;
}
function setSetting(k, v) {
  const s = sheet('Settings');
  const r = rows('Settings').find(x => str(x.key) === k);
  if (r) s.getRange(r._row, 2).setValue(v); else s.appendRow([k, v]);
  CACHE.remove('settings');
}
function now() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }
function windowInfo(s) {
  const d = new Date();
  const today = Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
  const time = Utilities.formatDate(d, TZ, 'HH:mm');
  const date = Utilities.formatDate(new Date(d.getTime() + 864e5), TZ, 'yyyy-MM-dd');
  return { today, date, open: time < (s.cutoff || '21:00') };
}
function menuFor(date) {
  const hit = CACHE.get('menu_' + date);
  if (hit) return JSON.parse(hit);
  const m = rows('Menu').filter(r => str(r.date) === date)
    .map(r => ({ id: str(r.itemId), name: str(r.name), description: str(r.description), price: Number(r.price) || 0 }));
  CACHE.put('menu_' + date, JSON.stringify(m), 600);
  return m;
}
function pub(o) {
  let items = [];
  try { items = JSON.parse(o.itemsJson || '[]'); } catch (e) {}
  return {
    id: str(o.orderId), date: str(o.date), name: str(o.name), mobile: str(o.mobile), items,
    total: Number(o.total) || 0, status: str(o.status) || 'placed', paid: str(o.paid) === 'yes',
    createdAt: str(o.createdAt), updatedAt: str(o.updatedAt)
  };
}
function toRow(o) {
  return [o.id, o.date, o.name, o.mobile, JSON.stringify(o.items),
    o.items.map(i => i.name + ' x' + i.qty).join(', '), o.total, o.status, o.paid ? 'yes' : 'no', o.createdAt, o.updatedAt];
}
function newId(date) {
  return 'VT' + date.replace(/-/g, '').slice(2) + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();
}
function checkMobile(m) {
  const v = String(m || '').replace(/\D/g, '').slice(-10);
  if (!/^[6-9]\d{9}$/.test(v)) throw new Error('Enter a valid 10-digit mobile number.');
  return v;
}
function checkDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))) throw new Error('Invalid date.');
  return String(d);
}
