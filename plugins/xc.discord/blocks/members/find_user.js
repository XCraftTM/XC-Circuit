module.exports = {
  id: "discord.find_user",
  kind: "action",
  info: {
    name: "Find User",
    description: "Looks up any Discord user by id, also people who share no server with the bot.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "members",
    aliases: ["Fetch user", "Get user"],
    tags: ["fetch user", "lookup", "id"],
  },
  look: {
    icon: "user",
  },
  fields: {
    id: { type: "text", required: true, default: "", label: "User id", description: "The user's id, or a mention." },
  },
  outputs: {
    user: { type: "discord.user", description: "The user. Fails when the id is wrong." },
  },
  async run({ fields, ctx }) {
    const raw = fields.id && typeof fields.id === "object" ? (fields.id.id ?? fields.id.user?.id) : fields.id;
    const id = String(raw ?? "").trim().replace(/^<@!?(\d+)>$/, "$1");
    if (!/^\d{15,22}$/.test(id)) throw new Error(id ? `"${id}" isn't a valid Discord user id` : "Give a user id or mention");
    if (typeof ctx?.discord?.client?.users?.fetch !== "function") throw new Error("The bot isn't logged in yet");
    return { user: await ctx.discord.client.users.fetch(id) };
  },
};
