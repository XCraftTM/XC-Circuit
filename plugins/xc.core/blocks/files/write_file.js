const AS = { auto: "As it is", text: "Text", json: "JSON", csv: "Table (CSV)" };
const MODES = { replace: "Replace the file", append: "Add to its end" };

function isProtectedPath(relPath, mode = "read") {
  const path = require("path");
  const raw = String(relPath ?? "").replace(/\\/g, "/").trim();
  const stripped = raw.replace(/^\/+/, "");
  if (!stripped) return false;
  const cleaned = path.posix.normalize(stripped).replace(/^(?:\.\/|\/)+/, "");
  if (!cleaned || cleaned === ".") return false;
  const normSeg = (s) => {
    let t = s.toLowerCase();
    const colon = t.indexOf(":");
    if (colon >= 0) t = t.slice(0, colon);
    return t.replace(/[. ]+$/, "");
  };
  const segs = cleaned.split("/").filter(Boolean).map(normSeg);
  if (!segs.length) return false;
  const first = segs[0];
  if (first === ".circuit" || first === ".git" || first === "node_modules") return true;
  for (const s of segs) {
    if (s === ".env" || (s.startsWith(".env.") && s !== ".env.example")) return true;
  }
  if (segs.length === 1 && (first === "index.js" || first === "package.json" || first === "package-lock.json" || first === ".gitignore")) return true;
  if (mode === "write") {
    if (segs.length === 1 && first === "store.json") return true;
    const last = segs[segs.length - 1];
    if (last.endsWith(".db-wal") || last.endsWith(".db-shm") || last.endsWith(".sqlite-wal") || last.endsWith(".sqlite-shm")) return true;
  }
  return false;
}

/** A path inside the bot's files root (bot root in Layout 3, data/files in older layouts); nothing outside it or protected. */
function place(ctx, p, mode = "write") {
  const fs = require("fs");
  const path = require("path");
  const dataDir = path.resolve((ctx?.runtime && ctx.runtime.dataDir) || process.cwd());
  const root = path.resolve((ctx?.runtime && ctx.runtime.filesDir) || path.join(dataDir, "files"));
  const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
  const protectRoot = norm(root) === norm(dataDir);
  if (ctx?.util && typeof ctx.util.safeFilePath === "function") {
    return ctx.util.safeFilePath(root, p, { root: true, mode, protectRoot });
  }
  const folderLabel = protectRoot ? "the bot's folder" : "the bot's files folder";
  const raw = String(p ?? "").trim();
  if (raw.includes("\0")) throw new Error(`"${p}" isn't a valid file path`);
  if (path.posix.isAbsolute(raw) || path.win32.isAbsolute(raw)) throw new Error(`"${p}" is a path on the computer: use one inside ${folderLabel}, such as notes/today.txt`);
  const within = (candidate, base) => {
    const rel = path.relative(norm(base), norm(candidate));
    return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
  };
  const checkProtected = (candidate, base) => {
    if (!protectRoot) return;
    if (isProtectedPath(path.relative(base, candidate), mode)) {
      throw new Error(`"${p}" is a protected bot file and can't be ${mode === "write" ? "changed" : "read"} by file blocks`);
    }
  };
  const full = path.resolve(root, raw);
  if (!within(full, root)) throw new Error(`"${p}" is outside ${folderLabel}: use a path such as notes/today.txt`);
  checkProtected(full, root);
  let realRoot = root;
  try {
    realRoot = fs.realpathSync(root);
  } catch {}
  const rel = path.relative(root, full);
  if (rel) {
    let cur = root;
    const segs = rel.split(path.sep);
    for (let idx = 0; idx < segs.length; idx++) {
      cur = path.join(cur, segs[idx]);
      let lstat;
      try {
        lstat = fs.lstatSync(cur);
      } catch (e) {
        if (e.code === "ENOENT" || e.code === "ENOTDIR") break;
        throw e;
      }
      if (lstat.isSymbolicLink()) {
        let target;
        try {
          target = fs.realpathSync(cur);
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
          let hop = cur;
          for (let i = 0; i < 16; i++) {
            const linkTarget = fs.readlinkSync(hop);
            const parentReal = fs.realpathSync(path.dirname(hop));
            hop = path.resolve(parentReal, linkTarget);
            if (!within(hop, realRoot) && !within(hop, root)) throw new Error(`"${p}" points outside ${folderLabel}`);
            try {
              if (!fs.lstatSync(hop).isSymbolicLink()) break;
            } catch {
              break;
            }
          }
          target = hop;
        }
        if (!within(target, realRoot)) throw new Error(`"${p}" points outside ${folderLabel}`);
        const rest = segs.slice(idx + 1);
        const resolved = rest.length ? path.join(target, ...rest) : target;
        if (!within(resolved, realRoot)) throw new Error(`"${p}" points outside ${folderLabel}`);
        checkProtected(resolved, realRoot);
      }
    }
  }
  return full;
}

