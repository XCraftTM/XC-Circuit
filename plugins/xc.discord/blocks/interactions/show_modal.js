// A form (Discord calls it a modal), designed in the Modal Builder and kept
// as Discord's own JSON. ${…} in its texts holds JavaScript. Forms made the
// older way, from Text Input, Form Field, File Upload and Form Text blocks
// wired into Inputs, still work.

const DYNAMIC_KEYS = new Set(["options_from", "default_values_from"]);

/** A copy of a JSON value with `fn` applied to every string (skipping dynamic source keys). */
function mapStrings(v, fn, skipKeys = null) {
  if (typeof v === "string") return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn, skipKeys));
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, skipKeys && skipKeys.has(k) ? x : mapStrings(x, fn, skipKeys)]));
  }
  return v;
}

function evalDynamicList(expr, f, ctx) {
  const val = ctx?.fillValue ? ctx.fillValue(expr, f) : ctx?.fill ? ctx.fill(expr, f) : expr;
  if (typeof ctx?.util?.asList === "function") return ctx.util.asList(val);
  if (val == null || val === "") return [];
  if (Array.isArray(val)) return val;
  if (val instanceof Map || (typeof val === "object" && typeof val.values === "function")) return [...val.values()];
  if (val instanceof Set) return [...val];
  return [val];
}

/** Expands `options_from` and `default_values_from` on modal Select/Radio/Checkbox inputs and strips helper keys. */
function expandModalDynamic(list, f, ctx) {
  const h = ctx?.discord?.helpers;
  for (const c of Array.isArray(list) ? list : []) {
    if (!c || typeof c !== "object") continue;
    const input = c.component || c;
    if (input && typeof input === "object") {
      if ([3, 21, 22].includes(input.type) && typeof input.options_from === "string" && input.options_from.trim()) {
        const maxOpts = input.type === 3 ? 25 : 10;
        const staticOpts = Array.isArray(input.options) ? input.options : [];
        const existing = new Set(staticOpts.map((o) => String(o?.value ?? o?.label ?? "").trim()).filter(Boolean));
        const hasDefault = staticOpts.some((o) => Boolean(o?.default));
        const rawList = evalDynamicList(input.options_from, f, ctx);
        const allowEmoji = input.type === 3;
        const dynOpts = h?.parseOptionsList
          ? h.parseOptionsList(rawList, {
              max: Math.max(0, maxOpts - staticOpts.length),
              allowEmoji,
              emojiAsJson: true,
              singleDefault: input.type === 21,
              existingValues: existing,
              hasDefault,
            })
          : rawList
              .flat(2)
              .filter((x) => x != null)
              .map((x) =>
                typeof x === "object"
                  ? { label: String(x.label ?? x.name ?? x.value ?? x.id ?? ""), value: String(x.value ?? x.id ?? x.label ?? x.name ?? ""), ...(x.description ? { description: String(x.description) } : {}) }
                  : { label: String(x), value: String(x) },
              )
              .filter((o) => o.label && o.value && !existing.has(o.value));
        input.options = [...staticOpts, ...dynOpts].slice(0, maxOpts);
        if (input.type === 21 && input.options.length < 2) {
          throw new Error(`The radio question "${c.label || input.custom_id}" needs at least 2 options, but the list gave ${input.options.length}.`);
        }
        if (input.type !== 21 && input.options.length < 1) {
          throw new Error(`The question "${c.label || input.custom_id}" needs at least 1 option, but the list was empty.`);
        }
      }
      if ([5, 6, 7, 8].includes(input.type) && typeof input.default_values_from === "string" && input.default_values_from.trim()) {
        const staticDefs = Array.isArray(input.default_values) ? input.default_values : [];
        const rawList = evalDynamicList(input.default_values_from, f, ctx);
        const dynDefs = h?.parseDefaultValuesList ? h.parseDefaultValuesList(rawList, input.type) : [];
        const merged = [...staticDefs, ...dynDefs];
        if (merged.length) input.default_values = merged.slice(0, 25);
      }
      for (const k of DYNAMIC_KEYS) delete input[k];
    }
    if (Array.isArray(c.components)) expandModalDynamic(c.components, f, ctx);
    for (const k of DYNAMIC_KEYS) delete c[k];
  }
}

