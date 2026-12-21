module.exports = {
  id: "fluxer.search_messages",
  kind: "action",
  info: {
    name: "Search Messages",
    description: "Finds messages in a server by their text, channel or author, newest first.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "messages",
    aliases: ["Find messages", "Message search"],
  },
  look: {
    icon: "eye",
  },
  requires: {
    permissions: ["ReadMessageHistory"],
  },
  fields: {
    server: { type: "fluxer.server", pin: "only", required: true, description: "The server to search." },
    text: { type: "text", default: "", description: "Words the messages contain. Empty = any." },
    channel: { type: "any", pin: true, description: "Only in this channel (or its id)." },
    author: { type: "any", pin: true, description: "Only by this person (a user, member or id)." },
    limit: { type: "number", default: 25, min: 1, max: 100, step: 1, description: "At most this many." },
  },
  outputs: {
    messages: { type: "list<object>", description: "The matches, newest first." },
    count: { type: "number", description: "How many matched in all." },
  },
  async run({ fields: f, ctx }) {
    const server = await ctx.fluxer.server(f.server);
    if (server.id == null) throw new Error("Connect the server");
    if (typeof ctx.fluxer.client?.searchMessages !== "function") {
      throw new Error("Message search isn't available on this Fluxer client");
    }
    const hitsPerPage = ctx.fluxer.clampInt ? ctx.fluxer.clampInt(f.limit, 25, 1, 100) : Math.min(100, Math.max(1, Math.floor(Number.isFinite(Number(f.limit)) ? Number(f.limit) : 25)));
    const options = { contextGuildId: String(server.id), hitsPerPage };
    const text = String(f.text ?? "").trim();
    if (text) options.content = text;
    const hasChannel = f.channel != null && (typeof f.channel === "object" || String(f.channel).trim() !== "");
    const channelId = hasChannel ? ctx.fluxer.id(f.channel, "channel") : null;
    if (hasChannel && !channelId) throw new Error("Channel isn't a valid channel or channel id");
    if (channelId) options.channelIds = [channelId];
    const hasAuthor = f.author != null && (typeof f.author === "object" || String(f.author).trim() !== "");
    const authorId = hasAuthor ? ctx.fluxer.id(f.author, "user") : null;
    if (hasAuthor && !authorId) throw new Error("Author isn't a valid user, member or user id");
    if (authorId) options.authorIds = [authorId];
    const result = await ctx.fluxer.client.searchMessages(options);
    if (result?.indexing) throw new Error("Fluxer is still indexing this server's messages; try again in a while");
    const messages = ctx.fluxer.asArray ? ctx.fluxer.asArray(result?.messages) : Array.isArray(result?.messages) ? result.messages : [];
    const total = Number(result?.total);
    return { messages, count: Number.isFinite(total) ? total : messages.length };
  },
};
