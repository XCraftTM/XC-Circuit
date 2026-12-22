# Project format

::: info In short
A project folder **is** a runnable bot folder: `index.js`, `package.json`, `.env` (your bot secrets), `store.json` and your own files live in the root, while `.circuit/` holds `project.json`, `commands/*.json`, `workspaces/*.json` and this computer's `local.json`.
:::

A project is a flat, portable bot folder. Every XC Circuit project file is JSON, written with stable key order and indentation so it diffs cleanly in Git.

```text
My Bot/
├─ index.js                      the runnable bot (updated automatically on Save and Run)
├─ package.json                  npm packages (`npm install` + `node index.js` works anywhere)
├─ .env                          bot token and secrets (this computer only, left out of Git)
├─ .gitignore                    keeps secrets, dependencies, live data and local files out of Git
├─ store.json                    stored values and timers (created only when used)
├─ bot.db                        SQLite database, if used (name and path are up to you)
├─ <your files & folders>        what Read File / Write File use directly
├─ plugins/                      optional: project plugins
└─ .circuit/                     XC Circuit project and machine-local files
   ├─ project.json               name, mode, plugins, shared settings, folders (tracked in Git)
   ├─ commands/
   │  └─ <name>.json             one slash command each (tracked in Git)
   ├─ workspaces/
   │  └─ <key>.json              one per canvas: blocks, wires, Try Zones, notes (tracked in Git)
   ├─ local.json                 where the bot is uploaded to, database connections, private settings (gitignored)
   ├─ backups/                   automatic store.json backups (gitignored)
   ├─ assets/                    extracted plugin assets such as fonts (gitignored)
   ├─ registered-commands.json   slash-command sync cache (gitignored)
   └─ upload.json                remote upload cache (gitignored)
```

This is **layout 3**, written since XC Circuit 0.5.0. Every layout 3 project folder can be copied, moved or deployed as-is:

- **Always ready to run:** XC Circuit regenerates `index.js` and `package.json` in the folder automatically on every **Save** and **Run**. You can move the folder anywhere and run `npm install` followed by `node index.js` without an extra Export step — clicking **Run** in the editor runs the exact same `index.js`.
- **Safe in Git:** `index.js`, `package.json`, `.circuit/project.json`, `.circuit/workspaces/` and `.circuit/commands/` are tracked in Git, so `git clone`, `npm install`, `node index.js` works directly on any server. `.gitignore` keeps private files out, and **Share › Git…** also hard-blocks `.env` / `.env.*` (except `.env.example`), `store.json`, SQLite `*.db*` / `*.sqlite*`, `node_modules/` and machine-local files inside `.circuit/` (`local.json`, `backups/`, `assets/`, `run/`, `registered-commands.json`, `upload.json`) so secrets and local data can never be committed even if `.gitignore` is edited.
- **Upgrading older projects:** Older projects of **layout 2** (`circuit.project.json`, `workspaces/` and `commands/` in the root) and **layout 1** (one `circuit.json`) still open, edit, save and run untouched. Whenever you're ready, upgrade them with the one-click **Upgrade Project Layout…** button (also under **File › Upgrade Project Layout…** and the Command Palette). Upgrading takes a backup snapshot first, moves the project files into `.circuit/`, moves `store.json`, SQLite files and `.circuit/data/files/*` into the bot root (skipping any file that would overwrite one already there), copies saved bot secrets into `.env`, updates `.gitignore`, and writes `index.js` and `package.json`.

Versions of XC Circuit older than 0.5.0 can't open a layout 3 project: they look for `circuit.project.json` in the root and find none.

## .circuit/project.json

```json
{
  "layout": 3,
  "id": "8cd7c5b5ae95edcb6b839ba00c48b6ae",
  "name": "DemoBot",
  "mode": "discord-bot",
  "plugins": { "xc.core": "1.0.0", "xc.discord": "1.0.0" },
  "settings": { "prefix": "!" },
  "folders": ["Commands", "Events"]
}
```

