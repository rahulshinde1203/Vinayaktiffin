/**
 * Vinayak Tiffin Service — API server (Express + MySQL)
 * Serves the website (index.html, style.css, script.js) and the /api endpoint.
 * Settings come from server/.env (see .env.example).
 */
"use strict";

const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const express = require("express");
const mysql = require("mysql2/promise");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";

// Local socket is preferred (secure, works with MySQL 8 default login); falls back to host/port
const pool = mysql.createPool({
  ...(process.env.DB_SOCKET
    ? { socketPath: process.env.DB_SOCKET }
    : { host: process.env.DB_HOST || "127.0.0.1", port: Number(process.env.DB_PORT || 3306) }),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || "vinayak_tiffin",
  connectionLimit: 10,
  dateStrings: true,
  decimalNumbers: true
});

/* ---------- small helpers ---------- */
class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

// India time, independent of the server's own time zone
function ist(d = new Date()) {
  const s = new Date(d.getTime() + 5.5 * 3600e3).toISOString();
  return { date: s.slice(0, 10), time: s.slice(11, 16), stamp: s.slice(0, 19).replace("T", " ") };
}
const tomorrow = () => ist(new Date(Date.now() + 864e5)).date;

function checkMobile(m) {
  const v = String(m || "").replace(/\D/g, "").slice(-10);
  if (!/^[6-9]\d{9}$/.test(v)) fail("Enter a valid 10-digit mobile number.");
  return v;
}
function checkDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d || ""))) fail("Invalid date.");
  return String(d);
}

/* ---------- settings (kept in memory, saved in MySQL) ---------- */
let SETTINGS = null;

async function loadSettings() {
  const [rows] = await pool.query("SELECT k, v FROM settings");
  const s = {};
  rows.forEach((r) => (s[r.k] = r.v));
  const defaults = { name: "Vinayak Tiffin Service", cutoff: "21:00" };
  for (const k of Object.keys(defaults)) if (!s[k]) await setSetting(k, defaults[k], s);
  if (!s.pin_hash) await setSetting("pin_hash", hashPin("1234"), s);
  SETTINGS = s;
}

async function setSetting(k, v, target = SETTINGS) {
  const [r] = await pool.query("UPDATE settings SET v = ? WHERE k = ?", [v, k]);
  if (!r.affectedRows) await pool.query("INSERT INTO settings (k, v) VALUES (?, ?)", [k, v]);
  target[k] = v;
}

const isOpen = () => ist().time < (SETTINGS.cutoff || "21:00");

/* ---------- PIN: scrypt hash + lockout after 10 wrong tries ---------- */
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString("hex");
  return salt + ":" + crypto.scryptSync(String(pin), salt, 32).toString("hex");
}
function pinMatches(pin, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(String(pin || ""), salt, 32);
  const real = Buffer.from(hash, "hex");
  return real.length === test.length && crypto.timingSafeEqual(real, test);
}
const lock = { fails: 0, at: 0 };
function checkPin(pin) {
  if (Date.now() - lock.at > 15 * 60e3) lock.fails = 0;
  if (lock.fails >= 10) fail("Too many wrong PINs. Try again in 15 minutes.");
  if (!pinMatches(pin, SETTINGS.pin_hash)) {
    lock.fails++; lock.at = Date.now();
    fail("Wrong PIN");
  }
  lock.fails = 0;
}

/* ---------- menu (cached per date) ---------- */
const menuCache = new Map();
async function menuFor(date) {
  if (menuCache.has(date)) return menuCache.get(date);
  const [rows] = await pool.query(
    "SELECT id, name, description, price FROM menu WHERE date = ? ORDER BY position, name", [date]);
  const menu = rows.map((r) => ({ id: r.id, name: r.name, description: r.description, price: Number(r.price) }));
  menuCache.set(date, menu);
  if (menuCache.size > 60) menuCache.delete(menuCache.keys().next().value);
  return menu;
}

/* ---------- orders ---------- */
function pub(o) {
  return {
    id: o.id, date: String(o.date).slice(0, 10), name: o.name, mobile: o.mobile,
    items: typeof o.items === "string" ? JSON.parse(o.items || "[]") : o.items || [],
    total: Number(o.total), status: o.status, paid: !!Number(o.paid),
    createdAt: String(o.created_at), updatedAt: String(o.updated_at)
  };
}
const newId = (date) => "VT" + date.replace(/-/g, "").slice(2) + "-" + crypto.randomBytes(3).toString("hex").slice(0, 4).toUpperCase();

