//! Opening, creating, switching and closing projects, and the start page.

use super::*;

impl CircuitApp {
    pub(super) fn open_project_dialog(&mut self) {
        if self.open_project_pick.is_none() {
            self.open_project_pick = Some(crate::ui::file_dialog::pick_folder(&self.egui, Some(t!("Open a Circuit project folder")), None));
        }
    }

    /// File › New Project: the kind of project, its name and place, and what
    /// it starts from.
    pub(super) fn new_project_dialog(&mut self) {
        let location = self
            .ed
            .prefs
            .new_project_location
            .as_ref()
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .unwrap_or_else(|| {
                // Next to the open project, unless that is one of the app's examples.
                let open = self.ed.project.as_ref().map(|p| p.root.as_path()).filter(|r| self.ed.examples_dir.as_ref().is_none_or(|e| !r.starts_with(e)));
                crate::pages::new_project::default_location(open)
            });
        self.new_project = Some(crate::pages::new_project::NewProject::new(&self.ed.reg, location));
        self.dock.focus(&Tab::NewProject);
    }

    /// Start page and File › Get from Git…
    pub(super) fn get_from_git(&mut self) {
        let location = self.ed.prefs.new_project_location.as_ref().map(PathBuf::from).filter(|p| p.is_dir()).unwrap_or_else(|| crate::pages::new_project::default_location(None));
        self.bot.git.open_get(location);
    }

    /// Opens a project and puts it first among the recent ones.
    pub(super) fn switch_project(&mut self, dir: &Path) {
        self.load_project(dir);
        if let Some(root) = self.ed.project.as_ref().map(|p| p.root.clone()) {
            self.ed.prefs.remember_project(&root);
        }
    }

    /// A recent project: opened, or taken off the list when it is gone.
    pub(super) fn open_recent(&mut self, dir: &Path) {
        if circuit_core::project::is_project(dir) {
            self.switch_project(dir);
        } else {
            self.ed.log(Level::Warn, format!("{} isn't there any more, so it's off the recent list", dir.display()));
            self.ed.prefs.forget_project(&dir.display().to_string());
        }
    }

    /// Opens the project's folder in the system's file manager.
    pub(super) fn open_project_folder(&mut self) {
        let Some(root) = self.ed.project.as_ref().map(|p| p.root.clone()) else { return };
        if let Err(e) = open::that(&root) {
            self.ed.log(Level::Error, tf!("Couldn't open {folder}: {error}", folder = root.display(), error = e));
        }
    }

    /// Clears per-project drafts, panels and tabs when closing or switching projects.
    fn clear_project_ui(&mut self) {
        self.bot.settings = None;
        self.bot.export = None;
        self.bot.hosting.project_changed();
        self.bot.git.project_changed();
        self.ed.live_edits.clear();
        self.restore = Default::default();
        self.stored = Default::default();
        self.closed_tabs.clear();
        self.upgrade_layout_ask = false;
        self.upgrade_banner_dismissed = None;
        close_tabs(&mut self.dock, |t| {
            matches!(
                t,
                Tab::Builder(..)
                    | Tab::SlashCommands
                    | Tab::BotSettings
                    | Tab::Export
                    | Tab::Hosting
                    | Tab::GitSettings
                    | Tab::ServerConsole
                    | Tab::WorkspaceExport
                    | Tab::WorkspaceImport
                    | Tab::Backups
            )
        });
    }

    /// Saves and closes the project; the start page shows.
    pub(super) fn close_project(&mut self) {
        if self.ed.project.is_none() {
            return;
        }
        if self.ed.unsaved_now() {
            self.ed.save();
            self.ed.finish_saving();
            if self.ed.unsaved() {
                return;
            }
        }
        // Remember open workspaces, builders and config tabs before closing.
        self.remember_project_session();
        // A live session is this project's: it ends with it.
        self.bot.live.leave_for(None);
        self.bot.stop(&mut self.ed);
        clear_canvases(&mut self.dock);
        let root = self.ed.project.as_ref().map(|p| p.root.clone());
        self.ed.close_project();
        self.clear_project_ui();
        // A guest's copy of a session's project is only for the session.
        if let Some(root) = root.filter(|r| crate::bot::live::is_session_copy(r)) {
            let _ = std::fs::remove_dir_all(root);
        }
        self.plugin_host.sync(&mut self.ed, self.bundled_plugins.as_deref());
        self.watcher.watch(&self.ed.watch_dirs());
    }

    pub(super) fn start_page_pick(&mut self, pick: crate::pages::start_page::Pick) {
        use crate::pages::start_page::Pick;
        match pick {
            Pick::New => self.new_project_dialog(),
            Pick::Open => self.open_project_dialog(),
            Pick::Get => self.get_from_git(),
            Pick::Recent(dir) => self.open_recent(&dir),
            Pick::Forget(path) => self.ed.prefs.forget_project(&path),
        }
    }

