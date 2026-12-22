// Configuration, protocol constants, and IP/URL helpers for XC Circuit Host.
"use strict";

const VERSION = "0.6.0";
/// Raised when the messages below change in a way older apps can't follow.
const PROTOCOL = 1;

const PROJECT = /^[a-z0-9][a-z0-9-]{0,63}$/;

const LIMITS = {
  message: 256 * 1024, // one message of a session, as sent
  maxParts: 1024, // continuation frames in one WebSocket message
  consoleAuthSeconds: 10, // time a console socket has to present its ticket
  guests: 16, // in one room
  roomsPerAddress: 4,
  connectionsPerAddress: 32,
  vaultBlob: 64 * 1024,
  keyBlob: 8 * 1024,
  waitingKeys: 64, // per device
  codeMinutes: 10,
  keyDays: 30, // a key nobody fetched
  quietSeconds: 75, // without an answer to a ping
  hostAwaySeconds: 60, // a room waits this long for its host's connection to come back
  slowClient: 4 * 1024 * 1024, // waiting to be sent to one app: more, and it is let go
  bots: 20, // that the host runs
  botFile: 30 * 1024 * 1024, // one file of a bot
  botLines: 300, // of a bot's console kept for whoever looks later
};

function settings(env = process.env) {
  const mode = (env.XC_HOST_MODE || "full").toLowerCase();
  if (mode !== "full" && mode !== "relay") throw new Error(`XC_HOST_MODE is "${env.XC_HOST_MODE}": it must be full or relay.`);
  const port = Number(env.XC_HOST_PORT || 7421);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`XC_HOST_PORT is "${env.XC_HOST_PORT}": it must be a port number.`);
  return {
    mode,
    port,
    data: env.XC_HOST_DATA || "/data",
    trusted: (env.XC_HOST_TRUSTED_PROXY || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    relayAuth: ["1", "true", "yes"].includes(String(env.XC_HOST_RELAY_AUTH || "").trim().toLowerCase()),
  };
}

const normalizeIp = (ip) => String(ip || "").trim().replace(/^::ffff:/i, "");
const isPrivateIp = (ip) => /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd])/i.test(ip);

function makeAddressResolver(trusted) {
  const isTrustedIp = (ip) => trusted.includes(ip) || (trusted.includes("private") && isPrivateIp(ip));
  const addressOf = (req) => {
    const direct = normalizeIp(req.socket.remoteAddress);
    if (!isTrustedIp(direct)) return direct;
    const hops = String(req.headers["x-forwarded-for"] || "")
      .split(",")
      .map(normalizeIp)
      .filter(Boolean);
    for (let i = hops.length - 1; i >= 0; i--) {
      if (!isTrustedIp(hops[i])) return hops[i];
    }
    return hops[0] || direct;
  };
  return { normalizeIp, isTrustedIp, addressOf };
}

function parseUrl(req) {
  try {
    return new URL(req.url || "/", "http://host");
  } catch {
    return null;
  }
}

module.exports = { VERSION, PROTOCOL, PROJECT, LIMITS, settings, normalizeIp, isPrivateIp, makeAddressResolver, parseUrl };
