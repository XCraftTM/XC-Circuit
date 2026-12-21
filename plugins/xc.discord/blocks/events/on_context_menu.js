const TARGETS = { user: "A user (right-click a person)", message: "A message (right-click a message)" };
const CONTEXTS = { guild: "Servers", botDm: "DMs with the bot", privateChannel: "Group DMs and other DMs" };
const INSTALLS = { guild: "Added to a server", user: "Added to an account" };
const PERMISSIONS = {
  Administrator: "Administrator",
  ManageGuild: "Manage Server",
  ManageRoles: "Manage Roles",
  ManageChannels: "Manage Channels",
  KickMembers: "Kick Members",
  BanMembers: "Ban Members",
  ModerateMembers: "Time Out Members",
  ManageMessages: "Manage Messages",
  ManageNicknames: "Manage Nicknames",
  ManageWebhooks: "Manage Webhooks",
  ManageThreads: "Manage Threads",
  ManageEvents: "Manage Events",
  ManageGuildExpressions: "Manage Expressions",
  ViewAuditLog: "View Audit Log",
  MentionEveryone: "Mention Everyone",
  CreateInstantInvite: "Create Invite",
  ChangeNickname: "Change Nickname",
  ViewChannel: "View Channels",
  SendMessages: "Send Messages",
  PinMessages: "Pin Messages",
  BypassSlowmode: "Bypass Slowmode",
  MoveMembers: "Move Members",
  MuteMembers: "Mute Members",
  DeafenMembers: "Deafen Members",
  SetVoiceChannelStatus: "Set Voice Channel Status",
};

module.exports = {
  id: "discord.on_context_menu",
  kind: "event",
  info: {
    name: "Context Menu Used",
    description: "Adds an entry to Discord's right-click menu (Apps) for users or messages, and runs when someone uses it.",
    author: "XC Team",
    version: "1.2.0",
  },
  search: {
    category: "commands",
    aliases: ["Right-click", "App command"],
    tags: ["right-click", "apps", "user command", "message command"],
  },
  look: {
    icon: "pointer",
  },
  requires: {
    intents: ["Guilds"],
  },
  fields: {
    name: { type: "text", pin: false, template: false, required: true, default: "Report", description: "The menu entry's name (up to 32 characters, spaces allowed). Registered when the bot starts." },
    target: { type: "select", pin: false, default: "user", choices: TARGETS, description: "What the entry appears on." },
    contexts: { type: "multiselect", pin: false, default: ["guild"], choices: CONTEXTS, advanced: true, label: "Where it works", description: "Servers, DMs with the bot, or group/other DMs (user-installed apps)." },
    installs: { type: "multiselect", pin: false, default: [], choices: INSTALLS, advanced: true, label: "Install types", description: "How the app must be installed for this menu entry. Empty = Discord default (servers)." },
    permissions: { type: "multiselect", pin: false, default: [], choices: PERMISSIONS, advanced: true, label: "Required permissions", description: "Permissions a member needs to see and use this entry in a server. Empty = everyone." },
    nsfw: { type: "boolean", pin: false, default: false, advanced: true, label: "Age-restricted", description: "Only usable in age-restricted (NSFW) channels." },
  },
  outputs: {
    interaction: { type: "discord.interaction", description: "The menu use. Connect it to Send Message or Show Modal." },
    user: { type: "discord.user", description: "Who used the entry." },
    member: { type: "discord.member?", description: "Who used it, as a server member. Empty in DMs." },
    channel: { type: "discord.channel", description: "Where it was used." },
    server: { type: "discord.guild?", description: "The server it was used in. Empty in DMs." },
  },
  define({ values }) {
    if (values.target === "message") {
      return { outputs: { message: { type: "discord.message", description: "The message it was used on." }, author: { type: "discord.user", description: "Who wrote that message." } } };
    }
    return { outputs: { targetUser: { type: "discord.user", label: "Target user", description: "The user it was used on." }, targetMember: { type: "discord.member?", label: "Target member", description: "The same, as a server member. Empty in DMs." } } };
  },
  listen(ctx, emit) {
    const name = String(ctx.fields.name || "").trim().slice(0, 32);
    const onMessage = ctx.fields.target === "message";
    ctx.discord.client.on("interactionCreate", (interaction) => {
      if (!interaction.isContextMenuCommand() || interaction.commandName !== name) return;
      if (onMessage && interaction.isMessageContextMenuCommand()) {
        emit({ interaction, user: interaction.user, member: interaction.member ?? null, channel: interaction.channel, server: interaction.guild ?? null, message: interaction.targetMessage, author: interaction.targetMessage.author });
      } else if (!onMessage && interaction.isUserContextMenuCommand()) {
        emit({ interaction, user: interaction.user, member: interaction.member ?? null, channel: interaction.channel, server: interaction.guild ?? null, targetUser: interaction.targetUser, targetMember: interaction.targetMember ?? null });
      }
    });
  },
};