| Key | Description |
| --- | --- |
| `layout` | The version of the project folder's layout (`3` for new and upgraded projects; `2` for layout 2). A version of XC Circuit that only knows older layouts doesn't open a newer project and says which update it needs; older layouts keep working until you run **Upgrade Project Layout…**. |
| `id` | What tells this project from every other, wherever its folder is. Backups and machine-local credentials (such as remote hosting passwords) go by it. |
| `name` | The bot's name. |
| `mode` | The [build mode](./build-modes) id. |
| `plugins` | Plugins the project uses, with the versions it was saved with. |
| `settings` | Bot › Settings values that are shared: no secrets, and nothing that says where your databases or servers are. Of `databases` only each one's `id`, `name` and `kind`. |
| `data` | Project-wide data: `slashFolders` (the side bar's folders for slash commands, in order) and anything [editor plugins](./editor#changing-the-project) keep. |
| `folders` | Workspace folders in the order of the Workspaces panel. A folder in a folder is its path with `/`, such as `Tickets/Archive`. |
| `order` | Workspace keys in the side bar's order, when it isn't their files' order (by name). |
| `commandOrder` | Slash commands in the side bar's order, when it isn't their files' order. |

## Commands

Each file in `.circuit/commands/` is one slash command: a list of its entries. A plain command has one; a command with subcommands has one per subcommand (and one per group).

```json
[
  { "name": "ticket open", "description": "Opens a ticket", "options": [] },
  { "name": "ticket close", "description": "Closes it", "options": [] }
]
```

An entry's `folder` and `disabled` are its side bar folder and whether it's turned off. The file is named after the command (`ticket.json`).

## .env

Bot secrets — your bot token (`DISCORD_TOKEN`, `FLUXER_BOT_TOKEN`), database passwords or URLs, and secrets asked for by plugins — are kept in `.env` in the project root (with `0600` permissions on Linux and macOS). Any custom lines you add to `.env` yourself are preserved when **Bot › Settings** updates its entries.

App-wide and per-computer credentials (GitHub sign-in, XC Circuit Host pairing tokens, SFTP/Calagopus hosting credentials) stay in the OS credential store rather than `.env`. `.env` is never committed to Git, never sent over Live sessions or included in app backups, never readable by file blocks or MCP tools, and its values are redacted as `[hidden secret]` in the Console.

## .circuit/local.json

What belongs to this computer, not to the bot:

```json
{
  "hosting": { "kind": "sftp", "host": "203.0.113.7", "user": "bot", "folder": "/home/bot" },
  "settings": { "devServer": "123456789012345678" },
  "databases": { "main": { "host": "db.example", "port": 5432, "user": "bot" } }
}
```

| Key | Description |
| --- | --- |
| `hosting` | Where Bot › Remote… uploads the bot (`kind`, `host`, `port`, `user`, `folder`, `panel`, `server` …; no passwords or keys). |
| `settings` | Private settings, by key. |
| `databases` | Where each database is, by its id: everything of a connection but its `id`, `name` and `kind`. |
| `more` | The blocks whose More options are open, by workspace: their `uid`s. |

In the editor, to plugins and in the running bot the project is whole: `settings` and `data` hold the shared and the local parts together, as before.

## Workspaces

Each file in `.circuit/workspaces/` is one workspace; its file name without `.json` is its **key**.

```json
{
  "name": "Startup",
  "folder": "Events",
  "nodes": {
    "1": { "block": "core.on_start@1", "at": [40, 60] },
    "2": {
      "block": "core.increase_stored@1",
      "at": [340, 60],
      "values": { "scope": "global", "key": "starts", "by": 1 }
    },
    "3": {
      "block": "core.log@1",
      "at": [660, 60],
      "values": { "message": "Started ${value} times", "level": "success" }
    }
  },
  "links": ["1.next > 2.in", "2.next > 3.in", "2.value > 3.value"]
}
```

| Key | Description |
| --- | --- |
| `name` | Shown in the Workspaces panel. |
| `folder` | The folder it's listed in (a path such as `Tickets/Archive` for a folder in a folder). |
| `nodes` | Blocks by id (the number shown in their title bar). |
| `links` | Wires. |
| `zones` | Try Zones by id. |
| `notes` | Notes on the canvas, by id. [Below](#notes). |
| `disabled` | `true`: the workspace is turned off and left out when the bot runs or is exported. Missing: it is on. |

### Nodes

| Key | Description |
| --- | --- |
| `block` | The block id and its major version: `discord.send_message@3`. |
| `uid` | What tells this block from every other for good. Its number (the key it is kept under) is easy to read, but two people who each add a block get the same next number; `uid` is what their work can be put together by. XC Circuit writes it; a block without one gets one. |
| `at` | Position on the canvas `[x, y]`. |
| `values` | Field values by key. Missing fields have their default. |
| `pins` | Fields switched to pins. |
| `zone` | The Try Zone the block is in. |
| `heights` | Heights of resized text boxes, by field. |
| `width` | The block's width, when resized. |

### Links

A link is `"from > to"`, each side `node.pin`:

- `"1.next > 2.in"`: an action wire from block 1's `next` output (or one of its `flows`) to block 2's action input `in`.
- `"2.value > 3.value"`: a value wire from block 2's output `value` to block 3's input `value` (a field or a `${…}` name).
- A Try Zone's outputs are wired from the zone id: `"z1.done > 5.in"`, `"z1.error > 6.in"`, `"z1.message > 6.message"`.

### Zones

```json
"zones": { "z1": { "title": "Reply", "rect": [740, 40, 380, 260], "retry": 2, "timeoutMs": 5000 } }
```

| Key | Description |
| --- | --- |
| `title` | Shown on the zone. |
| `rect` | `[x, y, width, height]`, worked out from its blocks. |
| `retry` | How many times to try again. |
| `timeoutMs` | Give up after this many milliseconds. |

### Notes

```json
"notes": { "n1": { "title": "Rank reply", "text": "Builds the embed and replies.", "rect": [0, -80, 1100, 620], "color": "#F5C451" } }
```

| Key | Description |
| --- | --- |
| `title` | Shown in the note's title band. |
| `text` | The description, under the title. |
| `rect` | `[x, y, width, height]` on the canvas. |
| `color` | `#RRGGBB`; missing: the theme's accent. |
| `loose` | `true`: dragging the note leaves the blocks inside where they are (new notes have this). Missing: they move with it. |

Notes don't run: they only explain and group blocks in the editor.
