// End-to-end tests for dynamic lists across Core (Map List, Filter List, List Tools),
// Visual Builders (Build Embed, Build Layout, Show Modal) and Discord/Fluxer blocks.
// Usage: node runtime/test/dynamic_lists.js
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { start } = require("../circuit-runtime.js");

const ROOT = path.join(__dirname, "..", "..");
const load = (rel) => require(path.join(ROOT, rel));

const mapList = load("plugins/xc.core/blocks/lists/map_list.js");
const filterList = load("plugins/xc.core/blocks/lists/filter_list.js");
const listTools = load("plugins/xc.core/blocks/lists/list_tools.js");
const discordLib = load("plugins/xc.discord/runtime/discord.js");
const selectMenu = load("plugins/xc.discord/blocks/interactions/select_menu.js");
const buttonsFromList = load("plugins/xc.discord/blocks/messages/buttons_from_list.js");
const createPoll = load("plugins/xc.discord/blocks/messages/create_poll.js");
const addReaction = load("plugins/xc.discord/blocks/messages/add_reaction.js");
const addRole = load("plugins/xc.discord/blocks/members/add_role.js");
const removeRole = load("plugins/xc.discord/blocks/members/remove_role.js");
const forumTags = load("plugins/xc.discord/blocks/channels/forum_tags.js");
const createForumPost = load("plugins/xc.discord/blocks/channels/create_forum_post.js");
const welcomeScreen = load("plugins/xc.discord/blocks/server/welcome_screen.js");
const onboarding = load("plugins/xc.discord/blocks/server/onboarding.js");
const buildEmbed = load("plugins/xc.discord/blocks/messages/build_embed.js");
const buildLayout = load("plugins/xc.discord/blocks/messages/build_layout.js");
const showModal = load("plugins/xc.discord/blocks/interactions/show_modal.js");
const fluxerLib = load("plugins/xc.fluxer/runtime/fluxer.js");
const fluxerBuildEmbed = load("plugins/xc.fluxer/blocks/messages/build_embed.js");
const fluxerMsgAction = load("plugins/xc.fluxer/blocks/messages/message_action.js");
const fluxerChangeRole = load("plugins/xc.fluxer/blocks/members/change_role.js");

// Minimal discord.js mock installed via require cache if discord.js isn't installed in dev root.
function ensureDiscordMock() {
  try {
    require.resolve("discord.js");
    return () => {};
  } catch {
    class BaseBuilder {
      constructor(data = {}) {
        this.data = { ...data };
      }
      toJSON() {
        return { ...this.data };
      }
    }
    class EmbedBuilder extends BaseBuilder {
      setColor(c) { this.data.color = c; return this; }
      setTitle(t) { this.data.title = t; return this; }
      setURL(u) { this.data.url = u; return this; }
      setDescription(d) { this.data.description = d; return this; }
      setAuthor(a) { this.data.author = a; return this; }
      setFooter(f) { this.data.footer = f; return this; }
      setImage(i) { this.data.image = { url: i }; return this; }
      setThumbnail(t) { this.data.thumbnail = { url: t }; return this; }
      setTimestamp(t) { this.data.timestamp = t ? new Date(t).toISOString() : "now"; return this; }
      addFields(...fs) { this.data.fields = [...(this.data.fields || []), ...fs.flat()]; return this; }
    }
    class ButtonBuilder extends BaseBuilder {
      setStyle(s) { this.data.style = s; return this; }
      setLabel(l) { this.data.label = l; return this; }
      setCustomId(id) { this.data.custom_id = id; return this; }
      setURL(u) { this.data.url = u; return this; }
      setEmoji(e) { this.data.emoji = e; return this; }
      setDisabled(d) { this.data.disabled = d; return this; }
    }
    class SelectBase extends BaseBuilder {
      setCustomId(id) { this.data.custom_id = id; return this; }
      setPlaceholder(p) { this.data.placeholder = p; return this; }
      setDisabled(d) { this.data.disabled = d; return this; }
      setMinValues(n) { this.data.min_values = n; return this; }
      setMaxValues(n) { this.data.max_values = n; return this; }
      setDefaultValues(v) { this.data.default_values = v; return this; }
      addOptions(opts) { this.data.options = [...(this.data.options || []), ...opts]; return this; }
    }
    class StringSelectMenuBuilder extends SelectBase {}
    class UserSelectMenuBuilder extends SelectBase {}
    class RoleSelectMenuBuilder extends SelectBase {}
    class ChannelSelectMenuBuilder extends SelectBase {}
    class MentionableSelectMenuBuilder extends SelectBase {}
    class ModalBuilder extends BaseBuilder {}
    class ActionRowBuilder extends BaseBuilder {
      addComponents(...c) { this.data.components = [...(this.data.components || []), ...c.flat()]; return this; }
    }
    const Module = require("module");
    const orig = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === "discord.js") {
        return {
          EmbedBuilder,
          ButtonBuilder,
          ButtonStyle: { Primary: 1, Secondary: 2, Success: 3, Danger: 4, Link: 5, Premium: 6 },
          StringSelectMenuBuilder,
          UserSelectMenuBuilder,
          RoleSelectMenuBuilder,
          ChannelSelectMenuBuilder,
          MentionableSelectMenuBuilder,
          ModalBuilder,
          ActionRowBuilder,
        };
      }
      return orig.call(this, request, parent, isMain);
    };
    return () => {
      Module._load = orig;
    };
  }
}