function safeJson(v, space = 0) {
  const stack = [];
  try {
    const out = JSON.stringify(
      v,
      function (_key, val) {
        if (typeof val === "bigint") return val.toString();
        if (val !== null && typeof val === "object") {
          while (stack.length && stack[stack.length - 1] !== this) stack.pop();
          if (stack.includes(val)) return "[Circular]";
          stack.push(val);
        }
        return val;
      },
      space,
    );
    return out === undefined ? "null" : out;
  } catch (e) {
    throw new Error(`Could not turn that value into JSON: ${e.message}`);
  }
}

const cell = (v) => {
  const s = v == null ? "" : typeof v === "object" ? safeJson(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Rows (objects) as CSV, with a first line of column names unless `head` is false. */
function toCsv(rows, head = true) {
  const list = (Array.isArray(rows) ? rows : [rows]).filter((r) => r != null);
  const keys = [...new Set(list.flatMap((r) => (typeof r === "object" ? Object.keys(r) : ["value"])))];
  const lines = list.map((r) => keys.map((k) => cell(typeof r === "object" ? r[k] : r)).join(","));
  return (head ? [keys.map(cell).join(","), ...lines] : lines).join("\n") + "\n";
}

module.exports = {
  id: "core.write_file",
  kind: "action",
  info: {
    name: "Write File",
    description: "Saves text, JSON, a table (CSV) or bytes (a picture from Build Canvas) as a file in the bot's folder, or adds to its end.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "files",
    aliases: ["Save file", "Write CSV", "Write JSON", "Append to file", "Log to file"],
    tags: ["file", "write", "save", "append", "csv", "json", "text", "log"],
  },
  look: {
    icon: "folder",
  },
  fields: {
    path: { type: "text", default: "notes.txt", required: true, pick: "file", description: "Where in the bot's folder, such as notes.txt or tickets/123.json. Folders are made as needed." },
    content: { type: "any", pin: true, description: "What to save: a text, an object or list, rows for a table, or a picture." },
    as: { type: "select", pin: false, default: "auto", choices: AS, description: "As it is: texts as text, pictures as bytes, objects and lists as JSON." },
    mode: { type: "select", pin: false, default: "replace", choices: MODES, description: "Adding to a table leaves out the column names when the file has them already." },
  },
  outputs: {
    path: { type: "text", description: "The whole path on disk (for Send Message's Files)." },
    size: { type: "number", description: "The file's size now, in bytes." },
  },
  async run({ fields, ctx }) {
    const fs = require("fs").promises;
    const path = require("path");
    const root = place(ctx, "", "read");
    const full = place(ctx, fields.path, "write");
    if (full === root) throw new Error("Choose a file inside the bot's folder");
    await fs.mkdir(path.dirname(full), { recursive: true });
    const v = fields.content;
    const append = fields.mode === "append";
    const exists = await fs.stat(full).then((s) => s.size > 0, () => false);
    let data;
    const isBytes = Buffer.isBuffer(v) || v instanceof Uint8Array || Buffer.isBuffer(v?.attachment) || v?.attachment instanceof Uint8Array;
    const as = fields.as === "auto" ? (isBytes ? "bytes" : v !== null && typeof v === "object" ? "json" : "text") : fields.as;
    switch (as) {
      case "bytes":
        if (Buffer.isBuffer(v)) data = v;
        else if (v instanceof Uint8Array) data = Buffer.from(v);
        else if (v && Buffer.isBuffer(v.attachment)) data = v.attachment;
        else if (v && v.attachment instanceof Uint8Array) data = Buffer.from(v.attachment);
        else throw new Error("Write File (bytes) needs bytes or a picture (such as from Build Canvas)");
        break;
      case "json":
        data = safeJson(v ?? null, 2) + (append ? "\n" : "");
        break;
      case "csv":
        data = toCsv(v, !(append && exists));
        break;
      default: {
        const text = v == null ? "" : typeof v === "object" ? safeJson(v) : String(v);
        data = text;
        if (append) {
          // Added text starts on a line of its own, and ends one (read only the last byte).
          let last = "\n";
          if (exists) {
            const fh = await fs.open(full, "r");
            try {
              const st = await fh.stat();
              if (st.size > 0) {
                const buf = Buffer.alloc(1);
                await fh.read(buf, 0, 1, st.size - 1);
                last = buf.toString("utf8");
              }
            } finally {
              await fh.close();
            }
          }
          data = `${last === "\n" ? "" : "\n"}${text}${/\n$/.test(text) ? "" : "\n"}`;
        }
      }
    }
    if (append) await fs.appendFile(full, data);
    else await fs.writeFile(full, data);
    return { path: full, size: (await fs.stat(full)).size };
  },
};
