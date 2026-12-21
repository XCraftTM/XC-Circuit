const WHEN = { create: "Created", delete: "Deleted" };

module.exports = {
  id: "fluxer.on_invite_event",
  kind: "event",
  info: {
    name: "Invite Created or Deleted",
    description: "Runs when someone makes an invite link to a server, or one is deleted.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "server",
    aliases: ["On invite", "Invite created", "Invite log"],
  },
  look: {
    icon: "user-plus",
  },
  fields: {
    when: { type: "select", pin: false, default: "create", choices: WHEN, label: "When", description: "New or deleted invites." },
  },
  outputs: {
    invite: { type: "fluxer.invite?", description: "The new invite. Empty for deleted ones." },
    inviter: { type: "fluxer.user?", description: "Who made it (for new invites)." },
    server: { type: "fluxer.server?", description: "The server the invite is for." },
    code: { type: "text", description: "The invite's code." },
    channelId: { type: "text", label: "Channel id", description: "The channel it leads to." },
    serverId: { type: "text", label: "Server id", description: "The server." },
  },
  listen(ctx, emit) {
    const client = ctx.fluxer.client;
    const send = emit;
    emit = (o) => send({ ...o, server: o.server ?? ((o.serverId && client.guilds?.get?.(String(o.serverId))) || null) });
    if (ctx.fields.when === "delete") {
      client.on("inviteDelete", (p) => {
        if (!p) return;
        emit({
          invite: null,
          code: String(p?.code ?? ""),
          inviter: null,
          channelId: String(p?.channelId ?? p?.channel_id ?? p?.channelSnapshot?.id ?? p?.channel?.id ?? ""),
          serverId: String(p?.guildId ?? p?.guild_id ?? p?.guildSnapshot?.id ?? p?.guild?.id ?? ""),
          server: p?.guild ?? null,
        });
      });
    } else {
      client.on("inviteCreate", (invite) => {
        if (!invite) return;
        emit({
          invite,
          code: String(invite.code ?? ""),
          inviter: invite.inviter ?? null,
          channelId: String(invite.channelId ?? invite.channel_id ?? invite.channelSnapshot?.id ?? invite.channel?.id ?? ""),
          serverId: String(invite.guildId ?? invite.guild_id ?? invite.guildSnapshot?.id ?? invite.guild?.id ?? ""),
          server: invite.guild ?? null,
        });
      });
    }
  },
};
