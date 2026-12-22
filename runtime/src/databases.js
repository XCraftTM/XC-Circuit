// ─── Databases ───────────────────────────────────────────────────────────────
// The connections of Bot › Settings › Databases: MariaDB/MySQL (mysql2),
// PostgreSQL (pg), SQLite (built into Node.js) and MongoDB (mongodb). The
// editor adds the npm package a connection needs to the bot's packages.
// Values always go to the database as parameters, never into the SQL text.

/** Every Runtime, so a bot that ends can close its connections. */
const runtimes = new Set();

const DB_KINDS = {
  mariadb: { name: "MariaDB / MySQL", port: 3306, package: "mysql2" },
  postgres: { name: "PostgreSQL", port: 5432, package: "pg" },
  sqlite: { name: "SQLite" },
  mongodb: { name: "MongoDB", port: 27017, package: "mongodb" },
};

/** Comparisons of a condition: { column, op, value }. */
const SQL_OPS = { "=": "=", "!=": "<>", ">": ">", ">=": ">=", "<": "<", "<=": "<=" };
const LIKE_OPS = { contains: (v) => `%${v}%`, starts: (v) => `${v}%`, ends: (v) => `%${v}` };
const MONGO_OPS = { "!=": "$ne", ">": "$gt", ">=": "$gte", "<": "$lt", "<=": "$lte" };

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Databases given on blocks kept open at once. */
const MAX_GIVEN = 8;

/** The table where Set/Get Stored Value keep their values, when they use a database. */
const STORE_TABLE = "xc_store";

class Databases {
  constructor(rt) {
    this.rt = rt;
    this.open = new Map(); // id -> Database
    this.givenOpen = []; // databases given on blocks, the least recently used first
    this.givenCount = 0;
  }

  /** The connections in Bot › Settings › Databases. */
  list() {
    const list = this.rt.setting("databases");
    return Array.isArray(list) ? list.filter((d) => d && d.id) : [];
  }

  /** The database `which` names (its id or name), or the default one for "default" or nothing; an object gives the connection itself. */
  get(which) {
    if (which && typeof which === "object") return this.given(which);
    const list = this.list();
    let spec;
    if (!which || which === "default") {
      const id = this.rt.setting("databaseDefault");
      spec = list.find((d) => d.id === id) || (list.length === 1 ? list[0] : undefined);
      if (!spec) {
        throw new Error(list.length ? "No default database is chosen. Choose one in Bot › Settings › Databases, or pick a database on the block." : "No database is set up yet. Add one in Bot › Settings › Databases.");
      }
    } else {
      spec = list.find((d) => d.id === which) || list.find((d) => d.name === which);
      if (!spec) throw new Error(`There's no database "${which}" in Bot › Settings › Databases.`);
    }
    return getOr(this.open, spec.id, () => new Database(spec, this.rt));
  }

  /**
   * A database a block gives itself (from a command's options, say), when
   * Bot › Settings › Databases allows that. It stays open for the next run
   * with the same details; the least recently used closes past MAX_GIVEN.
   */
  given(spec) {
    if (this.rt.setting("databaseGivenAllowed") !== true) {
      throw new Error("Databases given on a block are off: allow them in Bot › Settings › Databases › Safety");
    }
    const kind = String(spec.kind || "mariadb");
    if (!DB_KINDS[kind] || kind === "sqlite") throw new Error(`A database given on a block is MariaDB / MySQL, PostgreSQL or MongoDB, not "${kind}".`);
    const text = (v) => (v === undefined || v === null ? "" : String(v).trim());
    let port;
    if (spec.port !== undefined && spec.port !== null && String(spec.port).trim() !== "" && Number(spec.port) !== 0) {
      const p = Number(spec.port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        throw new Error(`Port "${spec.port}" isn't valid: use a whole number from 1 to 65535 (or 0 for the default port).`);
      }
      port = p;
    }
    const s = {
      kind,
      host: text(spec.host),
      port,
      user: text(spec.user),
      database: text(spec.database),
      ssl: spec.ssl === true || spec.ssl === "true",
      password: spec.password === undefined || spec.password === null ? "" : String(spec.password),
      url: text(spec.url),
    };
    if (!s.host && !s.url) throw new Error("The block gives no host and no connection URL for its database.");
    // The same details: the same connection. Compared as they are (no key
    // made from them: a password is never hashed or written anywhere).
    const same = (d) => Object.keys(s).every((k) => d.spec[k] === s[k]);
    const at = this.givenOpen.findIndex(same);
    let db;
    if (at >= 0) {
      [db] = this.givenOpen.splice(at, 1); // to the end: used most recently
    } else {
      while (this.givenOpen.length >= MAX_GIVEN) this.givenOpen.shift().close().catch(() => {});
      // Its name in messages: never the password or the URL (which can hold it).
      const name = s.host ? `${s.host}${s.port ? `:${s.port}` : ""}` : "the given database";
      db = new Database({ ...s, id: `given-${++this.givenCount}`, name, given: true }, this.rt);
    }
    this.givenOpen.push(db);
    return db;
  }

