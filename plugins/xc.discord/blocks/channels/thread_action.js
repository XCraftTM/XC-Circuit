const ACTIONS = { archive: "Archive (hide)", unarchive: "Unarchive", lock: "Lock (only mods can write)", unlock: "Unlock", add: "Add a member", remove: "Remove a member", join: "The bot joins", leave: "The bot leaves", rename: "Rename" };

module.exports = {
  id: "discord.thread_action",
  kind: "action",
  info: {
    name: "Thread Action",
    description: "Archives, locks, renames a thread, or adds and removes members (for private threads).",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "channels",
    aliases: ["Archive thread", "Lock thread"],
    tags: ["archive", "lock", "close", "add member", "ticket"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: {
      action: {
        archive: ["ManageThreads"],
        unarchive: ["ManageThreads"],
        lock: ["ManageThreads"],
        unlock: ["ManageThreads"],
        add: ["SendMessagesInThreads"],
        remove: ["ManageThreads"],
        rename: ["ManageThreads"],
      },
    },
  },
  fields: {
    thread: { type: "discord.channel", pin: "only", required: true, description: "The thread." },
    action: { type: "select", pin: false, default: "archive", choices: ACTIONS, description: "What to do." },
    user: { type: "any", pin: "only", required: true, show: { action: ["add", "remove"] }, description: "A user or member (or id)." },
    name: { type: "text", default: "", show: { action: ["rename"] }, description: "The new name." },
    reason: { type: "text", default: "", advanced: true, description: "Shown in the audit log." },
  },
  outputs: {
    thread: { type: "discord.thread", description: "The same thread." },
  },
  async run({ fields: f, ctx }) {
    const t = f.thread;
    if (!t || typeof t.isThread !== "function" || !t.isThread()) throw new Error("That channel isn't a thread");
    const h = ctx?.discord?.helpers;
    const reason = h?.cleanReason ? h.cleanReason(f.reason) : ([...String(f.reason ?? "").trim()].slice(0, 512).join("") || undefined);
    const rawUser = f.user && typeof f.user === "object" ? (f.user.id ?? f.user.user?.id) : f.user;
    const id = String(rawUser ?? "").trim().replace(/^<@!?(\d+)>$/, "$1");
    switch (f.action) {
      case "archive":
        await t.setArchived(true, reason);
        break;
      case "unarchive":
        await t.setArchived(false, reason);
        break;
      case "lock":
        await t.setLocked(true, reason);
        break;
      case "unlock":
        await t.setLocked(false, reason);
        break;
      case "add":
        if (!id || !/^\d{1,22}$/.test(id)) throw new Error("Connect a member or user (or give a valid user id)");
        await t.members.add(id);
        break;
      case "remove":
        if (!id || !/^\d{1,22}$/.test(id)) throw new Error("Connect a member or user (or give a valid user id)");
        await t.members.remove(id);
        break;
      case "join":
        await t.join();
        break;
      case "leave":
        await t.leave();
        break;
      case "rename": {
        const name = String(f.name ?? "").trim();
        if (!name) throw new Error("Give the thread a new name");
        await t.setName([...name].slice(0, 100).join(""), reason);
        break;
      }
      default:
        throw new Error(`Unknown thread action "${f.action}"`);
    }
    return { thread: t };
  },
};
