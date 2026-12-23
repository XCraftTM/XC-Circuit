//! Custom ids: the ids a project gives its buttons, menus and forms (in
//! layouts, forms and blocks such as Button), and the events that handle them
//! (Button Pressed, Select Menu Used, Modal Submitted). The events' Custom id
//! fields offer the ids there are, and Problems says when one side has no
//! partner: an event waiting for an id nothing uses, or a button nothing handles.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use circuit_core::{Project, Workspace};
use circuit_plugins::Registry;
use serde_json::Value;

/// A kind of thing with a custom id.
pub const BUTTON: &str = "button";
pub const SELECT: &str = "select";
pub const FORM: &str = "form";
pub const MENU_ACTION: &str = "menu_action";

/// One custom id the project gives something.
#[derive(Clone, Debug, PartialEq)]
pub struct Source {
    pub kind: &'static str,
    pub id: String,
    pub ws: String,
    pub node: String,
}

/// An event waiting for a custom id.
#[derive(Clone, Debug, PartialEq)]
pub struct Handler {
    pub kind: String,
    pub id: String,
    /// "equals", "starts" or "pattern".
    pub matching: String,
    pub ws: String,
    pub node: String,
}

/// What the project uses: the ids given (and whether some kind's ids are made
/// while the bot runs, so they can't be known) and the events waiting for them.
#[derive(Default, Debug)]
pub struct Ids {
    pub sources: Vec<Source>,
    pub handlers: Vec<Handler>,
    /// Kinds with ids that are connected or hold ${…}: not known before the bot runs.
    pub unknown: BTreeSet<&'static str>,
    /// Dynamic custom-id prefixes (e.g. from `buttons_from` or `Buttons from List`)
    /// offered as dropdown suggestions without triggering "unhandled" warnings.
    pub extra_suggestions: BTreeMap<&'static str, BTreeSet<String>>,
}

fn kind_of(name: &str) -> Option<&'static str> {
    [BUTTON, SELECT, FORM, MENU_ACTION].into_iter().find(|k| *k == name)
}

/// Collects them from the open project's workspaces that are on, leaving
/// out fields a block hides (as it shows itself): Show Modal's older Custom id
/// is hidden while its form comes from the Modal Builder, and isn't the form's id.
pub fn collect_for(ed: &mut crate::editor::Editor) -> Ids {
    let crate::editor::Editor { reg, engine, project, shapes, define_ctx, .. } = ed;
    let Some(project) = project.as_ref() else { return Ids::default() };
    shapes.begin();
    collect_with(project, reg, &mut |ws_key, ws, node_id| crate::editor::node_shape(reg, engine, shapes, ws_key, ws, node_id, define_ctx).map(|s| s.hidden.clone()).unwrap_or_default())
}

/// Collects them from the workspaces that are on, every field counted.
#[cfg(test)]
pub fn collect(project: &Project, reg: &Registry) -> Ids {
    collect_with(project, reg, &mut |_, _, _| HashSet::new())
}

