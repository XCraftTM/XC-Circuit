//! The pictures of the window in the README, landing page and docs, made
//! straight from the app itself: deterministic sample projects are opened in
//! headless wgpu windows, and tutorial shots get numbered callout marks.
//! Run by hand after the window changes, then inspect the output:
//!
//! ```text
//! cargo test -p circuit-editor docs_screenshots -- --ignored --nocapture
//! ```
//!
//! They are written to `docs/public/screens/`. It needs graphics (a card,
//! or a software renderer such as WARP or lavapipe).

use std::path::{Path, PathBuf};

use circuit_core::Project;
use eframe::egui;
use egui_kittest::Harness;
use egui_kittest::kittest::Queryable;

use super::*;
use crate::builders::Kind as BuilderKind;

fn plugins_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins")
}

fn examples_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples")
}

fn screens_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/public/screens")
}

/// Clean, zero-problem tutorial project (`/ping` and `/count`), plus realistic
/// stored data and database connections.
fn ping_bot(dir: &Path) {
    let _ = std::fs::remove_dir_all(dir);
    let mut p = Project::create(dir, "Ping Bot", "discord-bot").unwrap();
    let first = p.workspaces.keys().next().cloned().unwrap();
    p.workspaces.get_mut(&first).unwrap().name = "Start here".into();

    let count: circuit_core::Workspace = serde_json::from_value(serde_json::json!({
        "name": "Count command",
        "nodes": {
            "1": { "block": "discord.on_slash_command@2", "at": [60, 150], "values": { "command": "count" } },
            "2": { "block": "core.increase_stored@1", "at": [380, 150], "values": { "scope": "user", "key": "counts" } },
            "3": { "block": "discord.send_message@3", "at": [700, 150], "values": { "mode": "reply", "text": "You've counted ${value} times, ${user.username}!", "private": false } },
        },
        "links": ["1.next > 2.in", "2.next > 3.in", "1.interaction > 3.interaction", "1.user > 2.target", "2.value > 3.value"],
        "notes": { "n1": { "title": "/count", "text": "Counts how often each member used the command and answers with the number. Stored per user, so it survives restarts.", "rect": [30, 50, 1010, 520], "color": "#3DFF6E" } },
    }))
    .unwrap();

    let ping: circuit_core::Workspace = serde_json::from_value(serde_json::json!({
        "name": "Ping command",
        "nodes": {
            "1": { "block": "discord.on_slash_command@2", "at": [60, 80], "values": { "command": "ping" } },
            "2": { "block": "discord.send_message@3", "at": [380, 80], "values": { "mode": "reply", "text": "Pong! ${Date.now() - interaction.createdTimestamp} ms", "private": false } },
        },
        "links": ["1.next > 2.in", "1.interaction > 2.interaction"],
    }))
    .unwrap();

    p.workspaces.insert("count-command".into(), count);
    p.workspaces.insert("ping-command".into(), ping);
    p.meta.data.insert(
        crate::builders::slash::DATA_KEY.into(),
        serde_json::json!([
            { "name": "ping", "description": "Checks that the bot answers", "contexts": ["guild"], "installs": ["guild"], "options": [] },
            { "name": "count", "description": "Counts how often you used it", "contexts": ["guild"], "installs": ["guild"], "options": [] },
        ]),
    );
    p.meta.settings.insert(
        "databases".into(),
        serde_json::json!([
            { "id": "db1", "name": "Main SQLite", "kind": "sqlite", "file": "bot.sqlite" },
            { "id": "db2", "name": "Analytics Postgres", "kind": "postgres", "host": "db.example.com", "port": 5432, "user": "circuit", "database": "bot_stats", "ssl": true }
        ]),
    );
    p.meta.settings.insert("databaseDefault".into(), serde_json::json!("db1"));
    p.save().unwrap();

    let store_file = p.store_file();
    if let Some(parent) = store_file.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(
        store_file,
        serde_json::to_string_pretty(&serde_json::json!({
            "user:counts": { "384920194827165": 14, "918273645102938": 7, "551209834712650": 3 },
            "member:xp": { "112233:384920194827165": 750, "112233:918273645102938": 420 },
            "guild:settings": { "112233:welcome_channel": "998877665544332211" }
        }))
        .unwrap(),
    )
    .unwrap();
}

