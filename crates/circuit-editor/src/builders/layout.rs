//! The `layout` field type: a message built from Discord's Components V2
//! (containers, text, sections, images, files, separators, buttons and select
//! menus), and the Layout Builder that designs it.
//!
//! A layout is kept as Discord's own JSON, `{ "components": [...] }`, and the
//! builder edits that JSON in place: anything Discord supports survives, even
//! settings the builder has no control for (they can be edited as JSON).

use std::path::Path;

use eframe::egui::{self, Color32, CornerRadius, FontId, Frame, Margin, RichText, ScrollArea, Stroke, Ui, vec2};
use serde_json::{Value, json};

use circuit_schemas::components::{
    MAX_COLLAPSIBLE_ITEM_COMPONENTS, MAX_COLLAPSIBLE_ITEMS, MAX_OVERFLOW_GROUPS,
    MAX_OVERFLOW_ITEMS, MAX_V2_COMPONENTS as MAX_COMPONENTS, MAX_V2_TEXT as MAX_TEXT,
    component_count as count, component_text_len as text_len, is_select, kind,
    menu_action_style, object_mut, thumbnail_size,
};
pub use circuit_schemas::components::{
    components, layout_to_json as to_json, list_mut, list_of, text_of, ty,
};

use crate::builders::json_view::{self, JsonText};
use crate::editor::Editor;
use crate::i18n::n;
use crate::ui::dialog::{self, Part};
use crate::ui::kit;
use crate::ui::theme::Theme;

/// What can be added to a message, a container, or a collapsible item.
const ADDABLE: [(&str, &str); 10] = [
    ("text", n("Text")),
    ("section", n("Section: text with a picture, button or menu")),
    ("container", n("Container")),
    ("collapsible", n("Collapsible")),
    ("gallery", n("Media gallery")),
    ("file", n("File")),
    ("separator", n("Separator")),
    ("buttons", n("Row of buttons")),
    ("overflow", n("Overflow menu")),
    ("select", n("Select menu")),
];

const BUTTON_STYLES: [(u64, &str); 6] = [(1, n("Blurple")), (2, n("Grey")), (3, n("Green")), (4, n("Red")), (5, n("Link (opens a web page)")), (6, n("Premium (buys a SKU)"))];

const MENU_ACTION_STYLES: [(u64, &str); 3] = [
    (menu_action_style::DEFAULT, n("Default")),
    (menu_action_style::DANGER, n("Red (danger)")),
    (menu_action_style::LINK, n("Link (opens a web page)")),
];

const THUMBNAIL_SIZES: [(u64, &str); 5] = [
    (thumbnail_size::LARGE_RESPONSIVE, n("Large (responsive)")),
    (thumbnail_size::LARGE, n("Large")),
    (thumbnail_size::MEDIUM_RESPONSIVE, n("Medium (responsive)")),
    (thumbnail_size::MEDIUM, n("Medium")),
    (thumbnail_size::SMALL, n("Small")),
];

const SELECT_KINDS: [(u64, &str); 5] = [(3, n("Options you list")), (5, n("Users")), (6, n("Roles")), (7, n("Users and roles")), (8, n("Channels"))];

/// The channel kinds a channel menu can offer, with Discord's numbers.
const CHANNEL_TYPES: [(u64, &str); 10] = [
    (0, n("Text")),
    (2, n("Voice")),
    (4, n("Category")),
    (5, n("Announcement")),
    (10, n("Announcement thread")),
    (11, n("Public thread")),
    (12, n("Private thread")),
    (13, n("Stage")),
    (15, n("Forum")),
    (16, n("Media")),
];

// ---- The JSON ---------------------------------------------------------------

/// A layout from pasted JSON: a message with `components`, or the list alone.
pub fn from_json(v: &Value) -> Result<Value, String> {
    let list = match v {
        Value::Array(list) => list.clone(),
        Value::Object(m) => {
            let has = |k: &str| m.get(k).is_some_and(|x| x.as_str().is_some_and(|s| !s.is_empty()) || x.as_array().is_some_and(|a| !a.is_empty()));
            if has("content") || has("embeds") {
                return Err(t!("Components V2 messages have no content or embeds: put text in Text components").into());
            }
            m.get("components").and_then(Value::as_array).cloned().ok_or_else(|| t!("a layout needs \"components\": [ … ]").to_string())?
        }
        _ => return Err(t!("paste a message with \"components\", or a list of components").into()),
    };
    if let Some(bad) = list.iter().find(|c| ty(c) == 0) {
        return Err(tf!("every component needs a \"type\": {json}", json = bad.to_string().chars().take(60).collect::<String>()));
    }
    if let Some(why) = shape_problem(&list) {
        return Err(why);
    }
    Ok(json!({ "components": list }))
}

/// What's wrong with the shape of `list`'s parts, if anything: a part, and
/// each thing in it the builder has controls for (its accessory, pictures,
/// options, the parts inside it), is an object. The builder writes into
/// them, which can't be done to a text or a number.
pub(crate) fn shape_problem(list: &[Value]) -> Option<String> {
    let bad = |v: &Value| Some(tf!("every part must be an object, not {json}", json = v.to_string().chars().take(60).collect::<String>()));
    for c in list {
        if !c.is_object() {
            return bad(c);
        }
        for key in ["accessory", "media", "file", "component"] {
            if let Some(v) = c.get(key) {
                if !v.is_object() || v.get("media").is_some_and(|m| !m.is_object()) {
                    return bad(v);
                }
                if let Some(why) = shape_problem(list_of(v, "options"))
                    .or_else(|| shape_problem(list_of(v, "components")))
                    .or_else(|| shape_problem(list_of(v, "groups")))
                {
                    return Some(why);
                }
            }
        }
        for key in ["items", "groups", "options", "components"] {
            if let Some(why) = shape_problem(list_of(c, key)) {
                return Some(why);
            }
        }
    }
    None
}

/// Everything Discord would refuse the message for.
pub fn problems(layout: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let list = components(layout);
    if list.is_empty() {
        out.push(t!("Add at least one component.").to_string());
    }
    let n = count(list);
    if n > MAX_COMPONENTS {
        out.push(tf!("{count} components: Discord allows {max}.", count = n, max = MAX_COMPONENTS));
    }
    let chars = text_len(list);
    if chars > MAX_TEXT {
        out.push(tf!("{count} characters of text: Discord allows {max}.", count = chars, max = MAX_TEXT));
    }
    let mut ids: Vec<String> = Vec::new();
    check_list(list, &mut out, &mut ids);
    out.dedup();
    out
}

fn check_list(list: &[Value], out: &mut Vec<String>, ids: &mut Vec<String>) {
    check_list_inner(list, out, ids, false, false);
}

fn check_list_inner(list: &[Value], out: &mut Vec<String>, ids: &mut Vec<String>, in_container: bool, in_collapsible: bool) {
    for c in list {
        let children = list_of(c, "components");
        match ty(c) {
            kind::CONTAINER => {
                if in_container {
                    out.push(t!("A container can't be placed inside another container.").into());
                }
                if in_collapsible {
                    out.push(t!("A container can't be placed inside a collapsible.").into());
                }
                if children.is_empty() {
                    out.push(t!("A container needs at least one component inside it.").into());
                }
            }
            kind::COLLAPSIBLE => {
                if in_collapsible {
                    out.push(t!("A collapsible can't be placed inside another collapsible.").into());
                }
                let items = list_of(c, "items");
                if items.is_empty() || items.len() > MAX_COLLAPSIBLE_ITEMS {
                    out.push(t!("A collapsible has 1 to 10 items.").into());
                }
                for item in items {
                    let label = text_of(item, "label");
                    if label.trim().is_empty() || crate::builders::too_long(label, 100) {
                        out.push(t!("Every collapsible item needs a label of 1 to 100 characters.").into());
                    }
                    if crate::builders::too_long(text_of(item, "description"), 100) {
                        out.push(t!("A collapsible item's description has up to 100 characters.").into());
                    }
                    let inner = list_of(item, "components");
                    if inner.is_empty() || inner.len() > MAX_COLLAPSIBLE_ITEM_COMPONENTS {
                        out.push(t!("Every collapsible item needs 1 to 39 components inside it.").into());
                    }
                    check_list_inner(inner, out, ids, in_container, true);
                }
            }
            kind::SECTION => {
                if children.is_empty() || children.len() > 3 {
                    out.push(t!("A section has 1 to 3 texts.").into());
                }
                if children.iter().any(|ch| ty(ch) != kind::TEXT) {
                    out.push(t!("A section can only hold Text components.").into());
                }
                if c.get("accessory").is_none() {
                    out.push(t!("A section needs a picture, a button or an overflow menu next to its text.").into());
                }
            }
            kind::GALLERY => {
                let items = list_of(c, "items");
                let has_dynamic = !text_of(c, "items_from").trim().is_empty();
                if (!has_dynamic && items.is_empty()) || items.len() > 10 {
                    out.push(t!("A media gallery has 1 to 10 pictures.").into());
                }
                for item in items {
                    check_media(item, out);
                }
            }
            kind::FILE => {
                let url = c.get("file").map(|f| text_of(f, "url").trim()).unwrap_or("");
                if url.is_empty() {
                    out.push(t!("A file component needs a file path, attachment:// name, or web address.").into());
                }
            }
            kind::ROW => {
                let selects = children.iter().filter(|x| is_select(x)).count();
                let has_dynamic = !text_of(c, "buttons_from").trim().is_empty();
                if (!has_dynamic && children.is_empty()) || children.len() > 5 || (selects > 0 && (children.len() > 1 || has_dynamic)) {
                    out.push(t!("A row has 1 to 5 buttons or overflow menus, or one select menu.").into());
                }
            }
            kind::TEXT if text_of(c, "content").trim().is_empty() => out.push(t!("A text is empty.").into()),
            kind::OVERFLOW_MENU => check_overflow_menu(c, out, ids),
            _ => {}
        }
        if ty(c) == kind::BUTTON || is_select(c) {
            check_interactive(c, out, ids);
        }
        if let Some(a) = c.get("accessory") {
            match ty(a) {
                kind::BUTTON => check_interactive(a, out, ids),
                kind::THUMBNAIL => check_thumbnail(a, out),
                kind::OVERFLOW_MENU => check_overflow_menu(a, out, ids),
                _ => out.push(t!("A section's accessory must be a picture, a button or an overflow menu.").into()),
            }
        }
        check_list_inner(children, out, ids, in_container || ty(c) == kind::CONTAINER, in_collapsible);
    }
}

fn check_thumbnail(item: &Value, out: &mut Vec<String>) {
    check_media(item, out);
    if let Some(size) = item.get("size")
        && !size.is_null()
        && !size.as_u64().is_some_and(|s| s <= thumbnail_size::SMALL)
    {
        out.push(t!("A thumbnail's size must be between 0 (Large responsive) and 4 (Small).").into());
    }
}

fn check_overflow_menu(menu: &Value, out: &mut Vec<String>, ids: &mut Vec<String>) {
    let groups = list_of(menu, "groups");
    if groups.is_empty() || groups.len() > MAX_OVERFLOW_GROUPS {
        out.push(t!("An overflow menu has 1 to 8 groups.").into());
    }
    let mut total_items = 0usize;
    let mut any_dynamic = false;
    for g in groups {
        if crate::builders::too_long(text_of(g, "label"), 80) {
            out.push(t!("An overflow menu group's label has up to 80 characters.").into());
        }
        let items = list_of(g, "components");
        let has_dynamic = !text_of(g, "items_from").trim().is_empty();
        any_dynamic |= has_dynamic;
        if (!has_dynamic && items.is_empty()) || items.len() > MAX_OVERFLOW_ITEMS {
            out.push(t!("Every overflow menu group has 1 to 8 items.").into());
        }
        total_items += items.len();
        for item in items {
            let label = text_of(item, "label");
            if label.trim().is_empty() || crate::builders::too_long(label, 80) {
                out.push(t!("Every overflow menu item needs a label of 1 to 80 characters.").into());
            }
            if crate::builders::too_long(text_of(item, "description"), 100) {
                out.push(t!("An overflow menu item's description has up to 100 characters.").into());
            }
            let style = item.get("style").and_then(Value::as_u64).unwrap_or(menu_action_style::DEFAULT);
            if style == menu_action_style::LINK {
                let url = text_of(item, "url").trim();
                if url.is_empty() {
                    out.push(t!("A link menu item needs a web address.").into());
                } else if crate::builders::too_long(url, 512) {
                    out.push(t!("A link menu item's address has up to 512 characters.").into());
                } else if !url.contains("${") && !["http://", "https://", "discord://"].iter().any(|p| url.to_ascii_lowercase().starts_with(p)) {
                    out.push(t!("A link menu item's address starts with https:// (or http://, discord://).").into());
                }
                if !text_of(item, "custom_id").trim().is_empty() {
                    out.push(t!("A link menu item can't have a custom id.").into());
                }
            } else {
                let id = text_of(item, "custom_id").trim();
                if id.is_empty() || id.chars().count() > 100 {
                    out.push(t!("Overflow menu items need a custom id of up to 100 characters.").into());
                } else if ids.iter().any(|x| x == id) {
                    out.push(tf!("The custom id “{id}” is used twice.", id = id));
                } else {
                    ids.push(id.to_string());
                }
                if !text_of(item, "url").trim().is_empty() {
                    out.push(t!("Only link menu items can have a web address.").into());
                }
            }
        }
    }
    if (!any_dynamic && total_items == 0) || total_items > MAX_OVERFLOW_ITEMS {
        out.push(t!("An overflow menu has 1 to 8 items across all groups.").into());
    }
}

