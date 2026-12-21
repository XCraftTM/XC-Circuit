const KINDS = { add: "A vote is added", remove: "A vote is taken back" };

module.exports = {
  id: "discord.on_poll_vote",
  kind: "event",
  info: {
    name: "Poll Vote",
    description: "Runs when someone votes in a poll (or takes a vote back).",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "reactions",
    aliases: ["Vote"],
    tags: ["poll", "vote"],
  },
  look: {
    icon: "scale",
  },
  requires: {
    intents: ["Guilds", "GuildMessagePolls", "DirectMessagePolls"],
  },
  fields: {
    kind: { type: "select", pin: false, default: "add", label: "When", choices: KINDS, description: "Votes added or removed." },
  },
  outputs: {
    message: { type: "discord.message", description: "The poll's message." },
    poll: { type: "discord.poll?", description: "The poll, with its answers and votes." },
    channel: { type: "discord.channel?", description: "Where the poll is." },
    server: { type: "discord.guild?", description: "The server the poll is in. Empty in DMs." },
    answer: { type: "text", description: "The answer's text." },
    userId: { type: "text", label: "User id", description: "Who voted." },
  },
  listen(ctx, emit) {
    const event = ctx.fields.kind === "remove" ? "messagePollVoteRemove" : "messagePollVoteAdd";
    ctx.discord.client.on(event, async (answer, userId) => {
      let poll = answer.poll ?? null;
      let message = poll?.message ?? null;
      if (answer.partial || poll?.partial || message?.partial) {
        if (typeof message?.fetch === "function") {
          const fetched = await message.fetch().catch(() => null);
          if (fetched) {
            message = fetched;
            poll = fetched.poll ?? poll;
          }
        }
        if (poll && answer.id != null && typeof poll.answers?.get === "function") {
          answer = poll.answers.get(answer.id) ?? answer;
        }
      }
      emit({
        answer: answer.text ?? "",
        userId,
        message,
        poll,
        channel: message?.channel ?? null,
        server: message?.guild ?? null,
      });
    });
  },
};
