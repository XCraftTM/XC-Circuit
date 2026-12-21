// Minecraft Server: whether a server is up, who's on and its message of the
// day. Java Edition answers the Server List Ping (as the game's server list
// asks), Bedrock the RakNet "unconnected ping".

const EDITIONS = { java: "Java Edition", bedrock: "Bedrock Edition" };
const MAX_TCP_BUF = 256 * 1024;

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

function isSecurityError(e) {
  return Boolean(e && !e.code && /private network|Only web addresses/i.test(String(e.message || "")));
}

function varint(n) {
  const out = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return Buffer.from(out);
}

/** A VarInt at `at` in `buf`: [value, bytes], or null when it isn't all there yet. */
function readVarint(buf, at) {
  let v = 0;
  for (let i = 0; i < 5; i++) {
    if (at + i >= buf.length) return null;
    const b = buf[at + i];
    v |= (b & 0x7f) << (7 * i);
    if (!(b & 0x80)) return [v, i + 1];
  }
  throw new Error("the server's answer isn't Minecraft's");
}

const packet = (...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([varint(body.length), body]);
};
const mcString = (s) => {
  const b = Buffer.from(s, "utf8");
  return Buffer.concat([varint(b.length), b]);
};

/** A chat component (or text) as plain text, without § colour codes. */
function chatText(c) {
  if (c == null) return "";
  if (typeof c === "string") return c.replace(/§./g, "");
  return (chatText(c.text) + (c.extra || []).map(chatText).join("")).replace(/§./g, "");
}

async function java(host, port, timeout, publicOnly, ctx) {
  const net = require("net");
  // A name without a port may have an SRV record pointing elsewhere (as the game looks for).
  if (!port) {
    try {
      const [srv] = await require("dns").promises.resolveSrv(`_minecraft._tcp.${host}`);
      if (srv && srv.name && srv.port >= 1 && srv.port <= 65535) {
        if (publicOnly) await checkPublicHost(srv.name, ctx);
        [host, port] = [srv.name, srv.port];
      }
    } catch (e) {
      if (isSecurityError(e)) throw e;
    }
  }
  port = port || 25565;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let buf = Buffer.alloc(0);
    let settled = false;
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn(v);
    };
    const fail = (e) => done(reject, e);
    socket.setTimeout(timeout, () => fail(new Error(`${host}:${port} didn't answer in ${timeout / 1000} s`)));
    socket.on("error", (e) => fail(new Error(e.code === "ECONNREFUSED" ? `nothing answers at ${host}:${port}` : e.code === "ENOTFOUND" ? `${host} wasn't found` : e.message)));
    socket.on("close", () => fail(new Error(`${host}:${port} closed the connection before answering`)));
    socket.on("connect", () => {
      const p = Buffer.alloc(2);
      p.writeUInt16BE(port);
      // Handshake (protocol -1: "any", next state 1: status), then the status request.
      socket.write(packet(varint(0), varint(-1), mcString(host), p, varint(1)));
      socket.write(packet(varint(0)));
    });
    socket.on("data", (d) => {
      if (settled) return;
      if (buf.length + d.length > MAX_TCP_BUF) return fail(new Error("the server's answer was too large"));
      buf = Buffer.concat([buf, d]);
      try {
        const len = readVarint(buf, 0);
        if (!len) return;
        if (len[0] <= 0 || len[0] > MAX_TCP_BUF) return fail(new Error("the server's answer isn't Minecraft's"));
        const packetEnd = len[1] + len[0];
        if (buf.length < packetEnd) return;
        let at = len[1];
        const id = readVarint(buf, at);
        if (!id || id[0] !== 0) return fail(new Error("the server's answer isn't Minecraft's"));
        at += id[1];
        const strLen = readVarint(buf, at);
        if (!strLen || strLen[0] < 0 || at + strLen[1] + strLen[0] > packetEnd) return fail(new Error("the server's answer isn't Minecraft's"));
        at += strLen[1];
        const status = JSON.parse(buf.subarray(at, at + strLen[0]).toString("utf8"));
        done(resolve, {
          online: true,
          players: status.players?.online ?? 0,
          max: status.players?.max ?? 0,
          names: (status.players?.sample || []).map((p) => p.name).filter((n) => n && !/§/.test(n)),
          version: chatText(status.version?.name),
          motd: chatText(status.description).trim(),
          icon: status.favicon || "",
          ms: Date.now() - started,
        });
      } catch (e) {
        fail(e);
      }
    });
  });
}

/** RakNet's "offline message" marker. */
const MAGIC = "00ffff00fefefefefdfdfdfd12345678";