/// Feature showcase project with wired Embed, Layout (Components V2), Modal
/// (2026 inputs), Canvas (Rank card), and Try Zone error-handling workspaces.
fn showcase_project(dir: &Path) {
    ping_bot(dir);
    let mut p = Project::load(dir).unwrap();

    let embed_ws: circuit_core::Workspace = serde_json::from_value(serde_json::json!({
        "name": "Welcome embed",
        "nodes": {
            "1": { "block": "discord.on_slash_command@2", "at": [60, 120], "values": { "command": "welcome" } },
            "2": {
                "block": "discord.build_embed@2",
                "at": [380, 120],
                "values": {
                    "embed": {
                        "color": "#5865F2",
                        "author": { "name": "Community Welcome", "url": "https://xcrafttm.github.io/XC-Circuit/" },
                        "title": "Welcome to ${server.name}!",
                        "description": "Hey **${user.username}**, glad you're here. Pick your roles or open a support ticket anytime.",
                        "fields": [
                            { "name": "Members", "value": "${server.memberCount} online", "inline": true },
                            { "name": "Response time", "value": "Under 15 min", "inline": true },
                            { "name": "Getting started", "value": "Use `/ticket` to reach the team or `/rank` to check your level.", "inline": false }
                        ],
                        "footer": { "text": "Ping Bot · Built with XC Circuit" },
                        "timestamp": true
                    }
                }
            }
        },
        "links": ["1.next > 2.in"]
    }))
    .unwrap();

    let layout_ws: circuit_core::Workspace = serde_json::from_value(serde_json::json!({
        "name": "Support tickets",
        "nodes": {
            "1": { "block": "discord.on_slash_command@2", "at": [60, 120], "values": { "command": "ticket" } },
            "3": {
                "block": "discord.build_layout@1",
                "at": [380, 120],
                "values": {
                    "layout": {
                        "components": [
                            {
                                "type": 17,
                                "accent_color": 5793266,
                                "spoiler": false,
                                "components": [
                                    { "type": 10, "content": "## Support tickets\nNeed help, ${user.username}? Pick a topic below and a private channel opens for you and the team." },
                                    { "type": 14, "divider": true, "spacing": 1 },
                                    {
                                        "type": 1,
                                        "components": [
                                            {
                                                "type": 3,
                                                "custom_id": "ticket-topic",
                                                "placeholder": "What do you need help with?",
                                                "min_values": 1,
                                                "max_values": 1,
                                                "options": [
                                                    { "label": "General support", "value": "general", "description": "Questions about the server or bot" },
                                                    { "label": "Bug report", "value": "bug", "description": "Something isn't working right" },
                                                    { "label": "Billing & roles", "value": "billing", "description": "Supporter perks and role issues" }
                                                ]
                                            }
                                        ]
                                    },
                                    {
                                        "type": 1,
                                        "components": [
                                            { "type": 2, "style": 1, "label": "Open ticket", "custom_id": "ticket-open" },
                                            { "type": 2, "style": 2, "label": "View FAQ", "custom_id": "ticket-faq" }
                                        ]
                                    }
                                ]
                            }
                        ]
                    }
                }
            }
        },
        "links": ["1.next > 3.in"]
    }))
    .unwrap();

    let modal_ws: circuit_core::Workspace = serde_json::from_value(serde_json::json!({
        "name": "Bug report modal",
        "nodes": {
            "1": { "block": "discord.on_slash_command@2", "at": [60, 120], "values": { "command": "report" } },
            "4": {
                "block": "discord.show_modal@1",
                "at": [380, 120],
                "values": {
                    "form": {
                        "title": "Submit a bug report",
                        "custom_id": "bug-report-modal",
                        "components": [
                            {
                                "type": 18,
                                "label": "Short summary",
                                "description": "Describe the issue in one sentence",
                                "component": { "type": 4, "custom_id": "summary", "style": 1, "placeholder": "e.g. Role menu didn't assign the VIP role", "required": true }
                            },
                            {
                                "type": 18,
                                "label": "Severity",
                                "component": {
                                    "type": 21,
                                    "custom_id": "severity",
                                    "required": true,
                                    "options": [
                                        { "label": "Minor visual glitch", "value": "low" },
                                        { "label": "Feature broken", "value": "high", "description": "Blocks a command or workflow" },
                                        { "label": "Bot crashes", "value": "critical" }
                                    ]
                                }
                            },
                            {
                                "type": 18,
                                "label": "Where did it happen?",
                                "component": {
                                    "type": 22,
                                    "custom_id": "areas",
                                    "options": [
                                        { "label": "Slash commands", "value": "slash" },
                                        { "label": "Buttons & menus", "value": "components" },
                                        { "label": "Modals", "value": "modals" }
                                    ]
                                }
                            },
                            {
                                "type": 18,
                                "label": "Can staff DM you for follow-up?",
                                "component": { "type": 23, "custom_id": "allow_dm", "default": true }
                            },
                            {
                                "type": 18,
                                "label": "Screenshots (optional)",
                                "component": { "type": 19, "custom_id": "files", "max_values": 3, "required": false, "file_types": ["image/png", "image/jpeg"] }
                            }
                        ]
                    }
                }
            }
        },
        "links": ["1.next > 4.in", "1.interaction > 4.interaction"]
    }))
    .unwrap();

    let canvas_ws: circuit_core::Workspace = serde_json::from_value(serde_json::json!({
        "name": "Rank card",
        "nodes": {
            "1": { "block": "discord.on_slash_command@2", "at": [60, 120], "values": { "command": "rank" } },
            "5": {
                "block": "core.build_canvas@1",
                "at": [380, 120],
                "values": {
                    "canvas": {
                        "width": 934,
                        "height": 282,
                        "background": "#1E1F22",
                        "layers": [
                            { "type": "rect", "name": "Card", "x": 16, "y": 16, "w": 902, "h": 250, "radius": 24, "color": "#2B2D31" },
                            { "type": "image", "name": "Avatar", "x": 48, "y": 51, "w": 180, "h": 180, "shape": "circle", "fit": "cover", "src": "${user.displayAvatarURL({ extension: 'png', size: 256 })}", "outline": "#00D8F0", "outlineWidth": 6 },
                            { "type": "text", "name": "Name", "x": 264, "y": 64, "w": 620, "text": "${user.username}", "font": "bold", "size": 46, "color": "#FFFFFF", "shrink": true, "shadow": true },
                            { "type": "text", "name": "Level", "x": 264, "y": 128, "w": 620, "text": "Level ${level} · ${xp} / ${needed} XP", "size": 28, "color": "#B5BAC1" },
                            { "type": "bar", "name": "Progress", "x": 264, "y": 184, "w": 620, "h": 34, "radius": 17, "value": "${xp}", "max": "${needed}", "color": "#00D8F0", "color2": "#3DFF6E", "back": "#3F4147" }
                        ],
                        "samples": { "user.username": "Alex", "level": "12", "xp": "750", "needed": "1000" }
                    }
                }
            }
        },
        "links": ["1.next > 5.in"]
    }))
    .unwrap();

    let safe_fetch: circuit_core::Workspace = serde_json::from_value(serde_json::json!({
        "name": "Safe web lookup",
        "nodes": {
            "1": { "block": "discord.on_slash_command@2", "at": [50, 120], "values": { "command": "status" } },
            "2": { "block": "core.http_request@1", "at": [370, 110], "zone": "z1", "values": { "method": "GET", "url": "https://api.example.com/status" } },
            "3": { "block": "discord.send_message@3", "at": [710, 110], "zone": "z1", "values": { "mode": "reply", "text": "Server status: **${#2.data.state}** (${#2.status})", "private": false } },
            "4": { "block": "discord.send_message@3", "at": [1100, 320], "values": { "mode": "reply", "text": "Could not reach the status API: ${#z1.error}", "private": true } }
        },
        "zones": {
            "z1": { "title": "Retry API call", "rect": [340, 60, 700, 340], "retry": 2, "timeout_ms": 5000 }
        },
        "links": ["1.next > 2.in", "2.next > 3.in", "1.interaction > 3.interaction", "1.interaction > 4.interaction", "z1.error > 4.in"]
    }))
    .unwrap();

    p.workspaces.insert("welcome-embed".into(), embed_ws);
    p.workspaces.insert("tickets".into(), layout_ws);
    p.workspaces.insert("bug-modal".into(), modal_ws);
    p.workspaces.insert("rank-card".into(), canvas_ws);
    p.workspaces.insert("safe-fetch".into(), safe_fetch);
    p.meta.data.insert(
        crate::builders::slash::DATA_KEY.into(),
        serde_json::json!([
            { "name": "ping", "description": "Checks that the bot answers", "contexts": ["guild"], "installs": ["guild"], "options": [] },
            { "name": "count", "description": "Counts how often you used it", "contexts": ["guild"], "installs": ["guild"], "options": [] },
            { "name": "welcome", "description": "Posts the welcome embed", "contexts": ["guild"], "installs": ["guild"], "options": [] },
            { "name": "ticket", "description": "Opens the support ticket panel", "contexts": ["guild"], "installs": ["guild"], "options": [] },
            { "name": "report", "description": "Opens the bug report modal", "contexts": ["guild"], "installs": ["guild"], "options": [] },
            { "name": "rank", "description": "Shows your level and XP card", "contexts": ["guild"], "installs": ["guild"], "options": [] },
            { "name": "status", "description": "Checks the live API status", "contexts": ["guild"], "installs": ["guild"], "options": [] },
        ]),
    );
    p.save().unwrap();
}

