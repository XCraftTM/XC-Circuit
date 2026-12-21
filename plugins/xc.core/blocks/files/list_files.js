/** A path inside the bot's files folder (data/files); nothing outside it (including via symlinks). */
function place(ctx, p) {
  const fs = require("fs");
  const path = require("path");
  const root = path.resolve(ctx.runtime.dataDir, "files");
  const raw = String(p ?? "").trim();
  if (raw.includes("\0")) throw new Error(`"${p}" isn't a valid file path`);
  // A whole path on any system (/home/…, C:\…) is refused, not read as one inside the folder.
  if (path.posix.isAbsolute(raw) || path.win32.isAbsolute(raw)) throw new Error(`"${p}" is a path on the computer: use one inside the bot's files folder, such as notes/today.txt`);
  const full = path.resolve(root, raw);
  const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
  const inside = (base, target) => norm(target) === norm(base) || norm(target).startsWith(norm(base) + path.sep);
  if (!inside(root, full)) throw new Error(`"${p}" is outside the bot's files folder: use a path such as notes/today.txt`);
  let realRoot = root;
  try {
    realRoot = fs.realpathSync(root);
  } catch {}
  const rel = path.relative(root, full);
  if (rel) {
    let cur = root;
    for (const seg of rel.split(path.sep)) {
      cur = path.join(cur, seg);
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
            if (!inside(realRoot, hop)) throw new Error(`"${p}" is outside the bot's files folder: use a path such as notes/today.txt`);
            try {
              if (!fs.lstatSync(hop).isSymbolicLink()) break;
            } catch {
              break;
            }
          }
          target = hop;
        }
        if (!inside(realRoot, target)) throw new Error(`"${p}" is outside the bot's files folder: use a path such as notes/today.txt`);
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
    description: "The files (and folders) in a folder of the bot's files folder, newest first.",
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
    folder: { type: "text", default: "", description: "A folder in the bot's files folder. Empty: the files folder itself." },
    match: { type: "text", default: "", description: "Only names like this: *.png, report-*. Empty: all." },
    deep: { type: "boolean", pin: false, default: false, advanced: true, label: "Folders inside too", description: "Also list what's in the folders inside it." },
  },
  outputs: {
    files: { type: "list<object>", description: "Each with name, path (inside the files folder), size, modified (a date) and folder (true for folders)." },
    count: { type: "number", description: "How many." },
  },
  async run({ fields, ctx }) {
    const fs = require("fs").promises;
    const path = require("path");
    const root = place(ctx, "");
    const start = place(ctx, fields.folder);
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
        if (e.isSymbolicLink()) {
          // Skip symlinks that escape the files folder or are broken.
          try {
            place(ctx, path.relative(root, full));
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
        if (ok(e.name)) out.push({ name: e.name, path: path.relative(root, full).split(path.sep).join("/"), size: isDir ? 0 : stat.size, modified: stat.mtime, folder: isDir });
        if (isDir && fields.deep) await walk(full);
      }
    };
    await walk(start);
    out.sort((a, b) => b.modified - a.modified);
    return { files: out, count: out.length };
  },
};
