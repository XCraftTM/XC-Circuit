module.exports = {
  id: "discord.add_role",
  kind: "action",
  info: {
    name: "Add Role",
    description: "Gives a member a role. The bot's own role must sit higher than this role.",
    author: "XC Team",
    version: "2.1.0",
  },
  search: {
    category: "roles",
    aliases: ["Give role", "Assign role", "Add roles"],
    tags: ["rank", "permissions"],
  },
  look: {
    icon: "tag",
  },
  requires: {
    permissions: ["ManageRoles"],
  },
  fields: {
    member: { type: "discord.member", pin: "only", required: true, description: "The member who gets the role." },
    roleId: { type: "any", required: true, default: "", pick: "role", label: "Role / roles", description: "A role, role id, comma-separated ids, or a list of roles (right-click a role › Copy Role ID)." },
    reason: { type: "text", advanced: true, default: "", description: "Shown in the server's audit log next to the role change." },
  },
  outputs: {
    member: { type: "discord.member", description: "The same member, now with the role." },
  },
  async run({ fields, ctx }) {
    if (!fields.member?.roles?.add) {
      throw new Error("Connect a server member (a plain User from a DM has no server roles — use Find Member first)");
    }
    const extract = (v) => {
      if (v == null) return [];
      if (Array.isArray(v)) return v.flat(2).flatMap(extract);
      if (typeof v === "object") return v.id != null ? [String(v.id).trim()] : [];
      return String(v)
        .split(/[\r\n,]+/)
        .map((s) => s.trim().replace(/^<@&(\d+)>$/, "$1"))
        .filter(Boolean);
    };
    const roleIds = [...new Set(extract(fields.roleId))];
    if (!roleIds.length) throw new Error("Give a role or role id to add");
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(fields.reason) : ([...String(fields.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    await fields.member.roles.add(roleIds.length === 1 ? roleIds[0] : roleIds, reason);
    return { member: fields.member };
  },
};
