module.exports = {
  id: "discord.delete_message",
  kind: "action",
  info: {
    name: "Delete Message",
    description: "Deletes a message, optionally after a delay.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "messages",
    aliases: ["Remove message"],
    tags: ["remove"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: ["ManageMessages"],
  },
  fields: {
    message: { type: "discord.message", pin: "only", required: true, description: "The message to delete." },
    afterSeconds: { type: "number", default: 0, min: 0, label: "After (s)", description: "Wait this long first. 0 = now." },
  },
  async run({ fields, ctx }) {
    if (!fields.message || typeof fields.message.delete !== "function") throw new Error("Connect a message to delete");
    const delay = Number(fields.afterSeconds);
    if (Number.isFinite(delay) && delay > 0) {
      const ms = delay * 1000;
      if (ctx?.discord?.helpers?.sleep) {
        await ctx.discord.helpers.sleep(ms, ctx.abortSignal);
      } else {
        const MAX = 0x7fffffff;
        await new Promise((resolve, reject) => {
          if (ctx?.abortSignal?.aborted) return reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          let left = ms;
          let timer = null;
          const onAbort = () => {
            if (timer) clearTimeout(timer);
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          };
          if (ctx?.abortSignal) ctx.abortSignal.addEventListener("abort", onAbort, { once: true });
          const step = () => {
            const chunk = Math.min(left, MAX);
            left -= chunk;
            timer = setTimeout(() => {
              if (left > 0) step();
              else {
                if (ctx?.abortSignal) ctx.abortSignal.removeEventListener("abort", onAbort);
                resolve();
              }
            }, chunk);
          };
          step();
        });
      }
    }
    await fields.message.delete();
  },
};
