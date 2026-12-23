//! The `modal` field type: a form (Discord calls it a modal) with up to five
//! questions and texts, and the Modal Builder that designs it.
//!
//! A form is kept as Discord's own JSON, `{ "title", "custom_id",
//! "components": [...] }`, where each question is a label (type 18) around a
//! text input, a select menu or a file upload, and texts are type 10. The
//! builder edits that JSON in place, so settings it has no control for survive
//! (they can be edited as JSON). Older forms that put text inputs in rows are
//! turned into questions when read.

use eframe::egui::{self, Color32, Frame, Margin, RichText, ScrollArea, Stroke, Ui, vec2};
use serde_json::{Value, json};

use circuit_schemas::components::{
    MAX_COLOR_RGB, MAX_MODAL_HINT as MAX_HINT, MAX_MODAL_PARTS as MAX_PARTS,
    MAX_MODAL_QUESTION as MAX_QUESTION, MAX_MODAL_TEXT_TOTAL as MAX_TEXT_TOTAL,
    MAX_MODAL_TITLE as MAX_TITLE, is_select, kind, modal_input_of as input_of,
};
pub use circuit_schemas::components::{modal_answer_ids as answer_ids, modal_parts as parts};

use crate::builders::json_view::{self, JsonText};
use crate::builders::layout::{card, discord, label_column, line, list_mut, list_of, markdown, number, select_editor, text_area, text_of, ty};
use crate::editor::Editor;
use crate::i18n::n;
use crate::ui::dialog::{self, Part};
use crate::ui::kit;
use crate::ui::theme::Theme;

/// What can be added to a form.
const ADDABLE: [(&str, &str); 8] = [
    ("text-input", n("Question: a box to type into")),
    ("select", n("Question: a select menu")),
    ("radio", n("Question: pick one (radio)")),
    ("checkboxes", n("Question: tick several (checkboxes)")),
    ("checkbox", n("Question: a checkbox (yes / no)")),
    ("color", n("Question: a color picker")),
    ("file", n("Question: a file upload")),
    ("text", n("Text")),
];

const STYLES: [(u64, &str); 2] = [(1, n("One line")), (2, n("Several lines"))];

// ---- The JSON ---------------------------------------------------------------

/// A form from JSON: Discord's modal (`custom_id`, `title`, `components`), or
/// the list of components alone. Text inputs in rows (the older way) become
/// questions.
pub fn from_json(v: &Value) -> Result<Value, String> {
    let (mut form, list) = match v {
        Value::Array(list) => (json!({}), list.clone()),
        Value::Object(m) => {
            let list = m.get("components").and_then(Value::as_array).cloned().ok_or_else(|| t!("a form needs \"components\": [ … ]").to_string())?;
            (v.clone(), list)
        }
        _ => return Err(t!("paste a modal with \"title\" and \"components\", or a list of components").into()),
    };
    let mut out = Vec::new();
    for c in list {
        if ty(&c) == 0 {
            return Err(tf!("every component needs a \"type\": {json}", json = c.to_string().chars().take(60).collect::<String>()));
        }
        // A row with a text input: the input's label becomes the question.
        if ty(&c) == kind::ROW {
            for mut input in list_of(&c, "components").iter().cloned() {
                let question = input.as_object_mut().and_then(|m| m.remove("label")).unwrap_or(json!(""));
                out.push(json!({ "type": kind::LABEL, "label": question, "component": input }));
            }
            continue;
        }
        out.push(c);
    }
    if let Some(why) = crate::builders::layout::shape_problem(&out) {
        return Err(why);
    }
    form["components"] = Value::Array(out);
    for (key, fallback) in [("title", "Tell us more"), ("custom_id", "my-form")] {
        if !form.get(key).is_some_and(Value::is_string) {
            form[key] = json!(fallback);
        }
    }
    Ok(form)
}

