// Server Usage: CPU, memory, disk and uptime, of the computer the bot runs
// on, or of the SSH server of Bot › Settings › Server tools.

const WHERE = { here: "The computer the bot runs on", ssh: "The SSH server of Bot Settings", given: "An SSH server given here" };

function allowed(ctx) {
  if (ctx.runtime.setting("serverToolsAllowed") !== true) throw new Error("Server tools are off: allow them in Bot › Settings › Server tools");
}

/** Servers given on a block (from a command's options, say) need their own switch. */
function givenAllowed(ctx) {
  if (ctx.runtime.setting("serverGivenAllowed") !== true) throw new Error("Servers given on a block are off: allow them in Bot › Settings › Server tools › Safety");
}

/** The SSH login: the one of Bot › Settings › Server tools, or the one the block gives. */
function sshLogin(ctx, fields, given) {
  const text = (v) => (v === undefined || v === null ? "" : String(v));
  const checkPort = (raw) => {
    const port = raw == null || raw === "" ? 22 : Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid SSH port "${raw}" (must be 1 to 65535)`);
    return port;
  };
  if (given) {
    givenAllowed(ctx);
    const host = text(fields.host).trim();
    if (!host) throw new Error("The block gives no SSH host.");
    return { host, port: checkPort(fields.port), user: text(fields.user).trim(), password: text(fields.password) || undefined, key: text(fields.key) || undefined };
  }
  const host = text(ctx.runtime.setting("sshHost")).trim();
  if (!host) throw new Error("No SSH server yet: Bot › Settings › Server tools › SSH");
  return {
    host,
    port: checkPort(ctx.runtime.setting("sshPort")),
    user: text(ctx.runtime.setting("sshUser")).trim(),
    password: ctx.runtime.secret("sshPassword") || undefined,
    key: ctx.runtime.secret("sshKey") || undefined,
  };
}

/**
 * Runs `cmd` over SSH with `login` (from sshLogin). The server's key is
 * remembered the first time and checked after that, so a different machine
 * in its place is refused.
 */
async function sshRun(ctx, login, cmd, timeoutMs) {
  const { Client } = ctx.require("ssh2");
  const { StringDecoder } = require("string_decoder");
  const { host, port, key, password } = login;
  const known = ctx.store.ns("xc.server");
  const remembered = await known.get(`hostkey:${host}:${port}`);
  let seen = null;
  return new Promise((resolve, reject) => {
    const c = new Client();
    let out = "";
    let err = "";
    let settled = false;
    const done = (fn, v, destroy = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (destroy) c.destroy();
        else c.end();
      } catch {}
      fn(v);
    };
    const timer = setTimeout(() => done(reject, new Error(`${host} didn't finish in ${Math.round(timeoutMs / 1000)} s`), true), timeoutMs);
    c.on("ready", async () => {
      try {
        if (settled) return;
        if (!remembered && seen) await known.set(`hostkey:${host}:${port}`, seen);
        if (settled) return;
        const outDec = new StringDecoder("utf8");
        const errDec = new StringDecoder("utf8");
        c.exec(cmd, (e, stream) => {
          if (e) return done(reject, e, true);
          stream.on("data", (d) => (out = (out + outDec.write(d)).slice(-1_000_000)));
          stream.stderr.on("data", (d) => (err = (err + errDec.write(d)).slice(-1_000_000)));
          stream.on("error", (se) => done(reject, se, true));
          stream.on("close", (code) => {
            out = (out + outDec.end()).slice(-1_000_000);
            err = (err + errDec.end()).slice(-1_000_000);
            done(resolve, { out, err, code: code ?? 0 });
          });
        });
      } catch (e) {
        done(reject, e, true);
      }
    });
    c.on("error", (e) => {
      const text =
        e.level === "client-authentication" ? "the user name, password or key is wrong" : e.code === "ECONNREFUSED" ? `nothing answers on port ${port}` : e.code === "ENOTFOUND" ? "the host wasn't found" : e.message;
      done(reject, new Error(`SSH to ${host}: ${text}`), true);
    });
    c.on("close", () => done(reject, new Error(`SSH to ${host}: connection closed before finishing`), true));
    c.connect({
      host,
      port,
      username: login.user || undefined,
      password: key ? undefined : password,
      privateKey: key || undefined,
      passphrase: key ? password : undefined,
      readyTimeout: Math.min(15000, timeoutMs),
      hostHash: "sha256",
      hostVerifier: (hash) => {
        seen = hash;
        if (remembered && remembered !== hash) {
          ctx.log.error(`SSH to ${host}: the server's key isn't the one it had before. If you replaced the server, delete the stored value hostkey:${host}:${port} (ns xc.server).`);
          return false;
        }
        return true;
      },
    });
  });
}