/// Collects them, without the fields `hidden` names for a block.
fn collect_with(project: &Project, reg: &Registry, hidden: &mut dyn FnMut(&str, &Workspace, &str) -> HashSet<String>) -> Ids {
    let mut ids = Ids::default();
    for (ws_key, ws) in project.workspaces.iter().filter(|(_, w)| !w.disabled) {
        for (node_id, node) in &ws.nodes {
            let Some(def) = reg.block(&node.block) else { continue };
            // Only blocks with ids to give or wait for are looked at closer.
            let is_dynamic_buttons = def.id == "discord.buttons_from_list";
            let matters = is_dynamic_buttons || def.fields.values().any(|f| f.custom_id_of.is_some() || f.suggest.is_some() || matches!(f.type_name.as_str(), "layout" | "modal"));
            if !matters {
                continue;
            }
            if is_dynamic_buttons {
                let style_wired = ws.links_into(node_id, "style").next().is_some();
                let style = node.values.get("style").and_then(Value::as_str).unwrap_or("primary");
                if style_wired || style != "link" {
                    ids.unknown.insert(BUTTON);
                    if ws.links_into(node_id, "idPrefix").next().is_none() {
                        let prefix = node.values.get("idPrefix").and_then(Value::as_str).unwrap_or("btn:").trim();
                        if !prefix.is_empty() && !prefix.contains("${") {
                            ids.extra_suggestions.entry(BUTTON).or_default().insert(prefix.to_string());
                        }
                    }
                }
            }
            let hidden = hidden(ws_key, ws, node_id);
            for (key, f) in def.fields.iter().filter(|(k, _)| !hidden.contains(*k)) {
                let value = node.values.get(key).or(f.default.as_ref());
                let wired = ws.links_into(node_id, key).next().is_some();
                let mut give = |kind: &'static str, id: &str| {
                    let id = id.trim();
                    if id.is_empty() {
                        return;
                    }
                    if id.contains("${") {
                        ids.unknown.insert(kind);
                    } else {
                        ids.sources.push(Source { kind, id: id.to_string(), ws: ws_key.clone(), node: node_id.clone() });
                    }
                };
                match f.type_name.as_str() {
                    "layout" => {
                        if let Some(v) = value {
                            let mut suggest_prefix = |kind: &'static str, prefix: &str| {
                                let p = prefix.trim();
                                if !p.is_empty() && !p.contains("${") {
                                    ids.extra_suggestions.entry(kind).or_default().insert(p.to_string());
                                }
                            };
                            walk_layout(v.get("components").unwrap_or(&Value::Null), &mut give, &mut suggest_prefix);
                        }
                    }
                    "modal" => {
                        if let Some(id) = value.and_then(|v| v.get("custom_id")).and_then(Value::as_str) {
                            give(FORM, id);
                        }
                    }
                    _ => {}
                }
                if let Some(kind) = f.custom_id_of.as_deref().and_then(kind_of) {
                    if wired {
                        ids.unknown.insert(kind);
                    } else if let Some(id) = value.and_then(Value::as_str) {
                        give(kind, id);
                    }
                }
                if let Some(kind) = &f.suggest {
                    let id = value.and_then(Value::as_str).unwrap_or_default().trim().to_string();
                    let matching = node.values.get("match").and_then(Value::as_str).unwrap_or("equals").to_string();
                    if !id.is_empty() {
                        ids.handlers.push(Handler { kind: kind.clone(), id, matching, ws: ws_key.clone(), node: node_id.clone() });
                    }
                }
            }
        }
    }
    ids
}

/// The forms the project designs in the Modal Builder (Show Modal's form), in
/// the workspaces that are on, for blocks' `define()` (as `project.forms`):
/// `[{ customId, inputs: [{ id, kind, label }] }]`. An input's kind is
/// text, options, users, roles, mentionables, channels or files. Forms
/// with a worked-out id (`${…}`) are left out.
pub fn forms(project: &Project, reg: &Registry) -> Value {
    let mut out = Vec::new();
    for ws in project.workspaces.values().filter(|w| !w.disabled) {
        for node in ws.nodes.values() {
            let Some(def) = reg.block(&node.block) else { continue };
            for (key, f) in def.fields.iter().filter(|(_, f)| f.type_name == "modal") {
                let Some(form) = node.values.get(key).or(f.default.as_ref()) else { continue };
                let Some(id) = form.get("custom_id").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty() && !id.contains("${")) else { continue };
                let mut inputs = Vec::new();
                form_inputs(form.get("components").unwrap_or(&Value::Null), None, &mut inputs);
                out.push(serde_json::json!({ "customId": id, "inputs": inputs }));
            }
        }
    }
    Value::Array(out)
}

