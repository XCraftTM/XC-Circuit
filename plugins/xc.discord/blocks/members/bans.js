const ACTIONS = { check: "Check if someone is banned", list: "List the bans", bulk: "Ban many at once" };

/** User ids from connected users/members and typed lines. */
function idsOf(users, text) {
  const fromPins = [users]
    .flat(2)
    .filter(Boolean)
    .map((u) => (typeof u === "object" ? (u.id ?? u.user?.id ?? "") : String(u)))
    .map((s) => String(s).trim().replace(/^<@!?(\d+)>$/, "$1"))
    .filter((s) => /^\d{15,22}$/.test(s));
  const typed = String(text || "").match(/\d{15,22}/g) || [];
  return [...new Set([...fromPins, ...typed])];
}

module.exports = {
  id: "discord.bans",
  kind: "action",
  info: {
    name: "Bans",
    description: "Checks whether someone is banned (and why), lists a server's bans, or bans up to 200 users at once (for raids). Banning one member is in Moderate Member. The bot needs Ban Members.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "moderation",
    aliases: ["Ban list", "Is banned", "Mass ban", "Bulk ban"],
    tags: ["ban", "bans", "raid", "moderation", "unban"],
  },
  look: {
    icon: "shield",
  },
  requires: {
    permissions: ["BanMembers"],
  },
  fields: {
    action: { type: "select", pin: false, default: "check", choices: ACTIONS, description: "What to do." },
    server: { type: "discord.guild", pin: "only", required: true, description: "The server." },
    user: { type: "discord.user?", pin: "only", show: { action: ["check"] }, description: "Who to check." },
    userId: { type: "text", default: "", show: { action: ["check"] }, label: "Or user id", description: "Their id instead (banned people aren't members)." },
    users: { type: "list<discord.user>", pin: "only", multi: true, show: { action: ["bulk"] }, description: "Who to ban." },
    ids: { type: "textarea", default: "", show: { action: ["bulk"] }, label: "Or user ids", description: "Ids to ban too, one per line or separated by spaces." },
    deleteHours: { type: "number", default: 0, min: 0, max: 168, show: { action: ["bulk"] }, label: "Delete messages (hours)", description: "Also delete their messages from this many past hours (up to 7 days)." },
    reason: { type: "text", template: true, default: "", show: { action: ["bulk"] }, description: "Shown in the audit log." },
  },
  outputs: {
    banned: { type: "boolean", description: "For check: whether they are banned." },
    reason: { type: "text", description: "For check: the ban's reason." },
    list: { type: "list<object>", description: "For lists: each user (id, username) with the reason." },
    bannedIds: { type: "list<text>", label: "Banned ids", description: "For many: who was banned." },
    failedIds: { type: "list<text>", label: "Failed ids", description: "For many: who couldn't be banned." },
  },
  async run({ fields: f, ctx }) {
    const s = f.server;
    if (!s?.bans) throw new Error("Connect a server");
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const none = { banned: false, reason: "", list: [], bannedIds: [], failedIds: [] };
    if (f.action === "check") {
      const raw = f.user?.id ?? f.user?.user?.id ?? f.userId;
      const id = String(raw ?? "").trim().replace(/^<@!?(\d+)>$/, "$1");
      if (!id || !/^\d{1,22}$/.test(id)) throw new Error("Connect a user or give a valid user id");
      const ban = await s.bans.fetch({ user: id, force: true }).catch((e) => (e.code === 10026 ? null : Promise.reject(e)));
      return { ...none, banned: Boolean(ban), reason: ban?.reason ?? "" };
    }
    if (f.action === "list") {
      const all = await s.bans.fetch();
      return { ...none, list: [...all.values()].map((b) => ({ id: b.user.id, username: b.user.username, reason: b.reason ?? "" })) };
    }
    if (f.action !== "bulk") throw new Error(`Unknown bans action "${f.action}"`);
    const ids = idsOf(f.users, f.ids);
    if (!ids.length) throw new Error("Connect users or give valid Discord user ids");
    if (ids.length > 200) throw new Error("Discord bans at most 200 at once");
    const rawHours = f.deleteHours === "" || f.deleteHours == null || typeof f.deleteHours === "boolean" ? 0 : Number(f.deleteHours);
    const deleteMessageSeconds = Number.isFinite(rawHours) ? Math.min(604800, Math.max(0, Math.round(rawHours * 3600))) : 0;
    const result = await s.bans.bulkCreate(ids, { deleteMessageSeconds, reason });
    return { ...none, bannedIds: [...result.bannedUsers], failedIds: [...result.failedUsers] };
  },
};
