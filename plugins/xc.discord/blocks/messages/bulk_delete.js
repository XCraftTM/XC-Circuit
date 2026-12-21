module.exports = {
  id: "discord.bulk_delete",
  kind: "action",
  info: {
    name: "Bulk Delete",
    description: "Deletes many recent messages at once (purge). Discord only allows messages under 14 days old.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "messages",
    aliases: ["Purge", "Clear", "Clean"],
    tags: ["purge", "clear", "clean", "prune"],
  },
  look: {
    icon: "trash",
  },
  requires: {
    permissions: ["ManageMessages", "ReadMessageHistory"],
  },
  fields: {
    channel: { type: "discord.channel", pin: "only", required: true, description: "The channel to clean." },
    count: { type: "number", default: 10, min: 1, max: 100, step: 1, description: "How many of the latest messages to look at (up to 100)." },
    user: { type: "discord.user?", pin: "only", label: "Only from", description: "Only this person's messages. Empty = everyone's." },
    contains: { type: "text", default: "", advanced: true, description: "Only messages containing this text." },
    bots: { type: "boolean", default: false, advanced: true, label: "Only bots", description: "Only messages from bots." },
  },
  outputs: {
    deleted: { type: "number", description: "How many were deleted." },
  },
  async run({ fields: f, ctx }) {
    if (!f.channel || typeof f.channel !== "object") throw new Error("Connect a channel");
    if (f.channel.type === 1 || f.channel.type === 3 || (typeof f.channel.isDMBased === "function" && f.channel.isDMBased())) {
      throw new Error("Bulk Delete only works in server channels, not in DMs");
    }
    if (typeof f.channel.messages?.fetch !== "function" || typeof f.channel.bulkDelete !== "function") {
      throw new Error("That channel doesn't support Bulk Delete (connect a server text, announcement or thread channel)");
    }
    const clamp = ctx?.discord?.helpers?.clampInt || ((v, lo, hi, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : fb;
    });
    const limit = clamp(f.count, 1, 100, 10);
    const recent = await f.channel.messages.fetch({ limit });
    const userId = f.user?.id ?? f.user?.user?.id;
    const text = String(f.contains || "").toLowerCase();
    const pick = recent.filter(
      (m) => (!userId || m.author?.id === userId) && (!f.bots || Boolean(m.author?.bot)) && (!text || String(m.content ?? "").toLowerCase().includes(text)),
    );
    if (!pick.size) return { deleted: 0 };
    const gone = await f.channel.bulkDelete(pick, true);
    return { deleted: gone.size };
  },
};
