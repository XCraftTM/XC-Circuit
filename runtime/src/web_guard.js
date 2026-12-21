// ─── Fetching what people point the bot at ──────────────────────────────────
// When the address comes from a ${…} or a wire, whoever types it decides where
// the bot connects: not this computer, its network or a cloud's metadata
// service. And nothing read from the web may be bigger than a limit.

/** Whether an IP address is somewhere only this computer or its network can reach. */
function isPrivateAddress(ip) {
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
    // By its numbers, not its text: one address is written in many ways
    // (a URL turns ::ffff:127.0.0.1 into ::ffff:7f00:1).
    const g = ipv6Groups(a);
    if (!g) return true;
    const zeros = (count) => g.slice(0, count).every((x) => x === 0);
    const inside = (hi, lo) => isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    // An IPv4 address inside it goes where that address goes: mapped
    // (::ffff:a.b.c.d, ::ffff:0:a.b.c.d), the old ::a.b.c.d (also :: and ::1), 6to4.
    if (zeros(5) && g[5] === 0xffff) return inside(g[6], g[7]);
    if (zeros(4) && g[4] === 0xffff && g[5] === 0) return inside(g[6], g[7]);
    if (zeros(6)) return inside(g[6], g[7]);
    if (g[0] === 0x2002) return inside(g[1], g[2]);
    return (
      (g[0] & 0xfe00) === 0xfc00 || // this network only (fc00::/7)
      (g[0] & 0xff80) === 0xfe80 || // this link, and the old site-local (fe80::/9)
      (g[0] & 0xff00) === 0xff00 || // multicast
      (g[0] === 0x64 && g[1] === 0xff9b) || // an IPv4 address through NAT64
      (g[0] === 0x2001 && g[1] === 0) || // Teredo
      (g[0] === 0x2001 && g[1] === 0xdb8) // documentation
    );
  }
  return true;
}

/** An IPv6 address as its 8 numbers (16 bits each), or null when it isn't one. */
function ipv6Groups(text) {
  // Without a zone ("fe80::1%eth0").
  let a = String(text).split("%")[0];
  // An IPv4 ending ("::ffff:1.2.3.4") is its last two numbers.
  const v4 = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (v4) {
    const b = v4.slice(2).map(Number);
    if (b.some((x) => x > 255)) return null;
    a = `${v4[1]}${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`;
  }
  const halves = a.split("::");
  if (halves.length > 2) return null;
  const parts = (s) => (s ? s.split(":") : []);
  const head = parts(halves[0]);
  const tail = halves.length === 2 ? parts(halves[1]) : [];
  // "::" stands for the zeros left out: at least one.
  const left = 8 - head.length - tail.length;
  if (halves.length === 2 ? left < 1 : left !== 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? left : 0).fill("0"), ...tail];
  return groups.every((x) => /^[0-9a-f]{1,4}$/.test(x)) ? groups.map((x) => parseInt(x, 16)) : null;
}

/** Throws unless every address `url`'s host has is public; returns the validated addresses. */
async function checkPublic(url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error(`Only web addresses (https://…), not ${u.protocol}`);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const net = require("net");
  const records = net.isIP(host)
    ? [{ address: host, family: net.isIP(host) }]
    : await require("dns").promises.lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some((r) => isPrivateAddress(r.address))) {
    throw new Error(`${u.host} is this computer or a private network; an address from what people type may only go to the public web. (Allow it with the block's Private addresses too.)`);
  }
  return records;
}

/** Strips sensitive headers when a redirect crosses origins. */
function stripAuthHeaders(headers) {
  if (!headers) return headers;
  const out = {};
  const entries = headers instanceof Headers ? [...headers.entries()] : Array.isArray(headers) ? headers : Object.entries(headers);
  for (const [k, v] of entries) {
    if (!/^(authorization|cookie|proxy-authorization)$/i.test(k)) out[k] = v;
  }
  return out;
}

/** Strips body-describing headers when a redirect changes POST/PUT to GET. */
function stripBodyHeaders(headers) {
  if (!headers) return headers;
  const out = {};
  const entries = headers instanceof Headers ? [...headers.entries()] : Array.isArray(headers) ? headers : Object.entries(headers);
  for (const [k, v] of entries) {
    if (!/^(content-length|content-type|content-encoding|content-language|content-location|transfer-encoding)$/i.test(k)) out[k] = v;
  }
  return out;
}

/**
 * Performs one HTTP(S) request pinned to a validated DNS lookup (eliminating
 * DNS-rebinding TOCTOU between checkPublic and the actual TCP connect).
 */
