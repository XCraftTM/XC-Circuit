module.exports = {
  id: "fluxer.leave_server",
  kind: "action",
  info: {
    name: "Leave Server",
    description: "Makes the bot leave a server. It can only come back with a new invite.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "server",
    aliases: ["Leave guild", "Bot leave"],
  },
  look: {
    icon: "x",
  },
  fields: {
    server: { type: "any", pin: true, required: true, description: "The server (or its id)." },
  },
  async run({ fields: f, ctx }) {
    const user = ctx.fluxer.client?.user;
    if (!user || typeof user.leaveGuild !== "function") {
      throw new Error("The bot isn't logged in yet: use this after Bot Ready");
    }
    if (
      f.server &&
      typeof f.server === "object" &&
      (f.server.username !== undefined || f.server.author !== undefined || typeof f.server.isTextBased === "function")
    ) {
      throw new Error("Connect a server, or type its id");
    }
    const serverId = ctx.fluxer.id(f.server);
    if (!serverId) throw new Error("Connect the server, or type its id");
    await user.leaveGuild(serverId);
  },
};
