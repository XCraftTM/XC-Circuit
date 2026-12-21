// Runs every runtime test file in runtime/test/ (except this runner itself).
// Auto-discovery ensures new tests (such as security/SSRF or SDK parity tests)
// are never accidentally omitted from CI or release checks.
//
// Usage:
//   node runtime/test/run.js                  # run all tests
//   node runtime/test/run.js web_guard smoke  # run tests matching any substring
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const dir = __dirname;
const filters = process.argv.slice(2).map((s) => s.toLowerCase());
const files = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".js") && f !== "run.js")
  .sort()
  .filter((f) => !filters.length || filters.some((q) => f.toLowerCase().includes(q)));

if (!files.length) {
  console.error("No runtime test files matched.");
  process.exit(1);
}

const started = Date.now();
const failed = [];
for (const file of files) {
  const t0 = Date.now();
  process.stdout.write(`==> ${file}\n`);
  const res = spawnSync(process.execPath, [path.join(dir, file)], {
    cwd: path.join(dir, "..", ".."),
    stdio: ["ignore", "inherit", "inherit"],
    env: process.env,
  });
  const ms = Date.now() - t0;
  if (res.error) {
    console.error(`FAIL ${file} (${ms} ms): ${res.error.message}`);
    failed.push(file);
  } else if (res.status !== 0) {
    console.error(`FAIL ${file} (${ms} ms): exit ${res.status}`);
    failed.push(file);
  }
}

const totalMs = Date.now() - started;
if (failed.length) {
  console.error(`\n${failed.length}/${files.length} runtime tests failed in ${totalMs} ms:\n  - ${failed.join("\n  - ")}`);
  process.exit(1);
}
console.log(`\nAll ${files.length} runtime tests passed in ${totalMs} ms.`);