/// A select menu's placeholder, how many can be picked and (for a menu of
/// options) its options, as Discord takes them. Forms' menus are checked so too.
pub(crate) fn check_select(c: &Value, out: &mut Vec<String>) {
    use crate::builders::too_long;
    if too_long(text_of(c, "placeholder"), 150) {
        out.push(t!("A select menu's placeholder has up to 150 characters.").into());
    }
    let num = |k: &str| c.get(k).and_then(Value::as_u64);
    let (min, max) = (num("min_values"), num("max_values"));
    if min.is_some_and(|m| m > 25) || max.is_some_and(|m| m == 0 || m > 25) {
        out.push(t!("A select menu picks 0 to 25 at least, and 1 to 25 at most.").into());
    }
    if let (Some(a), Some(b)) = (min, max)
        && a > b
    {
        out.push(t!("A select menu's least number to pick is above its most.").into());
    }
    if ty(c) != kind::STRING_SELECT {
        return;
    }
    let options = list_of(c, "options");
    let has_dynamic = !text_of(c, "options_from").trim().is_empty();
    if !has_dynamic && max.is_some_and(|m| m as usize > options.len()) && !options.is_empty() {
        out.push(t!("A select menu can't let people pick more than it has options.").into());
    }
    let mut values: Vec<&str> = Vec::new();
    for o in options {
        let label = text_of(o, "label");
        let value = text_of(o, "value");
        if label.trim().is_empty() || too_long(label, 100) {
            out.push(t!("A select menu's options need a label of 1 to 100 characters.").into());
        }
        if value.trim().is_empty() || too_long(value, 100) {
            out.push(t!("A select menu's options need a value of 1 to 100 characters.").into());
        } else if values.contains(&value) {
            out.push(tf!("Two options of a select menu have the value “{value}”: each needs its own.", value = value));
        } else {
            values.push(value);
        }
        if too_long(text_of(o, "description"), 100) {
            out.push(t!("An option's description has up to 100 characters.").into());
        }
    }
}

/// A picture's description (alt text) and address.
fn check_media(item: &Value, out: &mut Vec<String>) {
    if crate::builders::too_long(text_of(item, "description"), 1024) {
        out.push(t!("A picture's description has up to 1024 characters.").into());
    }
    let url = item.get("media").map(|m| text_of(m, "url")).unwrap_or("");
    if !crate::builders::web_address_ok(url) && !looks_like_file(url) {
        out.push(t!("A picture needs a web address (https://…), a file path or attachment://.").into());
    }
}

/// A path to a file on this computer, attached when sending.
fn looks_like_file(url: &str) -> bool {
    let u = url.trim();
    u.starts_with('/') || u.starts_with('.') || u.starts_with('~') || u.chars().nth(1) == Some(':')
}

fn check_interactive(c: &Value, out: &mut Vec<String>, ids: &mut Vec<String>) {
    let style = c.get("style").and_then(Value::as_u64).unwrap_or(1);
    if ty(c) == kind::BUTTON && crate::builders::too_long(text_of(c, "label"), 80) {
        out.push(t!("A button's label has up to 80 characters.").into());
    }
    if is_select(c) {
        check_select(c, out);
    }
    if ty(c) == kind::BUTTON && style == 5 {
        let url = text_of(c, "url").trim();
        if url.is_empty() {
            out.push(t!("A link button needs a web address.").into());
        } else if crate::builders::too_long(url, 512) {
            out.push(t!("A link button's address has up to 512 characters.").into());
        } else if !url.contains("${") && !["http://", "https://", "discord://"].iter().any(|p| url.to_ascii_lowercase().starts_with(p)) {
            out.push(t!("A link button's address starts with https:// (or http://, discord://).").into());
        }
    } else if ty(c) == kind::BUTTON && style == 6 {
        if text_of(c, "sku_id").trim().is_empty() {
            out.push(t!("A premium button needs a SKU id.").into());
        }
    } else {
        let id = text_of(c, "custom_id").trim();
        if id.is_empty() || id.chars().count() > 100 {
            out.push(t!("Buttons and menus need a custom id of up to 100 characters.").into());
        } else if ids.iter().any(|x| x == id) {
            out.push(tf!("The custom id “{id}” is used twice.", id = id));
        } else {
            ids.push(id.to_string());
        }
    }
    if ty(c) == kind::BUTTON && style != 6 && text_of(c, "label").is_empty() && c.get("emoji").is_none() {
        out.push(t!("A button needs a label or an emoji.").into());
    }
    if ty(c) == kind::STRING_SELECT {
        let options = list_of(c, "options").len();
        let has_dynamic = !text_of(c, "options_from").trim().is_empty();
        if (!has_dynamic && options == 0) || options > 25 {
            out.push(t!("A select menu has 1 to 25 options.").into());
        }
    }
}

fn kind_name(c: &Value) -> String {
    match ty(c) {
        kind::ROW if list_of(c, "components").first().is_some_and(is_select) => t!("Select menu").into(),
        kind::ROW if list_of(c, "components").len() == 1 && ty(&list_of(c, "components")[0]) == kind::OVERFLOW_MENU => t!("Overflow menu").into(),
        kind::ROW => t!("Row of buttons").into(),
        kind::SECTION => t!("Section").into(),
        kind::TEXT => t!("Text").into(),
        kind::GALLERY => t!("Media gallery").into(),
        kind::FILE => t!("File").into(),
        kind::SEPARATOR => t!("Separator").into(),
        kind::CONTAINER => t!("Container").into(),
        kind::COLLAPSIBLE => t!("Collapsible").into(),
        kind::OVERFLOW_MENU => t!("Overflow menu").into(),
        kind::BUTTON => t!("Button").into(),
        n => tf!("Component type {number}", number = n),
    }
}

/// The number a custom id ends in (`button-3`, `answer3`): 0 without one.
pub(crate) fn id_number(id: &str) -> usize {
    let digits = id.chars().rev().take_while(char::is_ascii_digit).count();
    id[id.len() - digits..].parse::<usize>().ok().filter(|n| *n < 1_000_000).unwrap_or(0)
}

/// A number for the next new part's custom id: one above the highest any
/// custom id ends in. (It was the number of parts plus one, which gave an
/// id a second time after a part had been removed.)
fn next_id(list: &[Value]) -> usize {
    fn highest(list: &[Value]) -> usize {
        list.iter()
            .map(|c| {
                let inside = highest(list_of(c, "components"));
                let accessory = c.get("accessory").map_or(0, |a| highest(std::slice::from_ref(a)));
                let collapsible = list_of(c, "items").iter().map(|it| highest(list_of(it, "components"))).max().unwrap_or(0);
                let overflow = list_of(c, "groups").iter().map(|g| highest(list_of(g, "components"))).max().unwrap_or(0);
                id_number(text_of(c, "custom_id")).max(inside).max(accessory).max(collapsible).max(overflow)
            })
            .max()
            .unwrap_or(0)
    }
    highest(list) + 1
}

/// A new component of the kind picked in an Add menu. `n` keeps custom ids apart.
fn new_component(what: &str, n: usize) -> Value {
    match what {
        "text" => json!({ "type": kind::TEXT, "content": "Some **text**" }),
        "section" => json!({ "type": kind::SECTION, "components": [{ "type": kind::TEXT, "content": "Text next to a picture" }], "accessory": { "type": kind::THUMBNAIL, "media": { "url": "${avatar}" } } }),
        "container" => json!({ "type": kind::CONTAINER, "accent_color": 0x00D8F0, "components": [{ "type": kind::TEXT, "content": "## A container" }] }),
        "collapsible" => json!({ "type": kind::COLLAPSIBLE, "items": [new_collapsible_item(1)] }),
        "gallery" => json!({ "type": kind::GALLERY, "items": [{ "media": { "url": "https://" } }] }),
        "file" => json!({ "type": kind::FILE, "file": { "url": "attachment://file.txt" } }),
        "separator" => json!({ "type": kind::SEPARATOR, "divider": true, "spacing": 1 }),
        "buttons" => json!({ "type": kind::ROW, "components": [new_button(n)] }),
        "overflow" => json!({ "type": kind::ROW, "components": [new_overflow_menu(n)] }),
        _ => json!({ "type": kind::ROW, "components": [{ "type": kind::STRING_SELECT, "custom_id": format!("menu-{n}"), "placeholder": "Pick one", "options": [{ "label": "First", "value": "first" }] }] }),
    }
}

fn new_collapsible_item(n: usize) -> Value {
    json!({
        "label": format!("Details {n}"),
        "expanded": false,
        "components": [{ "type": kind::TEXT, "content": "Hidden details shown when expanded." }]
    })
}

fn new_overflow_menu(n: usize) -> Value {
    json!({
        "type": kind::OVERFLOW_MENU,
        "groups": [{ "label": "Actions", "components": [new_menu_action_item(n)] }]
    })
}

fn new_menu_action_item(n: usize) -> Value {
    json!({
        "type": kind::MENU_ACTION_ITEM,
        "style": menu_action_style::DEFAULT,
        "label": format!("Action {n}"),
        "custom_id": format!("action-{n}")
    })
}

fn new_button(n: usize) -> Value {
    json!({ "type": kind::BUTTON, "style": 1, "label": "Button", "custom_id": format!("button-{n}") })
}

/// An emoji as typed: 👍, or <:name:id> (<a:name:id> when animated).
fn emoji_text(v: Option<&Value>) -> String {
    match v {
        Some(e) if e.get("id").is_some_and(|i| !i.is_null()) => {
            let a = if e.get("animated").and_then(Value::as_bool).unwrap_or(false) { "a" } else { "" };
            format!("<{a}:{}:{}>", text_of(e, "name"), e["id"].as_str().map(str::to_string).unwrap_or_else(|| e["id"].to_string()))
        }
        Some(e) => text_of(e, "name").to_string(),
        None => String::new(),
    }
}

fn parse_emoji(text: &str) -> Option<Value> {
    let t = text.trim();
    if t.is_empty() {
        return None;
    }
    if let Some(inner) = t.strip_prefix('<').and_then(|t| t.strip_suffix('>')) {
        let parts: Vec<&str> = inner.split(':').collect();
        if parts.len() == 3 {
            return Some(json!({ "id": parts[2], "name": parts[1], "animated": parts[0] == "a" }));
        }
    }
    Some(json!({ "name": t }))
}

// ---- The Layout Builder -----------------------------------------------------

/// An open Layout Builder: which field it edits and the draft.
pub struct LayoutEdit {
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

impl super::Draft for LayoutEdit {
    fn id(&self) -> u64 {
        self.id
    }
    fn field(&self) -> (&str, &str, &str) {
        (&self.ws, &self.node, &self.key)
    }
}

impl LayoutEdit {
    pub fn new(ws: &str, node: &str, key: &str, value: &Value) -> LayoutEdit {
        let empty = || json!({ "components": [] });
        let (draft, json) = match from_json(value) {
            Ok(draft) => (draft, None),
            // Parts the builder can't show (put on the block by hand or by an
            // agent): as JSON, with what's wrong, instead of an empty builder
            // whose Apply would throw them away.
            Err(why) if value.is_array() || value.get("components").is_some_and(Value::is_array) => (empty(), Some(JsonText { error: Some(why), ..JsonText::new(value) })),
            Err(_) => (empty(), None),
        };
        let seen = draft.clone();
        LayoutEdit { ws: ws.into(), node: node.into(), key: key.into(), draft, json, id: super::next_id(), seen, last_sync: None, missing: false }
    }
}

/// Syncs incoming project changes into an open Layout Builder using a 3-way merge.
pub fn follow_project(ed: &mut Editor, id: u64) {
    let Some((ws, node, key)) = ed.builders.get_layout(id).map(|e| (e.ws.clone(), e.node.clone(), e.key.clone())) else { return };
    let remote = ed
        .workspace(&ws)
        .and_then(|w| w.nodes.get(&node))
        .map(|n| n.values.get(&key).cloned().unwrap_or(Value::Null));
    let Some(edit) = ed.builders.get_layout_mut(id) else { return };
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
            json!({ "components": [] })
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
            *jt = JsonText::new(&to_json(&edit.draft));
        }
    }
    edit.seen = proj;
}

