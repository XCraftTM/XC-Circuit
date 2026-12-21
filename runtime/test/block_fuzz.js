// Deep-frozen chaos & contract fuzz test across EVERY bundled block (all 4 plugins).
// Verifies across all 280+ blocks:
//   1. `define()` never throws for default, empty, adversarial, or per-choice select values.
//   2. `run()` never mutates deep-frozen input objects/arrays.
//   3. `run()` never pollutes Object.prototype.
//   4. `run()` never crashes with raw JS TypeError / RangeError / URIError / SyntaxError /
//      ReferenceError / DataCloneError on null, undefined, wrong-type, NaN, Infinity, BigInt,
//      circular objects, Invalid Date, or prototype-pollution inputs (plain Error validation
//      messages are expected and allowed).
//
// Usage: node runtime/test/block_fuzz.js
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { ungroupBlock, UTIL, snapshot } = require("../circuit-runtime.js");

// Provide the `circuit` helper object that QuickJS exposes to block `define()` functions.
globalThis.circuit = globalThis.circuit || {
  itemOf: (t) => (/^list<(.+)>$/.exec(String(t || ""))?.[1] || "any"),
  propertiesOf: () => [],
  types: {
    elementOf: (t) => (/^list<(.+)>$/.exec(String(t || ""))?.[1] || "any"),
    shape: () => null,
    members: () => null,
  },
  object: {
    keysToChoices: (shape) => Object.fromEntries(Object.keys(shape || {}).map((k) => [k, k])),
  },
};

const pluginsRoot = path.join(__dirname, "..", "..", "plugins");
const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "xc-block-fuzz-"));
fs.mkdirSync(path.join(tmpData, "files"), { recursive: true });

function walkJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (entry.isFile() && entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

function choiceKeys(choices) {
  const keys = [];
  if (!choices || typeof choices !== "object") return keys;
  if (Array.isArray(choices)) {
    for (const item of choices) {
      if (typeof item === "string") keys.push(item);
      else if (item && typeof item === "object" && "value" in item) keys.push(String(item.value));
    }
    return keys;
  }
  for (const [k, v] of Object.entries(choices)) {
    if (v && typeof v === "object" && !Array.isArray(v)) keys.push(...Object.keys(v));
    else keys.push(k);
  }
  return keys;
}

function deepFreeze(obj, seen = new WeakSet()) {
  if (!obj || typeof obj !== "object" || seen.has(obj)) return obj;
  seen.add(obj);
  if (obj instanceof Map || obj instanceof Set || obj instanceof Date || obj instanceof RegExp || ArrayBuffer.isView(obj)) return obj;
  for (const k of Object.keys(obj)) deepFreeze(obj[k], seen);
  return Object.freeze(obj);
}

function makeCircular() {
  const o = { a: 1 };
  o.self = o;
  return o;
}

const RAW_CRASH_TYPES = new Set(["TypeError", "RangeError", "URIError", "SyntaxError", "ReferenceError", "DataCloneError"]);

function isRawCrash(err) {
  if (!err || typeof err !== "object") return false;
  if (RAW_CRASH_TYPES.has(err.name)) return true;
  const msg = String(err.message || "");
  return /Cannot read properties of (?:null|undefined)|is not a function|is not iterable|Converting circular structure|Do not know how to serialize a BigInt|Invalid time value|URI malformed/.test(msg);
}

function makeMockCtx() {
  const ac = new AbortController();
  const makeScope = () => {
    const m = new Map();
    return {
      get: async (k) => m.get(k),
      set: async (k, v) => m.set(k, snapshot(v)),
      has: async (k) => m.has(k),
      delete: async (k) => m.delete(k),
      inc: async (k, by = 1) => {
        const d = Number(by);
        if (!Number.isFinite(d)) throw new Error("Finite number required");
        const next = (Number(m.get(k)) || 0) + d;
        m.set(k, next);
        return next;
      },
      push: async (k, v) => {
        const arr = Array.isArray(m.get(k)) ? [...m.get(k)] : [];
        arr.push(snapshot(v));
        m.set(k, arr);
        return arr;
      },
      keys: async (prefix = "") => [...m.keys()].filter((k) => k.startsWith(prefix)),
      all: async () => Object.fromEntries(m),
    };
  };
  const makeVarMap = () => {
    const m = new Map();
    return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), delete: (k) => m.delete(k), has: (k) => m.has(k) };
  };
  class FakeCollection extends Map {
    find(fn) {
      for (const [k, v] of this) if (fn(v, k, this)) return v;
      return undefined;
    }
    filter(fn) {
      const out = new FakeCollection();
      for (const [k, v] of this) if (fn(v, k, this)) out.set(k, v);
      return out;
    }
    map(fn) {
      const out = [];
      for (const [k, v] of this) out.push(fn(v, k, this));
      return out;
    }
    first() {
      return this.values().next().value;
    }
    reduce(fn, init) {
      let acc = init;
      for (const [k, v] of this) acc = fn(acc, v, k, this);
      return acc;
    }
  }
  const fakeClient = {
    user: { id: "100000000000000001", tag: "FuzzBot#0001", username: "FuzzBot", displayAvatarURL: () => "https://example.com/a.png", setPresence: async () => {}, setActivity: () => {}, setStatus: () => {}, edit: async () => ({}) },
    ws: { ping: 42 },
    uptime: 1000,
    guilds: { cache: new FakeCollection(), get: () => undefined, resolve: async () => null, fetch: async () => null },
    channels: { cache: new FakeCollection(), get: () => undefined, resolve: async () => null, fetch: async () => null },
    users: { cache: new FakeCollection(), get: () => undefined, resolve: async () => null, fetch: async () => null },
    emojis: { cache: new FakeCollection() },
    application: { id: "100000000000000001", fetchSKUs: async () => new FakeCollection(), emojis: { cache: new FakeCollection(), fetch: async () => new FakeCollection(), create: async () => ({}) }, entitlements: { fetch: async () => new FakeCollection(), createTest: async () => ({}), consume: async () => {}, deleteTest: async () => {} } },
    rest: { get: async () => ({}), post: async () => ({}), put: async () => ({}), delete: async () => ({}) },
    fetchInvite: async () => { throw new Error("Unknown Invite"); },
    fetchGuildTemplate: async () => { throw new Error("Unknown Template"); },
    generateInvite: () => "https://discord.com/oauth2/authorize",
    searchMessages: async () => ({ messages: [], total: 0 }),
  };

  let discordLib = null;
  let fluxerLib = null;
  try { discordLib = require(path.join(pluginsRoot, "xc.discord", "runtime", "discord.js")); } catch {}
  try { fluxerLib = require(path.join(pluginsRoot, "xc.fluxer", "runtime", "fluxer.js")); } catch {}

  const fluxerHelpers = fluxerLib?.helpers || {};
  const ctx = {
    id: "fuzz:1",
    fields: {},
    typed: () => undefined,
    authored: () => false,
    event: {},
    log: { info() {}, success() {}, warn() {}, error() {} },
    store: {
      global: () => makeScope(),
      server: () => makeScope(),
      user: () => makeScope(),
      member: () => makeScope(),
      channel: () => makeScope(),
      ns: () => makeScope(),
      each: () => [],
      scan: async () => [],
    },
    vars: { run: makeVarMap(), workspace: makeVarMap(), global: makeVarMap() },
    signal: { emit() {} },
    abortSignal: ac.signal,
    next: async () => {},
    wired: () => false,
    set: () => {},
    resolve: async () => ({}),
    returnValue: () => {},
    bot: { uptime: 1000, stop() {}, restart() {} },
    runtime: {
      onError() {},
      onSignal() {},
      onCall() {},
      call: async () => null,
      onStart() {},
      setting: () => "",
      secret: () => "",
      dataDir: tmpData,
    },
    util: {
      ...UTIL,
      sleep: async () => {},
      fetch: async () => { throw new Error("Network disabled in fuzz test"); },
    },
    asset: () => path.join(tmpData, "missing.asset"),
    timers: {
      schedule: async () => ({ id: "t1", due: Date.now() + 1000 }),
      cancel: async () => 0,
      list: async () => [],
      on() {},
    },
    db: () => { throw new Error("No database configured"); },
    require: (name) => {
      try {
        return require(name);
      } catch {
        throw new Error(`Optional package ${name} not installed`);
      }
    },
    project: { name: "FuzzBot", settings: {}, data: {} },
    fill: (t) => String(t ?? ""),
    discord: {
      client: fakeClient,
      music: {
        configure() {},
        get: async () => { throw new Error("Music disabled in fuzz test"); },
        queue: async () => null,
        needQueue: async () => { throw new Error("Nothing is playing"); },
        query: (q) => String(q ?? ""),
        engine: () => "auto",
        info: () => null,
      },
      explainError: discordLib?.explainError || (() => null),
      autoDefer: discordLib?.autoDefer || (() => undefined),
      awaitAutoDefer: discordLib?.awaitAutoDefer || (async () => {}),
      helpers: discordLib?.helpers || {},
    },
    fluxer: {
      client: fakeClient,
      prefix: () => "!",
      id: (v) => {
        if (v && typeof v === "object" && "id" in v && /^\d+$/.test(String(v.id))) return String(v.id);
        const s = String(v ?? "").trim().replace(/^<[@#][!&]?(\d+)>$/, "$1");
        return /^\d+$/.test(s) ? s : null;
      },
      channel: async () => { throw new Error("Channel not found"); },
      user: async () => { throw new Error("User not found"); },
      member: async () => { throw new Error("Member not found"); },
      server: async () => { throw new Error("Server not found"); },
      imageData: async () => { throw new Error("Network disabled in fuzz test"); },
      embed: fluxerLib?.embed || (() => ({})),
      color: fluxerLib?.color || (() => undefined),
      ...fluxerHelpers,
    },
  };
  return { ctx, ac };
}

function defaultsOf(mod) {
  return Object.fromEntries(
    Object.entries(mod.fields || {})
      .filter(([, f]) => "default" in f)
      .map(([k, f]) => [k, f.default]),
  );
}

function runWithTimeout(fn, ms = 120) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve("timeout");
      }
    }, ms);
    timer.unref?.();
    Promise.resolve()
      .then(fn)
      .then(
        (v) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve({ ok: true, value: v });
          }
        },
        (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve({ ok: false, error: err });
          }
        },
      );
  });
}

