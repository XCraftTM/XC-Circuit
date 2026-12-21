const LEVELS = { keep: "Keep as is", "0": "None", "1": "Low (verified email)", "2": "Medium (5 minutes on Discord)", "3": "High (10 minutes in the server)", "4": "Highest (verified phone)" };

module.exports = {
  id: "discord.edit_server",
  kind: "action",
  info: {
    name: "Edit Server",
    description: "Changes the server's name, icon, banner, description, system channel or verification level. Empty fields stay as they are. The bot needs Manage Server.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "server",
    aliases: ["Guild settings"],
    tags: ["guild settings", "rename server", "icon"],
  },
  look: {
    icon: "layers",
  },
  requires: {
    permissions: ["ManageGuild"],
  },
  fields: {
    server: { type: "discord.guild", pin: "only", required: true, description: "The server." },
    name: { type: "text", default: "", description: "New name." },
    description: { type: "text", default: "", description: "New description (community servers)." },
    icon: { type: "text", default: "", label: "Icon URL", description: "New icon image." },
    banner: { type: "text", default: "", advanced: true, label: "Banner URL", description: "New banner (needs boosts)." },
    systemChannel: { type: "discord.channel?", pin: "only", label: "System channel", description: "Where join messages go." },
    verification: { type: "select", pin: false, default: "keep", choices: LEVELS, advanced: true, label: "Verification level", description: "What new members must have before they can write." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  outputs: {
    server: { type: "discord.guild", description: "The changed server." },
  },
  async run({ fields: f, ctx }) {
    if (typeof f.server?.edit !== "function") throw new Error("Connect a server");
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const edit = { reason };
    const name = String(f.name ?? "").trim();
    if (name) {
      if ([...name].length < 2) throw new Error("Server name must be between 2 and 100 characters");
      edit.name = [...name].slice(0, 100).join("");
    }
    const desc = String(f.description ?? "").trim();
    if (desc) edit.description = [...desc].slice(0, 120).join("");
    const icon = String(f.icon ?? "").trim();
    if (icon) edit.icon = icon.toLowerCase() === "null" ? null : icon;
    const banner = String(f.banner ?? "").trim();
    if (banner) edit.banner = banner.toLowerCase() === "null" ? null : banner;
    if (f.systemChannel) {
      if (f.systemChannel.type !== undefined && f.systemChannel.type !== 0) {
        throw new Error("System channel must be a server text channel");
      }
      edit.systemChannel = f.systemChannel;
    }
    if (f.verification !== "keep" && f.verification != null && f.verification !== "" && Number.isFinite(Number(f.verification))) {
      edit.verificationLevel = Number(f.verification);
    }
    return { server: await f.server.edit(edit) };
  },
};
