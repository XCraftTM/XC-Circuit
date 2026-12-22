const ACTIONS = { exists: "Check that it's there", delete: "Delete", copy: "Copy", move: "Move or rename", folder: "Make a folder" };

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

module.exports = {
  id: "core.file_action",
  kind: "action",
  info: {
    name: "File Action",
    description: "Checks that a file is there, deletes, copies or moves it, or makes a folder, in the bot's folder.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "files",
    aliases: ["Delete file", "Copy file", "Move file", "Rename file", "File exists", "Make folder"],
    tags: ["file", "delete", "copy", "move", "rename", "exists", "folder", "mkdir"],
  },
  look: {
    icon: "folder",
  },
  fields: {
    action: { type: "select", pin: false, default: "exists", choices: ACTIONS, description: "What to do." },
    path: { type: "text", default: "", required: true, pick: "file", description: "The file (or folder) in the bot's folder." },
    to: { type: "text", default: "", required: true, show: { action: ["copy", "move"] }, description: "Where to: a path in the bot's folder. Folders are made as needed." },
  },
  outputs: {
    exists: { type: "boolean", description: "Whether it's there (after the action: false once deleted)." },
    path: { type: "text", description: "The whole path on disk of the result." },
  },
  async run({ fields, ctx }) {
    const fs = require("fs").promises;
    const path = require("path");
    const action = fields.action || "exists";
    const root = place(ctx, "", "read");
    const srcMode = action === "exists" || action === "copy" ? "read" : "write";
    const full = place(ctx, fields.path, srcMode);
    if (full === root && action !== "exists" && action !== "folder") throw new Error("Choose a file or folder inside the bot's folder");
    const there = (p) => fs.stat(p).then(() => true, () => false);
    switch (action) {
      case "delete":
        await fs.rm(full, { recursive: true, force: true });
        return { exists: false, path: full };
      case "copy":
      case "move": {
        const to = place(ctx, fields.to, "write");
        if (to === root) throw new Error("Choose a destination file or folder inside the bot's folder");
        if (!(await there(full))) throw new Error(`There's no ${fields.path} in the bot's folder`);
        await fs.mkdir(path.dirname(to), { recursive: true });
        if (action === "copy") await fs.cp(full, to, { recursive: true });
        else await fs.rename(full, to);
        return { exists: true, path: to };
      }
      case "folder":
        await fs.mkdir(full, { recursive: true });
        return { exists: true, path: full };
      case "exists":
        return { exists: await there(full), path: full };
      default:
        throw new Error(`Unknown file action "${action}"`);
    }
  },
};