pub fn open(ed: &mut Editor, ws: &str, node: &str, key: &str) {
    let value = ed.workspace(ws).and_then(|w| w.nodes.get(node)).and_then(|n| n.values.get(key).cloned()).unwrap_or(Value::Null);
    ed.builders.open(&mut ed.actions, super::Kind::Layout, ws, node, key, || super::BuilderDraft::Layout(LayoutEdit::new(ws, node, key, &value)));
}

/// The Layout Builder tab.
pub fn tab(ui: &mut Ui, ed: &mut Editor, id: u64) {
    follow_project(ed, id);
    let Some((ws, node, key)) = ed.builders.get_layout(id).map(|e| (e.ws.clone(), e.node.clone(), e.key.clone())) else { return };
    let live_key = super::live_key(super::Kind::Layout, &ws, &node, &key);
    let in_live = ed.in_live_session();
    let can_edit = ed.live_can_edit_blocks(&ws);
    let paused = ed.live_paused;
    let peers = super::peers_in_builder(ed, &live_key);
    let icons = ed.reg.icons.clone();
    // Texts offer the values of earlier blocks after `{`, and list them on the right.
    let values = std::sync::Arc::new(ed.values_for(&ws, &node));
    crate::editor::values::set_scope(ui.ctx(), Some(values.clone()));
    let bot = ed.bot_profile.shown.clone();
    let Some(edit) = ed.builders.get_layout_mut(id) else { return };
    let theme = ed.theme.clone();
    let icon = icons.get("layers").cloned();
    let (mut apply, mut close, mut cancel, mut req_access) = (false, false, false, false);
    dialog::tab(
        ui,
        &theme,
        dialog::Spec {
            id: "layout-builder",
            title: t!("Layout Builder"),
            subtitle: Some(t!("Components V2: the whole message is built from parts. ${…} in any text holds JavaScript: type ${ for values from earlier blocks")),
            icon: icon.as_deref(),
            width: 1220.0,
        },
        |ui, part| match part {
            // Side by side when there's room; in a narrow tab the preview
            // goes on top of the form and the values to its end.
            Part::Body if ui.available_width() < 780.0 => {
                req_access |= super::live_banner(ui, &theme, &icons, &peers, in_live && !can_edit, paused, edit.missing);
                kit::section(ui, &theme, t!("Preview"));
                dialog::preview_on_top(ui, "layout-preview", 0.4, |ui| preview(ui, &theme, &edit.draft, bot.as_ref()));
                form(ui, &theme, edit, Some(&values));
            }
            Part::Body => {
                req_access |= super::live_banner(ui, &theme, &icons, &peers, in_live && !can_edit, paused, edit.missing);
                let total_w = ui.available_width();
                let form_w = (total_w * 0.54).clamp(400.0, 620.0);
                let right_w = (total_w - form_w - 16.0).max(260.0);
                let h = dialog::remaining_height(ui, 420.0);
                let (band, _) = ui.allocate_exact_size(vec2(total_w, h), egui::Sense::hover());
                let left_rect = egui::Rect::from_min_size(band.min, vec2(form_w, h));
                let right_rect = egui::Rect::from_min_size(egui::pos2(left_rect.right() + 16.0, band.top()), vec2(right_w, h));
                let mut left_ui = ui.new_child(egui::UiBuilder::new().max_rect(left_rect).layout(egui::Layout::top_down(egui::Align::Min)));
                left_ui.set_clip_rect(left_rect.intersect(ui.clip_rect()));
                form(&mut left_ui, &theme, edit, None);
                let mut right_ui = ui.new_child(egui::UiBuilder::new().max_rect(right_rect).layout(egui::Layout::top_down(egui::Align::Min)));
                right_ui.set_clip_rect(right_rect.intersect(ui.clip_rect()));
                dialog::preview_and_values(&mut right_ui, &theme, "layout-preview", |ui| preview(ui, &theme, &edit.draft, bot.as_ref()), |ui| crate::editor::values::list(ui, &theme, &values));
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
        let Some(edit) = ed.builders.get_layout(id) else { return };
        let (ws, node, key, value) = (edit.ws.clone(), edit.node.clone(), edit.key.clone(), edit.draft.clone());
        if let Some(n) = ed.project.as_mut().and_then(|p| p.workspaces.get_mut(&ws)).and_then(|w| w.nodes.get_mut(&node)) {
            n.values.insert(key, value.clone());
            ed.edited = true;
            if in_live {
                ed.live_revision += 1;
            }
            if close {
                ed.builders.remove(id);
            } else if let Some(edit) = ed.builders.get_layout_mut(id) {
                edit.seen = value;
                edit.last_sync = Some(std::time::Instant::now());
            }
        } else {
            ed.log(crate::editor::Level::Error, t!("That block is no longer in the workspace, so the changes couldn't be applied."));
        }
    } else if cancel {
        ed.builders.remove(id);
    } else if in_live && can_edit {
        let sync_now = ed.builders.get_layout(id).and_then(|edit| {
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
            ed.live_revision += 1;
            if let Some(edit) = ed.builders.get_layout_mut(id) {
                edit.seen = value;
                edit.last_sync = Some(std::time::Instant::now());
            }
        }
    }
}

/// Builder | JSON, and the components or the JSON. `values` (the values from
/// earlier blocks) are listed at the end, when given.
fn form(ui: &mut Ui, theme: &Theme, edit: &mut LayoutEdit, values: Option<&crate::editor::values::Scope>) {
    if let Some(json) = json_view::switch(ui, theme, edit.json.is_some()) {
        if json {
            edit.json = Some(JsonText::new(&to_json(&edit.draft)));
        } else if edit.json.as_ref().is_none_or(|j| j.error.is_none()) {
            edit.json = None;
        }
    }
    ui.add_space(8.0);
    if let Some(jt) = &mut edit.json {
        let help = t!("The message as Discord's JSON. Edit it, or paste a Components V2 message or a list of components (from the Discord docs or a message designer); it applies as soon as it is valid.");
        if let Some(v) = json_view::editor(ui, theme, ui.scope_id().with("layout-json"), jt, help) {
            match from_json(&v) {
                Ok(l) => edit.draft = l,
                Err(e) => jt.error = Some(e),
            }
        }
        return;
    }
    let list = components(&edit.draft);
    ui.label(
        RichText::new(tf!("{count} of {max} components · {chars} of {max_chars} characters of text", count = count(list), max = MAX_COMPONENTS, chars = text_len(list), max_chars = MAX_TEXT))
            .size(12.0)
            .color(theme.text_muted),
    );
    for p in problems(&edit.draft).iter().take(4) {
        ui.label(RichText::new(format!("• {p}")).size(12.0).color(theme.warning));
    }
    ui.add_space(6.0);
    // A fixed id, so the boxes in the form keep theirs (and the one being
    // typed in keeps focus) when a problem line above appears or goes.
    let form_id = ui.scope_id().with("layout-form-scope");
    ui.scope_builder(egui::UiBuilder::new().scope_id(form_id), |ui| {
        let max_w = ui.available_width();
        ScrollArea::vertical().id_salt("layout-form").max_width(max_w).max_height(dialog::remaining_height(ui, 300.0)).auto_shrink([false, false]).show(ui, |ui| {
            let inner_w = (max_w - 14.0).max(200.0);
            ui.set_width(inner_w);
            ui.set_max_width(inner_w);
            let next = next_id(components(&edit.draft));
            list_editor(ui, theme, list_mut(&mut edit.draft, "components"), ListScope::Top, next);
            if let Some(values) = values {
                ui.add_space(12.0);
                if dialog::values_heading(ui, theme) {
                    crate::editor::values::list(ui, theme, values);
                }
            }
        });
    });
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ListScope {
    Top,
    Container,
    Collapsible,
}

/// The components of a message, a container, or a collapsible item, with Up, Down, Remove and an Add menu.
fn list_editor(ui: &mut Ui, theme: &Theme, list: &mut Vec<Value>, scope: ListScope, next: usize) {
    let top = scope == ListScope::Top;
    let (mut remove, mut swap) = (None, None);
    let len = list.len();
    for (i, c) in list.iter_mut().enumerate() {
        ui.push_id(i, |ui| {
            card(ui, theme, &kind_name(c), i, len, &mut remove, &mut swap, top, |ui| body(ui, theme, c, next));
        });
    }
    if let Some((a, b)) = swap {
        list.swap(a, b);
    }
    if let Some(i) = remove {
        list.remove(i);
    }
    let add_label = match scope {
        ListScope::Top => t!("+ Add to the message"),
        ListScope::Container => t!("+ Add to the container"),
        ListScope::Collapsible => t!("+ Add to this item"),
    };
    let resp = kit::button(ui, theme, add_label);
    egui::Popup::menu(&resp).id(ui.scope_id().with("add-menu")).show(|ui| {
        ui.set_min_width(280.0);
        for (what, label) in ADDABLE {
            if what == "container" && !top {
                continue;
            }
            if what == "collapsible" && scope == ListScope::Collapsible {
                continue;
            }
            if kit::menu_item(ui, crate::i18n::t(label), None, true).clicked() {
                list.push(new_component(what, next));
            }
        }
    });
}

/// A framed card with a title and Up, Down and Remove buttons.
#[allow(clippy::too_many_arguments)]
pub(crate) fn card(ui: &mut Ui, theme: &Theme, title: &str, i: usize, len: usize, remove: &mut Option<usize>, swap: &mut Option<(usize, usize)>, top: bool, add: impl FnOnce(&mut Ui)) {
    let fill = if top { theme.panel_header } else { theme.panel };
    Frame::new().fill(fill).stroke(Stroke::new(1.0, theme.line)).corner_radius(9).inner_margin(Margin::same(10)).show(ui, |ui| {
        ui.set_width(ui.available_width());
        ui.horizontal(|ui| {
            ui.set_min_height(crate::ui::kit::input_height(ui));
            ui.label(RichText::new(title).strong().color(theme.text));
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if kit::danger_button(ui, theme, t!("Remove")).clicked() {
                    *remove = Some(i);
                }
                if ui.add_enabled_ui(i + 1 < len, |ui| kit::button(ui, theme, t!("Down"))).inner.clicked() {
                    *swap = Some((i, i + 1));
                }
                if ui.add_enabled_ui(i > 0, |ui| kit::button(ui, theme, t!("Up"))).inner.clicked() {
                    *swap = Some((i, i - 1));
                }
            });
        });
        ui.add_space(4.0);
        add(ui);
    });
    ui.add_space(6.0);
}

/// The controls for one component.
fn body(ui: &mut Ui, theme: &Theme, c: &mut Value, next: usize) {
    match ty(c) {
        kind::TEXT => {
            text_area(ui, c, "content", t!("Markdown: # Heading, **bold**, -# small text, [link](https://…)"));
            ui.add_space(4.0);
            line(ui, c, "repeat_from", "${items}", t!("Repeat for list"));
            if !text_of(c, "repeat_from").trim().is_empty() {
                kit::hint(ui, theme, t!("Repeats this block for each item. Use ${item}, ${index} and ${number}."));
            }
        }
        kind::SECTION => {
            let texts = list_mut(c, "components");
            let mut remove = None;
            let many = texts.len() > 1;
            for (i, t) in texts.iter_mut().enumerate() {
                ui.push_id(("text", i), |ui| {
                    ui.horizontal_top(|ui| {
                        let w = ui.available_width() - if many { 46.0 } else { 0.0 };
                        ui.allocate_ui(vec2(w, 10.0), |ui| text_area(ui, t, "content", t!("Text")));
                        if many && kit::danger_button(ui, theme, "×").on_hover_text(t!("Remove this text")).clicked() {
                            remove = Some(i);
                        }
                    });
                });
            }
            if let Some(i) = remove {
                texts.remove(i);
            }
            if texts.len() < 3 && kit::button(ui, theme, t!("+ Add text")).clicked() {
                texts.push(json!({ "type": kind::TEXT, "content": "More text" }));
            }
            ui.add_space(6.0);
            ui.horizontal(|ui| {
                ui.set_min_height(crate::ui::kit::input_height(ui));
                let name = ui.label(RichText::new(t!("Next to the text")).color(theme.text)).id;
                let acc_ty = c.get("accessory").map(ty).unwrap_or(kind::THUMBNAIL);
                let current = match acc_ty {
                    kind::BUTTON => t!("A button"),
                    kind::OVERFLOW_MENU => t!("An overflow menu"),
                    _ => t!("A picture"),
                };
                crate::ui::kit::dropdown(ui, ui.scope_id().with("accessory"), 170.0, current, |ui| {
                    if kit::option(ui, acc_ty != kind::BUTTON && acc_ty != kind::OVERFLOW_MENU, t!("A picture")).clicked() && (acc_ty == kind::BUTTON || acc_ty == kind::OVERFLOW_MENU) {
                        c["accessory"] = json!({ "type": kind::THUMBNAIL, "media": { "url": "${avatar}" } });
                    }
                    if kit::option(ui, acc_ty == kind::BUTTON, t!("A button")).clicked() && acc_ty != kind::BUTTON {
                        c["accessory"] = new_button(next);
                    }
                    if kit::option(ui, acc_ty == kind::OVERFLOW_MENU, t!("An overflow menu")).clicked() && acc_ty != kind::OVERFLOW_MENU {
                        c["accessory"] = new_overflow_menu(next);
                    }
                })
                .labelled_by(name);
            });
            let accessory = object_mut(c, "accessory");
            match ty(accessory) {
                kind::BUTTON => button_editor(ui, theme, accessory),
                kind::OVERFLOW_MENU => overflow_menu_editor(ui, theme, accessory, next),
                _ => {
                    if ty(accessory) == 0 {
                        accessory["type"] = json!(kind::THUMBNAIL);
                    }
                    media_editor(ui, theme, accessory, true, true);
                }
            }
            ui.add_space(4.0);
            line(ui, c, "repeat_from", "${items}", t!("Repeat for list"));
            if !text_of(c, "repeat_from").trim().is_empty() {
                kit::hint(ui, theme, t!("Repeats this block for each item. Use ${item}, ${index} and ${number}."));
            }
        }
        kind::CONTAINER => {
            ui.horizontal(|ui| {
                ui.set_min_height(crate::ui::kit::input_height(ui));
                let mut on = c.get("accent_color").is_some_and(|v| !v.is_null());
                let name = ui.label(RichText::new(t!("Accent color")).color(theme.text)).id;
                if crate::ui::kit::toggle(ui, &mut on, theme).labelled_by(name).changed() {
                    if on {
                        c["accent_color"] = json!(0x00D8F0);
                    } else if let Some(m) = c.as_object_mut() {
                        m.remove("accent_color");
                    }
                }
                // A number, as Discord has it; or ${…} text for a colour from
                // the bot or an input, turned into one when it runs.
                let accent = match c.get("accent_color") {
                    Some(Value::Number(n)) => n.as_u64().map(|n| format!("#{:06X}", n & 0xFF_FFFF)),
                    Some(Value::String(s)) => Some(s.clone()),
                    _ => None,
                };
                if let Some(mut text) = accent
                    && crate::builders::color::color_or_text(ui, theme, ui.scope_id().with("accent"), &mut text, 200.0)
                {
                    c["accent_color"] = match crate::builders::color::parse_hex(&text) {
                        Some(color) if !text.contains("${") => json!(((color.r() as u32) << 16) | ((color.g() as u32) << 8) | color.b() as u32),
                        _ => json!(text),
                    };
                }
                ui.add_space(12.0);
                flag(ui, theme, c, "spoiler", t!("Spoiler"));
            });
            ui.add_space(4.0);
            list_editor(ui, theme, list_mut(c, "components"), ListScope::Container, next);
        }
        kind::COLLAPSIBLE => {
            let items = list_mut(c, "items");
            let (mut remove, mut swap) = (None, None);
            let len = items.len();
            for (i, item) in items.iter_mut().enumerate() {
                let heading = match text_of(item, "label").trim() {
                    "" => tf!("Collapsible item {n}", n = i + 1),
                    lbl => lbl.to_string(),
                };
                ui.push_id(("collapsible-item", i), |ui| {
                    card(ui, theme, &heading, i, len, &mut remove, &mut swap, false, |ui| {
                        line(ui, item, "label", t!("Up to 100 characters"), t!("Label"));
                        line(ui, item, "description", t!("Optional, under the label"), t!("Description"));
                        ui.horizontal(|ui| flag(ui, theme, item, "expanded", t!("Expanded at first")));
                        line(ui, item, "repeat_from", "${items}", t!("Repeat for list"));
                        if !text_of(item, "repeat_from").trim().is_empty() {
                            kit::hint(ui, theme, t!("Repeats this collapsible item for each list element. Use ${item}, ${index} and ${number}."));
                        }
                        ui.add_space(4.0);
                        list_editor(ui, theme, list_mut(item, "components"), ListScope::Collapsible, next + i + 1);
                    });
                });
            }
            if let Some((a, b)) = swap {
                items.swap(a, b);
            }
            if let Some(i) = remove {
                items.remove(i);
            }
            if items.len() < MAX_COLLAPSIBLE_ITEMS && kit::button(ui, theme, t!("+ Add collapsible item")).clicked() {
                items.push(new_collapsible_item(items.len() + 1));
            }
        }
        kind::OVERFLOW_MENU => {
            overflow_menu_editor(ui, theme, c, next);
        }
        kind::GALLERY => {
            let items = list_mut(c, "items");
            let mut remove = None;
            for (i, item) in items.iter_mut().enumerate() {
                ui.push_id(("item", i), |ui| {
                    Frame::new().stroke(Stroke::new(1.0, theme.line)).corner_radius(7).inner_margin(8).show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        media_editor(ui, theme, item, true, false);
                        if kit::danger_button(ui, theme, t!("Remove picture")).clicked() {
                            remove = Some(i);
                        }
                    });
                });
                ui.add_space(4.0);
            }
            if let Some(i) = remove {
                items.remove(i);
            }
            if items.len() < 10 && kit::button(ui, theme, t!("+ Add picture")).clicked() {
                items.push(json!({ "media": { "url": "https://" } }));
            }
            ui.add_space(4.0);
            line(ui, c, "items_from", "${images}", t!("Pictures from list"));
            if !text_of(c, "items_from").trim().is_empty() {
                kit::hint(ui, theme, t!("List of image URLs, file paths, attachments, or { url, description, spoiler } objects."));
            }
        }
        kind::FILE => {
            let file = object_mut(c, "file");
            line(ui, file, "url", t!("attachment://report.pdf, a web address or a file path"), t!("File"));
            ui.horizontal(|ui| flag(ui, theme, c, "spoiler", t!("Spoiler")));
            kit::hint(ui, theme, t!("Web addresses and file paths are attached when the message is sent."));
        }
        kind::SEPARATOR => {
            ui.horizontal(|ui| {
                ui.set_min_height(crate::ui::kit::input_height(ui));
                let mut divider = c.get("divider").and_then(Value::as_bool).unwrap_or(true);
                let name = ui.label(RichText::new(t!("Line")).color(theme.text)).id;
                if crate::ui::kit::toggle(ui, &mut divider, theme).labelled_by(name).changed() {
                    c["divider"] = json!(divider);
                }
                ui.add_space(12.0);
                let name = ui.label(RichText::new(t!("Space")).color(theme.text)).id;
                let mut spacing = c.get("spacing").and_then(Value::as_u64).unwrap_or(1);
                let labels = [t!("Small"), t!("Large")];
                crate::ui::kit::dropdown(ui, ui.scope_id().with("spacing"), 110.0, labels[(spacing == 2) as usize], |ui| {
                    ui.selectable_value(&mut spacing, 1, labels[0]);
                    ui.selectable_value(&mut spacing, 2, labels[1]);
                })
                .labelled_by(name);
                c["spacing"] = json!(spacing);
            });
        }
        kind::ROW => {
            let children = list_mut(c, "components");
            if children.first().is_some_and(is_select) {
                select_editor(ui, theme, &mut children[0], false);
                return;
            }
            let mut remove = None;
            for (i, child) in children.iter_mut().enumerate() {
                ui.push_id(("row-item", i), |ui| {
                    Frame::new().stroke(Stroke::new(1.0, theme.line)).corner_radius(7).inner_margin(8).show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        if ty(child) == kind::OVERFLOW_MENU {
                            ui.label(RichText::new(t!("Overflow menu")).size(12.5).strong().color(theme.text));
                            ui.add_space(2.0);
                            overflow_menu_editor(ui, theme, child, next + i);
                            if kit::danger_button(ui, theme, t!("Remove overflow menu")).clicked() {
                                remove = Some(i);
                            }
                        } else {
                            button_editor(ui, theme, child);
                            if kit::danger_button(ui, theme, t!("Remove button")).clicked() {
                                remove = Some(i);
                            }
                        }
                    });
                });
                ui.add_space(4.0);
            }
            if let Some(i) = remove {
                children.remove(i);
            }
            if children.len() < 5 {
                ui.horizontal_wrapped(|ui| {
                    if kit::button(ui, theme, t!("+ Add button")).clicked() {
                        children.push(new_button(next + children.len()));
                    }
                    if kit::button(ui, theme, t!("+ Add overflow menu")).clicked() {
                        children.push(new_overflow_menu(next + children.len()));
                    }
                });
            }
            ui.add_space(4.0);
            line(ui, c, "buttons_from", "${buttons}", t!("Buttons from list"));
            if !text_of(c, "buttons_from").trim().is_empty() {
                line(ui, c, "button_id_prefix", "btn:", t!("Custom id prefix"));
                let style = c.get("button_style").and_then(Value::as_u64).unwrap_or(1);
                ui.horizontal(|ui| {
                    ui.set_min_height(crate::ui::kit::input_height(ui));
                    let name = label_column(ui, egui::Label::new(RichText::new(t!("Button style")).size(12.5)));
                    let current = BUTTON_STYLES.iter().find(|s| s.0 == style).map(|s| crate::i18n::t(s.1)).unwrap_or(t!("Blurple"));
                    let mut picked = style;
                    crate::ui::kit::dropdown(ui, ui.scope_id().with("dyn-btn-style"), 190.0, current, |ui| {
                        for (s, l) in BUTTON_STYLES.iter().filter(|(s, _)| *s != 6) {
                            ui.selectable_value(&mut picked, *s, crate::i18n::t(l));
                        }
                    })
                    .labelled_by(name);
                    if picked != style {
                        c["button_style"] = json!(picked);
                    }
                });
                kit::hint(ui, theme, t!("List of texts, Button blocks, or { label, custom_id, style, emoji, url } objects (split into rows of 5)."));
            }
        }
        _ => {
            ui.label(RichText::new(t!("The builder has no controls for this one: edit it in JSON.")).size(12.0).color(theme.text_muted));
        }
    }
}

