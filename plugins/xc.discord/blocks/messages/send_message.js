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

/** Modes that allow Ephemeral (Private reply). */
const EPHEMERAL_MODES = ["reply", "followup", "defer", "deferDelete"];
/** Modes that allow IsVoiceMessage and SuppressNotifications. */
const SEND_LIKE_MODES = ["send", "msgReply", "dm", "reply", "followup"];
/** Modes that allow stickers (Discord rejects stickers on interaction replies/edits). */
const STICKER_MODES = ["send", "msgReply", "dm"];
const MAX_TIMEOUT_MS = 0x7fffffff;
const MODAL_ONLY_BUILDERS = new Set(["TextInputBuilder", "FileUploadBuilder", "LabelBuilder", "TextDisplayBuilder", "RadioGroupBuilder", "CheckboxGroupBuilder", "CheckboxBuilder"]);
const MODAL_ONLY_TYPES = new Set([4, 18, 19, 21, 22, 23]);

/** Splits long message text into <= 2000-character chunks on newlines or spaces. */
function splitMessage(text, max = 2000) {
  if (text.length <= max) return [text];
  const chunks = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < Math.floor(max * 0.3)) cut = rest.lastIndexOf(" ", max);
    if (cut <= 0) {
      cut = max;
      // Don't split a UTF-16 surrogate pair in half.
      const code = rest.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut--;
    }
    const piece = rest.slice(0, cut).trimEnd();
    if (piece) chunks.push(piece);
    rest = rest.slice(cut).replace(/^\r?\n/, "");
  }
  if (rest.trim()) chunks.push(rest);
  return chunks.length ? chunks : [text.slice(0, max)];
}

/** 32-bit safe sleep fallback when ctx.discord.helpers is absent in unit tests. */
function sleepChunked(ms) {
  const total = Number(ms);
  if (!Number.isFinite(total) || total <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    let remaining = total;
    const step = () => {
      const chunk = Math.min(remaining, MAX_TIMEOUT_MS);
      remaining -= chunk;
      setTimeout(() => (remaining > 0 ? step() : resolve()), chunk);
    };
    step();
  });
}

