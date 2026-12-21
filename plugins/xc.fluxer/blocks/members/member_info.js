module.exports = {
  id: "fluxer.member_info",
  kind: "action",
  info: {
    name: "Member Info",
    description: "A member's name in the server, roles, join date and picture.",
    author: "XC Team",
    version: "2.0.0",
  },
  search: {
    category: "members",
    aliases: ["Nickname", "Joined at", "Member roles", "Avatar"],
  },
  look: {
    icon: "user",
  },
  fields: {
    member: { type: "fluxer.member", pin: "only", required: true, description: "The member." },
  },
  outputs: {
    name: { type: "text", description: "The name shown in the server: nickname, else display name, else username." },
    nickname: { type: "text", description: "Their nickname in this server. Empty when they have none." },
    user: { type: "fluxer.user", description: "Their account." },
    id: { type: "text", description: "Their id." },
    roles: { type: "list<text>", label: "Role ids", description: "The ids of their roles." },
    joinedAt: { type: "date?", label: "Joined at", description: "When they joined the server." },
    timedOutUntil: { type: "date?", label: "Timed out until", description: "When their timeout ends. Empty when they aren't timed out." },
    avatar: { type: "text", description: "Their picture's web address." },
    server: { type: "fluxer.server", description: "The server." },
    mention: { type: "text", description: "<@id>, which pings them in a message." },
  },
  run({ fields }) {
    const m = fields.member;
    if (!m || typeof m !== "object" || typeof m.isTextBased === "function" || typeof m.fetchRoles === "function" || m.author !== undefined || m.hoist !== undefined) {
      throw new Error("Connect the member");
    }
    const until = m.communicationDisabledUntil;
    const untilDate = until ? new Date(until) : null;
    const timedOutUntil = untilDate && !Number.isNaN(untilDate.getTime()) && untilDate > new Date() ? until : null;
    const roles = m.roles?.roleIds
      ? [...m.roles.roleIds].map(String)
      : m.roles?.cache && typeof m.roles.cache.keys === "function"
        ? [...m.roles.cache.keys()].map(String)
        : Array.isArray(m.roles)
          ? m.roles.map((r) => String(r?.id ?? r))
          : [];
    const nick = m.nick ?? m.nickname ?? "";
    const id = m.id != null ? String(m.id) : "";
    return {
      name: String(m.displayName ?? (nick || m.user?.globalName || m.user?.username || "")),
      nickname: String(nick),
      user: m.user ?? null,
      id,
      roles,
      joinedAt: m.joinedAt ?? null,
      timedOutUntil,
      avatar: m.displayAvatarURL?.() ?? m.user?.displayAvatarURL?.() ?? "",
      server: m.guild ?? null,
      mention: id ? `<@${id}>` : "",
    };
  },
};
