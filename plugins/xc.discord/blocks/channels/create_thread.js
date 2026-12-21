const FROM = { message: "From a message", channel: "In a channel" };
const ARCHIVE = { "60": "1 hour", "1440": "1 day", "4320": "3 days", "10080": "1 week" };

module.exports = {
  id: "discord.create_thread",
  kind: "action",
  info: {
    name: "Create Thread",
    description: "Starts a thread from a message, or a new one in a channel (private threads for tickets).",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "channels",
    aliases: ["New thread"],
    tags: ["ticket", "discussion", "reply chain"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: ["CreatePublicThreads", "CreatePrivateThreads"],
  },
  fields: {
    from: { type: "select", pin: false, default: "message", choices: FROM, description: "Where the thread starts." },
    message: { type: "discord.message", pin: "only", required: true, show: { from: ["message"] }, description: "The message to start it from." },
    channel: { type: "discord.channel", pin: "only", required: true, show: { from: ["channel"] }, description: "The channel to create it in." },
    name: { type: "text", required: true, default: "Discussion", description: "The thread's name." },
    private: { type: "boolean", default: false, show: { from: ["channel"] }, description: "Only people added (or mentioned) can see it." },
    autoArchive: { type: "select", pin: false, default: "1440", choices: ARCHIVE, label: "Hide after", description: "Archive it after this long without messages." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  outputs: {
    thread: { type: "discord.thread", description: "The new thread. Send Message › Send to channel posts in it." },
  },
  async run({ fields: f, ctx }) {
    const { ChannelType } = require("discord.js");
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const name = String(f.name ?? "").trim();
    if (!name) throw new Error("Give the thread a name");
    const rawArchive = Number(f.autoArchive);
    const autoArchiveDuration = [60, 1440, 4320, 10080].includes(rawArchive) ? rawArchive : 1440;
    const options = { name: [...name].slice(0, 100).join(""), autoArchiveDuration, reason };
    if (f.from === "message") {
      if (typeof f.message?.startThread !== "function") {
        throw new Error("Connect a message from a server text or announcement channel to start a thread from");
      }
      return { thread: await f.message.startThread(options) };
    }
    if (!f.channel || typeof f.channel !== "object") throw new Error("Connect a channel to create the thread in");
    if ([15, 16].includes(f.channel.type)) throw new Error("Use Create Forum Post for forum and media channels");
    if (typeof f.channel.threads?.create !== "function") throw new Error("Connect a server text or announcement channel");
    options.type = f.private ? ChannelType.PrivateThread : ChannelType.PublicThread;
    return { thread: await f.channel.threads.create(options) };
  },
};
