//! Inline editors for field values, shared by blocks on the canvas and the inspector.

use circuit_core::{FieldDef, PinType};
use eframe::egui::{self, ComboBox, DragValue, TextEdit, Ui};
use serde_json::{Number, Value};

use crate::ui::kit;
use crate::ui::theme::Theme;

/// Whether a field can be edited inline at all (lists, objects and plugin types must be connected).
pub fn is_inline_editable(field: &FieldDef) -> bool {
    field.is_select()
        || field.is_multiselect()
        // A channel (or another value found by its id): its id, typed in.
        || field.by_id
        || matches!(field.type_name.as_str(), "color" | "textarea")
        || matches!(field.ty.required(), PinType::Text | PinType::Number | PinType::Boolean | PinType::Any | PinType::Date)
}

/// Whether a field is edited as free text (and so can be expanded on the canvas).
pub fn is_plain_text(field: &FieldDef) -> bool {
    !field.is_select() && !field.is_multiselect() && !field.by_id && field.suggest.is_none() && field.pick.is_none() && field.type_name != "color" && is_inline_editable(field) && !matches!(field.ty.required(), PinType::Boolean | PinType::Number)
}

/// The bot's servers as id fields' pick buttons see them.
#[derive(Clone, Default)]
pub struct ServersView {
    pub list: Option<std::sync::Arc<Vec<crate::bot::servers::Server>>>,
    pub busy: bool,
    pub no_token: bool,
    pub error: Option<String>,
}

const SERVERS: &str = "picker-servers";
/// Set when someone asked to read the servers again (taken by `servers_wanted_again`).
const SERVERS_AGAIN: &str = "picker-servers-again";
/// The open project's `files_root()` for `pick: "file"` dropdowns.
const FILES_ROOT: &str = "picker-files-root";
/// Cached file list for `pick: "file"` popups: `(root, read_at, files)`.
const FILES_CACHE: &str = "picker-files-cache";

/// Maximum depth and count when listing files for `pick: "file"` dropdowns.
const PICK_FILES_MAX_DEPTH: usize = 5;
const PICK_FILES_MAX_COUNT: usize = 200;

/// Whether someone asked for the servers again since the last time (and forgets it).
pub fn servers_wanted_again(ctx: &egui::Context) -> bool {
    ctx.data_mut(|d| d.remove_temp::<bool>(egui::Id::unique(SERVERS_AGAIN))).unwrap_or(false)
}

/// Puts the bot's servers where pick buttons find them.
pub fn share_servers(ctx: &egui::Context, view: ServersView) {
    ctx.data_mut(|d| d.insert_temp(egui::Id::unique(SERVERS), std::sync::Arc::new(view)));
}

pub fn servers_shared(ctx: &egui::Context) -> bool {
    ctx.data(|d| d.get_temp::<std::sync::Arc<ServersView>>(egui::Id::unique(SERVERS)).is_some())
}

/// Cached file list for `pick: "file"` popups.
#[derive(Clone)]
struct FilesCache {
    root: std::path::PathBuf,
    at: std::time::Instant,
    files: Vec<String>,
}

/// Puts the open project's files root where `pick: "file"` buttons find it.
pub fn share_files_root(ctx: &egui::Context, root: Option<std::path::PathBuf>) {
    let key = egui::Id::unique(FILES_ROOT);
    let same = ctx.data(|d| d.get_temp::<Option<std::path::PathBuf>>(key).as_ref() == Some(&root));
    if !same {
        ctx.data_mut(|d| {
            d.insert_temp(key, root);
            d.remove::<FilesCache>(egui::Id::unique(FILES_CACHE));
        });
    }
}

/// Sorted relative POSIX paths of existing non-protected user files inside `root`,
/// bounded to reasonable depth and count for `pick: "file"` dropdowns.
pub fn list_project_files(root: &std::path::Path) -> Vec<String> {
    let mut out = Vec::new();
    if !root.is_dir() {
        return out;
    }
    fn walk(root: &std::path::Path, dir: &std::path::Path, depth: usize, out: &mut Vec<String>) {
        if depth > PICK_FILES_MAX_DEPTH || out.len() >= PICK_FILES_MAX_COUNT {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = entries.filter_map(Result::ok).collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            if out.len() >= PICK_FILES_MAX_COUNT {
                break;
            }
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let path = entry.path();
            let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            if circuit_core::Project::is_protected_file(&rel, true) {
                continue;
            }
            if ft.is_dir() {
                walk(root, &path, depth + 1, out);
            } else if ft.is_file() {
                out.push(rel);
            }
        }
    }
    walk(root, root, 0, &mut out);
    out.sort();
    out
}

