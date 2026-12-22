// Bot process supervisor, panel-compatible HTTP API, and live bot console WebSocket.
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const { LIMITS, PROJECT } = require("./config.js");
const { GUID, Socket } = require("./ws.js");
const { hash, random } = require("./store.js");

/// Ends a process and what it started: on Windows npm runs in cmd.exe,
/// and killing that leaves npm and node running; elsewhere the process
/// leads its own group (`detached`), which is ended whole.
function killTree(child, signal = "SIGTERM") {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

/// A bot's memory, where the system says (Linux): bytes.
function botMemory(bot) {
  try {
    const status = fs.readFileSync(`/proc/${bot.child.pid}/status`, "utf8");
    return Number(/VmRSS:\s+(\d+)/.exec(status)[1]) * 1024;
  } catch {
    return 0;
  }
}

function createBotManager({ mode, dataDir, projects, store, sockets, count, normalizeIp, isTrustedIp, log }) {
  const bots = new Map(); // id → { id, dir, child, state, started, lines, watchers, stopping }
  const botsDir = mode === "full" ? path.join(dataDir, "bots") : null;
  const consoleTokens = new Map(); // one-time token → { id, deviceId, expires }
  if (botsDir) fs.mkdirSync(botsDir, { recursive: true });

  function botOf(id) {
    let bot = bots.get(id);
    if (!bot) {
      bot = { id, dir: path.join(botsDir, id), child: null, state: "offline", started: 0, lines: [], watchers: new Set(), stopping: false };
      bots.set(id, bot);
    }
    return bot;
  }

  const noteOf = (bot) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(bot.dir, ".xc-host.json"), "utf8"));
    } catch {
      return {};
    }
  };
  const keepNote = (bot, change) => {
    try {
      fs.writeFileSync(path.join(bot.dir, ".xc-host.json"), JSON.stringify({ ...noteOf(bot), ...change }));
    } catch {
      // The folder is gone: nothing to note.
    }
  };

  function botSays(bot, text) {
    for (const line of String(text).split(/\r?\n/)) {
      if (!line) continue;
      // What a watching editor reads (which blocks ran) is for now, not
      // for whoever looks at the console later.
      if (!line.startsWith("@@xc ")) {
        bot.lines.push(line);
        if (bot.lines.length > LIMITS.botLines) bot.lines.shift();
      }
      for (const watcher of bot.watchers) watcher.send({ event: "console output", args: [line] });
    }
  }

  /// Passes what a stream of the bot (or npm) prints on in whole lines: a
  /// chunk may end in the middle of a line, or of a letter, and a line cut
  /// in two would break what a watching editor reads (`@@xc` lines).
  function linesOf(stream, bot) {
    const decoder = new StringDecoder("utf8");
    let rest = "";
    stream.on("data", (chunk) => {
      const text = rest + decoder.write(chunk);
      const end = text.lastIndexOf("\n");
      if (end < 0) {
        if (text.length > 64 * 1024) {
          botSays(bot, text);
          rest = "";
        } else rest = text;
        return;
      }
      rest = text.slice(end + 1);
      botSays(bot, text.slice(0, end));
    });
    stream.on("end", () => {
      const text = rest + decoder.end();
      rest = "";
      if (text) botSays(bot, text);
    });
  }

  function botState(bot, state) {
    bot.state = state;
    for (const watcher of bot.watchers) watcher.send({ event: "status", args: [state] });
  }

  /// A file's place in the bot's folder, or null for a path that would
  /// leave it. Its own data/, runtime state, and host metadata are the bot's
  /// alone: uploads never touch them.
  function botPath(bot, file) {
    const parts = String(file || "").split(/[\\/]+/).filter(Boolean);
    if (!parts.length || parts.some((p) => p === ".." || p === "." || p.includes(":") || p.includes("\0"))) return null;
    const norm = (s) => s.toLowerCase().replace(/[. ]+$/, "");
    const first = norm(parts[0]);
    if (
      first === "data" ||
      first === ".xc-host.json" ||
      first === ".circuit" ||
      first === "node_modules" ||
      first === ".git"
    ) {
      return null;
    }
    if (parts.length === 1 && first === "store.json") return null;
    const last = norm(parts[parts.length - 1]);
    if (
      last.endsWith(".db") ||
      last.endsWith(".db-wal") ||
      last.endsWith(".db-shm") ||
      last.endsWith(".sqlite") ||
      last.endsWith(".sqlite-wal") ||
      last.endsWith(".sqlite-shm")
    ) {
      return null;
    }
    const target = path.join(bot.dir, ...parts);
    // Guard against symlinks inside bot.dir pointing outside it.
    if (fs.existsSync(bot.dir)) {
      try {
        const realBase = fs.realpathSync(bot.dir);
        let check = target;
        while (!fs.existsSync(check)) {
          const parent = path.dirname(check);
          if (parent === check) break;
          check = parent;
        }
        const realTarget = fs.realpathSync(check);
        if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) return null;
      } catch {
        return null;
      }
    }
    return target;
  }

  function runBot(bot) {
    bot.stopping = false;
    // XC_NO_RESTART=1: the Host supervises the bot itself, avoiding a second
    // watchBot supervisor and overlapping restart races on Windows.
    const child = spawn(process.execPath, ["index.js"], {
      cwd: bot.dir,
      env: { ...process.env, XC_HOST: "1", XC_NO_RESTART: "1" },
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    bot.child = child;
    bot.started = Date.now();
    botState(bot, "running");
    linesOf(child.stdout, bot);
    linesOf(child.stderr, bot);
    child.stdin.on("error", () => {});
    child.on("error", (e) => botSays(bot, `Couldn't start the bot: ${e.message}`));
    child.on("close", (code) => {
      if (bot.child !== child) return;
      bot.child = null;
      botSays(bot, bot.stopping ? "The bot stopped." : `The bot ended${code == null ? "" : ` (${code})`}.`);
      botState(bot, "offline");
      if (bot.again) {
        bot.again = false;
        startBot(bot);
      }
    });
  }

  function startBot(bot) {
    if (bot.child || bot.state === "starting") return;
    bot.stopping = false;
    if (!fs.existsSync(path.join(bot.dir, "index.js"))) {
      botSays(bot, "There is no bot here yet: upload it first.");
      return;
    }
    keepNote(bot, { wanted: "running" });
    let wants = "";
    try {
      const pack = JSON.parse(fs.readFileSync(path.join(bot.dir, "package.json"), "utf8"));
      const deps = pack.dependencies || {};
      if (Object.keys(deps).length) wants = hash(JSON.stringify(deps));
    } catch {
      // No package.json, or not one: nothing to install.
    }
    if (!wants || noteOf(bot).installed === wants) return runBot(bot);
    botState(bot, "starting");
    botSays(bot, "Installing the bot's packages …");
    const npm = spawn("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: bot.dir, shell: process.platform === "win32", detached: process.platform !== "win32", windowsHide: true });
    bot.installing = npm;
    linesOf(npm.stdout, bot);
    linesOf(npm.stderr, bot);
    npm.on("error", (e) => botSays(bot, `npm isn't available on this host: ${e.message}`));
    npm.on("close", (code) => {
      if (bot.installing !== npm) return;
      bot.installing = null;
      if (bot.stopping) {
        botState(bot, "offline");
        if (bot.again) {
          bot.again = false;
          startBot(bot);
        }
        return;
      }
      if (code !== 0) {
        botSays(bot, "The packages couldn't be installed: the bot wasn't started.");
        return botState(bot, "offline");
      }
      keepNote(bot, { installed: wants });
      runBot(bot);
    });
  }

  function stopBot(bot, hard) {
    keepNote(bot, { wanted: "stopped" });
    bot.stopping = true;
    bot.again = false;
    if (bot.installing) killTree(bot.installing);
    const child = bot.child;
    if (!child) return;
    botState(bot, "stopping");
    if (hard) killTree(child, "SIGKILL");
    else if (process.platform === "win32") child.kill("SIGTERM");
    else killTree(child, "SIGTERM");
    if (!hard) setTimeout(() => bot.child === child && killTree(child, "SIGKILL"), 10_000).unref();
  }

  function powerBot(bot, action) {
    if (action === "start") return startBot(bot);
    if (action === "stop") return stopBot(bot, false);
    if (action === "kill") return stopBot(bot, true);
    if (action === "restart") {
      if (bot.installing) {
        stopBot(bot, false);
        keepNote(bot, { wanted: "running" });
        bot.again = true;
        return;
      }
      if (!bot.child) return startBot(bot);
      stopBot(bot, false);
      keepNote(bot, { wanted: "running" });
      bot.again = true;
    }
  }

  if (botsDir) {
    // Back after a restart of the host: the bots that were running run again.
    for (const id of fs.readdirSync(botsDir)) {
      if (!PROJECT.test(id)) continue;
      const bot = botOf(id);
      if (noteOf(bot).wanted === "running") startBot(bot);
    }
  }

  // The app's side of a game panel's API, for what the app uses of it.
  function panel(req, res, url) {
    const answer = (code, body) => {
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || "");
    const device = store.device(bearer ? bearer[1].trim() : "");
    if (!device) return answer(401, { errors: ["Pair this device with the host first."] });
    const parts = url.pathname.split("/").filter(Boolean).slice(2); // after api/client
    if (parts[0] !== "servers") return answer(404, { errors: ["Not found"] });
    if (parts.length === 1 && req.method === "GET") {
      const names = new Set([...fs.readdirSync(botsDir), ...fs.readdirSync(projects).filter((n) => n.endsWith(".git")).map((n) => n.slice(0, -4))].filter((n) => PROJECT.test(n)));
      const data = [...names].sort().map((id) => ({ uuid: id, uuid_short: id, name: id }));
      return answer(200, { servers: { data, total: data.length } });
    }
    const id = parts[1];
    if (!PROJECT.test(id || "")) return answer(404, { errors: ["A bot's name is lowercase letters, digits and dashes."] });
    if (!bots.has(id) && !fs.existsSync(path.join(botsDir, id)) && fs.readdirSync(botsDir).length >= LIMITS.bots) return answer(409, { errors: [`This host runs at most ${LIMITS.bots} bots.`] });
    const bot = botOf(id);
    const what = parts.slice(2).join("/");
    if (what === "resources" && req.method === "GET") {
      return answer(200, { resources: { state: bot.state, memory_bytes: bot.child ? botMemory(bot) : 0, memory_limit_bytes: 0, cpu_absolute: 0, uptime: bot.child ? Date.now() - bot.started : 0 } });
    }
    if (what === "websocket" && req.method === "GET") {
      const token = random(24);
      consoleTokens.set(token, { id, deviceId: device.id, expires: Date.now() + 60_000 });
      const direct = normalizeIp(req.socket.remoteAddress);
      const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
      const secure = isTrustedIp(direct) && forwardedProto === "https";
      return answer(200, { url: `${secure ? "wss" : "ws"}://${req.headers.host}/bot-console/${id}`, token });
    }
    if (req.method !== "POST") return answer(404, { errors: ["Not found"] });
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size <= LIMITS.botFile) chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > LIMITS.botFile) return answer(413, { errors: ["That file is too big for this host."] });
      const body = Buffer.concat(chunks);
      const json = () => {
        try {
          return JSON.parse(body.toString("utf8"));
        } catch {
          return {};
        }
      };
      try {
        if (what === "power") {
          const action = String(json().action);
          if (!["start", "stop", "restart", "kill"].includes(action)) return answer(422, { errors: ["That isn't something a bot can be told."] });
          powerBot(bot, action);
          return answer(200, {});
        }
        if (what === "command") {
          if (bot.child) bot.child.stdin.write(`${String(json().command || "")}\n`);
          return answer(200, {});
        }
        if (what === "files/write") {
          const to = botPath(bot, url.searchParams.get("file"));
          if (!to) return answer(422, { errors: ["That isn't a place in the bot's folder."] });
          const temp = `${to}.${random(4)}.upload`;
          fs.promises
            .mkdir(path.dirname(to), { recursive: true })
            .then(() => fs.promises.writeFile(temp, body))
            .then(() => fs.promises.rename(temp, to))
            .then(
              () => answer(200, {}),
              (e) => {
                fs.promises.rm(temp, { force: true }).catch(() => {});
                log(`Bot ${id}, ${what}: ${e && e.message}`);
                answer(500, { errors: ["The host couldn't do that."] });
              },
            );
          return;
        }
        if (what === "files/create-directory") {
          const { root, name } = json();
          const to = botPath(bot, `${root || ""}/${name || ""}`);
          if (!to) return answer(422, { errors: ["That isn't a place in the bot's folder."] });
          fs.mkdirSync(to, { recursive: true });
          return answer(200, {});
        }
        return answer(404, { errors: ["Not found"] });
      } catch (e) {
        log(`Bot ${id}, ${what}: ${e && e.message}`);
        return answer(500, { errors: ["The host couldn't do that."] });
      }
    });
  }

  /// A bot's live console, as a game panel's: what it printed lately, then
  /// every line as it comes, its state, and now and then its memory.
  function botConsole(raw, key, address, id, head) {
    const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
    raw.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const socket = new Socket(raw, address);
    sockets.add(socket);
    count(address, 1);
    let bot = null;
    let allowed = false;
    const authTimer = setTimeout(() => {
      if (!allowed) socket.close(1008, "auth timeout");
    }, LIMITS.consoleAuthSeconds * 1000);
    authTimer.unref();
    socket.onMessage = (text) => {
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      const args = Array.isArray(message.args) ? message.args : [];
      if (message.event === "auth") {
        const token = consoleTokens.get(String(args[0]));
        consoleTokens.delete(String(args[0]));
        if (!token || token.id !== id || token.expires < Date.now() || !store.hasDevice(token.deviceId)) {
          return socket.send({ event: "jwt error", args: ["This console's ticket isn't good (any more)."] });
        }
        clearTimeout(authTimer);
        allowed = true;
        socket.device = { id: token.deviceId };
        bot = botOf(id);
        bot.watchers.add(socket);
        socket.send({ event: "auth success", args: [] });
        return socket.send({ event: "status", args: [bot.state] });
      }
      if (!allowed || !bot) return;
      if (message.event === "send logs") for (const line of bot.lines) socket.send({ event: "console output", args: [line] });
      if (message.event === "send command" && bot.child) bot.child.stdin.write(`${String(args[0] || "")}\n`);
      if (message.event === "set state") powerBot(bot, String(args[0]));
    };
    socket.onClose = () => {
      clearTimeout(authTimer);
      sockets.delete(socket);
      count(address, -1);
      if (bot) bot.watchers.delete(socket);
    };
    if (head && head.length) socket.read(head);
  }

  function revokeDeviceTokens(deviceId) {
    for (const [token, ticket] of consoleTokens) if (ticket.deviceId === deviceId) consoleTokens.delete(token);
  }

  function tick(now) {
    for (const [token, ticket] of consoleTokens) if (ticket.expires < now) consoleTokens.delete(token);
    for (const bot of bots.values()) {
      if (!bot.child || !bot.watchers.size) continue;
      const stats = JSON.stringify({ memory_bytes: botMemory(bot), memory_limit_bytes: 0, cpu_absolute: 0 });
      for (const watcher of bot.watchers) watcher.send({ event: "stats", args: [stats] });
    }
  }

  function stopAll() {
    for (const bot of bots.values()) {
      if (bot.installing) killTree(bot.installing);
      if (bot.child) killTree(bot.child, "SIGTERM");
      bot.child = null;
    }
  }

  return { panel, botConsole, revokeDeviceTokens, tick, stopAll };
}

module.exports = { createBotManager, killTree, botMemory };
