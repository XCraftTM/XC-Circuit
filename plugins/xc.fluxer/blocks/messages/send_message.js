const fs = require("fs");
const path = require("path");

const MODES = { send: "Send to channel", reply: "Reply to message", edit: "Edit message", dm: "Direct message" };
const BAD_FILE_MSG = "Files expects a file (from Build Canvas, Read/Write/Download File, a web URL, or message attachments)";

function safeNameOf(s) {
  const raw = String(s ?? "").split(/[?#]/)[0].split(/[\\/]/).pop() || "";
  if (!raw) return "file";
  try {
    return decodeURIComponent(raw) || "file";
  } catch {
    return raw || "file";
  }
}

function isProtectedFluxerPath(relPath) {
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
  return segs.length === 1 && (first === "index.js" || first === "package.json" || first === "package-lock.json" || first === ".gitignore");
}

function readDataFile(filePath, ctx) {
  const dataDir = ctx?.runtime?.dataDir;
  const filesDir = ctx?.runtime?.filesDir;
  if (!dataDir && !filesDir) {
    throw new Error(`${BAD_FILE_MSG}: "${filePath}" isn't a web address (https://…)`);
  }
  if (String(filePath).includes("\0")) {
    throw new Error(`"${filePath}" isn't a valid file path`);
  }
  const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
  const within = (candidate, base) => {
    const rel = path.relative(norm(base), norm(candidate));
    return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  const resolvedData = dataDir ? path.resolve(dataDir) : null;
  const root = path.resolve(filesDir || path.join(resolvedData, "files"));
  const protectRoot = Boolean(resolvedData && norm(root) === norm(resolvedData));
  const checkProtected = (rel) => {
    if (!protectRoot) return;
    const isProt = ctx?.util && typeof ctx.util.isProtectedBotPath === "function" ? ctx.util.isProtectedBotPath(rel, "read") : isProtectedFluxerPath(rel);
    if (isProt) throw new Error(`"${safeNameOf(filePath)}" is a protected bot file and can't be sent as a file`);
  };
  const base = (() => {
    try {
      return fs.realpathSync(root);
    } catch {
      return root;
    }
  })();
  const candidate = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(root, filePath);
  const folderLabel = protectRoot ? "the bot's folder" : "the bot's files folder";
  if (!within(candidate, root) && !within(candidate, base)) {
    throw new Error(`${BAD_FILE_MSG}: local files may only come from ${folderLabel}`);
  }
  checkProtected(within(candidate, root) ? path.relative(root, candidate) : path.relative(base, candidate));
  let real;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    throw new Error(`Couldn't read file "${safeNameOf(filePath)}": file not found`);
  }
  if (!within(real, base)) {
    throw new Error(`${BAD_FILE_MSG}: local files may only come from ${folderLabel}`);
  }
  checkProtected(path.relative(base, real));
  return { name: safeNameOf(real), data: fs.readFileSync(real) };
}

/**
 * A file as @fluxerjs/core takes it: a Buffer/Uint8Array, a drawn picture
 * ({ attachment, name } from Build Canvas), a valid https?:// web address,
 * a message Attachment, or a file inside the bot's data folder.
 */
function normalizeFile(f, ctx) {
  if (typeof f === "string") {
    const s = f.trim();
    if (!s) return null;
    if (/^https?:\/\/\S+$/i.test(s)) return { name: safeNameOf(s), url: s };
    return readDataFile(s, ctx);
  }
  if (Buffer.isBuffer(f)) return { name: "file", data: f };
  if (f instanceof Uint8Array) return { name: "file", data: Buffer.from(f.buffer, f.byteOffset, f.byteLength) };
  if (f && typeof f === "object") {
    if (Buffer.isBuffer(f.attachment)) return { name: String(f.name || f.filename || "file"), data: f.attachment };
    if (f.attachment instanceof Uint8Array) {
      return { name: String(f.name || f.filename || "file"), data: Buffer.from(f.attachment.buffer, f.attachment.byteOffset, f.attachment.byteLength) };
    }
    if (typeof f.attachment === "string") {
      const inner = normalizeFile(f.attachment, ctx);
      if (!inner) return null;
      return { ...inner, name: String(f.name || f.filename || inner.name) };
    }
    if (Buffer.isBuffer(f.data)) return { name: String(f.name || f.filename || "file"), data: f.data };
    if (f.data instanceof Uint8Array) {
      return { name: String(f.name || f.filename || "file"), data: Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength) };
    }
    const ctor = f.constructor?.name;
    const isAttachmentLike =
      ctor === "Attachment" ||
      ctor === "AttachmentBuilder" ||
      ((!ctor || ctor === "Object") && typeof f.url === "string" && ("size" in f || "contentType" in f || "filename" in f || "proxyURL" in f || "proxyUrl" in f || "name" in f));
    if (isAttachmentLike && typeof f.url === "string") {
      const url = f.url.trim();
      if (!/^https?:\/\/\S+$/i.test(url)) throw new Error(`${BAD_FILE_MSG}: "${url}" isn't a valid web address`);
      return { name: String(f.filename || f.name || safeNameOf(url)), url };
    }
    if (ctor && ctor !== "Object") {
      throw new Error(`${BAD_FILE_MSG}, not a ${ctor}.`);
    }
  }
  throw new Error(`${BAD_FILE_MSG}.`);
}

module.exports = {
  id: "fluxer.send_message",
  kind: "action",
  info: {
    name: "Send Message",
    description: "Sends a message to a channel or a person, replies to a message, or edits one, with text, embeds and files.",
    author: "XC Team",
    version: "1.2.0",
  },
  search: {
    category: "send",
    aliases: ["Reply", "Respond", "Send DM", "Edit message"],
  },
  look: {
    icon: "send",
  },
  requires: {
    permissions: {
      mode: {
        send: ["ViewChannel", "SendMessages", "EmbedLinks", "AttachFiles"],
        reply: ["SendMessages", "ReadMessageHistory"],
      },
    },
  },
  fields: {
    mode: { type: "select", pin: false, default: "reply", choices: MODES, description: "What kind of message to send." },
    text: { type: "textarea", template: true, default: "", description: "The message text. ${…} holds JavaScript, such as ${author.username}." },
    embeds: { type: "list<fluxer.embed>", pin: true, multi: true, description: "Embeds to attach, from Build Embed." },
    files: { type: "list<any>", pin: "only", multi: true, description: "Files to send: a picture from Build Canvas, web addresses, file paths or attachments of other messages." },
    // Not "ping": a ${ping} in the text (Bot Info's ping) would read this switch.
    pingAuthor: { type: "boolean", default: true, advanced: true, label: "Ping the author", show: { mode: ["reply"] }, description: "Notify the person being replied to." },
    deleteAfter: { type: "number", default: 0, min: 0, advanced: true, label: "Delete after (s)", description: "Delete the sent message after this many seconds. 0 keeps it." },
  },
  outputs: {
    message: { type: "fluxer.message", description: "The message that was sent or edited." },
  },
  define({ values }) {
    const mode = values.mode || "reply";
    const add = {};
    if (mode === "send") add.channel = { type: "fluxer.channel", pin: "only", required: true, after: "", description: "Where to send the message." };
    else if (mode === "dm") add.user = { type: "fluxer.user", pin: "only", required: true, after: "", description: "Who gets the direct message (a member works too)." };
    else add.message = { type: "fluxer.message", pin: "only", required: true, after: "", description: mode === "edit" ? "The message to edit (the bot's own)." : "The message to reply to." };
    // Fluxer can't add files to a message that was sent.
    return { add, hide: mode === "edit" ? ["files"] : [] };
  },
  async run({ fields, ctx }) {
    const mode = fields.mode || "reply";
    const embeds = [fields.embeds].flat().filter(Boolean);
    const files = mode === "edit" ? [] : [fields.files].flat(3).filter((f) => f != null && f !== "").map((f) => normalizeFile(f, ctx)).filter(Boolean);
    const rawText =
      fields.text == null
        ? ""
        : typeof fields.text === "string"
          ? fields.text
          : typeof fields.text === "object"
            ? (() => {
                try {
                  return String(fields.text);
                } catch {
                  return "";
                }
              })()
            : String(fields.text);
    const content = rawText.trim() ? rawText : undefined;
    if (!content && !embeds.length && !files.length && mode !== "edit") {
      throw new Error(
        Array.isArray(fields.files)
          ? "Nothing to send: the Files input received no files (check that the block connected to Files ran and produced a file), and Text and Embeds are empty."
          : "Nothing to send: add text, an embed or a file",
      );
    }
    const payload = { content, embeds: embeds.length ? embeds : undefined, files: files.length ? files : undefined };
    let sent;
    switch (mode) {
      case "send": {
        const ch = await ctx.fluxer.channel(fields.channel);
        if (typeof ch.send !== "function") {
          throw new Error("Messages can't be sent to that channel (a category or forum channel takes none)");
        }
        sent = await ch.send(payload);
        break;
      }
      case "dm": {
        const u = await ctx.fluxer.user(fields.user);
        if (typeof u.send !== "function") {
          throw new Error("Can't send a direct message to that user");
        }
        sent = await u.send(payload);
        break;
      }
      case "edit":
        if (!fields.message || typeof fields.message.edit !== "function") throw new Error("Connect the message to edit");
        sent = await fields.message.edit({ content: rawText, embeds });
        break;
      case "reply":
        if (!fields.message || typeof fields.message.reply !== "function") throw new Error("Connect the message to reply to");
        sent = await fields.message.reply(payload, { ping: fields.pingAuthor !== false });
        break;
      default:
        throw new Error(`Unknown send mode "${mode}"`);
    }
    const seconds = Number(fields.deleteAfter);
    if (Number.isFinite(seconds) && seconds > 0 && sent && typeof sent.delete === "function") {
      const sleepFn = ctx.fluxer.sleep;
      if (typeof sleepFn === "function") {
        sleepFn(seconds * 1000, ctx.abortSignal, { unref: true })
          .then(() => sent.delete().catch(() => {}))
          .catch(() => {});
      } else {
        setTimeout(() => sent.delete().catch(() => {}), Math.min(seconds * 1000, 2_147_483_647)).unref?.();
      }
    }
    return { message: sent };
  },
};