/// The pick button for `pick: "file"` fields: lists existing user files in the
/// project's files root while still letting the user type any new/custom path.
fn file_pick_button(ui: &mut Ui, id: egui::Id, value: &mut Value) -> bool {
    let root: Option<std::path::PathBuf> = ui.ctx().data(|d| d.get_temp::<Option<std::path::PathBuf>>(egui::Id::unique(FILES_ROOT))).flatten();
    let current = value.as_str().unwrap_or_default().trim().to_string();
    let h = ui.spacing().interact_size.y;
    let (rect, resp) = ui.allocate_exact_size(egui::vec2(22.0, h), egui::Sense::click());
    let visuals = ui.style().interact(&resp);
    ui.painter().rect(rect, 4.0, visuals.weak_bg_fill, visuals.bg_stroke, egui::StrokeKind::Inside);
    let c = rect.center();
    ui.painter().add(egui::Shape::convex_polygon(vec![c + egui::vec2(-4.0, -2.0), c + egui::vec2(4.0, -2.0), c + egui::vec2(0.0, 3.0)], visuals.fg_stroke.color, egui::Stroke::NONE));
    let tip = t!("Pick a file from the project folder");
    kit::describe(&resp, egui::Role::Button, tip);
    let resp = resp.on_hover_text(tip);
    let mut picked = None;
    egui::Popup::menu(&resp).id(id.with("pick-file-list")).show(|ui| {
        ui.set_width(250.0);
        let search_id = id.with("pick-file-search");
        let mut search: String = ui.data(|d| d.get_temp(search_id)).unwrap_or_default();
        match &root {
            None => {
                ui.label(egui::RichText::new(t!("Open a project to pick a file.")).weak());
            }
            Some(dir) => {
                let cache_id = egui::Id::unique(FILES_CACHE);
                let cached = ui.ctx().data(|d| d.get_temp::<FilesCache>(cache_id));
                let files = match cached {
                    Some(c) if c.root == *dir && c.at.elapsed() < std::time::Duration::from_secs(3) => c.files,
                    _ => {
                        let list = list_project_files(dir);
                        ui.ctx().data_mut(|d| {
                            d.insert_temp(cache_id, FilesCache { root: dir.clone(), at: std::time::Instant::now(), files: list.clone() });
                        });
                        list
                    }
                };
                if files.is_empty() {
                    ui.label(egui::RichText::new(t!("No files in the project folder yet. Type a path such as notes.txt.")).weak());
                } else {
                    ui.add(kit::TextLine::new(&mut search).hint(t!("Search…")).width(238.0).compact());
                    let wanted = search.trim().to_lowercase();
                    egui::ScrollArea::vertical().max_height(320.0).show(ui, |ui| {
                        let mut shown = 0;
                        for f in &files {
                            if !wanted.is_empty() && !f.to_lowercase().contains(&wanted) {
                                continue;
                            }
                            shown += 1;
                            if kit::option(ui, *f == current, f).clicked() {
                                picked = Some(f.clone());
                            }
                        }
                        if shown == 0 {
                            ui.label(egui::RichText::new(t!("No matching files.")).weak());
                        }
                    });
                }
                ui.separator();
                if ui.link(t!("Refresh")).clicked() {
                    ui.ctx().data_mut(|d| d.remove::<FilesCache>(cache_id));
                }
            }
        }
        ui.data_mut(|d| d.insert_temp(search_id, search));
    });
    match picked {
        Some(p) if p != current => {
            *value = Value::String(p);
            true
        }
        _ => false,
    }
}

