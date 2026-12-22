// XC Circuit runtime. Runs a project's block graph in Node.js 22+.
//
// Used two ways:
//   node circuit-runtime.js --bundle bundle.json --deps <node_modules dir> [--debug]   (Run from the editor)
//   an exported index.js that defines __XC_BUNDLE__ and then contains this file         (exported bot)
//
// With --debug, protocol events are written to stdout as lines starting with "@@xc ".
"use strict";

const fs = require("fs");
const path = require("path");
const Module = require("module");
const { AsyncLocalStorage } = require("async_hooks");

const ACTION_IN = "in";
const PROTOCOL = "@@xc ";
const MAX_CALL_DEPTH = 64;

/** How the bot ends when it wants to be started again (the Restart block). */
const EXIT_RESTART = 75;
/** How it ends when it couldn't start (no token, a wrong one): starting it again wouldn't help. */
const EXIT_CANT_START = 78;

function start(bundle, opts) {
  const rt = new Runtime(bundle, opts);
  rt.start().catch((e) => {
    rt.log.error(`Bot stopped: ${e && e.message ? e.message : e}${errorDetails(e)}`);
    process.exitCode = EXIT_CANT_START;
  });
  return rt;
}

class Runtime {
  constructor(bundle, opts) {
    this.bundle = bundle;
    const dataDir = path.resolve(opts.dataDir || process.cwd());
    const metaDir = path.resolve(opts.metaDir || dataDir);
    const filesDir = path.resolve(opts.filesDir || path.join(dataDir, "files"));
    this.opts = { ...opts, dataDir, metaDir, filesDir };
    this.debug = Boolean(opts.debug);
    // An exported bot someone watches from the editor: until when, and
    // whether the values on the wires go along (see listenForWatch).
    this.watch = { until: 0, values: false };
    this.startedAt = Date.now();
    const rawRequire = Module.createRequire(path.join(opts.depsRoot, "package.json"));
    const isStandalone = Boolean(opts.standalone);
    this.require = (name) => {
      try {
        return rawRequire(name);
      } catch (e) {
        if (
          isStandalone &&
          e &&
          e.code === "MODULE_NOT_FOUND" &&
          typeof name === "string" &&
          !name.startsWith(".") &&
          !name.startsWith("node:") &&
          !path.isAbsolute(name)
        ) {
          const err = new Error(`Missing package "${name}". Run "npm install" in this folder first, then start the bot again with "node index.js".`);
          err.cause = e;
          throw err;
        }
        throw e;
      }
    };
    this.require.resolve = rawRequire.resolve.bind(rawRequire);
    this.blocks = new Map(); // block id -> definition object
    this.conversions = new Map(); // pin type -> ways to turn other types into it
    this.fromIds = new Map(); // pin type -> (id, ctx) => its value with that id
    this.fromIdChecks = new Map(); // such a pin type -> its check: is this a real one?
    this.typeChecks = new Map(); // pin type -> its check function (for all types, incl. subtypes)
    this.typeParents = new Map(); // pin type -> the type it extends
    this.libs = new Map(); // lib id -> api
    this.workspaces = new Map(); // key -> graph
    this.globalVars = new Map();
    this.workspaceVars = new Map();
    this.errorHandlers = [];
    // Runtime libraries' run watchers: (event outputs) => cleanup when the run ends.
    this.runWatchers = [];
    this.signalHandlers = new Map();
    /** Call Workspace: name -> handlers that start a run and resolve to its return value. */
    this.callHandlers = new Map();
    this.callScope = new AsyncLocalStorage();
    this.startHandlers = [];
    // Opened in start(), after the saved data was checked and backed up.
    this.store = null;
    /** The connections of Bot › Settings › Databases, opened when first used. */
    this.databases = new Databases(this);
    /** One-time timers (Schedule, On Scheduled), kept in the stored data. */
    this.timers = new Timers(this);
    runtimes.add(this);
    this.runCounter = 0;
    this.log = makeLogger(this, null);
  }

  emit(type, data) {
    if (this.debug) {
      process.stdout.write(PROTOCOL + hideSecrets(safeJson({ t: type, ...data })) + "\n");
    } else if ((type === "node" || type === "zone") && Date.now() < this.watch.until) {
      // Watched from afar: which blocks ran and what failed. The log is
      // printed anyway. Secrets are hidden here, before anything leaves
      // the machine the bot runs on.
      process.stdout.write(PROTOCOL + hideSecrets(safeJson({ t: type, ...data })) + "\n");
    }
  }

  /** Whether the values on the wires are reported: to the editor that runs the bot, or to one that watches it and asked for them. */
  showsValues() {
    return this.debug || (this.watch.values && Date.now() < this.watch.until);
  }

  secret(name) {
    const env = process.env[`XC_SECRET_${String(name).toUpperCase()}`];
    if (env) return env;
    // An exported bot's token, in the variable its mode names (FLUXER_BOT_TOKEN).
    const own = this.bundle.project.tokenEnv;
    if (name === "token") return own && own !== "DISCORD_TOKEN" ? process.env[own] : process.env.DISCORD_TOKEN || process.env.DBB_TOKEN;
    return undefined;
  }

  setting(name) {
    return (this.bundle.project.settings || {})[name];
  }

  /**
   * A file a block brought along (`requires.assets`): written once into
   * `<metaDir>/assets` (or `<dataDir>/.assets` in legacy layouts), and its path given back.
   */
  asset(blockId, name) {
    const data = ((this.bundle.blocks[blockId] || {}).assets || {})[name];
    if (data == null) throw new Error(`${blockId} has no file "${name}": list it in requires.assets`);
    this.assetFiles = this.assetFiles || new Map();
    const key = `${blockId}\u0000${name}`;
    if (!this.assetFiles.has(key)) {
      const sameDir =
        process.platform === "win32"
          ? this.opts.metaDir.toLowerCase() === this.opts.dataDir.toLowerCase()
          : this.opts.metaDir === this.opts.dataDir;
      const file = path.join(this.opts.metaDir, sameDir ? ".assets" : "assets", blockId.replace(/[^\w.-]/g, "_"), path.basename(name));
      const bytes = Buffer.from(data, "base64");
      let same = false;
      try {
        same = fs.readFileSync(file).equals(bytes);
      } catch {}
      if (!same) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, bytes);
      }
      this.assetFiles.set(key, file);
    }
    return this.assetFiles.get(key);
  }

  /** Union of `intents` of every event block placed in the project. */
  intents() {
    const out = new Set();
    for (const ws of this.workspaces.values()) {
      for (const node of ws.nodes.values()) {
        for (const i of node.def.intents || []) out.add(i);
      }
    }
    return [...out];
  }

  /** Every placed node with the given block id, across all workspaces. */
  nodesOf(blockId) {
    const out = [];
    for (const ws of this.workspaces.values()) {
      for (const node of ws.nodes.values()) if (node.blockId === blockId) out.push(node);
    }
    return out;
  }

  /**
   * A wired value as its input's type wants it: a Member wired into a User
   * input becomes the member's user (one by one in lists).
   */
  /** How to find a value of `type` (or a type it extends) by its id, or null. */
  fromIdFor(type) {
    let t = String(type || "").replace(/\?$/, "");
    for (let i = 0; i < 16 && t; i++) {
      if (this.fromIds.has(t)) return this.fromIds.get(t);
      t = this.typeParents.get(t);
    }
    return null;
  }

  /** The check of `type` itself (or the nearest parent type that defines one), or null. */
  fromIdCheckFor(type) {
    let t = String(type || "").replace(/\?$/, "");
    for (let i = 0; i < 16 && t; i++) {
      if (this.typeChecks.has(t)) return this.typeChecks.get(t);
      if (this.fromIdChecks.has(t)) return this.fromIdChecks.get(t);
      t = this.typeParents.get(t);
    }
    return null;
  }

  convert(value, type) {
    if (value == null || !this.conversions.size) return value;
    const target = String(type || "").replace(/\?$/, "");
    const list = /^list<(.+)>$/.exec(target);
    const ways = this.conversions.get(list ? list[1] : target);
    if (!ways) return value;
    const one = (v) => {
      for (const w of ways) {
        try {
          if (w.test(v)) return w.via(v);
        } catch {}
      }
      return v;
    };
    return list && Array.isArray(value) ? value.map(one) : one(value);
  }

  loadModule(source, file) {
    const module = { exports: {} };
    // `@xc-circuit/sdk` only helps editors with types; at run time defineBlock returns the block.
    const req = (name) => (name === "@xc-circuit/sdk" ? { defineBlock: (b) => b } : this.require(name));
    new Function("module", "exports", "require", "__filename", "__dirname", source)(
      module,
      module.exports,
      req,
      file,
      path.dirname(file),
    );
    const out = module.exports;
    return out && out.default ? out.default : out;
  }

  async start() {
    const storeIn = this.setting("storeIn");
    if (storeIn && storeIn !== "json") {
      // Stored values in a database (Bot › Settings › Databases).
      this.store = await DbStore.open(this, storeIn);
    } else {
      // First: check the saved data, back it up, and ask if it is empty.
      await prepareStoreFile(this.opts.dataDir, this, this.opts.metaDir);
      this.store = new Store(this.opts.dataDir, this, this.opts.metaDir);
      this.backupTimer = setInterval(() => backupStore(this.opts.dataDir, this, true, this.opts.metaDir), BACKUP_EVERY_MS);
      this.backupTimer.unref?.();
    }
    if (this.store.note) this.log.warn(this.store.note);
    this.log.info(`Runtime ready · Node ${process.version}`);
    this.conversions = compileConversions(this.bundle.types, this.log);
    for (const [id, t] of Object.entries(this.bundle.types || {})) {
      if (t.extends) this.typeParents.set(id, t.extends);
      if (t.check) {
        try {
          const check = (0, eval)(`(${t.check})`);
          if (typeof check === "function") this.typeChecks.set(id, check);
        } catch (e) {
          this.log.warn(`Pin type ${id} check: ${e.message}`);
        }
      }
      if (!t.fromId) continue;
      try {
        const fn = (0, eval)(`(${t.fromId})`);
        if (typeof fn === "function") this.fromIds.set(id, fn);
        else this.log.warn(`Pin type ${id} fromId isn't a function`);
        if (this.typeChecks.has(id)) this.fromIdChecks.set(id, this.typeChecks.get(id));
      } catch (e) {
        this.log.warn(`Pin type ${id} fromId: ${e.message}`);
      }
    }
    for (const [id, b] of Object.entries(this.bundle.blocks)) {
      try {
        this.blocks.set(id, ungroupBlock(this.loadModule(esmToCommonJs(b.source), b.file)));
      } catch (e) {
        this.log.error(`Could not load block ${id}: ${e.message}${errorDetails(e)}`);
      }
    }
    for (const [key, ws] of Object.entries(this.bundle.workspaces)) {
      this.workspaces.set(key, new Graph(this, key, ws));
    }

    // Runtime libraries (such as the Discord client) set up before events subscribe.
    const libs = [];
    for (const lib of this.bundle.libs || []) {
      try {
        const mod = this.loadModule(lib.source, lib.file);
        const api = mod.setup ? (await mod.setup(this)) || {} : {};
        this.libs.set(mod.id, api);
        libs.push({ mod, api });
      } catch (e) {
        this.log.error(`Runtime library ${lib.file} failed: ${e.message}${errorDetails(e)}`);
      }
    }

    for (const ws of this.workspaces.values()) {
      for (const node of ws.nodes.values()) {
        if (!node.def.setup) continue;
        // One block's mistake doesn't keep the rest of the bot from starting.
        try {
          await node.def.setup(this.ctxFor(null, node));
        } catch (e) {
          this.log.error(`${ws.name} › ${node.def.name || node.blockId} (#${node.id}): its setup failed: ${e.message}${errorDetails(e)}`);
        }
      }
    }
    for (const ws of this.workspaces.values()) ws.listen();

    let libFailed = false;
    for (const { mod, api } of libs) {
      if (!mod.start) continue;
      try {
        await mod.start(this, api);
      } catch (e) {
        libFailed = true;
        this.log.error(`${e.message}${errorDetails(e)}`);
      }
    }
    if (!libFailed) {
      for (const h of this.startHandlers) {
        try {
          const res = h({});
          if (res && typeof res.catch === "function") {
            res.catch((e) => this.log.error(`A start handler failed: ${e && e.message ? e.message : e}${errorDetails(e)}`));
          }
        } catch (e) {
          this.log.error(`A start handler failed: ${e && e.message ? e.message : e}${errorDetails(e)}`);
        }
      }
      await this.timers.start();
    }
    this.emit("ready", {});
  }

  /**
   * What a block gets as `ctx`. `path` is where it runs: the Try Zones it is
   * in and their abort signal. Each path carries its own, so blocks running
   * side by side never see each other's zones.
   */
  ctxFor(run, node, path = NO_ZONES, resolved = null) {
    const rt = this;
    const graph = node.graph;
    const ctx = {
      /** This block, as `workspace:node`: a key for data of its own (what it has seen …). */
      id: `${graph.key}:${node.id}`,
      fields: node.inline(),
      /**
       * What the bot's author typed into field `key`, before ${…} was filled;
       * undefined when the field is wired. A typed value without ${…} is the
       * author's own; anything else may come from what people type.
       */
      typed: (key) => (graph.inputs.has(`${node.id}.${key}`) ? undefined : node.inline()[key]),
      /** Whether field `key` is exactly what the author typed: not wired, no ${…}. */
      authored: (key) => {
        if (graph.inputs.has(`${node.id}.${key}`)) return false;
        const v = node.inline()[key];
        return typeof v !== "string" || !v.includes("${");
      },
      event: run ? run.event : undefined,
      log: makeLogger(rt, node),
      store: rt.store.api(),
      vars: {
        run: mapApi(run ? run.vars : new Map()),
        workspace: mapApi(getOr(rt.workspaceVars, graph.key, () => new Map())),
        global: mapApi(rt.globalVars),
      },
      signal: {
        emit: (name, data) => rt.fireSignal(name, data),
      },
      abortSignal: path.signal,
      next: async (flow, outputs) => {
        if (!run) throw new Error("ctx.next() can only be used while a block runs");
        if (outputs) run.setOutputs(node.id, outputs);
        await graph.follow(run, node.id, flow, path);
      },
      /** Whether this block's `flow` output has a wire: a block can then fail as before when nothing handles it. */
      wired: (flow) => (graph.flowsOut.get(`${node.id}.${flow}`) || []).length > 0,
      set: (output, value) => {
        if (run) run.setOutputs(node.id, { [output]: value });
      },
      /** Reads the block's inputs again (for loops whose condition changes). */
      resolve: async () => (run ? node.resolve(run, new Map(), path) : node.inline()),
      /** Sets what this run gives back to a Call Workspace block. */
      returnValue: (value) => {
        if (run) run.returned = value;
      },
      bot: {
        get uptime() {
          return Date.now() - rt.startedAt;
        },
        stop: () => shutdown(0),
        restart: () => shutdown(EXIT_RESTART),
      },
      runtime: {
        onError: (h) => rt.errorHandlers.push({ h, node }),
        onSignal: (name, h) => getOr(rt.signalHandlers, name, () => []).push(h),
        /** `h(data)` starts a run and resolves to what it returns. */
        onCall: (name, h) => getOr(rt.callHandlers, name, () => []).push(h),
        /** Runs the workspace(s) listening for `name` and resolves to the first one's return value. */
        call: async (name, data) => {
          const handlers = rt.callHandlers.get(name) || [];
          if (!handlers.length) throw new Error(`Nothing is listening for the call "${name}" (add a When Called block)`);
          const parent = rt.callScope.getStore();
          const depth = (parent ? parent.depth : 0) + 1;
          if (depth > MAX_CALL_DEPTH) {
            throw new Error(`Too many nested calls (${MAX_CALL_DEPTH} deep, calling "${name}") — check for a Call loop`);
          }
          let signal = path.signal;
          if (parent && parent.signal) {
            signal = signal ? AbortSignal.any([parent.signal, signal]) : parent.signal;
          }
          if (signal && signal.aborted) throw new Error("timed out");
          const payload = data === undefined ? {} : data;
          const results = await rt.callScope.run({ depth, signal, propagateError: true }, () =>
            Promise.all(handlers.map((h) => h(payload))),
          );
          return results[0];
        },
        onStart: (h) => rt.startHandlers.push(h),
        setting: (name) => rt.setting(name),
        /** A secret of Bot › Settings (an API key a plugin's page asks for). */
        secret: (name) => rt.secret(name),
        /** The bot's data folder (stored data, databases; the bot root in Layout 3). */
        dataDir: rt.opts.dataDir || process.cwd(),
        /** Where the bot's user files live (the bot root in Layout 3, data/files in legacy layouts). */
        filesDir: rt.opts.filesDir,
        /** Where XC Circuit keeps internal runtime files (backups, extracted assets, command sync cache). */
        metaDir: rt.opts.metaDir,
      },
      util: UTIL,
      /** A file the block lists in `requires.assets` (a font …), as a path on disk. */
      asset: (name) => rt.asset(node.blockId, name),
      /** One-time timers: schedule, cancel, list, and on(name, fn) to run when one is due. */
      timers: rt.timers.api(),
      /**
       * A database of Bot › Settings › Databases: its id or name, or "default".
       * Or one the block gives itself: { kind, host, port, user, password,
       * database, ssl, url }, once Bot › Settings › Databases allows that.
       */
      db: (which) => rt.databases.get(which),
      require: (name) => rt.require(name),
      /** Project info: name, settings and project-editor data such as slashCommands. */
      project: rt.bundle.project,
      /** Fills ${…} in text from wired pins, explicit `vars`, the event, run variables and earlier outputs. */
      fill: (text, vars) => {
        const placed = resolved ? resolved.placed : {};
        const ownFields = resolved ? resolved.fields : {};
        if (!vars || (resolved && vars === resolved.fields)) {
          return fillTemplate(String(text ?? ""), run, ownFields, placed);
        }
        return fillTemplate(String(text ?? ""), run, ownFields, { ...placed, ...vars });
      },
      /** Evaluates a single ${…} to its actual JS value (list, object, number …), or fills text templates otherwise. */
      fillValue: (text, vars) => {
        const placed = resolved ? resolved.placed : {};
        const ownFields = resolved ? resolved.fields : {};
        if (!vars || (resolved && vars === resolved.fields)) {
          return fillValue(String(text ?? ""), run, ownFields, placed);
        }
        return fillValue(String(text ?? ""), run, ownFields, { ...placed, ...vars });
      },
    };
    for (const [id, api] of rt.libs) ctx[id] = api;
    return ctx;
  }

  fireSignal(name, data) {
    const payload = data === undefined ? {} : data;
    this.callScope.run(undefined, () => {
      for (const h of this.signalHandlers.get(name) || []) h(payload);
    });
  }

  /** An error nobody caught: On Error blocks, otherwise the log. */
  /**
   * An error no Try Zone caught, from a run started by `event`: goes to the
   * On Error blocks, or the log. An error in a run that On Error started is
   * only logged, so a failing On Error path can't set itself off again.
   */
  /**
   * Lets a runtime library watch every run an event starts: `fn(outputs)` is
   * called when it starts and may return what to do when it ends (the Discord
   * library answers interactions that take long, before Discord gives up).
   */
  watchRuns(fn) {
    this.runWatchers.push(fn);
  }

  /** Tells the watchers a run started; returns what ends their watch. */
  runStarted(outputs) {
    const ends = [];
    for (const fn of this.runWatchers) {
      try {
        const end = fn(outputs);
        if (typeof end === "function") ends.push(end);
      } catch (e) {
        this.log.warn(`A run watcher failed: ${e.message}`);
      }
    }
    return () => ends.forEach((end) => end());
  }

  uncaught(err, node, event) {
    const details = describeError(err, node);
    this.emit("node", { ws: node.graph.key, node: node.id, phase: "error", error: details.message });
    const where = `${node.graph.name} › ${node.def.name || node.blockId} (#${node.id})`;
    const fromOnError = this.errorHandlers.some((e) => e.node === event);
    if (!this.errorHandlers.length || fromOnError) {
      this.log.error(`${where}: ${details.message}${fromOnError ? " (in an On Error path)" : ""}${errorDetails(err, details.message)}`);
      return;
    }
    for (const { h } of this.errorHandlers) {
      try {
        Promise.resolve(h({ message: details.message, details, block: details.block })).catch((e) => this.log.error(`On Error failed: ${e.message}`));
      } catch (e) {
        this.log.error(`On Error failed: ${e.message}`);
      }
    }
  }
}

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