/* ---------- API actions ---------- */
const ADMIN = new Set(["login", "getMenu", "saveMenu", "saveSettings", "orders", "setPaid", "summary"]);
const adminInfo = () => ({ name: SETTINGS.name, cutoff: SETTINGS.cutoff, tomorrow: tomorrow(), today: ist().date });

const API = {
  /* customer */
  async config() {
    const date = tomorrow();
    return { name: SETTINGS.name, cutoff: SETTINGS.cutoff, date, today: ist().date, open: isOpen(), menu: await menuFor(date) };
  },

  async lookup(r) {
    const mobile = checkMobile(r.mobile);
    const [rows] = await pool.query(
      "SELECT * FROM orders WHERE mobile = ? ORDER BY date DESC, created_at DESC LIMIT 30", [mobile]);
    const list = rows.map(pub);
    const current = list.find((o) => o.date === tomorrow() && o.status !== "cancelled") || null;
    return { current, name: list.length ? list[0].name : "", history: list };
  },

  async place(r) {
    if (!isOpen()) fail("Orders for tomorrow closed at " + SETTINGS.cutoff + ".");
    const mobile = checkMobile(r.mobile);
    const name = String(r.name || "").trim().slice(0, 60);
    if (!name) fail("Please enter your name.");
    const date = tomorrow();
    const menu = await menuFor(date);
    if (!menu.length) fail("Menu for tomorrow is not available yet.");
    const items = [];
    (Array.isArray(r.items) ? r.items : []).forEach((x) => {
      const m = menu.find((i) => i.id === String(x.id));
      const q = Math.floor(Number(x.qty));
      if (m && q > 0 && q <= 20 && !items.some((i) => i.id === m.id)) items.push({ id: m.id, name: m.name, price: m.price, qty: q });
    });
    if (!items.length) fail("Please choose at least one item.");
    const total = items.reduce((t, i) => t + i.price * i.qty, 0);
    const now = ist().stamp;

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [old] = await conn.query(
        "SELECT * FROM orders WHERE mobile = ? AND date = ? AND status <> 'cancelled' FOR UPDATE", [mobile, date]);
      let id;
      if (old.length) {
        id = old[0].id;
        await conn.query(
          "UPDATE orders SET name = ?, items = ?, total = ?, status = 'modified', updated_at = ? WHERE id = ?",
          [name, JSON.stringify(items), total, now, id]);
      } else {
        id = newId(date);
        await conn.query(
          "INSERT INTO orders (id, date, name, mobile, items, total, status, paid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'placed', 0, ?, ?)",
          [id, date, name, mobile, JSON.stringify(items), total, now, now]);
      }
      const [rows] = await conn.query("SELECT * FROM orders WHERE id = ?", [id]);
      await conn.commit();
      return pub(rows[0]);
    } catch (e) {
      await conn.rollback().catch(() => {});
      if (e && e.code === "ER_DUP_ENTRY") fail("Your order was just placed from another screen. Please refresh.");
      throw e;
    } finally {
      conn.release();
    }
  },

  async cancel(r) {
    if (!isOpen()) fail("Too late to cancel — cutoff was " + SETTINGS.cutoff + ".");
    const mobile = checkMobile(r.mobile);
    const date = tomorrow();
    const [old] = await pool.query(
      "SELECT id FROM orders WHERE mobile = ? AND date = ? AND status <> 'cancelled'", [mobile, date]);
    if (!old.length) fail("No order found for tomorrow.");
    await pool.query("UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?", [ist().stamp, old[0].id]);
    const [rows] = await pool.query("SELECT * FROM orders WHERE id = ?", [old[0].id]);
    return pub(rows[0]);
  },

  /* admin */
  async login() { return adminInfo(); },

  async getMenu(r) { return menuFor(checkDate(r.date)); },

  async saveMenu(r) {
    const date = checkDate(r.date);
    const items = (Array.isArray(r.items) ? r.items : [])
      .map((x) => ({
        id: /^[0-9a-f-]{36}$/.test(String(x.id || "")) ? String(x.id) : crypto.randomUUID(),
        name: String(x.name || "").trim().slice(0, 60),
        description: String(x.description || "").trim().slice(0, 140),
        price: String(x.price ?? "").trim()
      }))
      .filter((x) => x.name);
    const bad = items.find((x) => !/^\d+(\.\d{1,2})?$/.test(x.price));
    if (bad) fail("Price missing for " + bad.name);
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query("DELETE FROM menu WHERE date = ?", [date]);
      for (let i = 0; i < items.length; i++) {
        const x = items[i];
        await conn.query(
          "INSERT INTO menu (id, date, name, description, price, position) VALUES (?, ?, ?, ?, ?, ?)",
          [x.id, date, x.name, x.description, Number(x.price), i + 1]);
      }
      await conn.commit();
    } catch (e) {
      await conn.rollback().catch(() => {});
      throw e;
    } finally {
      conn.release();
      menuCache.delete(date);
    }
    return menuFor(date);
  },

  async saveSettings(r) {
    const name = String(r.name || "").trim().slice(0, 60);
    if (!name) fail("Service name cannot be empty.");
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(r.cutoff || ""))) fail("Cutoff must look like 21:00.");
    if (r.newPin && !/^\d{4,8}$/.test(String(r.newPin))) fail("PIN must be 4 to 8 digits.");
    await setSetting("name", name);
    await setSetting("cutoff", r.cutoff);
    if (r.newPin) await setSetting("pin_hash", hashPin(r.newPin));
    return adminInfo();
  },

  async orders(r) {
    const [rows] = await pool.query("SELECT * FROM orders WHERE date = ? ORDER BY created_at", [checkDate(r.date)]);
    return rows.map(pub);
  },

  async setPaid(r) {
    const [res] = await pool.query("UPDATE orders SET paid = ? WHERE id = ?", [r.paid ? 1 : 0, String(r.id || "")]);
    if (!res.affectedRows) fail("Order not found.");
    return { id: String(r.id), paid: !!r.paid };
  },

  async summary(r) {
    const [rows] = await pool.query(
      `SELECT date, COUNT(*) AS orders, SUM(total) AS expected,
              SUM(CASE WHEN paid = 1 THEN total ELSE 0 END) AS received
         FROM orders
        WHERE date BETWEEN ? AND ? AND status <> 'cancelled'
        GROUP BY date ORDER BY date`, [checkDate(r.from), checkDate(r.to)]);
    return rows.map((d) => ({
      date: String(d.date).slice(0, 10), orders: Number(d.orders),
      expected: Number(d.expected), received: Number(d.received),
      pending: Number(d.expected) - Number(d.received)
    }));
  }
};

