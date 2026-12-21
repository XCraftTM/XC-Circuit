const NON_INVITABLE = new Set([1, 3, 4, 10, 11, 12, 998, 999]);

module.exports = {
  id: "fluxer.create_invite",
  kind: "action",
  info: {
    name: "Create Invite",
    description: "Makes an invite link to a channel's server.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "channels",
    aliases: ["Invite link", "Invite"],
  },
  look: {
    icon: "user-plus",
  },
  requires: {
    permissions: ["CreateInstantInvite"],
  },
  fields: {
    channel: { type: "fluxer.channel", pin: "only", required: true, description: "The channel people land in." },
    hours: { type: "number", default: 24, min: 0, description: "How long it works, in hours. 0 = forever." },
    uses: { type: "number", default: 0, min: 0, description: "How many people can use it. 0 = no limit." },
  },
  outputs: {
    url: { type: "text", label: "Link", description: "The invite link." },
    code: { type: "text", description: "The invite's code." },
  },
  async run({ fields, ctx }) {
    const channel = await ctx.fluxer.channel(fields.channel);
    if (channel.type != null && NON_INVITABLE.has(Number(channel.type))) {
      throw new Error("Invites can't be made for direct messages, categories, threads or link channels");
    }
    if (typeof channel.createInvite !== "function") throw new Error("Invites can only be made for server channels");
    const rawHours = fields.hours === "" || fields.hours == null ? NaN : Number(fields.hours);
    const hours = Number.isFinite(rawHours) ? Math.max(0, rawHours) : 24;
    const rawUses = fields.uses === "" || fields.uses == null ? NaN : Number(fields.uses);
    const uses = Number.isFinite(rawUses) ? Math.max(0, Math.round(rawUses)) : 0;
    const invite = await channel.createInvite({ maxAge: Math.round(hours * 3600), maxUses: uses });
    return { url: String(invite?.url ?? ""), code: String(invite?.code ?? "") };
  },
};
