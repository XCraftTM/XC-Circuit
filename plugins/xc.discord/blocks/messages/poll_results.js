module.exports = {
  id: "discord.poll_results",
  kind: "action",
  info: {
    name: "Poll Results",
    description: "Reads a poll's votes, and can end it now.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "reactions",
    aliases: ["Votes"],
    tags: ["votes", "end poll", "winner"],
  },
  look: {
    icon: "scale",
  },
  requires: {
    permissions: ["ReadMessageHistory"],
  },
  fields: {
    message: { type: "discord.message", pin: "only", required: true, description: "The poll's message." },
    end: { type: "boolean", default: false, label: "End it now", description: "Close the poll before reading." },
  },
  outputs: {
    results: { type: "list<object>", description: "Each answer with text and votes, most votes first." },
    winner: { type: "text", description: "The answer with the most votes." },
    total: { type: "number", description: "All votes together." },
  },
  async run({ fields: f, ctx }) {
    let message;
    if (ctx?.discord?.helpers?.ensureMessage) {
      message = await ctx.discord.helpers.ensureMessage(f.message, { force: true });
    } else {
      if (!f.message || typeof f.message !== "object") throw new Error("Connect a message");
      message = typeof f.message.fetch === "function" ? (f.message.partial ? await f.message.fetch() : await f.message.fetch(true).catch(() => f.message)) : f.message;
    }
    if (!message.poll) throw new Error("That message has no poll");
    if (f.end && !message.poll.resultsFinalized && typeof message.poll.end === "function") {
      message = await message.poll.end();
    }
    const answers = message.poll?.answers ? [...message.poll.answers.values()] : [];
    const results = answers.map((a) => ({ text: a.text ?? "", votes: a.voteCount ?? 0 })).sort((a, b) => b.votes - a.votes);
    return { results, winner: results[0]?.text ?? "", total: results.reduce((n, r) => n + r.votes, 0) };
  },
};
