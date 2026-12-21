/** setTimeout overflows past 2^31 - 1 ms (~24.8 days); longer waits are split. */
const MAX_SLEEP_MS = 2 ** 31 - 1;

/** Waits `ms` ms, splitting >24.8-day waits and stopping cleanly when `signal` aborts. */
function sleep(ms, signal) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return Promise.reject(new Error("Wait time must be a finite number"));
  const abortErr = () => {
    if (signal && signal.reason !== undefined) return signal.reason;
    const e = new Error("Aborted");
    e.name = "AbortError";
    return e;
  };
  if (signal && signal.aborted) return Promise.reject(abortErr());
  let remaining = Math.max(0, n);
  return new Promise((resolve, reject) => {
    let timer = null;
    const onAbort = () => {
      clearTimeout(timer);
      timer = null;
      reject(abortErr());
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const step = () => {
      if (signal && signal.aborted) return;
      const chunk = Math.min(remaining, MAX_SLEEP_MS);
      remaining -= chunk;
      timer = setTimeout(() => {
        timer = null;
        if (remaining > 0) return step();
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve();
      }, chunk);
    };
    step();
  });
}

/** Runs `fn` every `ms` ms via chunked recursive setTimeout (safe past 24.8 days); returns a stop function. */
function safeInterval(fn, ms, signal) {
  const interval = Number(ms);
  if (!Number.isFinite(interval) || interval <= 0) {
    throw new Error("Interval must be a positive finite number");
  }
  let stopped = Boolean(signal && signal.aborted);
  let timer = null;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    timer = null;
    if (signal) signal.removeEventListener("abort", stop);
  };
  if (stopped) return stop;
  if (signal) signal.addEventListener("abort", stop, { once: true });
  const schedule = (remaining) => {
    if (stopped) return;
    const chunk = Math.min(remaining, MAX_SLEEP_MS);
    const left = remaining - chunk;
    timer = setTimeout(() => {
      timer = null;
      if (stopped) return;
      if (left > 0) return schedule(left);
      schedule(interval);
      fn();
    }, chunk);
  };
  schedule(interval);
  return stop;
}

/** Normalizes Arrays, Maps/Collections (values), Sets and non-string iterables into an Array. */
function asList(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v;
  if (v instanceof Map) return [...v.values()];
  if (v instanceof Set) return [...v];
  if (typeof v === "object" && !(v instanceof String) && typeof v[Symbol.iterator] === "function") return [...v];
  return [v];
}

/** JSON.stringify that handles circular references, BigInt, Symbols and Invalid Dates without crashing. */
function safeJson(v, space) {
  const ancestors = [];
  try {
    const out = JSON.stringify(
      v,
      function (_key, val) {
        if (typeof val === "bigint") return val.toString();
        if (val instanceof Date && Number.isNaN(val.getTime())) return null;
        if (typeof val === "symbol") return val.toString();
        if (val && typeof val === "object") {
          while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
          if (ancestors.includes(val)) return "[Circular]";
          ancestors.push(val);
        }
        return val;
      },
      space,
    );
    return out === undefined ? "null" : out;
  } catch {
    try {
      return String(v);
    } catch {
      return "[Object]";
    }
  }
}

