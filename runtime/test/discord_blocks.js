// Checks the Discord blocks without Discord: every block file is well formed,
// and the blocks that only work with text and dates give the right results.
// Usage: node runtime/test/discord_blocks.js
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { ungroupBlock } = require("../circuit-runtime.js");

const dir = path.join(__dirname, "..", "..", "plugins", "xc.discord", "blocks");
const all = {};
for (const group of fs.readdirSync(dir)) {
  for (const f of fs.readdirSync(path.join(dir, group))) {
    const block = ungroupBlock(require(path.join(dir, group, f)));
    assert.ok(block.id && block.name && block.description, `${group}/${f}: id, name and description`);
    assert.ok(["event", "action", "value"].includes(block.kind), `${block.id}: kind`);
    assert.ok(!all[block.id], `${block.id}: unique id`);
    for (const [key, field] of Object.entries(block.fields || {})) assert.ok(field.type, `${block.id}.${key}: type`);
    if (block.kind === "event") assert.strictEqual(typeof block.listen, "function", `${block.id}: listen()`);
    else assert.strictEqual(typeof block.run, "function", `${block.id}: run()`);
    all[block.id] = block;
  }
}

// Events give their Discord/Fluxer objects (interaction, user, member,
// channel, message, server …) first, plain values (texts, ids, lists) after.
{
  const isObject = (t) => /^(discord|fluxer)\.[a-z_]+\??$/.test(String(t)) && !/component|embed|layout/.test(t);
  for (const block of Object.values(all).filter((b) => b.kind === "event")) {
    const kinds = Object.values(block.outputs || {}).map((o) => isObject(o.type));
    assert.ok(kinds.indexOf(false) < 0 || !kinds.slice(kinds.indexOf(false)).includes(true), `${block.id}: objects come before plain values in its outputs`);
  }
}

const run = (id, fields) => all[id].run({ fields: { ...defaults(id), ...fields }, ctx: {} });
const defaults = (id) => Object.fromEntries(Object.entries(all[id].fields || {}).filter(([, f]) => "default" in f).map(([k, f]) => [k, f.default]));

// Mention: users, roles and channels.
assert.strictEqual(run("discord.mention", { target: { id: "1", username: "ada" } }).text, "<@1>");
assert.strictEqual(run("discord.mention", { target: { id: "2", hexColor: "#fff" } }).text, "<@&2>");
assert.strictEqual(run("discord.mention", { target: { id: "3", isTextBased: () => true } }).text, "<#3>");
assert.strictEqual(run("discord.mention", { target: "4", kind: "role" }).text, "<@&4>");

