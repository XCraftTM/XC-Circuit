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
  async run({ fields: f }) {
    const edit = { reason: f.reason || undefined };
    if (f.name) edit.name = String(f.name).slice(0, 100);
    if (f.topic) edit.topic = String(f.topic).slice(0, 1024);
    if (f.slowmode >= 0) edit.rateLimitPerUser = Math.floor(f.slowmode);
    if (tri(f.nsfw) !== undefined) edit.nsfw = tri(f.nsfw);
    if (tri(f.spoiler) !== undefined) {
      const { ChannelFlags } = require("discord.js");
      const bit = ChannelFlags?.IsSpoilerChannel ?? 2097152;
      const cur = Number(f.channel.flags?.bitfield ?? 0);
      edit.flags = tri(f.spoiler) ? cur | bit : cur & ~bit;
    }
    if (f.category) edit.parent = f.category.id ?? f.category;
    if (f.position >= 0) edit.position = Math.floor(f.position);
    if (f.bitrate > 0) edit.bitrate = Math.floor(f.bitrate) * 1000;
    if (f.userLimit >= 0) edit.userLimit = Math.floor(f.userLimit);
    return { channel: await f.channel.edit(edit) };
  },
};