    /// Opens a project without listing it (the tour's).
    pub(super) fn load_project(&mut self, dir: &Path) {
        if self.ed.unsaved_now() {
            self.ed.save();
            self.ed.finish_saving();
            if self.ed.unsaved() {
                return;
            }
        }
        // Remember the outgoing project's open workspaces, builders and tabs.
        self.remember_project_session();
        // Another project: a live session (of the one open now) ends; not
        // when this is a guest's copy of the session's project arriving.
        self.bot.live.leave_for(Some(dir));
        self.bot.stop(&mut self.ed);
        clear_canvases(&mut self.dock);
        let before = self.ed.project.as_ref().map(|p| p.root.clone());
        self.ed.open_project(dir);
        if self.ed.project.as_ref().map(|p| &p.root) != before.as_ref() {
            self.clear_project_ui();
        }
        // A guest's copy of a session's project another project took the place of.
        if let Some(old) = before.filter(|r| crate::bot::live::is_session_copy(r) && r != dir && self.ed.project.as_ref().is_some_and(|p| p.root != *r)) {
            let _ = std::fs::remove_dir_all(old);
        }
        // Bring back the dock layout from the start page before restoring tabs.
        self.swap_start_page();
        // Restore this project's remembered workspaces, builders and config tabs.
        if self.tour.is_none()
            && let Some(root) = self.ed.project.as_ref().map(|p| p.root.clone())
            && !crate::bot::live::is_session_copy(&root)
            && let Some(saved) = self.sessions.get(&super::session::project_key(&root)).cloned()
        {
            self.restore_switched_project_session(&saved);
        }
        // It couldn't be opened: the project before stays, and so does its canvas.
        if let Some(p) = self.ed.project.as_ref().filter(|p| p.root != dir)
            && let Some(first) = p.workspaces.keys().next().cloned()
        {
            self.ed.actions.push(Action::OpenWorkspace(first));
        }
        self.plugin_host.sync(&mut self.ed, self.bundled_plugins.as_deref());
        self.watcher.watch(&self.ed.watch_dirs());
        // Its first canvas right away, where the old ones were.
        self.apply_actions();
    }

    /// Without a project only the start page shows: the panels and tabs are
    /// put aside, and come back as they were when a project opens.
    pub(super) fn swap_start_page(&mut self) {
        let showing = self.dock_before_start.is_some();
        if self.ed.project.is_none() && !showing && self.tour.is_none() {
            let start = Dock::new(vec![Tab::Start]);
            self.dock_before_start = Some(std::mem::replace(&mut self.dock, start));
        } else if self.ed.project.is_some() && showing {
            let mut dock = self.dock_before_start.take().unwrap_or_else(default_layout);
            // Where its canvases were, a placeholder keeps the place for the new ones.
            clear_canvases(&mut dock);
            if dock.is_empty() {
                dock = default_layout();
            }
            self.dock = dock;
        }
        self.drop_placeholder();
    }

    /// Once a canvas is in its place, the placeholder that kept it goes. With
    /// a project open and no canvas, there is always one (left of the
    /// Inspector, if no canvas left one in its place).
    pub(super) fn drop_placeholder(&mut self) {
        if self.dock_before_start.is_some() {
            return;
        }
        let canvas = self.dock.find(|t| matches!(t, Tab::Canvas(_))).is_some();
        if canvas {
            close_tabs(&mut self.dock, |t| matches!(t, Tab::Start));
        } else if self.ed.project.is_some() && !self.dock.contains(&Tab::Start) {
            let focused = self.dock.focused().cloned();
            open_center(&mut self.dock, Tab::Start);
            if let Some(tab) = focused {
                self.dock.focus(&tab);
            }
        }
    }

    /// The placeholder's buttons: open a workspace, or make one and open it.
    pub(super) fn no_workspace_ask(&mut self, ask: super::dock::NoWorkspace) {
        use super::dock::NoWorkspace;
        let key = match ask {
            NoWorkspace::Open(key) => key,
            NoWorkspace::New => {
                let Some(project) = self.ed.project.as_mut() else { return };
                let name = (1..).map(|i| if i == 1 { t!("Workspace").to_string() } else { format!("{} {i}", t!("Workspace")) }).find(|n| !project.workspaces.values().any(|w| w.name == *n)).expect("unbounded");
                let key = project.new_workspace_key(&name);
                project.workspaces.insert(key.clone(), circuit_core::Workspace::new(name));
                self.ed.edited = true;
                key
            }
        };
        self.ed.actions.push(Action::OpenWorkspace(key));
    }
}
