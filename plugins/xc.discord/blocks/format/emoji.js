module.exports = {
  id: "discord.emoji",
  kind: "value",
  info: {
    name: "Emoji",
    description: "A server's custom emoji by name, as text to put in messages and reactions.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "format",
    aliases: ["Smiley", "Reaction emoji"],
    tags: ["custom emoji", "emote"],
  },
  look: {
    icon: "message",
  },
  fields: {
    name: { type: "text", required: true, default: "", description: "The emoji's name, without colons." },
    server: { type: "discord.guild?", pin: "only", description: "Look only in this server. Empty = every server the bot is in." },
  },
  outputs: {
    text: { type: "text", description: "The emoji, such as <:wave:123…>. Empty when not found." },
    found: { type: "boolean", description: "Whether it was found." },
  },
  async run({ fields, ctx }) {
    if (fields.server != null && (typeof fields.server !== "object" || !fields.server.emojis)) {
      throw new Error("Connect a server (or leave Server empty to search every server the bot is in)");
    }
    const raw = String(fields.name ?? "").trim().replace(/:/g, "");
    if (!raw) return { text: "", found: false };
    const lower = raw.toLowerCase();
    const match = (x) => Boolean(x) && (x.name?.toLowerCase() === lower || x.id === raw);
    let e = null;
    if (fields.server) {
      e = fields.server.emojis.cache?.find?.(match) ?? null;
      if (!e && typeof fields.server.emojis.fetch === "function") {
        const fetched = await fields.server.emojis.fetch().catch(() => null);
        e = fetched?.find?.(match) ?? null;
      }
    } else {
      const pool = ctx?.discord?.client?.emojis?.cache;
      e = pool?.find?.(match) ?? null;
    }
    return { text: e ? e.toString() : "", found: Boolean(e) };
  },
};
