const MODES = {
  text: "Formatted text",
  property: "A property of each item",
  option: "Select menu / modal option",
  field: "Embed field",
  button: "Button data",
  object: "Custom object",
};

const BUTTON_STYLES = {
  primary: "Blurple",
  secondary: "Grey",
  success: "Green",
  danger: "Red",
  link: "Link (URL)",
};

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

function asList(v, ctx) {
  if (typeof ctx?.util?.asList === "function") return ctx.util.asList(v);
  if (v == null) return [];
  if (Array.isArray(v)) return v;
  if (v instanceof Map || (typeof v === "object" && typeof v.values === "function" && typeof v.entries === "function" && typeof v.get === "function")) {
    return [...v.values()];
  }
  if (v instanceof Set) return [...v];
  if (typeof v === "string") return [v];
  if (typeof v[Symbol.iterator] === "function") return [...v];
  return [v];
}

function readPath(obj, pathStr) {
  const parts = String(pathStr ?? "")
    .split(".")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return obj;
  let cur = obj;
  for (const seg of parts) {
    if (cur == null || typeof cur !== "object") return undefined;
    if (FORBIDDEN.has(seg)) return undefined;
    if (cur instanceof Map) cur = cur.get(seg);
    else cur = cur[seg];
  }
  return cur;
}

function safeStr(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "symbol") return v.toString();
  try {
    return String(v);
  } catch {
    return "";
  }
}

function evalText(tpl, item, index, ctx) {
  const raw = String(tpl ?? "");
  if (!raw) return "";
  const vars = { item, index, number: index + 1 };
  if (typeof ctx?.fill === "function") return ctx.fill(raw, vars);
  // Minimal fallback when called directly without the full runtime.
  return raw.replace(/\$\{([^}]+)\}/g, (_, expr) => {
    const e = expr.trim();
    if (e === "item") return safeStr(item);
    if (e === "index") return String(index);
    if (e === "number") return String(index + 1);
    if (e.startsWith("item.")) return safeStr(readPath(item, e.slice(5)));
    return "";
  });
}

function evalValue(tpl, item, index, ctx) {
  const raw = String(tpl ?? "");
  const vars = { item, index, number: index + 1 };
  if (typeof ctx?.fillValue === "function") return ctx.fillValue(raw, vars);
  const t = raw.trim();
  if (t === "${item}") return item;
  if (t === "${index}") return index;
  if (t === "${number}") return index + 1;
  const m = /^\$\{\s*item\.([A-Za-z0-9_.$]+)\s*\}$/.exec(t);
  if (m) return readPath(item, m[1]);
  return evalText(raw, item, index, ctx);
}

function isTruthy(v) {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) && v !== 0;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    return s !== "" && s !== "false" && s !== "0" && s !== "no" && s !== "null" && s !== "undefined";
  }
  return Boolean(v);
}

