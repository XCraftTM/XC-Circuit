const HAS = {
  any: "Anything",
  link: "Links",
  embed: "Embeds",
  file: "Files",
  image: "Images",
  video: "Videos",
  sound: "Audio",
  sticker: "Stickers",
  poll: "Polls",
};

module.exports = {
  id: "discord.search_messages",
  kind: "action",
  info: {
    name: "Search Server Messages",
    description: "Searches messages across a server by text, author, channel or content type. The bot needs Read Message History.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "messages",
    aliases: ["Search messages", "Find messages", "Guild search"],
    tags: ["search", "find", "history", "messages", "filter"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: ["ReadMessageHistory"],
  },
  fields: {
    server: { type: "discord.guild", pin: "only", required: true, description: "The server to search." },
    query: { type: "text", default: "", description: "Text to look for. Empty matches any text (combine with author, channel or has)." },
    author: { type: "discord.user?", pin: "only", description: "Only messages from this user (optional)." },
    channel: { type: "discord.channel?", pin: "only", description: "Only messages in this channel (optional)." },
    has: { type: "select", pin: false, default: "any", choices: HAS, advanced: true, label: "Contains", description: "Filter by attachment or media type." },
    pinned: { type: "boolean", default: false, advanced: true, label: "Pinned only", description: "Only return pinned messages." },
    limit: { type: "number", default: 25, min: 1, max: 25, step: 1, advanced: true, description: "How many matches to return (1 to 25)." },
  },
  outputs: {
    messages: { type: "list<object>", description: "Matching message objects (id, content, author, channel_id, timestamp …)." },
    total: { type: "number", description: "Total matches Discord reported across the server." },
    count: { type: "number", description: "How many matches were returned in this page." },
  },
  async run({ fields: f, ctx }) {
    if (ctx?.discord?.helpers?.needGuild) ctx.discord.helpers.needGuild(f.server);
    if (!f.server?.id) throw new Error("Connect a server");
    const clamp = ctx?.discord?.helpers?.clampInt || ((v, lo, hi, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : fb;
    });
    const params = new URLSearchParams();
    const q = String(f.query || "").trim();
    if (q) params.set("content", q);
    const authorId = f.author?.id ?? f.author?.user?.id;
    if (authorId) params.append("author_id", String(authorId));
    if (f.channel?.id) params.append("channel_id", String(f.channel.id));
    if (f.has && f.has !== "any") params.append("has", f.has);
    if (f.pinned) params.set("pinned", "true");
    params.set("limit", String(clamp(f.limit, 1, 25, 25)));
    if (![...params.keys()].some((k) => k !== "limit")) {
      throw new Error("Give search text, an author, a channel, a content filter, or Pinned only");
    }
    const rest = f.server.client?.rest ?? ctx?.discord?.client?.rest;
    if (!rest) throw new Error("Couldn't reach Discord to search messages");
    let data = await rest.get(`/guilds/${f.server.id}/messages/search`, { query: params });
    const isIndexing = (d) => Boolean(d && (d.code === 110000 || (!Array.isArray(d.messages) && typeof d.retry_after === "number")));
    if (isIndexing(data)) {
      const waitMs = Math.min(5000, Math.max(500, (Number(data.retry_after) || 2) * 1000));
      if (ctx?.discord?.helpers?.sleep) await ctx.discord.helpers.sleep(waitMs, ctx.abortSignal);
      else await new Promise((r) => setTimeout(r, waitMs));
      data = await rest.get(`/guilds/${f.server.id}/messages/search`, { query: params });
      if (isIndexing(data)) {
        throw new Error("Discord is still indexing this server's messages for search — try again in a few seconds.");
      }
    }
    const messages = Array.isArray(data?.messages) ? data.messages.map((group) => (Array.isArray(group) ? group.find((m) => m.hit) ?? group[0] : group)).filter(Boolean) : [];
    return { messages, total: Number(data?.total_results ?? messages.length), count: messages.length };
  },
};
