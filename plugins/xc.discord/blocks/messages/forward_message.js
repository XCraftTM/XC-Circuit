module.exports = {
  id: "discord.forward_message",
  kind: "action",
  info: {
    name: "Forward Message",
    description: "Forwards a message to another channel, as Discord's own Forward does: shown with a link to where it came from. Works across servers the bot is in.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "send",
    aliases: ["Share message", "Repost message", "Quote message"],
    tags: ["forward", "share", "repost", "cross-post", "starboard"],
  },
  look: {
    icon: "send",
  },
  requires: {
    permissions: ["SendMessages"],
  },
  fields: {
    message: { type: "discord.message", pin: "only", required: true, description: "The message to forward." },
    channel: { type: "discord.channel", pin: "only", required: true, description: "Where to forward it." },
  },
  outputs: {
    forwarded: { type: "discord.message", description: "The forwarded message." },
  },
  async run({ fields: f }) {
    if (!f.message || typeof f.message.forward !== "function") throw new Error("Connect a message");
    if (!f.channel || typeof f.channel !== "object") throw new Error("Connect a channel");
    const ctor = f.channel.constructor?.name;
    const badType = [4, 15, 16].includes(f.channel.type);
    const notSendable =
      badType ||
      (typeof f.channel.isSendable === "function" && !f.channel.isSendable()) ||
      (typeof f.channel.isTextBased === "function" && !f.channel.isTextBased()) ||
      (ctor && ctor !== "Object" && typeof f.channel.send !== "function") ||
      (!("id" in f.channel) && typeof f.channel.send !== "function");
    if (notSendable) {
      const name = f.channel.name ? ` "${f.channel.name}"` : "";
      throw new Error(`Channel${name}: messages can't be forwarded to it (connect a text, announcement, thread or DM channel)`);
    }
    return { forwarded: await f.message.forward(f.channel) };
  },
};
