/**
 * Types an unconnected input takes from the event that started the run, when
 * it gives one by the same name: how to answer (the interaction) and where
 * (the server). Never users, members, channels or messages: an unconnected
 * Ban or Delete Channel mustn't hit whoever started it.
 */
const CONTEXT_TYPES = ["discord.interaction", "discord.guild", "fluxer.server"];
function isContextType(type) {
  return CONTEXT_TYPES.includes(String(type || "").replace(/\?$/, ""));
}

/** Whether ${…} in a field is filled in: text fields, fields for any value and colours, unless `template: false`. */
function templated(f) {
  if (typeof f.template === "boolean") return f.template;
  return ["text", "textarea", "string", "any", "color"].includes(String(f.type || "").replace(/\?$/, "")) && !f.choices;
}

/** A field that takes any kind of value (Check's Value, Set Variable's value). */
function isAnyType(f) {
  return String(f.type || "").replace(/\?$/, "") === "any";
}

/**
 * Turns a template expression's result into text without throwing on Symbols,
 * Object.create(null), Invalid Dates, BigInts or circular objects, and shows
 * plain objects as JSON instead of "[object Object]".
 */
function stringifyValue(v, seen = new WeakSet()) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "symbol") return v.toString();
  if (typeof v !== "object") return String(v);
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString();
  if (Array.isArray(v)) {
    if (seen.has(v)) return "[Circular]";
    seen.add(v);
    try {
      return v.map((x) => stringifyValue(x, seen)).join(",");
    } finally {
      seen.delete(v);
    }
  }
  if (typeof v.toString === "function" && v.toString !== Object.prototype.toString) {
    try {
      return String(v);
    } catch {
      return safeJson(v);
    }
  }
  return safeJson(v);
}

/**
 * Like fillTemplate, but a text that is just one ${…} (spaces around it
 * allowed) gives the expression's value as it is: an object, a number, a
 * list. Anything else is filled in as text.
 */
function fillValue(text, run, fields, placed = {}, excludeField) {
  const t = text.trim();
  if (t.startsWith("${") && expressionEnd(t, 2) === t.length - 1) {
    const expr = t.slice(2, -1);
    try {
      return evaluate(expr, run, fields, placed, excludeField);
    } catch (e) {
      throw new Error(`\${${expr}}: ${e.message}`);
    }
  }
  return fillTemplate(text, run, fields, placed, excludeField);
}

/**
 * Fills each ${…} in a text with the value of the JavaScript expression in it.
 * Names in the expression are looked up in `placed` (values wired into the
 * text's inputs), the event, run variables, the latest output of that name
 * earlier in the run, and the block's fields (excluding the field currently
 * being expanded); other names are JavaScript's own (Math, Date, JSON …).
 * #4 is block #4's outputs in this run: ${#4.message.url}. Empty values
 * (null, undefined) give "". A mistake in an expression throws, naming the
 * expression.
 */
function fillTemplate(text, run, fields, placed = {}, excludeField) {
  if (!text.includes("${")) return text;
  let out = "";
  let from = 0;
  for (;;) {
    const open = text.indexOf("${", from);
    const close = open < 0 ? -1 : expressionEnd(text, open + 2);
    if (close < 0) return out + text.slice(from);
    const expr = text.slice(open + 2, close);
    out += text.slice(from, open);
    let value;
    try {
      value = evaluate(expr, run, fields, placed, excludeField);
    } catch (e) {
      throw new Error(`\${${expr}}: ${e.message}`);
    }
    out += stringifyValue(value);
    from = close + 1;
  }
}

/**
 * Like fillTemplate, but keeps the texts and the values of the ${…} apart:
 * { strings, values }, with one more string than values (as a tagged
 * template gets them). SQL Query sends the values as parameters.
 */
