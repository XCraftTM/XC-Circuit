function finiteNum(v, label) {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`Random Number needs a finite number for ${label}, not "${v}"`);
    return v;
  }
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  throw new Error(`Random Number needs a finite number for ${label}`);
}

module.exports = {
  id: "core.random_number",
  kind: "value",
  info: {
    name: "Random Number",
    description: "A random number between Min and Max (both included).",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "numbers",
    aliases: ["Dice", "Random"],
    tags: ["dice", "roll", "chance"],
  },
  look: {
    icon: "hash",
  },
  pure: false,
  fields: {
    min: { type: "number", default: 1, description: "The smallest possible number." },
    max: { type: "number", default: 100, description: "The largest possible number." },
    whole: { type: "boolean", default: true, label: "Whole numbers", description: "Off gives decimals." },
  },
  outputs: {
    number: { type: "number", description: "The random number." },
  },
  run({ fields: { min, max, whole } }) {
    const a = finiteNum(min, "Min");
    const b = finiteNum(max, "Max");
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    if (whole !== false) {
      const start = Math.ceil(lo);
      const end = Math.floor(hi);
      if (start > end) throw new Error(`There is no whole number between ${lo} and ${hi}`);
      return { number: Math.floor(Math.random() * (end - start + 1)) + start };
    }
    return { number: Math.random() * (hi - lo) + lo };
  },
};