module.exports = {
  id: "core.map_list",
  kind: "value",
  info: {
    name: "Map List",
    description:
      "Turns every item of a list into formatted text, a property, a select/modal option, an embed field, button data, or a custom object. Use ${item}, ${index} (from 0) and ${number} (from 1).",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "lists",
    aliases: ["Transform list", "Pluck", "Select options from list", "Fields from list", "Buttons from list"],
    tags: ["map", "transform", "pluck", "property", "options", "fields", "convert", "array"],
  },
  look: {
    icon: "repeat",
  },
  fields: {
    list: { type: "list<any>", pin: "only", required: true, description: "The list to transform." },
    as: { type: "select", pin: false, default: "text", label: "Turn each item into", choices: MODES, description: "What each item becomes." },
    format: {
      type: "text",
      template: false,
      default: "${item}",
      label: "Format",
      show: { as: ["text"] },
      description: "How each item looks. Use ${item} (or ${item.name}), ${index} (from 0) and ${number} (from 1).",
    },
    property: {
      type: "text",
      template: false,
      default: "name",
      label: "Property",
      show: { as: ["property"] },
      description: "Property name or dot path to read from each item (e.g. name, id, user.username).",
    },
    skipEmpty: {
      type: "boolean",
      pin: false,
      default: true,
      advanced: true,
      label: "Skip empty",
      show: { as: ["property"] },
      description: "Leave out items where the property is missing or empty.",
    },
    optLabel: {
      type: "text",
      template: false,
      default: "${item.name ?? item.label ?? item}",
      label: "Label",
      show: { as: ["option"] },
      description: "Shown to people. Uses ${item}, ${index} and ${number}.",
    },
    optValue: {
      type: "text",
      template: false,
      default: "${item.id ?? item.value ?? item}",
      label: "Value",
      show: { as: ["option"] },
      description: "Sent to your bot when picked.",
    },
    optDesc: {
      type: "text",
      template: false,
      default: "",
      label: "Description",
      show: { as: ["option"] },
      description: "Optional smaller text under the label.",
    },
    optEmoji: {
      type: "text",
      template: false,
      default: "",
      label: "Emoji",
      show: { as: ["option"] },
      description: "Optional emoji such as 👍 or <:name:id>.",
    },
    optDefault: {
      type: "text",
      template: false,
      default: "",
      advanced: true,
      label: "Picked if",
      show: { as: ["option"] },
      description: "Optional expression (e.g. ${item.selected} or ${index === 0}) to mark an option selected at first.",
    },
    fieldName: {
      type: "text",
      template: false,
      default: "${item.name ?? item.title ?? '#' + number}",
      label: "Field name",
      show: { as: ["field"] },
      description: "Heading of each embed field.",
    },
    fieldValue: {
      type: "textarea",
      template: false,
      default: "${item.value ?? item}",
      label: "Field value",
      show: { as: ["field"] },
      description: "Body of each embed field.",
    },
    fieldInline: {
      type: "boolean",
      pin: false,
      default: true,
      label: "Inline",
      show: { as: ["field"] },
      description: "Place fields side by side (up to 3 per row).",
    },
    btnLabel: {
      type: "text",
      template: false,
      default: "${item.name ?? item.label ?? item}",
      label: "Label",
      show: { as: ["button"] },
      description: "Text on each button.",
    },
    btnStyle: {
      type: "select",
      pin: false,
      default: "primary",
      label: "Style",
      choices: BUTTON_STYLES,
      show: { as: ["button"] },
      description: "Button color, or Link to open a web page.",
    },
    btnId: {
      type: "text",
      template: false,
      default: "btn:${item.id ?? item.value ?? item}",
      label: "Custom id / URL",
      show: { as: ["button"] },
      description: "Custom id sent to Button Pressed (or a https:// URL when Style is Link).",
    },
    btnEmoji: {
      type: "text",
      template: false,
      default: "",
      label: "Emoji",
      show: { as: ["button"] },
      description: "Optional emoji before the button label.",
    },
    mapping: {
      type: "textarea",
      template: false,
      default: "label: ${item.name ?? item}\nvalue: ${item.id ?? item}",
      label: "Properties",
      show: { as: ["object"] },
      description: "One per line: key: ${expression}. Uses ${item}, ${index} and ${number}.",
    },
  },
  outputs: {
    list: { type: "list<any>", description: "The transformed list." },
    count: { type: "number", description: "How many items are in the result." },
  },
  define({ values }) {
    const type = values.as === "text" ? "list<text>" : values.as === "property" ? "list<any>" : "list<object>";
    return { outputs: { list: { type, description: "The transformed list." } } };
  },
  run({ fields: f, ctx }) {
    const items = asList(f.list, ctx);
    const as = f.as || "text";
    let list;
    if (as === "text") {
      list = items.map((item, i) => evalText(f.format, item, i, ctx));
    } else if (as === "property") {
      const prop = String(f.property ?? "").trim();
      list = items.map((item) => (prop ? readPath(item, prop) : item));
      if (f.skipEmpty !== false) list = list.filter((v) => v != null && v !== "");
    } else if (as === "option") {
      const hasDef = Boolean(String(f.optDefault ?? "").trim());
      list = items
        .map((item, i) => {
          const label = evalText(f.optLabel, item, i, ctx).trim();
          const value = evalText(f.optValue, item, i, ctx).trim() || label;
          if (!label || !value) return null;
          const out = { label, value };
          const desc = evalText(f.optDesc, item, i, ctx).trim();
          if (desc) out.description = desc;
          const emoji = evalText(f.optEmoji, item, i, ctx).trim();
          if (emoji) out.emoji = emoji;
          if (hasDef && isTruthy(evalValue(f.optDefault, item, i, ctx))) out.default = true;
          return out;
        })
        .filter(Boolean);
    } else if (as === "field") {
      const inline = Boolean(f.fieldInline);
      list = items
        .map((item, i) => {
          const name = evalText(f.fieldName, item, i, ctx);
          const value = evalText(f.fieldValue, item, i, ctx);
          if (!name.trim() && !value.trim()) return null;
          return { name: name.trim() ? name : "\u200b", value: value.trim() ? value : "\u200b", inline };
        })
        .filter(Boolean);
    } else if (as === "button") {
      const style = f.btnStyle || "primary";
      list = items
        .map((item, i) => {
          const label = evalText(f.btnLabel, item, i, ctx).trim();
          const target = evalText(f.btnId, item, i, ctx).trim();
          const emoji = evalText(f.btnEmoji, item, i, ctx).trim();
          if (!label && !emoji) return null;
          const out = { label, style };
          if (style === "link") out.url = target;
          else out.custom_id = target || label;
          if (emoji) out.emoji = emoji;
          return out;
        })
        .filter(Boolean);
    } else if (as === "object") {
      const pairs = String(f.mapping ?? "")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
          const sep = line.indexOf(":");
          if (sep <= 0) return null;
          const key = line.slice(0, sep).trim();
          if (!key || FORBIDDEN.has(key)) return null;
          return [key, line.slice(sep + 1).trim()];
        })
        .filter(Boolean);
      list = items.map((item, i) => {
        const obj = {};
        for (const [k, expr] of pairs) {
          Object.defineProperty(obj, k, { value: evalValue(expr, item, i, ctx), writable: true, enumerable: true, configurable: true });
        }
        return obj;
      });
    } else {
      throw new Error(`Unknown Map List mode "${as}"`);
    }
    return { list, count: list.length };
  },
};