function pinnedPublicRequest(url, init, records, maxBytes) {
  const u = new URL(url);
  const net = require("net");
  const zlib = require("zlib");
  const mod = u.protocol === "https:" ? require("https") : require("http");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const mb = Math.round((maxBytes / 1024 / 1024) * 10) / 10;
  const tooBig = () => new Error(`${u.host} sent more than ${mb} MB`);
  return new Promise((resolve, reject) => {
    const picked = records[0];
    const reqHeaders = {};
    if (init.headers) {
      const entries = init.headers instanceof Headers ? [...init.headers.entries()] : Array.isArray(init.headers) ? init.headers : Object.entries(init.headers);
      for (const [k, v] of entries) reqHeaders[k] = v;
    }
    let payload = null;
    if (init.body !== undefined && init.body !== null) {
      if (typeof init.body === "string" || Buffer.isBuffer(init.body)) {
        payload = init.body;
      } else if (init.body instanceof URLSearchParams) {
        payload = init.body.toString();
        if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === "content-type")) {
          reqHeaders["content-type"] = "application/x-www-form-urlencoded;charset=UTF-8";
        }
      } else if (ArrayBuffer.isView(init.body)) {
        payload = Buffer.from(init.body.buffer, init.body.byteOffset, init.body.byteLength);
      } else if (init.body instanceof ArrayBuffer) {
        payload = Buffer.from(init.body);
      } else {
        payload = Buffer.from(String(init.body));
      }
    }
    let done = false;
    const settleReject = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    const settleResolve = (val) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    const req = mod.request(
      u,
      {
        method: init.method || "GET",
        headers: reqHeaders,
        signal: init.signal,
        // Omit TLS SNI when host is an IP literal (RFC 6066).
        servername: u.protocol === "https:" && !net.isIP(host) ? host : undefined,
        lookup: (_hostname, opts, cb) => {
          if (typeof opts === "function") return opts(null, picked.address, picked.family);
          if (opts && opts.all) return cb(null, records);
          cb(null, picked.address, picked.family);
        },
      },
      (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers || {})) {
          if (Array.isArray(v)) {
            for (const one of v) headers.append(k, one);
          } else if (v !== undefined) headers.set(k, String(v));
        }
        const status = res.statusCode || 0;
        const wrapped = { status, statusText: res.statusMessage || "", ok: status >= 200 && status < 300, headers, url };
        if (status >= 300 && status < 400 && headers.get("location")) {
          res.resume();
          return settleResolve({ res: wrapped, body: Buffer.alloc(0) });
        }
        const enc = (headers.get("content-encoding") || "").toLowerCase().trim();
        let stream = res;
        let compressed = false;
        if (enc === "gzip" || enc === "x-gzip") {
          compressed = true;
          stream = res.pipe(zlib.createGunzip());
        } else if (enc === "deflate") {
          compressed = true;
          stream = res.pipe(zlib.createInflate());
        } else if (enc === "br") {
          compressed = true;
          stream = res.pipe(zlib.createBrotliDecompress());
        }
        const fail = (err) => {
          if (stream !== res) stream.destroy();
          res.destroy();
          settleReject(err);
        };
        if (!compressed && Number(headers.get("content-length")) > maxBytes) {
          return fail(tooBig());
        }
        if (compressed) {
          let rawSize = 0;
          const rawLimit = Math.max(maxBytes * 2, maxBytes + 65536);
          res.on("data", (chunk) => {
            rawSize += chunk.length;
            if (rawSize > rawLimit) fail(tooBig());
          });
          res.on("error", fail);
        }
        const chunks = [];
        let size = 0;
        stream.on("data", (chunk) => {
          size += chunk.length;
          if (size > maxBytes) return fail(tooBig());
          chunks.push(chunk);
        });
        stream.on("end", () => settleResolve({ res: wrapped, body: Buffer.concat(chunks) }));
        stream.on("error", fail);
      },
    );
    req.on("error", settleReject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

/**
 * fetch(), guarded: with `publicOnly`, the address and every redirect must
 * be public (connected directly to the validated IP to prevent DNS rebinding);
 * the body is read up to `maxBytes` (then it fails). Resolves to { res, body }.
 */
async function guardedFetch(url, init = {}, { publicOnly = false, maxBytes = 10 * 1024 * 1024, redirects = 5 } = {}) {
  let current = String(url);
  let reqInit = init.signal ? { ...init } : { ...init, signal: AbortSignal.timeout(30_000) };
  for (let hop = 0; ; hop++) {
    let res, body;
    if (publicOnly) {
      const records = await checkPublic(current);
      const out = await pinnedPublicRequest(current, reqInit, records, maxBytes);
      res = out.res;
      body = out.body;
    } else {
      res = await fetch(current, { ...reqInit, redirect: "follow" });
    }
    const to = res.headers.get("location");
    if (publicOnly && res.status >= 300 && res.status < 400 && to) {
      await res.body?.cancel?.().catch(() => {});
      if (hop >= redirects) throw new Error(`${new URL(current).host}: too many redirects`);
      const prevOrigin = new URL(current).origin;
      const nextUrl = new URL(to, current);
      current = nextUrl.href;
      if (nextUrl.origin !== prevOrigin && reqInit.headers) {
        reqInit = { ...reqInit, headers: stripAuthHeaders(reqInit.headers) };
      }
      // A redirect turns a POST into a GET, as browsers do, stripping body headers.
      const method = (reqInit.method || "GET").toUpperCase();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== "GET" && method !== "HEAD")) {
        reqInit = {
          ...reqInit,
          method: res.status === 303 && method === "HEAD" ? "HEAD" : "GET",
          body: undefined,
          headers: stripBodyHeaders(reqInit.headers),
        };
      }
      continue;
    }
    if (publicOnly) return { res, body };
    const mb = Math.round((maxBytes / 1024 / 1024) * 10) / 10;
    const tooBig = () => new Error(`${new URL(current).host} sent more than ${mb} MB`);
    if (Number(res.headers.get("content-length")) > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      throw tooBig();
    }
    // Read in pieces, stopping past the limit (a body without a stream, as
    // some stand-ins give: whole, then checked).
    if (!res.body || typeof res.body[Symbol.asyncIterator] !== "function") {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) throw tooBig();
      return { res, body: buf };
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > maxBytes) {
        await res.body?.cancel?.().catch(() => {});
        throw tooBig();
      }
      chunks.push(chunk);
    }
    return { res, body: Buffer.concat(chunks) };
  }
}
