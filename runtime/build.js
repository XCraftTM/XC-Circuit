// Zero-dependency builder that assembles runtime/src/*.js into the single-file
// runtime/circuit-runtime.js embedded into exported bots and run by the editor.
//
// Usage:
//   node runtime/build.js          # write runtime/circuit-runtime.js
//   node runtime/build.js --check  # fail if runtime/circuit-runtime.js is out of date
"use strict";

const fs = require("fs");
const path = require("path");

const PARTS = [
  "runtime.js",
  "graph.js",
  "template.js",
  "store.js",
  "databases.js",
  "db_browser.js",
  "timers.js",
  "web_guard.js",
  "util.js",
  "cli.js",
];

const root = __dirname;
const srcDir = path.join(root, "src");
const outFile = path.join(root, "circuit-runtime.js");

function assemble() {
  const chunks = PARTS.map((name) => {
    const file = path.join(srcDir, name);
    const text = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").replace(/\n+$/, "");
    return text;
  });
  return chunks.join("\n\n") + "\n";
}

const built = assemble();
if (process.argv.includes("--check")) {
  const current = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8").replace(/\r\n/g, "\n") : "";
  if (current !== built) {
    console.error("runtime/circuit-runtime.js is out of date with runtime/src/*.js. Run: node runtime/build.js");
    process.exit(1);
  }
  console.log(`runtime/circuit-runtime.js matches runtime/src/ (${PARTS.length} modules).`);
} else {
  fs.writeFileSync(outFile, built, "utf8");
  console.log(`wrote runtime/circuit-runtime.js from ${PARTS.length} modules (${(built.length / 1024).toFixed(1)} KB).`);
}
