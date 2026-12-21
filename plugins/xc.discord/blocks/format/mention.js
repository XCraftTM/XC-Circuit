const KINDS = { auto: "Detect it", user: "User", role: "Role", channel: "Channel", everyone: "@everyone", here: "@here" };

module.exports = {
  id: "discord.mention",
  kind: "value",
  info: {
    name: "Mention",
    description: "The text that pings someone, a role, @everyone or @here, or links a channel: <@id>, <@&id>, <#id>. A list mentions each. In a text, ${user} (or a role or channel) does the same.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "format",
    aliases: ["Ping user", "@user", "Ping role", "@everyone", "@here"],
    tags: ["ping", "tag", "@", "link channel"],
  },
  look: {
    icon: "user",
  },
  fields: {
    target: { type: "any", pin: true, default: "", description: "A user, member, role or channel, a list of them, or an id (typed or connected). Not needed for @everyone and @here." },
    kind: { type: "select", pin: false, default: "auto", choices: KINDS, description: "What it is, when only an id is given; or @everyone or @here." },
  },
  outputs: {
    text: { type: "text", description: "The mention." },
  },
  run({ fields: f }) {
    if (f.kind === "everyone" || f.kind === "here") return { text: `@${f.kind}` };
    const one = (t) => {
      if (t == null) return "";
      if (typeof t === "object") {
        const rawId = t.id ?? t.user?.id;
        if (rawId == null) return "";
        const id = String(rawId).trim();
        if (!/^\d+$/.test(id)) return "";
        let kind = f.kind;
        if (kind === "auto") {
          if ("hexColor" in t) kind = "role";
          else if (typeof t.isTextBased === "function" || "parentId" in t) kind = "channel";
          else kind = "user";
        }
        return kind === "role" ? `<@&${id}>` : kind === "channel" ? `<#${id}>` : `<@${id}>`;
      }
      const s = String(t).trim();
      if (!s) return "";
      const existing = /^<(@!?|@&|#)(\d+)>$/.exec(s);
      if (existing) {
        if (f.kind === "auto") return s;
        const id = existing[2];
        return f.kind === "role" ? `<@&${id}>` : f.kind === "channel" ? `<#${id}>` : `<@${id}>`;
      }
      const id = s.replace(/^<[@#&!]*|>$/g, "");
      if (!/^\d+$/.test(id)) return "";
      return f.kind === "role" ? `<@&${id}>` : f.kind === "channel" ? `<#${id}>` : `<@${id}>`;
    };
    const rawTargets = Array.isArray(f.target)
      ? f.target.flat(2)
      : f.target && typeof f.target === "object" && typeof f.target.values === "function"
        ? [...f.target.values()]
        : [f.target];
    const text = rawTargets.map(one).filter(Boolean).join(" ");
    if (!text) throw new Error("Mention needs a user, role or channel (or an id), or @everyone or @here");
    return { text };
  },
};
