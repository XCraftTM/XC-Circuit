// Checks the Fluxer blocks without Fluxer: every block file is well formed, and
// the blocks do what they say against a stand-in for the fluxer.js client
// (the methods and events of @fluxerjs/core 3.3).
// Usage: node runtime/test/fluxer_blocks.js
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { EventEmitter } = require("events");
const { ungroupBlock } = require("../circuit-runtime.js");
const library = require("../../plugins/xc.fluxer/runtime/fluxer.js");
const lib = library.helpers;
assert.strictEqual(library.id, "fluxer", "blocks reach the library as ctx.fluxer");

const dir = path.join(__dirname, "..", "..", "plugins", "xc.fluxer", "blocks");
const all = {};
for (const group of fs.readdirSync(dir)) {
  for (const f of fs.readdirSync(path.join(dir, group))) {
    const block = ungroupBlock(require(path.join(dir, group, f)));
    assert.ok(block.id.startsWith("fluxer.") && block.name && block.description, `${group}/${f}: id, name and description`);
    assert.ok(["event", "action", "value"].includes(block.kind), `${block.id}: kind`);
    assert.ok(!all[block.id], `${block.id}: unique id`);
    for (const [key, field] of Object.entries(block.fields || {})) assert.ok(field.type, `${block.id}.${key}: type`);
    if (block.kind === "event") assert.strictEqual(typeof block.listen, "function", `${block.id}: listen()`);
    else assert.strictEqual(typeof block.run, "function", `${block.id}: run()`);
    all[block.id] = block;
  }
}

// ---- Helpers of the runtime library ----------------------------------------

assert.deepStrictEqual(lib.parseCommand("!ban <@1> spam  now", "!"), { command: "ban", args: ["<@1>", "spam", "now"], rest: "<@1> spam  now" });
assert.deepStrictEqual(lib.parseCommand("?PING", "?"), { command: "ping", args: [], rest: "" });
assert.strictEqual(lib.parseCommand("hello !ping", "!"), null);
assert.strictEqual(lib.parseCommand("!", "!"), null);
assert.strictEqual(lib.id("<@!12>", "user"), "12");
assert.strictEqual(lib.id("<@&34>", "role"), "34");
assert.strictEqual(lib.id("<#56>", "channel"), "56");
assert.strictEqual(lib.id("<@&34>", "user"), null, "a role mention is no user");
assert.strictEqual(lib.id(" 78 ", "user"), "78");
assert.strictEqual(lib.id({ id: 9 }), "9");
assert.strictEqual(lib.id("someone", "user"), null);
{
  const e = lib.embed(
    { color: "#00D8F0", title: "Hi {who}", description: "", fields: [{ name: "A", value: "1", inline: true }, { name: "", value: "" }], footer: { text: "f" }, image: "https://x/i.png", time: "0" },
    (s) => s.replace("{who}", "Ada"),
  );
  assert.deepStrictEqual(e, {
    description: null,
    title: "Hi Ada",
    color: 0x00d8f0,
    fields: [{ name: "A", value: "1", inline: true }],
    footer: { text: "f", icon_url: undefined },
    image: { url: "https://x/i.png" },
    timestamp: "1970-01-01T00:00:00.000Z",
  });
  const emptyUrls = lib.embed(
    { title: "{t}", image: "{banner}", thumbnail: "{thumb}", author: { name: "A", icon: "{icon}" }, footer: { text: "F", icon: "{icon}" } },
    (s) => s.replace(/\{[^}]+\}/g, ""),
  );
  assert.strictEqual(emptyUrls.image, undefined);
  assert.strictEqual(emptyUrls.thumbnail, undefined);
  assert.strictEqual(emptyUrls.author.icon_url, undefined);
  assert.strictEqual(emptyUrls.footer.icon_url, undefined);
}

// ---- A stand-in for the fluxer.js client -------------------------------------

