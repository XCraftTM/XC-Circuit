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
  if (!targetId) throw new Error(`Get Stored Value needs a ${scope} (or its id)`);
  if (scope === "member") {
    const serverId = pickId(f.server ?? f.target?.guild ?? f.target?.guildId);
    if (!serverId) throw new Error("Get Stored Value for a member needs a server (or a member object)");
    return ctx.store.member(serverId, targetId);
  }
  return ctx.store[scope](targetId);
}

module.exports = {
  id: "core.get_stored",
  kind: "value",
  info: {
    name: "Get Stored Value",
    description: "Reads a value saved with Set Stored Value. Survives bot restarts.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "data",
    aliases: ["Load", "Database get"],
  },
  look: {
    icon: "database",
  },
  pure: false,
  fields: {
    scope: { type: "select", default: "user", pin: false, choices: SCOPES, description: "Who the value belongs to." },
    target: {
      type: "any",
      pin: true,
      description: "The user, server or channel (or its id) the value belongs to.",
      show: { scope: ["server", "user", "member", "channel"] },
    },
    server: { type: "any", pin: "only", show: { scope: ["member"] }, description: "The server (for member values)." },
    key: { type: "text", default: "xp", required: true, description: "The name of the stored value." },
    fallback: { type: "any", default: 0, advanced: true, label: "If missing", description: "Returned when nothing is stored yet." },
  },
  outputs: {
    value: { type: "any", description: "The stored value, or the fallback." },
  },
  async run({ fields, ctx }) {
    const key = fields.key == null ? "" : String(fields.key);
    if (!key) throw new Error("Get Stored Value needs a key name");
    const store = storeFor(fields, ctx);
    return { value: await store.get(key, fields.fallback) };
  },
};