/// The pick button after an id box: the bot's servers' channels (of the
/// field's kind) or roles; picking one puts its id in. True when it did.
fn pick_button(ui: &mut Ui, id: egui::Id, pick: crate::bot::servers::Pick, value: &mut Value) -> bool {
    use crate::bot::servers::Pick;
    if pick == Pick::File {
        return file_pick_button(ui, id, value);
    }
    let view: Option<std::sync::Arc<ServersView>> = ui.ctx().data(|d| d.get_temp(egui::Id::unique(SERVERS)));
    let view = view.unwrap_or_default();
    let current = value.as_str().unwrap_or_default().trim().to_string();
    // What the id is, for the button's tooltip.
    let known = view.list.as_ref().and_then(|l| {
        if pick == Pick::Server {
            return l.iter().find(|s| s.id == current).map(|s| s.name.clone());
        }
        l.iter().find_map(|s| {
            s.channels.iter().find(|c| c.id == current).map(|c| format!("#{} · {}", c.name, s.name)).or_else(|| s.roles.iter().find(|r| r.id == current).map(|r| format!("@{} · {}", r.name, s.name)))
        })
    });
    let tip = match &known {
        Some(k) => tf!("{what} · pick another from your servers", what = k),
        None => t!("Pick from your servers").to_string(),
    };
    // A small button with a drawn arrow (the fonts have no ▾).
    let h = ui.spacing().interact_size.y;
    let (rect, resp) = ui.allocate_exact_size(egui::vec2(22.0, h), egui::Sense::click());
    let visuals = ui.style().interact(&resp);
    ui.painter().rect(rect, 4.0, visuals.weak_bg_fill, visuals.bg_stroke, egui::StrokeKind::Inside);
    let c = rect.center();
    ui.painter().add(egui::Shape::convex_polygon(vec![c + egui::vec2(-4.0, -2.0), c + egui::vec2(4.0, -2.0), c + egui::vec2(0.0, 3.0)], visuals.fg_stroke.color, egui::Stroke::NONE));
    kit::describe(&resp, egui::Role::Button, t!("Pick from your servers"));
    let resp = resp.on_hover_text(tip);
    let mut picked = None;
    egui::Popup::menu(&resp).id(id.with("pick-list")).show(|ui| {
        ui.set_width(260.0);
        let search_id = id.with("pick-search");
        let mut search: String = ui.data(|d| d.get_temp(search_id)).unwrap_or_default();
        match &view.list {
            None if view.no_token => {
                ui.label(egui::RichText::new(t!("Save the bot token in Bot settings to pick from your servers.")).weak());
            }
            None if view.busy => {
                ui.horizontal(|ui| {
                    ui.spinner();
                    ui.label(egui::RichText::new(t!("Asking Discord…")).weak());
                });
            }
            None => {
                let why = view.error.clone().unwrap_or_else(|| t!("not read yet").to_string());
                ui.label(egui::RichText::new(tf!("Couldn't read your servers: {error}", error = why)).weak());
            }
            Some(list) if list.is_empty() => {
                ui.label(egui::RichText::new(t!("The bot isn't in any server yet: invite it (Bot settings › Invite your bot).")).weak());
            }
            Some(list) => {
                ui.add(kit::TextLine::new(&mut search).hint(t!("Search…")).width(248.0).compact());
                let wanted = search.trim().to_lowercase();
                egui::ScrollArea::vertical().max_height(320.0).show(ui, |ui| {
                    if pick == Pick::Server {
                        for s in list.iter() {
                            if !wanted.is_empty() && !s.name.to_lowercase().contains(&wanted) && !s.id.contains(&wanted) {
                                continue;
                            }
                            if kit::option(ui, s.id == current, &s.name).clicked() {
                                picked = Some(s.id.clone());
                            }
                        }
                        return;
                    }
                    for s in list.iter() {
                        let items: Vec<(String, String)> = if pick == Pick::Role {
                            s.roles.iter().filter(|r| !r.managed).map(|r| (r.id.clone(), format!("@{}", r.name))).collect()
                        } else {
                            s.channels.iter().filter(|c| pick.takes(c)).map(|c| (c.id.clone(), if c.kind == 4 { c.name.clone() } else { format!("#{}", c.name) })).collect()
                        };
                        let items: Vec<_> = items.into_iter().filter(|(_, l)| wanted.is_empty() || l.to_lowercase().contains(&wanted)).collect();
                        if items.is_empty() {
                            continue;
                        }
                        ui.label(egui::RichText::new(s.name.as_str()).font(crate::ui::fonts::semibold(ui.ctx(), 11.5)).color(ui.visuals().weak_text_color()));
                        for (item_id, label) in items {
                            if kit::option(ui, item_id == current, &label).clicked() {
                                picked = Some(item_id);
                            }
                        }
                        ui.add_space(4.0);
                    }
                });
            }
        }
        ui.data_mut(|d| d.insert_temp(search_id, search));
        // The bot joined a server, or a channel was made: ask Discord again.
        if !view.no_token && !view.busy {
            ui.separator();
            if ui.link(t!("Read again")).clicked() {
                ui.ctx().data_mut(|d| d.insert_temp(egui::Id::unique(SERVERS_AGAIN), true));
            }
        }
    });
    match picked {
        Some(p) if p != current => {
            *value = Value::String(p);
            true
        }
        _ => false,
    }
}

