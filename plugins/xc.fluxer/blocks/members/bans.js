const ACTIONS = { list: "List every ban", check: "Check if someone is banned" };

module.exports = {
  id: "fluxer.bans",
  kind: "action",
  info: {
    name: "Bans",
    description: "Lists a server's bans with their reasons, or checks whether someone is banned.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "moderation",
    aliases: ["Ban list", "Is banned"],
  },
  look: {
    icon: "shield",
  },
  requires: {
    permissions: ["BanMembers"],
  },
  fields: {
    action: { type: "select", pin: false, default: "list", choices: ACTIONS, description: "What to do." },
    server: { type: "fluxer.server", pin: "only", required: true, description: "The server." },
    who: { type: "any", pin: true, show: { action: ["check"] }, description: "A user, member or id." },
  },
  outputs: {
    bans: { type: "list<object>", description: "For lists: each ban's user, reason and end (until)." },
    count: { type: "number", description: "For lists: how many bans." },
    banned: { type: "boolean", description: "For checks: whether they are banned." },
    reason: { type: "text", description: "For checks: why, if banned." },
  },
  async run({ fields: f, ctx }) {
    const server = await ctx.fluxer.server(f.server);
    const asArray = ctx.fluxer.asArray || ((v) => (Array.isArray(v) ? v : v && typeof v.values === "function" ? [...v.values()] : []));
    if (f.action === "check") {
      const userId = ctx.fluxer.id(f.who, "user");
      if (!userId) throw new Error("Connect who, or type their id");
      if (typeof server.fetchBan === "function") {
        try {
          const ban = await server.fetchBan(userId);
          return { bans: [], count: 0, banned: Boolean(ban), reason: String(ban?.reason ?? "") };
        } catch (e) {
          const status = Number(e?.statusCode ?? e?.status ?? 0);
          const msg = `${e?.code ?? ""} ${e?.message ?? ""}`;
          if (status === 404 || /unknown.?ban|not.?found/i.test(msg)) {
            return { bans: [], count: 0, banned: false, reason: "" };
          }
          throw e;
        }
      }
      if (typeof server.fetchBans !== "function") throw new Error("Connect a valid server");
      const bans = asArray(await server.fetchBans());
      const ban = bans.find((b) => String(b?.user?.id ?? "") === userId);
      return { bans: [], count: 0, banned: Boolean(ban), reason: String(ban?.reason ?? "") };
    }
    if (f.action !== "list") throw new Error(`Unknown bans action "${f.action}"`);
    if (typeof server.fetchBans !== "function") throw new Error("Connect a valid server");
    const bans = asArray(await server.fetchBans()).map((b) => ({
      user: b?.user ?? null,
      userId: b?.user?.id ?? null,
      reason: String(b?.reason ?? ""),
      until: b?.expiresAt ?? null,
    }));
    return { bans, count: bans.length, banned: false, reason: "" };
  },
};
