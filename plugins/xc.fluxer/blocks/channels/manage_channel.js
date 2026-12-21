const ACTIONS = { create: "Create a channel", edit: "Change a channel", delete: "Delete a channel" };
// fluxer.js ChannelType values.
const KINDS = {
  0: "Text",
  2: "Voice",
  4: "Category",
  5: "Announcements",
  13: "Stage",
  15: "Forum",
  16: "Media",
  998: "Link",
};

module.exports = {
  id: "fluxer.manage_channel",
  kind: "action",
  info: {
    name: "Create, Change or Delete Channel",
    description: "Creates a channel, renames it, sets its topic or slow mode, or deletes it. The bot needs Manage channels.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "channels",
    aliases: ["Create channel", "Delete channel", "Rename channel", "Slowmode", "Channel topic"],
  },
  look: {
    icon: "hash",
  },
  requires: {
    permissions: ["ManageChannels"],
  },
  fields: {
    action: { type: "select", pin: false, default: "create", choices: ACTIONS, description: "What to do." },
    server: { type: "fluxer.server", pin: "only", required: true, show: { action: ["create"] }, description: "Where to create it." },
    channel: { type: "fluxer.channel", pin: "only", required: true, show: { action: ["edit", "delete"] }, description: "The channel." },
    name: { type: "text", default: "", show: { action: ["create", "edit"] }, description: "Its name. When changing, empty keeps it." },
    kind: { type: "select", pin: false, default: "0", choices: KINDS, label: "Type", show: { action: ["create"] }, description: "What kind of channel." },
    url: { type: "text", default: "", label: "Link address", show: { action: ["create"], kind: ["998"] }, description: "For link channels: where it points (https://…)." },
    topic: { type: "text", default: "", show: { action: ["create", "edit"] }, description: "What it is for, shown at the top. When changing, empty keeps it." },
    parent: { type: "text", default: "", advanced: true, label: "Category id", show: { action: ["create", "edit"] }, description: "The category to put it in. Empty: none (or keep it)." },
    slowmode: {
      type: "number",
      default: -1,
      min: -1,
      max: 21600,
      advanced: true,
      label: "Slow mode (s)",
      show: { action: ["edit"] },
      description: "Seconds people wait between messages. 0 turns it off, -1 keeps it.",
    },
  },
  outputs: {
    channel: { type: "fluxer.channel?", description: "The created or changed channel." },
  },
  async run({ fields, ctx }) {
    const str = (v) => (v == null || typeof v === "object" ? "" : String(v)).trim();
    const name = str(fields.name);
    const topic = str(fields.topic);
    const hasParent = fields.parent != null && (typeof fields.parent === "object" || String(fields.parent).trim() !== "");
    const parentId = hasParent ? ctx.fluxer.id(fields.parent, "channel") : null;
    if (hasParent && !parentId) throw new Error("Category isn't a valid channel or category id");
    if (fields.action === "create") {
      const server = await ctx.fluxer.server(fields.server);
      if (typeof server.createChannel !== "function") throw new Error("Connect a valid server");
      if (!name) throw new Error("Give the channel a name");
      const type = Number(fields.kind) || 0;
      const create = { name, type, topic: topic || undefined, parentId: parentId || undefined };
      const url = str(fields.url);
      if (type === 998 && url) {
        if (!/^https?:\/\/\S+$/i.test(url)) throw new Error(`Link address isn't a valid web address (https://…): "${url}"`);
        create.url = url;
      }
      const channel = await server.createChannel(create);
      return { channel };
    }
    const channel = await ctx.fluxer.channel(fields.channel);
    if (fields.action === "delete") {
      if (typeof channel.delete !== "function") throw new Error("This channel can't be deleted");
      await channel.delete();
      return { channel: null };
    }
    if (fields.action !== "edit") throw new Error(`Unknown channel action "${fields.action}"`);
    const changes = {};
    if (name) changes.name = name;
    if (topic) changes.topic = topic;
    if (parentId) changes.parentId = parentId;
    let changed = channel;
    if (Object.keys(changes).length) {
      if (typeof channel.edit !== "function") throw new Error("This channel can't be edited");
      changed = await channel.edit(changes);
    }
    const slowRaw = fields.slowmode;
    const slowEmpty =
      slowRaw === "" ||
      slowRaw === null ||
      slowRaw === undefined ||
      typeof slowRaw === "object" ||
      typeof slowRaw === "symbol" ||
      (typeof slowRaw === "string" && !slowRaw.trim());
    const slowNum = slowEmpty ? -1 : Number(slowRaw);
    const slow = Number.isFinite(slowNum) ? Math.min(21600, Math.round(slowNum)) : -1;
    if (slow >= 0 && typeof channel.setSlowmode === "function") changed = await channel.setSlowmode(slow);
    return { channel: changed ?? channel };
  },
};
