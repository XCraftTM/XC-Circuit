module.exports = {
  id: "discord.remove_reaction",
  kind: "action",
  info: {
    name: "Remove Reaction",
    description: "Removes reactions from a message: one person's, or all of one emoji, or every reaction.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "reactions",
    aliases: ["Unreact"],
    tags: ["unreact", "clear reactions"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: ["ManageMessages"],
  },
  fields: {
    message: { type: "discord.message", pin: "only", required: true, description: "The message." },
    emoji: { type: "text", default: "", description: "The emoji. Empty removes every reaction." },
    user: { type: "discord.user?", pin: "only", description: "Only this person's reaction (with an emoji). Empty = everyone's." },
  },
  async run({ fields: f, ctx }) {
    let message;
    if (ctx?.discord?.helpers?.ensureMessage) {
      message = await ctx.discord.helpers.ensureMessage(f.message, { force: true });
    } else {
      if (!f.message || typeof f.message !== "object") throw new Error("Connect a message");
      message = typeof f.message.fetch === "function" ? (f.message.partial ? await f.message.fetch() : await f.message.fetch(true).catch(() => f.message)) : f.message;
    }
    if (!message.reactions) throw new Error("Connect a message whose reactions can be changed");
    const raw = String(f.emoji ?? "").trim();
    if (!raw) {
      if (typeof message.reactions.removeAll !== "function") throw new Error("Can't remove reactions from this message");
      await message.reactions.removeAll();
      return;
    }
    const key = raw.replace(/^<a?:\w*:(\d+)>$/, "$1");
    const reaction = message.reactions.cache?.find((r) => r.emoji.name === key || r.emoji.id === key || r.emoji.toString() === raw);
    if (!reaction) return;
    if (f.user != null && f.user !== "") {
      const userId = ctx?.discord?.helpers?.parseId
        ? ctx.discord.helpers.parseId(f.user)
        : (() => {
            const r = typeof f.user === "object" ? (f.user.id ?? f.user.user?.id) : f.user;
            const s = r == null ? "" : String(r).trim().replace(/^<@!?|>$/g, "");
            return /^\d+$/.test(s) ? s : null;
          })();
      if (!userId) {
        throw new Error("The user connected to Remove Reaction isn't a valid user (leave User empty to remove everyone's reaction)");
      }
      await reaction.users.remove(userId);
    } else {
      await reaction.remove();
    }
  },
};
