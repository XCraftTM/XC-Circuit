//! The tabs and panels: what each tab shows, and where new ones open.

use super::*;
use crate::builders::Kind;

pub(super) struct Viewer<'a> {
    pub(super) ed: &'a mut Editor,
    pub(super) bot: &'a mut BotUi,
    pub(super) running: bool,
    pub(super) problem_count: usize,
    pub(super) problems: panels::Problems,
    pub(super) plugin_host: &'a mut crate::plugins::host::PluginHost,
    pub(super) settings: &'a mut crate::pages::settings::SettingsView,
    pub(super) restore: &'a mut crate::pages::restore::RestoreView,
    pub(super) asks: Vec<crate::pages::settings::Ask>,
    /// The Stored Data tab's state.
    pub(super) stored: &'a mut crate::pages::stored::StoredView,
    /// File › New Project… state while open as a center tab.
    pub(super) new_project: &'a mut Option<crate::pages::new_project::NewProject>,
    pub(super) new_project_outcome: Option<crate::pages::new_project::Outcome>,
    /// What the Plugins tab's buttons asked for (handled by the app).
    pub(super) side_ask: Option<crate::plugins::manager::SideAsk>,
    /// A tab dropped on the activity bar or the side bar (and where), or
    /// moved there by its menu: it becomes an icon there.
    pub(super) to_side: Option<(Tab, Option<egui::Pos2>)>,
    /// Workspaces, Stored Data or Plugins whose tab was closed: back to the activity bar.
    pub(super) closed_side: Vec<SideView>,
    /// How many workspace tabs are open: closing the last leaves a placeholder.
    pub(super) canvases: usize,
    /// What the placeholder for a workspace asked for.
    pub(super) no_workspace: Option<NoWorkspace>,
    /// Where every tab is, and the tabs closed this frame (see `closed`).
    pub(super) places: super::closed::Places,
    pub(super) closed: Vec<super::closed::Closed>,
    pub(super) bottom_ask: Option<BottomAsk>,
    pub(super) bottom_filled: bool,
    /// What a plugin's page asked for.
    pub(super) page_ask: Option<crate::plugins::manager::SideAsk>,
}

/// What the buttons at the end of the bottom panels' tab bar ask for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum BottomAsk {
    Fill,
    Hide,
}

/// The placeholder's buttons, in the canvas area while no workspace is open.
pub(super) enum NoWorkspace {
    Open(String),
    New,
}

impl Tab {
    /// The icon shown before the tab's title.
    pub(super) fn icon(&self) -> &'static str {
        match self {
            Tab::Canvas(_) => "workspace",
            Tab::Inspector => "pointer",
            Tab::Console => "terminal",
            Tab::Problems => "alert",
            Tab::Settings => "settings",
            Tab::Backups => "clock",
            Tab::Plugin(..) | Tab::Plugins | Tab::PluginPage(_) => "plug",
            Tab::EmbedBuilder | Tab::Builder(Kind::Embed, _) => "embed",
            Tab::LayoutBuilder | Tab::Builder(Kind::Layout, _) => "layers",
            Tab::ModalBuilder | Tab::Builder(Kind::Modal, _) => "text",
            Tab::CanvasBuilder | Tab::Builder(Kind::Canvas, _) => "palette",
            Tab::SlashCommands => "slash",
            Tab::BotSettings => "bolt",
            Tab::Export | Tab::WorkspaceExport => "package",
            Tab::Hosting => "server",
            Tab::Git | Tab::GitSettings => "git",
            Tab::Host => "server",
            Tab::Live => "user-plus",
            Tab::NewProject => "folder-plus",
            Tab::ServerConsole => "terminal",
            Tab::WorkspaceImport => "folder-plus",
            Tab::Start => "block",
            Tab::Side(view) => view.icon(),
        }
    }
}