/** Every store, so pending changes can be written when the process ends. */
const openStores = new Set();

/** How many backups of the saved data are kept, and how often more are made. */
const BACKUPS_KEPT = 10;
const BACKUP_EVERY_MS = 6 * 60 * 60 * 1000;

function storePaths(dataDir, metaDir = dataDir) {
  const backups = path.join(metaDir || dataDir, "backups");
  return { file: path.join(dataDir, "store.json"), backups };
}

/** Backups of the saved data, newest first, each with its time. */
function listStoreBackups(dataDir, metaDir = dataDir) {
  const { backups } = storePaths(dataDir, metaDir);
  let names = [];
  try {
    names = fs.readdirSync(backups).filter((n) => /^store-.*\.json$/.test(n));
  } catch {
    return [];
  }
  return names
    .map((name) => {
      const file = path.join(backups, name);
      let time = 0;
      try {
        time = fs.statSync(file).mtimeMs;
      } catch {}
      return { name, file, time };
    })
    .sort((a, b) => compareBackupNames(b.name, a.name));
}

/**
 * Orders backup names by when they were made: by their time stamp, then by
 * the counter added when two were made in the same millisecond
 * (store-<stamp>.json, store-<stamp>-2.json, …).
 */
function compareBackupNames(a, b) {
  const parse = (name) => {
    const m = /^store-(.*Z)(?:-(\d+))?\.json$/.exec(name);
    return m ? [m[1], Number(m[2] || 1)] : [name, 0];
  };
  const [sa, na] = parse(a);
  const [sb, nb] = parse(b);
  if (sa !== sb) return sa < sb ? -1 : 1;
  return na - nb;
}

/** The saved data's text, or null when there is no file. */
function readStoreText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function isValidStore(text) {
  try {
    const v = JSON.parse(text);
    return Boolean(v) && typeof v === "object" && !Array.isArray(v);
  } catch {
    return false;
  }
}

/**
 * Copies store.json into backups when it holds valid JSON, keeping the
 * newest BACKUPS_KEPT copies. A damaged or empty file is never backed up, so
 * it can't push good backups out.
 */