/// The tutorial's own plugin (Your first editor plugin), for the Plugins menu
/// and Block Counter panel, plus the Greeting block from Your first block.
fn tutorial_plugins(plugins: &Path) {
    let counter = plugins.join("block.counter");
    std::fs::create_dir_all(&counter).unwrap();
    std::fs::write(counter.join("plugin.toml"), "id = \"block.counter\"\nname = \"Block Counter\"\nversion = \"1.0.0\"\n\n[editor]\nscript = \"editor.js\"\n").unwrap();
    std::fs::write(
        counter.join("editor.js"),
        r#"xc.command({ id: 'counter.total', title: 'Count all blocks', run() { xc.log(`${xc.project().name} has ${xc.blocks().length} blocks`); } });
xc.panel({ id: 'counts', title: 'Block Counter', render(ui) {
  ui.heading('Blocks per workspace');
  for (const w of xc.workspaces()) {
    const count = Object.keys(xc.workspace(w.key).nodes).length;
    ui.row((ui) => { ui.text(w.name); ui.text(`${count} blocks`, { muted: true }); });
  }
  ui.button('Count all blocks', () => xc.run('counter.total'), { primary: true });
} });
"#,
    )
    .unwrap();

    let greet = plugins.join("my.blocks").join("blocks");
    std::fs::create_dir_all(&greet).unwrap();
    std::fs::write(
        plugins.join("my.blocks").join("plugin.toml"),
        "id = \"my.blocks\"\nname = \"My blocks\"\nversion = \"1.0.0\"\n\n[contributes]\nblocks = [\"blocks/*.js\"]\n",
    )
    .unwrap();
    std::fs::write(
        greet.join("greeting.js"),
        r#"module.exports = {
  id: "my.greeting",
  kind: "value",
  info: { name: "Greeting", description: "Good morning, afternoon or evening.", author: "You", version: "1.0.0" },
  fields: { name: { type: "text" } },
  outputs: { text: { type: "text" } },
  run({ fields }) { return { text: `Hello, ${fields.name || "you"}!` }; },
};
"#,
    )
    .unwrap();
}

