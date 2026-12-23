// Runtime library for the Fluxer Bot mode: creates the fluxer.js client and
// logs in. Blocks reach it as ctx.fluxer: the client, and helpers they share
// (text commands, ids from mentions, embeds).

const STARTUP_TIMEOUT_MS = 60_000;
const IMAGE_TIMEOUT_MS = 30_000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TIMEOUT_MS = 2_147_483_647;

function offListener(emitter, event, fn) {
  if (!emitter || !fn) return;
  if (typeof emitter.off === "function") emitter.off(event, fn);
  else if (typeof emitter.removeListener === "function") emitter.removeListener(event, fn);
}

module.exports = {
  id: "fluxer",

  async setup(rt) {
    const { Client } = rt.require("@fluxerjs/core");
    const instanceUrl = String(rt.setting("instanceUrl") ?? "").trim();
    const locale = String(rt.setting("locale") ?? "").trim();
    const opts = {};
    if (locale) opts.locale = locale;
    let client;
    if (instanceUrl) {
      if (typeof Client.fromDiscovery === "function") {
        client = await Client.fromDiscovery(instanceUrl, Object.keys(opts).length ? opts : undefined);
      } else {
        client = new Client({ ...opts, instance: { api_public: instanceUrl } });
      }
    } else {
      client = Object.keys(opts).length ? new Client(opts) : new Client();
    }
    // Each event block attaches its own listener; avoid Node's MaxListenersExceededWarning on >10 blocks.
    client.setMaxListeners?.(0);
    client.on("error", (e) => rt.log.error(`Fluxer: ${e?.message ?? e}`));
    return makeApi(client, () => rt.setting("prefix"), rt);
  },

  async start(rt, api, opts = {}) {
    const token = rt.secret("token");
    if (!token) {
      throw new Error("No bot token set. Add it in Bot › Settings (or FLUXER_BOT_TOKEN in .env for exported bots).");
    }
    const client = api.client;
    const timeoutMs = Number(opts?.startupTimeoutMs) > 0 ? Number(opts.startupTimeoutMs) : STARTUP_TIMEOUT_MS;
    let onReady;
    let onError;
    let onClose;
    let timer = null;
    let settled = false;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      offListener(client, "ready", onReady);
      offListener(client, "error", onError);
      offListener(client, "close", onClose);
      offListener(client, "disconnect", onClose);
      offListener(client, "invalidated", onClose);
    };

    const ready = new Promise((resolve, reject) => {
      const finish = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve();
      };
      onReady = () => {
        const servers = client.guilds?.size ?? 0;
        rt.log.success(`Logged in as ${client.user?.username ?? "the bot"} · ${servers} servers`);
        finish(null);
      };
      onError = (e) => finish(new Error(`Login failed: ${e?.message ?? e}`));
      onClose = (e) => {
        const detail = e?.message ? `: ${e.message}` : typeof e === "number" ? ` (code ${e})` : "";
        finish(new Error(`Fluxer closed the connection before the bot was ready${detail}`));
      };
      client.once?.("ready", onReady);
      client.once?.("error", onError);
      client.once?.("close", onClose);
      client.once?.("disconnect", onClose);
      client.once?.("invalidated", onClose);
      timer = setTimeout(() => finish(new Error(`Timed out waiting for Fluxer to finish logging in (${Math.round(timeoutMs / 1000)} s)`)), timeoutMs);
    });
    // Prevent unhandledRejection if ready rejects while login() itself throws.
    ready.catch(() => {});

    try {
      try {
        await client.login(token);
      } catch (e) {
        throw new Error(`Login failed: ${e?.message ?? e}`);
      }
      // Wait until the client emits ready so Bot Started sees populated guilds and user.
      if (settled || !client.isReady?.()) await ready;
    } finally {
      cleanup();
    }
  },
};

/** Normalizes Arrays, Collections, Maps and Sets into a plain Array. */
function asArray(value) {
  if (value == null) return [];
  if (Array.isArray(value)) return value;
  if (value instanceof Map || (typeof value === "object" && typeof value.values === "function")) {
    return [...value.values()];
  }
  if (typeof value === "object" && typeof value[Symbol.iterator] === "function") {
    return [...value];
  }
  return [];
}

