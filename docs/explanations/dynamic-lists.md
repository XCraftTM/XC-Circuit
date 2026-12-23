# Dynamic lists and components

::: info In short
Instead of typing every menu choice, button, embed field or poll answer by hand, wire any live list — server roles, channels, database rows, `Make List`, or stored data — straight into your builders and blocks. XC™ Circuit shapes each item, enforces Discord's limits, and handles custom IDs automatically.
:::

## How a dynamic flow works

Most dynamic menus, buttons and cards follow the same three steps:

1. **Get a list**: from Discord (**List Roles**, **List Channels**, **List Members**, **Server Info**), a database (**Select Rows**, **Run Query**), **Stored Data**, or **Make List**.
2. **Shape the list** *(optional)*: keep only what you want with **Filter List**, sort or pick a page with **List Tools**, or turn each item into a custom text, option, field or button with **Map List**.
3. **Wire it into a builder or block**:
   - In a visual builder (**Embed**, **Layout**, **Modal**), type a list name such as `${roles}` into a dynamic field — an input pin appears on the block automatically.
   - On standalone blocks (**Select Menu**, **Buttons from List**, **Create Poll**, **Add Role**, …), connect the list directly to the block's input pin.

## Shaping lists: Filter, Sort, Page and Map

Three core list blocks cover almost every transformation without writing JavaScript loops.

### Filter List

Keeps only items that pass a condition and puts the rest on **Removed**.

