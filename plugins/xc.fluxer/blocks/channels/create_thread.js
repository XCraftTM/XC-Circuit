const FROM = { message: "From a message", channel: "In a channel", forum: "A forum post" };
const ARCHIVE = { 60: "1 hour", 1440: "1 day", 4320: "3 days", 10080: "1 week" };

module.exports = {
  id: "fluxer.create_thread",
  kind: "action",
  info: {
    name: "Create Thread",
    description: "Starts a thread on a message or in a channel, or a post in a forum. Send Message › Send to channel then posts in it.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "channels",
    aliases: ["Start thread", "Forum post", "New thread"],
  },
  look: {
    icon: "branch",
  },
  requires: {
    permissions: ["SendMessages"],
  },
  fields: {
    from: { type: "select", pin: false, default: "message", choices: FROM, description: "Where the thread starts." },
    message: { type: "fluxer.message", pin: "only", required: true, show: { from: ["message"] }, description: "The message to start it on." },
    channel: { type: "fluxer.channel", pin: "only", required: true, show: { from: ["channel", "forum"] }, description: "The channel, or the forum." },
    name: { type: "text", default: "Discussion", description: "The thread's name." },
    text: { type: "textarea", default: "", show: { from: ["forum"] }, label: "First message", description: "What the forum post says." },
    tags: { type: "text", default: "", advanced: true, show: { from: ["forum"] }, label: "Tag ids", description: "Optional comma-separated tag ids to apply (up to 5)." },
    archive: { type: "select", pin: false, default: "1440", choices: ARCHIVE, label: "Hide after", advanced: true, description: "After how long without messages it is archived." },
  },
  outputs: {
    thread: { type: "fluxer.thread", description: "The new thread." },
  },
  async run({ fields: f, ctx }) {
    const name = (typeof f.name === "object" ? "" : String(f.name ?? "")).trim().slice(0, 100) || "Thread";
    const parsedArchive = typeof f.archive === "object" ? NaN : Number(f.archive);
    const autoArchiveDuration = [60, 1440, 4320, 10080].includes(parsedArchive) ? parsedArchive : 1440;
    if (f.from === "message") {
      if (!f.message || typeof f.message.startThread !== "function") throw new Error("Connect the message to start a thread on");
      return { thread: await f.message.startThread({ name, autoArchiveDuration }) };
    }
    const channel = await ctx.fluxer.channel(f.channel);
    if (!channel.threads) throw new Error("This channel can't have threads");
    if (f.from === "forum") {
      if (typeof channel.threads.createPost !== "function") throw new Error("Connect a forum or media channel to create a post");
      const text = (typeof f.text === "object" ? "" : String(f.text ?? "")).trim();
      if (!text) throw new Error("A forum post needs a first message");
      const rawTags = Array.isArray(f.tags) ? f.tags.map((s) => (typeof s === "object" ? "" : String(s ?? ""))) : (typeof f.tags === "object" ? "" : String(f.tags ?? "")).split(/[,\s]+/);
      const appliedTags = rawTags
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 5);
      const opts = { name, message: { content: text.slice(0, 2000) }, autoArchiveDuration };
      if (appliedTags.length) opts.appliedTags = appliedTags;
      return { thread: await channel.threads.createPost(opts) };
    }
    if (f.from === "channel") {
      if (typeof channel.threads.create !== "function") throw new Error("This channel can't have threads");
      return { thread: await channel.threads.create({ name, autoArchiveDuration }) };
    }
    throw new Error(`Unknown thread source "${f.from}"`);
  },
};