impl DockViewer<Tab> for Viewer<'_> {
    /// The start page goes when a project opens, not by its ×.
    fn closeable(&self, tab: &Tab) -> bool {
        !matches!(tab, Tab::Start)
    }

    /// A builder's window stays wide enough for it (and tall enough for its
    /// buttons and some of what's above them).
    fn min_size(&self, tab: &Tab) -> egui::Vec2 {
        match tab.min_width() {
            0.0 => egui::Vec2::ZERO,
            w => egui::vec2(w, 360.0),
        }
    }

    fn system_titlebar(&self) -> bool {
        self.ed.prefs.system_titlebar
    }

    fn os_window_buttons(&mut self, ui: &mut egui::Ui, bar_h: f32) {
        let theme = self.ed.theme.clone();
        crate::app::titlebar::minimize_maximize(ui, &theme, bar_h);
    }

    fn os_window_edges(&mut self, ctx: &egui::Context) {
        let theme = self.ed.theme.clone();
        crate::app::titlebar::frame_edges(ctx, &theme);
    }

    fn icon(&self, tab: &Tab) -> Option<PathBuf> {
        self.ed.reg.icons.get(tab.icon()).cloned()
    }

    fn title(&mut self, tab: &Tab) -> String {
        match tab {
            Tab::Inspector => t!("Inspector").into(),
            Tab::Console => t!("Console").into(),
            Tab::Problems => tf!("Problems  {count}", count = self.problem_count),
            Tab::Settings => t!("Settings").into(),
            Tab::Backups => t!("Backups").into(),
            Tab::Plugin(plugin, panel) => self.plugin_host.panel_title(plugin, panel).unwrap_or_else(|| panel.clone()),
            Tab::Canvas(key) => self.ed.workspace(key).map(|w| w.name.clone()).unwrap_or_else(|| key.clone()),
            Tab::EmbedBuilder => t!("Embed Builder").into(),
            Tab::LayoutBuilder => t!("Layout Builder").into(),
            Tab::ModalBuilder => t!("Modal Builder").into(),
            Tab::CanvasBuilder => t!("Canvas Builder").into(),
            // With the block's number: several can be open.
            Tab::Builder(kind, id) => {
                let node = self.ed.builder_field(*kind, *id).map(|(_, node, _)| node.to_string()).unwrap_or_default();
                format!("{} #{node}", crate::builders::name(*kind))
            }
            Tab::SlashCommands => t!("Slash Commands").into(),
            Tab::BotSettings => t!("Bot settings").into(),
            Tab::Export => t!("Export bot").into(),
            Tab::Hosting => t!("Remote").into(),
            Tab::Git | Tab::GitSettings => "Git".into(),
            Tab::Host => "Host".into(),
            Tab::Live => t!("Live session").into(),
            Tab::NewProject => t!("New project").into(),
            Tab::ServerConsole => match &self.bot.hosting.console {
                Some(c) => tf!("Console of {server}", server = c.name),
                None => t!("Remote console").into(),
            },
            Tab::Plugins => t!("Plugins").into(),
            Tab::PluginPage(id) => self.ed.reg.plugins.iter().chain(self.ed.reg.disabled.iter()).find(|p| p.manifest.id == *id).map(|p| p.manifest.name.clone()).unwrap_or_else(|| id.clone()),
            // With a project open it holds the place of its workspaces.
            Tab::Start if self.ed.project.is_some() => t!("No workspace").into(),
            Tab::Start => t!("Start").into(),
            Tab::WorkspaceExport => t!("Export workspaces").into(),
            Tab::WorkspaceImport => t!("Import workspaces").into(),
            Tab::Side(view) => view.name().into(),
        }
    }

    fn bar_buttons_width(&self, tabs: &[Tab]) -> f32 {
        // Not in the tour, which needs its Console where it is.
        if !self.ed.tour_parts && tabs.iter().any(|t| t.side() == Side::Bottom) { 52.0 } else { 0.0 }
    }

    /// The bottom panels: fill the window, and hide.
    fn bar_buttons(&mut self, ui: &mut egui::Ui, _tabs: &[Tab]) {
        let theme = self.ed.theme.clone();
        if crate::ui::side::action(ui, &theme, &self.ed.reg.icons, "x", t!("Hide the bottom panels")).clicked() {
            self.bottom_ask = Some(BottomAsk::Hide);
        }
        let (icon, tip) = if self.bottom_filled { ("fold", t!("Give the workspaces their room back")) } else { ("unfold", t!("Let the bottom panels fill the window")) };
        if crate::ui::side::action(ui, &theme, &self.ed.reg.icons, icon, tip).clicked() {
            self.bottom_ask = Some(BottomAsk::Fill);
        }
    }

    /// One that can be an icon in the activity bar: put it there.
    fn tab_menu(&mut self, ui: &mut egui::Ui, tab: &Tab) {
        if tab.side_key().is_some() && crate::ui::kit::menu_item(ui, t!("Move to the activity bar"), None, true).clicked() {
            self.to_side = Some((tab.clone(), None));
            ui.close();
        }
    }

    /// Let go of over the activity bar or the side bar: it becomes an icon there.
    fn take_drop(&mut self, tab: &Tab, pos: egui::Pos2) -> bool {
        let over = ["activity-bar", "side-bar"].iter().any(|k| self.ed.ui_rects.get(*k).is_some_and(|r| r.contains(pos)));
        if over && tab.side_key().is_some() {
            self.to_side = Some((tab.clone(), Some(pos)));
        }
        over && tab.side_key().is_some()
    }

    fn on_close(&mut self, tab: &Tab) -> Option<Tab> {
        use super::closed::{Closed, Draft, remembered};
        // Closing an editor's tab cancels it; what it was editing is kept
        // with the closed tab, for Ctrl+Shift+T.
        let mut draft = Draft::None;
        match tab {
            Tab::Builder(_, id) => {
                draft = self.ed.builders.take(*id).map_or(Draft::None, Draft::Builder);
            }
            Tab::SlashCommands => draft = self.ed.slash_edit.take().map_or(Draft::None, Draft::Slash),
            Tab::BotSettings => draft = self.bot.settings.take().map_or(Draft::None, Draft::BotSettings),
            Tab::Export => self.bot.export = None,
            Tab::Hosting => self.bot.hosting.draft = None,
            Tab::GitSettings => self.bot.git.open = false,
            Tab::Git => {}
            Tab::Host => self.bot.host.open = false,
            Tab::Live => self.bot.live.open = false,
            Tab::NewProject => *self.new_project = None,
            Tab::Console | Tab::ServerConsole => self.bot.hosting.console = None,
            Tab::WorkspaceExport => self.ed.ws_export = None,
            Tab::WorkspaceImport => self.ed.ws_import = None,
            Tab::Side(view) => self.closed_side.push(*view),
            _ => {}
        }
        if remembered(tab, !matches!(draft, Draft::None)) {
            let place = self.places.get(tab).and_then(|(anchor, index)| anchor.clone().map(|a| (a, *index)));
            self.closed.push(Closed { tab: tab.clone(), draft, place });
        }
        // The last workspace's tab leaves a placeholder in its place, so the
        // area stays (and the Inspector doesn't take the whole window).
        if matches!(tab, Tab::Canvas(_)) && self.canvases <= 1 && self.ed.project.is_some() {
            return Some(Tab::Start);
        }
        None
    }

    fn ui(&mut self, ui: &mut egui::Ui, tab: &Tab) {
        crate::app::watchdog::mark(format!("in the {} tab", self.title(tab)));
        let name = match tab {
            Tab::Canvas(_) => Some("canvas"),
            Tab::Inspector => Some("inspector"),
            Tab::Console => Some("console"),
            _ => None,
        };
        if let Some(name) = name {
            self.ed.ui_rects.insert(name.into(), ui.max_rect());
        }
        match tab {
            Tab::Side(view) => {
                if let Some(ask) = side_view_ui(ui, self.ed, self.stored, self.plugin_host, self.running, &self.problems, *view) {
                    self.side_ask = Some(ask);
                }
            }
            Tab::Inspector => panels::inspector(ui, self.ed),
            Tab::Console => panels::console(ui, self.ed, &mut self.bot.hosting),
            Tab::Problems => panels::problems(ui, self.ed, &self.problems),
            Tab::Settings => crate::pages::settings::ui(ui, self.ed, self.settings, &mut self.asks),
            Tab::Backups => crate::pages::restore::ui(ui, self.ed, self.restore, self.running),
            Tab::Plugin(plugin, panel) => {
                let (plugin, panel) = (plugin.clone(), panel.clone());
                self.plugin_host.panel_ui(ui, self.ed, &plugin, &panel, self.running);
            }
            Tab::Canvas(key) => {
                let key = key.clone();
                canvas::show(ui, self.ed, &key);
            }
            // Without a project the start window shows, not the tabs.
            Tab::Start => self.no_workspace = no_workspace(ui, self.ed),
            // The builders keep a size they work at; a smaller tab or window scrolls.
            // Earlier versions' builders: gone at the next sync.
            Tab::EmbedBuilder | Tab::LayoutBuilder | Tab::ModalBuilder | Tab::CanvasBuilder => {}
            // Each in its own part of egui's memory: several can be open.
            Tab::Builder(kind, id) => {
                let (kind, id) = (*kind, *id);
                ui.push_id(("builder", id), |ui| {
                    at_least(ui, tab.min_width(), |ui| match kind {
                        Kind::Embed => crate::builders::embed::tab(ui, self.ed, id),
                        Kind::Layout => crate::builders::layout::tab(ui, self.ed, id),
                        Kind::Modal => crate::builders::modal::tab(ui, self.ed, id),
                        Kind::Canvas => crate::builders::canvas::tab(ui, self.ed, id),
                    })
                });
            }
            Tab::SlashCommands => at_least(ui, tab.min_width(), |ui| crate::builders::slash::tab(ui, self.ed)),
            Tab::BotSettings => self.bot.settings_tab(ui, self.ed),
            Tab::Export => self.bot.export_tab(ui, self.ed),
            Tab::Hosting => self.bot.hosting.tab(ui, self.ed),
            Tab::GitSettings => self.bot.git.tab(ui, self.ed),
            Tab::Git => self.bot.git.side(ui, self.ed),
            Tab::Host => self.bot.host.tab(ui, self.ed),
            Tab::Live => self.bot.live.tab(ui, self.ed),
            Tab::NewProject => {
                if let Some(state) = self.new_project.as_mut() {
                    let theme = self.ed.theme.clone();
                    let templates = state.starters.take().unwrap_or_else(|| crate::pages::new_project::templates(self.ed.examples_dir.as_deref(), &self.ed.reg));
                    let outcome = at_least(ui, tab.min_width(), |ui| crate::pages::new_project::content(ui, &theme, state, &self.ed.reg, &templates));
                    state.starters = Some(templates);
                    if let Some(dir) = state.browsed.take() {
                        self.ed.prefs.new_project_location = Some(dir);
                    }
                    if outcome.is_some() {
                        self.new_project_outcome = outcome;
                    }
                }
            }
            // Legacy separate tab from earlier layouts: removed on sync.
            Tab::ServerConsole => {}
            Tab::WorkspaceExport => crate::editor::exchange::export_tab(ui, self.ed),
            Tab::WorkspaceImport => crate::editor::exchange::import_tab(ui, self.ed),
            Tab::PluginPage(id) => {
                let theme = self.ed.theme.clone();
                if let Some(ask) = crate::plugins::manager::page(ui, &theme, self.ed, self.plugin_host, id) {
                    self.page_ask = Some(ask);
                }
            }
            // Only in layouts saved when plugins had a tab of their own: closed on load.
            Tab::Plugins => {}
        }
    }
}

