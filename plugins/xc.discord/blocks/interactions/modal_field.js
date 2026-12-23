module.exports = {
  id: "discord.modal_field",
  kind: "value",
  info: {
    name: "Form Field",
    description: "Puts a question above a Text Input, Select Menu or File Upload in a form, with an optional hint under it. Connect it to Show Modal › Inputs.",
    author: "XC Team",
    deprecated: "Show Modal's Modal Builder makes the whole form, without extra blocks.",
    version: "1.3.0",
  },
  search: {
    category: "components",
    aliases: ["Label", "Modal field", "Form question", "Modal select", "Modal menu"],
    tags: ["form", "modal", "label", "components v2"],
  },
  look: {
    icon: "text",
  },
  fields: {
    label: { type: "text", default: "Your answer", description: "The question (up to 45 characters)." },
    description: { type: "text", default: "", label: "Hint", description: "Smaller text under the question (up to 100 characters). Empty = none." },
    input: {
      type: "discord.component",
      pin: "only",
      required: true,
      label: "Input",
      description: "A Text Input, a Select Menu (text, user, role, channel or mentionable) or a File Upload.",
    },
  },
  outputs: {
    field: { type: "discord.component", description: "Connect to Show Modal › Inputs." },
  },
  run({ fields: f }) {
    const { LabelBuilder, TextInputBuilder } = require("discord.js");
    const text = String(f.label ?? "").trim() || "Answer";
    const label = new LabelBuilder().setLabel([...text].slice(0, 45).join(""));
    const desc = String(f.description ?? "").trim();
    if (desc) label.setDescription([...desc].slice(0, 100).join(""));
    const input = f.input;
    const kind = input?.constructor?.name;
    switch (kind) {
      case "TextInputBuilder": {
        // Clone so the connected TextInputBuilder is never mutated in place; drop its own label.
        const raw = input.data ? { ...input.data } : typeof input.toJSON === "function" ? { ...input.toJSON() } : {};
        delete raw.label;
        let copy;
        if (TextInputBuilder) {
          copy = new TextInputBuilder(raw);
          if (copy.data && !Object.keys(copy.data).length && Object.keys(raw).length) Object.assign(copy.data, raw);
          if (copy.data) delete copy.data.label;
        } else {
          copy = Object.assign(Object.create(Object.getPrototypeOf(input)), input, { data: raw });
        }
        label.setTextInputComponent(copy);
        break;
      }
      case "StringSelectMenuBuilder":
        label.setStringSelectMenuComponent(input);
        break;
      case "UserSelectMenuBuilder":
        label.setUserSelectMenuComponent(input);
        break;
      case "RoleSelectMenuBuilder":
        label.setRoleSelectMenuComponent(input);
        break;
      case "ChannelSelectMenuBuilder":
        label.setChannelSelectMenuComponent(input);
        break;
      case "MentionableSelectMenuBuilder":
        label.setMentionableSelectMenuComponent(input);
        break;
      case "FileUploadBuilder":
        label.setFileUploadComponent(input);
        break;
      case "RadioGroupBuilder":
        label.setRadioGroupComponent(input);
        break;
      case "CheckboxGroupBuilder":
        label.setCheckboxGroupComponent(input);
        break;
      case "CheckboxBuilder":
        label.setCheckboxComponent(input);
        break;
      case "ColorPickerBuilder":
        label.setColorPickerComponent(input);
        break;
      default:
        throw new Error("Connect a Text Input, Select Menu, File Upload, Radio Group, Checkbox Group, Checkbox or Color Picker to Input");
    }
    return { field: label };
  },
};
