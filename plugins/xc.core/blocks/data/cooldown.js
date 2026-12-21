// Cooldowns kept in memory (unless "Survives restarts" is on): name:who -> time it ends.
const ENDS = new Map();
let lastPrune = 0;

function prune(now) {
  if (ENDS.size > 500 || now - lastPrune >= 30000) {
    lastPrune = now;
    for (const [k, t] of ENDS) if (t <= now) ENDS.delete(k);
    return;
  }
  let checked = 0;
  for (const [k, t] of ENDS) {
    if (t <= now) ENDS.delete(k);
    if (++checked >= 16) break;
  }
}

module.exports = {
  id: "core.cooldown",
  kind: "action",
  info: {
    name: "Cooldown",
    description: "Lets something happen only once per so many seconds, per person (or channel, or for everyone). Ready starts the wait; Waiting runs while it lasts.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "time",
    aliases: ["Rate limit"],
    tags: ["rate limit", "spam", "daily", "timeout", "throttle"],
  },
  look: {
    icon: "clock",
  },
  flows: ["ready", "waiting"],
  fields: {
    name: { type: "text", default: "daily", description: "Which cooldown (different commands use different names)." },
    who: { type: "any", pin: "only", description: "Whose cooldown: a user, member, channel or server (or an id). Empty = one for everyone." },
    seconds: { type: "number", default: 60, min: 0, description: "How long to wait between uses." },
    persist: { type: "boolean", default: false, label: "Survives restarts", description: "Keep running cooldowns in stored data (for long ones such as daily rewards)." },
  },
  outputs: {
    secondsLeft: { type: "number", label: "Seconds left", description: "How long until it's ready again (0 when ready)." },
    readyAt: { type: "date", label: "Ready at", description: "When it's ready again." },
  },
  async run({ fields: f, ctx }) {
    if (f.seconds === null || f.seconds === undefined || f.seconds === "" || typeof f.seconds === "boolean" || typeof f.seconds === "object") {
      throw new Error("Cooldown needs a number of seconds");
    }
    const secs = Number(f.seconds);
    if (!Number.isFinite(secs) || secs < 0) throw new Error(`Cooldown seconds must be 0 or more, not "${f.seconds}"`);
    const key = `${String(f.name ?? "")}:${f.who == null ? "*" : String(f.who.id ?? f.who)}`;
    const now = Date.now();
    prune(now);
    const memEnds = ENDS.get(key) || 0;
    if (memEnds > now) {
      await ctx.next("waiting", { secondsLeft: Math.ceil((memEnds - now) / 1000), readyAt: new Date(memEnds) });
      return;
    }
    const store = f.persist ? ctx.store.ns("cooldowns") : null;
    if (store) {
      const storedEnds = Number(await store.get(key, 0)) || 0;
      const after = Date.now();
      const latest = Math.max(storedEnds, ENDS.get(key) || 0);
      if (latest > after) {
        ENDS.set(key, latest);
        await ctx.next("waiting", { secondsLeft: Math.ceil((latest - after) / 1000), readyAt: new Date(latest) });
        return;
      }
    }
    const until = Date.now() + secs * 1000;
    // Update in-memory map synchronously before awaiting store.set so concurrent calls don't race.
    if (secs > 0) ENDS.set(key, until);
    else ENDS.delete(key);
    if (store) await store.set(key, until);
    await ctx.next("ready", { secondsLeft: 0, readyAt: new Date(until) });
  },
};
