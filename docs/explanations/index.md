# Explanations

These pages explain how XC™ Circuit works and why it works that way. Read them when you want to understand what's going on; for step-by-step lessons see the [Tutorials](/tutorials/), and for every key and function the [API reference](/api/).

## Building bots

- **[Events, actions and values](./blocks-and-wires)**: the three kinds of blocks, and how a flow runs through them.
- **[Texts and `${…}`](./expressions)**: JavaScript in any text, and where the names in it come from.
- **[Projects and workspaces](./projects)**: what's in a project folder, build modes (Discord & Fluxer), session restore and backups.
- **[Variables and stored data](./data)**: run/workspace/global variables, `store.json`, timers that survive restarts, and files.
- **[Databases](./databases)**: MariaDB, MySQL, PostgreSQL, SQLite and MongoDB connections and blocks.
- **[Try Zones and errors](./errors)**: catching failures, retries, timeouts and the Problems panel.

## Visual builders & media

- **[Visual builders](./builders)**: Embed Builder, Layout Builder (Components V2), Modal Builder (including Radio Groups, Checkboxes and File Uploads), Slash Commands and Discord JSON.
- **[Dynamic lists and components](./dynamic-lists)**: wiring live lists into Select Menus, Buttons, Modals, Embeds, Layouts, Polls and multi-item actions, plus Filter List, Map List and List Tools.
- **[Pictures with Build Canvas](./canvas)**: designing dynamic rank, welcome and profile cards.
- **[New-post alerts](./alerts)**: YouTube, Twitch, RSS and social alerts.
- **[Captcha](./captcha)** · **[Transcripts](./transcripts)** · **[Server tools](./server-tools)**: verification captchas, ticket transcripts, and SSH/Docker/RCON/Minecraft blocks.

## Sharing, multiplayer & hosting

- **[Running and exporting](./running)**: running locally with F5 and exporting standalone Node.js bots.
- **[Putting your bot on a server](./hosting)**: uploading over SFTP, Calagopus or your own Host, plus the unified Local & Remote Console.
- **[Keeping a project in Git](./git)**: built-in Store, Fetch, version history and structured conflict resolution.
- **[The Host: a place of your own](./host)**: self-hosting projects, an encrypted secret vault and a live relay.
- **[Live sessions: working together](./live)**: real-time co-editing, live Builder sync, role-based permissions, presence indicators and the shared Activity Log.

## Extending & reference

- **[Plugins](./plugins)**: everything is a plugin; block plugins, editor scripts, themes and translations.
- **[AI agents (MCP)](./ai-agents)**: connecting Claude, Cursor or VS Code to XC Circuit through MCP.
- **[Tokens and safety](./safety)**: where secrets live, how redaction works, and why plugins are sandboxed.
- **[Everything the editor does](./editor-reference)**: a complete one-line reference of every editor feature and shortcut.
