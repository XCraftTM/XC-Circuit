/** Every store, so pending changes can be written when the process ends. */
const openStores = new Set();

/** How many backups of the saved data are kept, and how often more are made. */
const BACKUPS_KEPT = 10;
const BACKUP_EVERY_MS = 6 * 60 * 60 * 1000;

function storePaths(dataDir, metaDir = dataDir) {
  const backups = path.join(metaDir || dataDir, "backups");
  return { file: path.join(dataDir, "store.json"), backups };
}

/** Backups of the saved data, newest first, each with its time. */
function listStoreBackups(dataDir, metaDir = dataDir) {
  const { backups } = storePaths(dataDir, metaDir);
  let names = [];
  try {
    names = fs.readdirSync(backups).filter((n) => /^store-.*\.json$/.test(n));
  } catch {
    return [];
  }
  return names
    .map((name) => {
      const file = path.join(backups, name);
      let time = 0;
      try {
        time = fs.statSync(file).mtimeMs;
      } catch {}
      return { name, file, time };
    })
    .sort((a, b) => compareBackupNames(b.name, a.name));
}

/**
 * Orders backup names by when they were made: by their time stamp, then by
 * the counter added when two were made in the same millisecond
 * (store-<stamp>.json, store-<stamp>-2.json, …).
 */
function compareBackupNames(a, b) {
  const parse = (name) => {
    const m = /^store-(.*Z)(?:-(\d+))?\.json$/.exec(name);
    return m ? [m[1], Number(m[2] || 1)] : [name, 0];
  };
  const [sa, na] = parse(a);
  const [sb, nb] = parse(b);
  if (sa !== sb) return sa < sb ? -1 : 1;
  return na - nb;
}

/** The saved data's text, or null when there is no file. */
function readStoreText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function isValidStore(text) {
  try {
    const v = JSON.parse(text);
    return Boolean(v) && typeof v === "object" && !Array.isArray(v);
  } catch {
    return false;
  }
}

/**
 * Copies store.json into backups when it holds valid JSON, keeping the
 * newest BACKUPS_KEPT copies. A damaged or empty file is never backed up, so
 * it can't push good backups out.
 */
