module.exports = {
  id: "discord.on_presence",
  kind: "event",
  info: {
    name: "Presence Changed",
    description: "Runs when someone's status or activity changes (online, playing a game …). Needs the Presence intent turned on in the developer portal.",
    author: "XC Team",
    version: "1.2.0",
  },
  search: {
    category: "members",
    aliases: ["Status changed", "Online"],
    tags: ["status", "online", "playing", "streaming"],
  },
  look: {
    icon: "user",
  },
  requires: {
    intents: ["Guilds", "GuildMembers", "GuildPresences"],
  },
  fields: {
    ignoreBots: { type: "boolean", pin: false, default: true, label: "Ignore bots", description: "Skip bots." },
  },
  outputs: {
    member: { type: "discord.member?", description: "Who changed." },
    server: { type: "discord.guild?", description: "The server the member is in." },
    before: { type: "text", description: "Their status before: online, idle, dnd or offline." },
    status: { type: "text", description: "Their status now." },
    activity: { type: "text", description: "What they're doing now, such as a game's name." },
    streaming: { type: "boolean", description: "Whether they are streaming." },
    devices: { type: "text", description: "Where they're online: desktop, mobile, web or vr (comma-separated if several)." },
  },
  listen(ctx, emit) {
    ctx.discord.client.on("presenceUpdate", (old, now) => {
      if (!now || (ctx.fields.ignoreBots && now.user?.bot)) return;
      const activities = Array.isArray(now.activities) ? now.activities : [];
      const main = activities.find((a) => a.type !== 4) ?? activities[0];
      const activity = main ? (main.type === 4 ? (main.state ?? main.name ?? "") : (main.name ?? main.state ?? "")) : "";
      const cs = now.clientStatus && typeof now.clientStatus === "object" ? now.clientStatus : {};
      const devices = ["desktop", "mobile", "web", "vr"].filter((k) => Boolean(cs[k])).join(", ");
      emit({ member: now.member ?? null, before: old?.status ?? "offline", status: now.status ?? "offline", activity, streaming: activities.some((a) => a.type === 1), devices, server: now.guild ?? null });
    });
  },
};
