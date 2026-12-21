module.exports = {
  id: "fluxer.find_server",
  kind: "action",
  info: {
    name: "Find Server",
    description: "Finds a server the bot is in by its id or name.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "server",
    aliases: ["Get server", "Find guild", "Get guild", "Server by name"],
  },
  look: {
    icon: "layers",
  },
  fields: {
    server: { type: "text", default: "", label: "Id or name", description: "The server's id or name." },
  },
  outputs: {
    server: { type: "fluxer.server?", description: "The server. Empty when not found." },
    found: { type: "boolean", description: "Whether the bot is in such a server." },
    name: { type: "text", description: "Its name." },
    id: { type: "text", description: "Its id." },
  },
  async run({ fields, ctx }) {
    const raw = fields.server;
    const wanted = String(typeof raw === "object" && raw !== null ? (raw.guild?.id ?? raw.id ?? "") : (raw ?? "")).trim();
    if (!wanted) throw new Error("Type the server's id or name");
    const guilds = ctx.fluxer.client.guilds;
    const byId = ctx.fluxer.id(wanted);
    let server = null;
    if (byId) {
      server = guilds?.get?.(byId) ?? (await guilds?.resolve?.(byId)?.catch?.(() => null)) ?? (await guilds?.fetch?.(byId)?.catch?.(() => null)) ?? null;
    }
    if (!server && guilds) {
      const list = typeof guilds.values === "function" ? [...guilds.values()] : [];
      server = list.find((g) => g.name?.toLowerCase() === wanted.toLowerCase()) ?? null;
    }
    if (!server) return { server: null, found: false, name: "", id: "" };
    return { server, found: true, name: server.name ?? "", id: server.id };
  },
};
