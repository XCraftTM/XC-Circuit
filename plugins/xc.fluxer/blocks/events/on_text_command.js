module.exports = {
  id: "fluxer.on_text_command",
  kind: "event",
  info: {
    name: "Text Command",
    description: "Runs when someone sends a command such as !ping or !ban @someone spam. The prefix is set in Bot › Settings.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "commands",
    aliases: ["Command", "Prefix command", "On command"],
  },
  look: {
    icon: "slash",
  },
  fields: {
    command: {
      type: "text",
      pin: false,
      default: "ping",
      template: false,
      description: "The command without the prefix. Several names for the same command: separate them with commas (ban, b).",
    },
    ignoreBots: { type: "boolean", pin: false, default: true, label: "Ignore bots", description: "Skip commands sent by bots, including this one." },
  },
  outputs: {
    message: { type: "fluxer.message", description: "The message with the command." },
    author: { type: "fluxer.user", description: "Who used the command." },
    member: { type: "fluxer.member?", description: "Who used it, as a server member. Empty in direct messages." },
    channel: { type: "fluxer.channel", description: "Where it was used." },
    server: { type: "fluxer.server?", description: "The server it was used in. Empty in direct messages." },
    args: { type: "list<text>", label: "Arguments", description: "The words after the command: !ban @a spam gives [@a, spam]." },
    rest: { type: "text", label: "Text after", description: "Everything after the command, as one text." },
    first: { type: "text", label: "First argument", description: "The first word after the command, such as the @someone in !kick @someone being rude." },
    more: { type: "text", label: "Text after the first", description: "Everything after the first argument, such as the reason in !kick @someone being rude." },
  },
  listen(ctx, emit) {
    const client = ctx.fluxer.client;
    const rawNames = String(ctx.fields.command || "")
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
    const stripPrefix = (raw, prefix) => {
      if (prefix && raw.startsWith(prefix)) return raw.slice(prefix.length).trim().toLowerCase();
      return raw.replace(/^[!./?$-]/, "").trim().toLowerCase();
    };
    client.on("messageCreate", (message) => {
      if (!message) return;
      if (ctx.fields.ignoreBots && message.author?.bot) return;
      const prefix = ctx.fluxer.prefix();
      const names = rawNames.map((n) => stripPrefix(n, prefix)).filter(Boolean);
      const used = ctx.fluxer.parseCommand(message.content, prefix);
      if (!used || !names.includes(used.command)) return;
      const first = used.args[0] ?? "";
      const more = used.rest.slice(first.length).trim();
      const needChannel = !message.channel && message.channelId;
      const needGuild = Boolean(message.guildId) && !message.guild;
      if (!needChannel && !needGuild) {
        emit({ message, args: used.args, rest: used.rest, first, more, author: message.author ?? null, member: message.member ?? null, channel: message.channel ?? null, server: message.guild ?? null });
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
          emit({ message, args: used.args, rest: used.rest, first, more, author: message.author ?? null, member: message.member ?? null, channel, server });
        } catch {}
      })();
    });
  },
};
