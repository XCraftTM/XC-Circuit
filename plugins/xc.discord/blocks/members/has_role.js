module.exports = {
  id: "discord.has_role",
  kind: "value",
  info: {
    name: "Has Role",
    description: "Whether a member has a role (by id or name).",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "roles",
    aliases: ["Check role"],
    tags: ["role", "check", "permission"],
  },
  look: {
    icon: "tag",
  },
  fields: {
    member: { type: "discord.member", pin: "only", required: true, description: "The member whose roles are checked." },
    role: { type: "text", required: true, default: "", pick: "role", description: "A role id or exact role name." },
  },
  outputs: {
    result: { type: "boolean", description: "True when the member has the role." },
  },
  run({ fields }) {
    if (!fields.member?.roles?.cache) {
      throw new Error("Connect a server member (a plain User from a DM has no server roles — use Find Member first)");
    }
    const raw = fields.role && typeof fields.role === "object" ? fields.role.id : fields.role;
    const r = String(raw ?? "").trim().replace(/^<@&(\d+)>$/, "$1").replace(/^@/, "");
    if (!r) throw new Error("Give a role, role id or role name to check");
    const lower = r.toLowerCase();
    return { result: fields.member.roles.cache.some((role) => role.id === r || role.name === r || role.name?.toLowerCase() === lower) };
  },
};