/// The app's window, 1440 by 900, with the requested project fixture open.
fn window_with(name: &str, make_project: fn(&Path)) -> Harness<'static, CircuitApp> {
    let tmp = std::env::temp_dir().join(format!("xc-shots-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let own_plugins = tmp.join("plugins");
    tutorial_plugins(&own_plugins);
    let project = tmp.join("Ping Bot");
    make_project(&project);
    let mut ed = Editor::new(vec![plugins_dir(), own_plugins], Some("graphite")).unwrap();
    ed.examples_dir = Some(examples_dir());
    ed.prefs.language = crate::i18n::ENGLISH.into();
    ed.prefs.setup_done = true;
    ed.apply_language();
    ed.restyle();
    ed.open_project(&project);
    let bundled = Some(plugins_dir());
    let mut h = Harness::builder().with_size(egui::vec2(1440.0, 900.0)).with_pixels_per_point(1.0).wgpu().build_eframe(move |cc| {
        egui_extras::install_image_loaders(&cc.egui_ctx);
        let _ = crate::ui::fonts::install_with(&cc.egui_ctx, None);
        ed.theme.apply(&cc.egui_ctx);
        let mut app = CircuitApp::with_editor(cc, ed, default_layout(), bundled);
        app.ed.actions.push(Action::OpenWorkspace("count-command".into()));
        app
    });
    h.run_steps(12);
    // Keep preview bot name crisp after initial background profile poll settles.
    h.state_mut().ed.bot_profile.shown = Some(crate::bot::profile::BotProfile { name: "Ping Bot".into(), avatar: None });
    h
}

fn window(name: &str) -> Harness<'static, CircuitApp> {
    window_with(name, ping_bot)
}

/// Draws the window and writes `crop` of it (all of it without) as `name`.png.
fn save(h: &mut Harness<'_, CircuitApp>, name: &str, crop: Option<egui::Rect>) {
    h.run_steps(6);
    let image = h.render().expect("the window drawn (this needs graphics, see the top of this file)");
    let image = match crop {
        Some(r) => {
            let (x, y) = (r.left().max(0.0) as u32, r.top().max(0.0) as u32);
            let (w, hgt) = ((r.width() as u32).min(image.width().saturating_sub(x)), (r.height() as u32).min(image.height().saturating_sub(y)));
            image::imageops::crop_imm(&image, x, y, w, hgt).to_image()
        }
        None => image,
    };
    let file = screens_dir().join(format!("{name}.png"));
    image.save(&file).unwrap();
    eprintln!("wrote {} ({}×{})", file.display(), image.width(), image.height());
}

/// Where the control with this name is; of several, the one `pick` likes best (the smallest it gives).
fn rect_of(h: &Harness<'_, CircuitApp>, label: &str, pick: impl Fn(egui::Rect) -> f32) -> egui::Rect {
    let mut all: Vec<egui::Rect> = h.query_all_by_label(label).map(|n| n.rect()).collect();
    assert!(!all.is_empty(), "nothing is named {label:?}");
    all.sort_by(|a, b| pick(*a).total_cmp(&pick(*b)));
    all[0]
}

fn try_rect_of(h: &Harness<'_, CircuitApp>, label: &str, pick: impl Fn(egui::Rect) -> f32) -> Option<egui::Rect> {
    let mut all: Vec<egui::Rect> = h.query_all_by_label(label).map(|n| n.rect()).collect();
    if all.is_empty() {
        return None;
    }
    all.sort_by(|a, b| pick(*a).total_cmp(&pick(*b)));
    Some(all[0])
}

