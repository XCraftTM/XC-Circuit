// The file blocks in a running bot: write, add to, read (text, JSON, CSV,
// lines, bytes), list, copy, move, delete and download, all inside the
// bot's files folder; paths outside it are refused.
// Usage: node runtime/test/files.js
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { spawn } = require("child_process");

const root = path.join(__dirname, "..", "..");
const blocks = {};
for (const sub of ["files", "events", "debug"]) {
  const folder = path.join(root, "plugins", "xc.core", "blocks", sub);
  for (const f of fs.readdirSync(folder)) blocks[require(path.join(folder, f)).id] = { source: fs.readFileSync(path.join(folder, f), "utf8"), file: path.join(folder, f) };
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-files-"));
const answers = path.join(dir, "answers.json");
fs.writeFileSync(answers, JSON.stringify({ "https://cdn.example/pics/cat%20one.png": { body: "PNGDATA" }, "https://cdn.example/big": { body: "x".repeat(2 * 1024 * 1024) } }));

const n = (block, values = {}) => ({ block: block + "@1", at: [0, 0], values });
const say = (message) => n("core.log", { message, level: "info" });
const steps = [
  ["w1", n("core.write_file", { path: "notes/today.txt", content: "first" })],
  ["w2", n("core.write_file", { path: "notes/today.txt", content: "second", mode: "append" })],
  ["r1", n("core.read_file", { path: "notes/today.txt" })],
  ["l1", say("text ${JSON.stringify(#r1.content)} ${#r1.size}")],
  ["w3", n("core.write_file", { path: "data/user.json", content: { name: "Alex", xp: 5 } })],
  ["r2", n("core.read_file", { path: "data/user.json", as: "json" })],
  ["l2", say("json ${#r2.content.name} ${#r2.content.xp + 1}")],
  ["w4", n("core.write_file", { path: "table.csv", as: "csv", content: [{ name: "Alex", note: 'says "hi", twice' }] })],
  ["w5", n("core.write_file", { path: "table.csv", as: "csv", mode: "append", content: [{ name: "Bea", note: "line\nbreak" }] })],
  ["r3", n("core.read_file", { path: "table.csv", as: "csv" })],
  ["l3", say("csv ${#r3.content.length} ${#r3.content[0].note} | ${JSON.stringify(#r3.content[1].note)}")],
  ["r4", n("core.read_file", { path: "notes/today.txt", as: "lines" })],
  ["l4", say("lines ${#r4.content.join('+')}")],
  ["r5", n("core.read_file", { path: "nope.txt" })],
  ["l5", say("missing ${#r5.exists} ${#r5.content}")],
  ["c1", n("core.file_action", { action: "copy", path: "data/user.json", to: "backup/user.json" })],
  ["c2", n("core.file_action", { action: "move", path: "backup/user.json", to: "backup/old.json" })],
  ["c3", n("core.file_action", { action: "exists", path: "backup/user.json" })],
  ["l6", say("moved away ${!#c3.exists}")],
  ["d1", n("core.download_file", { from: "https://cdn.example/pics/cat%20one.png", path: "pics/" })],
  ["l7", say("downloaded ${#d1.name} ${#d1.size}")],
  ["ls", n("core.list_files", { folder: "", match: "*.json", deep: true })],
  ["l8", say("listed ${#ls.files.map(f => f.path).sort().join(',')}")],
  ["x1", n("core.file_action", { action: "delete", path: "notes" })],
  ["x2", n("core.file_action", { action: "exists", path: "notes/today.txt" })],
  ["l9", say("deleted ${!#x2.exists}")],
  ["bad", n("core.read_file", { path: "../secret.txt" })],
];
const nodes = { start: n("core.on_start") };
const links = [];
let prev = "start";
for (const [id, node] of steps) {
  nodes[id] = node;
  links.push(`${prev}.next > ${id}.in`);
  prev = id;
}
// Paths outside, and too big a download, in flows of their own.
nodes.start2 = n("core.on_start");
nodes.abs = n("core.write_file", { path: path.join(os.tmpdir(), "xc-outside.txt"), content: "no" });
nodes.start3 = n("core.on_start");
nodes.big = n("core.download_file", { from: "https://cdn.example/big", path: "big.bin", maxMb: 1 });
links.push("start2.next > abs.in", "start3.next > big.in");

const bundle = { project: { name: "Files", mode: "test", settings: {}, data: {} }, blocks, libs: [], workspaces: { main: { name: "Main", nodes, links } } };
fs.writeFileSync(path.join(dir, "bundle.json"), JSON.stringify(bundle));
const child = spawn(process.execPath, ["-r", path.join(__dirname, "fixtures", "mock-fetch.js"), path.join(__dirname, "..", "circuit-runtime.js"), "--bundle", path.join(dir, "bundle.json"), "--deps", dir, "--data", path.join(dir, "data"), "--debug", "--stop-on-input"], {
  stdio: ["pipe", "pipe", "pipe"],
  env: { ...process.env, XC_MOCK_FETCH: answers },
});
const seen = [];
let buf = "";
let err = "";
child.stdout.on("data", (d) => {
  buf += d;
  for (const line of buf.split("\n").slice(0, -1)) {
    if (line.startsWith("@@xc ")) {
      const e = JSON.parse(line.slice(5));
      if (e.t === "log") seen.push(`${e.level}: ${e.text}`);
    }
  }
  buf = buf.slice(buf.lastIndexOf("\n") + 1);
});
child.stderr.on("data", (d) => (err += d));
const exited = new Promise((r) => child.on("exit", r));

(async () => {
  const started = Date.now();
  const errors = () => seen.filter((s) => s.startsWith("error:"));
  while (!(seen.some((s) => s.includes("deleted")) && errors().length >= 3) && Date.now() - started < 15000) await new Promise((r) => setTimeout(r, 50));
  child.stdin.write("stop\n");
  await exited;
  const all = `${seen.join("\n")}\n${err}`;
  const want = [
    'text "first\\nsecond\\n" 13',
    "json Alex 6",
    'csv 2 says "hi", twice | "line\\nbreak"',
    "lines first+second",
    "missing false ",
    "moved away true",
    "downloaded cat one.png 7",
    "listed backup/old.json,data/user.json",
    "deleted true",
  ];
  for (const w of want) assert.ok(seen.some((s) => s.endsWith(w)), `logged "${w}":\n${all}`);
  assert.ok(errors().some((e) => e.includes('"../secret.txt" is outside')), all);
  assert.ok(errors().some((e) => e.includes("xc-outside.txt") && e.includes("is a path on the computer")), all);
  assert.ok(errors().some((e) => e.includes("more than 1 MB")), all);
  assert.ok(!fs.existsSync(path.join(os.tmpdir(), "xc-outside.txt")), "nothing was written outside");
  assert.ok(!fs.existsSync(path.join(dir, "data", "files", "big.bin")));
  assert.strictEqual(fs.readFileSync(path.join(dir, "data", "files", "pics", "cat one.png"), "utf8"), "PNGDATA");

  // Hardening regression tests for files/*.js.
  const writeFile = require(blocks["core.write_file"].file);
  const readFile = require(blocks["core.read_file"].file);
  const listFiles = require(blocks["core.list_files"].file);
  const fileAction = require(blocks["core.file_action"].file);
  const downloadFile = require(blocks["core.download_file"].file);
  const fCtx = {
    runtime: { dataDir: path.join(dir, "data") },
    authored: () => true,
    util: {
      fetch: async () => ({ res: { ok: true, status: 200 }, body: Buffer.from("OK") }),
    },
  };

  // Write File: bytes mode rejects null cleanly; BigInt & circular JSON/CSV serialize safely.
  await assert.rejects(() => writeFile.run({ fields: { path: "bad.bin", as: "bytes", content: null }, ctx: fCtx }), /needs bytes/i);
  const circ = { id: 9n };
  circ.self = circ;
  await writeFile.run({ fields: { path: "safe.json", as: "json", content: circ }, ctx: fCtx });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, "data", "files", "safe.json"), "utf8")), { id: "9", self: "[Circular]" });
  await writeFile.run({ fields: { path: "safe.csv", as: "csv", content: [{ id: 9n, obj: circ }] }, ctx: fCtx });
  assert.ok(fs.readFileSync(path.join(dir, "data", "files", "safe.csv"), "utf8").includes("9"));

  // File Action: copy/move to root ("") is refused.
  await assert.rejects(() => fileAction.run({ fields: { action: "move", path: "safe.json", to: "" }, ctx: fCtx }), /destination/i);
  await assert.rejects(() => fileAction.run({ fields: { action: "copy", path: "safe.json", to: "." }, ctx: fCtx }), /destination/i);

  // Download File: %2e%2e filename renamed to "download", malformed percent encoding doesn't throw URIError.
  const dlDot = await downloadFile.run({ fields: { from: "https://cdn.example/%2e%2e", path: "downloads/" }, ctx: fCtx });
  assert.strictEqual(dlDot.name, "download");
  const dlBadPct = await downloadFile.run({ fields: { from: "https://cdn.example/%E0%A4%A.txt", path: "downloads/" }, ctx: fCtx });
  assert.strictEqual(dlBadPct.name, "%E0%A4%A.txt");

  // List Files: repeated `*` in glob pattern collapsed safely.
  const listed = await listFiles.run({ fields: { folder: "", match: "*********.json", deep: false }, ctx: fCtx });
  assert.ok(listed.files.some((f) => f.name === "safe.json"));

  // Symlink / directory junction escape out of data/files is blocked across file blocks.
  const outsideDir = path.join(dir, "outside-secret");
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, "secret.txt"), "top-secret");
  const escapeLink = path.join(dir, "data", "files", "escape");
  let linked = false;
  try {
    fs.symlinkSync(outsideDir, escapeLink, process.platform === "win32" ? "junction" : "dir");
    linked = true;
  } catch {}
  if (linked) {
    await assert.rejects(() => readFile.run({ fields: { path: "escape/secret.txt" }, ctx: fCtx }), /outside the bot's files folder/);
    await assert.rejects(() => writeFile.run({ fields: { path: "escape/pwn.txt", content: "no" }, ctx: fCtx }), /outside the bot's files folder/);
    await assert.rejects(() => fileAction.run({ fields: { action: "exists", path: "escape/secret.txt" }, ctx: fCtx }), /outside the bot's files folder/);
    await assert.rejects(() => listFiles.run({ fields: { folder: "escape" }, ctx: fCtx }), /outside the bot's files folder/);
    await assert.rejects(() => downloadFile.run({ fields: { from: "https://cdn.example/a.txt", path: "escape/" }, ctx: fCtx }), /outside the bot's files folder/);
    assert.ok(!fs.existsSync(path.join(outsideDir, "pwn.txt")), "symlink escape did not write outside");
  }

  // ── Layout 3 root mode (filesDir === dataDir): bot root files + protected system-file guardrails ──
  const { UTIL } = require("../circuit-runtime.js");
  // UTIL.isProtectedBotPath direct coverage.
  for (const p of [".env", ".ENV", ".env.local", "sub/.env", "sub/.env.prod", ".circuit", ".circuit/local.json", ".git/HEAD", "node_modules/a", "index.js", "Index.JS", "package.json", "package-lock.json", ".gitignore"]) {
    assert.strictEqual(UTIL.isProtectedBotPath(p, "read"), true, `read protected: ${p}`);
    assert.strictEqual(UTIL.isProtectedBotPath(p, "write"), true, `write protected: ${p}`);
  }
  assert.strictEqual(UTIL.isProtectedBotPath(".env.example", "read"), false);
  assert.strictEqual(UTIL.isProtectedBotPath(".env.example", "write"), false);
  assert.strictEqual(UTIL.isProtectedBotPath("sub/index.js", "read"), false);
  assert.strictEqual(UTIL.isProtectedBotPath("sub/index.js", "write"), false);
  assert.strictEqual(UTIL.isProtectedBotPath("store.json", "read"), false, "Read File('store.json') is allowed");
  assert.strictEqual(UTIL.isProtectedBotPath("store.json", "write"), true, "Write/delete/move on store.json is blocked");
  assert.strictEqual(UTIL.isProtectedBotPath("bot.db-wal", "write"), true);
  assert.strictEqual(UTIL.isProtectedBotPath("bot.db-shm", "write"), true);

  const botRoot = fs.mkdtempSync(path.join(os.tmpdir(), "xc-files-root-"));
  fs.mkdirSync(path.join(botRoot, ".circuit"), { recursive: true });
  fs.mkdirSync(path.join(botRoot, ".git"), { recursive: true });
  fs.mkdirSync(path.join(botRoot, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(botRoot, ".env"), "DISCORD_TOKEN=super-secret");
  fs.writeFileSync(path.join(botRoot, ".env.local"), "EXTRA=secret");
  fs.writeFileSync(path.join(botRoot, ".env.example"), "DISCORD_TOKEN=your-token-here");
  fs.writeFileSync(path.join(botRoot, ".circuit", "local.json"), '{"host":"secret"}');
  fs.writeFileSync(path.join(botRoot, ".git", "HEAD"), "ref: refs/heads/main");
  fs.writeFileSync(path.join(botRoot, "node_modules", "pkg", "a.js"), "module.exports = 1;");
  fs.writeFileSync(path.join(botRoot, "index.js"), "// bot");
  fs.writeFileSync(path.join(botRoot, "package.json"), '{"name":"bot"}');
  fs.writeFileSync(path.join(botRoot, "package-lock.json"), "{}");
  fs.writeFileSync(path.join(botRoot, ".gitignore"), ".env\n");
  fs.writeFileSync(path.join(botRoot, "store.json"), JSON.stringify({ global: { xp: 42 } }));

  const makeRootCtx = (withUtil) => ({
    runtime: { dataDir: botRoot, filesDir: botRoot, metaDir: path.join(botRoot, ".circuit") },
    authored: () => true,
    util: withUtil
      ? { ...UTIL, fetch: async () => ({ res: { ok: true, status: 200 }, body: Buffer.from("DL") }) }
      : { fetch: async () => ({ res: { ok: true, status: 200 }, body: Buffer.from("DL") }) },
  });

  // Exercise both the shared UTIL.safeFilePath path AND the inline block fallback!
  for (const withUtil of [true, false]) {
    const rCtx = makeRootCtx(withUtil);
    // Reading & writing user files directly in bot root and subfolders works.
    await writeFile.run({ fields: { path: "notes.txt", content: "hello root" }, ctx: rCtx });
    assert.strictEqual((await readFile.run({ fields: { path: "notes.txt" }, ctx: rCtx })).content, "hello root");
    await writeFile.run({ fields: { path: "sub/a.json", content: { ok: true } }, ctx: rCtx });
    assert.deepStrictEqual((await readFile.run({ fields: { path: "sub/a.json", as: "json" }, ctx: rCtx })).content, { ok: true });
    assert.strictEqual((await readFile.run({ fields: { path: ".env.example" }, ctx: rCtx })).content, "DISCORD_TOKEN=your-token-here");

    // User decision A2: Read File("store.json") is ALLOWED, writing/deleting/moving store.json is BLOCKED.
    const readStore = await readFile.run({ fields: { path: "store.json", as: "json" }, ctx: rCtx });
    assert.deepStrictEqual(readStore.content, { global: { xp: 42 } });
    await assert.rejects(() => writeFile.run({ fields: { path: "store.json", content: "{}" }, ctx: rCtx }), /protected bot file/);
    await assert.rejects(() => fileAction.run({ fields: { action: "delete", path: "store.json" }, ctx: rCtx }), /protected bot file/);
    await assert.rejects(() => fileAction.run({ fields: { action: "move", path: "store.json", to: "moved.json" }, ctx: rCtx }), /protected bot file/);
    await assert.rejects(() => fileAction.run({ fields: { action: "copy", path: "notes.txt", to: "store.json" }, ctx: rCtx }), /protected bot file/);
    await assert.rejects(() => downloadFile.run({ fields: { from: "https://cdn.example/x.json", path: "store.json" }, ctx: rCtx }), /protected bot file/);
    await assert.rejects(() => writeFile.run({ fields: { path: "bot.db-wal", content: "x" }, ctx: rCtx }), /protected bot file/);
    await assert.rejects(() => writeFile.run({ fields: { path: "bot.db-shm", content: "x" }, ctx: rCtx }), /protected bot file/);
    // Copying FROM store.json to a normal user file works (read on source, write on dest).
    await fileAction.run({ fields: { action: "copy", path: "store.json", to: "store-copy.json" }, ctx: rCtx });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(botRoot, "store-copy.json"), "utf8")), { global: { xp: 42 } });
    await fileAction.run({ fields: { action: "delete", path: "store-copy.json" }, ctx: rCtx });

    // Every protected system file & folder is blocked for read, write, file_action, and download.
    const blocked = [".env", ".env.local", ".circuit/local.json", "index.js", "package.json", "package-lock.json", ".gitignore", "node_modules/pkg/a.js", ".git/HEAD"];
    for (const target of blocked) {
      await assert.rejects(() => readFile.run({ fields: { path: target }, ctx: rCtx }), /protected bot file/, `read ${target} (util=${withUtil})`);
      await assert.rejects(() => writeFile.run({ fields: { path: target, content: "pwn" }, ctx: rCtx }), /protected bot file/, `write ${target} (util=${withUtil})`);
      await assert.rejects(() => fileAction.run({ fields: { action: "exists", path: target }, ctx: rCtx }), /protected bot file/, `exists ${target} (util=${withUtil})`);
      await assert.rejects(() => fileAction.run({ fields: { action: "delete", path: target }, ctx: rCtx }), /protected bot file/, `delete ${target} (util=${withUtil})`);
      await assert.rejects(() => downloadFile.run({ fields: { from: "https://cdn.example/x", path: target }, ctx: rCtx }), /protected bot file/, `download ${target} (util=${withUtil})`);
    }
    // Original protected files remain intact.
    assert.strictEqual(fs.readFileSync(path.join(botRoot, ".env"), "utf8"), "DISCORD_TOKEN=super-secret");
    assert.strictEqual(fs.readFileSync(path.join(botRoot, "index.js"), "utf8"), "// bot");

    // List Files hides all protected system files & folders in root mode, and refuses listing inside them.
    const rootList = await listFiles.run({ fields: { folder: "", match: "", deep: true }, ctx: rCtx });
    const listedPaths = rootList.files.map((f) => f.path);
    assert.ok(listedPaths.includes("notes.txt"), `expected notes.txt in ${listedPaths}`);
    assert.ok(listedPaths.includes("sub/a.json"), `expected sub/a.json in ${listedPaths}`);
    assert.ok(listedPaths.includes(".env.example"), `expected .env.example in ${listedPaths}`);
    for (const hidden of [".env", ".env.local", ".circuit", ".circuit/local.json", ".git", ".git/HEAD", "node_modules", "node_modules/pkg/a.js", "index.js", "package.json", "package-lock.json", ".gitignore"]) {
      assert.ok(!listedPaths.includes(hidden), `List Files must hide ${hidden} (util=${withUtil})`);
    }
    await assert.rejects(() => listFiles.run({ fields: { folder: ".circuit" }, ctx: rCtx }), /protected bot file/);
    await assert.rejects(() => listFiles.run({ fields: { folder: "node_modules" }, ctx: rCtx }), /protected bot file/);
  }

  // Symlink inside botRoot pointing to .env (or directory junction to .circuit) is blocked!
  {
    const rCtx = makeRootCtx(true);
    const rCtxFallback = makeRootCtx(false);
    const circuitLink = path.join(botRoot, "sneaky-circuit");
    let dirLinked = false;
    try {
      fs.symlinkSync(path.join(botRoot, ".circuit"), circuitLink, process.platform === "win32" ? "junction" : "dir");
      dirLinked = true;
    } catch {}
    if (dirLinked) {
      for (const c of [rCtx, rCtxFallback]) {
        await assert.rejects(() => readFile.run({ fields: { path: "sneaky-circuit/local.json" }, ctx: c }), /protected bot file/);
        await assert.rejects(() => writeFile.run({ fields: { path: "sneaky-circuit/pwn.json", content: "x" }, ctx: c }), /protected bot file/);
        await assert.rejects(() => listFiles.run({ fields: { folder: "sneaky-circuit" }, ctx: c }), /protected bot file/);
      }
      const listedWithLink = await listFiles.run({ fields: { folder: "", match: "", deep: false }, ctx: rCtx });
      assert.ok(!listedWithLink.files.some((f) => f.name === "sneaky-circuit"), "symlink to .circuit is hidden in List Files");
    }
    const envLink = path.join(botRoot, "sneaky-env.txt");
    let fileLinked = false;
    try {
      fs.symlinkSync(path.join(botRoot, ".env"), envLink);
      fileLinked = true;
    } catch {}
    if (fileLinked) {
      for (const c of [rCtx, rCtxFallback]) {
        await assert.rejects(() => readFile.run({ fields: { path: "sneaky-env.txt" }, ctx: c }), /protected bot file/);
        await assert.rejects(() => writeFile.run({ fields: { path: "sneaky-env.txt", content: "pwn" }, ctx: c }), /protected bot file/);
      }
      const listedWithEnvLink = await listFiles.run({ fields: { folder: "", match: "", deep: false }, ctx: rCtx });
      assert.ok(!listedWithEnvLink.files.some((f) => f.name === "sneaky-env.txt"), "symlink to .env is hidden in List Files");
    }
  }

  // Root-mode checks for musicQuery, soundboard, build_canvas, and fluxer.send_message.
  {
    const { musicQuery } = require(path.join(root, "plugins", "xc.discord", "runtime", "discord.js"));
    fs.writeFileSync(path.join(botRoot, "song.mp3"), "MP3");
    assert.strictEqual(musicQuery(botRoot, "song.mp3", true), path.join(botRoot, "song.mp3"));
    assert.throws(() => musicQuery(botRoot, ".env", true), /protected bot file/);
    assert.throws(() => musicQuery(botRoot, "index.js", true), /protected bot file/);
    assert.throws(() => musicQuery(botRoot, ".circuit/local.json", true), /protected bot file/);

    const soundboard = require(path.join(root, "plugins", "xc.discord", "blocks", "voice", "soundboard.js"));
    let createdFile = null;
    const sbSrv = { soundboardSounds: { create: async (o) => ((createdFile = o.file), { soundId: "s1" }) } };
    const rCtx = makeRootCtx(true);
    await soundboard.run({ fields: { action: "create", server: sbSrv, name: "Beep", file: "song.mp3", volume: 100 }, ctx: { ...rCtx, authored: () => false } });
    assert.strictEqual(createdFile, fs.realpathSync(path.join(botRoot, "song.mp3")));
    await assert.rejects(
      () => soundboard.run({ fields: { action: "create", server: sbSrv, name: "Bad", file: ".env", volume: 100 }, ctx: { ...rCtx, authored: () => false } }),
      /protected bot file/,
    );

    const fluxerSend = require(path.join(root, "plugins", "xc.fluxer", "blocks", "messages", "send_message.js"));
    let sentFiles = null;
    const fluxerCtx = {
      ...rCtx,
      fluxer: { channel: async () => ({ send: async (p) => ((sentFiles = p.files), { id: "m1" }) }) },
    };
    await fluxerSend.run({ fields: { mode: "send", channel: "1", text: "", files: ["notes.txt", path.join(botRoot, "sub", "a.json")] }, ctx: fluxerCtx });
    assert.strictEqual(sentFiles.length, 2);
    assert.strictEqual(sentFiles[0].data.toString("utf8"), "hello root");
    await assert.rejects(
      () => fluxerSend.run({ fields: { mode: "send", channel: "1", text: "", files: [".env"] }, ctx: fluxerCtx }),
      /protected bot file/,
    );
    await assert.rejects(
      () => fluxerSend.run({ fields: { mode: "send", channel: "1", text: "", files: [path.join(botRoot, ".circuit", "local.json")] }, ctx: fluxerCtx }),
      /protected bot file/,
    );

    const buildCanvas = require(path.join(root, "plugins", "xc.core", "blocks", "design", "build_canvas.js"));
    const warns = [];
    const loadedBufs = [];
    const mockCtx2d = { save() {}, restore() {}, beginPath() {}, roundRect() {}, ellipse() {}, fill() {}, stroke() {}, clip() {}, fillRect() {}, drawImage() {}, set globalAlpha(_) {} };
    const mockNapi = {
      createCanvas: () => ({ getContext: () => mockCtx2d, encode: async () => Buffer.alloc(0) }),
      loadImage: async (b) => (loadedBufs.push(b), { width: 1, height: 1 }),
    };
    await buildCanvas.draw(
      { width: 100, height: 100, layers: [{ type: "image", name: "Secret", x: 0, y: 0, w: 10, h: 10, src: "${p}" }, { type: "image", name: "Ok", x: 0, y: 0, w: 10, h: 10, src: "notes.txt" }] },
      (v) => (v === "${p}" ? ".env" : v),
      mockNapi,
      (w) => warns.push(w),
      { dataDir: botRoot, filesDir: botRoot, safeFilePath: UTIL.safeFilePath },
    );
    assert.ok(warns.some((w) => w.includes("Secret was left out") && /protected bot file/.test(w)), warns.join("\n"));
    assert.strictEqual(loadedBufs.length, 1);
    assert.strictEqual(loadedBufs[0].toString("utf8"), "hello root");

    // Read File("store.json") flushes pending store changes before reading from disk.
    let flushed = false;
    const flushCtx = {
      ...rCtx,
      store: {
        flush() {
          flushed = true;
          fs.writeFileSync(path.join(botRoot, "store.json"), JSON.stringify({ global: { runs: 99 } }));
        },
      },
    };
    const storeRead = await readFile.run({ fields: { path: "store.json", as: "json", ifMissing: "error" }, ctx: flushCtx });
    assert.strictEqual(flushed, true, "Read File flushed pending store changes");
    assert.strictEqual(storeRead.content.global.runs, 99);
  }

  fs.rmSync(botRoot, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("files test passed");
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
