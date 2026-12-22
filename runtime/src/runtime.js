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
