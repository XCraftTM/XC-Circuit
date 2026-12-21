module.exports = {
  id: "discord.publish_message",
  kind: "action",
  info: {
    name: "Publish Message",
    description: "Publishes a message in an announcement channel, so servers following it get it too.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "send",
    aliases: ["Crosspost", "Announcement"],
    tags: ["crosspost", "announcement", "follow"],
  },
  look: {
    icon: "send",
  },
  requires: {
    permissions: ["SendMessages", "ManageMessages"],
  },
  fields: {
    message: { type: "discord.message", pin: "only", required: true, description: "A message in an announcement channel." },
  },
  async run({ fields }) {
    if (!fields.message || typeof fields.message !== "object") throw new Error("Connect a message to publish");
    if (fields.message.channel?.type !== undefined && fields.message.channel.type !== 5) {
      throw new Error("Publish Message only works on messages in an announcement channel");
    }
    if (typeof fields.message.crosspost !== "function") {
      throw new Error("That message can't be published (connect a message in an announcement channel)");
    }
    await fields.message.crosspost();
  },
};
