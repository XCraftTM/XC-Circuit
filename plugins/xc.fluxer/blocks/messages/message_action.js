const ACTIONS = {
  delete: "Delete it",
  react: "Add a reaction",
  unreact: "Remove the bot's reaction",
  clearReactions: "Remove all reactions",
  pin: "Pin it",
  unpin: "Unpin it",
  crosspost: "Publish (crosspost announcement)",
};

module.exports = {
  id: "fluxer.message_action",
  kind: "action",
  info: {
    name: "Change Message",
    description: "Deletes, pins, unpins or publishes (crossposts) a message, or adds and removes reactions.",
    author: "XC Team",
    version: "1.2.0",
  },
  search: {
    category: "messages",
    aliases: ["Delete message", "Add reaction", "React", "Pin message", "Unpin", "Crosspost", "Publish announcement"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: {
      action: {
        delete: ["ManageMessages"],
        react: ["AddReactions", "ReadMessageHistory"],
        clearReactions: ["ManageMessages"],
        pin: ["PinMessages"],
        unpin: ["PinMessages"],
        crosspost: ["SendMessages"],
      },
    },
  },
  fields: {
    message: { type: "fluxer.message", pin: "only", required: true, description: "The message." },
    action: { type: "select", pin: false, default: "delete", choices: ACTIONS, description: "What to do with it." },
    emoji: {
      type: "any",
      default: "👍",
      show: { action: ["react", "unreact"] },
      description: "One emoji (👍 or <:name:id>), several separated by commas/lines, or a list of emojis.",
    },
    reason: { type: "text", default: "", advanced: true, show: { action: ["delete"] }, description: "Why, for the server's audit log." },
  },
  async run({ fields, ctx }) {
    const m = fields.message;
    if (!m || typeof m !== "object") throw new Error("Connect the message");
    const parseOne = (raw) => {
      const s = (raw && typeof raw === "object" ? (raw.id ? `${raw.animated ? "a:" : ""}${raw.name || "e"}:${raw.id}` : String(raw.name ?? "")) : String(raw ?? "")).trim();
      if (!s) return "";
      return ctx?.fluxer?.parseEmoji
        ? ctx.fluxer.parseEmoji(s)
        : s.replace(/^<(a?):([^:\s<>]+):(\d+)>$/, (_, a, n, id) => (a ? `a:${n}:${id}` : `${n}:${id}`));
    };
    const emojis = Array.isArray(fields.emoji)
      ? fields.emoji.flat(2).map(parseOne).filter(Boolean)
      : (typeof fields.emoji === "object" && fields.emoji != null ? [parseOne(fields.emoji)] : String(fields.emoji ?? "").split(/[\r\n,]+/).map(parseOne)).filter(Boolean);
    if (["react", "unreact"].includes(fields.action) && !emojis.length) throw new Error("Type the emoji");
    const reason = (typeof fields.reason === "object" ? "" : String(fields.reason ?? "")).trim() || undefined;
    switch (fields.action) {
      case "react":
        if (typeof m.react !== "function") throw new Error("Can't add a reaction to this message");
        for (const e of emojis.slice(0, 20)) await m.react(e);
        return;
      case "unreact":
        if (typeof m.removeReaction !== "function") throw new Error("Can't remove a reaction from this message");
        for (const e of emojis.slice(0, 20)) await m.removeReaction(e);
        return;
      case "clearReactions":
        if (typeof m.removeAllReactions !== "function") throw new Error("Can't clear reactions on this message");
        return void (await m.removeAllReactions());
      case "pin":
        if (typeof m.pin !== "function") throw new Error("This message can't be pinned");
        return void (await m.pin());
      case "unpin":
        if (typeof m.unpin !== "function") throw new Error("This message can't be unpinned");
        return void (await m.unpin());
      case "crosspost":
        if (typeof m.crosspost !== "function") throw new Error("This message can't be crossposted");
        return void (await m.crosspost());
      case "delete":
        if (typeof m.delete !== "function") throw new Error("This message can't be deleted");
        return void (await m.delete(reason));
      default:
        throw new Error(`Unknown message action "${fields.action}"`);
    }
  },
};
