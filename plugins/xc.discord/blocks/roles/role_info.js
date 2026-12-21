const toHex = (n) => (typeof n === "number" ? `#${(n & 0xffffff).toString(16).padStart(6, "0").toUpperCase()}` : "");

const MEMBER_SYNC = new WeakMap();
const MEMBER_SYNC_TTL = 60_000;

async function ensureGuildMembers(guild, ctx) {
  const mgr = guild?.members;
  if (!mgr?.cache) return;
  const total = Number(guild.memberCount || 0);
  if (total > 0 && mgr.cache.size >= total) return;
  const prev = MEMBER_SYNC.get(guild);
  if (prev && Date.now() - prev.at < MEMBER_SYNC_TTL) return;
  const hasIntent = Boolean(guild.client?.options?.intents?.has?.(2));
  try {
    if (hasIntent && typeof mgr.fetch === "function") {
      await mgr.fetch();
      MEMBER_SYNC.set(guild, { at: Date.now(), failed: false });
      return;
    }
    if (typeof mgr.list === "function") {
      let after;
      for (let page = 0; page < 10; page++) {
        const batch = await mgr.list(after ? { limit: 1000, after } : { limit: 1000 });
        if (!batch || batch.size < 1000) break;
        const ids = [...batch.keys()];
        after = ids[ids.length - 1];
        if (!after || (total > 0 && mgr.cache.size >= total)) break;
      }
      MEMBER_SYNC.set(guild, { at: Date.now(), failed: false });
      return;
    }
  } catch (e) {
    MEMBER_SYNC.set(guild, { at: Date.now(), failed: true });
    ctx?.log?.warn?.(
      `Role Info only sees ${mgr.cache.size} of ${total || "the"} server members (${e?.message || e}). Turn on Server Members Intent in the Discord developer portal (Bot › Privileged Gateway Intents) so the bot can load the full member list.`,
    );
  }
}

const INFO = {
  name: ["Name", "text", (r) => r.name],
  id: ["Id", "text", (r) => r.id],
  mention: ["Mention", "text", (r) => r.toString()],
  color: ["Color", "text", (r) => r.hexColor],
  secondaryColor: ["Second color (gradient)", "text", (r) => toHex(r.colors?.secondaryColor)],
  tertiaryColor: ["Third color (holographic)", "text", (r) => toHex(r.colors?.tertiaryColor)],
  colors: ["Role colors", "object", (r) => ({ primary: toHex(r.colors?.primaryColor ?? r.color), secondary: toHex(r.colors?.secondaryColor), tertiary: toHex(r.colors?.tertiaryColor) })],
  members: ["Member count (cached)", "number", (r) => r.members?.size ?? 0],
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
  memberList: [
    "Members",
    "list<discord.member>",
    async (r, ctx) => {
      await ensureGuildMembers(r.guild, ctx);
      return r.members ? [...r.members.values()] : [];
    },
  ],
  position: ["Position", "number", (r) => r.position ?? 0],
  hoist: ["Shown separately", "boolean", (r) => Boolean(r.hoist)],
  mentionable: ["Mentionable", "boolean", (r) => Boolean(r.mentionable)],
  managed: ["Managed by an app", "boolean", (r) => Boolean(r.managed)],
  permissions: ["Permissions", "list<text>", (r) => r.permissions?.toArray?.() ?? []],
  createdAt: ["Created at", "date", (r) => r.createdAt ?? null],
};
const CHOICES = Object.fromEntries(Object.entries(INFO).map(([k, [label]]) => [k, label]));

module.exports = {
  id: "discord.role_info",
  kind: "value",
  info: {
    name: "Role Info",
    description: "Reads one piece of information about a role (including gradient/holographic colors and exact member counts without the Server Members intent).",
    author: "XC Team",
    version: "1.2.0",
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
  async run({ fields, ctx }) {
    if (!fields.role || typeof fields.role !== "object" || !fields.role.id) throw new Error("Connect a role");
    const [, , read] = INFO[fields.info] || INFO.name;
    return { result: await read(fields.role, ctx) };
  },
};