/** Packs components into ActionRowBuilders without mutating explicit rows; rejects modal-only builders. */
function packRows(parts, ctx) {
  if (ctx?.discord?.helpers?.buildActionRows) return ctx.discord.helpers.buildActionRows(parts, { maxRows: 5 });
  const { ActionRowBuilder } = require("discord.js");
  const rows = [];
  for (const c of parts) {
    const ctor = c?.constructor?.name;
    const rawType = c?.data?.type ?? c?.type;
    if (MODAL_ONLY_BUILDERS.has(ctor) || MODAL_ONLY_TYPES.has(rawType)) {
      throw new Error(`${ctor || "That component"} can only be used inside a form (Show Modal), not as a message component`);
    }
    if (c instanceof ActionRowBuilder || ctor === "ActionRowBuilder" || rawType === 1) {
      rows.push({ row: c });
      continue;
    }
    const isSelect = typeof c.setMinValues === "function" || [3, 5, 6, 7, 8].includes(rawType);
    const last = rows[rows.length - 1];
    if (!isSelect && last && !last.row && !last.isSelect && last.items.length < 5) last.items.push(c);
    else rows.push({ isSelect, items: [c] });
  }
  return rows.slice(0, 5).map((r) => r.row || new ActionRowBuilder().addComponents(...r.items));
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
    version: "3.9.0",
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
        send: ["ViewChannel", "SendMessages", "EmbedLinks", "AttachFiles"],
        msgReply: ["ViewChannel", "SendMessages", "ReadMessageHistory", "EmbedLinks", "AttachFiles"],
        msgEdit: ["ViewChannel", "SendMessages", "EmbedLinks", "AttachFiles"],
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
    stickers: { type: "any", default: "", advanced: true, description: "Sticker ids to send (comma separated, or a list of stickers/ids, up to 3)." },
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
    const mode = fields.mode || "reply";
    const isDefer = DEFERS.includes(mode);
    const layout = fields.format === "layout" && !isDefer ? fields.layout || { components: [] } : null;
    const voiceMessage = Boolean(fields.voiceMessage) && !layout && SEND_LIKE_MODES.includes(mode);
    const isPrivate = Boolean(fields.private) && EPHEMERAL_MODES.includes(mode);
    const isSilent = Boolean(fields.silent) && SEND_LIKE_MODES.includes(mode);
    const noEmbeds = Boolean(fields.noEmbeds) && !layout && !voiceMessage && !isDefer;
    const flagList = [isPrivate && "Ephemeral", isSilent && "SuppressNotifications", noEmbeds && "SuppressEmbeds", layout && "IsComponentsV2", voiceMessage && "IsVoiceMessage"].filter(Boolean);
    const flags = flagList.length ? flagList : undefined;

    // A drawn picture ({ attachment: <bytes>, name }) goes as it is, keeping its name.
    const rawFiles = Array.isArray(fields.files) ? fields.files : fields.files == null ? [] : [fields.files];
    const files = rawFiles.flat(3).filter((f) => f != null && f !== "").map(normalizeFile).filter(Boolean);
    if (voiceMessage) {
      if (!files.length) throw new Error("Voice message needs an .ogg audio file connected to Files");
      const first = files[0];
      const attachment = typeof first === "object" && first !== null && "attachment" in first ? first.attachment : first;
      const name = typeof first === "object" && first !== null && first.name ? first.name : "voice-message.ogg";
      const waveform = String(fields.waveform || "").trim() || Buffer.alloc(32, 128).toString("base64");
      const durationSecs = Math.max(0.1, Number(fields.durationSecs) || 5);
      files.splice(0, files.length, { attachment, name, duration_secs: durationSecs, waveform });
    }

    const rawText = typeof fields.text === "string" && fields.text.trim() ? fields.text : undefined;
    const textContent = voiceMessage || layout || isDefer ? undefined : rawText;
    if (textContent && textContent.length > 2000 && !fields.split) {
      throw new Error(`The message text is ${textContent.length} characters long, which is over Discord's 2000-character limit. Shorten it, or turn on "Split long text".`);
    }
    const chunks = textContent && textContent.length > 2000 ? splitMessage(textContent, 2000) : textContent ? [textContent] : [];

    const rawEmbeds = Array.isArray(fields.embeds) ? fields.embeds : fields.embeds == null ? [] : [fields.embeds];
    const validEmbeds = rawEmbeds.flat(2).filter((e) => e && typeof e === "object");
    const payload = {
      content: chunks[0],
      embeds: !voiceMessage && !layout && validEmbeds.length ? validEmbeds : undefined,
      flags,
      files: files.length ? files : undefined,
    };
    if (fields.tts && !layout && !voiceMessage && SEND_LIKE_MODES.includes(mode)) payload.tts = true;
    const rawStickers = fields.stickers;
    const stickers = !layout && !voiceMessage && STICKER_MODES.includes(mode)
      ? (Array.isArray(rawStickers)
          ? rawStickers.flat(2).map((s) => (s && typeof s === "object" ? String(s.id ?? "").trim() : String(s ?? "").trim())).filter(Boolean)
          : String(rawStickers || "").split(/[,\r\n]+/).map((s) => s.trim()).filter(Boolean))
      : [];
    if (stickers.length) payload.stickers = stickers.slice(0, 3);
    const parse = { users: ["users"], usersRoles: ["users", "roles"], none: [] }[fields.mentions];
    if (parse || (mode === "msgReply" && fields.replyPing === false)) {
      payload.allowedMentions = { ...(parse ? { parse } : {}), repliedUser: fields.replyPing !== false };
    }
    const rawParts = Array.isArray(fields.components) ? fields.components : fields.components == null ? [] : [fields.components];
    const parts = rawParts.flat(2).filter(Boolean);
    if (parts.length && !voiceMessage) {
      payload.components = packRows(parts, ctx);
    }
    if (layout) {
      // Components V2: the layout is the whole message; buttons and menus from
      // the Components input follow it in rows of their own.
      Object.assign(payload, { content: undefined, embeds: undefined, tts: undefined, stickers: undefined });
      payload.components = [...(layout.components || []), ...(payload.components || [])];
      if (!payload.components.length) {
        throw new Error("The layout is empty — add at least one piece in Build Layout before sending it.");
      }
      const all = [...(layout.files || []), ...(payload.files || [])];
      payload.files = all.length ? all : undefined;
    }
    if (voiceMessage) {
      Object.assign(payload, { content: undefined, embeds: undefined, components: undefined, stickers: undefined, tts: undefined });
    }

    // What the mode sends with, and nothing else: a wire left from another
    // mode (an interaction from when it replied) is not used.
    if (!isDefer && !layout && mode !== "edit" && mode !== "msgEdit" && mode !== "update") {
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

    // Wait for any in-flight automatic defer before checking deferred/replied state.
    if (interaction) {
      if (ctx.discord?.awaitAutoDefer) await ctx.discord.awaitAutoDefer(interaction);
      else if (interaction.xcAutoDeferPromise) await interaction.xcAutoDeferPromise.catch(() => {});
    }

    // Verify the target supports what the chosen mode needs.
    if ((mode === "send" || mode === "dm") && typeof target.send !== "function") {
      const name = target.name ? ` "${target.name}"` : "";
      throw new Error(mode === "dm" ? `User${name}: can't send a DM to this` : `Channel${name}: messages can't be sent to it (a category or forum channel takes none; for a forum, send to one of its posts)`);
    }
    if (mode === "msgReply" && typeof target.reply !== "function") throw new Error("Connect a message to reply to");
    if (mode === "msgEdit" && typeof target.edit !== "function") throw new Error("Connect a message to edit");
    if (INTERACTION_MODES.includes(mode)) {
      if (typeof target.isRepliable === "function" && !target.isRepliable()) {
        throw new Error("This interaction can't be replied to (use Respond to Autocomplete for autocomplete events)");
      }
      if (mode === "update") {
        if ((typeof target.isMessageComponent === "function" && !target.isMessageComponent()) || (typeof target.update !== "function" && typeof target.editReply !== "function")) {
          throw new Error("Update only works on a button or select menu interaction");
        }
      } else if (mode === "reply" && typeof target.reply !== "function" && typeof target.editReply !== "function" && typeof target.followUp !== "function") {
        throw new Error("Connect an interaction to reply to");
      } else if (mode === "edit" && typeof target.editReply !== "function") {
        throw new Error("Connect an interaction whose reply can be edited");
      } else if (mode === "followup" && typeof target.followUp !== "function") {
        throw new Error("Connect an interaction to send a follow-up to");
      } else if (isDefer && typeof target.deferReply !== "function") {
        throw new Error("Connect an interaction to defer");
      }
    }

    // For split messages on send/reply/followup/dm/msgReply, keep embeds/components/files/stickers on the last chunk.
    const hasSplit = chunks.length > 1;
    const isEditLike = mode === "edit" || mode === "msgEdit" || mode === "update";
    const firstPayload = hasSplit && !isEditLike
      ? { content: chunks[0], flags, tts: payload.tts, allowedMentions: payload.allowedMentions }
      : payload;

    // Answered for us because the run took long (see the Discord runtime's autoDefer):
    // "update" after a button or menu, "reply" ("thinking…") after a command or form.
    const auto = interaction ? interaction.xcAutoDeferred : undefined;
    if (interaction) interaction.xcAnswering = true;

    const sleepFn = ctx.discord?.helpers?.sleep || sleepChunked;
    // Sent as a follow-up (a message of its own), not the interaction's answer.
    let followedUp = false;
    const followUp = (p = firstPayload) => {
      followedUp = true;
      return target.followUp(p);
    };
    const reply = async () => {
      // Already answered, or taken away (Defer, then delete): send a follow-up instead of crashing with 40060.
      if (auto === "update" || target.xcReplyGone || target.replied) return followUp(firstPayload);
      if (!target.deferred) return target.reply({ ...firstPayload, withResponse: true });
      // "thinking…" can't turn private: answer privately and take it away.
      if (auto === "reply" && isPrivate) {
        const sent = await followUp(firstPayload);
        await target.deleteReply().catch(() => {});
        return sent;
      }
      return target.editReply(firstPayload);
    };
    const updateFlags = [layout && "IsComponentsV2", noEmbeds && "SuppressEmbeds"].filter(Boolean);
    const updatePayload = { ...firstPayload, flags: updateFlags.length ? updateFlags : undefined };
    const send = {
      reply,
      edit: () => (target.xcReplyGone ? followUp(firstPayload) : target.editReply(firstPayload)),
      followup: () => followUp(firstPayload),
      defer: () => (target.deferred || target.replied ? null : target.deferReply({ flags })),
      // "thinking…", then taken away: answered, with nothing left to see.
      deferDelete: async () => {
        if (!target.deferred && !target.replied) await target.deferReply({ flags });
        target.xcReplyGone = true;
        const gone = () => target.deleteReply().catch((e) => ctx.log?.warn?.(`Couldn't take the thinking… away: ${e.message}`));
        const delaySecs = Number(fields.deleteAfter);
        if (Number.isFinite(delaySecs) && delaySecs > 0) {
          sleepFn(Math.min(delaySecs * 1000, TOKEN_MS - 5000)).then(gone);
        } else {
          await gone();
        }
        return null;
      },
      update: () =>
        auto === "update" || target.deferred || target.replied
          ? target.editReply(updatePayload)
          : target.update({ ...updatePayload, withResponse: true }),
      dm: () => target.send(firstPayload),
      send: () => target.send(firstPayload),
      msgReply: () => target.reply(firstPayload),
      msgEdit: () => target.edit(firstPayload),
    }[mode];

    const result = await send();
    const message = result?.resource?.message ?? (typeof result?.delete === "function" ? result : null);
    const extraMessages = [];
    if (hasSplit) {
      const contFlags = [isPrivate && "Ephemeral", isSilent && "SuppressNotifications", noEmbeds && "SuppressEmbeds"].filter(Boolean);
      for (let i = 1; i < chunks.length; i++) {
        const isLast = i === chunks.length - 1;
        const chunkPayload = isLast && !isEditLike
          ? { ...payload, content: chunks[i], flags: contFlags.length ? contFlags : undefined }
          : { content: chunks[i], flags: contFlags.length ? contFlags : undefined, allowedMentions: payload.allowedMentions };
        let extra;
        if (INTERACTION_MODES.includes(mode)) {
          if (typeof target.followUp === "function") extra = await target.followUp(chunkPayload);
        } else if (mode === "send" || mode === "dm") {
          extra = await target.send(chunkPayload);
        } else if (typeof target.channel?.send === "function") {
          extra = await target.channel.send(chunkPayload);
        } else if (mode === "msgReply" && typeof target.reply === "function") {
          extra = await target.reply(chunkPayload);
        }
        if (extra) extraMessages.push(extra);
      }
    }

    const deleteSecs = Number(fields.deleteAfter);
    if (Number.isFinite(deleteSecs) && deleteSecs > 0 && mode !== "deferDelete" && (message || interaction)) {
      let ms = deleteSecs * 1000;
      const ephemeralSent = isPrivate && (mode === "reply" || mode === "followup");
      if (ephemeralSent && ms >= TOKEN_MS - 5000) {
        ms = TOKEN_MS - 5000;
        ctx.log?.warn?.("Private replies can only be auto-deleted within 15 minutes (clamped to 895 s).");
      }
      // An answer to an interaction goes through the interaction: that works
      // for private replies and where the bot can't see the channel, but only
      // for 15 minutes. Later, or for other messages, the message itself.
      const viaInteraction = Boolean(interaction) && (ephemeralSent || ms < TOKEN_MS - 5000);
      const remove = async () => {
        if (!viaInteraction) {
          if (message) await message.delete();
          for (const em of extraMessages) if (typeof em.delete === "function") await em.delete().catch(() => {});
          return;
        }
        if (followedUp && message) await interaction.deleteReply(message);
        else await interaction.deleteReply();
        for (const em of extraMessages) {
          if (typeof interaction.deleteReply === "function") await interaction.deleteReply(em).catch(() => {});
        }
      };
      sleepFn(ms).then(() => remove().catch((e) => ctx.log?.warn?.(`Couldn't delete the message after ${deleteSecs} s: ${e.message}`)));
    }
    return { message };
  },
};