#[test]
#[ignore]
fn docs_screenshots() {
    // 1–5. Hero (clean 0-problem Ping Bot with Send Message selected), Run,
    // Command Palette, Plugins menu, and Block Counter panel.
    {
        let mut h = window("hero");
        h.state_mut().ed.selected = Some(("count-command".into(), "3".into()));
        h.state_mut().ed.multi = ["3".into()].into_iter().collect();
        save(&mut h, "hero", None);

        let run = h.state().ed.ui_rects.get("run").or_else(|| h.state().ed.ui_rects_before.get("run")).copied().expect("the Run button");
        h.state_mut().shot_marks = vec![(run, 1)];
        save(&mut h, "run", Some(egui::Rect::from_min_size(egui::pos2(1440.0 - 680.0, 0.0), egui::vec2(680.0, 110.0))));
        h.state_mut().shot_marks.clear();

        h.state_mut().palette = Some(Default::default());
        h.run_steps(6);
        save(&mut h, "command-palette", None);
        h.state_mut().palette = None;
        h.run_steps(4);

        let menu = rect_of(&h, "Plugins", |r| r.top());
        h.query_all_by_label("Plugins").find(|n| n.rect() == menu).unwrap().click();
        h.run_steps(6);
        let command = rect_of(&h, "Count all blocks", |r| r.top());
        let panel = rect_of(&h, "Block Counter panel", |r| r.top());
        h.state_mut().shot_marks = vec![(command, 1), (panel, 2)];
        save(&mut h, "plugins-menu", Some(egui::Rect::from_min_size(egui::pos2((menu.left() - 110.0).max(0.0), 0.0), egui::vec2(520.0, 320.0))));
        h.state_mut().shot_marks.clear();
        h.key_press(egui::Key::Escape);
        h.run_steps(4);

        // Open Block Counter panel docked on the right and crop cleanly to the whole right column.
        let tab = Tab::Plugin("block.counter".into(), "counts".into());
        h.state_mut().set_panel_open(tab, true);
        h.run_steps(8);
        let panel_mark = try_rect_of(&h, "Block Counter", |r| -r.left())
            .unwrap_or(egui::Rect::from_min_size(egui::pos2(1240.0, 38.0), egui::vec2(140.0, 26.0)));
        h.state_mut().shot_marks = vec![(panel_mark, 1)];
        save(&mut h, "block-counter-panel", Some(egui::Rect::from_min_size(egui::pos2(1110.0, 0.0), egui::vec2(330.0, 464.0))));
        h.state_mut().shot_marks.clear();
    }

    tutorial_canvases();
    tutorial_pickers();
    new_project();
    bot_settings_and_databases();
    slash_commands_shot();
    translate_shot();
    builder_shots();
    live_session_shots();
    remote_console_shot();
    git_sync_shot();
    try_zone_shot();
    ai_agents_shot();
    stored_data_shot();
    start_window_shot();
}

fn tutorial_canvases() {
    let mut h = window("canvases");
    close_tabs(&mut h.state_mut().dock, |t| matches!(t, Tab::Inspector | Tab::Console | Tab::Problems));
    h.state_mut().ed.prefs.side_shown = None;
    h.state_mut().ed.actions.push(Action::OpenWorkspace("ping-command".into()));
    h.run_steps(10);
    if let Some(view) = h.state_mut().ed.views.get_mut("ping-command") {
        view.offset = egui::vec2(40.0, 40.0);
        view.zoom = 1.0;
    }
    h.run_steps(6);
    let canvas_crop = egui::Rect::from_min_size(egui::pos2(54.0, 74.0), egui::vec2(780.0, 440.0));
    h.state_mut().shot_marks = vec![
        (egui::Rect::from_min_size(egui::pos2(222.0, 232.0), egui::vec2(142.0, 25.0)), 1),
        (egui::Rect::from_min_size(egui::pos2(360.0, 191.0), egui::vec2(106.0, 22.0)), 2),
        (egui::Rect::from_min_size(egui::pos2(378.0, 234.0), egui::vec2(90.0, 50.0)), 3),
        (egui::Rect::from_min_size(egui::pos2(478.0, 350.0), egui::vec2(236.0, 86.0)), 4),
    ];
    save(&mut h, "ping-blocks", Some(canvas_crop));
    h.state_mut().shot_marks.clear();

    h.state_mut().ed.actions.push(Action::OpenWorkspace("count-command".into()));
    h.run_steps(10);
    if let Some(view) = h.state_mut().ed.views.get_mut("count-command") {
        view.offset = egui::vec2(40.0, 20.0);
        view.zoom = 0.92;
    }
    h.run_steps(6);
    let count_crop = egui::Rect::from_min_size(egui::pos2(54.0, 74.0), egui::vec2(1010.0, 520.0));
    h.state_mut().shot_marks = vec![
        (egui::Rect::from_min_size(egui::pos2(342.0, 296.0), egui::vec2(94.0, 38.0)), 1),
        (egui::Rect::from_min_size(egui::pos2(444.0, 348.0), egui::vec2(192.0, 34.0)), 2),
        (egui::Rect::from_min_size(egui::pos2(640.0, 424.0), egui::vec2(88.0, 62.0)), 3),
        (egui::Rect::from_min_size(egui::pos2(736.0, 376.0), egui::vec2(198.0, 78.0)), 4),
    ];
    save(&mut h, "count-blocks", Some(count_crop));
    h.state_mut().shot_marks.clear();
}

