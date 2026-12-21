module.exports = {
  id: "fluxer.list_roles",
  kind: "action",
  info: {
    name: "Server Roles",
    description: "Gets every role of a server, highest first.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "roles",
    aliases: ["List roles", "All roles"],
  },
  look: {
    icon: "tag",
  },
  fields: {
    server: { type: "fluxer.server", pin: "only", required: true, description: "The server." },
  },
  outputs: {
    roles: { type: "list<fluxer.role>", description: "Every role, highest first." },
    names: { type: "list<text>", description: "Their names." },
    count: { type: "number", description: "How many." },
  },
  async run({ fields: f, ctx }) {
    const server = await ctx.fluxer.server(f.server);
    if (typeof server.fetchRoles !== "function") throw new Error("Connect a valid server");
    const fetched = await server.fetchRoles();
    const list = ctx.fluxer.asArray ? ctx.fluxer.asArray(fetched) : [...(fetched?.values?.() ?? fetched ?? [])];
    const roles = [...list].sort((a, b) => (b?.position ?? 0) - (a?.position ?? 0));
    return { roles, names: roles.map((r) => String(r?.name ?? "")), count: roles.length };
  },
};
