// XC Circuit Host: the container people run themselves.
//
// One port, two modes:
//   relay  passes the messages of a live session from one app to the others
//          and keeps nothing. This is all a public relay does.
//   full   (the default) also keeps projects (as Git repositories, so the
//          app has one way to keep in step), the devices that were paired
//          with it, and their secrets, which arrive encrypted and are never
//          readable here.
//
// It speaks plain HTTP and WebSocket on its port and expects a reverse
// proxy (Nginx Proxy Manager, Caddy, Traefik …) to add HTTPS in front.
// No dependencies: Node.js 24 has what it needs (node:sqlite, crypto).
"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const { VERSION, PROTOCOL, PROJECT, LIMITS, settings, makeAddressResolver, parseUrl } = require("./src/config.js");
const { GUID, Socket } = require("./src/ws.js");
const { Store } = require("./src/store.js");
const { createGitHandler } = require("./src/git.js");
const { createBotManager } = require("./src/bots.js");
const { createRelay } = require("./src/relay.js");

async function start(options = settings()) {
  const { mode } = options;
  let store = null;
  let projects = null;
  let setupCode = null;
  const log = options.log || ((line) => console.log(line));
  if (mode === "full") {
    // Refused rather than written into the container, where it would be
    // gone with the next update.
    const dir = options.data;
    try {
      fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
      if (!fs.statSync(dir).isDirectory()) throw new Error("not a folder");
    } catch {
      throw new Error(`The data folder ${dir} isn't there or can't be written to. Give the container a volume there (see the docs), or start it with XC_HOST_MODE=relay to only pass live sessions on.`);
    }
    store = new Store(dir);
    projects = path.join(dir, "projects");
    fs.mkdirSync(projects, { recursive: true });
    if (store.devices().length === 0) {
      // No password to start with: the first device comes in with this.
      setupCode = store.invite();
      log(`No device is paired yet. Pair the first one in XC Circuit with this code (good for ${LIMITS.codeMinutes} minutes; restart for a new one): ${setupCode}`);
    }
  }

  const sockets = new Set();
  const perAddress = new Map();
  const count = (address, by) => {
    const n = (perAddress.get(address) || 0) + by;
    if (n > 0) perAddress.set(address, n);
    else perAddress.delete(address);
    return n;
  };

  const { normalizeIp, isTrustedIp, addressOf } = makeAddressResolver(options.trusted || []);
  const status = () => ({ name: "xc-circuit-host", version: VERSION, protocol: PROTOCOL, mode, can: mode === "full" ? ["relay", "projects", "vault", "bots"] : ["relay"] });

  const git = mode === "full" ? createGitHandler({ store, projects, addressOf, sockets, log }) : null;
  const botMgr = createBotManager({ mode, dataDir: options.data, projects, store, sockets, count, normalizeIp, isTrustedIp, log });
  const relay = createRelay({
    mode,
    options,
    store,
    projects,
    sockets,
    revokeDeviceTokens: botMgr.revokeDeviceTokens,
    clearSetupCode: () => {
      setupCode = null;
    },
  });

  const server = http.createServer((req, res) => {
    const url = parseUrl(req);
    if (!url) {
      res.writeHead(400, { "Content-Type": "text/plain" });
      return res.end("Bad request\n");
    }
    if (req.method === "GET" && (url.pathname === "/status" || url.pathname === "/")) {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(JSON.stringify(status()));
    }
    if (mode === "full" && url.pathname.startsWith("/git/")) return git(req, res, url);
    if (mode === "full" && url.pathname.startsWith("/api/client/")) return botMgr.panel(req, res, url);
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found\n");
  });

  // `head`: what came with the upgrade request already. A proxy in front
  // often sends the app's first message in the same packet; dropped, it
  // would be lost, and the frames after it read wrongly.
  server.on("upgrade", (req, raw, head) => {
    const url = parseUrl(req);
    if (!url) {
      raw.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    const key = req.headers["sec-websocket-key"];
    const address = addressOf(req);
    const consoleOf = /^\/bot-console\/([^/]+)$/.exec(url.pathname);
    if (mode === "full" && consoleOf && PROJECT.test(consoleOf[1]) && key && (req.headers.upgrade || "").toLowerCase() === "websocket") {
      if ((perAddress.get(address) || 0) >= LIMITS.connectionsPerAddress) return raw.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      return botMgr.botConsole(raw, key, address, consoleOf[1], head);
    }
    if (url.pathname !== "/ws" || !key || (req.headers.upgrade || "").toLowerCase() !== "websocket") {
      raw.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    if ((perAddress.get(address) || 0) >= LIMITS.connectionsPerAddress) {
      raw.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      return;
    }
    const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
    raw.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const socket = new Socket(raw, address);
    sockets.add(socket);
    count(address, 1);
    socket.send({ t: "status", ...status() });
    socket.onMessage = (text) => {
      if (text.length > LIMITS.message) return socket.close(1009, "too big");
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return socket.send({ t: "error", why: "That isn't JSON." });
      }
      if (!message || typeof message.t !== "string") return socket.send({ t: "error", why: "A message needs a t." });
      try {
        relay.handle(socket, message);
      } catch (e) {
        socket.send({ t: "error", re: message.t, why: "The host couldn't do that." });
        log(`Error in ${message.t}: ${e && e.message}`);
      }
    };
    socket.onClose = () => {
      sockets.delete(socket);
      count(address, -1);
      relay.leave(socket, false);
    };
    if (head && head.length) socket.read(head);
  });

  // A sign of life both ways: proxies cut connections that say nothing.
  const beat = setInterval(() => {
    const now = Date.now();
    for (const socket of sockets) {
      if (now - socket.heard > LIMITS.quietSeconds * 1000) socket.close(1001, "quiet");
      else socket.ping();
    }
    botMgr.tick(now);
  }, options.beatMs || 30_000);
  beat.unref();

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.address || "0.0.0.0", () => {
      const port = server.address().port;
      log(`XC Circuit Host ${VERSION} in ${mode} mode on port ${port}`);
      resolve({
        port,
        setupCode: () => setupCode,
        close: () =>
          new Promise((done) => {
            clearInterval(beat);
            botMgr.stopAll();
            for (const socket of sockets) socket.close(1001, "closing");
            server.close(() => {
              if (store) store.close();
              done();
            });
            server.closeAllConnections();
          }),
      });
    });
  });
}

module.exports = { start, settings, LIMITS, PROTOCOL, VERSION };

if (require.main === module) {
  let options;
  try {
    options = settings();
  } catch (e) {
    console.error(e.message);
    process.exit(78);
  }
  start(options)
    .then((host) => {
      const stop = () => host.close().then(() => process.exit(0));
      process.on("SIGTERM", stop);
      process.on("SIGINT", stop);
    })
    .catch((e) => {
      console.error(e.message);
      process.exit(78);
    });
}
