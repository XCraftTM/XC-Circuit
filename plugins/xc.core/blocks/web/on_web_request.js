// Port -> { server, routes: [{ method, path, handle }] }, shared by every block in the bot.
const SERVERS = new Map();
const MAX_BODY_BYTES = 1_000_000;

function safeJson(v) {
  const stack = [];
  try {
    const out = JSON.stringify(v, function (_key, val) {
      if (typeof val === "bigint") return val.toString();
      if (val !== null && typeof val === "object") {
        while (stack.length && stack[stack.length - 1] !== this) stack.pop();
        if (stack.includes(val)) return "[Circular]";
        stack.push(val);
      }
      return val;
    });
    return out === undefined ? "{}" : out;
  } catch {
    return "{}";
  }
}

function secretMatches(given, expected) {
  if (typeof given !== "string") return false;
  const crypto = require("crypto");
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function clampStatus(status) {
  const n = Number(status);
  if (!Number.isFinite(n)) return 200;
  return Math.max(100, Math.min(599, Math.floor(n)));
}

function serve(port, log) {
  if (SERVERS.has(port)) return SERVERS.get(port);
  const http = require("http");
  const entry = { routes: [] };
  entry.server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end("Bad request");
      return;
    }
    const route = entry.routes.find((r) => (r.method === "ANY" || r.method === req.method) && r.path === url.pathname);
    if (!route) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("error", () => {});
    req.on("data", (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        if (!res.headersSent) res.writeHead(413, { "content-type": "text/plain; charset=utf-8" }).end("Payload too large");
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) return;
      const raw = Buffer.concat(chunks).toString("utf8");
      Promise.resolve(route.handle(req, res, url, raw)).catch((e) => {
        log.error(`Web request on port ${port}: ${e?.message || e}`);
        if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end("Internal server error");
        else if (!res.writableEnded) res.end();
      });
    });
  });
  entry.server.listen(port, () => log.info(`Listening for web requests on port ${port}`));
  entry.server.on("error", (e) => log.error(`Web requests on port ${port}: ${e.message}`));
  SERVERS.set(port, entry);
  return entry;
}

module.exports = {
  id: "core.on_web_request",
  kind: "event",
  info: {
    name: "Web Request Received",
    description: "Runs when a web address of the bot is called, such as by a dashboard, a webhook from another service or a form. Answer with Web Response.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "web",
    aliases: ["Webhook received", "HTTP server"],
    tags: ["http", "server", "api", "webhook", "endpoint", "dashboard"],
  },
  look: {
    icon: "send",
  },
  fields: {
    port: { type: "number", pin: false, default: 3000, min: 1, max: 65535, step: 1, description: "The port to listen on (http://your-server:3000)." },
    path: { type: "text", pin: false, template: false, default: "/hook", description: "The path, such as /hook." },
    method: { type: "select", pin: false, default: "POST", choices: { POST: "POST", GET: "GET", PUT: "PUT", DELETE: "DELETE", ANY: "Any" }, description: "Which kind of request." },
    secret: { type: "text", pin: false, template: false, default: "", advanced: true, description: "When set, requests must send it as ?key=… or an x-api-key header." },
  },
  outputs: {
    body: { type: "any", description: "What was sent: an object for JSON, otherwise text." },
    query: { type: "object", description: "The ?name=value parts of the address." },
    headers: { type: "object", description: "The request's headers." },
    method: { type: "text", description: "GET, POST …" },
  },
  listen(ctx, emit) {
    const f = ctx.fields;
    const method = String(f.method || "POST").toUpperCase();
    const rawPort = Number(f.port);
    const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 3000;
    const rawPath = String(f.path || "/");
    const routePath = rawPath.startsWith("/") ? rawPath : "/" + rawPath;
    const secret = String(f.secret ?? "");
    serve(port, ctx.log).routes.push({
      method,
      path: routePath,
      handle: async (req, res, url, raw) => {
        if (secret) {
          const headerKey = Array.isArray(req.headers["x-api-key"]) ? req.headers["x-api-key"][0] : req.headers["x-api-key"];
          const queryKey = url.searchParams.get("key");
          if (!secretMatches(queryKey, secret) && !secretMatches(headerKey, secret)) {
            res.writeHead(401, { "content-type": "text/plain; charset=utf-8" }).end("Unauthorized");
            return;
          }
        }
        let body = raw;
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {}
        let answered = false;
        const respond = (status, data, type) => {
          if (answered || res.headersSent || res.writableEnded) return;
          answered = true;
          const code = clampStatus(status);
          const text = typeof data === "string" ? data : safeJson(data ?? {});
          const cleanType = type ? String(type).replace(/[\r\n\0]+/g, " ").trim() : "";
          const contentType = cleanType || (typeof data === "string" ? "text/plain; charset=utf-8" : "application/json");
          res.writeHead(code, { "content-type": contentType }).end(text);
        };
        try {
          await emit({ body, query: Object.fromEntries(url.searchParams), headers: req.headers, method: req.method, __respond: respond });
          respond(204, "");
        } catch (e) {
          ctx.log.error(`Web request ${routePath} failed: ${e?.message || e}`);
          respond(500, "Internal server error", "text/plain; charset=utf-8");
        }
      },
    });
  },
};
