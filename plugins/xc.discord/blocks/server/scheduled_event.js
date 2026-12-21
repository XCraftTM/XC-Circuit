const ACTIONS = { create: "Create", edit: "Change", start: "Start now", end: "End", delete: "Delete", list: "List" };
const WHERE = { external: "Somewhere else (a place or link)", voice: "A voice channel", stage: "A stage channel" };

module.exports = {
  id: "discord.scheduled_event",
  kind: "action",
  info: {
    name: "Scheduled Event",
    description: "Creates, changes, starts, ends, deletes or lists a server's scheduled events.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "server",
    aliases: ["Event", "Calendar"],
    tags: ["event", "calendar", "meetup", "stage"],
  },
  look: {
    icon: "clock",
  },
  requires: {
    permissions: {
      action: {
        create: ["ManageEvents"],
        edit: ["ManageEvents"],
        start: ["ManageEvents"],
        end: ["ManageEvents"],
        delete: ["ManageEvents"],
      },
    },
  },
  fields: {
    action: { type: "select", pin: false, default: "create", choices: ACTIONS, description: "What to do." },
    server: { type: "discord.guild", pin: "only", required: true, show: { action: ["create", "list"] }, description: "The server." },
    event: { type: "object", pin: "only", required: true, show: { action: ["edit", "start", "end", "delete"] }, description: "The event (from List or Server Event)." },
    name: { type: "text", default: "Game night", show: { action: ["create", "edit"] }, description: "The event's name." },
    description: { type: "textarea", default: "", show: { action: ["create", "edit"] }, description: "What it's about." },
    start: { type: "any", pin: true, default: "", show: { action: ["create", "edit"] }, description: "When it starts: a date, or text such as 2026-12-24 18:00." },
    end: { type: "any", pin: true, default: "", show: { action: ["create", "edit"] }, description: "When it ends (needed for events somewhere else)." },
    where: { type: "select", pin: false, default: "external", choices: WHERE, show: { action: ["create"] }, description: "Where it happens." },
    location: { type: "text", default: "", show: { action: ["create", "edit"] }, description: "The place or link (for somewhere else)." },
    channel: { type: "discord.channel?", pin: "only", show: { action: ["create", "edit"] }, description: "The voice or stage channel." },
    image: { type: "text", default: "", advanced: true, label: "Cover image URL", show: { action: ["create", "edit"] }, description: "A picture for the event." },
  },
  outputs: {
    event: { type: "object", description: "The event." },
    events: { type: "list<object>", description: "For List: every scheduled event." },
    url: { type: "text", description: "A link to the event." },
  },
  async run({ fields: f }) {
    const d = require("discord.js");
    const date = (v, label) => {
      if (v === "" || v == null) return undefined;
      if (typeof v === "boolean") throw new Error(`${label} isn't a valid date: "${v}"`);
      const parsed = v instanceof Date ? v : new Date(typeof v === "bigint" ? Number(v) : v);
      if (Number.isNaN(parsed.getTime())) throw new Error(`${label} isn't a valid date: "${v}"`);
      return parsed;
    };
    if (f.action === "list") {
      if (!f.server?.scheduledEvents?.fetch) throw new Error("Connect a server");
      const all = [...(await f.server.scheduledEvents.fetch()).values()];
      return { events: all, event: all[0] ?? null, url: all[0]?.url ?? "" };
    }
    if (f.action === "delete") {
      if (typeof f.event?.delete !== "function") throw new Error("Connect a scheduled event to delete");
      await f.event.delete();
      return { event: f.event, events: [], url: "" };
    }
    if (f.action === "start" || f.action === "end") {
      if (typeof f.event?.setStatus !== "function") throw new Error("Connect a scheduled event");
      const status = f.action === "start" ? d.GuildScheduledEventStatus.Active : d.GuildScheduledEventStatus.Completed;
      const e = await f.event.setStatus(status);
      return { event: e, events: [], url: e.url ?? "" };
    }
    const data = {};
    const name = String(f.name ?? "").trim();
    if (name) data.name = [...name].slice(0, 100).join("");
    if (String(f.description ?? "").trim()) data.description = [...String(f.description)].slice(0, 1000).join("");
    const startTime = date(f.start, "Start time");
    const endTime = date(f.end, "End time");
    if (startTime) data.scheduledStartTime = startTime;
    if (endTime) data.scheduledEndTime = endTime;
    if (String(f.image ?? "").trim()) data.image = String(f.image).trim();
    if (f.action === "edit") {
      if (typeof f.event?.edit !== "function") throw new Error("Connect a scheduled event to edit");
      const loc = String(f.location ?? "").trim();
      if (loc) data.entityMetadata = { location: [...loc].slice(0, 100).join("") };
      if (f.channel) {
        if (f.channel.type !== undefined && ![2, 13].includes(f.channel.type)) {
          throw new Error("Scheduled events can only use a voice or stage channel");
        }
        data.channel = f.channel;
      }
      const e = await f.event.edit(data);
      return { event: e, events: [], url: e.url ?? "" };
    }
    if (f.action !== "create") throw new Error(`Unknown scheduled event action "${f.action}"`);
    if (!f.server?.scheduledEvents?.create) throw new Error("Connect a server");
    if (!data.name) throw new Error("Give the event a name");
    data.privacyLevel = d.GuildScheduledEventPrivacyLevel.GuildOnly;
    if (f.where === "external") {
      data.entityType = d.GuildScheduledEventEntityType.External;
      const loc = String(f.location ?? "").trim() || "Online";
      data.entityMetadata = { location: [...loc].slice(0, 100).join("") };
      if (!data.scheduledEndTime) throw new Error("Events somewhere else need an end time");
    } else {
      const wantType = f.where === "stage" ? 13 : 2;
      if (!f.channel || typeof f.channel !== "object" || (f.channel.type !== undefined && f.channel.type !== wantType)) {
        throw new Error(f.where === "stage" ? "Connect a stage channel for a stage event" : "Connect a voice channel for a voice event");
      }
      data.entityType = f.where === "stage" ? d.GuildScheduledEventEntityType.StageInstance : d.GuildScheduledEventEntityType.Voice;
      data.channel = f.channel;
    }
    if (!data.scheduledStartTime) throw new Error("Give the event a start time");
    const e = await f.server.scheduledEvents.create(data);
    return { event: e, events: [], url: e.url ?? "" };
  },
};