/// Everything Discord would refuse the form for.
pub fn problems(form: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let title = text_of(form, "title").trim().chars().count();
    if title == 0 || title > MAX_TITLE {
        out.push(tf!("The title needs 1 to {max} characters.", max = MAX_TITLE));
    }
    let id = text_of(form, "custom_id").trim().chars().count();
    if id == 0 || id > 100 {
        out.push(t!("The form needs a custom id of up to 100 characters.").into());
    }
    let list = parts(form);
    if list.len() > MAX_PARTS {
        out.push(tf!("{count} parts: Discord allows {max}.", count = list.len(), max = MAX_PARTS));
    }
    if !list.iter().any(|c| ty(c) == kind::LABEL) {
        out.push(t!("Add at least one question.").into());
    }
    let mut ids: Vec<String> = Vec::new();
    let mut text_total = 0usize;
    for c in list {
        match ty(c) {
            kind::TEXT => {
                let content = text_of(c, "content");
                if content.trim().is_empty() {
                    out.push(t!("A text is empty.").into());
                }
                text_total += content.chars().count();
            }
            kind::LABEL => {
                let q = text_of(c, "label").trim().chars().count();
                if q == 0 || q > MAX_QUESTION {
                    out.push(tf!("A question needs 1 to {max} characters.", max = MAX_QUESTION));
                }
                if text_of(c, "description").chars().count() > MAX_HINT {
                    out.push(tf!("A hint has up to {max} characters.", max = MAX_HINT));
                }
                let Some(input) = c.get("component") else {
                    out.push(t!("A question needs a box, a menu, choices, a checkbox or a file upload.").into());
                    continue;
                };
                let id = text_of(input, "custom_id").trim();
                if id.is_empty() || id.chars().count() > 100 {
                    out.push(t!("Every question needs an answer id of up to 100 characters.").into());
                } else if ids.iter().any(|x| x == id) {
                    out.push(tf!("The answer id “{id}” is used twice.", id = id));
                } else {
                    ids.push(id.to_string());
                }
                let num = |k: &str| input.get(k).and_then(Value::as_u64);
                let is_required = input.get("required").and_then(Value::as_bool).unwrap_or(true);
                match ty(input) {
                    kind::TEXT_INPUT => {
                        if num("max_length").is_some_and(|m| m == 0 || m > 4000) || num("min_length").is_some_and(|m| m > 4000) {
                            out.push(t!("A box takes up to 4000 characters.").into());
                        }
                        if crate::builders::too_long(text_of(input, "placeholder"), 100) {
                            out.push(t!("A box's placeholder has up to 100 characters.").into());
                        }
                        if crate::builders::too_long(text_of(input, "value"), 4000) {
                            out.push(t!("A box's filled-in text has up to 4000 characters.").into());
                        }
                        // Discord refuses the form when the text in the box
                        // doesn't fit the box's own lengths.
                        let value = text_of(input, "value");
                        if !value.is_empty() && !value.contains("${") {
                            let n = value.chars().count() as u64;
                            if num("min_length").is_some_and(|m| n < m) || num("max_length").is_some_and(|m| n > m) {
                                out.push(t!("A box's filled-in text must fit its least and most number of characters.").into());
                            }
                        }
                        if let (Some(a), Some(b)) = (num("min_length"), num("max_length"))
                            && a > b
                        {
                            out.push(t!("A box's least number of characters is above its most.").into());
                        }
                    }
                    kind::STRING_SELECT => {
                        let options = list_of(input, "options").len();
                        let has_dynamic = !text_of(input, "options_from").trim().is_empty();
                        if (!has_dynamic && options == 0) || options > 25 {
                            out.push(t!("A select menu has 1 to 25 options.").into());
                        }
                        if input.get("disabled").and_then(Value::as_bool) == Some(true) {
                            out.push(t!("A select menu in a form can't be disabled.").into());
                        }
                        if is_required && num("min_values") == Some(0) {
                            out.push(t!("A required select menu must ask for at least 1 choice (turn off “Must be answered” for 0).").into());
                        }
                        crate::builders::layout::check_select(input, &mut out);
                    }
                    kind::FILE_UPLOAD => {
                        if num("max_values").is_some_and(|m| m == 0 || m > 10) || num("min_values").is_some_and(|m| m > 10) {
                            out.push(t!("A file upload takes 1 to 10 files.").into());
                        }
                        if let (Some(a), Some(b)) = (num("min_values"), num("max_values"))
                            && a > b
                        {
                            out.push(t!("A file upload's least number of files is above its most.").into());
                        }
                        if is_required && num("min_values") == Some(0) {
                            out.push(t!("A required file upload must ask for at least 1 file (turn off “Must be answered” for 0).").into());
                        }
                        let file_types = list_of(input, "file_types");
                        if file_types.len() > 10 {
                            out.push(t!("A file upload filters up to 10 file types.").into());
                        }
                        for ft in file_types {
                            let s = ft.as_str().unwrap_or("").trim();
                            let valid = matches!(s, "image" | "video" | "audio")
                                || (s.starts_with('.') && s.len() > 1 && s.len() <= 32 && s[1..].bytes().all(|b| b.is_ascii_alphanumeric()))
                                || (s.contains('/') && s.len() <= 64 && !s.contains(' '));
                            if !valid && !s.contains("${") {
                                out.push(t!("Each file type filter should be image, video, audio, a file extension like .pdf, or a MIME type.").into());
                            }
                        }
                    }
                    kind::RADIO_GROUP => {
                        let options = list_of(input, "options");
                        let has_dynamic = !text_of(input, "options_from").trim().is_empty();
                        if (!has_dynamic && options.len() < 2) || options.len() > 10 {
                            out.push(t!("A radio group has 2 to 10 options.").into());
                        }
                        check_choice_options(options, true, &mut out);
                    }
                    kind::CHECKBOX_GROUP => {
                        let options = list_of(input, "options");
                        let has_dynamic = !text_of(input, "options_from").trim().is_empty();
                        if (!has_dynamic && options.is_empty()) || options.len() > 10 {
                            out.push(t!("A checkbox group has 1 to 10 options.").into());
                        }
                        let (min, max) = (num("min_values"), num("max_values"));
                        if min.is_some_and(|m| m > 10) || max.is_some_and(|m| m == 0 || m > 10) {
                            out.push(t!("A checkbox group picks 0 to 10 at least, and 1 to 10 at most.").into());
                        }
                        if let (Some(a), Some(b)) = (min, max)
                            && a > b
                        {
                            out.push(t!("A checkbox group's least number to tick is above its most.").into());
                        }
                        if !has_dynamic && max.is_some_and(|m| m as usize > options.len()) && !options.is_empty() {
                            out.push(t!("A checkbox group can't ask for more ticks than it has options.").into());
                        }
                        if is_required && min == Some(0) {
                            out.push(t!("A required checkbox group must ask for at least 1 tick (turn off “Must be answered” for 0).").into());
                        }
                        check_choice_options(options, false, &mut out);
                    }
                    kind::CHECKBOX => {
                        if input.get("required").is_some() {
                            out.push(t!("A single checkbox doesn't take a “required” setting in Discord.").into());
                        }
                    }
                    kind::COLOR_PICKER => {
                        if let Some(def) = input.get("default") {
                            let ok = match def {
                                Value::Number(n) => n.as_u64().is_some_and(|v| v <= MAX_COLOR_RGB),
                                Value::String(s) => {
                                    let s = s.trim();
                                    s.is_empty() || s.contains("${") || crate::builders::color::parse_hex(s).is_some()
                                }
                                Value::Null => true,
                                _ => false,
                            };
                            if !ok {
                                out.push(t!("A color picker's default color must be a hex color (like #5865F2) or an RGB number up to 16777215.").into());
                            }
                        }
                    }
                    t if kind::PICKERS.contains(&t) => {
                        if input.get("disabled").and_then(Value::as_bool) == Some(true) {
                            out.push(t!("A select menu in a form can't be disabled.").into());
                        }
                        if is_required && num("min_values") == Some(0) {
                            out.push(t!("A required select menu must ask for at least 1 choice (turn off “Must be answered” for 0).").into());
                        }
                        crate::builders::layout::check_select(input, &mut out);
                    }
                    _ => out.push(t!("A question needs a box, a menu, choices, a checkbox or a file upload.").into()),
                }
            }
            _ => {}
        }
    }
    if text_total > MAX_TEXT_TOTAL {
        out.push(tf!("{count} characters of text in the form: Discord allows {max}.", count = text_total, max = MAX_TEXT_TOTAL));
    }
    out.dedup();
    out
}

/// Validates options of a RadioGroup (type 21) or CheckboxGroup (type 22).
fn check_choice_options(options: &[Value], single_default: bool, out: &mut Vec<String>) {
    use crate::builders::too_long;
    let mut values: Vec<&str> = Vec::new();
    let mut defaults = 0usize;
    for o in options {
        let label = text_of(o, "label");
        let value = text_of(o, "value");
        if label.trim().is_empty() || too_long(label, 100) {
            out.push(t!("Every option needs a label of 1 to 100 characters.").into());
        }
        if value.trim().is_empty() || too_long(value, 100) {
            out.push(t!("Every option needs a value of 1 to 100 characters.").into());
        } else if values.contains(&value) {
            out.push(tf!("Two options have the value “{value}”: each needs its own.", value = value));
        } else {
            values.push(value);
        }
        if too_long(text_of(o, "description"), 100) {
            out.push(t!("An option's description has up to 100 characters.").into());
        }
        if o.get("default").and_then(Value::as_bool) == Some(true) {
            defaults += 1;
        }
    }
    if single_default && defaults > 1 {
        out.push(t!("A radio group can have at most one option picked at first.").into());
    }
}

fn kind_name(c: &Value) -> String {
    match (ty(c), input_of(c).map(ty)) {
        (kind::TEXT, _) => t!("Text").into(),
        (kind::LABEL, Some(kind::TEXT_INPUT)) => t!("Question: a box").into(),
        (kind::LABEL, Some(kind::FILE_UPLOAD)) => t!("Question: a file upload").into(),
        (kind::LABEL, Some(kind::RADIO_GROUP)) => t!("Question: radio buttons").into(),
        (kind::LABEL, Some(kind::CHECKBOX_GROUP)) => t!("Question: checkboxes").into(),
        (kind::LABEL, Some(kind::CHECKBOX)) => t!("Question: a checkbox").into(),
        (kind::LABEL, Some(kind::COLOR_PICKER)) => t!("Question: a color picker").into(),
        (kind::LABEL, Some(t)) if t == kind::STRING_SELECT || kind::PICKERS.contains(&t) => t!("Question: a select menu").into(),
        (kind::LABEL, _) => t!("Question").into(),
        (n, _) => tf!("Component type {number}", number = n),
    }
}

/// A new part of the kind picked in the Add menu. `n` keeps answer ids apart.
fn new_part(what: &str, n: usize) -> Value {
    match what {
        "select" => json!({ "type": kind::LABEL, "label": "Pick one", "component": { "type": kind::STRING_SELECT, "custom_id": format!("choice{n}"), "options": [{ "label": "First", "value": "first" }] } }),
        "radio" => json!({ "type": kind::LABEL, "label": "Choose one", "component": { "type": kind::RADIO_GROUP, "custom_id": format!("radio{n}"), "options": [{ "label": "Option 1", "value": "option1" }, { "label": "Option 2", "value": "option2" }], "required": true } }),
        "checkboxes" => json!({ "type": kind::LABEL, "label": "Tick any that apply", "component": { "type": kind::CHECKBOX_GROUP, "custom_id": format!("checks{n}"), "options": [{ "label": "Option 1", "value": "option1" }, { "label": "Option 2", "value": "option2" }], "required": true } }),
        "checkbox" => json!({ "type": kind::LABEL, "label": "I agree to the rules", "component": { "type": kind::CHECKBOX, "custom_id": format!("agree{n}"), "default": false } }),
        "color" => json!({ "type": kind::LABEL, "label": "Pick a color", "component": { "type": kind::COLOR_PICKER, "custom_id": format!("color{n}"), "required": true } }),
        "file" => json!({ "type": kind::LABEL, "label": "Attach a file", "component": { "type": kind::FILE_UPLOAD, "custom_id": format!("files{n}"), "min_values": 1, "max_values": 1 } }),
        "text" => json!({ "type": kind::TEXT, "content": "Please fill in every field." }),
        _ => json!({ "type": kind::LABEL, "label": "Your answer", "component": { "type": kind::TEXT_INPUT, "custom_id": format!("answer{n}"), "style": 1 } }),
    }
}