// Timestamp.
assert.strictEqual(run("discord.timestamp", { date: "2026-01-01T00:00:00Z", style: "R" }).text, "<t:1767225600:R>");
assert.throws(() => run("discord.timestamp", { date: "not a date" }), /isn't a date/);

// Discord Text.
const fmt = (style, text, extra = {}) => run("discord.discord_text", { style, text, ...extra }).text;
assert.strictEqual(fmt("bold", "hi"), "**hi**");
assert.strictEqual(fmt("codeblock", "x = 1", { language: "py" }), "```py\nx = 1\n```");
assert.strictEqual(fmt("quote", "a\nb"), "> a\n> b");
assert.strictEqual(fmt("subtext", "small"), "-# small");
assert.strictEqual(fmt("link", "site", { url: "https://x.y" }), "[site](https://x.y)");
assert.strictEqual(fmt("escape", "*not bold*"), "\\*not bold\\*");

// Build Layout: placeholders are filled in every text, and pictures and files
// that are not on the web are attached.
{
  const layout = {
    components: [
      { type: 17, accent_color: 1, components: [{ type: 10, content: "Hi {who}" }, { type: 9, components: [{ type: 10, content: "x" }], accessory: { type: 11, media: { url: "C:/pics/cat.png" } } }] },
      { type: 12, items: [{ media: { url: "https://x.example/a.png" } }, { media: { url: "/tmp/cat.png" } }] },
      { type: 13, file: { url: "attachment://log.txt" } },
    ],
  };
  const fill = (s, f) => s.replace(/\{(\w+)\}/g, (w, k) => (k in f ? String(f[k]) : w));
  const out = all["discord.build_layout"].run({ fields: { layout, who: "Ada" }, ctx: { fill } }).layout;
  assert.strictEqual(out.components[0].components[0].content, "Hi Ada");
  assert.strictEqual(out.components[0].components[1].accessory.media.url, "attachment://cat.png");
  assert.strictEqual(out.components[1].items[0].media.url, "https://x.example/a.png");
  assert.strictEqual(out.components[1].items[1].media.url, "attachment://1-cat.png", "two files with one name");
  assert.deepStrictEqual(out.files.map((f) => f.name), ["cat.png", "1-cat.png"]);
  assert.strictEqual(layout.components[0].components[0].content, "Hi {who}", "the design itself is unchanged");
}

// Slash commands: names with spaces are subcommands and groups.
const { toDiscordCommands, registrationPlan, sameCommands, shardOptions } = require("../../plugins/xc.discord/runtime/discord.js");

// The Shards setting.
assert.deepStrictEqual(shardOptions(""), {});
assert.deepStrictEqual(shardOptions("1"), {}, "one shard is no sharding");
assert.deepStrictEqual(shardOptions(" Auto "), { shards: "auto" });
assert.deepStrictEqual(shardOptions("3"), { shards: [0, 1, 2], shardCount: 3 });

// Registering slash commands: only when something changed, and old ones are cleared.
{
  const ping = [{ name: "ping", description: "Pong" }];
  const first = registrationPlan(ping, "global", null);
  assert.deepStrictEqual(first.steps, [{ scope: "global", list: ping }]);
  assert.deepStrictEqual(registrationPlan(ping, "global", first.record).steps, [], "unchanged commands aren't sent again");
  assert.deepStrictEqual(registrationPlan([], "global", first.record).steps, [{ scope: "global", list: [] }], "deleting the last command clears it");
  assert.deepStrictEqual(registrationPlan([], "global", null).steps, [], "nothing registered, nothing to clear");
  assert.deepStrictEqual(
    registrationPlan(ping, "123", first.record).steps,
    [{ scope: "global", list: [] }, { scope: "123", list: ping }],
    "moving to the dev server clears the global ones",
  );
  // With what Discord has: sent again when it differs, whatever was sent last time.
  const ours = [{ name: "ping", description: "Pong", options: [{ type: 3, name: "who", description: "Who", required: false }], contexts: [0, 1] }];
  // Discord's answer: defaults left out, ids and versions added, contexts in its order.
  const discord = [{ id: "1", application_id: "2", version: "3", type: 1, name: "ping", description: "Pong", options: [{ type: 3, name: "who", description: "Who" }], contexts: [1, 0], integration_types: [0], default_member_permissions: null, nsfw: false, name_localizations: null }];
  assert.ok(sameCommands(discord, ours), "the same commands, as Discord returns them");
  assert.deepStrictEqual(registrationPlan(ours, "global", first.record, discord).steps, [], "in sync: nothing sent");
  const edited = [{ ...discord[0], description: "Changed in the portal" }];
  assert.deepStrictEqual(registrationPlan(ours, "global", registrationPlan(ours, "global", null).record, edited).steps, [{ scope: "global", list: ours }], "changed on Discord: sent again");
  assert.deepStrictEqual(registrationPlan(ours, "global", registrationPlan(ours, "global", null).record, []).steps, [{ scope: "global", list: ours }], "removed on Discord: sent again");
  assert.deepStrictEqual(registrationPlan([], "global", null, discord).steps, [{ scope: "global", list: [] }], "left on Discord but deleted here: cleared");
  assert.deepStrictEqual(registrationPlan([], "global", null, []).steps, [], "nothing on either side");
  const menu = [{ name: "Report", type: 3 }];
  assert.ok(sameCommands([{ id: "4", type: 3, name: "Report", description: "", contexts: [0, 1, 2], integration_types: [0] }], menu), "a menu entry with Discord's own contexts");
}
const cmds = toDiscordCommands(
  [
    { name: "ping", description: "Pong", options: [], dm: true },
    { name: "ticket open", description: "Open", options: [{ name: "topic", type: "string", description: "What", autocomplete: true }, { name: "n", type: "integer", description: "N", required: true }], permission: "ManageMessages" },
    { name: "ticket close", description: "Close", options: [] },
    { name: "admin config set", description: "Set", options: [] },
  ],
  (name) => (name === "ManageMessages" ? "8192" : undefined),
);
const byName = Object.fromEntries(cmds.map((c) => [c.name, c]));
assert.deepStrictEqual(byName.ping.contexts, [0, 1], "works in DMs");
assert.deepStrictEqual(byName.ticket.options.map((o) => [o.type, o.name]), [[1, "open"], [1, "close"]]);
assert.deepStrictEqual(byName.ticket.options[0].options.map((o) => o.name), ["n", "topic"], "required options first");
assert.strictEqual(byName.ticket.options[0].options[1].autocomplete, true);
assert.strictEqual(byName.ticket.default_member_permissions, "8192");
assert.deepStrictEqual(byName.ticket.contexts, [0]);
assert.strictEqual(byName.admin.options[0].type, 2, "three words make a group");
assert.strictEqual(byName.admin.options[0].options[0].name, "set");

// Every setting (translations, choices, lengths, places, installs) gives the same
// JSON as the editor's JSON view (crates/circuit-editor/src/slash.rs checks this file too).
const permissionBits = { ManageMessages: "8192", KickMembers: "2", BanMembers: "4" };
assert.deepStrictEqual(
  toDiscordCommands(require("./fixtures/slash-input.json"), (n) => permissionBits[n]),
  require("./fixtures/slash-discord.json"),
);
// Turned-off commands aren't registered.
assert.deepStrictEqual(
  toDiscordCommands([{ name: "ping", description: "P" }, { name: "admin ban", description: "B", disabled: true }]).map((c) => c.name),
  ["ping"],
);

// Show Modal: a box's filled-in text that is empty or shorter than the
// box's least characters is left out (Discord would refuse the whole form).
{
  const { fitTexts } = require(path.join(dir, "interactions", "show_modal.js"));
  const said = [];
  const form = fitTexts(
    [
      { type: 18, label: "Colour", component: { type: 4, custom_id: "c", min_length: 7, value: "#FFF" } },
      { type: 18, label: "Name", component: { type: 4, custom_id: "n", value: "", placeholder: "" } },
      { type: 18, label: "Short", component: { type: 4, custom_id: "s", max_length: 3, value: "abcdef" } },
      { type: 18, label: "Fine", component: { type: 4, custom_id: "f", min_length: 2, value: "ok" } },
    ],
    (t) => said.push(t),
  );
  assert.ok(!("value" in form[0].component) && said[0].includes('"Colour"') && said[0].includes("7"), said.join(" | "));
  assert.ok(!("value" in form[1].component) && !("placeholder" in form[1].component));
  assert.strictEqual(form[2].component.value, "abc");
  assert.strictEqual(form[3].component.value, "ok");
}

// Colours: hex with or without its #, picked or from an input or ${…}.
{
  const fill = (s, f) => s.replace(/\$\{(\w+)\}/g, (w, k) => (k in f ? String(f[k]) : w));
  // Build Embed needs discord.js (there when it's installed next to the tests).
  let discordJs = true;
  try {
    require.resolve("discord.js");
  } catch {
    discordJs = false;
  }
  if (discordJs) {
    const embedColor = (color, extra = {}) => all["discord.build_embed"].run({ fields: { embed: { color, title: "x" }, ...extra }, ctx: { fill } }).embed.data.color;
    assert.strictEqual(embedColor("#FF5CA8"), 0xff5ca8);
    assert.strictEqual(embedColor("ff5ca8"), 0xff5ca8);
    assert.strictEqual(embedColor("#F5A"), 0xff55aa);
    assert.strictEqual(embedColor("${c}", { c: "00D8F0" }), 0x00d8f0);
    assert.strictEqual(embedColor("${c}", { c: "#00D8F0" }), 0x00d8f0);
    assert.strictEqual(embedColor(""), undefined, "no colour");
    assert.throws(() => embedColor("${c}", { c: "red" }), /"red" isn't a hex color/);

    // Empty evaluated URLs / texts (e.g. a server without a banner or icon) are skipped
    // instead of crashing EmbedBuilder with "Received one or more errors", and invalid
    // non-empty URLs name the exact field.
    const warned = [];
    const build = (embed, extra = {}) =>
      all["discord.build_embed"].run({
        fields: { embed, ...extra },
        ctx: { fill, log: { warn: (m) => warned.push(m) } },
      }).embed.data;
    const clean = build(
      {
        title: "${t}",
        url: "${u}",
        description: "${d}",
        image: "${banner}",
        thumbnail: "${thumb}",
        author: { name: "Server", icon: "${icon}", url: "${u}" },
        footer: { text: "Footer", icon: "${icon}" },
        fields: [{ name: "Info", value: "Ok" }],
      },
      { t: "", u: "", d: "", banner: "", thumb: "", icon: "" },
    );
    assert.strictEqual(clean.image, undefined);
    assert.strictEqual(clean.thumbnail, undefined);
    assert.strictEqual(clean.author.icon_url, undefined);
    assert.strictEqual(clean.footer.icon_url, undefined);
    assert.throws(() => build({ title: "Hi", image: "${banner}" }, { banner: "not-a-url" }), /Embed Image URL isn't a valid/);
    build({ title: "Hi", author: { name: "", icon: "https://example.com/a.png" }, footer: { text: "", icon: "https://example.com/f.png" } });
    assert.strictEqual(warned.length, 2, "warns when author/footer icon has no name/text");
  }

  const layoutAccent = (accent, extra = {}) => all["discord.build_layout"].run({ fields: { layout: { components: [{ type: 17, accent_color: accent, components: [] }] }, ...extra }, ctx: { fill } }).layout.components[0].accent_color;
  assert.strictEqual(layoutAccent(0x123456), 0x123456, "a picked one stays a number");
  assert.strictEqual(layoutAccent("${c}", { c: "FF5CA8" }), 0xff5ca8);
  assert.strictEqual(layoutAccent("${c}", { c: "" }), undefined, "empty: none");

  (async () => {
    let made, edited;
    const server = { roles: { create: async (o) => (made = o) } };
    for (const [given, want] of [["#99AAB5", 0x99aab5], ["99AAB5", 0x99aab5], [0x112233, 0x112233], ["", undefined]]) {
      await all["discord.create_role"].run({ fields: { ...defaults("discord.create_role"), server, name: "r", color: given } });
      assert.strictEqual(made.color, want, `Create Role with ${given}`);
    }
    await assert.rejects(all["discord.create_role"].run({ fields: { ...defaults("discord.create_role"), server, name: "r", color: "#GG0000" } }), /isn't a hex color/);
    const role = { edit: async (o) => (edited = o) };
    await all["discord.edit_role"].run({ fields: { ...defaults("discord.edit_role"), role, color: "5865f2" } });
    assert.strictEqual(edited.color, 0x5865f2);
    await all["discord.edit_role"].run({ fields: { ...defaults("discord.edit_role"), role, color: "" } });
    assert.ok(!("color" in edited), "empty keeps it");
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

// Send Message to a channel given by its id (typed in, or <#id>), also where
// the app doesn't look ids up before the block runs.
(async () => {
  const sent = [];
  const channels = { 42: { id: "42", send: async (p) => (sent.push(p.content), { id: "m1" }) } };
  const ctx = { discord: { client: { channels: { fetch: async (id) => channels[id] ?? Promise.reject(new Error("Unknown Channel")) } } } };
  const send = (channel) => all["discord.send_message"].run({ fields: { ...defaults("discord.send_message"), mode: "send", text: "hi", channel }, ctx });
  await send(" 42 ");
  await send("<#42>");
  await send(channels[42]);
  assert.deepStrictEqual(sent, ["hi", "hi", "hi"]);
  await assert.rejects(send("999"), /no channel with the id "999"/);
  await assert.rejects(send("general"), /no channel with the id "general"/);
  // Send to channel uses the channel even with an interaction still wired
  // from when it replied (that interaction has no send).
  const stale = { reply: async () => assert.fail("replied instead of sending"), isRepliable: () => true };
  await all["discord.send_message"].run({ fields: { ...defaults("discord.send_message"), mode: "send", text: "hi", channel: channels[42], interaction: stale }, ctx });
  assert.ok(!stale.xcAnswering, "the interaction is left to be answered");
  // A channel kept as data (a variable, Stored Data): found again by its id.
  await send({ id: "42", name: "general" });
  assert.deepStrictEqual(sent, ["hi", "hi", "hi", "hi", "hi"]);
  // One that takes no messages says so.
  channels[50] = { id: "50", name: "Info" };
  await assert.rejects(send("50"), /Channel "Info": messages can't be sent to it/);
  await assert.rejects(send(null), /Connect the channel/);
  // Delete after: answers to an interaction are deleted through it (that
  // works for private replies too), follow-ups by their id; channel messages
  // as messages. Defer, then delete thinks and takes it away, and a later
  // reply comes as a new message.
  {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const calls = [];
    const fake = () => ({
      deferred: false,
      replied: false,
      async reply(p) {
        this.replied = true;
        calls.push(`reply${p.flags ? " private" : ""}`);
        return { resource: { message: { id: "r", delete: async () => calls.push("message.delete r") } } };
      },
      async followUp() {
        calls.push("followUp");
        return { id: "f", delete: async () => calls.push("message.delete f") };
      },
      async deferReply() {
        this.deferred = true;
        calls.push("deferReply");
      },
      async editReply() {
        calls.push("editReply");
        return { id: "e", delete: async () => {} };
      },
      async deleteReply(m) {
        calls.push(`deleteReply ${m ? m.id : "@original"}`);
      },
    });
    const sendWith = (fields) => all["discord.send_message"].run({ fields: { ...defaults("discord.send_message"), text: "hi", ...fields }, ctx: { log: { warn: (t) => calls.push(`warn ${t}`) } } });
    await sendWith({ mode: "reply", private: true, deleteAfter: 0.01, interaction: fake() });
    await wait(60);
    assert.deepStrictEqual(calls.splice(0), ["reply private", "deleteReply @original"], "a private reply goes through the interaction");
    await sendWith({ mode: "followup", deleteAfter: 0.01, interaction: fake() });
    await wait(60);
    assert.deepStrictEqual(calls.splice(0), ["followUp", "deleteReply f"]);
    const thinking = fake();
    await sendWith({ mode: "deferDelete", deleteAfter: 0, interaction: thinking });
    assert.deepStrictEqual(calls.splice(0), ["deferReply", "deleteReply @original"], "thinks, then it's gone");
    await sendWith({ mode: "reply", interaction: thinking });
    assert.deepStrictEqual(calls.splice(0), ["followUp"], "after it, a reply is a new message");
    const sentHere = { id: "c", delete: async () => calls.push("message.delete c") };
    await sendWith({ mode: "send", deleteAfter: 0.01, channel: { id: "9", send: async () => sentHere } });
    await wait(60);
    assert.deepStrictEqual(calls.splice(0), ["message.delete c"]);
  }
  // Channel Info: a text channel in a category, a thread, a category.
  {
    class Collection extends Map {}
    const info = (channel, what) => all["discord.channel_info"].run({ fields: { channel, info: what }, ctx: {} }).then((o) => o.result);
    const category = { id: "c1", type: 4, name: "Talk", children: { cache: new Collection([["b", { id: "b", position: 2 }], ["a", { id: "a", position: 1 }]]) } };
    const pinnedMessage = { id: "m2" };
    const text = {
      id: "t1", type: 0, name: "general", topic: "Hi", parent: category, rateLimitPerUser: 5, nsfw: false,
      members: new Collection([["u1", { id: "u1" }]]), lastMessageId: "m1",
      messages: { fetch: async (id) => ({ id }), fetchPins: async () => ({ items: [{ message: pinnedMessage }] }) },
    };
    const thread = { id: "th", type: 11, parent: text, ownerId: "u9", memberCount: 7, archived: true, members: { cache: new Collection([["u1", { guildMember: { id: "u1" } }]]) }, client: { users: { fetch: async (id) => ({ id }) } } };
    assert.deepStrictEqual(
      [await info(text, "name"), await info(text, "kind"), await info(text, "mention"), await info(text, "slowmode"), await info(text, "category"), await info(text, "parent")],
      ["general", "Text", "<#t1>", 5, category, null],
    );
    assert.deepStrictEqual((await info(text, "members")).map((m) => m.id), ["u1"], "a list, not a Collection");
    assert.deepStrictEqual([(await info(text, "lastMessage")).id, (await info(text, "pinned"))[0]], ["m1", pinnedMessage]);
    assert.deepStrictEqual((await info(category, "channels")).map((c) => c.id), ["a", "b"], "in their order");
    assert.deepStrictEqual([await info(thread, "isThread"), await info(thread, "parent"), await info(thread, "category"), await info(thread, "memberCount"), (await info(thread, "owner")).id, await info(thread, "archived")], [true, text, null, 7, "u9", true]);
    assert.deepStrictEqual((await info(thread, "members")).map((m) => m.id), ["u1"], "a thread's members are server members");
    // Channel Info › Members / Member count loads full server members when cache is incomplete:
    // via gateway fetch() when GuildMembers intent is active, or REST list() otherwise,
    // and warns cleanly without hanging when Server Members Intent is disabled in Discord.
    {
      const makeChannel = (hasIntent, listImpl) => {
        const cache = new Collection([["bot", { id: "bot" }]]);
        const guild = {
          memberCount: 25,
          client: { options: { intents: { has: (bit) => hasIntent && bit === 2 } } },
          members: {
            cache,
            fetch: async () => {
              for (let i = 1; i <= 24; i++) cache.set(`u${i}`, { id: `u${i}` });
              return cache;
            },
            list: listImpl
              ? (opts) => listImpl(cache, opts)
              : async () => {
                  for (let i = 1; i <= 24; i++) cache.set(`u${i}`, { id: `u${i}` });
                  return cache;
                },
          },
        };
        return { id: "t2", type: 0, guild, get members() { return cache; } };
      };
      const chGateway = makeChannel(true);
      assert.strictEqual(await info(chGateway, "memberCount"), 25, "fetches all 25 members with GuildMembers intent");
      const chRest = makeChannel(false);
      assert.strictEqual(await info(chRest, "memberCount"), 25, "falls back to REST members.list() when portal intent is on");
      const warns = [];
      const chDenied = makeChannel(false, async () => {
        const err = new Error("Missing Access");
        err.code = 50001;
        throw err;
      });
      const deniedCount = (await all["discord.channel_info"].run({ fields: { channel: chDenied, info: "memberCount" }, ctx: { log: { warn: (m) => warns.push(m) } } })).result;
      assert.strictEqual(deniedCount, 1, "falls back to cached members on 50001 without hanging");
      assert.strictEqual(warns.length, 1);
      assert.match(warns[0], /Server Members Intent/);
    }
    // Server Info: channelCount and roleCount fall back to fetch() when cache is empty,
    // and Channel Tools › List › Threads uses fetchActiveThreads().
    {
      const guild = {
        memberCount: null,
        approximateMemberCount: 25,
        channels: {
          cache: new Collection(),
          fetch: async () => new Collection([["c1", { id: "c1", name: "general", type: 0 }], ["c2", { id: "c2", name: "voice", type: 2 }]]),
          fetchActiveThreads: async () => ({ threads: new Collection([["th1", { id: "th1", name: "help", type: 11 }]]) }),
        },
        roles: { cache: new Collection(), fetch: async () => new Collection([["r1", { id: "r1" }], ["r2", { id: "r2" }], ["r3", { id: "r3" }]]) },
      };
      const sInfo = (what) => all["discord.server_info"].run({ fields: { server: guild, info: what }, ctx: {} }).then((o) => o.result);
      assert.strictEqual(await sInfo("channelCount"), 2);
      assert.strictEqual(await sInfo("roleCount"), 3);
      assert.strictEqual(await sInfo("memberCount"), 25);
      const listed = await all["discord.channel_tools"].run({ fields: { ...defaults("discord.channel_tools"), action: "list", server: guild, type: "thread" }, ctx: {} });
      assert.deepStrictEqual(listed.channels.map((c) => c.id), ["th1"], "lists active threads via fetchActiveThreads()");
    }
    await assert.rejects(info(null, "name"), /Connect the channel/);
    for (const [key, choice] of Object.entries(all["discord.channel_info"].fields.info.choices)) {
      const out = all["discord.channel_info"].define({ values: { info: key } }).outputs.result;
      assert.ok(out.type && out.label === choice, `channel info ${key}: typed output`);
    }
  }
  // Read From Message: a part picked step by step, then what to take out of it.
{
  const json = (x) => ({ toJSON: () => x });
  const message = {
    content: "Hi <@111> and <@!222>, see <#333> and <@&444>.\nOrder #58 costs 12.50 at https://example.com/a?b=1 <:ok:999>",
    embeds: [
      json({ title: "Ticket", description: "Opened by <@111>", url: "https://example.com/t", color: 0x00d8f0, author: { name: "Support" }, footer: { text: "Case 7" }, image: { url: "https://img/1.png" }, timestamp: "2026-01-01T00:00:00.000Z", fields: [{ name: "Reason", value: "Spam" }, { name: "Priority", value: "High", inline: true }] }),
      json({ description: "Second" }),
    ],
    components: [
      json({ type: 1, components: [{ type: 2, label: "Close", custom_id: "ticket-close", style: 4 }, { type: 2, label: "Docs", url: "https://docs", style: 5, disabled: true, emoji: { name: "\u{1F4C4}" } }] }),
      json({ type: 1, components: [{ type: 3, custom_id: "pick", placeholder: "Choose", options: [{ label: "One", value: "1" }, { label: "Two", value: "2" }] }] }),
    ],
    attachments: new Map([["1", { url: "https://cdn/a.png", name: "a.png", size: 120, contentType: "image/png" }], ["2", { url: "https://cdn/b.txt", name: "b.txt", size: 9, contentType: "text/plain" }]]),
    mentions: { users: new Map([["111", { id: "111" }]]), roles: new Map(), channels: new Map([["333", { id: "333" }]]), everyone: false },
  };
  const read = (fields) => run("discord.read_message", { message, ...fields });
  const shape = (values) => all["discord.read_message"].define({ values });

  // Its text, and what to take out of it.
  assert.strictEqual(read({}).result, message.content);
  assert.deepStrictEqual(read({ then: "userMentions" }).result, ["111", "222"]);
  assert.deepStrictEqual(read({ then: "roleMentions" }).result, ["444"]);
  assert.deepStrictEqual(read({ then: "channelMentions" }).result, ["333"]);
  assert.deepStrictEqual(read({ then: "links" }).result, ["https://example.com/a?b=1"]);
  assert.deepStrictEqual(read({ then: "numbers" }).result, [111, 222, 333, 444, 58, 12.5, 1, 999]);
  assert.deepStrictEqual(read({ then: "emoji" }).result, ["<:ok:999>"]);
  assert.strictEqual(read({ then: "lines" }).result.length, 2);
  assert.strictEqual(read({ then: "regex", pattern: "order #(\\d+)" }).result, "Order #58");
  assert.strictEqual(read({ then: "regex", pattern: "order #(\\d+)", take: "group" }).result, "58");
  assert.strictEqual(read({ then: "regex", pattern: "order #(\\d+)", take: "group", ignoreCase: false }).result, "");
  assert.deepStrictEqual(read({ then: "regex", pattern: "<@!?\\d+>", take: "all" }).result, ["<@111>", "<@!222>"]);
  assert.throws(() => read({ then: "regex", pattern: "(" }), /isn't a valid regular expression/);

  // An embed's parts.
  assert.strictEqual(read({ part: "embed" }).result, "Opened by <@111>");
  assert.strictEqual(read({ part: "embed", embedPart: "title" }).result, "Ticket");
  assert.strictEqual(read({ part: "embed", embedPart: "color" }).result, "#00D8F0");
  assert.strictEqual(read({ part: "embed", embedPart: "author" }).result, "Support");
  assert.strictEqual(read({ part: "embed", embedPart: "footer" }).result, "Case 7");
  assert.strictEqual(read({ part: "embed", embedPart: "image" }).result, "https://img/1.png");
  assert.strictEqual(read({ part: "embed", embedPart: "timestamp" }).result.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.strictEqual(read({ part: "embed", embedPart: "field", fieldName: " reason " }).result, "Spam");
  assert.strictEqual(read({ part: "embed", embedPart: "fieldNumber", fieldNumber: 2 }).result, "High");
  assert.strictEqual(read({ part: "embed", embedPart: "fieldNumber", fieldNumber: 9 }).result, "");
  assert.deepStrictEqual(read({ part: "embed", embedPart: "fields" }).result, [{ name: "Reason", value: "Spam", inline: false }, { name: "Priority", value: "High", inline: true }]);
  assert.strictEqual(read({ part: "embed", embedPart: "text" }).result, "Support\nTicket\nOpened by <@111>\nReason\nSpam\nPriority\nHigh\nCase 7");
  assert.strictEqual(read({ part: "embed", embedPart: "whole" }).result.title, "Ticket");
  assert.strictEqual(read({ part: "embed", embed: "2" }).result, "Second");
  assert.strictEqual(read({ part: "embed", embed: "last" }).result, "Second");
  assert.deepStrictEqual(read({ part: "embed", embed: "all" }).result, ["Opened by <@111>", "Second"]);
  assert.deepStrictEqual(read({ part: "embed", embed: "all", then: "userMentions" }).result, ["111"]);
  assert.deepStrictEqual(read({ part: "embed", embed: "3" }), { result: "", found: false });
  assert.strictEqual(read({ part: "embed", then: "userMentions" }).result[0], "111");

  // Buttons and menus.
  assert.deepStrictEqual(read({ part: "components" }).result, ["Close", "Docs", "Choose"]);
  assert.deepStrictEqual(read({ part: "components", componentPart: "customId" }).result, ["ticket-close", "", "pick"]);
  assert.strictEqual(read({ part: "components", row: "1", component: "2", componentPart: "url" }).result, "https://docs");
  assert.strictEqual(read({ part: "components", row: "1", component: "2", componentPart: "disabled" }).result, true);
  assert.strictEqual(read({ part: "components", row: "1", component: "2", componentPart: "emoji" }).result, "\u{1F4C4}");
  assert.strictEqual(read({ part: "components", row: "2", component: "1", componentPart: "kind" }).result, "menu");
  assert.deepStrictEqual(read({ part: "components", row: "2", component: "1", componentPart: "options" }).result, ["One", "Two"]);
  assert.strictEqual(read({ part: "components", row: "4", component: "1" }).found, false);

  // A Components V2 layout, piece by piece.
  const layout = {
    components: [
      json({ type: 10, content: "Welcome" }),
      json({
        type: 17,
        accent_color: 0xff0000,
        components: [
          { type: 10, content: "# Shop" },
          { type: 9, components: [{ type: 10, content: "Sword: 5 coins" }, { type: 10, content: "Sharp." }], accessory: { type: 11, media: { url: "https://img/sword.png" }, description: "A sword" } },
          { type: 9, components: [{ type: 10, content: "Shield" }], accessory: { type: 2, label: "Buy shield", custom_id: "buy-shield", style: 3 } },
          { type: 12, items: [{ media: { url: "https://img/g1.png" }, description: "One" }, { media: { url: "https://img/g2.png" }, spoiler: true }] },
          { type: 13, file: { url: "attachment://prices.pdf" }, spoiler: true },
          { type: 1, components: [{ type: 2, label: "Buy", custom_id: "buy-sword", style: 1, emoji: { name: "ok", id: "7" } }, { type: 2, label: "Site", url: "https://shop", style: 5, disabled: true }] },
          { type: 1, components: [{ type: 3, custom_id: "pick", placeholder: "Choose", options: [{ label: "One", value: "1" }, { label: "Two", value: "2" }] }] },
        ],
      }),
      json({ type: 17, spoiler: true, components: [{ type: 10, content: "Second box" }] }),
    ],
  };
  const lay = (fields) => run("discord.read_message", { message: layout, part: "layout", ...fields });
  // All its text, everywhere or in one container.
  assert.strictEqual(lay({}).result, "Welcome\n# Shop\nSword: 5 coins\nSharp.\nShield\nSecond box");
  assert.strictEqual(lay({ layoutIn: "2" }).result, "Second box");
  assert.deepStrictEqual(lay({ layoutIn: "1", then: "numbers" }).result, [5]);
  assert.deepStrictEqual(lay({ layoutIn: "3" }), { result: "", found: false });
  // A text.
  assert.strictEqual(lay({ layoutKind: "text" }).result, "Welcome");
  assert.strictEqual(lay({ layoutKind: "text", layoutWhich: "2" }).result, "# Shop");
  assert.strictEqual(lay({ layoutKind: "text", layoutWhich: "last" }).result, "Second box");
  assert.strictEqual(lay({ layoutKind: "text", layoutIn: "1", layoutWhich: "1" }).result, "# Shop");
  assert.deepStrictEqual(lay({ layoutKind: "text", layoutIn: "1", layoutWhich: "all" }).result, ["# Shop", "Sword: 5 coins", "Sharp.", "Shield"]);
  assert.deepStrictEqual(lay({ layoutKind: "text", layoutWhich: "all", then: "regex", pattern: "^s\\w+" }).result, ["Sword", "Sharp", "Shield", "Second"]);
  assert.deepStrictEqual(lay({ layoutKind: "text", layoutWhich: "9" }), { result: "", found: false });
  // A section and what is beside it.
  assert.strictEqual(lay({ layoutKind: "section" }).result, "Sword: 5 coins\nSharp.");
  assert.deepStrictEqual(lay({ layoutKind: "section", layoutSection: "texts" }).result, ["Sword: 5 coins", "Sharp."]);
  assert.strictEqual(lay({ layoutKind: "section", layoutSection: "accessory" }).result, "picture");
  assert.strictEqual(lay({ layoutKind: "section", layoutSection: "accessoryUrl" }).result, "https://img/sword.png");
  assert.strictEqual(lay({ layoutKind: "section", layoutWhich: "2", layoutSection: "accessory" }).result, "button");
  assert.strictEqual(lay({ layoutKind: "section", layoutWhich: "2", layoutSection: "accessoryLabel" }).result, "Buy shield");
  assert.strictEqual(lay({ layoutKind: "section", layoutWhich: "2", layoutSection: "accessoryId" }).result, "buy-shield");
  assert.deepStrictEqual(lay({ layoutKind: "section", layoutWhich: "all", layoutSection: "accessory" }).result, ["picture", "button"]);
  // A container.
  assert.strictEqual(lay({ layoutKind: "container", layoutContainer: "color" }).result, "#FF0000");
  assert.strictEqual(lay({ layoutKind: "container", layoutContainer: "pieces" }).result, 7);
  assert.strictEqual(lay({ layoutKind: "container", layoutWhich: "2" }).result, "Second box");
  assert.strictEqual(lay({ layoutKind: "container", layoutWhich: "2", layoutContainer: "spoiler" }).result, true);
  assert.strictEqual(lay({ layoutKind: "container", layoutWhich: "2", layoutContainer: "color" }).result, "");
  // A gallery, and pictures one by one (thumbnails and gallery pictures alike).
  assert.deepStrictEqual(lay({ layoutKind: "gallery" }).result, ["https://img/g1.png", "https://img/g2.png"]);
  assert.strictEqual(lay({ layoutKind: "gallery", layoutGallery: "count" }).result, 2);
  assert.strictEqual(lay({ layoutKind: "picture" }).result, "https://img/sword.png");
  assert.strictEqual(lay({ layoutKind: "picture", layoutPicture: "description" }).result, "A sword");
  assert.strictEqual(lay({ layoutKind: "picture", layoutWhich: "3", layoutPicture: "spoiler" }).result, true);
  assert.deepStrictEqual(lay({ layoutKind: "picture", layoutWhich: "all" }).result, ["https://img/sword.png", "https://img/g1.png", "https://img/g2.png"]);
  // Buttons (a section's too), menus and files.
  assert.strictEqual(lay({ layoutKind: "button" }).result, "Buy shield");
  assert.deepStrictEqual(lay({ layoutKind: "button", layoutWhich: "all", layoutButton: "customId" }).result, ["buy-shield", "buy-sword", ""]);
  assert.strictEqual(lay({ layoutKind: "button", layoutWhich: "2", layoutButton: "emoji" }).result, "<:ok:7>");
  assert.strictEqual(lay({ layoutKind: "button", layoutWhich: "2", layoutButton: "style" }).result, "primary");
  assert.strictEqual(lay({ layoutKind: "button", layoutWhich: "last", layoutButton: "url" }).result, "https://shop");
  assert.strictEqual(lay({ layoutKind: "button", layoutWhich: "last", layoutButton: "disabled" }).result, true);
  assert.strictEqual(lay({ layoutKind: "menu" }).result, "Choose");
  assert.deepStrictEqual(lay({ layoutKind: "menu", layoutMenu: "values" }).result, ["1", "2"]);
  assert.strictEqual(lay({ layoutKind: "menu", layoutMenu: "kind" }).result, "text");
  assert.strictEqual(lay({ layoutKind: "file" }).result, "attachment://prices.pdf");
  assert.strictEqual(lay({ layoutKind: "file", layoutFile: "name" }).result, "prices.pdf");
  assert.strictEqual(lay({ layoutKind: "whole" }).result.length, 3);
  assert.deepStrictEqual(lay({ layoutKind: "menu", layoutIn: "2" }), { result: "", found: false });
  // A layout's buttons are found as buttons too.
  assert.deepStrictEqual(run("discord.read_message", { message: layout, part: "components", componentPart: "customId" }).result, ["buy-sword", "", "pick"]);

  // Attachments and mentions.
  assert.strictEqual(read({ part: "attachment" }).result, "https://cdn/a.png");
  assert.strictEqual(read({ part: "attachment", attachment: "2", attachmentPart: "name" }).result, "b.txt");
  assert.deepStrictEqual(read({ part: "attachment", attachment: "all", attachmentPart: "size" }).result, [120, 9]);
  assert.deepStrictEqual(read({ part: "mentions" }).result, [{ id: "111" }]);
  assert.deepStrictEqual(read({ part: "mentions", mention: "everyone" }), { result: false, found: false });
  assert.deepStrictEqual(run("discord.read_message", { message: { content: "" } }), { result: "", found: false });

  // In the editor: only the steps of the part picked show, and the result has its type.
  let s = shape({});
  assert.strictEqual(s.outputs.result.type, "text");
  assert.ok(s.hide.includes("embed") && s.hide.includes("pattern") && !s.hide.includes("then"));
  s = shape({ part: "embed", embedPart: "field", then: "regex", take: "all" });
  assert.strictEqual(s.outputs.result.type, "list<text>");
  assert.ok(!s.hide.includes("fieldName") && !s.hide.includes("pattern") && s.hide.includes("fieldNumber") && s.hide.includes("row"));
  assert.strictEqual(shape({ part: "embed", embedPart: "whole" }).outputs.result.type, "object");
  assert.ok(shape({ part: "embed", embedPart: "whole" }).hide.includes("then"), "only a text has a last step");
  assert.strictEqual(shape({ part: "embed", embed: "all", embedPart: "timestamp" }).outputs.result.type, "list<date>");
  assert.strictEqual(shape({ part: "components" }).outputs.result.type, "list<text>");
  assert.strictEqual(shape({ part: "components", row: "1", component: "1", componentPart: "disabled" }).outputs.result.type, "boolean");
  assert.strictEqual(shape({ part: "mentions", mention: "roles" }).outputs.result.type, "list<discord.role>");
  assert.strictEqual(shape({ then: "numbers" }).outputs.result.type, "list<number>");
  assert.strictEqual(shape({ then: "trim" }).outputs.result.type, "text");
  assert.strictEqual(shape({ part: "attachment", attachmentPart: "size" }).outputs.result.type, "number");
  // A layout's steps: where, what kind of piece, which one, and what of it.
  s = shape({ part: "layout" });
  assert.strictEqual(s.outputs.result.type, "text");
  assert.ok(!s.hide.includes("layoutIn") && !s.hide.includes("layoutKind") && s.hide.includes("layoutWhich") && s.hide.includes("layoutButton") && !s.hide.includes("then"));
  s = shape({ part: "layout", layoutKind: "button", layoutWhich: "all", layoutButton: "disabled" });
  assert.strictEqual(s.outputs.result.type, "list<boolean>");
  assert.ok(!s.hide.includes("layoutWhich") && !s.hide.includes("layoutButton") && s.hide.includes("layoutMenu") && s.hide.includes("then"));
  assert.ok(!("layoutText" in all["discord.read_message"].fields), "a text has only its text: no step for what of it");
  assert.strictEqual(shape({ part: "layout", layoutKind: "text", layoutWhich: "all" }).outputs.result.type, "list<text>");
  assert.strictEqual(shape({ part: "layout", layoutKind: "gallery" }).outputs.result.type, "list<text>");
  assert.strictEqual(shape({ part: "layout", layoutKind: "container", layoutContainer: "pieces" }).outputs.result.type, "number");
  assert.strictEqual(shape({ part: "layout", layoutKind: "whole" }).outputs.result.type, "list<object>");
  assert.ok(shape({ part: "layout", layoutKind: "whole" }).hide.includes("layoutIn"));
  assert.ok(shape({ part: "embed" }).hide.includes("layoutKind") && shape({ part: "embed" }).hide.includes("layoutSection"));
}

// Build Layout: fromPeople local paths are confined to data/files, and File (type 13) fetches remote URLs.
{
  const os = require("os");
  const fs = require("fs");
  const path = require("path");
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "xc-layout-sec-"));
  const filesDir = path.join(tmpData, "files");
  fs.mkdirSync(filesDir, { recursive: true });
  const okFile = path.join(filesDir, "pic.png");
  fs.writeFileSync(okFile, "PNG");
  const fillCtx = {
    runtime: { dataDir: tmpData },
    fill: (s, f) => s.replace(/\$\{(\w+)\}/g, (_, k) => (f[k] !== undefined ? String(f[k]) : "")),
    util: {
      fetch: async (url, _opts, guard) => {
        assert.strictEqual(url, "https://example.com/report.pdf");
        assert.strictEqual(guard.publicOnly, true);
        return { res: { ok: true, status: 200 }, body: Buffer.from("%PDF-1.4") };
      },
    },
  };
  // Path traversal filled from ${…} is rejected.
  assert.throws(
    () => all["discord.build_layout"].run({
      fields: {
        layout: { components: [{ type: 12, items: [{ media: { url: "${p}" } }] }] },
        p: "../secret.txt",
      },
      ctx: fillCtx,
    }),
    /data\/files/,
  );
  // Path inside data/files filled from ${…} is allowed and rewritten to attachment://.
  const okOut = all["discord.build_layout"].run({
    fields: {
      layout: { components: [{ type: 12, items: [{ media: { url: "${p}" } }] }] },
      p: "pic.png",
    },
    ctx: fillCtx,
  });
  assert.strictEqual(okOut.layout.components[0].items[0].media.url, "attachment://pic.png");
  assert.strictEqual(okOut.layout.files.length, 1);
  // File component (type 13) with remote https:// URL is fetched and attached as attachment://.
  const remoteOut = await all["discord.build_layout"].run({
    fields: {
      layout: { components: [{ type: 13, file: { url: "${u}" } }] },
      u: "https://example.com/report.pdf",
    },
    ctx: fillCtx,
  });
  assert.strictEqual(remoteOut.layout.components[0].file.url, "attachment://report.pdf");
  assert.strictEqual(remoteOut.layout.files.length, 1);
  assert.ok(Buffer.isBuffer(remoteOut.layout.files[0].attachment));
  fs.rmSync(tmpData, { recursive: true, force: true });
}

// Send via Webhook: Components V2 layout sets IsComponentsV2 flag and withComponents: true.
{
  let sentPayload = null;
  const fakeHook = { owner: { id: "bot1" }, send: async (p) => ((sentPayload = p), { id: "msg1" }) };
  const fakeChan = { client: { user: { id: "bot1" } }, fetchWebhooks: async () => [fakeHook] };
  const defShape = all["discord.webhook_send"].define({ values: { format: "layout" } });
  assert.ok(defShape.add.layout && defShape.hide.includes("text") && defShape.hide.includes("embeds"));
  const res = await all["discord.webhook_send"].run({
    fields: {
      ...defaults("discord.webhook_send"),
      target: "channel",
      format: "layout",
      channel: fakeChan,
      layout: { components: [{ type: 10, content: "Hello V2" }], files: [{ attachment: Buffer.from("x"), name: "a.txt" }] },
    },
    ctx: {},
  });
  assert.strictEqual(res.message.id, "msg1");
  assert.deepStrictEqual(sentPayload.flags, ["IsComponentsV2"]);
  assert.strictEqual(sentPayload.withComponents, true);
  assert.strictEqual(sentPayload.components[0].type, 10);
  assert.strictEqual(sentPayload.files.length, 1);
}

// 2025-2026 Discord blocks: timestamps s/S, role gradients/counts, voice status,
// voice messages, forwarded snapshots, per-server bot profile, incident actions, guild search.
{
  // Timestamp s and S styles
  assert.strictEqual(run("discord.timestamp", { date: 1700000000000, style: "s" }).text, "<t:1700000000:s>");
  assert.strictEqual(run("discord.timestamp", { date: 1700000000000, style: "S" }).text, "<t:1700000000:S>");

  // Role gradient & holographic colors + fetchMemberCounts
  let createdOpts = null;
  const fakeGuild = {
    id: "g1",
    roles: {
      cache: new Map([["r1", { id: "r1", position: 2 }]]),
      create: async (o) => ((createdOpts = o), { id: "r2", ...o }),
      fetchMemberCounts: async () => new Map([["r1", 42]]),
    },
    members: {
      me: { id: "bot1" },
      editMe: async (o) => ({ id: "bot1", ...o }),
    },
    setIncidentActions: async (b) => b,
    client: {
      rest: {
        put: async (route, body) => ({ route, body }),
        get: async (route, opts) => ({ route, opts, total_results: 1, messages: [[{ id: "m99", content: "found", hit: true }]] }),
      },
    },
  };
  await all["discord.create_role"].run({ fields: { ...defaults("discord.create_role"), server: fakeGuild, name: "Grad", color: "#112233", color2: "#445566" }, ctx: {} });
  assert.deepStrictEqual(createdOpts.colors, { primaryColor: 0x112233, secondaryColor: 0x445566 });
  await all["discord.create_role"].run({ fields: { ...defaults("discord.create_role"), server: fakeGuild, name: "Holo", holographic: true }, ctx: {} });
  assert.strictEqual(createdOpts.colors.tertiaryColor, 16761760);
  const roleList = await all["discord.list_roles"].run({ fields: { ...defaults("discord.list_roles"), server: fakeGuild, fetchCounts: true }, ctx: {} });
  assert.deepStrictEqual(roleList.memberCounts, { r1: 42 });
  const exact = await all["discord.role_info"].run({ fields: { role: { id: "r1", guild: fakeGuild, members: new Map() }, info: "exactMembers" }, ctx: {} });
  assert.strictEqual(exact.result, 42);

  // Voice Channel Status
  let vcPut = null;
  const vc = { id: "vc1", client: { rest: { put: async (r, b) => (vcPut = [r, b]) } } };
  await all["discord.voice_status"].run({ fields: { channel: vc, status: "Gaming" }, ctx: {} });
  assert.deepStrictEqual(vcPut, ["/channels/vc1/voice-status", { body: { status: "Gaming" } }]);

  // Voice Message flag & attachment metadata
  let voicePayload = null;
  await all["discord.send_message"].run({
    fields: { ...defaults("discord.send_message"), mode: "send", channel: { id: "c1", send: async (p) => ((voicePayload = p), { id: "vm1" }) }, voiceMessage: true, durationSecs: 12, files: [{ attachment: Buffer.from("OggS"), name: "clip.ogg" }] },
    ctx: {},
  });
  assert.ok(voicePayload.flags.includes("IsVoiceMessage"));
  assert.strictEqual(voicePayload.files[0].duration_secs, 12);
  assert.ok(voicePayload.files[0].waveform.length > 0);
  assert.strictEqual(voicePayload.content, undefined);

  // Forwarded message snapshots
  const fwdMsg = { content: "", messageSnapshots: new Map([["0", { content: "Forwarded hello", embeds: [], attachments: new Map([["1", { url: "https://cdn/f.png", name: "f.png", size: 10 }]]) }]]) };
  assert.strictEqual((await all["discord.message_info"].run({ fields: { message: fwdMsg, info: "isForwarded" }, ctx: {} })).result, true);
  assert.strictEqual((await all["discord.message_info"].run({ fields: { message: fwdMsg, info: "forwardedText" }, ctx: {} })).result, "Forwarded hello");
  assert.strictEqual(run("discord.read_message", { message: fwdMsg, part: "forwarded" }).result, "Forwarded hello");

  // Per-server bot profile
  const prof = await all["discord.set_bot_profile"].run({ fields: { ...defaults("discord.set_bot_profile"), scope: "server", server: fakeGuild, nick: "Helper", bio: "Hi!" }, ctx: { discord: { client: { user: { id: "bot1" } } } } });
  assert.strictEqual(prof.member.nick, "Helper");
  assert.strictEqual(prof.member.bio, "Hi!");

  // Guild Incident Actions
  const inc = await all["discord.incident_actions"].run({ fields: { ...defaults("discord.incident_actions"), server: fakeGuild, invites: "pause", dms: "resume", minutes: 30 }, ctx: {} });
  assert.ok(inc.invitesDisabledUntil instanceof Date && inc.dmsDisabledUntil === null);

  // Guild Message Search
  const searched = await all["discord.search_messages"].run({ fields: { ...defaults("discord.search_messages"), server: fakeGuild, query: "found" }, ctx: {} });
  assert.strictEqual(searched.total, 1);
  assert.strictEqual(searched.messages[0].id, "m99");

  // Find Server: cached id, fetched id, case-insensitive name, missing branch & error.
  {
    const gHome = { id: "111111111111111111", name: "Home Server" };
    const gRemote = { id: "222222222222222222", name: "Remote Server" };
    const guilds = {
      cache: new Map([[gHome.id, gHome]]),
      fetch: async (id) => (id === gRemote.id ? gRemote : Promise.reject(new Error("Unknown Guild"))),
    };
    const findSrv = async (server, wireMissing = false) => {
      let branch = null;
      let out = null;
      await all["discord.find_server"].run({
        fields: { server },
        ctx: {
          discord: { client: { guilds } },
          wired: (f) => wireMissing && f === "missing",
          next: async (f, o) => {
            branch = f;
            out = o;
          },
        },
      });
      return { branch, out };
    };
    assert.strictEqual((await findSrv(gHome.id)).out.server, gHome, "cached id");
    assert.strictEqual((await findSrv(gRemote.id)).out.server, gRemote, "fetched id");
    assert.strictEqual((await findSrv("home server")).out.server, gHome, "case-insensitive name");
    const missed = await findSrv("nope", true);
    assert.deepStrictEqual(missed, { branch: "missing", out: { server: null } });
    await assert.rejects(findSrv("nope", false), /No server named "nope"/);
  }

  // Create Invite guards & Server Info channels fallback.
  {
    await assert.rejects(all["discord.create_invite"].run({ fields: { ...defaults("discord.create_invite"), channel: undefined } }), /channel input was empty/);
    await assert.rejects(all["discord.create_invite"].run({ fields: { ...defaults("discord.create_invite"), channel: { id: "cat1", name: "Info" } } }), /not categories or threads/);
    await assert.rejects(all["discord.server_info"].run({ fields: { server: undefined, info: "channels" } }), /Connect a server/);
    const fetchedCh = { id: "c9", name: "general" };
    const uncachedGuild = { channels: { cache: new Map(), fetch: async () => new Map([["c9", fetchedCh]]) } };
    const chs = await all["discord.server_info"].run({ fields: { server: uncachedGuild, info: "channels" } });
    assert.deepStrictEqual(chs.result, [fetchedCh], "Server Info channels falls back to fetch when cache is empty");
  }

  // Discord runtime library: always includes Guilds intent and start() waits for ClientReady.
  {
    const { EventEmitter } = require("events");
    const discordLib = require("../../plugins/xc.discord/runtime/discord.js");
    let capturedOpts = null;
    class FakeClient extends EventEmitter {
      constructor(opts) {
        super();
        capturedOpts = opts;
        this.guilds = { cache: new Map() };
        this.user = null;
      }
      isReady() {
        return this.user != null;
      }
      async login() {
        setTimeout(() => {
          this.user = { id: "b1", tag: "Bot#0001" };
          this.guilds.cache.set("g1", { id: "g1", name: "Ready Guild" });
          this.emit("clientReady", this);
        }, 25);
        return "tok";
      }
    }
    const stubDiscord = {
      Client: FakeClient,
      Events: { ClientReady: "clientReady" },
      GatewayIntentBits: { Guilds: 1, GuildMessages: 512 },
      Partials: { Channel: 0, Message: 1, Reaction: 2 },
      PermissionFlagsBits: {},
    };
    const fakeRt = {
      require: () => stubDiscord,
      intents: () => ["GuildMessages"],
      setting: () => "",
      secret: () => "tok",
      nodesOf: () => [],
      bundle: { project: { data: {} } },
      opts: { dataDir: require("os").tmpdir() },
      log: { info() {}, success() {}, warn() {}, error() {} },
    };
    const api = discordLib.setup(fakeRt);
    assert.ok(capturedOpts.intents.includes(stubDiscord.GatewayIntentBits.Guilds), "Guilds intent is always included");
    await discordLib.start(fakeRt, api);
    assert.strictEqual(api.client.guilds.cache.get("g1")?.name, "Ready Guild", "start() resolves only after ClientReady");
  }

  // Send Message: file-only messages work (including Uint8Array and Discord Attachments),
  // non-file Discord objects are rejected clearly, and empty wired Files gives a helpful error.
  {
    const payloads = [];
    const ch = { id: "c1", send: async (p) => (payloads.push(p), { id: "m1" }) };
    const send = (extra) => all["discord.send_message"].run({ fields: { ...defaults("discord.send_message"), mode: "send", channel: ch, text: "", ...extra }, ctx: {} });
    await send({ files: [{ attachment: new Uint8Array([1, 2, 3]), name: "a.bin" }] });
    assert.ok(Buffer.isBuffer(payloads[0].files[0].attachment) && payloads[0].files[0].name === "a.bin", "Uint8Array wrapped as Buffer keeping name");
    assert.strictEqual(payloads[0].content, undefined);
    class Attachment {
      constructor() {
        this.url = "https://cdn.discordapp.com/attachments/1/2/pic.png";
        this.name = "pic.png";
      }
    }
    await send({ files: [new Attachment()] });
    assert.deepStrictEqual(payloads[1].files[0], { attachment: "https://cdn.discordapp.com/attachments/1/2/pic.png", name: "pic.png" });
    class TextChannel {
      constructor() {
        this.id = "9";
        this.url = "https://discord.com/channels/1/9";
      }
    }
    await assert.rejects(send({ files: [new TextChannel()] }), /not a TextChannel/);
    await assert.rejects(send({ files: [undefined] }), /Files input received no files/);
    await assert.rejects(send({ files: [] }), /Files input received no files/);
    await assert.rejects(send({}), /Nothing to send: add Text/);
  }

  // explainError: @sapphire/shapeshift, Discord 50035, 10062, 40060, 50007.
  {
    const { explainError } = require("../../plugins/xc.discord/runtime/discord.js");
    const shapeErr = Object.assign(new Error("Received one or more errors"), {
      errors: [
        ["image", { errors: [["url", { constraint: "s.string.url", message: "Invalid URL", given: "bad-url" }]] }],
        ["title", { expected: "expected.length <= 256", given: "x".repeat(300), message: "too long" }],
      ],
    });
    const explainedShape = explainError(shapeErr, {}, {});
    assert.ok(explainedShape && !explainedShape.includes("Received one or more errors"), explainedShape);
    assert.match(explainedShape, /image\.url.*valid web URL/i);
    assert.match(explainedShape, /title.*at most 256/);

    const err50035 = {
      code: 50035,
      message: "Invalid Form Body",
      rawError: { errors: { embeds: { 0: { title: { _errors: [{ message: "Must be 256 or fewer in length." }] } } } } },
    };
    assert.match(explainError(err50035, {}, {}), /embeds\.0\.title.*256/);
    assert.match(explainError({ code: 10062 }, {}, {}), /expired/i);
    assert.match(explainError({ code: 40060 }, {}, {}), /already replied/i);
    assert.match(explainError({ code: 50007 }, {}, {}), /DM/i);
  }

  // Send Message: split: true (>2000 chars), flag gating across modes, autoDefer promise race.
  {
    const sentChunks = [];
    const ch = { id: "c-split", send: async (p) => (sentChunks.push(p), { id: `m${sentChunks.length}` }) };
    const longText = `${"a".repeat(1500)}\n${"b".repeat(1500)}`;
    await assert.rejects(
      all["discord.send_message"].run({ fields: { ...defaults("discord.send_message"), mode: "send", channel: ch, text: longText, split: false }, ctx: {} }),
      /2000-character limit/,
    );
    await all["discord.send_message"].run({ fields: { ...defaults("discord.send_message"), mode: "send", channel: ch, text: longText, split: true, private: true }, ctx: {} });
    assert.strictEqual(sentChunks.length, 2, "splits long text into 2 chunks");
    assert.ok(sentChunks.every((p) => p.content.length <= 2000));
    assert.strictEqual(sentChunks[0].flags, undefined, "private flag is gated off in send mode");

    // Stale voiceMessage flag is gated off on edit mode.
    let editPayload = null;
    const editInt = { deferred: true, replied: false, editReply: async (p) => ((editPayload = p), { id: "e1" }) };
    await all["discord.send_message"].run({ fields: { ...defaults("discord.send_message"), mode: "edit", interaction: editInt, text: "updated", voiceMessage: true }, ctx: {} });
    assert.strictEqual(editPayload.flags, undefined, "IsVoiceMessage is gated off in edit mode");

    // autoDefer promise race: awaits in-flight xcAutoDeferPromise before replying.
    const { awaitAutoDefer } = require("../../plugins/xc.discord/runtime/discord.js");
    const logRace = [];
    let finishDefer;
    const racing = {
      deferred: false,
      replied: false,
      xcAutoDeferred: "reply",
      xcAutoDeferPromise: new Promise((r) => {
        finishDefer = () => {
          racing.deferred = true;
          logRace.push("deferDone");
          r();
        };
      }),
      reply: async () => assert.fail("must wait for in-flight autoDefer instead of calling reply()"),
      editReply: async (p) => (logRace.push(`editReply:${p.content}`), { id: "r1" }),
    };
    const sendPromise = all["discord.send_message"].run({
      fields: { ...defaults("discord.send_message"), mode: "reply", interaction: racing, text: "after-defer" },
      ctx: { discord: { awaitAutoDefer } },
    });
    setTimeout(finishDefer, 15);
    await sendPromise;
    assert.deepStrictEqual(logRace, ["deferDone", "editReply:after-defer"]);
  }

  // Build Layout: uniqueName() collision terminates cleanly (no infinite loop).
  {
    const layout = {
      components: [
        {
          type: 12,
          items: [
            { media: { url: "/a/cat.png" } },
            { media: { url: "/b/1-cat.png" } },
            { media: { url: "/c/cat.png" } },
          ],
        },
      ],
    };
    const out = all["discord.build_layout"].run({ fields: { layout }, ctx: { fill: (s) => s } }).layout;
    assert.deepStrictEqual(out.files.map((f) => f.name), ["cat.png", "1-cat.png", "2-cat.png"]);
  }
}

console.log(`${Object.keys(all).length} Discord blocks checked\ndiscord blocks test passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
