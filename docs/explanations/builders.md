# Visual builders (Embeds, Layouts, Modals & Slash Commands)

Instead of writing Discord JSON by hand, XC™ Circuit gives you dedicated visual builders that open as tabs right next to your workspaces. Every builder has its actions (**Cancel**, **Apply**, **Apply and close**) pinned in the top header, shows a live preview on the right, lists **Values from earlier blocks** underneath, and switches cleanly between **Builder** and **JSON**.

## Embed Builder

Select a **Build Embed** block and press **Edit embed…** (or **Open Embed Builder** in the Inspector).

![Embed Builder with author, fields, live preview and Values from earlier blocks](/screens/embed-builder.png)

- **Colour**: pick from Discord presets, use the full colour picker, or click **`${}`** to compute the colour at run time (for example `${role.hexColor}`).
- **Content**: author (with link and icon), title (with link), markdown description, up to 25 fields (inline or full width), thumbnail, large image, footer, and timestamp (current time or fixed date).
- **Dynamic fields**: type a list expression such as `${rows}` in **More fields from a list** to append fields from a database query, **Map List**, or list of `{ name, value, inline }` objects / `"Name | Value"` strings. The block automatically gets a `${rows}` input pin.
- **Live Discord limits**: the builder checks Discord's character and field limits as you type (ignoring `${…}` expressions, whose final length is only known when the bot runs).
- **Values from earlier blocks**: click any value on the right (such as `#1.user` or `#1.server`) to insert it at the cursor, or click **Hide** to give the preview the full column.

## Layout Builder (Components V2)

Select a **Build Layout** block and press **Edit layout…** to build whole Discord messages with Components V2 — then set **Send Message** (or **Send via Webhook**) to *Format: Layout* and connect the block.

![Layout Builder designing a Discord Components V2 ticket panel](/screens/layout-builder.png)

- **Components supported**: Containers (with accent colour and spoiler toggle), **Collapsibles** (1–10 expandable sections with label, description, expanded toggle and nested components), Markdown Text, Sections (with a **Thumbnail** supporting `Large` / `Medium` / `Small` responsive sizes, a **Button**, or an **Overflow Menu** accessory), Media Galleries, File attachments, Separators, Action Rows with Buttons (every style, emoji, link up to 512 chars and Premium) and **Overflow Menus** (1–8 grouped Menu Action Items in Default, Red danger or Link styles — handled by **Menu Action Clicked**), and Select Menus (string options, users, roles, channels — including Announcement Thread and Media channels — and mentionables with default values).
- **Dynamic lists**: populate String Select menus (**Options from list**), entity select defaults (**Picked from list**), Action Rows (**Buttons from list**, auto-split into rows of 5), Overflow Menu groups (**Items from list**), Media Galleries (**Pictures from list**), and repeat **Text**, **Section** or **Collapsible item** blocks (**Repeat for list** with `${item}`, `${index}` and `${number}`). Any `${…}` name automatically becomes an input pin on **Build Layout**.
- **Live Discord V2 preview**: shows your container accent bar, markdown formatting, select menus and button styles with `${…}` chips.
- **Attachments**: local files inside your project folder referenced by Media Gallery or File components are attached automatically when sending.

## Modal Builder

Select a **Show Modal** block and press **Edit form…** to design interactive popup forms with up to 5 parts.

![Modal Builder with text input, radio group, checkbox group, checkbox and file upload](/screens/modal-builder.png)

Every modern Discord modal input is supported:

| Component | What the user sees | Output on **Modal Submitted** |
| --- | --- | --- |
| **Text input** | One-line or multi-line text box with length limits and placeholder | `text` |
| **Select menu** | Choose from your options, or pick users, roles or channels | `list<text>`, `list<user>`, `list<role>` or `list<channel>` |
| **Radio group** | Pick one option from a list of radio buttons | `text` (chosen value) |
| **Checkbox group** | Tick several options from a checklist | `list<text>` (chosen values) |
| **Single checkbox** | One yes / no toggle with optional default state | `boolean` |
| **Color picker** | Pick a color visually or enter a hex code (with optional default color or `${…}`) | `text` (`#RRGGBB` hex) |
| **File upload** | Upload files with optional allowed `file_types` (e.g. `image/png`) | `list<file>` |
| **Text** | Markdown text explaining the form | — |

When you connect a **Modal Submitted** event with the same **Custom id**, XC Circuit automatically adds one typed output pin per answer id — no manual parsing needed. String Select, Radio Group and Checkbox Group inputs also support **Options from list** (`${options}`), so forms can offer live choices from your bot's data, roles or channels.

## Slash Commands

Open **Bot › Slash Commands…** (or click any command under **Slash commands** in the Workspaces sidebar) to configure every command your bot registers on startup.

![Slash Commands editor showing command settings, Discord preview and sticky Save header](/screens/slash-commands.png)

- Configure **options** (text, numbers, users, channels by kind, roles, attachments with allowed `file_types`, choices, min/max limits, autocomplete), **subcommands and groups**, **translations** in all Discord locales, **permissions** across all 52 Discord permission flags, **contexts** (servers, bot DMs, private channels), **install types**, and **age-restricted**.
- Drag commands into folders in the sidebar, or right-click to disable a command temporarily without deleting it.

## Two-way Discord JSON & Live Session sync

Every builder includes a **JSON** tab holding Discord's exact payload format:

- Paste JSON straight from the Discord Developer Docs, `discord.js` `toJSON()`, or another builder — changes apply immediately once valid (syntax errors point to the exact line and column).
- During a [Live session](./live), edits made in any builder sync in both directions with teammates using 3-way merging, show a presence banner when someone else is editing the same builder, and respect guest edit permissions.
- XC Circuit remembers which builders were open (including floating windows) when you close the app or switch projects, so you pick up right where you left off.

For wiring live lists (roles, channels, database rows, `Map List`, `Filter List`) into any builder or standalone component, see [Dynamic lists and components](./dynamic-lists). For drawing dynamic images (welcome cards, rank cards, profiles), see [Pictures with Build Canvas](./canvas).
