//! Discord Components V2 and Modal component type constants, limits and JSON helpers.

use serde_json::{Value, json};

/// Discord's numeric component type identifiers (Components V2 + Modals).
pub mod kind {
    pub const ROW: u64 = 1;
    pub const BUTTON: u64 = 2;
    pub const STRING_SELECT: u64 = 3;
    pub const TEXT_INPUT: u64 = 4;
    pub const USER_SELECT: u64 = 5;
    pub const ROLE_SELECT: u64 = 6;
    pub const MENTIONABLE_SELECT: u64 = 7;
    pub const CHANNEL_SELECT: u64 = 8;
    pub const SECTION: u64 = 9;
    pub const TEXT: u64 = 10;
    pub const THUMBNAIL: u64 = 11;
    pub const GALLERY: u64 = 12;
    pub const FILE: u64 = 13;
    pub const SEPARATOR: u64 = 14;
    pub const CONTAINER: u64 = 17;
    pub const LABEL: u64 = 18;
    pub const FILE_UPLOAD: u64 = 19;
    pub const RADIO_GROUP: u64 = 21;
    pub const CHECKBOX_GROUP: u64 = 22;
    pub const CHECKBOX: u64 = 23;
    pub const COLLAPSIBLE: u64 = 24;
    pub const OVERFLOW_MENU: u64 = 25;
    pub const MENU_ACTION_ITEM: u64 = 26;
    pub const COLOR_PICKER: u64 = 28;

    /// User, role, user-or-role and channel select menus.
    pub const PICKERS: [u64; 4] = [USER_SELECT, ROLE_SELECT, MENTIONABLE_SELECT, CHANNEL_SELECT];
}

/// Discord's `ThumbnailSize` values for Thumbnail components (type 11).
pub mod thumbnail_size {
    pub const LARGE_RESPONSIVE: u64 = 0;
    pub const LARGE: u64 = 1;
    pub const MEDIUM_RESPONSIVE: u64 = 2;
    pub const MEDIUM: u64 = 3;
    pub const SMALL: u64 = 4;
}

/// Discord's `MenuActionItemStyle` values for Overflow Menu items (type 26).
pub mod menu_action_style {
    pub const DEFAULT: u64 = 1;
    pub const DANGER: u64 = 2;
    pub const LINK: u64 = 3;
}

/// Limits for Collapsible (type 24) and Overflow Menu (type 25) components.
pub const MAX_COLLAPSIBLE_ITEMS: usize = 10;
pub const MAX_COLLAPSIBLE_ITEM_COMPONENTS: usize = 39;
pub const MAX_OVERFLOW_GROUPS: usize = 8;
pub const MAX_OVERFLOW_ITEMS: usize = 8;
pub const MAX_COLOR_RGB: u64 = 0xFF_FFFF;

/// The message flag that switches a message to Components V2.
pub const IS_COMPONENTS_V2: u64 = 1 << 15;

/// Discord's limits for a Components V2 message.
pub const MAX_V2_COMPONENTS: usize = 40;
pub const MAX_V2_TEXT: usize = 4000;

/// Discord's limits for a modal form.
pub const MAX_MODAL_PARTS: usize = 5;
pub const MAX_MODAL_TITLE: usize = 45;
pub const MAX_MODAL_QUESTION: usize = 45;
pub const MAX_MODAL_HINT: usize = 100;
pub const MAX_MODAL_TEXT_TOTAL: usize = 4000;

/// Reads a component's numeric `type` field (`0` if missing).
pub fn ty(v: &Value) -> u64 {
    v.get("type").and_then(Value::as_u64).unwrap_or(0)
}

/// Reads a string field on a JSON object (`""` if missing).
pub fn text_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// Reads an array field on a JSON object (`&[]` if missing).
pub fn list_of<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key).and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default()
}

/// The list under `key`, created if missing.
pub fn list_mut<'a>(v: &'a mut Value, key: &str) -> &'a mut Vec<Value> {
    if !v.get(key).is_some_and(Value::is_array) {
        v[key] = json!([]);
    }
    v[key].as_array_mut().unwrap()
}

/// The object under `key` (such as `media`), created if missing.
pub fn object_mut<'a>(v: &'a mut Value, key: &str) -> &'a mut Value {
    if !v.get(key).is_some_and(Value::is_object) {
        v[key] = json!({});
    }
    &mut v[key]
}

/// Whether `c` is a string, user, role, mentionable or channel select menu.
pub fn is_select(c: &Value) -> bool {
    ty(c) == kind::STRING_SELECT || kind::PICKERS.contains(&ty(c))
}

/// A layout's top-level components.
pub fn components(layout: &Value) -> &[Value] {
    list_of(layout, "components")
}

/// The layout as the JSON of a whole message, as Discord's docs show it.
pub fn layout_to_json(layout: &Value) -> Value {
    json!({ "flags": IS_COMPONENTS_V2, "components": components(layout) })
}

