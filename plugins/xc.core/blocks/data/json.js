function safeStringify(v, space) {
  if (v === undefined) return "";
  const stack = [];
  try {
    const out = JSON.stringify(
      v,
      function (_key, val) {
        if (typeof val === "bigint") return val.toString();
        if (val !== null && typeof val === "object") {
          while (stack.length && stack[stack.length - 1] !== this) stack.pop();
          if (stack.includes(val)) return "[Circular]";
          stack.push(val);
        }
        return val;
      },
      space,
    );
    return out === undefined ? "" : out;
  } catch (e) {
    throw new Error(`Could not turn that value into JSON: ${e.message}`);
  }
}

module.exports = {
  id: "core.json",
  kind: "value",
  info: {
    name: "JSON",
    description: "Turns text into an object (parse) or an object into text (stringify).",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "lists",
    aliases: ["Parse JSON", "Stringify"],
    tags: ["parse", "stringify", "object", "text"],
  },
  look: {
    icon: "database",
  },
  fields: {
    input: { type: "any", pin: true, description: "Text to parse, or a value to turn into text." },
    direction: { type: "select", pin: false, default: "parse", choices: { parse: "Text → object", stringify: "Object → text" }, description: "Turn JSON text into an object, or an object into JSON text." },
    pretty: { type: "boolean", default: true, show: { direction: ["stringify"] }, description: "Spread the text over several indented lines, easier to read." },
  },
  outputs: {
    result: { type: "any", description: "The result." },
  },
  define({ values }) {
    return { outputs: { result: { type: values.direction === "stringify" ? "text" : "any", description: "The result." } } };
  },
  run({ fields }) {
    if (fields.direction === "stringify") {
      return { result: safeStringify(fields.input, fields.pretty ? 2 : 0) };
    }
    if (typeof fields.input !== "string") return { result: fields.input };
    try {
      return { result: JSON.parse(fields.input) };
    } catch (e) {
      throw new Error(`Invalid JSON: ${e.message}`);
    }
  },
};