// ---- The Modal Builder ------------------------------------------------------

/// An open Modal Builder: which field it edits and the draft.
pub struct ModalEdit {
    pub ws: String,
    pub node: String,
    pub key: String,
    pub draft: Value,
    /// The draft as JSON, while switched to JSON.
    pub json: Option<JsonText>,
    /// Its number: which tab it's in (see `super::next_id`).
    pub id: u64,
    /// Normalized project value last synced with (for incoming 3-way merge & live sync).
    pub(crate) seen: Value,
    /// When the draft was last pushed live to the project during a live session.
    last_sync: Option<std::time::Instant>,
    /// True if the block or workspace was removed externally while this builder is open.
    missing: bool,
}

impl super::Draft for ModalEdit {
    fn id(&self) -> u64 {
        self.id
    }
    fn field(&self) -> (&str, &str, &str) {
        (&self.ws, &self.node, &self.key)
    }
}

impl ModalEdit {
    pub fn new(ws: &str, node: &str, key: &str, value: &Value) -> ModalEdit {
        let empty = || from_json(&json!([])).unwrap();
        let (draft, json) = match from_json(value) {
            Ok(draft) => (draft, None),
            // Parts the builder can't show: as JSON, with what's wrong (see `LayoutEdit::new`).
            Err(why) if value.is_array() || value.get("components").is_some_and(Value::is_array) => (empty(), Some(JsonText { error: Some(why), ..JsonText::new(value) })),
            Err(_) => (empty(), None),
        };
        let seen = draft.clone();
        ModalEdit { ws: ws.into(), node: node.into(), key: key.into(), draft, json, id: super::next_id(), seen, last_sync: None, missing: false }
    }
}

/// Syncs incoming project changes into an open Modal Builder using a 3-way merge.
pub fn follow_project(ed: &mut Editor, id: u64) {
    let Some((ws, node, key)) = ed.builders.get_modal(id).map(|e| (e.ws.clone(), e.node.clone(), e.key.clone())) else { return };
    let remote = ed.workspace(&ws).and_then(|w| w.nodes.get(&node)).map(|n| {
        let v = n.values.get(&key).cloned().unwrap_or(Value::Null);
        if v.is_null() { field_default(ed, &ws, &node, &key) } else { v }
    });
    let Some(edit) = ed.builders.get_modal_mut(id) else { return };
    let Some(raw) = remote else {
        edit.missing = true;
        return;
    };
    edit.missing = false;
    let proj = match from_json(&raw) {
        Ok(v) => v,
        Err(_) => {
            if edit.json.as_ref().is_some_and(|j| j.error.is_some()) {
                return;
            }
            from_json(&json!([])).unwrap()
        }
    };
    if proj == edit.seen {
        return;
    }
    let merged = super::merge_builder_value(&edit.seen, &edit.draft, &proj);
    if merged != edit.draft {
        edit.draft = merged;
        if let Some(jt) = &mut edit.json
            && jt.error.is_none()
        {
            *jt = JsonText::new(&edit.draft);
        }
    }
    edit.seen = proj;
}

pub fn open(ed: &mut Editor, ws: &str, node: &str, key: &str) {
    let value = ed.workspace(ws).and_then(|w| w.nodes.get(node)).and_then(|n| n.values.get(key).cloned()).unwrap_or(Value::Null);
    let value = if value.is_null() { field_default(ed, ws, node, key) } else { value };
    ed.builders.open(&mut ed.actions, super::Kind::Modal, ws, node, key, || super::BuilderDraft::Modal(ModalEdit::new(ws, node, key, &value)));
}

/// The field's default, for a block whose form wasn't changed yet.
fn field_default(ed: &Editor, ws: &str, node: &str, key: &str) -> Value {
    let block = ed.workspace(ws).and_then(|w| w.nodes.get(node)).map(|n| n.block.clone());
    block.and_then(|b| ed.reg.block(&b)).and_then(|d| d.fields.get(key)).and_then(|f| f.default.clone()).unwrap_or(Value::Null)
}

/// The Modal Builder tab.
pub fn tab(ui: &mut Ui, ed: &mut Editor, id: u64) {
    follow_project(ed, id);
    let Some((ws, node, key)) = ed.builders.get_modal(id).map(|e| (e.ws.clone(), e.node.clone(), e.key.clone())) else { return };
    let live_key = super::live_key(super::Kind::Modal, &ws, &node, &key);
    let in_live = ed.in_live_session();
    let can_edit = ed.live_can_edit_blocks(&ws);
    let paused = ed.live_paused;
    let peers = super::peers_in_builder(ed, &live_key);
    let icons = ed.reg.icons.clone();
    // Texts offer the values of earlier blocks after `{`, and list them on the right.
    let values = std::sync::Arc::new(ed.values_for(&ws, &node));
    crate::editor::values::set_scope(ui.ctx(), Some(values.clone()));
    let Some(edit) = ed.builders.get_modal_mut(id) else { return };
    let theme = ed.theme.clone();
    let icon = icons.get("text").cloned();
    let (mut apply, mut close, mut cancel, mut req_access) = (false, false, false, false);
    dialog::tab(
        ui,
        &theme,
        dialog::Spec {
            id: "modal-builder",
            title: t!("Modal Builder"),
            subtitle: Some(t!("A form that pops up in Discord: up to 5 questions and texts. The answers arrive at Modal Submitted. ${…} in any text holds JavaScript")),
            icon: icon.as_deref(),
            width: 1180.0,
        },
        |ui, part| match part {
            Part::Body if ui.available_width() < 780.0 => {
                req_access |= super::live_banner(ui, &theme, &icons, &peers, in_live && !can_edit, paused, edit.missing);
                kit::section(ui, &theme, t!("Preview"));
                dialog::preview_on_top(ui, "modal-preview", 0.45, |ui| preview(ui, &edit.draft, 440.0));
                form(ui, &theme, edit, Some(&values));
            }
            Part::Body => {
                req_access |= super::live_banner(ui, &theme, &icons, &peers, in_live && !can_edit, paused, edit.missing);
                let form_w = (ui.available_width() * 0.54).clamp(400.0, 600.0);
                ui.horizontal_top(|ui| {
                    let h = dialog::remaining_height(ui, 420.0);
                    ui.allocate_ui_with_layout(vec2(form_w, h), egui::Layout::top_down(egui::Align::Min), |ui| form(ui, &theme, edit, None));
                    ui.add_space(16.0);
                    let right_w = ui.available_width().max(260.0);
                    ui.allocate_ui_with_layout(vec2(right_w, h), egui::Layout::top_down(egui::Align::Min), |ui| {
                        dialog::preview_and_values(ui, &theme, "modal-preview", |ui| preview(ui, &edit.draft, ui.available_width().min(460.0)), |ui| crate::editor::values::list(ui, &theme, &values));
                    });
                });
            }
            Part::Footer => {
                let broken = edit.json.as_ref().is_some_and(|j| j.error.is_some());
                let editable = !broken && !edit.missing && can_edit;
                let pending = in_live && editable && edit.draft != edit.seen;
                if in_live && !can_edit {
                    cancel = kit::secondary_button(ui, &theme, t!("Close")).clicked();
                } else {
                    ui.add_enabled_ui(editable, |ui| {
                        let primary = if in_live { t!("Done") } else { t!("Apply and close") };
                        if kit::primary_button(ui, &theme, primary).clicked() {
                            (apply, close) = (true, true);
                        }
                        apply |= kit::secondary_button(ui, &theme, t!("Apply")).on_hover_text(t!("Put it on the block and keep editing")).clicked();
                    });
                    if !in_live {
                        cancel = kit::secondary_button(ui, &theme, t!("Cancel")).clicked();
                    }
                }
                if broken {
                    ui.label(RichText::new(t!("Fix the JSON first")).size(12.0).color(theme.warning));
                } else {
                    super::live_footer_status(ui, &theme, in_live, can_edit, pending);
                }
            }
        },
    );
    crate::editor::values::set_scope(ui.ctx(), None);
    if req_access {
        ed.live_perm_request = Some(circuit_sync::live::PermRequest::Workspace { ws: ws.clone() });
    }
    if apply {
        let Some(edit) = ed.builders.get_modal(id) else { return };
        let (ws, node, key, value) = (edit.ws.clone(), edit.node.clone(), edit.key.clone(), edit.draft.clone());
        if let Some(n) = ed.project.as_mut().and_then(|p| p.workspaces.get_mut(&ws)).and_then(|w| w.nodes.get_mut(&node)) {
            n.values.insert(key, value.clone());
            ed.edited = true;
            ed.refresh_forms();
            if in_live {
                ed.live_revision += 1;
            }
            if close {
                ed.builders.remove(id);
            } else if let Some(edit) = ed.builders.get_modal_mut(id) {
                edit.seen = value;
                edit.last_sync = Some(std::time::Instant::now());
            }
        } else {
            ed.log(crate::editor::Level::Error, t!("That block is no longer in the workspace, so the changes couldn't be applied."));
        }
    } else if cancel {
        ed.builders.remove(id);
    } else if in_live && can_edit {
        let sync_now = ed.builders.get_modal(id).and_then(|edit| {
            let broken = edit.json.as_ref().is_some_and(|j| j.error.is_some());
            if edit.missing || broken || edit.draft == edit.seen {
                return None;
            }
            match edit.last_sync {
                Some(t) if t.elapsed() < super::LIVE_PUSH_DELAY => {
                    ui.ctx().request_repaint_after(super::LIVE_PUSH_DELAY.saturating_sub(t.elapsed()));
                    None
                }
                _ => Some((edit.ws.clone(), edit.node.clone(), edit.key.clone(), edit.draft.clone())),
            }
        });
        if let Some((ws, node, key, value)) = sync_now
            && let Some(n) = ed.project.as_mut().and_then(|p| p.workspaces.get_mut(&ws)).and_then(|w| w.nodes.get_mut(&node))
        {
            n.values.insert(key, value.clone());
            ed.edited = true;
            ed.refresh_forms();
            ed.live_revision += 1;
            if let Some(edit) = ed.builders.get_modal_mut(id) {
                edit.seen = value;
                edit.last_sync = Some(std::time::Instant::now());
            }
        }
    }
}