function backupStore(dataDir, rt, flush = false, metaDir = dataDir) {
  const { file, backups } = storePaths(dataDir, metaDir);
  // A running bot writes its pending changes first, so the backup is current.
  if (flush && rt && rt.store) rt.store.flushPending();
  const text = readStoreText(file);
  if (text === null || !text.trim() || !isValidStore(text)) return null;
  try {
    fs.mkdirSync(backups, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    // Made in the same millisecond as others: number it after the highest
    // (not into a gap left by removed ones, which would sort as older).
    const same = fs.readdirSync(backups).filter((n) => n === `store-${stamp}.json` || n.startsWith(`store-${stamp}-`));
    const highest = Math.max(0, ...same.map((n) => Number((/-(\d+)\.json$/.exec(n.slice(`store-${stamp}`.length)) || [0, 1])[1])));
    const target = path.join(backups, highest ? `store-${stamp}-${highest + 1}.json` : `store-${stamp}.json`);
    fs.writeFileSync(target, text);
    for (const old of listStoreBackups(dataDir, metaDir).slice(BACKUPS_KEPT)) fs.rmSync(old.file, { force: true });
    return target;
  } catch (e) {
    if (rt && rt.log) rt.log.warn(`Could not back up saved data: ${e.message}`);
    return null;
  }
}

/**
 * Runs before the bot starts: backs up valid saved data, and when the file is
 * empty (or damaged) asks whether to restore a backup or start from the
 * default template.
 */
async function prepareStoreFile(dataDir, rt, metaDir = dataDir) {
  const { file } = storePaths(dataDir, metaDir);
  const text = readStoreText(file);
  if (text === null) return;
  if (text.trim() && isValidStore(text)) {
    backupStore(dataDir, rt, false, metaDir);
    return;
  }
  const damaged = Boolean(text.trim());
  if (damaged) {
    // Kept as it is, next to the new file.
    let aside = file.replace(/\.json$/, `.damaged-${Date.now()}.json`);
    for (let i = 2; fs.existsSync(aside); i++) aside = file.replace(/\.json$/, `.damaged-${Date.now()}-${i}.json`);
    try {
      fs.renameSync(file, aside);
      rt.log.warn(`Saved data couldn't be read; the file was kept as ${path.basename(aside)}.`);
    } catch (e) {
      rt.log.error(`Saved data couldn't be read or moved aside (${e.message}); it is left untouched.`);
      return;
    }
  }
  const valid = listStoreBackups(dataDir, metaDir).filter((b) => isValidStore(readStoreText(b.file) || ""));
  const choices = valid.map((b, i) => ({ value: `backup:${b.name}`, label: `Restore the backup from ${new Date(b.time).toLocaleString()}${i === 0 ? " (newest)" : ""}` }));
  choices.push({ value: "template", label: "Start with empty saved data (the default template)" });
  const question = damaged ? "The bot's saved data (store.json) was damaged. What should it start with?" : "The bot's saved data (store.json) is empty. What should it start with?";
  const answer = await askUser(rt, "store-empty", question, choices);
  if (answer.startsWith("backup:")) {
    const chosen = valid.find((b) => `backup:${b.name}` === answer);
    if (chosen && fs.existsSync(chosen.file)) {
      fs.copyFileSync(chosen.file, file);
      rt.log.success(`Saved data restored from ${chosen.name}.`);
      return;
    }
    rt.log.warn("The chosen backup is no longer available; starting with empty saved data.");
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{}\n");
  rt.log.info("Saved data starts empty.");
}

/** Questions waiting for XC Circuit's answer (bots started from the editor). */
const pendingAnswers = new Map();

/**
 * Asks the person running the bot to pick one of `choices` ({value, label}).
 * From XC Circuit: a dialog in the app. In a terminal: a numbered list. With
 * nobody to ask (a service): the first choice, logged.
 */
function askUser(rt, id, question, choices) {
  if (rt.debug && process.argv.includes("--stop-on-input")) {
    rt.emit("ask", { id, text: question, choices });
    return new Promise((resolve) => pendingAnswers.set(id, (value) => resolve(choices.some((c) => c.value === value) ? value : choices[0].value)));
  }
  if (process.stdin.isTTY) {
    const readline = require("readline");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const list = choices.map((c, i) => `  ${i + 1}) ${c.label}`).join("\n");
    return new Promise((resolve) => {
      let answered = false;
      // Input closed (Ctrl+D, or a pipe ending) before an answer: take the first.
      rl.on("close", () => {
        if (!answered) {
          rt.log.warn(`${question} No answer, so: ${choices[0].label}.`);
          resolve(choices[0].value);
        }
      });
      const ask = () =>
        rl.question(`\n${question}\n${list}\nChoose 1-${choices.length}: `, (reply) => {
          const n = Number.parseInt(String(reply).trim(), 10);
          if (n >= 1 && n <= choices.length) {
            answered = true;
            rl.close();
            resolve(choices[n - 1].value);
          } else {
            ask();
          }
        });
      ask();
    });
  }
  rt.log.warn(`${question} Nobody can answer here, so: ${choices[0].label}.`);
  return Promise.resolve(choices[0].value);
}

/**
 * The key of a stored-data bucket: `user:123`, `member:<server>:<user>`.
 * With two ids (members), a `:` inside one is written as %3A, so
 * ("1:2", "3") and ("1", "2:3") don't share a bucket. A single id is kept
 * as it is, as it always was.
 */
function storeKey([scope, ...ids]) {
  return [scope, ...ids.map((id) => (ids.length > 1 ? keyPart(id) : String(id?.id ?? id)))].join(":");
}

function keyPart(id) {
  return String(id?.id ?? id).replace(/[%:]/g, encodeURIComponent);
}

/** Saved data (ctx.store): one JSON file, written safely and in batches. */
class Store {
  constructor(dir, rt, metaDir = dir) {
    this.rt = rt;
    this.metaDir = metaDir || dir;
    this.file = path.join(dir, "store.json");
    this.data = {};
    /** A message for the log once it exists, e.g. about a damaged file. */
    this.note = null;
    let text = null;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch {
      // No saved data yet.
    }
    if (text !== null) {
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        this.data = parsed;
      } catch (e) {
        // Never overwrite data that can't be read: keep it next to the new file.
        let backup = this.file.replace(/\.json$/, `.damaged-${Date.now()}.json`);
        for (let i = 2; fs.existsSync(backup); i++) backup = this.file.replace(/\.json$/, `.damaged-${Date.now()}-${i}.json`);
        try {
          fs.renameSync(this.file, backup);
          this.note = `Saved data couldn't be read (${e.message}), so it starts empty. The old file was kept as ${path.basename(backup)}.`;
        } catch (err) {
          this.note = `Saved data couldn't be read (${e.message}) or moved aside (${err.message}); it won't be saved over.`;
          this.readOnly = true;
        }
      }
    }
    this.timer = null;
    this.failures = 0;
    this.maxFlushRetries = 6;
    openStores.add(this);
  }

  save(delayMs = 250) {
    if (this.timer || this.readOnly) return;
    this.timer = setTimeout(() => this.flush(), delayMs);
  }

  /** Writes pending changes now. */
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.readOnly) return;
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const fd = fs.openSync(tmp, "w");
      try {
        fs.writeFileSync(fd, JSON.stringify(this.data, null, 2));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      // Retry brief EPERM/EBUSY sharing locks on Windows (AV/search indexer).
      let lastErr = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          fs.renameSync(tmp, this.file);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (err && (err.code === "EPERM" || err.code === "EBUSY") && attempt < 3) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1));
            continue;
          }
          throw err;
        }
      }
      if (lastErr) throw lastErr;
      this.failures = 0;
    } catch (e) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
      this.failures = (this.failures || 0) + 1;
      const maxRetries = this.maxFlushRetries ?? 6;
      const logErr = (msg) => (this.rt && this.rt.log ? this.rt.log.error(msg) : console.error(msg));
      if (this.failures <= maxRetries) {
        const delay = Math.min(60_000, 250 * 2 ** this.failures);
        this.save(delay);
        logErr(`Could not save stored data (retry ${this.failures}/${maxRetries} in ${delay} ms): ${e.message}`);
      } else {
        logErr(`Could not save stored data after ${this.failures} attempts (${e.message}); pausing automatic retries until the next change.`);
      }
    }
  }

  /** Writes only if a save was waiting. */
  flushPending() {
    if (this.timer) this.flush();
  }

  /** Value `name` of bucket `bucket` changed (or was deleted). */
  changed(bucket, name) {
    this.failures = 0;
    this.save(250);
  }

  /** Writes what's waiting, for a bot that is about to end. */
  async flushAll() {
    this.flushPending();
  }

  scope(...parts) {
    const key = storeKey(parts);
    const bucket = () => getOrObj(this.data, key);
    return {
      // By the bucket's own names only: every object also answers to
      // `constructor`, `toString` and the like, which nobody stored.
      get: async (k, fallback) => (owns(bucket(), k) ? readOwn(bucket(), k) : fallback),
      has: async (k) => owns(bucket(), k),
      set: async (k, v) => {
        const clean = snapshot(v, 0, new WeakSet(), Infinity);
        putOwn(bucket(), k, clean === undefined ? null : clean);
        this.changed(key, k);
      },
      delete: async (k) => {
        delete bucket()[k];
        this.changed(key, k);
      },
      inc: async (k, by = 1) => {
        const delta = Number(by);
        if (!Number.isFinite(delta)) throw new Error("Amount to add must be a valid number");
        const b = bucket();
        const prev = Number(readOwn(b, k));
        const now = (Number.isFinite(prev) ? prev : 0) + delta;
        if (!Number.isFinite(now)) throw new Error("Stored number grew too large");
        putOwn(b, k, now);
        this.changed(key, k);
        return now;
      },
      push: async (k, v) => {
        const b = bucket();
        const was = readOwn(b, k);
        const clean = snapshot(v, 0, new WeakSet(), Infinity);
        const item = clean === undefined ? null : clean;
        const now = Array.isArray(was) ? [...was, item] : [item];
        putOwn(b, k, now);
        this.changed(key, k);
        return now;
      },
      keys: async () => Object.keys(bucket()),
    };
  }

  /** Every saved bucket of a scope, as { id, values }: all users, or one server's members. */
  each(scope, serverId) {
    const member = scope === "member";
    const prefix = member ? `member:${keyPart(serverId)}:` : `${scope}:`;
    return Object.entries(this.data)
      .filter(([k]) => k.startsWith(prefix))
      .map(([k, values]) => {
        const id = k.slice(prefix.length);
        let decoded = id;
        if (member) {
          try {
            decoded = decodeURIComponent(id);
          } catch {}
        }
        return { id: decoded, values };
      });
  }

  api() {
    return {
      global: () => this.scope("global"),
      server: (id) => this.scope("server", id),
      user: (id) => this.scope("user", id),
      member: (serverId, userId) => this.scope("member", serverId, userId),
      channel: (id) => this.scope("channel", id),
      ns: (name) => this.scope("ns", name),
      each: (scope, serverId) => this.each(scope, serverId),
      flush: () => this.flushPending(),
    };
  }
}

// ─── Databases ───────────────────────────────────────────────────────────────
// The connections of Bot › Settings › Databases: MariaDB/MySQL (mysql2),
// PostgreSQL (pg), SQLite (built into Node.js) and MongoDB (mongodb). The
// editor adds the npm package a connection needs to the bot's packages.
// Values always go to the database as parameters, never into the SQL text.

/** Every Runtime, so a bot that ends can close its connections. */
const runtimes = new Set();

const DB_KINDS = {
  mariadb: { name: "MariaDB / MySQL", port: 3306, package: "mysql2" },
  postgres: { name: "PostgreSQL", port: 5432, package: "pg" },
  sqlite: { name: "SQLite" },
  mongodb: { name: "MongoDB", port: 27017, package: "mongodb" },
};

/** Comparisons of a condition: { column, op, value }. */
const SQL_OPS = { "=": "=", "!=": "<>", ">": ">", ">=": ">=", "<": "<", "<=": "<=" };
const LIKE_OPS = { contains: (v) => `%${v}%`, starts: (v) => `${v}%`, ends: (v) => `%${v}` };
const MONGO_OPS = { "!=": "$ne", ">": "$gt", ">=": "$gte", "<": "$lt", "<=": "$lte" };

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Databases given on blocks kept open at once. */
const MAX_GIVEN = 8;

/** The table where Set/Get Stored Value keep their values, when they use a database. */
const STORE_TABLE = "xc_store";

class Databases {
  constructor(rt) {
    this.rt = rt;
    this.open = new Map(); // id -> Database
    this.givenOpen = []; // databases given on blocks, the least recently used first
    this.givenCount = 0;
  }

  /** The connections in Bot › Settings › Databases. */
  list() {
    const list = this.rt.setting("databases");
    return Array.isArray(list) ? list.filter((d) => d && d.id) : [];
  }

  /** The database `which` names (its id or name), or the default one for "default" or nothing; an object gives the connection itself. */
  get(which) {
    if (which && typeof which === "object") return this.given(which);
    const list = this.list();
    let spec;
    if (!which || which === "default") {
      const id = this.rt.setting("databaseDefault");
      spec = list.find((d) => d.id === id) || (list.length === 1 ? list[0] : undefined);
      if (!spec) {
        throw new Error(list.length ? "No default database is chosen. Choose one in Bot › Settings › Databases, or pick a database on the block." : "No database is set up yet. Add one in Bot › Settings › Databases.");
      }
    } else {
      spec = list.find((d) => d.id === which) || list.find((d) => d.name === which);
      if (!spec) throw new Error(`There's no database "${which}" in Bot › Settings › Databases.`);
    }
    return getOr(this.open, spec.id, () => new Database(spec, this.rt));
  }

  /**
   * A database a block gives itself (from a command's options, say), when
   * Bot › Settings › Databases allows that. It stays open for the next run
   * with the same details; the least recently used closes past MAX_GIVEN.
   */
  given(spec) {
    if (this.rt.setting("databaseGivenAllowed") !== true) {
      throw new Error("Databases given on a block are off: allow them in Bot › Settings › Databases › Safety");
    }
    const kind = String(spec.kind || "mariadb");
    if (!DB_KINDS[kind] || kind === "sqlite") throw new Error(`A database given on a block is MariaDB / MySQL, PostgreSQL or MongoDB, not "${kind}".`);
    const text = (v) => (v === undefined || v === null ? "" : String(v).trim());
    let port;
    if (spec.port !== undefined && spec.port !== null && String(spec.port).trim() !== "" && Number(spec.port) !== 0) {
      const p = Number(spec.port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        throw new Error(`Port "${spec.port}" isn't valid: use a whole number from 1 to 65535 (or 0 for the default port).`);
      }
      port = p;
    }
    const s = {
      kind,
      host: text(spec.host),
      port,
      user: text(spec.user),
      database: text(spec.database),
      ssl: spec.ssl === true || spec.ssl === "true",
      password: spec.password === undefined || spec.password === null ? "" : String(spec.password),
      url: text(spec.url),
    };
    if (!s.host && !s.url) throw new Error("The block gives no host and no connection URL for its database.");
    // The same details: the same connection. Compared as they are (no key
    // made from them: a password is never hashed or written anywhere).
    const same = (d) => Object.keys(s).every((k) => d.spec[k] === s[k]);
    const at = this.givenOpen.findIndex(same);
    let db;
    if (at >= 0) {
      [db] = this.givenOpen.splice(at, 1); // to the end: used most recently
    } else {
      while (this.givenOpen.length >= MAX_GIVEN) this.givenOpen.shift().close().catch(() => {});
      // Its name in messages: never the password or the URL (which can hold it).
      const name = s.host ? `${s.host}${s.port ? `:${s.port}` : ""}` : "the given database";
      db = new Database({ ...s, id: `given-${++this.givenCount}`, name, given: true }, this.rt);
    }
    this.givenOpen.push(db);
    return db;
  }

  async closeAll() {
    const all = [...this.open.values(), ...this.givenOpen];
    this.open.clear();
    this.givenOpen = [];
    await Promise.allSettled(all.map((d) => d.close()));
  }
}

