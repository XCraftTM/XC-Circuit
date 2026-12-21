module.exports = {
  id: "discord.respond_autocomplete",
  kind: "action",
  info: {
    name: "Respond to Autocomplete",
    description: "Shows suggestions while someone types into an autocomplete option. Up to 25.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "commands",
    aliases: ["Send suggestions"],
    tags: ["suggest", "search"],
  },
  look: {
    icon: "slash",
  },
  fields: {
    interaction: { type: "discord.interaction", pin: "only", required: true, description: "From the Autocomplete event." },
    suggestions: { type: "textarea", default: "", description: "Suggestions, one per line: value | Label, or only a label." },
    items: { type: "list<any>", pin: "only", multi: true, description: "More suggestions from a list: texts, or objects with name (or label) and value." },
    filter: { type: "boolean", default: true, label: "Only matching", description: "Keep only suggestions containing what was typed." },
  },
  async run({ fields: f, ctx }) {
    const interaction = f.interaction;
    if (!interaction || typeof interaction !== "object") throw new Error("Connect an interaction from the Autocomplete event");
    if ((typeof interaction.isAutocomplete === "function" && !interaction.isAutocomplete()) || typeof interaction.respond !== "function") {
      throw new Error("Respond to Autocomplete only works with an interaction from the Autocomplete event");
    }
    if (interaction.responded) return;
    const rawFocused = typeof interaction.options?.getFocused === "function" ? interaction.options.getFocused(true) : "";
    const focusedObj = rawFocused && typeof rawFocused === "object" ? rawFocused : { value: rawFocused, type: 3 };
    const typed = String(focusedObj.value ?? "").toLowerCase();
    const isInteger = focusedObj.type === 4;
    const isNumber = isInteger || focusedObj.type === 10;

    const lines = String(f.suggestions || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const parts = l.split("|").map((s) => s.trim());
        const value = parts[0] || parts[1] || "";
        const name = parts[1] || parts[0] || "";
        return { name, value };
      })
      .filter((c) => c.name && c.value !== "");

    const extra = (f.items || [])
      .flat(2)
      .filter((x) => x != null)
      .map((x) => {
        if (typeof x === "object") {
          const rawName = x.name ?? x.label ?? x.value;
          const rawValue = x.value ?? x.name ?? x.label;
          if (rawName == null || rawValue == null) return null;
          return { name: String(rawName).trim(), value: rawValue };
        }
        const s = String(x).trim();
        return s ? { name: s, value: x } : null;
      })
      .filter((c) => c && c.name && String(c.value).trim() !== "");

    let all = [...lines, ...extra];
    if (f.filter && typed) {
      all = all.filter((c) => c.name.toLowerCase().includes(typed) || String(c.value).toLowerCase().includes(typed));
    }

    const choices = [];
    for (const c of all) {
      const name = [...c.name].slice(0, 100).join("");
      if (!name) continue;
      if (isNumber) {
        const n = Number(c.value);
        if (!Number.isFinite(n)) continue;
        choices.push({ name, value: isInteger ? Math.trunc(n) : n });
      } else {
        const val = [...String(c.value)].slice(0, 100).join("");
        if (!val) continue;
        choices.push({ name, value: val });
      }
      if (choices.length >= 25) break;
    }
    await interaction.respond(choices);
  },
};