/// Where the project's custom ids are kept for this frame (see `share_suggestions`).
const SUGGESTIONS: &str = "custom-id-suggestions";

/// Puts the project's custom ids, by kind, where `suggest` fields find them.
pub fn share_suggestions(ctx: &egui::Context, ids: std::collections::BTreeMap<String, Vec<String>>) {
    ctx.data_mut(|d| d.insert_temp(egui::Id::unique(SUGGESTIONS), std::sync::Arc::new(ids)));
}

/// A custom id field of an event: the ids of its kind the project uses, then
/// Custom… for any other (one made while the bot runs, say).
fn suggested(ui: &mut Ui, id: egui::Id, field: &FieldDef, kind: &str, value: &mut Value, width: f32, full: bool) -> bool {
    let all: Option<std::sync::Arc<std::collections::BTreeMap<String, Vec<String>>>> = ui.ctx().data(|d| d.get_temp(egui::Id::unique(SUGGESTIONS)));
    let ids = all.as_ref().and_then(|a| a.get(kind)).cloned().unwrap_or_default();
    let mut f = field.clone();
    f.choices = Some(Value::Object(ids.iter().map(|i| (i.clone(), Value::String(i.clone()))).collect()));
    f.custom = true;
    f.placeholder = field.placeholder.clone().or_else(|| Some(t!("my-button").to_string()));
    select_or_custom(ui, id, &f, value, width, full)
}