const calls = [];
const record = (what) => (...args) => {
  calls.push([what, ...args]);
  return Promise.resolve();
};
const user = (id, extra = {}) => ({ id, username: `user${id}`, globalName: null, bot: false, displayAvatarURL: () => `https://cdn/${id}.png`, send: async (p) => ({ sentTo: id, ...p }), ...extra });
const channel = (id, name = `chan${id}`) => ({
  id,
  name,
  isTextBased: () => true,
  send: async (p) => ({ id: "sent", channelId: id, payload: p, delete: record("delete sent") }),
  messages: {
    fetch: async (q) => (typeof q === "string" ? { id: q } : new Map([["m2", { id: "m2" }], ["m1", { id: "m1" }]])),
  },
  bulkDelete: async (n) => Array.from({ length: n }, (_, i) => String(i)),
  createInvite: async (o) => ({ url: `https://fluxer.gg/abc?age=${o.maxAge}&uses=${o.maxUses}`, code: "abc" }),
  edit: async (o) => ({ ...channel(id, o.name ?? name), edited: o }),
  setSlowmode: async (s) => ({ ...channel(id, name), slowmode: s }),
  delete: record(`delete channel ${id}`),
});
const server = {
  id: "g1",
  name: "Guild",
  memberCount: 3,
  ownerId: "1",
  iconURL: () => "https://cdn/g1.png",
  createdAt: new Date(0),
  systemChannelId: "c1",
  roles: new Map([["r1", { id: "r1", guildId: "g1", name: "Mod", color: 0xff8800, position: 3 }]]),
  channels: new Map([["c1", channel("c1", "general")]]),
  fetchRoles: async () => [],
  fetchChannels: async () => [],
  fetchMember: async (id) => {
    if (id === "404") throw new Error("Unknown member");
    return member(id);
  },
  ban: record("ban"),
  unban: record("unban"),
  createChannel: async (o) => ({ ...channel("new", o.name), created: o }),
};
function member(id, roles = []) {
  const ids = new Set(roles);
  return {
    id,
    user: user(id),
    guild: server,
    nick: null,
    displayName: `Member ${id}`,
    joinedAt: new Date(1000),
    communicationDisabledUntil: null,
    roles: { roleIds: [...ids], has: (r) => ids.has(r), add: async (r) => ids.add(r), remove: async (r) => ids.delete(r) },
    permissions: { has: (p) => p === "BanMembers" },
    displayAvatarURL: () => `https://cdn/m${id}.png`,
    kick: record(`kick ${id}`),
    timeout: record(`timeout ${id}`),
    edit: record(`edit ${id}`),
  };
}

const client = new EventEmitter();
Object.assign(client, {
  user: { ...user("bot", { bot: true }), setPresence: (p) => calls.push(["presence", p]) },
  guilds: new Map([["g1", server]]),
  channels: { resolve: async (id) => (id === "900" ? channel("900") : Promise.reject(new Error("Unknown channel"))) },
  users: { resolve: async (id) => user(id) },
  ws: { ping: 42.4 },
  uptime: 5_400,
});
const fluxer = lib.makeApi(client, () => "!");

const defaults = (id) => Object.fromEntries(Object.entries(all[id].fields || {}).filter(([, f]) => "default" in f).map(([k, f]) => [k, f.default]));
const fill = (s, f) => String(s).replace(/\{(\w+)\}/g, (w, k) => (k in f ? String(f[k]) : w));
const run = (id, fields) => all[id].run({ fields: { ...defaults(id), ...fields }, ctx: { fluxer, fill } });
const listen = (id, fields = {}) => {
  const seen = [];
  all[id].listen({ fields: { ...defaults(id), ...fields }, fluxer }, (out) => seen.push(out));
  return seen;
};
const message = (content, extra = {}) => ({
  id: "m1",
  content,
  author: user("7"),
  member: member("7"),
  channel: channel("c1"),
  guild: server,
  channelId: "c1",
  guildId: "g1",
  createdAt: new Date(2000),
  pinned: false,
  mentions: [],
  referencedMessage: null,
  reply: async (p, o) => ({ replied: p, options: o }),
  edit: async (p) => ({ edited: p }),
  delete: record("delete m1"),
  react: record("react"),
  removeReaction: record("unreact"),
  removeAllReactions: record("clear reactions"),
  pin: record("pin"),
  unpin: record("unpin"),
  ...extra,
});

