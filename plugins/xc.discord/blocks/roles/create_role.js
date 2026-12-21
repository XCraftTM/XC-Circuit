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

/** A colour as a number: hex such as #FF5CA8 or FF5CA8 (#F5A, F5A), or a number. Empty: undefined. */
function hexColor(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v & 0xffffff;
  const s = String(v ?? "").trim().replace(/^#/, "");
  if (!s) return undefined;
  if (/^[0-9a-f]{6}$/i.test(s)) return parseInt(s, 16);
  if (/^[0-9a-f]{3}$/i.test(s)) return parseInt(s.replace(/./g, "$&$&"), 16);
  throw new Error(`"${String(v).trim()}" isn't a hex color: use one such as #FF5CA8 or FF5CA8`);
}

module.exports = {
  id: "discord.create_role",
  kind: "action",
  info: {
    name: "Create Role",
    description: "Makes a new role in a server. The bot needs Manage Roles.",
    author: "XC Team",
    version: "1.2.0",
  },
  search: {
    category: "roles",
    aliases: ["New role"],
    tags: ["new role", "rank"],
  },
  look: {
    icon: "tag",
  },
  requires: {
    permissions: ["ManageRoles"],
  },
  fields: {
    server: { type: "discord.guild", pin: "only", required: true, description: "Where to create it." },
    name: { type: "text", required: true, default: "New role", description: "The role's name." },
    color: { type: "color", default: "#99AAB5", description: "The name color in the member list: picked, or a hex color (#FF5CA8 or FF5CA8) from an input or ${…}." },
    color2: { type: "text", default: "", advanced: true, label: "Second color (gradient)", description: "Optional second hex color for an enhanced role gradient (requires server perk). Empty = single color." },
    holographic: { type: "boolean", default: false, advanced: true, label: "Holographic style", description: "Use Discord's holographic role style instead of custom colors (requires server perk)." },
    hoist: { type: "boolean", default: false, label: "Show separately", description: "List its members in their own group." },
    mentionable: { type: "boolean", default: false, description: "Anyone can @mention it." },
    permissions: { type: "multiselect", default: [], choices: PERMISSIONS, description: "What the role may do. None picked: nothing beyond @everyone." },
    emoji: { type: "text", default: "", advanced: true, label: "Icon emoji", description: "An emoji shown next to members' names (needs boost level 2)." },
    position: { type: "number", default: 0, min: 0, step: 1, advanced: true, description: "Its place in the role list (0 = just above @everyone)." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  outputs: {
    role: { type: "discord.role", description: "The new role." },
  },
  async run({ fields: f, ctx }) {
    if (!f.server?.roles?.create) throw new Error("Connect a server");
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const primary = hexColor(f.color);
    const secondary = hexColor(f.color2);
    const name = String(f.name ?? "").trim() || "New role";
    const pos = f.position === "" || f.position == null || typeof f.position === "boolean" ? NaN : Number(f.position);
    const opts = {
      name: [...name].slice(0, 100).join(""),
      hoist: Boolean(f.hoist),
      mentionable: Boolean(f.mentionable),
      permissions: permissionList(f.permissions),
      unicodeEmoji: String(f.emoji ?? "").trim() || undefined,
      position: Number.isFinite(pos) && pos > 0 ? Math.floor(pos) : undefined,
      reason,
    };
    if (f.holographic) {
      opts.colors = { primaryColor: 11127295, secondaryColor: 16759788, tertiaryColor: 16761760 };
    } else if (secondary !== undefined) {
      opts.colors = { primaryColor: primary ?? 0, secondaryColor: secondary };
    } else if (primary !== undefined) {
      opts.color = primary;
    }
    const role = await f.server.roles.create(opts);
    return { role };
  },
};
