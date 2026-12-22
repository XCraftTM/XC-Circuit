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

module.exports = {
  id: "core.download_file",
  kind: "action",
  info: {
    name: "Download File",
    description: "Saves a file from the web, or a message's attachment, into the bot's folder.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "files",
    aliases: ["Save attachment", "Download", "Fetch file"],
    tags: ["file", "download", "attachment", "save", "url"],
  },
  look: {
    icon: "folder",
  },
  fields: {
    from: { type: "any", default: "https://", label: "From", description: "A web address, or an attachment of a message." },
    path: { type: "text", default: "downloads/", description: "Where in the bot's folder. Ending in / (or empty): that folder, with the file's own name." },
    maxMb: { type: "number", default: 25, min: 1, max: 500, advanced: true, label: "At most (MB)", description: "Bigger files aren't saved: the block stops with an error." },
    privateOk: { type: "boolean", pin: false, default: false, advanced: true, label: "Private addresses too", description: "An address from ${…} or a wire may only go to the public web, not this computer or its network (people could otherwise make the bot reach those). On: anywhere, for addresses only you choose." },
  },
  outputs: {
    path: { type: "text", description: "The whole path on disk (for Send Message's Files)." },
    name: { type: "text", description: "The file's name." },
    size: { type: "number", description: "Its size in bytes." },
  },
  async run({ fields, ctx }) {
    const fs = require("fs").promises;
    const path = require("path");
    const f = fields.from;
    const url = String((f && typeof f === "object" ? f.url || f.proxyURL : f) ?? "").trim();
    if (!/^https?:\/\//i.test(url)) throw new Error("Download File needs a web address (https://…) or an attachment");
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error("Download File needs a valid web address (https://…)");
    }
    let own = f && typeof f === "object" && (f.name || f.filename);
    if (!own) {
      const seg = parsed.pathname.split("/").pop() || "";
      try {
        own = decodeURIComponent(seg);
      } catch {
        own = seg;
      }
    }
    let name = String(own || "").replace(/[\\/:*?"<>|\0]/g, "_").trim();
    if (!name || name === "." || name === "..") name = "download";
    const target = String(fields.path ?? "").trim();
    const full = place(ctx, !target || /[\\/]$/.test(target) ? `${target}${name}` : target, "write");
    const rawMax = Number(fields.maxMb);
    const maxMb = Number.isFinite(rawMax) && rawMax > 0 ? Math.min(500, Math.max(1, rawMax)) : 25;
    const max = maxMb * 1024 * 1024;
    // An address the author typed goes anywhere; one from ${…} or a wire (an attachment, say) only to the public web.
    const publicOnly = typeof ctx.authored === "function" ? !ctx.authored("from") && !fields.privateOk : !fields.privateOk;
    const timeoutSignal = AbortSignal.timeout(60000);
    const signal = ctx.abortSignal && typeof AbortSignal.any === "function" ? AbortSignal.any([timeoutSignal, ctx.abortSignal]) : timeoutSignal;
    const { res, body: bytes } = await ctx.util.fetch(url, { signal }, { publicOnly, maxBytes: max });
    if (!res.ok) throw new Error(`${parsed.host} answered ${res.status}`);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, bytes);
    return { path: full, name: path.basename(full), size: bytes.length };
  },
};
