const TYPES = { string: "Options you list", user: "Users", role: "Roles", channel: "Channels", mentionable: "Users and roles" };

/** "value | Label | description | emoji" lines; a line with only a label uses it as the value too. */
function parseOptions(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [a, b, description, emoji] = line.split("|").map((s) => s.trim());
      const value = a || b || "";
      const label = b || a || "";
      return { value, label, description: description || undefined, emoji: emoji || undefined };
    })
    .filter((o) => o.label && o.value);
}

module.exports = {
  id: "discord.select_menu",
  kind: "value",
  info: {
    name: "Select Menu",
    description: "A dropdown to attach to a message. Picks arrive at Select Menu Used with the same custom id.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "components",
    aliases: ["Dropdown"],
    tags: ["dropdown", "component", "choose", "roles menu"],
  },
  look: {
    icon: "pointer",
  },
  fields: {
    menuType: { type: "select", pin: false, default: "string", label: "Choose from", choices: TYPES, description: "What people pick: options you list, or users, roles or channels of the server." },
    customId: { type: "text", default: "my-menu", customIdOf: "select", label: "Custom id", description: "Identifies the menu in Select Menu Used." },
    options: { type: "textarea", default: "red | Red\nblue | Blue", show: { menuType: ["string"] }, description: "One option per line: value | Label | description | emoji. Only a label is fine too." },
    items: { type: "list<any>", pin: "only", multi: true, show: { menuType: ["string"] }, description: "More options from a list: texts, or objects with label, value and description." },
    placeholder: { type: "text", default: "Choose …", description: "Shown before anything is picked." },
    min: { type: "number", default: 1, min: 0, max: 25, step: 1, label: "Pick at least", advanced: true, description: "The fewest picks allowed (0 makes it optional)." },
    max: { type: "number", default: 1, min: 1, max: 25, step: 1, label: "Pick at most", advanced: true, description: "The most picks allowed." },
    disabled: { type: "boolean", default: false, advanced: true, description: "Shown grayed out." },
  },
  outputs: {
    menu: { type: "discord.component", description: "Connect to Send Message › Components." },
  },
  run({ fields: f, ctx }) {
    const d = require("discord.js");
    const clamp = ctx?.discord?.helpers?.clampInt || ((v, lo, hi, fb) => {
      const n = v === "" || v == null || typeof v === "boolean" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : fb;
    });
    const Builder = { user: d.UserSelectMenuBuilder, role: d.RoleSelectMenuBuilder, channel: d.ChannelSelectMenuBuilder, mentionable: d.MentionableSelectMenuBuilder }[f.menuType] || d.StringSelectMenuBuilder;
    const customId = String(f.customId ?? "").trim() || "menu";
    const menu = new Builder().setCustomId([...customId].slice(0, 100).join("")).setDisabled(Boolean(f.disabled));
    const placeholder = String(f.placeholder ?? "").trim();
    if (placeholder) menu.setPlaceholder([...placeholder].slice(0, 150).join(""));
    let count = 25;
    if (Builder === d.StringSelectMenuBuilder) {
      const rawItems = Array.isArray(f.items) ? f.items : f.items == null ? [] : [f.items];
      const extra = rawItems
        .flat(2)
        .filter((x) => x != null)
        .map((x) => {
          if (typeof x === "object") {
            const rawVal = x.value ?? x.label;
            const rawLabel = x.label ?? x.value;
            if (rawVal == null || rawLabel == null) return null;
            return { value: String(rawVal).trim(), label: String(rawLabel).trim(), description: x.description, emoji: x.emoji };
          }
          const s = String(x).trim();
          return s ? { value: s, label: s } : null;
        })
        .filter((o) => o && o.label && o.value);

      const seen = new Set();
      const options = [];
      for (const o of [...parseOptions(f.options), ...extra]) {
        const label = [...String(o.label).trim()].slice(0, 100).join("");
        const value = [...String(o.value).trim()].slice(0, 100).join("");
        if (!label || !value || seen.has(value)) continue;
        seen.add(value);
        const out = { label, value };
        const desc = String(o.description ?? "").trim();
        if (desc) out.description = [...desc].slice(0, 100).join("");
        const emoji = String(o.emoji ?? "").trim();
        if (emoji) out.emoji = emoji;
        options.push(out);
        if (options.length >= 25) break;
      }
      if (!options.length) throw new Error("A select menu needs at least one option");
      menu.addOptions(options);
      count = options.length;
    }
    const max = clamp(f.max, 1, count, 1);
    const min = clamp(f.min, 0, max, 1);
    menu.setMinValues(min).setMaxValues(max);
    return { menu };
  },
};
