const STYLES = { primary: "Blurple", secondary: "Grey", success: "Green", danger: "Red", link: "Link (opens a URL)", premium: "Premium (buy an item)" };

module.exports = {
  id: "discord.button",
  kind: "value",
  info: {
    name: "Button",
    description: "A button to attach to a message. Presses arrive at the Button Pressed event with the same custom id.",
    author: "XC Team",
    version: "1.4.0",
  },
  search: {
    category: "components",
    aliases: ["Link button"],
    tags: ["component", "click"],
  },
  look: {
    icon: "pointer",
  },
  fields: {
    label: { type: "text", template: true, default: "Click me", show: { style: ["primary", "secondary", "success", "danger", "link"] }, description: "The text on the button." },
    style: { type: "select", pin: false, default: "primary", choices: STYLES, description: "The color of the button, Link to open a web page, or Premium to sell an item." },
    customId: { type: "text", default: "my-button", customIdOf: "button", label: "Custom id", description: "Identifies the button in Button Pressed.", show: { style: ["primary", "secondary", "success", "danger"] } },
    url: { type: "text", default: "https://", label: "URL", show: { style: ["link"] }, description: "The web page a Link button opens." },
    sku: { type: "text", default: "", label: "SKU id", show: { style: ["premium"] }, description: "The item it sells (Premium › List SKUs). Discord draws the button itself, with the item's name and price." },
    emoji: { type: "text", default: "", show: { style: ["primary", "secondary", "success", "danger", "link"] }, description: "An emoji before the text, such as 👍 or <:name:id> for a server's own. With an emoji, the text can be left empty." },
    disabled: { type: "boolean", default: false, advanced: true, description: "Shown grayed out, so nobody can press it." },
  },
  outputs: {
    button: { type: "discord.component", description: "Connect to Send Message › Components." },
  },
  run({ fields, ctx }) {
    const { ButtonBuilder, ButtonStyle } = require("discord.js");
    if (fields.style === "premium") {
      const sku = String(fields.sku ?? "").trim();
      if (!/^\d+$/.test(sku)) throw new Error("A Premium button needs a valid SKU id (from Premium › List SKUs)");
      return { button: new ButtonBuilder().setStyle(ButtonStyle.Premium).setSKUId(sku).setDisabled(Boolean(fields.disabled)) };
    }
    const styleMap = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger, link: ButtonStyle.Link };
    const style = styleMap[fields.style] ?? ButtonStyle.Primary;
    const label = String(fields.label ?? "").trim();
    const emoji = String(fields.emoji ?? "").trim();
    if (!label && !emoji) throw new Error("A button needs a label or an emoji");
    const b = new ButtonBuilder().setStyle(style).setDisabled(Boolean(fields.disabled));
    if (label) b.setLabel([...label].slice(0, 80).join(""));
    if (fields.style === "link") {
      const rawUrl = String(fields.url ?? "").trim();
      let validUrl;
      if (ctx?.discord?.helpers?.safeUrl) {
        validUrl = ctx.discord.helpers.safeUrl(rawUrl, { label: "Button URL", required: true, allowDiscord: true, maxLen: 512 });
      } else {
        if (/^(?:https?|discord):\/\/[^\s]+$/i.test(rawUrl)) {
          try {
            const parsed = new URL(rawUrl);
            if (["http:", "https:", "discord:"].includes(parsed.protocol)) validUrl = rawUrl;
          } catch {}
        }
        if (!validUrl) throw new Error(`Button URL isn't a valid web address: "${rawUrl}"`);
        if ([...validUrl].length > 512) throw new Error("Button URL has at most 512 characters");
      }
      b.setURL(validUrl);
    } else {
      const customId = String(fields.customId ?? "").trim() || "button";
      b.setCustomId([...customId].slice(0, 100).join(""));
    }
    if (emoji) b.setEmoji(emoji);
    return { button: b };
  },
};