fn tutorial_pickers() {
    let mut h = window("pickers");
    h.state_mut().ed.picker = Some(picker::Picker::new("ping-command", egui::pos2(320.0, 120.0), egui::pos2(300.0, 120.0), None));
    if let Some(p) = &mut h.state_mut().ed.picker {
        p.query = "slash".into();
    }
    h.run_steps(8);
    let crop = egui::Rect::from_min_size(egui::pos2(314.0, 108.0), egui::vec2(760.0, 512.0));
    let search_mark = egui::Rect::from_min_size(egui::pos2(332.0, 128.0), egui::vec2(636.0, 28.0));
    let row_mark = egui::Rect::from_min_size(egui::pos2(332.0, 204.0), egui::vec2(326.0, 28.0));
    h.state_mut().shot_marks = vec![(search_mark, 1), (row_mark, 2)];
    save(&mut h, "block-picker", Some(crop));

    if let Some(p) = &mut h.state_mut().ed.picker {
        p.query = "greet".into();
    }
    h.run_steps(8);
    save(&mut h, "greeting-picker", Some(crop));
    h.state_mut().shot_marks.clear();
}

fn bot_settings_and_databases() {
    let mut h = window("bot-settings");
    close_tabs(&mut h.state_mut().dock, |t| matches!(t, Tab::Inspector | Tab::Console | Tab::Problems));
    h.state_mut().ed.prefs.side_shown = None;
    {
        let app = h.state_mut();
        app.bot.open_settings(&mut app.ed);
        app.sync_dialog_tabs();
        app.dock.focus(&Tab::BotSettings);
    }
    h.run_steps(10);

    let save_btn = rect_of(&h, "Save and close", |r| r.top());
    // Frame the Bot token input box directly below the "Bot token *" description.
    let token_box = egui::Rect::from_min_size(egui::pos2(260.0, 214.0), egui::vec2(385.0, 32.0));
    h.state_mut().shot_marks = vec![(token_box, 1), (save_btn, 2)];
    save(&mut h, "bot-settings", Some(egui::Rect::from_min_size(egui::pos2(44.0, 32.0), egui::vec2(1020.0, 620.0))));
    h.state_mut().shot_marks.clear();

    if let Some(draft) = &mut h.state_mut().bot.settings {
        draft.select_page("xc:databases");
    }
    h.run_steps(8);
    save(&mut h, "databases", Some(egui::Rect::from_min_size(egui::pos2(44.0, 32.0), egui::vec2(1060.0, 740.0))));
}

fn slash_commands_shot() {
    let mut h = window("slash-commands");
    close_tabs(&mut h.state_mut().dock, |t| matches!(t, Tab::Inspector | Tab::Console | Tab::Problems));
    h.state_mut().ed.prefs.side_shown = None;
    crate::builders::slash::open(&mut h.state_mut().ed);
    h.state_mut().sync_dialog_tabs();
    h.state_mut().dock.focus(&Tab::SlashCommands);
    h.run_steps(10);
    let new_btn = try_rect_of(&h, "+ New command", |r| r.top());
    let save_btn = try_rect_of(&h, "Save and close", |r| r.top());
    let name_and_desc = egui::Rect::from_min_size(egui::pos2(368.0, 260.0), egui::vec2(604.0, 34.0));
    let mut ms = Vec::new();
    if let Some(r) = new_btn {
        ms.push((r, 1));
    }
    ms.push((name_and_desc, 2));
    if let Some(r) = save_btn {
        ms.push((r, 3));
    }
    h.state_mut().shot_marks = ms;
    save(&mut h, "slash-commands", None);
    h.state_mut().shot_marks.clear();
}

fn translate_shot() {
    let mut h = window("translate");
    close_tabs(&mut h.state_mut().dock, |t| matches!(t, Tab::Inspector | Tab::Console | Tab::Problems));
    h.state_mut().ed.prefs.side_shown = None;
    h.state_mut().open_settings();
    h.run_steps(10);
    if let Some(btn) = try_rect_of(&h, "Create a translation…", |r| r.top()) {
        h.state_mut().shot_marks = vec![(btn, 1)];
    }
    save(&mut h, "translate", Some(egui::Rect::from_min_size(egui::pos2(44.0, 32.0), egui::vec2(1040.0, 620.0))));
    h.state_mut().shot_marks.clear();
}

