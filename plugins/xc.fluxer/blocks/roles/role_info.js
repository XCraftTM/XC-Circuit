const INFO = {
  name: ["Name", "text", (r) => String(r.name ?? "")],
  id: ["Id", "text", (r) => String(r.id ?? "")],
  mention: ["Mention (<@&id>)", "text", (r) => (r.id != null ? `<@&${r.id}>` : "")],
  color: ["Color (#RRGGBB)", "text", (r) => `#${(Number(r.color || 0) & 0xffffff).toString(16).padStart(6, "0").toUpperCase()}`],
  position: ["Position", "number", (r) => r.position ?? 0],
  hoist: ["Shown separately", "boolean", (r) => Boolean(r.hoist)],
  mentionable: ["Mentionable", "boolean", (r) => Boolean(r.mentionable)],
  emoji: ["Emoji", "text", (r) => String(r.unicodeEmoji ?? "")],
  icon: ["Icon", "text", (r) => String((typeof r.iconURL === "function" ? r.iconURL() : r.icon) ?? "")],
};
const CHOICES = Object.fromEntries(Object.entries(INFO).map(([k, [label]]) => [k, label]));

module.exports = {
  id: "fluxer.role_info",
  kind: "value",
  info: {
    name: "Role Info",
    description: "One thing about a role: its name, color, position and more.",
    author: "XC Team",
    version: "1.2.0",
  },
  search: {
    category: "roles",
    aliases: ["Role name", "Role color"],
  },
  look: {
    icon: "tag",
  },
  fields: {
    role: { type: "fluxer.role", pin: "only", required: true, description: "The role." },
    info: { type: "select", pin: false, default: "name", choices: CHOICES, label: "What", description: "What to give." },
  },
  outputs: {
    value: { type: "text", description: "The answer." },
  },
  define({ values }) {
    const [label, type] = INFO[values.info] || INFO.name;
    return { outputs: { value: { type, label, description: `The role's ${label.toLowerCase()}.` } } };
  },
  run({ fields: f }) {
    const r = f.role;
    if (!r || typeof r !== "object" || r.username !== undefined || r.author !== undefined || typeof r.isTextBased === "function" || typeof r.fetchRoles === "function") {
      throw new Error("Connect the role");
    }
    const entry = INFO[f.info];
    return { value: entry ? entry[2](r) : null };
  },
};
