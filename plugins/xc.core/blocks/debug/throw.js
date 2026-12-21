module.exports = {
  id: "core.throw",
  kind: "action",
  info: {
    name: "Throw Error",
    description: "Stops this flow with an error. Inside a Try Zone, the zone's Error output runs.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "code",
    aliases: ["Fail", "Raise error"],
  },
  look: {
    icon: "info",
  },
  fields: {
    message: { type: "text", template: true, default: "Something went wrong", description: "The error message." },
  },
  run({ fields }) {
    const msg = fields.message == null ? "" : String(fields.message).trim();
    throw new Error(msg || "Something went wrong");
  },
};
