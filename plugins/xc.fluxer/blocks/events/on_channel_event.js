const WHEN = { create: "Created", update: "Changed", delete: "Deleted" };

module.exports = {
  id: "fluxer.on_channel_event",
  kind: "event",
  info: {
    name: "Channel Created, Changed or Deleted",
    description: "Runs when a channel is made, changed (name, topic, permissions …) or deleted in a server.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "channels",
    aliases: ["On channel", "Channel created", "Channel deleted", "Channel updated"],
  },
  look: {
    icon: "hash",
  },
  fields: {
    when: { type: "select", pin: false, default: "create", choices: WHEN, label: "When", description: "Which change." },
  },
  outputs: {
    channel: { type: "fluxer.channel", description: "The channel (as it is now, or was before deleting)." },
    before: { type: "fluxer.channel?", description: "For changes: the channel as it was." },
    server: { type: "fluxer.server?", description: "The server." },
    name: { type: "text", description: "Its name." },
  },
  listen(ctx, emit) {
    const client = ctx.fluxer.client;
    const out = (channel, before = null) => {
      if (!channel) return;
      const gid = channel?.guildId ?? channel?.guild_id ?? before?.guildId;
      emit({
        channel,
        before,
        name: String(channel?.name ?? ""),
        server: channel?.guild ?? before?.guild ?? (gid != null ? (client.guilds?.get?.(String(gid)) ?? null) : null),
      });
    };
    if (ctx.fields.when === "update") client.on("channelUpdate", (before, channel) => out(channel, before));
    else client.on(ctx.fields.when === "delete" ? "channelDelete" : "channelCreate", (channel) => out(channel));
  },
};
