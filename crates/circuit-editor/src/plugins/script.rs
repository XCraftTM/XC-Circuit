//! egui panel and overlay adapter for JavaScript editor plugins.
//!
//! All QuickJS sandboxing lives in `circuit_plugins::editor_script`; this
//! module renders the returned [`Item`] trees with the editor's UI kit and
//! wires plugin audio playback to `crate::plugins::sound`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use circuit_plugins::editor_script::{
    self, EditorScript, Item, OVERLAY_EVERY, plugin_file,
};
pub use circuit_plugins::editor_script::{SandboxCall, dispatch_host_call, eval_agent_script};
use eframe::egui::{self, RichText, vec2};
use serde_json::{Value, json};

use crate::plugins::api::{self, BotEvent, Command, Host, PanelInfo, PluginObject, Problem};

/// The icon set, as the app last published it (for a note's icon).
fn icon_set(ui: &egui::Ui) -> Arc<HashMap<String, PathBuf>> {
    ui.ctx().data(|d| d.get_temp(egui::Id::unique(crate::ui::kit::KIT_ICONS))).unwrap_or_default()
}

pub struct ScriptPlugin(EditorScript);

/// Loads a plugin's script. Also returns every file it read, to reload it
/// when one of them changes (even when loading failed).
pub fn load(name: &str, dir: &Path, script: &str) -> (Result<ScriptPlugin, String>, Vec<PathBuf>) {
    let (res, files) = editor_script::load(name, dir, script, crate::plugins::sound::play);
    (res.map(ScriptPlugin), files)
}

impl PluginObject for ScriptPlugin {
    fn commands(&self) -> Result<Vec<Command>, String> {
        Ok(self.0.commands())
    }

    fn run_command(&mut self, id: &str, host: &mut dyn Host) -> Result<(), String> {
        self.0.run_command(id, host);
        Ok(())
    }

    fn panels(&self) -> Result<Vec<PanelInfo>, String> {
        Ok(self.0.panels())
    }

