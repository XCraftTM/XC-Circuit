// Components V2: a whole message built from components. The design is kept as
// Discord's own JSON (made in the Layout Builder), so every component and
// setting Discord has can be used. ${…} in its texts holds JavaScript.

/** A copy of a JSON value with `fn` applied to every string. */
function mapStrings(v, fn) {
  if (typeof v === "string") return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, fn)]));
  return v;
}

/** Calls `fn` with every { url } holder of pictures and files, nested ones included, plus component type and original raw url. */
function eachMedia(list, rawList, fn) {
  const items = list || [];
  const rawItems = Array.isArray(rawList) ? rawList : [];
  for (let i = 0; i < items.length; i++) {
    const c = items[i];
    const r = rawItems[i] || {};
    if (!c || typeof c !== "object") continue;
    if (c.type === 11 && c.media) fn(c.media, 11, r.media && r.media.url);
    if (c.type === 12) {
      const rItems = Array.isArray(r.items) ? r.items : [];
      for (let j = 0; j < (c.items || []).length; j++) {
        const item = c.items[j];
        if (item && item.media) fn(item.media, 12, rItems[j] && rItems[j].media && rItems[j].media.url);
      }
    }
    if (c.type === 13 && c.file) fn(c.file, 13, r.file && r.file.url);
    if (c.accessory) eachMedia([c.accessory], r.accessory ? [r.accessory] : [], fn);
    eachMedia(c.components, r.components, fn);
  }
}

