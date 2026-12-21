// Git Smart HTTP (git http-backend) handler for XC Circuit Host projects.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { PROJECT } = require("./config.js");

function createGitHandler({ store, projects, addressOf, sockets, log }) {
  return function git(req, res, url) {
    const [, id, rest] = url.pathname.match(/^\/git\/([^/]+)\.git(\/.*)?$/) || [];
    const basic = /^Basic (.+)$/.exec(req.headers.authorization || "");
    const token = basic ? Buffer.from(basic[1], "base64").toString("utf8").split(":").slice(1).join(":") : "";
    const device = store.device(token);
    if (!device) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="XC Circuit Host"', "Content-Type": "text/plain" });
      return res.end("Pair this device first.\n");
    }
    if (!id || !PROJECT.test(id)) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      return res.end("A project's name is lowercase letters, digits and dashes.\n");
    }
    const repo = path.join(projects, `${id}.git`);
    if (!fs.existsSync(repo)) {
      const made = spawnSync("git", ["init", "--bare", "--initial-branch=main", repo], { encoding: "utf8" });
      if (made.status !== 0) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        return res.end("Git isn't available on this host.\n");
      }
      spawnSync("git", ["-C", repo, "config", "http.receivepack", "true"]);
    }
    const env = {
      PATH: process.env.PATH,
      GIT_PROJECT_ROOT: projects,
      GIT_HTTP_EXPORT_ALL: "1",
      REQUEST_METHOD: req.method,
      PATH_INFO: `/${id}.git${rest || ""}`,
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: req.headers["content-type"] || "",
      REMOTE_USER: device.id,
      REMOTE_ADDR: addressOf(req),
      GIT_HTTP_MAX_REQUEST_BUFFER: "100M",
    };
    if (req.headers["content-length"]) env.CONTENT_LENGTH = req.headers["content-length"];
    if (req.headers["content-encoding"]) env.HTTP_CONTENT_ENCODING = req.headers["content-encoding"];
    if (req.headers["git-protocol"]) env.GIT_PROTOCOL = req.headers["git-protocol"];
    const child = spawn("git", ["http-backend"], { env });
    req.pipe(child.stdin);
    child.stdin.on("error", () => {});
    // What Git complains about goes to the log: it is the only place that
    // says why storing a project didn't work.
    let complaint = "";
    child.stderr.on("data", (chunk) => {
      if (complaint.length < 4000) complaint += chunk.toString("utf8");
    });
    let headChunks = [];
    let sent = false;
    let arrived = false;
    let ended = false;
    req.on("aborted", () => {
      log(`Git ${req.method} ${id}.git${rest || ""}: the connection was cut before the request was complete`);
      if (!ended) child.kill("SIGTERM");
    });
    res.on("close", () => {
      if (!ended && !res.writableEnded) child.kill("SIGTERM");
    });
    // Nothing goes back before the whole request is here. Git starts its
    // answer early, and a reverse proxy that sees an answer stops sending
    // the rest of an upload and cuts the connection (Nginx does): storing
    // anything bigger than its buffers failed behind one.
    const answer = () => {
      if (!arrived || !headChunks.length) return;
      if (!sent) {
        const head = headChunks.length === 1 ? headChunks[0] : Buffer.concat(headChunks);
        const end = head.indexOf("\r\n\r\n");
        if (end < 0) {
          headChunks = [head];
          return;
        }
        const headers = {};
        let code = 200;
        for (const line of head.subarray(0, end).toString("latin1").split("\r\n")) {
          const at = line.indexOf(":");
          if (at <= 0) continue;
          const name = line.slice(0, at).trim();
          const value = line.slice(at + 1).trim();
          if (name.toLowerCase() === "status") code = parseInt(value, 10) || 200;
          else if (name) headers[name] = value;
        }
        res.writeHead(code, headers);
        res.write(head.subarray(end + 4));
        headChunks = [];
        sent = true;
      } else {
        for (const chunk of headChunks) res.write(chunk);
        headChunks = [];
      }
    };
    const finish = () => {
      if (!ended || !arrived) return;
      answer();
      if (!sent) res.writeHead(500, { "Content-Type": "text/plain" });
      res.end();
    };
    req.on("end", () => {
      arrived = true;
      answer();
      finish();
    });
    child.stdout.on("data", (chunk) => {
      if (arrived && sent) res.write(chunk);
      else {
        headChunks.push(chunk);
        answer();
      }
    });
    child.on("error", () => {
      if (!sent) res.writeHead(500, { "Content-Type": "text/plain" });
      sent = true;
      res.end("Git isn't available on this host.\n");
    });
    child.on("close", (code) => {
      if (complaint.trim() || code) log(`Git ${req.method} ${id}.git${rest || ""} ended with ${code}: ${complaint.trim() || "no message"}`);
      ended = true;
      // Git gave up before reading it all: what is still coming is let go.
      if (!arrived) req.resume();
      finish();
      // Something was stored: the other devices hear of it at once, so
      // they can fetch it without anyone pressing anything.
      if (code === 0 && req.method === "POST" && rest === "/git-receive-pack") {
        for (const other of sockets) if (other.device) other.send({ t: "project.changed", project: id, by: device.id });
      }
    });
  };
}

module.exports = { createGitHandler };
