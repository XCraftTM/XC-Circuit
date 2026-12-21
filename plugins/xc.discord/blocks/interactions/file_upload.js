module.exports = {
  id: "discord.file_upload",
  kind: "value",
  info: {
    name: "File Upload",
    description: "A place in a form where people attach files. Put it in a Form Field (or connect it to Show Modal directly). The files arrive at Modal Submitted › Files.",
    author: "XC Team",
    deprecated: "Show Modal's Modal Builder makes the whole form, without extra blocks.",
    version: "1.2.0",
  },
  search: {
    category: "components",
    aliases: ["Upload", "Attachment", "File input", "Modal file"],
    tags: ["form", "modal", "file", "components v2"],
  },
  look: {
    icon: "folder-plus",
  },
  fields: {
    inputId: { type: "text", default: "files", label: "Input id", description: "The answer's name in Modal Submitted." },
    min: { type: "number", default: 1, min: 0, max: 10, step: 1, label: "At least (files)", description: "0 to 10." },
    max: { type: "number", default: 1, min: 1, max: 10, step: 1, label: "At most (files)", description: "1 to 10." },
    fileTypes: { type: "text", default: "", label: "Allowed file types", description: "Optional comma-separated filters (up to 10): image, video, audio, .pdf, or MIME types." },
    required: { type: "boolean", default: true, description: "Whether a file must be attached." },
  },
  outputs: {
    input: { type: "discord.component", description: "Connect to Form Field › Input, or Show Modal › Inputs." },
  },
  run({ fields: f, ctx }) {
    const { FileUploadBuilder } = require("discord.js");
    const clamp = ctx?.discord?.helpers?.clampInt || ((v, lo, hi, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : fb;
    });
    const required = Boolean(f.required);
    const max = clamp(f.max, 1, 10, 1);
    let min = clamp(f.min, 0, max, 1);
    if (required && min === 0) min = 1;
    const inputId = String(f.inputId ?? "").trim() || "files";
    const upload = new FileUploadBuilder()
      .setCustomId([...inputId].slice(0, 100).join(""))
      .setMinValues(min)
      .setMaxValues(max)
      .setRequired(required);
    const types = String(f.fileTypes || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10);
    if (types.length) {
      if (typeof upload.setFileTypes === "function") upload.setFileTypes(types);
      else if (upload.data) upload.data.file_types = types;
    }
    return { input: upload };
  },
};
