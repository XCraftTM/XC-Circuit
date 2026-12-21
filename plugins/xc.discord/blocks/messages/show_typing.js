module.exports = {
  id: "discord.show_typing",
  kind: "action",
  info: {
    name: "Show Typing",
    description: "Shows “Bot is typing …” in a channel for about 10 seconds, or until the bot sends a message.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "send",
    aliases: ["Typing indicator"],
    tags: ["typing indicator", "busy"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: ["SendMessages"],
  },
  fields: {
    channel: { type: "discord.channel", pin: "only", required: true, description: "Where." },
  },
  async run({ fields }) {
    if (!fields.channel || typeof fields.channel.sendTyping !== "function") {
      throw new Error("Connect a text channel to show typing in (not a category or forum)");
    }
    await fields.channel.sendTyping();
  },
};
