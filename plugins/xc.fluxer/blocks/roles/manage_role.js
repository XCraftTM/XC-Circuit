const ACTIONS = { create: "Create a role", edit: "Change a role", delete: "Delete a role" };
const SWITCH = { keep: "Keep as it is", on: "On", off: "Off" };

module.exports = {
  id: "fluxer.manage_role",
  kind: "action",
  info: {
    name: "Create, Change or Delete Role",
    description: "Makes a new role, changes a role's name, color, permissions and display, or deletes it. The bot's role must be above the role it changes.",
    author: "XC Team",
    version: "1.0.1",
  },
  search: {
    category: "roles",
    aliases: ["Create role", "Edit role", "Delete role", "Rename role", "Role color"],
  },
  look: {
    icon: "tag",
  },
  requires: {
    permissions: ["ManageRoles"],
  },
  fields: {
    action: { type: "select", pin: false, default: "create", choices: ACTIONS, description: "What to do." },
    server: { type: "fluxer.server", pin: "only", required: true, show: { action: ["create"] }, description: "The server to make it in." },
    role: { type: "fluxer.role", pin: "only", required: true, show: { action: ["edit", "delete"] }, description: "The role." },
    name: { type: "text", default: "", show: { action: ["create", "edit"] }, description: "Its name. For changes: empty keeps it." },
    color: { type: "text", default: "", show: { action: ["create", "edit"] }, description: "A hex color, such as #5865F2 or 5865F2. Empty keeps it (or none for a new role)." },
    hoist: { type: "select", pin: false, default: "keep", choices: SWITCH, label: "Show separately", show: { action: ["create", "edit"] }, description: "List its members apart in the member list." },
    mentionable: { type: "select", pin: false, default: "keep", choices: SWITCH, show: { action: ["create", "edit"] }, description: "Whether everyone may @mention it." },
    permissions: {
      type: "text",
      default: "",
      advanced: true,
      show: { action: ["create", "edit"] },
      description: "Permission names, with commas: SendMessages, ManageMessages. Empty keeps them.",
    },
    reason: { type: "text", default: "", description: "Why, for the audit log." },
  },
  outputs: {
    role: { type: "fluxer.role?", description: "The new or changed role. Empty after deleting." },
  },
  async run({ fields: f, ctx }) {
    const isRoleLike = (r) =>
      Boolean(
        r &&
          typeof r === "object" &&
          typeof r.isTextBased !== "function" &&
          typeof r.fetchRoles !== "function" &&
          r.author === undefined &&
          r.username === undefined &&
          r.roles === undefined,
      );
    const str = (v) => (v == null || typeof v === "object" ? "" : String(v)).trim();
    const reason = str(f.reason) || undefined;
    if (f.action === "delete") {
      if (!isRoleLike(f.role) || typeof f.role.delete !== "function") throw new Error("Connect the role");
      await f.role.delete(reason);
      return { role: null };
    }
    if (f.action !== "create" && f.action !== "edit") {
      throw new Error(`Unknown role action "${f.action}"`);
    }
    const options = {};
    const name = str(f.name);
    if (name) options.name = name.slice(0, 100);
    // Hex, with or without its #: #5865F2, 5865F2 (or #58F, 58F).
    const color = str(f.color).replace(/^#/, "");
    if (color) {
      if (!/^([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) throw new Error(`"${color}" isn't a hex color: use one such as #5865F2 or 5865F2`);
      options.color = parseInt(color.length === 3 ? color.replace(/./g, "$&$&") : color, 16);
    }
    if (f.hoist !== "keep") options.hoist = f.hoist === "on";
    if (f.mentionable !== "keep") options.mentionable = f.mentionable === "on";
    const perms = (Array.isArray(f.permissions) ? f.permissions.map(str).join(",") : str(f.permissions))
      .split(/[,\s]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (perms.length) options.permissions = perms;
    if (reason) options.reason = reason;
    if (f.action === "create") {
      const server = await ctx.fluxer.server(f.server);
      if (typeof server.createRole !== "function") throw new Error("Connect a valid server");
      if (!options.name) throw new Error("Give the role a name");
      const { hoist, mentionable, ...create } = options;
      let role = await server.createRole(create);
      if ((hoist !== undefined || mentionable !== undefined) && typeof role?.edit === "function") {
        const extra = {};
        if (hoist !== undefined) extra.hoist = hoist;
        if (mentionable !== undefined) extra.mentionable = mentionable;
        if (reason) extra.reason = reason;
        role = await role.edit(extra);
      }
      return { role };
    }
    if (!isRoleLike(f.role) || typeof f.role.edit !== "function") throw new Error("Connect the role");
    return { role: Object.keys(options).length ? await f.role.edit(options) : f.role };
  },
};