impl Tab {
    /// The narrowest a builder works at (with its preview on top of the
    /// form): a narrower area scrolls sideways instead of squeezing it, and
    /// a window can't get narrower.
    pub(super) fn min_width(&self) -> f32 {
        match self {
            Tab::Builder(Kind::Embed, _) => 540.0,
            Tab::Builder(Kind::Layout, _) => 640.0,
            Tab::Builder(Kind::Modal | Kind::Canvas, _) => 620.0,
            Tab::SlashCommands => 600.0,
            Tab::NewProject => 640.0,
            _ => 0.0,
        }
    }
}

/// Draws `add` at least `min_width` wide: a narrower tab scrolls sideways
/// instead of squeezing it. The height is the tab's, so what's in it keeps
/// its own scrolling (up and down, with the wheel) and its buttons at the
/// bottom in view.
fn at_least<R>(ui: &mut egui::Ui, min_width: f32, add: impl FnOnce(&mut egui::Ui) -> R) -> R {
    // A few points short (a window's frame, at its smallest) doesn't scroll.
    if ui.available_width() + 16.0 >= min_width {
        return add(ui);
    }
    // A solid bar, so it's plain that there's more (floating ones only show near the pointer).
    let scroll = ui.spacing().scroll;
    ui.spacing_mut().scroll = egui::style::ScrollStyle::solid();
    egui::ScrollArea::horizontal()
        .id_salt("at-least")
        .auto_shrink([false, false])
        .show(ui, |ui| {
            let (rect, _) = ui.allocate_exact_size(egui::vec2(min_width, ui.available_height()), egui::Sense::hover());
            let mut inner = ui.new_child(egui::UiBuilder::new().max_rect(rect).layout(egui::Layout::top_down(egui::Align::Min)));
            inner.set_clip_rect(rect.intersect(ui.clip_rect()));
            inner.spacing_mut().scroll = scroll;
            add(&mut inner)
        })
        .inner
}

