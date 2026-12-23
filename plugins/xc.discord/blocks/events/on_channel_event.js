const KINDS = { created: "Created", deleted: "Deleted", updated: "Changed", voiceStatus: "Voice status changed" };

module.exports = {
  id: "discord.on_channel_event",
  kind: "event",
  info: {
    name: "Channel Created / Deleted",
    description: "Runs when a channel is created, deleted, changed, or a voice channel's status updates. For server logs.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "channels",
    aliases: ["Channel created", "Channel deleted", "Voice status changed"],
    tags: ["log", "channel update", "voice status", "server log"],
  },
  look: {
    icon: "hash",
  },
  requires: {
    intents: ["Guilds"],
  },
  fields: {
    kind: { type: "select", pin: false, default: "created", label: "When", choices: KINDS, description: "Which event runs it." },
  },
  outputs: {
    channel: { type: "discord.channel", description: "The channel (as it is now, or was before deleting)." },
    server: { type: "discord.guild?", description: "The server." },
    beforeName: { type: "text", label: "Name before", description: "Its name before a change." },
    voiceStatus: { type: "text", label: "Voice status", description: "The voice channel's current status (for Voice status changed)." },
    beforeVoiceStatus: { type: "text", label: "Voice status before", description: "The voice channel's previous status (for Voice status changed)." },
  },
  listen(ctx, emit) {
    const c = ctx.discord.client;
    const kind = ctx.fields.kind;
    if (kind === "voiceStatus") {
      c.on("voiceChannelStatusUpdate", (old, now) =>
        emit({
          channel: now,
          beforeName: old?.name ?? "",
          voiceStatus: now?.status ?? "",
          beforeVoiceStatus: old?.status ?? "",
          server: now?.guild ?? null,
        }),
      );
    } else if (kind === "updated") {
      c.on("channelUpdate", (old, now) =>
        emit({ channel: now, beforeName: old.name ?? "", voiceStatus: now?.status ?? "", beforeVoiceStatus: old?.status ?? "", server: now.guild ?? null }),
      );
    } else {
      c.on(kind === "deleted" ? "channelDelete" : "channelCreate", (ch) =>
        emit({ channel: ch, beforeName: ch.name ?? "", voiceStatus: ch?.status ?? "", beforeVoiceStatus: "", server: ch.guild ?? null }),
      );
    }
  },
};
