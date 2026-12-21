module.exports = {
  id: "core.loop_while",
  kind: "action",
  info: {
    name: "Loop While",
    description: "Runs Each again and again while a condition stays true (checked before every round), then Done.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "flow",
    aliases: ["While"],
    tags: ["while", "until", "loop"],
  },
  look: {
    icon: "repeat",
  },
  flows: ["each", "done"],
  fields: {
    condition: { type: "boolean", pin: true, description: "Keep going while this is true. It is read again before each round." },
    max: { type: "number", default: 1000, min: 1, max: 100000, step: 1, advanced: true, label: "At most", description: "A safety limit on rounds." },
  },
  outputs: {
    count: { type: "number", description: "Which round this is, starting at 1." },
  },
  async run({ fields, ctx }) {
    const rawMax = Number(fields.max);
    const max = fields.max == null || fields.max === "" || Number.isNaN(rawMax) ? 1000 : Math.min(100000, Math.max(1, Math.floor(rawMax)));
    let f = fields;
    let i = 0;
    while (f.condition && i < max) {
      if (ctx.abortSignal?.aborted) return;
      await ctx.next("each", { count: ++i });
      if (ctx.abortSignal?.aborted) return;
      f = await ctx.resolve();
    }
    if (!ctx.abortSignal?.aborted) await ctx.next("done", { count: i });
  },
};