/** Resolves `p` inside `<dataDir>/files`, blocking path traversal and symlink escapes. */
function safeFilePath(dataDir, p) {
  const root = path.resolve(dataDir || process.cwd(), "files");
  const raw = String(p ?? "").trim();
  if (raw.includes("\0")) throw new Error(`"${p}" isn't a valid file path`);
  if (path.posix.isAbsolute(raw) || path.win32.isAbsolute(raw)) {
    throw new Error(`"${p}" is a path on the computer: use one inside the bot's files folder, such as notes/today.txt`);
  }
  const within = (candidate, base) => {
    const rel = path.relative(base, candidate);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  const full = path.resolve(root, raw);
  if (!within(full, root)) {
    throw new Error(`"${p}" is outside the bot's files folder: use a path such as notes/today.txt`);
  }
  let realRoot = root;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    try {
      realRoot = path.join(fs.realpathSync(path.dirname(root)), path.basename(root));
    } catch {}
  }
  // Walk up to the deepest existing ancestor to catch symlinks (including dangling ones) escaping realRoot.
  let probe = full;
  const tail = [];
  for (;;) {
    try {
      const realProbe = fs.realpathSync(probe);
      const resolved = tail.length ? path.join(realProbe, ...tail.reverse()) : realProbe;
      if (!within(resolved, realRoot)) {
        throw new Error(`"${p}" points outside the bot's files folder`);
      }
      break;
    } catch (e) {
      if (e && e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
      // A dangling symlink causes realpathSync to throw ENOENT; check its target explicitly.
      try {
        const st = fs.lstatSync(probe);
        if (st.isSymbolicLink()) {
          const linkTarget = path.resolve(path.dirname(probe), fs.readlinkSync(probe));
          if (!within(linkTarget, root) && !within(linkTarget, realRoot)) {
            throw new Error(`"${p}" points outside the bot's files folder`);
          }
        }
      } catch (le) {
        if (le && le.code !== "ENOENT" && le.code !== "ENOTDIR") throw le;
      }
      if (probe === root) break;
      const parent = path.dirname(probe);
      if (parent === probe) break;
      tail.push(path.basename(probe));
      probe = parent;
    }
  }
  return full;
}

const UTIL = {
  sleep,
  safeInterval,
  asList,
  safeJson,
  safeFilePath,
  /** fetch() with a size limit and, with publicOnly, only public addresses (redirects too): { res, body }. */
  fetch: guardedFetch,
  /** Throws unless a web address is public (not this computer or a private network). */
  checkPublic,
  isURL: (s) => {
    try {
      return Boolean(new URL(String(s)));
    } catch {
      return false;
    }
  },
  id: (n = 10) => Array.from({ length: n }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join(""),
  shuffle: (list) => {
    // Fisher-Yates: every order is equally likely (sorting by a random
    // comparison is not).
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  },
  typeOf: (v) => (v === null ? "null" : Array.isArray(v) ? "list" : typeof v),
  compare,
};

/** A number, or a text that is one ("5", " 2.5 "); otherwise null. */
function asNumber(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** What a value is compared as: a date's time, a Discord object's id. */
function comparable(v) {
  if (v instanceof Date) return v.getTime();
  if (v && typeof v === "object" && !Array.isArray(v) && typeof v.id === "string") return v.id;
  return v;
}

function textOf(v, ignoreCase) {
  let s;
  if (v == null) s = "";
  else if (v instanceof Date) s = Number.isNaN(v.getTime()) ? "" : v.toISOString();
  else if (typeof v === "object") s = safeJson(v);
  else if (typeof v === "symbol") s = v.toString();
  else s = String(v);
  return ignoreCase ? s.toLowerCase() : s;
}

/**
 * Whole numbers too long for JavaScript's numbers to hold exactly, such as
 * Discord ids (18-19 digits), as BigInts; null for anything else. Two
 * different ids would otherwise round to the same number.
 */
function asBigInt(v) {
  const s = typeof v === "bigint" ? v.toString() : typeof v === "string" ? v.trim() : typeof v === "number" && Number.isSafeInteger(v) ? String(v) : null;
  return s !== null && /^-?\d+$/.test(s) ? BigInt(s) : null;
}

/** Both as BigInts when either is a whole number longer than a number holds exactly. */
function bigPair(a, b) {
  const [x, y] = [asBigInt(a), asBigInt(b)];
  if (x === null || y === null) return null;
  const big = (n) => n > BigInt(Number.MAX_SAFE_INTEGER) || n < -BigInt(Number.MAX_SAFE_INTEGER);
  return big(x) || big(y) ? [x, y] : null;
}

function same(a, b, ignoreCase) {
  a = comparable(a);
  b = comparable(b);
  if ((typeof a === "number" && Number.isNaN(a)) || (typeof b === "number" && Number.isNaN(b))) return false;
  if (a == null || b == null) return (a ?? "") === (b ?? "");
  const big = bigPair(a, b);
  if (big) return big[0] === big[1];
  const [x, y] = [asNumber(a), asNumber(b)];
  if (x !== null && y !== null) return x === y;
  return textOf(a, ignoreCase) === textOf(b, ignoreCase);
}

/** Negative, zero or positive: numbers by value, dates by time, texts alphabetically. */
function order(a, b, ignoreCase) {
  a = comparable(a);
  b = comparable(b);
  if ((typeof a === "number" && Number.isNaN(a)) || (typeof b === "number" && Number.isNaN(b))) return NaN;
  const big = bigPair(a, b);
  if (big) return big[0] === big[1] ? 0 : big[0] > big[1] ? 1 : -1;
  const [x, y] = [asNumber(a), asNumber(b)];
  if (x !== null && y !== null) return x - y;
  return textOf(a, ignoreCase).localeCompare(textOf(b, ignoreCase));
}

function isEmpty(v) {
  if (v == null) return true;
  if (v instanceof Date) return Number.isNaN(v.getTime());
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v.size === "number") return v.size === 0;
  if (typeof v === "object") return Object.keys(v).length === 0;
  return false;
}

/** `/pattern/flags` or a plain pattern. */
function pattern(p, ignoreCase) {
  const raw = textOf(p, false);
  const m = /^\/(.*)\/([a-z]*)$/s.exec(raw);
  const [source, flags] = m ? [m[1], m[2]] : [raw, ""];
  try {
    return new RegExp(source, ignoreCase && !flags.includes("i") ? flags + "i" : flags);
  } catch (e) {
    throw new Error(`Invalid pattern "${raw}": ${e.message}`);
  }
}

function contains(a, b, ignoreCase) {
  if (Array.isArray(a)) return a.some((x) => same(x, b, ignoreCase));
  if (a instanceof Map || (a && typeof a.has === "function" && typeof a.values === "function")) {
    return a.has(comparable(b)) || [...a.values()].some((x) => same(x, b, ignoreCase));
  }
  if (a && typeof a === "object") return Object.prototype.hasOwnProperty.call(a, textOf(b, false));
  return textOf(a, ignoreCase).includes(textOf(b, ignoreCase));
}

/**
 * The Compare and Check blocks: whether `a` passes `check` against `b` (and
 * `c`, the upper end for between). Numbers and numeric texts compare as
 * numbers, dates by time, Discord objects by id.
 */
function compare(a, check, b, { c, ignoreCase = false } = {}) {
  switch (check) {
    case "eq":
      return same(a, b, ignoreCase);
    case "ne":
      return !same(a, b, ignoreCase);
    case "gt":
      return order(a, b, ignoreCase) > 0;
    case "lt":
      return order(a, b, ignoreCase) < 0;
    case "gte":
      return order(a, b, ignoreCase) >= 0;
    case "lte":
      return order(a, b, ignoreCase) <= 0;
    case "between":
      return order(a, b, ignoreCase) >= 0 && order(a, c, ignoreCase) <= 0;
    case "contains":
      return contains(a, b, ignoreCase);
    case "not_contains":
      return !contains(a, b, ignoreCase);
    case "starts":
      return textOf(a, ignoreCase).startsWith(textOf(b, ignoreCase));
    case "ends":
      return textOf(a, ignoreCase).endsWith(textOf(b, ignoreCase));
    case "matches":
      return pattern(b, ignoreCase).test(textOf(a, false));
    case "one_of": {
      const options = Array.isArray(b) ? b : textOf(b, false).split(",").map((s) => s.trim());
      return options.some((o) => same(a, o, ignoreCase));
    }
    case "empty":
      return isEmpty(a);
    case "not_empty":
      return !isEmpty(a);
    case "number":
      return asNumber(a) !== null;
    case "true":
      return typeof a === "string" ? !["", "false", "0", "no", "off"].includes(a.trim().toLowerCase()) : Boolean(a);
    case "false":
      return !compare(a, "true", b);
    default:
      throw new Error(`Unknown check "${check}"`);
  }
}

function makeLogger(rt, node) {
  const write = (level) => (...parts) => {
    const text = parts.map((p) => (typeof p === "string" ? p : inspect(p))).join(" ");
    if (rt.debug) {
      rt.emit("log", { level, text, ws: node ? node.graph.key : undefined, node: node ? node.id : undefined });
    } else {
      const colors = { info: 36, success: 32, warn: 33, error: 31, debug: 90 };
      const time = new Date().toLocaleTimeString();
      (level === "error" ? console.error : console.log)(`\x1b[90m${time}\x1b[0m \x1b[${colors[level] || 0}m${level.toUpperCase().padEnd(7)}\x1b[0m ${hideSecrets(text)}`);
    }
  };
  return { info: write("info"), success: write("success"), warn: write("warn"), error: write("error"), debug: write("debug") };
}

/** Short texts for a block's outputs, for the editor's wire tooltips. */
function previews(outputs) {
  const out = {};
  for (const [k, v] of Object.entries(outputs || {})) out[k] = preview(v);
  return out;
}

/**
 * A value in a few words: texts quoted (and cut), lists with their first
 * items, Discord and Fluxer objects by class, name and id, anything else as
 * Node's inspect would show it.
 */
function preview(v, room = 300) {
  const cut = (s) => (s.length > room ? `${s.slice(0, room)}…` : s);
  if (v === undefined) return "nothing";
  if (v === null) return "null";
  if (typeof v === "string") return JSON.stringify(cut(v));
  if (typeof v === "function") return "a function";
  if (typeof v !== "object") return String(v);
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "Invalid date" : v.toISOString();
  if (Array.isArray(v)) {
    const first = v.slice(0, 3).map((x) => preview(x, 60));
    return `list of ${v.length}${first.length ? `: ${first.join(", ")}${v.length > 3 ? ", …" : ""}` : ""}`;
  }
  const kind = v.constructor && v.constructor.name;
  if (kind && kind !== "Object") {
    let label = "";
    try {
      label = v.tag ?? v.username ?? v.displayName ?? v.name ?? v.title ?? "";
    } catch {
      label = "";
    }
    const id = typeof v.id === "string" || typeof v.id === "number" ? ` (${v.id})` : "";
    return `${kind.replace(/^_/, "")}${label ? ` ${cut(String(label))}` : ""}${id}`;
  }
  return cut(inspect(v).replace(/\s+/g, " "));
}

function inspect(v) {
  try {
    return require("util").inspect(v, { depth: 2, breakLength: 120 });
  } catch {
    return String(v);
  }
}

function mapApi(map) {
  return {
    get: (k, fallback) => (map.has(k) ? map.get(k) : fallback),
    set: (k, v) => void map.set(k, v),
    delete: (k) => map.delete(k),
    has: (k) => map.has(k),
  };
}

function getOr(map, key, make) {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
}

function getOrObj(obj, key) {
  const found = readOwn(obj, key);
  if (found && typeof found === "object") return found;
  putOwn(obj, key, {});
  return readOwn(obj, key);
}

/** Whether `key` is the object's own: not `constructor` or `toString`, which every object has. */
function owns(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** The object's own `key`, or undefined. */
function readOwn(obj, key) {
  if (!owns(obj, key)) return undefined;
  return key === "__proto__" ? Object.getOwnPropertyDescriptor(obj, key).value : obj[key];
}

/**
 * Sets the object's own `key`. Also `__proto__`, which a plain assignment
 * takes for what the object inherits from: the value wasn't kept, and
 * everything in it then showed up under the object's other names.
 */
function putOwn(obj, key, value) {
  if (key === "__proto__") Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
  else obj[key] = value;
}

function splitPin(s) {
  const i = s.indexOf(".");
  return [s.slice(0, i), s.slice(i + 1)];
}

/** Reads KEY=VALUE lines from a .env file into process.env (existing values win). */
function loadDotEnv(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m || m[1] in process.env) continue;
    process.env[m[1]] = dotEnvValue(m[2]);
  }
}

/**
 * A .env value: inside quotes as written; otherwise trimmed, with a comment
 * after ` #` left out (`TOKEN=abc # mine` is `abc`).
 */
function dotEnvValue(raw) {
  // In double quotes, \" and \\ stand for a quote and a backslash: the export
  // writes values with a # or a quote in them so.
  const text = raw.trimStart();
  if (text[0] === '"') {
    let out = "";
    for (let i = 1; i < text.length; i++) {
      if (text[i] === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) out += text[++i];
      else if (text[i] === '"') return out;
      else out += text[i];
    }
  }
  const quoted = /^\s*(['"])(.*?)\1/.exec(raw);
  if (quoted) return quoted[2];
  return raw.replace(/(^|\s)#.*$/, "").trim();
}
