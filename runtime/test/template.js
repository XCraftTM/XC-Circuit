// Checks how ${…} in texts are filled: each is a JavaScript expression.
// Usage: node runtime/test/template.js
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fillTemplate, fillValue, templated, coerce, compare, preview, UTIL } = require("../circuit-runtime.js");

const run = { event: { user: "from the event", guild: { name: "XC" } }, vars: new Map([["count", 3]]), outputs: new Map([["n1", { result: 42 }]]) };

// The event, run variables, the block's own fields and earlier outputs.
assert.strictEqual(fillTemplate("${user} in ${guild.name}", run, {}), "from the event in XC");
assert.strictEqual(fillTemplate("${count} times", run, {}), "3 times");
assert.strictEqual(fillTemplate("${mode}", run, { mode: "reply" }), "reply");
assert.strictEqual(fillTemplate("answer ${result}", run, {}), "answer 42");
// Fields for any value fill ${…} too; one ${…} alone gives the value itself.
assert.ok(templated({ type: "any" }) && templated({ type: "text" }) && !templated({ type: "number" }) && !templated({ type: "any", template: false }));
const channel = { id: "1503044503819260024", name: "Lounge" };
assert.strictEqual(fillValue("${count}", run, {}), 3, "the number itself, not \"3\"");
assert.strictEqual(fillValue(" ${count} ", run, {}), 3, "spaces around it are fine");
assert.strictEqual(fillValue("${count} times", run, {}), "3 times", "more than one ${…}: text");
assert.strictEqual(fillValue("plain", run, {}), "plain");
assert.deepStrictEqual(fillValue("${ch}", run, { ch: channel }), channel);
assert.strictEqual(fillValue("${ch.id}", run, { ch: channel }), "1503044503819260024");
assert.ok(compare(fillValue("${ch.id}", run, { ch: channel }), "eq", "1503044503819260024"), "Check with ${….id} matches the id");

// A value wired into the text's input wins over the event's.
assert.strictEqual(fillTemplate("Hi ${user}!", run, {}, { user: "wired" }), "Hi wired!");
assert.strictEqual(fillTemplate("${who.name}", run, {}, { who: { name: "Ada" } }), "Ada");

// Any JavaScript: arithmetic, methods, ?? and ?., JavaScript's own names,
// strings with braces, nested template strings.
assert.strictEqual(fillTemplate("${count * 2 + 1}", run, {}), "7");
assert.strictEqual(fillTemplate("${guild.name.toLowerCase()}", run, {}), "xc");
assert.strictEqual(fillTemplate("${run?.missing ?? 'none'}", run, { run: null }), "none");
assert.strictEqual(fillTemplate("${Math.max(count, 10)}", run, {}), "10");
assert.strictEqual(fillTemplate("${'{' + count + '}'}", run, {}), "{3}");
assert.strictEqual(fillTemplate("${`${count} times`}!", run, {}), "3 times!");
assert.strictEqual(fillTemplate("${ {a: count}.a }", run, {}), "3");

// #n1 is block n1's outputs in this run, even when another block has an
// output of the same name; inside strings # is just a #.
assert.strictEqual(fillTemplate("${#n1.result} ${'#n1'}", run, {}), "42 #n1");
const avatar = { id: "7", displayAvatarURL() { return `https://cdn/${this.id}.png`; } };
const withUser = { ...run, outputs: new Map([["3", { member: avatar }]]) };
assert.strictEqual(fillTemplate("${#3.member.displayAvatarURL()}", withUser, {}), "https://cdn/7.png");

// Text without ${ is left alone, old-style braces too; empty values become "".
assert.strictEqual(fillTemplate("{user} \\d{3} $5", run, {}), "{user} \\d{3} $5");
assert.strictEqual(fillTemplate("[${gone}]", run, {}, { gone: null }), "[]");
assert.strictEqual(fillTemplate("an open ${count", run, {}), "an open ${count");

// Mistakes name the expression.
assert.throws(() => fillTemplate("${nobody}", run, {}), /\$\{nobody\}: nobody is not defined/);
assert.throws(() => fillTemplate("${count +}", run, {}), /\$\{count \+\}/);

