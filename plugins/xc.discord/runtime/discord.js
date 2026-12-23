// Runtime library for the Discord Bot mode: creates the discord.js client with the
// intents the project's event blocks need, logs in, and registers slash commands.
// Blocks reach it as ctx.discord: the client, and the music player (discord-player)
// that the music blocks share.

module.exports = {
  id: "discord",

  setup(rt) {
    const { Client, GatewayIntentBits, Partials } = rt.require("discord.js");
    const names = rt.intents();
    const unknown = names.filter((n) => !(n in GatewayIntentBits));
    if (unknown.length) rt.log.warn(`Unknown intents ignored: ${unknown.join(", ")}`);
    const intents = names.filter((n) => n in GatewayIntentBits).map((n) => GatewayIntentBits[n]);
    if (!intents.includes(GatewayIntentBits.Guilds)) intents.push(GatewayIntentBits.Guilds);
    const sharding = shardOptions(rt.setting("shards"));
    const client = new Client({ intents, partials: [Partials.Channel, Partials.Message, Partials.Reaction], ...sharding });
    // Each event block registers its own listener (interactionCreate, messageCreate …);
    // bots with >10 event blocks would otherwise trigger Node's MaxListenersExceededWarning.
    client.setMaxListeners?.(0);
    // With nobody listening, Node.js ends the bot when the client reports an error.
    client.on("error", (e) => rt.log.error(`Discord: ${e?.message || e}`));
    rt.log.info(`Intents: ${names.length ? names.join(", ") : "Guilds"}`);
    if (sharding.shards) rt.log.info(`Shards: ${sharding.shardCount ?? "chosen by Discord"}`);
    // A run that hasn't answered its button, menu, command or form after 2.5 s
    // answers for itself, so Discord doesn't say "This interaction failed".
    rt.watchRuns?.((outputs) => autoDefer(outputs && outputs.interaction));
    return { client, music: createMusic(rt, client), explainError, autoDefer, awaitAutoDefer, helpers };
  },

  async start(rt, api) {
    const { Events } = rt.require("discord.js");
    const token = rt.secret("token");
    if (!token) {
      throw new Error("No bot token set. Add it in Bot › Settings (or DISCORD_TOKEN in .env for exported bots).");
    }
    let onReady;
    const ready = new Promise((resolve) => {
      onReady = async (client) => {
        rt.log.success(`Logged in as ${client.user.tag} · ${client.guilds.cache.size} servers`);
        resolve(client);
        try {
          await registerCommands(rt, client);
        } catch (e) {
          rt.log.error(`Registering slash commands failed: ${e.message}`);
        }
      };
      api.client.once(Events.ClientReady, onReady);
    });
    try {
      await api.client.login(token);
    } catch (e) {
      api.client.off?.(Events.ClientReady, onReady);
      const hint = /disallowed intents/i.test(e.message)
        ? " Turn on the privileged intents for your bot in the Discord developer portal (Bot › Privileged Gateway Intents)."
        : "";
      throw new Error(`Login failed: ${e.message}.${hint}`);
    }
    // Wait until Discord finishes sending READY + GUILD_CREATE so Bot Started
    // sees populated servers, channels and client.user without needing a Wait block.
    if (!api.client.isReady?.()) await ready;
  },
};

/**
 * Client options for the Shards setting: auto lets Discord choose, a number
 * over 1 runs that many; all in this process (discord.js's internal sharding).
 */
function shardOptions(setting) {
  const s = String(setting ?? "").trim().toLowerCase();
  if (s === "auto") return { shards: "auto" };
  const n = Number(s);
  if (Number.isInteger(n) && n > 1) return { shards: [...Array(n).keys()], shardCount: n };
  return {};
}

module.exports.shardOptions = shardOptions;

/**
 * Discord waits 3 seconds for an answer to a button, menu, command or form.
 * When the run hasn't answered after `ms`, this answers for it: a button or
 * menu quietly (its message stays as it is: what follows is a new message), a
 * command or form with "thinking…" (what follows fills it in). Send Message
 * reads `xcAutoDeferred` to answer the right way afterwards. Returns what
 * stops the wait when the run ends first.
 */
function autoDefer(i, ms = 2500) {
  if (!i || typeof i.isRepliable !== "function" || !i.isRepliable()) return undefined;
  if (typeof i.isAutocomplete === "function" && i.isAutocomplete()) return undefined;
  const timer = setTimeout(() => {
    if (i.replied || i.deferred || i.xcAnswering) return;
    const component = typeof i.isMessageComponent === "function" && i.isMessageComponent();
    i.xcAutoDeferred = component ? "update" : "reply";
    i.xcAutoDeferPromise = Promise.resolve(component ? i.deferUpdate() : i.deferReply()).catch(() => {
      i.xcAutoDeferred = undefined;
    });
  }, ms);
  return () => clearTimeout(timer);
}

/** Waits for any in-flight automatic defer to finish before answering an interaction. */
async function awaitAutoDefer(i) {
  if (i && i.xcAutoDeferPromise) {
    try {
      await i.xcAutoDeferPromise;
    } catch {}
  }
}
module.exports.autoDefer = autoDefer;
module.exports.awaitAutoDefer = awaitAutoDefer;

/** Discord's names for permissions, where the flag name doesn't read well. */
const PERMISSION_NAMES = {
  ManageGuild: "Manage Server",
  ManageGuildExpressions: "Manage Expressions",
  ModerateMembers: "Timeout Members",
  CreateInstantInvite: "Create Invite",
  ViewChannel: "View Channels",
  UseExternalStickers: "Use External Stickers",
  SendPolls: "Create Polls",
};
const permissionName = (flag) => PERMISSION_NAMES[flag] || String(flag).replace(/([a-z])([A-Z])/g, "$1 $2");

/**
 * The permissions a block needs (its `requires.permissions`): a list, or a
 * list per value of one of its fields ({ action: { kick: [...] } }).
 */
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

/** Human-friendly labels for common Discord/builder property names. */
const FIELD_LABELS = {
  custom_id: "custom id",
  icon_url: "icon URL",
  min_values: "minimum picks",
  max_values: "maximum picks",
  min_length: "minimum length",
  max_length: "maximum length",
  accent_color: "accent colour",
  sku_id: "SKU id",
};

const SHAPESHIFT_NAMES = new Set([
  "CombinedError",
  "CombinedPropertyError",
  "ValidationError",
  "ExpectedValidationError",
  "ExpectedConstraintError",
  "MissingPropertyError",
  "UnknownPropertyError",
  "MultiplePossibilitiesConstraintError",
]);

function isShapeshiftError(err) {
  if (!err || typeof err !== "object") return false;
  if (Array.isArray(err.errors)) return true;
  const ctor = err.constructor?.name;
  if (ctor && SHAPESHIFT_NAMES.has(ctor)) return true;
  if (typeof err.constraint === "string" || typeof err.validator === "string") return true;
  return false;
}

function isTrivialUnionBranch(err) {
  if (!err || typeof err !== "object") return false;
  if (err.validator === "s.nullish()" || err.validator === "s.null()" || err.validator === "s.undefined()") return true;
  if (err.validator === "s.literal(V)" && (err.expected === null || err.expected === undefined)) return true;
  return false;
}

