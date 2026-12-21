module.exports = {
  id: "discord.delete_role",
  kind: "action",
  info: {
    name: "Delete Role",
    description: "Deletes a role from its server. The bot needs Manage Roles and a higher role.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "roles",
    aliases: ["Remove role"],
    tags: ["remove role"],
  },
  look: {
    icon: "trash",
  },
  requires: {
    permissions: ["ManageRoles"],
  },
  fields: {
    role: { type: "discord.role", pin: "only", required: true, description: "The role to delete." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  async run({ fields, ctx }) {
    if (typeof fields.role?.delete !== "function") throw new Error("Connect a role to delete");
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(fields.reason) : ([...String(fields.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    await fields.role.delete(reason);
  },
};
