module.exports = {
  id: "discord.find_member",
  kind: "action",
  info: {
    name: "Find Member",
    description: "Looks up a server member by id or name. Use it to turn a User into a Member.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "members",
    aliases: ["Fetch member", "Get member"],
    tags: ["fetch", "get", "lookup"],
  },
  look: {
    icon: "user",
  },
  flows: ["next", "missing"],
  fields: {
    server: { type: "discord.guild", pin: "only", required: true, description: "The server to look in." },
    by: { type: "select", pin: false, default: "id", choices: { id: "User or id", name: "Name (search)" }, description: "How to find them." },
    user: { type: "any", pin: true, required: true, show: { by: ["id"] }, description: "A user, or a user id." },
    name: { type: "text", default: "", show: { by: ["name"] }, description: "The start of their username or nickname." },
  },
  outputs: {
    member: { type: "discord.member", description: "The member. When they aren't in the server, Missing runs instead (or, with nothing connected to Missing, the block fails)." },
  },
  async run({ fields, ctx }) {
    const server = fields.server;
    if (!server?.members) throw new Error("Connect a server");
    let member = null;
    let why;
    if (fields.by === "name") {
      const q = String(fields.name ?? "").trim();
      if (!q) {
        why = "Give a name to search for";
      } else {
        const found = await server.members.search({ query: q, limit: 1 });
        member = found?.size ? found.first() : null;
        why = `Nobody named "${q}" in ${server.name || "that server"}`;
      }
    } else {
      const raw = fields.user && typeof fields.user === "object" ? (fields.user.id ?? fields.user.user?.id) : fields.user;
      const id = String(raw ?? "").trim().replace(/^<@!?(\d+)>$/, "$1");
      if (!/^\d{15,21}$/.test(id)) {
        why = id ? `"${id}" isn't a valid Discord user id` : "Give a user or user id to look up";
      } else {
        member = await server.members.fetch(id).catch((e) => {
          why = `${id} isn't in ${server.name || "that server"} (${e.message})`;
          return null;
        });
        if (member instanceof Map) member = null;
      }
    }
    if (!member) {
      if (ctx.wired?.("missing")) return ctx.next("missing", { member: null });
      throw new Error(why || "Member not found");
    }
    await ctx.next("next", { member });
  },
};
