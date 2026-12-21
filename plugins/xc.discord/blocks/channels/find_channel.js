module.exports = {
  id: "discord.find_channel",
  kind: "action",
  info: {
    name: "Find Channel",
    description: "Looks up a channel by id, or by name inside a server.",
    author: "XC Team",
    version: "1.1.1",
  },
  search: {
    category: "channels",
    aliases: ["Get channel"],
    tags: ["fetch", "get", "lookup"],
  },
  look: {
    icon: "hash",
  },
  flows: ["next", "missing"],
  fields: {
    channel: { type: "text", required: true, default: "", pick: "channel", label: "Id or name", description: "A channel id, or a name such as welcome." },
    server: { type: "discord.guild?", pin: true, description: "Needed when looking up by name." },
  },
  outputs: {
    channel: { type: "discord.channel", description: "The channel. When it isn't found, Missing runs instead (or, with nothing connected to Missing, the block fails)." },
  },
  async run({ fields, ctx }) {
    const key = String(fields.channel).trim().replace(/^<#(\d+)>$/, "$1").replace(/^#/, "");
    let found;
    if (/^\d{15,}$/.test(key)) {
      found = await ctx.discord.client.channels.fetch(key).catch(() => null);
    } else if (fields.server?.channels) {
      const cache = fields.server.channels.cache;
      const lower = key.toLowerCase();
      found =
        cache?.find?.((c) => c.name === key) ??
        cache?.find?.((c) => c.name?.toLowerCase() === lower);
      if (!found && !cache?.size && typeof fields.server.channels.fetch === "function") {
        const fetched = [...((await fields.server.channels.fetch().catch(() => null))?.values?.() ?? [])].filter(Boolean);
        found = fetched.find((c) => c.name === key) ?? fetched.find((c) => c.name?.toLowerCase() === lower);
      }
    }
    if (!found) {
      if (ctx.wired?.("missing")) return ctx.next("missing", { channel: null });
      throw new Error(`No channel ${/^\d+$/.test(key) ? "with the id" : "named"} "${key}"${fields.server || /^\d+$/.test(key) ? "" : " (connect a server to look up by name)"}`);
    }
    await ctx.next("next", { channel: found });
  },
};
