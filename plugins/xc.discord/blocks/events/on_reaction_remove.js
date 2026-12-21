const emojiText = (e) => (e?.id ? `<${e.animated ? "a" : ""}:${e.name ?? "emoji"}:${e.id}>` : (e?.name ?? ""));

module.exports = {
  id: "discord.on_reaction_remove",
  kind: "event",
  info: {
    name: "Reaction Removed",
    description: "Runs when someone takes their reaction back. For reaction roles.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "reactions",
    aliases: ["Emoji removed"],
  },
  look: {
    icon: "message",
  },
  requires: {
    intents: ["Guilds", "GuildMessageReactions", "DirectMessageReactions"],
  },
  fields: {
    emoji: { type: "text", pin: false, default: "", description: "Only this emoji (such as 👍 or a custom emoji name). Empty = any." },
    messageId: { type: "text", pin: false, default: "", label: "Message id", description: "Only reactions on this message. Empty = any." },
    ignoreBots: { type: "boolean", pin: false, default: true, label: "Ignore bots", description: "Don't run for bots." },
  },
  outputs: {
    user: { type: "discord.user", description: "Who removed the reaction." },
    message: { type: "discord.message", description: "The message." },
    channel: { type: "discord.channel", description: "Where the message is." },
    server: { type: "discord.guild?", description: "The server it happened in. Empty in DMs." },
    emoji: { type: "text", description: "The emoji as text." },
  },
  listen(ctx, emit) {
    const wantEmoji = String(ctx.fields.emoji || "").trim();
    const wantId = /^<a?:\w*:(\d+)>$/.exec(wantEmoji)?.[1] ?? null;
    const wantMsg = String(ctx.fields.messageId || "").trim();
    ctx.discord.client.on("messageReactionRemove", async (reaction, user) => {
      if (ctx.fields.ignoreBots && user?.bot) return;
      if (reaction.partial && typeof reaction.fetch === "function") {
        await reaction.fetch().catch(() => {});
      }
      if (reaction.message?.partial && typeof reaction.message.fetch === "function") {
        await reaction.message.fetch().catch(() => {});
      }
      if (user?.partial && typeof user.fetch === "function") {
        await user.fetch().catch(() => {});
      }
      if (ctx.fields.ignoreBots && user?.bot) return;
      const e = reaction.emoji;
      const text = emojiText(e);
      if (wantEmoji && wantEmoji !== e?.name && wantEmoji !== e?.id && (!wantId || wantId !== e?.id) && wantEmoji !== text) return;
      if (wantMsg && reaction.message?.id !== wantMsg) return;
      emit({ user, message: reaction.message, emoji: text, channel: reaction.message?.channel ?? null, server: reaction.message?.guild ?? null });
    });
  },
};