(async () => {
  // ---- Events ----
  const commands = listen("fluxer.on_text_command", { command: "ban, b" });
  client.emit("messageCreate", message("!b <@2> spam"));
  client.emit("messageCreate", message("!ping"));
  client.emit("messageCreate", message("?ban x"));
  client.emit("messageCreate", message("!ban x", { author: user("8", { bot: true }) }));
  assert.strictEqual(commands.length, 1, "aliases, the prefix and bots");
  assert.deepStrictEqual(commands[0].args, ["<@2>", "spam"]);
  assert.strictEqual(commands[0].rest, "<@2> spam");
  assert.deepStrictEqual([commands[0].first, commands[0].more], ["<@2>", "spam"]);
  assert.strictEqual(commands[0].server, server);

  const said = listen("fluxer.on_message", { contains: "hello" });
  client.emit("messageCreate", message("hello there"));
  client.emit("messageCreate", message("bye"));
  assert.deepStrictEqual(said.map((s) => s.content), ["hello there"]);

  const joins = listen("fluxer.on_member", { when: "join" });
  const leaves = listen("fluxer.on_member", { when: "leave" });
  client.emit("guildMemberAdd", member("5"));
  client.emit("guildMemberRemove", member("6"));
  assert.deepStrictEqual([joins.map((j) => j.user.id), leaves.map((l) => l.user.id)], [["5"], ["6"]]);

  const reactions = listen("fluxer.on_reaction", { emoji: "👍" });
  const custom = listen("fluxer.on_reaction", { emoji: "party" });
  client.emit("messageReactionAdd", { emoji: { name: "👍" }, userId: "3", messageId: "m1", channelId: "c1", message: null, user: null, member: null, reaction: { fetchMessage: async () => ({ id: "m1" }) } });
  client.emit("messageReactionAdd", { emoji: { name: "party", id: "99" }, userId: "3", messageId: "m1", channelId: "c1", message: { id: "m1" }, user: user("3"), member: null });
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(reactions.map((r) => [r.emoji, r.user.id, r.message.id]), [["👍", "3", "m1"]]);
  assert.deepStrictEqual(custom.map((r) => r.emoji), ["<:party:99>"]);

  const edits = listen("fluxer.on_message_change", { when: "edit" });
  const deletes = listen("fluxer.on_message_change", { when: "delete" });
  client.emit("messageUpdate", message("old"), message("new"));
  client.emit("messageUpdate", message("same"), message("same"));
  client.emit("messageDelete", { id: "m3", partial: true, content: null, author: null, channelId: "c1", guildId: "g1" });
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(edits.map((e) => [e.before, e.after]), [["old", "new"]], "only changes of the text");
  assert.deepStrictEqual(deletes.map((d) => [d.messageId, d.before]), [["m3", ""]]);

  const ready = listen("fluxer.on_ready");
  client.emit("ready");
  assert.deepStrictEqual([ready[0].bot.id, ready[0].servers], ["bot", 1]);

  // ---- Messages ----
  const embed = run("fluxer.build_embed", { embed: { title: "T {x}", description: "" }, x: 1 }).embed;
  assert.strictEqual(embed.title, "T 1");
  assert.throws(() => run("fluxer.build_embed", { embed: { color: "#fff" } }), /empty/);

  const replied = await run("fluxer.send_message", { mode: "reply", text: "Hi", message: message("!hi"), embeds: [embed], pingAuthor: false });
  assert.deepStrictEqual(replied.message, { replied: { content: "Hi", embeds: [embed], files: undefined }, options: { ping: false } });
  const sent = await run("fluxer.send_message", { mode: "send", text: "Yo", channel: "<#900>" });
  assert.strictEqual(sent.message.channelId, "900", "a channel by its mention");
  const dm = await run("fluxer.send_message", { mode: "dm", text: "psst", user: member("4") });
  assert.strictEqual(dm.message.sentTo, "4", "a member works as the user");
  const edited = await run("fluxer.send_message", { mode: "edit", text: "", message: message("x") });
  assert.deepStrictEqual(edited.message.edited, { content: "", embeds: [] });
  await assert.rejects(run("fluxer.send_message", { mode: "send", text: "", channel: "900" }), /Nothing to send/);
  // Files: a picture from Build Canvas, a web address and another message's attachment, without any text.
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const withFiles = await run("fluxer.send_message", {
    mode: "send",
    text: "",
    channel: "900",
    files: [[{ attachment: png, name: "card.png" }], "https://cdn.example/a/pic.jpg?size=64", { url: "https://cdn.example/b", filename: "old.gif" }],
  });
  assert.deepStrictEqual(withFiles.message.payload.files, [
    { name: "card.png", data: png },
    { name: "pic.jpg", url: "https://cdn.example/a/pic.jpg?size=64" },
    { name: "old.gif", url: "https://cdn.example/b" },
  ]);
  assert.strictEqual(withFiles.message.payload.content, undefined);

  calls.length = 0;
  await run("fluxer.message_action", { message: message("x"), action: "react", emoji: "🎉" });
  await run("fluxer.message_action", { message: message("x"), action: "pin" });
  await run("fluxer.message_action", { message: message("x"), action: "delete", reason: "spam" });
  assert.deepStrictEqual(calls, [["react", "🎉"], ["pin"], ["delete m1", "spam"]]);

  assert.deepStrictEqual((await run("fluxer.get_messages", { channel: channel("c1"), limit: 2 })).messages.map((m) => m.id), ["m2", "m1"]);
  assert.strictEqual((await run("fluxer.get_messages", { channel: channel("c1"), messageId: "m7" })).message.id, "m7");
  assert.strictEqual((await run("fluxer.bulk_delete", { channel: channel("c1"), count: 500 })).deleted, 100, "at most 100");
  const info = run("fluxer.message_info", { message: message("text") });
  assert.deepStrictEqual([info.content, info.author.id, info.server.id, info.pinned], ["text", "7", "g1", false]);

  // ---- Members and roles ----
  const m = member("2", ["r1"]);
  assert.strictEqual((await run("fluxer.change_role", { member: m, action: "toggle", role: "<@&11>" })).has, true, "switched on");
  assert.strictEqual((await run("fluxer.change_role", { member: m, action: "remove", role: { id: "r1" } })).has, false);
  assert.deepStrictEqual([m.roles.has("11"), m.roles.has("r1")], [true, false]);
  assert.strictEqual(run("fluxer.check_member", { member: m, check: "permission", permission: "BanMembers" }).result, true);
  assert.strictEqual(run("fluxer.check_member", { member: m, check: "permission", permission: "ManageRoles" }).result, false);
  assert.strictEqual(run("fluxer.check_member", { member: m, check: "role", role: "11" }).result, true);

  calls.length = 0;
  await run("fluxer.moderate", { action: "kick", who: member("2"), reason: "rude" });
  await run("fluxer.moderate", { action: "tempban", who: "<@3>", server, minutes: 90, deleteDays: 9 });
  await run("fluxer.moderate", { action: "timeout", who: "4", server, minutes: 5 });
  await run("fluxer.moderate", { action: "untimeout", who: member("4") });
  await run("fluxer.moderate", { action: "unban", who: user("5"), server });
  assert.deepStrictEqual(calls, [
    ["kick 2", "rude"],
    ["ban", "3", { reason: undefined, deleteMessageDays: 7, banDurationSeconds: 5400 }],
    ["timeout 4", 300000, undefined],
    ["timeout 4", null, undefined],
    ["unban", "5", undefined],
  ]);
  await assert.rejects(run("fluxer.moderate", { action: "ban", who: "3" }), /server too/);

  assert.deepStrictEqual(await run("fluxer.find_member", { server, who: "<@!2>" }).then((r) => [r.found, r.member.id]), [true, "2"]);
  assert.strictEqual((await run("fluxer.find_member", { server, who: "404" })).found, false);
  const mi = run("fluxer.member_info", { member: member("2", ["r1"]) });
  assert.deepStrictEqual([mi.name, mi.roles, mi.mention, mi.timedOutUntil], ["Member 2", ["r1"], "<@2>", null]);
  assert.strictEqual(run("fluxer.user_info", { user: member("3") }).username, "user3", "a member turns into its user");
  calls.length = 0;
  await run("fluxer.set_nickname", { member: member("2"), nickname: "  " });
  assert.deepStrictEqual(calls, [["edit 2", { nick: null }]], "empty removes it");

  const role = await run("fluxer.find_role", { server, role: "mod" });
  assert.deepStrictEqual([role.found, role.color, role.mention], [true, "#FF8800", "<@&r1>"]);
  assert.strictEqual((await run("fluxer.find_role", { server, role: "nope" })).found, false);

  // ---- Channels, server, bot ----
  assert.strictEqual((await run("fluxer.find_channel", { channel: "<#900>" })).id, "900");
  assert.strictEqual((await run("fluxer.find_channel", { channel: "#General", server })).id, "c1");
  assert.strictEqual((await run("fluxer.find_channel", { channel: "missing", server })).found, false);
  const created = await run("fluxer.manage_channel", { action: "create", server, name: "logs", kind: "2", parent: "77" });
  assert.deepStrictEqual(created.channel.created, { name: "logs", type: 2, topic: undefined, parentId: "77" });
  const changed = await run("fluxer.manage_channel", { action: "edit", channel: channel("c1"), name: "", topic: "News", slowmode: 5 });
  assert.strictEqual(changed.channel.slowmode, 5);
  const invite = await run("fluxer.create_invite", { channel: channel("c1"), hours: 2, uses: 3 });
  assert.strictEqual(invite.url, "https://fluxer.gg/abc?age=7200&uses=3");
  assert.deepStrictEqual(run("fluxer.server_info", { server }).members, 3);
  assert.strictEqual((await run("fluxer.find_server", { server: "guild" })).server, server, "find server by name");
  assert.strictEqual((await run("fluxer.find_server", { server: "missing" })).found, false, "missing server");
  {
    const gNum = { id: "123456789012345678", name: "Numeric Guild" };
    client.guilds.set(gNum.id, gNum);
    assert.strictEqual((await run("fluxer.find_server", { server: gNum.id })).server, gNum, "find server by id");
    client.guilds.delete(gNum.id);
  }
  assert.deepStrictEqual(await run("fluxer.bot_info", {}), { bot: client.user, servers: 1, ping: 42, uptime: 5 });
  // Fluxer runtime library: start() waits until ready fires so Bot Started sees guilds.
  {
    const c = new EventEmitter();
    c.guilds = new Map();
    c.user = null;
    c.login = async () => {
      setTimeout(() => {
        c.user = { id: "b", username: "FluxBot" };
        c.guilds.set("g1", { id: "g1", name: "Ready" });
        c.emit("ready");
      }, 25);
    };
    await library.start({ secret: () => "tok", log: { success() {} } }, { client: c });
    assert.strictEqual(c.guilds.get("g1")?.name, "Ready", "Fluxer start() waits for ready");
  }
  // fluxer.js gives no ping: a request to Fluxer is timed instead.
  {
    const ws = client.ws;
    const rest = client.rest;
    client.ws = undefined;
    client.rest = { get: (route) => new Promise((done) => setTimeout(() => done({ route }), 20)) };
    const timed = (await run("fluxer.bot_info", {})).ping;
    assert.ok(timed >= 15 && timed < 1000, `timed ${timed}`);
    client.ws = ws;
    client.rest = rest;
  }
  calls.length = 0;
  run("fluxer.set_status", { status: "idle", text: "Helping" });
  assert.deepStrictEqual(calls, [["presence", { status: "idle", customStatus: { text: "Helping" } }]]);

  // ---- Formatting ----
  assert.strictEqual(run("fluxer.mention", { target: member("2") }).text, "<@2>");
  assert.strictEqual(run("fluxer.mention", { target: channel("c1") }).text, "<#c1>");
  assert.strictEqual(run("fluxer.mention", { target: { id: "r1", guildId: "g1", position: 1 } }).text, "<@&r1>");
  assert.strictEqual(run("fluxer.mention", { target: "123", kind: "role" }).text, "<@&123>");
  assert.throws(() => run("fluxer.mention", { target: "Room 42, seat 7" }), /valid id/);

  // ---- Regression tests: fluxer.js hardening & P0/P1 block fixes -----------
  // 1. Exported helpers on module.exports and ctx.fluxer
  for (const name of ["asArray", "parseEmoji", "clampInt", "sleep"]) {
    assert.strictEqual(typeof library[name], "function", `module.exports.${name}`);
    assert.strictEqual(typeof fluxer[name], "function", `ctx.fluxer.${name}`);
  }
  assert.deepStrictEqual(library.asArray(new Map([["a", 1], ["b", 2]])), [1, 2]);
  assert.deepStrictEqual(library.asArray(new Set(["x", "y"])), ["x", "y"]);
  assert.strictEqual(library.parseEmoji("<a:dance:42>"), "a:dance:42");
  assert.strictEqual(library.parseEmoji("<:wave:7>"), "wave:7");
  assert.strictEqual(library.clampInt("abc", 10, 1, 100), 10);
  assert.strictEqual(library.clampInt("", 10, 1, 100), 10);
  assert.strictEqual(library.clampInt(0, 10, 0, 7), 0);
  assert.strictEqual(library.clampInt(500, 10, 1, 100), 100);
  {
    const ac = new AbortController();
    const p = library.sleep(5000, ac.signal);
    ac.abort(new Error("stop"));
    await assert.rejects(p, /stop/);
  }

  // 2. parseCommand Unicode safety (Turkish İ lowercases to 2 UTF-16 code units)
  assert.deepStrictEqual(lib.parseCommand("!\u0130nfo arg1 arg2", "!"), {
    command: "\u0130nfo".toLowerCase(),
    args: ["arg1", "arg2"],
    rest: "arg1 arg2",
  });

  // 3. embed() Discord parity: color 0, range check, anchored URLs, trimming, field slicing
  {
    const black = lib.embed({ color: 0, title: "Black", description: "   ", fields: [{ name: "   ", value: "v".repeat(1200) }, { name: "n".repeat(300), value: "  " }] });
    assert.strictEqual(black.color, 0);
    assert.strictEqual(black.description, null);
    assert.strictEqual(black.fields[0].name, "\u200b");
    assert.strictEqual(black.fields[0].value.length, 1024);
    assert.strictEqual(black.fields[1].name.length, 256);
    assert.strictEqual(black.fields[1].value, "\u200b");
    assert.throws(() => lib.embed({ color: -1 }), /valid color/);
    assert.throws(() => lib.embed({ color: 0x1000000 }), /valid color/);
    assert.throws(() => lib.embed({ title: "T", image: "https://example.com bad" }), /Embed Image URL/);
    assert.throws(() => lib.embed({ title: "T", url: "attachment://a.png" }), /Embed Title link/);
  }

  // 4. explainError handles both status and statusCode 403
  assert.match(lib.explainError({ status: 403 }, all["fluxer.bulk_delete"], {}), /Manage Messages/);
  assert.match(lib.explainError({ statusCode: 403 }, all["fluxer.bulk_delete"], {}), /Manage Messages/);

  // 5. imageData guards: SSRF, non-image content-type, >10 MB cap, valid image
  await assert.rejects(lib.imageData("http://127.0.0.1/secret.png"), /private network/);
  await assert.rejects(lib.imageData("http://localhost/secret.png"), /private network/);
  await assert.rejects(
    lib.imageData("https://example.com/err.html", {
      fetch: async () => ({ ok: true, status: 200, headers: new Headers({ "content-type": "text/html" }), arrayBuffer: async () => Buffer.from("<html>") }),
    }),
    /didn't return an image/,
  );
  await assert.rejects(
    lib.imageData("https://example.com/big.png", {
      maxBytes: 16,
      fetch: async () => ({ ok: true, status: 200, headers: new Headers({ "content-type": "image/png", "content-length": "100" }), arrayBuffer: async () => Buffer.alloc(100) }),
    }),
    /too large/,
  );
  {
    const uri = await lib.imageData("https://example.com/ok.png", {
      fetch: async () => ({ ok: true, status: 200, headers: new Headers({ "content-type": "image/png; charset=binary" }), arrayBuffer: async () => Buffer.from([1, 2, 3]) }),
    });
    assert.strictEqual(uri, "data:image/png;base64,AQID");
  }

  // 6. start() races ready against error, close and timeout, cleaning up listeners
  {
    const cErr = new EventEmitter();
    cErr.login = async () => setTimeout(() => cErr.emit("error", new Error("ws fail")), 10);
    await assert.rejects(library.start({ secret: () => "tok", log: { success() {} } }, { client: cErr }), /ws fail/);
    assert.strictEqual(cErr.listenerCount("ready") + cErr.listenerCount("error") + cErr.listenerCount("close"), 0);

    const cClose = new EventEmitter();
    cClose.login = async () => setTimeout(() => cClose.emit("close", 4004), 10);
    await assert.rejects(library.start({ secret: () => "tok", log: { success() {} } }, { client: cClose }), /closed the connection.*4004/);
    assert.strictEqual(cClose.listenerCount("ready") + cClose.listenerCount("close"), 0);

    const cTimeout = new EventEmitter();
    cTimeout.login = async () => {};
    await assert.rejects(library.start({ secret: () => "tok", log: { success() {} } }, { client: cTimeout }, { startupTimeoutMs: 30 }), /Timed out/);
    assert.strictEqual(cTimeout.listenerCount("ready") + cTimeout.listenerCount("error"), 0);
  }

  // 7. Strict null-checked resolvers: channel(), user(), member(), server()
  {
    const nullClient = new EventEmitter();
    nullClient.channels = { resolve: async () => null };
    nullClient.users = { resolve: async () => null };
    nullClient.guilds = new Map();
    nullClient.guilds.resolve = async () => null;
    const strictApi = lib.makeApi(nullClient, () => "!");
    await assert.rejects(strictApi.channel(user("1")), /not a user/);
    await assert.rejects(strictApi.channel(message("hi")), /not a message/);
    await assert.rejects(strictApi.channel(server), /not a server/);
    await assert.rejects(strictApi.channel({ id: "r1", color: 0, position: 1, hoist: false, edit: async () => {} }), /not a role/);
    await assert.rejects(strictApi.channel(member("2")), /not a member/);
    await assert.rejects(strictApi.channel({ id: "w1", token: "tok", send: async () => {} }), /not a webhook/);
    await assert.rejects(strictApi.channel("999"), /No channel found/);
    await assert.rejects(strictApi.user("999"), /No user found/);
    await assert.rejects(strictApi.server("999"), /No server found/);
    await assert.rejects(strictApi.member("999", { fetchMember: async () => null }), /No member found/);
    await assert.rejects(strictApi.member("999", {}), /valid server/);
    const hydrated = await strictApi.member({ id: "5", partial: true, fetch: async () => member("5") });
    assert.strictEqual(hydrated.id, "5");
  }

  // 8. Events: case-insensitive on_message, channelTypes/channelIds, async resolveChannel, multi-char prefix, partial bot edit, animated reaction
  {
    const ci = listen("fluxer.on_message", { contains: "HELLO" });
    client.emit("messageCreate", message("hello WORLD"));
    assert.strictEqual(ci.length, 1, "on_message contains is case-insensitive");

    const uncached = listen("fluxer.on_message", { contains: "uncached" });
    client.emit("messageCreate", {
      id: "mu1",
      content: "uncached msg",
      author: user("7"),
      member: null,
      channel: null,
      guild: null,
      channelId: "900",
      guildId: "g1",
      resolveChannel: async () => channel("900"),
    });
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(uncached.length, 1);
    assert.strictEqual(uncached[0].channel?.id, "900");
    assert.strictEqual(uncached[0].server, server);

    const forumParent = { id: "f1", type: 15, name: "help-forum" };
    const threadInForum = { id: "th1", type: 11, parentId: "f1", parent: forumParent, isTextBased: () => true };
    const textChan = { id: "c1", type: 0, isTextBased: () => true };
    const dmChan = { id: "dm1", type: 1, isTextBased: () => true };
    const onlyForumAndDm = listen("fluxer.on_message", { channelTypes: ["forum", "dm"] });
    client.emit("messageCreate", message("in text", { channel: textChan, channelId: "c1" }));
    client.emit("messageCreate", message("in dm", { channel: dmChan, channelId: "dm1", guild: null, guildId: null }));
    client.emit("messageCreate", message("in forum thread", { channel: threadInForum, channelId: "th1" }));
    assert.deepStrictEqual(onlyForumAndDm.map((m) => m.content), ["in dm", "in forum thread"], "channelTypes filter");

    const onlyIds = listen("fluxer.on_message", { channelIds: "<#c1>, c2\nc3" });
    client.emit("messageCreate", message("hit 1", { channel: textChan, channelId: "c1" }));
    client.emit("messageCreate", message("miss", { channel: dmChan, channelId: "dm1", guild: null, guildId: null }));
    client.emit("messageCreate", message("hit 2", { channel: { id: "c3", type: 0, isTextBased: () => true }, channelId: "c3" }));
    assert.deepStrictEqual(onlyIds.map((m) => m.content), ["hit 1", "hit 2"], "channelIds filter");

    const multiPrefixApi = lib.makeApi(client, () => ">>");
    const multiCmds = [];
    all["fluxer.on_text_command"].listen({ fields: { ...defaults("fluxer.on_text_command"), command: ">>ping" }, fluxer: multiPrefixApi }, (o) => multiCmds.push(o));
    client.emit("messageCreate", message(">>ping now"));
    assert.strictEqual(multiCmds.length, 1, "strips configured multi-char prefix");

    const partialEdits = listen("fluxer.on_message_change", { when: "edit", ignoreBots: true });
    client.emit(
      "messageUpdate",
      { id: "mp1", content: "old", author: null },
      { id: "mp1", partial: true, author: null, fetch: async () => ({ id: "mp1", partial: false, content: "new", author: user("9", { bot: true }), channelId: "c1", guildId: "g1" }) },
    );
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(partialEdits.length, 0, "re-checks ignoreBots after partial fetch");

    const animReact = listen("fluxer.on_reaction", { emoji: "<a:party:99>" });
    client.emit("messageReactionAdd", { emoji: { name: "party", id: "99", animated: true }, userId: "3", messageId: "m1", channelId: "c1", message: { id: "m1", guildId: "g1" }, user: user("3") });
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(animReact.length, 1);
    assert.strictEqual(animReact[0].serverId, "g1");
    assert.strictEqual(animReact[0].server, server);
  }

  // 9. send_message file hardening, build_embed author/footer-only, message_action emoji & unknown action, set_nickname, change_role reason, moderate, find_server flows, bot_info REST catch
  {
    const u8 = new Uint8Array([1, 2, 3, 4]);
    const sentU8 = await run("fluxer.send_message", { mode: "send", text: "", channel: "900", files: [u8, { attachment: u8, name: "a.bin" }, "https://cdn.example/%E0%A4%A.png"] });
    assert.ok(Buffer.isBuffer(sentU8.message.payload.files[0].data));
    assert.strictEqual(sentU8.message.payload.files[1].name, "a.bin");
    assert.strictEqual(sentU8.message.payload.files[2].name, "%E0%A4%A.png");
    await assert.rejects(run("fluxer.send_message", { mode: "send", text: "", channel: "900", files: [user("1")] }), /Files expects a file/);
    await assert.rejects(run("fluxer.send_message", { mode: "send", text: "", channel: "900", files: ["/etc/passwd"] }), /Files expects a file/);
    await assert.rejects(run("fluxer.send_message", { mode: "send", text: "   ", channel: "900", files: [] }), /received no files/);
    await assert.rejects(run("fluxer.send_message", { mode: "send", text: "hi", channel: { id: "cat1", type: 4 } }), /can't be sent/);

    const authorOnly = run("fluxer.build_embed", { embed: { author: { name: "Bot" } } }).embed;
    assert.strictEqual(authorOnly.author.name, "Bot");
    const footerOnly = run("fluxer.build_embed", { embed: { footer: { text: "Foot" } } }).embed;
    assert.strictEqual(footerOnly.footer.text, "Foot");

    calls.length = 0;
    await run("fluxer.message_action", { message: message("x"), action: "react", emoji: "<a:dance:42>" });
    await run("fluxer.message_action", { message: message("x"), action: "unreact", emoji: "<:wave:7>" });
    assert.deepStrictEqual(calls, [["react", "a:dance:42"], ["unreact", "wave:7"]]);
    await assert.rejects(run("fluxer.message_action", { message: message("x"), action: "bogus" }), /Unknown message action/);

    await assert.rejects(run("fluxer.set_nickname", { member: channel("c1"), nickname: "x" }), /Connect a member/);
    await assert.rejects(run("fluxer.set_nickname", { member: { id: "r1", color: 0, position: 1, edit: async () => {} }, nickname: "x" }), /Connect a member/);

    const reasonCalls = [];
    const mReason = {
      id: "8",
      roles: { has: () => false, add: async (r, why) => reasonCalls.push(["add", r, why]), remove: async (r, why) => reasonCalls.push(["remove", r, why]) },
    };
    await run("fluxer.change_role", { member: mReason, action: "add", role: "11", reason: "promoted" });
    assert.deepStrictEqual(reasonCalls, [["add", "11", "promoted"]]);

    await assert.rejects(run("fluxer.moderate", { action: "bogus", who: member("2") }), /Unknown moderation action/);

    const cacheMember = { id: "9", user: user("9"), guild: server, roles: { cache: new Map([["r1", {}], ["r2", {}]]) } };
    assert.deepStrictEqual(run("fluxer.member_info", { member: cacheMember }).roles, ["r1", "r2"]);
    assert.strictEqual(run("fluxer.server_info", { server: { id: "g2", name: "Approx", approximateMemberCount: 77 } }).members, 77);

    // find_server pick: "server" and missing flow compatibility
    assert.strictEqual(all["fluxer.find_server"].fields.server.pick, "server");
    const fsFlows = [];
    await all["fluxer.find_server"].run({
      fields: { server: "missing" },
      ctx: { fluxer, wired: (f) => f === "missing", next: async (f, o) => fsFlows.push([f, o]) },
    });
    assert.deepStrictEqual([fsFlows[0][0], fsFlows[0][1].found], ["missing", false]);

    // bot_info REST ping error falls back to 0 instead of throwing
    const wsOrig = client.ws;
    const restOrig = client.rest;
    client.ws = undefined;
    client.rest = { get: async () => { throw new Error("network down"); } };
    assert.strictEqual((await run("fluxer.bot_info", {})).ping, 0);
    client.ws = wsOrig;
    client.rest = restOrig;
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
  console.log(`${Object.keys(all).length} Fluxer blocks checked`);
  console.log("fluxer blocks test passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
