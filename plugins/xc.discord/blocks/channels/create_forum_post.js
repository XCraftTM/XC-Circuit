module.exports = {
  id: "discord.create_forum_post",
  kind: "action",
  info: {
    name: "Create Forum Post",
    description: "Starts a post in a forum channel, with tags.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "channels",
    aliases: ["Forum"],
    tags: ["forum", "post", "thread", "suggestion"],
  },
  look: {
    icon: "message",
  },
  requires: {
    permissions: ["ViewChannel", "SendMessages"],
  },
  fields: {
    forum: { type: "discord.channel", pin: "only", required: true, description: "The forum channel." },
    title: { type: "text", required: true, default: "New post", description: "The post's title." },
    text: { type: "textarea", default: "", description: "The first message." },
    embeds: { type: "list<discord.embed>", pin: "only", multi: true, description: "Embeds for the first message." },
    tags: { type: "any", default: "", description: "Tag names (comma separated) or a list of tag names/ids (they must exist in the forum)." },
  },
  outputs: {
    thread: { type: "discord.thread", description: "The post (a thread)." },
  },
  async run({ fields: f }) {
    if (!f.forum || typeof f.forum !== "object" || ![15, 16].includes(f.forum.type) || typeof f.forum.threads?.create !== "function") {
      throw new Error("Connect a forum or media channel");
    }
    const title = String(f.title ?? "").trim();
    if (!title) throw new Error("Give the forum post a title");
    const text = typeof f.text === "string" && f.text.trim() ? f.text : undefined;
    const embeds = (f.embeds || []).flat().filter(Boolean);
    if (!text && !embeds.length) throw new Error("Give the forum post some text or an embed for its first message");
    const rawTags = Array.isArray(f.tags)
      ? f.tags.flat(2).map((x) => (x && typeof x === "object" ? String(x.id ?? x.name ?? "") : String(x ?? ""))).map((s) => s.trim().toLowerCase()).filter(Boolean)
      : String(f.tags || "").split(/[,\r\n]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    const wanted = new Set(rawTags);
    const appliedTags = [...new Set(
      (f.forum.availableTags || [])
        .filter((t) => wanted.has(t.name.toLowerCase()) || wanted.has(String(t.id)))
        .map((t) => t.id),
    )].slice(0, 5);
    const thread = await f.forum.threads.create({ name: [...title].slice(0, 100).join(""), message: { content: text, embeds: embeds.length ? embeds : undefined }, appliedTags });
    return { thread };
  },
};
