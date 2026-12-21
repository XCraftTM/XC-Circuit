const ACTIONS = {
  list: "List a server's channels",
  clone: "Copy a channel",
  sync: "Sync permissions with its category",
  follow: "Follow an announcement channel",
};
const TYPES = { all: "All", text: "Text", voice: "Voice", category: "Categories", announcement: "Announcement", forum: "Forum", media: "Media", stage: "Stage", thread: "Threads" };
const TYPE_NUMBERS = { text: [0], voice: [2], category: [4], announcement: [5], forum: [15], media: [16], stage: [13], thread: [10, 11, 12] };

module.exports = {
  id: "discord.channel_tools",
  kind: "action",
  info: {
    name: "Channel Tools",
    description: "Lists a server's channels (by kind), copies a channel with its permissions, syncs a channel's permissions with its category, or follows an announcement channel so its posts appear in another channel. Changes need Manage Channels (following: Manage Webhooks).",
    author: "XC Team",
    version: "1.1.1",
  },
  search: {
    category: "channels",
    aliases: ["List channels", "Clone channel", "Copy channel", "Sync permissions", "Follow announcements"],
    tags: ["channel", "clone", "copy", "list", "sync", "permissions", "announcement", "follow"],
  },
  look: {
    icon: "hash",
  },
  requires: {
    permissions: {
      action: {
        clone: ["ManageChannels"],
        sync: ["ManageChannels", "ManageRoles"],
        follow: ["ManageWebhooks"],
      },
    },
  },
  fields: {
    action: { type: "select", pin: false, default: "list", choices: ACTIONS, description: "What to do." },
    server: { type: "discord.guild?", pin: "only", show: { action: ["list"] }, description: "The server." },
    type: { type: "select", pin: false, default: "all", choices: TYPES, show: { action: ["list"] }, label: "Kind", description: "Which channels to list." },
    channel: { type: "discord.channel?", pin: "only", show: { action: ["clone", "sync", "follow"] }, description: "The channel (for follow: the announcement channel)." },
    name: { type: "text", default: "", show: { action: ["clone"] }, description: "The copy's name. Empty = the same name." },
    target: { type: "discord.channel?", pin: "only", show: { action: ["follow"] }, label: "Post into", description: "The text channel its posts appear in." },
  },
  outputs: {
    channel: { type: "discord.channel?", description: "The copied channel." },
    channels: { type: "list<discord.channel>", description: "For lists: the channels, in their order." },
    list: { type: "list<object>", description: "For lists: each id, name, kind number and category id." },
  },
  async run({ fields: f }) {
    const none = { channel: null, channels: [], list: [] };
    if (f.action === "list") {
      if (!f.server?.channels?.fetch) throw new Error("Connect a server");
      const all =
        f.type === "thread" && typeof f.server.channels.fetchActiveThreads === "function"
          ? [...(await f.server.channels.fetchActiveThreads()).threads.values()].filter(Boolean)
          : [...(await f.server.channels.fetch()).values()].filter(Boolean);
      const want = TYPE_NUMBERS[f.type];
      const channels = all.filter((c) => !want || want.includes(c.type)).sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0));
      return { ...none, channels, list: channels.map((c) => ({ id: c.id, name: c.name, type: c.type, categoryId: c.parentId ?? "" })) };
    }
    const c = f.channel;
    if (!c || typeof c !== "object") throw new Error("Connect a channel");
    switch (f.action) {
      case "clone": {
        if (typeof c.clone !== "function") throw new Error("This channel can't be copied (threads and DMs can't be cloned)");
        const name = String(f.name ?? "").trim();
        return { ...none, channel: await c.clone(name ? { name: [...name].slice(0, 100).join("") } : {}) };
      }
      case "sync": {
        if (c.isThread?.() || [10, 11, 12].includes(c.type)) throw new Error("Threads can't sync permissions with a category");
        if (!c.parentId) throw new Error("The channel isn't in a category");
        if (typeof c.lockPermissions !== "function") throw new Error("This channel doesn't support syncing permissions with a category");
        return { ...none, channel: await c.lockPermissions() };
      }
      case "follow": {
        if (typeof c.addFollower !== "function") throw new Error("Connect an announcement channel");
        const target = f.target;
        if (!target || typeof target !== "object") throw new Error("Connect the channel to post into");
        if (target.isDMBased?.() || target.isThread?.() || (target.type !== undefined && target.type !== 0 && target.type !== 5)) {
          throw new Error("Announcements can only be followed into a server text channel");
        }
        await c.addFollower(target);
        return { ...none, channel: target };
      }
      default:
        throw new Error(`Unknown channel action "${f.action}"`);
    }
  },
};
