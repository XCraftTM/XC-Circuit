//! The window: menu bar, dockable panels, status bar.

pub mod crash;
pub mod graphics;
pub mod icon;
pub mod reveal;
pub mod titlebar;
pub mod updater;
pub mod watchdog;

use crate::editor::prefs::SideView;
use std::env;
use std::path::{Path, PathBuf};

use circuit_core::Project;
use eframe::egui::{self, Frame, Margin, RichText, ViewportCommand};
use crate::ui::dock::{Dir, Dock, DockViewer, Edge, Node};
use serde::{Deserialize, Serialize};

use crate::bot::{BotState, BotUi};
use crate::i18n::n;
use crate::editor::{Action, Editor, Level, LogLine};
use crate::editor::keymap::{self, Action as Hotkey};
use crate::ui::palette::{Cmd, Item};
use crate::{canvas, ui::dialog, ui::palette, pages::panels, canvas::picker};

mod activity;
mod chrome;
mod closed;
use chrome::WindowPart;
mod commands;
mod dialogs;
mod dock;
use dock::*;
mod files;
use files::*;
pub(crate) mod fps;
mod menus;
mod notices;
mod plugins;
mod projects;
mod session;
mod start;
mod windows;
#[cfg(test)]
mod a11y;
#[cfg(test)]
mod shots;
mod memory;
#[cfg(test)]
mod tests;

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Tab {
    Canvas(String),
    Inspector,
    Console,
    Problems,
    /// The Settings page.
    Settings,
    /// Backups and restoring.
    Backups,
    /// A plugin's panel: plugin id, panel id.
    Plugin(String, String),
    /// Editors that used to be dialogs. Each is open while its draft exists.
    /// A builder for one field of a block: its kind and number (several can be open).
    Builder(crate::builders::Kind, u64),
    /// Builders as earlier versions saved them in the layout: only read, and
    /// taken out at the start (what they were editing isn't kept).
    EmbedBuilder,
    LayoutBuilder,
    ModalBuilder,
    CanvasBuilder,
    SlashCommands,
    BotSettings,
    Export,
    /// Bot › Remote…: where the bot is uploaded to.
    Hosting,
    /// Share › Git…: compact Git panel in the side bar or dock.
    Git,
    /// Share › Git…: full Git repository setup and settings tab.
    GitSettings,
    /// Share › Host…: pairing with an XC Circuit Host.
    Host,
    /// Share › Live session…
    Live,
    /// File › New Project…
    NewProject,
    /// Legacy separate server console tab (now merged into `Tab::Console`;
    /// kept so saved layouts still deserialize cleanly and migrate on load).
    ServerConsole,
    Plugins,
    /// A plugin's page: what it is and adds, by its id.
    PluginPage(String),
    WorkspaceExport,
    WorkspaceImport,
    /// The start page, while no project is open.
    Start,
    /// Workspaces, Stored Data or Plugins, dragged out of the activity bar.
    Side(SideView),
}

/// Where a tab belongs in the window.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Side {
    Left,
    Right,
    Bottom,
    Center,
}

impl Tab {
    fn side(&self) -> Side {
        match self {
            Tab::Side(_) => Side::Left,
            Tab::Inspector | Tab::Plugin(..) => Side::Right,
            Tab::Console | Tab::Problems | Tab::ServerConsole => Side::Bottom,
            _ => Side::Center,
        }
    }

