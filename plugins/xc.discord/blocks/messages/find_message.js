module.exports = {
  id: "discord.find_message",
  kind: "action",
  info: {
    name: "Find Message",
    description: "Looks up a message by its id (in a channel) or by its link.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "messages",
    aliases: ["Fetch message", "Get message by id"],
    tags: ["fetch", "get", "lookup", "link"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: ["ReadMessageHistory"],
  },
  fields: {
    message: { type: "text", required: true, default: "", label: "Id or link", description: "A message id, or a link such as https://discord.com/channels/…/…/…" },
    channel: { type: "discord.channel?", pin: "only", description: "Where it is (not needed for a link)." },
  },
  outputs: {
    message: { type: "discord.message", description: "The message. Fails when it isn't found." },
  },
  async run({ fields, ctx }) {
    const text = String(fields.message ?? "").trim();
    if (!text) throw new Error("Give a message id or a Discord message link");
    const link = /channels\/(?:\d+|@me)\/(\d{17,20})\/(\d{17,20})/.exec(text);
    if (!link && !/^\d{17,20}$/.test(text)) {
      throw new Error(`"${text}" isn't a valid message id or Discord message link`);
    }
    let channel = fields.channel;
    if (link) {
      if (!ctx?.discord?.client?.channels?.fetch) throw new Error("Couldn't reach Discord to look up that message's channel");
      channel = await ctx.discord.client.channels.fetch(link[1]);
    }
    if (!channel) throw new Error("Connect the channel the message is in, or use its link");
    if (typeof channel.messages?.fetch !== "function") {
      throw new Error("That channel doesn't hold messages (connect a text, announcement, thread or DM channel)");
    }
    return { message: await channel.messages.fetch(link ? link[2] : text) };
  },
};
