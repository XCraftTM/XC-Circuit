const TARGETS = { channel: "A channel (the bot makes a webhook)", url: "A webhook URL" };
const FORMATS = { text: "Text and embeds", layout: "Layout (Components V2)" };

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
  async run({ fields: f }) {
    const layout = f.format === "layout" ? f.layout || { components: [] } : null;
    const files = (f.files || []).flat(3).filter((x) => x != null && x !== "").map(normalizeFile).filter(Boolean);
    const payload = { username: f.name || undefined, avatarURL: f.avatar || undefined };
    const extraComponents = (f.components || []).flat().filter(Boolean);
    if (layout) {
      payload.components = [...(layout.components || []), ...extraComponents];
      payload.flags = ["IsComponentsV2"];
      payload.withComponents = true;
      const allFiles = [...(layout.files || []), ...files];
      if (allFiles.length) payload.files = allFiles;
    } else {
      payload.content = f.text || undefined;
      const embeds = (f.embeds || []).flat().filter(Boolean);
      if (embeds.length) payload.embeds = embeds;
      if (extraComponents.length) {
        const { ActionRowBuilder } = require("discord.js");
        const rows = [];
        for (const c of extraComponents) {
          const kind = c?.constructor?.name;
          if (kind === "ActionRowBuilder" || c?.type === 1) rows.push(c);
          else if (kind === "ButtonBuilder" && rows.length && rows[rows.length - 1].components?.length < 5 && rows[rows.length - 1].components[0]?.constructor?.name === "ButtonBuilder") {
            rows[rows.length - 1].addComponents(c);
          } else rows.push(new ActionRowBuilder().addComponents(c));
        }
        payload.components = rows;
        payload.withComponents = true;
      }
      if (files.length) payload.files = files;
    }
    if (f.target === "url") {
      const { WebhookClient } = require("discord.js");
      await new WebhookClient({ url: String(f.url) }).send(payload);
      return { message: null };
    }
    const channel = f.channel.isThread?.() ? f.channel.parent : f.channel;
    const hooks = await channel.fetchWebhooks();
    const hook = hooks.find((h) => h.owner?.id === channel.client.user.id) ?? (await channel.createWebhook({ name: "XC Circuit" }));
    if (f.channel.isThread?.()) payload.threadId = f.channel.id;
    return { message: await hook.send(payload) };
  },
};