  async closeAll() {
    const all = [...this.open.values(), ...this.givenOpen];
    this.open.clear();
    this.givenOpen = [];
    await Promise.allSettled(all.map((d) => d.close()));
  }
}

class Database {
  constructor(spec, rt) {
    this.spec = spec;
    this.rt = rt;
    this.kind = spec.kind;
    this.name = spec.name || spec.id;
    if (!DB_KINDS[this.kind]) throw new Error(`${this.name}: "${spec.kind}" isn't a kind of database XC Circuit knows.`);
    this.client = null;
    this.connecting = null;
  }

  /** Whether it speaks SQL (everything but MongoDB). */
  get sql() {
    return this.kind !== "mongodb";
  }

  /** The connection's password or URL, from the system keyring (or .env in an exported bot), or as the block gave it. */
  secret(part) {
    if (this.spec.given) return this.spec[part] || undefined;
    return this.rt.secret(`db_${this.spec.id}_${part}`);
  }

  /** Connects once; later calls wait for the same connection. */
  connect() {
    if (!this.connecting) {
      this.connecting = this.open().catch((e) => {
        this.connecting = null;
        throw this.explain(e);
      });
    }
    return this.connecting;
  }

  require(name) {
    try {
      return this.rt.require(name);
    } catch (e) {
      if (e && e.code === "MODULE_NOT_FOUND") {
        throw new Error(`the npm package ${name} isn't installed. XC Circuit installs it when you run the bot; an exported bot needs npm install once.`);
      }
      throw e;
    }
  }

