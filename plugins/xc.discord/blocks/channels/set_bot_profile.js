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
    const me = ctx?.discord?.client?.user;
    if (!me) throw new Error("The bot isn't logged in yet");
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const mediaVal = (v) => {
      const s = String(v ?? "").trim();
      if (!s) return undefined;
      return s.toLowerCase() === "null" ? null : s;
    };
    if (f.scope === "server") {
      if (!f.server?.members?.editMe) throw new Error("Connect the server whose bot profile to change");
      const edit = { reason };
      const nick = String(f.nick ?? "").trim();
      if (nick) edit.nick = nick.toLowerCase() === "null" ? null : [...nick].slice(0, 32).join("");
      const avatar = mediaVal(f.avatar);
      if (avatar !== undefined) edit.avatar = avatar;
      const banner = mediaVal(f.banner);
      if (banner !== undefined) edit.banner = banner;
      const bio = String(f.bio ?? "").trim();
      if (bio) edit.bio = [...bio].slice(0, 190).join("");
      const member = Object.keys(edit).some((k) => k !== "reason") ? await f.server.members.editMe(edit) : (f.server.members.me ?? null);
      return { user: me, member };
    }
    const edit = {};
    const username = String(f.username ?? "").trim();
    if (username) {
      if ([...username].length < 2) throw new Error("Bot username must be between 2 and 32 characters");
      edit.username = [...username].slice(0, 32).join("");
    }
    const avatar = mediaVal(f.avatar);
    if (avatar !== undefined) edit.avatar = avatar;
    const banner = mediaVal(f.banner);
    if (banner !== undefined) edit.banner = banner;
    return { user: Object.keys(edit).length ? await me.edit(edit) : me, member: null };
  },
};
