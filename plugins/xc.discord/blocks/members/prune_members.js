module.exports = {
  id: "discord.prune_members",
  kind: "action",
  info: {
    name: "Prune Members",
    description: "Kicks members who haven't been online for a number of days and have no roles (or only the roles you allow). Test first: it can count without kicking. The bot needs Kick Members and Manage Server.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "moderation",
    aliases: ["Kick inactive", "Remove inactive members", "Member prune"],
    tags: ["prune", "inactive", "kick", "cleanup", "moderation"],
  },
  look: {
    icon: "trash",
  },
  requires: {
    permissions: ["KickMembers", "ManageGuild"],
  },
  fields: {
    server: { type: "discord.guild", pin: "only", required: true, description: "The server." },
    days: { type: "number", default: 30, min: 1, max: 30, description: "Offline for at least this many days." },
    roles: { type: "list<discord.role>", pin: "only", multi: true, label: "Also with roles", description: "Members with only these roles count too. None = only members without roles." },
    test: { type: "boolean", pin: false, default: true, label: "Only count", description: "Count who would be kicked, without kicking." },
    reason: { type: "text", template: true, default: "", description: "Shown in the audit log." },
  },
  outputs: {
    count: { type: "number", description: "How many were (or would be) kicked." },
  },
  async run({ fields: f, ctx }) {
    const s = f.server;
    if (!s?.members?.prune) throw new Error("Connect a server");
    const h = ctx?.discord?.helpers;
    const clampInt = h?.clampInt || ((v, min, max, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fb;
    });
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const count = await s.members.prune({
      days: clampInt(f.days, 1, 30, 30),
      dry: Boolean(f.test),
      roles: [f.roles].flat().filter(Boolean),
      count: true,
      reason,
    });
    return { count: count ?? 0 };
  },
};
