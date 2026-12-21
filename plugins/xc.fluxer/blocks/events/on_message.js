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

module.exports = {
  id: "fluxer.on_message",
  kind: "event",
  info: {
    name: "Message Sent",
    description: "Runs when a message is sent in a channel the bot can see.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "messages",
    aliases: ["New message", "Message received", "On message"],
  },
  look: {
    icon: "message",
  },
  fields: {
    contains: { type: "text", pin: false, default: "", template: false, description: "Only messages containing this text. Empty = every message." },
    ignoreBots: { type: "boolean", pin: false, default: true, label: "Ignore bots", description: "Skip messages sent by bots, including this one." },
    channelTypes: {
      type: "multiselect",
      pin: false,
      default: [],
      choices: CHANNEL_TYPES,
      advanced: true,
      label: "Channel types",
      description: "Only messages sent in these channel kinds. Empty = every kind.",
    },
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
    message: { type: "fluxer.message", description: "The message." },
    author: { type: "fluxer.user", description: "Who sent it." },
    member: { type: "fluxer.member?", description: "Who sent it, as a server member. Empty in direct messages." },
    channel: { type: "fluxer.channel", description: "Where it was sent." },
    server: { type: "fluxer.server?", description: "The server it was sent in. Empty in direct messages." },
    content: { type: "text", description: "The message text." },
  },
  listen(ctx, emit) {
    const client = ctx.fluxer.client;
    const contains = String(ctx.fields.contains ?? "").toLowerCase();
    const selectedTypes = Array.isArray(ctx.fields.channelTypes) ? ctx.fields.channelTypes : [];
    const allowedTypes = new Set(selectedTypes.flatMap((k) => TYPE_NUMBERS[k] || []));
    const allowedIds = new Set(
      String(ctx.fields.channelIds ?? "")
        .split(/[\s,]+/)
        .map((s) => s.trim().replace(/^<#([^>]+)>$/, "$1"))
        .filter(Boolean),
    );

    const matchesChannelType = (channel, server) => {
      if (!allowedTypes.size) return true;
      if (!channel || channel.type == null) return false;
      const t = Number(channel.type);
      if (allowedTypes.has(t)) return true;
      if ([10, 11, 12].includes(t) && (allowedTypes.has(15) || allowedTypes.has(16))) {
        const pid = channel.parentId != null ? String(channel.parentId) : "";
        const parent =
          channel.parent ??
          (pid ? (client.channels?.get?.(pid) ?? client.channels?.cache?.get?.(pid) ?? server?.channels?.get?.(pid) ?? null) : null);
        if (parent?.type != null && allowedTypes.has(Number(parent.type))) return true;
      }
      return false;
    };

    client.on("messageCreate", (message) => {
      if (!message) return;
      if (ctx.fields.ignoreBots && message.author?.bot) return;
      const content = String(message.content ?? "");
      if (contains && !content.toLowerCase().includes(contains)) return;
      const msgChannelId = String(message.channelId ?? message.channel?.id ?? "");
      if (allowedIds.size && msgChannelId && !allowedIds.has(msgChannelId)) return;

      const needChannel = !message.channel && message.channelId;
      const needGuild = Boolean(message.guildId) && !message.guild;
      if (!needChannel && !needGuild) {
        const channel = message.channel ?? null;
        const server = message.guild ?? null;
        const cid = String(message.channelId ?? channel?.id ?? "");
        if (allowedIds.size && !allowedIds.has(cid)) return;
        if (!matchesChannelType(channel, server)) return;
        emit({ message, content, author: message.author ?? null, member: message.member ?? null, channel, server });
        return;
      }
      (async () => {
        try {
          let channel = message.channel ?? null;
          if (!channel && message.channelId) {
            if (typeof message.resolveChannel === "function") channel = await message.resolveChannel().catch(() => null);
            if (!channel && typeof client.channels?.resolve === "function") channel = await client.channels.resolve(String(message.channelId)).catch(() => null);
          }
          let server = message.guild ?? null;
          if (!server && message.guildId) {
            const gid = String(message.guildId);
            server = client.guilds?.get?.(gid) ?? null;
            if (!server && typeof message.resolveGuild === "function") server = await message.resolveGuild().catch(() => null);
            if (!server && typeof client.guilds?.resolve === "function") server = await client.guilds.resolve(gid).catch(() => null);
          }
          const cid = String(message.channelId ?? channel?.id ?? "");
          if (allowedIds.size && !allowedIds.has(cid)) return;
          if (!matchesChannelType(channel, server)) return;
          emit({ message, content, author: message.author ?? null, member: message.member ?? null, channel, server });
        } catch {}
      })();
    });
  },
};
