//! The builders for Discord things: embeds, layouts, forms (modals), canvases and slash commands, with their previews (markdown, colors, JSON, locales).

pub mod canvas;
pub mod color;
pub mod embed;
pub mod json_view;
pub mod layout;
pub mod locales;
pub mod markdown;
pub mod modal;
pub mod slash;

use std::time::Duration;

use eframe::egui::{self, Color32, Frame, Margin, RichText, Stroke, Ui, vec2};
use indexmap::IndexMap;
use serde_json::Value;

pub use circuit_schemas::{BuilderKind as Kind, fixed_len, too_long, web_address_ok};

/// Presence key for the Slash Commands builder.
pub const SLASH_LIVE_KEY: &str = "slash";

/// Debounce interval for pushing builder edits live during a multiplayer session.
pub const LIVE_PUSH_DELAY: Duration = Duration::from_millis(250);

/// Parsed target of a live builder presence/activity key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LiveBuilderTarget {
    Slash,
    Block { kind: Kind, ws: String, node: String, field: String },
}

/// Encodes an open block builder as a compact presence/activity key.
pub fn live_key(kind: Kind, ws: &str, node: &str, field: &str) -> String {
    let k = match kind {
        Kind::Embed => "embed",
        Kind::Layout => "layout",
        Kind::Modal => "modal",
        Kind::Canvas => "canvas",
    };
    format!("{k}:{ws}:{node}:{field}")
}

/// Parses a key produced by [`live_key`] or [`SLASH_LIVE_KEY`].
pub fn parse_live_key(s: &str) -> Option<LiveBuilderTarget> {
    if s == SLASH_LIVE_KEY {
        return Some(LiveBuilderTarget::Slash);
    }
    let mut parts = s.splitn(4, ':');
    let kind = match parts.next()? {
        "embed" => Kind::Embed,
        "layout" => Kind::Layout,
        "modal" => Kind::Modal,
        "canvas" => Kind::Canvas,
        _ => return None,
    };
    let ws = parts.next()?.to_string();
    let node = parts.next()?.to_string();
    let field = parts.next()?.to_string();
    if ws.is_empty() || node.is_empty() || field.is_empty() {
        return None;
    }
    Some(LiveBuilderTarget::Block { kind, ws, node, field })
}

/// 3-way merge of a builder field JSON value when the project changed externally
/// (e.g. from a peer in a live session, undo/redo, or MCP).
/// - If the local draft has no unsynced changes (`local == base`), adopts `remote`.
/// - If both sides changed, merges per-field and keeps local changes on exact conflict.
pub fn merge_builder_value(base: &Value, local: &Value, remote: &Value) -> Value {
    if local == base || local == remote {
        return remote.clone();
    }
    circuit_sync::json::merge_with(Some(base), local, remote, &|_| Some(circuit_sync::Side::Mine)).value
}

/// Peers currently viewing/editing the same builder key as `(name, color)`.
pub fn peers_in_builder(ed: &crate::editor::Editor, key: &str) -> Vec<(String, Color32)> {
    ed.live_others
        .iter()
        .filter(|o| o.builder.as_deref() == Some(key))
        .map(|o| (o.name.clone(), o.color))
        .collect()
}

/// Compact top banner inside a Builder during a live session:
/// warns if the block was deleted remotely, shows peers editing the same builder,
/// and notes view-only / paused mode (returning `true` if the guest clicked "Request edit access").
#[allow(clippy::too_many_arguments)]
pub fn live_banner(
    ui: &mut Ui,
    theme: &crate::ui::theme::Theme,
    icons: &std::collections::HashMap<String, std::path::PathBuf>,
    peers: &[(String, Color32)],
    view_only: bool,
    paused: bool,
    missing: bool,
) -> bool {
    let mut requested = false;
    if missing {
        crate::ui::kit::note(
            ui,
            icons,
            theme,
            "warning",
            t!("Block removed"),
            t!("Someone removed this block from the workspace. Changes can no longer be applied."),
        );
        ui.add_space(6.0);
        return false;
    }
    if view_only {
        Frame::new()
            .fill(crate::ui::theme::with_alpha(theme.warning, 24))
            .stroke(Stroke::new(1.0, crate::ui::theme::with_alpha(theme.warning, 120)))
            .corner_radius(6)
            .inner_margin(Margin::symmetric(10, 6))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.horizontal_wrapped(|ui| {
                    let msg = if paused {
                        t!("Editing is paused by the host — live updates still appear automatically.")
                    } else {
                        t!("View only in this session — live updates appear automatically.")
                    };
                    ui.label(RichText::new(msg).size(12.0).color(theme.warning));
                    if !paused && crate::ui::kit::button(ui, theme, t!("Request edit access")).clicked() {
                        requested = true;
                    }
                });
            });
        ui.add_space(6.0);
    }
    if !peers.is_empty() {
        Frame::new()
            .fill(theme.panel_header)
            .stroke(Stroke::new(1.0, theme.line))
            .corner_radius(6)
            .inner_margin(Margin::symmetric(10, 5))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.horizontal_wrapped(|ui| {
                    ui.spacing_mut().item_spacing.x = 8.0;
                    for (name, color) in peers {
                        ui.horizontal(|ui| {
                            ui.spacing_mut().item_spacing.x = 5.0;
                            let (dot, _) = ui.allocate_exact_size(vec2(8.0, 8.0), egui::Sense::hover());
                            ui.painter().circle_filled(dot.center(), 4.0, *color);
                            ui.label(RichText::new(name).font(crate::ui::fonts::semibold(ui.ctx(), 12.0)).color(theme.text));
                        });
                    }
                    let verb = if peers.len() == 1 { t!("is also editing here") } else { t!("are also editing here") };
                    ui.label(RichText::new(verb).size(12.0).color(theme.text_muted));
                });
            });
        ui.add_space(6.0);
    }
    requested
}

