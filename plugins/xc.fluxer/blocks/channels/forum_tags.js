const ACTIONS = {
  listTags: "List forum or media tags",
  setTags: "Set forum or media tags",
  activeThreads: "List active threads in server",
  archivedThreads: "List archived threads in channel",
};

const ARCHIVE_KINDS = {
  public: "Public archived",
  private: "Private archived",
};

function parseTagsInput(raw) {
  if (Array.isArray(raw)) return raw.slice(0, 20);
  const text = String(raw ?? "").trim();
  if (!text) return [];
  if (text.startsWith("[") && text.endsWith("]")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        return parsed
          .slice(0, 20)
          .map((t) => (typeof t === "string" ? { name: t.trim().slice(0, 50) } : t))
          .filter((t) => t && typeof t === "object" && String(t.name ?? "").trim());
      }
    } catch {
      // Plain tag names starting with "[" (e.g. "[Bug]") are treated as text below.
    }
  }
  return text
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 20)
    .map((name) => ({ name: name.slice(0, 50) }));
}

module.exports = {
  id: "fluxer.forum_tags",
  kind: "action",
  info: {
    name: "Forum Tags & Threads",
    description: "Lists or replaces a forum or media channel's tags, or lists active server threads and archived channel threads.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "channels",
    aliases: ["Forum tags", "Active threads", "Archived threads", "List threads", "Media tags"],
    tags: ["forum", "media", "tags", "threads"],
  },
  look: {
    icon: "tag",
  },
  requires: {
    permissions: {
      action: {
        setTags: ["ManageChannels"],
        archivedThreads: ["ReadMessageHistory"],
      },
    },
  },
  fields: {
    action: { type: "select", pin: false, default: "listTags", choices: ACTIONS, description: "What to do." },
    channel: {
      type: "fluxer.channel",
      pin: "only",
      show: { action: ["listTags", "setTags", "archivedThreads"] },
      description: "The forum, media, or parent channel.",
    },
    server: {
      type: "fluxer.server",
      pin: "only",
      show: { action: ["activeThreads"] },
      description: "The server.",
    },
    tags: {
      type: "textarea",
      default: "",
      show: { action: ["setTags"] },
      description: "One tag name per line (or comma-separated, or a JSON list of tag objects, up to 20). Replaces the channel's tags.",
    },
    archiveType: {
      type: "select",
      pin: false,
      default: "public",
      choices: ARCHIVE_KINDS,
      label: "Kind",
      show: { action: ["archivedThreads"] },
      description: "Public or private archived threads.",
    },
    limit: {
      type: "number",
      default: 50,
      min: 2,
      max: 100,
      show: { action: ["archivedThreads"] },
      description: "Maximum threads to fetch (2 to 100).",
    },
    reason: {
      type: "text",
      default: "",
      advanced: true,
      show: { action: ["setTags"] },
      description: "Why, for the audit log.",
    },
  },
  outputs: {
    tags: { type: "list<object>", description: "For tag actions: each tag's id, name, moderated and emoji." },
    threads: { type: "list<fluxer.thread>", description: "For thread listings: the threads." },
    names: { type: "list<text>", description: "Their names." },
    count: { type: "number", description: "How many." },
  },
  async run({ fields: f, ctx }) {
    const asArray = ctx.fluxer.asArray || ((v) => (Array.isArray(v) ? v : v && typeof v.values === "function" ? [...v.values()] : []));
    if (f.action === "activeThreads") {
      const server = await ctx.fluxer.server(f.server);
      if (typeof server.fetchActiveThreads !== "function") throw new Error("Server doesn't support listing active threads");
      const res = await server.fetchActiveThreads();
      const threads = asArray(res?.threads ?? res);
      return { tags: [], threads, names: threads.map((t) => String(t?.name ?? "")), count: threads.length };
    }
    const channel = await ctx.fluxer.channel(f.channel);
    if (f.action === "archivedThreads") {
      if (!channel.threads || typeof channel.threads.fetchArchived !== "function") throw new Error("This channel has no archived threads");
      const limit = ctx.fluxer.clampInt ? ctx.fluxer.clampInt(f.limit, 50, 2, 100) : Math.max(2, Math.min(100, Math.floor(Number.isFinite(Number(f.limit)) ? Number(f.limit) : 50)));
      const res = await channel.threads.fetchArchived({ type: f.archiveType === "private" ? "private" : "public", limit });
      const threads = asArray(res?.threads ?? res);
      return { tags: [], threads, names: threads.map((t) => String(t?.name ?? "")), count: threads.length };
    }
    if (f.action === "setTags") {
      if (typeof channel.setAvailableTags !== "function") throw new Error("Connect a forum or media channel");
      const tagsInput = parseTagsInput(f.tags);
      const reason = String(f.reason ?? "").trim() || undefined;
      const updated = await channel.setAvailableTags(tagsInput, reason);
      const tags = asArray(updated?.availableTags).length || updated?.availableTags ? asArray(updated?.availableTags) : tagsInput;
      return { tags, threads: [], names: tags.map((t) => String(t?.name ?? "")), count: tags.length };
    }
    if (f.action !== "listTags") throw new Error(`Unknown forum tags action "${f.action}"`);
    const tags = asArray(channel.availableTags);
    return { tags, threads: [], names: tags.map((t) => String(t?.name ?? "")), count: tags.length };
  },
};