    fn panel_ui(&mut self, id: &str, ui: &mut egui::Ui, host: &mut dyn Host) -> Result<(), String> {
        let name = self.0.name().to_string();
        let root = self.0.root().to_path_buf();
        let (view, repaint_after) = self.0.ensure_panel_view(id, host);
        if let Some(wait) = repaint_after {
            ui.ctx().request_repaint_after(wait);
        }

        let mut events = Vec::new();
        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            egui::Frame::new().inner_margin(12).show(ui, |ui| {
                ui.set_width(ui.available_width());
                if let Some(e) = &view.error {
                    ui.label(RichText::new(tf!("{plugin} couldn't draw this panel", plugin = name)).strong().color(ui.visuals().error_fg_color));
                    ui.add(egui::Label::new(RichText::new(e).monospace().size(11.5)).wrap());
                    ui.label(RichText::new(t!("Fix the script and save it: the plugin reloads by itself.")).weak());
                    ui.add_space(10.0);
                }
                let theme = crate::ui::kit::theme_of(ui);
                draw(ui, &theme, &mut view.items, &root, &mut Vec::new(), &mut events);
            });
        });
        if !events.is_empty() {
            self.0.dispatch_panel_events(id, events, host);
            ui.ctx().request_repaint();
        }
        Ok(())
    }

    fn check(&mut self, host: &mut dyn Host) -> Result<Vec<Problem>, String> {
        Ok(self.0.check(host))
    }

    fn on_bot_event(&mut self, event: &BotEvent, host: &mut dyn Host) -> Result<(), String> {
        self.0.on_bot_event(event, host);
        Ok(())
    }

    fn on_save(&mut self, host: &mut dyn Host) -> Result<(), String> {
        self.0.on_save(host);
        Ok(())
    }

    fn tick(&mut self, host: &mut dyn Host) -> Result<Option<Duration>, String> {
        Ok(self.0.tick(host, t!("timer (stopped)")))
    }

    fn tools(&self) -> Vec<api::Tool> {
        self.0.tools()
    }

    fn call_tool(&mut self, name: &str, args: &Value, host: &mut dyn Host) -> Result<Value, String> {
        self.0.call_tool(name, args, host)
    }

    fn overlay_ui(&mut self, ctx: &egui::Context, host: &mut dyn Host) -> Result<(), String> {
        let screen = ctx.content_rect();
        self.0.set_screen(screen.width(), screen.height());
        let overlays = self.0.overlays().to_vec();
        let root = self.0.root().to_path_buf();
        let name = self.0.name().to_string();
        for o in overlays {
            let size = vec2(o.width.max(8.0), o.height.max(8.0));
            let start = egui::pos2(
                if o.x < 0.0 { screen.right() + o.x - size.x } else { screen.left() + o.x },
                if o.y < 0.0 { screen.bottom() + o.y - size.y } else { screen.top() + o.y },
            );
            let at = self.0.overlay_pos(&o.id).map(|p| egui::pos2(p[0], p[1])).unwrap_or(start);
            // Always fully on screen, also after the window got smaller.
            let at = egui::pos2(
                at.x.clamp(screen.left(), (screen.right() - size.x).max(screen.left())),
                at.y.clamp(screen.top(), (screen.bottom() - size.y).max(screen.top())),
            );
            let view = self.0.ensure_overlay_view(&o.id, host);
            ctx.request_repaint_after(OVERLAY_EVERY);

            let mut events = Vec::new();
            let mut moved: Option<egui::Pos2> = None;
            let mut clicked = false;
            egui::Area::new(egui::Id::unique(("xc-overlay", &name, &o.id))).order(egui::Order::Foreground).fixed_pos(at).show(ctx, |ui| {
                let (rect, bg) = ui.allocate_exact_size(size, egui::Sense::click_and_drag());
                if o.frame {
                    let v = ui.visuals();
                    ui.painter().rect(rect, 10.0, v.window_fill, v.window_stroke, egui::StrokeKind::Inside);
                }
                let inner = if o.frame { rect.shrink(10.0) } else { rect };
                let mut child = ui.new_child(egui::UiBuilder::new().max_rect(inner).layout(egui::Layout::top_down(egui::Align::Min)));
                if let Some(e) = &view.error {
                    child.add(egui::Label::new(RichText::new(format!("{name}: {e}")).small().color(child.visuals().error_fg_color)).wrap());
                }
                let theme = crate::ui::kit::theme_of(&child);
                draw(&mut child, &theme, &mut view.items, &root, &mut Vec::new(), &mut events);
                if o.draggable && bg.hovered() {
                    ui.ctx().set_cursor_icon(if bg.dragged() { egui::CursorIcon::Grabbing } else { egui::CursorIcon::Grab });
                }
                if o.draggable && bg.dragged() {
                    moved = Some(at + bg.drag_delta());
                }
                clicked = o.click && bg.clicked();
            });
            if let Some(p) = moved {
                self.0.set_overlay_pos(&o.id, [p.x, p.y]);
            }
            if clicked {
                events.push((usize::MAX, Value::Null));
            }
            if !events.is_empty() {
                self.0.dispatch_overlay_events(&o.id, events, host);
                ctx.request_repaint();
            }
        }
        Ok(())
    }
}

/// A colour by name (`accent`, `success`, `warning`, `error`, `muted`) or `#rrggbb`.
fn color(ui: &egui::Ui, name: &str) -> Option<egui::Color32> {
    let v = ui.visuals();
    Some(match name {
        "accent" => v.hyperlink_color,
        "success" => egui::Color32::from_rgb(87, 186, 112),
        "warning" | "warn" => v.warn_fg_color,
        "error" => v.error_fg_color,
        "muted" => v.weak_text_color(),
        hex => egui::Color32::from_hex(hex).ok()?,
    })
}

fn stat(ui: &mut egui::Ui, label: &str, value: &str) {
    ui.vertical(|ui| {
        ui.label(RichText::new(value).size(22.0).strong());
        ui.label(RichText::new(label).size(11.0).weak());
    });
}