/// Workspaces, Stored Data or Plugins, as a tab or in the side bar. Returns
/// what the Plugins view's buttons asked for.
pub(super) fn side_view_ui(
    ui: &mut egui::Ui,
    ed: &mut Editor,
    stored: &mut crate::pages::stored::StoredView,
    plugin_host: &mut crate::plugins::host::PluginHost,
    running: bool,
    problems: &[panels::ProblemItem],
    view: SideView,
) -> Option<crate::plugins::manager::SideAsk> {
    match view {
        SideView::Workspaces => {
            // The Problems panel's entries, counted per workspace.
            let mut counts = std::collections::HashMap::new();
            for (_, _, at) in problems {
                if let Some((ws, _)) = at {
                    *counts.entry(ws.as_str()).or_insert(0) += 1;
                }
            }
            crate::pages::sidebar::panel(ui, ed, &counts);
            None
        }
        SideView::Search => {
            crate::pages::search::panel(ui, ed);
            None
        }
        SideView::StoredData => {
            crate::pages::stored::panel(ui, ed, stored, running);
            None
        }
        SideView::Plugins => {
            let theme = ed.theme.clone();
            crate::plugins::manager::side(ui, &theme, ed, plugin_host)
        }
    }
}

/// Where the main area is: the whole layout, or (with a column of panels
/// split off the left of the center) its right part. New areas for panels split
/// this, not the left column.
pub(super) fn main_part(main: &Node<Tab>) -> Vec<bool> {
    let is_left_col = |n: &Node<Tab>| !has_center(n) && n.leaves().iter().all(|l| l.tabs.iter().all(|t| t.side() == Side::Left));
    match main {
        Node::Split(s) if s.dir == Dir::Horizontal && (is_left_col(&s.first) || (!has_center(&s.first) && has_center(&s.second))) => vec![true],
        _ => Vec::new(),
    }
}