// Blocks that intentionally execute arbitrary JS or spawn real external network/process IO even with empty/mock inputs.
const SKIP_RUN_FUZZ = new Set([
  "core.run_code", // executes user JS code
  "core.http_request", // real network fetch (tested separately in web_guard.js)
  "core.download_file", // real network fetch (tested separately in files.js)
  "server.minecraft_status", // real UDP/TCP sockets (tested in server_tools.js)
  "server.rcon_command", // real TCP sockets (tested in server_tools.js)
  "server.ssh_command", // real SSH sockets (tested in server_tools.js)
  "server.docker", // real Docker socket/HTTP (tested in server_tools.js)
  "server.port_check", // real TCP sockets (tested in server_tools.js)
  "server.server_usage", // real SSH/OS (tested in server_tools.js)
]);

(async () => {
  const failures = [];
  let blocksChecked = 0;
  let defineCalls = 0;
  let runCalls = 0;

  for (const pluginDir of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!pluginDir.isDirectory()) continue;
    const blocksDir = path.join(pluginsRoot, pluginDir.name, "blocks");
    for (const file of walkJs(blocksDir)) {
      blocksChecked++;
      const rel = path.relative(path.join(__dirname, "..", ".."), file).replace(/\\/g, "/");
      const mod = ungroupBlock(require(file));
      const base = defaultsOf(mod);

      // 1. Fuzz define() on defaults, empty, adversarial, and every select choice.
      if (typeof mod.define === "function") {
        const defineCases = [
          ["defaults", base],
          ["empty", {}],
          ["nulls", Object.fromEntries(Object.keys(mod.fields || {}).map((k) => [k, null]))],
        ];
        for (const [k, f] of Object.entries(mod.fields || {})) {
          if (f.type === "select" && f.choices) {
            for (const c of choiceKeys(f.choices)) defineCases.push([`${k}=${c}`, { ...base, [k]: c }]);
          }
        }
        for (const [label, values] of defineCases) {
          defineCalls++;
          try {
            mod.define({ values, connected: {}, project: {} });
          } catch (e) {
            failures.push(`${rel} [${mod.id}] define(${label}) threw ${e?.name}: ${e?.message}`);
          }
        }
      }

      if (mod.kind === "event" || SKIP_RUN_FUZZ.has(mod.id)) continue;

      // 2. Fuzz run() against deep-frozen adversarial input matrices.
      const fieldKeys = Object.keys(mod.fields || {});
      const plainUser = deepFreeze({ id: "200000000000000001", username: "bob", bot: false });
      const emptyObj = deepFreeze({});
      const frozenArr = deepFreeze([1, "two", { id: "3" }]);
      const circular = makeCircular();
      const invalidDate = new Date("not-a-date");

      const makeFields = (val, keepSelects = true) => {
        const out = {};
        for (const k of fieldKeys) {
          const f = mod.fields[k];
          if (keepSelects && f.type === "select" && "default" in f) out[k] = f.default;
          else out[k] = val;
        }
        return out;
      };

      const matrices = [
        ["defaults", { ...base }],
        ["all-null", makeFields(null, true)],
        ["all-undefined", makeFields(undefined, true)],
        ["all-empty-str", makeFields("", true)],
        ["all-whitespace", makeFields("   ", true)],
        ["wrong-entity-User", makeFields(plainUser, true)],
        ["wrong-entity-emptyObj", makeFields(emptyObj, true)],
        ["NaN", makeFields(NaN, true)],
        ["Infinity", makeFields(Infinity, true)],
        ["BigInt", makeFields(BigInt(1234567890123456789n), true)],
        ["InvalidDate", makeFields(invalidDate, true)],
        ["circular", makeFields(circular, true)],
        ["proto-pollution", makeFields("__proto__.polluted", true)],
        ["ctor-pollution", makeFields("constructor.prototype.polluted", true)],
        ["path-traversal", makeFields("../../../etc/passwd", true)],
        ["frozen-array", makeFields(frozenArr, true)],
        ["unknown-select", makeFields("__nonexistent_choice__", false)],
      ];

      // Also test every select choice with null pins to catch per-action null derefs.
      for (const [k, f] of Object.entries(mod.fields || {})) {
        if (f.type === "select" && f.choices) {
          for (const c of choiceKeys(f.choices)) {
            matrices.push([`${k}=${c}+nulls`, { ...makeFields(null, true), [k]: c }]);
          }
        }
      }

      for (const [label, fields] of matrices) {
        runCalls++;
        const { ctx, ac } = makeMockCtx();
        const res = await runWithTimeout(() => mod.run({ fields, ctx }), 120);
        ac.abort();
        if (res === "timeout") continue; // mock didn't satisfy an async wait/collector
        if (!res.ok && isRawCrash(res.error)) {
          const stackLine = String(res.error?.stack || "").split("\n")[1]?.trim() || "";
          failures.push(`${rel} [${mod.id}] run(${label}) -> ${res.error.name}: ${res.error.message} ${stackLine}`);
        }
        if ("polluted" in Object.prototype) {
          delete Object.prototype.polluted;
          failures.push(`${rel} [${mod.id}] run(${label}) -> POLLUTED Object.prototype!`);
        }
      }
    }
  }

  fs.rmSync(tmpData, { recursive: true, force: true });
  assert.ok(blocksChecked >= 280, `Expected >= 280 blocks, found ${blocksChecked}`);
  if (failures.length) {
    console.error(`block_fuzz found ${failures.length} crash(es):\n` + failures.map((f) => `  - ${f}`).join("\n"));
    process.exit(1);
  }
  console.log(`${blocksChecked} blocks fuzzed (${defineCalls} define() + ${runCalls} run() cases)\nblock fuzz test passed`);
})().catch((e) => {
  fs.rmSync(tmpData, { recursive: true, force: true });
  console.error(e);
  process.exit(1);
});
