module.exports = {
  id: "discord.add_reaction",
  kind: "action",
  info: {
    name: "Add Reaction",
    description: "Reacts to a message with one or more emojis (connect a list, or separate emojis with commas or new lines).",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "reactions",
    aliases: ["React", "Emoji reaction"],
    tags: ["emoji", "react"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: ["AddReactions", "ReadMessageHistory"],
  },
  fields: {
    message: { type: "discord.message", pin: "only", required: true, description: "The message to react to." },
    emoji: { type: "any", required: true, default: "👍", description: "One emoji (👍 or <:name:id>), several separated by commas/lines, or a list of emojis." },
  },
  async run({ fields }) {
    if (!fields.message || typeof fields.message.react !== "function") throw new Error("Connect a message to react to");
    const raw = fields.emoji;
    const list = Array.isArray(raw)
      ? raw.flat(2).map((e) => (e && typeof e === "object" ? (e.id ? (e.animated ? `<a:${e.name || "e"}:${e.id}>` : `<:${e.name || "e"}:${e.id}>`) : String(e.name ?? "")) : String(e ?? "")).trim()).filter(Boolean)
      : String(raw ?? "")
          .split(/[\r\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean);
    if (!list.length) throw new Error("Give an emoji to react with");
    for (const emoji of list.slice(0, 20)) {
      await fields.message.react(emoji);
    }
  },
};
