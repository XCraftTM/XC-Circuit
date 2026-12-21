const INFO = {
  name: ["Name", "text", (s) => s.name],
  id: ["Id", "text", (s) => s.id],
  memberCount: ["Member count", "number", (s) => s.memberCount ?? s.approximateMemberCount ?? 0],
  owner: ["Owner", "discord.member", (s) => s.fetchOwner()],
  createdAt: ["Created at", "date", (s) => s.createdAt],
  icon: ["Icon URL", "text", (s) => s.iconURL({ size: 512 }) ?? ""],
  banner: ["Banner URL", "text", (s) => s.bannerURL({ size: 1024 }) ?? ""],
  description: ["Description", "text", (s) => s.description ?? ""],
  boostLevel: ["Boost level", "number", (s) => s.premiumTier],
  boosts: ["Boost count", "number", (s) => s.premiumSubscriptionCount ?? 0],
  channels: [
    "Channels",
    "list<discord.channel>",
    async (s) => (s.channels.cache.size ? [...s.channels.cache.values()] : [...(await s.channels.fetch()).values()].filter(Boolean)),
  ],
  channelCount: ["Channel count", "number", async (s) => (s.channels.cache.size || (await s.channels.fetch()).size)],
  roleCount: ["Role count", "number", async (s) => (s.roles.cache.size || (await s.roles.fetch()).size)],
  systemChannel: ["System channel", "discord.channel?", (s) => s.systemChannel],
  rulesChannel: ["Rules channel", "discord.channel?", (s) => s.rulesChannel],
  everyone: ["@everyone role", "discord.role", (s) => s.roles.everyone],
  bot: [
    "The bot as a member",
    "discord.member",
    async (s) => s.members?.me ?? (typeof s.members?.fetchMe === "function" ? await s.members.fetchMe().catch(() => null) : null),
  ],
};
const CHOICES = Object.fromEntries(Object.entries(INFO).map(([k, [label]]) => [k, label]));

module.exports = {
  id: "discord.server_info",
  kind: "action",
  info: {
    name: "Server Info",
    description: "Reads one piece of information about a server.",
    author: "XC Team",
    version: "2.0.1",
  },
  search: {
    category: "server",
    aliases: ["Guild info", "Member count"],
    tags: ["guild", "serverinfo", "members count"],
  },
  look: {
    icon: "layers",
  },
  fields: {
    server: { type: "discord.guild", pin: "only", required: true, description: "The server." },
    info: { type: "select", pin: false, default: "name", choices: CHOICES, description: "What to read." },
  },
  outputs: {
    result: { type: "text", description: "The value you picked." },
  },
  define({ values }) {
    const [label, type] = INFO[values.info] || INFO.name;
    return { outputs: { result: { type, label, description: `The server's ${label.toLowerCase()}.` } } };
  },
  async run({ fields }) {
    if (!fields.server || typeof fields.server !== "object") throw new Error("Connect a server.");
    const [, , read] = INFO[fields.info] || INFO.name;
    return { result: await read(fields.server) };
  },
};
