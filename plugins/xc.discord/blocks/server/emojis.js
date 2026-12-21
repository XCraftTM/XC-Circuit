const ACTIONS = { create: "Add an emoji", delete: "Delete an emoji", list: "List emojis", stickers: "List stickers" };

module.exports = {
  id: "discord.emojis",
  kind: "action",
  info: {
    name: "Server Emojis",
    description: "Adds or deletes a server's custom emojis, or lists its emojis and stickers. The bot needs Manage Expressions to change them.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "server",
    aliases: ["Stickers", "Custom emoji"],
    tags: ["emoji", "emote", "sticker", "upload"],
  },
  look: {
    icon: "message",
  },
  requires: {
    intents: ["Guilds", "GuildExpressions"],
    permissions: {
      action: {
        create: ["ManageGuildExpressions"],
        delete: ["ManageGuildExpressions"],
      },
    },
  },
  fields: {
    action: { type: "select", pin: false, default: "list", choices: ACTIONS, description: "What to do." },
    server: { type: "discord.guild", pin: "only", required: true, description: "The server." },
    name: { type: "text", default: "", show: { action: ["create", "delete"] }, description: "The emoji's name (letters, numbers and _)." },
    image: { type: "text", default: "", show: { action: ["create"] }, label: "Image URL", description: "A PNG, JPG or GIF under 256 KB." },
  },
  outputs: {
    emoji: { type: "text", description: "The added emoji, ready for messages." },
    list: { type: "list<object>", description: "For lists: each name, id and text (or sticker url)." },
  },
  async run({ fields: f }) {
    const s = f.server;
    if (!s || typeof s !== "object") throw new Error("Connect a server");
    if (f.action === "create") {
      if (!s.emojis?.create) throw new Error("Connect a server");
      const cleanName = String(f.name ?? "").replace(/:/g, "").trim().replace(/[^\w]/g, "_").slice(0, 32);
      if (cleanName.length < 2) throw new Error("Emoji names must be 2 to 32 characters (letters, numbers and _)");
      const image = String(f.image ?? "").trim();
      if (!image) throw new Error("Give an image URL for the emoji");
      const e = await s.emojis.create({ attachment: image, name: cleanName });
      return { emoji: e.toString(), list: [] };
    }
    if (f.action === "delete") {
      if (!s.emojis) throw new Error("Connect a server");
      const raw = String(f.name ?? "").trim();
      const custom = /^<a?:([^:>]+):(\d+)>$/.exec(raw);
      const key = (custom ? custom[2] : raw.replace(/:/g, "")).trim();
      if (!key) throw new Error("Give the emoji's name or id");
      const lower = key.toLowerCase();
      const findIn = (col) => col?.find?.((x) => x.id === key || x.name === key) ?? col?.find?.((x) => x.name?.toLowerCase() === lower);
      let e = findIn(s.emojis.cache);
      if (!e && typeof s.emojis.fetch === "function") e = findIn(await s.emojis.fetch());
      if (!e) throw new Error(`No emoji named ${raw}`);
      await e.delete();
      return { emoji: "", list: [] };
    }
    if (f.action === "stickers") {
      if (!s.stickers?.fetch) throw new Error("Connect a server");
      const all = await s.stickers.fetch();
      return { emoji: "", list: [...all.values()].map((x) => ({ name: x.name, id: x.id, url: x.url })) };
    }
    if (!s.emojis?.fetch) throw new Error("Connect a server");
    const all = await s.emojis.fetch();
    return { emoji: "", list: [...all.values()].map((x) => ({ name: x.name, id: x.id, text: x.toString() })) };
  },
};
