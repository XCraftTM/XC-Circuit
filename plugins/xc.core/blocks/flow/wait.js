const MAX_DELAY = 2 ** 31 - 1;

function sleep(ms, signal) {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const end = Date.now() + ms;
    let timer = null;
    const finish = () => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", finish);
      resolve();
    };
    if (signal) signal.addEventListener("abort", finish, { once: true });
    const step = () => {
      if (signal?.aborted) return finish();
      const left = end - Date.now();
      if (left <= 0) return finish();
      timer = setTimeout(step, Math.min(left, MAX_DELAY));
    };
    step();
  });
}

module.exports = {
  id: "core.wait",
  kind: "action",
  info: {
    name: "Wait",
    description: "Pauses this branch for a number of seconds, then continues.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "time",
    aliases: ["Delay", "Sleep", "Pause"],
  },
  look: {
    icon: "clock",
  },
  fields: {
    seconds: { type: "number", default: 1, min: 0, step: 0.5, description: "How long to wait." },
  },
  async run({ fields, ctx }) {
    const raw = fields.seconds;
    if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean" || typeof raw === "object") {
      throw new Error("Wait needs a number of seconds");
    }
    const secs = Number(raw);
    if (!Number.isFinite(secs) || secs < 0) throw new Error(`Wait needs a finite number of seconds (0 or more), not "${raw}"`);
    await sleep(secs * 1000, ctx?.abortSignal);
  },
};
