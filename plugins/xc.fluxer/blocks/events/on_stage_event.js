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
    const getChannel = (id) => (id != null ? (client.channels?.get?.(String(id)) ?? client.channels?.cache?.get?.(String(id)) ?? null) : null);
    const getGuild = (id) => (id != null ? (client.guilds?.get?.(String(id)) ?? null) : null);
    const resolveChannel = (stage) => stage?.channel ?? getChannel(stage?.channelId ?? stage?.channel_id);
    const resolveGuild = (stage) => stage?.guild ?? getGuild(stage?.guildId ?? stage?.guild_id);
    const emitStage = (stage, before = null) => {
      if (!stage) return;
      const channel = resolveChannel(stage);
      const c = channel?.counts;
      emit({
        channel,
        server: resolveGuild(stage),
        topic: String(stage?.topic ?? ""),
        beforeTopic: String(before?.topic ?? ""),
        listeners: Number(c?.listenerCount ?? c?.listener_count ?? 0) || 0,
        speakers: Number(c?.speakerCount ?? c?.speaker_count ?? 0) || 0,
        requests: Number(c?.requestCount ?? c?.request_count ?? 0) || 0,
        stage,
      });
    };

    if (ctx.fields.when === "update") {
      client.on("stageInstanceUpdate", (before, stage) => emitStage(stage, before));
    } else if (ctx.fields.when === "end") {
      client.on("stageInstanceDelete", (stage) => emitStage(stage));
    } else if (ctx.fields.when === "counts") {
      client.on("stageCountsUpdate", (payload) => {
        if (!payload) return;
        const channel = getChannel(payload?.channelId ?? payload?.channel_id);
        const server = getGuild(payload?.guildId ?? payload?.guild_id);
        const stage = channel?.stageInstance ?? null;
        emit({
          channel,
          server,
          topic: String(stage?.topic ?? ""),
          beforeTopic: "",
          listeners: Number(payload?.listenerCount ?? payload?.listener_count ?? 0) || 0,
          speakers: Number(payload?.speakerCount ?? payload?.speaker_count ?? 0) || 0,
          requests: Number(payload?.requestCount ?? payload?.request_count ?? 0) || 0,
          stage,
        });
      });
    } else {
      client.on("stageInstanceCreate", (stage) => emitStage(stage));
    }
  },
};
