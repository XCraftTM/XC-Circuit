const ACTIONS = { add: "Give the role", remove: "Take the role away", toggle: "Give or take away (switch)" };

module.exports = {
  id: "fluxer.change_role",
  kind: "action",
  info: {
    name: "Give or Take Role",
    description: "Gives a member a role, takes it away, or switches it.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "roles",
    aliases: ["Add role", "Remove role", "Toggle role", "Auto role"],
  },
  look: {
    icon: "key",
  },
  requires: {
    permissions: ["ManageRoles"],
  },
  fields: {
    member: { type: "fluxer.member", pin: "only", required: true, description: "Who." },
    action: { type: "select", pin: false, default: "add", choices: ACTIONS, description: "What to do." },
    role: { type: "any", default: "", description: "One role (or id / <@&id>), comma-separated ids, or a list of roles." },
    reason: { type: "text", default: "", advanced: true, description: "Why, for the server's audit log." },
  },
  outputs: {
    has: { type: "boolean", label: "Has it now", description: "Whether the member has the role afterwards." },
  },
  async run({ fields, ctx }) {
    const member = fields.member;
    if (!member || !member.roles) throw new Error("Connect a member");
    const extractIds = (v) => {
      if (v == null || v === "") return [];
      if (Array.isArray(v)) return v.flat(2).flatMap(extractIds);
      if (typeof v === "object") {
        const single = ctx.fluxer.id(v, "role");
        return single ? [single] : [];
      }
      return String(v)
        .split(/[\r\n,]+/)
        .map((s) => ctx.fluxer.id(s, "role"))
        .filter(Boolean);
    };
    const roleIds = [...new Set(extractIds(fields.role))];
    if (!roleIds.length) throw new Error("Connect the role or type its id");
    if (!["add", "remove", "toggle"].includes(fields.action)) {
      throw new Error(`Unknown role action "${fields.action}"`);
    }
    const memberHas = (roleId) =>
      typeof member.roles.has === "function"
        ? Boolean(member.roles.has(roleId))
        : member.roles.cache && typeof member.roles.cache.has === "function"
          ? Boolean(member.roles.cache.has(roleId))
          : Array.isArray(member.roles.roleIds)
            ? member.roles.roleIds.map(String).includes(roleId)
            : false;
    const reason = String(fields.reason ?? "").trim() || undefined;
    let lastHas = false;
    for (const roleId of roleIds) {
      const has = memberHas(roleId);
      const give = fields.action === "toggle" ? !has : fields.action !== "remove";
      if (give && !has) {
        if (typeof member.roles.add !== "function") throw new Error("Can't give roles to this member");
        await (reason !== undefined ? member.roles.add(roleId, reason) : member.roles.add(roleId));
      }
      if (!give && has) {
        if (typeof member.roles.remove !== "function") throw new Error("Can't take roles from this member");
        await (reason !== undefined ? member.roles.remove(roleId, reason) : member.roles.remove(roleId));
      }
      lastHas = give;
    }
    return { has: lastHas };
  },
};