/** A colour as a number: hex such as #FF5CA8 or FF5CA8 (#F5A, F5A), or a number. Empty: undefined. */
function hexColor(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v & 0xffffff;
  const s = String(v ?? "").trim().replace(/^#/, "");
  if (!s) return undefined;
  if (/^[0-9a-f]{6}$/i.test(s)) return parseInt(s, 16);
  if (/^[0-9a-f]{3}$/i.test(s)) return parseInt(s.replace(/./g, "$&$&"), 16);
  throw new Error(`"${String(v).trim()}" isn't a hex color: use one such as #FF5CA8 or FF5CA8`);
}

/** Turns containers' accent colours given as text into numbers (none when empty). */
function accentColors(list) {
  for (const c of Array.isArray(list) ? list : []) {
    if (!c || typeof c !== "object") continue;
    if (typeof c.accent_color === "string") {
      const n = hexColor(c.accent_color);
      if (n === undefined) delete c.accent_color;
      else c.accent_color = n;
    }
    accentColors(c.components);
  }
}

/** Clamps & removes empty media/text entries in a Components V2 tree so Discord accepts it. */
function cleanLayout(list) {
  const out = [];
  for (const c of Array.isArray(list) ? list : []) {
    if (!c || typeof c !== "object") continue;
    if (c.type === 10) {
      const content = String(c.content ?? "");
      if (!content.trim()) continue;
      c.content = [...content].slice(0, 4000).join("");
      out.push(c);
      continue;
    }
    if (c.type === 11) {
      const url = String(c.media?.url ?? "").trim();
      if (!url) continue;
      c.media.url = url;
      if (typeof c.description === "string") {
        if (!c.description.trim()) delete c.description;
        else c.description = [...c.description].slice(0, 1024).join("");
      }
      out.push(c);
      continue;
    }
    if (c.type === 12) {
      const items = (Array.isArray(c.items) ? c.items : []).filter((item) => {
        const url = String(item?.media?.url ?? "").trim();
        if (!url) return false;
        item.media.url = url;
        if (typeof item.description === "string") {
          if (!item.description.trim()) delete item.description;
          else item.description = [...item.description].slice(0, 1024).join("");
        }
        return true;
      });
      if (!items.length) continue;
      c.items = items.slice(0, 10);
      out.push(c);
      continue;
    }
    if (c.type === 13) {
      const url = String(c.file?.url ?? "").trim();
      if (!url) continue;
      c.file.url = url;
      out.push(c);
      continue;
    }
    if (c.type === 9) {
      const inner = cleanLayout(c.components);
      const acc = c.accessory ? cleanLayout([c.accessory])[0] : null;
      if (!inner.length) continue;
      if (!acc) {
        // Discord requires an accessory on every Section; unwrap its texts if a thumbnail URL was empty.
        out.push(...inner);
        continue;
      }
      c.components = inner.slice(0, 3);
      c.accessory = acc;
      out.push(c);
      continue;
    }
    if (c.type === 2) {
      if (typeof c.label === "string") {
        const trimmed = c.label.trim();
        if (!trimmed && c.emoji) delete c.label;
        else if (trimmed) c.label = [...trimmed].slice(0, 80).join("");
      }
      if (typeof c.custom_id === "string") c.custom_id = [...c.custom_id].slice(0, 100).join("");
      if (c.style === 5 && typeof c.url === "string") {
        const u = c.url.trim();
        if (u) c.url = u;
      }
      out.push(c);
      continue;
    }
    if ([3, 5, 6, 7, 8].includes(c.type)) {
      if (typeof c.custom_id === "string") c.custom_id = [...c.custom_id].slice(0, 100).join("");
      if (typeof c.placeholder === "string") {
        if (!c.placeholder.trim()) delete c.placeholder;
        else c.placeholder = [...c.placeholder].slice(0, 150).join("");
      }
      if (c.type === 3 && Array.isArray(c.options)) {
        const seen = new Set();
        const opts = [];
        for (const o of c.options) {
          if (!o || typeof o !== "object") continue;
          const label = String(o.label ?? "").trim();
          const value = String(o.value ?? label).trim();
          if (!label || !value || seen.has(value)) continue;
          seen.add(value);
          const clean = { ...o, label: [...label].slice(0, 100).join(""), value: [...value].slice(0, 100).join("") };
          if (typeof clean.description === "string") {
            if (!clean.description.trim()) delete clean.description;
            else clean.description = [...clean.description].slice(0, 100).join("");
          }
          opts.push(clean);
          if (opts.length >= 25) break;
        }
        c.options = opts;
      }
      const cap = c.type === 3 && Array.isArray(c.options) ? Math.max(1, c.options.length) : 25;
      if (c.max_values != null) c.max_values = Math.min(cap, Math.max(1, Math.floor(Number(c.max_values)) || 1));
      if (c.min_values != null) {
        const maxV = c.max_values ?? cap;
        c.min_values = Math.min(maxV, Math.max(0, Math.floor(Number(c.min_values)) || 0));
      }
      out.push(c);
      continue;
    }
    if (c.type === 1) {
      c.components = cleanLayout(c.components);
      if (!c.components.length) continue;
      out.push(c);
      continue;
    }
    if (c.type === 17) {
      c.components = cleanLayout(c.components);
      out.push(c);
      continue;
    }
    out.push(c);
  }
  return out;
}

module.exports = {
  id: "discord.build_layout",
  description:
    "Designs a whole message with Components V2: containers, text, sections with a picture or button, galleries, files, separators, buttons and menus. Connect it to Send Message set to Layout.",
  kind: "action",
  info: {
    name: "Build Layout",
    author: "XC Team",
    version: "1.0.1",
  },
  search: {
    category: "design",
    aliases: ["Components V2", "Container"],
    tags: ["components v2", "container", "section", "gallery", "embed"],
  },
  look: {
    icon: "layers",
    width: 300,
  },
  fields: {
    layout: {
      type: "layout",
      pin: false,
      // Names used in ${…} in the design's texts get an input, unless earlier blocks provide them.
      template: true,
      label: "Layout",
      default: {
        components: [
          {
            type: 17,
            accent_color: 0x00d8f0,
            components: [
              { type: 10, content: "## Hello ${user}!" },
              { type: 10, content: "This message is built from components." },
            ],
          },
        ],
      },
      description: "The message design. Open the Layout Builder to edit it.",
    },
  },
  outputs: {
    layout: { type: "discord.layout", description: "The finished message. Connect it to Send Message › Layout." },
  },

  run({ fields, ctx }) {
    const fs = require("fs");
    const path = require("path");
    const rawComponents = (fields.layout && fields.layout.components) || [];
    const components = mapStrings(rawComponents, (s) => ctx.fill(s, fields));
    // An accent colour given as ${…} text is hex by now: Discord wants a number.
    accentColors(components);
    // Pictures and files that are not on the web (file paths) are attached and
    // pointed at with attachment://. File components (type 13) require attachment://
    // even for web addresses, so https:// URLs on type 13 are fetched and attached.
    // Any path filled from ${…} is confined to <dataDir>/files (with realpath check).
    const files = [];
    const remoteFiles = [];
    const uniqueName = (raw) => {
      let base = "file";
      try {
        base = path.basename(/^https?:\/\//i.test(raw) ? new URL(raw).pathname : raw) || "file";
      } catch {
        base = path.basename(raw) || "file";
      }
      let name = base;
      let n = 1;
      while (files.some((f) => f.name === name) || remoteFiles.some((f) => f.name === name)) name = `${n++}-${base}`;
      return name;
    };
    const safeLocal = (url, fromPeople) => {
      if (!fromPeople) return url;
      const root = path.resolve((ctx.runtime && ctx.runtime.dataDir) || process.cwd(), "files");
      const full = path.resolve(root, url);
      if (full !== root && !full.startsWith(root + path.sep)) {
        throw new Error("A file filled in from ${…} in a layout must be a web address or inside the bot's files folder (data/files)");
      }
      let realRoot = root;
      try {
        realRoot = fs.realpathSync(root);
      } catch {}
      let realFull;
      try {
        realFull = fs.realpathSync(full);
      } catch (e) {
        if (e && e.code === "ENOENT") {
          throw new Error(`File "${url}" wasn't found in the bot's files folder (data/files).`);
        }
        throw new Error(`Couldn't open file "${url}": ${e.message}`);
      }
      if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) {
        throw new Error("A file filled in from ${…} in a layout must be a web address or inside the bot's files folder (data/files)");
      }
      if (!fs.statSync(realFull).isFile()) {
        throw new Error(`"${url}" is a folder, not a file.`);
      }
      return realFull;
    };
    eachMedia(components, rawComponents, (m, type, rawUrl) => {
      const url = String(m.url || "").trim();
      if (!url || /^attachment:\/\//i.test(url)) return;
      const fromPeople = typeof rawUrl === "string" && rawUrl.includes("${");
      if (/^https?:\/\//i.test(url)) {
        // Discord File components (type 13) only accept attachment:// URLs.
        if (type !== 13) return;
        const name = uniqueName(url);
        remoteFiles.push({ holder: m, url, name, fromPeople });
        return;
      }
      const attachment = safeLocal(url, fromPeople);
      const name = uniqueName(attachment);
      files.push({ attachment, name });
      m.url = `attachment://${name}`;
    });
    const cleaned = cleanLayout(components);
    if (!remoteFiles.length) return { layout: { components: cleaned, files } };
    return (async () => {
      for (const rf of remoteFiles) {
        if (ctx.util && ctx.util.fetch) {
          const { res, body } = await ctx.util.fetch(rf.url, { signal: AbortSignal.timeout(15000) }, { publicOnly: rf.fromPeople, maxBytes: 25 * 1024 * 1024 });
          if (!res.ok) throw new Error(`${rf.url} answered ${res.status}`);
          files.push({ attachment: body, name: rf.name });
        } else {
          files.push({ attachment: rf.url, name: rf.name });
        }
        rf.holder.url = `attachment://${rf.name}`;
      }
      return { layout: { components: cleaned, files } };
    })();
  },
};
