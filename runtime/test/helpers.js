// Runs the helper blocks (cooldowns, leaderboards, timers, loops, calls,
// formatting) through the runtime and checks what they log.
// Usage: node runtime/test/helpers.js
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const assert = require("assert");

const root = path.join(__dirname, "..", "..");
const core = path.join(root, "plugins", "xc.core", "blocks");
const blocks = {};
for (const dir of fs.readdirSync(core)) {
  for (const f of fs.readdirSync(path.join(core, dir))) {
    const file = path.join(core, dir, f);
    const src = fs.readFileSync(file, "utf8");
    blocks[/id:\s*"([^"]+)"/.exec(src)[1]] = { source: src, file };
  }
}

const n = (block, values = {}, extra = {}) => ({ block: block + "@1", at: [0, 0], values, ...extra });
const log = (message) => n("core.log", { message, level: "info" });

// Actions run one after another: start > a > b > … (value blocks are read by the logs).
const chain = ["start", "cd1", "cd2", "sx1", "sx2", "lbLog", "keysLog", "del", "delLog", "iset", "loop", "after", "call", "callLog", "fmt", "obj", "code", "codeLog", "up", "len", "useLog", "rndLog"];
const nodes = {
  start: n("core.on_start"),
  // Cooldown: the first use is ready, the second waits.
  cd1: n("core.cooldown", { name: "t", seconds: 60 }),
  cd2: n("core.cooldown", { name: "t", seconds: 60 }),
  lReady: log("cooldown ready"),
  lWait: log("cooldown waiting ${secondsLeft}"),
  // Stored values, ranked.
  sx1: n("core.set_stored", { scope: "user", target: "u1", key: "xp", value: 50 }),
  sx2: n("core.set_stored", { scope: "user", target: "u2", key: "xp", value: 120 }),
  lb: n("core.leaderboard", { scope: "user", key: "xp", top: 5, who: "u1" }),
  lbLog: log("board ${text} | rank ${rank} of ${total}"),
  keys: n("core.list_stored_keys", { scope: "user", target: "u1" }),
  keysLog: log("keys ${keys}"),
  del: n("core.delete_stored", { scope: "user", target: "u2", key: "xp" }),
  delLog: log("deleted ${existed}"),
  // Loop While: i counts 0, 1, 2 and stops at 3.
  iset: n("core.set_variable", { name: "i", scope: "global", value: 0 }),
  iget: n("core.get_variable", { name: "i", scope: "global", fallback: 0 }),
  cmp: n("core.compare", { op: "lt", b: 3 }),
  loop: n("core.loop_while", { max: 50 }),
  inc: n("core.set_variable", { name: "i", scope: "global" }),
  plus: n("core.math", { op: "add", b: 1 }),
  iget2: n("core.get_variable", { name: "i", scope: "global", fallback: 0 }),
  after: log("loop done ${count}"),
  // Call / When Called / Return.
  call: n("core.call", { name: "double", data: 21 }),
  callLog: log("called ${result}"),
  called: n("core.on_called", { name: "double" }),
  twice: n("core.math", { op: "multiply", b: 2 }),
  ret: n("core.return"),
  // Formatting.
  num: n("core.format_number", { number: 1234.5, style: "plain" }),
  ord: n("core.format_number", { number: 2, style: "ordinal" }),
  dur: n("core.duration", { direction: "parse", input: "1h 30m" }),
  rx: n("core.regex", { text: "order 42 and 7", pattern: "\\d+", mode: "all" }),
  fmt: log("num ${num} ${ord} dur ${ms} ${durText} rx ${rx}"),
  // Objects.
  mk: n("core.make_object", { keys: "a", a: 1 }),
  set: n("core.set_property", { path: "b.c", value: 2 }),
  obj: log("obj ${result.a} ${result.b.c}"),
  // Run Code and Use Method.
  code: n("core.run_code", { inputs: "a, b", outputs: "sum, product", code: "return { sum: inputs.a + inputs.b, product: inputs.a * inputs.b };", a: 2, b: 3 }),
  codeLog: log("code ${sum} ${product}"),
  word: n("core.text", { text: "hello" }),
  up: n("core.use_method", { mode: "call", path: "toUpperCase" }),
  len: n("core.use_method", { mode: "read", path: "length" }),
  useLog: log("use ${upper} ${length}"),
  // One value block read by two inputs gives both the same value.
  rnd: n("core.random_number", { min: 1, max: 1000000000, whole: true }),
  rndLog: log("random ${a} ${b}"),
  // Every: once at start, then each second.
  tick: n("core.every", { mode: "interval", every: 1, unit: "seconds", now: true }),
  tickLog: log("tick ${count}"),
};
const links = [];
for (let i = 0; i < chain.length - 1; i++) {
  const from = chain[i];
  const flow = from === "cd1" ? "ready" : from === "cd2" ? "waiting" : from === "loop" ? "done" : "next";
  links.push(`${from}.${flow} > ${chain[i + 1]}.in`);
}
links.push(
  "cd1.ready > lReady.in",
  "cd2.waiting > lWait.in",
  "lb.text > lbLog.text",
  "lb.rank > lbLog.rank",
  "lb.total > lbLog.total",
  "keys.keys > keysLog.keys",
  "del.existed > delLog.existed",
  // The loop reads i < 3 before each round, and adds 1 in it.
  "iget.value > cmp.a",
  "cmp.result > loop.condition",
  "loop.each > inc.in",
  "iget2.value > plus.a",
  "plus.result > inc.value",
  "loop.count > after.count",
  "called.data > twice.a",
  "called.next > ret.in",
  "twice.result > ret.value",
  "num.text > fmt.num",
  "ord.text > fmt.ord",
  "dur.ms > fmt.ms",
  "dur.text > fmt.durText",
  "rx.result > fmt.rx",
  "mk.object > set.object",
  "set.result > obj.result",
  "tick.next > tickLog.in",
  "code.sum > codeLog.sum",
  "code.product > codeLog.product",
  "word.text > up.object",
  "word.text > len.object",
  "up.result > useLog.upper",
  "len.result > useLog.length",
  "rnd.number > rndLog.a",
  "rnd.number > rndLog.b",
);

