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
  requires: ["intents", "dependencies", "permissions"],
};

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
    const run = new Run(this, outputs);
    run.setOutputs(node.id, outputs);
    this.rt.emit("node", { ws: this.key, node: node.id, phase: "enter", run: run.id });
    this.rt.emit("node", { ws: this.key, node: node.id, phase: "exit", run: run.id, ms: 0, outputs: this.rt.showsValues() ? previews(run.outputs.get(node.id)) : undefined });
    const ended = this.rt.runStarted(outputs);
    return this.follow(run, node.id, "next")
      .then(
        () => run.returned,
        (e) => {
          this.rt.uncaught(e, e.__xcNode || node, node);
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
      const fields = await node.resolve(run, new Map(), path);
      const ctx = this.rt.ctxFor(run, node, path);
      // Its own time, without the value blocks that worked out its inputs.
      const t0 = performance.now();
      const result = await node.def.run({ fields, ctx, node: { id: node.id, workspace: this.key } });
      if (result && typeof result === "object") run.setOutputs(node.id, result);
      this.rt.emit("node", { ws: this.key, node: node.id, phase: "exit", run: run.id, ms: +(performance.now() - t0).toFixed(1), outputs: this.rt.showsValues() ? previews(run.outputs.get(node.id)) : undefined });
      if (!node.def.flows) await this.follow(run, node.id, "next", path);
    } catch (e) {
      if (!e.__xcReported) {
        e.__xcReported = true;
        e.__xcNode = e.__xcNode || node;
        this.rt.emit("node", { ws: this.key, node: node.id, phase: "error", run: run.id, error: String(e.message || e) });
      }
      throw e;
    }
  }

  async runZone(run, zoneId, entryId, path) {
    const zone = this.zones.get(zoneId);
    const attempts = 1 + Math.max(0, zone.retry || 0);
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const controller = new AbortController();
      // An outer zone timing out stops this one too.
      const signal = path.signal ? AbortSignal.any([path.signal, controller.signal]) : controller.signal;
      let timer;
      try {
        const work = this.execute(run, entryId, { zones: [...path.zones, zoneId], signal });
        if (zone.timeoutMs) {
          // Attach a no-op rejection handler so an abandoned timed-out run never triggers unhandledRejection.
          work.catch(() => {});
          const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(Object.assign(new Error(`timed out after ${zone.timeoutMs} ms`), { code: "TIMEOUT" }));
            }, zone.timeoutMs);
          });
          await Promise.race([work, timeout]);
        } else {
          await work;
        }
        clearTimeout(timer);
        this.rt.emit("zone", { ws: this.key, zone: zoneId, phase: "done", run: run.id });
        return this.follow(run, zoneId, "done", path);
      } catch (e) {
        clearTimeout(timer);
        controller.abort();
        lastError = e;
        if (attempt < attempts) {
          this.rt.log.warn(`${this.name} › Try ${zone.title || zoneId}: ${e.message} · retry ${attempt}/${attempts - 1}`);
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
  async read(run, nodeId, pin, memo = new Map(), path = NO_ZONES) {
    const done = run.outputs.get(nodeId);
    if (done && pin in done) return done[pin];
    const node = this.nodes.get(nodeId);
    if (!node) return undefined;
    if (node.def.kind !== "value") return done ? done[pin] : undefined;
    if (!memo.has(nodeId)) {
      memo.set(
        nodeId,
        (async () => {
          const fields = await node.resolve(run, memo, path);
          // Value blocks report their runs too, so the editor shows them glow and how long they took.
          this.rt.emit("node", { ws: this.key, node: node.id, phase: "enter", run: run.id });
          const t0 = performance.now();
          try {
            const out = listsForCollections((await node.def.run({ fields, ctx: this.rt.ctxFor(run, node, path), node: { id: node.id, workspace: this.key } })) || {});
            this.rt.emit("node", { ws: this.key, node: node.id, phase: "exit", run: run.id, ms: +(performance.now() - t0).toFixed(1), outputs: this.rt.showsValues() ? previews(out) : undefined });
            return out;
          } catch (e) {
            if (e && !e.__xcReported) {
              e.__xcReported = true;
              e.__xcNode = e.__xcNode || node;
              this.rt.emit("node", { ws: this.key, node: node.id, phase: "error", run: run.id, error: String(e.message || e) });
            }
            throw e;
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

  /** Inline values with defaults, as typed in the editor. */
  inline() {
    const out = {};
    for (const [k, f] of Object.entries(this.def.fields || {})) {
      if (f && "default" in f) out[k] = f.default;
    }
    return Object.assign(out, this.data.values || {});
  }

  /** Fields for run(): wires first, then inline values, with {placeholders} filled. */
  async resolve(run, memo = new Map(), path = NO_ZONES) {
    const fields = this.inline();
    const wired = new Set();
    for (const [key, sources] of this.graph.inputs) {
      const [nodeId, pin] = splitPin(key);
      if (nodeId !== this.id) continue;
      const values = await Promise.all(sources.map((s) => this.graph.read(run, s.node, s.pin, memo, path)));
      const def = (this.def.fields || {})[pin];
      fields[pin] = def && def.multi ? values.flat() : values[0];
      if (def) fields[pin] = this.graph.rt.convert(fields[pin], def.type);
      wired.add(pin);
    }
    // Values wired into a text field's {name} inputs (pins that aren't fields).
    const placed = {};
    for (const pin of wired) if (!(pin in (this.def.fields || {}))) placed[pin] = fields[pin];
    // An interaction or server left unconnected is the event's own, like the
    // editor shows it ("from the event"): no wire across the workspace for it.
    if (run && run.event) {
      for (const [k, f] of [...Object.entries(this.def.fields || {}), ...Object.entries(this.addedFields())]) {
        if (f && !wired.has(k) && isContextType(f.type) && (fields[k] == null || fields[k] === "") && run.event[k] != null) fields[k] = run.event[k];
      }
    }
    for (const [k, f] of Object.entries(this.def.fields || {})) {
      if (!f) continue;
      if (f.templateParts && !wired.has(k) && typeof fields[k] === "string") {
        // Kept apart, like a tagged template: the database blocks send the values as parameters.
        fields[k] = templateParts(fields[k], run, fields, placed);
        continue;
      }
      if (templated(f) && !wired.has(k) && typeof fields[k] === "string") {
        // A field for any kind of value that is one ${…} gets the value itself
        // (${#1.after} is the channel, not its name); text fields get text.
        fields[k] = isAnyType(f) ? fillValue(fields[k], run, fields, placed) : fillTemplate(fields[k], run, fields, placed);
      }
      fields[k] = coerce(fields[k], f.type);
      await this.findById(fields, k, f, run, path);
    }
    // Inputs the block adds in define() (Send Message's channel): ids typed
    // into them are looked up too. Their values are otherwise left as they are.
    for (const [k, f] of Object.entries(this.addedFields())) {
      if (f && !(k in (this.def.fields || {}))) await this.findById(fields, k, f, run, path);
    }
    return fields;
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
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const check = this.graph.rt.fromIdCheckFor(f.type);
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
    const found = /^[\w-]+$/.test(id) ? await Promise.resolve().then(() => find(id, ctx)).catch(() => null) : null;
    if (!found) throw new Error(`${f.label || k}: no ${String(f.type).replace(/\?$/, "").split(".").pop().replace(/_/g, " ")} with the id "${value}"`);
    fields[k] = found;
  }

  /**
   * The inputs the block's define() adds for this block's values, as the
   * editor shows them; worked out once. None when it has no define() or it fails.
   */
  addedFields() {
    if (this.added) return this.added;
    this.added = {};
    if (typeof this.def.define !== "function") return this.added;
    try {
      const result = this.def.define({ values: this.inline(), connected: {}, project: this.graph.rt.bundle.project || {} });
      if (result && typeof result.add === "object") this.added = result.add;
    } catch {
      // The editor showed the problem already; the block runs with what it has.
    }
    return this.added;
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
 * A Collection (discord.js's and Fluxer's): a Map of things by their id,
 * which Discord libraries give for members, roles, channels, messages …
 */
function isCollection(value) {
  return value instanceof Map && value.constructor?.name === "Collection";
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