async function runGraph(blocks, nodes, links, eventData = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xc-dyn-"));
  try {
    const triggerOutputs = Object.fromEntries(Object.keys(eventData).map((k) => [k, { type: "any" }]));
    const triggerFile = path.join(tmp, "trigger.js");
    fs.writeFileSync(
      triggerFile,
      `module.exports = { id: "test.trigger", kind: "event", name: "Trigger", outputs: ${JSON.stringify(triggerOutputs)}, listen(ctx, emit) { ctx.runtime.onSignal("go", (d) => emit(d)); } };`,
    );
    const captureFile = path.join(tmp, "capture.js");
    fs.writeFileSync(
      captureFile,
      `module.exports = { id: "test.capture", kind: "action", name: "Capture", fields: { value: { type: "any", pin: "only" }, key: { type: "text", default: "out" } }, run({ fields }) { globalThis.__xcDynResults[fields.key] = fields.value; } };`,
    );
    const discordLibFile = path.join(tmp, "mock-discord.js");
    fs.writeFileSync(
      discordLibFile,
      `const d = require(${JSON.stringify(path.join(ROOT, "plugins/xc.discord/runtime/discord.js"))});
       module.exports = { id: "discord", setup: () => ({ client: {}, helpers: d.helpers, awaitAutoDefer: async () => {} }) };`,
    );
    const fluxerLibFile = path.join(tmp, "mock-fluxer.js");
    fs.writeFileSync(
      fluxerLibFile,
      `const f = require(${JSON.stringify(path.join(ROOT, "plugins/xc.fluxer/runtime/fluxer.js"))});
       module.exports = { id: "fluxer", setup: () => ({ client: {}, embed: f.helpers.embed, id: f.helpers.id, asArray: f.asArray, parseEmoji: f.parseEmoji }) };`,
    );

    const bundleBlocks = {
      "test.trigger": { source: fs.readFileSync(triggerFile, "utf8"), file: triggerFile },
      "test.capture": { source: fs.readFileSync(captureFile, "utf8"), file: captureFile },
    };
    for (const [id, rel] of Object.entries(blocks)) {
      const file = path.join(ROOT, rel);
      bundleBlocks[id] = { source: fs.readFileSync(file, "utf8"), file };
    }
    const bundle = {
      project: { name: "DynTest", mode: "test", settings: {}, data: {} },
      workspaces: { main: { name: "Main", nodes, links } },
      blocks: bundleBlocks,
      libs: [
        { source: fs.readFileSync(discordLibFile, "utf8"), file: discordLibFile },
        { source: fs.readFileSync(fluxerLibFile, "utf8"), file: fluxerLibFile },
      ],
      secrets: {},
    };
    globalThis.__xcDynResults = {};
    const errors = [];
    const runtime = start(bundle, { dataDir: tmp, filesDir: tmp, depsRoot: tmp, quiet: true });
    runtime.log.error = (msg) => errors.push(msg);
    await new Promise((r) => setTimeout(r, 40));
    runtime.fireSignal("go", eventData);
    await new Promise((r) => setTimeout(r, 120));
    const out = { ...globalThis.__xcDynResults };
    delete globalThis.__xcDynResults;
    return { out, errors };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

(async () => {
  const restoreDiscord = ensureDiscordMock();
  try {
    // 1. Core Map List + Filter List + List Tools inside full runtime (with ctx.fill & ctx.fillValue).
    {
      const roles = [
        { id: "101", name: "Admin", managed: false, position: 5, color: "#FF0000" },
        { id: "102", name: "BotRole", managed: true, position: 4, color: "#00FF00" },
        { id: "103", name: "VIP", managed: false, position: 2, color: "#0000FF" },
        { id: "104", name: "Member", managed: false, position: 1, color: "#888888" },
      ];
      const { out, errors } = await runGraph(
        {
          "core.filter_list": "plugins/xc.core/blocks/lists/filter_list.js",
          "core.map_list": "plugins/xc.core/blocks/lists/map_list.js",
          "core.list_tools": "plugins/xc.core/blocks/lists/list_tools.js",
        },
        {
          "1": { block: "test.trigger" },
          "2": { block: "core.filter_list", values: { property: "managed", check: "eq", value: "false" } },
          "3": { block: "core.list_tools", values: { tool: "sortBy", other: "-position" } },
          "4": { block: "core.map_list", values: { as: "option", optLabel: "${number}. ${item.name}", optValue: "${item.id}", optDesc: "Pos ${item.position}", optDefault: "${index === 0}" } },
          "5": { block: "core.map_list", values: { as: "text", format: "${number}) ${item.name}" } },
          "6": { block: "core.map_list", values: { as: "property", property: "name" } },
          "7": { block: "core.map_list", values: { as: "field", fieldName: "${item.name}", fieldValue: "ID: ${item.id}", fieldInline: true } },
          "8": { block: "core.list_tools", values: { tool: "page", other: "2, 2" } },
          "9": { block: "test.capture", values: { key: "options" } },
          "10": { block: "test.capture", values: { key: "texts" } },
          "11": { block: "test.capture", values: { key: "names" } },
          "12": { block: "test.capture", values: { key: "fields" } },
          "13": { block: "test.capture", values: { key: "page2" } },
        },
        [
          "1.roles > 2.list",
          "2.list > 3.list",
          "3.result > 4.list",
          "3.result > 5.list",
          "3.result > 6.list",
          "3.result > 7.list",
          "3.result > 8.list",
          "1.next > 9.in",
          "4.list > 9.value",
          "9.next > 10.in",
          "5.list > 10.value",
          "10.next > 11.in",
          "6.list > 11.value",
          "11.next > 12.in",
          "7.list > 12.value",
          "12.next > 13.in",
          "8.result > 13.value",
        ],
        { roles },
      );
      assert.deepStrictEqual(errors, []);
      assert.deepStrictEqual(out.names, ["Admin", "VIP", "Member"]);
      assert.deepStrictEqual(out.texts, ["1) Admin", "2) VIP", "3) Member"]);
      assert.deepStrictEqual(out.options, [
        { label: "1. Admin", value: "101", description: "Pos 5", default: true },
        { label: "2. VIP", value: "103", description: "Pos 2" },
        { label: "3. Member", value: "104", description: "Pos 1" },
      ]);
      assert.deepStrictEqual(out.fields, [
        { name: "Admin", value: "ID: 101", inline: true },
        { name: "VIP", value: "ID: 103", inline: true },
        { name: "Member", value: "ID: 104", inline: true },
      ]);
      assert.deepStrictEqual(out.page2.map((r) => r.name), ["Member"]);
    }

    // 2. Dynamic Builders in full runtime: Build Embed (Discord & Fluxer), Build Layout, Show Modal.
    {
      const shownModals = [];
      const interaction = {
        showModal: async (m) => shownModals.push(m),
      };
      const { out, errors } = await runGraph(
        {
          "discord.build_embed": "plugins/xc.discord/blocks/messages/build_embed.js",
          "fluxer.build_embed": "plugins/xc.fluxer/blocks/messages/build_embed.js",
          "discord.build_layout": "plugins/xc.discord/blocks/messages/build_layout.js",
          "discord.show_modal": "plugins/xc.discord/blocks/interactions/show_modal.js",
        },
        {
          "1": { block: "test.trigger" },
          "2": {
            block: "discord.build_embed",
            values: {
              embed: {
                title: "Shop",
                fields: [{ name: "Static", value: "Header", inline: false }],
                fields_from: "${rows}",
              },
            },
          },
          "3": {
            block: "fluxer.build_embed",
            values: {
              embed: {
                title: "Fluxer Shop",
                fields_from: "${rows}",
              },
            },
          },
          "4": {
            block: "discord.build_layout",
            values: {
              layout: {
                components: [
                  {
                    type: 17,
                    components: [
                      { type: 10, repeat_from: "${items}", content: "${number}. **${item.name}** (${currency})" },
                      {
                        type: 9,
                        repeat_from: "${items}",
                        components: [{ type: 10, content: "${item.name}" }],
                        accessory: { type: 2, style: 1, label: "Buy ${item.name}", custom_id: "buy:${item.id}" },
                      },
                      { type: 1, components: [{ type: 3, custom_id: "pick", options: [], options_from: "${choices}" }] },
                      { type: 1, components: [], buttons_from: "${btnNames}", button_id_prefix: "p:", button_style: 3 },
                      { type: 12, items: [], items_from: "${pics}" },
                    ],
                  },
                ],
              },
            },
          },
          "5": {
            block: "discord.show_modal",
            values: {
              form: {
                title: "Order",
                custom_id: "order",
                components: [
                  { type: 18, label: "Item", component: { type: 3, custom_id: "item", options: [], options_from: "${choices}" } },
                  { type: 18, label: "Plan", component: { type: 21, custom_id: "plan", options: [], options_from: "${plans}" } },
                  { type: 18, label: "Extras", component: { type: 22, custom_id: "extras", options: [], options_from: "${extras}" } },
                ],
              },
            },
          },
          "6": { block: "test.capture", values: { key: "embed" } },
          "7": { block: "test.capture", values: { key: "fluxerEmbed" } },
          "8": { block: "test.capture", values: { key: "layout" } },
        },
        [
          "1.next > 2.in",
          "2.next > 3.in",
          "3.next > 4.in",
          "4.next > 5.in",
          "5.next > 6.in",
          "2.embed > 6.value",
          "6.next > 7.in",
          "3.embed > 7.value",
          "7.next > 8.in",
          "4.layout > 8.value",
        ],
        {
          interaction,
          rows: [{ name: "Sword", value: "100g", inline: true }, "Shield | 80g"],
          items: [{ id: "a", name: "Sword" }, { id: "b", name: "Shield" }],
          currency: "gold",
          choices: [{ id: "r1", name: "Red Team" }, "Blue Team"],
          btnNames: ["One", "Two", "Three", "Four", "Five", "Six"],
          pics: ["https://example.com/1.png", { url: "https://example.com/2.png", description: "Two", spoiler: true }],
          plans: ["Free", "Pro"],
          extras: ["Gift wrap", "Express"],
        },
      );
      assert.deepStrictEqual(errors, []);
      // Discord Build Embed: 1 static + 2 dynamic fields.
      assert.strictEqual(out.embed.data.fields.length, 3);
      assert.deepStrictEqual(out.embed.data.fields[1], { name: "Sword", value: "100g", inline: true });
      assert.deepStrictEqual(out.embed.data.fields[2], { name: "Shield", value: "80g", inline: true });
      // Fluxer Build Embed: 2 dynamic fields.
      assert.strictEqual(out.fluxerEmbed.fields.length, 2);
      assert.strictEqual(out.fluxerEmbed.fields[0].name, "Sword");
      // Build Layout: Container children expanded, helper keys stripped, 6 buttons split into 2 rows (5 + 1).
      const container = out.layout.components[0];
      assert.strictEqual(container.type, 17);
      const texts = container.components.filter((c) => c.type === 10);
      assert.deepStrictEqual(texts.map((t) => t.content), ["1. **Sword** (gold)", "2. **Shield** (gold)"]);
      assert.strictEqual("repeat_from" in texts[0], false);
      const sections = container.components.filter((c) => c.type === 9);
      assert.strictEqual(sections.length, 2);
      assert.strictEqual(sections[1].accessory.custom_id, "buy:b");
      const selectRow = container.components.find((c) => c.type === 1 && c.components[0].type === 3);
      assert.strictEqual("options_from" in selectRow.components[0], false);
      assert.deepStrictEqual(selectRow.components[0].options, [
        { label: "Red Team", value: "r1" },
        { label: "Blue Team", value: "Blue Team" },
      ]);
      const btnRows = container.components.filter((c) => c.type === 1 && c.components[0].type === 2);
      assert.strictEqual(btnRows.length, 2);
      assert.strictEqual(btnRows[0].components.length, 5);
      assert.strictEqual(btnRows[1].components.length, 1);
      assert.strictEqual(btnRows[1].components[0].custom_id, "p:Six");
      assert.strictEqual(btnRows[1].components[0].style, 3);
      const gallery = container.components.find((c) => c.type === 12);
      assert.strictEqual("items_from" in gallery, false);
      assert.strictEqual(gallery.items.length, 2);
      assert.strictEqual(gallery.items[1].spoiler, true);
      // Show Modal: Select, RadioGroup, CheckboxGroup expanded and helper keys stripped.
      assert.strictEqual(shownModals.length, 1);
      const modalData = shownModals[0].data;
      assert.strictEqual(modalData.components[0].component.options.length, 2);
      assert.strictEqual("options_from" in modalData.components[0].component, false);
      assert.strictEqual(modalData.components[1].component.options.length, 2);
      assert.strictEqual(modalData.components[2].component.options.length, 2);
    }

    // 3. Standalone Select Menu: skips untouched default "red | Red\nblue | Blue", handles Discord entities, custom property mapping, and defaultValues.
    {
      const ctx = { authored: () => true, discord: { helpers: discordLib.helpers } };
      const { menu } = selectMenu.run({
        fields: {
          menuType: "string",
          customId: "roles",
          options: "red | Red\nblue | Blue",
          items: [{ id: "10", name: "Alpha" }, { id: "20", name: "Beta" }],
          placeholder: "Pick",
          min: 1,
          max: 2,
        },
        ctx,
      });
      assert.deepStrictEqual(menu.data.options, [
        { label: "Alpha", value: "10" },
        { label: "Beta", value: "20" },
      ]);

      // Property mapping
      const mapped = selectMenu.run({
        fields: {
          menuType: "string",
          customId: "shop",
          options: "red | Red\nblue | Blue",
          items: [{ sku: "s1", meta: { title: "Potion" }, info: "Heals 50 HP" }],
          labelField: "meta.title",
          valueField: "sku",
          descriptionField: "info",
        },
        ctx,
      });
      assert.deepStrictEqual(mapped.menu.data.options, [{ label: "Potion", value: "s1", description: "Heals 50 HP" }]);

      // Entity select defaultValues
      const roleSel = selectMenu.run({
        fields: { menuType: "role", customId: "r", defaultValues: [{ id: "111" }, "<@&222>"] },
        ctx,
      });
      assert.deepStrictEqual(roleSel.menu.data.default_values, [
        { id: "111", type: "role" },
        { id: "222", type: "role" },
      ]);
    }

    // 4. Buttons from List.
    {
      const ctx = { discord: { helpers: discordLib.helpers } };
      const res = buttonsFromList.run({
        fields: { items: ["Support", "Billing", { label: "Docs", url: "https://example.com" }], style: "primary", idPrefix: "ticket:" },
        ctx,
      });
      assert.strictEqual(res.count, 3);
      assert.strictEqual(res.buttons[0].data.custom_id, "ticket:Support");
      assert.strictEqual(res.buttons[1].data.custom_id, "ticket:Billing");
      assert.strictEqual(res.buttons[2].data.style, 5);
      assert.strictEqual(res.buttons[2].data.url, "https://example.com");
    }

    // 5. Create Poll with dynamic items skips untouched Yes/No default.
    {
      let sent = null;
      const channel = { type: 0, send: async (p) => { sent = p; return { id: "m1", poll: { id: "p1" } }; } };
      await createPoll.run({
        fields: { channel, question: "Movie?", answers: "Yes\nNo", items: ["🍿 Dune", { text: "Matrix", emoji: "💊" }], hours: 12 },
        ctx: { authored: () => true, discord: { helpers: discordLib.helpers } },
      });
      assert.deepStrictEqual(sent.poll.answers, [
        { text: "Dune", emoji: "🍿" },
        { text: "Matrix", emoji: "💊" },
      ]);
    }

    // 6. Multi-item Discord & Fluxer actions: Add Reaction, Add/Remove Role, Forum Tags, Create Forum Post, Welcome Screen, Onboarding, Fluxer react/roles.
    {
      const reacted = [];
      await addReaction.run({ fields: { message: { react: async (e) => reacted.push(e) }, emoji: ["👍", "🔥"] } });
      assert.deepStrictEqual(reacted, ["👍", "🔥"]);

      const addedRoles = [];
      await addRole.run({ fields: { member: { roles: { add: async (r) => addedRoles.push(r) } }, roleId: [{ id: "1" }, "<@&2>"] }, ctx: {} });
      assert.deepStrictEqual(addedRoles, [["1", "2"]]);

      const removedRoles = [];
      await removeRole.run({ fields: { member: { roles: { remove: async (r) => removedRoles.push(r) } }, role: ["1", "2"] }, ctx: {} });
      assert.deepStrictEqual(removedRoles, [["1", "2"]]);

      let applied = null;
      const forum = { availableTags: [{ id: "t1", name: "Bug" }, { id: "t2", name: "Solved" }] };
      await forumTags.run({ fields: { action: "apply", post: { parent: forum, setAppliedTags: async (ids) => { applied = ids; } }, tags: ["Bug", { id: "t2", name: "Solved" }] }, ctx: {} });
      assert.deepStrictEqual(applied, ["t1", "t2"]);

      let createdPost = null;
      await createForumPost.run({
        fields: { forum: { type: 15, availableTags: forum.availableTags, threads: { create: async (o) => { createdPost = o; return { id: "th1" }; } } }, title: "Help", text: "Hi", tags: ["Bug"] },
      });
      assert.deepStrictEqual(createdPost.appliedTags, ["t1"]);

      let wsEdit = null;
      await welcomeScreen.run({
        fields: { action: "set", server: { fetchWelcomeScreen: async () => ({}), editWelcomeScreen: async (e) => { wsEdit = e; return { enabled: true, description: "", welcomeChannels: new Map() }; } }, enabled: true, channels: [{ channel: { id: "123" }, description: "Rules", emoji: "📜" }] },
      });
      assert.strictEqual(wsEdit.welcomeChannels[0].channel, "123");

      let obEdit = null;
      await onboarding.run({
        fields: { action: "set", server: { fetchOnboarding: async () => ({ defaultChannels: new Map(), prompts: new Map() }), editOnboarding: async (e) => { obEdit = e; return { enabled: true, mode: 0, defaultChannels: new Map(), prompts: new Map() }; } }, enabled: true, mode: "keep", prompts: [{ title: "Games?", options: [] }] },
      });
      assert.strictEqual(obEdit.prompts[0].title, "Games?");

      const fReact = [];
      await fluxerMsgAction.run({ fields: { message: { react: async (e) => fReact.push(e) }, action: "react", emoji: ["👍", "<:ok:99>"] }, ctx: { fluxer: { parseEmoji: fluxerLib.parseEmoji } } });
      assert.deepStrictEqual(fReact, ["👍", "ok:99"]);

      const fRoles = [];
      await fluxerChangeRole.run({
        fields: { member: { roles: { has: () => false, add: async (r) => fRoles.push(r) } }, action: "add", role: [{ id: "55" }, "<@&66>"] },
        ctx: { fluxer: { id: fluxerLib.helpers.id } },
      });
      assert.deepStrictEqual(fRoles, ["55", "66"]);
    }

    // 7. Standalone List Tools unit checks (sortDesc, flatten).
    assert.deepStrictEqual(listTools.run({ fields: { list: [1, 3, 2], tool: "sortDesc" } }).result, [3, 2, 1]);
    assert.deepStrictEqual(listTools.run({ fields: { list: [[1, 2], [3]], tool: "flatten" } }).result, [1, 2, 3]);

    console.log("dynamic lists test passed");
  } finally {
    restoreDiscord();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
