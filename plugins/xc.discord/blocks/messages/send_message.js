const MODES = {
  Interaction: {
    reply: "Reply",
    edit: "Edit reply",
    followup: "Follow-up",
    defer: "Defer (think…)",
    deferDelete: "Defer, then delete (think…, then take it away)",
    update: "Update the message (button or menu)",
  },
  Message: { send: "Send to channel", msgReply: "Reply to message", msgEdit: "Edit message" },
  User: { dm: "Direct message" },
};
const INTERACTION_MODES = ["reply", "edit", "followup", "defer", "deferDelete", "update"];
/** Modes that only answer "thinking…": no text of their own. */
const DEFERS = ["defer", "deferDelete"];
/** Discord lets a bot change its answer to an interaction for 15 minutes. */
const TOKEN_MS = 15 * 60 * 1000;
const FORMATS = { text: "Text and embeds", layout: "Layout (Components V2)" };
const MENTIONS = { all: "Everyone mentioned", users: "Only users", usersRoles: "Users and roles (not @everyone)", none: "Nobody" };

/**
 * What a mode sends to: the input define() adds for it, and the one run()
 * reads (with what it says when nothing is connected). One place for both,
 * so the block and what it does can't disagree.
 */
function targetOf(mode) {
  if (INTERACTION_MODES.includes(mode)) return { key: "interaction", type: "discord.interaction", description: "The command use or button press to answer.", missing: "Connect the interaction to answer" };
  if (mode === "dm") return { key: "user", type: "discord.user", description: "Who gets the direct message (a member works too).", missing: "Connect the user to send the message to" };
  if (mode === "send") return { key: "channel", type: "discord.channel", description: "Where to send the message.", missing: "Connect the channel to send to" };
  return { key: "message", type: "discord.message", description: "The message to reply to or edit.", missing: "Connect the message" };
}

/**
 * The channel to send to: a channel, or its id (typed into the block, or a
 * text wired in, also as <#id>). Newer apps look ids up before the block
 * runs; this does it for those that don't.
 */