class Database {
  constructor(spec, rt) {
    this.spec = spec;
    this.rt = rt;
    this.kind = spec.kind;
    this.name = spec.name || spec.id;
    if (!DB_KINDS[this.kind]) throw new Error(`${this.name}: "${spec.kind}" isn't a kind of database XC Circuit knows.`);
    this.client = null;
    this.connecting = null;
  }

  /** Whether it speaks SQL (everything but MongoDB). */
  get sql() {
    return this.kind !== "mongodb";
  }

  /** The connection's password or URL, from the system keyring (or .env in an exported bot), or as the block gave it. */
  secret(part) {
    if (this.spec.given) return this.spec[part] || undefined;
    return this.rt.secret(`db_${this.spec.id}_${part}`);
  }

  /** Connects once; later calls wait for the same connection. */
  connect() {
    if (!this.connecting) {
      this.connecting = this.open().catch((e) => {
        this.connecting = null;
        throw this.explain(e);
      });
    }
    return this.connecting;
  }

  require(name) {
    try {
      return this.rt.require(name);
    } catch (e) {
      if (e && e.code === "MODULE_NOT_FOUND") {
        throw new Error(`the npm package ${name} isn't installed. XC Circuit installs it when you run the bot; an exported bot needs npm install once.`);
      }
      throw e;
    }
  }

  async open() {
    const s = this.spec;
    const url = this.secret("url");
    const password = this.secret("password");
    const port = Number(s.port) || DB_KINDS[this.kind].port;
    switch (this.kind) {
      case "mariadb": {
        const mysql = this.require("mysql2/promise");
        // Big numbers (such as Discord ids in BIGINT columns) come back as text when a number can't hold them exactly.
        const common = { connectionLimit: 5, supportBigNumbers: true, dateStrings: false };
        this.client = url
          ? mysql.createPool({ uri: url, ...common })
          : mysql.createPool({ host: s.host || "localhost", port, user: s.user || undefined, password, database: s.database || undefined, ssl: s.ssl ? {} : undefined, ...common });
        await this.client.query("SELECT 1");
        break;
      }
      case "postgres": {
        const pg = this.require("pg");
        // BIGINT as a number when it fits exactly, otherwise as text (like Discord ids).
        pg.types.setTypeParser(20, (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : v));
        this.client = url
          ? new pg.Pool({ connectionString: url, max: 5 })
          : new pg.Pool({ host: s.host || "localhost", port, user: s.user || undefined, password, database: s.database || undefined, ssl: s.ssl ? true : undefined, max: 5 });
        await this.client.query("SELECT 1");
        break;
      }
      case "sqlite": {
        const base = path.resolve(this.rt.opts.dataDir || process.cwd());
        const raw = String(s.file || "bot.sqlite");
        const file = path.resolve(base, raw);
        // Relative SQLite paths must stay inside dataDir (explicit absolute paths remain allowed for user-chosen local files).
        if (!path.isAbsolute(raw) && file !== base && !file.startsWith(base + path.sep)) {
          throw new Error(`SQLite file "${raw}" leaves the bot's data folder.`);
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        let sqlite;
        // node:sqlite says it's experimental on every start; that's no news for bot makers.
        const warn = process.emitWarning;
        process.emitWarning = (w, ...rest) => (String(w && w.message ? w.message : w).includes("SQLite") ? undefined : warn.call(process, w, ...rest));
        try {
          sqlite = require("node:sqlite");
        } catch {
          throw new Error(`SQLite needs Node.js 22.13 or newer; this is ${process.version}.`);
        } finally {
          process.emitWarning = warn;
        }
        this.client = new sqlite.DatabaseSync(file);
        this.client.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
        this.file = file;
        break;
      }
      case "mongodb": {
        const { MongoClient, ObjectId } = this.require("mongodb");
        this.ObjectId = ObjectId;
        const auth = s.user ? `${encodeURIComponent(s.user)}:${encodeURIComponent(password || "")}@` : "";
        this.client = new MongoClient(url || `mongodb://${auth}${s.host || "localhost"}:${port}/`, { serverSelectionTimeoutMS: 8000 });
        await this.client.connect();
        this.db = this.client.db(s.database || undefined);
        break;
      }
    }
  }

  /** An error that says which database, and what to check. */
  explain(e) {
    const s = this.spec;
    const where = s.host ? `${s.host}:${Number(s.port) || DB_KINDS[this.kind].port}` : "";
    const code = e && (e.code || (e.cause && e.cause.code));
    let text = e && e.message ? e.message : String(e);
    if (code === "ECONNREFUSED") text = `nothing answers at ${where || "its address"}. Is the database running, and is the port right?`;
    else if (code === "ENOTFOUND" || code === "EAI_AGAIN") text = `the host ${s.host} wasn't found. Check its name.`;
    else if (code === "ETIMEDOUT" || (e && e.name === "MongoServerSelectionError")) text = `${where || "the database"} didn't answer in time. Is it reachable from here (firewall, allowed IPs)?`;
    else if (code === "ER_ACCESS_DENIED_ERROR" || code === "28P01" || (e && e.codeName === "AuthenticationFailed")) text = "the user name or password is wrong.";
    else if (code === "ER_BAD_DB_ERROR" || code === "3D000") text = `there's no database called "${s.database}" on the server.`;
    const err = new Error(`${this.name}: ${text}`);
    err.cause = e;
    return err;
  }

  /** A table or column name, checked and quoted. `${…}` values can't be names. */
  ident(name) {
    const parts = String(name ?? "").trim().split(".");
    if (!parts.every((p) => NAME.test(p))) {
      throw new Error(`"${name}" can't be a table or column name here: use letters, digits and _ (and a . between a schema and a table).`);
    }
    const q = this.kind === "mariadb" ? "`" : '"';
    return parts.map((p) => q + p + q).join(".");
  }

  /** Placeholder number `i` (1-based). */
  ph(i) {
    return this.kind === "postgres" ? `$${i}` : "?";
  }

  /** A value as the driver takes it. */
  value(v) {
    if (v === undefined || v === null) return null;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "string" || typeof v === "bigint") return v;
    if (typeof v === "boolean") return this.kind === "sqlite" ? (v ? 1 : 0) : v;
    if (v instanceof Date) {
      if (Number.isNaN(v.getTime())) return null;
      return this.kind === "sqlite" ? v.toISOString() : v;
    }
    if (Buffer.isBuffer(v)) return v;
    if (isEntity(v)) return v.id;
    if (!this.sql) return v;
    return safeJson(v);
  }

  /** Runs SQL with its parameters: { rows, affected, id }. */
  async run(sql, params = []) {
    if (!this.sql) throw new Error(`${this.name} is MongoDB: SQL works with MariaDB, MySQL, PostgreSQL and SQLite. Use Get Rows, Insert Row, Update Rows and Delete Rows.`);
    await this.connect();
    try {
      switch (this.kind) {
        case "mariadb": {
          const [r] = await this.client.query(sql, params);
          if (Array.isArray(r)) return { rows: r.map(plain), affected: 0 };
          return { rows: [], affected: r.affectedRows || 0, id: r.insertId || undefined };
        }
        case "postgres": {
          const r = await this.client.query(sql, params);
          return { rows: (r.rows || []).map(plain), affected: r.rowCount || 0 };
        }
        case "sqlite": {
          const st = this.client.prepare(sql);
          // Strip SQL comments, quoted literals, and quoted identifiers before deciding whether the query returns rows.
          const stripped = String(sql)
            .replace(/\/\*[\s\S]*?\*\//g, " ")
            .replace(/--[^\r\n]*/g, " ")
            .replace(/'(?:''|[^'])*'/g, "''")
            .replace(/"(?:""|[^"])*"/g, '""')
            .replace(/`(?:``|[^`])*`/g, "``");
          if (/^\s*(select|with|pragma|explain|values)\b/i.test(stripped) || /\breturning\b/i.test(stripped)) return { rows: st.all(...params).map(plain), affected: 0 };
          const r = st.run(...params);
          return { rows: [], affected: Number(r.changes) || 0, id: r.lastInsertRowid ? Number(r.lastInsertRowid) : undefined };
        }
      }
    } catch (e) {
      throw new Error(`${this.name}: ${e.message}`, { cause: e });
    }
  }

  /** SQL with ${…} values ({ strings, values }, or plain text) run as parameters. */
  async query(parts) {
    if (typeof parts === "string") return this.run(parts);
    const params = [];
    let sql = parts.strings[0];
    for (let i = 0; i < parts.values.length; i++) {
      params.push(this.value(parts.values[i]));
      sql += this.ph(params.length) + parts.strings[i + 1];
    }
    return this.run(sql, params);
  }

  /** WHERE for conditions [{ column, op, value }], all of them or (`any`) one. */
  where(conds, params, any) {
    const parts = [];
    for (const c of conds || []) {
      const col = this.ident(c.column);
      const op = c.op || "=";
      if (op === "null" || ((op === "=" || op === "!=") && c.value == null)) {
        parts.push(`${col} IS ${op === "!=" ? "NOT " : ""}NULL`);
      } else if (op === "notNull") {
        parts.push(`${col} IS NOT NULL`);
      } else if (LIKE_OPS[op]) {
        params.push(LIKE_OPS[op](String(c.value ?? "").replace(/[!%_]/g, "!$&")));
        // Upper and lower case count as the same everywhere.
        const left = this.kind === "postgres" ? `${col}::text ILIKE` : `${col} LIKE`;
        parts.push(`${left} ${this.ph(params.length)} ESCAPE '!'`);
      } else if (SQL_OPS[op]) {
        params.push(this.value(c.value));
        parts.push(`${col} ${SQL_OPS[op]} ${this.ph(params.length)}`);
      } else {
        throw new Error(`"${op}" isn't a way to compare.`);
      }
    }
    return parts.length ? ` WHERE ${parts.join(any ? " OR " : " AND ")}` : "";
  }

  limit(limit, offset) {
    const rawN = Number(limit);
    const rawSkip = Number(offset);
    const n = Number.isFinite(rawN) && rawN > 0 ? Math.floor(rawN) : 0;
    const skip = Number.isFinite(rawSkip) && rawSkip > 0 ? Math.floor(rawSkip) : 0;
    if (n > 0) return ` LIMIT ${n}${skip > 0 ? ` OFFSET ${skip}` : ""}`;
    if (skip <= 0) return "";
    if (this.kind === "postgres") return ` OFFSET ${skip}`;
    return ` LIMIT ${this.kind === "sqlite" ? -1 : "18446744073709551615"} OFFSET ${skip}`;
  }

  /** The rows of `table` that match: [{ column: value }]. */
  async select(table, where = [], { order, desc, limit, offset, any } = {}) {
    if (!this.sql) {
      await this.connect();
      const opts = {};
      if (order) opts.sort = { [mongoName(order)]: desc ? -1 : 1 };
      const rawSkip = Number(offset);
      const rawLimit = Number(limit);
      if (Number.isFinite(rawSkip) && rawSkip > 0) opts.skip = Math.floor(rawSkip);
      if (Number.isFinite(rawLimit) && rawLimit > 0) opts.limit = Math.floor(rawLimit);
      return this.mongo(async () => (await this.db.collection(mongoName(table)).find(this.filter(where, any), opts).toArray()).map(mongoPlain));
    }
    const params = [];
    let sql = `SELECT * FROM ${this.ident(table)}${this.where(where, params, any)}`;
    if (order) sql += ` ORDER BY ${this.ident(order)}${desc ? " DESC" : ""}`;
    sql += this.limit(limit, offset);
    return (await this.run(sql, params)).rows;
  }

  /** Adds a row: { id, row }. `row` is the new row where the database gives it back. */
  async insert(table, values) {
    const cols = Object.keys(values || {});
    if (!cols.length) throw new Error("There's nothing to insert: give at least one column a value.");
    if (!this.sql) {
      await this.connect();
      const doc = Object.fromEntries(cols.map((c) => [mongoName(c), this.value(values[c])]));
      const r = await this.mongo(() => this.db.collection(mongoName(table)).insertOne(doc));
      return { id: String(r.insertedId), row: mongoPlain({ ...doc, _id: r.insertedId }) };
    }
    const params = cols.map((c) => this.value(values[c]));
    let sql = `INSERT INTO ${this.ident(table)} (${cols.map((c) => this.ident(c)).join(", ")}) VALUES (${params.map((_, i) => this.ph(i + 1)).join(", ")})`;
    if (this.kind !== "mariadb") sql += " RETURNING *";
    const r = await this.run(sql, params);
    const row = r.rows[0];
    return { id: r.id ?? (row ? row.id : undefined), row };
  }

  /** Changes the matching rows; gives how many. */
  async update(table, values, where = [], any = false) {
    const cols = Object.keys(values || {});
    if (!cols.length) throw new Error("There's nothing to change: give at least one column a value.");
    if (!this.sql) {
      await this.connect();
      const set = Object.fromEntries(cols.map((c) => [mongoName(c), this.value(values[c])]));
      const r = await this.mongo(() => this.db.collection(mongoName(table)).updateMany(this.filter(where, any), { $set: set }));
      return r.modifiedCount;
    }
    const params = [];
    const set = cols.map((c) => {
      params.push(this.value(values[c]));
      return `${this.ident(c)} = ${this.ph(params.length)}`;
    });
    return (await this.run(`UPDATE ${this.ident(table)} SET ${set.join(", ")}${this.where(where, params, any)}`, params)).affected;
  }

  /** Deletes the matching rows; gives how many. */
  async remove(table, where = [], any = false) {
    if (!this.sql) {
      await this.connect();
      const r = await this.mongo(() => this.db.collection(mongoName(table)).deleteMany(this.filter(where, any)));
      return r.deletedCount;
    }
    const params = [];
    return (await this.run(`DELETE FROM ${this.ident(table)}${this.where(where, params, any)}`, params)).affected;
  }

  /** A MongoDB filter for conditions. Values are compared as values ($eq), never read as operators. */
  filter(conds, any) {
    const parts = (conds || []).map((c) => {
      const col = mongoName(c.column);
      const op = c.op || "=";
      let v = this.value(c.value);
      if (col === "_id" && typeof v === "string" && /^[0-9a-f]{24}$/i.test(v)) v = new this.ObjectId(v);
      if (op === "null") return { [col]: null };
      if (op === "notNull") return { [col]: { $ne: null } };
      if (LIKE_OPS[op]) {
        const text = String(c.value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return { [col]: { $regex: op === "starts" ? `^${text}` : op === "ends" ? `${text}$` : text, $options: "i" } };
      }
      if (op === "=") return { [col]: { $eq: v } };
      if (MONGO_OPS[op]) return { [col]: { [MONGO_OPS[op]]: v } };
      throw new Error(`"${op}" isn't a way to compare.`);
    });
    if (!parts.length) return {};
    if (parts.length === 1) return parts[0];
    return any ? { $or: parts } : { $and: parts };
  }

  async mongo(fn) {
    try {
      return await fn();
    } catch (e) {
      throw new Error(`${this.name}: ${e.message}`, { cause: e });
    }
  }

  /** What Test connection shows: the server's version and its tables. */
  async describe() {
    await this.connect();
    const first = async (sql) => Object.values((await this.run(sql)).rows[0] || {})[0];
    const names = async (sql) => (await this.run(sql)).rows.map((r) => Object.values(r)[0]);
    switch (this.kind) {
      case "mariadb":
        return { version: String(await first("SELECT VERSION()")), tables: await names("SHOW TABLES") };
      case "postgres":
        return {
          version: String(await first("SHOW server_version")),
          tables: await names("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY table_name"),
        };
      case "sqlite":
        return { version: String(await first("SELECT sqlite_version()")), tables: await names("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"), file: this.file };
      case "mongodb": {
        const info = await this.mongo(() => this.db.admin().command({ buildInfo: 1 }));
        const list = await this.mongo(() => this.db.listCollections({}, { nameOnly: true }).toArray());
        return { version: info.version, tables: list.map((c) => c.name).sort() };
      }
    }
  }

  async close() {
    const client = this.client;
    this.client = null;
    this.connecting = null;
    if (!client) return;
    if (this.kind === "sqlite") client.close();
    else if (this.kind === "mongodb") await client.close();
    else await client.end();
  }

  // Stored values (Set/Get Stored Value) in the table xc_store: one row per value, as JSON.

  async prepareStore() {
    if (!this.sql) {
      await this.connect();
      return;
    }
    const text = this.kind === "mariadb" ? "VARCHAR(191)" : "TEXT";
    const value = this.kind === "mariadb" ? "LONGTEXT" : "TEXT";
    await this.run(`CREATE TABLE IF NOT EXISTS ${STORE_TABLE} (bucket ${text} NOT NULL, name ${text} NOT NULL, value ${value}, PRIMARY KEY (bucket, name))`);
  }

  async loadStore() {
    if (!this.sql) return this.mongo(async () => this.db.collection(STORE_TABLE).find({}).toArray());
    return (await this.run(`SELECT bucket, name, value FROM ${STORE_TABLE}`)).rows;
  }

  async writeStore(bucket, name, value) {
    const id = `${bucket}\u0000${name}`;
    if (!this.sql) {
      const c = this.db.collection(STORE_TABLE);
      if (value === undefined) await this.mongo(() => c.deleteOne({ _id: id }));
      else await this.mongo(() => c.updateOne({ _id: id }, { $set: { bucket, name, value: JSON.stringify(value) } }, { upsert: true }));
      return;
    }
    if (value === undefined) {
      await this.run(`DELETE FROM ${STORE_TABLE} WHERE bucket = ${this.ph(1)} AND name = ${this.ph(2)}`, [bucket, name]);
      return;
    }
    const upsert = this.kind === "mariadb" ? "ON DUPLICATE KEY UPDATE value = VALUES(value)" : "ON CONFLICT (bucket, name) DO UPDATE SET value = excluded.value";
    await this.run(`INSERT INTO ${STORE_TABLE} (bucket, name, value) VALUES (${this.ph(1)}, ${this.ph(2)}, ${this.ph(3)}) ${upsert}`, [bucket, name, JSON.stringify(value)]);
  }
}

