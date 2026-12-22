/** A colour as a number: hex such as #FF5CA8 or FF5CA8 (#F5A, F5A), or a number. Empty: undefined. */
function hexColor(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v & 0xffffff;
  const s = String(v ?? "").trim().replace(/^#/, "");
  if (!s) return undefined;
  if (/^[0-9a-f]{6}$/i.test(s)) return parseInt(s, 16);
  if (/^[0-9a-f]{3}$/i.test(s)) return parseInt(s.replace(/./g, "$&$&"), 16);
  throw new Error(`"${String(v).trim()}" isn't a hex color: use one such as #FF5CA8 or FF5CA8`);
}

/** A Discord embed URL, or undefined when empty (e.g. a server without a banner). */
function urlOf(raw, label, allowAttachment = true, ctx = null) {
  if (ctx?.discord?.helpers?.safeUrl) return ctx.discord.helpers.safeUrl(raw, { label, allowAttachment });
  const s = String(raw ?? "").trim();
  if (!s) return undefined;
  if (/^https?:\/\/[^\s]+$/i.test(s)) {
    try {
      const u = new URL(s);
      if (u.protocol === "http:" || u.protocol === "https:") return s;
    } catch {}
  }
  if (allowAttachment && /^attachment:\/\/[^\s]+$/i.test(s)) return s;
  throw new Error(`${label} isn't a valid ${allowAttachment ? "web or attachment://" : "web"} address: "${s}"`);
}

module.exports = {
  id: "discord.build_embed",
  kind: "action",
  info: {
    name: "Build Embed",
    description: "Creates a rich embed. Design it in the Embed Builder; ${…} in its texts holds JavaScript.",
    author: "XC Team",
    version: "2.1.0",
  },
  search: {
    category: "design",
    aliases: ["Embed", "Rich message"],
  },
  look: {
    icon: "embed",
    preview: "embed",
  },
  fields: {
    embed: {
      type: "embed",
      pin: false,
      // Names used in ${…} in the design's texts get an input, unless earlier blocks provide them.
      template: true,
      label: "Embed",
      default: { color: "#00D8F0", title: "", description: "", fields: [] },
      description: "The embed design. Open the Embed Builder to edit it.",
    },
  },
  outputs: {
    embed: { type: "discord.embed", description: "The finished embed. Connect it to Send Message." },
  },

  migrate(values, from) {
    // 1.x had one field per part of the embed.
    if (from === "1") {
      const embed = {
        color: values.color || "#00D8F0",
        title: values.title || "",
        description: values.description || "",
        footer: values.footer ? { text: values.footer } : undefined,
        image: values.image || "",
        thumbnail: values.thumbnail || "",
        timestamp: Boolean(values.timestamp),
        fields: [],
      };
      return { embed };
    }
    return values;
  },

  run({ fields, ctx }) {
    const { EmbedBuilder } = require("discord.js");
    const e = fields.embed || {};
    const fill = (s) => (ctx?.fill ? ctx.fill(s, fields) : String(s ?? ""));
    const embed = new EmbedBuilder();
    // A picked colour, or ${…} with a hex colour from the bot or an input.
    const color = hexColor(typeof e.color === "string" ? fill(e.color) : e.color);
    if (color !== undefined) embed.setColor(color);
    const title = e.title ? fill(e.title).slice(0, 256) : "";
    if (title.trim()) embed.setTitle(title);
    const titleUrl = e.url ? urlOf(fill(e.url), "Embed Title link", false, ctx) : undefined;
    if (titleUrl) embed.setURL(titleUrl);
    const description = e.description ? fill(e.description).slice(0, 4096) : "";
    if (description.trim()) embed.setDescription(description);
    if (e.author) {
      const name = e.author.name ? fill(e.author.name).slice(0, 256) : "";
      const iconURL = e.author.icon ? urlOf(fill(e.author.icon), "Embed Author icon URL", true, ctx) : undefined;
      const url = e.author.url ? urlOf(fill(e.author.url), "Embed Author link", false, ctx) : undefined;
      if (name.trim()) {
        embed.setAuthor({ name, iconURL, url });
      } else if (iconURL || url) {
        ctx.log?.warn?.("Build Embed: Author icon URL needs an Author name to show in Discord (use Thumbnail URL for a standalone corner picture).");
      }
    }
    const staticFields = [];
    for (const f of (e.fields || []).slice(0, 25)) {
      if (f && (f.name || f.value)) {
        const rawName = fill(f.name || "");
        const rawVal = fill(f.value || "");
        const name = (rawName.trim() ? rawName : "\u200b").slice(0, 256);
        const value = (rawVal.trim() ? rawVal : "\u200b").slice(0, 1024);
        staticFields.push({ name, value, inline: Boolean(f.inline) });
      }
    }
    const dynamicFields = [];
    if (typeof e.fields_from === "string" && e.fields_from.trim()) {
      const rawList = ctx?.fillValue ? ctx.fillValue(e.fields_from, fields) : fill(e.fields_from);
      if (ctx?.discord?.helpers?.parseEmbedFieldsList) {
        dynamicFields.push(...ctx.discord.helpers.parseEmbedFieldsList(rawList, { max: Math.max(0, 25 - staticFields.length) }));
      } else {
        const arr = Array.isArray(rawList) ? rawList.flat(2) : rawList == null || rawList === "" ? [] : [rawList];
        for (let i = 0; i < arr.length && staticFields.length + dynamicFields.length < 25; i++) {
          const item = arr[i];
          if (item == null) continue;
          if (typeof item === "string") {
            const sep = item.indexOf("|");
            const n = sep >= 0 ? item.slice(0, sep).trim() : `#${i + 1}`;
            const v = sep >= 0 ? item.slice(sep + 1).trim() : item.trim();
            if (n || v) dynamicFields.push({ name: (n || "\u200b").slice(0, 256), value: (v || "\u200b").slice(0, 1024), inline: sep >= 0 });
          } else if (typeof item === "object") {
            const n = String(item.name ?? item.title ?? item.key ?? `#${i + 1}`);
            const v = String(item.value ?? item.text ?? item.content ?? "");
            if (n.trim() || v.trim()) dynamicFields.push({ name: (n.trim() ? n : "\u200b").slice(0, 256), value: (v.trim() ? v : "\u200b").slice(0, 1024), inline: item.inline !== false });
          }
        }
      }
    }
    for (const f of [...staticFields, ...dynamicFields].slice(0, 25)) {
      embed.addFields(f);
    }
    if (e.footer) {
      const text = e.footer.text ? fill(e.footer.text).slice(0, 2048) : "";
      const iconURL = e.footer.icon ? urlOf(fill(e.footer.icon), "Embed Footer icon URL", true, ctx) : undefined;
      if (text.trim()) {
        embed.setFooter({ text, iconURL });
      } else if (iconURL) {
        ctx.log?.warn?.("Build Embed: Footer icon URL needs Footer text to show in Discord.");
      }
    }
    const image = e.image ? urlOf(fill(e.image), "Embed Image URL", true, ctx) : undefined;
    if (image) embed.setImage(image);
    const thumbnail = e.thumbnail ? urlOf(fill(e.thumbnail), "Embed Thumbnail URL", true, ctx) : undefined;
    if (thumbnail) embed.setThumbnail(thumbnail);
    if (e.time) {
      // A set time: a date, or a placeholder holding a date or a timestamp in ms.
      const value = fill(e.time).trim();
      const date = new Date(/^-?\d+$/.test(value) ? Number(value) : value);
      if (!Number.isNaN(date.getTime())) embed.setTimestamp(date);
    } else if (e.timestamp) embed.setTimestamp();

    const d = embed.data || {};
    const total =
      (d.title?.length || 0) +
      (d.description?.length || 0) +
      (d.author?.name?.length || 0) +
      (d.footer?.text?.length || 0) +
      (d.fields || []).reduce((sum, f) => sum + (f.name?.length || 0) + (f.value?.length || 0), 0);
    if (total > 6000) {
      throw new Error(`This embed is ${total} characters in total, which is over Discord's 6000-character limit across title, description, fields, author and footer.`);
    }
    return { embed };
  },
};
