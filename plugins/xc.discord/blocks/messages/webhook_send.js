const TARGETS = { channel: "A channel (the bot makes a webhook)", url: "A webhook URL" };
const FORMATS = { text: "Text and embeds", layout: "Layout (Components V2)" };
const MODAL_ONLY_BUILDERS = new Set(["TextInputBuilder", "FileUploadBuilder", "LabelBuilder", "TextDisplayBuilder", "RadioGroupBuilder", "CheckboxGroupBuilder", "CheckboxBuilder"]);
const MODAL_ONLY_TYPES = new Set([4, 18, 19, 21, 22, 23]);
const WEBHOOK_URL_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d+\/[^\s/?#]+/i;

function packRows(parts, ctx) {
  if (ctx?.discord?.helpers?.buildActionRows) return ctx.discord.helpers.buildActionRows(parts, { maxRows: 5 });
  const { ActionRowBuilder } = require("discord.js");
  const rows = [];
  for (const c of parts) {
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
  return rows.slice(0, 5).map((r) => r.row || new ActionRowBuilder().addComponents(...r.items));
}

function safeAvatarUrl(raw, ctx) {
  if (ctx?.discord?.helpers?.safeUrl) return ctx.discord.helpers.safeUrl(raw, { label: "Avatar URL" });
  const s = String(raw ?? "").trim();
  if (!s) return undefined;
  if (/^https?:\/\/[^\s]+$/i.test(s)) {
    try {
      const u = new URL(s);
      if (u.protocol === "http:" || u.protocol === "https:") return s;
    } catch {}
  }
  throw new Error(`Avatar URL isn't a valid web address: "${s}"`);
}

function normalizeFile(f) {
  if (typeof f === "string") {
    const s = f.trim();
    return s || null;
  }
  if (Buffer.isBuffer(f)) return f;
  if (f instanceof Uint8Array) return Buffer.from(f);
  if (f && typeof f === "object") {
    if (Buffer.isBuffer(f.attachment)) return f;
    if (f.attachment instanceof Uint8Array) return { ...f, attachment: Buffer.from(f.attachment) };
    if (typeof f.attachment === "string" && f.attachment.trim()) return f;
    const ctor = f.constructor?.name;
    if (ctor === "AttachmentBuilder") return f;
    if (ctor === "Attachment" || (typeof f.url === "string" && ("size" in f || "contentType" in f || "filename" in f || "proxyURL" in f))) {
      return f.name || f.filename ? { attachment: f.url, name: f.name || f.filename } : f.url;
    }
    if (ctor && ctor !== "Object") {
      throw new Error(`Files expects a file (from Build Canvas, Create Transcript, Read/Write/Download File, a web URL, or message attachments), not a ${ctor}.`);
    }
    if (typeof f.url === "string" && f.url.trim()) return f.name ? { attachment: f.url, name: f.name } : f.url;
  }
  throw new Error("Files expects a file (from Build Canvas, Create Transcript, Read/Write/Download File, a web URL, or message attachments).");
}

module.exports = {
  id: "discord.webhook_send",
  kind: "action",
  info: {
    name: "Send via Webhook",
    description: "Sends a message (text, embeds, components or a Components V2 layout) under any name and avatar, through a webhook.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "send",
    aliases: ["Webhook"],
    tags: ["impersonate", "custom name", "avatar", "announce", "components v2"],
  },
  look: {
    icon: "send",
  },
  requires: {
    permissions: {
      target: {
        channel: ["ManageWebhooks"],
      },
    },
  },
  fields: {
    target: { type: "select", pin: false, default: "channel", choices: TARGETS, description: "Where it goes." },
    format: { type: "select", pin: false, default: "text", choices: FORMATS, description: "Text and embeds, or a layout from Build Layout (Components V2)." },
    channel: { type: "discord.channel", pin: "only", required: true, show: { target: ["channel"] }, description: "The channel. The bot needs Manage Webhooks." },
    url: { type: "text", default: "", show: { target: ["url"] }, description: "A webhook URL from a channel's settings." },
    name: { type: "text", default: "Announcements", description: "The name shown on the message." },
    avatar: { type: "text", default: "", label: "Avatar URL", description: "The picture shown. Empty = the webhook's own." },
    text: { type: "textarea", default: "", description: "The message text." },
    embeds: { type: "list<discord.embed>", pin: "only", multi: true, description: "Embeds to attach." },
    components: { type: "list<discord.component>", pin: "only", multi: true, advanced: true, description: "Buttons, select menus or action rows to attach." },
    files: { type: "list<any>", pin: "only", multi: true, advanced: true, description: "Files to attach." },
  },
  outputs: {
    message: { type: "discord.message?", description: "The sent message (when sent through a channel)." },
  },
  define({ values }) {
    if (values.format === "layout") {
      return {
        add: { layout: { type: "discord.layout", pin: "only", required: true, after: "avatar", description: "The message from Build Layout." } },
        hide: ["text", "embeds"],
      };
    }
    return {};
  },
  async run({ fields: f, ctx }) {
    const layout = f.format === "layout" ? f.layout || { components: [] } : null;
    const rawFiles = Array.isArray(f.files) ? f.files : f.files == null ? [] : [f.files];
    const files = rawFiles.flat(3).filter((x) => x != null && x !== "").map(normalizeFile).filter(Boolean);
    const username = String(f.name ?? "").trim();
    const payload = {
      username: username ? [...username].slice(0, 80).join("") : undefined,
      avatarURL: safeAvatarUrl(f.avatar, ctx),
    };
    const rawComps = Array.isArray(f.components) ? f.components : f.components == null ? [] : [f.components];
    const extraComponents = rawComps.flat(2).filter(Boolean);
    const extraRows = extraComponents.length ? packRows(extraComponents, ctx) : [];
    if (layout) {
      payload.components = [...(layout.components || []), ...extraRows];
      if (!payload.components.length) {
        throw new Error("The layout is empty — add at least one piece in Build Layout before sending it.");
      }
      payload.flags = ["IsComponentsV2"];
      payload.withComponents = true;
      const allFiles = [...(layout.files || []), ...files];
      if (allFiles.length) payload.files = allFiles;
    } else {
      const content = typeof f.text === "string" && f.text.trim() ? f.text : undefined;
      if (content && content.length > 2000) {
        throw new Error(`Webhook message text is ${content.length} characters long, which is over Discord's 2000-character limit.`);
      }
      payload.content = content;
      const rawEmbeds = Array.isArray(f.embeds) ? f.embeds : f.embeds == null ? [] : [f.embeds];
      const embeds = rawEmbeds.flat().filter((e) => e && typeof e === "object");
      if (embeds.length) payload.embeds = embeds;
      if (extraRows.length) {
        payload.components = extraRows;
        payload.withComponents = true;
      }
      if (files.length) payload.files = files;
      if (!payload.content && !payload.embeds?.length && !payload.components?.length && !payload.files?.length) {
        throw new Error("Nothing to send via webhook: add Text, Embeds, Components or Files.");
      }
    }
    if (f.target === "url") {
      const url = String(f.url ?? "").trim();
      if (!WEBHOOK_URL_RE.test(url)) {
        throw new Error("That doesn't look like a Discord webhook URL (it should start with https://discord.com/api/webhooks/…)");
      }
      const { WebhookClient } = require("discord.js");
      const client = new WebhookClient({ url });
      try {
        await client.send(payload);
      } finally {
        client.destroy?.();
      }
      return { message: null };
    }
    const rawChannel = f.channel;
    if (!rawChannel || typeof rawChannel !== "object") throw new Error("Connect a channel");
    const isThread = typeof rawChannel.isThread === "function" ? rawChannel.isThread() : [10, 11, 12].includes(rawChannel.type);
    const channel = isThread ? rawChannel.parent : rawChannel;
    if (!channel || typeof channel.fetchWebhooks !== "function") {
      throw new Error("Webhooks aren't supported on this channel (connect a server text, announcement, voice or forum channel — not a DM or category)");
    }
    const hooks = await channel.fetchWebhooks();
    const botId = channel.client?.user?.id;
    const hook =
      hooks.find((h) => (!botId || h.owner?.id === botId) && (!("token" in h) || Boolean(h.token)) && typeof h.send === "function") ??
      (typeof channel.createWebhook === "function" ? await channel.createWebhook({ name: "XC Circuit" }) : null);
    if (!hook) throw new Error("Couldn't find or create a usable webhook for this channel");
    if (isThread) payload.threadId = rawChannel.id;
    return { message: await hook.send(payload) };
  },
};