/** A Discord (or Fluxer) object such as a user or channel: kept as its id. */
function isEntity(v) {
  return v && typeof v === "object" && !Array.isArray(v) && typeof v.id === "string" && Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null;
}

/** A row as a plain object (drivers give their own classes). */
function plain(row) {
  return { ...row };
}

const FORBIDDEN_MONGO_PARTS = new Set(["__proto__", "constructor", "prototype"]);

function mongoName(name) {
  const n = String(name ?? "").trim();
  if (!n || n.startsWith("$") || n.includes("\0") || n.split(".").some((p) => FORBIDDEN_MONGO_PARTS.has(p))) {
    throw new Error(`"${name}" can't be a collection or field name.`);
  }
  return n;
}

/** A MongoDB document with its _id as text. */
function mongoPlain(doc) {
  const out = { ...doc };
  if (out._id && typeof out._id === "object" && typeof out._id.toHexString === "function") out._id = out._id.toHexString();
  return out;
}

/** Stored values (ctx.store) kept in a database instead of store.json. */
class DbStore extends Store {
  /** Opens the store in database `which`. The first time, store.json's values are copied in. */
  static async open(rt, which) {
    const store = Object.create(DbStore.prototype);
    const metaDir = (rt.opts && (rt.opts.metaDir || rt.opts.dataDir)) || undefined;
    Object.assign(store, { rt, metaDir, data: {}, note: null, timer: null, dirty: new Map(), writing: null, readOnly: false, failures: 0, maxFlushRetries: 6 });
    store.db = rt.databases.get(which);
    await store.db.prepareStore();
    const rows = await store.db.loadStore();
    for (const r of rows) {
      try {
        putOwn(getOrObj(store.data, r.bucket), r.name, JSON.parse(r.value));
      } catch {
        rt.log.warn(`Stored value ${r.name} of ${r.bucket} in ${store.db.name} isn't JSON; it's left out.`);
      }
    }
    if (!rows.length) {
      const file = path.join(rt.opts.dataDir, "store.json");
      let old = null;
      try {
        old = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {}
      if (old && typeof old === "object" && !Array.isArray(old)) {
        let count = 0;
        for (const [bucket, values] of Object.entries(old)) {
          if (!values || typeof values !== "object") continue;
          for (const [name, value] of Object.entries(values)) {
            putOwn(getOrObj(store.data, bucket), name, value);
            store.dirty.set(`${bucket}\u0000${name}`, [bucket, name]);
            count++;
          }
        }
        if (count) {
          await store.flushAll();
          store.note = `Stored values are kept in ${store.db.name} now: copied ${count} from store.json, which stays as it was.`;
        }
      }
    }
    openStores.add(store);
    return store;
  }

  changed(bucket, name) {
    this.dirty.set(`${bucket}\u0000${name}`, [bucket, name]);
    this.failures = 0;
    this.save(250);
  }

  save(delayMs = 250) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushAll().catch(() => {});
    }, delayMs);
  }

  /** Writes the changed values; ones that fail stay waiting and are tried again with backoff. */
  async flushAll() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // One write at a time, so a value never overtakes a newer one.
    while (this.writing) await this.writing;
    if (!this.dirty.size) return;
    const batch = [...this.dirty.values()];
    this.dirty.clear();
    this.writing = (async () => {
      let failed = false;
      for (let i = 0; i < batch.length; i++) {
        const [bucket, name] = batch[i];
        const values = this.data[bucket];
        try {
          await this.db.writeStore(bucket, name, values && owns(values, name) ? readOwn(values, name) : undefined);
        } catch (e) {
          failed = true;
          // Put this item AND all remaining unflushed items back so nothing is lost.
          for (let j = i; j < batch.length; j++) {
            const [b, n] = batch[j];
            const k = `${b}\u0000${n}`;
            if (!this.dirty.has(k)) this.dirty.set(k, [b, n]);
          }
          this.failures = (this.failures || 0) + 1;
          const maxRetries = this.maxFlushRetries ?? 6;
          if (this.failures <= maxRetries) {
            const delay = Math.min(60_000, 250 * 2 ** this.failures);
            this.rt.log.error(`Could not save stored data (retry ${this.failures}/${maxRetries} in ${delay} ms): ${e.message}`);
            this.save(delay);
          } else {
            this.rt.log.error(`Could not save stored data after ${this.failures} attempts (${e.message}); pausing automatic retries until the next change.`);
          }
          break;
        }
      }
      if (!failed) this.failures = 0;
    })();
    try {
      await this.writing;
    } finally {
      this.writing = null;
    }
  }

  flush() {
    this.flushAll().catch(() => {});
  }

  flushPending() {
    // Writing to a database takes time; a bot that ends waits for it in shutdown().
  }
}

/** Ends the bot after writing what's waiting and closing the databases (a few seconds at most). */
let shuttingDown = false;
async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms).unref?.());
  await Promise.race([Promise.allSettled([...openStores].map((s) => s.flushAll())), wait(5000)]);
  await Promise.race([Promise.allSettled([...runtimes].map((rt) => rt.databases.closeAll())), wait(2000)]);
  process.exit(code);
}

/**
 * Bot › Settings › Databases › Test: connects with the connection in
 * XC_DB_TEST (JSON; its password and URL as XC_SECRET_DB_<ID>_…) and prints
 * one line of JSON: { ok, version, tables } or { ok: false, error }.
 */