function templateParts(text, run, fields, placed = {}, excludeField) {
  const strings = [];
  const values = [];
  let from = 0;
  for (;;) {
    const open = text.indexOf("${", from);
    const close = open < 0 ? -1 : expressionEnd(text, open + 2);
    if (close < 0) {
      strings.push(text.slice(from));
      return { strings, values };
    }
    const expr = text.slice(open + 2, close);
    strings.push(text.slice(from, open));
    try {
      values.push(evaluate(expr, run, fields, placed, excludeField));
    } catch (e) {
      throw new Error(`\${${expr}}: ${e.message}`);
    }
    from = close + 1;
  }
}

/** Where the `}` closing an expression that starts at `from` is, or -1. */
function expressionEnd(text, from) {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") i = stringEnd(text, i, c);
    else if (c === "`") i = templateEnd(text, i);
    else if (c === "{") depth++;
    else if (c === "}" && depth-- === 0) return i;
  }
  return -1;
}

function stringEnd(text, i, quote) {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === quote) return j;
  }
  return text.length;
}

function templateEnd(text, i) {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === "`") return j;
    else if (text[j] === "$" && text[j + 1] === "{") {
      const end = expressionEnd(text, j + 2);
      if (end < 0) return text.length;
      j = end;
    }
  }
  return text.length;
}

/** An expression with each #4 (outside strings) turned into a lookup of block #4's outputs. */
function blockReferences(expr) {
  let out = "";
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === '"' || c === "'" || c === "`") {
      const end = c === "`" ? templateEnd(expr, i) : stringEnd(expr, i, c);
      out += expr.slice(i, end + 1);
      i = end;
    } else if (c === "#" && /[\w]/.test(expr[i + 1] || "")) {
      const id = expr.slice(i + 1).match(/^\w+/)[0];
      out += `__blocks[${JSON.stringify(id)}]`;
      i += id.length;
    } else out += c;
  }
  return out;
}

// Each expression is compiled once (bounded so dynamic templates can't leak memory).
const compiled = new Map();

function evaluate(expr, run, fields, placed, excludeField) {
  const code = blockReferences(expr);
  let fn = compiled.get(code);
  if (!fn) {
    if (compiled.size >= 2000) compiled.clear();
    // Not strict mode, for `with`: names resolve through the scope below first.
    fn = new Function("__scope", "__blocks", `with (__scope) { return (${code}\n); }`);
    compiled.set(code, fn);
  }
  const lookup = (name) => {
    if (placed && owns(placed, name)) return placed[name];
    if (run && run.event && owns(run.event, name)) return run.event[name];
    if (run && run.vars && run.vars.has(name)) return run.vars.get(name);
    if (run) {
      const out = lastOutput(run, name);
      if (out !== NOT_FOUND) return out;
    }
    if (fields && name !== excludeField && owns(fields, name)) return fields[name];
    return NOT_FOUND;
  };
  const scope = new Proxy(Object.create(null), {
    has: (_, name) => typeof name === "string" && !name.startsWith("__") && lookup(name) !== NOT_FOUND,
    get: (_, name) => (typeof name === "string" ? lookup(name) : undefined),
  });
  const blocks = new Proxy(Object.create(null), { get: (_, id) => (run ? run.outputs.get(String(id)) : undefined) });
  return fn(scope, blocks);
}

const NOT_FOUND = Symbol("not found");

/** The most recently set output with this name from any block earlier in the run. */
function lastOutput(run, name) {
  let found = NOT_FOUND;
  for (const outputs of run.outputs.values()) if (outputs && owns(outputs, name)) found = outputs[name];
  return found;
}

/**
 * Pin type conversions (`[[type.converts]]`) by target type: each with the
 * source type's `check`, to recognise its values, and `via`, to convert them.
 */
function compileConversions(types, log) {
  const compile = (source, what) => {
    try {
      const fn = (0, eval)(`(${source})`);
      if (typeof fn === "function") return fn;
      log.warn(`Pin type ${what} isn't a function`);
    } catch (e) {
      log.warn(`Pin type ${what}: ${e.message}`);
    }
    return null;
  };
  const byTarget = new Map();
  for (const [id, t] of Object.entries(types || {})) {
    if (!t.check || !(t.converts || []).length) continue;
    const test = compile(t.check, `${id} check`);
    if (!test) continue;
    for (const c of t.converts) {
      const via = compile(c.via, `${id} → ${c.to}`);
      if (!via) continue;
      if (!byTarget.has(c.to)) byTarget.set(c.to, []);
      byTarget.get(c.to).push({ from: id, test, via });
    }
  }
  return byTarget;
}