/// The name in front of a row's control, in a column of its own. Returns
/// the label's id, which names the control for screen readers.
pub(crate) fn label_column(ui: &mut Ui, label: egui::Label) -> egui::Id {
    let h = crate::ui::kit::input_height(ui);
    ui.allocate_ui_with_layout(vec2(110.0, h), egui::Layout::left_to_right(egui::Align::Center), |ui| {
        ui.set_min_width(110.0);
        ui.add(label.truncate()).id
    })
    .inner
}

/// A text box for a string under `key`; an empty one removes the key.
pub(crate) fn line(ui: &mut Ui, v: &mut Value, key: &str, hint: &str, label: &str) {
    ui.horizontal(|ui| {
        ui.set_min_height(crate::ui::kit::input_height(ui));
        let name = label_column(ui, egui::Label::new(RichText::new(label).size(12.5)));
        let mut text = text_of(v, key).to_string();
        let w = ui.available_width();
        if ui.add(crate::ui::kit::TextLine::new(&mut text).hint(hint).width(w)).labelled_by(name).changed() {
            set_text(v, key, text);
        }
    });
}

pub(crate) fn set_text(v: &mut Value, key: &str, text: String) {
    if text.is_empty() {
        if let Some(m) = v.as_object_mut() {
            m.remove(key);
        }
    } else {
        v[key] = json!(text);
    }
}

pub(crate) fn text_area(ui: &mut Ui, v: &mut Value, key: &str, hint: &str) {
    let mut text = text_of(v, key).to_string();
    if ui.add(crate::ui::kit::TextArea::new(ui.scope_id().with(key), &mut text).hint(hint).rows(3)).changed() {
        v[key] = json!(text);
    }
}

/// A switch for a yes/no setting that is left out when off.
pub(crate) fn flag(ui: &mut Ui, theme: &Theme, v: &mut Value, key: &str, label: &str) {
    let mut on = v.get(key).and_then(Value::as_bool).unwrap_or(false);
    let name = ui.label(RichText::new(label).color(theme.text)).id;
    if crate::ui::kit::toggle(ui, &mut on, theme).labelled_by(name).changed() {
        if on {
            v[key] = json!(true);
        } else if let Some(m) = v.as_object_mut() {
            m.remove(key);
        }
    }
}

/// A picture: its address, a description for screen readers, Spoiler, and (for Thumbnails) its size.
fn media_editor(ui: &mut Ui, theme: &Theme, v: &mut Value, spoiler: bool, is_thumbnail: bool) {
    let media = object_mut(v, "media");
    line(ui, media, "url", t!("https://…, ${avatar} or a file path"), t!("Picture"));
    line(ui, v, "description", t!("What it shows, for screen readers"), t!("Description"));
    if is_thumbnail {
        let size = v.get("size").and_then(Value::as_u64).unwrap_or(thumbnail_size::LARGE_RESPONSIVE);
        ui.horizontal(|ui| {
            ui.set_min_height(crate::ui::kit::input_height(ui));
            let name = label_column(ui, egui::Label::new(RichText::new(t!("Thumbnail size")).size(12.5)));
            let current = THUMBNAIL_SIZES.iter().find(|s| s.0 == size).map(|s| crate::i18n::t(s.1)).unwrap_or(t!("Large (responsive)"));
            let mut picked = size;
            crate::ui::kit::dropdown(ui, ui.scope_id().with("thumb-size"), 190.0, current, |ui| {
                for (val, lbl) in THUMBNAIL_SIZES {
                    ui.selectable_value(&mut picked, val, crate::i18n::t(lbl));
                }
            })
            .labelled_by(name);
            if picked != size {
                if picked == thumbnail_size::LARGE_RESPONSIVE {
                    if let Some(m) = v.as_object_mut() {
                        m.remove("size");
                    }
                } else {
                    v["size"] = json!(picked);
                }
            }
        });
    }
    if spoiler {
        ui.horizontal(|ui| flag(ui, theme, v, "spoiler", t!("Spoiler")));
    }
}

