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
      log?.warn?.(`Menu Action Clicked: "${wanted}" isn't a valid regular expression (${e.message})`);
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
  id: "discord.on_menu_action",
  kind: "event",
  info: {
    name: "Menu Action Clicked",
    description: "Runs when someone clicks an item in an Overflow Menu whose custom id matches.",
    author: "XC Team",
    version: "1.0.0",
  },
  search: {
    category: "components",
    aliases: ["Overflow menu clicked", "Overflow menu used", "Menu item clicked"],
    tags: ["overflow", "menu", "action", "component", "components v2", "click"],
  },
  look: {
    icon: "pointer",
  },
  requires: {
    intents: ["Guilds"],
  },
  fields: {
    customId: {
      type: "text",
      pin: false,
      template: false,
      required: true,
      default: "",
      suggest: "menu_action",
      label: "Custom id",
      description: "The id given to the overflow menu item in Build Layout: pick one, or type it.",
    },
    match: {
      type: "select",
      pin: false,
      default: "equals",
      choices: MATCH,
      description: "How the id is compared. Starts with lets one block handle items like mod:warn, mod:kick …",
    },
  },
  outputs: {
    interaction: { type: "discord.interaction", description: "The menu action click. Connect it to Send Message or Show Modal." },
    user: { type: "discord.user", description: "Who clicked it." },
    member: { type: "discord.member?", description: "Who clicked it, as a server member. Empty in DMs." },
    channel: { type: "discord.channel", description: "Where it was clicked." },
    message: { type: "discord.message", description: "The message the overflow menu is on." },
    server: { type: "discord.guild?", description: "The server it was clicked in. Empty in DMs." },
    customId: { type: "text", label: "Custom id", description: "The full id of the clicked menu item." },
    rest: { type: "text", label: "Rest of id", description: "With Starts with: what comes after the prefix (mod:warn gives warn). With a pattern: its first group." },
  },
  listen(ctx, emit) {
    const test = matcher(ctx.fields.match, ctx.fields.customId, ctx.log);
    ctx.discord.client.on("interactionCreate", (interaction) => {
      const isMenuAction = typeof interaction.isMenuActionItem === "function" ? interaction.isMenuActionItem() : interaction.componentType === 26;
      if (!isMenuAction) return;
      const rest = test(interaction.customId);
      if (rest === null) return;
      emit({
        interaction,
        user: interaction.user,
        member: interaction.member ?? null,
        customId: interaction.customId,
        rest,
        channel: interaction.channel,
        message: interaction.message,
        server: interaction.guild ?? null,
      });
    });
  },
};
