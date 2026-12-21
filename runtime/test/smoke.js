// Runs the runtime on a small core-only project and checks what it logs.
// Usage: node runtime/test/smoke.js
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const assert = require("assert");
const { ungroupBlock } = require("../circuit-runtime.js");

// ungroupBlock promotes requires.assets as well as intents/dependencies/permissions.
{
  const u = ungroupBlock({ id: "t.a", kind: "action", requires: { assets: ["font.ttf"], intents: ["Guilds"] } });
  assert.deepStrictEqual(u.assets, ["font.ttf"]);
  assert.deepStrictEqual(u.intents, ["Guilds"]);
}

const root = path.join(__dirname, "..", "..");
const core = path.join(root, "plugins", "xc.core", "blocks");
const block = (rel) => ({ source: fs.readFileSync(path.join(core, rel), "utf8"), file: path.join(core, rel) });

const bundle = {
  project: { name: "Smoke", mode: "test", settings: {} },
  blocks: {
    "core.on_start": block("events/on_start.js"),
    "core.on_signal": block("events/on_signal.js"),
    "core.on_error": block("events/on_error.js"),
    "core.emit_signal": block("flow/emit_signal.js"),
    "core.if": block("flow/if.js"),
    "core.check": block("flow/check.js"),
    "core.math": block("math/math.js"),
    "core.compare": block("logic/compare.js"),
    "core.log": block("debug/log.js"),
    "core.throw": block("debug/throw.js"),
    "core.increase_stored": block("data/increase_stored.js"),
    "core.wait": block("flow/wait.js"),
  },
  libs: [],
  workspaces: {
    main: {
      name: "Main",
      nodes: {
        a: { block: "core.on_start@1", at: [0, 0] },
        m: { block: "core.math@1", at: [0, 0], values: { a: 6, op: "multiply", b: 7 } },
        cmp: { block: "core.compare@1", at: [0, 0], values: { op: "eq", b: 42 } },
        if: { block: "core.if@1", at: [0, 0] },
        yes: { block: "core.log@1", at: [0, 0], values: { message: "answer ${result}", level: "success" } },
        no: { block: "core.log@1", at: [0, 0], values: { message: "wrong", level: "error" } },
        emit: { block: "core.emit_signal@1", at: [0, 0], values: { name: "ping", data: "hello" } },
        // Try Zone: fails twice (retry 1), then the Error output logs the message.
        t: { block: "core.throw@1", at: [0, 0], values: { message: "boom" }, zone: "z1" },
        caught: { block: "core.log@1", at: [0, 0], values: { level: "warn" }, pins: ["message"] },
        // Outside any zone: goes to On Error.
        t2: { block: "core.throw@1", at: [0, 0], values: { message: "uncaught one" } },
      },
      links: [
        "a.next > if.in",
        "m.result > cmp.a",
        // A wire into a name that is not a field fills that ${placeholder}.
        "m.result > yes.result",
        "cmp.result > if.condition",
        "if.true > yes.in",
        "if.false > no.in",
        "yes.next > emit.in",
        "emit.next > t.in",
        "z1.error > caught.in",
        "z1.message > caught.message",
        "caught.next > t2.in",
      ],
      zones: { z1: { title: "Risky", rect: [0, 0, 10, 10], retry: 1 } },
    },
    signals: {
      name: "Signals",
      nodes: {
        s: { block: "core.on_signal@1", at: [0, 0], values: { name: "ping" } },
        inc: { block: "core.increase_stored@1", at: [0, 0], values: { scope: "global", key: "pings", by: 2 } },
        log: { block: "core.log@1", at: [0, 0], values: { message: "signal ${data}", level: "info" } },
        e: { block: "core.on_error@1", at: [0, 0] },
        elog: { block: "core.log@1", at: [0, 0], values: { message: "on error: ${message} in ${block}", level: "info" } },
        // On Error failing itself is logged once, not handled again and again.
        eboom: { block: "core.throw@1", at: [0, 0], values: { message: "handler broke" } },
      },
      links: ["s.next > inc.in", "inc.next > log.in", "e.next > elog.in", "elog.next > eboom.in"],
    },
    // Check continues on True or False by itself.
    checks: {
      name: "Checks",
      nodes: {
        go: { block: "core.on_start@1", at: [0, 0] },
        range: { block: "core.check@1", at: [0, 0], values: { a: "12", op: "between", b: "10", c: 20 } },
        exact: { block: "core.check@1", at: [0, 0], values: { a: "Hello", op: "eq", b: "hello" } },
        ok: { block: "core.log@1", at: [0, 0], values: { message: "checks went true then false", level: "info" } },
        bad: { block: "core.log@1", at: [0, 0], values: { message: "check took the wrong way", level: "error" } },
      },
      links: ["go.next > range.in", "range.true > exact.in", "range.false > bad.in", "exact.true > bad.in", "exact.false > ok.in"],
    },
    // A Try Zone that times out stops at its next block, while a path next to
    // it (an old project's split path) keeps running outside the zone.
    timeouts: {
      name: "Timeouts",
      nodes: {
        go: { block: "core.on_start@1", at: [0, 0] },
        slow: { block: "core.wait@1", at: [0, 0], values: { seconds: 0.3 }, zone: "zt" },
        late: { block: "core.log@1", at: [0, 0], values: { message: "zone kept going", level: "error" }, zone: "zt" },
        gave: { block: "core.log@1", at: [0, 0], values: { message: "zone gave up", level: "info" } },
        side: { block: "core.wait@1", at: [0, 0], values: { seconds: 0.1 } },
        sideLog: { block: "core.log@1", at: [0, 0], values: { message: "side path ran", level: "info" } },
      },
      links: ["go.next > slow.in", "go.next > side.in", "slow.next > late.in", "zt.error > gave.in", "side.next > sideLog.in"],
      zones: { zt: { title: "Slow", rect: [0, 0, 10, 10], timeoutMs: 50 } },
    },
  },
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-smoke-"));
const bundlePath = path.join(dir, "bundle.json");
fs.writeFileSync(bundlePath, JSON.stringify(bundle));

const child = spawn(process.execPath, [path.join(root, "runtime", "circuit-runtime.js"), "--bundle", bundlePath, "--deps", dir, "--data", path.join(dir, "data"), "--debug"]);
let out = "";
child.stdout.on("data", (d) => (out += d));
child.stderr.on("data", (d) => (out += d));

setTimeout(() => {
  child.kill();
  const events = out
    .split(/\r?\n/)
    .filter((l) => l.startsWith("@@xc "))
    .map((l) => JSON.parse(l.slice(5)));
  const logs = events.filter((e) => e.t === "log").map((e) => `${e.level}: ${e.text}`);
  console.log(logs.join("\n"));

  const has = (s) => assert.ok(logs.some((l) => l.includes(s)), `expected a log containing "${s}"`);
  has("success: answer 42");
  has("info: signal hello");
  has("info: zone gave up");
  has("info: side path ran");
  has("info: checks went true then false");
  assert.ok(!logs.some((l) => l.includes("wrong way")), "Check takes the right way");
  assert.ok(!logs.some((l) => l.includes("zone kept going")), "a zone that timed out stops");
  has("warn: Main › Try Risky: boom · retry 1/1");
  has("warn: boom");
  has("info: on error: uncaught one in Throw Error");
  has("handler broke (in an On Error path)");
  assert.strictEqual(logs.filter((l) => l.includes("on error:")).length, 1, "On Error ran once");
  assert.ok(!logs.some((l) => l.includes("wrong")), "the false branch must not run");
  assert.ok(events.some((e) => e.t === "node" && e.node === "yes" && e.phase === "exit"), "node events are emitted");
  const math = events.find((e) => e.t === "node" && e.node === "m" && e.phase === "exit");
  assert.ok(math && typeof math.ms === "number", "value blocks report their runs, with the time they took");
  assert.equal(math.outputs.result, "42", "and what they gave, for wire tooltips");
  const zoneError = events.find((e) => e.t === "zone" && e.phase === "error");
  assert.equal(zoneError.outputs.message, JSON.stringify(zoneError.error), "a caught error's message too");
  assert.ok(events.some((e) => e.t === "zone" && e.phase === "error"), "zone error event");

  setTimeout(() => {
    const store = JSON.parse(fs.readFileSync(path.join(dir, "data", "store.json"), "utf8"));
    assert.strictEqual(store.global.pings, 2);
    // Second check: engine hardening end-to-end (allFields, required validation, findById errors/subtype,
    // ctx.fill precedence, describeError on node events, non-Error throw, value cycle, >2^31 timeoutMs,
    // call/signal falsy data, call Try Zone + depth limit + abortSignal, debug secret redaction + BigInt, startHandler isolation).
    runHardeningChecks()
      .then(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        console.log("\nsmoke test passed");
      })
      .catch((err) => {
        console.error(err);
        process.exit(1);
      });
  }, 50);
}, 1500);

