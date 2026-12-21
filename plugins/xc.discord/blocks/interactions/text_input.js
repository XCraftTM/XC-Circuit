const STYLES = { short: "One line", paragraph: "Several lines" };

module.exports = {
  id: "discord.text_input",
  kind: "value",
  info: {
    name: "Text Input",
    description: "A box to type into, for Show Modal. Its answer comes out of Modal Submitted under its id.",
    author: "XC Team",
    deprecated: "Show Modal's Modal Builder makes the whole form, without extra blocks.",
    version: "1.1.0",
  },
  search: {
    category: "components",
    aliases: ["Form field"],
    tags: ["form", "modal", "field", "question"],
  },
  look: {
    icon: "text",
  },
  fields: {
    inputId: { type: "text", default: "answer", label: "Input id", description: "The answer's name in Modal Submitted." },
    label: { type: "text", default: "Your answer", description: "The question above the box (up to 45 characters)." },
    style: { type: "select", pin: false, default: "short", choices: STYLES, description: "One line, or a bigger box." },
    placeholder: { type: "text", default: "", description: "Gray hint text inside the empty box." },
    value: { type: "text", default: "", label: "Starts with", advanced: true, description: "Text already in the box." },
    required: { type: "boolean", default: true, description: "Whether it must be filled in." },
    min: { type: "number", default: 0, min: 0, max: 4000, step: 1, label: "At least (characters)", advanced: true, description: "0 = no minimum." },
    max: { type: "number", default: 4000, min: 1, max: 4000, step: 1, label: "At most (characters)", advanced: true, description: "Up to 4000." },
  },
  outputs: {
    input: { type: "discord.component", description: "Connect to Show Modal › Inputs." },
  },
  run({ fields: f, ctx }) {
    const { TextInputBuilder, TextInputStyle } = require("discord.js");
    const clamp = ctx?.discord?.helpers?.clampInt || ((v, lo, hi, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : fb;
    });
    const inputId = String(f.inputId ?? "").trim() || "answer";
    const label = String(f.label ?? "").trim() || "Answer";
    const max = clamp(f.max, 1, 4000, 4000);
    const min = clamp(f.min, 0, max, 0);
    const t = new TextInputBuilder()
      .setCustomId([...inputId].slice(0, 100).join(""))
      .setLabel([...label].slice(0, 45).join(""))
      .setStyle(f.style === "paragraph" ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(Boolean(f.required));
    const placeholder = String(f.placeholder ?? "").trim();
    if (placeholder) t.setPlaceholder([...placeholder].slice(0, 100).join(""));
    const value = String(f.value ?? "");
    if (value) {
      const cutVal = [...value].slice(0, max).join("");
      if ([...cutVal].length >= min) t.setValue(cutVal);
    }
    if (min > 0) t.setMinLength(min);
    t.setMaxLength(max);
    return { input: t };
  },
};