  async open() {
    const s = this.spec;
    const url = this.secret("url");
    const password = this.secret("password");
    const port = Number(s.port) || DB_KINDS[this.kind].port;
    switch (this.kind) {
      case "mariadb": {
        const mysql = this.require("mysql2/promise");
        // Big numbers (such as Discord ids in BIGINT columns) come back as text when a number can't hold them exactly.
        const common = { connectionLimit: 5, supportBigNumbers: true, dateStrings: false };
        this.client = url
          ? mysql.createPool({ uri: url, ...common })
          : mysql.createPool({ host: s.host || "localhost", port, user: s.user || undefined, password, database: s.database || undefined, ssl: s.ssl ? {} : undefined, ...common });
        await this.client.query("SELECT 1");
        break;
      }
      case "postgres": {
        const pg = this.require("pg");
        // BIGINT as a number when it fits exactly, otherwise as text (like Discord ids).
        pg.types.setTypeParser(20, (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : v));
        this.client = url
          ? new pg.Pool({ connectionString: url, max: 5 })
          : new pg.Pool({ host: s.host || "localhost", port, user: s.user || undefined, password, database: s.database || undefined, ssl: s.ssl ? true : undefined, max: 5 });
        await this.client.query("SELECT 1");
        break;
      }
      case "sqlite": {
        const base = path.resolve(this.rt.opts.dataDir || process.cwd());
        const raw = String(s.file || "bot.sqlite");
        const file = path.resolve(base, raw);
        // Relative SQLite paths must stay inside dataDir (explicit absolute paths remain allowed for user-chosen local files).
        if (!path.isAbsolute(raw) && file !== base && !file.startsWith(base + path.sep)) {
          throw new Error(`SQLite file "${raw}" leaves the bot's data folder.`);
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        let sqlite;
        // node:sqlite says it's experimental on every start; that's no news for bot makers.
        const warn = process.emitWarning;
        process.emitWarning = (w, ...rest) => (String(w && w.message ? w.message : w).includes("SQLite") ? undefined : warn.call(process, w, ...rest));
        try {
          sqlite = require("node:sqlite");
        } catch {
          throw new Error(`SQLite needs Node.js 22.13 or newer; this is ${process.version}.`);
        } finally {
          process.emitWarning = warn;
        }
        this.client = new sqlite.DatabaseSync(file);
        this.client.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
        this.file = file;
        break;
      }
      case "mongodb": {
        const { MongoClient, ObjectId } = this.require("mongodb");
        this.ObjectId = ObjectId;
        const auth = s.user ? `${encodeURIComponent(s.user)}:${encodeURIComponent(password || "")}@` : "";
        this.client = new MongoClient(url || `mongodb://${auth}${s.host || "localhost"}:${port}/`, { serverSelectionTimeoutMS: 8000 });
        await this.client.connect();
        this.db = this.client.db(s.database || undefined);
        break;
      }
    }
  }

  /** An error that says which database, and what to check. */
  explain(e) {
    const s = this.spec;
    const where = s.host ? `${s.host}:${Number(s.port) || DB_KINDS[this.kind].port}` : "";
    const code = e && (e.code || (e.cause && e.cause.code));
    let text = e && e.message ? e.message : String(e);
    if (code === "ECONNREFUSED") text = `nothing answers at ${where || "its address"}. Is the database running, and is the port right?`;
    else if (code === "ENOTFOUND" || code === "EAI_AGAIN") text = `the host ${s.host} wasn't found. Check its name.`;
    else if (code === "ETIMEDOUT" || (e && e.name === "MongoServerSelectionError")) text = `${where || "the database"} didn't answer in time. Is it reachable from here (firewall, allowed IPs)?`;
    else if (code === "ER_ACCESS_DENIED_ERROR" || code === "28P01" || (e && e.codeName === "AuthenticationFailed")) text = "the user name or password is wrong.";
    else if (code === "ER_BAD_DB_ERROR" || code === "3D000") text = `there's no database called "${s.database}" on the server.`;
    const err = new Error(`${this.name}: ${text}`);
    err.cause = e;
    return err;
  }

  /** A table or column name, checked and quoted. `${…}` values can't be names. */
  ident(name) {
    const parts = String(name ?? "").trim().split(".");
    if (!parts.every((p) => NAME.test(p))) {
      throw new Error(`"${name}" can't be a table or column name here: use letters, digits and _ (and a . between a schema and a table).`);
    }
    const q = this.kind === "mariadb" ? "`" : '"';
    return parts.map((p) => q + p + q).join(".");
  }

  /** Placeholder number `i` (1-based). */
  ph(i) {
    return this.kind === "postgres" ? `$${i}` : "?";
  }

  /** A value as the driver takes it. */
  value(v) {
    if (v === undefined || v === null) return null;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "string" || typeof v === "bigint") return v;
    if (typeof v === "boolean") return this.kind === "sqlite" ? (v ? 1 : 0) : v;
    if (v instanceof Date) {
      if (Number.isNaN(v.getTime())) return null;
      return this.kind === "sqlite" ? v.toISOString() : v;
    }
    if (Buffer.isBuffer(v)) return v;
    if (isEntity(v)) return v.id;
    if (!this.sql) return v;
    return safeJson(v);
  }

