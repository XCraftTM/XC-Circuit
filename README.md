<div align="center">

<img src="crates/circuit-editor/assets/icon.svg" width="96" alt="XC Circuit">

# XC™ Circuit

**Build Discord and Fluxer bots by connecting blocks.**<br>
Wire events, actions and values on a canvas, run your bot with one click, and export it as a real Node.js project.

[**Download**](https://github.com/XCraftTM/XC-Circuit/releases/latest) ·
[**Website & docs**](https://xcrafttm.github.io/XC-Circuit/) ·
[Tutorials](https://xcrafttm.github.io/XC-Circuit/tutorials/) ·
[Plugin API](https://xcrafttm.github.io/XC-Circuit/api/) ·
[Changelog](CHANGELOG.md)

![Early Access](https://img.shields.io/badge/status-Early%20Access-00E5FF)
![Windows · Linux](https://img.shields.io/badge/Windows%20%C2%B7%20Linux-x64%20%7C%20ARM64-3DFF6E)
[![Latest release](https://img.shields.io/github/v/release/XCraftTM/XC-Circuit?label=release&color=00E5FF)](https://github.com/XCraftTM/XC-Circuit/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/XCraftTM/XC-Circuit/total?label=downloads&color=3DFF6E)](https://github.com/XCraftTM/XC-Circuit/releases)

![XC Circuit's editor with a /count command](docs/public/screens/hero.png)

</div>

## Why XC Circuit

- **282 blocks, zero boilerplate.** Discord (140 blocks), Core (68), Fluxer 3.5 (68) and Server Tools (6) — covering messages, embeds, Components V2, modals, generated images (welcome & rank cards), slash commands, buttons & menus, polls, soundboard, threads, moderation, captchas, ticket transcripts, music, stored data, files, databases (MariaDB, MySQL, PostgreSQL, SQLite, MongoDB), timers that survive restarts, SSH/Docker/RCON/Minecraft status, YouTube/Twitch/feed alerts and HTTP requests.
- **Visual builders with live previews.** Design embeds, Discord Components V2 layouts, interactive forms (including radio groups, checkboxes, select menus and file uploads), dynamic rank/welcome cards and slash commands in dedicated builders — with instant Discord previews, `${…}` value pickers and two-way Discord JSON.
- **JavaScript where you want it.** Every text takes `${…}`, with completion for what earlier blocks give. Run Code and Use Method reach everything `discord.js` and `@fluxerjs/core` can do.
- **Run, watch, fix — locally or on a server.** Press `F5`: blocks light up as they run, show timings, and hovering a wire shows the last value through it. Try Zones retry and catch errors. Deploy to SFTP, a Calagopus panel or your own XC Circuit Host and watch the unified **Local | Remote** Console without leaving the editor.
- **Work together live or through Git.** Host end-to-end encrypted Live Sessions with real-time pointers, live Builder sync, role-based permissions (`Viewer`, `Editor`, `Co-host`, `Custom`), access requests and a shared Activity Log — or sync your bot folder directly with GitHub, GitLab or Gitea without installing Git.
- **Built for AI agents and plugins.** Everything is a plugin (blocks are JavaScript files; editor plugins add panels, commands, checks and MCP tools). Connect Claude Desktop, Claude Code, Cursor or VS Code in one click via the bundled MCP server (`xc-circuit-mcp`).
- **A standalone bot you own.** Export a clean folder that runs anywhere with `node index.js`. Tokens and passwords stay in your OS credential store, never in project files.

## Inside the editor

<table>
  <tr>
    <td align="center">
      <img src="docs/public/screens/layout-builder.png" alt="Layout Builder (Components V2)" /><br />
      <sub><b>Layout Builder (Components V2)</b> — containers, sections, galleries, buttons &amp; select menus</sub>
    </td>
    <td align="center">
      <img src="docs/public/screens/modal-builder.png" alt="Modal Builder" /><br />
      <sub><b>Modal Builder</b> — text inputs, radio groups, checkboxes, select menus &amp; file uploads</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="docs/public/screens/canvas-builder.png" alt="Canvas Builder" /><br />
      <sub><b>Canvas Builder</b> — layered rank, welcome &amp; profile cards with live preview values</sub>
    </td>
    <td align="center">
      <img src="docs/public/screens/live-session.png" alt="Live Session &amp; Permissions" /><br />
      <sub><b>Live Sessions</b> — role presets, live Builder sync, access requests &amp; Activity Log</sub>
    </td>
  </tr>
</table>

## Get started

1. **[Download](https://github.com/XCraftTM/XC-Circuit/releases/latest)** the installer for your system:
   - Windows: `…-windows-x64-setup.exe` (or `arm64` for Snapdragon laptops)
   - Linux: `.AppImage`, `.deb` or `.rpm`

   [Which file?](https://xcrafttm.github.io/XC-Circuit/download)
2. Start it. The first start sets up Node.js for running bots.
3. Follow **[Your first bot](https://xcrafttm.github.io/XC-Circuit/tutorials/first-bot)**: a `/ping` command, running in 15 minutes. Or open a finished one: **Help › Open Example: DemoBot**, or a starter in **File › New Project**.

> [!NOTE]
> XC Circuit is in **Early Access**: it works and runs real bots, but expect rough edges. See the **[known issues](KNOWN_ISSUES.md)**, and please **report bugs** with Help › Report a Bug or on [GitHub](https://github.com/XCraftTM/XC-Circuit/issues/new/choose).

## Learn more

| | |
| --- | --- |
| [Tutorials](https://xcrafttm.github.io/XC-Circuit/tutorials/) | step by step, with annotated screenshots |
| [Visual builders](https://xcrafttm.github.io/XC-Circuit/explanations/builders) | Embed, Layout (Components V2), Modal & Slash Command Builders |
| [Explanations](https://xcrafttm.github.io/XC-Circuit/explanations/) | bots, texts, data, live sessions, Git, remote hosting & AI agents |
| [Everything the editor does](https://xcrafttm.github.io/XC-Circuit/explanations/editor-reference) | every feature, one line each |
| [Plugin API](https://xcrafttm.github.io/XC-Circuit/api/) | blocks, editor plugins, themes, translations |
| [Changelog](CHANGELOG.md) · [Known issues](KNOWN_ISSUES.md) | what's new, what's rough |

## Performance

| | Fast desktop | Everyday computer |
| --- | --- | --- |
| Real frame rate, 200 / 1,600 blocks in a workspace | 836 / 312 FPS | — (no graphics card) |
| A typical bot (up to 100 blocks per workspace), per frame | about 1 ms | about 2 ms |
| Smooth at 120 Hz up to (blocks in one workspace) | 3,200 | 1,600 |
| Opening a project | 0.08 s | 0.13 s |
| Exported bot | 200,000 blocks/s | 74,000 blocks/s |

The fast desktop has a Ryzen 7 9800X3D and an RTX 4070 SUPER; the everyday computer is GitHub's standard 4-core Windows machine. 60 Hz needs a frame every 16.7 ms, 120 Hz every 8.3 ms. Details, 4K screens and how to run the benchmarks yourself: **[Performance](https://xcrafttm.github.io/XC-Circuit/performance)**.

## Made with AI

XC™ Circuit is **designed and directed by XCraftTM and built with AI assistance** (Anthropic's Claude): Claude writes most of the code, docs and bundled art following XCraftTM's decisions, and every feature is tested before release. Your bots and projects are yours, and XC Circuit uses no AI while you build or run them. More: **[How XC Circuit is made](https://xcrafttm.github.io/XC-Circuit/made-with-ai)**.

## Contributing

Bug reports, ideas, translations, blocks and fixes are welcome. See **[CONTRIBUTING.md](CONTRIBUTING.md)** for how to build and send changes, and **[SECURITY.md](SECURITY.md)** for reporting security problems privately.

<details>
<summary><b>Building from source</b></summary>

You need [Rust](https://rustup.rs) and [Node.js](https://nodejs.org) 22 or newer.

```bash
cargo run -p circuit-editor                        # desktop editor
cargo build -p circuit-mcp --bin xc-circuit-mcp    # standalone MCP server binary
```

```
crates/circuit-core      graph model, pin types, block definitions, project format
crates/circuit-dock      standalone tab & split docking engine
crates/circuit-mcp       zero-egui MCP stdio server, bridge and standalone xc-circuit-mcp binary
crates/circuit-plugins   plugin.toml, contributions, QuickJS sandboxes (blocks & editor plugins)
crates/circuit-runner    bundles, npm packages, bot process, debug protocol, secrets, export, remotes
crates/circuit-schemas   pure Discord & Canvas data models, limit checks and JSON conversions
crates/circuit-sync      built-in Git sync (libgit2) and Live Session state machines
crates/circuit-editor    the egui desktop app (bin: xc-circuit)
runtime/                 modular Node.js runtime (runtime/src/* → runtime/circuit-runtime.js)
host/                    self-hosted XC Circuit Host (Git repos, pairing, encrypted vault, live relay)
plugins/                 Circuit Core, Discord Bot, Fluxer Bot, Server Tools, AI Agents (MCP)
examples/                DemoBot, the starter bots, and the Desk Pet editor plugin
docs/                    the website (VitePress)
packaging/               the Windows installer and Linux packages
sdk/                     @xc-circuit/sdk: TypeScript types for blocks and editor plugins
```

A project folder given on the command line (`xc-circuit "My Bot"`) opens at start; extra plugin folders can be listed in `XC_CIRCUIT_PLUGINS`. Tests: `cargo test --workspace`, `node runtime/test/run.js`, and `node host/test/host.js`. More in [CONTRIBUTING.md](CONTRIBUTING.md).

</details>

## Licence

XC™ Circuit is **source-available, not open source**: see [LICENSE](LICENSE). You may use it for free (also for bots you sell), share the bots you export, and write and share your own plugins. You may fork and change the code to propose changes as pull requests; publishing or distributing it, or builds of it, is not allowed. Releases include THIRD-PARTY-NOTICES.txt for the libraries built in, Inter & JetBrains Mono (OFL) for the interface, and the Ubuntu, Hack and Noto Emoji fonts bundled with Build Canvas.

Copyright © 2026 [XCraftTM](https://github.com/XCraftTM).
