const commandsOf = (project) => (project && project.data && project.data.slashCommands) || [];

module.exports = {
  id: "discord.on_autocomplete",
  kind: "event",
  info: {
    name: "Autocomplete",
    description: "Runs while someone types into a slash command option that has Autocomplete on. Answer with Respond to Autocomplete.",
    author: "XC Team",
    version: "1.1.0",
  },
  search: {
    category: "commands",
    aliases: ["Suggestions"],
    tags: ["suggest", "search", "options"],
  },
  look: {
    icon: "slash",
  },
  requires: {
    intents: ["Guilds"],
  },
  fields: {
    command: { type: "slash-command-ref", pin: false, required: true, default: "", description: "Which command's options this suggests for." },
    option: { type: "text", pin: false, template: false, default: "", description: "Only this option. Empty = any of the command's autocomplete options." },
  },
  outputs: {
    interaction: { type: "discord.interaction", description: "Connect it to Respond to Autocomplete." },
    user: { type: "discord.user", description: "Who is typing." },
    member: { type: "discord.member?", description: "Who is typing, as a server member. Empty in DMs." },
    channel: { type: "discord.channel", description: "Where the command is being used." },
    server: { type: "discord.guild?", description: "The server it is used in. Empty in DMs." },
    option: { type: "text", description: "The option being typed into." },
    typed: { type: "text", description: "What has been typed so far." },
  },
  define({ values, project }) {
    const commands = commandsOf(project);
    const isHeader = (c) => commands.some((o) => o.name.startsWith(`${c.name} `));
    const choices = Object.fromEntries(commands.filter((c) => !isHeader(c)).map((c) => [c.name, `/${c.name}`]));
    if (values.command && !(values.command in choices)) choices[values.command] = `/${values.command} (not in the builder)`;
    return { set: { command: { choices } } };
  },
  listen(ctx, emit) {
    const name = String(ctx.fields.command || "").trim().toLowerCase().replace(/\s+/g, " ");
    const only = String(ctx.fields.option || "").trim().toLowerCase();
    ctx.discord.client.on("interactionCreate", (interaction) => {
      if (!interaction.isAutocomplete()) return;
      const used = [
        interaction.commandName,
        interaction.options?.getSubcommandGroup?.(false),
        interaction.options?.getSubcommand?.(false),
      ].filter(Boolean).join(" ").toLowerCase();
      if (used !== name) return;
      const focused = interaction.options.getFocused(true);
      if (only && String(focused.name || "").toLowerCase() !== only) return;
      emit({ interaction, option: focused.name, typed: String(focused.value ?? ""), user: interaction.user, member: interaction.member ?? null, channel: interaction.channel, server: interaction.guild ?? null });
    });
  },
};