async function channelOf(value, ctx) {
  if (value == null) return undefined;
  if (Array.isArray(value)) return channelOf(value[0], ctx);
  if (typeof value === "object") {
    // A channel kept as data (in a variable or Stored Data), or as Discord
    // sent it: its id, but no send. Found again by its id.
    if (typeof value.send === "function" || value.id == null) return value;
    value = value.id;
  }
  const given = String(value).trim();
  if (!given) return undefined;
  const id = given.replace(/^<#|>$/g, "");
  const channel = /^\d+$/.test(id) ? await ctx.discord.client.channels.fetch(id).catch(() => null) : null;
  if (!channel) throw new Error(`Channel: no channel with the id "${given}"`);
  return channel;
}

function normalizeFile(f) {
  if (typeof f === "string") {
    const s = f.trim();
    return s || null;
  }
  if (Buffer.isBuffer(f)) return f;
  if (f instanceof Uint8Array) return Buffer.from(f);
  if (f && typeof f === "object") {
    if (Buffer.isBuffer(f.attachment)) return f;
    if (f.attachment instanceof Uint8Array) return { ...f, attachment: Buffer.from(f.attachment) };
    if (typeof f.attachment === "string" && f.attachment.trim()) return f;
    const ctor = f.constructor?.name;
    if (ctor === "AttachmentBuilder") return f;
    if (ctor === "Attachment" || (typeof f.url === "string" && ("size" in f || "contentType" in f || "filename" in f || "proxyURL" in f))) {
      return f.name || f.filename ? { attachment: f.url, name: f.name || f.filename } : f.url;
    }
    if (ctor && ctor !== "Object") {
      throw new Error(`Files expects a file (from Build Canvas, Create Transcript, Read/Write/Download File, a web URL, or message attachments), not a ${ctor}.`);
    }
    if (typeof f.url === "string" && f.url.trim()) return f.name ? { attachment: f.url, name: f.name } : f.url;
  }
  throw new Error("Files expects a file (from Build Canvas, Create Transcript, Read/Write/Download File, a web URL, or message attachments).");
}

module.exports = {
  id: "discord.send_message",
  kind: "action",
  info: {
    name: "Send Message",
    description: "Replies to a command or button, or sends, replies to and edits messages in channels.",
    author: "XC Team",
    version: "3.8.0",
  },
  search: {
    category: "send",
    aliases: ["Reply", "Respond", "Send DM"],
  },
  look: {
    icon: "send",
  },
  requires: {
    permissions: {
      mode: {
        Message: ["ViewChannel", "SendMessages", "EmbedLinks", "AttachFiles"],
      },
    },
  },
  fields: {
    mode: { type: "select", pin: false, default: "reply", choices: MODES, description: "What kind of message to send." },
    format: {
      type: "select",
      pin: false,
      default: "text",
      choices: FORMATS,
      description: "Text and embeds, or a layout from Build Layout (Components V2: containers, sections, galleries and more).",
      show: { mode: ["reply", "edit", "followup", "update", "send", "msgReply", "msgEdit", "dm"] },
    },
    text: { type: "textarea", template: true, default: "", description: "The message text. ${…} holds JavaScript, such as ${user.username}." },
    embeds: { type: "list<discord.embed>", pin: true, multi: true, description: "Embeds to attach." },
    components: {
      type: "list<discord.component>",
      pin: true,
      multi: true,
      description: "Buttons and select menus, from Button and Select Menu blocks, or rows from Action Row. Buttons fill rows of up to 5 in order; an Action Row keeps its own.",
    },
    private: {
      type: "boolean",
      default: false,
      label: "Private reply",
      description: "Only the person who used the command sees it.",
      show: { mode: ["reply", "followup", "defer", "deferDelete"] },
    },
    split: { type: "boolean", default: false, advanced: true, label: "Split long text", description: "Send text over 2000 characters as several messages." },
    files: { type: "list<any>", pin: "only", multi: true, description: "Files to send: a picture from Build Canvas, a file path (Read, Write or Download File), a web address or attachments of other messages." },
    mentions: { type: "select", pin: false, default: "all", advanced: true, label: "Who gets pinged", choices: MENTIONS, description: "Which mentions in the text notify people." },
    replyPing: { type: "boolean", default: true, advanced: true, label: "Ping the author", show: { mode: ["msgReply"] }, description: "Notify the person being replied to." },
    silent: { type: "boolean", default: false, advanced: true, description: "Send without a notification sound (@silent)." },
    voiceMessage: {
      type: "boolean",
      default: false,
      advanced: true,
      label: "Voice message",
      show: { mode: ["send", "msgReply", "dm", "reply", "followup"] },
      description: "Send an attached .ogg audio file as a Discord voice message (IsVoiceMessage flag). Cannot include text or embeds.",
    },
    durationSecs: {
      type: "number",
      default: 5,
      min: 0.1,
      max: 1200,
      advanced: true,
      label: "Voice duration (s)",
      show: { voiceMessage: [true] },
      description: "Length of the voice message in seconds.",
    },
    waveform: {
      type: "text",
      default: "",
      advanced: true,
      label: "Voice waveform (base64)",
      show: { voiceMessage: [true] },
      description: "Optional base64 waveform bytes (up to 256 samples). Empty uses a flat preview.",
    },
    noEmbeds: { type: "boolean", default: false, advanced: true, label: "No link previews", description: "Don't show previews of links in the text." },
    tts: { type: "boolean", default: false, advanced: true, label: "Read aloud", description: "Text to speech, for people who have it on." },
    stickers: { type: "text", default: "", advanced: true, description: "Sticker ids to send, comma separated (up to 3)." },
    deleteAfter: {
      type: "number",
      default: 0,
      min: 0,
      advanced: true,
      label: "Delete after (s)",
      description: "Delete the sent message after this many seconds (replies too, also private ones). 0 keeps it.",
    },
  },
  outputs: {
    message: { type: "discord.message", description: "The message that was sent." },
  },
  define({ values }) {
    const mode = values.mode || "reply";
    const target = targetOf(mode);
    const add = { [target.key]: { type: target.type, pin: "only", required: true, after: "", description: target.description } };
    const hide = DEFERS.includes(mode) ? ["text", "embeds", "components", "split", "files"] : [];
    const set = {};
    if (mode === "deferDelete") {
      // How long the "thinking…" shows: this mode's own setting, on the block.
      set.deleteAfter = { advanced: false, label: "Delete after (s)", description: "How long it shows thinking… before it's taken away. 0: as soon as it shows." };
    }
    if (!DEFERS.includes(mode) && values.format === "layout") {
      // A Components V2 message has no text or embeds of its own: they are in the layout.
      add.layout = { type: "discord.layout", pin: "only", required: true, after: "", description: "The message from Build Layout." };
      hide.push("text", "embeds", "split", "tts", "noEmbeds");
    }
    return { add, hide, set };
  },
  async run({ fields, ctx }) {
    const layout = fields.format === "layout" && !DEFERS.includes(fields.mode) ? fields.layout || { components: [] } : null;
    const voiceMessage = Boolean(fields.voiceMessage) && !layout && !DEFERS.includes(fields.mode);
    const flagList = [fields.private && "Ephemeral", fields.silent && "SuppressNotifications", !layout && !voiceMessage && fields.noEmbeds && "SuppressEmbeds", layout && "IsComponentsV2", voiceMessage && "IsVoiceMessage"].filter(
      Boolean,
    );
    const flags = flagList.length ? flagList : undefined;
    // A drawn picture ({ attachment: <bytes>, name }) goes as it is, keeping its name.
    const files = (fields.files || []).flat(3).filter((f) => f != null && f !== "").map(normalizeFile).filter(Boolean);
    if (voiceMessage) {
      if (!files.length) throw new Error("Voice message needs an .ogg audio file connected to Files");
      const first = files[0];
      const attachment = typeof first === "object" && first !== null && "attachment" in first ? first.attachment : first;
      const name = typeof first === "object" && first !== null && first.name ? first.name : "voice-message.ogg";
      const waveform = String(fields.waveform || "").trim() || Buffer.alloc(32, 128).toString("base64");
      const durationSecs = Math.max(0.1, Number(fields.durationSecs) || 5);
      files[0] = { attachment, name, duration_secs: durationSecs, waveform };
    }
    const textContent = typeof fields.text === "string" && fields.text.trim() ? fields.text : undefined;
    const payload = { content: voiceMessage ? undefined : textContent, embeds: !voiceMessage && fields.embeds?.length ? fields.embeds : undefined, flags, files: files.length ? files : undefined };
    if (fields.tts) payload.tts = true;
    const stickers = String(fields.stickers || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (stickers.length) payload.stickers = stickers.slice(0, 3);
    const parse = { users: ["users"], usersRoles: ["users", "roles"], none: [] }[fields.mentions];
    if (parse || fields.replyPing === false) payload.allowedMentions = { ...(parse ? { parse } : {}), repliedUser: fields.replyPing !== false };
    const parts = (fields.components || []).filter(Boolean);
    if (parts.length) {
      // Buttons share a row (up to 5); a select menu takes a row of its own;
      // a row from Action Row stays as it is, and the next buttons start a new one.
      const { ActionRowBuilder } = require("discord.js");
      const rows = [];
      for (const c of parts) {
        if (c instanceof ActionRowBuilder) {
          rows.push({ row: c });
          continue;
        }
        const isSelect = typeof c.setMinValues === "function";
        const last = rows[rows.length - 1];
        if (!isSelect && last && !last.row && !last.isSelect && last.items.length < 5) last.items.push(c);
        else rows.push({ isSelect, items: [c] });
      }
      payload.components = rows.slice(0, 5).map((r) => r.row || new ActionRowBuilder().addComponents(...r.items));
    }
    if (layout) {
      // Components V2: the layout is the whole message; buttons and menus from
      // the Components input follow it in rows of their own.
      Object.assign(payload, { content: undefined, embeds: undefined, tts: undefined });
      payload.components = [...(layout.components || []), ...(payload.components || [])];
      const all = [...(layout.files || []), ...(payload.files || [])];
      payload.files = all.length ? all : undefined;
    }
    // What the mode sends with, and nothing else: a wire left from another
    // mode (an interaction from when it replied) is not used.
    const mode = fields.mode || "reply";
    if (!DEFERS.includes(mode) && !layout && mode !== "edit" && mode !== "msgEdit" && mode !== "update") {
      const hasContent = Boolean(payload.content || payload.embeds?.length || payload.components?.length || payload.files?.length || payload.stickers?.length);
      if (!hasContent) {
        throw new Error(
          Array.isArray(fields.files)
            ? "Nothing to send: the Files input received no files (check that the block connected to Files ran and produced a file), and Text, Embeds and Components are empty."
            : "Nothing to send: add Text, Embeds, Components or Files.",
        );
      }
    }
    const wanted = targetOf(mode);
    const interaction = wanted.key === "interaction" ? fields.interaction : undefined;
    const given = fields[wanted.key];
    const target = wanted.key === "channel" ? await channelOf(given, ctx) : wanted.key === "user" ? (given?.user ?? given) : given;
    if (!target) throw new Error(wanted.missing);
    // A channel that takes no messages (a category, a forum: messages go in its posts).
    if ((mode === "send" || mode === "dm") && typeof target.send !== "function") {
      const name = target.name ? ` "${target.name}"` : "";
      throw new Error(mode === "dm" ? `User${name}: can't send a DM to this` : `Channel${name}: messages can't be sent to it (a category or forum channel takes none; for a forum, send to one of its posts)`);
    }
    // Answered for us because the run took long (see the Discord runtime's autoDefer):
    // "update" after a button or menu, "reply" ("thinking…") after a command or form.
    const auto = interaction ? interaction.xcAutoDeferred : undefined;
    if (interaction) interaction.xcAnswering = true;
    // Sent as a follow-up (a message of its own), not the interaction's answer.
    let followedUp = false;
    const followUp = () => {
      followedUp = true;
      return target.followUp(payload);
    };
    const reply = async () => {
      // The answer was taken away (Defer, then delete): a new message instead.
      if (auto === "update" || target.xcReplyGone) return followUp();
      if (!target.deferred) return target.reply({ ...payload, withResponse: true });
      // "thinking…" can't turn private: answer privately and take it away.
      if (auto === "reply" && fields.private) {
        const sent = await followUp();
        await target.deleteReply().catch(() => {});
        return sent;
      }
      return target.editReply(payload);
    };
    const send = {
      reply,
      edit: () => (target.xcReplyGone ? followUp() : target.editReply(payload)),
      followup: followUp,
      defer: () => (target.deferred || target.replied ? null : target.deferReply({ flags })),
      // "thinking…", then taken away: answered, with nothing left to see.
      deferDelete: async () => {
        if (!target.deferred && !target.replied) await target.deferReply({ flags });
        target.xcReplyGone = true;
        const gone = () => target.deleteReply().catch((e) => ctx.log?.warn?.(`Couldn't take the thinking… away: ${e.message}`));
        if (fields.deleteAfter > 0) setTimeout(gone, Math.min(fields.deleteAfter * 1000, TOKEN_MS - 5000));
        else await gone();
        return null;
      },
      update: () =>
        auto === "update"
          ? target.editReply({ ...payload, flags: layout ? ["IsComponentsV2"] : undefined })
          : target.update({ ...payload, flags: layout ? ["IsComponentsV2"] : undefined, withResponse: true }),
      dm: () => target.send(payload),
      send: () => target.send(payload),
      msgReply: () => target.reply(payload),
      msgEdit: () => target.edit(payload),
    }[mode];
    const result = await send();
    const message = result?.resource?.message ?? (typeof result?.delete === "function" ? result : null);
    if (fields.deleteAfter > 0 && mode !== "deferDelete" && (message || interaction)) {
      const ms = fields.deleteAfter * 1000;
      // An answer to an interaction goes through the interaction: that works
      // for private replies and where the bot can't see the channel, but only
      // for 15 minutes. Later, or for other messages, the message itself.
      const viaInteraction = interaction && ms < TOKEN_MS - 5000;
      const remove = () => {
        if (!viaInteraction) return message ? message.delete() : Promise.resolve();
        return followedUp && message ? interaction.deleteReply(message) : interaction.deleteReply();
      };
      setTimeout(() => remove().catch((e) => ctx.log?.warn?.(`Couldn't delete the message after ${fields.deleteAfter} s: ${e.message}`)), ms);
    }
    return { message };
  },
};
