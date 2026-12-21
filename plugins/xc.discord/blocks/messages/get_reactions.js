module.exports = {
  id: "discord.get_reactions",
  kind: "action",
  info: {
    name: "Get Reactions",
    description: "Who reacted to a message with an emoji, and how many. For giveaways and starboards.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "reactions",
    aliases: ["Who reacted"],
    tags: ["giveaway", "starboard", "votes", "count"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: ["ReadMessageHistory"],
  },
  fields: {
    message: { type: "discord.message", pin: "only", required: true, description: "The message." },
    emoji: { type: "text", required: true, default: "🎉", description: "The emoji." },
    bots: { type: "boolean", default: false, label: "Count bots", description: "Include bots (such as the bot's own reaction)." },
  },
  outputs: {
    users: { type: "list<discord.user>", description: "Everyone who reacted with it." },
    count: { type: "number", description: "How many." },
  },
  async run({ fields: f, ctx }) {
    const raw = String(f.emoji ?? "").trim();
    if (!raw) throw new Error("Give an emoji to look up reactions for");
    const key = raw.replace(/^<a?:\w*:(\d+)>$/, "$1");
    let message;
    if (ctx?.discord?.helpers?.ensureMessage) {
      message = await ctx.discord.helpers.ensureMessage(f.message, { force: true });
    } else {
      if (!f.message || typeof f.message !== "object") throw new Error("Connect a message");
      message = typeof f.message.fetch === "function" ? (f.message.partial ? await f.message.fetch() : await f.message.fetch(true).catch(() => f.message)) : f.message;
    }
    const reaction = message.reactions?.cache?.find((r) => r.emoji.name === key || r.emoji.id === key || r.emoji.toString() === raw);
    if (!reaction) return { users: [], count: 0 };
    const users = [];
    let after;
    for (;;) {
      const page = await reaction.users.fetch({ limit: 100, after });
      if (!page?.size) break;
      users.push(...page.values());
      if (page.size < 100) break;
      const last = typeof page.last === "function" ? page.last() : users[users.length - 1];
      after = last?.id;
      if (!after) break;
    }
    const counted = users.filter((u) => f.bots || !u.bot);
    return { users: counted, count: counted.length };
  },
};
