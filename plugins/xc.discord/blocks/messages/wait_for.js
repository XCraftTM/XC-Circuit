const KINDS = { message: "A message in a channel", button: "A button, select menu or overflow menu item", reaction: "A reaction on a message" };

module.exports = {
  id: "discord.wait_for",
  kind: "action",
  info: {
    name: "Wait for Reply",
    description: "Waits for someone to answer: a message, a button/menu click or a reaction. Continues on Received, or on Timed out.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "send",
    aliases: ["Await message", "Ask", "Collector"],
    tags: ["collector", "await", "answer", "confirm", "question"],
  },
  look: {
    icon: "clock",
  },
  requires: {
    intents: ["Guilds", "GuildMessages", "DirectMessages", "GuildMessageReactions", "DirectMessageReactions"],
  },
  flows: ["received", "timedOut"],
  fields: {
    kind: { type: "select", pin: false, default: "message", label: "Wait for", choices: KINDS, description: "What counts as an answer." },
    channel: { type: "discord.channel", pin: "only", required: true, show: { kind: ["message"] }, description: "Where to listen." },
    message: { type: "discord.message", pin: "only", required: true, show: { kind: ["button", "reaction"] }, description: "The message with the buttons, or to react to." },
    user: { type: "discord.user?", pin: "only", label: "Only from", description: "Only this person's answer counts. Empty = anyone (but bots)." },
    contains: { type: "text", default: "", show: { kind: ["message"] }, description: "Only messages containing this text." },
    emoji: { type: "text", default: "", show: { kind: ["reaction"] }, description: "Only this emoji. Empty = any." },
    seconds: { type: "number", default: 60, min: 1, max: 3600, label: "Timeout (s)", description: "How long to wait." },
  },
  outputs: {
    message: { type: "discord.message?", description: "The answer message (for messages)." },
    content: { type: "text", description: "Its text (for messages)." },
    interaction: { type: "discord.interaction?", description: "The button or menu press (answer it with Send Message › Update)." },
    customId: { type: "text", label: "Custom id", description: "The pressed button's or menu's id." },
    emoji: { type: "text", description: "The reaction's emoji." },
    user: { type: "discord.user?", description: "Who answered." },
  },
  async run({ fields: f, ctx }) {
    const emptyOut = { message: null, content: "", interaction: null, customId: "", emoji: "", user: null };
    const clamp = ctx.discord?.helpers?.clampInt || ((v, lo, hi, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : fb;
    });
    const time = clamp(f.seconds, 1, 3600, 60) * 1000;
    const who = f.user?.id ?? f.user?.user?.id;
    const okUser = (u) => Boolean(u) && (who ? u.id === who : !u.bot);
    const signal = ctx.abortSignal;
    if (signal?.aborted) throw Object.assign(new Error("Aborted"), { name: "AbortError" });

    // Helper: run a discord.js collector with AbortSignal cleanup.
    const collectOne = (collector) =>
      new Promise((resolve, reject) => {
        let got = null;
        let settled = false;
        const onAbort = () => {
          if (!settled) collector.stop("abort");
        };
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
        collector.on("collect", (...args) => {
          got = args;
        });
        collector.on("end", (_collected, reason) => {
          if (signal) signal.removeEventListener("abort", onAbort);
          settled = true;
          if (reason === "abort") return reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          resolve(got);
        });
      });

    let received = null;
    if (f.kind === "button") {
      if (!f.message || (typeof f.message.createMessageComponentCollector !== "function" && typeof f.message.awaitMessageComponent !== "function")) {
        throw new Error("Connect a message with buttons or a select menu");
      }
      let i = null;
      if (typeof f.message.createMessageComponentCollector === "function") {
        const res = await collectOne(f.message.createMessageComponentCollector({ max: 1, time, filter: (x) => okUser(x.user) }));
        i = res ? res[0] : null;
      } else {
        try {
          i = await f.message.awaitMessageComponent({ time, filter: (x) => okUser(x.user) });
        } catch (e) {
          const timedOut = e?.code === "InteractionCollectorError" || /time/i.test(String(e?.message ?? e));
          if (!timedOut) throw e;
        }
      }
      if (i) {
        received = { ...emptyOut, interaction: i, customId: i.customId ?? "", user: i.user ?? null };
      }
    } else if (f.kind === "reaction") {
      if (!f.message || (typeof f.message.createReactionCollector !== "function" && typeof f.message.awaitReactions !== "function")) {
        throw new Error("Connect a message to watch for reactions");
      }
      const want = String(f.emoji || "").trim();
      const wantId = /^<a?:\w*:(\d+)>$/.exec(want)?.[1] ?? null;
      const emojiMatch = (e) => !want || e.name === want || e.id === want || (wantId && e.id === wantId) || e.toString() === want;
      let pair = null;
      if (typeof f.message.createReactionCollector === "function") {
        pair = await collectOne(f.message.createReactionCollector({ max: 1, time, filter: (r, u) => okUser(u) && emojiMatch(r.emoji) }));
      } else {
        let reactedUser = null;
        try {
          const got = await f.message.awaitReactions({
            max: 1,
            time,
            errors: ["time"],
            filter: (r, u) => {
              const ok = okUser(u) && emojiMatch(r.emoji);
              if (ok) reactedUser = u;
              return ok;
            },
          });
          const r = got.first();
          if (r) pair = [r, reactedUser ?? r.users?.cache?.filter(okUser).last() ?? null];
        } catch (e) {
          const timedOut = /time/i.test(String(e?.message ?? e)) || (e && typeof e.size === "number");
          if (!timedOut) throw e;
        }
      }
      if (pair) {
        const [r, u] = pair;
        const e = r.emoji;
        const emojiStr = e?.id ? `<${e.animated ? "a" : ""}:${e.name ?? "emoji"}:${e.id}>` : (e?.name ?? e?.toString?.() ?? "");
        received = { ...emptyOut, emoji: emojiStr, user: u ?? null };
      }
    } else {
      if (!f.channel || (typeof f.channel.createMessageCollector !== "function" && typeof f.channel.awaitMessages !== "function")) {
        throw new Error("Connect a text channel to listen in");
      }
      const text = String(f.contains || "").toLowerCase();
      let m = null;
      if (typeof f.channel.createMessageCollector === "function") {
        const res = await collectOne(
          f.channel.createMessageCollector({ max: 1, time, filter: (msg) => okUser(msg.author) && (!text || String(msg.content || "").toLowerCase().includes(text)) }),
        );
        m = res ? res[0] : null;
      } else {
        try {
          const got = await f.channel.awaitMessages({
            max: 1,
            time,
            errors: ["time"],
            filter: (msg) => okUser(msg.author) && (!text || String(msg.content || "").toLowerCase().includes(text)),
          });
          m = got.first() ?? null;
        } catch (e) {
          const timedOut = /time/i.test(String(e?.message ?? e)) || (e && typeof e.size === "number");
          if (!timedOut) throw e;
        }
      }
      if (m) {
        received = { ...emptyOut, message: m, content: m.content ?? "", user: m.author ?? null };
      }
    }

    // Call ctx.next OUTSIDE collector try/catch so downstream errors propagate instead of triggering timedOut.
    if (received) {
      const stopDefer = received.interaction ? ctx.discord?.autoDefer?.(received.interaction) : undefined;
      try {
        await ctx.next("received", received);
      } finally {
        stopDefer?.();
      }
    } else {
      await ctx.next("timedOut", emptyOut);
    }
  },
};
