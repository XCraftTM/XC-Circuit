const ACTIONS = { pin: "Pin", unpin: "Unpin" };

module.exports = {
  id: "discord.pin_message",
  kind: "action",
  info: {
    name: "Pin Message",
    description: "Pins a message to its channel, or unpins it.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "messages",
    aliases: ["Pin", "Unpin"],
    tags: ["unpin", "pinned"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: ["PinMessages"],
  },
  fields: {
    message: { type: "discord.message", pin: "only", required: true, description: "The message." },
    action: { type: "select", pin: false, default: "pin", choices: ACTIONS, description: "Pin or unpin." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  async run({ fields, ctx }) {
    if (!fields.message || typeof fields.message !== "object") throw new Error("Connect a message");
    const reason = ctx?.discord?.helpers?.cleanReason
      ? ctx.discord.helpers.cleanReason(fields.reason)
      : (() => {
          const s = String(fields.reason ?? "").trim();
          return s ? [...s].slice(0, 512).join("") : undefined;
        })();
    if (fields.action === "unpin") {
      if (typeof fields.message.unpin !== "function") throw new Error("That message can't be unpinned");
      await fields.message.unpin(reason);
    } else {
      if (typeof fields.message.pin !== "function") throw new Error("That message can't be pinned");
      await fields.message.pin(reason);
    }
  },
};
