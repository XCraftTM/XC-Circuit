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

function filesRoot(ctx) {
  const path = require("path");
  const dataDir = path.resolve((ctx?.runtime && ctx.runtime.dataDir) || process.cwd());
  const root = path.resolve((ctx?.runtime && ctx.runtime.filesDir) || path.join(dataDir, "files"));
  const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
  return { root, protectRoot: norm(root) === norm(dataDir) };
}

function isProtected(ctx, relPath, mode = "read") {
  if (ctx?.util && typeof ctx.util.isProtectedBotPath === "function") return ctx.util.isProtectedBotPath(relPath, mode);
  return isProtectedPath(relPath, mode);
}

/** A path inside the bot's files root (bot root in Layout 3, data/files in older layouts); nothing outside it or protected. */
function place(ctx, p, mode = "read") {
  const fs = require("fs");
  const path = require("path");
  const { root, protectRoot } = filesRoot(ctx);
  if (ctx?.util && typeof ctx.util.safeFilePath === "function") {
    return ctx.util.safeFilePath(root, p, { root: true, mode, protectRoot });
  }
  const folderLabel = protectRoot ? "the bot's folder" : "the bot's files folder";
  const raw = String(p ?? "").trim();
  if (raw.includes("\0")) throw new Error(`"${p}" isn't a valid file path`);
  if (path.posix.isAbsolute(raw) || path.win32.isAbsolute(raw)) throw new Error(`"${p}" is a path on the computer: use one inside ${folderLabel}, such as notes/today.txt`);
  const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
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

/** `*.png`, `report-*` as a test for names (collapses repeated `*` to prevent glob ReDoS). */
function matcher(pattern) {
  const p = String(pattern ?? "").trim().replace(/\*+/g, "*");
  if (!p) return () => true;
  const re = new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
  return (name) => re.test(name);
}

module.exports = {
  id: "core.list_files",
  kind: "action",
  info: {
    name: "List Files",
    description: "The files (and folders) in a folder of the bot's folder, newest first.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "files",
    aliases: ["Files in folder", "Directory", "Folder contents"],
    tags: ["file", "folder", "list", "directory"],
  },
  look: {
    icon: "folder",
  },
  fields: {
    folder: { type: "text", default: "", description: "A folder in the bot's folder. Empty: the bot's folder itself." },
    match: { type: "text", default: "", description: "Only names like this: *.png, report-*. Empty: all." },
    deep: { type: "boolean", pin: false, default: false, advanced: true, label: "Folders inside too", description: "Also list what's in the folders inside it." },
  },
  outputs: {
    files: { type: "list<object>", description: "Each with name, path (inside the bot's folder), size, modified (a date) and folder (true for folders)." },
    count: { type: "number", description: "How many." },
  },
  async run({ fields, ctx }) {
    const fs = require("fs").promises;
    const path = require("path");
    const { root, protectRoot } = filesRoot(ctx);
    const start = place(ctx, fields.folder, "read");
    const ok = matcher(fields.match);
    const out = [];
    const walk = async (dir) => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (e) {
        if (e.code === "ENOENT") return;
        throw e;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        const rel = path.relative(root, full).split(path.sep).join("/");
        if (protectRoot && isProtected(ctx, rel, "read")) continue;
        if (e.isSymbolicLink()) {
          // Skip symlinks that escape the bot's folder, point to protected files, or are broken.
          try {
            place(ctx, rel, "read");
          } catch {
            continue;
          }
        }
        let stat;
        try {
          stat = await fs.stat(full);
        } catch (err) {
          if (err.code === "ENOENT" || err.code === "EACCES" || err.code === "ELOOP") continue;
          throw err;
        }
        const isDir = e.isDirectory();
        if (ok(e.name)) out.push({ name: e.name, path: rel, size: isDir ? 0 : stat.size, modified: stat.mtime, folder: isDir });
        if (isDir && fields.deep) await walk(full);
      }
    };
    await walk(start);
    out.sort((a, b) => b.modified - a.modified);
    return { files: out, count: out.length };
  },
};