/// One extracted Bottom (`Dir::Vertical`) or Right (`Dir::Horizontal`) dock
/// split slice so collapsing and expanding restores exact nested splits,
/// fractions, pixel extents, active tabs, and outer/inner nesting order.
#[derive(Clone, Debug)]
pub(super) struct SavedSlice {
    pub(super) node: Node<Tab>,
    pub(super) fraction: f32,
    /// Pixel extent of the collapsed slice when hidden, so resizing the window
    /// or toggling the left sidebar while hidden keeps the panel's original width/height.
    pub(super) size_px: Option<f32>,
    /// Whether this slice wrapped the orthogonal region (e.g. Bottom spanning under Right).
    pub(super) outer: bool,
}

/// Snapshot of a collapsed Bottom (`Dir::Vertical`) or Right (`Dir::Horizontal`)
/// dock region (usually one slice, or several when the user split the same edge
/// multiple times against the canvas).
#[derive(Clone, Debug)]
pub(super) struct SavedRegion {
    /// Stored outermost-first (extraction order); restored innermost-first.
    pub(super) slices: Vec<SavedSlice>,
}

impl SavedRegion {
    pub(super) fn single(node: Node<Tab>, fraction: f32, outer: bool) -> Self {
        Self { slices: vec![SavedSlice { node, fraction, size_px: None, outer }] }
    }

    pub(super) fn contains(&self, tab: &Tab) -> bool {
        self.slices.iter().any(|s| s.node.leaves().iter().any(|l| l.tabs.contains(tab)))
    }

    pub(super) fn has_inner(&self) -> bool {
        self.slices.iter().any(|s| !s.outer)
    }

    pub(super) fn prune(self, keep: &impl Fn(&Tab) -> bool) -> Option<Self> {
        let slices: Vec<SavedSlice> = self.slices.into_iter().filter_map(|s| Some(SavedSlice { node: prune_tabs(s.node, keep)?, ..s })).collect();
        (!slices.is_empty()).then_some(Self { slices })
    }
}

fn node_rect(node: &Node<Tab>) -> egui::Rect {
    match node {
        Node::Leaf(l) => l.rect,
        Node::Split(s) => s.rect,
    }
}

/// Propagates `rect` down a dock subtree using each split's fraction so
/// immediate back-to-back collapse/expand operations never read stale rects.
fn sync_rects(node: &mut Node<Tab>, rect: egui::Rect) {
    if !rect.is_finite() || rect.width() <= 1.0 || rect.height() <= 1.0 {
        return;
    }
    match node {
        Node::Leaf(l) => l.rect = rect,
        Node::Split(s) => {
            s.rect = rect;
            let (a, b) = match s.dir {
                Dir::Horizontal => {
                    let x = rect.left() + rect.width() * s.fraction;
                    (egui::Rect::from_min_max(rect.min, egui::pos2(x, rect.bottom())), egui::Rect::from_min_max(egui::pos2(x, rect.top()), rect.max))
                }
                Dir::Vertical => {
                    let y = rect.top() + rect.height() * s.fraction;
                    (egui::Rect::from_min_max(rect.min, egui::pos2(rect.right(), y)), egui::Rect::from_min_max(egui::pos2(rect.left(), y), rect.max))
                }
            };
            sync_rects(&mut s.first, a);
            sync_rects(&mut s.second, b);
        }
    }
}

/// Whether `node` has a panel region split off the right (`Dir::Horizontal`) or
/// bottom (`Dir::Vertical`) of the center area.
pub(super) fn has_region(node: &Node<Tab>, dir: Dir) -> bool {
    let Node::Split(s) = node else { return false };
    if s.dir == dir && has_center(&s.first) && !has_center(&s.second) {
        return true;
    }
    match (has_center(&s.first), has_center(&s.second)) {
        (true, false) => has_region(&s.first, dir),
        (false, true) => has_region(&s.second, dir),
        _ => false,
    }
}

fn other_dir(dir: Dir) -> Dir {
    match dir {
        Dir::Horizontal => Dir::Vertical,
        Dir::Vertical => Dir::Horizontal,
    }
}

