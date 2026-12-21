const AS = { auto: "As it is", text: "Text", json: "JSON", csv: "Table (CSV)" };
const MODES = { replace: "Replace the file", append: "Add to its end" };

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
    description: "Saves text, JSON, a table (CSV) or bytes (a picture from Build Canvas) as a file in the bot's files folder, or adds to its end.",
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
    path: { type: "text", default: "notes.txt", required: true, description: "Where in the bot's files folder, such as notes.txt or tickets/123.json. Folders are made as needed." },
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
    const root = place(ctx, "");
    const full = place(ctx, fields.path);
    if (full === root) throw new Error("Choose a file inside the files folder");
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
