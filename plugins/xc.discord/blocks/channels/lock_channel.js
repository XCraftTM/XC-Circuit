const ACTIONS = { lock: "Lock (nobody can write)", unlock: "Unlock" };

module.exports = {
  id: "discord.lock_channel",
  kind: "action",
  info: {
    name: "Lock Channel",
    description: "Stops (or lets again) a role, @everyone by default, from writing in a channel.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "moderation",
    aliases: ["Lockdown", "Unlock"],
    tags: ["lockdown", "unlock", "mute channel"],
  },
  look: {
    icon: "shield",
  },
  requires: {
    permissions: ["ManageChannels", "ManageRoles"],
  },
  fields: {
    channel: { type: "discord.channel", pin: "only", required: true, description: "The channel." },
    action: { type: "select", pin: false, default: "lock", choices: ACTIONS, description: "Lock or unlock." },
    role: { type: "discord.role?", pin: "only", description: "Who is locked out. Empty = @everyone." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  outputs: {
    channel: { type: "discord.channel", description: "The same channel." },
  },
  async run({ fields: f, ctx }) {
    const c = f.channel;
    if (!c?.guild || typeof c.permissionOverwrites?.edit !== "function" || c.isThread?.() || [10, 11, 12].includes(c.type)) {
      throw new Error("Connect a regular server channel (DMs and threads don't have channel permission overrides)");
    }
    const id = f.role?.id ?? c.guild.roles?.everyone?.id ?? c.guild.id;
    if (!id) throw new Error("Couldn't find the role to lock or unlock");
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    // Unlocking goes back to the role's default (null), not to an explicit allow.
    const value = f.action === "lock" ? false : null;
    await c.permissionOverwrites.edit(id, { SendMessages: value, SendMessagesInThreads: value, AddReactions: value }, { reason });
    return { channel: c };
  },
};
