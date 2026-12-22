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