/// Editor for an Overflow Menu (type 25) and its grouped Menu Action Items (type 26).
fn overflow_menu_editor(ui: &mut Ui, theme: &Theme, menu: &mut Value, next: usize) {
    let groups = list_mut(menu, "groups");
    let total_items: usize = groups.iter().map(|g| list_of(g, "components").len()).sum();
    let mut remove_group = None;
    for (gi, group) in groups.iter_mut().enumerate() {
        ui.push_id(("overflow-group", gi), |ui| {
            Frame::new().fill(theme.panel).stroke(Stroke::new(1.0, theme.line)).corner_radius(7).inner_margin(8).show(ui, |ui| {
                ui.set_width(ui.available_width());
                line(ui, group, "label", t!("Optional group heading"), t!("Group label"));
                let items = list_mut(group, "components");
                let mut remove_item = None;
                for (ii, item) in items.iter_mut().enumerate() {
                    ui.push_id(("action-item", ii), |ui| {
                        Frame::new().stroke(Stroke::new(1.0, theme.line)).corner_radius(6).inner_margin(7).show(ui, |ui| {
                            ui.set_width(ui.available_width());
                            let style = item.get("style").and_then(Value::as_u64).unwrap_or(menu_action_style::DEFAULT);
                            ui.horizontal(|ui| {
                                ui.set_min_height(crate::ui::kit::input_height(ui));
                                let name = label_column(ui, egui::Label::new(RichText::new(t!("Style")).size(12.5)));
                                let current = MENU_ACTION_STYLES.iter().find(|s| s.0 == style).map(|s| crate::i18n::t(s.1)).unwrap_or(t!("Default"));
                                let mut picked = style;
                                crate::ui::kit::dropdown(ui, ui.scope_id().with("action-style"), 190.0, current, |ui| {
                                    for (s, l) in MENU_ACTION_STYLES {
                                        ui.selectable_value(&mut picked, s, crate::i18n::t(l));
                                    }
                                })
                                .labelled_by(name);
                                if picked != style {
                                    item["style"] = json!(picked);
                                    if let Some(m) = item.as_object_mut() {
                                        if picked == menu_action_style::LINK {
                                            m.remove("custom_id");
                                            m.entry("url").or_insert(json!("https://"));
                                        } else {
                                            m.remove("url");
                                            m.entry("custom_id").or_insert(json!(format!("action-{}", next + gi + ii)));
                                        }
                                    }
                                }
                                ui.add_space(8.0);
                                flag(ui, theme, item, "disabled", t!("Disabled"));
                            });
                            line(ui, item, "label", t!("Up to 80 characters"), t!("Label"));
                            line(ui, item, "description", t!("Optional, under the label"), t!("Description"));
                            emoji_line(ui, item);
                            if item.get("style").and_then(Value::as_u64) == Some(menu_action_style::LINK) {
                                line(ui, item, "url", "https://…", t!("Web address"));
                            } else {
                                line(ui, item, "custom_id", t!("Menu Action Clicked matches this"), t!("Custom id"));
                            }
                            if kit::danger_button(ui, theme, t!("Remove item")).clicked() {
                                remove_item = Some(ii);
                            }
                        });
                    });
                    ui.add_space(4.0);
                }
                if let Some(ii) = remove_item {
                    items.remove(ii);
                }
                ui.horizontal_wrapped(|ui| {
                    if total_items < MAX_OVERFLOW_ITEMS && kit::button(ui, theme, t!("+ Add menu item")).clicked() {
                        items.push(new_menu_action_item(next + total_items + 1));
                    }
                    if kit::danger_button(ui, theme, t!("Remove group")).clicked() {
                        remove_group = Some(gi);
                    }
                });
                ui.add_space(4.0);
                line(ui, group, "items_from", "${actions}", t!("Items from list"));
                if !text_of(group, "items_from").trim().is_empty() {
                    line(ui, group, "item_id_prefix", "menu:", t!("Custom id prefix"));
                    let style = group.get("item_style").and_then(Value::as_u64).unwrap_or(menu_action_style::DEFAULT);
                    ui.horizontal(|ui| {
                        ui.set_min_height(crate::ui::kit::input_height(ui));
                        let name = label_column(ui, egui::Label::new(RichText::new(t!("Item style")).size(12.5)));
                        let current = MENU_ACTION_STYLES.iter().find(|s| s.0 == style).map(|s| crate::i18n::t(s.1)).unwrap_or(t!("Default"));
                        let mut picked = style;
                        crate::ui::kit::dropdown(ui, ui.scope_id().with("dyn-action-style"), 190.0, current, |ui| {
                            for (s, l) in MENU_ACTION_STYLES {
                                ui.selectable_value(&mut picked, s, crate::i18n::t(l));
                            }
                        })
                        .labelled_by(name);
                        if picked != style {
                            group["item_style"] = json!(picked);
                        }
                    });
                    kit::hint(ui, theme, t!("List of texts or { label, custom_id, description, style, emoji, url } objects (up to 8 total)."));
                }
            });
        });
        ui.add_space(4.0);
    }
    if let Some(gi) = remove_group {
        groups.remove(gi);
    }
    if groups.len() < MAX_OVERFLOW_GROUPS && total_items < MAX_OVERFLOW_ITEMS && kit::button(ui, theme, t!("+ Add group")).clicked() {
        groups.push(json!({ "components": [new_menu_action_item(next + total_items + 1)] }));
    }
}

fn button_editor(ui: &mut Ui, theme: &Theme, b: &mut Value) {
    let style = b.get("style").and_then(Value::as_u64).unwrap_or(1);
    ui.horizontal(|ui| {
        ui.set_min_height(crate::ui::kit::input_height(ui));
        let name = label_column(ui, egui::Label::new(RichText::new(t!("Style")).size(12.5)));
        let current = BUTTON_STYLES.iter().find(|s| s.0 == style).map(|s| crate::i18n::t(s.1)).unwrap_or(t!("Blurple"));
        let mut picked = style;
        crate::ui::kit::dropdown(ui, ui.scope_id().with("style"), 210.0, current, |ui| {
            for (s, l) in BUTTON_STYLES {
                ui.selectable_value(&mut picked, s, crate::i18n::t(l));
            }
        })
        .labelled_by(name);
        if picked != style {
            b["style"] = json!(picked);
            if let Some(m) = b.as_object_mut() {
                // Each kind of button has its own target: an id, a web page or a SKU.
                match picked {
                    5 => {
                        m.remove("custom_id");
                        m.remove("sku_id");
                        m.entry("url").or_insert(json!("https://"));
                    }
                    6 => {
                        m.remove("custom_id");
                        m.remove("url");
                        m.remove("label");
                        m.entry("sku_id").or_insert(json!(""));
                    }
                    _ => {
                        m.remove("url");
                        m.remove("sku_id");
                        m.entry("custom_id").or_insert(json!("button"));
                    }
                }
            }
        }
        ui.add_space(8.0);
        flag(ui, theme, b, "disabled", t!("Disabled"));
    });
    if picked_style(b) != 6 {
        line(ui, b, "label", t!("Up to 80 characters"), t!("Label"));
        emoji_line(ui, b);
    }
    match picked_style(b) {
        5 => line(ui, b, "url", "https://…", t!("Web address")),
        6 => line(ui, b, "sku_id", "1234567890", t!("SKU id")),
        _ => line(ui, b, "custom_id", t!("Button Pressed matches this"), t!("Custom id")),
    }
}

fn picked_style(b: &Value) -> u64 {
    b.get("style").and_then(Value::as_u64).unwrap_or(1)
}

fn emoji_line(ui: &mut Ui, v: &mut Value) {
    ui.horizontal(|ui| {
        ui.set_min_height(crate::ui::kit::input_height(ui));
        let name = label_column(ui, egui::Label::new(RichText::new(t!("Emoji")).size(12.5)));
        let mut text = emoji_text(v.get("emoji"));
        let w = ui.available_width();
        if ui.add(crate::ui::kit::TextLine::new(&mut text).hint("👍 or <:name:id>").width(w)).labelled_by(name).changed() {
            match parse_emoji(&text) {
                Some(e) => v["emoji"] = e,
                None => {
                    if let Some(m) = v.as_object_mut() {
                        m.remove("emoji");
                    }
                }
            }
        }
    });
}

pub(crate) fn number(ui: &mut Ui, v: &mut Value, key: &str, label: &str) {
    let mut text = v.get(key).and_then(Value::as_u64).map(|n| n.to_string()).unwrap_or_default();
    let name = ui.label(RichText::new(label).size(12.5)).id;
    if ui.add(crate::ui::kit::TextLine::new(&mut text).hint("1").width(60.0)).labelled_by(name).changed() {
        match text.trim().parse::<u64>() {
            Ok(n) => v[key] = json!(n),
            Err(_) => {
                if let Some(m) = v.as_object_mut() {
                    m.remove(key);
                }
            }
        }
    }
}

