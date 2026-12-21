module.exports = {
  id: "discord.get_messages",
  kind: "action",
  info: {
    name: "Get Messages",
    description: "Reads a channel's latest messages, such as for a ticket transcript.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "messages",
    aliases: ["Message history", "Fetch messages"],
    tags: ["history", "fetch", "transcript", "read"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: ["ReadMessageHistory"],
  },
  fields: {
    channel: { type: "discord.channel", pin: "only", required: true, description: "The channel." },
    count: { type: "number", default: 50, min: 1, max: 1000, step: 1, description: "How many (up to 1000, read 100 at a time)." },
    before: { type: "text", default: "", advanced: true, label: "Before message id", description: "Only messages older than this one." },
    user: { type: "discord.user?", pin: "only", label: "Only from", description: "Only this person's messages." },
  },
  outputs: {
    messages: { type: "list<discord.message>", description: "The messages, oldest first." },
    transcript: { type: "text", description: "One line per message: [time] name: text." },
    count: { type: "number", description: "How many." },
  },
  async run({ fields: f, ctx }) {
    if (ctx?.discord?.helpers?.needChannel) {
      ctx.discord.helpers.needChannel(f.channel, { messages: true });
    } else if (!f.channel || typeof f.channel.messages?.fetch !== "function") {
      throw new Error("That channel doesn't hold messages (connect a text, announcement, thread or DM channel)");
    }
    const clamp = ctx?.discord?.helpers?.clampInt || ((v, lo, hi, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : fb;
    });
    const want = clamp(f.count, 1, 1000, 50);
    const all = [];
    const rawBefore = String(f.before ?? "").trim();
    if (rawBefore && !/^\d+$/.test(rawBefore)) {
      throw new Error(`"Before message id" must be a message id, not "${rawBefore}"`);
    }
    let before = rawBefore || undefined;
    while (all.length < want) {
      const page = await f.channel.messages.fetch({ limit: Math.min(100, want - all.length), before });
      if (!page?.size) break;
      all.push(...page.values());
      const last = typeof page.last === "function" ? page.last() : all[all.length - 1];
      before = last?.id;
      if (!before || page.size < 100) break;
    }
    const userId = f.user?.id ?? f.user?.user?.id;
    const messages = all.filter((m) => !userId || m.author?.id === userId).reverse();
    const transcript = messages
      .map((m) => {
        const embedsLen = m.embeds?.length || 0;
        const attSize = m.attachments?.size || 0;
        const extra = [embedsLen ? `${embedsLen} embed(s)` : "", attSize ? [...m.attachments.values()].map((a) => a.url).join(" ") : ""].filter(Boolean).join(" ");
        const when = m.createdAt instanceof Date && !Number.isNaN(m.createdAt.getTime()) ? m.createdAt.toISOString().replace("T", " ").slice(0, 16) : "";
        const who = m.author?.tag ?? m.author?.username ?? "Unknown";
        return `[${when}] ${who}: ${m.content ?? ""}${extra ? " " + extra : ""}`;
      })
      .join("\n");
    return { messages, transcript, count: messages.length };
  },
};