/// Draws a panel's items. Clicks and edits land in `events` as (handler, value).
/// Drawn with the UI kit, so a plugin's panel looks like the rest of the app.
fn draw(ui: &mut egui::Ui, theme: &crate::ui::theme::Theme, items: &mut [Item], root: &Path, path: &mut Vec<usize>, events: &mut Vec<(usize, Value)>) {
    use crate::ui::kit;
    for (i, item) in items.iter_mut().enumerate() {
        path.push(i);
        let id = ui.scope_id().with(("xc-script-item", path.as_slice()));
        match item {
            Item::Heading { text } => {
                ui.label(RichText::new(text.as_str()).size(15.0).strong().color(theme.text));
            }
            Item::Text { text, muted, mono, bold, size, color: c } => {
                let mut rt = RichText::new(text.as_str()).size(size.unwrap_or(12.5)).color(if *muted { theme.text_muted } else { theme.text });
                if *mono {
                    rt = rt.monospace();
                }
                if *bold {
                    rt = rt.strong();
                }
                if let Some(c) = c.as_deref().and_then(|c| color(ui, c)) {
                    rt = rt.color(c);
                }
                ui.add(egui::Label::new(rt).wrap());
            }
            Item::Stat { label, value } => stat(ui, label, value),
            Item::Separator => {
                ui.separator();
            }
            Item::Space { size } => ui.add_space(size.clamp(0.0, 200.0)),
            Item::Button { text, on, primary, tooltip } => {
                let mut r = ui.add_enabled_ui(on.is_some(), |ui| if *primary { kit::primary_button(ui, theme, text.as_str()) } else { kit::button(ui, theme, text.as_str()) }).inner;
                if let Some(t) = tooltip {
                    r = r.on_hover_text(t.as_str());
                }
                if r.clicked()
                    && let Some(h) = on
                {
                    events.push((*h, Value::Null));
                }
            }
            Item::Link { text, on, tooltip } => {
                let mut r = ui.link(text.as_str());
                if let Some(t) = tooltip {
                    r = r.on_hover_text(t.as_str());
                }
                if r.clicked()
                    && let Some(h) = on
                {
                    events.push((*h, Value::Null));
                }
            }
            Item::Checkbox { text, value, on } => {
                if ui.add_enabled_ui(on.is_some(), |ui| kit::checkbox(ui, theme, value, text.as_str())).inner.changed()
                    && let Some(h) = on
                {
                    events.push((*h, json!(*value)));
                }
            }
            Item::Input { value, on, hint, multiline, key } => {
                let id = key.as_ref().map_or(id, |k| ui.scope_id().with(("xc-script-input", k.as_str())));
                let r = ui
                    .add_enabled_ui(on.is_some(), |ui| {
                        if *multiline {
                            ui.add(kit::TextArea::new(id, value).hint(hint.as_str()).rows(4))
                        } else {
                            ui.push_id(id, |ui| ui.add(kit::TextLine::new(value).hint(hint.as_str()))).inner
                        }
                    })
                    .inner;
                if r.changed()
                    && let Some(h) = on
                {
                    events.push((*h, json!(value)));
                }
            }
            Item::Image { file, width, height, tint } => {
                let size = vec2(width.unwrap_or(64.0), height.unwrap_or(width.unwrap_or(64.0)));
                match plugin_file(root, file) {
                    Some(p) => {
                        let mut image = egui::Image::from_uri(crate::editor::file_uri(&p)).fit_to_exact_size(size);
                        if let Some(c) = tint.as_deref().and_then(|c| color(ui, c)) {
                            image = image.tint(c);
                        }
                        ui.add(image);
                    }
                    None => {
                        ui.label(RichText::new(format!("No image {file}")).small().color(ui.visuals().error_fg_color));
                    }
                }
            }
            Item::Progress { value, text } => {
                let mut bar = egui::ProgressBar::new(value.clamp(0.0, 1.0));
                if !text.is_empty() {
                    bar = bar.text(text.as_str());
                }
                ui.add(bar);
            }
            Item::Row { items } => {
                ui.horizontal_wrapped(|ui| {
                    if items.iter().all(|i| matches!(i, Item::Stat { .. })) {
                        ui.spacing_mut().item_spacing.x = 22.0;
                    }
                    draw(ui, theme, items, root, path, events);
                });
            }
            Item::Toggle { text, value, on } => {
                let changed = kit::line(ui, |ui| {
                    let c = ui.add_enabled_ui(on.is_some(), |ui| kit::toggle(ui, value, theme).accessible_name(text.as_str())).inner.changed();
                    ui.label(RichText::new(text.as_str()).color(theme.text));
                    c
                });
                if changed && let Some(h) = on {
                    events.push((*h, json!(*value)));
                }
            }
            Item::Select { value, choices, on, width } => {
                if ui.add_enabled_ui(on.is_some(), |ui| kit::select(ui, id, *width, value, choices)).inner
                    && let Some(h) = on
                {
                    events.push((*h, json!(value)));
                }
            }
            Item::Number { value, on, min, max, step, suffix } => {
                let mut n = kit::Number::new(value).suffix(suffix.as_str()).speed(step.unwrap_or(1.0));
                if min.is_some() || max.is_some() {
                    n = n.range(min.unwrap_or(f64::MIN)..=max.unwrap_or(f64::MAX));
                }
                let r = ui.add_enabled_ui(on.is_some(), |ui| n.show(ui, theme)).inner;
                if r.changed() && let Some(h) = on {
                    events.push((*h, json!(*value)));
                }
            }
            Item::Slider { value, min, max, on, step, suffix } => {
                let mut s = kit::Slider::new(value, *min..=(*max).max(*min)).suffix(suffix.as_str());
                if let Some(st) = step {
                    s = s.step(*st);
                }
                if ui.add_enabled_ui(on.is_some(), |ui| s.show(ui, theme)).inner && let Some(h) = on {
                    events.push((*h, json!(*value)));
                }
            }
            Item::Color { value, on } => {
                if ui.add_enabled_ui(on.is_some(), |ui| kit::color(ui, theme, id, value)).inner && let Some(h) = on {
                    events.push((*h, json!(value)));
                }
            }
            Item::Note { text, title, tone } => {
                let icons = icon_set(ui);
                kit::note(ui, &icons, theme, tone, title, text);
            }
            Item::Section { text, items, open } => {
                // Unindented: egui's indent guide reads as a broken line here.
                egui::CollapsingHeader::new(RichText::new(text.as_str()).strong()).id_salt(id).default_open(*open).show_unindented(ui, |ui| {
                    ui.add_space(2.0);
                    draw(ui, theme, items, root, path, events);
                    ui.add_space(6.0);
                });
            }
        }
        path.pop();
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use circuit_plugins::editor_script::{QUICK, SLOW};

    use super::*;

    /// A project in memory.
    #[derive(Default)]
    struct FakeHost {
        workspaces: BTreeMap<String, Value>,
        data: BTreeMap<String, String>,
        storage: BTreeMap<String, String>,
        log: Vec<(api::Level, String)>,
        revealed: Vec<(String, String)>,
        ran: Vec<String>,
        by_user: Vec<bool>,
    }

    impl Host for FakeHost {
        fn project_name(&self) -> Option<String> { Some("Test".into()) }
        fn project_root(&self) -> Option<PathBuf> { None }
        fn workspaces(&self) -> Vec<api::WorkspaceInfo> {
            self.workspaces.iter().map(|(k, w)| api::WorkspaceInfo { key: k.clone(), name: w["name"].as_str().unwrap_or_default().into() }).collect()
        }
        fn workspace_json(&self, key: &str) -> Option<String> { self.workspaces.get(key).map(Value::to_string) }
        fn set_workspace_json(&mut self, key: &str, json: &str) -> Result<(), String> {
            self.workspaces.insert(key.into(), serde_json::from_str(json).map_err(|e| e.to_string())?);
            Ok(())
        }
        fn active_workspace(&self) -> Option<String> { Some("main".into()) }
        fn selection(&self) -> Vec<String> { vec!["b".into()] }
        fn reveal(&mut self, workspace: &str, node: &str, _zoom: Option<f32>) { self.revealed.push((workspace.into(), node.into())); }
        fn block_name(&self, block: &str) -> Option<String> { (block == "core.log").then(|| "Log".into()) }
        fn project_data(&self, key: &str) -> Option<String> { self.data.get(key).cloned() }
        fn set_project_data(&mut self, key: &str, json: &str) -> Result<(), String> {
            self.data.insert(key.into(), json.into());
            Ok(())
        }
        fn log(&mut self, level: api::Level, text: &str) { self.log.push((level, text.into())); }
        fn run_command(&mut self, id: &str, by_user: bool) -> Result<(), String> {
            self.ran.push(id.into());
            self.by_user.push(by_user);
            Ok(())
        }
        fn bot_running(&self) -> bool { false }
        fn storage_get(&self, key: &str) -> Option<String> { self.storage.get(key).cloned() }
        fn storage_set(&mut self, key: &str, value: &str) { self.storage.insert(key.into(), value.into()); }
    }

    fn host() -> FakeHost {
        let mut h = FakeHost::default();
        h.workspaces.insert(
            "main".into(),
            json!({ "name": "Main", "nodes": { "a": { "block": "core.on_start@1", "at": [0, 0] }, "b": { "block": "core.log@1", "at": [0, 0], "values": { "message": "TODO say hi" } } }, "links": ["a.next > b.in"] }),
        );
        h
    }

    fn plugin_dir(files: &[(&str, &str)]) -> PathBuf {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("xc-script-test-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for (name, text) in files {
            let path = dir.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        dir
    }

    const SCRIPT: &str = r#"
        const util = require("./util");
        let clicks = 0;
        xc.command({ id: "t.hello", title: "Hello", run() { xc.log("hello", { from: xc.plugin.name }); xc.run("file.save"); } });
        xc.command({ id: "t.slow", title: "Slow", run() { while (true) {} } });
        xc.command({ id: "t.rename", title: "Rename", run() {
          const ws = xc.workspace("main");
          ws.name = "Renamed";
          xc.setWorkspace("main", ws);
          xc.data.set("renamed", { at: 1 });
        } });
        xc.check(() => xc.blocks().filter((b) => util.hasTodo(b)).map((b) => ({ message: `TODO in ${xc.blockName(b.type)}`, workspace: b.workspace, block: b.id })));
        xc.check(() => "plain text works too");
        xc.panel({ id: "p", title: "Panel", render(ui) {
          ui.heading(xc.project().name);
          ui.button(`Clicked ${clicks}`, () => { clicks++; xc.storage.set("clicks", clicks); });
          ui.row((ui) => { ui.stat("blocks", xc.blocks().length); ui.link("Show", () => xc.reveal("main", "b")); });
        } });
        xc.on("save", () => xc.storage.set("saved", true));
        xc.on("botEvent", (e) => { if (e.type === "block") xc.storage.set("last", e.block); });
    "#;
    const UTIL: &str = "module.exports.hasTodo = (b) => Object.values(b.values).some((v) => String(v).includes('TODO'));";

    #[test]
    fn scripts_add_commands_checks_and_panels() {
        let dir = plugin_dir(&[("editor.js", SCRIPT), ("util.js", UTIL)]);
        let (plugin, files) = load("Test Plugin", &dir, "editor.js");
        let mut p = plugin.unwrap();
        assert_eq!(files.len(), 2, "both files are watched: {files:?}");
        let commands = p.commands().unwrap();
        assert_eq!((commands[0].id.as_str(), commands[0].title.as_str()), ("t.hello", "Hello"));
        assert_eq!(p.panels().unwrap()[0].title, "Panel");

        let mut h = host();
        p.run_command("t.hello", &mut h).unwrap();
        assert_eq!(h.log[0], (api::Level::Info, r#"hello {"from":"Test Plugin"}"#.to_string()));
        assert_eq!(h.ran, vec!["file.save"]);

        p.run_command("t.slow", &mut h).unwrap();
        assert!(h.log.last().unwrap().1.contains("took too long"), "{:?}", h.log);
        p.run_command("t.rename", &mut h).unwrap();
        assert_eq!(h.workspaces["main"]["name"], "Renamed");
        assert_eq!(h.data["renamed"], r#"{"at":1}"#);

        let problems = p.check(&mut h).unwrap();
        assert_eq!(problems.len(), 2, "{problems:?}");
        assert_eq!((problems[0].message.as_str(), problems[0].node.as_deref()), ("TODO in Log", Some("b")));
        assert_eq!(problems[1].message, "plain text works too");

        assert_eq!(p.0.run(Some(&mut h), QUICK, "render", vec![json!("p")]).unwrap()[1]["text"], "Clicked 0");
        p.0.run(Some(&mut h), SLOW, "event", vec![json!("p"), json!(0), Value::Null]).unwrap();
        let items: Vec<Item> = serde_json::from_value(p.0.run(Some(&mut h), QUICK, "render", vec![json!("p")]).unwrap()).unwrap();
        assert!(matches!(&items[1], Item::Button { text, .. } if text == "Clicked 1"), "{items:?}");
        assert!(matches!(&items[2], Item::Row { items } if matches!(&items[0], Item::Stat { value, .. } if value == "2")), "{items:?}");
        assert_eq!(h.storage["clicks"], "1");
        p.0.run(Some(&mut h), SLOW, "event", vec![json!("p"), json!(1), Value::Null]).unwrap();
        assert_eq!(h.revealed, vec![("main".to_string(), "b".to_string())]);

        p.on_save(&mut h).unwrap();
        p.on_bot_event(&BotEvent::Block { workspace: "main".into(), node: "b".into(), phase: "exit".into(), ms: None, error: None }, &mut h).unwrap();
        assert_eq!((h.storage["saved"].as_str(), h.storage["last"].as_str()), ("true", "\"b\""));

        let ctx = egui::Context::default();
        ctx.run_ui(egui::RawInput::default(), |ui| p.panel_ui("p", ui, &mut h).unwrap()).textures_delta.clear();
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn timers_overlays_and_placing_blocks() {
        let dir = plugin_dir(&[
            ("editor.js", r#"
                let ticks = 0, clicks = 0;
                const every = xc.every(10, () => { ticks++; if (ticks === 3) xc.cancel(every); });
                xc.after(0, () => xc.log("after"));
                xc.overlay({ id: "o", width: 50, height: 40, x: -10, y: 10, render(ui) { ui.text(`ticks ${ticks}`); ui.image("pic.svg", { width: 20 }) }, onClick() { clicks++; xc.moveOverlay("o", 5, 6) } });
                xc.on("selection", (e) => xc.log("selected", e.blocks));
                xc.command({ id: "t.place", title: "Place", run() { xc.log(xc.addBlock("main", "core.log", { x: 10, y: 20, values: { message: "hi" } })) } });
                xc.command({ id: "t.state", title: "State", run() { xc.log(ticks, clicks, JSON.stringify(xc.overlayPosition("o"))) } });
            "#),
            ("pic.svg", "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 4 4'/>"),
        ]);
        let mut p = load("P", &dir, "editor.js").0.unwrap();
        let mut h = host();
        assert!(p.tick(&mut h).unwrap().is_some());
        for _ in 0..25 {
            std::thread::sleep(Duration::from_millis(15));
            p.tick(&mut h).unwrap();
        }
        assert!(h.log.iter().any(|l| l.1 == "after"), "{:?}", h.log);
        p.run_command("t.state", &mut h).unwrap();
        assert_eq!(h.log.last().unwrap().1, "3 0 null", "the repeating timer stopped after 3");
        assert_eq!(p.0.timer_count(), 0);

        let ctx = egui::Context::default();
        ctx.run_ui(egui::RawInput::default(), |ui| p.overlay_ui(ui.ctx(), &mut h).unwrap()).textures_delta.clear();
        let view = p.0.view("overlay:o").unwrap();
        assert!(view.error.is_none() && format!("{:?}", view.items).contains("ticks 3"), "{:?}", view.items);
        p.0.run(Some(&mut h), SLOW, "overlayClick", vec![json!("o")]).unwrap();
        p.run_command("t.state", &mut h).unwrap();
        assert_eq!(h.log.last().unwrap().1, r#"3 1 {"x":5,"y":6}"#);

        p.tick(&mut h).unwrap();
        assert!(!h.log.iter().any(|l| l.1.starts_with("selected")));

        p.run_command("t.place", &mut h).unwrap();
        assert!(h.log.last().unwrap().1.contains("can't place blocks"), "{:?}", h.log.last());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn desk_pet_example_works() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/plugins/desk-pet");
        let mut p = load("Desk Pet", &dir, "editor.js").0.unwrap();
        let mut h = host();
        assert_eq!(p.0.overlays()[0].id, "pet");
        let ctx = egui::Context::default();
        ctx.run_ui(egui::RawInput::default(), |ui| p.overlay_ui(ui.ctx(), &mut h).unwrap()).textures_delta.clear();
        let items = format!("{:?}", p.0.view("overlay:pet").unwrap().items);
        assert!(items.contains("art/pet-idle.svg"), "{items}");
        for face in ["idle", "blink", "happy", "sleep", "worried"] {
            assert!(dir.join(format!("art/pet-{face}.svg")).is_file());
        }
        p.run_command("desk-pet.come-back", &mut h).unwrap();
        assert!(p.0.overlay_pos("pet").is_some());
        assert!(h.log.iter().all(|l| l.0 != api::Level::Error), "{:?}", h.log);
    }

    #[test]
    fn demobot_example_plugin_works() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/DemoBot/plugins/demo.custom");
        let mut p = load("DemoBot custom blocks", &dir, "editor.js").0.unwrap();
        let mut h = host();
        let problems = p.check(&mut h).unwrap();
        assert_eq!(problems.len(), 1, "{problems:?}");
        assert_eq!(problems[0].message, "TODO in Log (message): TODO say hi");
        let ctx = egui::Context::default();
        ctx.run_ui(egui::RawInput::default(), |ui| p.panel_ui("notes", ui, &mut h).unwrap()).textures_delta.clear();
        let view = p.0.view("notes").unwrap();
        assert_eq!(view.error, None);
        let text = format!("{:?}", view.items);
        assert!(text.contains("Log: TODO say hi") && text.contains("Ideas, plans"), "{text}");
        p.run_command("demo.log_selection", &mut h).unwrap();
        assert_eq!(h.log.last().unwrap().1, r##"#b Log: {"message":"TODO say hi"}"##);
    }

    #[test]
    fn panels_get_the_kit_elements() {
        let script = "xc.panel({ id: 'p', title: 'P', render(ui) {
            ui.toggle('On', true, () => {});
            ui.select('b', { a: 'A', b: 'B' }, () => {});
            ui.select('x', ['x', ['y', 'Why']], () => {}, { width: 120 });
            ui.number(5, () => {}, { min: 0, max: 10, step: 0.5, suffix: ' px' });
            ui.slider(50, 0, 100, () => {}, { suffix: ' %' });
            ui.color('#00D8F0', () => {});
            ui.note('Careful', { tone: 'warning', title: 'Heads up' });
            ui.checkbox('Check', false, () => {});
            ui.button('Go', () => {}, { primary: true });
            ui.input('text', () => {}, { placeholder: 'Type' });
        } });";
        let dir = plugin_dir(&[("editor.js", script)]);
        let mut p = load("P", &dir, "editor.js").0.unwrap();
        let mut h = host();
        let ctx = egui::Context::default();
        ctx.run_ui(egui::RawInput::default(), |ui| p.panel_ui("p", ui, &mut h).unwrap()).textures_delta.clear();
        let view = p.0.view("p").unwrap();
        assert!(view.error.is_none(), "{:?}", view.error);
        let kinds: Vec<&str> = view.items.iter().map(|i| match i {
            Item::Toggle { .. } => "toggle",
            Item::Select { choices, .. } if choices.len() == 2 => "select",
            Item::Number { min: Some(_), .. } => "number",
            Item::Slider { .. } => "slider",
            Item::Color { .. } => "color",
            Item::Note { tone, .. } if tone == "warning" => "note",
            _ => "other",
        }).collect();
        assert_eq!(kinds, ["toggle", "select", "select", "number", "slider", "color", "note", "other", "other", "other"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn script_errors_say_where() {
        let dir = plugin_dir(&[("editor.js", "xc.command({ title: 'no id' });")]);
        let err = load("P", &dir, "editor.js").0.err().unwrap();
        assert!(err.contains("needs an id"), "{err}");
        let dir = plugin_dir(&[("editor.js", "xc.project();")]);
        assert!(load("P", &dir, "editor.js").0.err().unwrap().contains("not while the script loads"));
        let dir = plugin_dir(&[("editor.js", "require('../../secret.js');")]);
        assert!(load("P", &dir, "editor.js").0.err().unwrap().contains("outside the plugin's folder"));
        let dir = plugin_dir(&[("editor.js", "require('node:fs');")]);
        assert!(load("P", &dir, "editor.js").0.err().unwrap().contains("only load their own files"));
        let dir = plugin_dir(&[("editor.ts", "const n: number = 1;\nxc.check(() => { throw new Error('boom ' + n) });\nxc.panel({ id: 'p', title: 'P', render() { undefined.x } });")]);
        let mut p = load("P", &dir, "editor.ts").0.unwrap();
        let mut h = host();
        assert_eq!(p.check(&mut h).unwrap()[0].message.lines().next().unwrap(), "A check failed: boom 1");
        let ctx = egui::Context::default();
        ctx.run_ui(egui::RawInput::default(), |ui| p.panel_ui("p", ui, &mut h).unwrap()).textures_delta.clear();
        assert!(p.0.view("p").unwrap().error.as_deref().is_some_and(|e| e.contains("undefined")), "{:?}", p.0.view("p").unwrap().error);
    }
}
