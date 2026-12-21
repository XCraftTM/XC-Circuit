const WHEN = {
  start: "Stage started",
  update: "Stage topic changed",
  end: "Stage ended",
  counts: "Listener or speaker count changed",
};

module.exports = {
  id: "fluxer.on_stage_event",
  kind: "event",
  info: {
    name: "Stage Event",
    description: "Runs when a stage starts, changes its topic, ends, or updates its listener and speaker counts.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "channels",
    aliases: ["On stage", "Stage started", "Stage ended", "Stage counts"],
    tags: ["stage", "voice", "event"],
  },
  look: {
    icon: "mic",
  },
  fields: {
    when: { type: "select", pin: false, default: "start", choices: WHEN, label: "When", description: "Which stage event." },
  },
  outputs: {
    channel: { type: "fluxer.channel?", description: "The stage channel, when cached." },
    server: { type: "fluxer.server?", description: "The server." },
    topic: { type: "text", description: "The stage's topic." },
    beforeTopic: { type: "text", label: "Previous topic", description: "For changes: the topic before." },
    listeners: { type: "number", description: "Audience count." },
    speakers: { type: "number", description: "Speaker count." },
    requests: { type: "number", description: "Raised-hand count." },
    stage: { type: "object?", description: "The stage instance, when available." },
  },
  listen(ctx, emit) {
    const client = ctx.fluxer.client;
    const resolveChannel = (stage) => stage?.channel ?? client.channels?.get?.(stage?.channelId) ?? null;
    const resolveGuild = (stage) => stage?.guild ?? client.guilds?.get?.(stage?.guildId) ?? null;
    const emitStage = (stage, before = null) => {
      const channel = resolveChannel(stage);
      const c = channel?.counts;
      emit({
        channel,
        server: resolveGuild(stage),
        topic: stage?.topic ?? "",
        beforeTopic: before?.topic ?? "",
        listeners: Number(c?.listenerCount ?? 0),
        speakers: Number(c?.speakerCount ?? 0),
        requests: Number(c?.requestCount ?? 0),
        stage: stage ?? null,
      });
    };

    if (ctx.fields.when === "update") {
      client.on("stageInstanceUpdate", (before, stage) => emitStage(stage, before));
    } else if (ctx.fields.when === "end") {
      client.on("stageInstanceDelete", (stage) => emitStage(stage));
    } else if (ctx.fields.when === "counts") {
      client.on("stageCountsUpdate", (payload) => {
        const channel = client.channels?.get?.(payload?.channelId) ?? null;
        const server = client.guilds?.get?.(payload?.guildId) ?? null;
        const stage = channel?.stageInstance ?? null;
        emit({
          channel,
          server,
          topic: stage?.topic ?? "",
          beforeTopic: "",
          listeners: Number(payload?.listenerCount ?? 0),
          speakers: Number(payload?.speakerCount ?? 0),
          requests: Number(payload?.requestCount ?? 0),
          stage,
        });
      });
    } else {
      client.on("stageInstanceCreate", (stage) => emitStage(stage));
    }
  },
};
