const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

module.exports = {
  id: "core.get_property",
  kind: "value",
  info: {
    name: "Get Property",
    description: "Reads a property from an object, such as `username` from a user. Use dots for deeper ones: `guild.name`.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "lists",
    aliases: ["Read field"],
    tags: ["object", "field", "key", "json"],
  },
  look: {
    icon: "tag",
  },
  fields: {
    object: { type: "object", pin: "only", required: true, description: "The object to read from." },
    path: { type: "text", required: true, default: "", label: "Property", description: "The property name, such as id or guild.name. Picked from a list when the object's properties are known (Custom… for any other), or connected." },
  },
  outputs: {
    value: { type: "any", description: "The property's value." },
  },
  define({ connected }) {
    // Known objects offer their properties (Custom… for any other): an
    // object<{…}>, or a value such as a Discord user from the class catalogs.
    const shape = circuit.types.shape(connected.object) || circuit.types.members?.(connected.object);
    return shape ? { set: { path: { choices: circuit.object.keysToChoices(shape), custom: true } } } : {};
  },
  run({ fields }) {
    let v = fields.object;
    for (const k of String(fields.path ?? "").split(".").map((s) => s.trim()).filter(Boolean)) {
      if (FORBIDDEN.has(k)) return { value: undefined };
      v = v == null ? undefined : v[k];
    }
    return { value: v };
  },
};
