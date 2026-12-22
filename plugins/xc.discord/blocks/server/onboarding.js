const ACTIONS = { get: "Get it", set: "Change it" };
const MODES = { keep: "Keep as it is", default: "Default channels only count", advanced: "Questions count too" };

module.exports = {
  id: "discord.onboarding",
  kind: "action",
  info: {
    name: "Onboarding",
    description: "Reads or changes a Community server's onboarding: whether it is on, the default channels, and the questions new members answer (each answer can give roles and channels). The bot needs Manage Server and Manage Roles.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "server",
    aliases: ["Server onboarding", "Onboarding questions", "Customization questions"],
    tags: ["onboarding", "community", "welcome", "questions", "roles"],
  },
  look: {
    icon: "user-plus",
  },
  requires: {
    permissions: {
      action: {
        set: ["ManageGuild", "ManageRoles"],
      },
    },
  },
  fields: {
    action: { type: "select", pin: false, default: "get", choices: ACTIONS, description: "What to do." },
    server: { type: "discord.guild", pin: "only", required: true, description: "The server (it must be a Community server)." },
    enabled: { type: "boolean", pin: false, default: true, show: { action: ["set"] }, description: "Whether new members go through onboarding." },
    mode: { type: "select", pin: false, default: "keep", choices: MODES, show: { action: ["set"] }, description: "Which choices count toward Discord's minimum of 7 channels." },
    defaultChannels: { type: "list<discord.channel>", pin: "only", multi: true, show: { action: ["set"] }, label: "Default channels", description: "Channels every member gets. None connected = keep." },
    prompts: {
      type: "any",
      template: false,
      default: "",
      show: { action: ["set"] },
      description: "The questions as a list of objects (from Map List / Make List) or JSON, replacing all of them. Empty = keep.",
    },
  },
  outputs: {
    enabled: { type: "boolean", description: "Whether onboarding is on." },
    mode: { type: "text", description: "default or advanced." },
    defaultChannels: { type: "list<discord.channel>", label: "Default channels", description: "The default channels." },
    prompts: { type: "list<object>", description: "Each question: title, required, singleSelect and its options (title, roles, channels)." },
  },
  async run({ fields: f }) {
    const s = f.server;
    if (!s?.fetchOnboarding) throw new Error("Connect a server");
    let onboarding;
    if (f.action === "set") {
      if (typeof s.editOnboarding !== "function") throw new Error("Connect a server");
      const edit = { enabled: Boolean(f.enabled) };
      if (f.mode !== "keep") edit.mode = f.mode === "advanced" ? 1 : 0;
      const channels = [f.defaultChannels].flat().filter(Boolean);
      const hasPrompts = Array.isArray(f.prompts) ? f.prompts.length > 0 : Boolean(String(f.prompts ?? "").trim());
      let current = null;
      if (!channels.length || !hasPrompts) {
        current = await s.fetchOnboarding();
      }
      if (channels.length) {
        edit.defaultChannels = channels;
      } else if (current?.defaultChannels?.size) {
        edit.defaultChannels = [...current.defaultChannels.values()];
      }
      if (hasPrompts) {
        let parsed;
        if (Array.isArray(f.prompts) || (f.prompts && typeof f.prompts === "object")) {
          parsed = f.prompts;
        } else {
          try {
            parsed = JSON.parse(f.prompts);
          } catch (e) {
            throw new Error(`The questions aren't valid JSON: ${e.message}`);
          }
        }
        const arr = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === "object" ? [parsed] : null);
        if (!arr || !arr.every((p) => p && typeof p === "object" && !Array.isArray(p))) {
          throw new Error("The questions must be a JSON list of question objects");
        }
        edit.prompts = arr.map((p) => ({ required: false, singleSelect: false, inOnboarding: true, ...p }));
      } else if (current?.prompts?.size) {
        edit.prompts = [...current.prompts.values()].map((p) => ({
          id: p.id,
          title: p.title,
          type: p.type,
          singleSelect: Boolean(p.singleSelect),
          required: Boolean(p.required),
          inOnboarding: p.inOnboarding !== false,
          options: [...(p.options?.values?.() ?? [])].map((o) => ({
            id: o.id,
            title: o.title,
            description: o.description ?? undefined,
            emoji: o.emoji ?? undefined,
            channels: [...(o.channels?.keys?.() ?? [])],
            roles: [...(o.roles?.keys?.() ?? [])],
          })),
        }));
      }
      onboarding = await s.editOnboarding(edit);
    } else {
      onboarding = await s.fetchOnboarding();
    }
    return {
      enabled: Boolean(onboarding.enabled),
      mode: onboarding.mode === 1 ? "advanced" : "default",
      defaultChannels: [...(onboarding.defaultChannels?.values?.() ?? [])],
      prompts: [...(onboarding.prompts?.values?.() ?? [])].map((p) => ({
        title: p.title,
        required: p.required,
        singleSelect: p.singleSelect,
        options: [...(p.options?.values?.() ?? [])].map((o) => ({ title: o.title, roles: [...(o.roles?.keys?.() ?? [])], channels: [...(o.channels?.keys?.() ?? [])] })),
      })),
    };
  },
};
