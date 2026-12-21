const SCOPES = { global: "Global (every server)", server: "One server only" };

module.exports = {
  id: "discord.set_bot_profile",
  kind: "action",
  info: {
    name: "Set Bot Profile",
    description: "Changes the bot's username, avatar or banner globally, or its nickname, avatar, banner and bio in one server.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "bot",
    aliases: ["Bot avatar", "Bot name", "Per-server bot profile", "Bot bio"],
    tags: ["avatar", "rename bot", "username", "bio", "banner", "server profile"],
  },
  look: {
    icon: "bolt",
  },
  fields: {
    scope: { type: "select", pin: false, default: "global", choices: SCOPES, description: "Change the bot everywhere, or only in one server." },
    server: { type: "discord.guild", pin: "only", required: true, show: { scope: ["server"] }, description: "The server whose bot profile to change." },
    username: { type: "text", default: "", show: { scope: ["global"] }, description: "New global username. Empty keeps it." },
    nick: { type: "text", default: "", show: { scope: ["server"] }, label: "Nickname", description: "New server nickname. Empty keeps it." },
    avatar: { type: "text", default: "", label: "Avatar URL", description: "New avatar image URL (or null to clear in a server). Empty keeps it." },
    banner: { type: "text", default: "", label: "Banner URL", advanced: true, description: "New profile banner URL. Empty keeps it." },
    bio: { type: "textarea", default: "", show: { scope: ["server"] }, advanced: true, description: "Server-specific bot bio (up to 190 characters). Empty keeps it." },
    reason: { type: "text", default: "", show: { scope: ["server"] }, advanced: true, description: "Shown in the audit log." },
  },
  outputs: {
    user: { type: "discord.user", description: "The bot's user." },
    member: { type: "discord.member?", description: "The bot's server member (when changing one server)." },
  },
  async run({ fields: f, ctx }) {
    const me = ctx.discord.client.user;
    if (f.scope === "server") {
      if (!f.server?.members?.editMe) throw new Error("Connect the server whose bot profile to change");
      const edit = { reason: f.reason || undefined };
      if (f.nick) edit.nick = String(f.nick).slice(0, 32);
      if (f.avatar) edit.avatar = f.avatar === "null" ? null : f.avatar;
      if (f.banner) edit.banner = f.banner === "null" ? null : f.banner;
      if (f.bio) edit.bio = String(f.bio).slice(0, 190);
      const member = Object.keys(edit).some((k) => k !== "reason") ? await f.server.members.editMe(edit) : f.server.members.me;
      return { user: me, member };
    }
    const edit = {};
    if (f.username) edit.username = String(f.username).slice(0, 32);
    if (f.avatar) edit.avatar = f.avatar;
    if (f.banner) edit.banner = f.banner;
    return { user: Object.keys(edit).length ? await me.edit(edit) : me, member: null };
  },
};
