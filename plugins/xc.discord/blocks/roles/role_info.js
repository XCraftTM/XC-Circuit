const toHex = (n) => (typeof n === "number" ? `#${(n & 0xffffff).toString(16).padStart(6, "0").toUpperCase()}` : "");

const INFO = {
  name: ["Name", "text", (r) => r.name],
  id: ["Id", "text", (r) => r.id],
  mention: ["Mention", "text", (r) => r.toString()],
  color: ["Color", "text", (r) => r.hexColor],
  secondaryColor: ["Second color (gradient)", "text", (r) => toHex(r.colors?.secondaryColor)],
  tertiaryColor: ["Third color (holographic)", "text", (r) => toHex(r.colors?.tertiaryColor)],
  colors: ["Role colors", "object", (r) => ({ primary: toHex(r.colors?.primaryColor ?? r.color), secondary: toHex(r.colors?.secondaryColor), tertiary: toHex(r.colors?.tertiaryColor) })],
  members: ["Member count (cached)", "number", (r) => r.members.size],
  exactMembers: [
    "Member count (from Discord)",
    "number",
    async (r) => {
      if (typeof r.guild?.roles?.fetchMemberCounts === "function") {
        const counts = await r.guild.roles.fetchMemberCounts();
        return counts.get?.(r.id) ?? counts[r.id] ?? 0;
      }
      return r.members?.size ?? 0;
    },
  ],
  memberList: ["Members", "list<discord.member>", (r) => [...r.members.values()]],
  position: ["Position", "number", (r) => r.position],
  hoist: ["Shown separately", "boolean", (r) => r.hoist],
  mentionable: ["Mentionable", "boolean", (r) => r.mentionable],
  managed: ["Managed by an app", "boolean", (r) => r.managed],
  permissions: ["Permissions", "list<text>", (r) => r.permissions.toArray()],
  createdAt: ["Created at", "date", (r) => r.createdAt],
};
const CHOICES = Object.fromEntries(Object.entries(INFO).map(([k, [label]]) => [k, label]));

module.exports = {
  id: "discord.role_info",
  kind: "value",
  info: {
    name: "Role Info",
    description: "Reads one piece of information about a role (including gradient/holographic colors and exact member counts without the Server Members intent).",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "roles",
    aliases: ["Role details", "Role member count", "Role colors"],
  },
  look: {
    icon: "tag",
  },
  fields: {
    role: { type: "discord.role", pin: "only", required: true, description: "The role to read from." },
    info: { type: "select", pin: false, default: "name", choices: CHOICES, description: "What to read." },
  },
  outputs: {
    result: { type: "text", description: "The value you picked." },
  },
  define({ values }) {
    const [label, type] = INFO[values.info] || INFO.name;
    return { outputs: { result: { type, label, description: `The role's ${label.toLowerCase()}.` } } };
  },
  async run({ fields }) {
    const [, , read] = INFO[fields.info] || INFO.name;
    return { result: await read(fields.role) };
  },
};
