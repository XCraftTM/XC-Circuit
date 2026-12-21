module.exports = {
  id: "discord.create_poll",
  kind: "action",
  info: {
    name: "Create Poll",
    description: "Posts a Discord poll. Read the results with Poll Results.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "reactions",
    aliases: ["Vote", "Survey"],
    tags: ["vote", "survey"],
  },
  look: {
    icon: "scale",
  },
  requires: {
    permissions: ["SendMessages", "SendPolls"],
  },
  fields: {
    channel: { type: "discord.channel", pin: "only", required: true, description: "Where to post it." },
    question: { type: "text", required: true, default: "What do you think?", description: "The question (up to 300 characters)." },
    answers: { type: "textarea", required: true, default: "Yes\nNo", description: "One answer per line (up to 10). Start a line with an emoji and a space to give it one." },
    hours: { type: "number", default: 24, min: 1, max: 768, step: 1, description: "How long it stays open." },
    multiple: { type: "boolean", default: false, label: "Several answers", description: "People may pick more than one." },
  },
  outputs: {
    message: { type: "discord.message", description: "The poll's message." },
    poll: { type: "discord.poll?", description: "The poll: its question, answers and votes." },
  },
  async run({ fields: f, ctx }) {
    if (ctx?.discord?.helpers?.needChannel) {
      ctx.discord.helpers.needChannel(f.channel, { sendable: true });
    } else if (!f.channel || typeof f.channel.send !== "function" || [4, 15, 16].includes(f.channel.type)) {
      throw new Error("Connect a text channel to post the poll in (not a category or forum)");
    }
    const question = String(f.question ?? "").trim();
    if (!question) throw new Error("A poll needs a question");
    const answers = String(f.answers || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 10)
      .map((line) => {
        const m = /^(\p{Extended_Pictographic}\uFE0F?|<a?:\w+:\d+>)\s+(.+)$/u.exec(line);
        return m ? { text: [...m[2]].slice(0, 55).join(""), emoji: m[1] } : { text: [...line].slice(0, 55).join("") };
      })
      .filter((a) => a.text.trim());
    if (answers.length < 1) throw new Error("A poll needs at least one answer");
    const clamp = ctx?.discord?.helpers?.clampInt || ((v, lo, hi, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : fb;
    });
    const duration = clamp(f.hours, 1, 768, 24);
    const message = await f.channel.send({
      poll: { question: { text: [...question].slice(0, 300).join("") }, answers, duration, allowMultiselect: Boolean(f.multiple) },
    });
    return { message, poll: message.poll ?? null };
  },
};
