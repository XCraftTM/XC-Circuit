const ACTIONS = {
  kick: "Kick",
  ban: "Ban",
  tempban: "Ban for a while",
  unban: "Unban",
  timeout: "Time out",
  untimeout: "End the timeout",
};

module.exports = {
  id: "fluxer.moderate",
  kind: "action",
  info: {
    name: "Kick, Ban or Time Out",
    description: "Kicks, bans (also for a while), unbans or times out someone. The bot needs the permission for it and a higher role than theirs.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "moderation",
    aliases: ["Kick", "Ban", "Unban", "Timeout", "Mute", "Temp ban"],
  },
  look: {
    icon: "shield",
  },
  requires: {
    permissions: {
      action: {
        kick: ["KickMembers"],
        ban: ["BanMembers"],
        tempban: ["BanMembers"],
        unban: ["BanMembers"],
        timeout: ["ModerateMembers"],
        untimeout: ["ModerateMembers"],
      },
    },
  },
  fields: {
    action: { type: "select", pin: false, default: "kick", choices: ACTIONS, description: "What to do." },
    who: { type: "any", pin: true, required: true, description: "A member, a user, or their id or mention (<@id>)." },
    server: { type: "fluxer.server", pin: "only", description: "The server. Needed when Who is a user or an id." },
    reason: { type: "text", default: "", description: "Why, for the server's audit log." },
    minutes: { type: "number", default: 10, min: 1, label: "Minutes", show: { action: ["timeout", "tempban"] }, description: "How long, in minutes." },
    deleteDays: {
      type: "number",
      default: 0,
      min: 0,
      max: 7,
      advanced: true,
      label: "Delete messages (days)",
      show: { action: ["ban", "tempban"] },
      description: "Also delete their messages from this many past days (0 to 7).",
    },
  },
  async run({ fields, ctx }) {
    const reason = (typeof fields.reason === "object" ? "" : String(fields.reason ?? "")).trim() || undefined;
    const who = fields.who;
    const isPartial = Boolean(who && typeof who === "object" && (who.partial || /^_?PartialGuildMember$/.test(who.constructor?.name || "")));
    const isMember = Boolean(who && typeof who === "object" && who.roles && (who.guild || who.guildId) && !isPartial);
    const serverCandidate = fields.server ?? (who && typeof who === "object" ? who.guild ?? who.guildId : null);
    const userId = ctx.fluxer.id(who, "user");
    if (!userId) throw new Error("Connect who, or type their id");
    if (!serverCandidate) throw new Error("Connect the server too, when Who is a user or an id");
    const server = await ctx.fluxer.server(serverCandidate);
    const rawMin = typeof fields.minutes === "object" ? NaN : Number(fields.minutes);
    const minutes = Number.isFinite(rawMin) && rawMin > 0 ? Math.max(1, rawMin) : 1;
    const rawDays = fields.deleteDays === "" || fields.deleteDays == null || typeof fields.deleteDays === "object" ? NaN : Number(fields.deleteDays);
    const deleteMessageDays = Number.isFinite(rawDays) ? Math.min(7, Math.max(0, Math.round(rawDays))) || undefined : undefined;
    const resolveMember = async () => {
      if (isMember) return who;
      if (typeof server.fetchMember !== "function") throw new Error("Connect a valid server");
      const m = await server.fetchMember(userId);
      if (!m) throw new Error(`No member found with the id "${userId}" in this server`);
      return m;
    };
    switch (fields.action) {
      case "ban":
        if (typeof server.ban !== "function") throw new Error("Connect a valid server");
        return void (await server.ban(userId, { reason, deleteMessageDays }));
      case "tempban":
        if (typeof server.ban !== "function") throw new Error("Connect a valid server");
        return void (await server.ban(userId, { reason, deleteMessageDays, banDurationSeconds: Math.round(minutes * 60) }));
      case "unban":
        if (typeof server.unban !== "function") throw new Error("Connect a valid server");
        return void (await server.unban(userId, reason));
      case "timeout":
      case "untimeout": {
        const member = await resolveMember();
        if (typeof member.timeout !== "function") throw new Error("Can't time out this member");
        return void (await member.timeout(fields.action === "timeout" ? minutes * 60_000 : null, reason));
      }
      case "kick": {
        const member = await resolveMember();
        if (typeof member.kick !== "function") throw new Error("Can't kick this member");
        return void (await member.kick(reason));
      }
      default:
        throw new Error(`Unknown moderation action "${fields.action}"`);
    }
  },
};
