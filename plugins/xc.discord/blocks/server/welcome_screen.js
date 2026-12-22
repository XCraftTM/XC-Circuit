const ACTIONS = { get: "Get it", set: "Change it" };

/** Custom Discord emoji (<a?:name:id>) -> its id, unicode emoji as-is. */
function parseEmoji(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return undefined;
  const custom = /^<a?:\w+:(\d+)>$/.exec(s);
  return custom ? custom[1] : s;
}

/** "channel id | description | emoji" lines or a list of { channel/channelId, description, emoji } objects. */
function parseChannels(raw) {
  if (Array.isArray(raw)) {
    return raw
      .flat(2)
      .filter((x) => x != null)
      .map((x) => {
        if (typeof x === "object") {
          const chRaw = x.channel && typeof x.channel === "object" ? x.channel.id : (x.channel ?? x.channelId ?? x.id ?? "");
          const ch = String(chRaw).replace(/[<#>]/g, "").trim();
          if (!ch) return null;
          const desc = [...(String(x.description ?? "").trim() || "Check out this channel")].slice(0, 50).join("");
          return { channel: ch, description: desc, emoji: parseEmoji(x.emoji) };
        }
        return parseChannels(String(x))[0] || null;
      })
      .filter(Boolean);
  }
  return String(raw || "")
    .split(/\r?\n/)
    .map((line) => line.split("|").map((s) => s.trim()))
    .filter(([channel]) => channel)
    .map(([channel, description = "", emoji = ""]) => {
      const ch = channel.replace(/[<#>]/g, "").trim();
      if (!ch) return null;
      const desc = [...(description.trim() || "Check out this channel")].slice(0, 50).join("");
      return { channel: ch, description: desc, emoji: parseEmoji(emoji) };
    })
    .filter(Boolean);
}

module.exports = {
  id: "discord.welcome_screen",
  kind: "action",
  info: {
    name: "Welcome Screen",
    description: "Reads or changes the welcome screen new members see in a Community server: its description and up to 5 recommended channels. The bot needs Manage Server.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "server",
    aliases: ["Server welcome screen", "Recommended channels"],
    tags: ["welcome", "community", "onboarding", "new members"],
  },
  look: {
    icon: "user-plus",
  },
  requires: {
    permissions: ["ManageGuild"],
  },
  fields: {
    action: { type: "select", pin: false, default: "get", choices: ACTIONS, description: "What to do." },
    server: { type: "discord.guild", pin: "only", required: true, description: "The server (it must be a Community server)." },
    enabled: { type: "boolean", pin: false, default: true, show: { action: ["set"] }, description: "Whether new members see it." },
    description: { type: "text", default: "", show: { action: ["set"] }, description: "The server description shown on it (up to 140 characters). Empty = keep." },
    channels: {
      type: "any",
      default: "",
      show: { action: ["set"] },
      placeholder: "123456789012345678 | Read the rules | 📜",
      description: "Up to 5 channels: one per line (channel id | what to do there | emoji), or a list of { channel, description, emoji } objects. Empty = keep.",
    },
  },
  outputs: {
    enabled: { type: "boolean", description: "Whether it is on." },
    description: { type: "text", description: "Its description." },
    channels: { type: "list<object>", description: "Each recommended channel: channelId, description, emoji." },
  },
  async run({ fields: f }) {
    const s = f.server;
    if (!s?.fetchWelcomeScreen) throw new Error("Connect a server");
    let screen;
    if (f.action === "set") {
      const edit = { enabled: Boolean(f.enabled) };
      const desc = String(f.description ?? "").trim();
      if (desc) edit.description = [...desc].slice(0, 140).join("");
      const channels = parseChannels(f.channels);
      if (channels.length) edit.welcomeChannels = channels.slice(0, 5);
      screen = await s.editWelcomeScreen(edit);
    } else {
      screen = await s.fetchWelcomeScreen();
    }
    return {
      enabled: Boolean(screen.enabled),
      description: screen.description ?? "",
      channels: [...screen.welcomeChannels.values()].map((c) => ({ channelId: c.channelId, description: c.description, emoji: c.emoji?.toString() ?? "" })),
    };
  },
};