function coerce(value, type) {
  if (value == null) return value;
  const t = String(type || "any").replace(/\?$/, "");
  // A Collection or Set where a list goes (from ${…} or a wire) is the list of its items.
  if (t.startsWith("list<") && isCollection(value)) return [...value.values()];
  if (t.startsWith("list<") && value instanceof Set) return [...value];
  // One value where a list goes is a list of one (an embed into Embeds).
  // Plain Maps stay as they are: blocks walk those themselves.
  if (t.startsWith("list<") && !Array.isArray(value) && (typeof value !== "object" || typeof value[Symbol.iterator] !== "function")) return [value];
  if ((t === "text" || t === "textarea" || t === "string") && typeof value !== "string" && typeof value !== "object") return String(value);
  if ((t === "text" || t === "textarea" || t === "string") && typeof value === "object" && !Array.isArray(value) && typeof value.toString === "function" && value.toString !== Object.prototype.toString) {
    return String(value);
  }
  if (t === "number" && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  if (t === "boolean" && typeof value === "string") return !["", "false", "0", "no", "off"].includes(value.trim().toLowerCase());
  return value;
}

function describeError(err, node) {
  const e = err || {};
  return {
    message: explainError(e, node) || String(e.message || e),
    code: e.code ?? e.status ?? null,
    block: node ? node.def.name || node.blockId : null,
    node: node ? node.id : null,
    workspace: node ? node.graph.name : null,
    stack: e.stack || null,
  };
}

/**
 * The rest of an error after its message, for the log: the original message
 * when a clearer one is shown, what kind of error it is (name, code, HTTP
 * status and request), where it happened (the stack) and what caused it.
 * Each on a line of its own, starting with a line break; "" when there's
 * nothing more to say.
 */
function errorDetails(err, shown) {
  if (!err || typeof err !== "object") return "";
  const lines = [];
  const message = String(err.message ?? "");
  if (shown != null && message && message !== shown) lines.push(`Original error: ${message}`);
  const facts = [];
  if (err.name && err.name !== "Error") facts.push(String(err.name));
  if (err.code != null) facts.push(`code ${err.code}`);
  const status = err.status ?? err.httpStatus;
  if (status != null && status !== err.code) facts.push(`status ${status}`);
  if (err.method && err.url) facts.push(`${String(err.method).toUpperCase()} ${err.url}`);
  if (facts.length) lines.push(facts.join(" · "));
  // The stack without its first line(s), which repeat the message.
  const stack = String(err.stack || "")
    .split("\n")
    .filter((l) => /^\s+at /.test(l))
    .map((l) => `  ${l.trim()}`);
  lines.push(...stack);
  let cause = err.cause;
  for (let depth = 0; cause && depth < 3; depth++) {
    lines.push(`Caused by: ${cause.message ?? cause}`);
    if (typeof cause !== "object") break;
    lines.push(...String(cause.stack || "").split("\n").filter((l) => /^\s+at /.test(l)).map((l) => `  ${l.trim()}`));
    cause = cause.cause;
  }
  return lines.length ? `\n${lines.join("\n")}` : "";
}

/**
 * A clearer message from the bot's library (`explainError(err, def, values)`),
 * such as which permission the bot is missing; null when none has one.
 */
function explainError(err, node) {
  const rt = node?.graph?.rt;
  if (!rt) return null;
  for (const api of rt.libs.values()) {
    if (typeof api?.explainError !== "function") continue;
    try {
      const better = api.explainError(err, node.def, node.inline());
      if (better) return better;
    } catch {}
  }
  return null;
}