    const PANELS: [(Tab, &'static str); 3] = [(Tab::Inspector, n("Inspector")), (Tab::Console, n("Console")), (Tab::Problems, n("Problems"))];

    /// The key of a tab that can be an icon in the activity bar: Workspaces,
    /// Stored Data, Plugins and the panels (not workspaces, builders or pages).
    pub(super) fn side_key(&self) -> Option<String> {
        Some(match self {
            Tab::Side(view) => view.key().into(),
            Tab::Inspector => "inspector".into(),
            Tab::Console => "console".into(),
            Tab::Problems => "problems".into(),
            Tab::Git => "git".into(),
            Tab::Host => "host".into(),
            Tab::Live => "live".into(),
            Tab::Plugin(plugin, panel) => format!("plugin:{plugin}:{panel}"),
            _ => return None,
        })
    }

    /// The tab an activity bar key names.
    pub(super) fn from_side_key(key: &str) -> Option<Tab> {
        if let Some(view) = SideView::from_key(key) {
            return Some(Tab::Side(view));
        }
        Some(match key {
            "inspector" => Tab::Inspector,
            "console" => Tab::Console,
            "problems" => Tab::Problems,
            "git" => Tab::Git,
            "host" => Tab::Host,
            "live" => Tab::Live,
            _ => {
                let (plugin, panel) = key.strip_prefix("plugin:")?.split_once(':')?;
                Tab::Plugin(plugin.into(), panel.into())
            }
        })
    }
}

/// The layout as egui_dock saved it, read once (see [`crate::ui::dock::legacy`]).
const KEY_DOCK: &str = "dock";
const KEY_LAYOUT: &str = "layout";
const KEY_THEME: &str = "theme";
const KEY_PROJECT: &str = "project";
const KEY_SYSTEM_TITLEBAR: &str = "system_titlebar";
const KEY_ACTIVITY_BAR: &str = "activity_bar";
const KEY_PREFS: &str = "prefs";
/// Plugins' own key-value stores (the name is from when native plugins had them too).
const KEY_PLUGIN_STORAGE: &str = "native_storage";

pub struct CircuitApp {
    ed: Editor,
    dock: Dock<Tab>,
    title: String,
    show_about: bool,
    /// File › New Project: the starter to begin from (0 = empty), while choosing.
    new_project: Option<crate::pages::new_project::NewProject>,
    confirm_close: bool,
    allow_close: bool,
    problem_count: usize,
    /// The project's problems and what they were found for (project revision,
    /// plugin reloads, language): found again only when one changes.
    problems_found: Option<((u64, u64, String), panels::Problems)>,
    /// The dock's size last frame, so side panels keep theirs when it changes.
    dock_size: Option<egui::Vec2>,
    /// Cached tab placements for closed-tab reopening, keyed by dock layout fingerprint.
    closed_places: Option<(u64, closed::Places)>,
    /// Where the activity bar's icons are (by key), for dropping between them.
    activity_slots: Vec<(String, egui::Rect)>,
    /// The start page's list of recent projects, read from their folders.
    start: crate::pages::start_page::StartPage,
    /// A newer version on GitHub, when one was found.
    updater: crate::app::updater::Updater,
    /// Newer versions of the bundled block plugins, without an app update.
    block_updates: crate::plugins::updates::BlockUpdates,
    /// The Updates window (Help › Check for Updates) is open.
    updates_open: bool,
    /// The app's update is downloaded: close to install it once block updates are in too.
    restart_for_update: bool,
    /// A crash since the last start, offered for a report.
    crash_offer: Option<crate::app::crash::Crash>,
    bot: BotUi,
    stored: crate::pages::stored::StoredView,
    watcher: crate::plugins::watch::PluginWatcher,
    palette: Option<palette::Palette>,
    /// Use the operating system's title bar instead of ours.
    plugin_host: crate::plugins::host::PluginHost,
    /// The app's own plugins folder.
    bundled_plugins: Option<PathBuf>,
    /// The MCP server's link for AI agents, while a plugin offers them tools.
    agent_bridge: Option<crate::mcp::bridge::Bridge>,
    /// When starting it failed last.
    agent_bridge_failed: Option<std::time::Instant>,
    /// Agents' screenshots waiting for the canvas to settle or for the picture.
    agent_shots: Vec<plugins::AgentShot>,
    /// The Plugins tab's unsaved changes, while it is open.
    settings: crate::pages::settings::SettingsView,
    restore: crate::pages::restore::RestoreView,
    /// When unsaved changes were last copied for crash recovery.
    last_recovery: std::time::Instant,
    /// When changes were last looked for.
    last_check: std::time::Instant,
    /// Shows the window once it has drawn (no white flash at startup).
    reveal: crate::app::reveal::Reveal,
    /// With XC_FRAME_STATS set: frames drawn since the last report, and when it was.
    frame_stats: Option<(u32, std::time::Instant)>,
    /// `--fps`: the frame rate measurement that drives the app.
    fps: Option<fps::Run>,
    /// When what plugins and agents see of Git, and Share › Host…'s line
    /// about the project, were last made (twice a second, not every frame).
    bot_views_at: Option<std::time::Instant>,
    /// The First Start page, while it is open.
    setup: Option<crate::pages::setup::Setup>,
    /// The guided tour, while it runs, and the layout to put back afterwards.
    tour: Option<crate::pages::tour::Tour>,
    dock_before_tour: Option<Dock<Tab>>,
    /// The panels and tabs while no project is open (only the start page
    /// shows then); back when a project opens.
    dock_before_start: Option<Dock<Tab>>,
    /// The start window's page in view.
    start_page: start::Page,
    /// The panel regions hidden with the title bar's layout buttons, with their
    /// full split subtrees so reopening restores the exact layout.
    hidden_bottom: Option<SavedRegion>,
    hidden_right: Option<SavedRegion>,
    /// What happened that is worth a look: the corner's cards and the bell's list.
    notices: notices::Notices,
    /// The bottom panels fill the window: how much of it the workspaces
    /// had before, to give back.
    bottom_before: Option<f32>,
    side_before: Option<chrome::SavedSide>,
    /// With two views in the side bar: the one folded away to its heading
    /// (true: the lower one).
    side_folded: Option<bool>,
    /// Close the tab in front was asked for (its shortcut, File › Close Tab):
    /// done where the tabs are drawn.
    close_tab: bool,
    /// The tabs closed lately, the last one last: Ctrl+Shift+T brings them back.
    closed_tabs: Vec<closed::Closed>,
    /// For the docs' pictures (see `shots`): what gets a numbered mark.
    #[cfg(test)]
    shot_marks: Vec<(egui::Rect, u8)>,
    /// Whether the window was last given the start window's shape (not yet, at first).
    window_shaped: Option<bool>,
    /// For saving what egui remembers (see `memory`).
    egui: egui::Context,
    /// When to save the layout and settings next.
    autosave: memory::Autosave,
    /// In-flight non-blocking native file/folder pickers.
    open_project_pick: Option<crate::ui::file_dialog::FilePick<Option<PathBuf>>>,
    plugin_zip_pick: Option<crate::ui::file_dialog::FilePick<Option<PathBuf>>>,
    /// Confirmation modal when installing a plugin .zip over an existing plugin: (zip path, plugin name).
    plugin_replace_ask: Option<(PathBuf, String)>,
    /// Confirmation modal for upgrading a legacy layout 1/2 project to layout 3.
    upgrade_layout_ask: bool,
    /// Project root whose layout-upgrade banner was dismissed for this session.
    upgrade_banner_dismissed: Option<PathBuf>,
    /// Per-project open tabs, builders and floating windows remembered across restarts and project switches.
    sessions: session::Sessions,
}

impl CircuitApp {
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        egui_extras::install_image_loaders(&cc.egui_ctx);
        let (plugin_dirs, bundled_root) = find_plugin_dirs();
        let theme_id: Option<String> = cc.storage.and_then(|s| eframe::get_value(s, KEY_THEME));
        let last_project: Option<PathBuf> = cc.storage.and_then(|s| eframe::get_value(s, KEY_PROJECT));
        let saved_sessions: session::Sessions = cc.storage.and_then(|s| eframe::get_value(s, session::KEY_SESSIONS)).unwrap_or_default();
        let saved_dock: Option<Dock<Tab>> = cc.storage.and_then(|s| {
            eframe::get_value(s, KEY_LAYOUT).or_else(|| eframe::get_value::<crate::ui::dock::legacy::DockState<Tab>>(s, KEY_DOCK).map(|d| d.convert()))
        });
        let prefs: crate::editor::prefs::Prefs = cc.storage.and_then(|s| eframe::get_value(s, KEY_PREFS)).unwrap_or_else(|| crate::editor::prefs::Prefs {
            // Settings saved before there was a Settings page.
            system_titlebar: cc.storage.and_then(|s| eframe::get_value(s, KEY_SYSTEM_TITLEBAR)).unwrap_or(false),
            activity_bar: cc.storage.and_then(|s| eframe::get_value(s, KEY_ACTIVITY_BAR)).unwrap_or(true),
            ..Default::default()
        });
        if prefs.system_titlebar {
            cc.egui_ctx.send_viewport_cmd(ViewportCommand::Decorations(true));
        }
        cc.egui_ctx.set_zoom_factor(prefs.ui_scale);

        let mut ed = match Editor::new(plugin_dirs, theme_id.as_deref()) {
            Ok(ed) => ed,
            Err(e) => panic!("could not start the block sandbox: {e:#}"),
        };
        ed.prefs = prefs;
        if !ed.prefs.activity_shares {
            ed.prefs.activity_shares = true;
            // Search and Git after Workspaces, Live session before Plugins.
            for (key, after) in [("git", true), ("search", true), ("live", false)] {
                if !ed.prefs.activity.iter().any(|k| k == key) {
                    let at = match after {
                        true => ed.prefs.activity.iter().position(|k| k == SideView::Workspaces.key()).map_or(0, |i| i + 1),
                        false => ed.prefs.activity.iter().position(|k| k == SideView::Plugins.key()).unwrap_or(ed.prefs.activity.len()),
                    };
                    ed.prefs.activity.insert(at, key.into());
                }
            }
        }
        if let Err(e) = crate::ui::fonts::install_with(&cc.egui_ctx, ed.prefs.console_font.as_deref()) {
            ed.log(Level::Warn, format!("The Console's font wasn't loaded: {e}"));
        }
        ed.apply_language();
        ed.prefs.apply_node();
        ed.restyle();
        ed.theme.apply(&cc.egui_ctx);
        // What draws the app, and whether it had to fall back.
        let (graphics, software) = crate::app::graphics::describe(cc);
        // The graphics card's device lost (the driver reset or updated, the
        // card changed): the next frame can't be drawn, and the app stops.
        // Noted first, so the crash log and the next start say what it was.
        if let Some(state) = &cc.wgpu_render_state {
            state.device.set_device_lost_callback(|reason, message| {
                if reason != eframe::wgpu::DeviceLostReason::Destroyed {
                    crate::app::crash::graphics_lost(format!("{reason:?}: {message}"));
                }
            });
        }
        // Drawing in software, or with an older card: lighter drawing,
        // unless turned off by hand.
        crate::editor::prefs::set_software_drawing(software);
        crate::editor::prefs::set_older_card(crate::app::graphics::older_card(cc, software));
        ed.restyle();
        ed.theme.apply(&cc.egui_ctx);
        if let Some(why) = crate::app::graphics::remembered() {
            ed.log(Level::Info, why);
        }
        if let Ok(why) = std::env::var(crate::app::graphics::REASON_VAR) {
            ed.log(Level::Warn, format!("{why}; drawing with {graphics} instead"));
        }
        ed.log(Level::Info, format!("Graphics: {graphics}"));
        eprintln!("graphics: {graphics}");
        watchdog::about(&format!("{graphics}; accessibility {}", if ed.prefs.accessibility { "on" } else { "off" }), software);
        if software {
            ed.log(
                Level::Warn,
                if !ed.prefs.lighter_auto {
                    t!("No graphics card driver could be used, so the app is drawn in software, which is slower. Updating the graphics driver usually helps; Settings › Window › Graphics can try another way to draw.")
                } else {
                    t!("No graphics card driver could be used, so the app is drawn in software, which is slower: lighter drawing is on (Settings › Window). Updating the graphics driver usually helps; Settings › Window › Graphics can try another way to draw.")
                },
            );
        }

        let examples_dir = bundled_root.as_ref().map(|r| r.join("examples"));
        ed.examples_dir = examples_dir.clone();
        let bundled_plugins = bundled_root.map(|r| r.join("plugins"));
        if let Some(dir) = &bundled_plugins {
            // The ones the app needs; optional ones can be turned off and removed.
            ed.bundled_plugins = ed.reg.plugins.iter().filter(|p| p.dir.starts_with(dir) && !p.manifest.optional).map(|p| p.manifest.id.clone()).collect();
            ed.optional_plugins = ed.reg.plugins.iter().filter(|p| p.dir.starts_with(dir) && p.manifest.optional).map(|p| (p.manifest.id.clone(), p.manifest.name.clone())).collect();
        }
        // Plugins turned off or removed: loaded again without them.
        if !ed.prefs.disabled_plugins.is_empty() || !ed.prefs.removed_plugins.is_empty() {
            ed.reload_plugins();
        }
        // The last project; the example on the very first start; nothing (the
        // start page) when the last one was closed.
        let closed = last_project.as_ref().is_some_and(|p| p.as_os_str().is_empty());
        // A project folder (or its project file) given on the command line, or
        // in XC_CIRCUIT_PROJECT, opens instead.
        let asked = std::env::var_os("XC_CIRCUIT_PROJECT")
            .map(PathBuf::from)
            .or_else(|| std::env::args_os().nth(1).map(PathBuf::from))
            .map(|p| {
                if p.file_name() == Some(std::ffi::OsStr::new(circuit_core::project::V3_PROJECT_FILE))
                    && p.parent().and_then(|d| d.file_name()) == Some(std::ffi::OsStr::new(circuit_core::project::LOCAL_DIR))
                {
                    p.parent().and_then(Path::parent).map(Path::to_path_buf).unwrap_or(p)
                } else if p.ends_with(circuit_core::project::PROJECT_FILE) || p.ends_with(circuit_core::project::OLD_PROJECT_FILE) {
                    p.parent().map(Path::to_path_buf).unwrap_or(p)
                } else {
                    p
                }
            })
            .filter(|p| circuit_core::project::is_project(p));
        let last_saved_root = last_project.clone();
        let project = if let Some(p) = asked {
            Some(p)
        } else if closed {
            None
        } else {
            last_project
                .filter(|p| ed.prefs.reopen_last_project && circuit_core::project::is_project(p))
                .or_else(|| examples_dir.as_deref().and_then(writable_example))
        };
        let same_as_last = project.is_some() && project == last_saved_root;
        if let Some(p) = project {
            ed.open_project(&p);
            if let Some(root) = ed.project.as_ref().map(|p| p.root.clone()) {
                ed.prefs.remember_project(&root);
            }
        }
        // The saved layout is used as-is; builders, workspaces and config tabs
        // are rehydrated right after `with_editor`.
        let had_saved_dock = saved_dock.is_some();
        let dock = match saved_dock {
            Some(mut d) => {
                d.restore_window_ids();
                if repair_layout(&mut d) {
                    ed.log(Level::Warn, t!("The panel layout was damaged, so it was put back together."));
                }
                d
            }
            None => default_layout(),
        };

        let mut app = Self::with_editor(cc, ed, dock, bundled_plugins);
        app.sessions = saved_sessions;
        // Migrate any legacy separate Remote Console tab or activity icon into
        // the unified Console panel and reconnect it in Remote view.
        let had_remote_console = app.dock.contains(&Tab::ServerConsole) || app.ed.prefs.activity.iter().any(|k| k == "server-console");
        if had_remote_console {
            close_tabs(&mut app.dock, |t| *t == Tab::ServerConsole);
            app.ed.prefs.activity.retain(|k| k != "server-console");
            activity::tidy_side(&mut app.ed.prefs);
            if app.bot.hosting.restore_console(&app.ed) {
                app.bot.hosting.console_remote = true;
            }
        }
        if let Some(root) = app.ed.project.as_ref().map(|p| p.root.clone()) {
            let saved = app.sessions.get(&session::project_key(&root)).cloned();
            if same_as_last && had_saved_dock {
                app.restore_open_tabs(saved.as_ref());
            } else if let Some(saved) = saved {
                clear_canvases(&mut app.dock);
                app.restore_switched_project_session(&saved);
            } else {
                app.restore_open_tabs(None);
            }
        } else {
            app.restore_open_tabs(None);
        }
        app.frame_stats = std::env::var_os("XC_FRAME_STATS").map(|_| (0, std::time::Instant::now()));
        app.fps = std::env::var_os("XC_FPS_OUT").map(|out| fps::Run::new(PathBuf::from(out), graphics.clone()));
        // A crash the user hasn't been told about yet.
        app.crash_offer = crate::app::crash::newest_since(app.ed.prefs.last_crash_seen);
        if app.ed.prefs.check_updates {
            app.updater.check(false);
            app.block_updates.check(false);
        }
        app
    }

    /// The window around an editor that is ready (plugins loaded, language and
    /// theme applied): without looking for updates or crashes, so tests can
    /// build it too.
    fn with_editor(cc: &eframe::CreationContext<'_>, mut ed: Editor, dock: Dock<Tab>, bundled_plugins: Option<PathBuf>) -> Self {
        let mut plugin_host = crate::plugins::host::PluginHost::new(cc.storage.and_then(|s| eframe::get_value(s, KEY_PLUGIN_STORAGE)).unwrap_or_default());
        plugin_host.sync(&mut ed, bundled_plugins.as_deref());

        let repaint = cc.egui_ctx.clone();
        let mut watcher = crate::plugins::watch::PluginWatcher::new(move || repaint.request_repaint());
        watcher.watch(&ed.watch_dirs());
        let setup = (!ed.prefs.setup_done).then(crate::pages::setup::Setup::new);
        CircuitApp {
            egui: cc.egui_ctx.clone(),
            autosave: memory::Autosave::default(),
            open_project_pick: None,
            plugin_zip_pick: None,
            plugin_replace_ask: None,
            upgrade_layout_ask: false,
            upgrade_banner_dismissed: None,
            sessions: session::Sessions::new(),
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
            watcher,
            palette: None,
            plugin_host,
            bundled_plugins,
            agent_bridge: None,
            agent_bridge_failed: None,
            agent_shots: Vec::new(),
            setup,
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
            #[cfg(test)]
            shot_marks: Vec::new(),
            window_shaped: None,
            settings: Default::default(),
            restore: Default::default(),
            last_recovery: std::time::Instant::now(),
            last_check: std::time::Instant::now(),
            reveal: crate::app::reveal::Reveal::new(cc),
            frame_stats: None,
            fps: None,
            bot_views_at: None,
        }
    }

}

impl eframe::App for CircuitApp {
    /// Whether the window has the focus, from Windows itself: without it egui
    /// draws no text cursor, and the focus event it waits for can be missed
    /// while the window is still hidden at startup.
    fn raw_input_hook(&mut self, ctx: &egui::Context, raw_input: &mut egui::RawInput) {
        // Called just before egui begins a frame: what follows until the
        // frame's own marks is egui's (input, and loading fonts when they changed).
        watchdog::mark("before its frame: egui getting ready (input, fonts)");
        // Accessibility off: eframe turns AccessKit on when a program asks
        // for the window's contents; it's turned off again before the frame
        // begins (egui decides then), so they only get an empty window.
        if !self.ed.prefs.accessibility {
            ctx.disable_accesskit();
        }
        if let Some(front) = self.reveal.is_foreground() {
            raw_input.focused = front;
        }
    }