async function testDatabase(depsRoot, dataDir) {
  const spec = JSON.parse(process.env.XC_DB_TEST || "{}");
  const rt = {
    opts: { dataDir },
    require: Module.createRequire(path.join(depsRoot, "package.json")),
    secret: (name) => process.env[`XC_SECRET_${String(name).toUpperCase()}`],
  };
  let db;
  try {
    db = new Database({ id: "test", ...spec }, rt);
    const info = await db.describe();
    console.log(JSON.stringify({ ok: true, ...info }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }));
  } finally {
    if (db) await Promise.race([db.close().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    process.exit(0);
  }
}

/**
 * XC Circuit's Stored Data, reading and changing a database: one request
 * (XC_DB_REQUEST, with the connection as `spec`) and one answer, the last
 * line printed: { ok: true, ... } or { ok: false, error }.
 */
async function browseDatabase(depsRoot, dataDir) {
  const req = JSON.parse(process.env.XC_DB_REQUEST || "{}");
  const rt = {
    opts: { dataDir },
    require: Module.createRequire(path.join(depsRoot, "package.json")),
    secret: (name) => process.env[`XC_SECRET_${String(name).toUpperCase()}`],
  };
  let db;
  try {
    db = new Database({ id: "browse", ...req.spec }, rt);
    const answer = await browse(db, req);
    console.log(JSON.stringify({ ok: true, ...answer }, browsable));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }));
  } finally {
    if (db) await Promise.race([db.close().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    process.exit(0);
  }
}

/**
 * XC Circuit's Stored Data, kept connected: one database (XC_DB_SPEC), a
 * request per line on stdin ({ id, request }), its answer as a line on
 * stdout ({ id, ok, ... }). Requests are answered one at a time. It ends
 * when its input closes, or after ten minutes without a request.
 */
function serveDatabase(depsRoot, dataDir) {
  const spec = JSON.parse(process.env.XC_DB_SPEC || "{}");
  const rt = {
    opts: { dataDir },
    require: Module.createRequire(path.join(depsRoot, "package.json")),
    secret: (name) => process.env[`XC_SECRET_${String(name).toUpperCase()}`],
  };
  let db;
  try {
    db = new Database({ id: "browse", ...spec }, rt);
  } catch (e) {
    db = { close: async () => {}, failed: e };
  }
  const IDLE_MS = 10 * 60 * 1000;
  let idle = null;
  let quitting = false;
  const quit = async () => {
    if (quitting) return;
    quitting = true;
    await Promise.race([db.close().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    process.exit(0);
  };
  const bump = () => {
    clearTimeout(idle);
    idle = setTimeout(quit, IDLE_MS);
  };
  bump();
  let queue = Promise.resolve();
  const lines = require("readline").createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    queue = queue.then(async () => {
      bump();
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      let out;
      try {
        if (db.failed) throw db.failed;
        out = { id: msg.id, ok: true, ...(await browse(db, msg.request || {})) };
      } catch (e) {
        out = { id: msg.id, ok: false, error: e && e.message ? e.message : String(e) };
      }
      process.stdout.write(JSON.stringify(out, browsable) + "\n");
    });
  });
  lines.on("close", () => queue.then(quit));
}

/** Values as Stored Data shows them: big numbers as text, binary data as its size. */
function browsable(key, value) {
  if (typeof value === "bigint") return value.toString();
  if (value && value.type === "Buffer" && Array.isArray(value.data)) return `(binary, ${value.data.length} bytes)`;
  if (value instanceof Uint8Array) return `(binary, ${value.length} bytes)`;
  return value;
}

/** What a row is known by: its key columns' values as conditions. Never none, so one row changes, not all. */
function keyConditions(key) {
  const conds = Object.entries(key || {}).map(([column, value]) => ({ column, op: "=", value }));
  if (!conds.length) throw new Error("This table has no primary key, so a row can't be told apart from the others: change it with your database's own tools.");
  return conds;
}

async function browse(db, req) {
  switch (req.op) {
    case "store":
      await db.prepareStore();
      return { values: (await db.loadStore()).map((r) => ({ bucket: r.bucket, name: r.name, value: r.value })) };
    case "store-set":
      await db.prepareStore();
      await db.writeStore(String(req.bucket), String(req.name), req.value ?? null);
      return {};
    case "store-delete":
      await db.prepareStore();
      for (const name of req.names || [req.name]) await db.writeStore(String(req.bucket), String(name), undefined);
      return {};
    case "tables":
      return { tables: (await db.describe()).tables };
    case "rows":
      return tableRows(db, String(req.table), req.offset, req.limit);
    case "row-insert":
      return { row: (await db.insert(String(req.table), req.values || {})).row };
    case "row-update":
      return { changed: await db.update(String(req.table), req.values || {}, keyConditions(req.key)) };
    case "row-delete":
      return { changed: await db.remove(String(req.table), keyConditions(req.key)) };
    default:
      throw new Error(`"${req.op}" isn't something Stored Data asks.`);
  }
}

/** A page of a table's rows, its columns, the columns that tell rows apart (its primary key), and how many rows it has. */
async function tableRows(db, table, offset, limit) {
  const n = Math.min(Math.max(Math.floor(Number(limit) || 50), 1), 500);
  const skip = Math.max(Math.floor(Number(offset) || 0), 0);
  if (!db.sql) {
    const rows = await db.select(table, [], { limit: n, offset: skip });
    const total = await db.mongo(() => db.db.collection(mongoName(table)).countDocuments());
    return { table, offset: skip, columns: [...new Set(["_id", ...rows.flatMap((r) => Object.keys(r))])], key: ["_id"], rows, total };
  }
  const t = db.ident(table);
  let columns = [];
  let key = [];
  switch (db.kind) {
    case "sqlite": {
      const info = (await db.run(`PRAGMA table_info(${t})`)).rows;
      columns = info.map((c) => c.name);
      key = info.filter((c) => Number(c.pk) > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
      break;
    }
    case "mariadb": {
      const info = (await db.run(`SHOW COLUMNS FROM ${t}`)).rows;
      columns = info.map((c) => c.Field);
      key = info.filter((c) => c.Key === "PRI").map((c) => c.Field);
      break;
    }
    case "postgres": {
      const [schema, name] = table.includes(".") ? table.split(".") : [null, table];
      const params = schema ? [name, schema] : [name];
      columns = (await db.run(`SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND table_schema = ${schema ? "$2" : "current_schema()"} ORDER BY ordinal_position`, params)).rows.map((r) => r.column_name);
      key = (await db.run("SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = $1::regclass AND i.indisprimary", [t])).rows.map((r) => r.attname);
      break;
    }
  }
  if (!columns.length) throw new Error(`${db.name} has no table called ${table}.`);
  let rows;
  // A SQLite table without a primary key still has a rowid to tell rows apart.
  if (db.kind === "sqlite" && !key.length) {
    rows = (await db.run(`SELECT rowid AS rowid, * FROM ${t}${db.limit(n, skip)}`)).rows;
    key = ["rowid"];
    columns = ["rowid", ...columns.filter((c) => c !== "rowid")];
  } else {
    rows = await db.select(table, [], { limit: n, offset: skip, order: key[0] });
  }
  const total = Number(Object.values((await db.run(`SELECT COUNT(*) AS n FROM ${t}`)).rows[0] || {})[0] || 0);
  return { table, offset: skip, columns, key, rows, total };
}

// ─── One-time timers (Schedule, On Scheduled) ────────────────────────────────
// Kept in the stored data (bucket ns:xc.timers), so they survive restarts and
// live in a database when stored values do. Each runs once, then is gone.

/** A timer that is this late counts as missed (the bot was off when it was due). */
const MISSED_AFTER_MS = 60 * 1000;
/** setTimeout can't wait longer than this; longer waits are split. */
const MAX_WAIT_MS = 2 ** 31 - 1;

/**
 * A value as it can be kept: JSON, with live objects (a Discord user, a
 * message) as their own data (toJSON, or their plain fields), dates as ISO
 * text, and nothing circular or deeper than a few levels.
 */
function snapshot(value, depth = 0, seen = new WeakSet(), maxItems = 1000) {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "object") return typeof value === "function" || typeof value === "symbol" ? undefined : value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (seen.has(value) || depth > 8) return typeof value.id === "string" ? { id: value.id } : null;
  seen.add(value);
  try {
    if (typeof value.toJSON === "function" && !(value instanceof Map) && !(value instanceof Set)) {
      try {
        return snapshot(value.toJSON(), depth + 1, seen, maxItems);
      } catch {}
    }
    if (Array.isArray(value)) {
      const items = Number.isFinite(maxItems) ? value.slice(0, maxItems) : value;
      return items.map((v) => snapshot(v, depth + 1, seen, maxItems) ?? null);
    }
    if (value instanceof Set) {
      const items = Number.isFinite(maxItems) ? [...value].slice(0, maxItems) : [...value];
      return items.map((v) => snapshot(v, depth + 1, seen, maxItems) ?? null);
    }
    if (value instanceof Map) {
      const entries = Number.isFinite(maxItems) ? [...value].slice(0, maxItems) : [...value];
      return Object.fromEntries(entries.map(([k, v]) => [String(k), snapshot(v, depth + 1, seen, maxItems) ?? null]));
    }
    const proto = Object.getPrototypeOf(value);
    const plain = proto === Object.prototype || proto === null;
    const out = {};
    for (const k of Object.keys(value)) {
      if (!plain && (k.startsWith("_") || k === "client")) continue;
      let raw;
      try {
        raw = readOwn(value, k);
      } catch {
        continue;
      }
      const s = snapshot(raw, depth + 1, seen, maxItems);
      if (s !== undefined) putOwn(out, k, s);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

class Timers {
  constructor(rt) {
    this.rt = rt;
    this.listeners = new Map(); // name -> [{ fn, catchUp }]
    this.armed = new Map(); // id -> timeout
    this.started = false;
  }

  get scope() {
    return this.rt.store.scope("ns", "xc.timers");
  }

  /** Arms every saved timer: from now on, scheduling arms at once. */
  async start() {
    this.started = true;
    for (const t of await this.list()) this.arm(t);
  }

  arm(t) {
    clearTimeout(this.armed.get(t.id));
    const wait = Math.max(0, t.due - Date.now());
    const handle = setTimeout(() => (wait > MAX_WAIT_MS ? this.arm(t) : this.fire(t.id).catch((e) => this.rt.log.error(`Timer ${t.name}: ${e.message}`))), Math.min(wait, MAX_WAIT_MS));
    this.armed.set(t.id, handle);
  }

  /** Saves a timer and arms it. With a `key`, a timer with the same key is replaced. */
  async schedule({ name, due, data, key }) {
    name = String(name ?? "").trim();
    if (!name) throw new Error("A timer needs a name, which On Scheduled listens for");
    const at = due instanceof Date ? due.getTime() : Number(due);
    if (!Number.isFinite(at) || Math.abs(at) > 8.64e15) throw new Error("A timer needs a valid date/time to run at");
    const cleanKey = key != null ? String(key).trim() : "";
    let replaced = 0;
    if (cleanKey) replaced = await this.cancel({ key: cleanKey });
    const t = { id: UTIL.id(12), name, due: Math.round(at), data: snapshot(data), created: Date.now() };
    if (cleanKey) t.key = cleanKey;
    await this.scope.set(t.id, t);
    if (this.started) this.arm(t);
    return { ...t, replaced: replaced > 0 };
  }

  /** Runs a due timer once: it's removed first, so it never runs twice. */
  async fire(id) {
    this.armed.delete(id);
    const t = await this.scope.get(id);
    if (!t) return;
    await this.scope.delete(id);
    const late = Math.max(0, Date.now() - t.due);
    const all = this.listeners.get(t.name) || [];
    if (!all.length) {
      this.rt.log.warn(`The timer "${t.name}" was due, but no On Scheduled block listens for it.`);
      return;
    }
    for (const l of all) {
      if (late > MISSED_AFTER_MS && !l.catchUp) continue;
      try {
        l.fn({ id: t.id, name: t.name, key: t.key ?? null, data: t.data, due: new Date(t.due), late });
      } catch (e) {
        this.rt.log.error(`Timer "${t.name}" failed: ${e && e.message ? e.message : e}`);
      }
    }
  }

  /** Removes timers by id, key or name (all of these that are given must match); gives how many. */
  async cancel({ id, key, name } = {}) {
    const cleanId = id != null ? String(id).trim() : null;
    const cleanKey = key != null ? String(key).trim() : null;
    const cleanName = name != null ? String(name).trim() : null;
    if (!cleanId && !cleanKey && !cleanName) throw new Error("Say which timers: an id, a key or a name");
    let count = 0;
    for (const t of await this.list()) {
      if ((cleanId && t.id !== cleanId) || (cleanKey && t.key !== cleanKey) || (cleanName && t.name !== cleanName)) continue;
      clearTimeout(this.armed.get(t.id));
      this.armed.delete(t.id);
      await this.scope.delete(t.id);
      count++;
    }
    return count;
  }

  /** The waiting timers (of one name, if given), soonest first. */
  async list(name) {
    const filter = name == null ? "" : String(name).trim();
    const s = this.scope;
    const out = [];
    for (const k of await s.keys()) {
      const t = await s.get(k);
      if (t && typeof t === "object" && t.id && (!filter || t.name === filter)) out.push(t);
    }
    return out.sort((a, b) => a.due - b.due);
  }

  on(name, fn, { catchUp = true } = {}) {
    getOr(this.listeners, String(name ?? "").trim(), () => []).push({ fn, catchUp });
  }

  api() {
    return {
      schedule: (o) => this.schedule(o),
      cancel: (o) => this.cancel(o),
      list: (name) => this.list(name),
      on: (name, fn, opts) => this.on(name, fn, opts),
    };
  }
}

// ─── Fetching what people point the bot at ──────────────────────────────────
// When the address comes from a ${…} or a wire, whoever types it decides where
// the bot connects: not this computer, its network or a cloud's metadata
// service. And nothing read from the web may be bigger than a limit.

/** Whether an IP address is somewhere only this computer or its network can reach. */
function isPrivateAddress(ip) {
  const net = require("net");
  let a = String(ip).toLowerCase();
  if (a.startsWith("[") && a.endsWith("]")) a = a.slice(1, -1);
  if (net.isIPv4(a)) {
    const [p, q] = a.split(".").map(Number);
    return (
      p === 0 || p === 10 || p === 127 || (p === 100 && q >= 64 && q <= 127) || (p === 169 && q === 254) || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 198 && (q === 18 || q === 19)) || p >= 224
    );
  }
  if (net.isIPv6(a)) {
    // By its numbers, not its text: one address is written in many ways
    // (a URL turns ::ffff:127.0.0.1 into ::ffff:7f00:1).
    const g = ipv6Groups(a);
    if (!g) return true;
    const zeros = (count) => g.slice(0, count).every((x) => x === 0);
    const inside = (hi, lo) => isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    // An IPv4 address inside it goes where that address goes: mapped
    // (::ffff:a.b.c.d, ::ffff:0:a.b.c.d), the old ::a.b.c.d (also :: and ::1), 6to4.
    if (zeros(5) && g[5] === 0xffff) return inside(g[6], g[7]);
    if (zeros(4) && g[4] === 0xffff && g[5] === 0) return inside(g[6], g[7]);
    if (zeros(6)) return inside(g[6], g[7]);
    if (g[0] === 0x2002) return inside(g[1], g[2]);
    return (
      (g[0] & 0xfe00) === 0xfc00 || // this network only (fc00::/7)
      (g[0] & 0xff80) === 0xfe80 || // this link, and the old site-local (fe80::/9)
      (g[0] & 0xff00) === 0xff00 || // multicast
      (g[0] === 0x64 && g[1] === 0xff9b) || // an IPv4 address through NAT64
      (g[0] === 0x2001 && g[1] === 0) || // Teredo
      (g[0] === 0x2001 && g[1] === 0xdb8) // documentation
    );
  }
  return true;
}

/** An IPv6 address as its 8 numbers (16 bits each), or null when it isn't one. */
function ipv6Groups(text) {
  // Without a zone ("fe80::1%eth0").
  let a = String(text).split("%")[0];
  // An IPv4 ending ("::ffff:1.2.3.4") is its last two numbers.
  const v4 = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (v4) {
    const b = v4.slice(2).map(Number);
    if (b.some((x) => x > 255)) return null;
    a = `${v4[1]}${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`;
  }
  const halves = a.split("::");
  if (halves.length > 2) return null;
  const parts = (s) => (s ? s.split(":") : []);
  const head = parts(halves[0]);
  const tail = halves.length === 2 ? parts(halves[1]) : [];
  // "::" stands for the zeros left out: at least one.
  const left = 8 - head.length - tail.length;
  if (halves.length === 2 ? left < 1 : left !== 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? left : 0).fill("0"), ...tail];
  return groups.every((x) => /^[0-9a-f]{1,4}$/.test(x)) ? groups.map((x) => parseInt(x, 16)) : null;
}

/** Throws unless every address `url`'s host has is public; returns the validated addresses. */
async function checkPublic(url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error(`Only web addresses (https://…), not ${u.protocol}`);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const net = require("net");
  const records = net.isIP(host)
    ? [{ address: host, family: net.isIP(host) }]
    : await require("dns").promises.lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some((r) => isPrivateAddress(r.address))) {
    throw new Error(`${u.host} is this computer or a private network; an address from what people type may only go to the public web. (Allow it with the block's Private addresses too.)`);
  }
  return records;
}

/** Strips sensitive headers when a redirect crosses origins. */
function stripAuthHeaders(headers) {
  if (!headers) return headers;
  const out = {};
  const entries = headers instanceof Headers ? [...headers.entries()] : Array.isArray(headers) ? headers : Object.entries(headers);
  for (const [k, v] of entries) {
    if (!/^(authorization|cookie|proxy-authorization)$/i.test(k)) out[k] = v;
  }
  return out;
}

/** Strips body-describing headers when a redirect changes POST/PUT to GET. */
function stripBodyHeaders(headers) {
  if (!headers) return headers;
  const out = {};
  const entries = headers instanceof Headers ? [...headers.entries()] : Array.isArray(headers) ? headers : Object.entries(headers);
  for (const [k, v] of entries) {
    if (!/^(content-length|content-type|content-encoding|content-language|content-location|transfer-encoding)$/i.test(k)) out[k] = v;
  }
  return out;
}

/**
 * Performs one HTTP(S) request pinned to a validated DNS lookup (eliminating
 * DNS-rebinding TOCTOU between checkPublic and the actual TCP connect).
 */
function pinnedPublicRequest(url, init, records, maxBytes) {
  const u = new URL(url);
  const net = require("net");
  const zlib = require("zlib");
  const mod = u.protocol === "https:" ? require("https") : require("http");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const mb = Math.round((maxBytes / 1024 / 1024) * 10) / 10;
  const tooBig = () => new Error(`${u.host} sent more than ${mb} MB`);
  return new Promise((resolve, reject) => {
    const picked = records[0];
    const reqHeaders = {};
    if (init.headers) {
      const entries = init.headers instanceof Headers ? [...init.headers.entries()] : Array.isArray(init.headers) ? init.headers : Object.entries(init.headers);
      for (const [k, v] of entries) reqHeaders[k] = v;
    }
    let payload = null;
    if (init.body !== undefined && init.body !== null) {
      if (typeof init.body === "string" || Buffer.isBuffer(init.body)) {
        payload = init.body;
      } else if (init.body instanceof URLSearchParams) {
        payload = init.body.toString();
        if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === "content-type")) {
          reqHeaders["content-type"] = "application/x-www-form-urlencoded;charset=UTF-8";
        }
      } else if (ArrayBuffer.isView(init.body)) {
        payload = Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength);
      } else if (init.body instanceof ArrayBuffer) {
        payload = Buffer.from(init.body);
      } else {
        payload = Buffer.from(String(init.body));
      }
    }
    let done = false;
    const settleReject = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    const settleResolve = (val) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    const req = mod.request(
      u,
      {
        method: init.method || "GET",
        headers: reqHeaders,
        signal: init.signal,
        // Omit TLS SNI when host is an IP literal (RFC 6066).
        servername: u.protocol === "https:" && !net.isIP(host) ? host : undefined,
        lookup: (_hostname, opts, cb) => {
          if (typeof opts === "function") return opts(null, picked.address, picked.family);
          if (opts && opts.all) return cb(null, records);
          cb(null, picked.address, picked.family);
        },
      },
      (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers || {})) {
          if (Array.isArray(v)) {
            for (const one of v) headers.append(k, one);
          } else if (v !== undefined) headers.set(k, String(v));
        }
        const status = res.statusCode || 0;
        const wrapped = { status, statusText: res.statusMessage || "", ok: status >= 200 && status < 300, headers, url };
        if (status >= 300 && status < 400 && headers.get("location")) {
          res.resume();
          return settleResolve({ res: wrapped, body: Buffer.alloc(0) });
        }
        const enc = (headers.get("content-encoding") || "").toLowerCase().trim();
        let stream = res;
        let compressed = false;
        if (enc === "gzip" || enc === "x-gzip") {
          compressed = true;
          stream = res.pipe(zlib.createGunzip());
        } else if (enc === "deflate") {
          compressed = true;
          stream = res.pipe(zlib.createInflate());
        } else if (enc === "br") {
          compressed = true;
          stream = res.pipe(zlib.createBrotliDecompress());
        }
        const fail = (err) => {
          if (stream !== res) stream.destroy();
          res.destroy();
          settleReject(err);
        };
        if (!compressed && Number(headers.get("content-length")) > maxBytes) {
          return fail(tooBig());
        }
        if (compressed) {
          let rawSize = 0;
          const rawLimit = Math.max(maxBytes * 2, maxBytes + 65536);
          res.on("data", (chunk) => {
            rawSize += chunk.length;
            if (rawSize > rawLimit) fail(tooBig());
          });
          res.on("error", fail);
        }
        const chunks = [];
        let size = 0;
        stream.on("data", (chunk) => {
          size += chunk.length;
          if (size > maxBytes) return fail(tooBig());
          chunks.push(chunk);
        });
        stream.on("end", () => settleResolve({ res: wrapped, body: Buffer.concat(chunks) }));
        stream.on("error", fail);
      },
    );
    req.on("error", settleReject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

/**
 * fetch(), guarded: with `publicOnly`, the address and every redirect must
 * be public (connected directly to the validated IP to prevent DNS rebinding);
 * the body is read up to `maxBytes` (then it fails). Resolves to { res, body }.
 */
async function guardedFetch(url, init = {}, { publicOnly = false, maxBytes = 10 * 1024 * 1024, redirects = 5 } = {}) {
  let current = String(url);
  let reqInit = init.signal ? { ...init } : { ...init, signal: AbortSignal.timeout(30_000) };
  for (let hop = 0; ; hop++) {
    let res, body;
    if (publicOnly) {
      const records = await checkPublic(current);
      const out = await pinnedPublicRequest(current, reqInit, records, maxBytes);
      res = out.res;
      body = out.body;
    } else {
      res = await fetch(current, { ...reqInit, redirect: "follow" });
    }
    const to = res.headers.get("location");
    if (publicOnly && res.status >= 300 && res.status < 400 && to) {
      await res.body?.cancel?.().catch(() => {});
      if (hop >= redirects) throw new Error(`${new URL(current).host}: too many redirects`);
      const prevOrigin = new URL(current).origin;
      const nextUrl = new URL(to, current);
      current = nextUrl.href;
      if (nextUrl.origin !== prevOrigin && reqInit.headers) {
        reqInit = { ...reqInit, headers: stripAuthHeaders(reqInit.headers) };
      }
      // A redirect turns a POST into a GET, as browsers do, stripping body headers.
      const method = (reqInit.method || "GET").toUpperCase();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== "GET" && method !== "HEAD")) {
        reqInit = {
          ...reqInit,
          method: res.status === 303 && method === "HEAD" ? "HEAD" : "GET",
          body: undefined,
          headers: stripBodyHeaders(reqInit.headers),
        };
      }
      continue;
    }
    if (publicOnly) return { res, body };
    const mb = Math.round((maxBytes / 1024 / 1024) * 10) / 10;
    const tooBig = () => new Error(`${new URL(current).host} sent more than ${mb} MB`);
    if (Number(res.headers.get("content-length")) > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      throw tooBig();
    }
    // Read in pieces, stopping past the limit (a body without a stream, as
    // some stand-ins give: whole, then checked).
    if (!res.body || typeof res.body[Symbol.asyncIterator] !== "function") {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) throw tooBig();
      return { res, body: buf };
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > maxBytes) {
        await res.body?.cancel?.().catch(() => {});
        throw tooBig();
      }
      chunks.push(chunk);
    }
    return { res, body: Buffer.concat(chunks) };
  }
}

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

