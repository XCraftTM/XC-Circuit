const BY = { id: "By id", key: "By key", name: "Every timer with a name" };

module.exports = {
  id: "core.cancel_scheduled",
  kind: "action",
  info: {
    name: "Cancel Scheduled",
    description: "Removes timers from Schedule before they run: one by its id or key, or all with a name.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "time",
    aliases: ["Stop timer", "Cancel reminder", "Delete timer"],
    tags: ["timer", "schedule", "cancel", "reminder", "stop"],
  },
  look: {
    icon: "clock",
  },
  fields: {
    by: { type: "select", pin: false, default: "key", choices: BY, description: "Which timers." },
    id: { type: "text", pin: true, show: { by: ["id"] }, description: "The id Schedule gave." },
    key: { type: "text", default: "", show: { by: ["key"] }, description: "The key it was scheduled with, such as remind-${user.id}." },
    name: { type: "text", default: "reminder", show: { by: ["name"] }, description: "Every timer with this name." },
  },
  outputs: {
    count: { type: "number", description: "How many were removed: 0 when there was none." },
  },
  async run({ fields, ctx }) {
    const by = fields.by || "key";
    if (!Object.prototype.hasOwnProperty.call(BY, by)) throw new Error(`Unknown cancel mode "${by}"`);
    const raw = by === "id" ? fields.id : by === "name" ? fields.name : fields.key;
    const trimmed = raw == null ? "" : String(raw).trim();
    if (!trimmed) throw new Error(`Cancel Scheduled needs ${by === "id" ? "an id" : `a ${by}`}`);
    return { count: await ctx.timers.cancel({ [by]: trimmed }) };
  },
};
