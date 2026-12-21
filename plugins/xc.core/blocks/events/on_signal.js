module.exports = {
  id: "core.on_signal",
  kind: "event",
  info: {
    name: "On Signal",
    description: "Runs when Emit Signal sends a signal with the same name, from any workspace.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "calls",
    aliases: ["Listen for signal"],
  },
  look: {
    icon: "bolt",
  },
  fields: {
    name: { type: "text", pin: false, required: true, default: "", description: "The signal name to listen for." },
  },
  outputs: {
    data: { type: "any", description: "The value sent with the signal." },
  },
  listen(ctx, emit) {
    const name = String(ctx.fields.name ?? "").trim();
    if (!name) throw new Error("On Signal needs a signal name");
    ctx.runtime.onSignal(name, (data) => emit({ data }));
  },
};