/** Safely converts a value to a string (never crashes on Object.create(null) or symbols). */
function safeStr(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object") {
    try {
      return String(v);
    } catch {
      return "";
    }
  }
  return String(v);
}

/**
 * Normalizes an emoji for Fluxer's REST API:
 * `<a:name:id>` -> `a:name:id`, `<:name:id>` -> `name:id`, Unicode/plain stays trimmed.
 */
function parseEmoji(raw) {
  const s = safeStr(raw).trim();
  if (!s) return "";
  const m = /^<(a?):([^:\s<>]+):(\d+)>$/.exec(s);
  if (m) return m[1] ? `a:${m[2]}:${m[3]}` : `${m[2]}:${m[3]}`;
  return s;
}

/** Whether a filter string (`👍`, `party`, `99`, `party:99`, `<a:party:99>`) matches a reaction emoji object. */
function matchEmoji(want, emoji) {
  const w = safeStr(want).trim();
  if (!w) return true;
  if (!emoji || typeof emoji !== "object") return false;
  const name = emoji.name != null ? safeStr(emoji.name) : "";
  const eid = emoji.id != null ? safeStr(emoji.id) : "";
  if (name && w === name) return true;
  if (eid && w === eid) return true;
  if (eid) {
    const normWant = parseEmoji(w);
    if (normWant === `${name}:${eid}` || normWant === `a:${name}:${eid}`) return true;
    const m = /^(?:a:)?([^:]+):(\d+)$/.exec(normWant);
    if (m && m[2] === eid && (!name || m[1] === name)) return true;
  }
  return false;
}

/** Parses an integer safely (rejects NaN/Infinity/blank/objects) and clamps it to [min, max]. */
function clampInt(value, fallback, min, max) {
  const empty =
    value === null ||
    value === undefined ||
    typeof value === "object" ||
    typeof value === "symbol" ||
    (typeof value === "string" && !value.trim());
  const raw = empty ? NaN : Number(value);
  const n = Number.isFinite(raw) ? Math.floor(raw) : fallback;
  return Math.min(max, Math.max(min, n));
}

/** 32-bit-safe async sleep with AbortSignal support and optional timer unref. */
function sleep(ms, signal, { unref = false } = {}) {
  const total = Number(ms);
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("Aborted"));
  if (!Number.isFinite(total) || total <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let remaining = total;
    let timer = null;
    const onAbort = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      reject(signal.reason ?? new Error("Aborted"));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const step = () => {
      const chunk = Math.min(remaining, MAX_TIMEOUT_MS);
      remaining -= chunk;
      timer = setTimeout(() => {
        timer = null;
        if (remaining > 0) step();
        else {
          if (signal) signal.removeEventListener("abort", onAbort);
          resolve();
        }
      }, chunk);
      if (unref) timer.unref?.();
    };
    step();
  });
}

/** Names a Fluxer entity object if it clearly isn't a channel, otherwise null. */
function nonChannelKind(v) {
  const ctor = v?.constructor?.name || "";
  if (/^_?User$/.test(ctor) || v.username !== undefined) return "user";
  if (
    /^_?(Partial)?GuildMember$/.test(ctor) ||
    (v.roles !== undefined && (v.user !== undefined || v.guild !== undefined || v.guildId !== undefined)) ||
    (v.user !== undefined && (v.guild !== undefined || v.guildId !== undefined || v.nick !== undefined || v.joinedAt !== undefined))
  ) {
    return "member";
  }
  if (/^_?Webhook$/.test(ctor) || (v.token !== undefined && typeof v.createWebhook !== "function")) return "webhook";
  if (/^_?Message$/.test(ctor) || v.author !== undefined || (v.channelId !== undefined && typeof v.isTextBased !== "function" && v.threads == null)) {
    return "message";
  }
  if (/^_?Guild$/.test(ctor) || typeof v.fetchRoles === "function" || typeof v.fetchChannels === "function" || typeof v.fetchMember === "function") return "server";
  if (/^_?Role$/.test(ctor) || v.hoist !== undefined || v.mentionable !== undefined || (v.color !== undefined && v.position !== undefined)) return "role";
  if (/^_?Invite$/.test(ctor) || (v.code !== undefined && v.uses !== undefined)) return "invite";
  return null;
}

