const ACTIONS = { list: "List a forum's tags", add: "Add a tag to a forum", remove: "Remove a tag from a forum", apply: "Set a post's tags" };

/** Extracts tag names/ids from comma/newline text or a wired list of strings/objects. */
function tagTokens(raw) {
  if (raw == null || raw === "") return [];
  if (Array.isArray(raw)) {
    return raw
      .flat(2)
      .filter((x) => x != null)
      .map((x) => (typeof x === "object" ? String(x.id ?? x.name ?? "").trim() : String(x).trim()))
      .filter(Boolean);
  }
  return String(raw)
    .split(/[,\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Tags of a forum by name (or id), deduplicated. */
function tagIds(forum, names) {
  const wanted = tagTokens(names).map((s) => s.toLowerCase());
  const seen = new Set();
  const ids = [];
  for (const w of wanted) {
    const tag = forum.availableTags.find((t) => t.name.toLowerCase() === w || t.id === w);
    if (!tag) throw new Error(`The forum has no tag ${w}`);
    if (!seen.has(tag.id)) {
      seen.add(tag.id);
      ids.push(tag.id);
    }
  }
  return ids;
}

module.exports = {
  id: "discord.forum_tags",
  kind: "action",
  info: {
    name: "Forum Tags",
    description: "Lists, adds and removes a forum channel's tags, or sets which tags a post has (such as Solved for support forums). The bot needs Manage Channels, or Manage Threads to tag others' posts.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "channels",
    aliases: ["Tag post", "Mark solved", "Forum tag"],
    tags: ["forum", "tag", "post", "thread", "solved", "support"],
  },
  look: {
    icon: "tag",
  },
  requires: {
    permissions: {
      action: {
        add: ["ManageChannels"],
        remove: ["ManageChannels"],
        apply: ["ManageThreads"],
      },
    },
  },
  fields: {
    action: { type: "select", pin: false, default: "apply", choices: ACTIONS, description: "What to do." },
    forum: { type: "discord.channel?", pin: "only", show: { action: ["list", "add", "remove"] }, description: "The forum channel." },
    post: { type: "discord.channel?", pin: "only", show: { action: ["apply"] }, description: "The forum post (thread)." },
    tags: { type: "any", default: "", show: { action: ["add", "remove", "apply"] }, description: "Tag names (comma separated) or a list of tag names/objects. For apply: the post's tags afterwards (up to 5); empty = none." },
    emoji: { type: "text", default: "", show: { action: ["add"] }, description: "An emoji for a new tag (optional)." },
    modOnly: { type: "boolean", pin: false, default: false, show: { action: ["add"] }, label: "Only moderators", description: "Only members who can manage threads can use it." },
  },
  outputs: {
    tags: { type: "list<object>", description: "The forum's tags (id, name, emoji, modOnly), or the post's tags after apply." },
    names: { type: "list<text>", description: "Their names." },
  },
  async run({ fields: f, ctx }) {
    const emojiText = (e) => (e?.id ? (e.name ? `<:${e.name}:${e.id}>` : String(e.id)) : (e?.name ?? ""));
    const out = (tags) => ({ tags: tags.map((t) => ({ id: t.id, name: t.name, emoji: emojiText(t.emoji), modOnly: Boolean(t.moderated) })), names: tags.map((t) => t.name) });
    if (f.action === "apply") {
      const post = f.post;
      if (!post?.setAppliedTags || !post.parent?.availableTags) throw new Error("Connect a forum post");
      const ids = tagIds(post.parent, f.tags).slice(0, 5);
      await post.setAppliedTags(ids);
      return out(post.parent.availableTags.filter((t) => ids.includes(t.id)));
    }
    const forum = f.forum;
    if (!forum?.availableTags) throw new Error("Connect a forum channel");
    let tags = [...forum.availableTags];
    if (f.action === "add") {
      const names = tagTokens(f.tags);
      if (!names.length) throw new Error("Give at least one tag name to add");
      const emoji = String(f.emoji || "").trim();
      const custom = /<a?:\w+:(\d+)>/.exec(emoji);
      const emojiObj = custom
        ? { id: custom[1], name: null }
        : /^\d{15,22}$/.test(emoji)
          ? { id: emoji, name: null }
          : emoji
            ? { id: null, name: emoji }
            : null;
      for (const name of names) {
        if (tags.some((t) => t.name.toLowerCase() === name.toLowerCase())) continue;
        tags.push({ name: [...name].slice(0, 20).join(""), moderated: Boolean(f.modOnly), emoji: emojiObj });
      }
      if (tags.length > 20) {
        ctx?.log?.warn?.("Discord allows at most 20 tags on a forum channel; extra tags were skipped.");
        tags = tags.slice(0, 20);
      }
      const changed = await forum.setAvailableTags(tags);
      return out([...changed.availableTags]);
    }
    if (f.action === "remove") {
      const ids = tagIds(forum, f.tags);
      tags = tags.filter((t) => !ids.includes(t.id));
      const changed = await forum.setAvailableTags(tags);
      return out([...changed.availableTags]);
    }
    if (f.action !== "list") throw new Error(`Unknown forum tags action "${f.action}"`);
    return out(tags);
  },
};
