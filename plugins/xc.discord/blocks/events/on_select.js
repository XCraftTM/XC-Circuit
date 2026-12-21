const MATCH = { equals: "Equals", starts: "Starts with", pattern: "Matches pattern" };

/** Tests a custom id. Gives the rest of it (after a prefix, or a pattern's first group), or null. */
function matcher(match, wanted, log) {
  wanted = String(wanted || "");
  if (match === "starts") return (id) => (id.startsWith(wanted) ? id.slice(wanted.length) : null);
  if (match === "pattern") {
    let re;
    try {
      re = new RegExp(wanted);
    } catch (e) {
      log?.warn?.(`Select Menu Used: "${wanted}" isn't a valid regular expression (${e.message})`);
      return () => null;
    }
    return (id) => {
      const m = re.exec(id);
      return m ? (m[1] ?? m[0]) : null;
    };
  }
  return (id) => (id === wanted ? "" : null);
}

module.exports = {
  id: "discord.on_select",
  kind: "event",
  info: {
    name: "Select Menu Used",
    description: "Runs when someone picks from a select menu whose custom id matches.",
    author: "XC Team",
    version: "1.2.0",
  },
  search: {
    category: "components",
    aliases: ["Dropdown chosen"],
    tags: ["dropdown", "menu", "choose", "component"],
  },
  look: {
    icon: "pointer",
  },
  requires: {
    intents: ["Guilds"],
  },
  fields: {
    customId: { type: "text", pin: false, template: false, required: true, default: "", suggest: "select", label: "Custom id", description: "The id given to the menu when it was built: pick one your layouts and Select Menu blocks use, or type it." },
    match: { type: "select", pin: false, default: "equals", choices: MATCH, description: "How the id is compared." },
  },
  outputs: {
    interaction: { type: "discord.interaction", description: "The menu use. Connect it to Send Message (Update message changes the menu's message)." },
    user: { type: "discord.user", description: "Who picked." },
    member: { type: "discord.member?", description: "Who picked, as a server member. Empty in DMs." },
    channel: { type: "discord.channel", description: "Where it was used." },
    message: { type: "discord.message", description: "The message the menu is on." },
    server: { type: "discord.guild?", description: "The server it was used in. Empty in DMs." },
    value: { type: "text", description: "The first picked value." },
    values: { type: "list<text>", description: "Every picked value (ids for user, role and channel menus)." },
    picked: { type: "list<any>", description: "The picked users, roles or channels themselves (for those menus)." },
    customId: { type: "text", label: "Custom id", description: "The menu's full id." },
    rest: { type: "text", label: "Rest of id", description: "With Starts with: what comes after the prefix (vote:42 gives 42). With a pattern: its first group." },
  },
  listen(ctx, emit) {
    const test = matcher(ctx.fields.match, ctx.fields.customId, ctx.log);
    ctx.discord.client.on("interactionCreate", (interaction) => {
      if (!interaction.isAnySelectMenu()) return;
      const rest = test(interaction.customId);
      if (rest === null) return;
      const collections = [interaction.users, interaction.roles, interaction.channels].filter((c) => c && c.size);
      const picked = collections.length ? collections.flatMap((c) => [...c.values()]) : [];
      emit({
        interaction,
        user: interaction.user,
        member: interaction.member ?? null,
        value: interaction.values[0] ?? "",
        values: interaction.values,
        picked,
        customId: interaction.customId,
        rest,
        channel: interaction.channel,
        message: interaction.message,
        server: interaction.guild ?? null,
      });
    });
  },
};