/** Whether an object is a Fluxer channel (and not a User, Message, Guild, Role, Member or Webhook). */
function isChannelObject(v) {
  if (!v || typeof v !== "object") return false;
  if (nonChannelKind(v)) return false;
  return (
    typeof v.isTextBased === "function" ||
    typeof v.type === "number" ||
    typeof v.createStageInstance === "function" ||
    typeof v.createWebhook === "function" ||
    typeof v.createInvite === "function" ||
    typeof v.setSlowmode === "function" ||
    typeof v.setArchived === "function" ||
    v.threads != null ||
    v.permissionOverwrites != null ||
    v.messages != null ||
    /Channel$/.test(v.constructor?.name || "")
  );
}

/** Whether an object looks like a Fluxer server (Guild). */
function isServerObject(v) {
  if (!v || typeof v !== "object") return false;
  if (/^_?Guild$/.test(v.constructor?.name || "")) return true;
  return (
    typeof v.fetchRoles === "function" ||
    typeof v.fetchChannels === "function" ||
    typeof v.fetchMember === "function" ||
    typeof v.fetchBans === "function" ||
    typeof v.fetchBan === "function" ||
    typeof v.fetchAuditLogs === "function" ||
    typeof v.fetchActiveThreads === "function" ||
    typeof v.createChannel === "function" ||
    typeof v.createRole === "function" ||
    typeof v.ban === "function"
  );
}

