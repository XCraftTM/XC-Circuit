// Tests for discord.js 14.29.0 components (Collapsible, Overflow Menu + Menu Action Items,
// Color Picker, Thumbnail Size) and 14.29.0 API upgrades (Guild#searchMessages, voice status,
// Message#actor, Reaction messageAuthorId, VR clientStatus, 512-char link button URLs).
// Runs with stand-ins by default, and validates raw payloads against real discord.js@14.29+
// builders when XC_TEST_DEPS (or installed packages) provides it.

const assert = require("assert");
const EventEmitter = require("events");
const fs = require("fs");
const Module = require("module");
const os = require("os");
const path = require("path");

const root = path.resolve(__dirname, "..", "..");
const discordDir = path.join(root, "plugins", "xc.discord");
const blocksDir = path.join(discordDir, "blocks");

// Load real discord.js if XC_TEST_DEPS provides >=14.29.0, otherwise stand-ins.
let realDjs = null;
const testDeps = process.env.XC_TEST_DEPS ? path.join(process.env.XC_TEST_DEPS, "node_modules", "discord.js") : "";
if (testDeps && fs.existsSync(testDeps)) {
  try {
    const candidate = require(testDeps);
    if (candidate.CollapsibleBuilder && candidate.OverflowMenuBuilder && candidate.ColorPickerBuilder) {
      realDjs = candidate;
    }
  } catch {}
}

function makeStandIns() {
  class Builder {
    constructor(data = {}) {
      this.data = { ...data };
    }
    toJSON() {
      return JSON.parse(JSON.stringify(this.data));
    }
  }
  class ButtonBuilder extends Builder {
    setStyle(v) { this.data.style = v; return this; }
    setLabel(v) { this.data.label = v; return this; }
    setCustomId(v) { this.data.custom_id = v; return this; }
    setURL(v) { this.data.url = v; return this; }
    setSKUId(v) { this.data.sku_id = v; return this; }
    setEmoji(v) { this.data.emoji = v; return this; }
    setDisabled(v) { this.data.disabled = Boolean(v); return this; }
  }
  class ColorPickerBuilder extends Builder {
    constructor(data = {}) { super({ type: 28, ...data }); }
    setCustomId(v) { this.data.custom_id = v; return this; }
    setRequired(v = true) { this.data.required = Boolean(v); return this; }
    setDefaultColor(v) { this.data.default = v; return this; }
  }
  class LabelBuilder extends Builder {
    setLabel(v) { this.data.label = v; return this; }
    setDescription(v) { this.data.description = v; return this; }
    setColorPickerComponent(c) { this.data.component = c; return this; }
  }
  class ModalBuilder extends Builder {
    constructor(data = {}) { super(data); if (!this.data.components) this.data.components = []; }
    setCustomId(v) { this.data.custom_id = v; return this; }
    setTitle(v) { this.data.title = v; return this; }
    addLabelComponents(...cs) { this.data.components.push(...cs); return this; }
  }
  return {
    ButtonBuilder,
    ButtonStyle: { Primary: 1, Secondary: 2, Success: 3, Danger: 4, Link: 5, Premium: 6 },
    ColorPickerBuilder,
    LabelBuilder,
    ModalBuilder,
  };
}

const djs = realDjs || makeStandIns();
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  return req === "discord.js" ? djs : origLoad.call(this, req, ...rest);
};

const discordLib = require(path.join(discordDir, "runtime", "discord.js"));
const helpers = discordLib.helpers;

const block = (rel) => {
  const full = path.join(blocksDir, rel);
  delete require.cache[require.resolve(full)];
  return require(full);
};
const defaults = (b) => Object.fromEntries(Object.entries(b.fields || {}).map(([k, f]) => [k, f.default]));

const fill = (tpl, vars = {}) =>
  String(tpl ?? "").replace(/\$\{([^}]+)\}/g, (_, expr) => {
    const key = expr.trim();
    if (key in vars) return String(vars[key]);
    if (key.startsWith("item.")) {
      const prop = key.slice(5);
      return vars.item && prop in vars.item ? String(vars.item[prop]) : "";
    }
    return "";
  });

const fillValue = (tpl, vars = {}) => {
  const m = /^\$\{\s*([A-Za-z0-9_]+)\s*\}$/.exec(String(tpl ?? "").trim());
  if (m && m[1] in vars) return vars[m[1]];
  return fill(tpl, vars);
};