/// Builder | JSON, then the title, custom id and parts, or the JSON. `values`
/// (from earlier blocks) are listed at the end, when given.
fn form(ui: &mut Ui, theme: &Theme, edit: &mut ModalEdit, values: Option<&crate::editor::values::Scope>) {
    if let Some(json) = json_view::switch(ui, theme, edit.json.is_some()) {
        if json {
            edit.json = Some(JsonText::new(&edit.draft));
        } else if edit.json.as_ref().is_none_or(|j| j.error.is_none()) {
            edit.json = None;
        }
    }
    ui.add_space(8.0);
    if let Some(jt) = &mut edit.json {
        let help = t!("The form as Discord's JSON: { title, custom_id, components }. Edit it, or paste a modal (from the Discord docs); it applies as soon as it is valid.");
        if let Some(v) = json_view::editor(ui, theme, ui.scope_id().with("modal-json"), jt, help) {
            match from_json(&v) {
                Ok(f) => edit.draft = f,
                Err(e) => jt.error = Some(e),
            }
        }
        return;
    }
    let ids = answer_ids(&edit.draft);
    ui.label(RichText::new(tf!("{count} of {max} parts", count = parts(&edit.draft).len(), max = MAX_PARTS)).size(12.0).color(theme.text_muted));
    for p in problems(&edit.draft).iter().take(4) {
        ui.label(RichText::new(format!("• {p}")).size(12.0).color(theme.warning));
    }
    ui.add_space(6.0);
    // A fixed id, so the boxes keep theirs (and focus) when a problem line comes or goes.
    let form_id = ui.scope_id().with("modal-form-scope");
    ui.scope_builder(egui::UiBuilder::new().scope_id(form_id), |ui| {
        ScrollArea::vertical().id_salt("modal-form").max_height(dialog::remaining_height(ui, 300.0)).auto_shrink([false, false]).show(ui, |ui| {
            ui.set_width(ui.available_width() - 12.0);
            Frame::new().fill(theme.panel_header).stroke(Stroke::new(1.0, theme.line)).corner_radius(9).inner_margin(Margin::same(10)).show(ui, |ui| {
                ui.set_width(ui.available_width());
                line(ui, &mut edit.draft, "title", t!("Up to 45 characters"), t!("Title"));
                line(ui, &mut edit.draft, "custom_id", t!("Modal Submitted matches this"), t!("Custom id"));
            });
            ui.add_space(6.0);
            parts_editor(ui, theme, list_mut(&mut edit.draft, "components"));
            if !ids.is_empty() {
                ui.add_space(8.0);
                answers_hint(ui, theme, &ids);
            }
            if let Some(values) = values {
                ui.add_space(12.0);
                if dialog::values_heading(ui, theme) {
                    crate::editor::values::list(ui, theme, values);
                }
            }
        });
    });
}

/// The answer ids: Modal Submitted (with this form's custom id) gives each
/// as an output of its own, of its kind.
fn answers_hint(ui: &mut Ui, theme: &Theme, ids: &[String]) {
    ui.horizontal_wrapped(|ui| {
        ui.label(RichText::new(tf!("Modal Submitted gives each answer as an output of its own: {ids}", ids = ids.join(", "))).size(12.0).color(theme.text_muted));
    });
}

/// The form's parts, with Up, Down, Remove and an Add menu.
fn parts_editor(ui: &mut Ui, theme: &Theme, list: &mut Vec<Value>) {
    let (mut remove, mut swap) = (None, None);
    let len = list.len();
    for (i, c) in list.iter_mut().enumerate() {
        ui.push_id(i, |ui| {
            card(ui, theme, &kind_name(c), i, len, &mut remove, &mut swap, true, |ui| body(ui, theme, c));
        });
    }
    if let Some((a, b)) = swap {
        list.swap(a, b);
    }
    if let Some(i) = remove {
        list.remove(i);
    }
    let full = list.len() >= MAX_PARTS;
    let resp = ui.add_enabled_ui(!full, |ui| kit::button(ui, theme, t!("+ Add to the form"))).inner;
    let resp = if full { resp.on_disabled_hover_text(tf!("A form has up to {max} parts.", max = MAX_PARTS)) } else { resp };
    egui::Popup::menu(&resp).id(ui.scope_id().with("add-menu")).show(|ui| {
        ui.set_min_width(260.0);
        for (what, label) in ADDABLE {
            if kit::menu_item(ui, crate::i18n::t(label), None, true).clicked() {
                // One above the highest number an answer id ends in: the number of
                // parts plus one gave an id a second time after a part was removed.
                let n = list.iter().filter_map(input_of).map(|i| crate::builders::layout::id_number(text_of(i, "custom_id"))).max().unwrap_or(0) + 1;
                list.push(new_part(what, n));
            }
        }
    });
}