/// A form's inputs: inside labels (their question), and older rows.
fn form_inputs(list: &Value, label: Option<&str>, out: &mut Vec<Value>) {
    for c in list.as_array().into_iter().flatten() {
        let kind = match c.get("type").and_then(Value::as_u64).unwrap_or(0) {
            18 => {
                let question = c.get("label").and_then(Value::as_str);
                if let Some(inner) = c.get("component") {
                    form_inputs(&Value::Array(vec![inner.clone()]), question, out);
                }
                continue;
            }
            1 => {
                form_inputs(c.get("components").unwrap_or(&Value::Null), label, out);
                continue;
            }
            4 => "text",
            3 => "options",
            5 => "users",
            6 => "roles",
            7 => "mentionables",
            8 => "channels",
            19 => "files",
            21 => "radio",
            22 => "checkboxes",
            23 => "checkbox",
            28 => "color",
            _ => continue,
        };
        let Some(id) = c.get("custom_id").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()) else { continue };
        let label = label.or_else(|| c.get("label").and_then(Value::as_str)).unwrap_or(id);
        out.push(serde_json::json!({ "id": id, "kind": kind, "label": label }));
    }
}

/// Buttons (not links or premium), overflow menu action items (not links)
/// and select menus in a layout, nested ones (including Collapsibles) too.
fn walk_layout(list: &Value, give: &mut dyn FnMut(&'static str, &str), suggest_prefix: &mut dyn FnMut(&'static str, &str)) {
    for c in list.as_array().into_iter().flatten() {
        let ty = c.get("type").and_then(Value::as_u64).unwrap_or(0);
        let id = c.get("custom_id").and_then(Value::as_str);
        match (ty, id) {
            (2, Some(id)) if !matches!(c.get("style").and_then(Value::as_u64), Some(5 | 6)) => give(BUTTON, id),
            (3 | 5 | 6 | 7 | 8, Some(id)) => give(SELECT, id),
            (26, Some(id)) if c.get("style").and_then(Value::as_u64) != Some(3) => give(MENU_ACTION, id),
            _ => {}
        }
        // Dynamic buttons in a row (`buttons_from`) generate custom ids at runtime.
        if ty == 1 && c.get("buttons_from").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty()) {
            let style = c.get("button_style").and_then(Value::as_u64).unwrap_or(1);
            if style != 5 && style != 6 {
                give(BUTTON, "${buttons_from}");
                if let Some(prefix) = c.get("button_id_prefix").and_then(Value::as_str) {
                    suggest_prefix(BUTTON, prefix);
                }
            }
        }
        // Collapsible (type 24): walk each collapsible item's child components.
        if ty == 24 {
            for item in c.get("items").and_then(Value::as_array).into_iter().flatten() {
                walk_layout(item.get("components").unwrap_or(&Value::Null), give, suggest_prefix);
            }
        }
        // Overflow Menu (type 25): walk each group's MenuActionItems (type 26) and dynamic items_from.
        if ty == 25 {
            for group in c.get("groups").and_then(Value::as_array).into_iter().flatten() {
                if group.get("items_from").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty()) {
                    let style = group.get("item_style").and_then(Value::as_u64).unwrap_or(1);
                    if style != 3 {
                        give(MENU_ACTION, "${items_from}");
                        if let Some(prefix) = group.get("item_id_prefix").and_then(Value::as_str) {
                            suggest_prefix(MENU_ACTION, prefix);
                        }
                    }
                }
                walk_layout(group.get("components").unwrap_or(&Value::Null), give, suggest_prefix);
            }
        }
        if let Some(a) = c.get("accessory") {
            walk_layout(&Value::Array(vec![a.clone()]), give, suggest_prefix);
        }
        walk_layout(c.get("components").unwrap_or(&Value::Null), give, suggest_prefix);
    }
}

impl Handler {
    /// Whether this event runs for `id`, as the runtime matches it.
    pub fn takes(&self, id: &str) -> bool {
        match self.matching.as_str() {
            "starts" => id.starts_with(&self.id),
            // A pattern we can't read is taken as matching: no false alarm.
            "pattern" => regex::Regex::new(&self.id).map(|r| r.is_match(id)).unwrap_or(true),
            _ => id == self.id,
        }
    }
}

