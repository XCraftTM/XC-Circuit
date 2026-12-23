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

const SORT_BY = { timestamp: "Newest / oldest", relevance: "Best match" };
const SORT_ORDER = { desc: "Descending", asc: "Ascending" };

module.exports = {
  id: "discord.search_messages",
  kind: "action",
  info: {
    name: "Search Server Messages",
    description: "Searches messages across a server by text, author, channel or content type. The bot needs Read Message History.",
    author: "XC Team",
    version: "1.1.0",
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
    sortBy: { type: "select", pin: false, default: "timestamp", choices: SORT_BY, advanced: true, label: "Sort by", description: "Sort by when messages were sent, or by relevance." },
    sortOrder: { type: "select", pin: false, default: "desc", choices: SORT_ORDER, advanced: true, label: "Order", description: "Newest/best first, or oldest first." },
    limit: { type: "number", default: 25, min: 1, max: 25, step: 1, advanced: true, description: "How many matches to return (1 to 25)." },
  },
  outputs: {
    messages: { type: "list<discord.message>", description: "Matching messages (newest or best match first)." },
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
    const q = String(f.query || "").trim();
    const authorId = f.author?.id ?? f.author?.user?.id;
    const channelId = f.channel?.id;
    const has = f.has && f.has !== "any" ? f.has : undefined;
    const pinned = Boolean(f.pinned);
    const limit = clamp(f.limit, 1, 25, 25);
    const sortBy = f.sortBy === "relevance" ? "relevance" : "timestamp";
    const sortOrder = f.sortOrder === "asc" ? "asc" : "desc";
    if (!q && !authorId && !channelId && !has && !pinned) {
      throw new Error("Give search text, an author, a channel, a content filter, or Pinned only");
    }

    // Native discord.js 14.29+ Guild#searchMessages() returns real Message instances and handles index retries.
    if (typeof f.server.searchMessages === "function") {
      const opts = { limit, sortBy, sortOrder, retryIfIndexNotYetAvailable: true };
      if (q) opts.content = q;
      if (authorId) opts.authorIds = [String(authorId)];
      if (channelId) opts.channelIds = [String(channelId)];
      if (has) opts.has = [has];
      if (pinned) opts.pinned = true;
      if (ctx?.abortSignal) opts.signal = ctx.abortSignal;
      const res = await f.server.searchMessages(opts);
      const messages = res?.messages?.values ? [...res.messages.values()] : Array.isArray(res?.messages) ? res.messages : [];
      return { messages, total: Number(res?.totalResults ?? messages.length), count: messages.length };
    }

    const params = new URLSearchParams();
    if (q) params.set("content", q);
    if (authorId) params.append("author_id", String(authorId));
    if (channelId) params.append("channel_id", String(channelId));
    if (has) params.append("has", has);
    if (pinned) params.set("pinned", "true");
    params.set("sort_by", sortBy);
    params.set("sort_order", sortOrder);
    params.set("limit", String(limit));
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
