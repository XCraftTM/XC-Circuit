module.exports = {
  id: "fluxer.bulk_delete",
  kind: "action",
  info: {
    name: "Delete Messages",
    description: "Deletes the latest messages in a channel at once, as a purge command does.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "moderation",
    aliases: ["Purge", "Clear messages", "Bulk delete"],
  },
  look: {
    icon: "trash",
  },
  requires: {
    permissions: ["ManageMessages", "ReadMessageHistory"],
  },
  fields: {
    channel: { type: "fluxer.channel", pin: "only", required: true, description: "The channel." },
    count: { type: "number", default: 10, min: 1, max: 100, description: "How many of the latest messages (1 to 100)." },
  },
  outputs: {
    deleted: { type: "number", description: "How many were deleted." },
  },
  async run({ fields, ctx }) {
    const channel = await ctx.fluxer.channel(fields.channel);
    if (typeof channel.bulkDelete !== "function") throw new Error("Messages can only be deleted at once in server text channels");
    const count = ctx.fluxer.clampInt ? ctx.fluxer.clampInt(fields.count, 10, 1, 100) : Math.min(100, Math.max(1, Math.floor(Number.isFinite(Number(fields.count)) ? Number(fields.count) : 10)));
    const ids = await channel.bulkDelete(count);
    const deleted = Array.isArray(ids) ? ids.length : typeof ids?.size === "number" ? ids.size : count;
    return { deleted };
  },
};