/// A select menu's settings. `in_modal`: a question in a form, where the id
/// names the answer and menus can't be disabled.
pub(crate) fn select_editor(ui: &mut Ui, theme: &Theme, sel: &mut Value, in_modal: bool) {
    let current = ty(sel);
    ui.horizontal_wrapped(|ui| {
        ui.set_min_height(crate::ui::kit::input_height(ui));
        let name = label_column(ui, egui::Label::new(RichText::new(t!("Choose from")).size(12.5)));
        let label = SELECT_KINDS.iter().find(|k| k.0 == current).map(|k| crate::i18n::t(k.1)).unwrap_or_default();
        let mut picked = current;
        crate::ui::kit::dropdown(ui, ui.scope_id().with("select-kind"), 180.0, label, |ui| {
            for (k, l) in SELECT_KINDS {
                ui.selectable_value(&mut picked, k, crate::i18n::t(l));
            }
        })
        .labelled_by(name);
        if picked != current {
            sel["type"] = json!(picked);
            if let Some(m) = sel.as_object_mut() {
                m.remove("default_values");
                if picked == kind::STRING_SELECT {
                    m.entry("options").or_insert(json!([{ "label": "First", "value": "first" }]));
                } else {
                    m.remove("options");
                }
                if picked != 8 {
                    m.remove("channel_types");
                }
            }
        }
        if !in_modal {
            ui.add_space(8.0);
            flag(ui, theme, sel, "disabled", t!("Disabled"));
        }
    });
    if in_modal {
        line(ui, sel, "custom_id", t!("The answer's name in Modal Submitted"), t!("Answer id"));
    } else {
        line(ui, sel, "custom_id", t!("Select Menu Used matches this"), t!("Custom id"));
    }
    line(ui, sel, "placeholder", t!("Shown before anything is picked"), t!("Placeholder"));
    ui.horizontal_wrapped(|ui| {
        ui.set_min_height(crate::ui::kit::input_height(ui));
        label_column(ui, egui::Label::new(RichText::new(t!("How many")).size(12.5)));
        number(ui, sel, "min_values", t!("At least"));
        number(ui, sel, "max_values", t!("At most"));
    });
    match ty(sel) {
        kind::STRING_SELECT => {
            let options = list_mut(sel, "options");
            let mut remove = None;
            for (i, o) in options.iter_mut().enumerate() {
                ui.push_id(("option", i), |ui| {
                    Frame::new().stroke(Stroke::new(1.0, theme.line)).corner_radius(7).inner_margin(8).show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        line(ui, o, "label", t!("What people see"), t!("Label"));
                        line(ui, o, "value", t!("What the bot gets"), t!("Value"));
                        line(ui, o, "description", t!("Optional, under the label"), t!("Description"));
                        emoji_line(ui, o);
                        ui.horizontal(|ui| {
                            flag(ui, theme, o, "default", t!("Picked at first"));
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
            if let Some(i) = remove {
                options.remove(i);
            }
            if options.len() < 25 && kit::button(ui, theme, t!("+ Add option")).clicked() {
                let n = options.len() + 1;
                options.push(json!({ "label": format!("Option {n}"), "value": format!("option{n}") }));
            }
            ui.add_space(4.0);
            line(ui, sel, "options_from", "${options}", t!("Options from list"));
            if !text_of(sel, "options_from").trim().is_empty() {
                kit::hint(ui, theme, t!("List of texts, { label, value, description, emoji } objects, or roles/channels/members."));
            }
        }
        t => {
            if t == 8 {
                ui.horizontal(|ui| {
                    ui.set_min_height(crate::ui::kit::input_height(ui));
                    let name = label_column(ui, egui::Label::new(RichText::new(t!("Channel kinds")).size(12.5)));
                    let types = list_mut(sel, "channel_types");
                    let mut picked: Vec<u64> = types.iter().filter_map(Value::as_u64).collect();
                    if kit::labelled(ui, name, |ui| crate::ui::kit::multi_select(ui, theme, ui.scope_id().with("channel-kinds"), 220.0, &CHANNEL_TYPES, &mut picked, t!("Every kind"))) {
                        *types = picked.into_iter().map(|n| json!(n)).collect();
                    }
                });
            }
            // Picked at first: ids of users, roles, channels, or user:/role: for mentionables.
            let mut ids = list_of(sel, "default_values")
                .iter()
                .map(|d| {
                    let id = text_of(d, "id");
                    if t == 7 {
                        let k = text_of(d, "type");
                        if k == "role" { format!("role:{id}") } else { format!("user:{id}") }
                    } else {
                        id.to_string()
                    }
                })
                .collect::<Vec<_>>()
                .join(", ");
            ui.horizontal(|ui| {
                ui.set_min_height(crate::ui::kit::input_height(ui));
                let name = label_column(ui, egui::Label::new(RichText::new(t!("Picked at first")).size(12.5)));
                let w = ui.available_width();
                let hint = if t == 7 { t!("user:123, role:456") } else { t!("Ids, separated by commas") };
                if ui.add(crate::ui::kit::TextLine::new(&mut ids).hint(hint).width(w)).labelled_by(name).changed() {
                    let list: Vec<Value> = ids
                        .split(',')
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|raw| {
                            if t == 7 {
                                if let Some(id) = raw.strip_prefix("role:") {
                                    json!({ "id": id.trim(), "type": "role" })
                                } else {
                                    json!({ "id": raw.strip_prefix("user:").unwrap_or(raw).trim(), "type": "user" })
                                }
                            } else {
                                let what = match t {
                                    5 => "user",
                                    6 => "role",
                                    _ => "channel",
                                };
                                json!({ "id": raw, "type": what })
                            }
                        })
                        .collect();
                    if list.is_empty() {
                        if let Some(m) = sel.as_object_mut() {
                            m.remove("default_values");
                        }
                    } else {
                        sel["default_values"] = Value::Array(list);
                    }
                }
            });
            line(ui, sel, "default_values_from", "${ids}", t!("Picked from list"));
        }
    }
}

// ---- The preview ------------------------------------------------------------

/// Discord's own colors, so the preview looks like the real thing in any theme.
pub(crate) mod discord {
    use eframe::egui::Color32;
    pub const CHAT: Color32 = Color32::from_rgb(0x31, 0x33, 0x38);
    pub const CONTAINER: Color32 = Color32::from_rgb(0x2B, 0x2D, 0x31);
    pub const BORDER: Color32 = Color32::from_rgb(0x3F, 0x41, 0x47);
    pub const DARK: Color32 = Color32::from_rgb(0x1E, 0x1F, 0x22);
    pub const TEXT: Color32 = Color32::from_rgb(0xDB, 0xDE, 0xE1);
    pub const STRONG: Color32 = Color32::from_rgb(0xF2, 0xF3, 0xF5);
    pub const MUTED: Color32 = Color32::from_rgb(0x94, 0x9B, 0xA4);
    pub const LINK: Color32 = Color32::from_rgb(0x00, 0xA8, 0xFC);
    pub fn button(style: u64) -> Color32 {
        match style {
            1 | 6 => Color32::from_rgb(0x58, 0x65, 0xF2),
            3 => Color32::from_rgb(0x24, 0x80, 0x46),
            4 => Color32::from_rgb(0xDA, 0x37, 0x3C),
            _ => Color32::from_rgb(0x4E, 0x50, 0x58),
        }
    }
}

/// How wide the preview of a message is at most, with the bot's picture
/// beside it: about as wide as Discord shows its parts.
const PREVIEW_W: f32 = 520.0;

/// The message as Discord shows it, with the bot's name above it.
pub fn preview(ui: &mut Ui, theme: &Theme, layout: &Value, bot: Option<&crate::bot::profile::BotProfile>) {
    Frame::new().fill(discord::CHAT).corner_radius(8).inner_margin(Margin::same(14)).show(ui, |ui| {
        ui.set_width(ui.available_width().min(PREVIEW_W));
        ui.horizontal_top(|ui| {
            let (r, _) = ui.allocate_exact_size(vec2(40.0, 40.0), egui::Sense::hover());
            crate::bot::profile::paint_avatar(ui, r, bot, theme.accent);
            ui.vertical(|ui| {
                ui.spacing_mut().item_spacing.y = 6.0;
                ui.horizontal(|ui| {
                    ui.label(RichText::new(crate::bot::profile::name(bot)).size(14.5).strong().color(discord::STRONG));
                    ui.label(RichText::new("APP · Today at 12:00").size(11.0).color(discord::MUTED));
                });
                let w = ui.available_width();
                preview_list(ui, components(layout), w);
            });
        });
    });
}

/// The message's parts as Discord shows them, for the preview inside a
/// block: on Discord's chat colour, without the bot's name. `width` is the
/// whole box's.
pub fn block_preview(ui: &mut Ui, layout: &Value, width: f32) {
    // No wider than the builder's preview shows it: a widened block doesn't stretch it.
    let width = width.min(PREVIEW_W - 40.0);
    Frame::new().fill(discord::CHAT).corner_radius(6).inner_margin(Margin::same(10)).show(ui, |ui| {
        ui.set_width(width - 20.0);
        ui.spacing_mut().item_spacing.y = 6.0;
        let list = components(layout);
        if list.is_empty() {
            ui.label(RichText::new(t!("Empty: add parts in the builder")).size(12.0).color(discord::MUTED));
        }
        preview_list(ui, list, width - 20.0);
    });
}

/// How wide a block's preview of `layout` wants to be (the whole box): as
/// wide as its widest part on one line, such as a row of buttons or a line
/// of text, as Discord sizes a message, but no wider than Discord shows one.
pub fn block_preview_width(painter: &egui::Painter, layout: &Value) -> f32 {
    let list = components(layout);
    let inner = if list.is_empty() { 200.0 } else { list.iter().map(|c| wanted_width(painter, c)).fold(0.0, f32::max) };
    (inner + 20.0).min(PREVIEW_W - 40.0)
}

/// How wide part `c` wants to be on one line (see `block_preview_width`).
fn wanted_width(painter: &egui::Painter, c: &Value) -> f32 {
    let text = |t: &str| crate::builders::markdown::layout(painter, t, crate::builders::markdown::Kind::Full, 14.0, discord::TEXT, 10_000.0).size().x;
    let children = list_of(c, "components");
    match ty(c) {
        kind::TEXT => text(text_of(c, "content")),
        kind::SECTION => {
            let side = section_accessory_side(c.get("accessory"));
            children.iter().map(|t| text(text_of(t, "content"))).fold(0.0, f32::max) + 12.0 + side
        }
        kind::CONTAINER => children.iter().map(|x| wanted_width(painter, x)).fold(0.0, f32::max) + 32.0,
        kind::COLLAPSIBLE => {
            let items = list_of(c, "items");
            items
                .iter()
                .map(|it| {
                    let head = painter.layout_no_wrap(text_of(it, "label").to_string(), FontId::proportional(14.0), Color32::WHITE).size().x + 48.0;
                    let inner = list_of(it, "components").iter().map(|x| wanted_width(painter, x)).fold(0.0, f32::max) + 28.0;
                    head.max(inner)
                })
                .fold(220.0, f32::max)
        }
        kind::OVERFLOW_MENU => 220.0,
        // Pictures take all the room there is.
        kind::GALLERY => f32::INFINITY,
        kind::FILE => 400.0,
        kind::SEPARATOR => 0.0,
        kind::ROW => {
            let widths: Vec<f32> = children
                .iter()
                .map(|x| {
                    if is_select(x) {
                        400.0
                    } else if ty(x) == kind::OVERFLOW_MENU {
                        40.0
                    } else {
                        painter.layout_no_wrap(button_label(x), FontId::proportional(13.5), Color32::WHITE).size().x + 32.0
                    }
                })
                .collect();
            widths.iter().sum::<f32>() + 8.0 * widths.len().saturating_sub(1) as f32
        }
        _ => 120.0,
    }
}

fn thumbnail_preview_side(a: &Value) -> f32 {
    match a.get("size").and_then(Value::as_u64).unwrap_or(thumbnail_size::LARGE_RESPONSIVE) {
        thumbnail_size::SMALL => 44.0,
        thumbnail_size::MEDIUM_RESPONSIVE | thumbnail_size::MEDIUM => 64.0,
        _ => 84.0,
    }
}

fn section_accessory_side(a: Option<&Value>) -> f32 {
    match a.map(ty) {
        Some(kind::OVERFLOW_MENU) => 40.0,
        Some(kind::THUMBNAIL) => thumbnail_preview_side(a.unwrap()),
        _ => 84.0,
    }
}

fn preview_list(ui: &mut Ui, list: &[Value], width: f32) {
    for c in list {
        preview_one(ui, c, width);
    }
}

fn preview_one(ui: &mut Ui, c: &Value, width: f32) {
    let children = list_of(c, "components");
    match ty(c) {
        kind::TEXT => {
            if !text_of(c, "repeat_from").trim().is_empty() {
                ui.label(RichText::new(tf!("Repeats for {source}", source = text_of(c, "repeat_from").trim())).size(11.0).italics().color(discord::LINK));
            }
            markdown(ui, text_of(c, "content"), width);
        }
        kind::SECTION => {
            if !text_of(c, "repeat_from").trim().is_empty() {
                ui.label(RichText::new(tf!("Repeats for {source}", source = text_of(c, "repeat_from").trim())).size(11.0).italics().color(discord::LINK));
            }
            let side = section_accessory_side(c.get("accessory"));
            ui.horizontal_top(|ui| {
                let text_w = (width - side - 12.0).max(60.0);
                ui.allocate_ui_with_layout(vec2(text_w, 10.0), egui::Layout::top_down(egui::Align::Min), |ui| {
                    // The text takes the width, so the accessory sits at the right edge.
                    ui.set_min_width(text_w);
                    for t in children {
                        markdown(ui, text_of(t, "content"), text_w);
                    }
                });
                if let Some(a) = c.get("accessory") {
                    match ty(a) {
                        kind::BUTTON => preview_button(ui, a),
                        kind::OVERFLOW_MENU => preview_overflow_button(ui, a),
                        _ => picture(ui, text_of(a.get("media").unwrap_or(&Value::Null), "url"), vec2(side, side), a.get("spoiler").and_then(Value::as_bool).unwrap_or(false)),
                    }
                }
            });
            if let Some(a) = c.get("accessory")
                && ty(a) == kind::OVERFLOW_MENU
            {
                preview_overflow_popover(ui, a, width);
            }
        }
        kind::COLLAPSIBLE => {
            preview_collapsible(ui, c, width);
        }
        kind::OVERFLOW_MENU => {
            preview_overflow_button(ui, c);
            preview_overflow_popover(ui, c, width);
        }
        kind::CONTAINER => {
            let accent = c.get("accent_color").and_then(Value::as_u64).map(|n| Color32::from_rgb((n >> 16) as u8, (n >> 8) as u8, n as u8));
            let frame = Frame::new()
                .fill(discord::CONTAINER)
                .stroke(Stroke::new(1.0, discord::BORDER))
                .corner_radius(8)
                .inner_margin(Margin { left: if accent.is_some() { 18 } else { 14 }, right: 14, top: 12, bottom: 12 })
                .show(ui, |ui| {
                    ui.set_width(width - 32.0);
                    ui.spacing_mut().item_spacing.y = 8.0;
                    preview_list(ui, children, width - 32.0);
                });
            let r = frame.response.rect;
            if let Some(color) = accent {
                let bar = egui::Rect::from_min_max(r.left_top(), egui::pos2(r.left() + 4.0, r.bottom()));
                ui.painter().rect_filled(bar, CornerRadius { nw: 8, sw: 8, ne: 0, se: 0 }, color);
            }
            if c.get("spoiler").and_then(Value::as_bool).unwrap_or(false) {
                spoiler_cover(ui, r);
            }
        }
        kind::GALLERY => {
            let items = list_of(c, "items");
            let dyn_items = text_of(c, "items_from").trim();
            if !items.is_empty() {
                let per_row = match items.len() {
                    1 => 1,
                    2 | 4 => 2,
                    _ => 3,
                };
                let gap = 4.0;
                let w = ((width - gap * (per_row as f32 - 1.0)) / per_row as f32).floor();
                let h = if per_row == 1 { 220.0 } else { w.min(160.0) };
                for row in items.chunks(per_row) {
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = gap;
                        for item in row {
                            picture(ui, text_of(item.get("media").unwrap_or(&Value::Null), "url"), vec2(w, h), item.get("spoiler").and_then(Value::as_bool).unwrap_or(false));
                        }
                    });
                }
            }
            if !dyn_items.is_empty() {
                picture(ui, &tf!("Pictures from {source}", source = dyn_items), vec2(width.min(280.0), 72.0), false);
            }
        }
        kind::FILE => {
            let url = text_of(c.get("file").unwrap_or(&Value::Null), "url");
            Frame::new().fill(discord::CONTAINER).stroke(Stroke::new(1.0, discord::BORDER)).corner_radius(8).inner_margin(Margin::same(12)).show(ui, |ui| {
                ui.set_width(width.min(400.0) - 26.0);
                ui.label(RichText::new(file_name(url)).size(14.0).color(discord::LINK));
                ui.label(RichText::new(t!("File")).size(11.5).color(discord::MUTED));
            });
        }
        kind::SEPARATOR => {
            let space = if c.get("spacing").and_then(Value::as_u64) == Some(2) { 16.0 } else { 6.0 };
            ui.add_space(space);
            if c.get("divider").and_then(Value::as_bool).unwrap_or(true) {
                let (r, _) = ui.allocate_exact_size(vec2(width, 1.0), egui::Sense::hover());
                ui.painter().rect_filled(r, 0.0, discord::BORDER);
            }
            ui.add_space(space);
        }
        kind::ROW => {
            ui.horizontal_wrapped(|ui| {
                ui.spacing_mut().item_spacing = vec2(8.0, 8.0);
                for x in children {
                    if is_select(x) {
                        preview_select(ui, x, width);
                    } else if ty(x) == kind::OVERFLOW_MENU {
                        preview_overflow_button(ui, x);
                    } else {
                        preview_button(ui, x);
                    }
                }
                let dyn_btns = text_of(c, "buttons_from").trim();
                if !dyn_btns.is_empty() {
                    let label = tf!("+ Buttons from {source}", source = dyn_btns);
                    let font = FontId::proportional(12.5);
                    let galley = ui.painter().layout_no_wrap(label, font, discord::MUTED);
                    let (rect, _) = ui.allocate_exact_size(vec2(galley.size().x + 24.0, galley.size().y + 12.0), egui::Sense::hover());
                    ui.painter().rect(rect, 4.0, discord::DARK, Stroke::new(1.0, discord::BORDER), egui::StrokeKind::Inside);
                    ui.painter().galley(rect.center() - galley.size() / 2.0, galley, discord::MUTED);
                }
            });
            for x in children.iter().filter(|x| ty(x) == kind::OVERFLOW_MENU) {
                preview_overflow_popover(ui, x, width);
            }
        }
        _ => {
            ui.label(RichText::new(kind_name(c)).size(12.0).italics().color(discord::MUTED));
        }
    }
}

/// A text component's markdown, as Discord shows it (see `markdown`).
pub(crate) fn markdown(ui: &mut Ui, text: &str, width: f32) {
    let m = crate::builders::markdown::layout(ui.painter(), text, crate::builders::markdown::Kind::Full, 14.0, discord::TEXT, width);
    let (rect, _) = ui.allocate_exact_size(vec2(width, m.size().y), egui::Sense::hover());
    m.paint(ui.painter(), rect.min);
}

fn file_name(url: &str) -> String {
    let name = url.trim_start_matches("attachment://").rsplit(['/', '\\']).next().unwrap_or(url);
    if name.is_empty() { "file".into() } else { name.into() }
}

/// Checks whether a local picture path exists, caching results briefly and
/// skipping network UNC paths (`\\server\...`) so UI frames never stall on I/O.
fn local_picture_exists(ctx: &egui::Context, url: &str) -> bool {
    if url.is_empty() || url.contains("://") || url.starts_with("\\\\") || url.starts_with("//") {
        return false;
    }
    const TTL: std::time::Duration = std::time::Duration::from_secs(2);
    let key = egui::Id::unique("layout-local-file-cache");
    let now = std::time::Instant::now();
    if let Some(hit) = ctx.data(|d| {
        d.get_temp::<std::collections::HashMap<String, (bool, std::time::Instant)>>(key)
            .and_then(|m| m.get(url).filter(|(_, at)| now.duration_since(*at) < TTL).map(|(ok, _)| *ok))
    }) {
        return hit;
    }
    let ok = Path::new(url).is_file();
    ctx.data_mut(|d| {
        let cache = d.get_temp_mut_or_default::<std::collections::HashMap<String, (bool, std::time::Instant)>>(key);
        if cache.len() >= 256 {
            cache.retain(|_, (_, at)| now.duration_since(*at) < TTL);
            if cache.len() >= 256 {
                cache.clear();
            }
        }
        cache.insert(url.to_string(), (ok, now));
    });
    ok
}

/// A picture: shown when it is a file on this computer, else a frame with its name.
fn picture(ui: &mut Ui, url: &str, size: egui::Vec2, spoiler: bool) {
    let (r, _) = ui.allocate_exact_size(size, egui::Sense::hover());
    ui.painter().rect_filled(r, 8.0, discord::DARK);
    if local_picture_exists(ui.ctx(), url) {
        egui::Image::from_uri(crate::editor::file_uri(Path::new(url))).corner_radius(8).paint_at(ui, r);
    } else {
        let label = if url.contains("${") { url.to_string() } else { file_name(url) };
        ui.painter().text(r.center(), egui::Align2::CENTER_CENTER, label, FontId::proportional(11.5), discord::MUTED);
    }
    if spoiler {
        spoiler_cover(ui, r);
    }
}

fn spoiler_cover(ui: &mut Ui, r: egui::Rect) {
    ui.painter().rect_filled(r, 8.0, Color32::from_rgba_unmultiplied(0x1E, 0x1F, 0x22, 235));
    ui.painter().text(r.center(), egui::Align2::CENTER_CENTER, t!("SPOILER"), FontId::proportional(12.0), discord::STRONG);
}

/// A button's text as the preview shows it: its emoji and label.
fn button_label(b: &Value) -> String {
    match (text_of(b, "label"), emoji_text(b.get("emoji"))) {
        (l, e) if !e.is_empty() && !e.starts_with('<') => format!("{e} {l}"),
        (l, _) if picked_style(b) == 6 => if l.is_empty() { t!("Buy").to_string() } else { l.to_string() },
        (l, _) => l.to_string(),
    }
}

fn preview_button(ui: &mut Ui, b: &Value) {
    let style = picked_style(b);
    let label = button_label(b);
    let disabled = b.get("disabled").and_then(Value::as_bool).unwrap_or(false);
    let fill = discord::button(style);
    let fill = if disabled { fill.gamma_multiply(0.5) } else { fill };
    // Sized by its text on one line, as Discord does: in a row, a button that
    // doesn't fit goes to the next line whole instead of wrapping its text.
    // Only a label wider than the whole row wraps.
    let font = FontId::proportional(13.5);
    let row = ui.max_rect().width().max(60.0);
    let mut galley = ui.painter().layout_no_wrap(label.clone(), font.clone(), Color32::WHITE);
    if galley.size().x + 32.0 > row {
        galley = ui.painter().layout(label, font, Color32::WHITE, row - 32.0);
    }
    let (rect, _) = ui.allocate_exact_size(vec2(galley.size().x + 32.0, galley.size().y + 14.0), egui::Sense::hover());
    ui.painter().rect_filled(rect, 4.0, fill);
    ui.painter().galley(rect.center() - galley.size() / 2.0, galley, Color32::WHITE);
}

fn preview_select(ui: &mut Ui, s: &Value, width: f32) {
    let placeholder = match text_of(s, "placeholder") {
        "" => t!("Make a selection").to_string(),
        p => p.to_string(),
    };
    let dyn_opts = text_of(s, "options_from").trim();
    let outer_w = width.clamp(106.0, 400.0);
    let box_w = outer_w - 26.0;
    ui.vertical(|ui| {
        ui.set_max_width(outer_w);
        ui.spacing_mut().item_spacing.y = 3.0;
        Frame::new().fill(discord::DARK).stroke(Stroke::new(1.0, discord::BORDER)).corner_radius(4).inner_margin(Margin::symmetric(12, 9)).show(ui, |ui| {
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
            ui.allocate_ui_with_layout(vec2(outer_w, 16.0), egui::Layout::left_to_right(egui::Align::Center), |ui| {
                ui.add(egui::Label::new(RichText::new(tf!("Dynamic options from {source}", source = dyn_opts)).size(11.0).italics().color(discord::LINK)).truncate());
            });
        }
    });
}

fn preview_collapsible(ui: &mut Ui, c: &Value, width: f32) {
    let items = list_of(c, "items");
    let inner_w = (width - 26.0).max(80.0);
    for item in items {
        let expanded = item.get("expanded").and_then(Value::as_bool).unwrap_or(false);
        let label = match text_of(item, "label").trim() {
            "" => t!("Collapsible item").to_string(),
            s => s.to_string(),
        };
        let desc = text_of(item, "description").trim();
        let inner = list_of(item, "components");
        if !text_of(item, "repeat_from").trim().is_empty() {
            ui.label(RichText::new(tf!("Repeats for {source}", source = text_of(item, "repeat_from").trim())).size(11.0).italics().color(discord::LINK));
        }
        Frame::new().fill(discord::CONTAINER).stroke(Stroke::new(1.0, discord::BORDER)).corner_radius(8).inner_margin(Margin::symmetric(12, 10)).show(ui, |ui| {
            ui.set_width(inner_w);
            ui.spacing_mut().item_spacing.y = 4.0;
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 6.0;
                let text_w = (inner_w - 20.0).max(40.0);
                ui.allocate_ui_with_layout(vec2(text_w, 18.0), egui::Layout::left_to_right(egui::Align::Center), |ui| {
                    ui.add(egui::Label::new(RichText::new(label).size(13.5).strong().color(discord::STRONG)).truncate());
                });
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    let (r, _) = ui.allocate_exact_size(vec2(10.0, 10.0), egui::Sense::hover());
                    let pts = if expanded {
                        vec![egui::pos2(r.left(), r.top() + 2.0), egui::pos2(r.right(), r.top() + 2.0), egui::pos2(r.center().x, r.bottom() - 2.0)]
                    } else {
                        vec![egui::pos2(r.left() + 2.0, r.top()), egui::pos2(r.left() + 2.0, r.bottom()), egui::pos2(r.right() - 2.0, r.center().y)]
                    };
                    ui.painter().add(egui::Shape::convex_polygon(pts, discord::MUTED, Stroke::NONE));
                });
            });
            if !desc.is_empty() {
                ui.label(RichText::new(desc).size(12.0).color(discord::MUTED));
            }
            if expanded {
                ui.add_space(4.0);
                let (sep, _) = ui.allocate_exact_size(vec2(inner_w, 1.0), egui::Sense::hover());
                ui.painter().rect_filled(sep, 0.0, discord::BORDER);
                ui.add_space(4.0);
                preview_list(ui, inner, inner_w);
            } else if !inner.is_empty() {
                ui.label(RichText::new(tf!("Collapsed · {count} components", count = inner.len())).size(11.0).italics().color(discord::MUTED));
            }
        });
    }
}