/** What blocks get as ctx.fluxer. */
function makeApi(client, prefixSetting, rt) {
  const fetcher = rt?.util?.fetch;
  return {
    client,
    /** The text command prefix from Bot › Settings, ! when unset. */
    prefix: () => String(prefixSetting() ?? "").trim() || "!",
    parseCommand,
    id,
    embed,
    asArray,
    parseEmoji,
    matchEmoji,
    clampInt,
    sleep,
    /** A channel from a channel or its id (or <#id>). */
    async channel(value) {
      if (value && typeof value === "object") {
        if (isChannelObject(value)) return value;
        const wrong = nonChannelKind(value);
        if (wrong) throw new Error(`Expected a channel, not a ${wrong}`);
      }
      const channelId = id(value, "channel");
      if (!channelId) throw new Error("Connect a channel or type its id");
      const found =
        typeof client?.channels?.resolve === "function"
          ? await client.channels.resolve(channelId)
          : (client?.channels?.get?.(channelId) ?? null);
      if (!found) throw new Error(`No channel found with the id "${channelId}"`);
      return found;
    },
    /** A user from a user, member or id (or <@id>). */
    async user(value) {
      if (value && typeof value === "object") {
        if (value.username !== undefined) return value;
        if (value.user && typeof value.user === "object") return value.user;
        if (isChannelObject(value) || isServerObject(value)) {
          throw new Error("Connect a user or member, or type their id");
        }
        const wrong = nonChannelKind(value);
        if (wrong && wrong !== "user" && wrong !== "member") {
          throw new Error(`Expected a user or member, not a ${wrong}`);
        }
      }
      const userId = id(value, "user");
      if (!userId) throw new Error("Connect a user or type their id");
      const found =
        typeof client?.users?.resolve === "function"
          ? await client.users.resolve(userId)
          : (client?.users?.get?.(userId) ?? null);
      if (!found) throw new Error(`No user found with the id "${userId}"`);
      return found;
    },
    /** A server member from a member, or a user or id together with the server. */
    async member(value, server) {
      if (value && typeof value === "object") {
        const isPartial = Boolean(value.partial) || /^_?PartialGuildMember$/.test(value.constructor?.name || "");
        if (isPartial) {
          const targetServer = server ?? value.guild ?? (value.guildId ? client?.guilds?.get?.(String(value.guildId)) : null);
          let hydrated = null;
          if (typeof value.fetch === "function") hydrated = await value.fetch().catch(() => null);
          if (!hydrated && targetServer && typeof targetServer.fetchMember === "function" && value.id != null) {
            hydrated = await targetServer.fetchMember(String(value.id)).catch(() => null);
          }
          if (hydrated) return hydrated;
          if (value.roles && (value.guild || value.guildId)) return value;
          throw new Error("Couldn't load that member (they may have left the server)");
        }
        if (value.roles && (value.guild || value.guildId)) return value;
        if (isChannelObject(value) || isServerObject(value)) {
          throw new Error("Connect a member, or a user or id together with the server");
        }
        const wrong = nonChannelKind(value);
        if (wrong && wrong !== "user" && wrong !== "member") {
          throw new Error(`Expected a member or user, not a ${wrong}`);
        }
      }
      const userId = id(value, "user");
      if (!userId) throw new Error("Connect a member or type their id");
      if (!server) throw new Error("Connect the server too, to find a member by id");
      if (typeof server.fetchMember !== "function") {
        throw new Error("Connect a valid server to find a member by id");
      }
      const found = await server.fetchMember(userId);
      if (!found) throw new Error(`No member found with the id "${userId}" in this server`);
      return found;
    },
    /** A server from a server, anything in one (a member, channel, role, message), or its id. */
    async server(value) {
      if (value && typeof value === "object") {
        if (isServerObject(value)) return value;
        if (value.guild && typeof value.guild === "object") return value.guild;
        if (value.guildId) {
          const sid = String(value.guildId);
          const found =
            client?.guilds?.get?.(sid) ??
            (typeof client?.guilds?.resolve === "function" ? await client.guilds.resolve(sid) : null) ??
            (typeof client?.guilds?.fetch === "function" ? await client.guilds.fetch(sid) : null);
          if (!found) throw new Error(`No server found with the id "${sid}"`);
          return found;
        }
        if (value.username !== undefined || value.author !== undefined || isChannelObject(value)) {
          throw new Error("Connect a server, or something in a server");
        }
      }
      const serverId = id(value);
      if (!serverId) throw new Error("Connect a server, or something in it");
      const found =
        client?.guilds?.get?.(serverId) ??
        (typeof client?.guilds?.resolve === "function" ? await client.guilds.resolve(serverId) : null) ??
        (typeof client?.guilds?.fetch === "function" ? await client.guilds.fetch(serverId) : null);
      if (!found) throw new Error(`No server found with the id "${serverId}"`);
      return found;
    },
    imageData: (value) => imageData(value, { fetcher }),
    explainError,
  };
}

/** Whether a hostname or IP literal points at this machine or a private/link-local network. */
function isPrivateHost(hostname) {
  const net = require("net");
  let h = String(hostname ?? "").trim().toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (!h || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h === "metadata.google.internal" || h === "metadata") {
    return true;
  }
  if (net.isIPv4(h)) {
    const [p, q] = h.split(".").map(Number);
    return (
      p === 0 ||
      p === 10 ||
      p === 127 ||
      (p === 100 && q >= 64 && q <= 127) ||
      (p === 169 && q === 254) ||
      (p === 172 && q >= 16 && q <= 31) ||
      (p === 192 && q === 168) ||
      (p === 198 && (q === 18 || q === 19)) ||
      p >= 224
    );
  }
  if (net.isIPv6(h)) {
    const clean = h.split("%")[0];
    if (clean === "::" || clean === "::1") return true;
    const mappedV4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(clean);
    if (mappedV4) return isPrivateHost(mappedV4[1]);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(clean);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    const first = parseInt(clean.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00 || (first & 0xff80) === 0xfe80 || (first & 0xff00) === 0xff00) return true;
  }
  return false;
}

/**
 * An image as Fluxer takes it for emojis, stickers, icons and webhook
 * avatars: a data: URI. Takes a link (downloaded) or a data: URI.
 */