fn builder_shots() {
    let cases = [
        ("embed-builder", "welcome-embed", BuilderKind::Embed, "2", "embed"),
        ("layout-builder", "tickets", BuilderKind::Layout, "3", "layout"),
        ("modal-builder", "bug-modal", BuilderKind::Modal, "4", "form"),
        ("canvas-builder", "rank-card", BuilderKind::Canvas, "5", "canvas"),
    ];
    for (file, ws, kind, node, field) in cases {
        let mut h = window_with(file, showcase_project);
        close_tabs(&mut h.state_mut().dock, |t| matches!(t, Tab::Inspector | Tab::Console | Tab::Problems));
        h.state_mut().ed.prefs.side_shown = None;
        let id = crate::builders::open_for(&mut h.state_mut().ed, kind, ws, node, field).unwrap();
        h.state_mut().sync_dialog_tabs();
        h.state_mut().dock.focus(&Tab::Builder(kind, id));
        h.run_steps(10);
        h.state_mut().ed.bot_profile.shown = Some(crate::bot::profile::BotProfile { name: "Ping Bot".into(), avatar: None });
        save(&mut h, file, None);
    }
}

fn live_session_shots() {
    // 1. Host Live Session tab (role presets, Lock/Pause, pending access request, Activity Log).
    {
        let mut h = window("live-session");
        close_tabs(&mut h.state_mut().dock, |t| matches!(t, Tab::Inspector | Tab::Console | Tab::Problems));
        let app = h.state_mut();
        // Open Live session as a full center tab so every section (Guests, Roles, Requests, Activity Log) is visible.
        app.ed.prefs.activity.retain(|k| k != "live");
        app.bot.live.populate_demo_for_shots(&mut app.ed);
        app.sync_dialog_tabs();
        open_center(&mut app.dock, Tab::Live);
        app.dock.focus(&Tab::Live);
        h.run_steps(10);
        save(&mut h, "live-session", None);
    }

    // 2. Live Session on the Canvas (colored peer pointers, selected outlines, edit highlight badge, sidebar dots).
    {
        let mut h = window("live-canvas");
        let app = h.state_mut();
        app.bot.live.populate_demo_for_shots(&mut app.ed);
        app.bot.live.open = false;
        h.run_steps(6);
        let app = h.state_mut();
        app.bot.live.populate_demo_for_shots(&mut app.ed);
        app.bot.live.open = false;
        save(&mut h, "live-canvas", None);
    }
}

fn remote_console_shot() {
    let mut h = window("remote-console");
    close_tabs(&mut h.state_mut().dock, |t| matches!(t, Tab::Inspector));
    let app = h.state_mut();
    app.bot.hosting.populate_demo_for_shots(&mut app.ed);
    app.sync_dialog_tabs();
    app.dock.focus(&Tab::Hosting);
    h.run_steps(10);
    save(&mut h, "remote-console", None);
}

fn git_sync_shot() {
    let mut h = window("git-sync");
    close_tabs(&mut h.state_mut().dock, |t| matches!(t, Tab::Inspector | Tab::Console | Tab::Problems));
    let app = h.state_mut();
    app.bot.git.populate_demo_for_shots(&app.ed);
    app.ed.prefs.side_shown = Some("git".into());
    app.sync_dialog_tabs();
    app.dock.focus(&Tab::GitSettings);
    h.run_steps(10);
    save(&mut h, "git-sync", None);
}

fn try_zone_shot() {
    let mut h = window_with("try-zone", showcase_project);
    close_tabs(&mut h.state_mut().dock, |t| matches!(t, Tab::Inspector | Tab::Console | Tab::Problems));
    h.state_mut().ed.prefs.side_shown = None;
    h.state_mut().ed.actions.push(Action::OpenWorkspace("safe-fetch".into()));
    h.run_steps(10);
    if let Some(view) = h.state_mut().ed.views.get_mut("safe-fetch") {
        view.offset = egui::vec2(24.0, 30.0);
        view.zoom = 0.85;
    }
    h.run_steps(6);
    save(&mut h, "try-zone", Some(egui::Rect::from_min_size(egui::pos2(54.0, 74.0), egui::vec2(1260.0, 590.0))));
}

fn ai_agents_shot() {
    let mut h = window("ai-agents");
    close_tabs(&mut h.state_mut().dock, |t| matches!(t, Tab::Inspector | Tab::Problems));
    let tab = Tab::Plugin("xc.agents".into(), "agents".into());
    h.state_mut().set_panel_open(tab.clone(), true);
    h.state_mut().dock.focus(&tab);
    h.run_steps(12);
    save(&mut h, "ai-agents", None);
}

fn stored_data_shot() {
    let mut h = window("stored-data");
    h.state_mut().ed.prefs.side_shown = Some("stored-data".into());
    h.run_steps(10);
    save(&mut h, "stored-data", Some(egui::Rect::from_min_size(egui::pos2(0.0, 32.0), egui::vec2(380.0, 680.0))));
}

