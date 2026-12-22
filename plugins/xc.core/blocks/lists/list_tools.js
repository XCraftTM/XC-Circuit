// Each tool: label, whether it needs the second input, output type ("item" = element type).
const TOOLS = {
  length: ["Length", false, "number"],
  first: ["First item", false, "item"],
  last: ["Last item", false, "item"],
  at: ["Item at position", true, "item"],
  contains: ["Contains", true, "boolean"],
  indexOf: ["Position of", true, "number"],
  add: ["Add item", true, "list"],
  remove: ["Remove item", true, "list"],
  join: ["Join into text", true, "text"],
  reverse: ["Reverse", false, "list"],
  sort: ["Sort", false, "list"],
  sortDesc: ["Sort descending", false, "list"],
  sortBy: ["Sort by property", true, "list"],
  unique: ["Remove duplicates", false, "list"],
  flatten: ["Flatten nested lists", false, "list"],
  random: ["Random item", false, "item"],
  shuffle: ["Shuffle", false, "list"],
  slice: ["First N items", true, "list"],
  page: ["Page of items", true, "list"],
};

const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

function readPath(obj, pathStr) {
  const parts = String(pathStr ?? "")
    .split(".")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return obj;
  let cur = obj;
  for (const seg of parts) {
    if (cur == null || typeof cur !== "object" || FORBIDDEN.has(seg)) return undefined;
    cur = cur instanceof Map ? cur.get(seg) : cur[seg];
  }
  return cur;
}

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

function safeStr(v) {
  if (v == null) return "";
  try {
    return String(v);
  } catch {
    return "";
  }
}

function shuffleList(items, ctx) {
  if (typeof ctx?.util?.shuffle === "function") return ctx.util.shuffle(items);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function equals(a, b, ctx) {
  if (Object.is(a, b)) return true;
  if (a == null || b == null) return a === b;
  if (typeof a === "boolean" || typeof b === "boolean") return a === b;
  if (typeof ctx?.util?.compare === "function") {
    try {
      return ctx.util.compare(a, "eq", b);
    } catch {
      return false;
    }
  }
  const idOf = (v) => (v && typeof v === "object" && !Array.isArray(v) && typeof v.id === "string" ? v.id : v);
  const x = idOf(a);
  const y = idOf(b);
  if (Object.is(x, y)) return true;
  if ((typeof x === "number" || (typeof x === "string" && x.trim() !== "")) && (typeof y === "number" || (typeof y === "string" && y.trim() !== ""))) {
    const nx = Number(x);
    const ny = Number(y);
    if (Number.isFinite(nx) && Number.isFinite(ny) && Math.abs(nx) <= Number.MAX_SAFE_INTEGER && Math.abs(ny) <= Number.MAX_SAFE_INTEGER) {
      return nx === ny;
    }
  }
  return false;
}

function parseIntArg(v, label) {
  if (v === null || v === undefined || v === "" || typeof v === "boolean" || typeof v === "object") {
    throw new Error(`${label} must be a whole number`);
  }
  const n = Number(v);
  if (!Number.isInteger(n)) throw new Error(`${label} must be a whole number, not "${v}"`);
  return n;
}

function sortList(items, desc = false) {
  const factor = desc ? -1 : 1;
  if (items.every((x) => typeof x === "number" && Number.isFinite(x))) {
    return [...items].sort((a, b) => (a - b) * factor);
  }
  return [...items].sort((a, b) => safeStr(a).localeCompare(safeStr(b)) * factor);
}

function sortByProperty(items, spec) {
  const raw = String(spec ?? "").trim();
  if (!raw) return sortList(items);
  const desc = raw.startsWith("-");
  const path = desc || raw.startsWith("+") ? raw.slice(1).trim() : raw;
  const factor = desc ? -1 : 1;
  const keyed = items.map((item, i) => ({ item, i, val: readPath(item, path) }));
  keyed.sort((a, b) => {
    const an = typeof a.val === "number" && Number.isFinite(a.val);
    const bn = typeof b.val === "number" && Number.isFinite(b.val);
    if (an && bn) return (a.val - b.val) * factor || a.i - b.i;
    const cmp = safeStr(a.val).localeCompare(safeStr(b.val)) * factor;
    return cmp || a.i - b.i;
  });
  return keyed.map((k) => k.item);
}

function pageOf(items, spec) {
  const parts = String(spec ?? "1")
    .split(/[,/\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const page = Math.max(1, Math.floor(Number(parts[0])) || 1);
  const size = Math.max(1, Math.floor(Number(parts[1])) || 25);
  const start = (page - 1) * size;
  return items.slice(start, start + size);
}

module.exports = {
  id: "core.list_tools",
  kind: "value",
  info: {
    name: "List Tools",
    description: "Reads or changes a list: length, first/last, contains, add, remove, join, sort, random …",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "lists",
    aliases: ["Array tools", "Shuffle", "Sort"],
    tags: ["array", "length", "join", "sort", "random", "contains"],
  },
  look: {
    icon: "repeat",
  },
  pure: false,
  fields: {
    list: { type: "list<any>", pin: "only", required: true, description: "The list." },
    tool: { type: "select", pin: false, default: "length", choices: Object.fromEntries(Object.entries(TOOLS).map(([k, [l]]) => [k, l])), description: "What to do." },
    other: {
      type: "any",
      default: "",
      label: "With",
      description: "The item, position, separator, property name (use -prop for descending), count, or page (\"1, 25\"), depending on the tool.",
      show: { tool: Object.keys(TOOLS).filter((k) => TOOLS[k][1]) },
    },
  },
  outputs: {
    result: { type: "any", description: "The result." },
  },
  define({ values, connected }) {
    const [label, , out] = TOOLS[values.tool] || TOOLS.length;
    const element = circuit.types.elementOf(connected.list);
    const type = out === "item" ? element : out === "list" ? connected.list || "list<any>" : out;
    return { outputs: { result: { type, label, description: `${label} of the list.` } } };
  },
  run({ fields: { list, tool, other }, ctx }) {
    const l = asList(list, ctx);
    const handlers = {
      length: () => l.length,
      first: () => l[0],
      last: () => l[l.length - 1],
      at: () => l.at(parseIntArg(other, "Position")),
      contains: () => l.some((x) => equals(x, other, ctx)),
      indexOf: () => l.findIndex((x) => equals(x, other, ctx)),
      add: () => [...l, other],
      remove: () => l.filter((x) => !equals(x, other, ctx)),
      join: () => l.map((x) => safeStr(x)).join(other === undefined || other === null ? ", " : safeStr(other)),
      reverse: () => [...l].reverse(),
      sort: () => sortList(l),
      sortDesc: () => sortList(l, true),
      sortBy: () => sortByProperty(l, other),
      unique: () => [...new Set(l)],
      flatten: () => l.flat(1),
      random: () => (l.length ? l[Math.floor(Math.random() * l.length)] : undefined),
      shuffle: () => shuffleList(l, ctx),
      slice: () => {
        const count = parseIntArg(other, "Count");
        if (count < 0) throw new Error(`Count must be 0 or more, not "${other}"`);
        return l.slice(0, count);
      },
      page: () => pageOf(l, other),
    };
    if (!Object.prototype.hasOwnProperty.call(handlers, tool)) {
      throw new Error(`Unknown list tool "${tool}"`);
    }
    return { result: handlers[tool]() };
  },
};