const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
const gb = (b) => `${(b / 1024 ** 3).toFixed(1)} GB`;

function summary(u) {
  const days = Math.floor(u.uptime / 86400);
  const hours = Math.floor((u.uptime % 86400) / 3600);
  return `CPU ${u.cpu} % · RAM ${u.memory} % (${gb(u.memoryUsed)} of ${gb(u.memoryTotal)}) · Disk ${u.disk} % (${gb(u.diskUsed)} of ${gb(u.diskTotal)}) · up ${days} d ${hours} h`;
}

async function here(dataDir) {
  const os = require("os");
  const fs = require("fs");
  const path = require("path");
  const times = () => os.cpus().map((c) => c.times).reduce((a, t) => ({ idle: a.idle + t.idle, all: a.all + t.user + t.nice + t.sys + t.idle + t.irq }), { idle: 0, all: 0 });
  const a = times();
  await new Promise((r) => setTimeout(r, 500));
  const b = times();
  const busy = b.all - a.all > 0 ? 1 - (b.idle - a.idle) / (b.all - a.all) : 0;
  // The disk the data folder is on (or will be: the nearest folder that's there).
  let diskTotal = 0;
  let diskFree = 0;
  if (typeof fs.statfsSync === "function") {
    try {
      let dir = dataDir || process.cwd();
      while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
      const disk = fs.statfsSync(dir);
      diskTotal = disk.blocks * disk.bsize;
      diskFree = disk.bavail * disk.bsize;
    } catch {}
  }
  const memoryTotal = os.totalmem();
  const memoryUsed = memoryTotal - os.freemem();
  return { cpu: Math.round(busy * 1000) / 10, memoryUsed, memoryTotal, diskUsed: Math.max(0, diskTotal - diskFree), diskTotal, uptime: Math.round(os.uptime()) };
}

/** The same over SSH, from /proc, free and df (Linux). */
const SSH_COMMAND = "head -1 /proc/stat; sleep 0.5; head -1 /proc/stat; free -b | grep -i '^mem'; df -B1 -P / | tail -1; cat /proc/uptime";

function parseSsh(out) {
  const lines = String(out ?? "")
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 5) {
    throw new Error("Could not read server usage from SSH output (expected GNU/Linux /proc/stat, free and df output)");
  }
  let idx = 0;
  if (!/^cpu\s/.test(lines[0])) {
    const found = lines.findIndex((l, i) => /^cpu\s/.test(l) && i + 4 < lines.length && /^cpu\s/.test(lines[i + 1]));
    if (found === -1) {
      throw new Error("Could not read server usage from SSH output (expected GNU/Linux /proc/stat, free and df output)");
    }
    idx = found;
  }
  const slice = lines.slice(idx, idx + 5);
  if (slice.length < 5 || !/^cpu\s/.test(slice[0]) || !/^cpu\s/.test(slice[1])) {
    throw new Error("Could not read CPU usage from SSH output (expected Linux /proc/stat)");
  }
  const cpu = (l) => {
    const n = l.split(/\s+/).slice(1).map(Number);
    if (n.length < 4 || n.some((x) => !Number.isFinite(x))) return null;
    return { idle: n[3] + (n[4] || 0), all: n.reduce((s, x) => s + x, 0) };
  };
  const [a, b] = [cpu(slice[0]), cpu(slice[1])];
  if (!a || !b) throw new Error("Could not read CPU numbers from SSH output");
  const busy = b.all - a.all > 0 ? 1 - (b.idle - a.idle) / (b.all - a.all) : 0;
  const mem = slice[2].split(/\s+/).map(Number);
  // free: total used free shared buff/cache available; "used" by what's left available.
  const memoryTotal = mem[1];
  const memoryUsed = Number.isFinite(mem[6]) ? memoryTotal - mem[6] : mem[2];
  const df = slice[3].split(/\s+/);
  const diskTotal = Number(df[1]);
  const diskUsed = Number(df[2]);
  const uptime = Math.round(Number(slice[4].split(/\s+/)[0]));
  if (
    !Number.isFinite(busy) ||
    !Number.isFinite(memoryTotal) ||
    !Number.isFinite(memoryUsed) ||
    !Number.isFinite(diskTotal) ||
    !Number.isFinite(diskUsed) ||
    !Number.isFinite(uptime)
  ) {
    throw new Error("Could not read memory, disk or uptime from SSH output (non-GNU Linux such as Alpine/BusyBox or unexpected MOTD output)");
  }
  return {
    cpu: Math.max(0, Math.min(100, Math.round(busy * 1000) / 10)),
    memoryUsed: Math.max(0, memoryUsed),
    memoryTotal: Math.max(0, memoryTotal),
    diskUsed: Math.max(0, diskUsed),
    diskTotal: Math.max(0, diskTotal),
    uptime: Math.max(0, uptime),
  };
}