async function bedrock(host, port, timeout) {
  const dgram = require("dgram");
  port = port || 19132;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(require("net").isIPv6(host) ? "udp6" : "udp4");
    let closed = false;
    let settled = false;
    const finish = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!closed) {
        closed = true;
        try {
          socket.close();
        } catch {}
      }
      fn(v);
    };
    const timer = setTimeout(() => finish(reject, new Error(`${host}:${port} didn't answer in ${timeout / 1000} s`)), timeout);
    socket.on("error", (e) => finish(reject, new Error(e.code === "ENOTFOUND" ? `${host} wasn't found` : e.message)));
    socket.on("message", (msg) => {
      try {
        if (!msg || msg.length === 0 || msg[0] !== 0x1c) return;
        if (msg.length < 35) return finish(reject, new Error("the server's answer isn't Minecraft Bedrock's"));
        // 1c, time (8), server guid (8), magic (16), length (2), MCPE;motd;protocol;version;players;max;id;motd 2;mode;…
        const strLen = msg.readUInt16BE(33);
        const text = msg.subarray(35, Math.min(msg.length, 35 + strLen)).toString("utf8");
        const f = text.split(";");
        finish(resolve, { online: true, players: Number(f[4]) || 0, max: Number(f[5]) || 0, names: [], version: f[3] || "", motd: [f[1], f[7]].filter(Boolean).join("\n").replace(/§./g, ""), icon: "", ms: Date.now() - started });
      } catch (e) {
        finish(reject, e);
      }
    });
    const ping = Buffer.alloc(33);
    ping[0] = 0x01;
    ping.writeBigInt64BE(BigInt(Date.now()), 1);
    Buffer.from(MAGIC, "hex").copy(ping, 9);
    ping.writeBigInt64BE(2n, 25);
    socket.send(ping, port, host, (e) => {
      if (e) finish(reject, new Error(e.code === "ENOTFOUND" ? `${host} wasn't found` : e.message));
    });
  });
}

function parseAddress(address) {
  const raw = String(address || "").trim().replace(/^[a-z]+:\/\//i, "").replace(/[/?#].*$/, "");
  if (!raw) throw new Error(`"${address}" isn't a server address`);
  let host;
  let port = 0;
  if (raw.startsWith("[")) {
    const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(raw);
    if (!m) throw new Error(`"${address}" isn't a server address`);
    host = m[1].trim();
    port = m[2] ? Number(m[2]) : 0;
  } else if ((raw.match(/:/g) || []).length > 1) {
    host = raw;
  } else {
    const m = /^([^:]+?)(?::(\d+))?$/.exec(raw);
    if (!m) throw new Error(`"${address}" isn't a server address`);
    host = m[1].trim();
    port = m[2] ? Number(m[2]) : 0;
  }
  if (!host) throw new Error(`"${address}" isn't a server address`);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`"${address}" has an invalid port (must be 1 to 65535)`);
  }
  return [host, port];
}

module.exports = {
  id: "server.minecraft_status",
  kind: "action",
  info: {
    name: "Minecraft Server",
    description: "Whether a Minecraft server (Java or Bedrock) is up, how many play on it (and who, for Java), its version and message of the day.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "servertools",
    aliases: ["Minecraft status", "MC server", "Players online", "Server ping"],
    tags: ["minecraft", "mc", "server", "status", "players", "online", "java", "bedrock", "ping"],
  },
  look: {
    icon: "terminal",
  },
  fields: {
    edition: { type: "select", pin: false, default: "java", choices: EDITIONS, description: "Which Minecraft." },
    address: { type: "text", default: "play.example.com", required: true, description: "The server's address, as players type it: play.example.com or 203.0.113.5:25566." },
    seconds: { type: "number", pin: false, default: 5, min: 1, max: 60, advanced: true, label: "Timeout (s)", description: "How long to wait for an answer." },
    privateOk: { type: "boolean", pin: false, default: false, advanced: true, label: "Private addresses too", description: "An address from ${…} or a wire may only go to public servers, not this computer or its network. On: anywhere, for addresses only you choose." },
  },
  outputs: {
    online: { type: "boolean", description: "Whether it answered." },
    players: { type: "number", description: "How many are on." },
    max: { type: "number", description: "How many may be." },
    names: { type: "list<text>", description: "Some of the players' names (Java, when the server shares them)." },
    version: { type: "text", description: "Its version, such as 1.21.4 (or a server software's name)." },
    motd: { type: "text", description: "Its message of the day, without colour codes." },
    icon: { type: "text", description: "Its icon, as a data: address (Java), or empty." },
    ms: { type: "number", description: "How long it took to answer, in ms." },
    error: { type: "text", description: "Why it's offline, when it is." },
  },
  async run({ fields, ctx }) {
    const [host, port] = parseAddress(fields.address);
    const rawSecs = Number(fields.seconds);
    const secs = Number.isFinite(rawSecs) && rawSecs > 0 ? Math.min(60, Math.max(1, rawSecs)) : 5;
    const timeout = secs * 1000;
    const publicOnly = typeof ctx?.authored === "function" ? !ctx.authored("address") && !fields.privateOk : false;
    if (publicOnly) {
      try {
        await checkPublicHost(host, ctx);
      } catch (e) {
        if (isSecurityError(e)) throw e;
        return { online: false, players: 0, max: 0, names: [], version: "", motd: "", icon: "", ms: 0, error: e.code === "ENOTFOUND" ? `${host} wasn't found` : e.message };
      }
    }
    try {
      return { ...(await (fields.edition === "bedrock" ? bedrock(host, port, timeout) : java(host, port, timeout, publicOnly, ctx))), error: "" };
    } catch (e) {
      if (isSecurityError(e)) throw e;
      // Offline is an answer, not an error: the flow goes on.
      return { online: false, players: 0, max: 0, names: [], version: "", motd: "", icon: "", ms: 0, error: e.message };
    }
  },
};