    fn ui(&mut self, ui: &mut egui::Ui, frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        // The freeze detector: where each frame is, and what it found.
        watchdog::set_window(self.reveal.window());
        watchdog::start(ctx.clone(), crate::bot::app_data_dir().join("freezes.log"));
        // Any of its windows (a tab in a window of its own too).
        watchdog::focused(ctx.input(|i| i.focused || i.raw.viewports.values().any(|v| v.focused == Some(true))));
        watchdog::mark("at the frame's start (updates, the start page)");
        for f in watchdog::take_found() {
            self.ed.log(Level::Warn, tf!("XC Circuit didn't answer for {seconds} s: it was stuck {phase}. This is kept in freezes.log in the app's data folder.", seconds = format!("{:.1}", f.seconds), phase = f.phase));
        }
        if let Some(phase) = watchdog::take_ended_stuck() {
            self.ed.log(Level::Warn, tf!("Last time, XC Circuit stopped answering and was closed while it was stuck {phase}. freezes.log in the app's data folder says more.", phase = phase));
        }
        if let Some(mut run) = self.fps.take()
            && run.frame(self, &ctx, frame.info().cpu_usage)
        {
            self.fps = Some(run);
        }
        // Before the window is shown: the start window never shows as big as the app's.
        self.shape_window(&ctx);
        self.reveal.frame(&ctx);
        self.poll_updates(&ctx);
        // Poll non-blocking native file/folder dialogs (works from both start window and main window).
        if let Some(Some(dir)) = crate::ui::file_dialog::poll(&mut self.open_project_pick) {
            self.switch_project(&dir);
        }
        if let Some(Some(path)) = crate::ui::file_dialog::poll(&mut self.plugin_zip_pick) {
            self.install_plugin_zip(&path, &ctx);
        }
        if crate::editor::exchange::poll_import(&mut self.ed) {
            self.dock.focus(&Tab::WorkspaceImport);
        }
        // Before anything is drawn: no frame shows the panels without a project.
        self.swap_start_page();
        // XC_FRAME_STATS=1 prints how many frames a second are drawn, to find
        // what keeps the app busy.
        if let Some((frames, since)) = &mut self.frame_stats {
            *frames += 1;
            if since.elapsed() >= std::time::Duration::from_secs(1) {
                eprintln!("frames: {frames}/s");
                (*frames, *since) = (0, std::time::Instant::now());
            }
        }
        self.ed.ui_rects_before = std::mem::take(&mut self.ed.ui_rects);
        self.ed.tour_parts = self.tour.is_some();
        // The icon set, for kit pieces drawn where only a ui is at hand (plugins' notes).
        let icons_id = egui::Id::unique(crate::ui::kit::KIT_ICONS);
        let same_icons = ctx.data(|d| {
            d.get_temp::<std::sync::Arc<std::collections::HashMap<String, std::path::PathBuf>>>(icons_id)
                .is_some_and(|m| std::sync::Arc::ptr_eq(&m, &self.ed.reg.icons))
        });
        if !same_icons {
            ctx.data_mut(|d| d.insert_temp(icons_id, self.ed.reg.icons.clone()));
        }
        // The tour's practice project is never worth a "save changes?" question.
        if ctx.input(|i| i.viewport().close_requested()) && !self.allow_close && self.tour.is_none() && self.ed.unsaved_now() {
            ctx.send_viewport_cmd(ViewportCommand::CancelClose);
            self.confirm_close = true;
        }
        // Shortcuts that work everywhere (also while typing), unless one is being recorded.
        if !self.ed.recording_shortcut(&ctx) {
            // Presses in a tab's window of its own count here too.
            let passed = self.dock.take_keys();
            if !passed.is_empty() {
                ctx.input_mut(|i| i.events.extend(passed.into_iter().filter(keymap::passed_on)));
            }
            let keys = self.ed.prefs.shortcuts.clone();
            let typing = ctx.text_edit_focused();
            let hit = |action| keymap::consume_while(&ctx, &keys, action, typing);
            if hit(Hotkey::Save) {
                self.ed.save();
                self.bot.restart_if_running(&mut self.ed, &ctx);
            }
            if hit(Hotkey::Run) && self.ed.project.is_some() {
                self.bot.run_pressed(&mut self.ed, &ctx);
            }
            if hit(Hotkey::Stop) {
                self.bot.stop_pressed(&mut self.ed);
            }
            if hit(Hotkey::Start) && self.ed.project.is_some() {
                self.bot.start_pressed(&mut self.ed, &ctx);
            }
            if hit(Hotkey::Restart) && self.ed.project.is_some() {
                self.bot.restart_pressed(&mut self.ed, &ctx);
            }
            let has_project = self.ed.project.is_some();
            if hit(Hotkey::BotSettings) && has_project {
                self.bot.open_settings(&mut self.ed);
            }
            if hit(Hotkey::SlashCommands) && has_project && self.ed.has_slash_commands() {
                crate::builders::slash::open(&mut self.ed);
            }
            if hit(Hotkey::ExportBot) && has_project {
                self.bot.open_export(&self.ed);
                self.dock.focus(&Tab::Export);
            }
            if hit(Hotkey::Upload) && has_project {
                self.bot.hosting.upload(&mut self.ed);
            }
            if hit(Hotkey::ServerConsole) && has_project {
                self.show_remote_console();
            }
            if hit(Hotkey::ServerSettings) && has_project {
                self.bot.hosting.open(&self.ed);
                self.dock.focus(&Tab::Hosting);
            }
            if hit(Hotkey::Git) && has_project {
                self.bot.git.open(&self.ed);
                self.dock.focus(&Tab::GitSettings);
            }
            if hit(Hotkey::GitStore) && has_project {
                self.bot.git.store_now(&mut self.ed);
            }
            if hit(Hotkey::GitFetch) && has_project {
                self.bot.git.fetch_now(&mut self.ed);
            }
            if hit(Hotkey::ToggleRemote) && has_project {
                if self.bot.hosting.can_control(&self.ed) {
                    let server = !self.bot.hosting.remote;
                    self.pick_remote(server);
                    let to = if server { t!("the remote") } else { t!("this computer") };
                    self.ed.log(Level::Info, tf!("Run, Restart and Stop now act on {place}.", place = to));
                } else {
                    self.ed.log(Level::Info, t!("Run can switch to the remote once a Calagopus server is set up (Bot › Remote…)."));
                }
            }
            if hit(Hotkey::Settings) {
                self.open_settings();
            }
            if hit(Hotkey::CommandPalette) {
                self.palette = if self.palette.is_some() { None } else { Some(Default::default()) };
                self.ed.picker = None;
            }
            if hit(Hotkey::NewProject) {
                self.new_project_dialog();
            }
            if hit(Hotkey::OpenProject) {
                self.open_project_dialog();
            }
            if hit(Hotkey::CloseTab) {
                self.close_tab = true;
            }
            if hit(Hotkey::ReopenTab) {
                self.reopen_tab();
            }
            // Ctrl+1 to Ctrl+9: that tab of the area the user is in, as in a
            // browser (9 is the last one). After the shortcuts above, so one
            // of them set to such a key wins.
            const DIGITS: [egui::Key; 9] = [egui::Key::Num1, egui::Key::Num2, egui::Key::Num3, egui::Key::Num4, egui::Key::Num5, egui::Key::Num6, egui::Key::Num7, egui::Key::Num8, egui::Key::Num9];
            for (i, key) in DIGITS.into_iter().enumerate() {
                if ctx.input_mut(|input| input.consume_key(egui::Modifiers::COMMAND, key))
                    && let Some(tab) = nth_tab(&mut self.dock, i + 1)
                {
                    self.dock.focus(&tab);
                    if let Tab::Canvas(key) = &tab {
                        self.ed.active_workspace = Some(key.clone());
                    }
                }
            }
        }
        watchdog::mark("in the bot and its server's messages");
        self.bot.poll(&mut self.ed, &ctx);
        self.bot.hosting.poll(&mut self.ed, &ctx);
        self.bot.git.poll(&mut self.ed, &ctx);
        let views_due = self.bot_views_at.is_none_or(|t| t.elapsed() > std::time::Duration::from_millis(500));
        if views_due {
            self.bot_views_at = Some(std::time::Instant::now());
            self.ed.git_view = self.bot.git.view();
        }
        self.bot.host.poll(&mut self.ed, &ctx);
        let bot = match self.bot.state {
            crate::bot::BotState::Stopped => "stopped",
            crate::bot::BotState::Starting => "starting",
            crate::bot::BotState::Running => "running",
        };
        self.ed.active_builder = match self.dock.focused() {
            Some(Tab::Builder(kind, id)) => self.ed.builder_field(*kind, *id).map(|(ws, node, key)| crate::builders::live_key(*kind, ws, node, key)),
            Some(Tab::SlashCommands) => Some(crate::builders::SLASH_LIVE_KEY.to_string()),
            _ => None,
        };
        self.bot.live.poll(&mut self.ed, &ctx, bot);
        // A guest who may asked for the bot to be started or stopped.
        match self.bot.live.power.take() {
            Some(circuit_sync::live::Power::Start) => self.bot.run_pressed(&mut self.ed, &ctx),
            Some(circuit_sync::live::Power::Stop) => self.bot.stop_pressed(&mut self.ed),
            None => {}
        }
        // A guest's session is over: the copy closes, back to the start page.
        if self.bot.live.take_ended() && self.ed.project.as_ref().is_some_and(|p| crate::bot::live::is_session_copy(&p.root)) {
            self.close_project();
        }
        // A guest's copy of a session's project has arrived: opened.
        if let Some(folder) = self.bot.live.arrive.take() {
            self.load_project(&folder);
        }
        // The host said another device stored the open project: fetched.
        for project in std::mem::take(&mut self.bot.host.changed) {
            if self.bot.git.stored_at().is_some_and(|at| at.trim_end_matches('/').ends_with(&format!("/git/{project}.git"))) {
                self.bot.git.fetch_now(&mut self.ed);
            }
        }
        // What Share › Host… shows about the open project.
        if views_due {
            self.bot.host.project = (self.bot.git.stored_at().map(str::to_string), self.bot.git.status().map(|(_, text)| text), self.bot.git.last_said().cloned());
        }
        // Keep this project on the host: Share › Git… does it.
        if let Some(address) = self.bot.host.keep.take() {
            self.bot.git.connect_to(&self.ed, address);
        }
        if let Some(Err(e)) = self.ed.bot_profile.poll() {
            self.ed.log(crate::editor::Level::Warn, tf!("Couldn't load the bot's name and picture: {error}", error = e));
        }
        if self.ed.bot_profile.busy() || self.ed.servers.busy() {
            ui.ctx().request_repaint_after(std::time::Duration::from_millis(200));
        }
        // The servers' channels and roles, for id fields' pick buttons.
        if crate::ui::widgets::servers_wanted_again(ui.ctx())
            && let Some(p) = &self.ed.project
        {
            self.ed.servers.fetch(&p.root, &p.meta.mode);
            let s = &self.ed.servers;
            crate::ui::widgets::share_servers(ui.ctx(), crate::ui::widgets::ServersView { list: s.shown.clone(), busy: s.busy(), no_token: s.no_token, error: s.error.clone() });
        }
        if self.ed.servers.poll() || !crate::ui::widgets::servers_shared(ui.ctx()) {
            let s = &self.ed.servers;
            crate::ui::widgets::share_servers(ui.ctx(), crate::ui::widgets::ServersView { list: s.shown.clone(), busy: s.busy(), no_token: s.no_token, error: s.error.clone() });
        }
        crate::ui::widgets::share_files_root(ui.ctx(), self.ed.project.as_ref().map(|p| p.files_root()));
        watchdog::mark("in plugins and AI agents' requests");
        self.run_plugins(&ctx);
        if self.watcher.poll() {
            self.ed.log(Level::Info, t!("Plugin files changed, reloading"));
            self.reload_plugins(&ctx);
        } else if self.watcher.waiting() {
            ctx.request_repaint_after(std::time::Duration::from_millis(100));
        }
        self.edit_shortcuts(&ctx);
        // A plugin's .zip dropped on the window is installed.
        let dropped: Vec<std::path::PathBuf> = ctx.input(|i| i.raw.dropped_files.iter().map(|f| f.path().to_path_buf()).filter(|p| !p.as_os_str().is_empty()).collect());
        for path in dropped.into_iter().filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("zip"))) {
            self.install_plugin_zip(&path, &ctx);
        }
        // A block that just ran glows and fades out, so repaint while one does;
        // its run time shows for a while, then fades. Failed blocks stay
        // marked, but their mark doesn't move: no repaints.
        self.ed.activity.retain(|_, a| a.error.is_some() || a.live());
        self.ed.live_edits.retain(|_, e| e.alpha() > 0.0);
        let glowing = self.ed.activity.values().any(|a| a.glow() > 0.0) || !self.ed.live_edits.is_empty();
        let next_fade = self.ed.activity.values().filter_map(|a| a.ms).map(|(_, at)| crate::bot::TIME_SHOWN.saturating_sub(at.elapsed())).min();
        // Lighter drawing: the glow fades in a few steps instead of smoothly.
        let step = std::time::Duration::from_millis(if self.ed.theme.lighter.glows { 250 } else { 33 });
        match next_fade {
            _ if glowing => ctx.request_repaint_after(step),
            // Fading out over the last second.
            Some(left) if left <= std::time::Duration::from_secs(1) => ctx.request_repaint_after(step),
            Some(left) => ctx.request_repaint_after(left - std::time::Duration::from_secs(1)),
            None => {}
        }