async function imageData(value, opts = {}) {
  const text = safeStr(value).trim();
  if (!text) return null;
  if (text.startsWith("data:")) return text;
  if (!/^https?:\/\//i.test(text)) throw new Error("Give the image as a link (https://…)");
  let parsedUrl;
  try {
    parsedUrl = new URL(text);
  } catch {
    throw new Error("Give the image as a valid web link (https://…)");
  }
  if (!/^https?:$/.test(parsedUrl.protocol)) throw new Error("Give the image as a link (https://…)");

  const maxBytes = Number(opts?.maxBytes) > 0 ? Number(opts.maxBytes) : MAX_IMAGE_BYTES;
  const timeoutMs = Number(opts?.timeoutMs) > 0 ? Number(opts.timeoutMs) : IMAGE_TIMEOUT_MS;
  let res;
  let bytes;

  if (typeof opts?.fetcher === "function") {
    const out = await opts.fetcher(text, { signal: AbortSignal.timeout(timeoutMs) }, { publicOnly: true, maxBytes });
    res = out.res;
    bytes = Buffer.isBuffer(out.body) ? out.body : Buffer.from(out.body || "");
  } else {
    if (isPrivateHost(parsedUrl.hostname)) {
      throw new Error(`${parsedUrl.host} is this computer or a private network; image links must point to the public web`);
    }
    const fetchImpl = typeof opts?.fetch === "function" ? opts.fetch : fetch;
    res = await fetchImpl(text, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
    if (res?.url) {
      try {
        const finalUrl = new URL(res.url);
        if (!/^https?:$/.test(finalUrl.protocol) || isPrivateHost(finalUrl.hostname)) {
          await res.body?.cancel?.().catch(() => {});
          throw new Error(`${finalUrl.host} is this computer or a private network; image links must point to the public web`);
        }
      } catch (e) {
        if (e?.message?.includes("private network")) throw e;
      }
    }
  }

  if (!res?.ok) {
    await res?.body?.cancel?.().catch(() => {});
    throw new Error(`Couldn't download the image: HTTP ${res?.status ?? "error"}`);
  }
  const type = String(res.headers?.get?.("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!type.startsWith("image/")) {
    await res?.body?.cancel?.().catch(() => {});
    throw new Error(`The link didn't return an image (got ${type || "no content type"})`);
  }

  if (!bytes) {
    const tooBig = () => new Error(`The image is too large (over ${Math.round((maxBytes / 1024 / 1024) * 10) / 10} MB)`);
    if (Number(res.headers?.get?.("content-length")) > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      throw tooBig();
    }
    if (res.body && typeof res.body[Symbol.asyncIterator] === "function") {
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buf.length;
        if (size > maxBytes) {
          await res.body?.cancel?.().catch(() => {});
          throw tooBig();
        }
        chunks.push(buf);
      }
      bytes = Buffer.concat(chunks);
    } else {
      bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > maxBytes) throw tooBig();
    }
  } else if (bytes.length > maxBytes) {
    throw new Error(`The image is too large (over ${Math.round((maxBytes / 1024 / 1024) * 10) / 10} MB)`);
  }

  return `data:${type};base64,${bytes.toString("base64")}`;
}

/** Fluxer's names for permissions, where the flag name doesn't read well. */
const PERMISSION_NAMES = {
  ManageGuild: "Manage Server",
  ManageExpressions: "Manage Expressions",
  ModerateMembers: "Timeout Members",
  CreateInstantInvite: "Create Invite",
  ViewChannel: "View Channels",
  RequestToSpeak: "Request to Speak",
};
const permissionName = (flag) => PERMISSION_NAMES[flag] || String(flag).replace(/([a-z])([A-Z])/g, "$1 $2");

/** The permissions a block needs: a list, or a list per value of one field. */
function neededPermissions(def, values) {
  const p = def?.permissions;
  if (Array.isArray(p)) return p;
  if (p && typeof p === "object") {
    for (const [field, byValue] of Object.entries(p)) {
      const list = byValue?.[values?.[field]];
      if (Array.isArray(list)) return list;
    }
  }
  return [];
}

/** A refused request (403) in plain words: which permission the bot needs. */
function explainError(err, def, values) {
  const status = Number(err?.statusCode ?? err?.status ?? 0);
  const forbidden = status === 403 || /missing.?permissions/i.test(String(err?.code ?? "")) || /missing permissions/i.test(String(err?.message ?? ""));
  if (!forbidden) return null;
  const needed = neededPermissions(def, values).map(permissionName);
  const what = needed.length
    ? `The bot is missing a permission for this. It needs ${needed.length > 1 ? "these" : "this"}: ${needed.join(", ")}.`
    : "The bot is missing a permission for this.";
  return `${what} Give its role ${needed.length > 1 ? "them" : "it"} in the server's role settings (or in the channel's permissions), and keep its role above the roles of the members it changes.`;
}

/**
 * A text command in a message: `!ban @someone spam` with prefix `!` gives
 * { command: "ban", args: ["@someone", "spam"], rest: "@someone spam" }.
 * null when the message doesn't start with the prefix.
 */
function parseCommand(content, prefix) {
  const text = String(content ?? "");
  if (!prefix || !text.startsWith(prefix)) return null;
  const body = text.slice(prefix.length).trim();
  if (!body) return null;
  const token = body.split(/\s+/)[0];
  const command = token.toLowerCase();
  const rest = body.slice(token.length).trim();
  return { command, args: rest ? rest.split(/\s+/) : [], rest };
}

/**
 * The id in a value: an object's id, or a mention or plain id in text
 * (`<@1>`, `<@!1>`, `<@&2>`, `<#3>`, `1`). `kind` picks which mention fits.
 */
function id(value, kind) {
  if (value == null || value === "") return null;
  if (typeof value === "object") {
    const raw = value.id != null ? safeStr(value.id).trim() : "";
    return raw || null;
  }
  const text = safeStr(value).trim();
  const patterns = { user: /^<@!?(\d+)>$/, role: /^<@&(\d+)>$/, channel: /^<#(\d+)>$/ };
  const m = (patterns[kind] || /^<[@#][!&]?(\d+)>$/).exec(text);
  if (m) return m[1];
  return /^\d+$/.test(text) ? text : null;
}

/** Validates an embed URL (skipping empty URLs), naming the exact field when invalid. */
function urlOf(raw, label, allowAttachment = true) {
  const s = safeStr(raw).trim();
  if (!s) return undefined;
  if (/^https?:\/\/\S+$/i.test(s)) return s;
  if (allowAttachment && /^attachment:\/\/\S+$/i.test(s)) return s;
  throw new Error(`${label} isn't a valid ${allowAttachment ? "web or attachment://" : "web"} address: "${s}"`);
}

/**
 * An embed as Fluxer takes it, from the Embed Builder's design. Texts are
 * passed through `fill` (placeholders); the color may be #RRGGBB or 0..0xffffff.
 */
function embed(design, fill = (s) => s, fillVal = null) {
  const e = design && typeof design === "object" ? design : {};
  const t = (s) => (s != null && s !== "" ? safeStr(fill(safeStr(s))) : "");
  const desc = t(e.description).slice(0, 4096);
  const out = { description: desc.trim() ? desc : null };
  const title = t(e.title).slice(0, 256);
  if (title.trim()) out.title = title;
  const url = e.url ? urlOf(t(e.url), "Embed Title link", false) : undefined;
  if (url) out.url = url;
  if (e.color !== undefined && e.color !== null && e.color !== "") {
    if (typeof e.color === "number") {
      if (!Number.isFinite(e.color) || e.color < 0 || e.color > 0xffffff) {
        throw new Error(`"${e.color}" isn't a valid color: use a hex color such as #FF5CA8 or a number from 0 to 16777215`);
      }
      out.color = Math.floor(e.color);
    } else {
      const rawColor = String(fill(String(e.color))).trim();
      const text = rawColor.replace(/^#/, "");
      if (text) {
        const n = /^[0-9a-f]{6}$/i.test(text)
          ? parseInt(text, 16)
          : /^[0-9a-f]{3}$/i.test(text)
            ? parseInt(text.replace(/./g, "$&$&"), 16)
            : NaN;
        if (!Number.isFinite(n)) throw new Error(`"${rawColor}" isn't a hex color: use one such as #FF5CA8 or FF5CA8`);
        out.color = n;
      }
    }
  }
  if (e.author) {
    const authorName = e.author.name ? t(e.author.name).slice(0, 256) : "";
    const iconUrl = e.author.icon ? urlOf(t(e.author.icon), "Embed Author icon URL", true) : undefined;
    const authorUrl = e.author.url ? urlOf(t(e.author.url), "Embed Author link", false) : undefined;
    if (authorName.trim()) {
      out.author = { name: authorName, icon_url: iconUrl, url: authorUrl };
    }
  }
  const fields = [];
  for (const f of Array.isArray(e.fields) ? e.fields : []) {
    if (!f || (!f.name && !f.value)) continue;
    const rawName = t(f.name).slice(0, 256);
    const rawValue = t(f.value).slice(0, 1024);
    if (!rawName.trim() && !rawValue.trim()) continue;
    fields.push({
      name: rawName.trim() ? rawName : "\u200b",
      value: rawValue.trim() ? rawValue : "\u200b",
      inline: Boolean(f.inline),
    });
    if (fields.length >= 25) break;
  }
  if (typeof e.fields_from === "string" && e.fields_from.trim() && fields.length < 25) {
    const rawList = typeof fillVal === "function" ? fillVal(e.fields_from) : fill(e.fields_from);
    const list = Array.isArray(rawList) ? rawList.flat(2) : asArray(rawList).length ? asArray(rawList) : rawList == null || rawList === "" ? [] : [rawList];
    let idx = 0;
    for (const item of list) {
      if (fields.length >= 25) break;
      if (item == null) continue;
      idx++;
      let name = "";
      let value = "";
      let inline = true;
      if (typeof item === "string") {
        const sep = item.indexOf("|");
        if (sep >= 0) {
          name = item.slice(0, sep).trim();
          value = item.slice(sep + 1).trim();
        } else {
          name = `#${idx}`;
          value = item.trim();
          inline = false;
        }
      } else if (typeof item === "object") {
        const rawN = item.name ?? item.title ?? item.key ?? item.label;
        const rawV = item.value ?? item.text ?? item.content ?? item.description;
        name = rawN != null ? safeStr(rawN) : `#${idx}`;
        value = rawV != null ? safeStr(rawV) : "";
        if (typeof item.inline === "boolean") inline = item.inline;
      } else {
        name = `#${idx}`;
        value = safeStr(item);
        inline = false;
      }
      if (!name.trim() && !value.trim()) continue;
      fields.push({
        name: (name.trim() ? name : "\u200b").slice(0, 256),
        value: (value.trim() ? value : "\u200b").slice(0, 1024),
        inline: Boolean(inline),
      });
    }
  }
  if (fields.length) out.fields = fields;
  if (e.footer) {
    const footerText = e.footer.text ? t(e.footer.text).slice(0, 2048) : "";
    const footerIcon = e.footer.icon ? urlOf(t(e.footer.icon), "Embed Footer icon URL", true) : undefined;
    if (footerText.trim()) {
      out.footer = { text: footerText, icon_url: footerIcon };
    }
  }
  const image = e.image ? urlOf(t(e.image), "Embed Image URL", true) : undefined;
  if (image) out.image = { url: image };
  const thumbnail = e.thumbnail ? urlOf(t(e.thumbnail), "Embed Thumbnail URL", true) : undefined;
  if (thumbnail) out.thumbnail = { url: thumbnail };
  if (e.time) {
    const value = t(e.time).trim();
    const date = new Date(/^\d+$/.test(value) ? Number(value) : value);
    if (!Number.isNaN(date.getTime())) out.timestamp = date.toISOString();
  } else if (e.timestamp) out.timestamp = new Date().toISOString();
  return out;
}

// Export shared helpers on module.exports (not `id`, which is the library name "fluxer").
module.exports.asArray = asArray;
module.exports.parseEmoji = parseEmoji;
module.exports.matchEmoji = matchEmoji;
module.exports.clampInt = clampInt;
module.exports.sleep = sleep;

// For tests.
module.exports.helpers = { makeApi, parseCommand, id, embed, imageData, explainError, neededPermissions, asArray, parseEmoji, matchEmoji, clampInt, sleep };
