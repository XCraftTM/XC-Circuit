module.exports = {
  id: "discord.remove_role",
  kind: "action",
  info: {
    name: "Remove Role",
    description: "Takes a role away from a member. The bot's own role must sit higher than this role.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "roles",
    aliases: ["Take role"],
    tags: ["take role", "unrank"],
  },
  look: {
    icon: "tag",
  },
  requires: {
    permissions: ["ManageRoles"],
  },
  fields: {
    member: { type: "discord.member", pin: "only", required: true, description: "The member who loses the role." },
    role: { type: "any", required: true, default: "", label: "Role", description: "A role, or its id." },
    reason: { type: "text", advanced: true, default: "", description: "Shown in the audit log." },
  },
  outputs: {
    member: { type: "discord.member", description: "The same member, without the role." },
  },
  async run({ fields, ctx }) {
    if (!fields.member?.roles?.remove) {
      throw new Error("Connect a server member (a plain User from a DM has no server roles — use Find Member first)");
    }
    const raw = fields.role && typeof fields.role === "object" ? fields.role.id : fields.role;
    const roleId = String(raw ?? "").trim().replace(/^<@&(\d+)>$/, "$1");
    if (!roleId) throw new Error("Give a role or role id to remove");
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(fields.reason) : ([...String(fields.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    await fields.member.roles.remove(roleId, reason);
    return { member: fields.member };
  },
};