        let title = match &self.ed.project {
            Some(p) => format!("{}{} — XC™ Circuit", if self.ed.unsaved() { "• " } else { "" }, p.meta.name),
            None => "XC™ Circuit".into(),
        };
        if title != self.title {
            ctx.send_viewport_cmd(ViewportCommand::Title(title.clone()));
            self.title = title;
        }

        let theme = self.ed.theme.clone();
        let start = self.start_shown();
        if start {
            watchdog::mark("in the start window");
            egui::CentralPanel::default().frame(Frame::new().fill(theme.panel)).show(ui, |ui| self.start_window(ui));
        }
        let (margin, height) = if self.ed.prefs.system_titlebar { (Margin::symmetric(8, 4), None) } else { (Margin { left: 8, right: 0, top: 0, bottom: 0 }, Some(crate::app::titlebar::HEIGHT)) };
        let mut top = egui::Panel::top("menu").frame(Frame::new().fill(theme.frame).inner_margin(margin));
        if let Some(h) = height {
            top = top.exact_size(h);
        }
        if !start {
        top.show(ui, |ui| {
            crate::ui::theme::compact(ui.style_mut());
            watchdog::mark("in the menus");
            self.menu_bar(ui)
        });
        }
        if !start
            && self.setup.is_none()
            && self.tour.is_none()
            && let Some(legacy_root) = self.ed.project.as_ref().filter(|p| p.is_legacy_layout()).map(|p| p.root.clone())
            && self.upgrade_banner_dismissed.as_ref() != Some(&legacy_root)
        {
            egui::Panel::top("layout-upgrade-banner")
                .frame(Frame::new().fill(theme.panel_header).inner_margin(Margin::symmetric(12, 6)))
                .show(ui, |ui| {
                    let rect = ui.max_rect();
                    ui.painter().hline(rect.x_range(), rect.bottom(), egui::Stroke::new(1.0, theme.line));
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = 8.0;
                        if let Some(path) = self.ed.reg.icons.get("info") {
                            let (r, _) = ui.allocate_exact_size(egui::vec2(15.0, 15.0), egui::Sense::hover());
                            egui::Image::from_uri(crate::editor::file_uri(path)).tint(theme.accent).paint_at(ui, r);
                        }
                        ui.add(
                            egui::Label::new(
                                RichText::new(t!("This project uses the older folder layout. Upgrade it so the folder runs directly with node index.js, .env and root files."))
                                    .size(12.5)
                                    .color(theme.text),
                            )
                            .wrap(),
                        );
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            ui.spacing_mut().item_spacing.x = 6.0;
                            if crate::ui::kit::secondary_button(ui, &theme, t!("Later")).clicked() {
                                self.upgrade_banner_dismissed = Some(legacy_root.clone());
                            }
                            if crate::ui::kit::primary_button(ui, &theme, t!("Upgrade…")).clicked() {
                                self.upgrade_layout_ask = true;
                            }
                        });
                    });
                });
        }
        if !start && !self.ed.prefs.status_bar_hidden {
        egui::Panel::bottom("status")
            .exact_size(24.0)
            .frame(Frame::new().fill(theme.status_bar).inner_margin(Margin::symmetric(4, 0)))
            .show(ui, |ui| {
                watchdog::mark("in the status bar");
                self.status_bar(ui)
            });
        }
        let key = (self.ed.history.revision(), self.ed.reloads, self.ed.prefs.language.clone());
        if self.problems_found.as_ref().is_none_or(|(k, _)| *k != key) {
            watchdog::mark("working out the Problems list");
            // A form that changed changes what Modal Submitted gives.
            self.ed.refresh_forms();
            let found = panels::collect_problems(&mut self.ed);
            // Each block's own, for the canvas to show on it.
            self.ed.node_problems.clear();
            for (_, why, at) in &found {
                if let Some((ws, node)) = at {
                    self.ed.node_problems.entry(ws.clone()).or_default().entry(node.clone()).or_default().push(why.clone());
                }
            }
            self.problems_found = Some((key, std::sync::Arc::new(found)));
            // The custom ids events offer change with the project, too.
            let ids = crate::editor::custom_ids::collect_for(&mut self.ed).suggestions();
            crate::ui::widgets::share_suggestions(ui.ctx(), ids);
        }
        // Shared, not copied each frame; plugins' problems are added when there are any.
        let mut problems = self.problems_found.as_ref().map(|(_, p)| p.clone()).unwrap_or_default();
        let from_plugins = self.plugin_host.problems();
        if !from_plugins.is_empty() {
            std::sync::Arc::make_mut(&mut problems).extend(from_plugins);
        }
        self.problem_count = problems.len();
        let bars = self.setup.is_none() && self.tour.is_none() && self.ed.project.is_some();
        if self.ed.prefs.activity_bar && bars {
            let bar = if self.ed.prefs.side_right { egui::Panel::right("activity") } else { egui::Panel::left("activity") };
            bar.exact_size(ACTIVITY_W)
                .resizable(false)
                .frame(Frame::new().fill(theme.frame).inner_margin(Margin::symmetric(0, 6)))
                .show(ui, |ui| self.activity(ui));
        }
        // What the activity bar's icon picked, beside it (and a second one under it).
        activity::tidy_side(&mut self.ed.prefs);
        let side = self.ed.prefs.side_shown.clone().filter(|k| self.ed.prefs.activity.contains(k)).and_then(|k| self.activity_tab(&k).map(|t| (k, t)));
        if bars && let Some((key, tab)) = side {
            let bar = if self.ed.prefs.side_right { egui::Panel::right("side-bar") } else { egui::Panel::left("side-bar") };
            bar.resizable(true)
                .default_size(270.0)
                .size_range(200.0..=560.0)
                .frame(Frame::new().fill(theme.panel))
                .show(ui, |ui| {
                    watchdog::mark("in the side bar");
                    self.side_bar(ui, &key, tab, &problems)
                });
        }
        // Filled, so the dock's rounded panel corners show the frame color and not
        // whatever is behind the window's content.
        if start {
            // The start window is all there is.
        } else if let Some(mut setup) = self.setup.take() {
            watchdog::mark("on the first start page (setup)");
            let done = egui::CentralPanel::default().frame(Frame::new().fill(theme.frame)).show(ui, |ui| crate::pages::setup::show(ui, &mut self.ed, &mut setup)).inner;
            match done {
                Some(crate::pages::setup::Done::Finished { tour }) => {
                    self.ed.prefs.setup_done = true;
                    if tour {
                        self.start_tour();
                    }
                }
                Some(crate::pages::setup::Done::Closed) => {}
                None => self.setup = Some(setup),
            }
        } else {
        egui::CentralPanel::default().frame(Frame::new().fill(theme.frame)).show(ui, |ui| {
            let running = self.bot.state != BotState::Stopped;
            self.sync_dialog_tabs();
            let places_fp = closed::fingerprint(&self.dock);
            let places = match &self.closed_places {
                Some((fp, map)) if *fp == places_fp => map.clone(),
                _ => {
                    let map = closed::places(&self.dock);
                    self.closed_places = Some((places_fp, map.clone()));
                    map
                }
            };
            let mut viewer = Viewer {
                bot: &mut self.bot,
                ed: &mut self.ed,
                problem_count: self.problem_count,
                problems,
                running,
                plugin_host: &mut self.plugin_host,
                settings: &mut self.settings,
                restore: &mut self.restore,
                asks: Vec::new(),
                stored: &mut self.stored,
                new_project: &mut self.new_project,
                new_project_outcome: None,
                side_ask: None,
                to_side: None,
                closed_side: Vec::new(),
                canvases: self.dock.tabs().filter(|t| matches!(t, Tab::Canvas(_))).count(),
                no_workspace: None,
                places,
                closed: Vec::new(),
                bottom_ask: None,
                bottom_filled: self.bottom_before.is_some(),
                page_ask: None,
            };
            let size = ui.available_size();
            if let Some(before) = self.dock_size
                && before != size
                && before.min_elem() > 100.0
                && size.min_elem() > 100.0
                && let Some(main) = &mut self.dock.main
            {
                keep_panel_sizes(main, size - before);
            }
            self.dock_size = Some(size);
            // Close the tab in front, as its × does (a builder is cancelled,
            // the last workspace leaves its placeholder).
            if std::mem::take(&mut self.close_tab)
                && let Some(tab) = tab_to_close(&self.dock)
                && viewer.closeable(&tab)
            {
                match viewer.on_close(&tab) {
                    Some(instead) => self.dock.replace(&tab, instead),
                    None => {
                        self.dock.remove(&tab);
                    }
                }
            }
            watchdog::mark("in the tabs and windows");
            let dock_style = crate::ui::dock::style(&theme);
            let dock_strings = crate::ui::dock::strings();
            self.dock.show(ui, &dock_style, &dock_strings, &mut viewer);
            let asks = std::mem::take(&mut viewer.asks);
            let side_ask = viewer.side_ask.take().or(viewer.page_ask.take());
            let bottom_ask = viewer.bottom_ask.take();
            let closed = std::mem::take(&mut viewer.closed);
            let to_side = viewer.to_side.take();
            let closed_side = std::mem::take(&mut viewer.closed_side);
            let new_project_outcome = viewer.new_project_outcome.take();
            if let Some(ask) = viewer.no_workspace.take() {
                self.no_workspace_ask(ask);
            }
            if let Some(outcome) = new_project_outcome {
                self.finish_new_project(outcome);
            }
            for view in closed_side {
                self.back_to_bar(view);
            }
            if let Some(ask) = side_ask {
                self.plugins_side_ask(ask, ui.ctx());
            }
            self.keep_closed(closed);
            match bottom_ask {
                Some(BottomAsk::Hide) => {
                    self.fill_bottom(false);
                    self.toggle_part(WindowPart::Bottom);
                }
                Some(BottomAsk::Fill) => self.fill_bottom(self.bottom_before.is_none()),
                None => {}
            }
            if let Some((tab, pos)) = to_side {
                self.move_to_side(tab, pos);
            }
            if repair_layout(&mut self.dock) {
                self.ed.log(Level::Warn, t!("The panel layout was damaged, so it was put back together."));
            }
            self.settings_asks(asks, ui.ctx());
        });
        }

        self.activity_drag(&ctx);
        self.keep_side_items();
        if self.setup.is_none()
            && let Some(mut tour) = self.tour.take()
        {
            watchdog::mark("in the tour's card");
            let running = self.bot.state != BotState::Stopped;
            let ask = crate::pages::tour::show(&ctx, &mut self.ed, &mut tour, running);
            self.tour = Some(tour);
            match ask {
                Some(crate::pages::tour::Ask::Run) => self.bot.start(&mut self.ed, &ctx),
                Some(crate::pages::tour::Ask::SetUpNode) => self.setup = Some(crate::pages::setup::Setup::node_only()),
                Some(crate::pages::tour::Ask::End(exit)) => self.end_tour(exit),
                None => {}
            }
        }
        watchdog::mark("in the block picker and the command palette");
        picker::show(&ctx, &mut self.ed);
        if let Some(mut state) = self.palette.take() {
            let items = self.palette_items();
            let (cmd, close) = palette::show(&ctx, &theme, &mut state, &items);
            if !close {
                self.palette = Some(state);
            }
            if let Some(cmd) = cmd {
                self.run_command(cmd, &ctx);
            }
        }
        watchdog::mark("in dialogs");
        self.apply_actions();
        self.dialogs(&ctx);
        self.collect_notices();
        if !start && self.setup.is_none() {
            watchdog::mark("in the notifications");
            self.notices_ui(&ctx);
        }
        self.bot.windows(&ctx, &mut self.ed);
        if !self.ed.prefs.system_titlebar && !start {
            crate::app::titlebar::frame_edges(&ctx, &theme);
        }
        // The docs' pictures: numbered marks on what a tutorial points at.
        #[cfg(test)]
        shots::marks(&ctx, &self.shot_marks);

        // Record an undo step once an edit has settled.
        // Only looked for after an edit or input (not the pointer just moving),
        // or now and then for changes made some other way, since comparing a
        // big project takes a moment.
        let settled = !ctx.input(|i| i.pointer.any_down()) && !ctx.text_edit_focused();
        let input = ctx.input(|i| i.events.iter().any(|e| !matches!(e, egui::Event::PointerMoved(_) | egui::Event::MouseMoved(_))));
        let due = self.ed.edited || input || self.last_check.elapsed() >= CHECK_EVERY;
        if settled && due {
            watchdog::mark("comparing the project for undo");
            self.ed.check_changes();
            self.last_check = std::time::Instant::now();
        }
        // Unsaved changes are copied for crash recovery, as often as Settings › Backups says.
        let recovery_every = self.ed.prefs.recovery_every();
        if self.ed.unsaved() && settled && self.tour.is_none() && self.last_recovery.elapsed() >= recovery_every {
            self.last_recovery = std::time::Instant::now();
            watchdog::mark("copying the project for crash recovery");
            self.ed.keep_recovery();
        }
        if self.ed.unsaved() {
            ctx.request_repaint_after(recovery_every);
        }
        // Saves, backups and recovery copies are written on a thread of their own.
        self.ed.poll_saving();
        for report in self.ed.shapes.take_reports() {
            self.ed.log(Level::Warn, report);
        }
        if self.ed.saver.busy() {
            ctx.request_repaint_after(std::time::Duration::from_millis(100));
        }
        // The layout and settings are saved a moment after the last change.
        let stored = self.plugin_host.take_stored();
        self.autosave.look(&ctx, stored, self.ed.prefs.settings_save_wait());
        watchdog::mark(watchdog::AFTER_FRAME);
    }

    fn clear_color(&self, _visuals: &egui::Visuals) -> [f32; 4] {
        self.ed.theme.frame.to_normalized_gamma_f32()
    }

    fn on_exit(&mut self, _gl: Option<&eframe::glow::Context>) {
        // Waiting from here on (the save, the bot stopping) isn't a freeze.
        watchdog::closing();
        // A save (Save and close) may still be being written.
        self.ed.finish_saving();
        self.bot.stop(&mut self.ed);
        // A downloaded update: installed now, and it starts the new version.
        if let Some((file, sha256)) = self.updater.ready.take()
            && let Err(e) = crate::app::updater::Install::current().install(&file, &sha256)
        {
            eprintln!("Couldn't install the update ({}): {e}", file.display());
        }
    }

    /// eframe asks after every frame: it saves the window's layout and
    /// settings once Settings › Editor's wait has passed since the last change.
    fn auto_save_interval(&self) -> std::time::Duration {
        self.autosave.interval(std::time::Instant::now(), self.ed.prefs.settings_save_wait())
    }

    /// egui's memory is saved here instead, the part worth keeping (see `memory`).
    fn persist_egui_memory(&self) -> bool {
        false
    }

    fn save(&mut self, storage: &mut dyn eframe::Storage) {
        // eframe saves now and then (Settings › Editor), after a frame.
        watchdog::mark("saving the window's layout and settings");
        memory::save(&self.egui, storage);
        self.save_settings(storage);
        self.autosave.saved();
        watchdog::mark(watchdog::AFTER_FRAME);
    }
}

