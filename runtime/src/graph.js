/**
 * Lets block files use `export default { … }`: only a line starting with it
 * counts, never the words inside a string or a comment.
 */
function esmToCommonJs(source) {
  return source.replace(/^([ \t]*)export\s+default(?=[\s{(])/m, "$1module.exports =");
}

/** How a block file groups what describes it (the editor reads the same). */
const BLOCK_GROUPS = {
  info: ["name", "description", "author", "version", "docs", "deprecated"],
  search: ["category", "aliases", "tags"],
  look: ["icon", "width", "preview"],
  requires: ["intents", "dependencies", "permissions", "assets"],
};

/** Discord / REST error codes that genuinely mean "this id was not found". */
const NOT_FOUND_CODES = new Set([10003, 10004, 10007, 10008, 10011, 10013]);

function isNotFoundError(e) {
  if (!e || typeof e !== "object") return false;
  const status = e.status ?? e.httpStatus ?? e.statusCode;
  if (status === 404) return true;
  const code = Number(e.code);
  return NOT_FOUND_CODES.has(code);
}

/** Ensures any thrown value (even a string, null or frozen Error) is an extensible Error. */
function normalizeError(e) {
  if (e instanceof Error && Object.isExtensible(e)) return e;
  if (e && typeof e === "object") {
    const msg = "message" in e && e.message != null ? String(e.message) : safeJson(e);
    const err = new Error(msg);
    try {
      Object.assign(err, e);
    } catch {}
    if (typeof e.stack === "string") err.stack = e.stack;
    return err;
  }
  return new Error(typeof e === "symbol" ? e.toString() : String(e ?? "Unknown error"));
}

/** Evaluates a field's `show: { field: [...] }` condition (matching circuit-core). */
function showMatches(cond, fields, allDefs) {
  if (!cond || typeof cond !== "object" || Array.isArray(cond)) return true;
  for (const [key, expected] of Object.entries(cond)) {
    const actual = key in fields && fields[key] !== undefined ? fields[key] : allDefs[key]?.default ?? null;
    if (Array.isArray(expected)) {
      if (!expected.includes(actual)) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}

/** Human-readable label for a field in validation errors. */
function fieldLabel(k, f) {
  if (f && f.label) return f.label;
  const s = String(k).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
  return s ? s[0].toUpperCase() + s.slice(1) : k;
}

/** Moves the keys in a block's groups (`info`, `search`, …) to the top. */
function ungroupBlock(block) {
  if (!block || typeof block !== "object") return block;
  for (const [group, keys] of Object.entries(BLOCK_GROUPS)) {
    const found = block[group];
    if (!found || typeof found !== "object") continue;
    for (const key of keys) if (key in found && !(key in block)) block[key] = found[key];
  }
  return block;
}

/** Where a block runs outside every Try Zone. */
const NO_ZONES = Object.freeze({ zones: [], signal: undefined });

class Graph {
  constructor(rt, key, data) {
    this.rt = rt;
    this.key = key;
    this.name = data.name || key;
    this.nodes = new Map();
    this.zones = new Map(Object.entries(data.zones || {}));
    this.flowsOut = new Map(); // "node.flow" -> [target node ids]
    this.inputs = new Map(); // "node.pin" -> [{ node, pin }]
    for (const [id, n] of Object.entries(data.nodes || {})) {
      const blockId = String(n.block).split("@")[0];
      const def = rt.blocks.get(blockId);
      if (!def) {
        rt.log.warn(`${this.name}: block ${blockId} (#${id}) is not available and is skipped`);
        continue;
      }
      this.nodes.set(id, new GraphNode(this, id, blockId, def, n));
    }
    for (const link of data.links || []) {
      const [from, to] = link.split(">").map((s) => s.trim());
      const [fromNode, fromPin] = splitPin(from);
      const [toNode, toPin] = splitPin(to);
      if (toPin === ACTION_IN) getOr(this.flowsOut, `${fromNode}.${fromPin}`, () => []).push(toNode);
      else getOr(this.inputs, `${toNode}.${toPin}`, () => []).push({ node: fromNode, pin: fromPin });
    }
  }

  listen() {
    for (const node of this.nodes.values()) {
      if (node.def.kind !== "event" || !node.def.listen) continue;
      const ctx = this.rt.ctxFor(null, node);
      // Resolves to the run's return value once it has finished.
      const emit = (outputs) => this.trigger(node, outputs || {});
      try {
        node.def.listen(ctx, emit);
      } catch (e) {
        this.rt.log.error(`${this.name} › ${node.def.name}: listen() failed: ${e.message}${errorDetails(e)}`);
      }
    }
  }

  trigger(node, outputs) {
    const callCtx = this.rt.callScope ? this.rt.callScope.getStore() : undefined;
    const initialPath = callCtx && callCtx.signal ? { zones: [], signal: callCtx.signal } : NO_ZONES;
    const propagate = Boolean(callCtx && callCtx.propagateError);
    const run = new Run(this, outputs);
    run.setOutputs(node.id, outputs);
    this.rt.emit("node", { ws: this.key, node: node.id, phase: "enter", run: run.id });
    this.rt.emit("node", { ws: this.key, node: node.id, phase: "exit", run: run.id, ms: 0, outputs: this.rt.showsValues() ? previews(run.outputs.get(node.id)) : undefined });
    const ended = this.rt.runStarted(outputs);
    return this.follow(run, node.id, "next", initialPath)
      .then(
        () => run.returned,
        (e) => {
          const err = normalizeError(e);
          if (propagate) throw err;
          this.rt.uncaught(err, err.__xcNode || node, node);
          return undefined;
        },
      )
      .finally(ended);
  }

  async follow(run, nodeId, flow, path = NO_ZONES) {
    const targets = this.flowsOut.get(`${nodeId}.${flow}`) || [];
    await Promise.all(targets.map((t) => this.execute(run, t, path)));
  }

  /** Runs an action block, entering its Try Zone when needed. */
  async execute(run, nodeId, path) {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    const zone = node.data.zone;
    if (zone && this.zones.has(zone) && !path.zones.includes(zone)) {
      return this.runZone(run, zone, nodeId, path);
    }
    if (!zone && path.zones.length) {
      // An Action wire may only leave a zone through its own outputs; treat it as leaving.
      return this.execute(run, nodeId, NO_ZONES);
    }
    return this.executeNode(run, node, path);
  }

  async executeNode(run, node, path) {
    this.rt.emit("node", { ws: this.key, node: node.id, phase: "enter", run: run.id });
    try {
      // A zone that timed out stops at its next block.
      if (path.signal && path.signal.aborted) throw new Error("timed out");
      const resolved = await node.resolveWithPlaced(run, new Map(), path);
      const ctx = this.rt.ctxFor(run, node, path, resolved);
      // Its own time, without the value blocks that worked out its inputs.
      const t0 = performance.now();
      const result = await node.def.run({ fields: resolved.fields, ctx, node: { id: node.id, workspace: this.key } });
      if (result && typeof result === "object") run.setOutputs(node.id, result);
      this.rt.emit("node", { ws: this.key, node: node.id, phase: "exit", run: run.id, ms: +(performance.now() - t0).toFixed(1), outputs: this.rt.showsValues() ? previews(run.outputs.get(node.id)) : undefined });
      if (!node.def.flows) await this.follow(run, node.id, "next", path);
    } catch (e) {
      const err = normalizeError(e);
      if (!err.__xcReported) {
        err.__xcReported = true;
        err.__xcNode = err.__xcNode || node;
        this.rt.emit("node", { ws: this.key, node: node.id, phase: "error", run: run.id, error: describeError(err, err.__xcNode).message });
      }
      throw err;
    }
  }

  async runZone(run, zoneId, entryId, path) {
    const zone = this.zones.get(zoneId);
    const attempts = 1 + Math.max(0, zone.retry || 0);
    const timeoutMs = Number(zone.timeoutMs);
    const hasTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0;
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const controller = new AbortController();
      // An outer zone timing out stops this one too.
      const signal = path.signal ? AbortSignal.any([path.signal, controller.signal]) : controller.signal;
      const doneController = hasTimeout ? new AbortController() : null;
      try {
        const work = this.execute(run, entryId, { zones: [...path.zones, zoneId], signal });
        if (hasTimeout) {
          // Attach a no-op rejection handler so an abandoned timed-out run never triggers unhandledRejection.
          work.catch(() => {});
          const timeout = UTIL.sleep(timeoutMs, doneController.signal).then(
            () => {
              controller.abort();
              throw Object.assign(new Error(`timed out after ${timeoutMs} ms`), { code: "TIMEOUT" });
            },
            () => new Promise(() => {}),
          );
          await Promise.race([work, timeout]);
        } else {
          await work;
        }
        if (doneController) doneController.abort();
        this.rt.emit("zone", { ws: this.key, zone: zoneId, phase: "done", run: run.id });
        return this.follow(run, zoneId, "done", path);
      } catch (e) {
        if (doneController) doneController.abort();
        controller.abort();
        lastError = normalizeError(e);
        if (attempt < attempts) {
          this.rt.log.warn(`${this.name} › Try ${zone.title || zoneId}: ${lastError.message} · retry ${attempt}/${attempts - 1}`);
        }
      }
    }
    const details = describeError(lastError, lastError.__xcNode);
    run.setOutputs(zoneId, { message: details.message, details });
    this.rt.emit("zone", { ws: this.key, zone: zoneId, phase: "error", run: run.id, error: details.message, outputs: this.rt.showsValues() ? previews({ message: details.message, details }) : undefined });
    const handlers = this.flowsOut.get(`${zoneId}.error`) || [];
    if (!handlers.length) {
      this.rt.log.warn(`${this.name} › Try ${zone.title || zoneId} caught: ${details.message}`);
    }
    return this.follow(run, zoneId, "error", path);
  }

  /** Reads an output: from blocks that already ran in this run, or by computing a value block. */
  /**
   * An output of a block. A value block runs when it is read, once for all
   * the inputs being filled together (`memo`): one Random Number wired into
   * two inputs gives both the same number. The next block reads it afresh,
   * so in a loop it can change on every pass.
   */
  async read(run, nodeId, pin, memo = new Map(), path = NO_ZONES, visiting = new Set()) {
    const done = run.outputs.get(nodeId);
    if (done && pin in done) return done[pin];
    const node = this.nodes.get(nodeId);
    if (!node) return undefined;
    if (node.def.kind !== "value") return done ? done[pin] : undefined;
    if (visiting.has(nodeId)) {
      const err = new Error(`Value blocks form a loop (${node.def.name || node.blockId} #${node.id} depends on itself)`);
      err.__xcNode = node;
      throw err;
    }
    if (!memo.has(nodeId)) {
      const nextVisiting = new Set(visiting);
      nextVisiting.add(nodeId);
      memo.set(
        nodeId,
        (async () => {
          const resolved = await node.resolveWithPlaced(run, memo, path, nextVisiting);
          // Value blocks report their runs too, so the editor shows them glow and how long they took.
          this.rt.emit("node", { ws: this.key, node: node.id, phase: "enter", run: run.id });
          const t0 = performance.now();
          try {
            const ctx = this.rt.ctxFor(run, node, path, resolved);
            const out = listsForCollections((await node.def.run({ fields: resolved.fields, ctx, node: { id: node.id, workspace: this.key } })) || {});
            this.rt.emit("node", { ws: this.key, node: node.id, phase: "exit", run: run.id, ms: +(performance.now() - t0).toFixed(1), outputs: this.rt.showsValues() ? previews(out) : undefined });
            return out;
          } catch (e) {
            const err = normalizeError(e);
            if (!err.__xcReported) {
              err.__xcReported = true;
              err.__xcNode = err.__xcNode || node;
              this.rt.emit("node", { ws: this.key, node: node.id, phase: "error", run: run.id, error: describeError(err, err.__xcNode).message });
            }
            throw err;
          }
        })(),
      );
    }
    return (await memo.get(nodeId))[pin];
  }
}

class GraphNode {
  constructor(graph, id, blockId, def, data) {
    this.graph = graph;
    this.id = id;
    this.blockId = blockId;
    this.def = def;
    this.data = data;
  }

  /** Evaluates define() once (catching errors) and caches its { add, set, hide }. */
  defineResult() {
    if (this._defineResult) return this._defineResult;
    const out = { add: {}, set: {}, hide: new Set() };
    if (typeof this.def.define === "function") {
      try {
        const connected = {};
        for (const [key, sources] of this.graph.inputs) {
          const [nodeId, pin] = splitPin(key);
          if (nodeId !== this.id) continue;
          const src = sources[0];
          const srcNode = src && this.graph.nodes.get(src.node);
          const srcOut = srcNode?.def?.outputs?.[src.pin];
          connected[pin] = srcOut?.type || "any";
        }
        const values = {};
        for (const [k, f] of Object.entries(this.def.fields || {})) {
          if (f && "default" in f) values[k] = f.default;
        }
        Object.assign(values, this.data.values || {});
        const result = this.def.define({ values, connected, project: this.graph.rt.bundle.project || {} });
        if (result && typeof result === "object") {
          if (result.add && typeof result.add === "object") out.add = result.add;
          if (result.set && typeof result.set === "object") out.set = result.set;
          if (Array.isArray(result.hide)) out.hide = new Set(result.hide);
        }
      } catch {
        // The editor showed the problem already; the block runs with what it has.
      }
    }
    this._defineResult = out;
    return out;
  }

  /** Unified field definitions: static fields + define().set + define().add. */
  allFields() {
    if (this._allFields) return this._allFields;
    const { add, set } = this.defineResult();
    const merged = {};
    for (const [k, f] of Object.entries(this.def.fields || {})) {
      if (!f) continue;
      merged[k] = set[k] && typeof set[k] === "object" ? { ...f, ...set[k] } : f;
    }
    for (const [k, f] of Object.entries(add)) {
      if (!f) continue;
      if (k in merged) merged[k] = { ...merged[k], ...f };
      else merged[k] = set[k] && typeof set[k] === "object" ? { ...f, ...set[k] } : f;
    }
    this._allFields = merged;
    return merged;
  }

  /** Inline values with defaults (including dynamic fields from define()), as typed in the editor. */
  inline() {
    const out = {};
    for (const [k, f] of Object.entries(this.allFields())) {
      if (f && "default" in f) out[k] = f.default;
    }
    return Object.assign(out, this.data.values || {});
  }

  /** Fields for run(): wires first, then inline values, with ${…} filled. */
  async resolve(run, memo = new Map(), path = NO_ZONES, visiting = new Set()) {
    return (await this.resolveWithPlaced(run, memo, path, visiting)).fields;
  }

  /** Resolves inputs and returns both `fields` and wired non-field `placed` pins. */
  async resolveWithPlaced(run, memo = new Map(), path = NO_ZONES, visiting = new Set()) {
    const allDefs = this.allFields();
    const { hide } = this.defineResult();
    const fields = this.inline();
    const wired = new Set();
    for (const [key, sources] of this.graph.inputs) {
      const [nodeId, pin] = splitPin(key);
      if (nodeId !== this.id) continue;
      const values = await Promise.all(sources.map((s) => this.graph.read(run, s.node, s.pin, memo, path, visiting)));
      const def = allDefs[pin];
      fields[pin] = def && def.multi ? values.flatMap((v) => (isCollection(v) ? [...v.values()] : v instanceof Set ? [...v] : v)) : values[0];
      wired.add(pin);
    }
    // Values wired into a text field's ${name} inputs (pins that aren't fields).
    const placed = {};
    for (const pin of wired) if (!(pin in allDefs)) placed[pin] = fields[pin];
    // An interaction or server left unconnected is the event's own, like the
    // editor shows it ("from the event"): no wire across the workspace for it.
    if (run && run.event) {
      for (const [k, f] of Object.entries(allDefs)) {
        if (f && !wired.has(k) && isContextType(f.type) && (fields[k] == null || fields[k] === "") && run.event[k] != null) fields[k] = run.event[k];
      }
    }
    for (const [k, f] of Object.entries(allDefs)) {
      if (!f) continue;
      if (f.templateParts && !wired.has(k) && typeof fields[k] === "string") {
        // Kept apart, like a tagged template: the database blocks send the values as parameters.
        fields[k] = templateParts(fields[k], run, fields, placed, k);
        continue;
      }
      if (templated(f) && !wired.has(k) && typeof fields[k] === "string") {
        // A field for any kind of value that is one ${…} gets the value itself
        // (${#1.after} is the channel, not its name); text fields get text.
        fields[k] = isAnyType(f) ? fillValue(fields[k], run, fields, placed, k) : fillTemplate(fields[k], run, fields, placed, k);
      }
      // Coerce before convert so Collections, Sets and single values become Arrays before item conversions run.
      fields[k] = coerce(fields[k], f.type);
      fields[k] = this.graph.rt.convert(fields[k], f.type);
      await this.findById(fields, k, f, run, path);
    }
    // Validate visible required fields before calling block.run().
    for (const [k, f] of Object.entries(allDefs)) {
      if (!f || !f.required) continue;
      if (hide.has(k) || !showMatches(f.show, fields, allDefs)) continue;
      const v = fields[k];
      const label = fieldLabel(k, f);
      const baseType = String(f.type || "any").replace(/\?$/, "");
      if (f.templateParts) {
        const empty =
          v == null ||
          (typeof v === "string" && v.trim() === "") ||
          (typeof v === "object" && Array.isArray(v.strings) && v.strings.join("").trim() === "" && (!v.values || v.values.length === 0));
        if (empty) throw new Error(`${label} is missing`);
      } else if (["text", "textarea", "string"].includes(baseType)) {
        if (v == null || String(v).trim() === "") {
          throw new Error(f.pin === "only" || wired.has(k) ? `${label} is missing (nothing was connected, or the connected block gave nothing)` : `${label} is missing`);
        }
      } else if (v == null) {
        throw new Error(f.pin === "only" || f.pin === true || wired.has(k) ? `${label} is missing (nothing was connected, or the connected block gave nothing)` : `${label} is missing`);
      }
    }
    return { fields, placed };
  }

  /**
   * An id (typed, or a text wired in) where a value of a type with `fromId`
   * goes (a channel): the value itself. An empty id is nothing, as an
   * unconnected pin is. So is a value kept as data, such as a channel saved
   * in a variable or Stored Data, or one Discord sent as plain data: it has
   * its id but not what makes it one (a channel's send), so it's found again.
   */
  async findById(fields, k, f, run, path) {
    let value = fields[k];
    const find = this.graph.rt.fromIdFor(f.type);
    if (!find) return;
    const check = this.graph.rt.fromIdCheckFor(f.type);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const id = value.id;
      let real = true;
      try {
        real = !check || Boolean(check(value));
      } catch {
        real = false;
      }
      if (real || (typeof id !== "string" && typeof id !== "number")) return;
      value = id;
    }
    if (typeof value !== "string" && typeof value !== "number") return;
    if (!String(value).trim()) {
      fields[k] = null;
      return;
    }
    const id = String(value).trim().replace(/^<[#@&!]*|>$/g, "");
    const ctx = this.graph.rt.ctxFor(run, this, path);
    let found = null;
    if (/^[\w-]+$/.test(id)) {
      try {
        found = await Promise.resolve().then(() => find(id, ctx));
      } catch (e) {
        if (isNotFoundError(e)) found = null;
        else throw e;
      }
    }
    const typeName = String(f.type).replace(/\?$/, "").split(".").pop().replace(/_/g, " ");
    if (!found) throw new Error(`${f.label || k}: no ${typeName} with the id "${value}"`);
    if (check) {
      let ok = false;
      try {
        ok = Boolean(check(found));
      } catch {
        ok = false;
      }
      if (!ok) throw new Error(`${f.label || k}: "${value}" isn't a ${typeName}`);
    }
    fields[k] = found;
  }

  /**
   * The inputs the block's define() adds for this block's values, as the
   * editor shows them; worked out once. None when it has no define() or it fails.
   */
  addedFields() {
    return this.defineResult().add;
  }
}

class Run {
  constructor(graph, event) {
    this.id = ++graph.rt.runCounter;
    this.graph = graph;
    this.event = event;
    this.outputs = new Map();
    this.vars = new Map();
  }

  setOutputs(nodeId, outputs) {
    this.outputs.set(nodeId, Object.assign(this.outputs.get(nodeId) || {}, listsForCollections(outputs)));
  }
}

/**
 * A Collection (discord.js's Collection / LimitedCollection and Fluxer's
 * Collection / _Collection): any Map subclass whose name ends with Collection.
 */
function isCollection(value) {
  if (!(value instanceof Map)) return false;
  const name = value.constructor?.name || "";
  return /Collection$/.test(name);
}

/**
 * A block's outputs with each Collection given as a list of its items:
 * blocks never give Collections, so List Tools, For Each and the rest get
 * the items (a Collection spread gives [id, item] pairs).
 */
function listsForCollections(outputs) {
  if (!outputs || typeof outputs !== "object") return outputs;
  let lists = null;
  for (const [k, v] of Object.entries(outputs)) {
    if (!isCollection(v)) continue;
    lists = lists || { ...outputs };
    lists[k] = [...v.values()];
  }
  return lists || outputs;
}
