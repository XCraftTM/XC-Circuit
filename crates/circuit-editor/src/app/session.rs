//! Remembering which workspaces, builders, config tabs and floating windows
//! were open for each project across restarts and project switches.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

use super::*;
use crate::builders::Kind;

/// Storage key for per-project open tabs and builder mappings.
pub(super) const KEY_SESSIONS: &str = "project_sessions";

/// Keep sessions for at most this many recently opened projects so storage stays small.
const MAX_SESSIONS: usize = 24;

/// One open block builder (Embed, Layout, Modal or Canvas) remembered alongside
/// the dock layout so its tab can reopen in the exact same position and window.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct SavedBuilder {
    /// The tab id stored in `Tab::Builder(kind, id)` in the saved dock.
    pub id: u64,
    pub kind: Kind,
    pub ws: String,
    pub node: String,
    pub key: String,
}

/// What was open in a project when it was last closed, switched away from, or saved.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(super) struct ProjectSession {
    #[serde(default)]
    pub builders: Vec<SavedBuilder>,
    #[serde(default)]
    pub bot_settings_page: Option<String>,
    #[serde(default)]
    pub dock: Option<Dock<Tab>>,
}

pub(super) type Sessions = IndexMap<String, ProjectSession>;

/// Stable key for looking up a project's saved session.
pub(super) fn project_key(root: &Path) -> String {
    root.display().to_string()
}

/// Whether `tab` belongs to a specific project's center working set (workspaces,
/// builders and per-project config pages).
fn is_project_tab(tab: &Tab) -> bool {
    matches!(
        tab,
        Tab::Canvas(_)
            | Tab::Builder(..)
            | Tab::SlashCommands
            | Tab::BotSettings
            | Tab::Export
            | Tab::Hosting
            | Tab::GitSettings
            | Tab::WorkspaceExport
            | Tab::Backups
    )
}

/// Tabs that should never persist across restarts or project switches.
fn is_ephemeral_tab(tab: &Tab) -> bool {
    matches!(
        tab,
        Tab::WorkspaceImport
            | Tab::NewProject
            | Tab::EmbedBuilder
            | Tab::LayoutBuilder
            | Tab::ModalBuilder
            | Tab::CanvasBuilder
            | Tab::ServerConsole
            | Tab::Plugins
    )
}

/// A cleaned dock clone suitable for persisting: removes ephemeral wizards and
/// legacy tabs and prunes any areas left empty.
fn cleaned_dock(dock: &Dock<Tab>) -> Dock<Tab> {
    let mut copy = dock.clone();
    copy.remove_where(is_ephemeral_tab);
    repair_layout(&mut copy);
    copy
}

impl CircuitApp {
    /// Snapshots the currently open project's tabs, builders and floating windows.
    /// Returns `None` while no real project is open (start window, tour, or live guest copy).
    pub(super) fn capture_project_session(&self, dock: &Dock<Tab>) -> Option<(String, ProjectSession)> {
        if self.tour.is_some() {
            return None;
        }
        let root = self.ed.project.as_ref().map(|p| p.root.as_path())?;
        if crate::bot::live::is_session_copy(root) {
            return None;
        }
        let dock = cleaned_dock(dock);
        let mut builders = Vec::new();
        for tab in dock.tabs() {
            if let Tab::Builder(kind, id) = tab
                && let Some((ws, node, key)) = self.ed.builder_field(*kind, *id)
            {
                builders.push(SavedBuilder { id: *id, kind: *kind, ws: ws.to_string(), node: node.to_string(), key: key.to_string() });
            }
        }
        let bot_settings_page = self.bot.settings.as_ref().filter(|_| dock.contains(&Tab::BotSettings)).map(|s| s.current_page().to_string());
        Some((project_key(root), ProjectSession { builders, bot_settings_page, dock: Some(dock) }))
    }

