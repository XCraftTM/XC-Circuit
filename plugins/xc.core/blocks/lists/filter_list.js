const CHECKS = {
  eq: "Equals",
  ne: "Does not equal",
  contains: "Contains",
  notContains: "Does not contain",
  starts: "Starts with",
  ends: "Ends with",
  gt: "Greater than",
  gte: "Greater than or equal",
  lt: "Less than",
  lte: "Less than or equal",
  exists: "Is set (not empty)",
  empty: "Is empty",
  matches: "Matches regex",
};

const NEED_VALUE = Object.keys(CHECKS).filter((k) => k !== "exists" && k !== "empty");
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

function fallbackCompare(a, check, b, ignoreCase) {
  const norm = (v) => (ignoreCase && typeof v === "string" ? v.toLowerCase() : v);
  const str = (v) => (v == null ? "" : norm(String(v)));
  const num = (v) => (v === null || v === undefined || v === "" || typeof v === "boolean" || typeof v === "object" ? NaN : Number(v));
  switch (check) {
    case "eq":
      return Object.is(a, b) || (typeof a === "string" && typeof b === "string" ? str(a) === str(b) : String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase());
    case "ne":
      return !fallbackCompare(a, "eq", b, ignoreCase);
    case "contains":
      return str(a).includes(str(b));
    case "starts":
      return str(a).startsWith(str(b));
    case "ends":
      return str(a).endsWith(str(b));
    case "gt":
      return num(a) > num(b);
    case "gte":
      return num(a) >= num(b);
    case "lt":
      return num(a) < num(b);
    case "lte":
      return num(a) <= num(b);
    case "exists":
      return a != null && a !== "" && (!Array.isArray(a) || a.length > 0);
    case "empty":
      return a == null || a === "" || (Array.isArray(a) && a.length === 0);
    case "matches": {
      const re = new RegExp(String(b ?? ""), ignoreCase ? "i" : "");
      return re.test(String(a ?? ""));
    }
    default:
      throw new Error(`Unknown filter check "${check}"`);
  }
}

module.exports = {
  id: "core.filter_list",
  kind: "value",
  info: {
    name: "Filter List",
    description: "Keeps only items from a list that match a condition (optionally checking one property of each item, such as managed, bot, or type).",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "lists",
    aliases: ["Where", "Keep matching", "Search list", "Remove matching"],
    tags: ["filter", "where", "find", "matching", "array", "list"],
  },
  look: {
    icon: "search",
  },
  fields: {
    list: { type: "list<any>", pin: "only", required: true, description: "The list to filter." },
    property: {
      type: "text",
      default: "",
      label: "Property (optional)",
      description: "Property name or dot path on each item (e.g. bot, managed, type, price). Leave empty to check the item itself.",
    },
    check: { type: "select", pin: false, default: "eq", label: "Keep when", choices: CHECKS, description: "The condition an item must pass." },
    value: { type: "any", default: "", label: "Value", show: { check: NEED_VALUE }, description: "What to compare against." },
    ignoreCase: { type: "boolean", pin: false, default: true, advanced: true, label: "Ignore letter case", description: "Treat Upper and lower case letters as the same." },
  },
  outputs: {
    list: { type: "list<any>", description: "Items that matched." },
    removed: { type: "list<any>", description: "Items that did not match." },
    count: { type: "number", description: "How many items matched." },
  },
  define({ connected }) {
    const type = connected.list || "list<any>";
    return {
      outputs: {
        list: { type, description: "Items that matched." },
        removed: { type, description: "Items that did not match." },
      },
    };
  },
  run({ fields: f, ctx }) {
    const items = asList(f.list, ctx);
    const check = f.check || "eq";
    if (!Object.prototype.hasOwnProperty.call(CHECKS, check)) {
      throw new Error(`Unknown filter check "${check}"`);
    }
    const prop = String(f.property ?? "").trim();
    const ignoreCase = f.ignoreCase !== false;
    const cmp = (subject, op) =>
      typeof ctx?.util?.compare === "function" ? ctx.util.compare(subject, op, f.value, { ignoreCase }) : fallbackCompare(subject, op, f.value, ignoreCase);

    const list = [];
    const removed = [];
    for (const item of items) {
      const subject = prop ? readPath(item, prop) : item;
      const keep = check === "notContains" ? !cmp(subject, "contains") : cmp(subject, check);
      if (keep) list.push(item);
      else removed.push(item);
    }
    return { list, removed, count: list.length };
  },
};
