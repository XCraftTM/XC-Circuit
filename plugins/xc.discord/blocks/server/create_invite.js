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
  async run({ fields: f, ctx }) {
    if (!f.channel || typeof f.channel !== "object") {
      throw new Error("Connect a channel to create an invite for (the channel input was empty).");
    }
    if (typeof f.channel.createInvite !== "function") {
      const name = f.channel.name ? `"${f.channel.name}"` : "this channel";
      throw new Error(`Can't create an invite for ${name}: Discord only allows invites on text, voice, announcement, stage, forum or media channels (not categories or threads).`);
    }
    const h = ctx?.discord?.helpers;
    const clampInt = h?.clampInt || ((v, min, max, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fb;
    });
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const rawHours = f.hours === "" || f.hours == null || typeof f.hours === "boolean" ? 24 : Number(f.hours);
    const maxAge = Number.isFinite(rawHours) ? Math.min(604800, Math.max(0, Math.round(rawHours * 3600))) : 86400;
    const maxUses = clampInt(f.uses, 0, 100, 0);
    const opts = {
      maxAge,
      maxUses,
      temporary: Boolean(f.temporary),
      unique: Boolean(f.unique),
      reason,
    };
    const roleIds = (f.roles || [])
      .flat()
      .filter(Boolean)
      .map((r) => (typeof r === "object" ? r.id : String(r).trim().replace(/^<@&(\d+)>$/, "$1")))
      .filter(Boolean);
    if (roleIds.length) opts.roles = roleIds;
    const users = String(f.targetUsers || "")
      .split(/[\s,]+/)
      .map((s) => s.trim().replace(/^<@!?(\d+)>$/, "$1"))
      .filter((s) => /^\d+$/.test(s));
    if (users.length) opts.targetUsersFile = Buffer.from(users.join("\n"), "utf8");
    if (f.guest) {
      if (f.channel.type !== undefined && f.channel.type !== 2 && f.channel.type !== 13) {
        throw new Error("Guest invites can only be created for voice or stage channels.");
      }
      let d = {};
      try { d = require("discord.js"); } catch {}
      const { Invite, InviteFlags, Routes } = d;
      const flagBit = InviteFlags?.IsGuestInvite ?? 1;
      if (typeof f.channel.client?.rest?.post === "function" && f.channel.id) {
        const body = {
          max_age: opts.maxAge,
          max_uses: opts.maxUses,
          temporary: opts.temporary,
          unique: opts.unique,
          flags: flagBit,
        };
        if (roleIds.length) body.role_ids = roleIds;
        const files = opts.targetUsersFile
          ? [{ key: "target_users_file", data: opts.targetUsersFile, name: "users.csv", contentType: "text/csv" }]
          : [];
        const route = Routes?.channelInvites ? Routes.channelInvites(f.channel.id) : `/channels/${f.channel.id}/invites`;
        const raw = await f.channel.client.rest.post(route, { body, reason, files });
        let invite = null;
        try {
          if (Invite && f.channel.client?.guilds) invite = new Invite(f.channel.client, raw);
        } catch {}
        if (!invite) invite = { ...raw, code: raw.code, url: raw.url ?? (raw.code ? `https://discord.gg/${raw.code}` : "") };
        return { url: invite.url, code: invite.code, invite };
      }
      opts.flags = [flagBit];
    }
    const invite = await f.channel.createInvite(opts);
    return { url: invite.url, code: invite.code, invite };
  },
};
