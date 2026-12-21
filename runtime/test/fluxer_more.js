// The Fluxer blocks for roles, bans, emojis, webhooks, invites, threads,
// permissions, reactions, waiting, stages, forums, announcements, the audit log
// and the server: run against a stand-in for the fluxer.js client (@fluxerjs/core 3.5).
// Usage: node runtime/test/fluxer_more.js
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const Module = require("module");
const { EventEmitter } = require("events");
const { ungroupBlock } = require("../circuit-runtime.js");
const lib = require("../../plugins/xc.fluxer/runtime/fluxer.js").helpers;

// Send with Webhook loads @fluxerjs/core for webhooks given by their key.
const fromToken = [];
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "@fluxerjs/core") return { Webhook: { fromToken: (client, id, token) => (fromToken.push([id, token]), { send: async (o) => ({ via: id, ...o }) }) } };
  return load.call(this, request, ...rest);
};

const dir = path.join(__dirname, "..", "..", "plugins", "xc.fluxer", "blocks");
const all = {};
for (const group of fs.readdirSync(dir)) for (const f of fs.readdirSync(path.join(dir, group))) {
  const b = ungroupBlock(require(path.join(dir, group, f)));
  all[b.id] = b;
}

const calls = [];
const record = (what, value) => async (...args) => (calls.push([what, ...args]), value);
const client = new EventEmitter();
client.user = { id: "bot", leaveGuild: record("leave") };
client.users = { resolve: async (id) => ({ id, username: `u${id}`, bot: id === "bot" }) };
const role = (id, extra = {}) => ({ id, name: `r${id}`, color: 0x5865f2, position: Number(id), hoist: false, mentionable: true, guildId: "g1", edit: async function (o) {
    return { ...this, ...o, edited: true };
  }, delete: record(`delete role ${id}`), ...extra });
const emoji = { id: "e1", name: "wave", animated: false, url: () => "https://cdn/e1.png", delete: record("delete emoji") };
const server = {
  id: "g1",
  name: "Home",
  fetchRoles: async () => [role("1"), role("3"), role("2")],
  createRole: async (o) => role("9", o),
  fetchBans: async () => [{ user: { id: "5" }, reason: "spam", expiresAt: null }],
  fetchEmojis: async () => [emoji],
  createEmoji: async (o) => ({ id: "e2", ...o }),
  createSticker: async (o) => ({ id: "s1", ...o }),
  fetchStickers: async () => [],
  fetchWebhooks: async () => [{ id: "w1" }],
  fetchInvites: async () => [{ code: "abc", uses: 3, maxUses: 0, inviter: { id: "7" }, expiresAt: null, channelSnapshot: { id: "c1" } }],
  fetchInvite: async (code) => ({ code, uses: 4, inviter: { id: "7" }, delete: record(`delete invite ${code}`) }),
  fetchAuditLogs: async (o) => ({ entries: [{ id: "a1", action_type: 20, user_id: "7", target_id: "5", reason: "rude", changes: [] }], users: [], asked: o }),
  edit: async (o) => ({ ...server, ...o }),
  fetchChannels: async () => [{ id: "c2", name: "voice", type: 2, position: 2 }, { id: "c1", name: "general", type: 0, position: 1 }],
  members: { search: async (o) => ({ members: [{ userId: "5", username: "ada", globalName: null, nickname: null, member: { id: "5" } }], total: 12, asked: o }) },
};
client.guilds = new Map([["g1", server]]);
client.guilds.resolve = async (id) => client.guilds.get(id);
const thread = { id: "t1", name: "Help", setArchived: async (a) => ({ ...thread, archived: a }), setLocked: async (l) => ({ ...thread, locked: l }), edit: async (o) => ({ ...thread, ...o }), join: record("join"), leave: record("leave thread") };
const channel = {
  id: "c1",
  guildId: "g1",
  send: async () => ({}),
  createWebhook: async (o) => ({ id: "w9", token: "secret", ...o }),
  fetchWebhooks: async () => [{ id: "w2" }],
  threads: { create: async (o) => ({ ...thread, ...o }), createPost: async (o) => ({ ...thread, ...o, post: true }) },
  permissionOverwrites: { edit: record("overwrite"), delete: record("reset overwrite") },
};
client.channels = { resolve: async () => channel };
const fluxer = lib.makeApi(client, () => "!");
const defaults = (id) => Object.fromEntries(Object.entries(all[id].fields || {}).filter(([, f]) => "default" in f).map(([k, f]) => [k, f.default]));
const run = (id, fields, extra = {}) => all[id].run({ fields: { ...defaults(id), ...fields }, ctx: { fluxer, ...extra } });
const listen = (id, fields = {}) => {
  const seen = [];
  all[id].listen({ fields: { ...defaults(id), ...fields }, fluxer }, (o) => seen.push(o));
  return seen;
};