/* ---------- simple rate limit: 120 requests per minute per visitor ---------- */
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const h = hits.get(ip) || { n: 0, t: now };
  if (now - h.t > 60e3) { h.n = 0; h.t = now; }
  h.n++;
  hits.set(ip, h);
  if (hits.size > 5000) hits.clear();
  return h.n > 120;
}

/* ---------- web server ---------- */
const app = express();
app.set("trust proxy", "loopback");
app.disable("x-powered-by");
app.use(express.json({ limit: "50kb" }));

app.post("/api", async (req, res) => {
  if (tooMany(req.ip)) return res.status(429).json({ ok: false, error: "Too many requests. Please wait a minute." });
  const body = req.body || {};
  const fn = Object.prototype.hasOwnProperty.call(API, body.action) ? API[body.action] : null;
  if (!fn) return res.status(400).json({ ok: false, error: "Unknown action" });
  try {
    if (!SETTINGS) await loadSettings();
    if (ADMIN.has(body.action)) checkPin(body.pin);
    res.json({ ok: true, data: await fn(body) });
  } catch (e) {
    if (e instanceof UserError) return res.json({ ok: false, error: e.message });
    console.error(new Date().toISOString(), body.action, e);
    res.status(500).json({ ok: false, error: "Server error. Please try again." });
  }
});

// only these three files are public — never the server folder
const FILES = { "/": "index.html", "/index.html": "index.html", "/style.css": "style.css", "/script.js": "script.js" };
for (const [url, file] of Object.entries(FILES)) {
  app.get(url, (req, res) => {
    res.set("Cache-Control", file === "index.html" ? "no-cache" : "public, max-age=300");
    res.sendFile(path.join(ROOT, file));
  });
}
app.get("/health", (req, res) => res.json({ ok: true }));
app.use((req, res) => res.status(404).send("Not found"));

loadSettings()
  .then(() => app.listen(PORT, HOST, () => console.log(`Vinayak Tiffin running on http://${HOST}:${PORT}`)))
  .catch((e) => {
    console.error("Could not connect to MySQL. Check server/.env\n", e.message);
    process.exit(1);
  });