  /** Runs SQL with its parameters: { rows, affected, id }. */
  async run(sql, params = []) {
    if (!this.sql) throw new Error(`${this.name} is MongoDB: SQL works with MariaDB, MySQL, PostgreSQL and SQLite. Use Get Rows, Insert Row, Update Rows and Delete Rows.`);
    await this.connect();
    try {
      switch (this.kind) {
        case "mariadb": {
          const [r] = await this.client.query(sql, params);
          if (Array.isArray(r)) return { rows: r.map(plain), affected: 0 };
          return { rows: [], affected: r.affectedRows || 0, id: r.insertId || undefined };
        }
        case "postgres": {
          const r = await this.client.query(sql, params);
          return { rows: (r.rows || []).map(plain), affected: r.rowCount || 0 };
        }
        case "sqlite": {
          const st = this.client.prepare(sql);
          // Strip SQL comments, quoted literals, and quoted identifiers before deciding whether the query returns rows.
          const stripped = String(sql)
            .replace(/\/\*[\s\S]*?\*\//g, " ")
            .replace(/--[^\r\n]*/g, " ")
            .replace(/'(?:''|[^'])*'/g, "''")
            .replace(/"(?:""|[^"])*"/g, '""')
            .replace(/`(?:``|[^`])*`/g, "``");
          if (/^\s*(select|with|pragma|explain|values)\b/i.test(stripped) || /\breturning\b/i.test(stripped)) return { rows: st.all(...params).map(plain), affected: 0 };
          const r = st.run(...params);
          return { rows: [], affected: Number(r.changes) || 0, id: r.lastInsertRowid ? Number(r.lastInsertRowid) : undefined };
        }
      }
    } catch (e) {
      throw new Error(`${this.name}: ${e.message}`, { cause: e });
    }
  }

  /** SQL with ${…} values ({ strings, values }, or plain text) run as parameters. */
  async query(parts) {
    if (typeof parts === "string") return this.run(parts);
    const params = [];
    let sql = parts.strings[0];
    for (let i = 0; i < parts.values.length; i++) {
      params.push(this.value(parts.values[i]));
      sql += this.ph(params.length) + parts.strings[i + 1];
    }
    return this.run(sql, params);
  }

  /** WHERE for conditions [{ column, op, value }], all of them or (`any`) one. */
  where(conds, params, any) {
    const parts = [];
    for (const c of conds || []) {
      const col = this.ident(c.column);
      const op = c.op || "=";
      if (op === "null" || ((op === "=" || op === "!=") && c.value == null)) {
        parts.push(`${col} IS ${op === "!=" ? "NOT " : ""}NULL`);
      } else if (op === "notNull") {
        parts.push(`${col} IS NOT NULL`);
      } else if (LIKE_OPS[op]) {
        params.push(LIKE_OPS[op](String(c.value ?? "").replace(/[!%_]/g, "!$&")));
        // Upper and lower case count as the same everywhere.
        const left = this.kind === "postgres" ? `${col}::text ILIKE` : `${col} LIKE`;
        parts.push(`${left} ${this.ph(params.length)} ESCAPE '!'`);
      } else if (SQL_OPS[op]) {
        params.push(this.value(c.value));
        parts.push(`${col} ${SQL_OPS[op]} ${this.ph(params.length)}`);
      } else {
        throw new Error(`"${op}" isn't a way to compare.`);
      }
    }
    return parts.length ? ` WHERE ${parts.join(any ? " OR " : " AND ")}` : "";
  }

  limit(limit, offset) {
    const rawN = Number(limit);
    const rawSkip = Number(offset);
    const n = Number.isFinite(rawN) && rawN > 0 ? Math.floor(rawN) : 0;
    const skip = Number.isFinite(rawSkip) && rawSkip > 0 ? Math.floor(rawSkip) : 0;
    if (n > 0) return ` LIMIT ${n}${skip > 0 ? ` OFFSET ${skip}` : ""}`;
    if (skip <= 0) return "";
    if (this.kind === "postgres") return ` OFFSET ${skip}`;
    return ` LIMIT ${this.kind === "sqlite" ? -1 : "18446744073709551615"} OFFSET ${skip}`;
  }

  /** The rows of `table` that match: [{ column: value }]. */
  async select(table, where = [], { order, desc, limit, offset, any } = {}) {
    if (!this.sql) {
      await this.connect();
      const opts = {};
      if (order) opts.sort = { [mongoName(order)]: desc ? -1 : 1 };
      const rawSkip = Number(offset);
      const rawLimit = Number(limit);
      if (Number.isFinite(rawSkip) && rawSkip > 0) opts.skip = Math.floor(rawSkip);
      if (Number.isFinite(rawLimit) && rawLimit > 0) opts.limit = Math.floor(rawLimit);
      return this.mongo(async () => (await this.db.collection(mongoName(table)).find(this.filter(where, any), opts).toArray()).map(mongoPlain));
    }
    const params = [];
    let sql = `SELECT * FROM ${this.ident(table)}${this.where(where, params, any)}`;
    if (order) sql += ` ORDER BY ${this.ident(order)}${desc ? " DESC" : ""}`;
    sql += this.limit(limit, offset);
    return (await this.run(sql, params)).rows;
  }

  /** Adds a row: { id, row }. `row` is the new row where the database gives it back. */
  async insert(table, values) {
    const cols = Object.keys(values || {});
    if (!cols.length) throw new Error("There's nothing to insert: give at least one column a value.");
    if (!this.sql) {
      await this.connect();
      const doc = Object.fromEntries(cols.map((c) => [mongoName(c), this.value(values[c])]));
      const r = await this.mongo(() => this.db.collection(mongoName(table)).insertOne(doc));
      return { id: String(r.insertedId), row: mongoPlain({ ...doc, _id: r.insertedId }) };
    }
    const params = cols.map((c) => this.value(values[c]));
    let sql = `INSERT INTO ${this.ident(table)} (${cols.map((c) => this.ident(c)).join(", ")}) VALUES (${params.map((_, i) => this.ph(i + 1)).join(", ")})`;
    if (this.kind !== "mariadb") sql += " RETURNING *";
    const r = await this.run(sql, params);
    const row = r.rows[0];
    return { id: r.id ?? (row ? row.id : undefined), row };
  }

  /** Changes the matching rows; gives how many. */
  async update(table, values, where = [], any = false) {
    const cols = Object.keys(values || {});
    if (!cols.length) throw new Error("There's nothing to change: give at least one column a value.");
    if (!this.sql) {
      await this.connect();
      const set = Object.fromEntries(cols.map((c) => [mongoName(c), this.value(values[c])]));
      const r = await this.mongo(() => this.db.collection(mongoName(table)).updateMany(this.filter(where, any), { $set: set }));
      return r.modifiedCount;
    }
    const params = [];
    const set = cols.map((c) => {
      params.push(this.value(values[c]));
      return `${this.ident(c)} = ${this.ph(params.length)}`;
    });
    return (await this.run(`UPDATE ${this.ident(table)} SET ${set.join(", ")}${this.where(where, params, any)}`, params)).affected;
  }

  /** Deletes the matching rows; gives how many. */
  async remove(table, where = [], any = false) {
    if (!this.sql) {
      await this.connect();
      const r = await this.mongo(() => this.db.collection(mongoName(table)).deleteMany(this.filter(where, any)));
      return r.deletedCount;
    }
    const params = [];
    return (await this.run(`DELETE FROM ${this.ident(table)}${this.where(where, params, any)}`, params)).affected;
  }

  /** A MongoDB filter for conditions. Values are compared as values ($eq), never read as operators. */
  filter(conds, any) {
    const parts = (conds || []).map((c) => {
      const col = mongoName(c.column);
      const op = c.op || "=";
      let v = this.value(c.value);
      if (col === "_id" && typeof v === "string" && /^[0-9a-f]{24}$/i.test(v)) v = new this.ObjectId(v);
      if (op === "null") return { [col]: null };
      if (op === "notNull") return { [col]: { $ne: null } };
      if (LIKE_OPS[op]) {
        const text = String(c.value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return { [col]: { $regex: op === "starts" ? `^${text}` : op === "ends" ? `${text}$` : text, $options: "i" } };
      }
      if (op === "=") return { [col]: { $eq: v } };
      if (MONGO_OPS[op]) return { [col]: { [MONGO_OPS[op]]: v } };
      throw new Error(`"${op}" isn't a way to compare.`);
    });
    if (!parts.length) return {};
    if (parts.length === 1) return parts[0];
    return any ? { $or: parts } : { $and: parts };
  }

  async mongo(fn) {
    try {
      return await fn();
    } catch (e) {
      throw new Error(`${this.name}: ${e.message}`, { cause: e });
    }
  }

  /** What Test connection shows: the server's version and its tables. */
  async describe() {
    await this.connect();
    const first = async (sql) => Object.values((await this.run(sql)).rows[0] || {})[0];
    const names = async (sql) => (await this.run(sql)).rows.map((r) => Object.values(r)[0]);
    switch (this.kind) {
      case "mariadb":
        return { version: String(await first("SELECT VERSION()")), tables: await names("SHOW TABLES") };
      case "postgres":
        return {
          version: String(await first("SHOW server_version")),
          tables: await names("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY table_name"),
        };
      case "sqlite":
        return { version: String(await first("SELECT sqlite_version()")), tables: await names("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"), file: this.file };
      case "mongodb": {
        const info = await this.mongo(() => this.db.admin().command({ buildInfo: 1 }));
        const list = await this.mongo(() => this.db.listCollections({}, { nameOnly: true }).toArray());
        return { version: info.version, tables: list.map((c) => c.name).sort() };
      }
    }
  }

  async close() {
    const client = this.client;
    this.client = null;
    this.connecting = null;
    if (!client) return;
    if (this.kind === "sqlite") client.close();
    else if (this.kind === "mongodb") await client.close();
    else await client.end();
  }

  // Stored values (Set/Get Stored Value) in the table xc_store: one row per value, as JSON.

  async prepareStore() {
    if (!this.sql) {
      await this.connect();
      return;
    }
    const text = this.kind === "mariadb" ? "VARCHAR(191)" : "TEXT";
    const value = this.kind === "mariadb" ? "LONGTEXT" : "TEXT";
    await this.run(`CREATE TABLE IF NOT EXISTS ${STORE_TABLE} (bucket ${text} NOT NULL, name ${text} NOT NULL, value ${value}, PRIMARY KEY (bucket, name))`);
  }

  async loadStore() {
    if (!this.sql) return this.mongo(async () => this.db.collection(STORE_TABLE).find({}).toArray());
    return (await this.run(`SELECT bucket, name, value FROM ${STORE_TABLE}`)).rows;
  }

  async writeStore(bucket, name, value) {
    const id = `${bucket}\u0000${name}`;
    if (!this.sql) {
      const c = this.db.collection(STORE_TABLE);
      if (value === undefined) await this.mongo(() => c.deleteOne({ _id: id }));
      else await this.mongo(() => c.updateOne({ _id: id }, { $set: { bucket, name, value: JSON.stringify(value) } }, { upsert: true }));
      return;
    }
    if (value === undefined) {
      await this.run(`DELETE FROM ${STORE_TABLE} WHERE bucket = ${this.ph(1)} AND name = ${this.ph(2)}`, [bucket, name]);
      return;
    }
    const upsert = this.kind === "mariadb" ? "ON DUPLICATE KEY UPDATE value = VALUES(value)" : "ON CONFLICT (bucket, name) DO UPDATE SET value = excluded.value";
    await this.run(`INSERT INTO ${STORE_TABLE} (bucket, name, value) VALUES (${this.ph(1)}, ${this.ph(2)}, ${this.ph(3)}) ${upsert}`, [bucket, name, JSON.stringify(value)]);
  }
}