fn preview_overflow_button(ui: &mut Ui, menu: &Value) {
    let (rect, resp) = ui.allocate_exact_size(vec2(36.0, 32.0), egui::Sense::hover());
    ui.painter().rect_filled(rect, 4.0, discord::button(2));
    let cy = rect.center().y;
    for dx in [-7.0, 0.0, 7.0] {
        ui.painter().circle_filled(egui::pos2(rect.center().x + dx, cy), 2.1, Color32::WHITE);
    }
    let count: usize = list_of(menu, "groups").iter().map(|g| list_of(g, "components").len()).sum();
    resp.on_hover_text(tf!("Overflow menu ({count} items)", count = count));
}

fn preview_overflow_popover(ui: &mut Ui, menu: &Value, width: f32) {
    let groups = list_of(menu, "groups");
    if groups.is_empty() {
        return;
    }
    let pop_w = width.clamp(120.0, 260.0) - 22.0;
    Frame::new().fill(discord::DARK).stroke(Stroke::new(1.0, discord::BORDER)).corner_radius(6).inner_margin(Margin::symmetric(10, 8)).show(ui, |ui| {
        ui.set_width(pop_w);
        ui.spacing_mut().item_spacing.y = 3.0;
        for (gi, group) in groups.iter().enumerate() {
            if gi > 0 {
                let (r, _) = ui.allocate_exact_size(vec2(pop_w, 1.0), egui::Sense::hover());
                ui.painter().rect_filled(r, 0.0, discord::BORDER);
            }
            let glabel = text_of(group, "label").trim();
            if !glabel.is_empty() {
                ui.add(egui::Label::new(RichText::new(glabel).size(11.0).strong().color(discord::MUTED)).truncate());
            }
            for item in list_of(group, "components") {
                let style = item.get("style").and_then(Value::as_u64).unwrap_or(menu_action_style::DEFAULT);
                let disabled = item.get("disabled").and_then(Value::as_bool).unwrap_or(false);
                let color = if disabled {
                    discord::MUTED
                } else if style == menu_action_style::DANGER {
                    Color32::from_rgb(0xF2, 0x3F, 0x43)
                } else if style == menu_action_style::LINK {
                    discord::LINK
                } else {
                    discord::TEXT
                };
                let emoji = emoji_text(item.get("emoji"));
                let mut text = text_of(item, "label").to_string();
                if !emoji.is_empty() && !emoji.starts_with('<') {
                    text = format!("{emoji} {text}");
                }
                if style == menu_action_style::LINK {
                    text.push_str("  ↗");
                }
                ui.add(egui::Label::new(RichText::new(text).size(12.5).color(color)).truncate());
                let desc = text_of(item, "description").trim();
                if !desc.is_empty() {
                    ui.add(egui::Label::new(RichText::new(desc).size(11.0).color(discord::MUTED)).truncate());
                }
            }
            let dyn_items = text_of(group, "items_from").trim();
            if !dyn_items.is_empty() {
                ui.add(egui::Label::new(RichText::new(tf!("+ Items from {source}", source = dyn_items)).size(11.0).italics().color(discord::LINK)).truncate());
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A part added after another was removed gets a custom id of its own.
    #[test]
    fn new_parts_get_custom_ids_no_other_has() {
        assert_eq!((id_number("button-3"), id_number("answer12"), id_number("claim"), id_number("")), (3, 12, 0, 0));
        let mut list = vec![new_component("buttons", next_id(&[]))];
        list.push(new_component("buttons", next_id(&list)));
        list.push(new_component("select", next_id(&list)));
        list.remove(0);
        list.push(new_component("buttons", next_id(&list)));
        // A row's next button counts on from there.
        let more = new_button(next_id(&list) + 1);
        list_mut(&mut list[2], "components").push(more);
        let layout = json!({ "components": list });
        assert!(!problems(&layout).iter().any(|p| p.contains("used twice")), "{:?}", problems(&layout));
    }

    /// Parts that aren't objects (a gallery's picture given as its address)
    /// are refused when pasted, and the builder draws what it is given: it
    /// used to stop the app on them.
    #[test]
    fn parts_that_are_not_objects_are_refused() {
        let bad = [
            json!([{ "type": 12, "items": ["https://x.example/a.png"] }]),
            json!([{ "type": 12, "items": [{ "media": "https://x.example/a.png" }] }]),
            json!([{ "type": 1, "components": ["button"] }]),
            json!([{ "type": 17, "components": [{ "type": 9, "components": [5], "accessory": { "type": 11 } }] }]),
            json!([{ "type": 9, "components": [], "accessory": "picture" }]),
            json!([{ "type": 1, "components": [{ "type": 3, "custom_id": "m", "options": ["a"] }] }]),
        ];
        for v in &bad {
            let why = from_json(v).unwrap_err();
            assert!(why.contains("must be an object"), "{v}: {why}");
        }
        // On a block already: shown as JSON with what's wrong, nothing thrown away.
        let stored = json!({ "components": bad[0] });
        let mut edit = LayoutEdit::new("w", "n", "k", &stored);
        assert!(edit.json.as_ref().is_some_and(|j| j.error.is_some() && j.text.contains("a.png")));
        let ctx = egui::Context::default();
        crate::ui::fonts::install(&ctx);
        let theme = Theme::fallback();
        for _ in 0..2 {
            let raw = egui::RawInput { screen_rect: Some(egui::Rect::from_min_size(egui::Pos2::ZERO, vec2(1200.0, 900.0))), ..Default::default() };
            let mut out = ctx.run_ui(raw, |ui| form(ui, &theme, &mut edit, None));
            out.textures_delta.clear();
        }
        // A whole layout draws in the builder.
        let mut fine = LayoutEdit::new("w", "n", "k", &json!({ "components": [new_component("section", 1), new_component("gallery", 2), new_component("buttons", 3), new_component("select", 4), new_component("file", 5)] }));
        assert!(fine.json.is_none());
        let raw = egui::RawInput { screen_rect: Some(egui::Rect::from_min_size(egui::Pos2::ZERO, vec2(1200.0, 900.0))), ..Default::default() };
        let mut out = ctx.run_ui(raw, |ui| form(ui, &theme, &mut fine, None));
        out.textures_delta.clear();
    }

    #[test]
    fn pasted_layouts_are_read_and_checked() {
        let message = json!({ "flags": 32768, "components": [
            { "type": 17, "accent_color": 5793266, "components": [
                { "type": 10, "content": "## Hi ${user}" },
                { "type": 9, "components": [{ "type": 10, "content": "Level {level}" }], "accessory": { "type": 11, "media": { "url": "${avatar}" } } },
                { "type": 14 },
                { "type": 1, "components": [{ "type": 2, "style": 1, "label": "Claim", "custom_id": "claim" }, { "type": 2, "style": 5, "label": "Site", "url": "https://x.example" }] }
            ] },
            { "type": 12, "items": [{ "media": { "url": "https://x.example/a.png" } }] }
        ] });
        let layout = from_json(&message).unwrap();
        assert_eq!(components(&layout).len(), 2);
        // The container, its text, section (with its text and picture), separator
        // and row (with 2 buttons), and the gallery.
        assert_eq!(count(components(&layout)), 10);
        assert!(problems(&layout).is_empty(), "{:?}", problems(&layout));
        assert_eq!(to_json(&layout), message, "nothing is lost on the way back");

        let lists_only = from_json(&json!([{ "type": 10, "content": "x" }])).unwrap();
        assert_eq!(components(&lists_only).len(), 1);
        assert!(from_json(&json!({ "content": "hi", "components": [] })).is_err(), "V2 messages have no content");
        assert!(from_json(&json!([{ "content": "no type" }])).is_err());
    }

    #[test]
    fn problems_name_what_discord_refuses() {
        let layout = json!({ "components": [
            { "type": 9, "components": [{ "type": 10, "content": "x" }] },
            { "type": 1, "components": [{ "type": 2, "style": 1, "label": "A", "custom_id": "same" }, { "type": 2, "style": 1, "label": "B", "custom_id": "same" }] },
            { "type": 1, "components": [{ "type": 2, "style": 5, "label": "Go" }] }
        ] });
        let p = problems(&layout).join("\n");
        assert!(p.contains("picture, a button or an overflow menu"), "{p}");
        assert!(p.contains("used twice"), "{p}");
        assert!(p.contains("web address"), "{p}");
    }

    #[test]
    fn emojis_read_both_ways() {
        assert_eq!(parse_emoji("<a:party:123>").unwrap(), json!({ "id": "123", "name": "party", "animated": true }));
        assert_eq!(emoji_text(Some(&json!({ "id": "123", "name": "party", "animated": true }))), "<a:party:123>");
        assert_eq!(emoji_text(Some(&parse_emoji("👍").unwrap())), "👍");
        assert!(parse_emoji("  ").is_none());
    }

    /// Discord's component limits (from its docs) on what the Layout
    /// Builder makes: labels, addresses, menus and their options, pictures.
    #[test]
    fn problems_follow_discords_component_limits() {
        let layout = json!({ "components": [
            { "type": 1, "components": [
                { "type": 2, "style": 1, "label": "b".repeat(81), "custom_id": "long" },
                { "type": 2, "style": 5, "label": "Site", "url": "example.com" }
            ] },
            { "type": 1, "components": [{ "type": 3, "custom_id": "menu", "placeholder": "p".repeat(151), "min_values": 3, "max_values": 2, "options": [
                { "label": "", "value": "same" },
                { "label": "Two", "value": "same", "description": "d".repeat(101) }
            ] }] },
            { "type": 12, "items": [{ "media": { "url": "https://x.example/a.png" }, "description": "a".repeat(1025) }] },
            { "type": 9, "components": [{ "type": 10, "content": "x" }], "accessory": { "type": 11, "media": { "url": "not an address" } } }
        ] });
        let p = problems(&layout).join("\n");
        for want in ["label has up to 80", "starts with https://", "placeholder has up to 150", "least number to pick is above its most", "need a label of 1 to 100", "have the value “same”", "description has up to 100", "picture's description has up to 1024", "A picture needs a web address"] {
            assert!(p.contains(want), "{want} in:\n{p}");
        }
        let fine = json!({ "components": [
            { "type": 1, "components": [{ "type": 2, "style": 5, "label": "Site", "url": "${link}" }, { "type": 2, "style": 6, "sku_id": "12345" }] },
            { "type": 12, "items": [{ "media": { "url": "C:/pics/cat.png" } }, { "media": { "url": "${user.avatarURL()}" } }] }
        ] });
        assert!(problems(&fine).is_empty(), "{:?}", problems(&fine));
        let bad_struct = json!({ "components": [
            { "type": 17, "components": [] },
            { "type": 17, "components": [{ "type": 17, "components": [{ "type": 10, "content": "nested" }] }] },
            { "type": 9, "components": [{ "type": 14 }], "accessory": { "type": 11, "media": { "url": "https://a.example/x.png" } } },
            { "type": 13, "file": { "url": "" } }
        ] });
        let bp = problems(&bad_struct).join("\n");
        assert!(bp.contains("needs at least one component") && bp.contains("inside another container") && bp.contains("only hold Text") && bp.contains("file component needs"), "{bp}");

        // Dynamic list sources allow empty static lists without false warnings.
        let dyn_layout = json!({ "components": [
            { "type": 1, "components": [{ "type": 3, "custom_id": "menu", "options": [], "options_from": "${opts}", "max_values": 5 }] },
            { "type": 1, "components": [], "buttons_from": "${btns}" },
            { "type": 12, "items": [], "items_from": "${pics}" },
            { "type": 10, "repeat_from": "${rows}", "content": "${number}. ${item.name}" }
        ] });
        assert!(problems(&dyn_layout).is_empty(), "{:?}", problems(&dyn_layout));

        // Collapsible (24), Overflow Menu (25) + Menu Action Items (26), and Thumbnail size (0..=4).
        let v2_new = json!({ "components": [
            {
                "type": 24,
                "items": [{
                    "label": "Details",
                    "description": "Extra info",
                    "expanded": true,
                    "components": [
                        { "type": 10, "content": "Inside collapsible" },
                        {
                            "type": 9,
                            "components": [{ "type": 10, "content": "With menu" }],
                            "accessory": {
                                "type": 25,
                                "groups": [{
                                    "label": "Actions",
                                    "components": [
                                        { "type": 26, "style": 1, "label": "Edit", "custom_id": "item-edit" },
                                        { "type": 26, "style": 2, "label": "Delete", "custom_id": "item-del" },
                                        { "type": 26, "style": 3, "label": "Docs", "url": "https://example.com" }
                                    ]
                                }]
                            }
                        }
                    ]
                }]
            },
            {
                "type": 9,
                "components": [{ "type": 10, "content": "Small thumb" }],
                "accessory": { "type": 11, "media": { "url": "https://a.example/i.png" }, "size": 4 }
            },
            {
                "type": 1,
                "components": [
                    { "type": 2, "style": 1, "label": "Primary", "custom_id": "btn-1" },
                    { "type": 25, "groups": [{ "components": [{ "type": 26, "style": 1, "label": "More", "custom_id": "more-1" }] }] }
                ]
            }
        ] });
        assert!(problems(&v2_new).is_empty(), "{:?}", problems(&v2_new));

        let v2_bad = json!({ "components": [
            {
                "type": 24,
                "items": [{
                    "label": "",
                    "components": [
                        { "type": 24, "items": [{ "label": "Nested", "components": [{ "type": 10, "content": "No" }] }] },
                        { "type": 17, "components": [{ "type": 10, "content": "No container" }] }
                    ]
                }]
            },
            {
                "type": 9,
                "components": [{ "type": 10, "content": "Bad thumb" }],
                "accessory": { "type": 11, "media": { "url": "https://a.example/i.png" }, "size": 9 }
            },
            {
                "type": 1,
                "components": [{
                    "type": 25,
                    "groups": [{
                        "components": [
                            { "type": 26, "style": 3, "label": "Bad Link", "url": "notaurl", "custom_id": "oops" },
                            { "type": 26, "style": 1, "label": "Dup", "custom_id": "dup-id" },
                            { "type": 26, "style": 2, "label": "Dup2", "custom_id": "dup-id" }
                        ]
                    }]
                }]
            }
        ] });
        let vp = problems(&v2_bad).join("\n");
        for want in ["collapsible item needs a label", "inside another collapsible", "container can't be placed inside a collapsible", "thumbnail's size", "link menu item's address starts with", "link menu item can't have a custom id", "used twice"] {
            assert!(vp.contains(want), "{want} in:\n{vp}");
        }
    }
}