    /// Saves the open project's current tabs and builders into `self.sessions` (LRU capped).
    pub(super) fn remember_project_session(&mut self) {
        let dock = self.dock_before_tour.as_ref().filter(|_| self.tour.is_some()).or(self.dock_before_start.as_ref()).unwrap_or(&self.dock);
        let Some((key, session)) = self.capture_project_session(dock) else { return };
        self.sessions.shift_remove(&key);
        self.sessions.insert(key, session);
        while self.sessions.len() > MAX_SESSIONS {
            self.sessions.shift_remove_index(0);
        }
    }

    /// Rehydrates builders and config drafts for every tab currently present in
    /// `self.dock`, pruning any stale/deleted workspaces, blocks or ephemeral tabs.
    /// Preserves the active/focused tab instead of letting startup's default
    /// `OpenWorkspace(first)` action steal focus.
    pub(super) fn restore_open_tabs(&mut self, saved: Option<&ProjectSession>) {
        self.dock.restore_window_ids();
        self.dock.remove_where(is_ephemeral_tab);

        let ws_keys: Vec<String> = self.ed.project.as_ref().map(|p| p.workspaces.keys().cloned().collect()).unwrap_or_default();
        let plugin_ids: Vec<String> = self.ed.reg.plugins.iter().chain(&self.ed.reg.disabled).map(|p| p.manifest.id.clone()).collect();
        self.dock.remove_where(|t| match t {
            Tab::Canvas(k) => !ws_keys.contains(k),
            Tab::PluginPage(id) => !plugin_ids.contains(id),
            Tab::SlashCommands => !self.ed.has_slash_commands(),
            _ => false,
        });

        // Re-open saved block builders in their exact dock/window slots without id collisions.
        if let Some(session) = saved {
            let max_id = session.builders.iter().map(|b| b.id).chain(self.dock.tabs().filter_map(|t| match t { Tab::Builder(_, id) => Some(*id), _ => None })).max().unwrap_or(0);
            if max_id > 0 {
                crate::builders::advance_id_past(max_id);
            }
            for b in &session.builders {
                let old_tab = Tab::Builder(b.kind, b.id);
                if !self.dock.contains(&old_tab) {
                    continue;
                }
                if let Some(new_id) = crate::builders::open_for(&mut self.ed, b.kind, &b.ws, &b.node, &b.key) {
                    self.dock.replace(&old_tab, Tab::Builder(b.kind, new_id));
                } else {
                    self.dock.remove(&old_tab);
                }
            }
        }
        // Any remaining Tab::Builder without an open draft (e.g. from before sessions existed) is removed.
        let live_builders = self.ed.open_builders();
        self.dock.remove_where(|t| matches!(t, Tab::Builder(kind, id) if !live_builders.contains(&(*kind, *id))));

        // Rehydrate config and tool tabs present in the dock.
        if self.ed.project.is_some() {
            if self.dock.contains(&Tab::SlashCommands) && self.ed.slash_edit.is_none() {
                crate::builders::slash::open(&mut self.ed);
            }
            if self.dock.contains(&Tab::BotSettings) && self.bot.settings.is_none() {
                self.bot.open_settings(&mut self.ed);
                if let Some(page) = saved.and_then(|s| s.bot_settings_page.as_deref())
                    && let Some(draft) = &mut self.bot.settings
                {
                    draft.select_page(page);
                }
            }
            if self.dock.contains(&Tab::Hosting) && self.bot.hosting.draft.is_none() {
                self.bot.hosting.open(&self.ed);
            }
            if self.dock.contains(&Tab::GitSettings) && !self.bot.git.open {
                self.bot.git.open(&self.ed);
            }
            if self.dock.contains(&Tab::Export) && self.bot.export.is_none() {
                self.bot.open_export(&self.ed);
            }
            if self.dock.contains(&Tab::WorkspaceExport) && self.ed.ws_export.is_none() {
                crate::editor::exchange::open_export(&mut self.ed, crate::editor::exchange::Preselect::All);
            }
        }
        if self.dock.contains(&Tab::Host) {
            self.bot.host.open();
        }
        if self.dock.contains(&Tab::Live) {
            self.bot.live.open();
        }

        repair_layout(&mut self.dock);

        // If the restored layout already holds at least one open workspace or
        // project tab (builder/config), don't let open_project's automatic
        // `OpenWorkspace(first)` steal focus from the user's last active tab.
        let has_center = self.dock.tabs().any(|t| is_project_tab(t) || matches!(t, Tab::Settings | Tab::PluginPage(_)));
        if has_center {
            self.ed.actions.retain(|a| !matches!(a, Action::OpenWorkspace(_) | Action::ShowBuilder(..)));
            self.ed.active_workspace = self
                .dock
                .focused()
                .and_then(|t| match t {
                    Tab::Canvas(k) => Some(k.clone()),
                    _ => None,
                })
                .or_else(|| {
                    self.dock
                        .main
                        .iter()
                        .flat_map(|m| m.leaves())
                        .filter_map(|l| l.active_tab())
                        .find_map(|t| match t {
                            Tab::Canvas(k) => Some(k.clone()),
                            _ => None,
                        })
                })
                .or_else(|| {
                    self.dock.find(|t| matches!(t, Tab::Canvas(_))).and_then(|t| match t {
                        Tab::Canvas(k) => Some(k.clone()),
                        _ => None,
                    })
                });
        }
    }