async function runHardeningChecks() {
  const hdir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-harden-"));
  const mod = (obj) => ({ file: "h.js", source: `module.exports = ${obj};` });
  const hbundle = {
    project: { name: "Hardening", mode: "test", settings: {} },
    types: {
      "t.member": { check: "v => v?.kind === 'member'", converts: [{ to: "t.user", via: "v => v.user" }] },
      "t.user": { check: "v => v?.kind === 'user'" },
      "t.channel": {
        check: "v => v?.kind === 'channel' || v?.kind === 'thread'",
        fromId: `(id) => {
          if (id === 'noaccess') { const e = new Error('Missing Access'); e.code = 50001; throw e; }
          if (id === 'gone') { const e = new Error('Unknown Channel'); e.code = 10003; throw e; }
          if (id === 'chan') return { kind: 'channel', id };
          if (id === 'thr') return { kind: 'thread', id };
          return null;
        }`,
      },
      "t.thread": { extends: "t.channel", check: "v => v?.kind === 'thread'" },
    },
    libs: [
      {
        file: "lib.js",
        source: `module.exports = { id: "tlib", setup() { return { explainError(err) { return err && err.code === 50001 ? "EXPLAINED_NO_ACCESS" : null; } }; } };`,
      },
    ],
    blocks: {
      "core.on_start": block("events/on_start.js"),
      "core.on_called": block("events/on_called.js"),
      "core.on_signal": block("events/on_signal.js"),
      "core.return": block("flow/return.js"),
      "t.bad_start": mod(`{ id: "t.bad_start", kind: "event", info: { name: "BadStart" }, listen(ctx) { ctx.runtime.onStart(() => { throw new Error("start boom"); }); } }`),
      "t.ev": mod(`{ id: "t.ev", kind: "event", info: { name: "Ev" }, listen(ctx, emit) { ctx.runtime.onStart(() => emit({ user: "EVENT_USER", name: "EVENT_NAME" })); } }`),
      "t.dyn": mod(`{ id: "t.dyn", kind: "action", info: { name: "Dyn" },
        fields: { count: { type: "number", default: 1 } },
        define() { return { add: { msg: { type: "text", default: "def" }, target: { type: "t.user", pin: "only" }, num: { type: "number", default: 7 } } }; },
        run({ fields, ctx }) { ctx.log.info("dyn=" + fields.msg + "|" + fields.target?.name + "|" + fields.num); } }`),
      "t.member": mod(`{ id: "t.member", kind: "value", info: { name: "Mem" }, outputs: { m: { type: "t.member" } }, run() { return { m: { kind: "member", user: { kind: "user", name: "ada" } } }; } }`),
      "t.req": mod(`{ id: "t.req", kind: "action", info: { name: "Req" },
        fields: { mode: { type: "select", default: "a" }, needed: { type: "t.user", pin: "only", required: true, label: "Target", show: { mode: ["a"] } }, hiddenReq: { type: "text", required: true, default: "", show: { mode: ["b"] } } },
        run({ ctx }) { ctx.log.info("req_ran_unexpectedly"); } }`),
      "t.req_ok": mod(`{ id: "t.req_ok", kind: "action", info: { name: "ReqOk" },
        fields: { mode: { type: "select", default: "a" }, hiddenReq: { type: "text", required: true, default: "", show: { mode: ["b"] } } },
        run({ ctx }) { ctx.log.info("req_hidden_ok"); } }`),
      "t.id_check": mod(`{ id: "t.id_check", kind: "action", info: { name: "IdCheck" },
        fields: { ch: { type: "t.channel", label: "Ch" }, th: { type: "t.thread?", label: "Th" } },
        run({ fields, ctx }) { ctx.log.info("id_ok=" + fields.ch?.id + "|" + (fields.th?.id || "")); } }`),
      "t.fill_test": mod(`{ id: "t.fill_test", kind: "action", info: { name: "FillTest" },
        fields: { name: { type: "text", default: "FIELD_NAME" } },
        run({ fields, ctx }) {
          ctx.log.info("fill_placed=" + ctx.fill("\${user}:\${name}", fields));
          ctx.log.info("fill_explicit=" + ctx.fill("\${user}", { user: "EXPLICIT_USER" }));
        } }`),
      "t.val": mod(`{ id: "t.val", kind: "value", info: { name: "Val" }, fields: { v: { type: "any" } }, outputs: { out: { type: "any" } }, run({ fields }) { return { out: fields.v }; } }`),
      "t.throw_str": mod(`{ id: "t.throw_str", kind: "action", info: { name: "ThrowStr" }, run() { throw "raw-string-boom"; } }`),
      "t.cyc": mod(`{ id: "t.cyc", kind: "value", info: { name: "Cyc" }, fields: { x: { type: "any" } }, outputs: { y: { type: "any" } }, run({ fields }) { return { y: fields.x }; } }`),
      "t.read_cyc": mod(`{ id: "t.read_cyc", kind: "action", info: { name: "ReadCyc" }, fields: { x: { type: "any" } }, run({ ctx }) { ctx.log.info("cyc_ran"); } }`),
      "t.calls": mod(`{ id: "t.calls", kind: "action", info: { name: "Calls" },
        async run({ ctx }) {
          const r0 = await ctx.runtime.call("echo", 0);
          const rf = await ctx.runtime.call("echo", false);
          const re = await ctx.runtime.call("echo", "");
          const rn = await ctx.runtime.call("echo", null);
          ctx.log.info("falsy_call=" + JSON.stringify([r0, rf, re, rn]));
          ctx.signal.emit("fsig", 0);
          ctx.signal.emit("fsig", false);
          ctx.log.info("secret_leak_test=" + process.env.XC_SECRET_SMOKE_KEY);
          return { big: 99n };
        } }`),
      "t.call_boom": mod(`{ id: "t.call_boom", kind: "action", info: { name: "CallBoom" }, async run({ ctx }) { await ctx.runtime.call("boom", 1); } }`),
      "t.call_rec": mod(`{ id: "t.call_rec", kind: "action", info: { name: "CallRec" }, async run({ ctx }) { await ctx.runtime.call("rec", 1); } }`),
      "t.call_slow": mod(`{ id: "t.call_slow", kind: "action", info: { name: "CallSlow" }, async run({ ctx }) { await ctx.runtime.call("slow", 1); } }`),
      "t.slow_body": mod(`{ id: "t.slow_body", kind: "action", info: { name: "SlowBody" },
        async run({ ctx }) {
          await ctx.util.sleep(500, ctx.abortSignal);
          ctx.log.info("slow_call_finished_unexpectedly");
        } }`),
      "t.log": mod(`{ id: "t.log", kind: "action", info: { name: "TLog" }, fields: { msg: { type: "text", default: "" } }, run({ fields, ctx }) { ctx.log.info(fields.msg); } }`),
      "t.sig_log": mod(`{ id: "t.sig_log", kind: "action", info: { name: "SigLog" }, fields: { d: { type: "any" } }, run({ fields, ctx }) { ctx.log.info("falsy_sig=" + JSON.stringify(fields.d)); } }`),
      "t.long_ok": mod(`{ id: "t.long_ok", kind: "action", info: { name: "LongOk" }, async run({ ctx }) { await ctx.util.sleep(20); ctx.log.info("long_timeout_ok"); } }`),
    },
    workspaces: {
      main: {
        name: "Main",
        nodes: {
          badStart: { block: "t.bad_start@1", at: [0, 0] },
          ev: { block: "t.ev@1", at: [0, 0] },
          mem: { block: "t.member@1", at: [0, 0] },
          dyn: { block: "t.dyn@1", at: [0, 0], values: { msg: "hi \${user}" } },
          wiredVal: { block: "t.val@1", at: [0, 0], values: { v: "WIRED_USER" } },
          fillTest: { block: "t.fill_test@1", at: [0, 0] },
          reqMiss: { block: "t.req@1", at: [0, 0], zone: "zReq" },
          reqLog: { block: "t.log@1", at: [0, 0], values: { msg: "req_err=\${message}" } },
          reqOk: { block: "t.req_ok@1", at: [0, 0] },
          idNoAccess: { block: "t.id_check@1", at: [0, 0], values: { ch: "noaccess" }, zone: "zNoAccess" },
          idNoAccessLog: { block: "t.log@1", at: [0, 0], values: { msg: "noaccess_err=\${message}" } },
          idGone: { block: "t.id_check@1", at: [0, 0], values: { ch: "gone" }, zone: "zGone" },
          idGoneLog: { block: "t.log@1", at: [0, 0], values: { msg: "gone_err=\${message}" } },
          idWrongSub: { block: "t.id_check@1", at: [0, 0], values: { ch: "chan", th: "chan" }, zone: "zSub" },
          idSubLog: { block: "t.log@1", at: [0, 0], values: { msg: "sub_err=\${message}" } },
          throwStr: { block: "t.throw_str@1", at: [0, 0], zone: "zStr" },
          strLog: { block: "t.log@1", at: [0, 0], values: { msg: "str_err=\${message}" } },
          c1: { block: "t.cyc@1", at: [0, 0] },
          c2: { block: "t.cyc@1", at: [0, 0] },
          readCyc: { block: "t.read_cyc@1", at: [0, 0], zone: "zCyc" },
          cycLog: { block: "t.log@1", at: [0, 0], values: { msg: "cyc_err=\${message}" } },
          calls: { block: "t.calls@1", at: [0, 0] },
          callBoom: { block: "t.call_boom@1", at: [0, 0], zone: "zCallBoom" },
          callBoomLog: { block: "t.log@1", at: [0, 0], values: { msg: "call_boom=\${message}" } },
          callRec: { block: "t.call_rec@1", at: [0, 0], zone: "zCallRec" },
          callRecLog: { block: "t.log@1", at: [0, 0], values: { msg: "call_rec=\${message}" } },
          callSlow: { block: "t.call_slow@1", at: [0, 0], zone: "zCallSlow" },
          callSlowLog: { block: "t.log@1", at: [0, 0], values: { msg: "call_slow=\${message}" } },
          longOk: { block: "t.long_ok@1", at: [0, 0], zone: "zLong" },
          // Listeners for calls & signals
          onEcho: { block: "core.on_called@1", at: [0, 0], values: { name: "echo" } },
          retEcho: { block: "core.return@1", at: [0, 0] },
          onBoom: { block: "core.on_called@1", at: [0, 0], values: { name: "boom" } },
          boomThrow: { block: "t.throw_str@1", at: [0, 0] },
          onRec: { block: "core.on_called@1", at: [0, 0], values: { name: "rec" } },
          recAgain: { block: "t.call_rec@1", at: [0, 0] },
          onSlow: { block: "core.on_called@1", at: [0, 0], values: { name: "slow" } },
          slowBody: { block: "t.slow_body@1", at: [0, 0] },
          onSig: { block: "core.on_signal@1", at: [0, 0], values: { name: "fsig" } },
          sigLog: { block: "t.sig_log@1", at: [0, 0] },
        },
        links: [
          "ev.next > dyn.in",
          "mem.m > dyn.target",
          "dyn.next > fillTest.in",
          "wiredVal.out > fillTest.user",
          "fillTest.next > reqMiss.in",
          "zReq.error > reqLog.in",
          "zReq.message > reqLog.message",
          "reqLog.next > reqOk.in",
          "reqOk.next > idNoAccess.in",
          "zNoAccess.error > idNoAccessLog.in",
          "zNoAccess.message > idNoAccessLog.message",
          "idNoAccessLog.next > idGone.in",
          "zGone.error > idGoneLog.in",
          "zGone.message > idGoneLog.message",
          "idGoneLog.next > idWrongSub.in",
          "zSub.error > idSubLog.in",
          "zSub.message > idSubLog.message",
          "idSubLog.next > throwStr.in",
          "zStr.error > strLog.in",
          "zStr.message > strLog.message",
          "strLog.next > readCyc.in",
          "c1.y > c2.x",
          "c2.y > c1.x",
          "c1.y > readCyc.x",
          "zCyc.error > cycLog.in",
          "zCyc.message > cycLog.message",
          "cycLog.next > calls.in",
          "calls.next > callBoom.in",
          "zCallBoom.error > callBoomLog.in",
          "zCallBoom.message > callBoomLog.message",
          "callBoomLog.next > callRec.in",
          "zCallRec.error > callRecLog.in",
          "zCallRec.message > callRecLog.message",
          "callRecLog.next > callSlow.in",
          "zCallSlow.error > callSlowLog.in",
          "zCallSlow.message > callSlowLog.message",
          "callSlowLog.next > longOk.in",
          "onEcho.next > retEcho.in",
          "onEcho.data > retEcho.value",
          "onBoom.next > boomThrow.in",
          "onRec.next > recAgain.in",
          "onSlow.next > slowBody.in",
          "onSig.next > sigLog.in",
          "onSig.data > sigLog.d",
        ],
        zones: {
          zReq: { title: "Req", rect: [0, 0, 10, 10] },
          zNoAccess: { title: "NoAccess", rect: [0, 0, 10, 10] },
          zGone: { title: "Gone", rect: [0, 0, 10, 10] },
          zSub: { title: "Sub", rect: [0, 0, 10, 10] },
          zStr: { title: "Str", rect: [0, 0, 10, 10] },
          zCyc: { title: "Cyc", rect: [0, 0, 10, 10] },
          zCallBoom: { title: "CallBoom", rect: [0, 0, 10, 10] },
          zCallRec: { title: "CallRec", rect: [0, 0, 10, 10] },
          zCallSlow: { title: "CallSlow", rect: [0, 0, 10, 10], timeoutMs: 40 },
          zLong: { title: "Long", rect: [0, 0, 10, 10], timeoutMs: 30 * 24 * 60 * 60 * 1000 },
        },
      },
    },
  };
  const hfile = path.join(hdir, "bundle.json");
  fs.writeFileSync(hfile, JSON.stringify(hbundle));
  const secretVal = "SUPER_SECRET_SMOKE_VALUE_987654";
  const hchild = spawn(process.execPath, [path.join(root, "runtime", "circuit-runtime.js"), "--bundle", hfile, "--deps", hdir, "--data", path.join(hdir, "data"), "--debug", "--stop-on-input"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, XC_SECRET_SMOKE_KEY: secretVal },
  });
  let hout = "";
  let herr = "";
  hchild.stdout.on("data", (d) => (hout += d));
  hchild.stderr.on("data", (d) => (herr += d));
  const exited = new Promise((r) => hchild.on("exit", r));
  const started = Date.now();
  const eventsOf = () =>
    hout
      .split(/\r?\n/)
      .filter((l) => l.startsWith("@@xc "))
      .map((l) => JSON.parse(l.slice(5)));
  const logsOf = () => eventsOf().filter((e) => e.t === "log").map((e) => e.text);
  while (!logsOf().includes("long_timeout_ok") && Date.now() - started < 15000) {
    await new Promise((r) => setTimeout(r, 40));
  }
  await new Promise((r) => setTimeout(r, 80));
  hchild.stdin.write("stop\n");
  await exited;

  const evs = eventsOf();
  const logs = logsOf();
  const dump = () => `${logs.join("\n")}\nSTDERR:\n${herr}`;
  assert.ok(evs.some((e) => e.t === "ready"), `ready emitted despite bad startHandler:\n${dump()}`);
  assert.ok(logs.includes("dyn=hi EVENT_USER|ada|7"), `allFields template + convert + default:\n${dump()}`);
  assert.ok(logs.includes("fill_placed=WIRED_USER:EVENT_NAME"), `ctx.fill placed beats event, event beats own field:\n${dump()}`);
  assert.ok(logs.includes("fill_explicit=EXPLICIT_USER"), `ctx.fill explicit vars beat event:\n${dump()}`);
  assert.ok(logs.some((l) => l.startsWith("req_err=Target is missing")), `required validation caught missing pin:\n${dump()}`);
  assert.ok(!logs.includes("req_ran_unexpectedly"), "block.run must not run when required field missing");
  assert.ok(logs.includes("req_hidden_ok"), `hidden required field skipped:\n${dump()}`);
  assert.ok(logs.includes("noaccess_err=EXPLAINED_NO_ACCESS"), `findById rethrows 50001 instead of swallowing:\n${dump()}`);
  const noAccessErrEv = evs.find((e) => e.t === "node" && e.node === "idNoAccess" && e.phase === "error");
  assert.strictEqual(noAccessErrEv && noAccessErrEv.error, "EXPLAINED_NO_ACCESS", "node error event uses describeError()");
  assert.ok(logs.some((l) => l.startsWith('gone_err=Ch: no channel with the id "gone"')), `10003 becomes not-found:\n${dump()}`);
  assert.ok(logs.some((l) => l.startsWith('sub_err=Th: "chan" isn\'t a thread')), `subtype check rejects non-thread:\n${dump()}`);
  assert.ok(logs.includes("str_err=raw-string-boom"), `non-Error throw normalized:\n${dump()}`);
  assert.ok(logs.some((l) => l.includes("cyc_err=Value blocks form a loop")), `value cycle detected:\n${dump()}`);
  assert.ok(!logs.includes("cyc_ran"), "cyclic value block prevented execution");
  assert.ok(logs.includes('falsy_call=[0,false,"",null]'), `call preserves falsy data:\n${dump()}`);
  assert.ok(logs.includes("falsy_sig=0") && logs.includes("falsy_sig=false"), `signal preserves falsy data:\n${dump()}`);
  assert.ok(logs.includes("call_boom=raw-string-boom"), `call propagates errors to Try Zone:\n${dump()}`);
  assert.ok(logs.some((l) => l.includes("call_rec=Too many nested calls (64 deep")), `call max depth 64 enforced:\n${dump()}`);
  assert.ok(logs.some((l) => l.includes("call_slow=timed out after 40 ms")), `call Try Zone timeout:\n${dump()}`);
  assert.ok(!logs.includes("slow_call_finished_unexpectedly"), "call propagated abortSignal");
  assert.ok(logs.includes("long_timeout_ok"), `>2^31-1 ms zone.timeoutMs did not overflow:\n${dump()}`);
  assert.ok(!hout.includes(secretVal), "debug emit() redacted secrets");
  assert.ok(logs.includes("secret_leak_test=[hidden secret]"), `secret replaced with [hidden secret]:\n${dump()}`);
  fs.rmSync(hdir, { recursive: true, force: true });
}
