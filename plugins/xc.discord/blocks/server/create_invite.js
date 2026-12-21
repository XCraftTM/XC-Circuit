module.exports = {
  id: "discord.create_invite",
  kind: "action",
  info: {
    name: "Create Invite",
    description: "Makes an invite link to a channel (with optional auto-assigned roles, guest mode or target user restrictions).",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "server",
    aliases: ["Invite link", "Guest invite"],
    tags: ["invite link", "join link", "guest", "roles"],
  },
  look: {
    icon: "user-plus",
  },
  requires: {
    permissions: ["CreateInstantInvite"],
  },
  fields: {
    channel: { type: "discord.channel", pin: "only", required: true, description: "Where the invite leads." },
    hours: { type: "number", default: 24, min: 0, max: 168, description: "How long it works. 0 = forever." },
    uses: { type: "number", default: 0, min: 0, max: 100, step: 1, label: "Max uses", description: "0 = unlimited." },
    temporary: { type: "boolean", default: false, advanced: true, description: "Members who joined with it are removed when they go offline (unless given a role)." },
    unique: { type: "boolean", default: true, advanced: true, description: "Always make a new link instead of reusing a similar one." },
    roles: { type: "list<discord.role>", pin: "only", multi: true, advanced: true, label: "Assign roles", description: "Roles automatically given to anyone joining through this invite (needs Manage Roles)." },
    guest: { type: "boolean", default: false, advanced: true, label: "Guest invite", description: "Voice-channel guest invite (temporary access to that voice channel only)." },
    targetUsers: { type: "text", default: "", advanced: true, label: "Allowed user ids", description: "Optional comma-separated user ids allowed to redeem this invite." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  outputs: {
    url: { type: "text", description: "The invite link." },
    code: { type: "text", description: "Its code." },
    invite: { type: "discord.invite", description: "The invite itself: its uses, expiry and more." },
  },
  async run({ fields: f }) {
    if (!f.channel) {
      throw new Error("Connect a channel to create an invite for (the channel input was empty).");
    }
    if (typeof f.channel.createInvite !== "function") {
      const name = f.channel.name ? `"${f.channel.name}"` : "this channel";
      throw new Error(`Can't create an invite for ${name}: Discord only allows invites on text, voice, announcement, stage, forum or media channels (not categories or threads).`);
    }
    const opts = {
      maxAge: Math.round((f.hours || 0) * 3600),
      maxUses: Math.floor(f.uses || 0),
      temporary: Boolean(f.temporary),
      unique: Boolean(f.unique),
      reason: f.reason || undefined,
    };
    const roleIds = (f.roles || []).flat().filter(Boolean).map((r) => (typeof r === "object" ? r.id : String(r))).filter(Boolean);
    if (roleIds.length) opts.roleIds = roleIds;
    if (f.guest) {
      const { InviteFlags } = require("discord.js");
      opts.flags = [InviteFlags?.IsGuestInvite ?? 1];
    }
    const users = String(f.targetUsers || "").split(/[\s,]+/).map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
    if (users.length) opts.targetUsersFile = Buffer.from(users.join("\n"), "utf8");
    const invite = await f.channel.createInvite(opts);
    return { url: invite.url, code: invite.code, invite };
  },
};
