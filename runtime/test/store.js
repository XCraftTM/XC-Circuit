// Saved data is never lost: a damaged store.json is kept aside, not overwritten.
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { Store } = require("../circuit-runtime.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-store-"));
const file = path.join(dir, "store.json");
const rt = { log: null };

// A damaged file: the store starts empty and the old file stays next to it.
fs.writeFileSync(file, "{ not json");
const store = new Store(dir, rt);
assert.deepStrictEqual(store.data, {});
assert.ok(store.note && store.note.includes("damaged-"), store.note);
const kept = fs.readdirSync(dir).filter((f) => f.startsWith("store.damaged-"));
assert.strictEqual(kept.length, 1, "the damaged file was kept");
assert.strictEqual(fs.readFileSync(path.join(dir, kept[0]), "utf8"), "{ not json");

// Changes are batched, and flush writes them at once.
store.scope("global").set("level", 3);
assert.ok(!fs.existsSync(file), "not written yet: saves are batched");
store.flushPending();
assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, "utf8")), { global: { level: 3 } });

// Member buckets with a ":" in an id don't run into each other; single ids
// keep the keys they always had. (Writes take effect at once; the runtime
// catches rejected promises, so this checks without awaiting.)
store.scope("member", "1:2", "3").set("xp", 1);
store.scope("member", "1", "2:3").set("xp", 2);
assert.strictEqual(store.data["member:1%3A2:3"].xp, 1);
assert.strictEqual(store.data["member:1:2%3A3"].xp, 2);
assert.deepStrictEqual(store.each("member", "1").map((b) => b.id), ["2:3"]);
store.scope("ns", "rate:limits").set("n", 1);
assert.ok("ns:rate:limits" in store.data);

// A file that is valid JSON but not an object is treated the same way.
fs.writeFileSync(file, "[1, 2]");
const again = new Store(dir, rt);
assert.deepStrictEqual(again.data, {});
assert.strictEqual(fs.readdirSync(dir).filter((f) => f.startsWith("store.damaged-")).length >= 1, true);

