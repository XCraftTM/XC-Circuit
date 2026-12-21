const SCOPES = { global: "Whole bot", server: "Server", user: "User", member: "Member (server + user)", channel: "Channel" };

function pickId(v) {
  if (v == null) return "";
  if (typeof v === "object") return v.id == null ? "" : String(v.id).trim();
  return String(v).trim();
}

function storeFor(f, ctx) {
  const scope = f.scope || "user";
  if (scope === "global") return ctx.store.global();
  if (!Object.prototype.hasOwnProperty.call(SCOPES, scope) || typeof ctx.store[scope] !== "function") {
    throw new Error(`Unknown stored-data scope "${scope}"`);
  }
  const targetId = pickId(f.target);
  if (!targetId) throw new Error(`Set Stored Value needs a ${scope} (or its id)`);
  if (scope === "member") {
    const serverId = pickId(f.server ?? f.target?.guild ?? f.target?.guildId);
    if (!serverId) throw new Error("Set Stored Value for a member needs a server (or a member object)");
    return ctx.store.member(serverId, targetId);
  }
  return ctx.store[scope](targetId);
}

module.exports = {
  id: "core.set_stored",
  kind: "action",
  info: {
    name: "Set Stored Value",
    description: "Saves a value so it survives bot restarts.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "data",
    aliases: ["Save", "Database set"],
  },
  look: {
    icon: "database",
  },
  fields: {
    scope: { type: "select", default: "user", pin: false, choices: SCOPES, description: "Who the value belongs to." },
    target: {
      type: "any",
      pin: true,
      description: "The user, server or channel (or its id) the value belongs to.",
      show: { scope: ["server", "user", "member", "channel"] },
    },
    server: { type: "any", pin: "only", show: { scope: ["member"] }, description: "The server (for member values)." },
    key: { type: "text", default: "xp", required: true, description: "The name to save it under." },
    value: { type: "any", pin: true, description: "The value to save." },
  },
  async run({ fields, ctx }) {
    const key = fields.key == null ? "" : String(fields.key);
    if (!key) throw new Error("Set Stored Value needs a key name");
    const store = storeFor(fields, ctx);
    await store.set(key, fields.value);
  },
};