/// A field value as the text a text box shows.
pub fn as_text(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// Draws an editor for one field value. Returns true when the value changed.
pub fn value_editor(ui: &mut Ui, id: egui::Id, field: &FieldDef, value: &mut Value, width: f32, multiline: bool, theme: &Theme) -> bool {
    // Every widget inside gets an id from `id`, not from its place among other
    // widgets: number boxes and text boxes keep their editing state across frames.
    ui.push_id(id, |ui| editor(ui, id, field, value, width, multiline, theme)).inner
}

fn editor(ui: &mut Ui, id: egui::Id, field: &FieldDef, value: &mut Value, width: f32, multiline: bool, theme: &Theme) -> bool {
    if let Some(kind) = field.suggest.as_deref() {
        return suggested(ui, id, field, kind, value, width, multiline);
    }
    if field.is_select() {
        return select(ui, id, field, value, width, multiline);
    }
    if field.is_multiselect() {
        return multiselect(ui, id, field, value, width);
    }
    if field.type_name == "color" {
        return color(ui, id, value, width, theme);
    }
    match field.ty.required() {
        PinType::Boolean => {
            let mut b = value.as_bool().unwrap_or(false);
            let changed = crate::ui::kit::toggle(ui, &mut b, theme).changed();
            if changed {
                *value = Value::Bool(b);
            }
            changed
        }
        PinType::Number => {
            let mut n = value.as_f64().or_else(|| value.as_str().and_then(|s| s.parse().ok())).unwrap_or(0.0);
            let speed = field.step.unwrap_or(0.1).max(0.01);
            let range = number_range(field);
            // The Inspector (multiline) draws with the kit; a block on the canvas stays compact.
            let changed = if multiline {
                let mut number = kit::Number::new(&mut n).speed(speed).width(width);
                if let Some(r) = range {
                    number = number.range(r);
                }
                number.show(ui, theme).changed()
            } else {
                let mut drag = DragValue::new(&mut n).speed(speed);
                if let Some(r) = range {
                    drag = drag.range(r);
                }
                let resp = ui.add_sized([width, 22.0], drag);
                kit::named(ui, resp).changed()
            };
            if changed {
                *value = Number::from_f64(n).map(Value::Number).unwrap_or(Value::Null);
            }
            changed
        }
        _ if is_inline_editable(field) => {
            let mut s = match &*value {
                Value::String(s) => s.clone(),
                Value::Null => String::new(),
                other => other.to_string(),
            };
            let hint = field.placeholder.clone().unwrap_or_else(|| if field.by_id { id_hint(field) } else { String::new() });
            // Ids of channels and roles (and project files): a pick button after the box.
            if let Some(pick) = crate::bot::servers::Pick::of(field.pick.as_deref(), &field.type_name).filter(|_| field.by_id || field.pick.is_some()) {
                let mut picked = false;
                // Box first, then the button, in a fixed-height row so top-down parents (like the Inspector)
                // don't stretch the horizontal layout across all remaining panel height.
                let row_h = if multiline {
                    (ui.text_style_height(&egui::TextStyle::Body) + 8.0).max(ui.spacing().interact_size.y)
                } else {
                    ui.spacing().interact_size.y
                };
                let typed = ui
                    .allocate_ui_with_layout(egui::vec2(width, row_h), egui::Layout::left_to_right(egui::Align::Center), |ui| {
                        ui.spacing_mut().item_spacing.x = 4.0;
                        ui.spacing_mut().interact_size.y = row_h;
                        let w = (width - 26.0).max(40.0);
                        let typed = if multiline {
                            ui.add(crate::ui::kit::TextLine::new(&mut s).hint(hint.clone()).width(w).compact()).changed()
                        } else {
                            let resp = ui.add(TextEdit::singleline(&mut s).desired_width(w).hint_text(hint.clone()));
                            kit::named(ui, resp).changed()
                        };
                        let mut v = Value::String(s.clone());
                        if pick_button(ui, id, pick, &mut v) {
                            s = v.as_str().unwrap_or_default().to_string();
                            picked = true;
                        }
                        typed
                    })
                    .inner;
                if typed || picked {
                    *value = Value::String(s);
                }
                return typed || picked;
            }
            let changed = if multiline && field.type_name == "textarea" {
                ui.add(crate::ui::kit::TextArea::new(id, &mut s).hint(hint).rows(3)).changed()
            } else if multiline {
                ui.add(crate::ui::kit::TextLine::new(&mut s).hint(hint).width(width).compact()).changed()
            } else {
                let resp = ui.add(TextEdit::singleline(&mut s).desired_width(width).hint_text(hint));
                kit::named(ui, resp).changed()
            };
            if changed {
                *value = Value::String(s);
            }
            changed
        }
        _ => {
            ui.label(egui::RichText::new(t!("connect a value")).italics().color(theme.text_muted));
            false
        }
    }
}

/// The numbers a number field takes: from its `min` to its `max`, either of
/// which may be left out. None when it has neither.
fn number_range(field: &FieldDef) -> Option<std::ops::RangeInclusive<f64>> {
    match (field.min, field.max) {
        (None, None) => None,
        (min, max) => Some(min.unwrap_or(f64::MIN)..=max.unwrap_or(f64::MAX)),
    }
}

/// What an id box asks for: "Channel id", "Thread id".
pub fn id_hint(field: &FieldDef) -> String {
    let kind = field.type_name.trim_end_matches('?').rsplit('.').next().unwrap_or("").replace('_', " ");
    match kind.as_str() {
        "thread" => t!("Thread id").to_string(),
        "voice channel" => t!("Voice channel id").to_string(),
        "channel" => t!("Channel id").to_string(),
        _ => t!("Id").to_string(),
    }
}

/// How wide a choice field's dropdown is with its current choice showing
/// (None for other fields), so a block can be made wide enough for it.
pub fn select_width(ui: &Ui, field: &FieldDef, value: &Value) -> Option<f32> {
    if !field.is_select() {
        return None;
    }
    let current = value.as_str().unwrap_or_default();
    let choices = field.choice_list();
    let label = choices.iter().find(|(_, k, _)| k == current).map(|(_, _, l)| l.as_str()).unwrap_or(current);
    let font = egui::TextStyle::Button.resolve(ui.style());
    let text = ui.fonts_mut(|f| f.layout_no_wrap(label.to_string(), font, egui::Color32::WHITE)).size().x;
    let s = ui.spacing();
    Some(text + s.icon_spacing + s.icon_width + 2.0 * s.button_padding.x + 14.0)
}

fn select(ui: &mut Ui, id: egui::Id, field: &FieldDef, value: &mut Value, width: f32, full: bool) -> bool {
    if field.custom {
        return select_or_custom(ui, id, field, value, width, full);
    }
    let choices: Vec<(Option<String>, String, String)> = field.choice_list();
    let current = value.as_str().unwrap_or_default().to_string();
    let label = choices.iter().find(|(_, k, _)| *k == current).map(|(_, _, l)| l.clone()).unwrap_or(current.clone());
    let mut picked = None;
    let list = |ui: &mut Ui| {
        let mut last_group: Option<&String> = None;
        for (group, key, text) in &choices {
            if group.as_ref() != last_group {
                if let Some(g) = group {
                    ui.label(egui::RichText::new(g.as_str()).font(crate::ui::fonts::semibold(ui.ctx(), 11.5)).color(ui.visuals().weak_text_color()));
                }
                last_group = group.as_ref();
            }
            if kit::option(ui, *key == current, text).clicked() {
                picked = Some(key.clone());
            }
        }
    };
    if full {
        kit::dropdown(ui, id, width, label, list);
    } else {
        let resp = ComboBox::from_id_salt(id).width(width).selected_text(label).show_ui(ui, list).response;
        kit::named(ui, resp);
    }
    match picked {
        Some(k) if k != current => {
            *value = Value::String(k);
            true
        }
        _ => false,
    }
}

/// A select with Custom… at the end of its list: picking it (or a value that
/// isn't one of the choices) shows a text box under the list for any other
/// value. Custom stays chosen while typing, even when the text matches a choice.
fn select_or_custom(ui: &mut Ui, id: egui::Id, field: &FieldDef, value: &mut Value, width: f32, full: bool) -> bool {
    let choices: Vec<(Option<String>, String, String)> = field.choice_list();
    let current = match &*value {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    };
    let sticky = id.with("custom");
    let mut custom = ui.data(|d| d.get_temp::<bool>(sticky)).unwrap_or(false) || !choices.iter().any(|(_, k, _)| *k == current);
    let label = if custom { t!("Custom…").to_string() } else { choices.iter().find(|(_, k, _)| *k == current).map(|(_, _, l)| l.clone()).unwrap_or_default() };
    let (mut picked, mut chose_custom) = (None, false);
    let was_custom = custom;
    let mut changed = false;
    ui.vertical(|ui| {
        {
            let list = |ui: &mut Ui| {
                let mut last_group: Option<&String> = None;
                for (group, key, text) in &choices {
                    if group.as_ref() != last_group {
                        if let Some(g) = group {
                            ui.label(egui::RichText::new(g.as_str()).font(crate::ui::fonts::semibold(ui.ctx(), 11.5)).color(ui.visuals().weak_text_color()));
                        }
                        last_group = group.as_ref();
                    }
                    if kit::option(ui, !was_custom && *key == current, text).clicked() {
                        picked = Some(key.clone());
                    }
                }
                ui.separator();
                if kit::option(ui, was_custom, t!("Custom…")).clicked() {
                    chose_custom = true;
                }
            };
            if full {
                kit::dropdown(ui, id, width, label, list);
            } else {
                let resp = ComboBox::from_id_salt(id).width(width).selected_text(label).show_ui(ui, list).response;
                kit::named(ui, resp);
            }
        }
        if let Some(k) = picked {
            ui.data_mut(|d| d.insert_temp(sticky, false));
            custom = false;
            if k != current {
                *value = Value::String(k);
                changed = true;
            }
        } else if chose_custom {
            ui.data_mut(|d| d.insert_temp(sticky, true));
            custom = true;
        }
        if custom {
            let mut text = current.clone();
            let hint = field.placeholder.clone().unwrap_or_else(|| t!("Type it…").to_string());
            let edited = if full {
                ui.add(kit::TextLine::new(&mut text).hint(hint).width(width).compact()).changed()
            } else {
                let resp = ui.add(TextEdit::singleline(&mut text).id(id.with("custom-text")).desired_width(width).hint_text(hint));
                kit::named(ui, resp).changed()
            };
            if edited {
                *value = Value::String(text);
                changed = true;
            }
        }
    });
    changed
}

/// The picked choices of a multi-select value, by key: a list, or (as older
/// projects typed them) text with commas whose items name a key or a label.
/// Items that match no choice are kept as they are.
pub fn chosen(field: &FieldDef, value: &Value) -> Vec<String> {
    let squash = |s: &str| s.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_lowercase();
    let choices = field.choice_list();
    let items: Vec<String> = match value {
        Value::Array(list) => list.iter().map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).collect(),
        Value::String(text) => text.split([',', '\n']).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect(),
        _ => Vec::new(),
    };
    let mut out: Vec<String> = Vec::new();
    for item in items {
        let key = choices.iter().find(|(_, k, l)| *k == item || squash(k) == squash(&item) || squash(l) == squash(&item)).map(|(_, k, _)| k.clone()).unwrap_or(item);
        if !out.contains(&key) {
            out.push(key);
        }
    }
    out
}

