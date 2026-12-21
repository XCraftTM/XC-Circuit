const WHEN = { create: "Created", update: "Changed", delete: "Deleted" };

module.exports = {
  id: "fluxer.on_role_event",
  kind: "event",
  info: {
    name: "Role Created, Changed or Deleted",
    description: "Runs when a role is made, changed (name, color, permissions …) or deleted in a server.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "roles",
    aliases: ["On role", "Role created", "Role deleted", "Role updated"],
  },
  look: {
    icon: "tag",
  },
  fields: {
    when: { type: "select", pin: false, default: "create", choices: WHEN, label: "When", description: "Which change." },
  },
  outputs: {
    role: { type: "fluxer.role?", description: "The role (as it is now). Empty when a deleted role wasn't known." },
    before: { type: "fluxer.role?", description: "For changes: the role as it was, when known." },
    server: { type: "fluxer.server?", description: "The server." },
    roleId: { type: "text", label: "Role id", description: "The role's id." },
  },
  listen(ctx, emit) {
    const client = ctx.fluxer.client;
    const server = (guildId, role) => role?.guild ?? (guildId != null ? (client.guilds?.get?.(String(guildId)) ?? null) : null);
    if (ctx.fields.when === "update") {
      client.on("guildRoleUpdate", (before, role) => {
        if (!role) return;
        emit({ role, before: before ?? null, roleId: String(role.id ?? ""), server: server(role.guildId ?? before?.guildId, role) });
      });
    } else if (ctx.fields.when === "delete") {
      client.on("guildRoleDelete", (role, guildId, roleId) => {
        if (role && guildId === undefined && roleId === undefined && ("role_id" in role || "roleId" in role)) {
          const gid = role.guildId ?? role.guild_id;
          const rid = role.roleId ?? role.role_id ?? role.role?.id;
          emit({ role: role.role ?? null, before: null, roleId: String(rid ?? ""), server: server(gid, role.role) });
          return;
        }
        emit({ role: role ?? null, before: null, roleId: String(roleId ?? role?.id ?? ""), server: server(guildId ?? role?.guildId, role) });
      });
    } else {
      client.on("guildRoleCreate", (role) => {
        if (!role) return;
        emit({ role, before: null, roleId: String(role.id ?? ""), server: server(role.guildId, role) });
      });
    }
  },
};
