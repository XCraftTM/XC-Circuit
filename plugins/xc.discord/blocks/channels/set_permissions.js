// Permission names, as typed: "Send Messages, Manage Roles" (case and spaces don't matter).
const PERMISSIONS = {
  Administrator: "Administrator",
  ViewChannel: "View Channel",
  SendMessages: "Send Messages",
  SendMessagesInThreads: "Send Messages in Threads",
  SendTTSMessages: "Send Text-to-Speech Messages",
  SendVoiceMessages: "Send Voice Messages",
  SendPolls: "Create Polls",
  ReadMessageHistory: "Read Message History",
  AddReactions: "Add Reactions",
  EmbedLinks: "Embed Links",
  AttachFiles: "Attach Files",
  MentionEveryone: "Mention Everyone",
  UseExternalEmojis: "Use External Emojis",
  UseExternalStickers: "Use External Stickers",
  UseApplicationCommands: "Use Application Commands",
  UseExternalApps: "Use External Apps",
  UseEmbeddedActivities: "Use Activities",
  PinMessages: "Pin Messages",
  BypassSlowmode: "Bypass Slowmode",
  ManageMessages: "Manage Messages",
  ManageThreads: "Manage Threads",
  CreatePublicThreads: "Create Public Threads",
  CreatePrivateThreads: "Create Private Threads",
  ManageChannels: "Manage Channels",
  ManageRoles: "Manage Roles",
  ManageGuild: "Manage Server",
  ManageNicknames: "Manage Nicknames",
  ManageWebhooks: "Manage Webhooks",
  ManageGuildExpressions: "Manage Expressions",
  CreateGuildExpressions: "Create Expressions",
  ManageEvents: "Manage Events",
  CreateEvents: "Create Events",
  KickMembers: "Kick Members",
  BanMembers: "Ban Members",
  ModerateMembers: "Time Out Members",
  ViewAuditLog: "View Audit Log",
  ViewGuildInsights: "View Server Insights",
  ViewCreatorMonetizationAnalytics: "View Creator Monetization Analytics",
  ChangeNickname: "Change Nickname",
  CreateInstantInvite: "Create Invite",
  Connect: "Connect",
  Speak: "Speak",
  Stream: "Video",
  UseVAD: "Use Voice Activity",
  MuteMembers: "Mute Members",
  DeafenMembers: "Deafen Members",
  MoveMembers: "Move Members",
  PrioritySpeaker: "Priority Speaker",
  RequestToSpeak: "Request to Speak",
  UseSoundboard: "Use Soundboard",
  UseExternalSounds: "Use External Sounds",
  SetVoiceChannelStatus: "Set Voice Channel Status",
};

/** Permission flag names from a list of them (the field's choices), or text such as "Send Messages, manage roles" (older projects). */
function permissionList(given) {
  // Items with commas in them too (a text wired in becomes a list of one).
  const items = (Array.isArray(given) ? given : [given]).flatMap((s) => String(s ?? "").split(/[,\n]/));
  const wanted = items.map((s) => s.trim()).filter(Boolean);
  const squash = (s) => s.toLowerCase().replace(/[^a-z]/g, "");
  return wanted.map((w) => {
    const hit = Object.entries(PERMISSIONS).find(([flag, label]) => squash(flag) === squash(w) || squash(label) === squash(w));
    if (!hit) throw new Error(`Unknown permission "${w}". Known: ${Object.values(PERMISSIONS).join(", ")}`);
    return hit[0];
  });
}

const WHO = { everyone: "@everyone", target: "A role or member (connect it)" };
const MODES = { change: "Allow and deny", reset: "Back to the defaults (remove the override)" };

module.exports = {
  id: "discord.set_permissions",
  kind: "action",
  info: {
    name: "Set Channel Permissions",
    description: "Allows or denies permissions on one channel for a role or a member, such as giving a ticket's creator access.",
    author: "XC Team",
    version: "1.2.0",
  },
  search: {
    category: "roles",
    aliases: ["Permission overwrite", "Channel access"],
    tags: ["overwrite", "access", "private", "ticket"],
  },
  look: {
    icon: "shield",
  },
  requires: {
    permissions: ["ManageChannels", "ManageRoles"],
  },
  fields: {
    channel: { type: "discord.channel", pin: "only", required: true, description: "The channel." },
    who: { type: "select", pin: false, default: "target", choices: WHO, description: "Whose permissions change." },
    target: { type: "any", pin: "only", required: true, show: { who: ["target"] }, description: "A role, member or user (or an id)." },
    mode: { type: "select", pin: false, default: "change", choices: MODES, description: "Change permissions, or remove the override." },
    allow: { type: "multiselect", default: ["ViewChannel", "SendMessages"], choices: PERMISSIONS, show: { mode: ["change"] }, description: "Permissions to allow." },
    deny: { type: "multiselect", default: [], choices: PERMISSIONS, show: { mode: ["change"] }, description: "Permissions to deny." },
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
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    let id;
    if (f.who === "everyone") {
      id = c.guild.roles?.everyone?.id ?? c.guild.id;
    } else {
      const raw = f.target && typeof f.target === "object" ? (f.target.id ?? f.target.user?.id) : f.target;
      id = String(raw ?? "").trim().replace(/^<[@&!]*(\d+)>$/, "$1");
      if (!id || !/^\d{1,22}$/.test(id)) throw new Error("Connect a role, member or user (or give a valid id)");
    }
    if (f.mode === "reset") {
      await c.permissionOverwrites.delete(id, reason);
      return { channel: c };
    }
    const changes = {};
    for (const p of permissionList(f.allow)) changes[p] = true;
    for (const p of permissionList(f.deny)) changes[p] = false;
    await c.permissionOverwrites.edit(id, changes, { reason });
    return { channel: c };
  },
};
