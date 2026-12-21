module.exports = {
  id: "discord.list_members",
  kind: "action",
  info: {
    name: "List Members",
    description: "The members of a server, or only those with a role. Needs the Server Members intent.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "members",
    aliases: ["All members", "Member list"],
    tags: ["everyone", "all members", "role members", "count"],
  },
  look: {
    icon: "user",
  },
  requires: {
    intents: ["Guilds", "GuildMembers"],
  },
  fields: {
    server: { type: "discord.guild", pin: "only", required: true, description: "The server." },
    role: { type: "discord.role?", pin: "only", description: "Only members with this role. Empty = everyone." },
    bots: { type: "boolean", default: false, label: "Include bots", description: "Also list bots." },
    limit: { type: "number", default: 1000, min: 1, step: 1, advanced: true, description: "At most this many." },
  },
  outputs: {
    members: { type: "list<discord.member>", description: "The members." },
    count: { type: "number", description: "How many." },
  },
  async run({ fields: f, ctx }) {
    if (typeof f.server?.members?.fetch !== "function") throw new Error("Connect a server");
    const h = ctx?.discord?.helpers;
    const clampInt = h?.clampInt || ((v, min, max, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fb;
    });
    const limit = clampInt(f.limit, 1, 1000000, 1000);
    const rawRole = f.role && typeof f.role === "object" ? f.role.id : f.role;
    const roleId = rawRole ? String(rawRole).trim().replace(/^<@&(\d+)>$/, "$1") : "";
    const all = await f.server.members.fetch();
    const list = [...all.values()]
      .filter((m) => (f.bots || !m.user?.bot) && (!roleId || m.roles?.cache?.has(roleId)))
      .slice(0, limit);
    return { members: list, count: list.length };
  },
};
