# Contributing

Thanks for wanting to help! XC™ Circuit welcomes **bug reports, ideas, translations, blocks, fixes and docs**.

## Reporting and ideas

- **Bugs:** [open a bug report](https://github.com/XCraftTM/XC-Circuit/issues/new?template=bug_report.yml), or use Help › Report a Bug in the app (it fills in your version).
- **Ideas:** [suggest a feature](https://github.com/XCraftTM/XC-Circuit/issues/new?template=feature_request.yml).
- **Security problems:** please report them privately; see [SECURITY.md](SECURITY.md).

## Pull requests

XC Circuit is **source-available, not open source**: the [licence](LICENSE) lets you fork and change the code **to propose changes back** as pull requests, not to publish your own builds. By opening a pull request you agree that your contribution is licensed to XCraftTM under the licence's contribution terms.

Good first contributions:

- **Translations:** `plugins/xc.core/locales/<code>.toml`. See [Translate the app](https://xcrafttm.github.io/XC-Circuit/tutorials/translate).
- **Blocks:** a `.js` file in a plugin's `blocks/` folder. See [Your first block](https://xcrafttm.github.io/XC-Circuit/tutorials/first-block) and the [Blocks reference](https://xcrafttm.github.io/XC-Circuit/api/blocks).
- **Starter bots:** a project in `examples/templates/<name>/` with a `template.json`.
- **Docs:** the website lives in `docs/` (VitePress). After changing it, run `python tools/agent_docs.py` to update `docs/public/llms-full.txt`, the docs in one file for AI agents (see [AGENTS.md](AGENTS.md)).

## Building

You need [Rust](https://rustup.rs) (stable) and [Node.js](https://nodejs.org) 22 or newer.

```bash
cargo run -p circuit-editor        # the editor
cargo test --workspace             # Rust tests
node runtime/build.js --check      # check bundled runtime matches runtime/src/*
node runtime/test/run.js           # all runtime and SDK parity tests
node host/test/host.js             # Host tests
cd docs && npm install && npm run dev   # the website, with live reload
```

On Linux, install the GTK, xkbcommon, D-Bus and ALSA development packages first (see `.github/workflows/build.yml`).

### Where things are

| Folder | What's in it |
| --- | --- |
| `crates/circuit-core` | Projects, workspaces, blocks and their shapes, pin types, backups |
| `crates/circuit-dock` | Standalone egui tab/split docking layout engine |
| `crates/circuit-mcp` | Standalone MCP stdio/bridge server (`xc-circuit-mcp` binary) |
| `crates/circuit-plugins` | Loading plugins: plugin.toml, QuickJS block & editor script sandboxes, build modes, pin types, themes, translations |
| `crates/circuit-runner` | Running bots: bundles, npm packages, the bot process, secrets, export |
| `crates/circuit-schemas` | Pure Discord and Canvas data schemas, limits and JSON conversions |
| `crates/circuit-sync` | Git repository sync (libgit2) and live co-editing session state machines |
| `crates/circuit-editor/src/app` | The window: menus, commands, dialogs, projects, the tab layout, crash logs, updates |
| `crates/circuit-editor/src/canvas` | The canvas (its frame is `show` in `mod.rs`), block layout, wires, notes, the block picker |
| `crates/circuit-editor/src/editor` | The editor's state: the open project, block shapes, undo, preferences, shortcuts, values |
| `crates/circuit-editor/src/bot` | Running, exporting, remote hosting and Bot settings |
| `crates/circuit-editor/src/collab` | Git sync, Host pairing/vault and live co-editing dialogs |
| `crates/circuit-editor/src/builders` | Unified `OpenBuilders` and Embed, Layout, Modal, Canvas and Slash Command Builders |
| `crates/circuit-editor/src/plugins` | Editor plugin UI adapter, installing plugins, block updates |
| `crates/circuit-editor/src/pages` | Settings, backups, setup, the tour, the start page, the side bar, the inspector |
| `crates/circuit-editor/src/ui` | Shared pieces: dock adapter, dialogs, widgets, inputs, the theme, fonts, the command palette |
| `crates/circuit-editor/src/i18n` | Interface translations |
| `crates/circuit-editor/src/bench` | Benchmarks (see the website's Performance page) |
| `runtime/` | Modular Node.js runtime (`runtime/src/*` → `runtime/circuit-runtime.js` via `build.js`) and its tests (`runtime/test/run.js`) |
| `host/` | Self-hosted XC Circuit Host (`server.js` + `host/src/*`) and its tests (`host/test/host.js`) |
| `plugins/` | Circuit Core, Discord Bot, Fluxer Bot, Server Tools and AI Agents plugins |

**Changing blocks:** raise the plugin's `version` in its `plugin.toml` (1.0.0 → 1.0.1 for fixes, 1.1.0 for new blocks), so apps notice the update; the Checks fail otherwise (`python tools/plugin_updates.py check`). Once on `main`, the Plugins workflow publishes it as a block update. If the blocks need something only a newer app has, set `[engines] app = "0.2.0"` too.

Before sending a pull request, please run the tests. If you added interface texts, run the tests with `XC_UPDATE_STRINGS=1` once and add German translations to `plugins/xc.core/locales/de.toml` (or leave them empty; they'll show in English).

## Style

- **Plain English in the interface:** short words, no jargon, as if explaining to a friend. Blocks are written in English.
- **One change per commit,** with a message that says what changed and why.
- Follow the code around you; `cargo clippy` should stay quiet.
