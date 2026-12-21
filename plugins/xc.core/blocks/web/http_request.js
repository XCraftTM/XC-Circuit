const METHODS = { GET: "GET", POST: "POST", PUT: "PUT", PATCH: "PATCH", DELETE: "DELETE" };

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
    return out === undefined ? "null" : out;
  } catch (e) {
    throw new Error(`Could not turn the request body into JSON: ${e.message}`);
  }
}

module.exports = {
  id: "core.http_request",
  kind: "action",
  info: {
    name: "Web Request",
    description: "Calls a web address (API) and gives back the answer. Fails on HTTP errors, so wrap it in a Try Zone.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "web",
    aliases: ["Fetch", "API call", "HTTP"],
    tags: ["http", "api", "fetch", "url", "json"],
  },
  look: {
    icon: "send",
  },
  fields: {
    url: { type: "text", template: true, required: true, default: "https://", label: "URL", description: "The address. ${…} works." },
    method: { type: "select", pin: false, default: "GET", choices: METHODS, description: "GET reads, POST sends new data, PUT and PATCH change it, DELETE removes it." },
    body: { type: "any", pin: true, description: "Sent as JSON for POST, PUT and PATCH.", show: { method: ["POST", "PUT", "PATCH"] } },
    headers: { type: "textarea", pin: false, default: "", advanced: true, description: "One per line: Name: value" },
    timeoutSeconds: { type: "number", default: 15, advanced: true, label: "Timeout (s)", description: "Give up and fail when there is no answer after this many seconds." },
    maxMb: { type: "number", default: 10, min: 1, max: 500, advanced: true, label: "At most (MB)", description: "A bigger answer isn't read: the block stops with an error." },
    privateOk: { type: "boolean", pin: false, default: false, advanced: true, label: "Private addresses too", description: "An address from ${…} or a wire may only go to the public web, not this computer or its network (people could otherwise make the bot reach those). On: anywhere, for addresses only you choose." },
  },
  outputs: {
    status: { type: "number", description: "The HTTP status, such as 200." },
    data: { type: "any", description: "The answer: an object when it is JSON, otherwise text." },
  },
  async run({ fields, ctx }) {
    const url = String(fields.url ?? "").trim();
    if (!url) throw new Error("Web Request needs a URL");
    const method = Object.prototype.hasOwnProperty.call(METHODS, fields.method) ? fields.method : "GET";
    const headers = {};
    for (const line of String(fields.headers || "").split(/\r?\n/)) {
      const i = line.indexOf(":");
      if (i > 0) {
        const name = line.slice(0, i).trim().replace(/[\r\n\0]+/g, "");
        const val = line.slice(i + 1).trim().replace(/[\r\n\0]+/g, " ");
        if (name && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) headers[name] = val;
      }
    }
    const rawTimeout = Number(fields.timeoutSeconds);
    const timeoutSec = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.min(3600, Math.max(1, rawTimeout)) : 15;
    const timeoutSignal = AbortSignal.timeout(timeoutSec * 1000);
    const signal = ctx.abortSignal && typeof AbortSignal.any === "function" ? AbortSignal.any([timeoutSignal, ctx.abortSignal]) : timeoutSignal;
    const init = { method, headers, signal };
    if (["POST", "PUT", "PATCH"].includes(method) && fields.body !== undefined) {
      init.body = typeof fields.body === "string" ? fields.body : safeJson(fields.body);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/json";
      }
    }
    // An address the author typed goes anywhere; one from ${…} or a wire only to the public web.
    const publicOnly = typeof ctx.authored === "function" ? !ctx.authored("url") && !fields.privateOk : !fields.privateOk;
    const rawMax = Number(fields.maxMb);
    const maxMb = Number.isFinite(rawMax) && rawMax > 0 ? Math.min(500, Math.max(1, rawMax)) : 10;
    const { res, body } = await ctx.util.fetch(url, init, { publicOnly, maxBytes: maxMb * 1024 * 1024 });
    const text = body.toString("utf8");
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {}
    if (!res.ok) {
      const snippet = text.replace(/\s+/g, " ").trim().slice(0, 200);
      const msg = `${method} ${url} answered ${res.status}${snippet ? `: ${snippet}` : ""}`;
      throw Object.assign(new Error(msg), { code: res.status });
    }
    return { status: res.status, data };
  },
};
