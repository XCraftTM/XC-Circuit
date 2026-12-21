const KINDS = { message: "A message", reaction: "A reaction" };

module.exports = {
  id: "fluxer.wait_for",
  kind: "action",
  info: {
    name: "Wait For",
    description: "Waits for the next message in a channel, or a reaction on a message, then goes on with it. Timed out runs when nothing came in time. For questions and confirmations.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "messages",
    aliases: ["Await message", "Wait for reply", "Ask question", "Confirm"],
  },
  look: {
    icon: "clock",
  },
  flows: ["received", "timedOut"],
  fields: {
    kind: { type: "select", pin: false, default: "message", label: "Wait for", choices: KINDS, description: "What counts as an answer." },
    channel: { type: "fluxer.channel", pin: "only", required: true, show: { kind: ["message"] }, description: "Where to listen." },
    message: { type: "fluxer.message", pin: "only", required: true, show: { kind: ["reaction"] }, description: "The message to react to." },
    from: { type: "any", pin: true, description: "Only from this person (a user, member or id). Empty = anyone but bots." },
    contains: { type: "text", default: "", show: { kind: ["message"] }, description: "Only messages containing this text." },
    emoji: { type: "text", default: "", show: { kind: ["reaction"] }, description: "Only this emoji. Empty = any." },
    seconds: { type: "number", default: 60, min: 1, max: 900, step: 1, description: "How long to wait (up to 15 minutes)." },
  },
  outputs: {
    answer: { type: "fluxer.message?", description: "The message that came (for messages)." },
    content: { type: "text", description: "Its text, or the emoji of the reaction." },
    user: { type: "fluxer.user?", description: "Who answered." },
  },
  async run({ fields: f, ctx }) {
    const client = ctx.fluxer.client;
    const hasFrom = f.from != null && (typeof f.from === "object" || String(f.from).trim() !== "");
    const fromId = hasFrom ? ctx.fluxer.id(f.from, "user") : null;
    if (hasFrom && !fromId) throw new Error("From isn't a valid user, member or user id");
    const rawSec = typeof f.seconds === "object" ? NaN : Number(f.seconds);
    const ms = Math.min(900, Number.isFinite(rawSec) && rawSec > 0 ? rawSec : 60) * 1000;
    let channelId = null;
    let messageId = null;
    if (f.kind === "reaction") {
      if (!f.message || f.message.id == null) throw new Error("Connect the message");
      messageId = String(f.message.id);
    } else {
      const ch = await ctx.fluxer.channel(f.channel);
      if (ch.id == null) throw new Error("Connect a valid channel");
      channelId = String(ch.id);
    }
    const want = (typeof f.emoji === "object" ? "" : String(f.emoji ?? "")).trim();
    const contains = (typeof f.contains === "object" ? "" : String(f.contains ?? "")).toLowerCase();
    const eventName = f.kind === "reaction" ? "messageReactionAdd" : "messageCreate";
    const matchesEmoji = (e) => {
      if (!want) return true;
      if (typeof ctx.fluxer.matchEmoji === "function") return ctx.fluxer.matchEmoji(want, e);
      const name = e?.name != null ? String(e.name) : "";
      const eid = e?.id != null ? String(e.id) : "";
      return want === name || (eid !== "" && (want === eid || want === `${name}:${eid}` || want === `a:${name}:${eid}` || want === `<:${name}:${eid}>` || want === `<a:${name}:${eid}>`));
    };
    const signal = ctx.abortSignal;
    if (signal?.aborted) throw signal.reason ?? new Error("Aborted");

    const got = await new Promise((resolve, reject) => {
      let timer = null;
      let settled = false;
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (typeof client.off === "function") client.off(eventName, handler);
        else if (typeof client.removeListener === "function") client.removeListener(eventName, handler);
        if (signal) signal.removeEventListener("abort", onAbort);
      };
      const done = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(signal.reason ?? new Error("Aborted"));
      };
      const handler = async (x) => {
        try {
          if (!x || settled) return;
          if (f.kind === "reaction") {
            if (String(x.messageId ?? x.message_id ?? "") !== messageId) return;
            const e = x.emoji || {};
            if (!matchesEmoji(e)) return;
            const uid = x.userId ?? x.user_id;
            const user =
              x.user ??
              (uid != null && typeof client.users?.resolve === "function"
                ? await client.users.resolve(String(uid)).catch(() => null)
                : null);
            if (fromId ? String(uid ?? user?.id ?? "") !== fromId : user?.bot) return;
            const name = e.name != null ? String(e.name) : "";
            done({ answer: null, content: e.id != null ? `<${e.animated ? "a" : ""}:${name}:${e.id}>` : name, user: user ?? null });
          } else {
            if (String(x.channelId ?? x.channel?.id ?? "") !== channelId) return;
            if (fromId ? String(x.author?.id ?? "") !== fromId : x.author?.bot) return;
            if (contains && !String(x.content ?? "").toLowerCase().includes(contains)) return;
            done({ answer: x, content: String(x.content ?? ""), user: x.author ?? null });
          }
        } catch {}
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      client.on(eventName, handler);
      timer = setTimeout(() => done(null), ms);
    });
    if (!got) {
      await ctx.next("timedOut", { answer: null, content: "", user: null });
      return;
    }
    await ctx.next("received", got);
  },
};
