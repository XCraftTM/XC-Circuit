const KINDS = {
  all: "Every kind",
  0: "Text",
  2: "Voice",
  4: "Categories",
  5: "Announcements",
  13: "Stages",
  15: "Forums",
  16: "Media",
  998: "Links",
};

module.exports = {
  id: "fluxer.list_channels",
  kind: "action",
  info: {
    name: "Server Channels",
    description: "Gets a server's channels, optionally only one kind, in their order.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "channels",
    aliases: ["List channels", "All channels"],
  },
  look: {
    icon: "hash",
  },
  fields: {
    server: { type: "fluxer.server", pin: "only", required: true, description: "The server." },
    kind: { type: "select", pin: false, default: "all", choices: KINDS, description: "Which channels." },
  },
  outputs: {
    channels: { type: "list<fluxer.channel>", description: "The channels, in their order." },
    names: { type: "list<text>", description: "Their names." },
    count: { type: "number", description: "How many." },
  },
  async run({ fields: f, ctx }) {
    const server = await ctx.fluxer.server(f.server);
    if (typeof server.fetchChannels !== "function") throw new Error("Connect a valid server");
    const fetched = await server.fetchChannels();
    let channels = ctx.fluxer.asArray ? ctx.fluxer.asArray(fetched) : [...(fetched?.values?.() ?? fetched ?? [])];
    if (f.kind !== "all") channels = channels.filter((c) => Number(c?.type) === Number(f.kind));
    channels = [...channels].sort((a, b) => (a?.position ?? 0) - (b?.position ?? 0));
    return { channels, names: channels.map((c) => c?.name ?? ""), count: channels.length };
  },
};
