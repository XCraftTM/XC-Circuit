// SQLite persistence for XC Circuit Host full mode (devices, pairing codes, vault, wrapped keys).
"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const { LIMITS } = require("./config.js");

const hash = (text) => crypto.createHash("sha256").update(text).digest("hex");
const random = (bytes) => crypto.randomBytes(bytes).toString("hex");

/// A code to read out or type: 8 letters and digits without the ones that look alike.
function newCode() {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const pick = Array.from(crypto.randomBytes(8), (b) => letters[b % letters.length]).join("");
  return `${pick.slice(0, 4)}-${pick.slice(4)}`;
}

class Store {
  constructor(dir) {
    const { DatabaseSync } = require("node:sqlite");
    this.db = new DatabaseSync(path.join(dir, "host.sqlite"));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL UNIQUE, key TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS vault (project TEXT PRIMARY KEY, blob TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS keys (id INTEGER PRIMARY KEY AUTOINCREMENT, for_device TEXT NOT NULL, from_device TEXT NOT NULL, blob TEXT NOT NULL, created INTEGER NOT NULL);
    `);
  }

  close() {
    this.db.close();
  }

  devices() {
    return this.db.prepare("SELECT id, name, key, created, seen FROM devices ORDER BY created").all();
  }

  /// A code that lets one device in, good for a few minutes.
  invite() {
    const code = newCode();
    this.db.prepare("DELETE FROM codes WHERE expires < ?").run(Date.now());
    this.db.prepare("INSERT INTO codes (code, expires) VALUES (?, ?)").run(hash(code), Date.now() + LIMITS.codeMinutes * 60_000);
    return code;
  }

  /// Lets a device in with a code, once. Gives its id and its token, which
  /// is only kept here as a hash.
  pair(code, name, key) {
    const row = this.db.prepare("SELECT expires FROM codes WHERE code = ?").get(hash(String(code).trim().toUpperCase()));
    if (!row || row.expires < Date.now()) return null;
    this.db.prepare("DELETE FROM codes WHERE code = ?").run(hash(String(code).trim().toUpperCase()));
    const device = { id: random(8), token: random(32) };
    const now = Date.now();
    this.db.prepare("INSERT INTO devices (id, name, token, key, created, seen) VALUES (?, ?, ?, ?, ?, ?)").run(device.id, String(name || "Device").slice(0, 60), hash(device.token), String(key || "").slice(0, 200), now, now);
    return device;
  }

  /// The device a token belongs to.
  device(token) {
    if (typeof token !== "string" || !token) return null;
    const row = this.db.prepare("SELECT id, name FROM devices WHERE token = ?").get(hash(token));
    if (row) this.db.prepare("UPDATE devices SET seen = ? WHERE id = ?").run(Date.now(), row.id);
    return row || null;
  }

  remove(id) {
    this.db.prepare("DELETE FROM keys WHERE for_device = ?").run(id);
    return this.db.prepare("DELETE FROM devices WHERE id = ?").run(id).changes > 0;
  }

  hasDevice(id) {
    return Boolean(this.db.prepare("SELECT 1 FROM devices WHERE id = ?").get(id));
  }

  vault(project) {
    return this.db.prepare("SELECT blob, rev FROM vault WHERE project = ?").get(project) || null;
  }

  /// Keeps a project's secrets, as the devices encrypted them. `rev` is the
  /// one the device last saw: a newer one here means another device was
  /// faster, and nothing is written.
  putVault(project, blob, rev) {
    const now = this.vault(project);
    if (now && now.rev !== rev) return null;
    const next = (now ? now.rev : 0) + 1;
    this.db.prepare("INSERT INTO vault (project, blob, rev, updated) VALUES (?, ?, ?, ?) ON CONFLICT(project) DO UPDATE SET blob = excluded.blob, rev = excluded.rev, updated = excluded.updated").run(project, blob, next, Date.now());
    return next;
  }

  /// A key one device wrapped for another, kept until that one fetches it.
  putKey(forDevice, fromDevice, blob) {
    this.db.prepare("DELETE FROM keys WHERE created < ?").run(Date.now() - LIMITS.keyDays * 86_400_000);
    if (!this.db.prepare("SELECT 1 FROM devices WHERE id = ?").get(forDevice)) return false;
    if (this.db.prepare("SELECT COUNT(*) AS n FROM keys WHERE for_device = ?").get(forDevice).n >= LIMITS.waitingKeys) return false;
    this.db.prepare("INSERT INTO keys (for_device, from_device, blob, created) VALUES (?, ?, ?, ?)").run(forDevice, fromDevice, blob, Date.now());
    return true;
  }

  takeKeys(forDevice) {
    const rows = this.db.prepare('SELECT from_device AS "from", blob FROM keys WHERE for_device = ? ORDER BY id').all(forDevice);
    this.db.prepare("DELETE FROM keys WHERE for_device = ?").run(forDevice);
    return rows;
  }
}

module.exports = { Store, hash, random, newCode };