fn start_window_shot() {
    let tmp = std::env::temp_dir().join(format!("xc-shots-start-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let p1 = tmp.join("Ping Bot");
    let p2 = tmp.join("Community Tickets");
    let p3 = tmp.join("Fluxer Moderation");
    ping_bot(&p1);
    let _ = Project::create(&p2, "Community Tickets", "discord-bot");
    let _ = Project::create(&p3, "Fluxer Moderation", "fluxer-bot");

    let mut ed = Editor::new(vec![plugins_dir()], Some("graphite")).unwrap();
    ed.examples_dir = Some(examples_dir());
    ed.prefs.language = crate::i18n::ENGLISH.into();
    ed.prefs.setup_done = true;
    ed.prefs.recent_projects = vec![p1.display().to_string(), p2.display().to_string(), p3.display().to_string()];
    ed.apply_language();
    ed.restyle();
    let bundled = Some(plugins_dir());
    let mut h = Harness::builder().with_size(egui::vec2(960.0, 640.0)).with_pixels_per_point(1.0).wgpu().build_eframe(move |cc| {
        egui_extras::install_image_loaders(&cc.egui_ctx);
        let _ = crate::ui::fonts::install_with(&cc.egui_ctx, None);
        ed.theme.apply(&cc.egui_ctx);
        CircuitApp::with_editor(cc, ed, default_layout(), bundled)
    });
    h.run_steps(12);
    save(&mut h, "start-window", None);
}

/// Draws the marks over a picture's contents: an orange frame around what
/// a tutorial points at, and its number in a circle at the frame's corner.
pub(super) fn marks(ctx: &egui::Context, list: &[(egui::Rect, u8)]) {
    let mark = egui::Color32::from_rgb(0xFF, 0xA5, 0x1F);
    let painter = ctx.layer_painter(egui::LayerId::new(egui::Order::Debug, egui::Id::unique("shot-marks")));
    for (rect, number) in list {
        let frame = rect.expand(3.0);
        painter.rect_stroke(frame, 5.0, egui::Stroke::new(3.0, mark), egui::StrokeKind::Outside);
        // The number at the frame's top left corner; at the very top of the
        // picture, where that would be cut off, at its bottom left one.
        let at = if frame.top() < 16.0 { frame.left_bottom() + egui::vec2(-2.0, 2.0) } else { frame.left_top() + egui::vec2(-2.0, -2.0) };
        painter.circle_filled(at, 12.0, mark);
        painter.circle_stroke(at, 12.0, egui::Stroke::new(1.5, egui::Color32::from_rgb(0x4A, 0x2C, 0x00)));
        painter.text(at, egui::Align2::CENTER_CENTER, number.to_string(), crate::ui::fonts::bold(14.0), egui::Color32::from_rgb(0x2A, 0x18, 0x00));
    }
}

/// The New Project tab (with its sticky top header and starter gallery) as the
/// tutorial fills it in.
fn new_project() {
    use crate::pages::new_project::{NewProject, WINDOW, content, templates};
    let ed = Editor::new(vec![plugins_dir()], Some("graphite")).unwrap();
    let theme = ed.theme.clone();
    let starters = templates(Some(&examples_dir()), &ed.reg);
    let mut state = NewProject::new(&ed.reg, PathBuf::from(r"C:\Users\You\Documents\XC Circuit"));
    state.name = "Ping Bot".into();
    let shown: std::rc::Rc<std::cell::RefCell<Vec<(egui::Rect, u8)>>> = Default::default();
    let to_draw = shown.clone();
    let mut ready = false;
    let mut h = Harness::builder().with_size(WINDOW).with_pixels_per_point(1.0).wgpu().build_ui(move |ui| {
        if !ready {
            ready = true;
            egui_extras::install_image_loaders(ui.ctx());
            let _ = crate::ui::fonts::install_with(ui.ctx(), None);
            theme.apply(ui.ctx());
        }
        state.as_if_the_folder_is_free();
        content(ui, &theme, &mut state, &ed.reg, &starters);
        marks(ui.ctx(), &to_draw.borrow());
    });
    h.run_steps(8);
    let create = h.get_by_label("Create").rect();
    let kind = h.query_all_by_label("Discord Bot").map(|n| n.rect()).min_by(|a, b| a.left().total_cmp(&b.left())).expect("the kinds of project");
    let empty = h.query_all_by_label("Empty project").map(|n| n.rect()).next().expect("the empty starter");
    let name = h.query_all_by_label("Name").map(|n| n.rect()).max_by(|a, b| a.width().total_cmp(&b.width())).expect("the name's field");
    *shown.borrow_mut() = vec![(kind, 1), (name, 2), (empty, 3), (create, 4)];
    h.run_steps(4);
    let image = h.render().expect("the window drawn");
    let file = screens_dir().join("new-project.png");
    image.save(&file).unwrap();
    eprintln!("wrote {}", file.display());
}
