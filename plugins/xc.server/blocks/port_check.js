function isPrivateIp(ip) {
  const net = require("net");
  let a = String(ip).toLowerCase();
  if (a.startsWith("[") && a.endsWith("]")) a = a.slice(1, -1);
  if (net.isIPv4(a)) {
    const [p, q] = a.split(".").map(Number);
    return (
      p === 0 || p === 10 || p === 127 || (p === 100 && q >= 64 && q <= 127) || (p === 169 && q === 254) || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 198 && (q === 18 || q === 19)) || p >= 224
    );
  }
  if (net.isIPv6(a)) {
    const noZone = a.split("%")[0];
    if (noZone === "::" || noZone === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(noZone);
    if (mapped) return isPrivateIp(mapped[1]);
    if (/^(fc|fd|fe[89ab]|ff)/i.test(noZone)) return true;
    return false;
  }
  return true;
}

async function checkPublicHost(host, ctx) {
  const net = require("net");
  const clean = String(host).replace(/^\[|\]$/g, "");
  if (typeof ctx?.util?.checkPublic === "function") {
    const bracketed = net.isIPv6(clean) ? `[${clean}]` : clean;
    await ctx.util.checkPublic(`http://${bracketed}/`);
    return;
  }
  const records = net.isIP(clean)
    ? [{ address: clean, family: net.isIP(clean) }]
    : await require("dns").promises.lookup(clean, { all: true, verbatim: true });
  if (!records.length || records.some((r) => isPrivateIp(r.address))) {
    throw new Error(`${clean} is this computer or a private network; an address from what people type may only go to public servers. (Allow it with the block's Private addresses too.)`);
  }
}

function parseHost(raw) {
  let s = String(raw ?? "").trim().replace(/^[a-z]+:\/\//i, "");
  s = s.split(/[/?#]/)[0];
  if (!s) return "";
  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    return end > 1 ? s.slice(1, end).trim() : "";
  }
  if ((s.match(/:/g) || []).length > 1) return s;
  return s.split(":")[0].trim();
}

module.exports = {
  id: "server.port_check",
  kind: "action",
  info: {
    name: "Port Check",
    description: "Whether a server answers on a port (a website, a game server, a database), and how fast.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "servertools",
    aliases: ["Is it up", "Ping", "Server online", "Uptime check"],
    tags: ["ping", "port", "online", "up", "down", "server", "check", "tcp"],
  },
  look: {
    icon: "terminal",
  },
  fields: {
    host: { type: "text", default: "example.com", required: true, description: "The server's name or address." },
    port: { type: "number", default: 443, min: 1, max: 65535, description: "The port: 443 for websites, 25565 for Minecraft, 22 for SSH …" },
    seconds: { type: "number", pin: false, default: 5, min: 1, max: 60, advanced: true, label: "Timeout (s)" },
    privateOk: { type: "boolean", pin: false, default: false, advanced: true, label: "Private addresses too", description: "An address from ${…} or a wire may only go to public servers, not this computer or its network. On: anywhere, for addresses only you choose." },
  },
  outputs: {
    open: { type: "boolean", description: "Whether it answered." },
    ms: { type: "number", description: "How long connecting took, in ms." },
    error: { type: "text", description: "Why not, when it didn't: refused, not found, no answer." },
  },
  async run({ fields, ctx }) {
    const net = require("net");
    const host = parseHost(fields.host);
    if (!host) throw new Error("Port Check needs a host address");
    const rawPort = fields.port;
    const port = rawPort === null || rawPort === undefined || rawPort === "" || typeof rawPort === "boolean" || typeof rawPort === "object" ? NaN : Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { open: false, ms: 0, error: "invalid port" };
    }
    const rawSecs = Number(fields.seconds);
    const secs = Number.isFinite(rawSecs) && rawSecs > 0 ? Math.min(60, Math.max(1, rawSecs)) : 5;
    const publicOnly = typeof ctx?.authored === "function" ? !ctx.authored("host") && !fields.privateOk : false;
    if (publicOnly) {
      try {
        await checkPublicHost(host, ctx);
      } catch (e) {
        if (e && (e.code === "ENOTFOUND" || e.code === "EAI_NONAME")) {
          return { open: false, ms: 0, error: "not found" };
        }
        throw e;
      }
    }
    const started = Date.now();
    return new Promise((resolve) => {
      let settled = false;
      const socket = net.connect({ host, port });
      const done = (open, error = "") => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve({ open, ms: open ? Date.now() - started : 0, error });
      };
      socket.setTimeout(secs * 1000, () => done(false, "no answer"));
      socket.on("connect", () => done(true));
      socket.on("error", (e) => done(false, e.code === "ECONNREFUSED" ? "refused" : e.code === "ENOTFOUND" ? "not found" : e.message));
    });
  },
};