/// The controls for one part.
fn body(ui: &mut Ui, theme: &Theme, c: &mut Value) {
    if ty(c) == kind::TEXT {
        text_area(ui, c, "content", t!("Markdown: # Heading, **bold**, -# small text, [link](https://…)"));
        return;
    }
    if ty(c) != kind::LABEL {
        ui.label(RichText::new(t!("Edit this part as JSON.")).size(12.0).color(theme.text_muted));
        return;
    }
    line(ui, c, "label", t!("Up to 45 characters"), t!("Question"));
    line(ui, c, "description", t!("Optional: smaller text under the question"), t!("Hint"));
    if !c.get("component").is_some_and(Value::is_object) {
        c["component"] = json!({ "type": kind::TEXT_INPUT, "custom_id": "answer", "style": 1 });
    }
    let input = &mut c["component"];
    ui.add_space(4.0);
    match ty(input) {
        kind::TEXT_INPUT => text_input_editor(ui, theme, input),
        kind::FILE_UPLOAD => {
            line(ui, input, "custom_id", t!("The answer's name in Modal Submitted"), t!("Answer id"));
            ui.horizontal(|ui| {
                ui.set_min_height(kit::input_height(ui));
                label_column(ui, egui::Label::new(RichText::new(t!("How many files")).size(12.5)));
                number(ui, input, "min_values", t!("At least"));
                number(ui, input, "max_values", t!("At most"));
            });
            let mut types_text = list_of(input, "file_types").iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ");
            ui.horizontal(|ui| {
                ui.set_min_height(kit::input_height(ui));
                let name = label_column(ui, egui::Label::new(RichText::new(t!("Allowed file types")).size(12.5)));
                let w = ui.available_width();
                if ui.add(kit::TextLine::new(&mut types_text).hint(t!("Optional: image, video, audio, .pdf")).width(w)).labelled_by(name).changed() {
                    let list: Vec<Value> = types_text.split(',').map(str::trim).filter(|s| !s.is_empty()).map(|s| json!(s)).collect();
                    if list.is_empty() {
                        if let Some(m) = input.as_object_mut() {
                            m.remove("file_types");
                        }
                    } else {
                        input["file_types"] = Value::Array(list);
                    }
                }
            });
            required(ui, theme, input);
        }
        kind::RADIO_GROUP => {
            line(ui, input, "custom_id", t!("The answer's name in Modal Submitted"), t!("Answer id"));
            choice_options_editor(ui, theme, input, true);
            required(ui, theme, input);
        }
        kind::CHECKBOX_GROUP => {
            line(ui, input, "custom_id", t!("The answer's name in Modal Submitted"), t!("Answer id"));
            ui.horizontal(|ui| {
                ui.set_min_height(kit::input_height(ui));
                label_column(ui, egui::Label::new(RichText::new(t!("How many")).size(12.5)));
                number(ui, input, "min_values", t!("At least"));
                number(ui, input, "max_values", t!("At most"));
            });
            choice_options_editor(ui, theme, input, false);
            required(ui, theme, input);
        }
        kind::CHECKBOX => {
            line(ui, input, "custom_id", t!("The answer's name in Modal Submitted"), t!("Answer id"));
            ui.horizontal(|ui| {
                let mut on = input.get("default").and_then(Value::as_bool).unwrap_or(false);
                let name = ui.label(RichText::new(t!("Ticked at first")).color(theme.text)).id;
                if kit::toggle(ui, &mut on, theme).labelled_by(name).changed() {
                    input["default"] = json!(on);
                }
            });
        }
        kind::COLOR_PICKER => {
            line(ui, input, "custom_id", t!("The answer's name in Modal Submitted"), t!("Answer id"));
            ui.horizontal(|ui| {
                ui.set_min_height(kit::input_height(ui));
                let mut has_default = input.get("default").is_some_and(|v| !v.is_null());
                let name = label_column(ui, egui::Label::new(RichText::new(t!("Default color")).size(12.5)));
                if kit::toggle(ui, &mut has_default, theme).labelled_by(name).changed() {
                    if has_default {
                        input["default"] = json!(0x5865F2);
                    } else if let Some(m) = input.as_object_mut() {
                        m.remove("default");
                    }
                }
                let current = match input.get("default") {
                    Some(Value::Number(n)) => n.as_u64().map(|n| format!("#{:06X}", n & MAX_COLOR_RGB)),
                    Some(Value::String(s)) => Some(s.clone()),
                    _ => None,
                };
                if let Some(mut text) = current
                    && crate::builders::color::color_or_text(ui, theme, ui.scope_id().with("modal-color-default"), &mut text, 190.0)
                {
                    input["default"] = match crate::builders::color::parse_hex(&text) {
                        Some(color) if !text.contains("${") => json!(((color.r() as u32) << 16) | ((color.g() as u32) << 8) | color.b() as u32),
                        _ => json!(text),
                    };
                }
            });
            required(ui, theme, input);
        }
        t if t == kind::STRING_SELECT || kind::PICKERS.contains(&t) => {
            select_editor(ui, theme, input, true);
            required(ui, theme, input);
        }
        _ => {
            ui.label(RichText::new(t!("Edit this part as JSON.")).size(12.0).color(theme.text_muted));
        }
    }
}

/// Options editor for RadioGroup (2–10 options, <=1 default) and CheckboxGroup (1–10 options).
fn choice_options_editor(ui: &mut Ui, theme: &Theme, input: &mut Value, radio: bool) {
    let options = list_mut(input, "options");
    let mut remove = None;
    let mut set_default = None;
    for (i, o) in options.iter_mut().enumerate() {
        ui.push_id(("choice-opt", i), |ui| {
            Frame::new().stroke(Stroke::new(1.0, theme.line)).corner_radius(7).inner_margin(8).show(ui, |ui| {
                ui.set_width(ui.available_width());
                line(ui, o, "label", t!("What people see"), t!("Label"));
                line(ui, o, "value", t!("What the bot gets"), t!("Value"));
                line(ui, o, "description", t!("Optional, under the label"), t!("Description"));
                ui.horizontal(|ui| {
                    let mut on = o.get("default").and_then(Value::as_bool).unwrap_or(false);
                    let label = if radio { t!("Picked at first") } else { t!("Ticked at first") };
                    if kit::checkbox(ui, theme, &mut on, label).changed() {
                        if radio && on {
                            set_default = Some(i);
                        } else if on {
                            o["default"] = json!(true);
                        } else if let Some(m) = o.as_object_mut() {
                            m.remove("default");
                        }
                    }
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if kit::danger_button(ui, theme, t!("Remove option")).clicked() {
                            remove = Some(i);
                        }
                    });
                });
            });
        });
        ui.add_space(4.0);
    }
    if let Some(chosen) = set_default {
        for (i, o) in options.iter_mut().enumerate() {
            if i == chosen {
                o["default"] = json!(true);
            } else if let Some(m) = o.as_object_mut() {
                m.remove("default");
            }
        }
    }
    if let Some(i) = remove {
        options.remove(i);
    }
    if options.len() < 10 && kit::button(ui, theme, t!("+ Add option")).clicked() {
        let n = options.len() + 1;
        options.push(json!({ "label": format!("Option {n}"), "value": format!("option{n}") }));
    }
    ui.add_space(4.0);
    line(ui, input, "options_from", "${options}", t!("Options from list"));
    if !text_of(input, "options_from").trim().is_empty() {
        kit::hint(ui, theme, t!("List of texts, { label, value, description } objects, or roles/channels/members (up to 10)."));
    }
}

/// Required, which Discord takes as true when it is left out.
fn required(ui: &mut Ui, theme: &Theme, input: &mut Value) {
    ui.horizontal(|ui| {
        let mut on = input.get("required").and_then(Value::as_bool).unwrap_or(true);
        let name = ui.label(RichText::new(t!("Must be answered")).color(theme.text)).id;
        if kit::toggle(ui, &mut on, theme).labelled_by(name).changed() {
            input["required"] = json!(on);
        }
    });
}

