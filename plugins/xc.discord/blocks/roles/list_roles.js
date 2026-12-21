module.exports = {
  id: "discord.list_roles",
  kind: "value",
  info: {
    name: "List Roles",
    description: "Every role of a server, highest first, optionally with member counts from Discord (no Server Members intent needed).",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "roles",
    aliases: ["All roles", "Role member counts"],
  },
  look: {
    icon: "tag",
  },
  fields: {
    server: { type: "discord.guild", pin: "only", required: true, description: "The server." },
    everyone: { type: "boolean", default: false, label: "Include @everyone", description: "Also list the @everyone role." },
    fetchCounts: { type: "boolean", default: false, advanced: true, label: "Fetch member counts", description: "Ask Discord how many members have each role (no privileged intent required)." },
  },
  outputs: {
    roles: { type: "list<discord.role>", description: "The roles." },
    count: { type: "number", description: "How many." },
    memberCounts: { type: "object", label: "Member counts", description: "Map of role id to member count (when Fetch member counts is on)." },
  },
  async run({ fields }) {
    const s = fields.server;
    if (!s?.roles) throw new Error("Connect a server");
    let rawRoles = s.roles.cache?.size ? [...s.roles.cache.values()] : [];
    if (!rawRoles.length && typeof s.roles.fetch === "function") {
      const fetched = await s.roles.fetch();
      rawRoles = fetched && typeof fetched.values === "function" ? [...fetched.values()].filter(Boolean) : [];
    }
    const roles = rawRoles
      .filter((r) => fields.everyone || r.id !== s.id)
      .sort((a, b) => (b.position ?? 0) - (a.position ?? 0));
    let memberCounts = {};
    if (fields.fetchCounts && typeof s.roles.fetchMemberCounts === "function") {
      const raw = await s.roles.fetchMemberCounts();
      memberCounts = raw instanceof Map ? Object.fromEntries(raw.entries()) : { ...raw };
    }
    return { roles, count: roles.length, memberCounts };
  },
};
