const WHEN = { create: "Created", update: "Changed", delete: "Deleted" };

module.exports = {
  id: "fluxer.on_thread_event",
  kind: "event",
  info: {
    name: "Thread Created, Changed or Deleted",
    description: "Runs when a thread or forum post is made, changed (archived, locked, renamed …) or deleted.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "channels",
    aliases: ["On thread", "Thread created", "Forum post created"],
  },
  look: {
    icon: "branch",
  },
  fields: {
    when: { type: "select", pin: false, default: "create", choices: WHEN, label: "When", description: "Which change." },
  },
  outputs: {
    thread: { type: "fluxer.thread", description: "The thread (as it is now, or was before deleting)." },
    before: { type: "fluxer.channel?", description: "For changes: the thread as it was." },
    server: { type: "fluxer.server?", description: "The server the thread is in." },
    name: { type: "text", description: "Its name." },
    parentId: { type: "text", label: "Parent id", description: "The channel or forum it is in." },
    serverId: { type: "text", label: "Server id", description: "The server the thread is in." },
  },
  listen(ctx, emit) {
    const client = ctx.fluxer.client;
    const out = (thread, before = null) => {
      if (!thread) return;
      const serverId = String(thread?.guildId ?? thread?.guild_id ?? thread?.guild?.id ?? before?.guildId ?? "");
      const server = thread?.guild ?? before?.guild ?? (serverId ? (client.guilds?.get?.(serverId) ?? null) : null);
      emit({
        thread,
        before,
        server,
        name: String(thread?.name ?? ""),
        parentId: String(thread?.parentId ?? thread?.parent_id ?? ""),
        serverId,
      });
    };
    if (ctx.fields.when === "update") client.on("threadUpdate", (before, thread) => out(thread, before));
    else client.on(ctx.fields.when === "delete" ? "threadDelete" : "threadCreate", (thread) => out(thread));
  },
};