fn text_input_editor(ui: &mut Ui, theme: &Theme, input: &mut Value) {
    line(ui, input, "custom_id", t!("The answer's name in Modal Submitted"), t!("Answer id"));
    let style = input.get("style").and_then(Value::as_u64).unwrap_or(1);
    ui.horizontal(|ui| {
        ui.set_min_height(kit::input_height(ui));
        let name = label_column(ui, egui::Label::new(RichText::new(t!("Box")).size(12.5)));
        let current = STYLES.iter().find(|s| s.0 == style).map(|s| crate::i18n::t(s.1)).unwrap_or(t!("One line"));
        let mut picked = style;
        kit::dropdown(ui, ui.scope_id().with("style"), 180.0, current, |ui| {
            for (s, l) in STYLES {
                ui.selectable_value(&mut picked, s, crate::i18n::t(l));
            }
        })
        .labelled_by(name);
        if picked != style {
            input["style"] = json!(picked);
        }
    });
    line(ui, input, "placeholder", t!("Gray hint text in the empty box"), t!("Placeholder"));
    line(ui, input, "value", t!("Text already in the box"), t!("Starts with"));
    ui.horizontal(|ui| {
        ui.set_min_height(kit::input_height(ui));
        label_column(ui, egui::Label::new(RichText::new(t!("Characters")).size(12.5)));
        number(ui, input, "min_length", t!("At least"));
        number(ui, input, "max_length", t!("At most"));
    });
    required(ui, theme, input);
}

// ---- The preview ------------------------------------------------------------

/// The form as Discord shows it: a dialog with the title, the questions and
/// texts, and Cancel and Submit. `width` is the dialog's.
pub fn preview(ui: &mut Ui, form: &Value, width: f32) {
    Frame::new().fill(discord::CHAT).stroke(Stroke::new(1.0, discord::BORDER)).corner_radius(10).inner_margin(Margin::same(16)).show(ui, |ui| {
        let w = width - 34.0;
        ui.set_width(w);
        ui.spacing_mut().item_spacing.y = 6.0;
        ui.horizontal(|ui| {
            let title = match text_of(form, "title") {
                "" => t!("Form").to_string(),
                t => t.to_string(),
            };
            ui.label(RichText::new(title).size(18.0).strong().color(discord::STRONG));
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                // Discord's close cross, drawn: the fonts have no ✕.
                let (r, _) = ui.allocate_exact_size(vec2(12.0, 12.0), egui::Sense::hover());
                let stroke = Stroke::new(1.6, discord::MUTED);
                ui.painter().line_segment([r.left_top(), r.right_bottom()], stroke);
                ui.painter().line_segment([r.right_top(), r.left_bottom()], stroke);
            });
        });
        ui.add_space(6.0);
        parts_preview(ui, form, w);
        ui.add_space(8.0);
        // A row of its own height: a right-to-left layout alone takes all the
        // height left, and the buttons would stretch to fill it.
        ui.allocate_ui_with_layout(vec2(w, 34.0), egui::Layout::right_to_left(egui::Align::Center), |ui| {
            Frame::new().fill(discord::button(1)).corner_radius(4).inner_margin(Margin::symmetric(16, 7)).show(ui, |ui| {
                ui.label(RichText::new(t!("Submit")).size(13.5).color(Color32::WHITE));
            });
            ui.add_space(8.0);
            ui.label(RichText::new(t!("Cancel")).size(13.5).color(discord::TEXT));
        });
    });
}

/// The form's parts as Discord shows them, for the preview inside a block.
pub fn block_preview(ui: &mut Ui, form: &Value, width: f32) {
    let width = width.min(440.0);
    Frame::new().fill(discord::CHAT).corner_radius(6).inner_margin(Margin::same(10)).show(ui, |ui| {
        ui.set_width(width - 20.0);
        ui.spacing_mut().item_spacing.y = 6.0;
        ui.label(RichText::new(text_of(form, "title")).size(14.5).strong().color(discord::STRONG));
        if parts(form).is_empty() {
            ui.label(RichText::new(t!("Empty: add questions in the builder")).size(12.0).color(discord::MUTED));
        }
        parts_preview(ui, form, width - 20.0);
    });
}

/// How wide a block's preview of `form` wants to be (the whole box): as wide
/// as its title, questions and texts on one line, but no wider than Discord's
/// forms.
pub fn block_preview_width(painter: &egui::Painter, form: &Value) -> f32 {
    let one_line = |t: &str, size: f32| painter.layout_no_wrap(t.to_string(), egui::FontId::proportional(size), Color32::WHITE).size().x;
    let mut inner = one_line(text_of(form, "title"), 14.5).max(220.0);
    for c in parts(form) {
        let w = match ty(c) {
            kind::TEXT => markdown_width(painter, text_of(c, "content")),
            kind::LABEL => one_line(&format!("{} *", text_of(c, "label")), 14.0).max(one_line(text_of(c, "description"), 12.5)),
            _ => 0.0,
        };
        inner = inner.max(w);
    }
    (inner + 20.0).min(440.0)
}

fn markdown_width(painter: &egui::Painter, text: &str) -> f32 {
    crate::builders::markdown::layout(painter, text, crate::builders::markdown::Kind::Full, 14.0, discord::TEXT, 10_000.0).size().x
}

fn parts_preview(ui: &mut Ui, form: &Value, width: f32) {
    for c in parts(form) {
        match ty(c) {
            kind::TEXT => markdown(ui, text_of(c, "content"), width),
            kind::LABEL => {
                let input = c.get("component").unwrap_or(&Value::Null);
                let star = if ty(input) != 0 && ty(input) != kind::CHECKBOX && input.get("required").and_then(Value::as_bool).unwrap_or(true) { " *" } else { "" };
                ui.add_space(2.0);
                ui.label(RichText::new(format!("{}{star}", text_of(c, "label"))).size(14.0).strong().color(discord::STRONG));
                let hint = text_of(c, "description");
                if !hint.is_empty() {
                    ui.label(RichText::new(hint).size(12.5).color(discord::MUTED));
                }
                input_preview(ui, input, width);
            }
            _ => {
                ui.label(RichText::new(kind_name(c)).size(12.0).italics().color(discord::MUTED));
            }
        }
    }
}

