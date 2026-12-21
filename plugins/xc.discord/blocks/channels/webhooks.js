const ACTIONS = { create: "Create a webhook", list: "List webhooks", edit: "Change a webhook", delete: "Delete a webhook" };
const WHERE = { channel: "In one channel", server: "In the whole server" };

/** A webhook from a connected object or a webhook URL. */
async function findWebhook(client, f) {
  const need = f.action === "delete" ? "delete" : "edit";
  if (f.webhook && typeof f.webhook === "object" && typeof f.webhook[need] === "function") return f.webhook;
  const rawUrl = (f.webhook && typeof f.webhook === "object" ? f.webhook.url : "") || f.url || (typeof f.webhook === "string" ? f.webhook : "");
  const m = /webhooks\/(\d+)\/([\w-]+)/.exec(String(rawUrl || ""));
  if (!m) throw new Error("Connect a webhook or give its URL");
  if (typeof client?.fetchWebhook !== "function") throw new Error("Couldn't reach Discord to fetch that webhook");
  const fetched = await client.fetchWebhook(m[1], m[2]);
  if (!fetched) throw new Error("That webhook wasn't found");
  return fetched;
}

const info = (w) => ({ id: w.id, name: w.name, url: w.url ?? "", channelId: w.channelId ?? "", avatar: w.avatarURL?.() ?? "", creator: w.owner?.username ?? "" });

module.exports = {
  id: "discord.webhooks",
  kind: "action",
  info: {
    name: "Webhooks",
    description: "Creates, lists, changes (name, picture, channel) or deletes webhooks. Send via Webhook posts with them. The bot needs Manage Webhooks.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "channels",
    aliases: ["Create webhook", "Delete webhook", "Manage webhooks"],
    tags: ["webhook", "integration", "url"],
  },
  look: {
    icon: "plug",
  },
  requires: {
    permissions: ["ManageWebhooks"],
  },
  fields: {
    action: { type: "select", pin: false, default: "create", choices: ACTIONS, description: "What to do." },
    where: { type: "select", pin: false, default: "channel", choices: WHERE, show: { action: ["list"] }, description: "Which webhooks to list." },
    channel: { type: "discord.channel?", pin: "only", show: { action: ["create", "list", "edit"] }, description: "The channel (for edit: where to move it, optional)." },
    server: { type: "discord.guild?", pin: "only", show: { action: ["list"], where: ["server"] }, description: "The server, for listing all its webhooks." },
    webhook: { type: "object", pin: "only", show: { action: ["edit", "delete"] }, description: "A webhook from this block or a list. Or give its URL below." },
    url: { type: "text", template: false, default: "", show: { action: ["edit", "delete"] }, label: "Webhook URL", description: "Instead of connecting one." },
    name: { type: "text", default: "", show: { action: ["create", "edit"] }, description: "Its name. Empty when changing = keep." },
    avatar: { type: "text", default: "", show: { action: ["create", "edit"] }, label: "Avatar URL", description: "Its picture. Empty when changing = keep." },
  },
  outputs: {
    webhook: { type: "discord.webhook", description: "The created or changed webhook." },
    url: { type: "text", description: "Its URL (keep it secret: anyone with it can post)." },
    list: { type: "list<object>", description: "For lists: each id, name, url, channelId, avatar and creator." },
    webhooks: { type: "list<discord.webhook>", description: "For lists: the webhook objects." },
  },
  async run({ fields: f, ctx }) {
    const client = ctx?.discord?.client;
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const none = { webhook: null, url: "", list: [], webhooks: [] };
    if (f.action === "create") {
      if (typeof f.channel?.createWebhook !== "function") {
        throw new Error("Connect a server text, announcement, voice or forum channel (DMs, categories and threads can't have webhooks)");
      }
      const name = String(f.name ?? "").trim() || "Webhook";
      const avatar = String(f.avatar ?? "").trim() || undefined;
      const w = await f.channel.createWebhook({ name: [...name].slice(0, 80).join(""), avatar, ...(reason ? { reason } : {}) });
      return { ...none, webhook: w, url: w.url ?? "" };
    }
    if (f.action === "list") {
      const source = f.where === "server" ? f.server : f.channel;
      if (typeof source?.fetchWebhooks !== "function") {
        throw new Error(f.where === "server" ? "Connect a server" : "Connect a server text, announcement, voice or forum channel");
      }
      const all = [...(await source.fetchWebhooks()).values()];
      return { ...none, list: all.map(info), webhooks: all };
    }
    if (f.action !== "edit" && f.action !== "delete") throw new Error(`Unknown webhook action "${f.action}"`);
    const w = await findWebhook(client, f);
    if (f.action === "delete") {
      await (reason ? w.delete(reason) : w.delete());
      return none;
    }
    const edit = {};
    const name = String(f.name ?? "").trim();
    if (name) edit.name = [...name].slice(0, 80).join("");
    const avatar = String(f.avatar ?? "").trim();
    if (avatar) edit.avatar = avatar;
    if (f.channel) edit.channel = f.channel;
    if (reason) edit.reason = reason;
    const changed = await w.edit(edit);
    return { ...none, webhook: changed, url: changed.url ?? "" };
  },
};
