// Static contract linter across every bundled block in plugins/*/blocks/**.
// Catches recurring structural and bug-pattern regressions permanently in CI.
// Usage: node runtime/test/block_lint.js
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { ungroupBlock } = require("../circuit-runtime.js");

const pluginsRoot = path.join(__dirname, "..", "..", "plugins");

function walkJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (entry.isFile() && entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

/** Flattens flat or optgroup-nested `choices` ({ Group: { key: "Label" } }). */
function choiceKeys(choices) {
  const keys = new Set();
  if (!choices || typeof choices !== "object") return keys;
  if (Array.isArray(choices)) {
    for (const item of choices) {
      if (typeof item === "string") keys.add(item);
      else if (item && typeof item === "object" && "value" in item) keys.add(String(item.value));
    }
    return keys;
  }
  for (const [k, v] of Object.entries(choices)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const nested of Object.keys(v)) keys.add(nested);
    } else {
      keys.add(k);
    }
  }
  return keys;
}

const problems = [];
const seenIds = new Map();
let totalBlocks = 0;

for (const pluginDir of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
  if (!pluginDir.isDirectory()) continue;
  const pluginId = pluginDir.name;
  const blocksDir = path.join(pluginsRoot, pluginId, "blocks");
  for (const file of walkJs(blocksDir)) {
    totalBlocks++;
    const rel = path.relative(path.join(__dirname, "..", ".."), file).replace(/\\/g, "/");
    const source = fs.readFileSync(file, "utf8");
    const mod = ungroupBlock(require(file));

    // 1. Metadata & unique IDs.
    if (!mod.id || !mod.name || !mod.description) {
      problems.push(`${rel}: missing id, name or description`);
      continue;
    }
    if (seenIds.has(mod.id)) {
      problems.push(`${rel}: duplicate block id "${mod.id}" (already in ${seenIds.get(mod.id)})`);
    }
    seenIds.set(mod.id, rel);
    if (!["event", "action", "value"].includes(mod.kind)) {
      problems.push(`${rel}: invalid kind "${mod.kind}"`);
    }

    const fields = mod.fields || {};
    // Include choices added dynamically by define() (e.g. database blocks' "given" choice).
    const dynamicChoices = new Map();
    if (typeof mod.define === "function") {
      try {
        globalThis.circuit = globalThis.circuit || { itemOf: (t) => (/^list<(.+)>$/.exec(String(t || ""))?.[1] || "any"), propertiesOf: () => [] };
        const defs = Object.fromEntries(Object.entries(fields).filter(([, f]) => "default" in f).map(([k, f]) => [k, f.default]));
        const res = mod.define({ values: defs, connected: {}, project: { settings: { databases: [], allowBlockDatabases: true }, data: {} } });
        for (const [k, patch] of Object.entries(res?.set || {})) {
          if (patch?.choices) dynamicChoices.set(k, choiceKeys(patch.choices));
        }
      } catch {}
    }

    // 2. Every `show: { field: [...] }` must reference a real field and valid flattened choice.
    for (const [fkey, fdef] of Object.entries(fields)) {
      if (!fdef.type) problems.push(`${rel}: field "${fkey}" missing type`);
      if (fdef.show && typeof fdef.show === "object") {
        for (const [depKey, allowed] of Object.entries(fdef.show)) {
          const dep = fields[depKey];
          if (!dep) {
            problems.push(`${rel}: field "${fkey}".show references unknown field "${depKey}"`);
            continue;
          }
          if ((dep.choices || dynamicChoices.has(depKey)) && Array.isArray(allowed)) {
            const valid = new Set([...choiceKeys(dep.choices), ...(dynamicChoices.get(depKey) || [])]);
            for (const val of allowed) {
              if (!valid.has(String(val))) {
                problems.push(`${rel}: field "${fkey}".show.${depKey} references unknown choice "${val}"`);
              }
            }
          }
        }
      }
      // 3. `select` defaults should exist in flattened choices when non-empty.
      if (fdef.type === "select" && fdef.choices && fdef.default != null && fdef.default !== "") {
        const valid = choiceKeys(fdef.choices);
        if (valid.size > 0 && !valid.has(String(fdef.default))) {
          problems.push(`${rel}: field "${fkey}" default "${fdef.default}" is not in choices`);
        }
      }
    }

    // 4. `requires.permissions` conditional keys must reference real fields & flattened choice keys.
    const perms = mod.permissions;
    if (perms && typeof perms === "object" && !Array.isArray(perms)) {
      for (const [depKey, byVal] of Object.entries(perms)) {
        const dep = fields[depKey];
        if (!dep) {
          problems.push(`${rel}: requires.permissions references unknown field "${depKey}"`);
          continue;
        }
        const valid = choiceKeys(dep.choices);
        for (const val of Object.keys(byVal || {})) {
          if (valid.size > 0 && !valid.has(val)) {
            problems.push(`${rel}: requires.permissions.${depKey} references unknown/optgroup choice "${val}"`);
          }
        }
      }
    }

    // 5. Stored-data blocks with `scope: "member"` must declare a `server` field and never pass 1 arg to `ctx.store.member(...)`.
    if (fields.scope?.choices && choiceKeys(fields.scope.choices).has("member")) {
      if (!fields.server) {
        problems.push(`${rel}: supports scope "member" but is missing a "server" field`);
      }
      if (/ctx\.store\.member\(\s*[^,)]+\s*\)/.test(source)) {
        problems.push(`${rel}: calls ctx.store.member() with only 1 argument (needs server and target)`);
      }
    }

    // 6. Disallowed bug-prone patterns across all plugins.
    if (/\bstructuredClone\s*\(/.test(source)) {
      problems.push(`${rel}: uses structuredClone() which throws DataCloneError on Discord/Fluxer objects`);
    }
    if (/\bMath\.floor\(\s*(?:f|fields)\.\w+\s*\|\|/.test(source)) {
      problems.push(`${rel}: Math.floor(f.x || default) returns NaN on non-numeric strings — parse Number() and check Number.isFinite()`);
    }
    if (/\bsetInterval\s*\(/.test(source)) {
      problems.push(`${rel}: uses raw setInterval() which overflows >24.8 days into a 1 ms flood — use chunked setTimeout / ctx.util.safeInterval`);
    }

    // 7. Discord-specific invariants.
    if (pluginId === "xc.discord") {
      if (/\bephemeral\s*:\s*true\b/.test(source)) {
        problems.push(`${rel}: uses deprecated ephemeral: true (use flags: ["Ephemeral"])`);
      }
      if (/\bfetchReply\s*:\s*true\b/.test(source)) {
        problems.push(`${rel}: uses deprecated fetchReply: true (use withResponse: true)`);
      }
      if (/\bopts\.roleIds\b/.test(source)) {
        problems.push(`${rel}: sets opts.roleIds (discord.js expects opts.roles)`);
      }
      // Any Discord block reading `.voice.` on a member must declare GuildVoiceStates intent.
      if (/\.\s*voice\s*\??\.\s*(?:channel|channelId|setChannel|setMute|setDeaf|disconnect|suppress)\b/.test(source)) {
        const intents = mod.intents || [];
        if (!intents.includes("GuildVoiceStates")) {
          problems.push(`${rel}: reads member.voice.* without declaring "GuildVoiceStates" in requires.intents`);
        }
      }
    }

    // 8. Fluxer-specific invariants.
    if (pluginId === "xc.fluxer") {
      if (/(?:before|member|after|m)\??\.nickname\b/.test(source) && !/(?:before|member|after|m)\??\.nick\b/.test(source)) {
        problems.push(`${rel}: reads .nickname without .nick (@fluxerjs/core uses .nick)`);
      }
    }
  }
}

assert.ok(totalBlocks >= 280, `Expected >= 280 blocks, found ${totalBlocks}`);
if (problems.length) {
  console.error(`block_lint found ${problems.length} issue(s):\n` + problems.map((p) => `  - ${p}`).join("\n"));
  process.exit(1);
}
console.log(`${totalBlocks} blocks linted across all plugins\nblock lint test passed`);