const bundle = { project: { name: "Helpers", mode: "test", settings: {}, data: {} }, blocks, libs: [], workspaces: { main: { name: "Main", nodes, links } } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-helpers-"));
fs.writeFileSync(path.join(dir, "bundle.json"), JSON.stringify(bundle));
const child = spawn(process.execPath, [path.join(root, "runtime", "circuit-runtime.js"), "--bundle", path.join(dir, "bundle.json"), "--deps", dir, "--data", dir, "--debug"]);
let out = "";
child.stdout.on("data", (d) => (out += d));
child.stderr.on("data", (d) => (out += d));
setTimeout(() => {
  child.kill();
  const logs = out
    .split(/\r?\n/)
    .filter((l) => l.startsWith("@@xc "))
    .map((l) => JSON.parse(l.slice(5)))
    .filter((e) => e.t === "log")
    .map((e) => `${e.level}: ${e.text}`);
  console.log(logs.join("\n"));
  const has = (s) => assert.ok(logs.some((l) => l.includes(s)), `expected "${s}"`);
  has("cooldown ready");
  has("cooldown waiting 60");
  has("board 1. <@u2> · 120\n2. <@u1> · 50 | rank 2 of 2");
  has("keys xp");
  has("deleted true");
  has("loop done 3");
  has("called 42");
  has("num 1,234.5 2nd dur 5400000 1 h 30 min rx 42,7");
  has("obj 1 2");
  has("code 5 6");
  has("use HELLO 5");
  has("tick 1");
  has("tick 2");
  const random = logs.map((l) => /random (\d+) (\d+)/.exec(l)).find(Boolean);
  assert.ok(random && random[1] === random[2], "both inputs got the same random number");
  assert.ok(!logs.some((l) => l.startsWith("error")), "no errors");

  // Direct regression tests for hardened core blocks.
  (async () => {
    const { Store, ungroupBlock } = require("../circuit-runtime.js");
    const load = (rel) => ungroupBlock(require(path.join(core, rel)));

    // 1. Stored data: member scope requires server + calls 2-arg ctx.store.member(server, target).
    const stDir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-core-reg-"));
    const st = new Store(stDir, { log: null });
    const sCtx = { store: st.api() };
    const setStored = load("data/set_stored.js");
    const getStored = load("data/get_stored.js");
    const incStored = load("data/increase_stored.js");
    const delStored = load("data/delete_stored.js");
    const listKeys = load("data/list_stored_keys.js");
    const lb = load("data/leaderboard.js");

    await setStored.run({ fields: { scope: "member", server: "g1", target: "u1", key: "xp", value: 10 }, ctx: sCtx });
    await setStored.run({ fields: { scope: "member", server: "g2", target: "u1", key: "xp", value: 99 }, ctx: sCtx });
    assert.strictEqual((await getStored.run({ fields: { scope: "member", server: "g1", target: "u1", key: "xp", fallback: 0 }, ctx: sCtx })).value, 10);
    assert.strictEqual((await getStored.run({ fields: { scope: "member", server: "g2", target: "u1", key: "xp", fallback: 0 }, ctx: sCtx })).value, 99);
    // Member object with .guild resolves server automatically.
    assert.strictEqual((await incStored.run({ fields: { scope: "member", target: { id: "u1", guild: { id: "g1" } }, key: "xp", by: 5 }, ctx: sCtx })).value, 15);
    assert.deepStrictEqual((await listKeys.run({ fields: { scope: "member", server: "g1", target: "u1", prefix: "x" }, ctx: sCtx })).keys, ["xp"]);
    // Missing server or non-finite `by` rejects cleanly.
    await assert.rejects(() => setStored.run({ fields: { scope: "member", target: "u1", key: "xp", value: 1 }, ctx: sCtx }), /server/i);
    await assert.rejects(() => incStored.run({ fields: { scope: "global", key: "xp", by: NaN }, ctx: sCtx }), /finite/i);
    await assert.rejects(() => incStored.run({ fields: { scope: "global", key: "xp", by: Infinity }, ctx: sCtx }), /finite/i);
    // Leaderboard: rejects null/""/boolean/Array values, requires server for member scope.
    await setStored.run({ fields: { scope: "member", server: "g1", target: "u2", key: "xp", value: null }, ctx: sCtx });
    await setStored.run({ fields: { scope: "member", server: "g1", target: "u3", key: "xp", value: "" }, ctx: sCtx });
    await setStored.run({ fields: { scope: "member", server: "g1", target: "u4", key: "xp", value: false }, ctx: sCtx });
    await setStored.run({ fields: { scope: "member", server: "g1", target: "u5", key: "xp", value: [] }, ctx: sCtx });
    const lbOut = lb.run({ fields: { scope: "member", server: "g1", key: "xp", top: 10 }, ctx: sCtx });
    assert.strictEqual(lbOut.total, 1, "only numeric member values ranked");
    assert.strictEqual(lbOut.entries[0].id, "u1");
    assert.throws(() => lb.run({ fields: { scope: "member", key: "xp", top: 10 }, ctx: sCtx }), /server/i);
    assert.strictEqual((await delStored.run({ fields: { scope: "member", server: "g1", target: "u1", key: "xp" }, ctx: sCtx })).existed, true);

    // 2. JSON: undefined -> "", BigInt & circular safe, plain error on invalid parse.
    const jsonBlock = load("data/json.js");
    assert.strictEqual(jsonBlock.run({ fields: { direction: "stringify", input: undefined, pretty: false } }).result, "");
    assert.strictEqual(jsonBlock.run({ fields: { direction: "stringify", input: { id: 1234567890123456789n }, pretty: false } }).result, '{"id":"1234567890123456789"}');
    const circ = { a: 1 };
    circ.self = circ;
    assert.strictEqual(jsonBlock.run({ fields: { direction: "stringify", input: circ, pretty: false } }).result, '{"a":1,"self":"[Circular]"}');
    assert.throws(() => jsonBlock.run({ fields: { direction: "parse", input: "{not json" } }), (e) => e instanceof Error && !(e instanceof SyntaxError) && /Invalid JSON/.test(e.message));

    // 3. Cooldown: validates seconds, prevents concurrent persist race.
    const cooldown = load("data/cooldown.js");
    await assert.rejects(() => cooldown.run({ fields: { name: "bad", seconds: -1 }, ctx: { next: async () => {} } }), /0 or more/);
    await assert.rejects(() => cooldown.run({ fields: { name: "bad", seconds: NaN }, ctx: { next: async () => {} } }), /0 or more/);
    const slowStore = new Map();
    const persistCtx = (out) => ({
      store: {
        ns: () => ({
          get: async (k, fb) => {
            await new Promise((r) => setTimeout(r, 20));
            return slowStore.has(k) ? slowStore.get(k) : fb;
          },
          set: async (k, v) => {
            await new Promise((r) => setTimeout(r, 20));
            slowStore.set(k, v);
          },
        }),
      },
      next: async (flow) => out.push(flow),
    });
    const raceFlows = [];
    await Promise.all([
      cooldown.run({ fields: { name: "race-test", who: "u1", seconds: 30, persist: true }, ctx: persistCtx(raceFlows) }),
      cooldown.run({ fields: { name: "race-test", who: "u1", seconds: 30, persist: true }, ctx: persistCtx(raceFlows) }),
    ]);
    assert.deepStrictEqual(raceFlows.sort(), ["ready", "waiting"], "concurrent persist cooldown only fires ready once");

    // 4. Use Method & Run Code.
    const useMethod = load("code/use_method.js");
    const snowflake = "123456789012345678";
    const umOut = await useMethod.run({ fields: { source: "object", object: { echo: (x) => x }, mode: "call", path: "echo", args: snowflake }, ctx: {} });
    assert.strictEqual(umOut.result, snowflake, "18-digit snowflake kept as exact string");
    const fluxOut = await useMethod.run({ fields: { source: "client", mode: "read", path: "tag" }, ctx: { fluxer: { client: { tag: "flux-bot" } } } });
    assert.strictEqual(fluxOut.result, "flux-bot", "supports ctx.fluxer.client");
    await assert.rejects(() => useMethod.run({ fields: { source: "object", object: {}, mode: "read", path: "  " }, ctx: {} }), /path/i);

    const runCode = load("code/run_code.js");
    const dt = new Date(1700000000000);
    const rcDate = await runCode.run({ fields: { inputs: "d", outputs: "result", code: "return inputs.d;", d: dt }, ctx: {} });
    assert.strictEqual(rcDate.result, dt, "returning Date wraps into declared output");
    const rcMap = await runCode.run({ fields: { inputs: "", outputs: "result", code: "return new Map([['k', 1]]);" }, ctx: {} });
    assert.ok(rcMap.result instanceof Map, "returning Map wraps into declared output");

    // 5. Database: reject Array in values, ignore __proto__, reject empty SQL.
    const insertRow = load("database/insert_row.js");
    const updateRows = load("database/update_rows.js");
    const sqlQuery = load("database/sql_query.js");
    let capturedRow = null;
    const dbCtx = {
      db: () => ({
        insert: async (_t, row) => ((capturedRow = row), { id: 1, row }),
        update: async (_t, row) => ((capturedRow = row), 1),
        query: async () => ({ rows: [], affected: 0 }),
      }),
    };
    await assert.rejects(() => insertRow.run({ fields: { table: "t", columns: 0, values: [1, 2] }, ctx: dbCtx }), /not a list/);
    await assert.rejects(() => updateRows.run({ fields: { table: "t", columns: 0, conditions: 0, everyRow: true, values: [1] }, ctx: dbCtx }), /not a list/);
    await insertRow.run({ fields: { table: "t", columns: 0, values: JSON.parse('{"__proto__":{"polluted":true},"name":"ada"}') }, ctx: dbCtx });
    assert.deepStrictEqual(capturedRow, { name: "ada" });
    assert.strictEqual(({}).polluted, undefined);
    await assert.rejects(() => sqlQuery.run({ fields: { sql: "   " }, ctx: dbCtx }), /SQL statement/);
    await assert.rejects(() => sqlQuery.run({ fields: { sql: { strings: ["  ", "  "], values: [1] } }, ctx: dbCtx }), /SQL statement/);

    // 6. Debug & Build Canvas & Every.
    const logBlock = load("debug/log.js");
    const logged = [];
    logBlock.run({ fields: { level: "unknown", message: { a: 1 } }, ctx: { log: { info: (m) => logged.push(m) } } });
    assert.strictEqual(logged[0], '{"a":1}', "Log falls back to info and serializes objects");
    assert.throws(() => load("debug/throw.js").run({ fields: { message: "   " } }), /Something went wrong/);

    const buildCanvas = load("design/build_canvas.js");
    const warns = [];
    let lastAlpha = null;
    const mockCtx2d = {
      save() {}, restore() {}, beginPath() {}, roundRect() {}, ellipse() {}, fill() {}, stroke() {}, clip() {}, fillRect() {}, drawImage() {},
      set globalAlpha(v) { lastAlpha = v; },
    };
    const mockNapi = {
      createCanvas: () => ({ getContext: () => mockCtx2d, encode: async () => Buffer.alloc(0) }),
      loadImage: async () => ({ width: 0, height: 0 }),
    };
    await buildCanvas.draw({ width: 100, height: 100, layers: [{ type: "rect", x: 0, y: 0, w: 10, h: 10, color: "#fff", opacity: "" }, { type: "image", x: 0, y: 0, w: 0, h: 0, src: "data:image/png;base64,AA" }] }, (v) => v, mockNapi, (w) => warns.push(w));
    assert.strictEqual(lastAlpha, 1, "empty opacity falls back to 100%, not 0");
    assert.deepStrictEqual(warns, [], "zero-sized image skipped without div-by-zero error");

    const everyBlock = load("events/every.js");
    assert.throws(() => everyBlock.nextAt(new Date(), "25:99", null), /valid time/);
    assert.throws(() => everyBlock.nextAt(new Date(), "bad", null), /valid time/);

    // 7. Flow: wait, for_each, loop_while, switch, repeat.
    const waitBlock = load("flow/wait.js");
    await assert.rejects(() => waitBlock.run({ fields: { seconds: -1 }, ctx: {} }), /0 or more/);
    await assert.rejects(() => waitBlock.run({ fields: { seconds: NaN }, ctx: {} }), /0 or more/);
    const ac = new AbortController();
    const waitP = waitBlock.run({ fields: { seconds: 60 }, ctx: { abortSignal: ac.signal } });
    setTimeout(() => ac.abort(), 15);
    const t0 = Date.now();
    await waitP;
    assert.ok(Date.now() - t0 < 500, "Wait aborts promptly on abortSignal");

    const forEach = load("flow/for_each.js");
    const seenFE = [];
    await forEach.run({ fields: { list: new Map([["k1", "a"], ["k2", "b"]]) }, ctx: { next: async (fl, o) => fl === "each" && seenFE.push([o.index, o.item]) } });
    assert.deepStrictEqual(seenFE, [[0, "a"], [1, "b"]], "For Each iterates Map values with numeric index");

    const loopWhile = load("flow/loop_while.js");
    const lwAc = new AbortController();
    let lwCount = 0;
    await loopWhile.run({
      fields: { condition: true, max: Infinity },
      ctx: {
        abortSignal: lwAc.signal,
        next: async (fl) => { if (fl === "each" && ++lwCount >= 3) lwAc.abort(); },
        resolve: async () => ({ condition: true, max: Infinity }),
      },
    });
    assert.strictEqual(lwCount, 3, "Loop While stops on abortSignal");

    const swBlock = load("flow/switch.js");
    assert.strictEqual(swBlock.fields.cases.template, false, "Switch cases has template: false");
    assert.deepStrictEqual(swBlock.define({ values: { cases: "a\nother\na" } }).flows, ["a", "other"], "Switch deduplicates other");

    const repeatBlock = load("flow/repeat.js");
    let repDone = null;
    await repeatBlock.run({ fields: { times: 0 }, ctx: { next: async (fl, o) => { if (fl === "done") repDone = o; } } });
    assert.deepStrictEqual(repDone, { count: 0 }, "Repeat passes { count: 0 } on done when times === 0");

    // 8. Lists, Math, Timers, Variables.
    const setProp = load("lists/set_property.js");
    const getProp = load("lists/get_property.js");
    const frozen = Object.freeze({ nested: Object.freeze({ a: 1 }), fn: () => 42 });
    const sp = setProp.run({ fields: { object: frozen, path: "nested.b", value: 2 } }).result;
    assert.strictEqual(sp.nested.a, 1);
    assert.strictEqual(sp.nested.b, 2);
    assert.strictEqual(typeof sp.fn, "function");
    assert.strictEqual(frozen.nested.b, undefined, "original deep-frozen object unmutated");
    assert.throws(() => setProp.run({ fields: { object: {}, path: "__proto__.polluted", value: true } }), /property name/);
    assert.throws(() => setProp.run({ fields: { object: {}, path: "constructor.prototype.polluted", value: true } }), /property name/);
    assert.throws(() => setProp.run({ fields: { object: {}, path: "  ", value: 1 } }), /property name/);
    assert.strictEqual(({}).polluted, undefined);
    assert.strictEqual(getProp.run({ fields: { object: {}, path: "constructor.name" } }).value, undefined);

    const makeList = load("lists/make_list.js");
    assert.deepStrictEqual(makeList.run({ fields: { items: "single", lines: "two" } }).list, ["single", "two"]);

    const makeObj = load("lists/make_object.js");
    assert.deepStrictEqual(makeObj.run({ fields: { keys: "__proto__\nconstructor\nkeys\nok", ok: 7 } }).object, { ok: 7 });

    const toList = load("lists/to_list.js");
    const origArr = [1, 2];
    const copiedArr = toList.run({ fields: { value: origArr } }).list;
    assert.notStrictEqual(copiedArr, origArr, "Collection to List copies arrays");
    assert.deepStrictEqual(toList.run({ fields: { value: dt } }).list, [dt], "Date is treated as a scalar");

    const listTools = load("lists/list_tools.js");
    assert.deepStrictEqual(listTools.run({ fields: { list: new Map([["a", 1], ["b", 2]]), tool: "length" }, ctx: {} }).result, 2);
    assert.throws(() => listTools.run({ fields: { list: [10, 20], tool: "at", other: "abc" }, ctx: {} }), /whole number/);
    assert.strictEqual(listTools.run({ fields: { list: [0, false], tool: "contains", other: "" }, ctx: {} }).result, false, "0 and false do not equal empty string");
    assert.strictEqual(listTools.run({ fields: { list: ["a", "b"], tool: "join", other: undefined }, ctx: {} }).result, "a, b");
    assert.throws(() => listTools.run({ fields: { list: [1], tool: "bogus" }, ctx: {} }), /Unknown list tool/);

    const mathBlock = load("math/math.js");
    assert.throws(() => mathBlock.run({ fields: { a: null, op: "add", b: 1 } }), /finite number/);
    assert.throws(() => mathBlock.run({ fields: { a: "", op: "add", b: 1 } }), /finite number/);
    assert.strictEqual(mathBlock.run({ fields: { a: 1e308, op: "add", b: 1 } }).result, 1e308, "switch avoids eager overflow");

    const randBlock = load("math/random_number.js");
    assert.throws(() => randBlock.run({ fields: { min: 1.2, max: 1.8, whole: true } }), /no whole number/);
    assert.throws(() => randBlock.run({ fields: { min: NaN, max: 5, whole: true } }), /finite number/);

    const fmtNum = load("math/format_number.js");
    assert.throws(() => fmtNum.run({ fields: { number: 10, style: "plain", locale: "not_a_valid_locale!!!" } }), (e) => e instanceof Error && !(e instanceof RangeError));
    assert.throws(() => fmtNum.run({ fields: { number: NaN, style: "plain" } }), /finite number/);

    const sched = load("timers/schedule.js");
    let scheduledDue = null;
    await sched.run({ fields: { name: "r", when: "at", at: 1798131600 }, ctx: { timers: { schedule: async (o) => ((scheduledDue = o.due), { id: "1", due: o.due, replaced: false }) } } });
    assert.strictEqual(scheduledDue, 1798131600000, "10-digit Unix seconds converted to ms");
    await assert.rejects(() => sched.run({ fields: { name: "r", when: "at", at: 9e15 }, ctx: { timers: { schedule: async () => ({}) } } }), /valid time/);

    const cancelSched = load("timers/cancel_scheduled.js");
    let cancelled = null;
    await cancelSched.run({ fields: { by: "key", key: "  k1  " }, ctx: { timers: { cancel: async (w) => ((cancelled = w), 1) } } });
    assert.deepStrictEqual(cancelled, { key: "k1" });

    const setVar = load("variables/set_variable.js");
    const getVar = load("variables/get_variable.js");
    const varMap = new Map();
    const vCtx = { vars: { run: { get: (k, fb) => (varMap.has(k) ? varMap.get(k) : fb), set: (k, v) => varMap.set(k, v) } } };
    setVar.run({ fields: { name: "  score  ", scope: "run", value: 9 }, ctx: vCtx });
    assert.strictEqual(getVar.run({ fields: { name: "score", scope: "run", fallback: 0 }, ctx: vCtx }).value, 9);
    assert.throws(() => getVar.run({ fields: { name: "score", scope: "bad" }, ctx: vCtx }), /Unknown variable scope/);

    // 9. Web: web_response clamping/CRLF & http_request CRLF/Content-Type/error body.
    const webRes = load("web/web_response.js");
    let respArgs = null;
    webRes.run({ fields: { status: 999, body: { n: 1n }, contentType: "text/plain\r\nX-Inject: evil" }, ctx: { event: { __respond: (...a) => (respArgs = a) } } });
    assert.strictEqual(respArgs[0], 599);
    assert.ok(!/[\r\n]/.test(respArgs[2]), "CRLF stripped from contentType");

    const httpReq = load("web/http_request.js");
    let capturedInit = null;
    await assert.rejects(
      () =>
        httpReq.run({
          fields: { url: "https://example.test/api", method: "POST", body: { n: 1n }, headers: "content-type: text/plain\r\nX-Test: a\rb", timeoutSeconds: -5, maxMb: 9999 },
          ctx: {
            authored: () => true,
            util: {
              fetch: async (_u, init) => {
                capturedInit = init;
                return { res: { ok: false, status: 400 }, body: Buffer.from("missing field foo") };
              },
            },
          },
        }),
      /answered 400: missing field foo/,
    );
    assert.strictEqual(capturedInit.headers["Content-Type"], undefined, "case-insensitive Content-Type not duplicated");
    assert.strictEqual(capturedInit.body, '{"n":"1"}', "BigInt safely serialized in HTTP body");
    assert.ok(!/[\r\n]/.test(capturedInit.headers["X-Test"]), "CR stripped from header value");

    // 10. On Web Request: malformed URL -> 400, secret timingSafeEqual -> 401/200, >1MB -> 413, emit error -> 500.
    const net = require("net");
    const http = require("http");
    const probe = net.createServer();
    const webPort = await new Promise((r) => probe.listen(0, "127.0.0.1", () => r(probe.address().port)));
    await new Promise((r) => probe.close(r));
    const onWebReq = load("web/on_web_request.js");
    onWebReq.listen(
      { fields: { port: webPort, path: "/ok", method: "POST", secret: "s3cr3t" }, log: { info() {}, error() {} } },
      async (ev) => {
        ev.__respond(200, { big: 42n });
      },
    );
    onWebReq.listen(
      { fields: { port: webPort, path: "/boom", method: "GET", secret: "" }, log: { info() {}, error() {} } },
      async () => {
        throw new Error("handler crashed");
      },
    );
    await new Promise((r) => setTimeout(r, 80));
    const reqHttp = (opts, body) =>
      new Promise((resolve, reject) => {
        const r = http.request({ host: "127.0.0.1", port: webPort, ...opts }, (res) => {
          const cs = [];
          res.on("data", (c) => cs.push(c));
          res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(cs).toString("utf8") }));
        });
        r.on("error", reject);
        if (body) r.write(body);
        r.end();
      });
    // Secret check: wrong length & wrong value -> 401, right value -> 200 with BigInt JSON.
    assert.strictEqual((await reqHttp({ method: "POST", path: "/ok?key=x" }, "{}")).status, 401);
    const okRes = await reqHttp({ method: "POST", path: "/ok", headers: { "x-api-key": "s3cr3t" } }, '{"hi":"ü"}');
    assert.strictEqual(okRes.status, 200);
    assert.strictEqual(okRes.body, '{"big":"42"}');
    // Uncaught handler rejection -> 500.
    assert.strictEqual((await reqHttp({ method: "GET", path: "/boom" })).status, 500);
    // Body > 1 MB -> 413 (or connection reset after 413).
    const bigRes = await reqHttp({ method: "POST", path: "/ok", headers: { "x-api-key": "s3cr3t" } }, "a".repeat(1_100_000)).catch(() => ({ status: 413 }));
    assert.strictEqual(bigRes.status, 413);
    // Malformed URL -> 400 (server stays alive!).
    const rawResp = await new Promise((resolve, reject) => {
      const sock = net.connect(webPort, "127.0.0.1", () => sock.write("GET http://[invalid HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"));
      let buf = "";
      sock.on("data", (d) => (buf += d.toString("utf8")));
      sock.on("end", () => resolve(buf));
      sock.on("error", reject);
    });
    assert.ok(rawResp.startsWith("HTTP/1.1 400"), `expected 400 on malformed URL, got: ${rawResp.slice(0, 40)}`);

    st.flush = () => {};
    fs.rmSync(stDir, { recursive: true, force: true });
    console.log("\nhelpers test passed");
    process.exit(0);
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}, 2600);
