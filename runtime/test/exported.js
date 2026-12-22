// An exported bot (index.js: the bundle, then the runtime) watches itself:
// started again after a crash and when it asks to be, not when it can't start
// or was stopped. And one block whose setup fails doesn't keep it from starting.
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { spawn } = require("child_process");
const { restartWait, dotEnvValue } = require("../circuit-runtime.js");

// The wait grows while the bot keeps crashing right after it started.
assert.deepStrictEqual([1, 2, 3, 4, 5, 9].map(restartWait), [5, 10, 20, 40, 60, 60]);

// .env values: plain ones as they are, quoted ones without their quotes.
assert.strictEqual(dotEnvValue("abc # mine"), "abc");
assert.strictEqual(dotEnvValue('"#secret \\"1\\" \\\\ x" # note'), '#secret "1" \\ x');
assert.strictEqual(dotEnvValue("'single # kept'"), "single # kept");
assert.strictEqual(dotEnvValue('"C:\\path"'), "C:\\path");

const runtime = fs.readFileSync(path.join(__dirname, "..", "circuit-runtime.js"), "utf8");

/** An exported bot whose one event block does `listen` (JavaScript text) when the bot starts. */
function exported(listen, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-exported-"));
  const event = `module.exports = { id: "t.go", kind: "event", name: "Go", outputs: {}, listen(ctx, emit) { const fs = require("fs"); const path = require("path"); const file = path.join(ctx.runtime.dataDir, "starts.txt"); const starts = (fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) : 0) + 1; fs.writeFileSync(file, String(starts)); ${listen} } };`;
  const broken = `module.exports = { id: "t.broken", kind: "action", name: "Broken", setup() { throw new Error("no good"); }, run() {} };`;
  const bundle = {
    project: { name: "T", mode: "none", settings: {} },
    blocks: { "t.go": { source: event, file: "t/go.js" }, "t.broken": { source: broken, file: "t/broken.js" } },
    libs: [],
    workspaces: { main: { name: "Main", nodes: { a: { block: "t.go@1", at: [0, 0] }, b: { block: "t.broken@1", at: [0, 0] } }, links: [] } },
    ...extra,
  };
  fs.writeFileSync(path.join(dir, "index.js"), `const __XC_BUNDLE__ = ${JSON.stringify(bundle)};\n\n${runtime}`);
  return dir;
}

function run(dir, args = [], env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["index.js", ...args], { cwd: dir, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => child.kill(), 60_000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      const file = path.join(dir, "starts.txt");
      resolve({ code, out, starts: fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) : 0 });
    });
  });
}

