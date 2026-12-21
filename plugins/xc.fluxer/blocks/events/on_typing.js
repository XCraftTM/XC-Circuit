module.exports = {
  id: "fluxer.on_typing",
  kind: "event",
  info: {
    name: "Someone Is Typing",
    description: "Runs when someone starts typing in a channel the bot can see.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "messages",
    aliases: ["On typing", "Typing started"],
  },
  look: {
    icon: "keyboard",
  },
  fields: {
    ignoreBots: { type: "boolean", pin: false, default: true, label: "Ignore bots", description: "Skip bots, including this one." },
  },
  outputs: {
    member: { type: "fluxer.member?", description: "Who is typing, as a server member. Empty in direct messages." },
    server: { type: "fluxer.server?", description: "The server it happened in. Empty in direct messages." },
    userId: { type: "text", label: "User id", description: "Who is typing." },
    channelId: { type: "text", label: "Channel id", description: "Where." },
    serverId: { type: "text", label: "Server id", description: "The server. Empty in direct messages." },
  },
  listen(ctx, emit) {
    const client = ctx.fluxer.client;
    // The server itself, found in the bot's servers by its id.
    const send = emit;
    emit = (o) => send({ ...o, server: (o.serverId && client.guilds?.get?.(String(o.serverId))) || null });
    client.on("typingStart", (p) => {
      if (!p) return;
      const userId = String(p?.userId ?? p?.user_id ?? p?.user?.id ?? "");
      const payload = {
        userId,
        member: p?.member ?? null,
        channelId: String(p?.channelId ?? p?.channel_id ?? ""),
        serverId: String(p?.guildId ?? p?.guild_id ?? ""),
      };
      if (!ctx.fields.ignoreBots) {
        emit(payload);
        return;
      }
      if (userId && client.user?.id != null && userId === String(client.user.id)) return;
      const knownUser = p?.member?.user ?? p?.user ?? (userId ? (client.users?.get?.(userId) ?? client.users?.cache?.get?.(userId) ?? null) : null);
      if (knownUser) {
        if (knownUser.bot) return;
        emit(payload);
        return;
      }
      if (userId && typeof client.users?.resolve === "function") {
        (async () => {
          try {
            const resolved = await client.users.resolve(userId).catch(() => null);
            if (resolved?.bot) return;
            emit(payload);
          } catch {}
        })();
        return;
      }
      emit(payload);
    });
  },
};