// Names every object answers to (constructor, toString, __proto__) are
// stored values like any other: not there until set, and kept when set.
(async () => {
  const g = store.scope("ns", "names");
  assert.strictEqual(await g.get("constructor", "fallback"), "fallback");
  assert.strictEqual(await g.has("toString"), false);
  assert.strictEqual(await g.inc("valueOf"), 1);
  assert.deepStrictEqual(await g.push("hasOwnProperty", "a"), ["a"]);
  await g.set("__proto__", { admin: true });
  assert.deepStrictEqual(await g.get("__proto__"), { admin: true });
  assert.strictEqual(await g.get("admin", "none"), "none", "what's in it isn't found under other names");
  assert.deepStrictEqual((await g.keys()).sort(), ["__proto__", "hasOwnProperty", "valueOf"]);
  store.flush();
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepStrictEqual(Object.keys(saved["ns:names"]).sort(), ["__proto__", "hasOwnProperty", "valueOf"], "saved, too");
  assert.strictEqual(({}).admin, undefined);
  await g.delete("__proto__");
  assert.strictEqual(await g.has("__proto__"), false);

  // Sanitization in set() and push(): Discord-like objects, circular refs, BigInt, Invalid Date, Set.
  class FakeDiscordUser {
    constructor() {
      this.id = "999";
      this.username = "ada";
      this._internal = "skip";
      this.client = { token: "secret" };
    }
  }
  const circ = { a: 1 };
  circ.self = circ;
  const s = store.scope("ns", "safe");
  await s.set("user", new FakeDiscordUser());
  await s.set("circ", circ);
  await s.set("big", 12345678901234567890n);
  await s.set("badDate", new Date("invalid"));
  await s.set("tags", new Set(["x", "y"]));
  await s.push("items", { big: 9n, user: new FakeDiscordUser() });
  store.flush();
  const reloaded = JSON.parse(fs.readFileSync(file, "utf8"))["ns:safe"];
  assert.deepStrictEqual(reloaded.user, { id: "999", username: "ada" });
  assert.deepStrictEqual(reloaded.circ, { a: 1, self: null });
  assert.strictEqual(reloaded.big, "12345678901234567890");
  assert.strictEqual(reloaded.badDate, null);
  assert.deepStrictEqual(reloaded.tags, ["x", "y"]);
  assert.deepStrictEqual(reloaded.items, [{ big: "9", user: { id: "999", username: "ada" } }]);

  // inc() rejects non-finite deltas and preserves the existing value.
  await s.set("xp", 10);
  await assert.rejects(() => s.inc("xp", NaN), /valid number/);
  await assert.rejects(() => s.inc("xp", Infinity), /valid number/);
  await assert.rejects(() => s.inc("xp", "abc"), /valid number/);
  assert.strictEqual(await s.get("xp"), 10);

  // Flush retry backoff + circuit breaker: stops retrying after maxFlushRetries, resets on new change.
  const errs = [];
  const brokenDir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-store-fail-"));
  const broken = new Store(brokenDir, { log: { error: (m) => errs.push(m) } });
  // Point store.file at an existing directory so renameSync fails reliably.
  fs.mkdirSync(broken.file, { recursive: true });
  broken.maxFlushRetries = 2;
  broken.flush();
  assert.strictEqual(broken.failures, 1);
  assert.ok(broken.timer !== null, "schedules retry 1");
  broken.flush();
  assert.strictEqual(broken.failures, 2);
  assert.ok(broken.timer !== null, "schedules retry 2");
  broken.flush();
  assert.strictEqual(broken.failures, 3);
  assert.strictEqual(broken.timer, null, "circuit breaker stops automatic retries past maxFlushRetries");
  assert.ok(errs.some((m) => m.includes("pausing automatic retries")), errs.join("\n"));
  // A new change resets failure counter so recovery works once disk is healthy again.
  fs.rmSync(broken.file, { recursive: true, force: true });
  await broken.scope("global").set("ok", true);
  assert.strictEqual(broken.failures, 0);
  broken.flush();
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(broken.file, "utf8")), { global: { ok: true } });

  // Layout 3 separate metaDir: store.json stays in dataDir while backups live in metaDir/backups.
  {
    const { backupStore, listStoreBackups, prepareStoreFile } = require("../circuit-runtime.js");
    const l3Dir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-store-l3-"));
    const l3Meta = path.join(l3Dir, ".circuit");
    const l3File = path.join(l3Dir, "store.json");
    const l3Rt = { debug: false, store: null, emit() {}, log: { info() {}, success() {}, warn() {}, error() {}, debug() {} } };
    fs.writeFileSync(l3File, JSON.stringify({ global: { v: 7 } }));
    await prepareStoreFile(l3Dir, l3Rt, l3Meta);
    const list = listStoreBackups(l3Dir, l3Meta);
    assert.strictEqual(list.length, 1);
    assert.ok(list[0].file.startsWith(path.join(l3Meta, "backups")), `backup in .circuit/backups: ${list[0].file}`);
    assert.ok(!fs.existsSync(path.join(l3Dir, "backups")), "no backups folder in root");
    fs.writeFileSync(l3File, JSON.stringify({ global: { v: 8 } }));
    backupStore(l3Dir, l3Rt, false, l3Meta);
    assert.strictEqual(listStoreBackups(l3Dir, l3Meta).length, 2);
    fs.writeFileSync(l3File, "{ broken");
    await prepareStoreFile(l3Dir, l3Rt, l3Meta);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(l3File, "utf8")), { global: { v: 8 } });
    fs.rmSync(l3Dir, { recursive: true, force: true });
  }

  for (const x of [store, again, broken]) {
    if (x.timer) clearTimeout(x.timer);
    x.flush = () => {};
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(brokenDir, { recursive: true, force: true });
  console.log("store test passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