/// Extracts and removes all Bottom (`Dir::Vertical`) or Right (`Dir::Horizontal`)
/// panel subtrees from `slot`, replacing each split with its center-holding `first` branch.
pub(super) fn take_region(slot: &mut Option<Node<Tab>>, dir: Dir, other_hidden: Option<&SavedRegion>) -> Option<SavedRegion> {
    fn take_one(node: &mut Node<Tab>, dir: Dir, other_hidden: Option<&SavedRegion>) -> Option<SavedSlice> {
        let matches_here = matches!(node, Node::Split(s) if s.dir == dir && has_center(&s.first) && !has_center(&s.second));
        if matches_here {
            let dummy = Node::leaf(Vec::new());
            let Node::Split(s) = std::mem::replace(node, dummy) else { unreachable!() };
            let outer = has_region(&s.first, other_dir(dir)) || other_hidden.is_some_and(SavedRegion::has_inner);
            let total = if dir == Dir::Horizontal { s.rect.width() } else { s.rect.height() };
            let size_px = (total.is_finite() && total > 10.0).then_some(total * (1.0 - s.fraction));
            *node = *s.first;
            return Some(SavedSlice { node: *s.second, fraction: s.fraction, size_px, outer });
        }
        let Node::Split(s) = node else { return None };
        match (has_center(&s.first), has_center(&s.second)) {
            (true, false) => take_one(&mut s.first, dir, other_hidden),
            (false, true) => take_one(&mut s.second, dir, other_hidden),
            _ => None,
        }
    }
    let main = slot.as_mut()?;
    let root_rect = node_rect(main);
    let mut slices = Vec::new();
    while let Some(slice) = take_one(main, dir, other_hidden) {
        slices.push(slice);
    }
    if slices.is_empty() {
        return None;
    }
    sync_rects(main, root_rect);
    Some(SavedRegion { slices })
}

/// Removes tabs that don't satisfy `keep` from a saved dock subtree, collapsing
/// empty leaves and single-child splits while keeping remaining split ratios intact.
pub(super) fn prune_tabs(node: Node<Tab>, keep: &impl Fn(&Tab) -> bool) -> Option<Node<Tab>> {
    match node {
        Node::Leaf(mut l) => {
            let active_tab = l.active_tab().cloned();
            l.tabs.retain(keep);
            if l.tabs.is_empty() {
                return None;
            }
            l.active = active_tab.and_then(|t| l.tabs.iter().position(|x| x == &t)).unwrap_or_else(|| l.active.min(l.tabs.len() - 1));
            Some(Node::Leaf(l))
        }
        Node::Split(s) => match (prune_tabs(*s.first, keep), prune_tabs(*s.second, keep)) {
            (Some(a), Some(b)) => Some(Node::Split(circuit_dock::Split {
                dir: s.dir,
                fraction: s.fraction,
                first: Box::new(a),
                second: Box::new(b),
                rect: egui::Rect::NOTHING,
            })),
            (Some(one), None) | (None, Some(one)) => Some(one),
            (None, None) => None,
        },
    }
}

/// Re-attaches a saved Bottom (`Dir::Vertical`) or Right (`Dir::Horizontal`)
/// region into `dock.main` with its exact internal splits, active tabs, sizes,
/// and outer/inner nesting relative to the orthogonal region.
pub(super) fn restore_region(dock: &mut Dock<Tab>, dir: Dir, saved: SavedRegion, dock_size: Option<egui::Vec2>) {
    let focus_tab = saved.slices.first().and_then(|s| s.node.leaves().first().and_then(|l| l.active_tab()).cloned());
    for slice in saved.slices.into_iter().rev() {
        let Some(main) = dock.main.as_mut() else {
            dock.main = Some(slice.node);
            continue;
        };
        let root_rect = node_rect(main);
        let path = main_part(main);
        let Some(mut target) = main.at_mut(&path) else { continue };
        if !slice.outer {
            let orth = other_dir(dir);
            while matches!(target, Node::Split(s) if s.dir == orth && has_center(&s.first) && !has_center(&s.second)) {
                if let Node::Split(s) = target {
                    target = &mut s.first;
                }
            }
        }
        let target_rect = node_rect(target);
        let rect_extent = match dir {
            Dir::Horizontal => target_rect.width(),
            Dir::Vertical => target_rect.height(),
        };
        let container_extent = if rect_extent.is_finite() && rect_extent > 40.0 {
            Some(rect_extent)
        } else {
            dock_size.map(|sz| if dir == Dir::Horizontal { sz.x } else { sz.y }).filter(|v| v.is_finite() && *v > 40.0)
        };
        let fraction = match (slice.size_px, container_extent) {
            (Some(px), Some(total)) => (1.0 - px / total).clamp(0.05, 0.95),
            _ => slice.fraction.clamp(0.05, 0.95),
        };
        let dummy = Node::leaf(Vec::new());
        let mut old = std::mem::replace(target, dummy);
        if let Some(total) = container_extent {
            let shrunk = total * (1.0 - fraction);
            let grow = if dir == Dir::Horizontal { egui::vec2(-shrunk, 0.0) } else { egui::vec2(0.0, -shrunk) };
            keep_panel_sizes(&mut old, grow);
        }
        *target = Node::Split(circuit_dock::Split {
            dir,
            fraction,
            first: Box::new(old),
            second: Box::new(slice.node),
            rect: target_rect,
        });
        sync_rects(main, root_rect);
    }
    if let Some(tab) = focus_tab {
        dock.focus(&tab);
    }
}

