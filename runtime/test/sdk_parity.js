// Verifies that @xc-circuit/sdk TypeScript definitions stay in 100% parity
// with the editor script prelude (xc.*, ui.*) and runtime block ctx.*.
// Usage: node runtime/test/sdk_parity.js
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..", "..");
const prelude = fs.readFileSync(path.join(root, "crates", "circuit-editor", "src", "plugins", "script_prelude.js"), "utf8");
const editorDts = fs.readFileSync(path.join(root, "sdk", "editor.d.ts"), "utf8");
const runtimeJs = fs.readFileSync(path.join(root, "runtime", "circuit-runtime.js"), "utf8");
const indexDts = fs.readFileSync(path.join(root, "sdk", "index.d.ts"), "utf8");

/** Extracts the balanced `{ ... }` body starting at `openBraceIdx`. */
function balancedBlock(src, openBraceIdx) {
  let depth = 0;
  let inStr = null;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openBraceIdx; i < src.length; i++) {
    const c = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (c === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (c === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inStr) {
      if (c === "\\") {
        i++;
      } else if (c === inStr) {
        inStr = null;
      }
      continue;
    }
    if (c === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (c === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      inStr = c;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return src.slice(openBraceIdx + 1, i);
    }
  }
  throw new Error("Unclosed brace block");
}

/** Extracts top-level property/method identifiers from a JS object literal or TS interface body. */
function topLevelKeys(body) {
  const keys = new Set();
  let depth = 0;
  let inBlockComment = false;
  let prevEndedWithBoundary = true;
  const lines = body.split(/\r?\n/);
  for (const raw of lines) {
    let line = "";
    let inStr = null;
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      const next = raw[i + 1];
      if (inBlockComment) {
        if (c === "*" && next === "/") {
          inBlockComment = false;
          i++;
        }
        continue;
      }
      if (!inStr && c === "/" && next === "/") break;
      if (!inStr && c === "/" && next === "*") {
        inBlockComment = true;
        i++;
        continue;
      }
      if (inStr) {
        if (c === "\\") i++;
        else if (c === inStr) inStr = null;
        continue;
      }
      if (c === "'" || c === '"' || c === "`") {
        inStr = c;
        line += " ";
        continue;
      }
      line += c;
    }
    const trimmed = line.trim();
    if (depth === 0 && trimmed) {
      // Method shorthand `foo(...) {` or property `foo: ...` (skip call expressions like `add({` on a continuation line).
      const isCallContinuation = /^[A-Za-z_$][\w$]*\s*\([^)]*$/.test(trimmed) && !prevEndedWithBoundary;
      const m = !isCallContinuation && /^(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*\??\s*[:(]/.exec(trimmed);
      if (m && !["if", "for", "while", "switch", "return", "const", "let", "var", "function"].includes(m[1])) {
        keys.add(m[1]);
      }
    }
    if (trimmed) prevEndedWithBoundary = /[,;{}]$/.test(trimmed);
    for (const ch of line) {
      if (ch === "{" || ch === "(" || ch === "[") depth++;
      else if (ch === "}" || ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    }
  }
  return keys;
}

function blockAfter(src, marker) {
  const idx = src.indexOf(marker);
  assert.ok(idx >= 0, `Could not find ${marker}`);
  const open = src.indexOf("{", idx + marker.length - 1);
  return balancedBlock(src, open);
}

// 1. Editor plugin `xc` API parity
const preludeXc = topLevelKeys(blockAfter(prelude, "const xc = {"));
const dtsXc = topLevelKeys(blockAfter(editorDts, "export interface Xc {"));
const missingInEditorDts = [...preludeXc].filter((k) => !dtsXc.has(k)).sort();
const extraInEditorDts = [...dtsXc].filter((k) => !preludeXc.has(k)).sort();
assert.deepStrictEqual(missingInEditorDts, [], `sdk/editor.d.ts Xc is missing: ${missingInEditorDts.join(", ")}`);
assert.deepStrictEqual(extraInEditorDts, [], `sdk/editor.d.ts Xc declares non-existent keys: ${extraInEditorDts.join(", ")}`);

// 2. Editor plugin `ui` builder parity
const preludeUi = topLevelKeys(blockAfter(prelude, "const ui = {"));
const dtsUi = topLevelKeys(blockAfter(editorDts, "export interface Ui {"));
const missingUi = [...preludeUi].filter((k) => !dtsUi.has(k)).sort();
const extraUi = [...dtsUi].filter((k) => !preludeUi.has(k)).sort();
assert.deepStrictEqual(missingUi, [], `sdk/editor.d.ts Ui is missing: ${missingUi.join(", ")}`);
assert.deepStrictEqual(extraUi, [], `sdk/editor.d.ts Ui declares non-existent keys: ${extraUi.join(", ")}`);

// 3. Runtime block `ctx` parity
const runtimeCtx = topLevelKeys(blockAfter(runtimeJs, "const ctx = {"));
const dtsCtx = topLevelKeys(blockAfter(indexDts, "export interface Ctx {"));
const missingCtx = [...runtimeCtx].filter((k) => !dtsCtx.has(k)).sort();
assert.deepStrictEqual(missingCtx, [], `sdk/index.d.ts Ctx is missing: ${missingCtx.join(", ")}`);

console.log(`SDK parity checked: ${preludeXc.size} xc.*, ${preludeUi.size} ui.*, ${runtimeCtx.size} ctx.*`);
console.log("sdk parity test passed");
