// Discord's channel kinds (discord.js ChannelType), as people call them.
const KINDS = {
  0: "Text",
  1: "Direct message",
  2: "Voice",
  3: "Group direct message",
  4: "Category",
  5: "Announcement",
  10: "Announcement thread",
  11: "Thread",
  12: "Private thread",
  13: "Stage",
  14: "Directory",
  15: "Forum",
  16: "Media",
};
const THREADS = [10, 11, 12];
const VOICE = [2, 13];

/** A manager's or collection's items as a list (a channel's members can be either). */
function items(x) {
  if (!x) return [];
  if (x.cache instanceof Map) return [...x.cache.values()];
  if (x instanceof Map) return [...x.values()];
  return Array.isArray(x) ? x : [];
}

const MEMBER_SYNC = new WeakMap(); // guild -> { at, failed }
const MEMBER_SYNC_TTL = 60_000;

/**
 * Loads server members into guild.members.cache when Discord only cached a few.
 * Uses gateway chunking if GuildMembers intent is active, otherwise REST list()
 * (works whenever Server Members Intent is turned on in the developer portal,
 * and fails fast instead of timing out when it isn't).
 */
async function ensureGuildMembers(guild, ctx, label) {
  const mgr = guild?.members;
  if (!mgr?.cache) return;
  const total = Number(guild.memberCount || 0);
  if (total > 0 && mgr.cache.size >= total) return;
  const prev = MEMBER_SYNC.get(guild);
  if (prev && Date.now() - prev.at < MEMBER_SYNC_TTL) return;
  const hasIntent = Boolean(guild.client?.options?.intents?.has?.(2));
  try {
    if (hasIntent && typeof mgr.fetch === "function") {
      await mgr.fetch();
      MEMBER_SYNC.set(guild, { at: Date.now(), failed: false });
      return;
    }
    if (typeof mgr.list === "function") {
      let after;
      for (let page = 0; page < 10; page++) {
        const batch = await mgr.list(after ? { limit: 1000, after } : { limit: 1000 });
        if (!batch || batch.size < 1000) break;
        const ids = [...batch.keys()];
        after = ids[ids.length - 1];
        if (!after || (total > 0 && mgr.cache.size >= total)) break;
      }
      MEMBER_SYNC.set(guild, { at: Date.now(), failed: false });
      return;
    }
  } catch (e) {
    MEMBER_SYNC.set(guild, { at: Date.now(), failed: true });
    ctx?.log?.warn?.(
      `${label} only sees ${mgr.cache.size} of ${total || "the"} server members (${e?.message || e}). Turn on Server Members Intent in the Discord developer portal (Bot › Privileged Gateway Intents) so the bot can load the full member list.`,
    );
    return;
  }
  if (total > mgr.cache.size) {
    MEMBER_SYNC.set(guild, { at: Date.now(), failed: true });
    ctx?.log?.warn?.(
      `${label} only sees ${mgr.cache.size} of ${total} server members. Turn on Server Members Intent in the Discord developer portal (Bot › Privileged Gateway Intents) so the bot can load the full member list.`,
    );
  }
}

/** Who is in the channel: in a voice channel, who's connected; in a thread, who joined; else who can see it. */
async function members(c, ctx) {
  if (THREADS.includes(c.type)) {
    if (typeof c.members?.fetch === "function" && items(c.members).length < (c.memberCount ?? 1)) {
      await c.members.fetch({ withMember: true }).catch(() => c.members.fetch().catch(() => null));
    }
  } else if (!VOICE.includes(c.type)) {
    await ensureGuildMembers(c.guild, ctx, "Channel Info");
  }
  const list = items(c.members);
  // A thread's members are thread members: the server member, where known.
  return list
    .map((m) => (m && m.guildMember !== undefined ? (m.guildMember ?? c.guild?.members?.cache?.get?.(m.id)) : m))
    .filter(Boolean);
}

/** Channels inside a category, fetching the server's channels if the cache is still empty. */
async function categoryChannels(c) {
  let list = items(c.children);
  if (!list.length && c.guild?.channels?.cache?.size === 0 && typeof c.guild.channels.fetch === "function") {
    await c.guild.channels.fetch().catch(() => null);
    list = items(c.children);
  }
  return list.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
}

/** The channel's pinned messages, newest first (the first 50). */
async function pinned(c) {
  if (c.messages?.fetchPins) return (await c.messages.fetchPins()).items.map((p) => p.message);
  return c.messages?.fetchPinned ? items(await c.messages.fetchPinned()) : [];
}