function backupStore(dataDir, rt, flush = false, metaDir = dataDir) {
  const { file, backups } = storePaths(dataDir, metaDir);
  // A running bot writes its pending changes first, so the backup is current.
  if (flush && rt && rt.store) rt.store.flushPending();
  const text = readStoreText(file);
  if (text === null || !text.trim() || !isValidStore(text)) return null;
  try {
    fs.mkdirSync(backups, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    // Made in the same millisecond as others: number it after the highest
    // (not into a gap left by removed ones, which would sort as older).
    const same = fs.readdirSync(backups).filter((n) => n === `store-${stamp}.json` || n.startsWith(`store-${stamp}-`));
    const highest = Math.max(0, ...same.map((n) => Number((/-(\d+)\.json$/.exec(n.slice(`store-${stamp}`.length)) || [0, 1])[1])));
    const target = path.join(backups, highest ? `store-${stamp}-${highest + 1}.json` : `store-${stamp}.json`);
    fs.writeFileSync(target, text);
    for (const old of listStoreBackups(dataDir, metaDir).slice(BACKUPS_KEPT)) fs.rmSync(old.file, { force: true });
    return target;
  } catch (e) {
    if (rt && rt.log) rt.log.warn(`Could not back up saved data: ${e.message}`);
    return null;
  }
}

/**
 * Runs before the bot starts: backs up valid saved data, and when the file is
 * empty (or damaged) asks whether to restore a backup or start from the
 * default template.
 */
async function prepareStoreFile(dataDir, rt, metaDir = dataDir) {
  const { file } = storePaths(dataDir, metaDir);
  const text = readStoreText(file);
  if (text === null) return;
  if (text.trim() && isValidStore(text)) {
    backupStore(dataDir, rt, false, metaDir);
    return;
  }
  const damaged = Boolean(text.trim());
  if (damaged) {
    // Kept as it is, next to the new file.
    let aside = file.replace(/\.json$/, `.damaged-${Date.now()}.json`);
    for (let i = 2; fs.existsSync(aside); i++) aside = file.replace(/\.json$/, `.damaged-${Date.now()}-${i}.json`);
    try {
      fs.renameSync(file, aside);
      rt.log.warn(`Saved data couldn't be read; the file was kept as ${path.basename(aside)}.`);
    } catch (e) {
      rt.log.error(`Saved data couldn't be read or moved aside (${e.message}); it is left untouched.`);
      return;
    }
  }
  const valid = listStoreBackups(dataDir, metaDir).filter((b) => isValidStore(readStoreText(b.file) || ""));
  const choices = valid.map((b, i) => ({ value: `backup:${b.name}`, label: `Restore the backup from ${new Date(b.time).toLocaleString()}${i === 0 ? " (newest)" : ""}` }));
  choices.push({ value: "template", label: "Start with empty saved data (the default template)" });
  const question = damaged ? "The bot's saved data (store.json) was damaged. What should it start with?" : "The bot's saved data (store.json) is empty. What should it start with?";
  const answer = await askUser(rt, "store-empty", question, choices);
  if (answer.startsWith("backup:")) {
    const chosen = valid.find((b) => `backup:${b.name}` === answer);
    if (chosen && fs.existsSync(chosen.file)) {
      fs.copyFileSync(chosen.file, file);
      rt.log.success(`Saved data restored from ${chosen.name}.`);
      return;
    }
    rt.log.warn("The chosen backup is no longer available; starting with empty saved data.");
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{}\n");
  rt.log.info("Saved data starts empty.");
}

/** Questions waiting for XC Circuit's answer (bots started from the editor). */
const pendingAnswers = new Map();

/**
 * Asks the person running the bot to pick one of `choices` ({value, label}).
 * From XC Circuit: a dialog in the app. In a terminal: a numbered list. With
 * nobody to ask (a service): the first choice, logged.
 */
function askUser(rt, id, question, choices) {
  if (rt.debug && process.argv.includes("--stop-on-input")) {
    rt.emit("ask", { id, text: question, choices });
    return new Promise((resolve) => pendingAnswers.set(id, (value) => resolve(choices.some((c) => c.value === value) ? value : choices[0].value)));
  }
  if (process.stdin.isTTY) {
    const readline = require("readline");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const list = choices.map((c, i) => `  ${i + 1}) ${c.label}`).join("\n");
    return new Promise((resolve) => {
      let answered = false;
      // Input closed (Ctrl+D, or a pipe ending) before an answer: take the first.
      rl.on("close", () => {
        if (!answered) {
          rt.log.warn(`${question} No answer, so: ${choices[0].label}.`);
          resolve(choices[0].value);
        }
      });
      const ask = () =>
        rl.question(`\n${question}\n${list}\nChoose 1-${choices.length}: `, (reply) => {
          const n = Number.parseInt(String(reply).trim(), 10);
          if (n >= 1 && n <= choices.length) {
            answered = true;
            rl.close();
            resolve(choices[n - 1].value);
          } else {
            ask();
          }
        });
      ask();
    });
  }
  rt.log.warn(`${question} Nobody can answer here, so: ${choices[0].label}.`);
  return Promise.resolve(choices[0].value);
}

/**
 * The key of a stored-data bucket: `user:123`, `member:<server>:<user>`.
 * With two ids (members), a `:` inside one is written as %3A, so
 * ("1:2", "3") and ("1", "2:3") don't share a bucket. A single id is kept
 * as it is, as it always was.
 */
function storeKey([scope, ...ids]) {
  return [scope, ...ids.map((id) => (ids.length > 1 ? keyPart(id) : String(id?.id ?? id)))].join(":");
}

function keyPart(id) {
  return String(id?.id ?? id).replace(/[%:]/g, encodeURIComponent);
}

/** Saved data (ctx.store): one JSON file, written safely and in batches. */
class Store {
  constructor(dir, rt, metaDir = dir) {
    this.rt = rt;
    this.metaDir = metaDir || dir;
    this.file = path.join(dir, "store.json");
    this.data = {};
    /** A message for the log once it exists, e.g. about a damaged file. */
    this.note = null;
    let text = null;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch {
      // No saved data yet.
    }
    if (text !== null) {
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        this.data = parsed;
      } catch (e) {
        // Never overwrite data that can't be read: keep it next to the new file.
        let backup = this.file.replace(/\.json$/, `.damaged-${Date.now()}.json`);
        for (let i = 2; fs.existsSync(backup); i++) backup = this.file.replace(/\.json$/, `.damaged-${Date.now()}-${i}.json`);
        try {
          fs.renameSync(this.file, backup);
          this.note = `Saved data couldn't be read (${e.message}), so it starts empty. The old file was kept as ${path.basename(backup)}.`;
        } catch (err) {
          this.note = `Saved data couldn't be read (${e.message}) or moved aside (${err.message}); it won't be saved over.`;
          this.readOnly = true;
        }
      }
    }
    this.timer = null;
    this.failures = 0;
    this.maxFlushRetries = 6;
    openStores.add(this);
  }

  save(delayMs = 250) {
    if (this.timer || this.readOnly) return;
    this.timer = setTimeout(() => this.flush(), delayMs);
  }

  /** Writes pending changes now. */
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.readOnly) return;
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const fd = fs.openSync(tmp, "w");
      try {
        fs.writeFileSync(fd, JSON.stringify(this.data, null, 2));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      // Retry brief EPERM/EBUSY sharing locks on Windows (AV/search indexer).
      let lastErr = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          fs.renameSync(tmp, this.file);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (err && (err.code === "EPERM" || err.code === "EBUSY") && attempt < 3) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1));
            continue;
          }
          throw err;
        }
      }
      if (lastErr) throw lastErr;
      this.failures = 0;
    } catch (e) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
      this.failures = (this.failures || 0) + 1;
      const maxRetries = this.maxFlushRetries ?? 6;
      const logErr = (msg) => (this.rt && this.rt.log ? this.rt.log.error(msg) : console.error(msg));
      if (this.failures <= maxRetries) {
        const delay = Math.min(60_000, 250 * 2 ** this.failures);
        this.save(delay);
        logErr(`Could not save stored data (retry ${this.failures}/${maxRetries} in ${delay} ms): ${e.message}`);
      } else {
        logErr(`Could not save stored data after ${this.failures} attempts (${e.message}); pausing automatic retries until the next change.`);
      }
    }
  }

  /** Writes only if a save was waiting. */
  flushPending() {
    if (this.timer) this.flush();
  }

  /** Value `name` of bucket `bucket` changed (or was deleted). */
  changed(bucket, name) {
    this.failures = 0;
    this.save(250);
  }

  /** Writes what's waiting, for a bot that is about to end. */
  async flushAll() {
    this.flushPending();
  }

  scope(...parts) {
    const key = storeKey(parts);
    const bucket = () => getOrObj(this.data, key);
    return {
      // By the bucket's own names only: every object also answers to
      // `constructor`, `toString` and the like, which nobody stored.
      get: async (k, fallback) => (owns(bucket(), k) ? readOwn(bucket(), k) : fallback),
      has: async (k) => owns(bucket(), k),
      set: async (k, v) => {
        const clean = snapshot(v, 0, new WeakSet(), Infinity);
        putOwn(bucket(), k, clean === undefined ? null : clean);
        this.changed(key, k);
      },
      delete: async (k) => {
        delete bucket()[k];
        this.changed(key, k);
      },
      inc: async (k, by = 1) => {
        const delta = Number(by);
        if (!Number.isFinite(delta)) throw new Error("Amount to add must be a valid number");
        const b = bucket();
        const prev = Number(readOwn(b, k));
        const now = (Number.isFinite(prev) ? prev : 0) + delta;
        if (!Number.isFinite(now)) throw new Error("Stored number grew too large");
        putOwn(b, k, now);
        this.changed(key, k);
        return now;
      },
      push: async (k, v) => {
        const b = bucket();
        const was = readOwn(b, k);
        const clean = snapshot(v, 0, new WeakSet(), Infinity);
        const item = clean === undefined ? null : clean;
        const now = Array.isArray(was) ? [...was, item] : [item];
        putOwn(b, k, now);
        this.changed(key, k);
        return now;
      },
      keys: async () => Object.keys(bucket()),
    };
  }

  /** Every saved bucket of a scope, as { id, values }: all users, or one server's members. */
  each(scope, serverId) {
    const member = scope === "member";
    const prefix = member ? `member:${keyPart(serverId)}:` : `${scope}:`;
    return Object.entries(this.data)
      .filter(([k]) => k.startsWith(prefix))
      .map(([k, values]) => {
        const id = k.slice(prefix.length);
        let decoded = id;
        if (member) {
          try {
            decoded = decodeURIComponent(id);
          } catch {}
        }
        return { id: decoded, values };
      });
  }

  api() {
    return {
      global: () => this.scope("global"),
      server: (id) => this.scope("server", id),
      user: (id) => this.scope("user", id),
      member: (serverId, userId) => this.scope("member", serverId, userId),
      channel: (id) => this.scope("channel", id),
      ns: (name) => this.scope("ns", name),
      each: (scope, serverId) => this.each(scope, serverId),
      flush: () => this.flushPending(),
    };
  }
}