impl CircuitApp {
    fn save_settings(&mut self, storage: &mut dyn eframe::Storage) {
        self.remember_project_session();
        // Mid-tour, keep the user's own layout and project.
        let dock = self.dock_before_tour.as_ref().filter(|_| self.tour.is_some()).or(self.dock_before_start.as_ref()).unwrap_or(&self.dock);
        eframe::set_value(storage, KEY_LAYOUT, dock);
        eframe::set_value(storage, session::KEY_SESSIONS, &self.sessions);
        eframe::set_value(storage, KEY_THEME, &self.ed.theme.id);
        eframe::set_value(storage, KEY_PREFS, &self.ed.prefs);
        eframe::set_value(storage, KEY_PLUGIN_STORAGE, &self.plugin_host.storage);
        let project = match &self.tour {
            Some(t) => t.before.clone(),
            None => self.ed.project.as_ref().map(|p| p.root.clone()),
        };
        // An empty path: closed on purpose, so the start page shows next time.
        eframe::set_value(storage, KEY_PROJECT, &project.unwrap_or_default());
    }
}

const ACTIVITY_W: f32 = 44.0;
/// How often changes are looked for without an edit or input.
const CHECK_EVERY: std::time::Duration = std::time::Duration::from_secs(1);

/// Who makes XC Circuit, and where.
const CREATOR: &str = "XCraftTM";
const CREATOR_URL: &str = "https://github.com/XCraftTM";

