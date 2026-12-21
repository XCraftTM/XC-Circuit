const TYPES = { text: "Text", voice: "Voice", category: "Category", announcement: "Announcement", forum: "Forum", media: "Media", stage: "Stage" };

module.exports = {
  id: "discord.create_channel",
  kind: "action",
  info: {
    name: "Create Channel",
    description: "Makes a new channel or category. The bot needs Manage Channels.",
    author: "XC Team",
    version: "1.2.0",
  },
  search: {
    category: "channels",
    aliases: ["New channel", "Ticket channel"],
    tags: ["new channel", "ticket", "category", "voice"],
  },
  look: {
    icon: "hash",
  },
  requires: {
    permissions: ["ManageChannels"],
  },
  fields: {
    server: { type: "discord.guild", pin: "only", required: true, description: "Where to create it." },
    type: { type: "select", pin: false, default: "text", choices: TYPES, description: "What kind of channel." },
    name: { type: "text", required: true, default: "new-channel", description: "The channel's name." },
    category: { type: "discord.channel?", pin: "only", pick: "category", description: "The category to put it in. Empty = none." },
    topic: { type: "text", default: "", show: { type: ["text", "announcement", "forum", "media"] }, description: "The description at the top." },
    private: { type: "boolean", default: false, description: "Hidden from @everyone (give access with Set Channel Permissions)." },
    nsfw: { type: "boolean", default: false, advanced: true, label: "Age-restricted", show: { type: ["text", "announcement", "forum", "media", "voice"] }, description: "Marks it NSFW." },
    spoiler: { type: "boolean", default: false, advanced: true, label: "Spoiler channel", show: { type: ["text", "announcement", "forum", "media"] }, description: "Marks all media in this channel as spoilers (IsSpoilerChannel)." },
    slowmode: { type: "number", default: 0, min: 0, max: 21600, step: 1, advanced: true, label: "Slowmode (s)", show: { type: ["text", "forum", "media", "voice"] }, description: "Seconds between messages per person." },
    bitrate: { type: "number", default: 64, min: 8, max: 384, step: 1, advanced: true, label: "Bitrate (kbps)", show: { type: ["voice", "stage"] }, description: "Audio quality. Above 96 needs boosts." },
    userLimit: { type: "number", default: 0, min: 0, max: 99, step: 1, advanced: true, label: "User limit", show: { type: ["voice"] }, description: "How many can join. 0 = no limit." },
    position: { type: "number", default: -1, min: -1, step: 1, description: "Its place in the channel list, counted from 0 at the top (in its category, among channels of its kind). -1 = at the end. Connect a number to choose it while the bot runs." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  outputs: {
    channel: { type: "discord.channel", description: "The new channel." },
  },
  async run({ fields: f, ctx }) {
    if (!f.server?.channels?.create) throw new Error("Connect a server");
    const h = ctx?.discord?.helpers;
    const clampInt = h?.clampInt || ((v, min, max, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fb;
    });
    const cleanReason = (r) => (h?.cleanReason ? h.cleanReason(r) : ([...String(r ?? "").trim()].slice(0, 512).join("") || undefined));
    const { ChannelType, ChannelFlags, PermissionFlagsBits } = require("discord.js");
    const kind = f.type || "text";
    const type = {
      text: ChannelType.GuildText,
      voice: ChannelType.GuildVoice,
      category: ChannelType.GuildCategory,
      announcement: ChannelType.GuildAnnouncement,
      forum: ChannelType.GuildForum,
      media: ChannelType.GuildMedia ?? 16,
      stage: ChannelType.GuildStageVoice,
    }[kind];
    if (type === undefined) throw new Error(`Unknown channel kind "${kind}"`);
    const name = String(f.name ?? "").trim();
    if (!name) throw new Error("Give the channel a name");
    const options = { name: [...name].slice(0, 100).join(""), type, reason: cleanReason(f.reason) };
    if (f.category && kind !== "category") {
      const parentId = typeof f.category === "object" ? f.category.id : String(f.category).trim();
      if (parentId) options.parent = parentId;
    }
    if (["text", "announcement", "forum", "media"].includes(kind) && String(f.topic ?? "").trim()) {
      options.topic = [...String(f.topic)].slice(0, 1024).join("");
    }
    if (["text", "announcement", "forum", "media", "voice"].includes(kind) && f.nsfw) {
      options.nsfw = true;
    }
    if (["text", "announcement", "forum", "media"].includes(kind) && f.spoiler) {
      if (options.nsfw) {
        ctx?.log?.warn?.("Age-restricted channels can't also be spoiler channels; ignoring Spoiler channel.");
      } else {
        options.flags = [ChannelFlags?.IsSpoilerChannel ?? 2097152];
      }
    }
    if (["text", "forum", "media", "voice"].includes(kind)) {
      const slowmode = clampInt(f.slowmode, 0, 21600, 0);
      if (slowmode > 0) options.rateLimitPerUser = slowmode;
    }
    if (kind === "voice" || kind === "stage") {
      options.bitrate = clampInt(f.bitrate, 8, 384, 64) * 1000;
    }
    if (kind === "voice") {
      const userLimit = clampInt(f.userLimit, 0, 99, 0);
      if (userLimit > 0) options.userLimit = userLimit;
    }
    const position = Number(f.position);
    if (f.position !== "" && f.position != null && typeof f.position !== "boolean" && Number.isFinite(position) && position >= 0) {
      options.position = Math.floor(position);
    }
    if (f.private) {
      const everyoneId = f.server.roles?.everyone?.id ?? f.server.id;
      const me = h?.fetchMe
        ? await h.fetchMe(f.server)
        : (f.server.members?.me ?? (typeof f.server.members?.fetchMe === "function" ? await f.server.members.fetchMe().catch(() => null) : null));
      const meId = me?.id ?? ctx?.discord?.client?.user?.id;
      const overwrites = [];
      if (everyoneId) overwrites.push({ id: everyoneId, deny: [PermissionFlagsBits.ViewChannel] });
      if (meId) overwrites.push({ id: meId, allow: [PermissionFlagsBits.ViewChannel] });
      if (overwrites.length) options.permissionOverwrites = overwrites;
    }
    return { channel: await f.server.channels.create(options) };
  },
};
