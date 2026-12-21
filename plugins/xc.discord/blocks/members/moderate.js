const ACTIONS = {
  timeout: "Time out",
  untimeout: "Remove time out",
  kick: "Kick",
  ban: "Ban",
  unban: "Unban (by user id)",
  banId: "Ban by user id (also people not in the server)",
  removeRole: "Remove role",
  nickname: "Change nickname",
};

module.exports = {
  id: "discord.moderate",
  kind: "action",
  info: {
    name: "Moderate Member",
    description: "Times out, kicks, bans or unbans a member, removes a role or changes a nickname. The bot needs the matching permission.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "moderation",
    aliases: ["Ban", "Kick", "Timeout", "Mute", "Unban"],
    tags: ["kick", "ban", "mute", "timeout", "role", "nickname"],
  },
  look: {
    icon: "shield",
  },
  requires: {
    permissions: {
      action: {
        timeout: ["ModerateMembers"],
        untimeout: ["ModerateMembers"],
        kick: ["KickMembers"],
        ban: ["BanMembers"],
        unban: ["BanMembers"],
        banId: ["BanMembers"],
        removeRole: ["ManageRoles"],
        nickname: ["ManageNicknames"],
      },
    },
  },
  fields: {
    action: { type: "select", pin: false, default: "timeout", choices: ACTIONS, description: "What happens to the member: time out, kick, ban, unban or remove a role." },
    member: { type: "discord.member", pin: "only", required: true, description: "Who to moderate.", show: { action: ["timeout", "untimeout", "kick", "ban", "removeRole", "nickname"] } },
    server: { type: "discord.guild", pin: "only", description: "The server to ban or unban in.", show: { action: ["unban", "banId"] } },
    userId: { type: "text", default: "", label: "User id", show: { action: ["unban", "banId"] }, description: "The user's id (banned people aren't members)." },
    minutes: { type: "number", default: 10, min: 1, description: "How long the time out lasts.", show: { action: ["timeout"] } },
    roleId: { type: "text", default: "", pick: "role", label: "Role id", show: { action: ["removeRole"] }, description: "The id of the role to take away." },
    nickname: { type: "text", template: true, default: "", description: "Empty resets it.", show: { action: ["nickname"] } },
    deleteDays: { type: "number", default: 0, min: 0, max: 7, label: "Delete messages (days)", show: { action: ["ban", "banId"] }, description: "Also delete their messages from this many past days (0 to 7)." },
    reason: { type: "text", template: true, default: "", description: "Shown in the audit log." },
  },
  async run({ fields: f, ctx }) {
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const needMember = () => {
      if (!f.member || typeof f.member !== "object") throw new Error("Connect a server member to moderate");
      if (!f.member.guild && !f.member.roles && !f.member.kick) {
        throw new Error("Expected a server member, not a plain User (a DM has no member — use Find Member on a server first)");
      }
      return f.member;
    };
    const deleteMessageSeconds = () => {
      const raw = f.deleteDays === "" || f.deleteDays == null || typeof f.deleteDays === "boolean" ? 0 : Number(f.deleteDays);
      const days = Number.isFinite(raw) ? Math.min(7, Math.max(0, raw)) : 0;
      return Math.round(days * 86400);
    };
    const parseUserId = () => {
      const raw = f.userId && typeof f.userId === "object" ? (f.userId.id ?? f.userId.user?.id) : f.userId;
      const id = String(raw ?? "").trim().replace(/^<@!?(\d+)>$/, "$1");
      if (!id || !/^\d{1,22}$/.test(id)) throw new Error("Give a valid user id");
      return id;
    };
    switch (f.action) {
      case "timeout": {
        const m = needMember();
        const rawMins = f.minutes === "" || f.minutes == null || typeof f.minutes === "boolean" ? NaN : Number(f.minutes);
        if (!Number.isFinite(rawMins) || rawMins <= 0) {
          throw new Error("Timeout length must be greater than 0 minutes (up to 40320 minutes / 28 days)");
        }
        const mins = Math.min(40320, rawMins);
        return void (await m.timeout(Math.round(mins * 60000), reason));
      }
      case "untimeout":
        return void (await needMember().timeout(null, reason));
      case "kick":
        return void (await needMember().kick(reason));
      case "ban":
        return void (await needMember().ban({ reason, deleteMessageSeconds: deleteMessageSeconds() }));
      case "banId": {
        if (!f.server?.members?.ban) throw new Error("Connect a server");
        return void (await f.server.members.ban(parseUserId(), { reason, deleteMessageSeconds: deleteMessageSeconds() }));
      }
      case "unban": {
        if (!f.server?.members?.unban) throw new Error("Connect a server");
        return void (await f.server.members.unban(parseUserId(), reason));
      }
      case "removeRole": {
        const m = needMember();
        const rawRole = f.roleId && typeof f.roleId === "object" ? f.roleId.id : f.roleId;
        const roleId = String(rawRole ?? "").trim().replace(/^<@&(\d+)>$/, "$1");
        if (!roleId) throw new Error("Give a role or role id to remove");
        return void (await m.roles.remove(roleId, reason));
      }
      case "nickname": {
        const m = needMember();
        const rawNick = String(f.nickname ?? "").trim();
        return void (await m.setNickname(rawNick ? [...rawNick].slice(0, 32).join("") : null, reason));
      }
      default:
        throw new Error(`Unknown moderation action "${f.action}"`);
    }
  },
};