function formatShapeshiftLeaf(err, path) {
  const field = path.map((p) => FIELD_LABELS[p] || p).join(".");
  const constraint = String(err.constraint || "");
  const expected = err.expected != null ? String(err.expected) : "";
  const msg = String(err.message || "invalid value");
  const givenText = typeof err.given === "string" && err.given.length > 0
    ? ` (got "${err.given.length > 40 ? err.given.slice(0, 40) + "…" : err.given}")`
    : "";

  let detail = "";
  if (constraint.includes(".url") || /invalid url/i.test(msg)) {
    detail = `must be a valid web URL (starting with https:// or http://)${givenText}`;
  } else if (/expected\.length\s*<=\s*(\d+)/.test(expected)) {
    const n = RegExp.$1;
    detail = `must be at most ${n} characters${typeof err.given === "string" ? ` (got ${err.given.length})` : ""}`;
  } else if (/expected\.length\s*>=\s*(\d+)/.test(expected)) {
    const n = RegExp.$1;
    detail = n === "1" ? "can't be empty" : `must be at least ${n} characters`;
  } else if (/expected\.length\s*===\s*(\d+)/.test(expected)) {
    detail = `must be exactly ${RegExp.$1} characters`;
  } else if (/expected\.length\s*>\s*0/.test(expected)) {
    detail = "can't be empty";
  } else if (/expected\s*>=\s*(-?\d+(?:\.\d+)?)/.test(expected)) {
    detail = `must be at least ${RegExp.$1}`;
  } else if (/expected\s*<=\s*(-?\d+(?:\.\d+)?)/.test(expected)) {
    detail = `must be at most ${RegExp.$1}`;
  } else if (constraint.includes(".int") || /safe integer/i.test(expected)) {
    detail = "must be a whole number";
  } else if (/expected a string/i.test(msg)) {
    detail = "must be text";
  } else if (/expected a number/i.test(msg)) {
    detail = "must be a number";
  } else if (/expected a boolean/i.test(msg)) {
    detail = "must be true or false";
  } else if (/expected an array/i.test(msg)) {
    detail = "must be a list";
  } else if (expected && !msg.includes(expected) && msg !== "Received one or more errors") {
    detail = `${msg} (${expected})`;
  } else {
    detail = msg === "Received one or more errors" ? "invalid value" : msg;
  }

  return field ? `${field}: ${detail}` : detail;
}

function collectShapeshiftErrors(err, path, out, depth = 0) {
  if (!err || depth > 12) return;
  if (Array.isArray(err.errors) && err.errors.length) {
    const isPairs = err.errors.every((x) => Array.isArray(x) && x.length === 2);
    if (isPairs) {
      for (const [prop, sub] of err.errors) {
        collectShapeshiftErrors(sub, path.concat(String(prop)), out, depth + 1);
      }
      return;
    }
    const meaningful = err.errors.filter((x) => !isTrivialUnionBranch(x));
    const list = meaningful.length ? meaningful : err.errors;
    for (const sub of list) {
      collectShapeshiftErrors(sub, path, out, depth + 1);
    }
    return;
  }
  out.push(formatShapeshiftLeaf(err, path));
}

function flattenFormErrors(obj, path, out, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 12) return;
  if (Array.isArray(obj._errors)) {
    const prefix = path.length ? `${path.join(".")}: ` : "";
    for (const entry of obj._errors) {
      const text = entry?.message || entry?.code || "invalid value";
      out.push(`${prefix}${text}`);
    }
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === "_errors" || !v || typeof v !== "object") continue;
    flattenFormErrors(v, path.concat(k), out, depth + 1);
  }
}

/** Plain-English explanations for Discord's most frequent API error codes. */
const DISCORD_API_ERRORS = {
  10003: "That channel wasn't found — it may have been deleted, or the channel id is wrong.",
  10004: "That server wasn't found — the bot may have been removed from it, or the server id is wrong.",
  10007: "That person isn't a member of this server (they may have left or been kicked).",
  10008: "That message wasn't found — it may have been deleted already.",
  10011: "That role wasn't found — it may have been deleted, or the role id is wrong.",
  10013: "That user wasn't found — check that the user id is right.",
  10015: "That webhook wasn't found — it may have been deleted, or the webhook URL is wrong.",
  10062: "This interaction expired — Discord only gives 3 seconds for the first reply (and 15 minutes to edit or follow up). Put slow blocks after Defer or Reply.",
  40005: "The file is too large for Discord's upload limit.",
  40060: "This interaction was already replied to. Use Follow-up or Edit reply instead of Reply.",
  50001: "The bot can't see this channel or server. Give its role the View Channels permission there (Server Settings › Roles, or the channel's permissions).",
  50005: "The bot can't edit a message written by someone else.",
  50006: "Can't send an empty message — add text, an embed, components, files or a sticker.",
  50007: "Couldn't send a DM to that user — they have DMs turned off for this server, blocked the bot, or don't share a server with it.",
  50008: "Messages can't be sent in this kind of channel (such as a category, forum or voice-only channel).",
  50016: "Bulk Delete can only delete between 2 and 100 messages at a time.",
  50024: "Discord doesn't allow that action on this kind of channel.",
  50034: "Discord's Bulk Delete can only delete messages that are less than 14 days old.",
  160004: "A thread already exists on that message.",
};

const DISCORD_STRING_CODES = {
  InteractionAlreadyReplied: "This interaction was already replied to. Use Follow-up or Edit reply instead of Reply.",
  InteractionNotReplied: "This interaction hasn't been replied to yet — reply or defer it before editing or following up.",
  WebhookTokenUnavailable: "This webhook has no token, so the bot can't send messages through it.",
};

/**
 * Turns Discord API errors, Invalid Form Body (50035), and @sapphire/shapeshift
 * builder validation errors into plain English naming the exact cause.
 */
function explainError(err, def, values) {
  if (!err) return null;

  // 1. @sapphire/shapeshift builder validation errors (never show "Received one or more errors").
  if (isShapeshiftError(err) || err.message === "Received one or more errors") {
    const items = [];
    collectShapeshiftErrors(err, [], items);
    const unique = [...new Set(items.filter(Boolean))];
    if (unique.length) {
      const shown = unique.slice(0, 5).join("; ");
      const more = unique.length > 5 ? ` (+${unique.length - 5} more)` : "";
      return `Invalid Discord value: ${shown}${more}.`;
    }
    return "One of the values passed to Discord is invalid (check text lengths, URLs, and required fields).";
  }

  // 2. discord.js string error codes.
  const rawCode = err?.code ?? err?.rawError?.code;
  if (typeof rawCode === "string" && rawCode in DISCORD_STRING_CODES) {
    return DISCORD_STRING_CODES[rawCode];
  }

  // 3. Discord REST API numeric error codes.
  const code = Number(rawCode);
  if (code === 50035) {
    const items = [];
    flattenFormErrors(err?.rawError?.errors, [], items);
    const unique = [...new Set(items.filter(Boolean))];
    if (unique.length) {
      const shown = unique.slice(0, 6).join("; ");
      const more = unique.length > 6 ? ` (+${unique.length - 6} more)` : "";
      return `Discord rejected the request: ${shown}${more}`;
    }
    return `Discord rejected the request because one of the fields is invalid (${err?.rawError?.message || err.message || "code 50035"}).`;
  }

  if (code === 50013) {
    const needed = neededPermissions(def, values).map(permissionName);
    const what = needed.length
      ? `The bot is missing a permission for this. It needs ${needed.length > 1 ? "these" : "this"}: ${needed.join(", ")}.`
      : "The bot is missing a permission for this.";
    return `${what} Give its role ${needed.length > 1 ? "them" : "it"} in Server Settings › Roles (or in the channel's permissions), and keep its role above the roles of the members it changes.`;
  }

  if (Number.isFinite(code) && code in DISCORD_API_ERRORS) {
    return DISCORD_API_ERRORS[code];
  }

  return null;
}

// ---- Shared Discord block helpers (exposed as ctx.discord.helpers) -----------

const MAX_TIMEOUT_MS = 0x7fffffff;
const MODAL_ONLY_BUILDERS = new Set([
  "TextInputBuilder",
  "FileUploadBuilder",
  "LabelBuilder",
  "TextDisplayBuilder",
  "RadioGroupBuilder",
  "CheckboxGroupBuilder",
  "CheckboxBuilder",
]);
const MODAL_ONLY_TYPES = new Set([4, 18, 19, 21, 22, 23]);