// One value into a list field is a list of one; lists and collections stay as they are.
const embed = { title: "Hi" };
assert.deepStrictEqual(coerce(embed, "list<discord.embed>"), [embed]);
assert.deepStrictEqual(coerce("a", "list<text>?"), ["a"]);
assert.deepStrictEqual(coerce([embed], "list<discord.embed>"), [embed]);
const roles = new Map([["1", { name: "Mod" }]]);
assert.strictEqual(coerce(roles, "list<discord.role>"), roles);
assert.strictEqual(coerce(undefined, "list<any>"), undefined);

// Compare and Check: numbers typed as text are numbers, Discord objects compare by id.
const user = { id: "42", username: "erik" };
assert.ok(compare("10", "gt", 9), "10 > 9 as numbers, not as texts");
assert.ok(compare(10, "eq", "10.0"));
assert.ok(compare("b", "gt", "a") && !compare("Apple", "eq", "apple"));
assert.ok(compare("Apple", "eq", "apple", { ignoreCase: true }));
assert.ok(compare(user, "eq", "42") && compare(user, "eq", { id: "42" }));
// Discord ids are longer than numbers hold exactly: two close ones stay apart.
assert.ok(compare("1503044503819260024", "eq", "1503044503819260024"));
assert.ok(!compare("1503044503819260024", "eq", "1503044503819260031"), "ids 7 apart are different");
assert.ok(compare({ id: "1503044503819260031" }, "gt", "1503044503819260024") && compare("1503044503819260024", "lt", "1503044503819260031"));
assert.ok(compare("1503044503819260024", "ne", 1503044503819260031n));
assert.ok(compare("10", "eq", 10) && compare(" 7 ", "lt", "10"), "short numbers as before");
assert.ok(compare(5, "between", 1, { c: "5" }) && !compare(6, "between", 1, { c: 5 }));
assert.ok(compare(new Date(2026, 0, 2), "gt", new Date(2026, 0, 1)));
assert.ok(compare("Hello world", "contains", "WORLD", { ignoreCase: true }) && compare("Hello", "not_contains", "x"));
assert.ok(compare(["1", "2"], "contains", 2), "lists: an item equal to it");
assert.ok(compare(new Map([["42", user]]), "contains", user), "collections: by key");
assert.ok(compare({ xp: 1 }, "contains", "xp"), "objects: a key");
assert.ok(compare("hello.png", "ends", ".PNG", { ignoreCase: true }) && compare("!ping", "starts", "!"));
assert.ok(compare("12345", "matches", "^\\d+$") && compare("HeLLo", "matches", "/hello/i") && compare("HeLLo", "matches", "hello", { ignoreCase: true }));
assert.ok(compare("red", "one_of", "red, green") && compare(3, "one_of", [1, "3"]) && !compare("blue", "one_of", "red, green"));
for (const e of [null, undefined, "", "  ", [], {}, new Map()]) assert.ok(compare(e, "empty"), `empty: ${JSON.stringify(e)}`);
assert.ok(compare(0, "not_empty") && compare(false, "not_empty"));
assert.ok(compare(" 2.5 ", "number") && !compare("2a", "number") && !compare(NaN, "number"));
assert.ok(compare("yes", "true") && compare("false", "false") && compare(0, "false"));
assert.ok(compare(null, "eq", "") && !compare(null, "eq", 0));
assert.throws(() => compare(1, "nope", 1), /Unknown check/);

// Values in a few words, for wire tooltips.
class GuildMember {
  constructor() {
    this.id = "123";
    this.displayName = "Alex";
  }
}
assert.strictEqual(preview("hi"), '"hi"');
assert.strictEqual(preview(42), "42");
assert.strictEqual(preview(undefined), "nothing");
assert.strictEqual(preview(new GuildMember()), "GuildMember Alex (123)");
assert.strictEqual(preview([1, "a", null, 4]), 'list of 4: 1, "a", null, …');
assert.strictEqual(preview({ a: 1 }), "{ a: 1 }");
assert.ok(preview("x".repeat(1000)).length < 320, "long texts are cut");

