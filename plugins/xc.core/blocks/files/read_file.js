const AS = { text: "Text", json: "JSON (an object or list)", csv: "Table (CSV: a list of rows)", lines: "Lines (a list of texts)", bytes: "Bytes (a picture, say)" };
const MISSING = { empty: "Give nothing", error: "Stop with an error" };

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
function place(ctx, p, mode = "read") {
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

/** Rows of a CSV text as objects by its first line; `,`, `;` or tabs, "quoted" values. */
function parseCsv(text) {
  const first = text.split(/\r?\n/, 1)[0];
  const sep = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [head, ...body] = rows.filter((r) => r.some((c) => c !== ""));
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ""])));
}

module.exports = {
  id: "core.read_file",
  kind: "action",
  info: {
    name: "Read File",
    description: "Reads a file from the bot's folder: as text, JSON, a table (CSV), lines or bytes.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "files",
    aliases: ["Load file", "Open file", "Read CSV", "Read JSON", "Spreadsheet"],
    tags: ["file", "read", "load", "csv", "json", "text", "spreadsheet", "table"],
  },
  look: {
    icon: "folder",
  },
  fields: {
    path: { type: "text", default: "notes.txt", required: true, pick: "file", description: "Where in the bot's folder, such as notes.txt or tickets/123.json." },
    as: { type: "select", pin: false, default: "text", choices: AS, description: "What the file holds." },
    ifMissing: { type: "select", pin: false, default: "empty", choices: MISSING, advanced: true, label: "If it's missing", description: "When there's no such file: give nothing (Exists is false), or stop with an error." },
  },
  outputs: {
    content: { type: "any", description: "What's in it: a text, an object or list, rows, lines or bytes." },
    exists: { type: "boolean", description: "Whether the file is there." },
    size: { type: "number", description: "Its size in bytes." },
    path: { type: "text", description: "The whole path on disk (for Send Message's Files)." },
  },
  async run({ fields, ctx }) {
    const fs = require("fs").promises;
    const path = require("path");
    const full = place(ctx, fields.path, "read");
    const dataDir = path.resolve((ctx?.runtime && ctx.runtime.dataDir) || process.cwd());
    const storeFile = path.resolve(dataDir, "store.json");
    const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
    if (norm(full) === norm(storeFile) && ctx?.store && typeof ctx.store.flush === "function") {
      ctx.store.flush();
    }
    let bytes;
    try {
      bytes = await fs.readFile(full);
    } catch (e) {
      if (e.code === "ENOENT" && fields.ifMissing !== "error") return { content: null, exists: false, size: 0, path: full };
      if (e.code === "ENOENT") throw new Error(`There's no file ${fields.path} in the bot's folder`);
      if (e.code === "EISDIR") throw new Error(`${fields.path} is a folder: use List Files`);
      throw e;
    }
    const text = () => bytes.toString("utf8").replace(/^﻿/, "");
    let content;
    switch (fields.as) {
      case "json":
        try {
          content = JSON.parse(text());
        } catch (e) {
          throw new Error(`${fields.path} isn't valid JSON: ${e.message}`);
        }
        break;
      case "csv":
        content = parseCsv(text());
        break;
      case "lines":
        content = text().split(/\r?\n/).filter((l, i, all) => l !== "" || i < all.length - 1);
        break;
      case "bytes":
        content = bytes;
        break;
      default:
        content = text();
    }
    return { content, exists: true, size: bytes.length, path: full };
  },
};
