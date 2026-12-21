const SCOPES = { run: "This run only", workspace: "This workspace", global: "Whole bot" };

module.exports = {
  id: "core.set_variable",
  kind: "action",
  info: {
    name: "Set Variable",
    description: "Remembers a value under a name until the bot stops. Use Stored Data to keep it after restarts.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "variables",
    aliases: ["Save variable"],
    tags: ["var", "remember", "temp"],
  },
  look: {
    icon: "function",
  },
  fields: {
    name: { type: "text", required: true, default: "", description: "The variable name. Connect a text to choose it while the bot runs." },
    scope: { type: "select", pin: false, default: "run", choices: SCOPES, description: "Who can read it." },
    value: { type: "any", pin: true, description: "The value to remember." },
  },
  run({ fields, ctx }) {
    const scope = fields.scope || "run";
    if (!Object.prototype.hasOwnProperty.call(SCOPES, scope) || !ctx.vars?.[scope]) {
      throw new Error(`Unknown variable scope "${scope}"`);
    }
    const name = fields.name == null ? "" : String(fields.name).trim();
    if (!name) throw new Error("Set Variable needs a variable name");
    ctx.vars[scope].set(name, fields.value);
  },
};
