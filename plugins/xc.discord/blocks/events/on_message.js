const CHANNEL_TYPES = {
  text: "Text",
  dm: "Direct message",
  voice: "Voice",
  announcement: "Announcement",
  thread: "Threads",
  stage: "Stage",
  forum: "Forum",
  media: "Media",
};
const TYPE_NUMBERS = {
  text: [0],
  dm: [1, 3],
  voice: [2],
  announcement: [5],
  thread: [10, 11, 12],
  stage: [13],
  forum: [15],
  media: [16],
};
const THREAD_TYPES = new Set([10, 11, 12]);

module.exports = {
  id: "discord.on_message",
  kind: "event",
  info: {
    name: "Message Sent",
    description: "Runs when a message is sent in a channel the bot can see.",
    author: "XC Team",
    version: "1.2.0",
  },
  search: {
    category: "messages",
    aliases: ["New message", "Message received", "On message"],
  },
  look: {
    icon: "message",
  },
  requires: {
    intents: ["Guilds", "GuildMessages", "DirectMessages", "MessageContent"],
  },
  fields: {
    contains: { type: "text", pin: false, default: "", description: "Only messages containing this text. Empty = every message." },
    ignoreBots: { type: "boolean", pin: false, default: true, label: "Ignore bots", description: "Skip messages sent by bots, including this one." },
    channelTypes: { type: "multiselect", pin: false, default: [], choices: CHANNEL_TYPES, advanced: true, label: "Channel types", description: "Only messages sent in these channel kinds. Empty = every kind." },
    channelIds: {
      type: "text",
      pin: false,
      template: false,
      default: "",
      advanced: true,
      label: "Channel ids",
      placeholder: "123456789012345678, ...",
      description: "Only messages sent in these channels. Separate multiple ids with commas, spaces or new lines (<#id> mentions work too). Empty = every channel.",
    },
  },
  outputs: {
    message: { type: "discord.message", description: "The message." },
    author: { type: "discord.user", description: "Who sent it." },
    member: { type: "discord.member?", description: "Who sent it, as a server member. Empty in DMs." },
    channel: { type: "discord.channel", description: "Where it was sent." },
    server: { type: "discord.guild?", description: "The server it was sent in. Empty in DMs." },
    content: { type: "text", description: "The message text." },
  },
  listen(ctx, emit) {
    const pickedTypes = Array.isArray(ctx.fields.channelTypes)
      ? ctx.fields.channelTypes.filter(Boolean)
      : typeof ctx.fields.channelTypes === "string" && ctx.fields.channelTypes.trim()
        ? ctx.fields.channelTypes.split(",").map((s) => s.trim()).filter(Boolean)
        : [];
    const allowed = new Set(pickedTypes.flatMap((k) => TYPE_NUMBERS[k] || []));
    const wantsForum = pickedTypes.includes("forum");
    const wantsMedia = pickedTypes.includes("media");
    const ids = new Set(
      String(ctx.fields.channelIds || "")
        .split(/[\s,]+/)
        .map((s) => s.trim().replace(/^<#(\d+)>$/, "$1"))
        .filter(Boolean),
    );
    ctx.discord.client.on("messageCreate", (message) => {
      if (ctx.fields.ignoreBots && message.author?.bot) return;
      if (ctx.fields.contains && !String(message.content ?? "").includes(ctx.fields.contains)) return;
      if (pickedTypes.length) {
        const chType = message.channel?.type;
        const parentType = message.channel?.parent?.type;
        const directMatch = allowed.has(chType);
        const forumPostMatch = THREAD_TYPES.has(chType) && ((wantsForum && parentType === 15) || (wantsMedia && parentType === 16));
        if (!directMatch && !forumPostMatch) return;
      }
      if (ids.size && !ids.has(String(message.channelId ?? message.channel?.id ?? ""))) return;
      emit({ message, content: message.content ?? "", author: message.author, member: message.member ?? null, channel: message.channel, server: message.guild ?? null });
    });
  },
};