function parseId(value, opts = {}) {
  if (value == null) return null;
  let raw = value;
  if (typeof raw === "object") {
    raw = raw.id ?? raw.user?.id ?? null;
    if (raw == null) return null;
  }
  const s = String(raw).trim();
  if (!s) return null;
  const cleaned = s.replace(/^<[@#&!]*|>$/g, "");
  const re = opts && opts.snowflake ? /^\d{15,22}$/ : /^\d{1,22}$/;
  return re.test(cleaned) ? cleaned : null;
}

function clampInt(value, min, max, fallback = min) {
  const n = value === "" || value === null || value === undefined || typeof value === "boolean" ? NaN : Number(value);
  if (!Number.isFinite(n)) return Math.min(max, Math.max(min, Math.trunc(fallback)));
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function cleanReason(reason, max = 512) {
  const s = String(reason ?? "").trim();
  if (!s) return undefined;
  return [...s].slice(0, max).join("");
}

function safeUrl(raw, opts = {}) {
  const o = typeof opts === "string" ? { label: opts } : opts || {};
  const label = o.label || "URL";
  const allowAttachment = Boolean(o.allowAttachment);
  const s = String(raw ?? "").trim();
  if (!s) {
    if (o.required) throw new Error(`${label} is required`);
    return undefined;
  }
  if (/^https?:\/\/[^\s]+$/i.test(s)) {
    try {
      const parsed = new URL(s);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        if (o.maxLen && [...s].length > o.maxLen) throw new Error(`${label} has at most ${o.maxLen} characters`);
        return s;
      }
    } catch (e) {
      if (e && /at most \d+ characters/.test(e.message)) throw e;
    }
  }
  if (allowAttachment && /^attachment:\/\/[^\s]+$/i.test(s)) return s;
  if (o.allowDiscord && /^discord:\/\/[^\s]+$/i.test(s)) {
    if (o.maxLen && [...s].length > o.maxLen) throw new Error(`${label} has at most ${o.maxLen} characters`);
    return s;
  }
  throw new Error(`${label} isn't a valid ${allowAttachment ? "web or attachment://" : "web"} address: "${s}"`);
}

function needGuild(g, label = "server") {
  if (!g || typeof g !== "object") throw new Error(`Connect a ${label}`);
  if (("author" in g && "content" in g) || typeof g.isRepliable === "function" || ("hexColor" in g && !("roles" in g)) || ("username" in g && !("channels" in g))) {
    throw new Error(`Expected a Discord server for ${label}, not a ${g.constructor?.name || "different object"}`);
  }
  return g;
}

function needChannel(c, opts = {}) {
  const o = typeof opts === "string" ? { label: opts } : opts || {};
  const label = o.label || "channel";
  if (!c || typeof c !== "object") throw new Error(`Connect a ${label}`);
  if (
    typeof c.isRepliable === "function" ||
    ("author" in c && "content" in c) ||
    ("hexColor" in c && !("type" in c)) ||
    ("username" in c && !("type" in c)) ||
    ("user" in c && "roles" in c && !("type" in c)) ||
    ("channels" in c && "roles" in c && !("type" in c))
  ) {
    throw new Error(`Expected a Discord channel for ${label}, not a ${c.constructor?.name || "different object"}`);
  }
  const isDM = c.type === 1 || c.type === 3 || (typeof c.isDMBased === "function" && c.isDMBased());
  const isCategory = c.type === 4;
  const isForum = c.type === 15 || c.type === 16;
  const isThread = [10, 11, 12].includes(c.type) || (typeof c.isThread === "function" && c.isThread());
  const isVoice = c.type === 2 || c.type === 13 || (typeof c.isVoiceBased === "function" && c.isVoiceBased());
  const isStage = c.type === 13;

  if (o.guild && isDM) throw new Error("This only works in a server channel, not in a DM");
  if (o.allowThread === false && isThread) throw new Error("This doesn't work on a thread — connect a regular channel");
  if (o.category && c.type !== undefined && !isCategory) throw new Error("Connect a category channel");
  if (o.forum && c.type !== undefined && !isForum) throw new Error("Connect a forum or media channel");
  if (o.thread && c.type !== undefined && !isThread) throw new Error("Connect a thread or forum post");
  if (o.stage && c.type !== undefined && !isStage) throw new Error("Connect a stage channel");
  if (o.voice && c.type !== undefined && !isVoice) throw new Error("Connect a voice or stage channel");
  if (o.text && (isCategory || isForum || (typeof c.isTextBased === "function" && !c.isTextBased()))) {
    throw new Error("Connect a text-based channel (not a category or forum)");
  }
  if (o.messages && (!c.messages || typeof c.messages.fetch !== "function")) {
    throw new Error("That channel doesn't hold messages (connect a text, announcement, thread or DM channel)");
  }
  if (o.sendable) {
    if (isCategory || isForum || (typeof c.isSendable === "function" && !c.isSendable()) || typeof c.send !== "function") {
      const name = c.name ? ` "${c.name}"` : "";
      throw new Error(`Channel${name}: messages can't be sent to it (a category or forum channel takes none; for a forum, send to one of its posts)`);
    }
  }
  if (o.webhooks) {
    const target = isThread ? c.parent : c;
    if (!target || typeof target.fetchWebhooks !== "function") {
      throw new Error("Webhooks aren't supported on this channel (connect a server text, announcement, voice or forum channel — not a DM or category)");
    }
  }
  return c;
}

function needMember(m, label = "member") {
  if (!m || typeof m !== "object") throw new Error(`Connect a ${label}`);
  if (m.constructor?.name === "User" || ("username" in m && !("guild" in m) && !("roles" in m) && !("voice" in m) && !("user" in m))) {
    throw new Error(`Expected a server member for ${label}, not a plain User (a DM has no member — use Find Member on a server first)`);
  }
  if (typeof m.isRepliable === "function" || ("author" in m && "content" in m) || ("hexColor" in m && !("roles" in m))) {
    throw new Error(`Expected a server member for ${label}, not a ${m.constructor?.name || "different object"}`);
  }
  return m;
}

function needUser(u, label = "user") {
  if (!u || typeof u !== "object") throw new Error(`Connect a ${label}`);
  if (u.user && typeof u.user === "object" && !("username" in u)) return u.user;
  if (typeof u.isRepliable === "function" || ("author" in u && "content" in u) || ("hexColor" in u && !("username" in u)) || ("channels" in u && "roles" in u && !("username" in u))) {
    throw new Error(`Expected a Discord user for ${label}, not a ${u.constructor?.name || "different object"}`);
  }
  return u;
}

function needRole(r, label = "role") {
  if (!r || typeof r !== "object") throw new Error(`Connect a ${label}`);
  if (typeof r.isRepliable === "function" || ("author" in r && "content" in r) || ("username" in r && !("hexColor" in r)) || ("channels" in r && !("hexColor" in r))) {
    throw new Error(`Expected a Discord role for ${label}, not a ${r.constructor?.name || "different object"}`);
  }
  return r;
}

function needMessage(m, label = "message") {
  if (!m || typeof m !== "object") throw new Error(`Connect a ${label}`);
  if (typeof m.isRepliable === "function" || ("hexColor" in m && !("content" in m)) || ("username" in m && !("author" in m)) || ("channels" in m && "roles" in m)) {
    throw new Error(`Expected a Discord message for ${label}, not a ${m.constructor?.name || "different object"}`);
  }
  return m;
}

function needInteraction(i, opts = {}) {
  const o = typeof opts === "string" ? { label: opts } : opts || {};
  const label = o.label || "interaction";
  if (!i || typeof i !== "object") throw new Error(`Connect an ${label}`);
  if (o.autocomplete && ((typeof i.isAutocomplete === "function" && !i.isAutocomplete()) || typeof i.respond !== "function")) {
    throw new Error("Connect an autocomplete interaction (from the Autocomplete event)");
  }
  if (o.modal && typeof i.showModal !== "function") {
    throw new Error("Can't show a form for this interaction (only slash commands, buttons, menus and context menus can open a form — not another form or autocomplete)");
  }
  if (o.repliable && typeof i.isRepliable === "function" && !i.isRepliable()) {
    throw new Error("This interaction can't be replied to (use Respond to Autocomplete for autocomplete events)");
  }
  if (o.component && ((typeof i.isMessageComponent === "function" && !i.isMessageComponent()) || (typeof i.update !== "function" && typeof i.editReply !== "function"))) {
    throw new Error("Update only works on a button or select menu interaction");
  }
  return i;
}

async function ensureMessage(msg, { force = false } = {}) {
  needMessage(msg);
  if (typeof msg.fetch !== "function") return msg;
  if (msg.partial) return await msg.fetch();
  if (force) return await msg.fetch(true).catch(() => msg);
  return msg;
}

function buildActionRows(parts, { maxRows = 5 } = {}) {
  const flat = [parts || []].flat(2).filter(Boolean);
  if (!flat.length) return [];
  const { ActionRowBuilder } = require("discord.js");
  const rows = [];
  for (const c of flat) {
    const ctor = c?.constructor?.name;
    const rawType = c?.data?.type ?? c?.type;
    if (MODAL_ONLY_BUILDERS.has(ctor) || MODAL_ONLY_TYPES.has(rawType)) {
      throw new Error(`${ctor || "That component"} can only be used inside a form (Show Modal), not as a message component`);
    }
    if (c instanceof ActionRowBuilder || ctor === "ActionRowBuilder" || rawType === 1) {
      rows.push({ row: c });
      continue;
    }
    const isSelect = typeof c.setMinValues === "function" || [3, 5, 6, 7, 8].includes(rawType);
    const last = rows[rows.length - 1];
    if (!isSelect && last && !last.row && !last.isSelect && last.items.length < 5) last.items.push(c);
    else rows.push({ isSelect, items: [c] });
  }
  return rows.slice(0, maxRows).map((r) => r.row || new ActionRowBuilder().addComponents(...r.items));
}

async function fetchMe(guild) {
  needGuild(guild);
  if (guild.members?.me) return guild.members.me;
  if (typeof guild.members?.fetchMe === "function") return await guild.members.fetchMe().catch(() => null);
  return null;
}

function sleep(ms, signal) {
  const total = Number(ms);
  if (signal?.aborted) {
    return Promise.reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
  }
  if (!Number.isFinite(total) || total <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let remaining = total;
    let timer = null;
    const onAbort = () => {
      if (timer) clearTimeout(timer);
      reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const step = () => {
      const chunk = Math.min(remaining, MAX_TIMEOUT_MS);
      remaining -= chunk;
      timer = setTimeout(() => {
        if (remaining > 0) step();
        else {
          if (signal) signal.removeEventListener("abort", onAbort);
          resolve();
        }
      }, chunk);
    };
    step();
  });
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function readDotPath(obj, pathStr) {
  const parts = String(pathStr ?? "")
    .split(".")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return undefined;
  let cur = obj;
  for (const seg of parts) {
    if (cur == null || typeof cur !== "object" || FORBIDDEN_KEYS.has(seg)) return undefined;
    cur = cur instanceof Map ? cur.get(seg) : cur[seg];
  }
  return cur;
}

function toFlatList(raw) {
  if (raw == null || raw === "") return [];
  if (Array.isArray(raw)) return raw.flat(2).filter((x) => x != null);
  if (raw instanceof Map || (typeof raw === "object" && typeof raw.values === "function" && typeof raw.get === "function")) {
    return [...raw.values()].filter((x) => x != null);
  }
  if (raw instanceof Set) return [...raw].filter((x) => x != null);
  if (typeof raw === "string") {
    return raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [raw];
}

function toJsonEmoji(raw) {
  if (!raw) return undefined;
  if (typeof raw === "object") {
    if (raw.id != null) return { id: String(raw.id), name: raw.name ? String(raw.name) : undefined, animated: Boolean(raw.animated) };
    if (raw.name) return { name: String(raw.name) };
    return undefined;
  }
  const s = String(raw).trim();
  if (!s) return undefined;
  const m = /^<(a?):([^:\s<>]+):(\d+)>$/.exec(s);
  if (m) return { id: m[3], name: m[2], animated: m[1] === "a" };
  return { name: s };
}

function toBuilderEmoji(raw) {
  if (!raw) return undefined;
  if (typeof raw === "object") {
    if (raw.id != null) return raw.animated ? `<a:${raw.name || "e"}:${raw.id}>` : `<:${raw.name || "e"}:${raw.id}>`;
    if (raw.name) return String(raw.name);
    return undefined;
  }
  const s = String(raw).trim();
  return s || undefined;
}

/**
 * Turns a list of strings ("value | Label | desc | emoji" or "Label"), plain
 * objects ({ label, value, description, emoji, default }), or Discord entities
 * (Role, Channel, Member, User, Guild) into clean Discord select/radio/checkbox options.
 */
function parseOptionsList(raw, opts = {}) {
  const {
    max = 25,
    labelField = "",
    valueField = "",
    descriptionField = "",
    emojiField = "",
    allowEmoji = true,
    emojiAsJson = false,
    singleDefault = false,
    existingValues = null,
    hasDefault = false,
  } = opts;
  const seen = existingValues instanceof Set ? new Set(existingValues) : new Set();
  let defaultUsed = Boolean(hasDefault);
  const out = [];
  for (const item of toFlatList(raw)) {
    if (out.length >= max) break;
    let label = "";
    let value = "";
    let description = "";
    let emoji;
    let isDefault = false;
    if (typeof item === "string") {
      const parts = item.split("|").map((s) => s.trim());
      if (parts.length >= 2) {
        value = parts[0] || parts[1] || "";
        label = parts[1] || parts[0] || "";
        description = parts[2] || "";
        emoji = parts[3] || undefined;
      } else {
        label = item.trim();
        value = label;
      }
    } else if (typeof item === "object") {
      const mappedLabel = labelField ? readDotPath(item, labelField) : undefined;
      const mappedValue = valueField ? readDotPath(item, valueField) : undefined;
      const mappedDesc = descriptionField ? readDotPath(item, descriptionField) : undefined;
      const mappedEmoji = emojiField ? readDotPath(item, emojiField) : undefined;
      const rawLabel = mappedLabel ?? item.label ?? item.name ?? item.displayName ?? item.globalName ?? item.username ?? item.title ?? item.value ?? item.id;
      const rawValue = mappedValue ?? item.value ?? item.id ?? item.label ?? item.name ?? item.username ?? item.title;
      label = rawLabel != null ? String(rawLabel).trim() : "";
      value = rawValue != null ? String(rawValue).trim() : label;
      const rawDesc = mappedDesc ?? (typeof item.description === "string" ? item.description : typeof item.topic === "string" ? item.topic : "");
      description = rawDesc != null ? String(rawDesc).trim() : "";
      emoji = mappedEmoji ?? item.emoji;
      isDefault = Boolean(item.default);
    } else {
      label = String(item).trim();
      value = label;
    }
    label = [...label].slice(0, 100).join("");
    value = [...value].slice(0, 100).join("");
    if (!label || !value || seen.has(value)) continue;
    seen.add(value);
    const entry = { label, value };
    if (description) entry.description = [...description].slice(0, 100).join("");
    if (allowEmoji && emoji) {
      const parsed = emojiAsJson ? toJsonEmoji(emoji) : toBuilderEmoji(emoji);
      if (parsed) entry.emoji = parsed;
    }
    if (isDefault && (!singleDefault || !defaultUsed)) {
      entry.default = true;
      defaultUsed = true;
    }
    out.push(entry);
  }
  return out;
}

/** Turns a list of objects ({ name, value, inline } / { title, text } / { key, value }) or strings into Discord embed fields. */
function parseEmbedFieldsList(raw, { max = 25, defaultInline = true } = {}) {
  const out = [];
  let idx = 0;
  for (const item of toFlatList(raw)) {
    if (out.length >= max) break;
    idx++;
    let name = "";
    let value = "";
    let inline = defaultInline;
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
      const rawName = item.name ?? item.title ?? item.key ?? item.label;
      const rawVal = item.value ?? item.text ?? item.content ?? item.description;
      name = rawName != null ? String(rawName) : `#${idx}`;
      value = rawVal != null ? String(rawVal) : "";
      if (typeof item.inline === "boolean") inline = item.inline;
    } else {
      name = `#${idx}`;
      value = String(item);
      inline = false;
    }
    if (!name.trim() && !value.trim()) continue;
    out.push({
      name: (name.trim() ? name : "\u200b").slice(0, 256),
      value: (value.trim() ? value : "\u200b").slice(0, 1024),
      inline: Boolean(inline),
    });
  }
  return out;
}

/** Turns a list of User/Role/Channel objects or IDs into Discord select `default_values` entries. */
function parseDefaultValuesList(raw, menuType) {
  const kindMap = { 5: "user", user: "user", 6: "role", role: "role", 8: "channel", channel: "channel" };
  const fixed = kindMap[menuType];
  const seen = new Set();
  const out = [];
  for (const item of toFlatList(raw)) {
    if (out.length >= 25) break;
    let type = fixed || "user";
    let id = "";
    if (typeof item === "object") {
      id = parseId(item.id ?? item.user?.id);
      if (!fixed) {
        if (item.type === "role" || item.type === "user") type = item.type;
        else if (item.hoist !== undefined || item.permissions !== undefined) type = "role";
      }
    } else {
      const s = String(item).trim();
      if (!fixed && s.startsWith("role:")) {
        type = "role";
        id = parseId(s.slice(5));
      } else if (!fixed && s.startsWith("user:")) {
        type = "user";
        id = parseId(s.slice(5));
      } else {
        if (!fixed && /^<@&\d+>$/.test(s)) type = "role";
        id = parseId(s);
      }
    }
    if (!id) continue;
    const key = `${type}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, type });
  }
  return out;
}

const STYLE_NAME_TO_NUM = { primary: 1, blurple: 1, secondary: 2, grey: 2, gray: 2, success: 3, green: 3, danger: 4, red: 4, link: 5, premium: 6 };

function buttonStyleNum(raw, fallback = 1) {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 6) return raw;
  const s = String(raw ?? "").trim().toLowerCase();
  return STYLE_NAME_TO_NUM[s] || fallback;
}

/** Turns strings, objects, Discord entities, or ButtonBuilders into raw Discord button JSON objects. */
function parseButtonsList(raw, opts = {}) {
  const { defaultStyle = 1, idPrefix = "", defaultEmoji = "", disabled = false, labelField = "", valueField = "", max = 25 } = opts;
  const seenIds = new Set();
  const out = [];
  let idx = 0;
  for (const item of toFlatList(raw)) {
    if (out.length >= max) break;
    idx++;
    if (item && typeof item === "object" && (item.constructor?.name === "ButtonBuilder" || item.type === 2 || item.data?.type === 2)) {
      const json = typeof item.toJSON === "function" ? { ...item.toJSON() } : item.data ? { ...item.data } : { ...item };
      json.type = 2;
      if (json.custom_id) {
        if (seenIds.has(json.custom_id)) continue;
        seenIds.add(json.custom_id);
      }
      out.push(json);
      continue;
    }
    let label = "";
    let value = "";
    let style = buttonStyleNum(defaultStyle, 1);
    let url = "";
    let emoji = defaultEmoji || undefined;
    let isDisabled = Boolean(disabled);
    if (typeof item === "string") {
      const parts = item.split("|").map((s) => s.trim());
      if (parts.length >= 2) {
        value = parts[0] || parts[1] || "";
        label = parts[1] || parts[0] || "";
        if (parts[2]) style = buttonStyleNum(parts[2], style);
        if (parts[3]) emoji = parts[3];
      } else {
        label = item.trim();
        value = label;
      }
      if (style === 5) url = value;
    } else if (typeof item === "object") {
      const mappedLabel = labelField ? readDotPath(item, labelField) : undefined;
      const mappedValue = valueField ? readDotPath(item, valueField) : undefined;
      const rawLabel = mappedLabel ?? item.label ?? item.name ?? item.displayName ?? item.username ?? item.title ?? item.value ?? item.id;
      const rawVal = mappedValue ?? item.custom_id ?? item.customId ?? item.value ?? item.id ?? item.label ?? item.name;
      label = rawLabel != null ? String(rawLabel).trim() : "";
      value = rawVal != null ? String(rawVal).trim() : label;
      if (item.style != null) style = buttonStyleNum(item.style, style);
      if (item.url) {
        url = String(item.url).trim();
        style = 5;
      } else if (style === 5) {
        url = value;
      }
      if (item.emoji !== undefined) emoji = item.emoji;
      if (typeof item.disabled === "boolean") isDisabled = item.disabled;
    } else {
      label = String(item).trim();
      value = label;
    }
    const emojiObj = toJsonEmoji(emoji);
    label = [...label].slice(0, 80).join("");
    if (!label && !emojiObj) continue;
    const btn = { type: 2, style };
    if (label) btn.label = label;
    if (emojiObj) btn.emoji = emojiObj;
    if (isDisabled) btn.disabled = true;
    if (style === 5) {
      const valid = safeUrl(url, { label: "Button URL", allowAttachment: false, allowDiscord: true, maxLen: 512 });
      if (!valid) continue;
      btn.url = valid;
    } else {
      const hasExplicitId = typeof item === "object" && (item.custom_id || item.customId);
      const rawId = hasExplicitId ? String(item.custom_id ?? item.customId).trim() : `${idPrefix}${value || idx}`;
      const cid = [...rawId].slice(0, 100).join("");
      if (!cid || seenIds.has(cid)) continue;
      seenIds.add(cid);
      btn.custom_id = cid;
    }
    out.push(btn);
  }
  return out;
}

const MENU_ACTION_STYLE_MAP = { default: 1, primary: 1, normal: 1, danger: 2, red: 2, link: 3, url: 3 };

function menuActionStyleNum(raw, fallback = 1) {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 3) return raw;
  const s = String(raw ?? "").trim().toLowerCase();
  return MENU_ACTION_STYLE_MAP[s] || fallback;
}

/** Turns strings, objects, or Discord entities into raw Discord MenuActionItem (type 26) JSON objects. */
function parseMenuActionItemsList(raw, opts = {}) {
  const { defaultStyle = 1, idPrefix = "", disabled = false, max = 8, existingIds = null } = opts;
  const seenIds = existingIds instanceof Set ? new Set(existingIds) : new Set();
  const out = [];
  let idx = 0;
  for (const item of toFlatList(raw)) {
    if (out.length >= max) break;
    idx++;
    let label = "";
    let value = "";
    let description = "";
    let style = menuActionStyleNum(defaultStyle, 1);
    let url = "";
    let emoji;
    let isDisabled = Boolean(disabled);
    if (typeof item === "string") {
      const parts = item.split("|").map((s) => s.trim());
      if (parts.length >= 2) {
        value = parts[0] || parts[1] || "";
        label = parts[1] || parts[0] || "";
        if (parts[2]) {
          const maybeStyle = MENU_ACTION_STYLE_MAP[parts[2].toLowerCase()];
          if (maybeStyle) {
            style = maybeStyle;
            description = parts[3] || "";
            emoji = parts[4] || undefined;
          } else {
            description = parts[2];
            emoji = parts[3] || undefined;
          }
        }
      } else {
        label = item.trim();
        value = label;
      }
      if (style === 3) url = value;
    } else if (typeof item === "object") {
      const rawLabel = item.label ?? item.name ?? item.displayName ?? item.username ?? item.title ?? item.value ?? item.id;
      const rawVal = item.custom_id ?? item.customId ?? item.value ?? item.id ?? item.label ?? item.name;
      label = rawLabel != null ? String(rawLabel).trim() : "";
      value = rawVal != null ? String(rawVal).trim() : label;
      if (typeof item.description === "string") description = item.description.trim();
      if (item.style != null) style = menuActionStyleNum(item.style, style);
      if (item.url) {
        url = String(item.url).trim();
        style = 3;
      } else if (style === 3) {
        url = value;
      }
      if (item.emoji !== undefined) emoji = item.emoji;
      if (typeof item.disabled === "boolean") isDisabled = item.disabled;
    } else {
      label = String(item).trim();
      value = label;
    }
    label = [...label].slice(0, 80).join("");
    if (!label) continue;
    const entry = { type: 26, style, label };
    if (description) entry.description = [...description].slice(0, 100).join("");
    const emojiObj = toJsonEmoji(emoji);
    if (emojiObj) entry.emoji = emojiObj;
    if (isDisabled) entry.disabled = true;
    if (style === 3) {
      const valid = safeUrl(url, { label: "Menu item URL", allowAttachment: false, allowDiscord: true, maxLen: 512 });
      if (!valid) continue;
      entry.url = valid;
    } else {
      const hasExplicitId = typeof item === "object" && (item.custom_id || item.customId);
      const rawId = hasExplicitId ? String(item.custom_id ?? item.customId).trim() : `${idPrefix}${value || idx}`;
      const cid = [...rawId].slice(0, 100).join("");
      if (!cid || seenIds.has(cid)) continue;
      seenIds.add(cid);
      entry.custom_id = cid;
    }
    out.push(entry);
  }
  return out;
}

/** Turns strings (URLs/file paths), Discord Attachments, or objects into Media Gallery item JSON objects. */
function parseMediaItemsList(raw, { max = 10 } = {}) {
  const out = [];
  for (const item of toFlatList(raw)) {
    if (out.length >= max) break;
    if (typeof item === "string") {
      const u = item.trim();
      if (u) out.push({ media: { url: u } });
    } else if (typeof item === "object") {
      const u = String(item.media?.url ?? item.url ?? item.attachment ?? "").trim();
      if (!u) continue;
      const entry = { media: { url: u } };
      if (typeof item.description === "string" && item.description.trim()) {
        entry.description = [...item.description.trim()].slice(0, 1024).join("");
      }
      if (item.spoiler) entry.spoiler = true;
      out.push(entry);
    }
  }
  return out;
}

const helpers = {
  needGuild,
  needChannel,
  needMember,
  needUser,
  needRole,
  needMessage,
  needInteraction,
  parseId,
  clampInt,
  cleanReason,
  safeUrl,
  ensureMessage,
  buildActionRows,
  fetchMe,
  sleep,
  parseOptionsList,
  parseEmbedFieldsList,
  parseDefaultValuesList,
  parseButtonsList,
  parseMenuActionItemsList,
  parseMediaItemsList,
  toJsonEmoji,
  toBuilderEmoji,
};

module.exports.helpers = helpers;
module.exports.explainError = explainError;
module.exports.musicQuery = musicQuery;
module.exports.neededPermissions = neededPermissions;

/**
 * The music player the music blocks share, made with discord-player the first
 * time one needs it (its packages are only installed when a music block is
 * used). Music Player Ready chooses the sources and defaults; credentials come
 * from Bot › Settings › Music.
 */
function isProtectedMusicPath(relPath) {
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
  return segs.length === 1 && (first === "index.js" || first === "package.json" || first === "package-lock.json" || first === ".gitignore");
}

/**
 * What a search may look for: web addresses and words, and files only in
 * the bot's files root (bot root in Layout 3, data/files in older layouts).
 * A path anywhere else would let whoever types the query make the bot play
 * (and find out about) files on its computer.
 *
 * Legacy 2-argument callers pass `(dataDir, text)` and resolve in `<dataDir>/files`;
 * 3-argument callers pass `(filesDir, text, protectRoot)`.
 */
function musicQuery(filesDir, text, protectRoot) {
  const q = String(text ?? "").trim();
  const path = require("path");
  const fs = require("fs");
  // C:\…, \\server\…, /…, ~/…, ./…, ../…, file:…
  const looksLikePath = /^(file:|[a-zA-Z]:[\\/]|[\\/]|~|\.\.?([\\/]|$))/.test(q);
  const web = /^[a-z][a-z0-9+.-]*:\/\//i.test(q);
  const isExplicitFilesDir = protectRoot !== undefined;
  const root = path.resolve(isExplicitFilesDir ? filesDir : path.join(filesDir, "files"));
  if (looksLikePath) {
    throw new Error("Music plays web addresses and searches, not files on the bot's computer. For a file in the bot's folder, give just its name, such as song.mp3.");
  }
  if (!web && q) {
    if (q.includes("\0")) throw new Error(`"${q}" isn't a valid file path`);
    const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
    const within = (candidate, base) => {
      const rel = path.relative(norm(base), norm(candidate));
      return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
    };
    const inFiles = path.resolve(root, q);
    if (within(inFiles, root)) {
      if (protectRoot && isProtectedMusicPath(path.relative(root, inFiles))) {
        throw new Error(`"${q}" is a protected bot file and can't be played`);
      }
      if (fs.existsSync(inFiles)) {
        let realRoot = root;
        try {
          realRoot = fs.realpathSync(root);
        } catch {}
        let realFile;
        try {
          realFile = fs.realpathSync(inFiles);
        } catch {}
        if (realFile && !within(realFile, realRoot)) {
          throw new Error("Music plays web addresses and searches, not files on the bot's computer. For a file in the bot's folder, give just its name, such as song.mp3.");
        }
        if (realFile && protectRoot && isProtectedMusicPath(path.relative(realRoot, realFile))) {
          throw new Error(`"${q}" is a protected bot file and can't be played`);
        }
        if (realFile && fs.statSync(realFile).isFile()) return inFiles;
      }
    }
    if (fs.existsSync(q)) {
      throw new Error("Music plays web addresses and searches, not files on the bot's computer. For a file in the bot's folder, give just its name, such as song.mp3.");
    }
  }
  return q;
}

function createMusic(rt, client) {
  let options = {};
  let ready = null;
  const engines = {};
  const music = {
    /** Sources and queue defaults, set by Music Player Ready before the player starts. */
    configure(o) {
      options = { ...options, ...o };
    },
    /** The discord-player Player. Waits a moment first, so every block's settings are in. */
    get() {
      if (!ready) {
        ready = new Promise((r) => setImmediate(r)).then(start);
        ready.catch(() => (ready = null));
      }
      return ready;
    },
    /** Queue options for a new queue, from the defaults. */
    nodeOptions(metadata) {
      const d = options;
      return {
        metadata,
        volume: d.volume ?? 80,
        leaveOnEmpty: d.leaveOnEmpty ?? true,
        leaveOnEmptyCooldown: (d.leaveOnEmptySeconds ?? 60) * 1000,
        leaveOnEnd: d.leaveOnEnd ?? true,
        leaveOnEndCooldown: (d.leaveOnEndSeconds ?? 60) * 1000,
        selfDeaf: d.selfDeaf ?? true,
      };
    },
    /** A server's queue, or null when nothing plays there. */
    async queue(server) {
      const player = await music.get();
      return player.nodes.get(server) ?? null;
    },
    /** Like queue(), but fails with a clear message. */
    async needQueue(server) {
      if (!server) throw new Error("Connect a server");
      const q = await music.queue(server);
      if (!q) throw new Error("Nothing is playing on this server");
      return q;
    },
    /** What a search may look for: see musicQuery. */
    query(text) {
      const path = require("path");
      const dataDir = path.resolve(rt.opts.dataDir || process.cwd());
      const filesDir = path.resolve(rt.opts.filesDir || path.join(dataDir, "files"));
      const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
      return musicQuery(filesDir, text, norm(filesDir) === norm(dataDir));
    },
    /** The search engine for a source name (youtube, spotify …), or auto. */
    engine(source) {
      return engines[source] ? `ext:${engines[source]}` : "auto";
    },
    info: trackInfo,
  };

  async function start() {
    const o = { youtube: true, spotify: true, soundcloud: true, deezer: false, appleMusic: false, tts: false, ttsLanguage: "en", ...options };
    if (!process.env.FFMPEG_PATH) {
      try {
        process.env.FFMPEG_PATH = rt.require("ffmpeg-static");
      } catch {
        // ffmpeg from the PATH, if there is one.
      }
    }
    const dp = rt.require("discord-player");
    const { Player } = dp;
    patchFFmpegStream(dp.FFmpeg);
    try {
      patchFFmpegStream(rt.require("@discord-player/ffmpeg").FFmpeg);
    } catch {
      // Already patched via discord-player's re-export, or not separately resolvable.
    }
    const player = new Player(client);
    player.events?.setMaxListeners?.(0);
    const loaded = [];
    const use = async (name, key, load, opts) => {
      try {
        const extractor = load();
        await player.extractors.register(extractor, opts);
        engines[key] = extractor.identifier;
        loaded.push(name);
      } catch (e) {
        rt.log.warn(`Music: ${name} couldn't be loaded: ${e.message}`);
      }
    };
    const secret = (name) => rt.secret(name) || undefined;
    if (o.youtube) await use("YouTube", "youtube", () => rt.require("discord-player-youtubei").YoutubeExtractor, { cookie: secret("youtubeCookie") });
    if (o.spotify) {
      const clientId = String(rt.setting("spotifyClientId") || "").trim() || undefined;
      await use("Spotify", "spotify", () => rt.require("discord-player-spotify").SpotifyExtractor, { clientId, clientSecret: secret("spotifyClientSecret") });
    }
    if (o.soundcloud) await use("SoundCloud", "soundcloud", () => rt.require("discord-player-soundcloud").SoundcloudExtractor, {});
    if (o.deezer) {
      const arl = secret("deezerArl");
      if (arl) await use("Deezer", "deezer", () => rt.require("discord-player-deezer").DeezerExtractor, { arl, decryptionKey: secret("deezerDecryptionKey") });
      else rt.log.warn("Music: Deezer needs its ARL cookie in Bot › Settings › Music");
    }
    if (o.appleMusic) await use("Apple Music", "appleMusic", () => rt.require("discord-player-applemusic").AppleMusicExtractor, {});
    if (o.tts) await use("Text to speech", "tts", () => rt.require("discord-player-tts").TTSExtractor, { language: o.ttsLanguage || "en", slow: false });
    const base = rt.require("@discord-player/extractor");
    await use("Files and links", "files", () => base.AttachmentExtractor, {});
    await use("Vimeo", "vimeo", () => base.VimeoExtractor, {});
    await use("Reverbnation", "reverbnation", () => base.ReverbnationExtractor, {});
    player.events.on("error", (queue, e) => rt.log.error(`Music (${queue.guild?.name ?? "?"}): ${e.message}`));
    player.events.on("playerError", (queue, e, track) => rt.log.error(`Music: couldn't play ${track?.title ?? "a track"}: ${e.message}`));
    rt.log.info(`Music ready: ${loaded.join(", ")}`);
    player.xcSources = loaded;
    return player;
  }
  return music;
}

/** What blocks show of a discord-player track. */
function trackInfo(track) {
  if (!track) return null;
  return {
    title: track.cleanTitle || track.title || "",
    author: track.author || "",
    url: track.url || "",
    duration: track.duration || "",
    durationMs: track.durationMS ?? 0,
    thumbnail: track.thumbnail || "",
    source: track.source || track.extractor?.identifier || "",
    live: Boolean(track.live),
    requestedBy: track.requestedBy ?? null,
    track,
  };
}

/**
 * Node.js 26's stream pipe shortcut (`writeKnownBuffer`) calls `dest._write()`
 * directly instead of `dest.write()`. `@discord-player/ffmpeg`'s `FFmpeg`
 * subclass reuses `process.stdin._writableState` and copies `write`/`end`
 * without defining `_write`, causing `ERR_METHOD_NOT_IMPLEMENTED`. Forward
 * `_write` to `this._writer._write` whenever the prototype has no own `_write`.
 */
function patchFFmpegStream(FFmpeg) {
  const proto = FFmpeg && FFmpeg.prototype;
  if (!proto || Object.prototype.hasOwnProperty.call(proto, "_write")) return false;
  proto._write = function _write(chunk, encoding, cb) {
    let writer;
    try {
      writer = this._writer;
    } catch {
      writer = null;
    }
    if (!writer || typeof writer._write !== "function") {
      if (typeof cb === "function") cb(new Error("FFmpeg stdin is not writable"));
      return;
    }
    return writer._write(chunk, encoding, cb);
  };
  return true;
}

module.exports.trackInfo = trackInfo;
module.exports.createMusic = createMusic;
module.exports.patchFFmpegStream = patchFFmpegStream;

// Discord's numbers for option types, places, install types and channel kinds.
const OPTION_TYPES = { string: 3, integer: 4, boolean: 5, user: 6, channel: 7, role: 8, mentionable: 9, number: 10, attachment: 11 };
const CONTEXTS = { guild: 0, botDm: 1, privateChannel: 2 };
const INSTALLS = { guild: 0, user: 1 };
const CHANNEL_TYPES = { text: 0, voice: 2, category: 4, announcement: 5, announcementThread: 10, publicThread: 11, privateThread: 12, stage: 13, forum: 15, media: 16 };

const describe = (text) => {
  const t = String(text || "").trim();
  return t ? [...t].slice(0, 100).join("") : "A command made with XC Circuit";
};
const words = (c) => String(c.name || "").trim().split(/\s+/).filter(Boolean);

/** Translations ({ de: { name, description } }) as Discord's name and description localizations. */
function putLocales(out, locales, withDescription = true) {
  const pick = (key) => Object.fromEntries(Object.entries(locales || {}).filter(([, l]) => l && l[key]).map(([code, l]) => [code, l[key]]));
  const names = pick("name");
  if (Object.keys(names).length) out.name_localizations = names;
  if (withDescription) {
    const descriptions = pick("description");
    if (Object.keys(descriptions).length) out.description_localizations = descriptions;
  }
  return out;
}

/** A Slash Command Builder option in the shape Discord's API expects. */
function toDiscordOption(o) {
  const numeric = o.type === "integer" || o.type === "number";
  const text = o.type === "string";
  const out = { type: OPTION_TYPES[o.type] || 3, name: o.name, description: describe(String(o.description || "").trim() ? o.description : o.name) };
  putLocales(out, o.locales);
  out.required = Boolean(o.required);
  if ((o.choices || []).length && (text || numeric)) {
    out.choices = o.choices.slice(0, 25).map((ch) => putLocales({ name: String(ch.name), value: numeric ? Number(ch.value) || 0 : String(ch.value ?? "") }, ch.locales, false));
  }
  if (numeric && o.min != null) out.min_value = Number(o.min);
  if (numeric && o.max != null) out.max_value = Number(o.max);
  // Older projects kept a text option's longest length in max.
  const maxLength = o.maxLength ?? (text ? o.max : undefined);
  if (text && o.minLength != null) out.min_length = Number(o.minLength);
  if (text && maxLength != null) out.max_length = Math.max(1, Number(maxLength));
  if (o.type === "channel" && (o.channelTypes || []).length) out.channel_types = o.channelTypes.map((t) => CHANNEL_TYPES[t]).filter((n) => n !== undefined);
  if (o.type === "attachment" && (o.fileTypes || []).length) out.file_types = o.fileTypes.map((s) => String(s).trim()).filter(Boolean).slice(0, 10);
  if (o.autocomplete && !out.choices && (text || numeric)) out.autocomplete = true;
  return out;
}

// Discord requires required options before optional ones.
const optionsOf = (c) => (c.options || []).slice().sort((a, b) => Number(Boolean(b.required)) - Number(Boolean(a.required))).map(toDiscordOption);

const sub = (c, type, name, options) => putLocales({ type, name, description: describe(c.description), options }, c.locales);

/**
 * The Slash Command Builder's commands in the shape Discord's API expects.
 * Names with spaces are subcommands: "ticket open" and "ticket close" become
 * /ticket with two subcommands, and three words make a subcommand group. A
 * name others continue ("ticket", "ticket admin") gives that command or group
 * its description and translations. Who can use a command and where come
 * from the command itself, or its first subcommand.
 * `permissionBits` turns a permission name into its bit string.
 * The editor builds the same JSON (slash.rs); test/fixtures/slash.json checks both.
 */
function toDiscordCommands(list, permissionBits = () => undefined) {
  // Turned-off commands aren't registered.
  list = list.filter((c) => words(c).length && !c.disabled);
  const roots = [...new Set(list.map((c) => words(c)[0]))];
  const isHeader = (name) => list.some((o) => o.name.startsWith(`${name} `));
  return roots.map((root) => {
    const entries = list.filter((c) => words(c)[0] === root);
    const me = entries.find((c) => words(c).length === 1);
    const nested = entries.filter((c) => words(c).length === 2 && !isHeader(c.name)).map((c) => sub(c, 1, words(c)[1], optionsOf(c)));
    const groups = [...new Set(entries.filter((c) => words(c).length >= 3).map((c) => words(c)[1]))];
    for (const g of groups) {
      const subs = entries.filter((c) => words(c).length >= 3 && words(c)[1] === g).map((c) => sub(c, 1, words(c)[2], optionsOf(c)));
      const header = entries.find((c) => c.name === `${root} ${g}`) || { description: g };
      nested.push(sub(header, 2, g, subs));
    }
    const settings = me || entries[0];
    const description = me && String(me.description || "").trim() ? describe(me.description) : describe(nested[0] && nested[0].description);
    const out = { name: root, description };
    if (me) putLocales(out, me.locales);
    out.options = nested.length ? nested : me ? optionsOf(me) : [];
    const names = (settings.permissions || []).length ? settings.permissions : settings.permission ? [settings.permission] : [];
    const bits = names.map(permissionBits).filter((b) => b !== undefined).reduce((all, b) => all | BigInt(b), 0n);
    if (bits) out.default_member_permissions = bits.toString();
    // Older projects had DMs on or off.
    const contexts = (settings.contexts || []).length ? settings.contexts : settings.dm ? ["guild", "botDm"] : ["guild"];
    out.contexts = contexts.map((c) => CONTEXTS[c]).filter((n) => n !== undefined);
    if (!out.contexts.length) out.contexts = [0];
    if ((settings.installs || []).length) out.integration_types = settings.installs.map((c) => INSTALLS[c]).filter((n) => n !== undefined);
    if (settings.nsfw) out.nsfw = true;
    return out;
  });
}

/** One Builder command (kept for older callers): its root command alone. */
function toDiscordCommand(c) {
  return toDiscordCommands([c])[0];
}

module.exports.toDiscordCommands = toDiscordCommands;
module.exports.toDiscordCommand = toDiscordCommand;
module.exports.registrationPlan = registrationPlan;
module.exports.sameCommands = sameCommands;

/**
 * A command as a plain value to compare: Discord leaves out what is at its
 * default (`required: false`, no translations), so both sides are filled in
 * the same way. Contexts are only compared when we set them (Discord fills
 * in its own for commands that don't say).
 */
function comparable(c, ours) {
  const locales = (v) => Object.fromEntries(Object.entries(v || {}).sort());
  const option = (o) => ({
    type: o.type,
    name: o.name,
    description: o.description || "",
    name_localizations: locales(o.name_localizations),
    description_localizations: locales(o.description_localizations),
    required: !!o.required,
    autocomplete: !!o.autocomplete,
    choices: (o.choices || []).map((ch) => ({ name: ch.name, value: ch.value, name_localizations: locales(ch.name_localizations) })),
    channel_types: [...(o.channel_types || [])].sort(),
    file_types: [...(o.file_types || [])].sort(),
    min_value: o.min_value ?? null,
    max_value: o.max_value ?? null,
    min_length: o.min_length ?? null,
    max_length: o.max_length ?? null,
    options: (o.options || []).map(option),
  });
  const type = c.type ?? 1;
  return {
    type,
    name: c.name,
    description: type === 1 ? c.description || "" : "",
    name_localizations: locales(c.name_localizations),
    description_localizations: locales(c.description_localizations),
    options: (c.options || []).map(option),
    default_member_permissions: c.default_member_permissions ?? null,
    nsfw: !!c.nsfw,
    contexts: ours.contexts ? [...(c.contexts || [])].sort() : null,
    integration_types: [...(c.integration_types && c.integration_types.length ? c.integration_types : [0])].sort(),
  };
}

/** Whether the commands Discord has (`current`) are the ones we want (`list`). */
function sameCommands(current, list) {
  if (current.length !== list.length) return false;
  const key = (c) => `${c.type ?? 1}:${c.name}`;
  const theirs = new Map(current.map((c) => [key(c), c]));
  return list.every((ours) => {
    const t = theirs.get(key(ours));
    return t && JSON.stringify(comparable(t, ours)) === JSON.stringify(comparable(ours, ours));
  });
}

/**
 * What to send to Discord: the commands, unless Discord already has exactly
 * them (`current`, read from Discord at every start; null when that failed,
 * then they're sent when they changed since `last` time). Moving between
 * global and a dev server clears the old place.
 */
function registrationPlan(list, scope, last, current = null) {
  const hash = require("crypto").createHash("sha256").update(JSON.stringify(list)).digest("hex");
  const steps = [];
  if (last && last.scope !== scope && last.count) steps.push({ scope: last.scope, list: [] });
  const changed = current ? !sameCommands(current, list) : !last || last.scope !== scope || last.hash !== hash;
  if (changed && (list.length || (current ? current.length : last && last.scope === scope && last.count))) steps.push({ scope, list });
  return { steps, record: { scope, hash, count: list.length } };
}

/**
 * Synthesizes Discord commands for Slash Command blocks whose root isn't
 * already managed by the Slash Command Builder (including subcommands and
 * subcommand groups like "ticket open" or "admin config set").
 */
function standaloneBlockCommands(builderList, blockNames, permissionBits = () => undefined) {
  const builderRoots = new Set((builderList || []).map((c) => words(c)[0]?.toLowerCase()).filter(Boolean));
  const standalone = new Map();
  for (const raw of blockNames || []) {
    const parts = String(raw || "").trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 3);
    if (!parts.length) continue;
    const root = parts[0];
    if (builderRoots.has(root)) continue;
    const full = parts.join(" ");
    if (!standalone.has(full)) {
      standalone.set(full, { name: full, description: "A command made with XC Circuit", options: [] });
    }
  }
  return toDiscordCommands([...standalone.values()], permissionBits);
}
module.exports.standaloneBlockCommands = standaloneBlockCommands;

/** Registers every Slash Command block's command, on the dev server or globally. */
async function registerCommands(rt, client) {
  const commands = new Map();
  // Commands from the Slash Command Builder, with their options and subcommands.
  const { PermissionFlagsBits } = rt.require("discord.js");
  const bits = (name) => (name in PermissionFlagsBits ? PermissionFlagsBits[name].toString() : undefined);
  const builderList = (rt.bundle.project.data && rt.bundle.project.data.slashCommands) || [];
  for (const c of toDiscordCommands(builderList, bits)) {
    commands.set(c.name, c);
  }
  // Commands only named on a block still register (with subcommand/group structure when space-separated).
  const blockNames = rt.nodesOf("discord.on_slash_command").map((node) => node.inline().command);
  for (const c of standaloneBlockCommands(builderList, blockNames, bits)) {
    if (!commands.has(c.name)) commands.set(c.name, c);
  }
  // Context Menu Used blocks add right-click entries (type 2: users, 3: messages).
  for (const node of rt.nodesOf("discord.on_context_menu")) {
    const v = node.inline();
    const name = String(v.name || "").trim().slice(0, 32);
    const type = v.target === "message" ? 3 : 2;
    if (!name) continue;
    const entry = { name, type };
    const contexts = (Array.isArray(v.contexts) && v.contexts.length ? v.contexts : []).map((c) => CONTEXTS[c]).filter((n) => n !== undefined);
    if (contexts.length) entry.contexts = contexts;
    const installs = (Array.isArray(v.installs) && v.installs.length ? v.installs : []).map((c) => INSTALLS[c]).filter((n) => n !== undefined);
    if (installs.length) entry.integration_types = installs;
    const permNames = Array.isArray(v.permissions) ? v.permissions : [];
    const permBits = permNames.map(bits).filter((b) => b !== undefined).reduce((all, b) => all | BigInt(b), 0n);
    if (permBits) entry.default_member_permissions = permBits.toString();
    if (v.nsfw) entry.nsfw = true;
    commands.set(`menu:${type}:${name}`, entry);
  }
  const list = [...commands.values()];
  const devServer = String(rt.setting("devServer") || "").trim();
  // What was registered last time, kept in internal runtime metadata (.circuit/ in Layout 3).
  const fs = require("fs");
  const metaDir = rt.opts.metaDir || rt.opts.dataDir;
  const file = require("path").join(metaDir, "registered-commands.json");
  let last = null;
  try {
    last = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  // What Discord has now: commands changed or removed elsewhere (the
  // developer portal, another copy of the bot) are put right at every start.
  const scope = devServer || "global";
  let current = null;
  try {
    const route = scope === "global" ? `/applications/${client.application.id}/commands` : `/applications/${client.application.id}/guilds/${scope}/commands`;
    current = await client.rest.get(route, { query: new URLSearchParams({ with_localizations: "true" }) });
  } catch (e) {
    rt.log.warn(`Couldn't read the slash commands from Discord (${e.message})`);
  }
  const plan = registrationPlan(list, scope, last, current);
  for (const step of plan.steps) {
    const where = step.scope === "global" ? "globally" : "on the dev server";
    if (step.scope === "global") await client.application.commands.set(step.list);
    else await client.application.commands.set(step.list, step.scope);
    rt.log.info(step.list.length ? `Registered ${step.list.length} slash commands ${where}` : `Removed the slash commands ${where}`);
  }
  if (!plan.steps.length && list.length) rt.log.info(`Slash commands in sync with Discord (${list.length})`);
  try {
    fs.mkdirSync(metaDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(plan.record) + "\n");
  } catch (e) {
    rt.log.warn(`Couldn't remember the registered slash commands: ${e.message}`);
  }
}