// Lookup order: placed -> event -> vars -> lastOutput -> fields (excluding current field).
assert.strictEqual(fillTemplate("${result}", run, { result: "field-shadow" }), "42", "lastOutput wins over block fields");
const withTextOut = { ...run, outputs: new Map([["n1", { text: "99" }]]) };
assert.strictEqual(fillTemplate("Score: ${text}", withTextOut, { text: "Score: ${text}" }, {}, "text"), "Score: 99", "current field excluded so lastOutput resolves");
assert.throws(() => fillTemplate("Score: ${text}", run, { text: "Score: ${text}" }, {}, "text"), /\$\{text\}: text is not defined/, "never self-shadows");

// stringifyValue: safe for null/undefined, Symbol, Date/Invalid Date, Object.create(null), plain/circular/BigInt objects.
const nullProto = Object.assign(Object.create(null), { k: "v" });
const circ = { name: "loop" };
circ.self = circ;
const shared = { ok: 1 };
assert.strictEqual(fillTemplate("${v}", run, {}, { v: Symbol("tag") }), "Symbol(tag)");
assert.strictEqual(fillTemplate("${v}", run, {}, { v: new Date(0) }), "1970-01-01T00:00:00.000Z");
assert.strictEqual(fillTemplate("[${v}]", run, {}, { v: new Date("not-a-date") }), "[]");
assert.strictEqual(fillTemplate("${v}", run, {}, { v: nullProto }), '{"k":"v"}');
assert.strictEqual(fillTemplate("${v}", run, {}, { v: { a: 1, big: 9007199254740993n } }), '{"a":1,"big":"9007199254740993"}');
assert.strictEqual(fillTemplate("${v}", run, {}, { v: circ }), '{"name":"loop","self":"[Circular]"}');
const circArr = [1];
circArr.push(circArr);
assert.strictEqual(fillTemplate("${v}", run, {}, { v: circArr }), "1,[Circular]");

// coerce(): reject Infinity/-Infinity for number, safely handle Object.create(null) for text, normalize Set for list<*>.
assert.strictEqual(coerce("Infinity", "number"), "Infinity", "Infinity string does not coerce to Infinity");
assert.strictEqual(coerce("-Infinity", "number"), "-Infinity");
assert.strictEqual(coerce("42.5", "number"), 42.5);
assert.strictEqual(coerce(nullProto, "text"), nullProto, "Object.create(null) does not crash text coercion");
assert.deepStrictEqual(coerce(new Set(["a", "b"]), "list<text>"), ["a", "b"]);

// UTIL.safeJson: circular, shared sibling refs, BigInt, Invalid Date, Symbol, Object.create(null).
assert.strictEqual(UTIL.safeJson([shared, shared]), '[{"ok":1},{"ok":1}]', "shared non-circular refs preserved");
assert.strictEqual(UTIL.safeJson(circ), '{"name":"loop","self":"[Circular]"}');
assert.strictEqual(UTIL.safeJson({ n: 12n, d: new Date("bad"), s: Symbol("x") }), '{"n":"12","d":null,"s":"Symbol(x)"}');
assert.strictEqual(UTIL.safeJson(nullProto), '{"k":"v"}');

// UTIL.asList: Array, Map/Collection -> values, Set/iterable -> items, non-string.
assert.deepStrictEqual(UTIL.asList(null), []);
assert.deepStrictEqual(UTIL.asList(undefined), []);
assert.deepStrictEqual(UTIL.asList([1, 2]), [1, 2]);
assert.deepStrictEqual(UTIL.asList(new Map([["a", 1], ["b", 2]])), [1, 2]);
assert.deepStrictEqual(UTIL.asList(new Set(["x", "y"])), ["x", "y"]);
assert.deepStrictEqual(UTIL.asList({ *[Symbol.iterator]() { yield 7; yield 8; } }), [7, 8]);
assert.deepStrictEqual(UTIL.asList("abc"), ["abc"], "strings are not split into characters");
assert.deepStrictEqual(UTIL.asList(42), [42]);

// UTIL.compare: circular objects, BigInt, Invalid Date, NaN, Object.create(null), invalid regex never throw raw TypeError/SyntaxError.
assert.strictEqual(compare(circ, "eq", circ), true);
assert.strictEqual(compare({ a: 1n }, "eq", { a: 1n }), true);
assert.strictEqual(compare(new Date("bad"), "gt", new Date(0)), false);
assert.strictEqual(compare(new Date("bad"), "lt", new Date(0)), false);
assert.strictEqual(compare(new Date("bad"), "eq", new Date("bad")), false);
assert.strictEqual(compare(new Date("bad"), "empty"), true);
assert.strictEqual(compare(NaN, "gt", 0), false);
assert.strictEqual(compare(NaN, "lt", 0), false);
assert.strictEqual(compare(NaN, "eq", "NaN"), false);
assert.strictEqual(compare(nullProto, "contains", "k"), true);
assert.strictEqual(compare("k", "one_of", nullProto), false);
assert.throws(() => compare("abc", "matches", "[unclosed"), (e) => e instanceof Error && !(e instanceof SyntaxError) && /Invalid pattern/.test(e.message));

