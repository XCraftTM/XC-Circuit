const ACTIVITY = { Playing: "Playing", Watching: "Watching", Listening: "Listening to", Competing: "Competing in", Streaming: "Streaming", Custom: "Custom status", none: "No activity" };
const STATUS = { online: "Online", idle: "Idle", dnd: "Do not disturb", invisible: "Invisible" };

module.exports = {
  id: "discord.set_status",
  kind: "action",
  info: {
    name: "Set Bot Status",
    description: "Changes the bot's status and activity, such as “Watching 3 servers”.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "bot",
    aliases: ["Activity", "Presence", "Playing"],
    tags: ["presence", "activity", "playing"],
  },
  look: {
    icon: "bolt",
  },
  fields: {
    status: { type: "select", pin: false, default: "online", choices: STATUS, description: "Online, idle, do not disturb or invisible." },
    activity: { type: "select", pin: false, default: "Watching", choices: ACTIVITY, description: "The word shown before the text, such as Watching or Playing." },
    text: { type: "text", template: true, default: "the server", description: "The activity text. ${…} works." },
    url: { type: "text", default: "https://twitch.tv/", show: { activity: ["Streaming"] }, label: "Stream URL", description: "A Twitch or YouTube link (needed for the purple Streaming status)." },
    afk: { type: "boolean", default: false, advanced: true, label: "AFK", description: "Mark the bot as away from keyboard." },
  },
  run({ fields, ctx }) {
    const me = ctx?.discord?.client?.user;
    if (!me) throw new Error("The bot isn't logged in yet");
    const { ActivityType } = require("discord.js");
    const text = [...String(fields.text ?? "").trim()].slice(0, 128).join("");
    const activities = [];
    if (text && fields.activity !== "none") {
      const activity = { name: text, state: fields.activity === "Custom" ? text : undefined, type: ActivityType[fields.activity] };
      if (fields.activity === "Streaming") {
        const url = String(fields.url ?? "").trim();
        let valid = false;
        try {
          const parsed = new URL(url);
          const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
          const hasPath = parsed.pathname.replace(/^\/+|\/+$/g, "").length > 0 || parsed.search.length > 1;
          valid = (parsed.protocol === "https:" || parsed.protocol === "http:") &&
            hasPath &&
            (host === "twitch.tv" || host.endsWith(".twitch.tv") || host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be");
        } catch {}
        if (!valid) throw new Error("Streaming status needs a full Twitch or YouTube URL (such as https://twitch.tv/yourchannel)");
        activity.url = url;
      }
      activities.push(activity);
    }
    me.setPresence({
      status: fields.status || "online",
      afk: Boolean(fields.afk),
      activities,
    });
  },
};