fn input_preview(ui: &mut Ui, input: &Value, width: f32) {
    match ty(input) {
        kind::TEXT_INPUT => {
            let tall = input.get("style").and_then(Value::as_u64) == Some(2);
            let (text, color) = match (text_of(input, "value"), text_of(input, "placeholder")) {
                (v, _) if !v.is_empty() => (v, discord::TEXT),
                (_, p) => (p, discord::MUTED),
            };
            Frame::new().fill(discord::DARK).stroke(Stroke::new(1.0, discord::BORDER)).corner_radius(4).inner_margin(Margin::symmetric(10, 9)).show(ui, |ui| {
                ui.set_width(width - 22.0);
                ui.set_min_height(if tall { 64.0 } else { 0.0 });
                ui.label(RichText::new(text).size(13.5).color(color));
            });
        }
        kind::FILE_UPLOAD => {
            let (r, _) = ui.allocate_exact_size(vec2(width, 58.0), egui::Sense::hover());
            ui.painter().rect_filled(r, 6.0, discord::DARK);
            let dash = Stroke::new(1.0, discord::BORDER);
            for (a, b) in [(r.left_top(), r.right_top()), (r.right_top(), r.right_bottom()), (r.right_bottom(), r.left_bottom()), (r.left_bottom(), r.left_top())] {
                ui.painter().add(egui::Shape::dashed_line(&[a, b], dash, 5.0, 4.0));
            }
            ui.painter().text(r.center(), egui::Align2::CENTER_CENTER, t!("Drag files here, or click to choose"), egui::FontId::proportional(12.5), discord::MUTED);
        }
        kind::RADIO_GROUP | kind::CHECKBOX_GROUP => {
            let radio = ty(input) == kind::RADIO_GROUP;
            for opt in list_of(input, "options") {
                let picked = opt.get("default").and_then(Value::as_bool).unwrap_or(false);
                Frame::new()
                    .fill(discord::DARK)
                    .stroke(Stroke::new(1.0, if picked { discord::button(1) } else { discord::BORDER }))
                    .corner_radius(5)
                    .inner_margin(Margin::symmetric(10, 7))
                    .show(ui, |ui| {
                        ui.set_width(width - 22.0);
                        ui.horizontal(|ui| {
                            let (r, _) = ui.allocate_exact_size(vec2(16.0, 16.0), egui::Sense::hover());
                            if radio {
                                ui.painter().circle_stroke(r.center(), 7.0, Stroke::new(1.5, if picked { discord::button(1) } else { discord::MUTED }));
                                if picked {
                                    ui.painter().circle_filled(r.center(), 3.8, discord::button(1));
                                }
                            } else {
                                let fill = if picked { discord::button(1) } else { Color32::TRANSPARENT };
                                ui.painter().rect(r.shrink(1.0), 3.0, fill, Stroke::new(1.5, if picked { discord::button(1) } else { discord::MUTED }), egui::StrokeKind::Inside);
                                if picked {
                                    let p = r.center();
                                    let s = Stroke::new(1.8, Color32::WHITE);
                                    ui.painter().line_segment([p + vec2(-3.5, 0.5), p + vec2(-1.0, 3.0)], s);
                                    ui.painter().line_segment([p + vec2(-1.0, 3.0), p + vec2(4.0, -3.0)], s);
                                }
                            }
                            ui.vertical(|ui| {
                                ui.spacing_mut().item_spacing.y = 1.0;
                                ui.label(RichText::new(text_of(opt, "label")).size(13.5).color(discord::STRONG));
                                let desc = text_of(opt, "description");
                                if !desc.is_empty() {
                                    ui.label(RichText::new(desc).size(12.0).color(discord::MUTED));
                                }
                            });
                        });
                    });
            }
            let dyn_opts = text_of(input, "options_from").trim();
            if !dyn_opts.is_empty() {
                Frame::new()
                    .fill(discord::DARK)
                    .stroke(Stroke::new(1.0, discord::BORDER))
                    .corner_radius(5)
                    .inner_margin(Margin::symmetric(10, 7))
                    .show(ui, |ui| {
                        ui.set_width(width - 22.0);
                        ui.label(RichText::new(tf!("Dynamic options from {source}", source = dyn_opts)).size(12.0).italics().color(discord::LINK));
                    });
            }
        }
        kind::CHECKBOX => {
            let picked = input.get("default").and_then(Value::as_bool).unwrap_or(false);
            ui.horizontal(|ui| {
                let (r, _) = ui.allocate_exact_size(vec2(18.0, 18.0), egui::Sense::hover());
                let fill = if picked { discord::button(1) } else { discord::DARK };
                ui.painter().rect(r.shrink(1.0), 4.0, fill, Stroke::new(1.5, if picked { discord::button(1) } else { discord::BORDER }), egui::StrokeKind::Inside);
                if picked {
                    let p = r.center();
                    let s = Stroke::new(2.0, Color32::WHITE);
                    ui.painter().line_segment([p + vec2(-4.0, 0.5), p + vec2(-1.0, 3.5)], s);
                    ui.painter().line_segment([p + vec2(-1.0, 3.5), p + vec2(4.5, -3.5)], s);
                }
                ui.label(RichText::new(if picked { t!("Ticked") } else { t!("Not ticked") }).size(12.5).color(discord::MUTED));
            });
        }
        kind::COLOR_PICKER => {
            let (swatch, label) = match input.get("default") {
                Some(Value::Number(n)) if n.as_u64().is_some_and(|v| v <= MAX_COLOR_RGB) => {
                    let v = n.as_u64().unwrap();
                    (Color32::from_rgb((v >> 16) as u8, (v >> 8) as u8, v as u8), format!("#{:06X}", v))
                }
                Some(Value::String(s)) if !s.trim().is_empty() => {
                    let c = crate::builders::color::parse_hex(s).unwrap_or(discord::button(1));
                    (c, s.trim().to_string())
                }
                _ => (discord::button(1), t!("Pick a color").to_string()),
            };
            let box_w = (width - 22.0).max(80.0);
            Frame::new().fill(discord::DARK).stroke(Stroke::new(1.0, discord::BORDER)).corner_radius(4).inner_margin(Margin::symmetric(10, 8)).show(ui, |ui| {
                ui.set_width(box_w);
                ui.horizontal(|ui| {
                    let (r, _) = ui.allocate_exact_size(vec2(18.0, 18.0), egui::Sense::hover());
                    ui.painter().rect(r, 4.0, swatch, Stroke::new(1.0, discord::BORDER), egui::StrokeKind::Inside);
                    ui.add(egui::Label::new(RichText::new(label).size(13.0).color(discord::TEXT)).truncate());
                });
            });
        }
        _ if is_select(input) => {
            let placeholder = match text_of(input, "placeholder") {
                "" => t!("Make a selection").to_string(),
                p => p.to_string(),
            };
            let dyn_opts = text_of(input, "options_from").trim();
            let box_w = (width - 22.0).max(80.0);
            Frame::new().fill(discord::DARK).stroke(Stroke::new(1.0, discord::BORDER)).corner_radius(4).inner_margin(Margin::symmetric(10, 9)).show(ui, |ui| {
                ui.set_width(box_w);
                ui.horizontal(|ui| {
                    ui.spacing_mut().item_spacing.x = 6.0;
                    let text_w = (box_w - 18.0).max(40.0);
                    ui.allocate_ui_with_layout(vec2(text_w, 18.0), egui::Layout::left_to_right(egui::Align::Center), |ui| {
                        ui.add(egui::Label::new(RichText::new(placeholder).size(13.5).color(discord::MUTED)).truncate());
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let (r, _) = ui.allocate_exact_size(vec2(10.0, 6.0), egui::Sense::hover());
                        ui.painter().add(egui::Shape::convex_polygon(vec![r.left_top(), r.right_top(), r.center_bottom()], discord::TEXT, Stroke::NONE));
                    });
                });
            });
            if !dyn_opts.is_empty() {
                ui.allocate_ui_with_layout(vec2(width.max(102.0), 16.0), egui::Layout::left_to_right(egui::Align::Center), |ui| {
                    ui.add(egui::Label::new(RichText::new(tf!("Dynamic options from {source}", source = dyn_opts)).size(11.0).italics().color(discord::LINK)).truncate());
                });
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A question whose menu lists its options as texts is refused, not
    /// handed to the builder (which writes into each option).
    #[test]
    fn parts_that_are_not_objects_are_refused() {
        let form = json!({ "title": "T", "custom_id": "f", "components": [{ "type": 18, "label": "Pick", "component": { "type": 3, "custom_id": "c", "options": ["a", "b"] } }] });
        assert!(from_json(&form).unwrap_err().contains("must be an object"));
        assert!(from_json(&json!({ "components": [{ "type": 18, "label": "Q", "component": "box" }] })).is_err());
        let edit = ModalEdit::new("w", "n", "k", &form);
        assert!(edit.json.is_some_and(|j| j.error.is_some()));
    }

    #[test]
    fn forms_are_read_and_checked() {
        let modal = json!({ "title": "Apply", "custom_id": "apply:${user.id}", "components": [
            { "type": 10, "content": "## Staff application" },
            { "type": 18, "label": "Your age", "description": "In years", "component": { "type": 4, "custom_id": "age", "style": 1, "max_length": 3 } },
            { "type": 18, "label": "Why us?", "component": { "type": 4, "custom_id": "why", "style": 2 } },
            { "type": 18, "label": "Team", "component": { "type": 3, "custom_id": "team", "options": [{ "label": "Mods", "value": "mods" }] } },
            { "type": 18, "label": "Proof", "component": { "type": 19, "custom_id": "proof", "min_values": 1, "max_values": 2 } }
        ] });
        let form = from_json(&modal).unwrap();
        assert_eq!(form, modal, "nothing is lost on the way");
        assert!(problems(&form).is_empty(), "{:?}", problems(&form));
        assert_eq!(answer_ids(&form), ["age", "why", "team", "proof"]);
    }

    #[test]
    fn text_inputs_in_rows_become_questions() {
        let old = json!({ "title": "T", "custom_id": "f", "components": [{ "type": 1, "components": [{ "type": 4, "custom_id": "name", "label": "Name", "style": 1 }] }] });
        let form = from_json(&old).unwrap();
        assert_eq!(parts(&form)[0], json!({ "type": 18, "label": "Name", "component": { "type": 4, "custom_id": "name", "style": 1 } }));
        let bare = from_json(&json!([{ "type": 10, "content": "x" }])).unwrap();
        assert_eq!((text_of(&bare, "title"), text_of(&bare, "custom_id")), ("Tell us more", "my-form"), "a list alone gets a title and id");
        assert!(from_json(&json!([{ "content": "no type" }])).is_err());
        assert!(from_json(&json!("text")).is_err());
    }

    #[test]
    fn problems_name_what_discord_refuses() {
        let form = json!({ "title": "", "custom_id": "f", "components": [
            { "type": 18, "label": "A", "component": { "type": 4, "custom_id": "same" } },
            { "type": 18, "label": "B", "component": { "type": 4, "custom_id": "same", "min_length": 10, "max_length": 5 } },
            { "type": 18, "label": "C", "component": { "type": 3, "custom_id": "c", "options": [] } },
            { "type": 10, "content": " " },
            { "type": 18, "label": "D", "component": { "type": 19, "custom_id": "d", "max_values": 11 } },
            { "type": 18, "label": "E", "component": { "type": 4, "custom_id": "e" } }
        ] });
        let p = problems(&form).join("\n");
        for want in ["title", "used twice", "least number", "1 to 25", "text is empty", "1 to 10 files", "Discord allows 5"] {
            assert!(p.contains(want), "{want}: {p}");
        }
        assert!(problems(&json!({ "title": "T", "custom_id": "f", "components": [{ "type": 10, "content": "x" }] })).iter().any(|p| p.contains("at least one question")));
    }

    /// Discord's limits (from its docs) on a form's boxes, menus and uploads.
    #[test]
    fn problems_follow_discords_form_limits() {
        let form = json!({ "title": "T", "custom_id": "f", "components": [
            { "type": 18, "label": "A", "component": { "type": 4, "custom_id": "a", "placeholder": "p".repeat(101), "value": "v".repeat(4001) } },
            { "type": 18, "label": "B", "component": { "type": 3, "custom_id": "b", "max_values": 5, "options": [{ "label": "One", "value": "1" }] } },
            { "type": 18, "label": "C", "component": { "type": 5, "custom_id": "c", "max_values": 30 } },
            { "type": 18, "label": "D", "component": { "type": 19, "custom_id": "d", "min_values": 4, "max_values": 2, "file_types": [".a", ".b", ".c", ".d", ".e", ".f", ".g", ".h", ".i", ".j", ".k"] } }
        ] });
        let p = problems(&form).join("\n");
        for want in ["box's placeholder has up to 100", "filled-in text has up to 4000", "more than it has options", "1 to 25 at most", "least number of files is above its most", "up to 10 file types"] {
            assert!(p.contains(want), "{want} in:\n{p}");
        }
        // Text already in a box must fit the box's own lengths (Discord
        // refuses the form otherwise); a ${…} is only known when it runs.
        let colour = |value: &str| json!({ "title": "T", "custom_id": "f", "components": [{ "type": 18, "label": "Colour", "component": { "type": 4, "custom_id": "c", "min_length": 7, "max_length": 7, "value": value } }] });
        assert!(problems(&colour("#FFF")).iter().any(|p| p.contains("must fit its least and most")));
        assert!(problems(&colour("#FF5CA8")).is_empty() && problems(&colour("${colour}")).is_empty());
    }

    /// RadioGroup (21), CheckboxGroup (22), Checkbox (23), FileUpload file_types,
    /// disabled modal select, min_values 0 with required, and combined TextDisplay 4000 limit.
    #[test]
    fn radio_checkbox_and_modal_v2_limits_are_checked() {
        let valid = json!({ "title": "Survey", "custom_id": "survey", "components": [
            { "type": 18, "label": "Plan", "component": { "type": 21, "custom_id": "plan", "options": [{ "label": "Free", "value": "free", "default": true }, { "label": "Pro", "value": "pro" }], "required": true } },
            { "type": 18, "label": "Topics", "component": { "type": 22, "custom_id": "topics", "min_values": 1, "max_values": 2, "options": [{ "label": "News", "value": "news" }, { "label": "Tips", "value": "tips" }], "required": true } },
            { "type": 18, "label": "Terms", "component": { "type": 23, "custom_id": "terms", "default": false } },
            { "type": 18, "label": "Doc", "component": { "type": 19, "custom_id": "doc", "min_values": 1, "max_values": 2, "file_types": ["image", ".pdf", "application/json"] } }
        ] });
        let parsed = from_json(&valid).unwrap();
        assert!(problems(&parsed).is_empty(), "{:?}", problems(&parsed));
        assert_eq!(answer_ids(&parsed), ["plan", "topics", "terms", "doc"]);

        let broken = json!({ "title": "Bad", "custom_id": "bad", "components": [
            { "type": 10, "content": "a".repeat(2500) },
            { "type": 10, "content": "b".repeat(1600) },
            { "type": 18, "label": "Radio", "component": { "type": 21, "custom_id": "r", "options": [{ "label": "Only", "value": "1", "default": true }] } },
            { "type": 18, "label": "Checks", "component": { "type": 22, "custom_id": "c", "min_values": 0, "max_values": 3, "required": true, "options": [{ "label": "A", "value": "a" }, { "label": "B", "value": "a" }] } },
            { "type": 18, "label": "Box", "component": { "type": 23, "custom_id": "b", "required": true } }
        ] });
        let p = problems(&broken).join("\n");
        for want in ["4000", "2 to 10 options", "more ticks than it has options", "at least 1 tick", "Two options have the value", "doesn't take a “required”"] {
            assert!(p.contains(want), "{want} in:\n{p}");
        }
        let bad_sel = json!({ "title": "S", "custom_id": "s", "components": [
            { "type": 18, "label": "Pick", "component": { "type": 3, "custom_id": "p", "disabled": true, "min_values": 0, "required": true, "options": [{ "label": "A", "value": "a" }] } }
        ] });
        let ps = problems(&bad_sel).join("\n");
        assert!(ps.contains("can't be disabled") && ps.contains("at least 1 choice"), "{ps}");

        let dyn_modal = json!({ "title": "Dynamic", "custom_id": "dyn", "components": [
            { "type": 18, "label": "Pick", "component": { "type": 3, "custom_id": "p", "options": [], "options_from": "${opts}", "max_values": 3 } },
            { "type": 18, "label": "Plan", "component": { "type": 21, "custom_id": "plan", "options": [], "options_from": "${plans}" } },
            { "type": 18, "label": "Tags", "component": { "type": 22, "custom_id": "tags", "options": [], "options_from": "${tags}", "max_values": 4 } },
            { "type": 18, "label": "Accent", "component": { "type": 28, "custom_id": "accent", "default": 0x5865F2, "required": false } },
            { "type": 18, "label": "Role color", "component": { "type": 28, "custom_id": "role_color", "default": "${role.hexColor}" } }
        ] });
        assert!(problems(&dyn_modal).is_empty(), "{:?}", problems(&dyn_modal));
        assert_eq!(answer_ids(&dyn_modal), ["p", "plan", "tags", "accent", "role_color"]);

        let bad_color = json!({ "title": "Color", "custom_id": "c", "components": [
            { "type": 18, "label": "Bad", "component": { "type": 28, "custom_id": "bad", "default": 16_777_216 } }
        ] });
        assert!(problems(&bad_color).iter().any(|p| p.contains("color picker's default color")), "{:?}", problems(&bad_color));
    }
}