/**
 * Whether `relPath` (relative to a Layout 3 bot root) is a protected system
 * file or folder that file blocks must not access.
 * - Both "read" and "write": `.circuit`, `.git`, `node_modules`, `.env`, `.env.*`
 *   (except `.env.example`, anywhere in the path), and root `index.js`,
 *   `package.json`, `package-lock.json`, `.gitignore`.
 * - "write" only: root `store.json`, and SQLite WAL/SHM journal files.
 */
function isProtectedBotPath(relPath, mode = "read") {
  const raw = String(relPath ?? "").replace(/\\/g, "/").trim();
  const stripped = raw.replace(/^\/+/, "");
  if (!stripped) return false;
  const cleaned = path.posix.normalize(stripped).replace(/^(?:\.\/|\/)+/, "");
  if (!cleaned || cleaned === ".") return false;
  const rawSegs = cleaned.split("/").filter(Boolean);
  if (!rawSegs.length) return false;
  const normSeg = (s) => {
    let t = s.toLowerCase();
    const colon = t.indexOf(":");
    if (colon >= 0) t = t.slice(0, colon);
    return t.replace(/[. ]+$/, "");
  };
  const segs = rawSegs.map(normSeg);
  const first = segs[0];
  if (first === ".circuit" || first === ".git" || first === "node_modules") return true;
  for (const s of segs) {
    if (s === ".env" || (s.startsWith(".env.") && s !== ".env.example")) return true;
  }
  if (segs.length === 1) {
    if (first === "index.js" || first === "package.json" || first === "package-lock.json" || first === ".gitignore") {
      return true;
    }
  }
  if (mode === "write") {
    if (segs.length === 1 && first === "store.json") return true;
    const last = segs[segs.length - 1];
    if (last.endsWith(".db-wal") || last.endsWith(".db-shm") || last.endsWith(".sqlite-wal") || last.endsWith(".sqlite-shm")) return true;
  }
  return false;
}

/**
 * Resolves `p` inside the bot's files folder (by default `<baseDir>/files`, or
 * `<baseDir>` itself when `opts.root` is true), blocking path traversal,
 * symlink escapes, and (when `opts.protectRoot` is true) protected bot files.
 */
