const TYPES = { string: "Options you list", user: "Users", role: "Roles", channel: "Channels", mentionable: "Users and roles" };
const DEFAULT_OPTIONS = "red | Red\nblue | Blue";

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
    version: "1.2.0",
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
    options: { type: "textarea", default: DEFAULT_OPTIONS, show: { menuType: ["string"] }, description: "One option per line: value | Label | description | emoji. Only a label is fine too. Ignored when left untouched and Items is connected." },
    items: { type: "list<any>", pin: "only", multi: true, show: { menuType: ["string"] }, description: "Options from a list: texts, objects ({ label, value, description, emoji, default }), or Discord roles, channels, members or servers." },
    defaultValues: { type: "list<any>", pin: "only", multi: true, advanced: true, label: "Picked at first", show: { menuType: ["user", "role", "channel", "mentionable"] }, description: "Users, roles, channels or ids already selected when the menu opens (up to 25)." },
    labelField: { type: "text", default: "", advanced: true, label: "Label property", show: { menuType: ["string"] }, description: "Optional property name on list items for the label (e.g. title or user.username)." },
    valueField: { type: "text", default: "", advanced: true, label: "Value property", show: { menuType: ["string"] }, description: "Optional property name on list items for the value (e.g. slug or id)." },
    descriptionField: { type: "text", default: "", advanced: true, label: "Description property", show: { menuType: ["string"] }, description: "Optional property name on list items for the description." },
    emojiField: { type: "text", default: "", advanced: true, label: "Emoji property", show: { menuType: ["string"] }, description: "Optional property name on list items for the emoji." },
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
      const h = ctx?.discord?.helpers;
      const rawItems = Array.isArray(f.items) ? f.items : f.items == null ? [] : [f.items];
      const flatItems = rawItems.flat(2).filter((x) => x != null);
      const extra = h?.parseOptionsList
        ? h.parseOptionsList(flatItems, {
            max: 25,
            labelField: f.labelField,
            valueField: f.valueField,
            descriptionField: f.descriptionField,
            emojiField: f.emojiField,
          })
        : flatItems
            .map((x) => {
              if (typeof x === "object") {
                const rawLabel = x.label ?? x.name ?? x.displayName ?? x.username ?? x.value ?? x.id;
                const rawVal = x.value ?? x.id ?? x.label ?? x.name ?? x.username;
                if (rawVal == null || rawLabel == null) return null;
                return { value: String(rawVal).trim(), label: String(rawLabel).trim(), description: x.description, emoji: x.emoji, default: Boolean(x.default) };
              }
              const s = String(x).trim();
              return s ? { value: s, label: s } : null;
            })
            .filter((o) => o && o.label && o.value);

      // When Items gives options and Options still holds the untouched default placeholder, skip the placeholder.
      const untouchedDefault = extra.length > 0 && String(f.options ?? "").trim() === DEFAULT_OPTIONS && (ctx?.authored ? ctx.authored("options") : true);
      const typed = untouchedDefault ? [] : parseOptions(f.options);

      const seen = new Set();
      const options = [];
      for (const o of [...typed, ...extra]) {
        const label = [...String(o.label).trim()].slice(0, 100).join("");
        const value = [...String(o.value).trim()].slice(0, 100).join("");
        if (!label || !value || seen.has(value)) continue;
        seen.add(value);
        const out = { label, value };
        const desc = String(o.description ?? "").trim();
        if (desc) out.description = [...desc].slice(0, 100).join("");
        const emoji = String(o.emoji ?? "").trim();
        if (emoji) out.emoji = emoji;
        if (o.default) out.default = true;
        options.push(out);
        if (options.length >= 25) break;
      }
      if (!options.length) throw new Error("A select menu needs at least one option");
      menu.addOptions(options);
      count = options.length;
    } else if (f.defaultValues != null) {
      const h = ctx?.discord?.helpers;
      const defs = h?.parseDefaultValuesList ? h.parseDefaultValuesList(f.defaultValues, f.menuType) : [];
      if (defs.length) {
        if (typeof menu.setDefaultValues === "function") menu.setDefaultValues(defs);
        else if (f.menuType === "user" && typeof menu.setDefaultUsers === "function") menu.setDefaultUsers(...defs.map((x) => x.id));
        else if (f.menuType === "role" && typeof menu.setDefaultRoles === "function") menu.setDefaultRoles(...defs.map((x) => x.id));
        else if (f.menuType === "channel" && typeof menu.setDefaultChannels === "function") menu.setDefaultChannels(...defs.map((x) => x.id));
      }
    }
    const max = clamp(f.max, 1, count, 1);
    const min = clamp(f.min, 0, max, 1);
    menu.setMinValues(min).setMaxValues(max);
    return { menu };
  },
};
