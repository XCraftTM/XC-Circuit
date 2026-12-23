// Components V2: a whole message built from components. The design is kept as
// Discord's own JSON (made in the Layout Builder), so every component and
// setting Discord has can be used. ${…} in its texts holds JavaScript.

/** A copy of a JSON value with `fn` applied to every string (skipping keys in `skipKeys`). */
function mapStrings(v, fn, skipKeys = null) {
  if (typeof v === "string") return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn, skipKeys));
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, skipKeys && skipKeys.has(k) ? x : mapStrings(x, fn, skipKeys)]));
  }
  return v;
}

const DYNAMIC_KEYS = new Set(["repeat_from", "options_from", "default_values_from", "buttons_from", "button_id_prefix", "button_style", "items_from", "item_id_prefix", "item_style"]);

function toArray(raw, ctx) {
  if (typeof ctx?.util?.asList === "function") return ctx.util.asList(raw);
  if (raw == null || raw === "") return [];
  if (Array.isArray(raw)) return raw;
  if (raw instanceof Map || (typeof raw === "object" && typeof raw.values === "function")) return [...raw.values()];
  if (raw instanceof Set) return [...raw];
  return [raw];
}

function evalList(expr, fields, ctx, extraVars = null) {
  const vars = extraVars ? { ...fields, ...extraVars } : fields;
  const val = ctx?.fillValue ? ctx.fillValue(expr, vars) : ctx?.fill ? ctx.fill(expr, vars) : expr;
  return toArray(val, ctx);
}

/**
 * Expands `repeat_from`, `options_from`, `default_values_from`, `buttons_from`
 * and `items_from` across a layout tree and strips all internal helper keys,
 * returning both expanded components and matching raw template entries for media trust checks.
 */
