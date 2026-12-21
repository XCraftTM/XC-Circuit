module.exports = {
  id: "fluxer.find_member",
  kind: "action",
  info: {
    name: "Find Member",
    description: "Finds a server member by their id or mention, such as the @someone in !warn @someone.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "members",
    aliases: ["Get member", "Member from mention", "Fetch member"],
  },
  look: {
    icon: "user",
  },
  fields: {
    server: { type: "fluxer.server", pin: "only", required: true, description: "The server." },
    who: { type: "text", default: "", description: "Their id or mention (<@id>)." },
  },
  outputs: {
    member: { type: "fluxer.member?", description: "The member. Empty when not found." },
    found: { type: "boolean", description: "Whether they are in the server." },
  },
  async run({ fields, ctx }) {
    const server = await ctx.fluxer.server(fields.server);
    if (typeof server.fetchMember !== "function") throw new Error("Connect a valid server");
    const userId = ctx.fluxer.id(fields.who, "user");
    if (!userId) return { member: null, found: false };
    try {
      const member = await server.fetchMember(userId);
      return { member: member ?? null, found: Boolean(member) };
    } catch (e) {
      const status = Number(e?.statusCode ?? e?.status ?? 0);
      if (status === 401 || status === 403) throw e;
      return { member: null, found: false };
    }
  },
};
