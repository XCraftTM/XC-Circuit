const ACTIONS = { play: "Play a sound", list: "List the server's sounds", create: "Add a sound", delete: "Delete a sound" };

/** A server sound by id or name. */
async function findSound(server, which) {
  const key = String(which || "").trim();
  if (!key) throw new Error("Say which sound (its name or id)");
  const all = await server.soundboardSounds.fetch();
  const sound = all.get(key) ?? all.find((s) => s.name?.toLowerCase() === key.toLowerCase());
  if (!sound) throw new Error(`No sound named ${key}`);
  return sound;
}

module.exports = {
  id: "discord.soundboard",
  kind: "action",
  info: {
    name: "Soundboard",
    description: "Plays a soundboard sound in a voice channel (the bot must be in it, for example through Play Music), lists a server's sounds, or adds and deletes them. Adding needs Manage Expressions and an MP3 or OGG up to 5 seconds and 512 KB.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "voice",
    aliases: ["Play sound", "Sound effect", "Add sound"],
    tags: ["soundboard", "sound", "voice", "effect", "meme"],
  },
  look: {
    icon: "bolt",
  },
  requires: {
    permissions: {
      action: {
        play: ["Connect", "Speak", "UseSoundboard"],
        create: ["ManageGuildExpressions"],
        delete: ["ManageGuildExpressions"],
      },
    },
    intents: ["Guilds", "GuildVoiceStates", "GuildExpressions"],
  },
  fields: {
    action: { type: "select", pin: false, default: "play", choices: ACTIONS, description: "What to do." },
    server: { type: "discord.guild", pin: "only", required: true, description: "The server whose sounds to use." },
    channel: { type: "discord.channel?", pin: "only", show: { action: ["play"] }, label: "Voice channel", description: "Where to play it." },
    sound: { type: "text", default: "", show: { action: ["play", "delete"] }, description: "The sound's name or id." },
    name: { type: "text", default: "", show: { action: ["create"] }, description: "The new sound's name (2 to 32 characters)." },
    file: { type: "text", default: "", show: { action: ["create"] }, label: "File URL", description: "The sound file: a URL or a file path." },
    emoji: { type: "text", default: "", show: { action: ["create"] }, description: "An emoji shown with it (optional)." },
    volume: { type: "number", default: 100, min: 0, max: 100, show: { action: ["create"] }, description: "Its volume in percent." },
  },
  outputs: {
    sound: { type: "object", description: "The played, added or found sound." },
    list: { type: "list<object>", description: "For lists: each name, id, emoji and volume." },
  },
  async run({ fields: f, ctx }) {
    const s = f.server;
    if (!s?.soundboardSounds) throw new Error("Connect a server");
    const none = { sound: null, list: [] };
    if (f.action === "list") {
      const all = await s.soundboardSounds.fetch();
      return { ...none, list: [...all.values()].map((x) => ({ name: x.name, id: x.soundId, emoji: x.emoji?.toString() ?? "", volume: Math.round((x.volume ?? 1) * 100) })) };
    }
    if (f.action === "create") {
      const name = String(f.name ?? "").trim();
      if ([...name].length < 2) throw new Error("Sound names must be 2 to 32 characters");
      let file = f.file;
      if (typeof file === "string") {
        const trimmed = file.trim();
        if (!trimmed) throw new Error("Give a sound file URL or file");
        const isWeb = /^https?:\/\//i.test(trimmed);
        const authored = typeof ctx?.authored === "function" ? ctx.authored("file") : true;
        if (!isWeb && !authored) {
          const path = require("path");
          const fs = require("fs");
          const root = path.resolve((ctx?.runtime && ctx.runtime.dataDir) || process.cwd(), "files");
          const full = path.resolve(root, trimmed);
          if (full !== root && !full.startsWith(root + path.sep)) {
            throw new Error("A sound file filled in from ${…} or an input must be a web URL or inside the bot's files folder (data/files)");
          }
          let realRoot = root;
          try { realRoot = fs.realpathSync(root); } catch {}
          let realFull;
          try {
            realFull = fs.realpathSync(full);
          } catch {
            throw new Error(`Sound file "${trimmed}" wasn't found in the bot's files folder (data/files)`);
          }
          if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) {
            throw new Error("A sound file filled in from ${…} or an input must be a web URL or inside the bot's files folder (data/files)");
          }
          file = realFull;
        } else {
          file = trimmed;
        }
      } else if (!Buffer.isBuffer(file) && !(file instanceof Uint8Array)) {
        throw new Error("Give a sound file URL or file");
      }
      const emoji = String(f.emoji || "").trim();
      const custom = /<a?:\w+:(\d+)>/.exec(emoji);
      const rawVol = f.volume === "" || f.volume == null || typeof f.volume === "boolean" ? 100 : Number(f.volume);
      const vol = Number.isFinite(rawVol) ? Math.max(0, Math.min(100, rawVol)) : 100;
      const sound = await s.soundboardSounds.create({
        file,
        name: [...name].slice(0, 32).join(""),
        volume: vol / 100,
        ...(custom ? { emojiId: custom[1] } : /^\d{15,22}$/.test(emoji) ? { emojiId: emoji } : emoji ? { emojiName: emoji } : {}),
      });
      return { ...none, sound };
    }
    if (f.action !== "delete" && f.action !== "play") throw new Error(`Unknown soundboard action "${f.action}"`);
    const sound = await findSound(s, f.sound);
    if (f.action === "delete") {
      await s.soundboardSounds.delete(sound);
      return none;
    }
    if (!f.channel?.sendSoundboardSound) throw new Error("Connect a voice channel");
    await f.channel.sendSoundboardSound(sound);
    return { ...none, sound };
  },
};