- **Property (optional)**: check a field on each item, including dot paths such as `managed`, `bot`, `user.username` or `stats.xp`. Leave empty to check the item itself.
- **Keep when**: equals, does not equal, contains, does not contain, starts/ends with, greater/less than, is set, is empty, or matches regex.
- **Outputs**: **List** (kept items, keeping the input's element type), **Removed**, and **Count**.

Example: wire **List Roles › Roles** into **Filter List** with *Property:* `managed`, *Keep when:* `Equals`, *Value:* `false` to strip out bot/integration roles.

### List Tools

In addition to *Length*, *First item*, *Last item*, *Contains*, *Join into text*, *Remove duplicates*, *Random item* and *Shuffle*, **List Tools** has tools built specifically for dynamic menus and leaderboards:

| Tool | What to put in **With** | Result |
| --- | --- | --- |
| **First N items** | `5` | The first 5 items (great for top-5 leaderboards or previews). |
| **Page of items** | `1, 25` (or `${page}, 10`) | One page of items — page number (from `1`) and page size (defaults to `25`, Discord's select-menu limit). |
| **Sort** / **Sort descending** | — | Sorts numbers numerically and texts alphabetically. |
| **Sort by property** | `name` or `-xp` | Sorts objects by a property or dot path (`-` in front sorts highest first). |
| **Flatten nested lists** | — | Turns a list of lists into one flat list. |

### Map List

Turns every item of a list into a new shape. Inside its fields, three special names are available for each item:

- `${item}` — the current item (or a property like `${item.name}`, `${item.id}`).
- `${index}` — the item's position starting from `0` (`0, 1, 2…`).
- `${number}` — the item's position starting from `1` (`1, 2, 3…`).

| Mode (**Turn each item into**) | Useful for |
| --- | --- |
| **Formatted text** | Building bulleted lines (`${number}. **${item.name}** — ${item.xp} XP`) to join into a message. |
| **A property of each item** | Pulling one value out of every object (e.g. `id`, `name`, or `user.username`), with an option to skip empty values. |
| **Select menu / modal option** | Creating `{ label, value, description, emoji, default }` options with full control over descriptions, emojis and pre-selected items (**Picked if**, e.g. `${index === 0}`). |
| **Embed field** | Turning database rows or roles into `{ name, value, inline }` embed fields. |
| **Button data** | Building `{ label, custom_id, style, emoji }` or link buttons (`url`) per item. |
| **Custom object** | One `key: ${expression}` per line for any block that expects structured objects (such as **Welcome Screen**, **Onboarding**, or **Send Web Request**). |

::: tip You don't always need Map List
Discord's builders and blocks already understand plain strings, `"value | Label"` strings, objects and live Discord entities directly (see [What you can wire directly](#what-you-can-wire-directly)). Reach for **Map List** when you want custom formatting, descriptions, emojis, or calculated values.
:::

## Dynamic fields in the Visual Builders

Every dynamic field in the [Visual builders](./builders) takes a `${…}` expression such as `${roles}` or `${#4.result}`. Any name not already supplied by an earlier block automatically becomes an input pin on the block.

If you also add static items in the builder, **static items come first** and dynamic items are appended after them (clamped to Discord's limits).

### Embed Builder (`Build Embed`)

Works in both **Discord** and **Fluxer** projects:

- **More fields from a list** (`fields_from`): appends embed fields from a list (up to 25 fields total). Accepts `{ name, value, inline }` objects (for example from **Map List › Embed field**), `"Name | Value"` strings, or plain texts.

### Layout Builder (`Build Layout`, Components V2)

| Component | Builder field | JSON key | What it does |
| --- | --- | --- | --- |
| **Text**, **Section** or **Collapsible item** | **Repeat for list** | `repeat_from` | Clones the component (or collapsible item, up to 10) once per item in the list. Inside its text, picture or accessory, use `${item}`, `${index}` (from `0`) and `${number}` (from `1`) — these loop names do not create extra pins on the block. |
| **String Select** | **Options from list** | `options_from` | Appends up to 25 menu options. |
| **User / Role / Mentionable / Channel Select** | **Picked from list** | `default_values_from` | Pre-selects up to 25 users, roles or channels (accepts live objects, mentions or IDs). |
| **Action Row** | **Buttons from list** | `buttons_from` | Generates up to 25 buttons using **Custom id prefix** (`button_id_prefix`) and default **Style** (`button_style`). More than 5 buttons are split across multiple Action Rows automatically. |
| **Overflow Menu group** | **Items from list** | `items_from` | Generates Menu Action Items (up to 8 total across all groups) using **Custom id prefix** (`item_id_prefix`) and default **Item style** (`item_style`). Clicks arrive at **Menu Action Clicked**. |
| **Media Gallery** | **Pictures from list** | `items_from` | Appends up to 10 pictures from URLs, project file paths, Discord Attachments, or `{ url, description, spoiler }` objects. |

### Modal Builder (`Show Modal`)

Inside a form, **Options from list** (`options_from`) works on:

- **Select menu (String Select)** — up to 25 options.
- **Radio group** — 2 to 10 options.
- **Checkbox group** — 1 to 10 options.

When the form is submitted, **Modal Submitted** still gives you one typed output pin per question (`role`, `plan`, `topics`, …), just like with static options.

## Standalone blocks that accept lists

You can also wire lists directly into standalone blocks without opening a builder:

| Block | Platform | Dynamic input | Notes |
| --- | --- | --- | --- |
| **Buttons from List** | Discord | **Items** (`list<any>`) | Builds up to 25 buttons with **Style**, **Custom id prefix**, optional **Emoji**, **Disabled**, and **Label / Value property**. Wire its **Buttons** output straight to **Send Message › Components** (which packs them into rows of 5 automatically) or into an **Action Row**. |
| **Select Menu** | Discord | **Items** *(String Select)* · **Picked at first** *(User / Role / Channel / Mentionable)* | When **Items** is connected and the default `red \| Red` / `blue \| Blue` text is untouched, the default placeholder is skipped automatically. Advanced **Label / Value / Description / Emoji property** fields let you map any object list without **Map List**. |
| **Create Poll** | Discord | **Items** (`list<any>`) | Up to 10 poll answers (`"🍕 Pizza"`, plain text, or `{ text, emoji }`). Skips the untouched `Yes` / `No` default when wired. |
| **Add Role** / **Remove Role** | Discord | **Role / roles** | Accepts a single role, a list of roles/IDs, or comma/newline-separated IDs and applies all of them in one request. |
| **Give or Take Role** | Fluxer | **Role** | Accepts one role, a list of roles/IDs, or comma/newline-separated IDs (for give, take, or toggle). |
| **Add Reaction** | Discord | **Emoji** | Accepts one emoji, a list of emojis (up to 20), or comma/newline-separated emojis. |
| **Change Message** *(React / Unreact)* | Fluxer | **Emoji** | Accepts one emoji, a list of emojis (up to 20), or comma/newline-separated emojis. |
| **Forum Tags** & **Create Forum Post** | Discord | **Tags** | Accepts tag names, IDs, comma/newline text, or a list of tag objects. |
| **Welcome Screen** | Discord | **Channels** | Accepts up to 5 `{ channel, description, emoji }` objects or `"channelId \| description \| emoji"` lines. |
| **Onboarding** | Discord | **Prompts** | Accepts a list of prompt objects directly (instead of JSON text). |
| **Build Embed** | Discord & Fluxer | **More fields from a list** | Up to 25 fields total. |

## What you can wire directly

Whenever a builder field or block expects options, buttons, embed fields, or pre-selected entities, you can wire any of these directly:

| Input kind | Example | How XC™ Circuit reads it |
| --- | --- | --- |
| **Plain text** | `["Starter", "Pro", "Enterprise"]` | Uses the text as both label and value (for buttons, adds the **Custom id prefix**). |
| **Pipe-separated text** | Options: `"pro \| Pro Plan \| Best value \| ⭐"`<br>Buttons: `"buy \| Buy now \| success \| 🛒"`<br>Embed fields: `"Status \| Online"` | Splits on `\|` into value, label, extra details (description / style), and emoji. |
| **Live Discord objects** | Output of **List Roles**, **List Channels**, **List Members**, **Bot Info › Servers** | Automatically uses `name` (or `displayName` / `username`) as the label and `id` as the value / custom id. |
| **Plain objects** | Output of **Map List** or a database query | Reads standard keys (`label`/`name`, `value`/`id`/`custom_id`, `description`, `emoji`, `style`, `url`, `inline`, `default`). |

For entity selects (**Picked from list** / **Picked at first**), you can wire live User, Role, Member or Channel objects, raw snowflake IDs, mentions (`<@&123…>`), or (for Mentionable selects) `"role:<id>"` / `"user:<id>"`.

## Handling clicks on dynamic buttons and menus

When buttons are generated from a list, each button's custom id is `prefix + value` — unless an item already sets an explicit `custom_id`.

For example, if you set **Custom id prefix** to `role:` and wire server roles into **Buttons from List** (or a Layout row's **Buttons from list**):

- A role with id `1234567890` gets custom id `role:1234567890`.
- Add a **Button Pressed** event, set **Match** to **Starts with**, and set **Custom id** to `role:`.
- Use the event's **`Rest of id`** output (`${rest}`) to get `1234567890` directly — wire it straight into **Add Role** or **Find Role**!

If you generate a small known set of action buttons (for example `Open Modal`, `Show Embed`, `Start Poll` with prefix `action:`), you can also use **Button Pressed** with **Match: Equals** and custom id `action:Open Modal`. XC™ Circuit detects dynamic button rows and **Buttons from List** across your project, suggests their prefixes in the **Custom id** dropdown, and won't show false "no button has this custom id" warnings.

For dynamic **Select Menus**, the menu's own **Custom id** stays fixed (for example `role-pick`), so a normal **Select Menu Used** event with **Match: Equals** catches every pick and gives you the chosen value(s) on **Value** and **Values**.

## Example: live server role picker

Here's a complete `/roles` slash command that lists real server roles (hiding bot roles) in a Components V2 panel:

1. **Slash Command** (`command`: `roles`)
2. **List Roles** (`Include @everyone`: off) — connect `1.Server → 2.Server`.
3. **Filter List** (`Property`: `managed`, `Keep when`: `Equals`, `Value`: `false`) — connect `2.Roles → 3.List`.
4. **List Tools** (`Tool`: `First N items`, `With`: `5`) — connect `3.List → 4.List` for a top-5 summary.
5. **Build Layout** — open **Edit layout…** and add a **Container** with:
   - A **Text** component with **Repeat for list**: `${topRoles}` and content `${number}. **${item.name}**`.
   - A **String Select** with **Custom id**: `pick-role` and **Options from list**: `${allRoles}`.
   - Connect `1.next → 5.in`, `4.First N items → 5.${topRoles}`, and `3.List → 5.${allRoles}`.
6. **Send Message** (`Mode`: `Reply`, `Format`: `Layout (Components V2)`) — connect `5.next → 6.in`, `1.Interaction → 6.Interaction`, and `5.Layout → 6.Layout`.
7. Add a **Select Menu Used** event (`Custom id`: `pick-role`) wired to **Send Message** (`You picked <@&${value}>`) to react when someone chooses a role.

## Limits and tips

- **Discord limits are handled safely**: XC™ Circuit trims long labels/values, skips duplicate option values or button custom IDs, and caps lists to Discord's maximums (25 select options, 2–10 radio options, 1–10 checkbox options, 25 buttons / 5 per row, 25 embed fields, 10 gallery pictures, 10 poll answers, 20 reactions).
- **Guard against empty lists**: Discord requires at least 1 option in a String Select / Checkbox Group / Poll and at least 2 options in a Radio Group. If a filtered list or database query might come back empty, check **List Tools › Length** with an **If** block first and send a friendly fallback message.
- **Keep lists small with pages**: if a server has more than 25 roles or a database returns hundreds of rows, use **List Tools › Page of items** (`${page}, 25`) with Previous / Next buttons so people can browse every item.
- **For plugin authors**: blocks that evaluate dynamic `${…}` list expressions can use [`ctx.fillValue`](/api/ctx) so a single `${items}` expression returns the real array or object instead of a string.