// UTIL.safeFilePath: lexical traversal, absolute paths, NUL bytes, and symlink escape checks.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xc-safepath-"));
  const filesRoot = path.join(tmp, "files");
  fs.mkdirSync(filesRoot, { recursive: true });
  assert.strictEqual(UTIL.safeFilePath(tmp, "notes/a.txt"), path.join(filesRoot, "notes", "a.txt"));
  assert.throws(() => UTIL.safeFilePath(tmp, "../secret.txt"), /outside the bot's files folder/);
  assert.throws(() => UTIL.safeFilePath(tmp, "/etc/passwd"), /path on the computer/);
  assert.throws(() => UTIL.safeFilePath(tmp, "C:\\Windows\\win.ini"), /path on the computer/);
  assert.throws(() => UTIL.safeFilePath(tmp, "bad\0name.txt"), /isn't a valid file path/);
  const outsideFile = path.join(tmp, "outside.txt");
  fs.writeFileSync(outsideFile, "secret");
  const linkPath = path.join(filesRoot, "escape.txt");
  try {
    fs.symlinkSync(outsideFile, linkPath);
    assert.throws(() => UTIL.safeFilePath(tmp, "escape.txt"), /points outside/);
  } catch (e) {
    // Unprivileged Windows without Developer Mode cannot create file symlinks (EPERM); test directory junction instead.
    if (e.code === "EPERM") {
      const outsideDir = path.join(tmp, "outside-dir");
      fs.mkdirSync(outsideDir, { recursive: true });
      const junction = path.join(filesRoot, "escape-dir");
      fs.symlinkSync(outsideDir, junction, "junction");
      assert.throws(() => UTIL.safeFilePath(tmp, "escape-dir/new.txt"), /points outside/);
    } else {
      throw e;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// UTIL.sleep & UTIL.safeInterval: NaN/Infinity rejection, >2^31-1 ms chunking, AbortSignal cleanup.
(async () => {
  await assert.rejects(() => UTIL.sleep(NaN), /finite number/);
  await assert.rejects(() => UTIL.sleep(Infinity), /finite number/);
  {
    const ac = new AbortController();
    const p = UTIL.sleep(30 * 24 * 60 * 60 * 1000, ac.signal);
    let settled = false;
    p.then(() => { settled = true; }, () => { settled = true; });
    await UTIL.sleep(25);
    assert.strictEqual(settled, false, ">24.8-day sleep must not overflow and fire immediately");
    ac.abort(new Error("stop-wait"));
    await assert.rejects(() => p, /stop-wait/);
  }
  {
    assert.throws(() => UTIL.safeInterval(() => {}, NaN), /positive finite number/);
    assert.throws(() => UTIL.safeInterval(() => {}, 0), /positive finite number/);
    assert.throws(() => UTIL.safeInterval(() => {}, Infinity), /positive finite number/);
    const ac = new AbortController();
    let ticks = 0;
    UTIL.safeInterval(() => { ticks++; }, 20, ac.signal);
    await UTIL.sleep(75);
    ac.abort();
    const afterAbort = ticks;
    assert.ok(afterAbort >= 2, `expected >= 2 ticks, got ${afterAbort}`);
    await UTIL.sleep(60);
    assert.strictEqual(ticks, afterAbort, "safeInterval stopped cleanly on abort");
    // >24.8-day interval does not overflow and flood immediately.
    let overflowTicks = 0;
    const stopLong = UTIL.safeInterval(() => { overflowTicks++; }, 30 * 24 * 60 * 60 * 1000);
    await UTIL.sleep(25);
    stopLong();
    assert.strictEqual(overflowTicks, 0, ">24.8-day safeInterval must not fire immediately");
  }
  console.log("template ok");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
