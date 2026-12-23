const snapshotList = (m) => {
  const s = m.messageSnapshots;
  if (!s) return [];
  return typeof s.values === "function" ? [...s.values()] : Array.isArray(s) ? s : [];
};

const INFO = {
  content: ["Text", "text", (m) => m.content ?? ""],
  id: ["Id", "text", (m) => m.id ?? ""],
  author: ["Author", "discord.user", (m) => m.author ?? null],
  actor: ["Actor (who triggered it)", "discord.user?", (m) => m.actor ?? null],
  member: ["Author as member", "discord.member?", (m) => m.member ?? null],
  channel: ["Channel", "discord.channel", (m) => m.channel ?? null],
  url: ["Link", "text", (m) => m.url ?? ""],
  createdAt: ["Sent at", "date", (m) => m.createdAt ?? null],
  mentions: ["Mentioned users", "list<discord.user>", (m) => (m.mentions?.users ? [...m.mentions.users.values()] : [])],
  attachments: ["Attachment URLs", "list<text>", (m) => (m.attachments ? [...m.attachments.values()].map((a) => a.url) : [])],
  isBot: ["Sent by a bot", "boolean", (m) => Boolean(m.author?.bot)],
  server: ["Server", "discord.guild?", (m) => m.guild ?? null],
  editedAt: ["Edited at", "date", (m) => m.editedAt ?? null],
  pinned: ["Is pinned", "boolean", (m) => Boolean(m.pinned)],
  isReply: ["Is a reply", "boolean", (m) => Boolean(m.reference?.messageId) && snapshotList(m).length === 0],
  isForwarded: ["Is forwarded", "boolean", (m) => snapshotList(m).length > 0],
  forwardedText: ["Forwarded text", "text", (m) => snapshotList(m).map((s) => s.content || "").filter(Boolean).join("\n")],
  forwardedEmbeds: ["Forwarded embeds", "list<object>", (m) => snapshotList(m).flatMap((s) => (s.embeds || []).map((e) => (typeof e.toJSON === "function" ? e.toJSON() : e)))],
  forwardedAttachments: ["Forwarded attachment URLs", "list<text>", (m) => snapshotList(m).flatMap((s) => (s.attachments ? [...s.attachments.values()].map((a) => a.url) : []))],
  snapshots: [
    "Forwarded snapshots",
    "list<object>",
    (m) =>
      snapshotList(m).map((s) => ({
        content: s.content || "",
        embeds: (s.embeds || []).map((e) => (typeof e.toJSON === "function" ? e.toJSON() : e)),
        attachments: s.attachments ? [...s.attachments.values()].map((a) => ({ name: a.name, url: a.url, size: a.size, contentType: a.contentType || "" })) : [],
        createdAt: s.createdAt ?? null,
      })),
  ],
  replyTo: ["Replied-to message", "discord.message?", (m) => (m.reference?.messageId && typeof m.fetchReference === "function" ? m.fetchReference().catch(() => null) : null)],
  roleMentions: ["Mentioned roles", "list<discord.role>", (m) => (m.mentions?.roles ? [...m.mentions.roles.values()] : [])],
  channelMentions: ["Mentioned channels", "list<discord.channel>", (m) => (m.mentions?.channels ? [...m.mentions.channels.values()] : [])],
  mentionsEveryone: ["Mentions @everyone", "boolean", (m) => Boolean(m.mentions?.everyone)],
  embeds: ["Embeds", "list<object>", (m) => (m.embeds || []).map((e) => (typeof e.toJSON === "function" ? e.toJSON() : e))],
  reactions: ["Reactions", "list<object>", (m) => (m.reactions?.cache ? [...m.reactions.cache.values()].map((r) => ({ emoji: r.emoji.toString(), count: r.count })) : [])],
  stickers: ["Sticker names", "list<text>", (m) => (m.stickers ? [...m.stickers.values()].map((s) => s.name) : [])],
  thread: ["Its thread", "discord.channel?", (m) => m.thread ?? null],
};

module.exports = {
  id: "discord.message_info",
  kind: "action",
  info: {
    name: "Message Info",
    description: "Reads one piece of information about a message.",
    author: "XC Team",
    version: "2.2.0",
  },
  search: {
    category: "messages",
    aliases: ["Message details"],
  },
  look: {
    icon: "message",
  },
  fields: {
    message: { type: "discord.message", pin: "only", required: true, description: "The message to read from." },
    info: { type: "select", pin: false, default: "content", choices: Object.fromEntries(Object.entries(INFO).map(([k, [l]]) => [k, l])), description: "Which detail about the message to get." },
  },
  outputs: {
    result: { type: "text", description: "The value you picked." },
  },
  define({ values }) {
    const [label, type] = INFO[values.info] || INFO.content;
    return { outputs: { result: { type, label, description: `The message's ${label.toLowerCase()}.` } } };
  },
  async run({ fields, ctx }) {
    let message;
    if (ctx?.discord?.helpers?.ensureMessage) {
      message = await ctx.discord.helpers.ensureMessage(fields.message);
    } else {
      if (!fields.message || typeof fields.message !== "object") throw new Error("Connect a message");
      message = fields.message.partial && typeof fields.message.fetch === "function" ? await fields.message.fetch() : fields.message;
    }
    const [, , read] = INFO[fields.info] || INFO.content;
    return { result: await read(message) };
  },
};