impl Ids {
    /// The ids of each kind, sorted, for the events' Custom id fields.
    pub fn suggestions(&self) -> BTreeMap<String, Vec<String>> {
        let mut out: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for s in &self.sources {
            out.entry(s.kind.to_string()).or_default().insert(s.id.clone());
        }
        for (k, set) in &self.extra_suggestions {
            out.entry((*k).to_string()).or_default().extend(set.iter().cloned());
        }
        out.into_iter().map(|(k, v)| (k, v.into_iter().collect())).collect()
    }

    /// What doesn't fit: (workspace, block, message).
    pub fn problems(&self) -> Vec<(String, String, String)> {
        let mut out = Vec::new();
        let noun = |kind: &str| match kind {
            SELECT => t!("menu"),
            FORM => t!("form"),
            MENU_ACTION => t!("menu item"),
            _ => t!("button"),
        };
        // An event waiting for an exact id nothing gives (unless such ids are made while running).
        for h in self.handlers.iter().filter(|h| h.matching == "equals" && !h.id.contains("${")) {
            let Some(kind) = kind_of(&h.kind) else { continue };
            if self.unknown.contains(kind) || self.sources.iter().any(|s| s.kind == kind && s.id == h.id) {
                continue;
            }
            out.push((h.ws.clone(), h.node.clone(), tf!("no {thing} has the custom id “{id}”, so this never runs: check it is spelled like the {thing}'s", thing = noun(kind), id = h.id)));
        }
        // A button, menu or form no event takes.
        let mut told = BTreeSet::new();
        for s in &self.sources {
            if self.handlers.iter().any(|h| h.kind == s.kind && h.takes(&s.id)) || !told.insert((s.kind, s.id.clone())) {
                continue;
            }
            let event = match s.kind {
                SELECT => t!("Select Menu Used"),
                FORM => t!("Modal Submitted"),
                MENU_ACTION => t!("Menu Action Clicked"),
                _ => t!("Button Pressed"),
            };
            out.push((s.ws.clone(), s.node.clone(), tf!("nothing handles the {thing} “{id}”: add {event} with this custom id", thing = noun(s.kind), id = s.id, event = event)));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn modal_submitted_gives_its_forms_inputs_as_what_they_are() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut ed = crate::editor::Editor::new(vec![root.join("plugins")], None).unwrap();
        let dir = std::env::temp_dir().join(format!("xc-form-outputs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        Project::create(&dir, "Forms", "discord-bot").unwrap();
        ed.open_project(&dir);
        let node = |block: &str, values: Value| circuit_core::Node { block: block.into(), values: values.as_object().cloned().unwrap_or_default(), ..Default::default() };
        let form = |extra: Value| json!({ "form": { "title": "Apply", "custom_id": "apply", "components": [
            { "type": 18, "label": "Your name", "component": { "type": 4, "custom_id": "name", "style": 1 } },
            { "type": 18, "label": "Who vouches", "component": { "type": 5, "custom_id": "who" } },
            { "type": 18, "label": "Team", "component": { "type": 6, "custom_id": "team" } },
            { "type": 18, "label": "Proof", "component": { "type": 19, "custom_id": "proof" } },
            { "type": 18, "label": "Accent", "component": { "type": 28, "custom_id": "accent", "default": 0x5865F2 } },
            { "type": 10, "content": "Thanks!" },
            extra
        ] } });
        let key = {
            let p = ed.project.as_mut().unwrap();
            let (key, ws) = p.workspaces.iter_mut().next().unwrap();
            ws.nodes.insert("show".into(), node("discord.show_modal@1", form(json!({ "type": 10, "content": "" }))));
            ws.nodes.insert("got".into(), node("discord.on_modal@1", json!({ "customId": "apply" })));
            key.clone()
        };
        ed.refresh_define_ctx();
        let outputs = |ed: &mut crate::editor::Editor| {
            let crate::editor::Editor { reg, engine, project, shapes, define_ctx, .. } = ed;
            shapes.begin();
            let ws = &project.as_ref().unwrap().workspaces[&key];
            let shape = crate::editor::node_shape(reg, engine, shapes, &key, ws, "got", define_ctx).unwrap();
            shape.outputs.iter().map(|(k, o)| (k.clone(), o.ty.to_string())).collect::<std::collections::BTreeMap<_, _>>()
        };
        let o = outputs(&mut ed);
        assert_eq!(o.get("name").map(String::as_str), Some("Text"), "{o:?}");
        assert_eq!(o.get("who").map(String::as_str), Some("List of discord.member"));
        assert_eq!(o.get("team").map(String::as_str), Some("List of discord.role"));
        assert_eq!(o.get("proof").map(String::as_str), Some("List of Object"));
        assert_eq!(o.get("accent").map(String::as_str), Some("Text"));
        // A question added to the form shows up after the edit.
        ed.project.as_mut().unwrap().workspaces.get_mut(&key).unwrap().nodes.get_mut("show").unwrap().values =
            form(json!({ "type": 18, "label": "Where", "component": { "type": 8, "custom_id": "where" } })).as_object().cloned().unwrap();
        ed.refresh_forms();
        assert_eq!(outputs(&mut ed).get("where").map(String::as_str), Some("List of discord.channel"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ids_in_layouts_blocks_and_forms_meet_their_events() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let ed = crate::editor::Editor::new(vec![root.join("plugins")], None).unwrap();
        let dir = std::env::temp_dir().join(format!("xc-custom-ids-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut project = Project::create(&dir, "Ids", "discord-bot").unwrap();
        let node = |block: &str, values: Value| circuit_core::Node { block: block.into(), values: values.as_object().cloned().unwrap_or_default(), ..Default::default() };
        let ws = project.workspaces.values_mut().next().unwrap();
        ws.nodes.insert(
            "lay".into(),
            node("discord.build_layout@1", json!({ "layout": { "components": [{ "type": 17, "components": [
                { "type": 1, "components": [
                    { "type": 2, "style": 4, "label": "Close", "custom_id": "ticket-close" },
                    { "type": 2, "style": 5, "label": "Site", "url": "https://x.example" },
                    { "type": 2, "style": 1, "label": "Vote", "custom_id": "vote:${id}" }
                ] },
                { "type": 1, "components": [{ "type": 3, "custom_id": "ticket-open", "options": [] }] }
            ] }] } })),
        );
        ws.nodes.insert("btn".into(), node("discord.button@1", json!({ "customId": "help" })));
        ws.nodes.insert("form".into(), node("discord.show_modal@1", json!({ "form": { "title": "T", "custom_id": "apply", "components": [] } })));
        ws.nodes.insert("onClose".into(), node("discord.on_button@1", json!({ "customId": "ticket-close" })));
        ws.nodes.insert("onTypo".into(), node("discord.on_button@1", json!({ "customId": "tiket-close" })));
        ws.nodes.insert("onVote".into(), node("discord.on_button@1", json!({ "customId": "vote:", "match": "starts" })));
        ws.nodes.insert("onApply".into(), node("discord.on_modal@1", json!({ "customId": "apply" })));
        let ids = collect(&project, &ed.reg);
        let sugg = ids.suggestions();
        assert_eq!(sugg[BUTTON], ["help", "ticket-close"], "links have no id; ${{…}} ids aren't known");
        assert_eq!(sugg[SELECT], ["ticket-open"]);
        assert!(sugg[FORM].contains(&"apply".to_string()));
        assert!(ids.unknown.contains(BUTTON));
        let problems = ids.problems();
        let about = |node: &str| problems.iter().filter(|(_, n, _)| n == node).map(|(_, _, m)| m.clone()).collect::<Vec<_>>();
        assert!(about("onClose").is_empty() && about("onVote").is_empty() && about("onApply").is_empty(), "{problems:?}");
        assert!(about("onTypo").is_empty(), "made-while-running button ids exist, so a typo can't be told apart: {problems:?}");
        assert!(about("btn").iter().any(|m| m.contains("nothing handles the button “help”")), "{problems:?}");
        assert!(about("lay").iter().any(|m| m.contains("nothing handles the menu “ticket-open”")), "{problems:?}");
        assert!(!about("lay").iter().any(|m| m.contains("ticket-close")), "handled: {problems:?}");

        // Show Modal's older Custom id ("my-form") is hidden while the form
        // comes from the Modal Builder: as the editor shows the block, it isn't
        // a form's id, so nothing says "my-form" needs handling.
        let mut ed = ed;
        ed.open_project(&dir);
        ed.project = Some(project.clone());
        let shown = collect_for(&mut ed);
        assert!(!shown.sources.iter().any(|s| s.id == "my-form"), "{:?}", shown.sources);
        assert!(shown.sources.iter().any(|s| s.kind == FORM && s.id == "apply"));
        assert!(collect(&project, &ed.reg).sources.iter().any(|s| s.id == "my-form"), "counting every field finds it");

        // Without ids made while running, the typo shows.
        project.workspaces.values_mut().next().unwrap().nodes.shift_remove("lay");
        let ids = collect(&project, &ed.reg);
        let problems = ids.problems();
        assert!(problems.iter().any(|(_, n, m)| n == "onTypo" && m.contains("no button has the custom id “tiket-close”")), "{problems:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dynamic_button_lists_suppress_false_warnings_and_suggest_prefixes() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let ed = crate::editor::Editor::new(vec![root.join("plugins")], None).unwrap();
        let dir = std::env::temp_dir().join(format!("xc-dynamic-custom-ids-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut project = Project::create(&dir, "DynamicIds", "discord-bot").unwrap();
        let node = |block: &str, values: Value| circuit_core::Node { block: block.into(), values: values.as_object().cloned().unwrap_or_default(), ..Default::default() };

        // 1. Layout Builder row with `buttons_from` marks button ids as runtime-generated
        //    and suggests its prefix without creating an unhandled-button warning.
        {
            let ws = project.workspaces.values_mut().next().unwrap();
            ws.nodes.insert(
                "lay".into(),
                node("discord.build_layout@1", json!({ "layout": { "components": [{ "type": 17, "components": [
                    { "type": 1, "components": [], "buttons_from": "${actions}", "button_id_prefix": "dyn-action:", "button_style": 1 }
                ] }] } })),
            );
            ws.nodes.insert("onDyn".into(), node("discord.on_button@1", json!({ "customId": "dyn-action:Open Modal", "match": "equals" })));
        }
        let ids = collect(&project, &ed.reg);
        assert!(ids.unknown.contains(BUTTON));
        assert!(ids.suggestions()[BUTTON].contains(&"dyn-action:".to_string()));
        assert!(ids.problems().is_empty(), "dynamic layout buttons must not trigger false warnings: {:?}", ids.problems());

        // 2. Standalone `discord.buttons_from_list` does the same for non-link buttons.
        {
            let ws = project.workspaces.values_mut().next().unwrap();
            ws.nodes.shift_remove("lay");
            ws.nodes.insert("btns".into(), node("discord.buttons_from_list@1", json!({ "style": "secondary", "idPrefix": "dyn-role:" })));
        }
        let ids = collect(&project, &ed.reg);
        assert!(ids.unknown.contains(BUTTON));
        assert!(ids.suggestions()[BUTTON].contains(&"dyn-role:".to_string()));
        assert!(ids.problems().is_empty(), "Buttons from List must not trigger false warnings: {:?}", ids.problems());

        // 3. Link-style `discord.buttons_from_list` does NOT generate button custom ids.
        {
            let ws = project.workspaces.values_mut().next().unwrap();
            ws.nodes.get_mut("btns").unwrap().values.insert("style".into(), json!("link"));
        }
        let ids = collect(&project, &ed.reg);
        assert!(!ids.unknown.contains(BUTTON));
        assert!(ids.problems().iter().any(|(_, n, m)| n == "onDyn" && m.contains("no button has the custom id")), "{:?}", ids.problems());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn overflow_menu_and_collapsible_custom_ids_meet_menu_action_events() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let ed = crate::editor::Editor::new(vec![root.join("plugins")], None).unwrap();
        let dir = std::env::temp_dir().join(format!("xc-overflow-custom-ids-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut project = Project::create(&dir, "OverflowIds", "discord-bot").unwrap();
        let node = |block: &str, values: Value| circuit_core::Node { block: block.into(), values: values.as_object().cloned().unwrap_or_default(), ..Default::default() };

        {
            let ws = project.workspaces.values_mut().next().unwrap();
            ws.nodes.insert(
                "lay".into(),
                node("discord.build_layout@1", json!({ "layout": { "components": [
                    {
                        "type": 24,
                        "items": [{
                            "label": "Admin",
                            "components": [
                                {
                                    "type": 9,
                                    "components": [{ "type": 10, "content": "Controls" }],
                                    "accessory": {
                                        "type": 25,
                                        "groups": [{
                                            "label": "Mod",
                                            "components": [
                                                { "type": 26, "style": 1, "label": "Warn", "custom_id": "mod-warn" },
                                                { "type": 26, "style": 2, "label": "Ban", "custom_id": "mod-ban" },
                                                { "type": 26, "style": 3, "label": "Docs", "url": "https://example.com" }
                                            ]
                                        }]
                                    }
                                },
                                {
                                    "type": 1,
                                    "components": [{ "type": 2, "style": 1, "label": "Inside", "custom_id": "col-btn" }]
                                }
                            ]
                        }]
                    }
                ] } })),
            );
            ws.nodes.insert("onWarn".into(), node("discord.on_menu_action@1", json!({ "customId": "mod-warn" })));
            ws.nodes.insert("onBtn".into(), node("discord.on_button@1", json!({ "customId": "col-btn" })));
        }

        let ids = collect(&project, &ed.reg);
        assert_eq!(ids.suggestions()[MENU_ACTION], ["mod-ban", "mod-warn"]);
        assert_eq!(ids.suggestions()[BUTTON], ["col-btn"]);
        let problems = ids.problems();
        assert!(problems.iter().any(|(_, n, m)| n == "lay" && m.contains("nothing handles the menu item “mod-ban”") && m.contains("Menu Action Clicked")), "{problems:?}");
        assert!(!problems.iter().any(|(_, _, m)| m.contains("mod-warn") || m.contains("col-btn")), "{problems:?}");

        // Dynamic `items_from` on an Overflow Menu group marks MENU_ACTION unknown and suggests its prefix.
        {
            let ws = project.workspaces.values_mut().next().unwrap();
            ws.nodes.insert(
                "dynLay".into(),
                node("discord.build_layout@1", json!({ "layout": { "components": [
                    { "type": 1, "components": [{ "type": 25, "groups": [{ "items_from": "${actions}", "item_id_prefix": "act:", "components": [] }] }] }
                ] } })),
            );
            ws.nodes.insert("onDynAct".into(), node("discord.on_menu_action@1", json!({ "customId": "act:Archive", "match": "equals" })));
        }
        let ids = collect(&project, &ed.reg);
        assert!(ids.unknown.contains(MENU_ACTION));
        assert!(ids.suggestions()[MENU_ACTION].contains(&"act:".to_string()));
        assert!(!ids.problems().iter().any(|(_, n, _)| n == "onDynAct"), "{:?}", ids.problems());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
