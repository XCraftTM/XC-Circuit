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
  if (!targetId) throw new Error(`Increase Stored Value needs a ${scope} (or its id)`);
  if (scope === "member") {
    const serverId = pickId(f.server ?? f.target?.guild ?? f.target?.guildId);
    if (!serverId) throw new Error("Increase Stored Value for a member needs a server (or a member object)");
    return ctx.store.member(serverId, targetId);
  }
  return ctx.store[scope](targetId);
}

module.exports = {
  id: "core.increase_stored",
  kind: "action",
  info: {
    name: "Increase Stored Value",
    description: "Adds to a stored number, starting from 0. Use a negative amount to subtract.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "data",
    aliases: ["Add XP", "Increment", "Counter"],
  },
  look: {
    icon: "plus-circle",
  },
  fields: {
    scope: { type: "select", default: "user", pin: false, choices: SCOPES, description: "Who the value belongs to." },
    target: {
      type: "any",
      pin: true,
      description: "The user, server or channel (or its id).",
      show: { scope: ["server", "user", "member", "channel"] },
    },
    server: { type: "any", pin: "only", show: { scope: ["member"] }, description: "The server (for member values)." },
    key: { type: "text", default: "xp", required: true, description: "The name of the stored number." },
    by: { type: "number", default: 1, description: "How much to add." },
  },
  outputs: {
    value: { type: "number", description: "The new value." },
  },
  async run({ fields, ctx }) {
    const key = fields.key == null ? "" : String(fields.key);
    if (!key) throw new Error("Increase Stored Value needs a key name");
    if (fields.by === null || fields.by === undefined || fields.by === "" || typeof fields.by === "boolean" || typeof fields.by === "object") {
      throw new Error("Increase Stored Value needs a number for By");
    }
    const by = Number(fields.by);
    if (!Number.isFinite(by)) throw new Error(`Increase Stored Value needs a finite number for By, not "${fields.by}"`);
    const store = storeFor(fields, ctx);
    return { value: await store.inc(key, by) };
  },
};
