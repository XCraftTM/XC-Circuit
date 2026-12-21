const KEEP = { keep: "Keep as is", on: "On", off: "Off" };
const tri = (v) => (v === "on" ? true : v === "off" ? false : undefined);

module.exports = {
  id: "discord.edit_channel",
  kind: "action",
  info: {
    name: "Edit Channel",
    description: "Changes a channel's name, topic, slowmode and more. Empty fields stay as they are.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "channels",
    aliases: ["Rename channel", "Slowmode", "Topic"],
    tags: ["rename", "topic", "slowmode", "move"],
  },
  look: {
    icon: "hash",
  },
  requires: {
    permissions: ["ManageChannels"],
  },
  fields: {
    channel: { type: "discord.channel", pin: "only", required: true, description: "The channel to change." },
    name: { type: "text", default: "", description: "New name. Empty keeps it." },
    topic: { type: "text", default: "", description: "New topic. Empty keeps it." },
    slowmode: { type: "number", default: -1, min: -1, max: 21600, step: 1, label: "Slowmode (s)", description: "Seconds between messages per person. 0 turns it off, -1 keeps it." },
    nsfw: { type: "select", pin: false, default: "keep", choices: KEEP, label: "Age-restricted", description: "Marks it as NSFW." },
    spoiler: { type: "select", pin: false, default: "keep", choices: KEEP, advanced: true, label: "Spoiler channel", description: "Marks all media in this channel as spoilers (IsSpoilerChannel)." },
    category: { type: "discord.channel?", pin: "only", description: "Move it into this category. Empty keeps it." },
    position: { type: "number", default: -1, min: -1, step: 1, advanced: true, description: "Its place in the list. -1 keeps it." },
    bitrate: { type: "number", default: 0, min: 0, max: 384, step: 1, advanced: true, label: "Bitrate (kbps)", description: "Voice audio quality. 0 keeps it." },
    userLimit: { type: "number", default: -1, min: -1, max: 99, step: 1, advanced: true, label: "User limit", description: "Voice: how many can join (0 = no limit, -1 keeps it)." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  outputs: {
    channel: { type: "discord.channel", description: "The changed channel." },
  },
  async run({ fields: f, ctx }) {
    const c = f.channel;
    if (!c || typeof c.edit !== "function" || c.type === 1 || c.type === 3 || c.isDMBased?.()) {
      throw new Error("Connect a server channel or thread to edit (DMs can't be edited)");
    }
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const edit = { reason };
    const isThread = [10, 11, 12].includes(c.type) || Boolean(c.isThread?.());
    const isCategory = c.type === 4;
    const supportsTopic = c.type === undefined || [0, 5, 15, 16].includes(c.type);
    const supportsNsfw = c.type === undefined || [0, 2, 5, 15, 16].includes(c.type);
    const supportsSpoiler = c.type === undefined || [0, 5, 15, 16].includes(c.type);
    const supportsSlowmode = c.type === undefined || [0, 2, 10, 11, 12, 15, 16].includes(c.type);
    const supportsBitrate = c.type === undefined || [2, 13].includes(c.type);
    const supportsUserLimit = c.type === undefined || c.type === 2;

    const name = String(f.name ?? "").trim();
    if (name) edit.name = [...name].slice(0, 100).join("");
    if (supportsTopic && String(f.topic ?? "").trim()) edit.topic = [...String(f.topic)].slice(0, 1024).join("");
    const slowmode = f.slowmode === "" || f.slowmode == null || typeof f.slowmode === "boolean" ? NaN : Number(f.slowmode);
    if (supportsSlowmode && Number.isFinite(slowmode) && slowmode >= 0) edit.rateLimitPerUser = Math.min(21600, Math.floor(slowmode));
    if (supportsNsfw && tri(f.nsfw) !== undefined) edit.nsfw = tri(f.nsfw);
    if (supportsSpoiler && tri(f.spoiler) !== undefined) {
      const { ChannelFlags } = require("discord.js");
      const bit = ChannelFlags?.IsSpoilerChannel ?? 2097152;
      const cur = Number(c.flags?.bitfield ?? 0);
      if (tri(f.spoiler) && edit.nsfw === true) {
        ctx?.log?.warn?.("Age-restricted channels can't also be spoiler channels; ignoring Spoiler channel.");
      } else {
        edit.flags = tri(f.spoiler) ? cur | bit : cur & ~bit;
      }
    }
    if (!isCategory && !isThread && f.category) {
      const parentId = typeof f.category === "object" ? f.category.id : String(f.category).trim();
      if (parentId) edit.parent = parentId;
    }
    const position = f.position === "" || f.position == null || typeof f.position === "boolean" ? NaN : Number(f.position);
    if (!isThread && Number.isFinite(position) && position >= 0) edit.position = Math.floor(position);
    const bitrate = f.bitrate === "" || f.bitrate == null || typeof f.bitrate === "boolean" ? NaN : Number(f.bitrate);
    if (supportsBitrate && Number.isFinite(bitrate) && bitrate > 0) edit.bitrate = Math.min(384, Math.max(8, Math.floor(bitrate))) * 1000;
    const userLimit = f.userLimit === "" || f.userLimit == null || typeof f.userLimit === "boolean" ? NaN : Number(f.userLimit);
    if (supportsUserLimit && Number.isFinite(userLimit) && userLimit >= 0) edit.userLimit = Math.min(99, Math.floor(userLimit));
    return { channel: await c.edit(edit) };
  },
};
