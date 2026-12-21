const SCOPES = { run: "This run only", workspace: "This workspace", global: "Whole bot" };

module.exports = {
  id: "core.get_variable",
  kind: "value",
  info: {
    name: "Get Variable",
    description: "Reads a value remembered with Set Variable.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "variables",
    aliases: ["Read variable"],
    tags: ["var", "read"],
  },
  look: {
    icon: "function",
  },
  pure: false,
  fields: {
    name: { type: "text", required: true, default: "", description: "The variable name. Connect a text to choose it while the bot runs." },
    scope: { type: "select", pin: false, default: "run", choices: SCOPES, description: "Where it was set." },
    fallback: { type: "any", advanced: true, label: "If missing", description: "Returned when the variable is not set." },
  },
  outputs: {
    value: { type: "any", description: "The value, or the fallback." },
  },
  run({ fields, ctx }) {
    const scope = fields.scope || "run";
    if (!Object.prototype.hasOwnProperty.call(SCOPES, scope) || !ctx.vars?.[scope]) {
      throw new Error(`Unknown variable scope "${scope}"`);
    }
    const name = fields.name == null ? "" : String(fields.name).trim();
    if (!name) throw new Error("Get Variable needs a variable name");
    return { value: ctx.vars[scope].get(name, fields.fallback) };
  },
};