/// Gives a change in the dock's size (`grow`) to the canvases, so the panels
/// beside and below them (Inspector, Console …) keep their size. Splits are
/// fractions, so on their own every part would grow and shrink with the dock.
pub(super) fn keep_panel_sizes(node: &mut Node<Tab>, grow: egui::Vec2) {
    let Node::Split(s) = node else { return };
    let horizontal = s.dir == Dir::Horizontal;
    let (size, along) = if horizontal { (s.rect.width(), grow.x) } else { (s.rect.height(), grow.y) };
    // The side with the canvases takes it all; otherwise both share it.
    let to_first = match (has_center(&s.first), has_center(&s.second)) {
        (true, false) => along,
        (false, true) => 0.0,
        _ => along * s.fraction,
    };
    if along != 0.0 && size.is_finite() && size > 1.0 {
        s.fraction = ((s.fraction * size + to_first) / (size + along)).clamp(0.05, 0.95);
    }
    let (grow_first, grow_second) = if horizontal {
        (egui::vec2(to_first, grow.y), egui::vec2(along - to_first, grow.y))
    } else {
        (egui::vec2(grow.x, to_first), egui::vec2(grow.x, along - to_first))
    };
    keep_panel_sizes(&mut s.first, grow_first);
    keep_panel_sizes(&mut s.second, grow_second);
}

/// Whether `tab` is a main center document/editor tab (canvas, builder, settings
/// page …) rather than a dockable side/bottom/right panel (including `Git`,
/// `Live` and `Host` when dragged into a side/bottom split).
fn is_center_tab(tab: &Tab) -> bool {
    tab.side() == Side::Center && tab.side_key().is_none()
}

/// Whether a part of the layout holds canvases (or other middle tabs).
pub(super) fn has_center(node: &Node<Tab>) -> bool {
    node.leaves().iter().any(|l| l.tabs.iter().any(is_center_tab))
}

/// The tour's reduced window: canvas, Inspector and Console only.
pub(super) fn tour_layout() -> Dock<Tab> {
    let mut dock = Dock::new(vec![Tab::Console]);
    if let Some(main) = &mut dock.main {
        main.split(Edge::Top, 0.74, vec![Tab::Canvas(crate::pages::tour::WORKSPACE.into())]);
        if let Some(top) = main.at_mut(&[false]) {
            top.split(Edge::Right, 0.72, vec![Tab::Inspector]);
        }
    }
    dock
}

pub(super) fn default_layout() -> Dock<Tab> {
    let mut dock = Dock::new(vec![Tab::Console, Tab::Problems]);
    // The bottom panels, and above them (canvases) | Inspector. A split's
    // fraction is the share of its first (left or top) part.
    if let Some(main) = &mut dock.main {
        main.split(Edge::Top, 0.76, vec![Tab::Inspector]);
    }
    dock
}

/// Opens a side panel next to the open tabs of its kind (the bottom panels
/// together, Inspector with plugin panels, …). Only when none is open does it
/// get a new area on its side.
pub(super) fn place_panel(dock: &mut Dock<Tab>, tab: Tab) {
    let side = tab.side();
    if side == Side::Center {
        return open_center(dock, tab);
    }
    let group = dock.main.as_ref().and_then(|m| m.leaves().into_iter().find_map(|l| l.tabs.iter().find(|t| t.side() == side).cloned()));
    match (group, &mut dock.main) {
        (Some(group), _) => {
            if let Some(leaf) = dock.leaf_with(&group) {
                leaf.push(tab.clone());
            }
        }
        (None, None) => dock.main = Some(Node::leaf(vec![tab.clone()])),
        (None, Some(main)) => {
            let path = main_part(main);
            match side {
                Side::Left => main.split(Edge::Left, 0.22, vec![tab.clone()]),
                Side::Right => {
                    if let Some(part) = main.at_mut(&path) {
                        part.split(Edge::Right, 0.78, vec![tab.clone()]);
                    }
                }
                _ => {
                    if let Some(part) = main.at_mut(&path) {
                        part.split(Edge::Bottom, 0.75, vec![tab.clone()]);
                    }
                }
            }
        }
    }
    dock.focus(&tab);
}

/// Closes every tab that matches.
pub(super) fn close_tabs(dock: &mut Dock<Tab>, matches: impl Fn(&Tab) -> bool) {
    dock.remove_where(matches);
}

/// Takes the areas without tabs out of a saved layout. Returns whether it had to.
pub(super) fn repair_layout(dock: &mut Dock<Tab>) -> bool {
    if dock.main.as_ref().is_none_or(|m| m.whole()) {
        return false;
    }
    dock.main = dock.main.take().and_then(crate::ui::dock::prune);
    true
}