/// Calm status label in a Builder's footer while in a live session.
pub fn live_footer_status(ui: &mut Ui, theme: &crate::ui::theme::Theme, in_session: bool, can_edit: bool, pending: bool) {
    if !in_session {
        return;
    }
    ui.add_space(4.0);
    if !can_edit {
        ui.label(RichText::new(t!("View only")).size(12.0).color(theme.warning));
        return;
    }
    let (dot, _) = ui.allocate_exact_size(vec2(8.0, 8.0), egui::Sense::hover());
    ui.painter().circle_filled(dot.center(), 3.5, if pending { theme.accent } else { theme.action });
    let text = if pending { t!("Syncing…") } else { t!("Live sync on") };
    ui.label(RichText::new(text).size(12.0).color(theme.text_muted));
}

/// What a builder is called, in the interface's language.
pub fn name(kind: Kind) -> &'static str {
    match kind {
        Kind::Embed => t!("Embed Builder"),
        Kind::Layout => t!("Layout Builder"),
        Kind::Modal => t!("Modal Builder"),
        Kind::Canvas => t!("Canvas Builder"),
    }
}

static NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// A number for a builder just opened: several can be open, each in a tab of its own.
pub fn next_id() -> u64 {
    NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// Ensures subsequent [`next_id`] values are strictly greater than `max_id`,
/// preventing collisions when remapping persisted builder tab ids on startup.
pub fn advance_id_past(max_id: u64) {
    NEXT_ID.fetch_max(max_id.saturating_add(1), std::sync::atomic::Ordering::Relaxed);
}

/// Opens a builder of `kind` for `(ws, node, key)` if that workspace and block
/// still exist in the project, returning its builder id.
pub fn open_for(ed: &mut crate::editor::Editor, kind: Kind, ws: &str, node: &str, key: &str) -> Option<u64> {
    ed.workspace(ws).and_then(|w| w.nodes.get(node))?;
    match kind {
        Kind::Embed => embed::open(ed, ws, node, key),
        Kind::Layout => layout::open(ed, ws, node, key),
        Kind::Modal => modal::open(ed, ws, node, key),
        Kind::Canvas => canvas::open(ed, ws, node, key),
    }
    ed.builders.id_of(kind, ws, node, key)
}

/// An open builder's draft, as far as opening another one needs to know.
pub trait Draft {
    /// Its number (see [`next_id`]).
    fn id(&self) -> u64;
    /// The field it edits: workspace, block and field.
    fn field(&self) -> (&str, &str, &str);
}

/// One open builder draft, unifying embed, layout, modal and canvas editors.
pub enum BuilderDraft {
    Embed(Box<embed::EmbedEdit>),
    Layout(layout::LayoutEdit),
    Modal(modal::ModalEdit),
    Canvas(canvas::CanvasEdit),
}

impl BuilderDraft {
    pub fn embed(edit: embed::EmbedEdit) -> Self {
        BuilderDraft::Embed(Box::new(edit))
    }
    pub fn id(&self) -> u64 {
        match self {
            BuilderDraft::Embed(e) => e.id(),
            BuilderDraft::Layout(e) => e.id(),
            BuilderDraft::Modal(e) => e.id(),
            BuilderDraft::Canvas(e) => e.id(),
        }
    }

    pub fn kind(&self) -> Kind {
        match self {
            BuilderDraft::Embed(_) => Kind::Embed,
            BuilderDraft::Layout(_) => Kind::Layout,
            BuilderDraft::Modal(_) => Kind::Modal,
            BuilderDraft::Canvas(_) => Kind::Canvas,
        }
    }

    pub fn field(&self) -> (&str, &str, &str) {
        match self {
            BuilderDraft::Embed(e) => e.field(),
            BuilderDraft::Layout(e) => e.field(),
            BuilderDraft::Modal(e) => e.field(),
            BuilderDraft::Canvas(e) => e.field(),
        }
    }
}

/// All currently open builder tabs, keyed by their unique tab id.
#[derive(Default)]
pub struct OpenBuilders {
    entries: IndexMap<u64, BuilderDraft>,
}

impl OpenBuilders {
    /// Opens a builder for `(kind, ws, node, key)`, or brings the existing
    /// tab for that field to the front without losing edits.
    pub fn open(
        &mut self,
        actions: &mut Vec<crate::editor::Action>,
        kind: Kind,
        ws: &str,
        node: &str,
        key: &str,
        make: impl FnOnce() -> BuilderDraft,
    ) {
        if let Some((&id, _)) = self
            .entries
            .iter()
            .find(|(_, d)| d.kind() == kind && d.field() == (ws, node, key))
        {
            actions.push(crate::editor::Action::ShowBuilder(kind, id));
        } else {
            let draft = make();
            self.entries.insert(draft.id(), draft);
        }
    }

    /// Inserts a draft directly (e.g. reopening a closed tab or in tests).
    pub fn insert(&mut self, draft: BuilderDraft) {
        self.entries.insert(draft.id(), draft);
    }

    /// Takes an open builder out by its id (its tab closed).
    pub fn take(&mut self, id: u64) -> Option<BuilderDraft> {
        self.entries.shift_remove(&id)
    }

    /// Closes an open builder by its id.
    pub fn remove(&mut self, id: u64) {
        self.entries.shift_remove(&id);
    }

    /// Clears all open builders.
    pub fn clear(&mut self) {
        self.entries.clear();
    }

    /// Clears all open builders of a single kind.
    #[cfg(test)]
    pub fn clear_kind(&mut self, kind: Kind) {
        self.entries.retain(|_, d| d.kind() != kind);
    }

    #[cfg(test)]
    pub fn count(&self, kind: Kind) -> usize {
        self.entries.values().filter(|d| d.kind() == kind).count()
    }

    /// The open builders, by kind and id, in the order they were opened.
    pub fn open_list(&self) -> Vec<(Kind, u64)> {
        let mut out: Vec<(Kind, u64)> = self.entries.iter().map(|(&id, d)| (d.kind(), id)).collect();
        out.sort_by_key(|(_, id)| *id);
        out
    }

    /// The field an open builder edits: `(workspace, node, field)`.
    pub fn field_of(&self, kind: Kind, id: u64) -> Option<(&str, &str, &str)> {
        self.entries.get(&id).filter(|d| d.kind() == kind).map(BuilderDraft::field)
    }

    /// Whether a builder of `kind` is open for `(ws, node, key)`.
    pub fn is_open(&self, kind: Kind, ws: &str, node: &str, key: &str) -> bool {
        self.id_of(kind, ws, node, key).is_some()
    }

    /// The open builder's id for `(kind, ws, node, key)`, if open.
    pub fn id_of(&self, kind: Kind, ws: &str, node: &str, key: &str) -> Option<u64> {
        self.entries
            .iter()
            .find(|(_, d)| d.kind() == kind && d.field() == (ws, node, key))
            .map(|(&id, _)| id)
    }

    pub fn get_embed(&self, id: u64) -> Option<&embed::EmbedEdit> {
        match self.entries.get(&id) {
            Some(BuilderDraft::Embed(e)) => Some(e),
            _ => None,
        }
    }

    pub fn get_embed_mut(&mut self, id: u64) -> Option<&mut embed::EmbedEdit> {
        match self.entries.get_mut(&id) {
            Some(BuilderDraft::Embed(e)) => Some(e),
            _ => None,
        }
    }

    pub fn get_layout(&self, id: u64) -> Option<&layout::LayoutEdit> {
        match self.entries.get(&id) {
            Some(BuilderDraft::Layout(e)) => Some(e),
            _ => None,
        }
    }

    pub fn get_layout_mut(&mut self, id: u64) -> Option<&mut layout::LayoutEdit> {
        match self.entries.get_mut(&id) {
            Some(BuilderDraft::Layout(e)) => Some(e),
            _ => None,
        }
    }

    pub fn get_modal(&self, id: u64) -> Option<&modal::ModalEdit> {
        match self.entries.get(&id) {
            Some(BuilderDraft::Modal(e)) => Some(e),
            _ => None,
        }
    }

    pub fn get_modal_mut(&mut self, id: u64) -> Option<&mut modal::ModalEdit> {
        match self.entries.get_mut(&id) {
            Some(BuilderDraft::Modal(e)) => Some(e),
            _ => None,
        }
    }

    pub fn get_canvas(&self, id: u64) -> Option<&canvas::CanvasEdit> {
        match self.entries.get(&id) {
            Some(BuilderDraft::Canvas(e)) => Some(e),
            _ => None,
        }
    }

    pub fn get_canvas_mut(&mut self, id: u64) -> Option<&mut canvas::CanvasEdit> {
        match self.entries.get_mut(&id) {
            Some(BuilderDraft::Canvas(e)) => Some(e),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn placeholders_dont_count_toward_limits() {
        assert_eq!(super::fixed_len("Hi ${user.username}!"), 4);
        assert_eq!(super::fixed_len("${ {a: 1}.a } x"), 2);
        assert_eq!(super::fixed_len("cost: $5 {ok}"), 13, "a $ or {{ alone is text");
        assert_eq!(super::fixed_len("open ${never"), 12, "an unclosed ${{ is text");
        assert!(super::too_long(&"x".repeat(257), 256) && !super::too_long(&format!("{}${{x}}", "x".repeat(256)), 256));
        assert!(super::web_address_ok("https://x.example") && super::web_address_ok("${avatar}") && super::web_address_ok("attachment://a.png") && super::web_address_ok(""));
        assert!(!super::web_address_ok("x.example/a.png"));
    }

    /// Builders for different fields are open side by side, each with its own
    /// number; asking again for a field that has one shows that one, as it is.
    #[test]
    fn builders_open_side_by_side() {
        use super::layout::LayoutEdit;
        use super::{BuilderDraft, Kind, OpenBuilders};
        use crate::editor::Action;
        let value = serde_json::json!({ "components": [] });
        let (mut open, mut actions) = (OpenBuilders::default(), Vec::new());
        open.open(&mut actions, Kind::Layout, "w", "a", "layout", || BuilderDraft::Layout(LayoutEdit::new("w", "a", "layout", &value)));
        open.open(&mut actions, Kind::Layout, "w", "b", "layout", || BuilderDraft::Layout(LayoutEdit::new("w", "b", "layout", &value)));
        let list = open.open_list();
        assert_eq!(list.len(), 2);
        let (id_a, id_b) = (list[0].1, list[1].1);
        assert_ne!(id_a, id_b);
        assert_eq!(open.field_of(Kind::Layout, id_a), Some(("w", "a", "layout")));
        assert_eq!(open.field_of(Kind::Layout, id_b), Some(("w", "b", "layout")));
        assert!(actions.is_empty());

        open.get_layout_mut(id_a).unwrap().draft["components"] = serde_json::json!([{ "type": 10, "content": "Hi" }]);
        open.open(&mut actions, Kind::Layout, "w", "a", "layout", || BuilderDraft::Layout(LayoutEdit::new("w", "a", "layout", &value)));
        assert_eq!(open.count(Kind::Layout), 2, "not a second one for the same field");
        assert_eq!(open.get_layout(id_a).unwrap().draft["components"][0]["content"], "Hi", "kept as it was");
        assert!(matches!(actions.as_slice(), [Action::ShowBuilder(Kind::Layout, id)] if *id == id_a));
    }

    #[test]
    fn live_keys_and_builder_three_way_merge() {
        use super::{Kind, LiveBuilderTarget, live_key, merge_builder_value, parse_live_key};
        use serde_json::json;

        let k = live_key(Kind::Embed, "main", "4", "embed");
        assert_eq!(k, "embed:main:4:embed");
        assert_eq!(
            parse_live_key(&k),
            Some(LiveBuilderTarget::Block { kind: Kind::Embed, ws: "main".into(), node: "4".into(), field: "embed".into() })
        );
        assert_eq!(parse_live_key(super::SLASH_LIVE_KEY), Some(LiveBuilderTarget::Slash));
        assert_eq!(parse_live_key("bad"), None);

        // No local edits -> adopts remote cleanly.
        let base = json!({ "title": "Hello", "description": "Old", "color": "#5865F2" });
        let remote = json!({ "title": "Hello", "description": "Updated by peer", "color": "#5865F2" });
        assert_eq!(merge_builder_value(&base, &base, &remote), remote);

        // Concurrent edits to different fields -> both survive!
        let local = json!({ "title": "My title", "description": "Old", "color": "#5865F2" });
        let merged = merge_builder_value(&base, &local, &remote);
        assert_eq!(merged["title"], "My title");
        assert_eq!(merged["description"], "Updated by peer");
        assert_eq!(merged["color"], "#5865F2");

        // Exact conflict on same field -> preserves what the local user is typing.
        let conflict_remote = json!({ "title": "Peer title", "description": "Updated by peer", "color": "#5865F2" });
        let merged_conflict = merge_builder_value(&base, &local, &conflict_remote);
        assert_eq!(merged_conflict["title"], "My title");
        assert_eq!(merged_conflict["description"], "Updated by peer");
    }
}