/**
 * Text boxes' texts as Discord takes them: a filled-in text that is empty
 * or shorter than the box's least number of characters (a ${…} that came
 * out short) is left out, so the box starts empty, instead of Discord
 * refusing the whole form; one too long is cut. Says so through `warn`.
 */
function fitTexts(list, warn = () => {}) {
  const len = (s) => [...s].length;
  const cut = (s, n) => [...s].slice(0, n).join("");
  const out = [];
  for (const c of Array.isArray(list) ? list : []) {
    if (!c || typeof c !== "object") continue;
    if (c.type === 10 && typeof c.content === "string") {
      if (!c.content.trim()) continue;
      if (len(c.content) > 4000) c.content = cut(c.content, 4000);
    }
    if (c.type === 18) {
      const lbl = String(c.label ?? "").trim();
      c.label = lbl ? cut(lbl, 45) : "Answer";
      if (typeof c.description === "string") {
        if (!c.description.trim()) delete c.description;
        else if (len(c.description) > 100) c.description = cut(c.description, 100);
      }
    }
    const input = c.component || c;
    if (input && typeof input === "object") {
      if (typeof input.custom_id === "string" && len(input.custom_id) > 100) {
        input.custom_id = cut(input.custom_id, 100);
      }
      if (input.type === 4) {
        if (typeof input.value === "string") {
          const min = Number(input.min_length) || 0;
          const max = Math.min(Number(input.max_length) || 4000, 4000);
          if (!input.value) delete input.value;
          else if (len(input.value) < min) {
            warn(`The box "${c.label || input.custom_id}" starts empty: its text "${input.value}" is shorter than its least ${min} characters`);
            delete input.value;
          } else if (len(input.value) > max) input.value = cut(input.value, max);
        }
        if (input.placeholder === "") delete input.placeholder;
        else if (typeof input.placeholder === "string" && len(input.placeholder) > 100) input.placeholder = cut(input.placeholder, 100);
      } else if ([3, 21, 22].includes(input.type)) {
        if (typeof input.placeholder === "string") {
          if (!input.placeholder) delete input.placeholder;
          else if (len(input.placeholder) > 150) input.placeholder = cut(input.placeholder, 150);
        }
        if (Array.isArray(input.options)) {
          const maxOpts = input.type === 3 ? 25 : 10;
          const seen = new Set();
          const cleaned = [];
          for (const opt of input.options) {
            if (!opt || typeof opt !== "object") continue;
            const oLabel = String(opt.label ?? "").trim();
            const oVal = String(opt.value ?? oLabel).trim();
            if (!oLabel || !oVal || seen.has(oVal)) continue;
            seen.add(oVal);
            const item = { ...opt, label: cut(oLabel, 100), value: cut(oVal, 100) };
            if (typeof item.description === "string") {
              if (!item.description.trim()) delete item.description;
              else if (len(item.description) > 100) item.description = cut(item.description, 100);
            }
            cleaned.push(item);
            if (cleaned.length >= maxOpts) break;
          }
          input.options = cleaned;
        }
      } else if (input.type === 19) {
        if (input.max_values != null) {
          const mx = Number(input.max_values);
          input.max_values = Number.isFinite(mx) ? Math.min(10, Math.max(1, Math.floor(mx))) : 1;
        }
        if (input.min_values != null) {
          const mx = input.max_values ?? 10;
          const mn = Number(input.min_values);
          let clamped = Number.isFinite(mn) ? Math.min(mx, Math.max(0, Math.floor(mn))) : 1;
          if (input.required && clamped === 0) clamped = 1;
          input.min_values = clamped;
        }
      } else if (input.type === 28) {
        if (input.default !== undefined && input.default !== null) {
          if (typeof input.default === "string") {
            const s = input.default.trim().replace(/^#/, "");
            if (!s) {
              delete input.default;
            } else if (/^[0-9a-f]{6}$/i.test(s)) {
              input.default = parseInt(s, 16);
            } else if (/^[0-9a-f]{3}$/i.test(s)) {
              input.default = parseInt(s.replace(/./g, "$&$&"), 16);
            } else if (/^\d+$/.test(s) && Number(s) <= 0xffffff) {
              input.default = Number(s);
            } else {
              warn(`The color picker "${c.label || input.custom_id}" starts with no default: "${input.default}" isn't a hex color`);
              delete input.default;
            }
          } else if (typeof input.default === "number" && Number.isFinite(input.default)) {
            input.default = Math.min(0xffffff, Math.max(0, Math.floor(input.default)));
          } else {
            delete input.default;
          }
        } else {
          delete input.default;
        }
      }
    }
    if (Array.isArray(c.components)) c.components = fitTexts(c.components, warn);
    out.push(c);
  }
  return out;
}

/** The older way: builders from the blocks wired into Inputs. */
function fromBlocks(inputs, f) {
  const { ModalBuilder, ActionRowBuilder, LabelBuilder } = require("discord.js");
  const cid = String(f.customId ?? "").trim() || "form";
  const title = String(f.title ?? "").trim() || "Form";
  const modal = new ModalBuilder().setCustomId([...cid].slice(0, 100).join("")).setTitle([...title].slice(0, 45).join(""));
  for (const input of inputs) {
    const kind = input?.constructor?.name;
    if (kind === "LabelBuilder") modal.addLabelComponents(input);
    else if (kind === "TextDisplayBuilder") modal.addTextDisplayComponents(input);
    else if (kind === "TextInputBuilder") modal.addActionRowComponents(new ActionRowBuilder().addComponents(input));
    else if (/SelectMenuBuilder$/.test(kind) || ["FileUploadBuilder", "RadioGroupBuilder", "CheckboxGroupBuilder", "CheckboxBuilder", "ColorPickerBuilder"].includes(kind)) {
      // A menu, upload, radio, checkbox or color picker on its own gets a question: its placeholder, or a plain one.
      const fallback =
        kind === "FileUploadBuilder"
          ? "Attach a file"
          : kind === "CheckboxBuilder"
            ? "Confirm"
            : kind === "ColorPickerBuilder"
              ? "Pick a color"
              : "Choose";
      const label = new LabelBuilder().setLabel(String(input.data?.placeholder || fallback).slice(0, 45));
      const put = {
        StringSelectMenuBuilder: "setStringSelectMenuComponent",
        UserSelectMenuBuilder: "setUserSelectMenuComponent",
        RoleSelectMenuBuilder: "setRoleSelectMenuComponent",
        ChannelSelectMenuBuilder: "setChannelSelectMenuComponent",
        MentionableSelectMenuBuilder: "setMentionableSelectMenuComponent",
        FileUploadBuilder: "setFileUploadComponent",
        RadioGroupBuilder: "setRadioGroupComponent",
        CheckboxGroupBuilder: "setCheckboxGroupComponent",
        CheckboxBuilder: "setCheckboxComponent",
        ColorPickerBuilder: "setColorPickerComponent",
      }[kind];
      modal.addLabelComponents(label[put](input));
    } else {
      throw new Error("Inputs takes Text Inputs, Form Fields, Select Menus, Radio/Checkbox Groups, Checkboxes, Color Pickers, File Uploads and Form Texts");
    }
  }
  return modal;
}

module.exports = {
  id: "discord.show_modal",
  kind: "action",
  info: {
    name: "Show Modal",
    description:
      "Opens a form designed in the Modal Builder: questions with a box to type into, a select menu, radio buttons, checkboxes, a color picker or a file upload, and texts. It must be the first answer to a command, button or menu (no Send Message before it). Answers arrive at Modal Submitted.",
    author: "XC Team",
    version: "1.4.0",
  },
  search: {
    category: "components",
    aliases: ["Form", "Popup", "Modal Builder"],
    tags: ["form", "popup", "dialog", "ask", "question"],
  },
  look: {
    icon: "text",
    width: 300,
  },
  fields: {
    interaction: { type: "discord.interaction", pin: "only", required: true, description: "The command use, button press or menu use to answer with the form." },
    form: {
      type: "modal",
      pin: false,
      // Names used in ${…} in the form's texts get an input, unless earlier blocks provide them.
      template: true,
      label: "Form",
      default: {
        title: "Tell us more",
        custom_id: "my-form",
        components: [{ type: 18, label: "Your answer", component: { type: 4, custom_id: "answer", style: 1 } }],
      },
      description: "The form: its title, its custom id (what Modal Submitted matches) and up to 5 questions and texts. Open the Modal Builder to edit it.",
    },
    customId: { type: "text", default: "my-form", customIdOf: "form", label: "Custom id", description: "Identifies the form in Modal Submitted (with blocks wired into Inputs)." },
    title: { type: "text", default: "Tell us more", description: "The form's title, up to 45 characters (with blocks wired into Inputs)." },
    inputs: {
      type: "list<discord.component>",
      pin: "only",
      multi: true,
      advanced: true,
      description: "The older way to make a form: up to 5 Text Inputs, Form Fields, Select Menus, File Uploads and Form Texts, in order. When wired, they are used instead of the Form.",
    },
  },
  define({ connected }) {
    // Blocks wired into Inputs make the form; otherwise the Modal Builder's form does.
    return connected.inputs ? { hide: ["form"] } : { hide: ["customId", "title"] };
  },
  async run({ fields: f, ctx }) {
    const interaction = f.interaction;
    if (!interaction || typeof interaction !== "object") throw new Error("Connect an interaction to open the form on");
    if (ctx?.discord?.awaitAutoDefer) await ctx.discord.awaitAutoDefer(interaction);
    else if (interaction.xcAutoDeferPromise) await interaction.xcAutoDeferPromise.catch(() => {});
    if (typeof interaction.showModal !== "function") {
      throw new Error("Can't show a form for this interaction (only slash commands, buttons, menus and context menus can open a form — not another form or autocomplete)");
    }
    // A form has to be the first answer, within Discord's 3 seconds.
    if (interaction.xcAutoDeferred) {
      throw new Error("Show Modal came too late: a form must be the first answer, within 3 seconds of the command or button. Put it before the slow blocks.");
    }
    if (interaction.replied || interaction.deferred) {
      throw new Error("Show Modal must be the first answer to a command, button or menu (this interaction was already replied to or deferred).");
    }
    interaction.xcAnswering = true;
    try {
      const inputs = (f.inputs || []).flat().filter(Boolean).slice(0, 5);
      if (inputs.length) {
        await interaction.showModal(fromBlocks(inputs, f));
        return;
      }
      const { ModalBuilder } = require("discord.js");
      const form = mapStrings(f.form || {}, (s) => (ctx?.fill ? ctx.fill(s, f) : s), DYNAMIC_KEYS);
      if (!Array.isArray(form.components) || !form.components.length) throw new Error("The form has no questions: open the Modal Builder to add some");
      expandModalDynamic(form.components, f, ctx);
      const title = String(form.title ?? "").trim() || "Form";
      const cid = String(form.custom_id ?? "").trim() || "form";
      form.title = [...title].slice(0, 45).join("");
      form.custom_id = [...cid].slice(0, 100).join("");
      form.components = fitTexts(form.components, (text) => ctx?.log?.warn?.(text)).slice(0, 5);
      if (!form.components.length) throw new Error("The form has no questions: open the Modal Builder to add some");
      await interaction.showModal(new ModalBuilder(form));
    } catch (e) {
      if (!interaction.replied && !interaction.deferred) interaction.xcAnswering = false;
      throw e;
    }
  },

  // For tests.
  fitTexts,
};