    /// Restores a project's saved working tabs (workspaces, builders, config
    /// tabs and floating project windows) when switching to it at runtime, while
    /// keeping the user's current global panels (Console, Problems, Inspector).
    pub(super) fn restore_switched_project_session(&mut self, saved: &ProjectSession) {
        let Some(saved_dock) = &saved.dock else { return };
        let mut saved_dock = saved_dock.clone();
        saved_dock.restore_window_ids();

        // Collect docked project tabs from the saved main area in leaf order,
        // remembering which project tab was active in front.
        let mut docked_tabs = Vec::new();
        let mut active_tab: Option<Tab> = None;
        for leaf in saved_dock.main.iter().flat_map(|m| m.leaves()) {
            let leaf_active = leaf.active_tab().cloned();
            for tab in &leaf.tabs {
                if is_project_tab(tab) && !docked_tabs.contains(tab) {
                    docked_tabs.push(tab.clone());
                }
            }
            if active_tab.is_none()
                && let Some(t) = leaf_active.filter(is_project_tab)
            {
                active_tab = Some(t);
            }
        }
        let preferred_focus = saved_dock.focused().filter(|t| is_project_tab(t)).cloned().or(active_tab);

        // Collect floating windows that hold project tabs.
        let mut float_windows = Vec::new();
        for mut w in saved_dock.windows {
            let Some(node) = crate::ui::dock::prune({
                let mut n = w.node.clone();
                for leaf in n.leaves_mut() {
                    leaf.tabs.retain(is_project_tab);
                    if leaf.active >= leaf.tabs.len() {
                        leaf.active = leaf.tabs.len().saturating_sub(1);
                    }
                }
                n
            }) else {
                continue;
            };
            w.node = node;
            w.id = 0;
            float_windows.push(w);
        }

        if docked_tabs.is_empty() && float_windows.is_empty() {
            return;
        }

        for tab in docked_tabs {
            open_center(&mut self.dock, tab);
        }
        for w in float_windows {
            self.dock.windows.push(w);
        }
        self.dock.restore_window_ids();
        if let Some(focus) = preferred_focus.filter(|t| self.dock.contains(t)) {
            self.dock.focus(&focus);
        }
        self.restore_open_tabs(Some(saved));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use circuit_core::Project;

    fn test_project(name: &str) -> (PathBuf, Editor) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let dir = std::env::temp_dir().join(format!("xc-session-{name}-{}-{}", std::process::id(), crate::builders::next_id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut project = Project::create(&dir, name, "discord-bot").unwrap();
        let mut ws = circuit_core::Workspace::new("Tickets");
        let mut node: circuit_core::Node = serde_json::from_value(serde_json::json!({ "block": "discord.send_message@1", "at": [0.0, 0.0] })).unwrap();
        node.values.insert("layout".into(), serde_json::json!({ "components": [{ "type": 10, "content": "Hello" }] }));
        node.values.insert("embed".into(), serde_json::json!({ "title": "Card" }));
        ws.nodes.insert("2".into(), node);
        project.workspaces.insert("tickets".into(), ws);
        project.save().unwrap();

        let mut ed = Editor::new(vec![root.join("plugins")], None).unwrap();
        ed.open_project(&dir);
        (dir, ed)
    }

    fn bare_app(ed: Editor, dock: Dock<Tab>) -> CircuitApp {
        let ctx = egui::Context::default();
        CircuitApp {
            egui: ctx.clone(),
            autosave: memory::Autosave::default(),
            open_project_pick: None,
            plugin_zip_pick: None,
            plugin_replace_ask: None,
            upgrade_layout_ask: false,
            upgrade_banner_dismissed: None,
            sessions: Sessions::new(),
            ed,
            dock,
            title: String::new(),
            show_about: false,
            new_project: None,
            confirm_close: false,
            allow_close: false,
            problem_count: 0,
            problems_found: None,
            dock_size: None,
            closed_places: None,
            activity_slots: Vec::new(),
            start: Default::default(),
            updater: Default::default(),
            block_updates: Default::default(),
            updates_open: false,
            restart_for_update: false,
            crash_offer: None,
            bot: BotUi::new(),
            stored: Default::default(),
            watcher: crate::plugins::watch::PluginWatcher::new(|| {}),
            palette: None,
            plugin_host: crate::plugins::host::PluginHost::new(Default::default()),
            bundled_plugins: None,
            agent_bridge: None,
            agent_bridge_failed: None,
            agent_shots: Vec::new(),
            setup: None,
            tour: None,
            dock_before_tour: None,
            dock_before_start: None,
            start_page: Default::default(),
            hidden_bottom: None,
            hidden_right: None,
            notices: Default::default(),
            bottom_before: None,
            side_before: None,
            side_folded: None,
            close_tab: false,
            closed_tabs: Vec::new(),
            shot_marks: Vec::new(),
            window_shaped: None,
            settings: Default::default(),
            restore: Default::default(),
            last_recovery: std::time::Instant::now(),
            last_check: std::time::Instant::now(),
            reveal: crate::app::reveal::Reveal::test_shown(),
            frame_stats: None,
            fps: None,
            bot_views_at: None,
        }
    }

    #[test]
    fn restores_builders_config_tabs_floating_windows_and_focus() {
        let (dir, ed) = test_project("restore");
        let mut dock = default_layout();
        open_canvas(&mut dock, "main".into());
        open_canvas(&mut dock, "tickets".into());
        let mut app = bare_app(ed, dock);

        // Open Layout Builder in center tab, Embed Builder in a floating window,
        // Slash Commands and Bot Settings (on a specific page).
        let layout_id = crate::builders::open_for(&mut app.ed, Kind::Layout, "tickets", "2", "layout").unwrap();
        let embed_id = crate::builders::open_for(&mut app.ed, Kind::Embed, "tickets", "2", "embed").unwrap();
        open_center(&mut app.dock, Tab::Builder(Kind::Layout, layout_id));
        app.dock.add_window(vec![Tab::Builder(Kind::Embed, embed_id)], egui::Rect::from_min_size(egui::pos2(120.0, 90.0), egui::vec2(800.0, 600.0)));
        crate::builders::slash::open(&mut app.ed);
        open_center(&mut app.dock, Tab::SlashCommands);
        app.bot.open_settings(&mut app.ed);
        app.bot.settings.as_mut().unwrap().select_page("xc:databases");
        open_center(&mut app.dock, Tab::BotSettings);
        app.dock.focus(&Tab::Builder(Kind::Layout, layout_id));

        // Snapshot & serialize (simulating app shutdown + restart).
        let (_, session) = app.capture_project_session(&app.dock).unwrap();
        let saved_dock: Dock<Tab> = serde_json::from_str(&serde_json::to_string(&app.dock).unwrap()).unwrap();
        let saved_session: ProjectSession = serde_json::from_str(&serde_json::to_string(&session).unwrap()).unwrap();

        // Fresh Editor + App opening the same project.
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut ed2 = Editor::new(vec![root.join("plugins")], None).unwrap();
        ed2.open_project(&dir);
        let mut app2 = bare_app(ed2, saved_dock);
        app2.restore_open_tabs(Some(&saved_session));

        // Builders restored with fresh ids in their original slots (center & floating window).
        let open = app2.ed.open_builders();
        assert_eq!(open.len(), 2, "both builders restored");
        let new_layout = app2.ed.builders.id_of(Kind::Layout, "tickets", "2", "layout").unwrap();
        let new_embed = app2.ed.builders.id_of(Kind::Embed, "tickets", "2", "embed").unwrap();
        assert!(app2.dock.contains(&Tab::Builder(Kind::Layout, new_layout)));
        assert!(app2.dock.windows.iter().any(|w| w.node.contains(&Tab::Builder(Kind::Embed, new_embed))), "floating builder window preserved");
        assert_eq!(app2.dock.focused(), Some(&Tab::Builder(Kind::Layout, new_layout)), "active builder tab stays focused");
        assert!(app2.ed.slash_edit.is_some(), "Slash Commands rehydrated");
        assert_eq!(app2.bot.settings.as_ref().map(|s| s.current_page()), Some("xc:databases"), "Bot Settings page preserved");
        assert!(!app2.ed.actions.iter().any(|a| matches!(a, Action::OpenWorkspace(_))), "startup OpenWorkspace must not steal focus");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn switching_projects_and_back_restores_previous_builders_and_tabs() {
        let (dir_a, ed_a) = test_project("proj_a");
        let (dir_b, _) = test_project("proj_b");
        let mut dock = default_layout();
        open_canvas(&mut dock, "tickets".into());
        let mut app = bare_app(ed_a, dock);

        let layout_id = crate::builders::open_for(&mut app.ed, Kind::Layout, "tickets", "2", "layout").unwrap();
        open_center(&mut app.dock, Tab::Builder(Kind::Layout, layout_id));
        app.dock.focus(&Tab::Builder(Kind::Layout, layout_id));

        // Switch A -> B -> A.
        app.load_project(&dir_b);
        assert!(app.ed.open_builders().is_empty(), "project B starts without A's builders");
        app.load_project(&dir_a);

        let restored = app.ed.builders.id_of(Kind::Layout, "tickets", "2", "layout");
        assert!(restored.is_some(), "returning to project A restores its Layout Builder");
        assert_eq!(app.dock.focused(), Some(&Tab::Builder(Kind::Layout, restored.unwrap())), "Layout Builder comes back focused");

        let _ = std::fs::remove_dir_all(&dir_a);
        let _ = std::fs::remove_dir_all(&dir_b);
    }

    #[test]
    fn deleted_blocks_and_workspaces_are_pruned_cleanly_on_restore() {
        let (dir, ed) = test_project("pruned");
        let mut dock = default_layout();
        open_canvas(&mut dock, "tickets".into());
        let mut app = bare_app(ed, dock);

        let layout_id = crate::builders::open_for(&mut app.ed, Kind::Layout, "tickets", "2", "layout").unwrap();
        open_center(&mut app.dock, Tab::Builder(Kind::Layout, layout_id));
        let (_, session) = app.capture_project_session(&app.dock).unwrap();
        let saved_dock = app.dock.clone();

        // Remove workspace "tickets" (and its block #2) from disk before restarting.
        let tickets_file = app.ed.project.as_ref().unwrap().workspace_path("tickets");
        std::fs::remove_file(tickets_file).unwrap();

        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut ed2 = Editor::new(vec![root.join("plugins")], None).unwrap();
        ed2.open_project(&dir);
        let mut app2 = bare_app(ed2, saved_dock);
        app2.restore_open_tabs(Some(&session));

        assert!(app2.ed.open_builders().is_empty(), "deleted block's builder is pruned");
        assert!(!app2.dock.contains(&Tab::Canvas("tickets".into())), "deleted workspace tab is pruned");
        assert!(app2.ed.actions.iter().any(|a| matches!(a, Action::OpenWorkspace(_))), "falls back to opening the remaining workspace");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn layout_2_upgrades_to_layout_3_with_backup_env_and_runnable_index() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let base = std::env::temp_dir().join(format!("xc-upgrade-ui-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let dir = base.join("legacy-bot");
        std::fs::create_dir_all(dir.join("workspaces")).unwrap();
        std::fs::create_dir_all(dir.join(".circuit/data/files")).unwrap();
        std::fs::write(
            dir.join(circuit_core::project::PROJECT_FILE),
            serde_json::json!({ "layout": 2, "id": "legacyupgrade01", "name": "Legacy Bot", "mode": "none" }).to_string(),
        )
        .unwrap();
        std::fs::write(
            dir.join("workspaces/main.json"),
            serde_json::json!({
                "name": "Main",
                "nodes": {
                    "1": { "block": "core.on_start@1", "at": [0, 0] },
                    "2": { "block": "core.log@1", "at": [200, 0], "values": { "message": "upgraded" } }
                },
                "links": ["1.next > 2.in"]
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(dir.join(".circuit/data/store.json"), r#"{"global":{"runs":3}}"#).unwrap();
        std::fs::write(dir.join(".circuit/data/files/notes.txt"), "hello root").unwrap();
        std::fs::write(dir.join(".circuit/data/files/conflict.txt"), "from-legacy").unwrap();
        std::fs::write(dir.join("conflict.txt"), "existing-root").unwrap();

        let mut ed = Editor::new(vec![root.join("plugins")], None).unwrap();
        ed.backups = circuit_core::backup::Backups::new(base.join("backups"));
        ed.open_project(&dir);
        assert!(ed.project.as_ref().unwrap().is_legacy_layout(), "starts in layout 2");

        let mut app = bare_app(ed, default_layout());
        app.perform_layout_upgrade();

        assert!(!app.ed.project.as_ref().unwrap().is_legacy_layout(), "upgraded to layout 3");
        assert!(dir.join(".circuit/project.json").is_file());
        assert!(dir.join(".circuit/workspaces/main.json").is_file());
        assert!(!dir.join(circuit_core::project::PROJECT_FILE).exists(), "legacy project file removed");
        assert_eq!(std::fs::read_to_string(dir.join("store.json")).unwrap(), r#"{"global":{"runs":3}}"#);
        assert_eq!(std::fs::read_to_string(dir.join("notes.txt")).unwrap(), "hello root");
        assert_eq!(std::fs::read_to_string(dir.join("conflict.txt")).unwrap(), "existing-root", "existing root file never overwritten");
        assert!(dir.join(".circuit/data/files/conflict.txt").is_file(), "conflicting file stays untouched");
        assert!(dir.join(".env").is_file(), ".env created");
        assert!(dir.join(".gitignore").is_file(), ".gitignore updated");
        assert!(dir.join("index.js").is_file() && dir.join("package.json").is_file(), "runnable index.js and package.json written");
        assert!(app.ed.backups.list(&dir).iter().any(|s| s.info.reason == "Before layout upgrade"), "backup created before upgrade");
        assert!(app.ed.notes.iter().any(|(lvl, msg)| *lvl == Level::Success && msg.contains("store.json")), "success notice: {:?}", app.ed.notes);
        assert!(app.ed.notes.iter().any(|(lvl, msg)| *lvl == Level::Warn && msg.contains("conflict.txt")), "skipped-file warning notice: {:?}", app.ed.notes);

        let _ = std::fs::remove_dir_all(&base);
    }
}
