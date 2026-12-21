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
  if (!targetId) throw new Error(`List Stored Keys needs a ${scope} (or its id)`);
  if (scope === "member") {
    const serverId = pickId(f.server ?? f.target?.guild ?? f.target?.guildId);
    if (!serverId) throw new Error("List Stored Keys for a member needs a server (or a member object)");
    return ctx.store.member(serverId, targetId);
  }
  return ctx.store[scope](targetId);
}

module.exports = {
  id: "core.list_stored_keys",
  kind: "value",
  info: {
    name: "List Stored Keys",
    description: "The names of every value saved for a user, server, channel or the whole bot.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "data",
    aliases: ["Keys"],
  },
  look: {
    icon: "database",
  },
  pure: false,
  fields: {
    scope: { type: "select", default: "user", pin: false, choices: SCOPES, description: "Whose values." },
    target: { type: "any", pin: true, description: "The user, server or channel (or its id).", show: { scope: ["server", "user", "member", "channel"] } },
    server: { type: "any", pin: "only", description: "The member's server.", show: { scope: ["member"] } },
    prefix: { type: "text", default: "", description: "Only names starting with this." },
  },
  outputs: {
    keys: { type: "list<text>", description: "The names." },
  },
  async run({ fields: f, ctx }) {
    const store = storeFor(f, ctx);
    const prefix = String(f.prefix ?? "");
    return { keys: (await store.keys()).filter((k) => k.startsWith(prefix)) };
  },
};
