const ACTIONS = { move: "Move to a channel", disconnect: "Disconnect", mute: "Server mute", unmute: "Unmute", deafen: "Server deafen", undeafen: "Undeafen" };

module.exports = {
  id: "discord.voice_action",
  kind: "action",
  info: {
    name: "Voice Member",
    description: "Moves a member to another voice channel, disconnects, mutes or deafens them. The bot needs Move, Mute or Deafen Members.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "voice",
    aliases: ["Move member", "Disconnect", "Voice mute"],
    tags: ["move", "disconnect", "kick from voice", "mute", "deafen", "vc"],
  },
  look: {
    icon: "bolt",
  },
  requires: {
    intents: ["Guilds", "GuildVoiceStates"],
    permissions: {
      action: {
        move: ["MoveMembers"],
        disconnect: ["MoveMembers"],
        mute: ["MuteMembers"],
        unmute: ["MuteMembers"],
        deafen: ["DeafenMembers"],
        undeafen: ["DeafenMembers"],
      },
    },
  },
  fields: {
    member: { type: "discord.member", pin: "only", required: true, description: "Who (must be in a voice channel)." },
    action: { type: "select", pin: false, default: "move", choices: ACTIONS, description: "What to do." },
    channel: { type: "discord.channel", pin: "only", required: true, show: { action: ["move"] }, description: "The voice channel to move them to." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  outputs: {
    member: { type: "discord.member", description: "The same member." },
  },
  async run({ fields: f, ctx }) {
    const m = f.member;
    if (!m || typeof m !== "object" || !m.voice) {
      throw new Error("Connect a server member (a plain User has no voice state — use Find Member first)");
    }
    const v = m.voice;
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    if (!v.channelId && f.action !== "unmute" && f.action !== "undeafen") {
      throw new Error(`${m.displayName || m.user?.username || "That member"} isn't in a voice channel`);
    }
    switch (f.action) {
      case "move": {
        const ch = f.channel;
        if (!ch || typeof ch !== "object" || (!ch.isVoiceBased?.() && ch.type !== 2 && ch.type !== 13)) {
          throw new Error("Connect a voice or stage channel to move the member to (use Disconnect to remove them from voice)");
        }
        await v.setChannel(ch, reason);
        break;
      }
      case "disconnect":
        await v.disconnect(reason);
        break;
      case "mute":
        await v.setMute(true, reason);
        break;
      case "unmute":
        await v.setMute(false, reason);
        break;
      case "deafen":
        await v.setDeaf(true, reason);
        break;
      case "undeafen":
        await v.setDeaf(false, reason);
        break;
      default:
        throw new Error(`Unknown voice action "${f.action}"`);
    }
    return { member: m };
  },
};