const INFO = {
  name: ["Name", "text", (c) => c.name ?? ""],
  id: ["Id", "text", (c) => c.id],
  mention: ["Mention", "text", (c) => `<#${c.id}>`],
  url: ["Link", "text", (c) => c.url ?? ""],
  kind: ["Kind", "text", (c) => KINDS[c.type] ?? "Other"],
  topic: ["Topic", "text", (c) => c.topic ?? ""],
  createdAt: ["Created at", "date", (c) => c.createdAt ?? null],
  server: ["Server", "discord.guild?", (c) => c.guild ?? null],
  category: ["Category", "discord.channel?", (c) => (THREADS.includes(c.type) ? null : c.parent ?? null)],
  parent: ["Channel of the thread", "discord.channel?", (c) => (THREADS.includes(c.type) ? c.parent ?? null : null)],
  position: ["Position", "number", (c) => c.position ?? 0],
  nsfw: ["Age-restricted", "boolean", (c) => Boolean(c.nsfw)],
  slowmode: ["Slowmode (seconds)", "number", (c) => c.rateLimitPerUser ?? 0],
  isThread: ["Is a thread", "boolean", (c) => THREADS.includes(c.type)],
  isVoice: ["Is a voice channel", "boolean", (c) => VOICE.includes(c.type)],
  isCategory: ["Is a category", "boolean", (c) => c.type === 4],
  isMedia: ["Is a media channel", "boolean", (c) => c.type === 16],
  isSpoiler: ["Is a spoiler channel", "boolean", (c) => Boolean(c.flags?.has ? c.flags.has(2097152) : (Number(c.flags?.bitfield ?? c.flags ?? 0) & 2097152) !== 0)],
  members: ["Members", "list<discord.member>", members],
  memberCount: [
    "Member count",
    "number",
    async (c, ctx) => {
      if (THREADS.includes(c.type)) {
        if (c.memberCount != null && c.memberCount < 50) return c.memberCount;
        return Math.max(c.memberCount ?? 0, (await members(c, ctx)).length);
      }
      return (await members(c, ctx)).length;
    },
  ],
  channels: ["Channels in the category", "list<discord.channel>", categoryChannels],
  threads: ["Active threads", "list<discord.channel>", async (c) => (c.threads?.fetchActive ? [...(await c.threads.fetchActive()).threads.values()] : items(c.threads))],
  lastMessage: ["Last message", "discord.message?", async (c) => (c.lastMessageId && c.messages ? await c.messages.fetch(c.lastMessageId).catch(() => null) : null)],
  pinned: ["Pinned messages", "list<discord.message>", pinned],
  bitrate: ["Bitrate", "number", (c) => c.bitrate ?? 0],
  userLimit: ["User limit (0 = none)", "number", (c) => c.userLimit ?? 0],
  voiceStatus: [
    "Voice channel status",
    "text",
    async (c) => {
      if (c.status != null) return String(c.status);
      if (c.type === 2 && typeof c.guild?.requestChannelInfo === "function") {
        const res = await c.guild.requestChannelInfo({ fields: ["status"], time: 5000 }).catch(() => null);
        const found = res?.get?.(c.id);
        if (found?.status != null) return String(found.status);
      }
      return c.status ?? "";
    },
  ],
  voiceStartedAt: [
    "Voice session started at",
    "date",
    async (c) => {
      if (c.voiceStartTimestamp != null) return new Date(c.voiceStartTimestamp);
      if (c.type === 2 && typeof c.guild?.requestChannelInfo === "function") {
        const res = await c.guild.requestChannelInfo({ fields: ["voice_start_time"], time: 5000 }).catch(() => null);
        const found = res?.get?.(c.id);
        if (found?.voiceStartTimestamp != null) return new Date(found.voiceStartTimestamp);
      }
      return c.voiceStartTimestamp != null ? new Date(c.voiceStartTimestamp) : null;
    },
  ],
  owner: ["Thread starter", "discord.user?", async (c) => (THREADS.includes(c.type) && c.ownerId && c.client?.users?.fetch ? await c.client.users.fetch(c.ownerId).catch(() => null) : null)],
  archived: ["Archived", "boolean", (c) => Boolean(c.archived)],
  locked: ["Locked", "boolean", (c) => Boolean(c.locked)],
  tags: ["Forum tags", "list<text>", (c) => (c.availableTags ?? []).map((t) => t.name)],
};
const CHOICES = Object.fromEntries(Object.entries(INFO).map(([k, [label]]) => [k, label]));

module.exports = {
  id: "discord.channel_info",
  kind: "value",
  info: {
    name: "Channel Info",
    description: "Reads one piece of information about a channel or thread: its name, kind, topic, category, members, last message and more.",
    author: "XC Team",
    version: "1.3.0",
  },
  search: {
    category: "channels",
    aliases: ["Channel details", "Channel name", "Channel topic", "Thread info"],
    tags: ["channel", "thread", "topic", "category", "slowmode", "members"],
  },
  look: {
    icon: "hash",
  },
  requires: {
    intents: ["Guilds", "GuildVoiceStates"],
  },
  fields: {
    channel: { type: "discord.channel", pin: "only", required: true, description: "The channel or thread to read from." },
    info: { type: "select", pin: false, default: "name", choices: CHOICES, description: "What to read." },
  },
  outputs: {
    result: { type: "text", description: "The value you picked." },
  },
  define({ values }) {
    const [label, type] = INFO[values.info] || INFO.name;
    return { outputs: { result: { type, label, description: `The channel's ${label.toLowerCase()}.` } } };
  },
  async run({ fields, ctx }) {
    if (!fields.channel || typeof fields.channel !== "object") throw new Error("Connect the channel");
    const [, , read] = INFO[fields.info] || INFO.name;
    return { result: await read(fields.channel, ctx) };
  },
};
