const ACTIONS = {
  follow: "Follow into a channel",
  stats: "Follower stats",
};

module.exports = {
  id: "fluxer.announcements",
  kind: "action",
  info: {
    name: "Announcement Channel",
    description: "Follows an announcement channel into another channel, or checks how many channels and servers follow it.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "channels",
    aliases: ["Follow announcements", "Announcement followers", "Crosspost channel"],
    tags: ["announcement", "follow", "crosspost"],
  },
  look: {
    icon: "send",
  },
  requires: {
    permissions: {
      action: {
        follow: ["ManageWebhooks"],
      },
    },
  },
  fields: {
    action: { type: "select", pin: false, default: "follow", choices: ACTIONS, description: "What to do." },
    channel: { type: "fluxer.channel", pin: "only", required: true, description: "The announcement channel." },
    target: {
      type: "fluxer.channel",
      pin: "only",
      show: { action: ["follow"] },
      label: "Target channel",
      description: "The channel where published announcements should be copied (needs Manage Webhooks there).",
    },
  },
  outputs: {
    webhookId: { type: "text", label: "Webhook id", description: "For follow: the created follower webhook id." },
    channels: { type: "number", description: "For stats: how many channels follow this announcement channel." },
    servers: { type: "number", description: "For stats: how many servers follow this announcement channel." },
  },
  async run({ fields: f, ctx }) {
    const channel = await ctx.fluxer.channel(f.channel);
    if (f.action === "stats") {
      if (typeof channel.fetchFollowerStats !== "function") throw new Error("Connect an announcement channel");
      const stats = await channel.fetchFollowerStats();
      return {
        webhookId: "",
        channels: Number(stats?.channel_count ?? stats?.channelCount ?? 0) || 0,
        servers: Number(stats?.guild_count ?? stats?.guildCount ?? 0) || 0,
      };
    }
    if (f.action !== "follow") throw new Error(`Unknown announcement action "${f.action}"`);
    if (typeof channel.follow !== "function") throw new Error("Connect an announcement channel");
    if (f.target && typeof f.target === "object" && (f.target.username !== undefined || f.target.author !== undefined || typeof f.target.fetchRoles === "function")) {
      throw new Error("Connect a target channel, not a user, message or server");
    }
    const targetId = ctx.fluxer.id(f.target, "channel");
    if (!targetId) throw new Error("Connect the target channel");
    const followed = await channel.follow(targetId);
    return {
      webhookId: String(followed?.webhook_id ?? followed?.webhookId ?? ""),
      channels: 0,
      servers: 0,
    };
  },
};
