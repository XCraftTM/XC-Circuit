const ACTIONS = { create: "Create a word filter", list: "List rules", delete: "Delete a rule" };

module.exports = {
  id: "discord.automod_rule",
  kind: "action",
  info: {
    name: "AutoMod Rule",
    description: "Sets up Discord's built-in AutoMod: block messages with certain words, alert a channel, or time people out. The bot needs Manage Server.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "moderation",
    aliases: ["Word filter", "Spam filter"],
    tags: ["filter", "bad words", "blocklist", "moderation"],
  },
  look: {
    icon: "shield",
  },
  requires: {
    permissions: ["ManageGuild"],
  },
  fields: {
    action: { type: "select", pin: false, default: "create", choices: ACTIONS, description: "What to do." },
    server: { type: "discord.guild", pin: "only", required: true, description: "The server." },
    name: { type: "text", default: "Word filter", show: { action: ["create", "delete"] }, description: "The rule's name." },
    words: { type: "textarea", default: "", show: { action: ["create"] }, description: "Words to catch, one per line. *word* matches inside other words." },
    patterns: { type: "textarea", default: "", advanced: true, show: { action: ["create"] }, description: "Regular expressions, one per line." },
    allow: { type: "textarea", default: "", advanced: true, show: { action: ["create"] }, label: "Allowed", description: "Words that never count, one per line." },
    block: { type: "boolean", default: true, show: { action: ["create"] }, label: "Block the message", description: "Stop the message from being sent." },
    message: { type: "text", default: "", show: { action: ["create"] }, label: "Block message", description: "What the person is told. Empty = Discord's default." },
    alert: { type: "discord.channel?", pin: "only", show: { action: ["create"] }, label: "Alert channel", description: "Post an alert here." },
    timeout: { type: "number", default: 0, min: 0, max: 40320, show: { action: ["create"] }, label: "Time out (minutes)", description: "Also time them out. 0 = no." },
  },
  outputs: {
    rule: { type: "object", description: "The created rule." },
    rules: { type: "list<object>", description: "For List: every rule (name, id, enabled)." },
  },
  async run({ fields: f }) {
    const d = require("discord.js");
    const m = f.server?.autoModerationRules;
    if (!m) throw new Error("Connect a server");
    const lines = (t) => String(t || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (f.action === "list") {
      const all = [...(await m.fetch()).values()];
      return { rules: all.map((r) => ({ name: r.name, id: r.id, enabled: r.enabled })), rule: null };
    }
    if (f.action === "delete") {
      const key = String(f.name ?? "").trim();
      if (!key) throw new Error("Give the name or id of the AutoMod rule to delete");
      const all = await m.fetch();
      const lower = key.toLowerCase();
      const r = all.find((x) => x.id === key || x.name === key) ?? all.find((x) => x.name?.toLowerCase() === lower);
      if (!r) throw new Error(`No AutoMod rule named "${key}"`);
      await r.delete();
      return { rule: null, rules: [] };
    }
    if (f.action !== "create") throw new Error(`Unknown AutoMod action "${f.action}"`);
    const words = lines(f.words);
    const patterns = lines(f.patterns);
    if (!words.length && !patterns.length) throw new Error("Add at least one word or regular expression pattern to catch");
    const actions = [];
    if (f.block) actions.push({ type: d.AutoModerationActionType.BlockMessage, metadata: String(f.message ?? "").trim() ? { customMessage: [...String(f.message).trim()].slice(0, 150).join("") } : {} });
    if (f.alert) actions.push({ type: d.AutoModerationActionType.SendAlertMessage, metadata: { channel: f.alert } });
    const rawMins = f.timeout === "" || f.timeout == null || typeof f.timeout === "boolean" ? 0 : Number(f.timeout);
    if (Number.isFinite(rawMins) && rawMins > 0) {
      actions.push({ type: d.AutoModerationActionType.Timeout, metadata: { durationSeconds: Math.min(2419200, Math.max(1, Math.round(rawMins * 60))) } });
    }
    if (!actions.length) throw new Error("Choose at least one: block, alert or time out");
    const name = [...(String(f.name ?? "").trim() || "Word filter")].slice(0, 100).join("");
    const rule = await m.create({
      name,
      eventType: d.AutoModerationRuleEventType.MessageSend,
      triggerType: d.AutoModerationRuleTriggerType.Keyword,
      triggerMetadata: { keywordFilter: words, regexPatterns: patterns, allowList: lines(f.allow) },
      actions,
      enabled: true,
    });
    return { rule, rules: [] };
  },
};
