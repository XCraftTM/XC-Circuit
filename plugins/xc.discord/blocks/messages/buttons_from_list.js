const STYLES = {
  primary: "Blurple",
  secondary: "Grey",
  success: "Green",
  danger: "Red",
  link: "Link (opens a URL)",
};

const STYLE_MAP = { primary: 1, secondary: 2, success: 3, danger: 4, link: 5 };

module.exports = {
  id: "discord.buttons_from_list",
  kind: "value",
  info: {
    name: "Buttons from List",
    description:
      "Turns a list of texts, objects ({ label, customId/value, style, emoji, url, disabled }), or Discord roles/channels/members into up to 25 buttons. Connect to Send Message › Components (auto-packed into rows of 5) or Action Row.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "components",
    aliases: ["Dynamic buttons", "Button list", "Buttons"],
    tags: ["component", "buttons", "dynamic", "list", "row"],
  },
  look: {
    icon: "pointer",
  },
  fields: {
    items: {
      type: "list<any>",
      pin: "only",
      multi: true,
      required: true,
      description: "Texts (\"Label\" or \"value | Label | style | emoji\"), objects ({ label, custom_id/value, style, emoji, url, disabled }), or Discord roles, channels or members.",
    },
    style: {
      type: "select",
      pin: false,
      default: "primary",
      choices: STYLES,
      description: "Default button style (items that set their own style override this).",
    },
    idPrefix: {
      type: "text",
      default: "btn:",
      label: "Custom id prefix",
      show: { style: ["primary", "secondary", "success", "danger"] },
      description: "Put before each item's value (e.g. \"pick:\" + \"red\" → \"pick:red\"). Empty uses the value itself.",
    },
    emoji: {
      type: "text",
      default: "",
      advanced: true,
      description: "Default emoji for buttons that don't set one.",
    },
    disabled: {
      type: "boolean",
      default: false,
      advanced: true,
      description: "Show all generated buttons grayed out.",
    },
    labelField: {
      type: "text",
      default: "",
      advanced: true,
      label: "Label property",
      description: "Optional property name on list items for the button label (e.g. title).",
    },
    valueField: {
      type: "text",
      default: "",
      advanced: true,
      label: "Value property",
      description: "Optional property name on list items for the custom id or URL (e.g. id or slug).",
    },
  },
  outputs: {
    buttons: { type: "list<discord.component>", description: "The buttons (up to 25). Connect to Send Message › Components or Action Row." },
    count: { type: "number", description: "How many buttons were made." },
  },
  run({ fields: f, ctx }) {
    const { ButtonBuilder } = require("discord.js");
    const h = ctx?.discord?.helpers;
    const defaultStyle = STYLE_MAP[f.style] || 1;
    const idPrefix = String(f.idPrefix ?? "");
    const rawItems = Array.isArray(f.items) ? f.items : f.items == null ? [] : [f.items];
    const parsed = h?.parseButtonsList
      ? h.parseButtonsList(rawItems, {
          defaultStyle,
          idPrefix,
          defaultEmoji: f.emoji,
          disabled: Boolean(f.disabled),
          labelField: f.labelField,
          valueField: f.valueField,
          max: 25,
        })
      : rawItems
          .flat(2)
          .filter((x) => x != null && String(x).trim())
          .slice(0, 25)
          .map((x, i) => {
            if (typeof x === "object") {
              const label = String(x.label ?? x.name ?? x.value ?? x.id ?? "").trim().slice(0, 80);
              const val = String(x.custom_id ?? x.customId ?? x.value ?? x.id ?? label).trim();
              if (!label) return null;
              if (x.url || defaultStyle === 5) return { type: 2, style: 5, label, url: String(x.url ?? val) };
              const cid = (x.custom_id || x.customId ? val : `${idPrefix}${val || i + 1}`).slice(0, 100);
              return { type: 2, style: defaultStyle, label, custom_id: cid, ...(f.disabled ? { disabled: true } : {}) };
            }
            const s = String(x).trim();
            if (defaultStyle === 5) return { type: 2, style: 5, label: s.slice(0, 80), url: s };
            return { type: 2, style: defaultStyle, label: s.slice(0, 80), custom_id: `${idPrefix}${s}`.slice(0, 100), ...(f.disabled ? { disabled: true } : {}) };
          })
          .filter(Boolean);

    const buttons = parsed.map((data) => {
      const b = new ButtonBuilder(data);
      if (data.style != null && typeof b.setStyle === "function" && !b.data?.style) b.setStyle(data.style);
      if (data.label && typeof b.setLabel === "function" && !b.data?.label) b.setLabel(data.label);
      if (data.custom_id && typeof b.setCustomId === "function" && !b.data?.custom_id) b.setCustomId(data.custom_id);
      if (data.url && typeof b.setURL === "function" && !b.data?.url) b.setURL(data.url);
      if (data.emoji && typeof b.setEmoji === "function" && !b.data?.emoji) b.setEmoji(data.emoji);
      if (data.disabled && typeof b.setDisabled === "function") b.setDisabled(true);
      return b;
    });
    return { buttons, count: buttons.length };
  },
};
