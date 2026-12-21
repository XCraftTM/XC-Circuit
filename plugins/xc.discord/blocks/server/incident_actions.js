const MODES = {
  keep: "Keep as is",
  pause: "Pause (anti-raid)",
  resume: "Resume (allow again)",
};

module.exports = {
  id: "discord.incident_actions",
  kind: "action",
  info: {
    name: "Server Security Pause",
    description: "Pauses or resumes server invites and member direct messages during a raid (up to 24 hours). The bot needs Manage Server.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "moderation",
    aliases: ["Anti-raid", "Incident actions", "Pause invites", "Pause DMs", "Lockdown"],
    tags: ["raid", "security", "invites", "dm", "pause", "lockdown"],
  },
  look: {
    icon: "shield",
  },
  requires: {
    permissions: ["ManageGuild"],
  },
  fields: {
    server: { type: "discord.guild", pin: "only", required: true, description: "The server." },
    invites: { type: "select", pin: false, default: "pause", choices: MODES, label: "Server invites", description: "Pause or resume invite links." },
    dms: { type: "select", pin: false, default: "keep", choices: MODES, label: "Direct messages", description: "Pause or resume DMs between server members." },
    minutes: { type: "number", default: 60, min: 1, max: 1440, step: 1, label: "Pause for (minutes)", description: "How long the pause lasts (1 minute to 24 hours)." },
  },
  outputs: {
    invitesDisabledUntil: { type: "date?", label: "Invites paused until", description: "When invites turn back on (empty if active)." },
    dmsDisabledUntil: { type: "date?", label: "DMs paused until", description: "When DMs turn back on (empty if active)." },
  },
  async run({ fields: f }) {
    if (!f.server) throw new Error("Connect a server");
    const mins = Math.min(1440, Math.max(1, Number(f.minutes) || 60));
    const until = new Date(Date.now() + mins * 60_000);
    const body = {};
    if (f.invites === "pause") body.invitesDisabledUntil = until;
    else if (f.invites === "resume") body.invitesDisabledUntil = null;
    if (f.dms === "pause") body.dmsDisabledUntil = until;
    else if (f.dms === "resume") body.dmsDisabledUntil = null;
    const res = typeof f.server.setIncidentActions === "function" ? await f.server.setIncidentActions(body) : null;
    return {
      invitesDisabledUntil: res?.invitesDisabledUntil ?? (f.invites === "pause" ? until : null),
      dmsDisabledUntil: res?.dmsDisabledUntil ?? (f.dms === "pause" ? until : null),
    };
  },
};