(async () => {
  // ---- Roles ----
  let o = await run("fluxer.manage_role", { action: "create", server, name: "Mods", color: "#ff0000", hoist: "on", permissions: "ManageMessages, KickMembers" });
  assert.deepStrictEqual([o.role.name, o.role.color, o.role.permissions, o.role.hoist, o.role.edited], ["Mods", 0xff0000, ["ManageMessages", "KickMembers"], true, true]);
  await assert.rejects(run("fluxer.manage_role", { action: "create", server }), /name/);
  await assert.rejects(run("fluxer.manage_role", { action: "edit", role: role("1"), color: "red" }), /isn't a hex color/);
  // Hex without its #, and the short form.
  o = await run("fluxer.manage_role", { action: "create", server, name: "Blue", color: "5865F2" });
  assert.strictEqual(o.role.color, 0x5865f2);
  o = await run("fluxer.manage_role", { action: "create", server, name: "Pink", color: "#F5A" });
  assert.strictEqual(o.role.color, 0xff55aa);
  o = await run("fluxer.manage_role", { action: "delete", role: role("1"), reason: "old" });
  assert.deepStrictEqual(calls.pop(), ["delete role 1", "old"]);
  o = await run("fluxer.list_roles", { server });
  assert.deepStrictEqual(o.names, ["r3", "r2", "r1"], "highest first");
  assert.strictEqual(all["fluxer.role_info"].run({ fields: { role: role("4"), info: "color" } }).value, "#5865F2");
  assert.strictEqual(all["fluxer.role_info"].run({ fields: { role: role("4", { color: 0x1ff5865f2 }), info: "color" } }).value, "#5865F2");
  assert.strictEqual(all["fluxer.role_info"].define({ values: { info: "position" } }).outputs.value.type, "number");
  assert.strictEqual(all["fluxer.role_info"].define({ values: { info: "hoist" } }).outputs.value.type, "boolean");
  assert.strictEqual(all["fluxer.role_info"].run({ fields: { role: role("4"), info: "mention" } }).value, "<@&4>");

  // ---- Bans, emojis ----
  o = await run("fluxer.bans", { action: "list", server });
  assert.deepStrictEqual([o.count, o.bans[0].reason], [1, "spam"]);
  o = await run("fluxer.bans", { action: "check", server, who: "<@5>" });
  assert.deepStrictEqual([o.banned, o.reason], [true, "spam"]);
  o = await run("fluxer.emojis", { action: "listEmojis", server });
  assert.deepStrictEqual(o.names, ["wave"]);
  o = await run("fluxer.emojis", { action: "createEmoji", server, name: "cat", image: "data:image/png;base64,AAAA" });
  assert.deepStrictEqual([o.item.image, o.text], ["data:image/png;base64,AAAA", "<:cat:e2>"]);
  await assert.rejects(run("fluxer.emojis", { action: "createEmoji", server, name: "cat", image: "not a link" }), /link/);
  await run("fluxer.emojis", { action: "deleteEmoji", server, name: "wave" });
  assert.strictEqual(calls.pop()[0], "delete emoji");
  o = await run("fluxer.emojis", { action: "createSticker", server, name: "hi", image: "data:x", tags: "a, b" });
  assert.deepStrictEqual(o.item.tags, ["a", "b"]);

  // ---- Webhooks ----
  o = await run("fluxer.webhooks", { action: "create", channel, name: "News" });
  assert.deepStrictEqual([o.webhook.name, o.key], ["News", "w9/secret"]);
  o = await run("fluxer.webhooks", { action: "list", where: "server", server });
  assert.deepStrictEqual(o.webhooks, [{ id: "w1" }]);
  o = await run("fluxer.webhook_send", { key: "https://api.fluxer.app/webhooks/123/tok-en", text: "hi", username: "Bot" });
  assert.deepStrictEqual(fromToken.pop(), ["123", "tok-en"]);
  assert.deepStrictEqual([o.message.content, o.message.username], ["hi", "Bot"]);
  await assert.rejects(run("fluxer.webhook_send", { key: "nope", text: "x" }), /key/);

  // ---- Invites, threads, permissions ----
  o = await run("fluxer.invites", { action: "list", server });
  assert.deepStrictEqual([o.invites[0].code, o.invites[0].uses], ["abc", 3]);
  o = await run("fluxer.invites", { action: "info", server, code: "https://fluxer.gg/xyz" });
  assert.deepStrictEqual([o.uses, o.invite.code], [4, "xyz"]);
  o = await run("fluxer.create_thread", { from: "forum", channel, name: "Q", text: "How?" });
  assert.deepStrictEqual([o.thread.post, o.thread.message], [true, { content: "How?" }]);
  o = await run("fluxer.create_thread", { from: "message", message: { startThread: async (x) => ({ ...thread, ...x }) }, name: "Talk" });
  assert.strictEqual(o.thread.name, "Talk");
  o = await run("fluxer.thread_action", { action: "lock", thread });
  assert.strictEqual(o.thread.locked, true);
  await run("fluxer.set_permissions", { channel, for: "everyone", deny: "SendMessages" });
  assert.deepStrictEqual(calls.pop(), ["overwrite", "g1", { type: 0, allow: undefined, deny: ["SendMessages"] }]);
  await run("fluxer.set_permissions", { channel, for: "member", who: "<@5>", mode: "reset" });
  assert.deepStrictEqual(calls.pop(), ["reset overwrite", "5"]);

  // ---- Reactions, waiting ----
  const msg = { id: "m1", fetchReactionUsers: async (e) => [{ id: "1", bot: false, e }, { id: "2", bot: true }] };
  o = await run("fluxer.get_reactions", { message: msg, emoji: "<:party:42>" });
  assert.deepStrictEqual([o.count, o.users[0].e], [1, "party:42"]);
  const flows = [];
  const next = async (flow, out) => flows.push([flow, out]);
  const waiting = run("fluxer.wait_for", { kind: "message", channel, contains: "yes", seconds: 5 }, { next });
  await new Promise((r) => setImmediate(r));
  client.emit("messageCreate", { channelId: "c1", author: { id: "8", bot: false }, content: "no" });
  client.emit("messageCreate", { channelId: "c1", author: { id: "8", bot: false }, content: "Yes please" });
  await waiting;
  assert.deepStrictEqual([flows[0][0], flows[0][1].content], ["received", "Yes please"]);
  assert.strictEqual(client.listenerCount("messageCreate"), 0, "it stops listening");
  await run("fluxer.wait_for", { kind: "reaction", message: msg, seconds: 0.01 }, { next });
  assert.strictEqual(flows[1][0], "timedOut");

  // ---- Audit log, server, members, channels, search ----
  o = await run("fluxer.audit_log", { server, by: "<@7>", limit: 5 });
  assert.deepStrictEqual([o.newest.action, o.newest.targetId, o.newest.reason], [20, "5", "rude"]);
  o = await run("fluxer.edit_server", { server, name: "New" });
  assert.strictEqual(o.server.name, "New");
  o = await run("fluxer.find_members", { server, name: "ad", bots: "people" });
  assert.deepStrictEqual([o.ids, o.count, o.members], [["5"], 12, [{ id: "5" }]]);
  o = await run("fluxer.list_channels", { server, kind: "0" });
  assert.deepStrictEqual(o.names, ["general"]);
  client.searchMessages = async () => ({ indexing: true });
  await assert.rejects(run("fluxer.search_messages", { server, text: "x" }), /indexing/);
  await run("fluxer.leave_server", { server: "123" });
  assert.deepStrictEqual(calls.pop(), ["leave", "123"]);

  // ---- Events ----
  const bans = listen("fluxer.on_ban", { when: "ban" });
  client.emit("guildBanAdd", { guildId: "g1", user: { id: "5" }, reason: "spam", expiresAt: null });
  assert.deepStrictEqual([bans[0].server, bans[0].reason], [server, "spam"]);
  const roles = listen("fluxer.on_role_event", { when: "delete" });
  client.emit("guildRoleDelete", null, "g1", "77");
  assert.deepStrictEqual([roles[0].roleId, roles[0].role], ["77", null]);
  const changes = listen("fluxer.on_member_update");
  const rolesOf = (ids) => ({ roles: { roleIds: ids }, nickname: "x", guild: server });
  client.emit("guildMemberUpdate", rolesOf(["1", "2"]), rolesOf(["2", "3"]));
  assert.deepStrictEqual([changes[0].rolesAdded, changes[0].rolesRemoved], [["3"], ["1"]]);
  const joins = listen("fluxer.on_voice_state", { when: "join" });
  const moves = listen("fluxer.on_voice_state", { when: "move" });
  const leaves = listen("fluxer.on_voice_state", { when: "leave" });
  client.emit("voiceStateUpdate", { user_id: "5", guild_id: "g1", channel_id: "v1" });
  client.emit("voiceStateUpdate", { user_id: "5", guild_id: "g1", channel_id: "v2" });
  client.emit("voiceStateUpdate", { user_id: "5", guild_id: "g1", channel_id: null });
  assert.deepStrictEqual([joins.length, moves.length, leaves.length], [1, 1, 1]);
  assert.deepStrictEqual([moves[0].beforeChannelId, moves[0].channelId, leaves[0].beforeChannelId], ["v1", "v2", "v2"]);
  assert.strictEqual(joins[0].server, server, "the server itself, from its id");
  const invites = listen("fluxer.on_invite_event", { when: "delete" });
  client.emit("inviteDelete", { code: "abc", channel_id: "c1", guild_id: "g1" });
  assert.deepStrictEqual([invites[0].code, invites[0].channelId], ["abc", "c1"]);
  const emojis = listen("fluxer.on_expression_event", { kind: "emojis" });
  client.emit("guildEmojisUpdate", { guild_id: "g1", emojis: [{ name: "a" }, { name: "b" }] });
  assert.deepStrictEqual(emojis[0].names, ["a", "b"]);

  // ---- Channel Info ----
  {
    const cat = { id: "k1", type: 4, name: "Talk", guildId: "g9", position: 0 };
    const general = { id: "c5", type: 0, name: "general", topic: "Hi", guildId: "g9", parentId: "k1", position: 2, rateLimitPerUser: 3, lastMessageId: "m1", messages: { fetch: async (id) => ({ id }) }, fetchPinnedMessages: async () => [{ id: "m2" }] };
    const other = { id: "c6", type: 2, name: "voice", guildId: "g9", parentId: "k1", position: 1, bitrate: 64000 };
    const g9 = { id: "g9", channels: new Map([["k1", cat], ["c5", general], ["c6", other]]) };
    const info = (channel, what) => run("fluxer.channel_info", { channel, info: what }, { fluxer: { ...fluxer, client: { guilds: new Map([["g9", g9]]) } } }).then((o) => o.result);
    assert.deepStrictEqual([await info(general, "name"), await info(general, "kind"), await info(general, "mention"), await info(general, "slowmode"), await info(general, "server")], ["general", "Text", "<#c5>", 3, g9]);
    assert.strictEqual(await info(general, "category"), cat);
    assert.deepStrictEqual((await info(cat, "channels")).map((c) => c.id), ["c6", "c5"], "in their order");
    assert.deepStrictEqual([(await info(general, "lastMessage")).id, (await info(general, "pinned"))[0].id, await info(other, "isVoice"), await info(other, "bitrate")], ["m1", "m2", true, 64000]);
    await assert.rejects(info(null, "name"), /Connect the channel/);
  }

  // ---- A refused request names the permission ----
  const msgOf = lib.explainError({ statusCode: 403, message: "Missing Permissions" }, all["fluxer.manage_role"], {});
  assert.match(msgOf, /needs this: Manage Roles\./);
  assert.strictEqual(lib.explainError({ statusCode: 404 }, all["fluxer.manage_role"], {}), null);

  // ---- Fluxer 3.4 / 3.5 features ----
  {
    // Instance discovery & locale in runtime library setup()
    const fluxerLib = require("../../plugins/xc.fluxer/runtime/fluxer.js");
    const discoveryCalls = [];
    const origLoad = Module._load;
    Module._load = function (req, ...rest) {
      if (req === "@fluxerjs/core") {
        class FakeClient extends EventEmitter {
          constructor(o) {
            super();
            this.opts = o;
          }
          static async fromDiscovery(origin, o) {
            discoveryCalls.push([origin, o]);
            return new FakeClient({ origin, ...o });
          }
        }
        return { Client: FakeClient };
      }
      return origLoad.call(this, req, ...rest);
    };
    try {
      const api = await fluxerLib.setup({
        require: (m) => require(m),
        setting: (k) => ({ instanceUrl: "https://selfhosted.example", locale: "de-DE", prefix: "!" }[k]),
        log: { error() {} },
      });
      assert.deepStrictEqual(discoveryCalls, [["https://selfhosted.example", { locale: "de-DE" }]]);
      assert.strictEqual(api.client.opts.origin, "https://selfhosted.example");
    } finally {
      Module._load = origLoad;
    }

    // Channel types 5/10/11/12/13/15/16/998 + Stage + RTC info
    const stageChan = {
      id: "st1",
      type: 13,
      name: "Town Hall",
      guildId: "g1",
      rtcRegion: "eu-central",
      rtcP2p: true,
      isLive: true,
      stageInstance: { id: "si1", topic: "AMA", setTopic: async (t) => ({ id: "si1", topic: t }), delete: record("end stage") },
      counts: { listenerCount: 42, speakerCount: 3, requestCount: 2 },
      createStageInstance: async (o) => ({ id: "si2", topic: o.topic }),
      inviteToSpeak: record("invite speaker"),
      moveToAudience: record("move audience"),
      setSuppressed: record("suppress"),
      setRequestToSpeak: record("raise hand"),
    };
    assert.strictEqual((await run("fluxer.channel_info", { channel: stageChan, info: "kind" })).result, "Stage");
    assert.strictEqual((await run("fluxer.channel_info", { channel: stageChan, info: "isStage" })).result, true);
    assert.strictEqual((await run("fluxer.channel_info", { channel: stageChan, info: "rtcRegion" })).result, "eu-central");
    assert.strictEqual((await run("fluxer.channel_info", { channel: stageChan, info: "rtcP2p" })).result, true);
    assert.strictEqual((await run("fluxer.channel_info", { channel: stageChan, info: "stageLive" })).result, true);
    assert.strictEqual((await run("fluxer.channel_info", { channel: stageChan, info: "stageTopic" })).result, "AMA");

    // Stage action block
    o = await run("fluxer.stage", { action: "start", channel: stageChan, topic: "Release Q&A", notify: true });
    assert.deepStrictEqual([o.live, o.topic, o.listeners, o.speakers, o.requests], [true, "Release Q&A", 42, 3, 2]);
    o = await run("fluxer.stage", { action: "edit", channel: stageChan, topic: "Updated" });
    assert.strictEqual(o.topic, "Updated");
    await run("fluxer.stage", { action: "inviteSpeaker", channel: stageChan, who: "<@9>" });
    assert.deepStrictEqual(calls.pop(), ["invite speaker", "9"]);
    await run("fluxer.stage", { action: "moveToAudience", channel: stageChan, who: "" });
    assert.deepStrictEqual(calls.pop(), ["move audience", undefined]);
    await run("fluxer.stage", { action: "becomeSpeaker", channel: stageChan });
    assert.deepStrictEqual(calls.pop(), ["suppress", false]);
    await run("fluxer.stage", { action: "raiseHand", channel: stageChan });
    assert.deepStrictEqual(calls.pop(), ["raise hand", true]);
    o = await run("fluxer.stage", { action: "end", channel: stageChan, disconnectAll: true });
    assert.strictEqual(o.live, false);
    assert.deepStrictEqual(calls.pop(), ["end stage", { disconnectAll: true, reason: undefined }]);

    // Stage events
    const stageStarts = listen("fluxer.on_stage_event", { when: "start" });
    const stageCounts = listen("fluxer.on_stage_event", { when: "counts" });
    client.emit("stageInstanceCreate", { id: "si1", guildId: "g1", channelId: "st1", topic: "Kickoff", channel: stageChan, guild: server });
    client.emit("stageCountsUpdate", { guildId: "g1", channelId: "st1", listenerCount: 10, speakerCount: 2, requestCount: 1 });
    assert.deepStrictEqual([stageStarts[0].topic, stageStarts[0].listeners], ["Kickoff", 42]);
    assert.deepStrictEqual([stageCounts[0].listeners, stageCounts[0].speakers, stageCounts[0].requests], [10, 2, 1]);

    // Announcement crosspost + follow + follower stats
    const crossposted = [];
    await run("fluxer.message_action", { message: { id: "m9", crosspost: async () => crossposted.push("m9") }, action: "crosspost" });
    assert.deepStrictEqual(crossposted, ["m9"]);
    const annChan = {
      id: "ann1",
      type: 5,
      send: async () => ({}),
      follow: async (targetId) => ({ channel_id: targetId, webhook_id: "wh77" }),
      fetchFollowerStats: async () => ({ channel_count: 14, guild_count: 9 }),
    };
    o = await run("fluxer.announcements", { action: "follow", channel: annChan, target: { id: "c9" } });
    assert.strictEqual(o.webhookId, "wh77");
    o = await run("fluxer.announcements", { action: "stats", channel: annChan });
    assert.deepStrictEqual([o.channels, o.servers], [14, 9]);

    // Link channel creation with url
    const srvCreate = { ...server, createChannel: async (opts) => ({ id: "ln1", ...opts }) };
    o = await run("fluxer.manage_channel", { action: "create", server: srvCreate, name: "Docs", kind: "998", url: "https://example.com" });
    assert.deepStrictEqual([o.channel.type, o.channel.url], [998, "https://example.com"]);

    // Targeted fetchBan (single-user lookup instead of fetching all bans)
    const fastBanSrv = {
      fetchBan: async (uid) => {
        if (uid === "55") return { user: { id: "55" }, reason: "raid" };
        const err = new Error("Unknown Ban");
        err.statusCode = 404;
        throw err;
      },
      fetchBans: async () => {
        throw new Error("should not call fetchBans");
      },
    };
    o = await run("fluxer.bans", { action: "check", server: fastBanSrv, who: "<@55>" });
    assert.deepStrictEqual([o.banned, o.reason], [true, "raid"]);
    o = await run("fluxer.bans", { action: "check", server: fastBanSrv, who: "<@99>" });
    assert.deepStrictEqual([o.banned, o.reason], [false, ""]);

    // Forum tags & active/archived threads + create_thread appliedTags
    const forumChan = {
      id: "f1",
      type: 15,
      availableTags: [{ id: "t1", name: "Bug" }, { id: "t2", name: "Idea" }],
      setAvailableTags: async (tags) => ({ id: "f1", availableTags: tags }),
      threads: {
        createPost: async (opts) => ({ id: "th1", ...opts }),
        fetchArchived: async (opts) => ({ threads: [{ id: "th2", name: `Old ${opts.type}` }], hasMore: false }),
      },
    };
    o = await run("fluxer.forum_tags", { action: "listTags", channel: forumChan });
    assert.deepStrictEqual([o.count, o.names], [2, ["Bug", "Idea"]]);
    o = await run("fluxer.forum_tags", { action: "setTags", channel: forumChan, tags: "Help\nQuestion" });
    assert.deepStrictEqual(o.names, ["Help", "Question"]);
    o = await run("fluxer.forum_tags", { action: "archivedThreads", channel: forumChan, archiveType: "private", limit: 10 });
    assert.deepStrictEqual(o.names, ["Old private"]);
    o = await run("fluxer.forum_tags", { action: "activeThreads", server: { ...server, fetchActiveThreads: async () => ({ threads: [{ id: "th3", name: "Live" }] }) } });
    assert.deepStrictEqual(o.names, ["Live"]);
    o = await run("fluxer.create_thread", { from: "forum", channel: forumChan, name: "Help me", text: "Details", tags: "t1, t2" });
    assert.deepStrictEqual(o.thread.appliedTags, ["t1", "t2"]);

    // Role icon + RequestToSpeak overwrite + forwarded message snapshots
    assert.strictEqual(all["fluxer.role_info"].run({ fields: { role: role("4", { icon: "hash123" }), info: "icon" } }).value, "hash123");
    await run("fluxer.set_permissions", { channel, for: "everyone", allow: ["RequestToSpeak"] });
    assert.deepStrictEqual(calls.pop(), ["overwrite", "g1", { type: 0, allow: ["RequestToSpeak"], deny: undefined }]);
    const fwdInfo = all["fluxer.message_info"].run({
      fields: { message: { id: "m8", content: "", author: { id: "1" }, createdAt: new Date(0), messageSnapshots: [{ content: "Original post", embeds: [], attachments: [], stickers: [] }] } },
    });
    assert.deepStrictEqual([fwdInfo.isForwarded, fwdInfo.forwardedText, fwdInfo.snapshots.length], [true, "Original post", 1]);

    // ---- Regression tests for Fluxer P0 & P1 fixes -------------------------
    // on_member_update reads .nick and roles.cache.keys()
    const nickUpdates = listen("fluxer.on_member_update");
    client.emit(
      "guildMemberUpdate",
      { nick: "OldNick", roles: { cache: new Map([["1", {}]]) }, guild: server },
      { nick: "NewNick", roles: { cache: new Map([["1", {}], ["2", {}]]) }, guild: server },
    );
    assert.deepStrictEqual([nickUpdates[0].nicknameBefore, nickUpdates[0].nickname, nickUpdates[0].rolesAdded], ["OldNick", "NewNick", ["2"]]);

    // on_voice_state: || for server-mute/deafen, cached member hydration, seeded where map
    const cachedVoiceMember = { id: "55", user: { id: "55" }, guild: server, roles: { roleIds: [] } };
    const seededGuild = {
      id: "gVoice",
      members: new Map([["55", cachedVoiceMember]]),
      voiceStates: new Map([["55", { userId: "55", guildId: "gVoice", channelId: "vc1" }]]),
    };
    client.guilds.set("gVoice", seededGuild);
    const voiceAny = listen("fluxer.on_voice_state", { when: "any" });
    client.emit("voiceStateUpdate", { user_id: "55", guild_id: "gVoice", channel_id: "vc2", self_mute: false, mute: true, self_deaf: false, deaf: true, member: { nick: "raw-wire" } });
    assert.strictEqual(voiceAny[0].muted, true, "server mute not masked by self_mute: false");
    assert.strictEqual(voiceAny[0].deafened, true, "server deafen not masked by self_deaf: false");
    assert.strictEqual(voiceAny[0].beforeChannelId, "vc1", "seeded from guild voiceStates");
    assert.strictEqual(voiceAny[0].member, cachedVoiceMember, "hydrates cached GuildMember over raw wire JSON");
    client.guilds.delete("gVoice");

    // on_typing ignores other bots via users.resolve
    const typingSeen = listen("fluxer.on_typing", { ignoreBots: true });
    client.emit("typingStart", { userId: "bot", channelId: "c1", guildId: "g1" });
    const origResolveUser = client.users.resolve;
    client.users.resolve = async (id) => ({ id, username: `u${id}`, bot: id === "otherBot" });
    client.emit("typingStart", { userId: "otherBot", channelId: "c1", guildId: "g1" });
    client.emit("typingStart", { userId: "human1", channelId: "c1", guildId: "g1" });
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(typingSeen.map((t) => t.userId), ["human1"]);
    client.users.resolve = origResolveUser;

    // on_invite_event reads channelId/guildId outside snapshots
    const invCreated = listen("fluxer.on_invite_event", { when: "create" });
    client.emit("inviteCreate", { code: "direct", channelId: "cDirect", guildId: "g1" });
    assert.deepStrictEqual([invCreated[0].channelId, invCreated[0].serverId, invCreated[0].server], ["cDirect", "g1", server]);

    // on_pins_update guards invalid dates
    const pinEvents = listen("fluxer.on_pins_update");
    client.emit("channelPinsUpdate", { channelId: "c1", guildId: "g1", lastPinTimestamp: "not-a-date" });
    assert.strictEqual(pinEvents[0].lastPin, null);

    // create_invite rejects non-invitable channel types and clamps negative values
    for (const badType of [1, 3, 4, 10, 11, 12, 998, 999]) {
      await assert.rejects(run("fluxer.create_invite", { channel: { id: "x", type: badType, createInvite: async () => ({}) } }), /Invites can't be made/);
    }
    const clampedInv = await run("fluxer.create_invite", {
      channel: { id: "c1", type: 0, createInvite: async (opts) => ({ url: `${opts.maxAge}:${opts.maxUses}`, code: "k" }) },
      hours: -5,
      uses: -3,
    });
    assert.strictEqual(clampedInv.url, "0:0");

    // manage_channel: empty slowmode does not disable slowmode; invalid link url rejected
    let slowCalled = false;
    await run("fluxer.manage_channel", {
      action: "edit",
      channel: { id: "c1", type: 0, edit: async () => ({ id: "c1" }), setSlowmode: async () => { slowCalled = true; } },
      name: "renamed",
      slowmode: "",
    });
    assert.strictEqual(slowCalled, false, "empty slowmode keeps existing slowmode");
    await assert.rejects(run("fluxer.manage_channel", { action: "create", server: srvCreate, name: "BadLink", kind: "998", url: "javascript:alert(1)" }), /valid web address/);

    // stage: invalid non-empty who does not silently move bot to audience
    await assert.rejects(run("fluxer.stage", { action: "moveToAudience", channel: stageChan, who: "not-a-user" }), /valid member or user id/);

    // move_member: invalid non-empty channel does not silently disconnect member
    await assert.rejects(
      run("fluxer.move_member", { who: { id: "2", roles: {}, guild: server, move: async () => {} }, channel: "general-voice" }),
      /valid voice channel or channel id/,
    );

    // wait_for: invalid non-empty from throws; abortSignal cleans up; animated emoji matches
    await assert.rejects(run("fluxer.wait_for", { kind: "message", channel, from: "not-a-user" }, { next }), /valid user/);
    {
      const ac = new AbortController();
      const waitP = run("fluxer.wait_for", { kind: "message", channel, seconds: 60 }, { next, abortSignal: ac.signal });
      await new Promise((r) => setImmediate(r));
      assert.strictEqual(client.listenerCount("messageCreate"), 1);
      ac.abort(new Error("cancelled"));
      await assert.rejects(waitP, /cancelled/);
      assert.strictEqual(client.listenerCount("messageCreate"), 0, "abortSignal cleans up wait_for listener");
    }
    {
      const wfFlows = [];
      const animWait = run("fluxer.wait_for", { kind: "reaction", message: msg, emoji: "<a:party:42>", seconds: 5 }, { next: async (fl, out) => wfFlows.push([fl, out]) });
      await new Promise((r) => setImmediate(r));
      client.emit("messageReactionAdd", { messageId: "m1", userId: "8", emoji: { name: "party", id: "42", animated: true }, user: { id: "8", bot: false } });
      await animWait;
      assert.strictEqual(wfFlows[0][0], "received");
    }

    // captcha: empty/whitespace fails math 0, missing user throws, abortSignal cleans up
    {
      const cap = all["fluxer.captcha"];
      // Test challenge.ok directly across all generated challenges: blank must NEVER pass
      for (let k = 0; k < 25; k++) {
        const ch = cap.challenge({}, "math", 5);
        assert.strictEqual(ch.ok(""), false);
        assert.strictEqual(ch.ok("   "), false);
      }
      await assert.rejects(run("fluxer.captcha", { mode: "math", channel, user: null }, { next }), /Connect the user/);
      const ac = new AbortController();
      const capP = run("fluxer.captcha", { mode: "math", channel, user: { id: "7" }, seconds: 60 }, { next, abortSignal: ac.signal });
      await new Promise((r) => setImmediate(r));
      ac.abort(new Error("stop-captcha"));
      await assert.rejects(capP, /stop-captcha/);
      assert.strictEqual(client.listenerCount("messageCreate"), 0, "abortSignal cleans up captcha listener");
    }

    // forum_tags: plain "[Bug]" tag name does not crash JSON.parse; Collection threads normalized
    o = await run("fluxer.forum_tags", { action: "setTags", channel: forumChan, tags: "[Bug], [Idea]" });
    assert.deepStrictEqual(o.names, ["[Bug]", "[Idea]"]);
    o = await run("fluxer.forum_tags", {
      action: "activeThreads",
      server: { ...server, fetchActiveThreads: async () => ({ threads: new Map([["t1", { id: "t1", name: "FromMap" }]]) }) },
    });
    assert.deepStrictEqual(o.names, ["FromMap"]);

    // channel_info: partial cache still fetches missing category & full category channels
    {
      const cat2 = { id: "k2", type: 4, name: "Cat2", guildId: "gPartial", position: 0 };
      const chA = { id: "cA", type: 0, name: "a", guildId: "gPartial", parentId: "k2", position: 1 };
      const chB = { id: "cB", type: 0, name: "b", guildId: "gPartial", parentId: "k2", position: 2 };
      const gPartial = {
        id: "gPartial",
        channels: new Map([["cA", chA]]), // only 1 channel cached!
        fetchChannels: async () => [cat2, chA, chB],
      };
      const partialCtx = { fluxer: { ...fluxer, client: { guilds: new Map([["gPartial", gPartial]]) } } };
      const catFound = (await run("fluxer.channel_info", { channel: chA, info: "category" }, partialCtx)).result;
      assert.strictEqual(catFound?.id, "k2", "fetches category when cache is partial");
      const kids = (await run("fluxer.channel_info", { channel: cat2, info: "channels" }, partialCtx)).result;
      assert.deepStrictEqual(kids.map((c) => c.id), ["cA", "cB"], "fetches all channels in category");
    }

    // edit_server rejects invalid systemChannel instead of sending "null"
    await assert.rejects(run("fluxer.edit_server", { server, systemChannel: {} }), /System channel/);

    // invites trailing slash & query string
    o = await run("fluxer.invites", { action: "info", server, code: "https://fluxer.gg/xyz/?utm=1" });
    assert.strictEqual(o.invite.code, "xyz");

    // emojis case-insensitive delete
    await run("fluxer.emojis", { action: "deleteEmoji", server, name: "WAVE" });
    assert.strictEqual(calls.pop()[0], "delete emoji");

    // get_reactions preserves a: prefix for animated emojis & handles NaN limit & Collection
    const animMsg = { id: "m2", fetchReactionUsers: async (e, opts) => new Map([["1", { id: "1", bot: false, e, limit: opts.limit }]]) };
    o = await run("fluxer.get_reactions", { message: animMsg, emoji: "<a:party:42>", limit: "abc" });
    assert.deepStrictEqual([o.count, o.users[0].e, o.users[0].limit], [1, "a:party:42", 100]);

    // webhook_send supports query strings and dots in tokens
    o = await run("fluxer.webhook_send", { key: "https://api.fluxer.app/webhooks/123/tok.en/?wait=true", text: "ok" });
    assert.deepStrictEqual(fromToken.pop(), ["123", "tok.en"]);

    // audit_log / find_members / search_messages reject invalid non-empty filters and handle NaN limits
    await assert.rejects(run("fluxer.audit_log", { server, by: "not-a-user" }), /valid user/);
    o = await run("fluxer.audit_log", { server, limit: "abc" });
    assert.strictEqual(o.newest.id, "a1");
    await assert.rejects(run("fluxer.find_members", { server, role: "not-a-role" }), /valid role/);
    o = await run("fluxer.find_members", { server, limit: "abc" });
    assert.strictEqual(o.count, 12);
    await assert.rejects(run("fluxer.search_messages", { server, channel: "not-a-channel" }), /valid channel/);
    await assert.rejects(run("fluxer.search_messages", { server, author: "not-a-user" }), /valid user/);
  }

  console.log("fluxer more test passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
