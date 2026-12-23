module.exports = {
  id: "discord.voice_status",
  kind: "action",
  info: {
    name: "Set Voice Channel Status",
    description: "Sets or clears the status text shown under a voice channel's name. The bot needs Set Voice Channel Status.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "voice",
    aliases: ["Voice status", "VC status"],
    tags: ["voice", "vc", "status", "channel status"],
  },
  look: {
    icon: "bolt",
  },
  requires: {
    permissions: ["SetVoiceChannelStatus"],
  },
  fields: {
    channel: { type: "discord.channel", pin: "only", required: true, description: "The voice channel." },
    status: { type: "text", default: "", description: "The status text (up to 500 characters). Empty clears it." },
  },
  outputs: {
    channel: { type: "discord.channel", description: "The same voice channel." },
  },
  async run({ fields: f, ctx }) {
    const channel = f.channel;
    if (!channel || typeof channel !== "object" || !channel.id) throw new Error("Connect a voice channel");
    if (channel.type !== undefined && channel.type !== 2) {
      throw new Error("Connect a voice channel (only voice channels support a voice channel status)");
    }
    const status = [...String(f.status ?? "").trim()].slice(0, 500).join("");
    if (typeof channel.setStatus === "function") {
      await channel.setStatus(status || null);
    } else {
      const rest = channel.client?.rest ?? ctx.discord?.client?.rest;
      if (!rest) throw new Error("Couldn't reach Discord to set the voice channel status");
      await rest.put(`/channels/${channel.id}/voice-status`, { body: { status: status || null } });
    }
    return { channel };
  },
};