/// A dropdown of checkboxes, with a search when there are many.
fn multiselect(ui: &mut Ui, id: egui::Id, field: &FieldDef, value: &mut Value, width: f32) -> bool {
    let choices = field.choice_list();
    let mut picked = chosen(field, value);
    let label_of = |k: &str| choices.iter().find(|(_, key, _)| key == k).map(|(_, _, l)| l.clone()).unwrap_or_else(|| k.to_string());
    // Every pick, for the tooltip when the box is too narrow to show them.
    let all = picked.iter().map(|k| label_of(k)).collect::<Vec<_>>().join(", ");
    let shown = match picked.len() {
        0 => t!("None").to_string(),
        1..=2 => picked.iter().map(|k| label_of(k)).collect::<Vec<_>>().join(", "),
        n => tf!("{first} and {count} more", first = label_of(&picked[0]), count = n - 1),
    };
    let mut changed = false;
    let search_id = id.with("search");
    let resp = ComboBox::from_id_salt(id)
        .width(width)
        .selected_text(shown)
        // Long lists of picks end in … instead of widening the block.
        .truncate()
        // Ticking boxes leaves it open; a click outside closes it.
        .close_behavior(egui::PopupCloseBehavior::CloseOnClickOutside)
        .show_ui(ui, |ui| {
            ui.set_min_width(width.max(220.0));
            let mut search: String = ui.data(|d| d.get_temp(search_id)).unwrap_or_default();
            if choices.len() > 8 {
                ui.add(kit::TextLine::new(&mut search).hint(t!("Search…")).compact());
                ui.add_space(4.0);
            }
            let wanted = search.trim().to_lowercase();
            egui::ScrollArea::vertical().max_height(300.0).show(ui, |ui| {
                let mut last_group: Option<&String> = None;
                for (group, key, text) in &choices {
                    if !wanted.is_empty() && !text.to_lowercase().contains(&wanted) && !key.to_lowercase().contains(&wanted) {
                        continue;
                    }
                    if group.as_ref() != last_group {
                        if let Some(g) = group {
                            ui.label(egui::RichText::new(g.as_str()).font(crate::ui::fonts::semibold(ui.ctx(), 11.5)).color(ui.visuals().weak_text_color()));
                        }
                        last_group = group.as_ref();
                    }
                    let mut on = picked.contains(key);
                    if ui.checkbox(&mut on, text).changed() {
                        if on {
                            picked.push(key.clone());
                        } else {
                            picked.retain(|k| k != key);
                        }
                        changed = true;
                    }
                }
            });
            if !picked.is_empty() {
                ui.add_space(4.0);
                if ui.link(t!("Clear")).clicked() {
                    picked.clear();
                    changed = true;
                }
            }
            ui.data_mut(|d| d.insert_temp(search_id, search));
        })
        .response;
    let resp = if picked.is_empty() { resp } else { resp.on_hover_text(all) };
    kit::named(ui, resp);
    if changed {
        // In the choices' order; ones that match no choice after them.
        let index = |k: &String| choices.iter().position(|(_, key, _)| key == k).unwrap_or(usize::MAX);
        picked.sort_by_key(index);
        *value = Value::Array(picked.into_iter().map(Value::String).collect());
    }
    changed
}