/// How many components Discord counts: every one, nested ones included.
pub fn component_count(list: &[Value]) -> usize {
    list.iter()
        .map(|c| {
            let children = component_count(list_of(c, "components"));
            let accessory = c.get("accessory").map_or(0, |a| component_count(std::slice::from_ref(a)));
            let collapsible_items: usize = if ty(c) == kind::COLLAPSIBLE {
                list_of(c, "items").iter().map(|it| component_count(list_of(it, "components"))).sum()
            } else {
                0
            };
            let overflow_items: usize = if ty(c) == kind::OVERFLOW_MENU {
                list_of(c, "groups").iter().map(|g| component_count(list_of(g, "components"))).sum()
            } else {
                0
            };
            1 + children + accessory + collapsible_items + overflow_items
        })
        .sum()
}

/// The length of all text in Text components (including inside Containers and Collapsibles).
pub fn component_text_len(list: &[Value]) -> usize {
    list.iter()
        .map(|c| {
            let own = if ty(c) == kind::TEXT { text_of(c, "content").chars().count() } else { 0 };
            let children = component_text_len(list_of(c, "components"));
            let collapsible: usize = if ty(c) == kind::COLLAPSIBLE {
                list_of(c, "items").iter().map(|it| component_text_len(list_of(it, "components"))).sum()
            } else {
                0
            };
            own + children + collapsible
        })
        .sum()
}

/// A modal form's parts: questions (Label 18) and texts (TextDisplay 10).
pub fn modal_parts(form: &Value) -> &[Value] {
    list_of(form, "components")
}

/// The input component inside a modal Label (`type == 18`).
pub fn modal_input_of(c: &Value) -> Option<&Value> {
    (ty(c) == kind::LABEL).then(|| c.get("component")).flatten()
}

/// The `custom_id`s of a modal's answers, in order, as `Modal Submitted` exposes them.
pub fn modal_answer_ids(form: &Value) -> Vec<String> {
    modal_parts(form)
        .iter()
        .filter_map(modal_input_of)
        .map(|i| text_of(i, "custom_id").to_string())
        .filter(|id| !id.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_nested_v2_components_and_text() {
        let layout = json!({
            "components": [
                {
                    "type": kind::CONTAINER,
                    "components": [
                        {
                            "type": kind::SECTION,
                            "components": [{ "type": kind::TEXT, "content": "Hello" }],
                            "accessory": { "type": kind::THUMBNAIL, "media": { "url": "https://a.example/i.png" } }
                        },
                        { "type": kind::SEPARATOR }
                    ]
                }
            ]
        });
        assert_eq!(component_count(components(&layout)), 5);
        assert_eq!(component_text_len(components(&layout)), 5);
        assert_eq!(layout_to_json(&layout)["flags"], IS_COMPONENTS_V2);
    }

    #[test]
    fn extracts_modal_answer_ids_across_all_input_types() {
        let form = json!({
            "title": "Feedback",
            "custom_id": "feedback",
            "components": [
                { "type": kind::TEXT, "content": "Intro" },
                { "type": kind::LABEL, "label": "Plan", "component": { "type": kind::RADIO_GROUP, "custom_id": "plan", "options": [] } },
                { "type": kind::LABEL, "label": "Extras", "component": { "type": kind::CHECKBOX_GROUP, "custom_id": "extras", "options": [] } },
                { "type": kind::LABEL, "label": "Agree", "component": { "type": kind::CHECKBOX, "custom_id": "agree" } },
                { "type": kind::LABEL, "label": "Files", "component": { "type": kind::FILE_UPLOAD, "custom_id": "files", "file_types": ["image", ".pdf"] } }
            ]
        });
        assert_eq!(modal_answer_ids(&form), vec!["plan", "extras", "agree", "files"]);
    }

    #[test]
    fn counts_collapsible_overflow_and_color_picker_schemas() {
        let layout = json!({
            "components": [
                {
                    "type": kind::COLLAPSIBLE,
                    "items": [
                        {
                            "label": "Details",
                            "description": "More info",
                            "expanded": true,
                            "components": [
                                { "type": kind::TEXT, "content": "Hello" },
                                {
                                    "type": kind::SECTION,
                                    "components": [{ "type": kind::TEXT, "content": "World" }],
                                    "accessory": {
                                        "type": kind::OVERFLOW_MENU,
                                        "groups": [
                                            {
                                                "label": "Actions",
                                                "components": [
                                                    { "type": kind::MENU_ACTION_ITEM, "style": menu_action_style::DEFAULT, "label": "Edit", "custom_id": "edit" },
                                                    { "type": kind::MENU_ACTION_ITEM, "style": menu_action_style::DANGER, "label": "Delete", "custom_id": "delete" }
                                                ]
                                            }
                                        ]
                                    }
                                }
                            ]
                        }
                    ]
                }
            ]
        });
        // 1 Collapsible + 1 Text + 1 Section + 1 Text + 1 OverflowMenu + 2 MenuActionItems = 7
        assert_eq!(component_count(components(&layout)), 7);
        assert_eq!(component_text_len(components(&layout)), 10);

        let form = json!({
            "title": "Theme",
            "custom_id": "theme",
            "components": [
                { "type": kind::LABEL, "label": "Accent", "component": { "type": kind::COLOR_PICKER, "custom_id": "accent", "default": 0x5865F2, "required": true } }
            ]
        });
        assert_eq!(modal_answer_ids(&form), vec!["accent"]);
    }
}
