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

const WHO = { member: "A member", bot: "The bot" };

module.exports = {
  id: "discord.check_permission",
  kind: "value",
  info: {
    name: "Check Permission",
    description: "Whether a member (or the bot) has a permission, in the server or in one channel.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "roles",
    aliases: ["Is admin", "Has permission"],
    tags: ["can", "allowed", "admin", "mod only"],
  },
  look: {
    icon: "shield",
  },
  fields: {
    who: { type: "select", pin: false, default: "member", choices: WHO, description: "Whose permission to check." },
    member: { type: "discord.member", pin: "only", required: true, show: { who: ["member"] }, description: "The member." },
    server: { type: "discord.guild?", pin: "only", show: { who: ["bot"] }, description: "The server (not needed when a channel is connected)." },
    permission: { type: "select", pin: false, default: "ManageMessages", choices: PERMISSIONS, description: "The permission." },
    channel: { type: "discord.channel?", pin: "only", description: "Check in this channel (its overrides count). Empty = the whole server." },
  },
  outputs: {
    result: { type: "boolean", description: "True when the permission is there. Administrators have every permission." },
  },
  async run({ fields: f, ctx }) {
    const { PermissionFlagsBits } = require("discord.js");
    const h = ctx?.discord?.helpers;
    let member;
    if (f.who === "bot") {
      const guild = f.channel?.guild ?? f.server;
      if (!guild || typeof guild !== "object") throw new Error("Connect a server or server channel to check the bot's permissions");
      member = h?.fetchMe
        ? await h.fetchMe(guild)
        : (guild.members?.me ?? (typeof guild.members?.fetchMe === "function" ? await guild.members.fetchMe().catch(() => null) : null));
      if (!member) throw new Error("Couldn't find the bot's member in that server");
    } else {
      if (!f.member || typeof f.member !== "object") throw new Error("Connect a member to check permissions for");
      if (!f.member.permissions && !f.member.guild) {
        throw new Error("Expected a server member, not a plain User (a DM has no member — use Find Member on a server first)");
      }
      member = f.member;
    }
    if (f.channel) {
      if (f.channel.type === 1 || f.channel.type === 3 || f.channel.isDMBased?.() || typeof f.channel.permissionsFor !== "function") {
        throw new Error("Permissions can only be checked in a server channel, not in a DM");
      }
    }
    const flag = PermissionFlagsBits[f.permission];
    if (flag === undefined) throw new Error(`Unknown permission "${f.permission}"`);
    const perms = f.channel ? f.channel.permissionsFor(member) : member.permissions;
    return { result: Boolean(perms && perms.has(flag)) };
  },
};
