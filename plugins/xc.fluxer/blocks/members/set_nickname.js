module.exports = {
  id: "fluxer.set_nickname",
  kind: "action",
  info: {
    name: "Set Nickname",
    description: "Changes a member's nickname in the server, or removes it.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "members",
    aliases: ["Nickname", "Rename member"],
  },
  look: {
    icon: "user",
  },
  requires: {
    permissions: ["ManageNicknames"],
  },
  fields: {
    member: { type: "fluxer.member", pin: "only", required: true, description: "Who." },
    nickname: { type: "text", default: "", description: "The new nickname (up to 32 characters). Empty removes it." },
  },
  async run({ fields }) {
    const m = fields.member;
    const isMember =
      m &&
      typeof m === "object" &&
      typeof m.edit === "function" &&
      (m.roles !== undefined || m.user !== undefined || m.nick !== undefined || /^_?(Partial)?GuildMember$/.test(m.constructor?.name || "")) &&
      typeof m.isTextBased !== "function" &&
      typeof m.fetchRoles !== "function" &&
      m.author === undefined;
    if (!isMember) throw new Error("Connect a member");
    const nick = String(fields.nickname ?? "").trim().slice(0, 32);
    await m.edit({ nick: nick || null });
  },
};
