const LEVELS = { info: "Info", success: "Success", warn: "Warning", error: "Error", debug: "Debug" };

function formatMessage(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "Invalid Date" : v.toISOString();
  if (typeof v === "object") {
    try {
      const stack = [];
      const json = JSON.stringify(v, function (_k, val) {
        if (typeof val === "bigint") return val.toString();
        if (val !== null && typeof val === "object") {
          while (stack.length && stack[stack.length - 1] !== this) stack.pop();
          if (stack.includes(val)) return "[Circular]";
          stack.push(val);
        }
        return val;
      });
      if (json !== undefined) return json;
    } catch {}
  }
  try {
    return String(v);
  } catch {
    return "[object]";
  }
}

module.exports = {
  id: "core.log",
  kind: "action",
  info: {
    name: "Log",
    description: "Writes a line to the Console panel. ${…} holds JavaScript, such as ${user.username}.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "code",
    aliases: ["Print", "Console", "Debug"],
  },
  look: {
    icon: "terminal",
  },
  fields: {
    message: { type: "text", template: true, default: "", description: "What to write." },
    level: { type: "select", default: "info", pin: false, choices: LEVELS, description: "How important it is." },
  },
  run({ fields, ctx }) {
    const level = Object.prototype.hasOwnProperty.call(LEVELS, fields.level) ? fields.level : "info";
    const fn = typeof ctx.log?.[level] === "function" ? ctx.log[level] : ctx.log.info;
    fn(formatMessage(fields.message));
  },
};
