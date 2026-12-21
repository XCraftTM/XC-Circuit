module.exports = {
  id: "discord.delete_invite",
  kind: "action",
  info: {
    name: "Delete Invite",
    description: "Deletes an invite by its code or link, so it stops working. The bot needs Manage Server (or Manage Channels for the invite's channel).",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "server",
    aliases: ["Revoke invite", "Remove invite link"],
    tags: ["invite", "delete", "revoke", "link"],
  },
  look: {
    icon: "trash",
  },
  requires: {
    permissions: ["ManageChannels"],
  },
  fields: {
    code: { type: "text", default: "", label: "Invite", description: "The invite's code or link, such as discord.gg/abc123." },
    reason: { type: "text", template: true, default: "", description: "Shown in the audit log." },
  },
  outputs: {
    code: { type: "text", description: "The deleted invite's code." },
    uses: { type: "number", description: "How often it had been used, when known." },
  },
  async run({ fields: f, ctx }) {
    const code = String(f.code ?? "").trim().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^.*\//, "").trim();
    if (!code) throw new Error("Give the invite's code or link");
    const client = ctx?.discord?.client;
    if (typeof client?.fetchInvite !== "function") throw new Error("The bot isn't logged in yet");
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const invite = await client.fetchInvite(code);
    let uses = invite.uses;
    if (uses == null && typeof invite.guild?.invites?.fetch === "function") {
      const guildInvite = await invite.guild.invites.fetch(invite.code).catch(() => null);
      if (guildInvite?.uses != null) uses = guildInvite.uses;
    }
    await invite.delete(reason);
    return { code: invite.code, uses: uses ?? 0 };
  },
};
