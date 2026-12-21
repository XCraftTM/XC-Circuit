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

use indexmap::IndexMap;

pub use circuit_schemas::{BuilderKind as Kind, fixed_len, too_long, web_address_ok};

/// What a builder is called, in the interface's language.
pub fn name(kind: Kind) -> &'static str {
    match kind {
        Kind::Embed => t!("Embed Builder"),
        Kind::Layout => t!("Layout Builder"),
        Kind::Modal => t!("Modal Builder"),
        Kind::Canvas => t!("Canvas Builder"),
    }
}

/// A number for a builder just opened: several can be open, each in a tab of its own.
pub fn next_id() -> u64 {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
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
        self.entries.values().any(|d| d.kind() == kind && d.field() == (ws, node, key))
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
}