/** A Discord (or Fluxer) object such as a user or channel: kept as its id. */
function isEntity(v) {
  return v && typeof v === "object" && !Array.isArray(v) && typeof v.id === "string" && Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null;
}

/** A row as a plain object (drivers give their own classes). */
function plain(row) {
  return { ...row };
}

const FORBIDDEN_MONGO_PARTS = new Set(["__proto__", "constructor", "prototype"]);

function mongoName(name) {
  const n = String(name ?? "").trim();
  if (!n || n.startsWith("$") || n.includes("\0") || n.split(".").some((p) => FORBIDDEN_MONGO_PARTS.has(p))) {
    throw new Error(`"${name}" can't be a collection or field name.`);
  }
  return n;
}

/** A MongoDB document with its _id as text. */
function mongoPlain(doc) {
  const out = { ...doc };
  if (out._id && typeof out._id === "object" && typeof out._id.toHexString === "function") out._id = out._id.toHexString();
  return out;
}

/** Stored values (ctx.store) kept in a database instead of store.json. */
class DbStore extends Store {
  /** Opens the store in database `which`. The first time, store.json's values are copied in. */
  static async open(rt, which) {
    const store = Object.create(DbStore.prototype);
    const metaDir = (rt.opts && (rt.opts.metaDir || rt.opts.dataDir)) || undefined;
    Object.assign(store, { rt, metaDir, data: {}, note: null, timer: null, dirty: new Map(), writing: null, readOnly: false, failures: 0, maxFlushRetries: 6 });
    store.db = rt.databases.get(which);
    await store.db.prepareStore();
    const rows = await store.db.loadStore();
    for (const r of rows) {
      try {
        putOwn(getOrObj(store.data, r.bucket), r.name, JSON.parse(r.value));
      } catch {
        rt.log.warn(`Stored value ${r.name} of ${r.bucket} in ${store.db.name} isn't JSON; it's left out.`);
      }
    }
    if (!rows.length) {
      const file = path.join(rt.opts.dataDir, "store.json");
      let old = null;
      try {
        old = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {}
      if (old && typeof old === "object" && !Array.isArray(old)) {
        let count = 0;
        for (const [bucket, values] of Object.entries(old)) {
          if (!values || typeof values !== "object") continue;
          for (const [name, value] of Object.entries(values)) {
            putOwn(getOrObj(store.data, bucket), name, value);
            store.dirty.set(`${bucket}\u0000${name}`, [bucket, name]);
            count++;
          }
        }
        if (count) {
          await store.flushAll();
          store.note = `Stored values are kept in ${store.db.name} now: copied ${count} from store.json, which stays as it was.`;
        }
      }
    }
    openStores.add(store);
    return store;
  }

  changed(bucket, name) {
    this.dirty.set(`${bucket}\u0000${name}`, [bucket, name]);
    this.failures = 0;
    this.save(250);
  }

  save(delayMs = 250) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushAll().catch(() => {});
    }, delayMs);
  }

  /** Writes the changed values; ones that fail stay waiting and are tried again with backoff. */
  async flushAll() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // One write at a time, so a value never overtakes a newer one.
    while (this.writing) await this.writing;
    if (!this.dirty.size) return;
    const batch = [...this.dirty.values()];
    this.dirty.clear();
    this.writing = (async () => {
      let failed = false;
      for (let i = 0; i < batch.length; i++) {
        const [bucket, name] = batch[i];
        const values = this.data[bucket];
        try {
          await this.db.writeStore(bucket, name, values && owns(values, name) ? readOwn(values, name) : undefined);
        } catch (e) {
          failed = true;
          // Put this item AND all remaining unflushed items back so nothing is lost.
          for (let j = i; j < batch.length; j++) {
            const [b, n] = batch[j];
            const k = `${b}\u0000${n}`;
            if (!this.dirty.has(k)) this.dirty.set(k, [b, n]);
          }
          this.failures = (this.failures || 0) + 1;
          const maxRetries = this.maxFlushRetries ?? 6;
          if (this.failures <= maxRetries) {
            const delay = Math.min(60_000, 250 * 2 ** this.failures);
            this.rt.log.error(`Could not save stored data (retry ${this.failures}/${maxRetries} in ${delay} ms): ${e.message}`);
            this.save(delay);
          } else {
            this.rt.log.error(`Could not save stored data after ${this.failures} attempts (${e.message}); pausing automatic retries until the next change.`);
          }
          break;
        }
      }
      if (!failed) this.failures = 0;
    })();
    try {
      await this.writing;
    } finally {
      this.writing = null;
    }
  }

  flush() {
    this.flushAll().catch(() => {});
  }

  flushPending() {
    // Writing to a database takes time; a bot that ends waits for it in shutdown().
  }
}

/** Ends the bot after writing what's waiting and closing the databases (a few seconds at most). */
let shuttingDown = false;
async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms).unref?.());
  await Promise.race([Promise.allSettled([...openStores].map((s) => s.flushAll())), wait(5000)]);
  await Promise.race([Promise.allSettled([...runtimes].map((rt) => rt.databases.closeAll())), wait(2000)]);
  process.exit(code);
}