/// Where a workspace's canvas goes while none is open: what to do, the
/// project's workspaces to open, and a button for a new one.
fn no_workspace(ui: &mut egui::Ui, ed: &Editor) -> Option<NoWorkspace> {
    let theme = &ed.theme;
    let project = ed.project.as_ref()?;
    let mut ask = None;
    ui.painter().rect_filled(ui.max_rect(), 0.0, theme.panel);
    egui::ScrollArea::vertical().id_salt("no-workspace").auto_shrink([false, false]).show(ui, |ui| {
        let width = ui.available_width().min(380.0);
        ui.add_space((ui.available_height() * 0.18).clamp(24.0, 140.0));
        ui.horizontal(|ui| {
            ui.add_space(((ui.available_width() - width) / 2.0).max(16.0));
            ui.vertical(|ui| {
                ui.set_width(width);
                if let Some(icon) = ed.reg.icons.get("workspace") {
                    let (rect, _) = ui.allocate_exact_size(egui::vec2(44.0, 44.0), egui::Sense::hover());
                    ui.painter().rect_filled(rect, 10.0, crate::ui::theme::with_alpha(theme.accent, 34));
                    egui::Image::from_uri(crate::editor::file_uri(icon)).tint(theme.accent).paint_at(ui, rect.shrink(11.0));
                    ui.add_space(10.0);
                }
                ui.label(RichText::new(t!("No workspace open")).size(17.0).strong().color(theme.text));
                ui.add_space(2.0);
                let hint = if project.workspaces.is_empty() { t!("Make a workspace to put blocks in.") } else { t!("Open a workspace to edit its blocks here, or make a new one.") };
                ui.label(RichText::new(hint).size(12.5).color(theme.text_muted));
                ui.add_space(14.0);
                for (key, ws) in project.workspaces.iter().take(12) {
                    let text = RichText::new(&ws.name).color(theme.text);
                    if ui.add_sized([width, 32.0], egui::Button::new(text).fill(theme.panel_header)).on_hover_text(t!("Open this workspace")).clicked() {
                        ask = Some(NoWorkspace::Open(key.clone()));
                    }
                }
                if project.workspaces.len() > 12 {
                    ui.label(RichText::new(tf!("And {count} more in Workspaces.", count = project.workspaces.len() - 12)).size(12.0).color(theme.text_muted));
                }
                ui.add_space(10.0);
                if crate::ui::kit::primary_button(ui, theme, t!("+ New workspace")).clicked() {
                    ask = Some(NoWorkspace::New);
                }
            });
        });
    });
    ask
}

/// The tab that Close the tab in front closes: the one the user is in when
/// it is one of the middle's (a workspace, a builder, a page), else the one
/// in front there. Never a panel or a view of the side bar.
pub(super) fn tab_to_close(dock: &Dock<Tab>) -> Option<Tab> {
    let middle = |t: &Tab| t.side() == Side::Center;
    if let Some(tab) = dock.focused().filter(|t| middle(t)) {
        return Some(tab.clone());
    }
    dock.main.iter().flat_map(|m| m.leaves()).filter_map(|l| l.active_tab()).find(|t| middle(t)).cloned()
}

/// The tab Ctrl+`n` goes to: the `n`th (from 1) of the area the user is in,
/// and with 9 its last one, as in a browser. None when the area has fewer.
pub(super) fn nth_tab(dock: &mut Dock<Tab>, n: usize) -> Option<Tab> {
    let focused = dock.focused().cloned()?;
    let tabs = dock.leaf_with(&focused)?.tabs.clone();
    if n == 9 { tabs.last().cloned() } else { tabs.get(n.checked_sub(1)?).cloned() }
}

/// Focuses a workspace's canvas tab, or opens it next to the other canvases.
pub(super) fn open_canvas(dock: &mut Dock<Tab>, key: String) {
    open_center(dock, Tab::Canvas(key));
}

/// Takes the canvases out of a layout but keeps their area: in each area that
/// has some, the first becomes a Start tab, which the next canvas to open
/// joins (and which then goes). Closing them all would close the area too,
/// and the next canvas would squeeze in next to the Inspector.
pub(super) fn clear_canvases(dock: &mut Dock<Tab>) {
    while let Some(canvas) = dock.find(|t| matches!(t, Tab::Canvas(_))).cloned() {
        if dock.leaf_with(&canvas).is_some_and(|l| l.tabs.contains(&Tab::Start)) {
            dock.remove(&canvas);
        } else {
            dock.replace(&canvas, Tab::Start);
        }
    }
}

/// Focuses a tab of the main area (canvases, Settings), or opens it there.
pub(super) fn open_center(dock: &mut Dock<Tab>, tab: Tab) {
    if dock.contains(&tab) {
        dock.focus(&tab);
        return;
    }
    match dock.find(|t| matches!(t, Tab::Canvas(_) | Tab::Start)).cloned() {
        Some(middle) => {
            if let Some(leaf) = dock.leaf_with(&middle) {
                leaf.push(tab.clone());
            }
        }
        // No canvas yet: split the area left of the Inspector.
        None => match dock.part_with(&Tab::Inspector) {
            Some(part) => part.split(Edge::Left, 0.78, vec![tab.clone()]),
            None => dock.push_to_first(tab.clone()),
        },
    }
    dock.focus(&tab);
}
