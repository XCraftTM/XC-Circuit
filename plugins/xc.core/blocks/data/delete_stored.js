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
  if (!targetId) throw new Error(`Delete Stored Value needs a ${scope} (or its id)`);
  if (scope === "member") {
    const serverId = pickId(f.server ?? f.target?.guild ?? f.target?.guildId);
    if (!serverId) throw new Error("Delete Stored Value for a member needs a server (or a member object)");
    return ctx.store.member(serverId, targetId);
  }
  return ctx.store[scope](targetId);
}

module.exports = {
  id: "core.delete_stored",
  kind: "action",
  info: {
    name: "Delete Stored Value",
    description: "Removes a saved value, as if it had never been set.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "data",
    aliases: ["Remove data"],
    tags: ["remove", "reset", "clear"],
  },
  look: {
    icon: "database",
  },
  fields: {
    scope: { type: "select", default: "user", pin: false, choices: SCOPES, description: "Who the value belongs to." },
    target: { type: "any", pin: true, description: "The user, server or channel (or its id).", show: { scope: ["server", "user", "member", "channel"] } },
    server: { type: "any", pin: "only", description: "The member's server.", show: { scope: ["member"] } },
    key: { type: "text", default: "xp", required: true, description: "The name of the stored value." },
  },
  outputs: {
    existed: { type: "boolean", description: "Whether there was a value to delete." },
  },
  async run({ fields: f, ctx }) {
    const key = f.key == null ? "" : String(f.key);
    if (!key) throw new Error("Delete Stored Value needs a key name");
    const store = storeFor(f, ctx);
    const existed = await store.has(key);
    await store.delete(key);
    return { existed };
  },
};