module.exports = {
  id: "server.server_usage",
  kind: "action",
  info: {
    name: "Server Usage",
    description: "How busy a computer is: CPU, memory, disk and how long it's been up. The one the bot runs on, or an SSH server (Linux).",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "servertools",
    aliases: ["CPU", "RAM", "Disk space", "Uptime", "Server stats", "System info"],
    tags: ["cpu", "ram", "memory", "disk", "uptime", "server", "stats", "load"],
  },
  look: {
    icon: "terminal",
  },
  requires: {
    dependencies: { ssh2: "^1.17.0" },
  },
  fields: {
    where: { type: "select", pin: false, default: "here", choices: WHERE, description: "Which computer. An SSH server needs Server tools allowed in Bot › Settings, one given here its own switch there too." },
    host: { type: "text", default: "", show: { where: ["given"] }, placeholder: "server.example.com", description: "The SSH server's address." },
    port: { type: "number", default: 22, min: 1, max: 65535, show: { where: ["given"] } },
    user: { type: "text", default: "", show: { where: ["given"] }, placeholder: "bot" },
    password: { type: "text", pin: "only", show: { where: ["given"] }, description: "Connect it from a command's option or a form (only the bot sees those): typed into a block, it would be saved in the project file. With a key, the key's passphrase." },
    key: { type: "text", pin: "only", show: { where: ["given"] }, label: "Private key", description: "The whole private key, instead of a password. Connected, like the password." },
  },
  outputs: {
    cpu: { type: "number", description: "How busy the processor is, in %." },
    memory: { type: "number", description: "Memory in use, in %." },
    disk: { type: "number", description: "Disk space in use, in %." },
    memoryUsed: { type: "number", description: "Memory in use, in bytes." },
    memoryTotal: { type: "number", description: "All memory, in bytes." },
    diskUsed: { type: "number", description: "Disk space in use, in bytes." },
    diskTotal: { type: "number", description: "All disk space, in bytes." },
    uptime: { type: "number", description: "Seconds since it started." },
    text: { type: "text", description: "All of it in one line: CPU 12 % · RAM 41 % (3.2 GB of 7.8 GB) · …" },
  },
  async run({ fields, ctx }) {
    let u;
    if (fields.where === "ssh" || fields.where === "given") {
      allowed(ctx);
      const r = await sshRun(ctx, sshLogin(ctx, fields, fields.where === "given"), SSH_COMMAND, 20000);
      if (r.code !== 0) throw new Error(`The server didn't answer the usage commands (is it Linux?): ${r.err.trim()}`);
      u = parseSsh(r.out);
    } else {
      u = await here(ctx.runtime.dataDir);
    }
    const out = { ...u, memory: pct(u.memoryUsed, u.memoryTotal), disk: pct(u.diskUsed, u.diskTotal) };
    return { ...out, text: summary(out) };
  },

  // For tests.
  parseSsh,
  SSH_COMMAND,
};
