const MODES = { interval: "Every so often", daily: "Every day at", weekly: "Every week on" };
const UNITS = { seconds: "Seconds", minutes: "Minutes", hours: "Hours" };
const DAYS = { "1": "Monday", "2": "Tuesday", "3": "Wednesday", "4": "Thursday", "5": "Friday", "6": "Saturday", "0": "Sunday" };
const MS = { seconds: 1000, minutes: 60000, hours: 3600000 };
const MAX_DELAY = 2 ** 31 - 1;

function parseTime(time) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(time ?? "09:00").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return [h, min];
}

/** The next time after `now` that matches HH:MM (and the weekday, if given), on this computer's clock. */
function nextAt(now, time, weekday) {
  const hm = parseTime(time);
  if (!hm) throw new Error(`Every: "${time}" isn't a valid time (use HH:MM, such as 09:00 or 18:30)`);
  const [h, m] = hm;
  const at = new Date(now);
  at.setHours(h, m, 0, 0);
  if (weekday != null) {
    const day = Number(weekday);
    if (!Number.isInteger(day) || day < 0 || day > 6) throw new Error(`Every: "${weekday}" isn't a valid day of the week`);
    at.setDate(at.getDate() + ((day - at.getDay() + 7) % 7));
  }
  if (at <= now) at.setDate(at.getDate() + (weekday != null ? 7 : 1));
  return at;
}

module.exports = {
  id: "core.every",
  kind: "event",
  info: {
    name: "Every",
    description: "Runs again and again: every so many minutes, every day at a time, or every week. Times use the clock of the computer the bot runs on.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "time",
    aliases: ["Timer", "Interval", "Schedule"],
    tags: ["timer", "schedule", "interval", "cron", "daily", "repeat"],
  },
  look: {
    icon: "clock",
  },
  fields: {
    mode: { type: "select", pin: false, default: "interval", choices: MODES, description: "How often." },
    every: { type: "number", pin: false, default: 10, min: 1, show: { mode: ["interval"] }, description: "How many units between runs." },
    unit: { type: "select", pin: false, default: "minutes", choices: UNITS, show: { mode: ["interval"] }, description: "Seconds, minutes or hours." },
    day: { type: "select", pin: false, default: "1", choices: DAYS, show: { mode: ["weekly"] }, description: "Which day." },
    time: { type: "text", pin: false, default: "09:00", show: { mode: ["daily", "weekly"] }, description: "The time, as HH:MM (24 hours)." },
    now: { type: "boolean", pin: false, default: false, label: "Also at start", description: "Also run once right when the bot starts." },
  },
  outputs: {
    time: { type: "date", description: "When it ran." },
    count: { type: "number", description: "How many times it has run, starting at 1." },
  },
  listen(ctx, emit) {
    const f = ctx.fields;
    const mode = f.mode || "interval";
    if (!Object.prototype.hasOwnProperty.call(MODES, mode)) throw new Error(`Every: unknown mode "${mode}"`);
    let intervalMs = 0;
    const weekday = mode === "weekly" ? f.day : null;
    if (mode === "interval") {
      const every = Number(f.every);
      if (!Number.isFinite(every) || every <= 0) throw new Error(`Every: "${f.every}" isn't a positive number`);
      intervalMs = Math.max(1000, every * (MS[f.unit] || 60000));
      if (!Number.isFinite(intervalMs)) throw new Error(`Every: interval is too large`);
    } else {
      // Validate HH:MM and weekday upfront.
      nextAt(new Date(), f.time, weekday);
    }
    let count = 0;
    const fire = () => emit({ time: new Date(), count: ++count });
    ctx.runtime.onStart(() => {
      if (f.now) fire();
      if (mode === "interval") {
        if (typeof ctx.util?.safeInterval === "function") {
          ctx.util.safeInterval(fire, intervalMs, ctx.abortSignal);
          return;
        }
        let target = Date.now() + intervalMs;
        const step = () => {
          if (ctx.abortSignal?.aborted) return;
          const remaining = target - Date.now();
          if (!Number.isFinite(remaining)) return;
          if (remaining <= 0) {
            fire();
            target = Date.now() + intervalMs;
            step();
            return;
          }
          setTimeout(step, Math.min(remaining, MAX_DELAY));
        };
        step();
        return;
      }
      let target = nextAt(new Date(), f.time, weekday).getTime();
      const schedule = () => {
        if (ctx.abortSignal?.aborted) return;
        const remaining = target - Date.now();
        if (!Number.isFinite(remaining)) return;
        if (remaining <= 0) {
          fire();
          // Guard against 1ms early timer fire double-triggering the same slot.
          target = nextAt(new Date(Math.max(Date.now(), target) + 1000), f.time, weekday).getTime();
          schedule();
          return;
        }
        setTimeout(schedule, Math.min(remaining, MAX_DELAY));
      };
      schedule();
    });
  },
  // For tests.
  nextAt,
};
