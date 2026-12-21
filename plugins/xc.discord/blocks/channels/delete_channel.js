const MAX_TIMEOUT_MS = 0x7fffffff;

function sleepChunked(ms, signal) {
  const total = Number(ms);
  if (signal?.aborted) return Promise.reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
  if (!Number.isFinite(total) || total <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let remaining = total;
    let timer = null;
    const onAbort = () => {
      if (timer) clearTimeout(timer);
      reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const step = () => {
      const chunk = Math.min(remaining, MAX_TIMEOUT_MS);
      remaining -= chunk;
      timer = setTimeout(() => {
        if (remaining > 0) step();
        else {
          if (signal) signal.removeEventListener("abort", onAbort);
          resolve();
        }
      }, chunk);
    };
    step();
  });
}

module.exports = {
  id: "discord.delete_channel",
  kind: "action",
  info: {
    name: "Delete Channel",
    description: "Deletes a channel, thread or category. The bot needs Manage Channels.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "channels",
    aliases: ["Remove channel"],
    tags: ["remove channel", "close ticket"],
  },
  look: {
    icon: "trash",
  },
  requires: {
    permissions: ["ManageChannels"],
  },
  fields: {
    channel: { type: "discord.channel", pin: "only", required: true, description: "The channel to delete." },
    after: { type: "number", default: 0, min: 0, label: "After (s)", description: "Wait this many seconds first (to let people read a last message)." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  async run({ fields, ctx }) {
    if (typeof fields.channel?.delete !== "function") {
      throw new Error("Connect a server channel, thread or category to delete (DMs can't be deleted)");
    }
    const after = Number(fields.after);
    if (Number.isFinite(after) && after > 0) {
      const sleepFn = ctx?.util?.sleep || ctx?.discord?.helpers?.sleep || sleepChunked;
      await sleepFn(after * 1000, ctx?.abortSignal);
    }
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(fields.reason) : ([...String(fields.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    await fields.channel.delete(reason);
  },
};
