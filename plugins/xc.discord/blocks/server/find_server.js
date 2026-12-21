module.exports = {
  id: "discord.find_server",
  kind: "action",
  info: {
    name: "Find Server",
    description: "Looks up a server the bot is in by id or name.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "server",
    aliases: ["Get server", "Find guild", "Get guild"],
    tags: ["guild", "fetch", "get", "lookup"],
  },
  look: {
    icon: "layers",
  },
  flows: ["next", "missing"],
  fields: {
    server: { type: "text", required: true, default: "", pick: "server", label: "Id or name", description: "A server id, or a server name." },
  },
  outputs: {
    server: { type: "discord.guild", description: "The server. When it isn't found, Missing runs instead (or, with nothing connected to Missing, the block fails)." },
  },
  async run({ fields, ctx }) {
    const raw = fields.server;
    const key = String(typeof raw === "object" && raw !== null ? (raw.guild?.id ?? raw.id ?? "") : (raw ?? "")).trim();
    if (!key) throw new Error("Type the server's id or name");
    const guilds = ctx?.discord?.client?.guilds;
    if (!guilds) throw new Error("The bot isn't logged in yet");
    const found = /^\d{15,}$/.test(key)
      ? (guilds.cache?.get?.(key) ?? (await guilds.fetch({ guild: key, withCounts: true }).catch(() => guilds.fetch(key).catch(() => null))))
      : [...(guilds.cache?.values?.() ?? [])].find((g) => g.name?.toLowerCase() === key.toLowerCase());
    if (!found) {
      if (ctx.wired?.("missing")) return ctx.next("missing", { server: null });
      throw new Error(`No server ${/^\d+$/.test(key) ? "with the id" : "named"} "${key}"`);
    }
    await ctx.next("next", { server: found });
  },
};