/// A status bar entry: highlights on hover, can be clicked, and its text
/// can't be selected.
fn status_item(ui: &mut egui::Ui, theme: &crate::ui::theme::Theme, dot: Option<egui::Color32>, text: &str) -> egui::Response {
    let font = egui::FontId::proportional(11.5);
    let galley = ui.painter().layout_no_wrap(text.to_string(), font, theme.status_text);
    let dot_w = if dot.is_some() { 14.0 } else { 0.0 };
    let size = egui::vec2(galley.size().x + dot_w + 16.0, ui.available_height());
    let (rect, resp) = ui.allocate_exact_size(size, egui::Sense::click());
    crate::ui::kit::describe(&resp, egui::Role::Button, text);
    if resp.hovered() {
        ui.painter().rect_filled(rect.shrink2(egui::vec2(0.0, 2.0)), 4.0, crate::ui::theme::mix(theme.status_bar, theme.status_text, 0.14));
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    let mut x = rect.left() + 8.0;
    if let Some(c) = dot {
        ui.painter().circle_filled(egui::pos2(x + 4.0, rect.center().y), 4.0, c);
        x += dot_w;
    }
    ui.painter().galley(egui::pos2(x, rect.center().y - galley.size().y / 2.0), galley, theme.status_text);
    resp
}

/// Live session status bar entry: green dot, label, plus up to 4 colored peer dots.
fn status_live_item(ui: &mut egui::Ui, theme: &crate::ui::theme::Theme, text: &str, peer_colors: &[egui::Color32]) -> egui::Response {
    let font = egui::FontId::proportional(11.5);
    let galley = ui.painter().layout_no_wrap(text.to_string(), font, theme.status_text);
    let peers_w = if peer_colors.is_empty() { 0.0 } else { 6.0 + peer_colors.len() as f32 * 9.0 };
    let size = egui::vec2(14.0 + galley.size().x + peers_w + 16.0, ui.available_height());
    let (rect, resp) = ui.allocate_exact_size(size, egui::Sense::click());
    crate::ui::kit::describe(&resp, egui::Role::Button, text);
    if resp.hovered() {
        ui.painter().rect_filled(rect.shrink2(egui::vec2(0.0, 2.0)), 4.0, crate::ui::theme::mix(theme.status_bar, theme.status_text, 0.14));
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    let mut x = rect.left() + 8.0;
    ui.painter().circle_filled(egui::pos2(x + 4.0, rect.center().y), 4.0, theme.action);
    x += 14.0;
    ui.painter().galley(egui::pos2(x, rect.center().y - galley.size().y / 2.0), galley.clone(), theme.status_text);
    x += galley.size().x + 8.0;
    for &c in peer_colors {
        let center = egui::pos2(x + 3.5, rect.center().y);
        ui.painter().circle_filled(center, 4.3, theme.status_bar);
        ui.painter().circle_filled(center, 3.2, c);
        x += 9.0;
    }
    resp
}

/// A status bar entry with an SVG icon before its text.
fn status_icon_item(ui: &mut egui::Ui, theme: &crate::ui::theme::Theme, icon: Option<&Path>, tint: egui::Color32, text: &str) -> egui::Response {
    let font = egui::FontId::proportional(11.5);
    let galley = ui.painter().layout_no_wrap(text.to_string(), font, theme.status_text);
    let icon_w = if icon.is_some() { 18.0 } else { 0.0 };
    let size = egui::vec2(galley.size().x + icon_w + 16.0, ui.available_height());
    let (rect, resp) = ui.allocate_exact_size(size, egui::Sense::click());
    crate::ui::kit::describe(&resp, egui::Role::Button, text);
    if resp.hovered() {
        ui.painter().rect_filled(rect.shrink2(egui::vec2(0.0, 2.0)), 4.0, crate::ui::theme::mix(theme.status_bar, theme.status_text, 0.14));
        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
    }
    let mut x = rect.left() + 8.0;
    if let Some(path) = icon {
        let icon_rect = egui::Rect::from_center_size(egui::pos2(x + 6.5, rect.center().y), egui::vec2(13.0, 13.0));
        egui::Image::from_uri(crate::editor::file_uri(path)).tint(tint).paint_at(ui, icon_rect);
        x += icon_w;
    }
    ui.painter().galley(egui::pos2(x, rect.center().y - galley.size().y / 2.0), galley, theme.status_text);
    resp
}

/// The texts typed into a block, for the search: (field label, text). Texts
/// inside embeds, layouts and lists count; picked choices don't.
pub(crate) fn block_texts(def: Option<&circuit_core::block::BlockDef>, values: &serde_json::Map<String, serde_json::Value>) -> Vec<(String, String)> {
    fn strings(v: &serde_json::Value, out: &mut Vec<String>) {
        match v {
            serde_json::Value::String(s) if !s.trim().is_empty() => out.push(s.clone()),
            serde_json::Value::Array(items) => items.iter().for_each(|i| strings(i, out)),
            serde_json::Value::Object(map) => map.values().for_each(|i| strings(i, out)),
            _ => {}
        }
    }
    let mut texts = Vec::new();
    for (key, value) in values {
        let field = def.and_then(|d| d.fields.get(key));
        if field.is_some_and(|f| f.choices.is_some()) {
            continue;
        }
        let label = field.map(|f| f.label(key)).unwrap_or_else(|| circuit_core::block::title_case(key));
        let mut found = Vec::new();
        strings(value, &mut found);
        texts.extend(found.into_iter().map(|t| (label.clone(), t)));
    }
    texts
}
