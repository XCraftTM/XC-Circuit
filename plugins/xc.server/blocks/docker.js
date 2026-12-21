// Docker: lists containers, starts, stops or restarts one, or reads its
// latest log lines, through Docker's own API (its socket on this computer,
// or tcp://host:port from Bot › Settings › Server tools).

const ACTIONS = { list: "List containers", start: "Start", stop: "Stop", restart: "Restart", logs: "Latest log lines" };

function allowed(ctx) {
  if (ctx.runtime.setting("serverToolsAllowed") !== true) throw new Error("Server tools are off: allow them in Bot › Settings › Server tools");
}

/** Servers given on a block (from a command's options, say) need their own switch. */
function givenAllowed(ctx) {
  if (ctx.runtime.setting("serverGivenAllowed") !== true) throw new Error("Servers given on a block are off: allow them in Bot › Settings › Server tools › Safety");
}

const SERVER = { settings: "From Bot Settings", given: "Given here" };
const CONTAINER_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const MAX_DOCKER_BYTES = 10 * 1024 * 1024;

/** Asks Docker: { status, body } (body as bytes). */
function docker(where, method, path) {
  const http = require("http");
  const s = String(where || "").trim();
  let target;
  if (/^tcp:\/\//i.test(s)) {
    let u;
    try {
      u = new URL(s.replace(/^tcp:/i, "http:"));
    } catch {
      return Promise.reject(new Error(`"${where}" isn't a valid Docker address (use e.g. tcp://host:2375)`));
    }
    if (!u.hostname) return Promise.reject(new Error(`"${where}" isn't a valid Docker address (use e.g. tcp://host:2375)`));
    const port = u.port ? Number(u.port) : 2375;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return Promise.reject(new Error(`"${where}" has an invalid Docker port (must be 1 to 65535)`));
    }
    target = { host: u.hostname, port };
  } else {
    target = { socketPath: s.replace(/^unix:\/\//i, "") || (process.platform === "win32" ? "//./pipe/docker_engine" : "/var/run/docker.sock") };
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      fn(v);
    };
    const req = http.request({ ...target, method, path, timeout: 15000, headers: { Host: "docker" } }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (c) => {
        if (settled) return;
        size += c.length;
        if (size > MAX_DOCKER_BYTES) {
          req.destroy(new Error("Docker's answer was larger than 10 MB"));
          return;
        }
        chunks.push(c);
      });
      res.on("end", () => done(resolve, { status: res.statusCode, body: Buffer.concat(chunks) }));
      res.on("error", (e) => done(reject, e));
    });
    req.on("timeout", () => req.destroy(new Error("Docker didn't answer in 15 s")));
    req.on("error", (e) =>
      done(
        reject,
        new Error(e.code === "ENOENT" || e.code === "ECONNREFUSED" ? "Docker isn't running here (or the bot may not use it: add its user to the docker group)" : e.code === "EACCES" ? "the bot may not use Docker: add its user to the docker group" : e.message),
      ),
    );
    req.end();
  });
}

/** Log lines from Docker's stream: frames of 8-byte headers, unless the container has a terminal. */
function logText(buf) {
  let out = "";
  let at = 0;
  while (at + 8 <= buf.length && buf[at] <= 2 && buf[at + 1] === 0 && buf[at + 2] === 0 && buf[at + 3] === 0) {
    const size = buf.readUInt32BE(at + 4);
    out += buf.subarray(at + 8, at + 8 + size).toString("utf8");
    at += 8 + size;
  }
  return at === 0 ? buf.toString("utf8") : out;
}

module.exports = {
  id: "server.docker",
  kind: "action",
  info: {
    name: "Docker",
    description: "Lists Docker containers, starts, stops or restarts one, or reads its latest log lines.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "servertools",
    aliases: ["Containers", "Restart container", "Docker logs"],
    tags: ["docker", "container", "restart", "logs", "server"],
  },
  look: {
    icon: "terminal",
  },
  fields: {
    server: { type: "select", pin: false, default: "settings", choices: SERVER, description: "The Docker of Bot › Settings › Server tools, or one given here. Given here needs its own switch in Bot › Settings › Server tools." },
    host: { type: "text", default: "", show: { server: ["given"] }, placeholder: "tcp://host:2375", description: "Where that Docker answers." },
    action: { type: "select", pin: false, default: "list", choices: ACTIONS, description: "What to do." },
    container: { type: "text", default: "", required: true, show: { action: ["start", "stop", "restart", "logs"] }, description: "The container's name (or id)." },
    lines: { type: "number", pin: false, default: 20, min: 1, max: 1000, show: { action: ["logs"] }, description: "How many of the latest lines." },
  },
  outputs: {
    containers: { type: "list<object>", description: "List: each with name, id, image, state (running, exited …) and status (Up 3 hours …)." },
    logs: { type: "text", description: "Latest log lines: the text." },
    ok: { type: "boolean", description: "Whether it worked (starting a running container counts)." },
  },
  async run({ fields, ctx }) {
    allowed(ctx);
    const given = fields.server === "given";
    if (given) givenAllowed(ctx);
    const where = given ? String(fields.host ?? "").trim() : ctx.runtime.setting("dockerHost");
    if (given) {
      if (!where) throw new Error("The block gives no Docker address.");
      if (!/^tcp:\/\//i.test(where)) throw new Error("A Docker address given on a block must start with tcp:// (such as tcp://host:2375)");
    }
    const action = fields.action || "list";
    const needContainer = () => {
      const raw = String(fields.container ?? "").trim().replace(/^\//, "");
      if (!raw || raw === "." || raw === ".." || !CONTAINER_RE.test(raw)) {
        throw new Error(`"${fields.container}" isn't a valid container name or id`);
      }
      return encodeURIComponent(raw);
    };
    const fail = (r) => {
      let msg = r.body.toString("utf8");
      try {
        msg = JSON.parse(msg).message;
      } catch {}
      throw new Error(`Docker: ${msg || r.status}`);
    };
    switch (action) {
      case "start":
      case "stop":
      case "restart": {
        const name = needContainer();
        const r = await docker(where, "POST", `/containers/${name}/${action}`);
        // 304: already started or stopped.
        if (r.status !== 204 && r.status !== 304) fail(r);
        return { containers: [], logs: "", ok: true };
      }
      case "logs": {
        const name = needContainer();
        const rawLines = Number(fields.lines);
        const lines = Number.isFinite(rawLines) && rawLines >= 1 ? Math.min(1000, Math.floor(rawLines)) : 20;
        const r = await docker(where, "GET", `/containers/${name}/logs?stdout=1&stderr=1&tail=${lines}`);
        if (r.status !== 200) fail(r);
        return { containers: [], logs: logText(r.body).trimEnd(), ok: true };
      }
      case "list": {
        const r = await docker(where, "GET", "/containers/json?all=1");
        if (r.status !== 200) fail(r);
        const containers = JSON.parse(r.body.toString("utf8")).map((c) => ({ name: String(c.Names?.[0] || "").replace(/^\//, ""), id: String(c.Id).slice(0, 12), image: c.Image, state: c.State, status: c.Status }));
        return { containers, logs: "", ok: true };
      }
      default:
        throw new Error(`Unknown Docker action "${action}"`);
    }
  },
};