function safeFilePath(baseDir, p, opts = {}) {
  const { root: isRoot = false, mode = "read", protectRoot = false } = opts || {};
  const root = isRoot ? path.resolve(baseDir || process.cwd()) : path.resolve(baseDir || process.cwd(), "files");
  const folderLabel = protectRoot ? "the bot's folder" : "the bot's files folder";
  const raw = String(p ?? "").trim();
  if (raw.includes("\0")) throw new Error(`"${p}" isn't a valid file path`);
  if (path.posix.isAbsolute(raw) || path.win32.isAbsolute(raw)) {
    throw new Error(`"${p}" is a path on the computer: use one inside ${folderLabel}, such as notes/today.txt`);
  }
  const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
  const within = (candidate, base) => {
    const rel = path.relative(norm(base), norm(candidate));
    return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
  };
  const checkProtected = (candidate, base) => {
    if (!protectRoot) return;
    const rel = path.relative(base, candidate);
    if (isProtectedBotPath(rel, mode)) {
      const verb = mode === "write" ? "changed" : "read";
      throw new Error(`"${p}" is a protected bot file and can't be ${verb} by file blocks`);
    }
  };
  const full = path.resolve(root, raw);
  if (!within(full, root)) {
    throw new Error(`"${p}" is outside ${folderLabel}: use a path such as notes/today.txt`);
  }
  checkProtected(full, root);
  let realRoot = root;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    try {
      realRoot = path.join(fs.realpathSync(path.dirname(root)), path.basename(root));
    } catch {}
  }
  // Walk each segment from root to catch symlinks (including dangling and multi-hop links)
  // escaping realRoot or pointing to protected bot files.
  const rel = path.relative(root, full);
  if (rel) {
    let cur = root;
    const segs = rel.split(path.sep);
    for (let idx = 0; idx < segs.length; idx++) {
      cur = path.join(cur, segs[idx]);
      let lstat;
      try {
        lstat = fs.lstatSync(cur);
      } catch (e) {
        if (e && (e.code === "ENOENT" || e.code === "ENOTDIR")) break;
        throw e;
      }
      if (lstat.isSymbolicLink()) {
        let target;
        try {
          target = fs.realpathSync(cur);
        } catch (e) {
          if (!e || e.code !== "ENOENT") throw e;
          let hop = cur;
          for (let i = 0; i < 16; i++) {
            const linkTarget = fs.readlinkSync(hop);
            const parentReal = fs.realpathSync(path.dirname(hop));
            hop = path.resolve(parentReal, linkTarget);
            if (!within(hop, realRoot) && !within(hop, root)) {
              throw new Error(`"${p}" points outside ${folderLabel}`);
            }
            try {
              if (!fs.lstatSync(hop).isSymbolicLink()) break;
            } catch {
              break;
            }
          }
          target = hop;
        }
        if (!within(target, realRoot)) {
          throw new Error(`"${p}" points outside ${folderLabel}`);
        }
        const rest = segs.slice(idx + 1);
        const resolved = rest.length ? path.join(target, ...rest) : target;
        if (!within(resolved, realRoot)) {
          throw new Error(`"${p}" points outside ${folderLabel}`);
        }
        checkProtected(resolved, realRoot);
      }
    }
  }
  return full;
}

const UTIL = {
  sleep,
  safeInterval,
  asList,
  safeJson,
  isProtectedBotPath,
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

function cliArg(args, name) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

function cli() {
  const args = process.argv.slice(2);
  const arg = (name) => cliArg(args, name);
  if (args.includes("--db-test")) {
    testDatabase(path.resolve(arg("--deps") || process.cwd()), path.resolve(arg("--data") || path.join(process.cwd(), "data")));
    return;
  }
  if (args.includes("--db-serve")) {
    serveDatabase(path.resolve(arg("--deps") || process.cwd()), path.resolve(arg("--data") || path.join(process.cwd(), "data")));
    return;
  }
  if (args.includes("--db-browse")) {
    browseDatabase(path.resolve(arg("--deps") || process.cwd()), path.resolve(arg("--data") || path.join(process.cwd(), "data")));
    return;
  }
  const bundlePath = arg("--bundle");
  if (!bundlePath) {
    console.error("usage: node circuit-runtime.js --bundle bundle.json --deps <dir> [--data <dir>] [--meta <dir>] [--files <dir>] [--debug]");
    process.exit(2);
  }
  const bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
  if (args.includes("--stop-on-input")) listenForStop();
  const dataDir = path.resolve(arg("--data") || path.join(process.cwd(), "data"));
  const metaArg = arg("--meta");
  const filesArg = arg("--files");
  start(bundle, {
    debug: args.includes("--debug"),
    depsRoot: path.resolve(arg("--deps") || process.cwd()),
    dataDir,
    metaDir: metaArg ? path.resolve(metaArg) : dataDir,
    filesDir: filesArg ? path.resolve(filesArg) : path.join(dataDir, "files"),
  });
}

function reportFatal(text) {
  const safe = hideSecrets(String(text));
  if (process.argv.includes("--debug")) process.stdout.write(PROTOCOL + JSON.stringify({ t: "log", level: "error", text: safe }) + "\n");
  else console.error(safe);
}

process.on("unhandledRejection", (e) => {
  reportFatal(`Unhandled error: ${e && e.stack ? e.stack : e}`);
});

// Pending saved data is written however the bot ends.
process.on("exit", () => {
  for (const s of openStores) s.flushPending();
});
process.on("uncaughtException", (e) => {
  reportFatal(`Bot crashed: ${e && e.stack ? e.stack : e}`);
  process.exit(1);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (watching ? watching(signal) : shutdown(0)));

// ─── An exported bot keeps itself running ───────────────────────────────────
// `node index.js` starts the bot as a second process and watches it: after a
// crash it is started again (a little later each time it crashes right away),
// and at once when it asks to be (the Restart block). A bot that can't start
// (no token) or that was stopped stays stopped. `--no-restart` or
// XC_NO_RESTART=1 runs the bot in this process, as it always did: for those
// who have pm2, systemd, Docker or a panel do the watching.

/** Set while this process only watches the bot: what a stop signal does then. */
let watching = null;

function watchesItself() {
  return (
    !process.env.XC_BOT_CHILD &&
    process.env.XC_NO_RESTART !== "1" &&
    !process.argv.includes("--no-restart") &&
    !process.argv.includes("--debug") &&
    !process.argv.includes("--stop-on-input")
  );
}

/** Seconds to wait before starting a bot again that crashed `quick` times in a row soon after starting. */
function restartWait(quick) {
  return Math.min(60, 5 * 2 ** Math.max(0, quick - 1));
}

function watchBot() {
  const { spawn } = require("child_process");
  let child = null;
  let timer = null;
  let stopping = false;
  let quick = 0;
  const say = (text) => console.error(`\x1b[90m${new Date().toLocaleTimeString()}\x1b[0m \x1b[33mWATCH  \x1b[0m ${text}`);
  const run = () => {
    timer = null;
    const startedAt = Date.now();
    // With a channel to it: the bot ends when this process goes away.
    child = spawn(process.execPath, [...process.execArgv, __filename, ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit", "ipc"], env: { ...process.env, XC_BOT_CHILD: "1" } });
    child.on("error", (e) => {
      say(`The bot couldn't be started: ${e.message}`);
      process.exit(1);
    });
    child.on("exit", (code, signal) => {
      child = null;
      if (stopping || code === 0 || code === EXIT_CANT_START) process.exit(code ?? 0);
      if (code === EXIT_RESTART) return run();
      quick = Date.now() - startedAt < 60_000 ? quick + 1 : 1;
      const wait = restartWait(quick);
      say(`The bot ended unexpectedly (${signal || `code ${code}`}). Starting it again in ${wait} s. (node index.js --no-restart turns this off.)`);
      timer = setTimeout(run, wait * 1000);
    });
  };
  watching = (signal) => {
    stopping = true;
    clearTimeout(timer);
    if (!child) process.exit(0);
    // In a Windows console the bot got Ctrl+C itself; elsewhere it is passed on.
    if (process.platform !== "win32") child.kill(signal);
    // It saves its data and ends; if it doesn't, it is ended.
    setTimeout(() => child && child.kill(), 10_000).unref();
  };
  run();
}

const SECRET_PREFIX = 12;

function hideOneSecret(text, secret) {
  if (!secret || secret.length < 6) return text;
  const prefix = secret.length > SECRET_PREFIX ? secret.slice(0, SECRET_PREFIX) : secret;
  let from = 0;
  while (true) {
    const at = text.indexOf(prefix, from);
    if (at < 0) return text;
    let end = at + prefix.length;
    while (end < text.length && end - at < secret.length && text[end] === secret[end - at]) end++;
    text = text.slice(0, at) + "[hidden secret]" + text.slice(end);
    from = at + "[hidden secret]".length;
  }
}

/**
 * `text` with the bot's secrets taken out: plain, JSON-escaped, URL-encoded,
 * and truncated prefixes (>=12 chars, matching the editor's redaction).
 */
function hideSecrets(text) {
  const names = Object.keys(process.env).filter((n) => /^XC_SECRET_/.test(n) || /(^|_)(TOKEN|SECRET|PASSWORD|API_KEY)$/.test(n));
  const values = names.map((n) => process.env[n]).filter((v) => typeof v === "string" && v.length >= 6);
  const forms = new Set();
  for (const v of values) {
    forms.add(v);
    forms.add(JSON.stringify(v).slice(1, -1));
    try {
      const enc = encodeURIComponent(v);
      if (enc !== v) {
        forms.add(enc);
        forms.add(enc.toLowerCase());
      }
    } catch {}
  }
  const sorted = [...forms].sort((a, b) => b.length - a.length);
  let out = String(text);
  // Pass 1: replace full exact matches first (longest first) so an encoded
  // variant sharing a 12-char prefix cannot partially clip a raw secret.
  for (const secret of sorted) {
    if (secret.length >= 6 && out.includes(secret)) out = out.split(secret).join("[hidden secret]");
  }
  // Pass 2: redact truncated (>=12-char) prefixes.
  for (const secret of sorted) out = hideOneSecret(out, secret);
  return out;
}

/**
 * An exported bot can be watched from the editor: a line "watch 60" on its
 * input (typed into a panel's console, or sent by the editor) makes it say
 * which blocks run for the next 60 seconds; "watch 60 values" also what
 * goes through the wires. The editor asks again while it looks; when it
 * stops, the bot stops saying it by itself.
 */
function listenForWatch() {
  if (process.stdin.isTTY) return;
  let buffer = "";
  try {
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop().slice(-200);
      for (const line of lines) {
        const m = /^watch (\d{1,4})( values)?$/.exec(line.trim());
        if (!m) continue;
        const watch = { until: Date.now() + Math.min(Number(m[1]), 600) * 1000, values: Boolean(m[2]) };
        for (const rt of runtimes) rt.watch = watch;
      }
    });
    process.stdin.on("error", () => {});
    process.stdin.unref?.();
  } catch {
    // No input to listen on (a service without one): it just can't be watched.
  }
}

/** XC Circuit stops a running bot by writing "stop" to it (or by closing its input). */
function listenForStop() {
  process.stdin.setEncoding("utf8");
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    for (const line of lines.map((l) => l.trim())) {
      if (line === "stop") shutdown(0);
      // "answer <id> <value>": XC Circuit's reply to an ask event.
      const m = /^answer (\S+) (.*)$/.exec(line);
      if (m && pendingAnswers.has(m[1])) {
        const resolve = pendingAnswers.get(m[1]);
        pendingAnswers.delete(m[1]);
        resolve(m[2]);
      }
    }
  });
  process.stdin.on("end", () => shutdown(0));
  process.stdin.on("error", () => {});
}

if (typeof __XC_BUNDLE__ !== "undefined") {
  if (watchesItself()) {
    watchBot();
  } else {
    // Started by the process that watches it: gone with it (unref'd so an idle/failed bot can still exit).
    if (process.env.XC_BOT_CHILD && process.send) {
      process.on("disconnect", () => shutdown(0));
      process.channel?.unref?.();
    }
    const args = process.argv.slice(2);
    const arg = (name) => cliArg(args, name);
    const debug = args.includes("--debug");
    const stopOnInput = args.includes("--stop-on-input");
    const depsArg = arg("--deps");
    const dataArg = arg("--data");
    const metaArg = arg("--meta");
    const filesArg = arg("--files");

    loadDotEnv(path.join(__dirname, ".env"));

    let dataDir;
    let metaDir;
    let filesDir;
    if (dataArg) {
      dataDir = path.resolve(dataArg);
      metaDir = metaArg ? path.resolve(metaArg) : dataDir;
      filesDir = filesArg ? path.resolve(filesArg) : path.join(dataDir, "files");
    } else {
      const legacyData =
        !fs.existsSync(path.join(__dirname, "store.json")) &&
        (fs.existsSync(path.join(__dirname, "data", "store.json")) || fs.existsSync(path.join(__dirname, "data", "files")));
      if (legacyData) {
        dataDir = path.join(__dirname, "data");
        metaDir = metaArg ? path.resolve(metaArg) : dataDir;
        filesDir = filesArg ? path.resolve(filesArg) : path.join(dataDir, "files");
      } else {
        dataDir = __dirname;
        metaDir = metaArg ? path.resolve(metaArg) : path.join(__dirname, ".circuit");
        filesDir = filesArg ? path.resolve(filesArg) : __dirname;
      }
    }

    if (stopOnInput) listenForStop();
    start(__XC_BUNDLE__, {
      debug,
      depsRoot: depsArg ? path.resolve(depsArg) : __dirname,
      standalone: !depsArg,
      dataDir,
      metaDir,
      filesDir,
    });
    if (!debug && !stopOnInput) listenForWatch();
  }
} else if (require.main === module) {
  cli();
}

module.exports = {
  restartWait,
  dotEnvValue,
  hideSecrets,
  isPrivateAddress, guardedFetch, pinnedPublicRequest, stripBodyHeaders, start, ungroupBlock, fillTemplate, fillValue, templated, isContextType, templateParts, snapshot, Timers, coerce, listsForCollections, compare, preview, UTIL, Store, DbStore, Database, Databases, backupStore, listStoreBackups, prepareStoreFile, BACKUPS_KEPT };
