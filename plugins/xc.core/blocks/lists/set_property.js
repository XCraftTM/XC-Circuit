const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

function shallowClone(v) {
  if (Array.isArray(v)) return [...v];
  if (v && typeof v === "object") return { ...v };
  return {};
}

module.exports = {
  id: "core.set_property",
  kind: "value",
  info: {
    name: "Set Property",
    description: "A copy of an object with one property set (or removed). Dots reach deeper: settings.color.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "lists",
    aliases: ["Change field"],
    tags: ["object", "assign", "update", "json"],
  },
  look: {
    icon: "function",
  },
  fields: {
    object: { type: "object", pin: true, description: "The object (it isn't changed itself)." },
    path: { type: "text", template: false, required: true, default: "name", description: "The property, such as name or settings.color." },
    value: { type: "any", pin: true, description: "The new value. Nothing connected removes the property." },
  },
  outputs: {
    result: { type: "object", description: "The changed copy." },
  },
  run({ fields: f }) {
    const parts = String(f.path ?? "").split(".").map((p) => p.trim()).filter(Boolean);
    if (!parts.length) throw new Error("Set Property needs a property name");
    for (const p of parts) {
      if (FORBIDDEN.has(p)) throw new Error(`"${p}" can't be set as a property name`);
    }
    const root = shallowClone(f.object);
    let at = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts[i];
      const cur = Object.prototype.hasOwnProperty.call(at, p) ? at[p] : undefined;
      const next = cur && typeof cur === "object" ? shallowClone(cur) : {};
      at[p] = next;
      at = next;
    }
    const last = parts[parts.length - 1];
    if (f.value === undefined) delete at[last];
    else at[last] = f.value;
    return { result: root };
  },
};