async function main() {
  // 1. Build Layout: Collapsible (24) + repeat_from, OverflowMenu (25) + MenuActionItem (26), Thumbnail size (0..4).
  const buildLayout = block("messages/build_layout.js");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xc-djs1429-"));
  const imgFile = path.join(tmpDir, "pic.png");
  fs.writeFileSync(imgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  try {
    const layoutDef = {
      components: [
        {
          type: 24,
          items: [
            {
              label: "FAQ #${number}: ${item.q}",
              description: "Category: ${item.cat}",
              expanded: false,
              repeat_from: "${faqs}",
              components: [
                { type: 10, content: "${item.a}" },
                {
                  type: 9,
                  components: [{ type: 10, content: "Need more help?" }],
                  accessory: {
                    type: 11,
                    media: { url: "pic.png" },
                    size: 4,
                  },
                },
                // Invalid nested collapsible/container must be stripped safely by cleanLayout.
                { type: 24, items: [{ label: "Bad nested", components: [{ type: 10, content: "no" }] }] },
                { type: 17, components: [{ type: 10, content: "bad container" }] },
              ],
            },
          ],
        },
        {
          type: 9,
          components: [{ type: 10, content: "Moderation for **${target}**" }],
          accessory: {
            type: 25,
            groups: [
              {
                label: "Actions",
                components: [
                  { type: 26, style: 1, label: "Warn ${target}", custom_id: "mod:warn:${targetId}" },
                  { type: 26, style: 2, label: "Ban", custom_id: "mod:ban:${targetId}", description: "Permanent ban" },
                  { type: 26, style: 3, label: "Docs", url: "https://example.com/rules" },
                ],
                items_from: "${extraActions}",
                item_id_prefix: "extra:",
              },
            ],
          },
        },
        {
          type: 1,
          components: [
            { type: 2, style: 1, label: "Refresh", custom_id: "refresh" },
            {
              type: 25,
              groups: [{ components: [{ type: 26, style: 1, label: "Pin", custom_id: "pin-msg" }] }],
            },
          ],
        },
      ],
    };

    const res = await buildLayout.run({
      fields: {
        layout: layoutDef,
        faqs: [
          { q: "Install", cat: "Setup", a: "Run npm install" },
          { q: "Token", cat: "Auth", a: "Put token in .env" },
        ],
        target: "Ada",
        targetId: "42",
        extraActions: ["mute | Mute | danger | Quiet for 10m", "profile"],
      },
      ctx: {
        fill,
        fillValue,
        discord: { helpers },
        runtime: { dataDir: tmpDir, filesDir: tmpDir },
      },
    });

    const comps = res.layout.components;
    assert.strictEqual(comps.length, 3);

    // Collapsible expanded from repeat_from (2 items), nested collapsible & container stripped, media attached.
    const col = comps[0];
    assert.strictEqual(col.type, 24);
    assert.strictEqual(col.items.length, 2);
    assert.strictEqual(col.items[0].label, "FAQ #1: Install");
    assert.strictEqual(col.items[0].description, "Category: Setup");
    assert.strictEqual(col.items[0].expanded, false);
    assert.strictEqual(col.items[0].components.length, 2);
    assert.strictEqual(col.items[0].components[1].accessory.type, 11);
    assert.strictEqual(col.items[0].components[1].accessory.size, 4);
    assert.strictEqual(col.items[0].components[1].accessory.media.url, "attachment://pic.png");
    assert.strictEqual(col.items[1].label, "FAQ #2: Token");

    // Section with OverflowMenu accessory: 3 static + 2 dynamic = 5 items.
    const sec = comps[1];
    assert.strictEqual(sec.accessory.type, 25);
    assert.strictEqual(sec.accessory.groups.length, 1);
    const items = sec.accessory.groups[0].components;
    assert.strictEqual(items.length, 5);
    assert.strictEqual(items[0].custom_id, "mod:warn:42");
    assert.strictEqual(items[2].style, 3);
    assert.strictEqual(items[2].url, "https://example.com/rules");
    assert.strictEqual(items[3].custom_id, "extra:mute");
    assert.strictEqual(items[3].style, 2);
    assert.strictEqual(items[3].description, "Quiet for 10m");
    assert.strictEqual(items[4].custom_id, "extra:profile");

    // Action Row containing Button + OverflowMenu side by side.
    const row = comps[2];
    assert.strictEqual(row.type, 1);
    assert.strictEqual(row.components.length, 2);
    assert.strictEqual(row.components[0].type, 2);
    assert.strictEqual(row.components[1].type, 25);

    // When real discord.js@14.29.0 is installed, validate EVERY component through real @discordjs/builders!
    if (realDjs) {
      const colJson = new realDjs.CollapsibleBuilder(col).toJSON();
      assert.strictEqual(colJson.type, 24);
      assert.strictEqual(colJson.items.length, 2);
      const secJson = new realDjs.SectionBuilder(sec).toJSON();
      assert.strictEqual(secJson.accessory.type, 25);
      const rowJson = new realDjs.ActionRowBuilder(row).toJSON();
      assert.strictEqual(rowJson.components.length, 2);
      const thumbJson = new realDjs.ThumbnailBuilder(col.items[0].components[1].accessory).toJSON();
      assert.strictEqual(thumbJson.size, 4);
    }

    // 2. Menu Action Clicked (discord.on_menu_action).
    const onMenuAction = block("events/on_menu_action.js");
    const client = new EventEmitter();
    const clicks = [];
    onMenuAction.listen({ fields: { ...defaults(onMenuAction), customId: "mod:", match: "starts" }, discord: { client } }, (o) => clicks.push(o));
    // Must ignore regular ButtonInteraction.
    client.emit("interactionCreate", { isMenuActionItem: () => false, isButton: () => true, componentType: 2, customId: "mod:warn", user: { id: "u1" } });
    // Must fire on MenuActionItemInteraction.
    client.emit("interactionCreate", { isMenuActionItem: () => true, componentType: 26, customId: "mod:warn:42", user: { id: "u1" }, member: { id: "u1" }, channel: { id: "c1" }, message: { id: "m1" }, guild: { id: "g1" } });
    assert.strictEqual(clicks.length, 1);
    assert.strictEqual(clicks[0].customId, "mod:warn:42");
    assert.strictEqual(clicks[0].rest, "warn:42");

    // 3. Color Picker (type 28) end-to-end: Show Modal + Form Field + Modal Submitted.
    const showModal = block("interactions/show_modal.js");
    const modalField = block("interactions/modal_field.js");
    const onModal = block("events/on_modal.js");
    let shownModal = null;
    const warnings = [];
    const form = {
      title: "Theme",
      custom_id: "theme-form",
      components: [
        { type: 18, label: "Primary color", component: { type: 28, custom_id: "primary", default: "${pickedHex}", required: true } },
        { type: 18, label: "Optional color", component: { type: 28, custom_id: "secondary", default: "not-a-color", required: false } },
      ],
    };
    await showModal.run({
      fields: { ...defaults(showModal), interaction: { showModal: async (m) => (shownModal = m) }, form, pickedHex: "#5865F2" },
      ctx: { fill, fillValue, log: { warn: (w) => warnings.push(w) } },
    });
    const modalJson = typeof shownModal.toJSON === "function" ? shownModal.toJSON() : shownModal.data;
    assert.strictEqual(modalJson.components[0].component.type, 28);
    assert.strictEqual(modalJson.components[0].component.default, 0x5865f2);
    assert.strictEqual(modalJson.components[1].component.default, undefined);
    assert.strictEqual(warnings.length, 1);

    // Form Field wraps ColorPickerBuilder cleanly.
    const cp = new djs.ColorPickerBuilder({ custom_id: "fav", default: 0x00d8f0 });
    const { field: wrapped } = modalField.run({ fields: { label: "Favorite", description: "Hex color", input: cp } });
    const wrappedJson = typeof wrapped.toJSON === "function" ? wrapped.toJSON() : wrapped.data;
    assert.strictEqual(wrappedJson.component.type, 28);

    // Modal Submitted decodes ColorPicker RGB integer -> "#RRGGBB" and null -> "".
    const modalClient = new EventEmitter();
    const modalOuts = [];
    onModal.listen({ fields: { ...defaults(onModal), customId: "theme-form" }, discord: { client: modalClient } }, (o) => modalOuts.push(o));
    const mFields = new Map([
      ["primary", { type: 28, customId: "primary", value: 0x00d8f0 }],
      ["secondary", { type: 28, customId: "secondary", value: null }],
    ]);
    modalClient.emit("interactionCreate", {
      isModalSubmit: () => true,
      customId: "theme-form",
      user: { id: "u1" },
      fields: { fields: mFields, getTextInputValue: () => "" },
    });
    assert.strictEqual(modalOuts.length, 1);
    assert.strictEqual(modalOuts[0].primary, "#00D8F0");
    assert.strictEqual(modalOuts[0].secondary, "");
    assert.strictEqual(modalOuts[0].answers.primary, "#00D8F0");
    const defOut = onModal.define({
      values: { ...defaults(onModal), customId: "theme-form" },
      project: { forms: [{ customId: "theme-form", inputs: [{ id: "primary", kind: "color", label: "Primary color" }] }] },
    });
    assert.strictEqual(defOut.outputs.primary.type, "text");

    // 4. Guild#searchMessages() native 14.29.0 path.
    const searchMessages = block("messages/search_messages.js");
    let capturedOpts = null;
    const msgMap = new Map([["m1", { id: "m1", content: "hello world" }]]);
    const searchRes = await searchMessages.run({
      fields: {
        ...defaults(searchMessages),
        server: {
          id: "g1",
          searchMessages: async (opts) => {
            capturedOpts = opts;
            return { messages: msgMap, totalResults: 42 };
          },
        },
        query: "hello",
        sortBy: "relevance",
        sortOrder: "asc",
        limit: 10,
      },
      ctx: { discord: { helpers } },
    });
    assert.strictEqual(capturedOpts.content, "hello");
    assert.strictEqual(capturedOpts.sortBy, "relevance");
    assert.strictEqual(capturedOpts.sortOrder, "asc");
    assert.strictEqual(capturedOpts.retryIfIndexNotYetAvailable, true);
    assert.strictEqual(searchRes.total, 42);
    assert.strictEqual(searchRes.count, 1);
    assert.strictEqual(searchRes.messages[0].id, "m1");

    // 5. Voice channel status: setStatus(null) clearing, Channel Info requestChannelInfo, voiceChannelStatusUpdate.
    const voiceStatus = block("voice/voice_status.js");
    let setVal = "unset";
    await voiceStatus.run({
      fields: { channel: { id: "vc1", type: 2, setStatus: async (v) => { setVal = v; } }, status: "   " },
      ctx: { discord: { helpers } },
    });
    assert.strictEqual(setVal, null);

    const channelInfo = block("channels/channel_info.js");
    const vc = {
      id: "vc1",
      type: 2,
      status: null,
      voiceStartTimestamp: null,
      guild: {
        requestChannelInfo: async ({ fields }) =>
          new Map([["vc1", { id: "vc1", status: fields.includes("status") ? "Chilling" : null, voiceStartTimestamp: 1700000000000 }]]),
      },
    };
    const vsOut = await channelInfo.run({ fields: { channel: vc, info: "voiceStatus" }, ctx: {} });
    assert.strictEqual(vsOut.result, "Chilling");
    const vstOut = await channelInfo.run({ fields: { channel: vc, info: "voiceStartedAt" }, ctx: {} });
    assert.ok(vstOut.result instanceof Date && vstOut.result.getTime() === 1700000000000);

    const onChannel = block("events/on_channel_event.js");
    const chClient = new EventEmitter();
    const chOuts = [];
    onChannel.listen({ fields: { kind: "voiceStatus" }, discord: { client: chClient } }, (o) => chOuts.push(o));
    chClient.emit("voiceChannelStatusUpdate", { id: "vc1", name: "Lounge", status: "Old" }, { id: "vc1", name: "Lounge", status: "Gaming", guild: { id: "g1" } });
    assert.strictEqual(chOuts.length, 1);
    assert.strictEqual(chOuts[0].beforeVoiceStatus, "Old");
    assert.strictEqual(chOuts[0].voiceStatus, "Gaming");

    // 6. Message#actor, Reaction Added messageAuthorId, Presence VR device, Link button 512-char limit.
    const messageInfo = block("messages/message_info.js");
    const actorOut = await messageInfo.run({ fields: { message: { id: "m1", actor: { id: "u9", username: "mod" } }, info: "actor" }, ctx: {} });
    assert.strictEqual(actorOut.result.id, "u9");

    const onReaction = block("events/on_reaction.js");
    const rClient = new EventEmitter();
    const rOuts = [];
    onReaction.listen({ fields: defaults(onReaction), discord: { client: rClient } }, (o) => rOuts.push(o));
    rClient.emit("messageReactionAdd", { emoji: { name: "🔥" }, message: { id: "m1", channel: { id: "c1" }, guild: { id: "g1" } } }, { id: "u2", bot: false }, { messageAuthorId: "u_author" });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(rOuts.length, 1);
    assert.strictEqual(rOuts[0].messageAuthorId, "u_author");

    const onPresence = block("events/on_presence.js");
    const pClient = new EventEmitter();
    const pOuts = [];
    onPresence.listen({ fields: defaults(onPresence), discord: { client: pClient } }, (o) => pOuts.push(o));
    pClient.emit("presenceUpdate", { status: "offline" }, { status: "online", user: { bot: false }, clientStatus: { desktop: "online", vr: "online" }, activities: [] });
    assert.strictEqual(pOuts.length, 1);
    assert.strictEqual(pOuts[0].devices, "desktop, vr");

    const buttonBlock = block("messages/button.js");
    assert.throws(
      () => buttonBlock.run({ fields: { ...defaults(buttonBlock), style: "link", label: "Long", url: "https://example.com/" + "a".repeat(500) }, ctx: { discord: { helpers } } }),
      /at most 512 characters/,
    );
    const discordLink = buttonBlock.run({ fields: { ...defaults(buttonBlock), style: "link", label: "App", url: "discord://-/channels/@me" }, ctx: { discord: { helpers } } });
    assert.strictEqual(discordLink.button.toJSON().url, "discord://-/channels/@me");

    console.log(`discord 14.29 test passed${realDjs ? " (with real discord.js@14.29.0)" : " (with stand-ins)"}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    Module._load = origLoad;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
