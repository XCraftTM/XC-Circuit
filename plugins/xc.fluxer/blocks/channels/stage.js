const ACTIONS = {
  start: "Start a stage",
  edit: "Change stage topic",
  end: "End the stage",
  info: "Read live stage info",
  inviteSpeaker: "Invite member to speak",
  moveToAudience: "Move speaker to audience",
  becomeSpeaker: "Make the bot a speaker",
  raiseHand: "Raise the bot's hand",
  lowerHand: "Lower the bot's hand",
};

function isNotLiveError(e) {
  const status = Number(e?.statusCode ?? e?.status ?? 0);
  const msg = `${e?.code ?? ""} ${e?.message ?? ""}`;
  return status === 404 || /unknown.?stage|not.?found/i.test(msg);
}

function countsOf(channel) {
  const c = channel?.counts;
  return {
    listeners: Number(c?.listenerCount ?? 0),
    speakers: Number(c?.speakerCount ?? 0),
    requests: Number(c?.requestCount ?? 0),
  };
}

async function resolveStage(channel) {
  if (channel.stageInstance) return channel.stageInstance;
  if (typeof channel.fetchStageInstance === "function") {
    try {
      return await channel.fetchStageInstance();
    } catch (e) {
      if (isNotLiveError(e)) return null;
      throw e;
    }
  }
  return null;
}

module.exports = {
  id: "fluxer.stage",
  kind: "action",
  info: {
    name: "Stage Channel",
    description: "Starts, edits or ends a live stage, reads its topic and counts, or moves speakers and audience members.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "channels",
    aliases: ["Start stage", "End stage", "Stage topic", "Invite speaker", "Raise hand", "Stage instance"],
    tags: ["stage", "voice", "speaker", "audience"],
  },
  look: {
    icon: "mic",
  },
  requires: {
    permissions: {
      action: {
        start: ["ManageChannels", "MuteMembers", "MoveMembers"],
        edit: ["ManageChannels", "MuteMembers", "MoveMembers"],
        end: ["ManageChannels", "MuteMembers", "MoveMembers"],
        inviteSpeaker: ["MuteMembers"],
        moveToAudience: ["MuteMembers"],
        becomeSpeaker: ["MuteMembers"],
        raiseHand: ["RequestToSpeak"],
        lowerHand: ["RequestToSpeak"],
      },
    },
  },
  fields: {
    action: { type: "select", pin: false, default: "start", choices: ACTIONS, description: "What to do." },
    channel: { type: "fluxer.channel", pin: "only", required: true, description: "The stage channel." },
    topic: {
      type: "text",
      default: "",
      show: { action: ["start", "edit"] },
      description: "The stage topic (1 to 120 characters).",
    },
    notify: {
      type: "boolean",
      default: false,
      advanced: true,
      label: "Notify members",
      show: { action: ["start"] },
      description: "Mention everyone who can view the channel when starting (needs Mention Everyone).",
    },
    disconnectAll: {
      type: "boolean",
      default: false,
      advanced: true,
      label: "Disconnect everyone",
      show: { action: ["end"] },
      description: "Disconnect all listeners and speakers when the stage ends.",
    },
    who: {
      type: "any",
      pin: true,
      show: { action: ["inviteSpeaker", "moveToAudience"] },
      description: "The member (or user id). For Move to audience: leave empty for the bot itself.",
    },
    reason: {
      type: "text",
      default: "",
      advanced: true,
      show: { action: ["start", "edit", "end"] },
      description: "Why, for the audit log.",
    },
  },
  outputs: {
    live: { type: "boolean", description: "Whether the stage is live." },
    topic: { type: "text", description: "The stage's topic." },
    listeners: { type: "number", description: "Cached audience count." },
    speakers: { type: "number", description: "Cached speaker count." },
    requests: { type: "number", description: "Cached raised-hand count." },
    stage: { type: "object?", description: "The live stage instance, when one exists." },
  },
  async run({ fields: f, ctx }) {
    const channel = await ctx.fluxer.channel(f.channel);
    const reason = String(f.reason ?? "").trim() || undefined;
    const topic = String(f.topic ?? "").trim().slice(0, 120);
    const counts = countsOf(channel);

    if (f.action === "start") {
      if (!topic) throw new Error("Give the stage a topic");
      if (typeof channel.createStageInstance !== "function") throw new Error("Connect a stage channel");
      const stage = await channel.createStageInstance({ topic, sendStartNotification: Boolean(f.notify), reason });
      return { live: true, topic: stage?.topic ?? topic, ...counts, stage };
    }
    if (f.action === "edit") {
      if (!topic) throw new Error("Give the new stage topic");
      const stage = await resolveStage(channel);
      if (!stage) throw new Error("This stage isn't live");
      const updated =
        typeof stage.setTopic === "function"
          ? await stage.setTopic(topic, reason)
          : typeof stage.edit === "function"
            ? await stage.edit({ topic, reason })
            : (() => {
                throw new Error("Can't change this stage's topic");
              })();
      return { live: true, topic: updated?.topic ?? topic, ...counts, stage: updated ?? stage };
    }
    if (f.action === "end") {
      const stage = await resolveStage(channel);
      if (!stage) return { live: false, topic: "", ...counts, stage: null };
      if (typeof stage.delete !== "function") throw new Error("Can't end this stage");
      await stage.delete({ disconnectAll: Boolean(f.disconnectAll), reason });
      return { live: false, topic: "", ...counts, stage: null };
    }
    if (f.action === "info") {
      const stage = await resolveStage(channel);
      return { live: Boolean(stage), topic: stage?.topic ?? "", ...counts, stage };
    }
    if (f.action === "inviteSpeaker") {
      if (typeof channel.inviteToSpeak !== "function") throw new Error("Connect a stage channel");
      const userId = ctx.fluxer.id(f.who, "user");
      if (!userId) throw new Error("Connect the member to invite, or type their id");
      await channel.inviteToSpeak(userId);
    } else if (f.action === "moveToAudience") {
      if (typeof channel.moveToAudience !== "function") throw new Error("Connect a stage channel");
      const hasWho = f.who != null && (typeof f.who === "object" || String(f.who).trim() !== "");
      const userId = hasWho ? ctx.fluxer.id(f.who, "user") : undefined;
      if (hasWho && !userId) throw new Error("Who isn't a valid member or user id");
      await channel.moveToAudience(userId);
    } else if (f.action === "becomeSpeaker") {
      if (typeof channel.setSuppressed !== "function") throw new Error("Connect a stage channel");
      await channel.setSuppressed(false);
    } else if (f.action === "raiseHand" || f.action === "lowerHand") {
      if (typeof channel.setRequestToSpeak !== "function") throw new Error("Connect a stage channel");
      await channel.setRequestToSpeak(f.action === "raiseHand");
    } else {
      throw new Error(`Unknown action ${f.action}`);
    }
    const stage = channel.stageInstance ?? null;
    return { live: Boolean(channel.isLive ?? stage), topic: stage?.topic ?? "", ...counts, stage };
  },
};