(async () => {
  // Asks to be started again once, then stops: two starts, and the failed setup is only reported.
  let dir = exported(`if (starts === 1) ctx.bot.restart(); else ctx.bot.stop();`);
  let r = await run(dir);
  assert.strictEqual(r.starts, 2, r.out);
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(r.out.includes("Broken") && r.out.includes("its setup failed: no good"), r.out);
  fs.rmSync(dir, { recursive: true, force: true });

  // Crashes the first time: started again after the wait, then stops.
  dir = exported(`if (starts === 1) setTimeout(() => { throw new Error("boom"); }, 10); else ctx.bot.stop();`);
  const t0 = Date.now();
  r = await run(dir);
  assert.strictEqual(r.starts, 2, r.out);
  assert.ok(r.out.includes("Bot crashed") && r.out.includes("Starting it again in 5 s"), r.out);
  assert.ok(Date.now() - t0 >= 4500, "it waited before starting again");
  fs.rmSync(dir, { recursive: true, force: true });

  // --no-restart (and XC_NO_RESTART=1): one process, as before; a crash ends it.
  for (const [args, env] of [[["--no-restart"], {}], [[], { XC_NO_RESTART: "1" }]]) {
    dir = exported(`setTimeout(() => { throw new Error("boom"); }, 10);`);
    r = await run(dir, args, env);
    assert.strictEqual(r.starts, 1, r.out);
    assert.strictEqual(r.code, 1, r.out);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // A bot that can't start (its library fails to log in) isn't started again and again.
  const lib = `module.exports = { id: "lib", setup() { return {}; }, async start() { throw new Error("Login failed: no token"); } };`;
  dir = exported(`ctx.log.info("listening");`, { libs: [{ source: lib, file: "t/lib.js" }] });
  r = await run(dir);
  assert.strictEqual(r.starts, 1, r.out);
  fs.rmSync(dir, { recursive: true, force: true });

  // Watched from the editor: silent until asked, then which blocks ran,
  // the values only when asked for, the bot's secrets hidden, and silent
  // again by itself. The process that watches the bot stays in place.
  dir = exported(`setInterval(() => emit({ said: "the key is " + process.env.XC_SECRET_KEY }), 100);`);
  const watched = spawn(process.execPath, ["index.js"], { cwd: dir, env: { ...process.env, XC_SECRET_KEY: "sup3r-s3cret-value" }, stdio: ["pipe", "pipe", "pipe"] });
  let printed = "";
  watched.stdout.on("data", (d) => (printed += d));
  watched.stderr.on("data", (d) => (printed += d));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const events = () => printed.split(/\r?\n/).filter((l) => l.startsWith("@@xc ")).map((l) => JSON.parse(l.slice(5)));
  for (let i = 0; i < 100 && !printed.includes("its setup failed"); i++) await sleep(100);
  await sleep(500);
  assert.strictEqual(events().length, 0, `nothing while nobody watches: ${printed}`);
  watched.stdin.write("watch 1\n");
  for (let i = 0; i < 50 && events().length === 0; i++) await sleep(100);
  assert.ok(events().some((e) => e.t === "node" && e.ws === "main" && e.node === "a"), printed);
  assert.ok(events().every((e) => e.outputs === undefined), "no values unless asked for");
  await sleep(1500);
  let before = events().length;
  await sleep(500);
  assert.strictEqual(events().length, before, "silent again by itself");
  watched.stdin.write("something else\nwatch 30 values\n");
  for (let i = 0; i < 50 && !events().some((e) => e.outputs); i++) await sleep(100);
  const withValues = events().find((e) => e.outputs);
  assert.ok(withValues && withValues.outputs.said.includes("[hidden secret]"), JSON.stringify(withValues));
  assert.ok(!printed.split(/\r?\n/).filter((l) => l.startsWith("@@xc ")).join("\n").includes("sup3r-s3cret-value"), "the secret never leaves in what is watched");
  watched.kill();
  await new Promise((r) => watched.on("exit", r));
  fs.rmSync(dir, { recursive: true, force: true });
  const { hideSecrets } = require("../circuit-runtime.js");
  assert.strictEqual(typeof hideSecrets("{}"), "string");

  // Layout 3 flat standalone bot: store.json in root, backups in .circuit/backups,
  // extracted assets in .circuit/assets, filesDir === dataDir === bot root.
  {
    const assetData = Buffer.from("FONTBYTES").toString("base64");
    const event = `module.exports = { id: "t.go", kind: "event", name: "Go", outputs: {}, async listen(ctx) {
      const fs = require("fs");
      fs.writeFileSync(require("path").join(ctx.runtime.dataDir, "paths.json"), JSON.stringify({ dataDir: ctx.runtime.dataDir, metaDir: ctx.runtime.metaDir, filesDir: ctx.runtime.filesDir, asset: ctx.asset("f.ttf") }));
      await ctx.store.global().set("runs", (await ctx.store.global().get("runs", 0)) + 1);
      ctx.bot.stop();
    } };`;
    const bundle = {
      project: { name: "Flat", mode: "none", settings: {} },
      blocks: { "t.go": { source: event, file: "t/go.js", assets: { "f.ttf": assetData } } },
      libs: [],
      workspaces: { main: { name: "Main", nodes: { a: { block: "t.go@1", at: [0, 0] } }, links: [] } },
    };
    const flatDir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-layout3-"));
    fs.writeFileSync(path.join(flatDir, "index.js"), `const __XC_BUNDLE__ = ${JSON.stringify(bundle)};\n\n${runtime}`);
    let r1 = await run(flatDir, ["--no-restart"]);
    assert.strictEqual(r1.code, 0, r1.out);
    const p = JSON.parse(fs.readFileSync(path.join(flatDir, "paths.json"), "utf8"));
    assert.strictEqual(p.dataDir, flatDir);
    assert.strictEqual(p.filesDir, flatDir);
    assert.strictEqual(p.metaDir, path.join(flatDir, ".circuit"));
    assert.strictEqual(p.asset, path.join(flatDir, ".circuit", "assets", "t.go", "f.ttf"));
    assert.ok(fs.existsSync(path.join(flatDir, "store.json")), "store.json created in bot root");
    assert.ok(!fs.existsSync(path.join(flatDir, ".assets")), "no .assets clutter in bot root");
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(flatDir, "store.json"), "utf8")).global, { runs: 1 });

    // Second run backs up root store.json into .circuit/backups/ (not root/backups).
    let r2 = await run(flatDir, ["--no-restart"]);
    assert.strictEqual(r2.code, 0, r2.out);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(flatDir, "store.json"), "utf8")).global, { runs: 2 });
    const backupsDir = path.join(flatDir, ".circuit", "backups");
    assert.ok(fs.existsSync(backupsDir) && fs.readdirSync(backupsDir).some((f) => /^store-.*\.json$/.test(f)), "backup written to .circuit/backups");
    assert.ok(!fs.existsSync(path.join(flatDir, "backups")), "no backups folder in bot root");
    fs.rmSync(flatDir, { recursive: true, force: true });
  }

  // Editor Run mode on index.js directly: --deps <shared> --debug --stop-on-input.
  {
    const sharedDeps = fs.mkdtempSync(path.join(os.tmpdir(), "xc-shared-deps-"));
    const pkgDir = path.join(sharedDeps, "node_modules", "xc-test-dep");
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "xc-test-dep", version: "1.0.0", main: "index.js" }));
    fs.writeFileSync(path.join(pkgDir, "index.js"), 'module.exports = { answer: 42 };');
    const depDir = exported(`const dep = ctx.require("xc-test-dep"); ctx.log.info("dep=" + dep.answer);`);
    const child = spawn(process.execPath, ["index.js", "--deps", sharedDeps, "--debug", "--stop-on-input"], { cwd: depDir, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const done = new Promise((res) => child.on("exit", res));
    const tStart = Date.now();
    while (!stdout.includes("dep=42") && Date.now() - tStart < 10_000) await sleep(50);
    assert.ok(stdout.includes("@@xc ") && stdout.includes("dep=42"), `expected --deps + --debug output:\n${stdout}\n${stderr}`);
    child.stdin.write("stop\n");
    const code = await done;
    assert.strictEqual(code, 0, stderr);
    fs.rmSync(depDir, { recursive: true, force: true });
    fs.rmSync(sharedDeps, { recursive: true, force: true });
  }

  // Standalone index.js without --deps gives a plain-English npm install hint for missing packages.
  {
    const missingLib = `module.exports = { id: "m", setup(rt) { rt.require("xc-not-installed-pkg"); return {}; } };`;
    const missDir = exported(`ctx.bot.stop();`, { libs: [{ source: missingLib, file: "t/m.js" }] });
    const mr = await run(missDir, ["--no-restart"]);
    assert.ok(mr.out.includes('Missing package "xc-not-installed-pkg"') && mr.out.includes('Run "npm install" in this folder first'), mr.out);
    fs.rmSync(missDir, { recursive: true, force: true });
  }

  // Legacy data/store.json fallback: old exported bots keep using data/ as dataDir, metaDir, and data/files.
  {
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-legacy-"));
    fs.mkdirSync(path.join(legacyDir, "data"), { recursive: true });
    fs.writeFileSync(path.join(legacyDir, "data", "store.json"), JSON.stringify({ global: { legacy: true } }));
    const event = `module.exports = { id: "t.go", kind: "event", name: "Go", outputs: {}, async listen(ctx) {
      const fs = require("fs");
      const path = require("path");
      fs.writeFileSync(path.join(ctx.runtime.dataDir, "..", "legacy-check.json"), JSON.stringify({
        dataDir: ctx.runtime.dataDir,
        metaDir: ctx.runtime.metaDir,
        filesDir: ctx.runtime.filesDir,
        legacy: await ctx.store.global().get("legacy"),
      }));
      ctx.bot.stop();
    } };`;
    const bundle = {
      project: { name: "Legacy", mode: "none", settings: {} },
      blocks: { "t.go": { source: event, file: "t/go.js" } },
      libs: [],
      workspaces: { main: { name: "Main", nodes: { a: { block: "t.go@1", at: [0, 0] } }, links: [] } },
    };
    fs.writeFileSync(path.join(legacyDir, "index.js"), `const __XC_BUNDLE__ = ${JSON.stringify(bundle)};\n\n${runtime}`);
    const lr = await run(legacyDir, ["--no-restart"]);
    assert.strictEqual(lr.code, 0, lr.out);
    const check = JSON.parse(fs.readFileSync(path.join(legacyDir, "legacy-check.json"), "utf8"));
    assert.strictEqual(check.dataDir, path.join(legacyDir, "data"));
    assert.strictEqual(check.metaDir, path.join(legacyDir, "data"));
    assert.strictEqual(check.filesDir, path.join(legacyDir, "data", "files"));
    assert.strictEqual(check.legacy, true);
    assert.ok(fs.existsSync(path.join(legacyDir, "data", "backups")), "legacy backups stay in data/backups");
    fs.rmSync(legacyDir, { recursive: true, force: true });
  }

  console.log("exported test passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
