const OPS = { add: "+ Add", subtract: "- Subtract", multiply: "× Multiply", divide: "÷ Divide", modulo: "% Remainder", power: "^ Power" };

function finiteNum(v, label) {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`Math needs a finite number for ${label}, not "${v}"`);
    return v;
  }
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  throw new Error(`Math needs a finite number for ${label}`);
}

module.exports = {
  id: "core.math",
  kind: "value",
  info: {
    name: "Math",
    description: "Calculates with two numbers.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "numbers",
    aliases: ["Calculate", "Add", "Multiply"],
  },
  look: {
    icon: "hash",
  },
  fields: {
    a: { type: "number", default: 0, description: "The first number." },
    op: { type: "select", default: "add", pin: false, choices: OPS, label: "Operation", description: "What to do with the two numbers." },
    b: { type: "number", default: 0, description: "The second number." },
  },
  outputs: {
    result: { type: "number", description: "The result." },
  },
  run({ fields: { a, op, b } }) {
    const x = finiteNum(a, "A");
    const y = finiteNum(b, "B");
    let result;
    switch (op) {
      case "add":
        result = x + y;
        break;
      case "subtract":
        result = x - y;
        break;
      case "multiply":
        result = x * y;
        break;
      case "divide":
        if (y === 0) throw new Error("Cannot divide by 0");
        result = x / y;
        break;
      case "modulo":
        if (y === 0) throw new Error("Cannot find remainder when dividing by 0");
        result = x % y;
        break;
      case "power":
        result = x ** y;
        break;
      default:
        throw new Error(`Unknown math operation "${op}"`);
    }
    if (!Number.isFinite(result)) throw new Error(`${op} of ${x} and ${y} is not a finite number`);
    return { result };
  },
};
