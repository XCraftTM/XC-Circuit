const KINDS = { user: "Person", role: "Role", channel: "Channel" };

module.exports = {
  id: "fluxer.mention",
  kind: "value",
  info: {
    name: "Mention",
    description: "Text that pings a person or role, or links a channel, in a message: <@id>, <@&id>, <#id>.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "format",
    aliases: ["Ping", "Tag", "@"],
  },
  look: {
    icon: "text",
  },
  fields: {
    target: { type: "any", pin: true, description: "A user, member, role or channel, or an id." },
    kind: { type: "select", pin: false, default: "user", choices: KINDS, label: "An id is a", description: "What a typed id stands for. Connected things know it themselves." },
  },
  outputs: {
    text: { type: "text", description: "The mention." },
  },
  run({ fields }) {
    const t = fields.target;
    let kind = fields.kind || "user";
    let id = "";
    if (t && typeof t === "object") {
      if (typeof t.isTextBased === "function" || (typeof t.type === "number" && t.author === undefined && t.username === undefined)) {
        kind = "channel";
      } else if (t.username !== undefined || t.user !== undefined) {
        kind = "user";
      } else if (t.position !== undefined && (t.guildId !== undefined || t.color !== undefined || t.hoist !== undefined)) {
        kind = "role";
      }
      id = t.id != null ? String(t.id).trim() : "";
    } else if (t != null && t !== "") {
      const s = String(t).trim();
      const userMention = /^<@!?(\d+)>$/.exec(s);
      const roleMention = /^<@&(\d+)>$/.exec(s);
      const chanMention = /^<#(\d+)>$/.exec(s);
      if (userMention) {
        kind = "user";
        id = userMention[1];
      } else if (roleMention) {
        kind = "role";
        id = roleMention[1];
      } else if (chanMention) {
        kind = "channel";
        id = chanMention[1];
      } else if (/^\d+$/.test(s)) {
        id = s;
      }
    }
    if (!id) throw new Error("Connect who or what to mention, or type a valid id");
    return { text: kind === "channel" ? `<#${id}>` : kind === "role" ? `<@&${id}>` : `<@${id}>` };
  },
};