function expandLayout(list, fields, ctx, extraVars = null) {
  const fill = (s) => (ctx?.fill ? ctx.fill(s, extraVars ? { ...fields, ...extraVars } : fields) : String(s ?? ""));
  const h = ctx?.discord?.helpers;
  const out = [];
  const rawOut = [];
  for (const orig of Array.isArray(list) ? list : []) {
    if (!orig || typeof orig !== "object") continue;

    // Repeatable Text (10) or Section (9): clone once per element with ${item}, ${index}, ${number}.
    if ((orig.type === 10 || orig.type === 9) && typeof orig.repeat_from === "string" && orig.repeat_from.trim()) {
      const items = evalList(orig.repeat_from, fields, ctx, extraVars);
      const tpl = { ...orig };
      delete tpl.repeat_from;
      for (let i = 0; i < items.length; i++) {
        const subVars = { ...(extraVars || {}), item: items[i], index: i, number: i + 1 };
        const sub = expandLayout([tpl], fields, ctx, subVars);
        out.push(...sub.components);
        rawOut.push(...sub.raw);
      }
      continue;
    }

    // Action Row (1): handle `buttons_from` (auto-splitting >5 buttons across rows) or Select `options_from` / `default_values_from` or OverflowMenu.
    if (orig.type === 1) {
      const hasDynButtons = typeof orig.buttons_from === "string" && orig.buttons_from.trim();
      if (hasDynButtons) {
        const staticRow = expandLayout(
          (Array.isArray(orig.components) ? orig.components : []).filter((x) => x && (x.type === 2 || x.type === 25)),
          fields,
          ctx,
          extraVars,
        );
        const staticBtns = staticRow.components;
        const rawDyn = evalList(orig.buttons_from, fields, ctx, extraVars);
        const prefix = typeof orig.button_id_prefix === "string" ? fill(orig.button_id_prefix) : "";
        const defaultStyle = Number(orig.button_style) || 1;
        const dynBtns = h?.parseButtonsList
          ? h.parseButtonsList(rawDyn, { defaultStyle, idPrefix: prefix, max: Math.max(0, 25 - staticBtns.length) })
          : rawDyn
              .flat(2)
              .filter((x) => x != null && String(x).trim())
              .slice(0, Math.max(0, 25 - staticBtns.length))
              .map((x, idx) =>
                typeof x === "object" && (x.type === 2 || x.label || x.name)
                  ? {
                      type: 2,
                      style: Number(x.style) || defaultStyle,
                      label: String(x.label ?? x.name ?? "").slice(0, 80),
                      ...(x.url ? { style: 5, url: String(x.url) } : { custom_id: String(x.custom_id ?? x.customId ?? `${prefix}${x.value ?? x.id ?? idx + 1}`).slice(0, 100) }),
                    }
                  : { type: 2, style: defaultStyle, label: String(x).slice(0, 80), custom_id: `${prefix}${String(x)}`.slice(0, 100) },
              );
        const allBtns = [...staticBtns, ...dynBtns];
        for (let i = 0; i < allBtns.length; i += 5) {
          const chunk = allBtns.slice(i, i + 5);
          out.push({ type: 1, components: chunk });
          rawOut.push({ type: 1, components: chunk });
        }
        continue;
      }
      const sub = expandLayout(orig.components, fields, ctx, extraVars);
      const copy = { ...orig, components: sub.components };
      for (const k of DYNAMIC_KEYS) delete copy[k];
      out.push(copy);
      rawOut.push({ ...orig, components: sub.raw });
      continue;
    }

    // Collapsible (24): expand each collapsible item (including optional `repeat_from`) and recurse into its child components.
    if (orig.type === 24) {
      const items = [];
      const rawItems = [];
      for (const rawItem of Array.isArray(orig.items) ? orig.items : []) {
        if (!rawItem || typeof rawItem !== "object") continue;
        const expandOneItem = (tpl, vars) => {
          const itemFill = (s) => (ctx?.fill ? ctx.fill(s, vars ? { ...fields, ...vars } : fields) : String(s ?? ""));
          const sub = expandLayout(tpl.components, fields, ctx, vars);
          const itemOut = {
            ...tpl,
            label: itemFill(tpl.label ?? ""),
            components: sub.components,
          };
          if (typeof tpl.description === "string") itemOut.description = itemFill(tpl.description);
          delete itemOut.repeat_from;
          items.push(itemOut);
          rawItems.push({ ...tpl, components: sub.raw });
        };
        if (typeof rawItem.repeat_from === "string" && rawItem.repeat_from.trim()) {
          const listVal = evalList(rawItem.repeat_from, fields, ctx, extraVars);
          for (let i = 0; i < listVal.length && items.length < 10; i++) {
            const subVars = { ...(extraVars || {}), item: listVal[i], index: i, number: i + 1 };
            expandOneItem(rawItem, subVars);
          }
        } else if (items.length < 10) {
          expandOneItem(rawItem, extraVars);
        }
      }
      const copy = { ...orig, items };
      for (const k of DYNAMIC_KEYS) delete copy[k];
      out.push(copy);
      rawOut.push({ ...orig, items: rawItems });
      continue;
    }

    // Overflow Menu (25): expand groups, MenuActionItems (type 26), and optional dynamic `items_from`.
    if (orig.type === 25) {
      const groups = [];
      let remaining = 8;
      const seenIds = new Set();
      for (const g of Array.isArray(orig.groups) ? orig.groups : []) {
        if (!g || typeof g !== "object" || remaining <= 0 || groups.length >= 8) continue;
        const staticItems = Array.isArray(g.components)
          ? g.components.filter((x) => x && typeof x === "object").map((x) => {
              const mapped = mapStrings(x, fill, DYNAMIC_KEYS);
              if (mapped.custom_id) seenIds.add(String(mapped.custom_id).trim());
              return mapped;
            })
          : [];
        const takeStatic = staticItems.slice(0, remaining);
        remaining -= takeStatic.length;
        let dynItems = [];
        if (remaining > 0 && typeof g.items_from === "string" && g.items_from.trim()) {
          const rawDyn = evalList(g.items_from, fields, ctx, extraVars);
          const prefix = typeof g.item_id_prefix === "string" ? fill(g.item_id_prefix) : "";
          const defaultStyle = Number(g.item_style) || 1;
          dynItems = h?.parseMenuActionItemsList
            ? h.parseMenuActionItemsList(rawDyn, { defaultStyle, idPrefix: prefix, max: remaining, existingIds: seenIds })
            : rawDyn
                .flat(2)
                .filter((x) => x != null && String(x).trim())
                .slice(0, remaining)
                .map((x, idx) =>
                  typeof x === "object"
                    ? {
                        type: 26,
                        style: Number(x.style) || defaultStyle,
                        label: String(x.label ?? x.name ?? "").slice(0, 80),
                        ...(x.url ? { style: 3, url: String(x.url) } : { custom_id: String(x.custom_id ?? x.customId ?? `${prefix}${x.value ?? x.id ?? idx + 1}`).slice(0, 100) }),
                      }
                    : { type: 26, style: defaultStyle, label: String(x).slice(0, 80), custom_id: `${prefix}${String(x)}`.slice(0, 100) },
                );
          for (const d of dynItems) {
            if (d.custom_id) seenIds.add(d.custom_id);
          }
          remaining -= dynItems.length;
        }
        const merged = [...takeStatic, ...dynItems];
        if (!merged.length) continue;
        const groupOut = { components: merged };
        if (typeof g.label === "string" && g.label.trim()) groupOut.label = fill(g.label);
        groups.push(groupOut);
      }
      const copy = { ...orig, groups };
      for (const k of DYNAMIC_KEYS) delete copy[k];
      out.push(copy);
      rawOut.push(orig);
      continue;
    }

    // Section (9): expand text children and accessory (which may be a Thumbnail, Button or Overflow Menu).
    if (orig.type === 9) {
      const sub = expandLayout(orig.components, fields, ctx, extraVars);
      const copy = { ...orig, components: sub.components };
      let rawAcc = orig.accessory;
      if (orig.accessory && typeof orig.accessory === "object") {
        const accSub = expandLayout([orig.accessory], fields, ctx, extraVars);
        if (accSub.components[0]) copy.accessory = accSub.components[0];
        else delete copy.accessory;
        rawAcc = accSub.raw[0];
      }
      for (const k of DYNAMIC_KEYS) delete copy[k];
      out.push(copy);
      rawOut.push({ ...orig, components: sub.raw, ...(rawAcc ? { accessory: rawAcc } : {}) });
      continue;
    }

    // Media Gallery (12): merge static items with `items_from`.
    if (orig.type === 12) {
      const staticItems = Array.isArray(orig.items) ? orig.items.map((x) => mapStrings(x, fill, DYNAMIC_KEYS)) : [];
      const rawStatic = Array.isArray(orig.items) ? [...orig.items] : [];
      const dynItems = [];
      const rawDyn = [];
      if (typeof orig.items_from === "string" && orig.items_from.trim()) {
        const listVal = evalList(orig.items_from, fields, ctx, extraVars);
        const parsed = h?.parseMediaItemsList
          ? h.parseMediaItemsList(listVal, { max: Math.max(0, 10 - staticItems.length) })
          : listVal
              .flat(2)
              .filter(Boolean)
              .slice(0, Math.max(0, 10 - staticItems.length))
              .map((x) => (typeof x === "string" ? { media: { url: x } } : x?.media?.url ? x : x?.url ? { media: { url: x.url }, description: x.description, spoiler: Boolean(x.spoiler) } : null))
              .filter(Boolean);
        for (const p of parsed) {
          dynItems.push(p);
          // Mark dynamic media URLs as fromPeople so safeLocal enforces filesDir confinement.
          rawDyn.push({ media: { url: "${dynamic}" } });
        }
      }
      const copy = { ...orig, items: [...staticItems, ...dynItems].slice(0, 10) };
      for (const k of DYNAMIC_KEYS) delete copy[k];
      out.push(copy);
      rawOut.push({ ...orig, items: [...rawStatic, ...rawDyn].slice(0, 10) });
      continue;
    }

    // Select Menus (3, 5, 6, 7, 8): merge `options_from` (type 3) and `default_values_from` (types 5-8).
    if ([3, 5, 6, 7, 8].includes(orig.type)) {
      const copy = mapStrings(orig, fill, DYNAMIC_KEYS);
      if (orig.type === 3 && typeof orig.options_from === "string" && orig.options_from.trim()) {
        const staticOpts = Array.isArray(copy.options) ? copy.options : [];
        const existing = new Set(staticOpts.map((o) => String(o?.value ?? o?.label ?? "").trim()).filter(Boolean));
        const listVal = evalList(orig.options_from, fields, ctx, extraVars);
        const dynOpts = h?.parseOptionsList
          ? h.parseOptionsList(listVal, { max: Math.max(0, 25 - staticOpts.length), emojiAsJson: true, existingValues: existing })
          : listVal
              .flat(2)
              .filter((x) => x != null)
              .map((x) => (typeof x === "object" ? { label: String(x.label ?? x.name ?? x.value ?? x.id ?? ""), value: String(x.value ?? x.id ?? x.label ?? x.name ?? ""), ...(x.description ? { description: String(x.description) } : {}) } : { label: String(x), value: String(x) }))
              .filter((o) => o.label && o.value && !existing.has(o.value));
        copy.options = [...staticOpts, ...dynOpts].slice(0, 25);
      }
      if ([5, 6, 7, 8].includes(orig.type) && typeof orig.default_values_from === "string" && orig.default_values_from.trim()) {
        const staticDefs = Array.isArray(copy.default_values) ? copy.default_values : [];
        const listVal = evalList(orig.default_values_from, fields, ctx, extraVars);
        const dynDefs = h?.parseDefaultValuesList ? h.parseDefaultValuesList(listVal, orig.type) : [];
        const merged = [...staticDefs, ...dynDefs];
        if (merged.length) copy.default_values = merged.slice(0, 25);
      }
      for (const k of DYNAMIC_KEYS) delete copy[k];
      out.push(copy);
      rawOut.push(orig);
      continue;
    }

    // Container (17): recurse into children.
    if (orig.type === 17) {
      const sub = expandLayout(orig.components, fields, ctx, extraVars);
      const copy = mapStrings({ ...orig, components: [] }, fill, DYNAMIC_KEYS);
      copy.components = sub.components;
      for (const k of DYNAMIC_KEYS) delete copy[k];
      out.push(copy);
      rawOut.push({ ...orig, components: sub.raw });
      continue;
    }

    // Default (Text, Section, Button, File, Separator, Thumbnail …): fill strings & strip dynamic keys.
    const copy = mapStrings(orig, fill, DYNAMIC_KEYS);
    for (const k of DYNAMIC_KEYS) delete copy[k];
    out.push(copy);
    rawOut.push(orig);
  }
  return { components: out, raw: rawOut };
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
    if (c.type === 24 && Array.isArray(c.items)) {
      const rItems = Array.isArray(r.items) ? r.items : [];
      for (let j = 0; j < c.items.length; j++) {
        eachMedia(c.items[j]?.components, rItems[j]?.components, fn);
      }
    }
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
    if (c.type === 24 && Array.isArray(c.items)) {
      for (const item of c.items) accentColors(item?.components);
    }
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
      if (c.size !== undefined) {
        const sz = Number(c.size);
        if (!Number.isInteger(sz) || sz < 0 || sz > 4) delete c.size;
        else c.size = sz;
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
        if (u) c.url = [...u].slice(0, 512).join("");
      }
      out.push(c);
      continue;
    }
    if (c.type === 24) {
      const cleanedItems = [];
      for (const item of Array.isArray(c.items) ? c.items : []) {
        if (!item || typeof item !== "object") continue;
        const label = String(item.label ?? "").trim();
        if (!label) continue;
        // Discord forbids nesting a Collapsible or Container inside a Collapsible item.
        const inner = cleanLayout(item.components).filter((x) => x.type !== 24 && x.type !== 17).slice(0, 39);
        if (!inner.length) continue;
        const entry = {
          label: [...label].slice(0, 100).join(""),
          components: inner,
        };
        if (typeof item.description === "string" && item.description.trim()) {
          entry.description = [...item.description.trim()].slice(0, 100).join("");
        }
        if (typeof item.expanded === "boolean") entry.expanded = item.expanded;
        cleanedItems.push(entry);
        if (cleanedItems.length >= 10) break;
      }
      if (!cleanedItems.length) continue;
      c.items = cleanedItems;
      out.push(c);
      continue;
    }
    if (c.type === 25) {
      const cleanedGroups = [];
      let total = 0;
      const seenIds = new Set();
      for (const group of Array.isArray(c.groups) ? c.groups : []) {
        if (!group || typeof group !== "object" || total >= 8 || cleanedGroups.length >= 8) continue;
        const cleanedItems = [];
        for (const item of Array.isArray(group.components) ? group.components : []) {
          if (!item || typeof item !== "object" || total >= 8) continue;
          const label = String(item.label ?? "").trim();
          if (!label) continue;
          const style = [1, 2, 3].includes(Number(item.style)) ? Number(item.style) : 1;
          const entry = { type: 26, style, label: [...label].slice(0, 80).join("") };
          if (typeof item.description === "string" && item.description.trim()) {
            entry.description = [...item.description.trim()].slice(0, 100).join("");
          }
          if (item.emoji && typeof item.emoji === "object") entry.emoji = item.emoji;
          if (item.disabled) entry.disabled = true;
          if (style === 3) {
            const url = String(item.url ?? "").trim();
            if (!url) continue;
            entry.url = [...url].slice(0, 512).join("");
          } else {
            const cid = [...String(item.custom_id ?? "").trim()].slice(0, 100).join("");
            if (!cid || seenIds.has(cid)) continue;
            seenIds.add(cid);
            entry.custom_id = cid;
          }
          cleanedItems.push(entry);
          total++;
        }
        if (!cleanedItems.length) continue;
        const gOut = { components: cleanedItems };
        if (typeof group.label === "string" && group.label.trim()) {
          gOut.label = [...group.label.trim()].slice(0, 80).join("");
        }
        cleanedGroups.push(gOut);
      }
      if (!cleanedGroups.length) continue;
      c.groups = cleanedGroups;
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
    "Designs a whole message with Components V2: containers, collapsibles, text, sections with a picture, button or overflow menu, galleries, files, separators, buttons and menus. Connect it to Send Message set to Layout.",
  kind: "action",
  info: {
    name: "Build Layout",
    author: "XC Team",
    version: "1.2.0",
  },
  search: {
    category: "design",
    aliases: ["Components V2", "Container", "Collapsible", "Overflow menu"],
    tags: ["components v2", "container", "collapsible", "overflow", "section", "gallery", "embed"],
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
    const rawInput = (fields.layout && fields.layout.components) || [];
    const expanded = expandLayout(rawInput, fields, ctx);
    const components = expanded.components;
    const rawComponents = expanded.raw;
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
      const dataDir = path.resolve((ctx.runtime && ctx.runtime.dataDir) || process.cwd());
      const root = path.resolve((ctx.runtime && ctx.runtime.filesDir) || path.join(dataDir, "files"));
      const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
      const protectRoot = norm(root) === norm(dataDir);
      const folderLabel = protectRoot ? "the bot's folder" : "the bot's files folder (data/files)";
      let full;
      if (ctx.util && typeof ctx.util.safeFilePath === "function") {
        full = ctx.util.safeFilePath(root, url, { root: true, mode: "read", protectRoot });
      } else {
        full = path.resolve(root, url);
        if (full !== root && !full.startsWith(root + path.sep)) {
          throw new Error(`A file filled in from \${…} in a layout must be a web address or inside ${folderLabel}`);
        }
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
          throw new Error(`File "${url}" wasn't found in ${folderLabel}.`);
        }
        throw new Error(`Couldn't open file "${url}": ${e.message}`);
      }
      if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) {
        throw new Error(`A file filled in from \${…} in a layout must be a web address or inside ${folderLabel}`);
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