/// A colour field: picked, or `${…}` text for a colour from the bot (hex,
/// with or without #). Connecting its pin is the other way to give it one.
fn color(ui: &mut Ui, id: egui::Id, value: &mut Value, width: f32, theme: &Theme) -> bool {
    let mut text = value.as_str().unwrap_or_default().to_string();
    let changed = ui.horizontal(|ui| crate::builders::color::color_or_text(ui, theme, id, &mut text, (width - 28.0).clamp(96.0, 180.0))).inner;
    if changed {
        *value = Value::String(text);
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A channel field switched off its pin is a box for the channel's id.
    #[test]
    fn id_fields_are_typed_as_an_id() {
        let mut f = FieldDef { type_name: "discord.channel?".into(), ..Default::default() };
        f.ty = PinType::parse(&f.type_name);
        assert!(!is_inline_editable(&f));
        f.by_id = true;
        assert!(is_inline_editable(&f) && !is_plain_text(&f));
        assert_eq!(id_hint(&f), "Channel id");
        f.type_name = "discord.voice_channel".into();
        assert_eq!(id_hint(&f), "Voice channel id");
    }

    /// A number field keeps to its `max` also when it has no `min` (it was
    /// only looked at together with one).
    #[test]
    fn number_fields_keep_to_a_max_alone() {
        let field = |min: Option<f64>, max: Option<f64>| FieldDef { type_name: "number".into(), ty: PinType::Number, min, max, ..Default::default() };
        assert_eq!(number_range(&field(None, None)), None);
        assert_eq!(number_range(&field(Some(1.0), Some(5.0))), Some(1.0..=5.0));
        assert_eq!(number_range(&field(Some(0.0), None)), Some(0.0..=f64::MAX));
        assert_eq!(number_range(&field(None, Some(100.0))), Some(f64::MIN..=100.0));

        // Typed past its max in the Inspector, it stops there.
        let theme = Theme::from_def(&circuit_plugins::ThemeDef::default());
        let f = field(None, Some(100.0));
        let mut value = serde_json::json!(250);
        let ctx = egui::Context::default();
        for _ in 0..2 {
            let mut out = ctx.run_ui(egui::RawInput::default(), |ui| {
                value_editor(ui, egui::Id::unique("n"), &f, &mut value, 80.0, true, &theme);
            });
            out.textures_delta.clear();
        }
        assert_eq!(value.as_f64(), Some(100.0));
    }

    /// A multi-select reads a list of keys, and the text older projects typed
    /// ("View Channel, send messages"): by key or label, any case.
    #[test]
    fn multiselect_reads_lists_and_typed_text() {
        let field: FieldDef = serde_json::from_value(serde_json::json!({ "type": "multiselect", "choices": { "ViewChannel": "View Channel", "SendMessages": "Send Messages", "ManageRoles": "Manage Roles" } })).unwrap();
        assert!(field.is_multiselect() && !field.is_select());
        assert_eq!(circuit_core::types::PinType::parse("multiselect"), circuit_core::types::PinType::List(Box::new(circuit_core::types::PinType::Text)), "it takes a list of texts by wire");
        assert_eq!(chosen(&field, &serde_json::json!(["SendMessages"])), ["SendMessages"]);
        assert_eq!(chosen(&field, &serde_json::json!("View Channel, send messages, Mystery")), ["ViewChannel", "SendMessages", "Mystery"], "unknown ones are kept");
        assert!(chosen(&field, &Value::Null).is_empty());
    }

    /// The button keeps its whole text and stays inside the row, however long
    /// it is in this language, and the text box is just as tall.
    #[test]
    fn field_with_button_fits_any_button() {
        let theme = Theme::from_def(&circuit_plugins::ThemeDef::default());
        for (width, label) in [(240.0, "Aktualisieren"), (320.0, "Refresh"), (300.0, "Durchsuchen …")] {
            let ctx = egui::Context::default();
            let (mut field, mut button) = (egui::Rect::NOTHING, egui::Rect::NOTHING);
            for _ in 0..3 {
                let input = egui::RawInput { screen_rect: Some(egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(width, 300.0))), ..Default::default() };
                let mut out = ctx.run_ui(input, |ui| {
                    let mut text = String::new();
                    crate::ui::kit::field_with_button(ui, |ui| field = ui.add(crate::ui::kit::TextLine::new(&mut text).hint("Filter keys")).rect, |ui| button = crate::ui::kit::button(ui, &theme, label).rect);
                });
                out.textures_delta.clear();
            }
            let row = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(width, 300.0));
            assert!(button.right() <= row.right() + 0.5 && field.left() >= row.left() - 0.5, "{label} at {width}: {field:?} {button:?}");
            assert!(field.right() <= button.left(), "{label}: they don't overlap");
            assert!((field.height() - button.height()).abs() < 0.5, "{label}: same height, {field:?} {button:?}");
            assert!(field.width() > 100.0, "{label}: the text box gets the rest");
        }
    }

    #[test]
    fn project_file_picker_lists_only_safe_user_files() {
        let dir = std::env::temp_dir().join(format!("xc-pick-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".circuit/workspaces")).unwrap();
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
        std::fs::create_dir_all(dir.join("assets/img")).unwrap();

        for (rel, body) in [
            (".env", "DISCORD_TOKEN=secret"),
            (".env.local", "SECRET=1"),
            (".env.example", "DISCORD_TOKEN="),
            (".circuit/project.json", "{}"),
            (".git/HEAD", "ref"),
            ("node_modules/pkg/a.js", ""),
            ("index.js", "// bot"),
            ("package.json", "{}"),
            ("package-lock.json", "{}"),
            (".gitignore", ".env\n"),
            ("store.json", "{}"),
            ("bot.db-wal", ""),
            ("notes.txt", "hi"),
            ("assets/img/logo.png", "png"),
        ] {
            std::fs::write(dir.join(rel), body).unwrap();
        }
        let listed = list_project_files(&dir);
        assert_eq!(listed, vec![".env.example", "assets/img/logo.png", "notes.txt"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
