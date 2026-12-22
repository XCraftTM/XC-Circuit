//! Share › Live session…: working in one project together, live.
//!
//! The host's project is the one true one; guests get a copy to work in
//! (in the app's own folder) that follows it. The exchange is
//! `circuit_sync::live`'s, the sealed wire `circuit_runner::live_link`'s;
//! this is what joins them to the editor: turning the project into the
//! session's documents and back, and the window.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use circuit_core::Workspace;
use circuit_plugins::Registry;
use circuit_runner::live_link::{Event, PUBLIC_RELAY, Wire};
use circuit_sync::live::{ActivityEntry, Blocks, Docs, GuestSide, HostSide, META, Msg, PermRequest, Perms, Power, Presence, RolePreset};
use circuit_sync::{Side, json};
use eframe::egui::{self, FontId, RichText, ScrollArea, Stroke, vec2};
use serde_json::Value;

use crate::builders::{Kind as BuilderKind, LiveBuilderTarget};
use crate::editor::{Action, Editor, Level, LiveEdit};
use crate::ui::dialog::{self, Part};
use crate::ui::kit;

/// Maximum entries kept in the live session activity log.
const MAX_ACTIVITY: usize = 200;
/// Rapid repeated edits by the same person on the same target coalesce within this window.
const COALESCE_WINDOW: Duration = Duration::from_secs(4);

/// The app's version: host and guests need the same.
const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The project as the session's documents: each workspace, and the slash
/// commands. Blocks get their fixed ids first: the session tells them apart
/// by those.
pub fn docs_of(ed: &mut Editor) -> Docs {
    let Some(project) = ed.project.as_mut() else { return Docs::new() };
    let mut docs = Docs::new();
    for (key, ws) in project.workspaces.iter_mut() {
        ws.give_new_uids();
        docs.insert(key.clone(), serde_json::to_value(&*ws).unwrap_or_default());
    }
    docs.insert(META.to_string(), meta_doc(project));
    docs
}

fn meta_doc(project: &circuit_core::Project) -> Value {
    serde_json::json!({ "slashCommands": project.meta.data.get("slashCommands").cloned().unwrap_or_else(|| serde_json::json!([])) })
}

/// Just one of the project's documents, as [`docs_of`] gives it: for a
/// change the host sent, which only looks at that one.
fn doc_of(ed: &mut Editor, key: &str) -> Docs {
    let Some(project) = ed.project.as_mut() else { return Docs::new() };
    let mut docs = Docs::new();
    if key == META {
        docs.insert(META.to_string(), meta_doc(project));
    } else if let Some(ws) = project.workspaces.get_mut(key) {
        ws.give_new_uids();
        docs.insert(key.to_string(), serde_json::to_value(&*ws).unwrap_or_default());
    }
    docs
}

/// What of the guest's project a message from the host needs to see:
/// everything for a welcome, one document for a change, nothing for the
/// rest (pointers, the console …, many a second).
fn docs_for(ed: &mut Editor, msg: &Msg) -> Docs {
    match msg {
        Msg::Welcome { .. } => docs_of(ed),
        Msg::Update { key, .. } | Msg::Reset { key, .. } => doc_of(ed, key),
        _ => Docs::new(),
    }
}

/// One of the session's documents, put into the open project. `rebase`
/// gives what an earlier state of a workspace becomes with the change in
/// it, so Undo only takes back one's own work.
fn put(ed: &mut Editor, key: &str, state: Option<&Value>, rebase: impl Fn(&Value) -> Value) {
    if !circuit_sync::live::valid_doc_key(key) {
        return;
    }
    let Some(project) = ed.project.as_mut() else { return };
    if key == META {
        match state.map(|s| s["slashCommands"].clone()).filter(|c| c.as_array().is_some_and(|a| !a.is_empty())) {
            Some(commands) => drop(project.meta.data.insert("slashCommands".into(), commands)),
            None => drop(project.meta.data.remove("slashCommands")),
        }
        ed.refresh_define_ctx();
        ed.edited = true;
        return;
    }
    match state.and_then(|s| serde_json::from_value::<Workspace>(s.clone()).ok()) {
        Some(mut ws) => {
            ws.pin_wired_fields();
            // How this person looks at a block stays theirs.
            if let Some(old) = project.workspaces.get(key) {
                for (id, node) in ws.nodes.iter_mut() {
                    node.more = old.nodes.get(id).is_some_and(|n| n.more && n.uid == node.uid);
                }
            }
            let as_ws = |v: &Value| serde_json::from_value::<Workspace>(v.clone()).ok();
            ed.history.take_in(key, &ws, |earlier| serde_json::to_value(earlier).ok().and_then(|v| as_ws(&rebase(&v))).unwrap_or_else(|| earlier.clone()));
            project.workspaces.insert(key.to_string(), ws);
        }
        None => {
            if state.is_none() {
                project.remove_workspace(key);
            }
        }
    }
    // Only this workspace's blocks are worked out again.
    ed.shapes.forget_workspace(key);
    ed.edited = true;
}

/// Shared layout 3 project file relative path in `Welcome.files`.
const V3_PROJECT_REL: &str = ".circuit/project.json";

/// The project's shared metadata file (layout 3 `.circuit/project.json` or
/// legacy `circuit.project.json`), for a guest's copy. Never reads `.env`
/// or `.circuit/local.json`.
fn other_files(root: &std::path::Path) -> BTreeMap<String, String> {
    let mut files = BTreeMap::new();
    let v3 = root.join(circuit_core::project::LOCAL_DIR).join(circuit_core::project::V3_PROJECT_FILE);
    if let Ok(text) = std::fs::read_to_string(&v3) {
        files.insert(V3_PROJECT_REL.to_string(), text);
    } else if let Ok(text) = std::fs::read_to_string(root.join(circuit_core::project::PROJECT_FILE)) {
        files.insert(circuit_core::project::PROJECT_FILE.to_string(), text);
    }
    files
}

/// A text in parts of at most `most` bytes, each cut between two letters
/// (a cut inside a letter of several bytes would spoil it).
fn text_parts(text: &str, most: usize) -> Vec<String> {
    let mut parts = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let mut end = most.min(rest.len());
        while !rest.is_char_boundary(end) {
            end -= 1;
        }
        let (part, after) = rest.split_at(end);
        parts.push(part.to_string());
        rest = after;
    }
    parts
}

/// Whether a project folder is a guest's copy of a session's project.
pub fn is_session_copy(root: &std::path::Path) -> bool {
    root.starts_with(crate::bot::app_data_dir().join("sessions"))
}

/// Where a guest's copy of a session's project lives.
fn guest_folder(invite: &str) -> PathBuf {
    let room: String = invite.rsplit('/').next().unwrap_or_default().split('#').next().unwrap_or_default().chars().filter(|c| c.is_ascii_alphanumeric()).take(24).collect();
    crate::bot::app_data_dir().join("sessions").join(if room.is_empty() { "session".into() } else { room })
}

#[derive(Clone, Debug)]
struct LiveActivity {
    time: String,
    at: Instant,
    entry: ActivityEntry,
}

enum Role {
    Host { side: HostSide, files: BTreeMap<String, String>, invite: Option<String> },
    Guest { side: GuestSide, name: String, folder: PathBuf, welcomed: bool },
}

struct Session {
    wire: Wire,
    role: Role,
    /// `(history.revision(), live_revision)` when the project was last synced.
    seen: Option<(u64, u64)>,
    looked: Instant,
}

#[derive(Default)]
pub struct LiveUi {
    pub open: bool,
    session: Option<Session>,
    name: String,
    relay: String,
    invite: String,
    said: Option<(bool, String)>,
    /// A guest's copy of the session's project, for the app to open.
    pub arrive: Option<PathBuf>,
    /// A guest's session ended: the copy is to be closed.
    ended: bool,
    /// Where each of the others is drawn: their pointer glides there
    /// instead of jumping from one place said to the next.
    drawn: BTreeMap<String, [f32; 2]>,
    /// Where the others are, by their id.
    others: BTreeMap<String, Presence>,
    /// Where this app last said it is, and when.
    here: Option<(Presence, Instant)>,
    /// A guest asked for the bot to be started or stopped: for the app.
    pub power: Option<Power>,
    /// When a guest last requested a bot power change (avoids duplicate host log line).
    guest_power_at: Option<Instant>,
    /// How much of the console the guests have (the host: which line, by
    /// `Editor::log_count`), and the bot's state they were last told.
    told: (u64, String),
    /// Shared chronological activity log for the current session.
    activity: Vec<LiveActivity>,
    /// Optional actor id filter for the activity log (`None` = everyone).
    activity_filter: Option<String>,
    /// Default role granted to newly arriving guests (Host setting, defaults to Viewer).
    default_role: Option<RolePreset>,
    /// Guests whose fine-grained permission matrix is expanded in the Host panel.
    expanded_guests: BTreeSet<String>,
    /// Pending guest access requests awaiting Host approval: `(guest_id, guest_name, request)`.
    pending_requests: Vec<(String, String, PermRequest)>,
    /// Rate-limits outgoing guest access requests.
    last_request_sent: Option<Instant>,
    /// The window, for the wire to wake when something arrives.
    ctx: Option<egui::Context>,
    /// A guest: what came while the session's copy wasn't open yet.
    held: Vec<Event>,
    /// The bot at the host's, as a guest was last told.
    bot: Option<String>,
    /// The host: the profile the guests have, the server list each guest
    /// has (which list, by where it lives; 0: none), and up to when blocks
    /// that ran were passed on.
    told_profile: Option<crate::bot::profile::BotProfile>,
    told_servers: BTreeMap<String, usize>,
    told_ran: Option<Instant>,
    /// A guest: the invitation they came with, and after a dropped
    /// connection, when to try again and the how-manieth time that is.
    came_with: String,
    retry: Option<(Instant, u32)>,
    /// The host's plugins that don't come with the app: id, version, folder.
    plugin_dirs: Vec<(String, String, PathBuf)>,
    /// A guest: the parts of the host's plugins that have arrived, by id.
    plugin_parts: BTreeMap<String, (String, Vec<Option<String>>)>,
    /// A guest: the server list and the profile the host gave, shown again
    /// when the guest's own (empty) read comes in over them.
    given_servers: Option<std::sync::Arc<Vec<crate::bot::servers::Server>>>,
    given_profile: Option<crate::bot::profile::BotProfile>,
}

impl LiveUi {
    pub fn new() -> Self {
        Self::default()
    }

    /// What the wire calls when something arrives: the window draws again.
    fn wake(&self) -> circuit_runner::live_link::Wake {
        let ctx = self.ctx.clone();
        std::sync::Arc::new(move || {
            if let Some(ctx) = &ctx {
                ctx.request_repaint();
            }
        })
    }

    /// Another project is opened (`Some`), or the project is closed: the
    /// session can't go on with it, so it ends (a host's guests are told);
    /// unless it is a guest's copy of the session's project arriving.
    pub fn leave_for(&mut self, opening: Option<&std::path::Path>) {
        let Some(session) = self.session.as_ref() else { return };
        if let (Role::Guest { folder, .. }, Some(dir)) = (&session.role, opening)
            && folder == dir
        {
            return;
        }
        self.end();
    }

    /// Share › Live session…
    /// Populates a realistic offline host session with two guests, role presets,
    /// a pending access request, activity log entries, peer pointers and edit
    /// highlights for deterministic documentation screenshots.
    #[cfg(test)]
    pub(crate) fn populate_demo_for_shots(&mut self, ed: &mut Editor) {
        use circuit_sync::live::Guest;
        let docs = docs_of(ed);
        let mut side = HostSide::new("Alex", VERSION, docs);
        side.guests.insert("g1".into(), Guest { name: "Maya".into(), perms: Perms::editor() });
        side.guests.insert("g2".into(), Guest { name: "Leo".into(), perms: Perms::viewer() });

        self.name = "Alex".into();
        self.open = true;
        self.default_role = Some(RolePreset::Viewer);
        self.session = Some(Session {
            wire: Wire::offline(),
            role: Role::Host {
                side,
                files: BTreeMap::new(),
                invite: Some("xc-live:https://xcrelay.xcrafttm.dev/demo#A1B2-C3D4-E5F6".into()),
            },
            seen: None,
            looked: Instant::now(),
        });
        self.others.clear();
        self.others.insert(
            "g1".into(),
            Presence {
                id: "g1".into(),
                name: "Maya".into(),
                ws: Some("count-command".into()),
                at: Some([760.0, 220.0]),
                selected: vec!["3".into()],
                builder: Some("layout:count-command:3:layout".into()),
            },
        );
        self.others.insert(
            "g2".into(),
            Presence {
                id: "g2".into(),
                name: "Leo".into(),
                ws: Some("count-command".into()),
                at: Some([460.0, 340.0]),
                selected: vec!["2".into()],
                builder: None,
            },
        );
        self.drawn.clear();
        self.drawn.insert("g1".into(), [760.0, 220.0]);
        self.drawn.insert("g2".into(), [460.0, 340.0]);
        self.pending_requests = vec![(
            "g2".into(),
            "Leo".into(),
            PermRequest::Workspace { ws: "count-command".into() },
        )];
        let now = Instant::now();
        self.activity = vec![
            LiveActivity {
                time: "14:22".into(),
                at: now,
                entry: ActivityEntry {
                    who_id: "host".into(),
                    who: "Alex".into(),
                    summary: "Set Maya's role to Editor".into(),
                    ws: None,
                    node: None,
                    builder: None,
                    verb: None,
                },
            },
            LiveActivity {
                time: "14:23".into(),
                at: now,
                entry: ActivityEntry {
                    who_id: "g1".into(),
                    who: "Maya".into(),
                    summary: "Edited Send Message (#3) in Count command".into(),
                    ws: Some("count-command".into()),
                    node: Some("3".into()),
                    builder: Some("layout:count-command:3:layout".into()),
                    verb: Some("edited Layout".into()),
                },
            },
            LiveActivity {
                time: "14:24".into(),
                at: now,
                entry: ActivityEntry {
                    who_id: "g1".into(),
                    who: "Maya".into(),
                    summary: "Updated Slash Commands (/count)".into(),
                    ws: None,
                    node: None,
                    builder: Some("slash".into()),
                    verb: Some("edited".into()),
                },
            },
            LiveActivity {
                time: "14:24".into(),
                at: now,
                entry: ActivityEntry {
                    who_id: "g2".into(),
                    who: "Leo".into(),
                    summary: "Asked to edit blocks in Count command".into(),
                    ws: Some("count-command".into()),
                    node: None,
                    builder: None,
                    verb: None,
                },
            },
        ];

        ed.live_others = vec![
            crate::editor::LiveOther {
                id: "g1".into(),
                name: "Maya".into(),
                color: colour_of("g1"),
                ws: "count-command".into(),
                at: Some([760.0, 220.0]),
                selected: vec!["3".into()],
                builder: Some("layout:count-command:3:layout".into()),
            },
            crate::editor::LiveOther {
                id: "g2".into(),
                name: "Leo".into(),
                color: colour_of("g2"),
                ws: "count-command".into(),
                at: Some([460.0, 340.0]),
                selected: vec!["2".into()],
                builder: None,
            },
        ];
        ed.live_edits.clear();
        ed.live_edits.insert(
            ("count-command".into(), "3".into()),
            LiveEdit { who: "Maya".into(), color: colour_of("g1"), verb: "edited Layout".into(), at: Instant::now() },
        );
    }

    pub fn open(&mut self) {
        self.open = true;
        if self.name.is_empty() {
            self.name = std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_default();
        }
        if self.relay.is_empty() {
            self.relay = PUBLIC_RELAY.into();
        }
    }

    /// The start window's Live session page is picked: a name to begin with.
    pub fn ready_to_join(&mut self) {
        self.open();
        self.open = false;
        self.said = None;
    }

    /// The start window's Live session page, where no project is open: a
    /// name and an invitation. Joined, the session's project opens; when
    /// the session is over, it closes again.
    pub fn join_page(&mut self, ui: &mut egui::Ui, ed: &Editor) {
        self.ctx = Some(ui.ctx().clone());
        let theme = ed.theme.clone();
        let icon = ed.reg.icons.get("user-plus").cloned();
        let waiting = self.session.is_some();
        let (mut join, mut cancel) = (false, false);
        dialog::tab(
            ui,
            &theme,
            dialog::Spec { id: "live-join", title: t!("Join a live session"), subtitle: Some(t!("Work in someone's project with them, while they have it open")), icon: icon.as_deref(), width: 560.0 },
            |ui, part| match part {
                Part::Body => {
                    kit::field(ui, &theme, t!("Your name"), Some(t!("How the others see you.")), |ui| kit::text_input(ui, &mut self.name, "", false));
                    kit::field(ui, &theme, t!("Invitation"), Some(t!("The text the host sent you. It starts with xc-live:")), |ui| kit::text_input(ui, &mut self.invite, "xc-live:…", false));
                    kit::caption(ui, &theme, t!("The host's project opens here for as long as the session lasts. It is saved at the host's, and the bot runs there."));
                    kit::caption(ui, &theme, t!("To host a session yourself, open your project first: Share › Live session…"));
                    ui.add_space(6.0);
                    if waiting {
                        ui.horizontal(|ui| {
                            ui.spinner();
                            ui.label(RichText::new(t!("Joining…")).color(theme.text_muted));
                        });
                    } else if let Some((ok, text)) = &self.said {
                        ui.label(RichText::new(text).color(if *ok { theme.action } else { theme.warning }));
                    }
                }
                Part::Footer => {
                    ui.add_enabled_ui(!waiting && !self.invite.trim().is_empty() && !self.name.trim().is_empty(), |ui| {
                        join = kit::primary_button(ui, &theme, t!("Join")).clicked();
                    });
                    if waiting {
                        cancel = kit::secondary_button(ui, &theme, t!("Cancel")).clicked();
                    }
                }
            },
        );
        if join {
            self.join();
        }
        if cancel {
            self.end();
            self.said = None;
        }
    }

    /// Whether this app is a guest in a session: the bot runs at the host's.
    pub fn is_guest(&self) -> bool {
        matches!(self.session.as_ref().map(|s| &s.role), Some(Role::Guest { .. }))
    }

    /// For a guest: how the bot at the host's stands, as last told.
    pub fn guest_bot(&self) -> Option<crate::bot::BotState> {
        if !self.is_guest() {
            return None;
        }
        Some(match self.bot.as_deref() {
            Some("running") => crate::bot::BotState::Running,
            Some("starting") => crate::bot::BotState::Starting,
            _ => crate::bot::BotState::Stopped,
        })
    }

    /// Whether a guest's session just ended: once, for the app to close
    /// the copy and go back to the start page.
    pub fn take_ended(&mut self) -> bool {
        std::mem::take(&mut self.ended)
    }

    /// What the status bar says, in a session.
    pub fn status(&self) -> Option<String> {
        Some(match &self.session.as_ref()?.role {
            Role::Host { side, .. } => tf!("Live: {count} guests", count = side.guests.len()),
            Role::Guest { side, .. } => tf!("Live: in {name}'s session", name = side.host),
        })
    }

    /// Number of other people currently connected in the session (for the activity bar badge).
    pub fn peer_count(&self) -> usize {
        match self.session.as_ref().map(|s| &s.role) {
            Some(Role::Host { side, .. }) => side.guests.len(),
            Some(Role::Guest { welcomed: true, .. }) => self.others.len().max(1),
            _ => 0,
        }
    }

    /// Detailed hover tooltip for the status bar listing each participant and where they are.
    pub fn status_tooltip(&self, ed: &Editor) -> String {
        let mut lines = vec![t!("Share › Live session…").to_string()];
        match self.session.as_ref().map(|s| &s.role) {
            Some(Role::Host { side, .. }) => {
                for (id, guest) in &side.guests {
                    let loc = describe_location(self.others.get(id), ed.project.as_ref());
                    lines.push(format!("• {} — {loc}", guest.name));
                }
            }
            Some(Role::Guest { side, welcomed: true, .. }) => {
                if self.others.is_empty() {
                    lines.push(format!("• {} ({})", side.host, t!("Host")));
                } else {
                    for p in self.others.values() {
                        let loc = describe_location(Some(p), ed.project.as_ref());
                        lines.push(format!("• {} — {loc}", p.name));
                    }
                }
            }
            _ => {}
        }
        lines.join("\n")
    }

    /// Records an entry in the local activity log, coalescing rapid identical edits.
    fn record_activity(&mut self, entry: ActivityEntry) {
        push_activity(&mut self.activity, entry, Instant::now());
    }

    /// Records entries on the host and broadcasts them to all guests.
    fn record_and_broadcast(&mut self, entries: Vec<ActivityEntry>, wire: &Wire) {
        if entries.is_empty() {
            return;
        }
        for e in &entries {
            self.record_activity(e.clone());
        }
        wire.send(None, serde_json::to_value(Msg::Activity { entries }).unwrap_or_default());
    }

    /// Starts a session for the open project, at `relay`.
    pub fn start(&mut self, ed: &mut Editor) {
        let Some(root) = ed.project.as_ref().map(|p| p.root.clone()) else { return };
        // Saved first: the guests' copies start from the stored files.
        if ed.unsaved_now() {
            ed.save();
        }
        ed.finish_saving();
        let docs = docs_of(ed);
        match Wire::host(&self.relay, self.wake()) {
            Ok(wire) => {
                let mut side = HostSide::new(self.name.trim(), VERSION, docs);
                side.default_perms = Perms::from_preset(self.default_role.unwrap_or(RolePreset::Viewer));
                // The plugins a guest may lack: all but the app's own.
                self.plugin_dirs = ed.reg.plugins.iter().filter(|p| !ed.bundled_plugins.contains(&p.manifest.id) && !ed.optional_plugins.iter().any(|(id, _)| *id == p.manifest.id)).map(|p| (p.manifest.id.clone(), p.manifest.version.clone(), p.dir.clone())).collect();
                side.plugins = self.plugin_dirs.iter().map(|(id, version, _)| (id.clone(), version.clone())).collect();
                self.activity.clear();
                self.activity_filter = None;
                self.guest_power_at = None;
                self.expanded_guests.clear();
                self.pending_requests.clear();
                self.last_request_sent = None;
                self.session = Some(Session { wire, role: Role::Host { side, files: other_files(&root), invite: None }, seen: Some((ed.history.revision(), ed.live_revision)), looked: Instant::now() });
                self.said = None;
            }
            Err(e) => self.said = Some((false, format!("{e:#}"))),
        }
    }

    /// Joins the session an invitation is for.
    pub fn join(&mut self) {
        match Wire::join(&self.invite, self.wake()) {
            Ok(wire) => {
                let folder = guest_folder(&self.invite);
                self.came_with = self.invite.trim().to_string();
                self.retry = None;
                self.plugin_parts.clear();
                self.activity.clear();
                self.activity_filter = None;
                self.guest_power_at = None;
                self.expanded_guests.clear();
                self.pending_requests.clear();
                self.last_request_sent = None;
                self.session = Some(Session { wire, role: Role::Guest { side: GuestSide::new(), name: self.name.trim().to_string(), folder, welcomed: false }, seen: None, looked: Instant::now() });
                self.said = None;
            }
            Err(e) => self.said = Some((false, format!("{e:#}"))),
        }
    }

    /// Ends the session (the host), or leaves it (a guest).
    pub fn end(&mut self) {
        self.retry = None;
        self.ended = self.is_guest();
        self.drawn.clear();
        self.others.clear();
        self.held.clear();
        self.activity.clear();
        self.activity_filter = None;
        self.guest_power_at = None;
        self.expanded_guests.clear();
        self.pending_requests.clear();
        self.last_request_sent = None;
        self.bot = None;
        if self.session.take().is_some() {
            self.said = Some((true, t!("The session is over.").into()));
        }
    }

    /// Every frame: what came over the wire, and what changed here.
    /// A guest's Run or Stop: asked of the host, when the guest may.
    pub fn ask_power(&mut self, ed: &mut Editor, action: Power) {
        let Some(Session { wire, role: Role::Guest { side, .. }, .. }) = self.session.as_ref() else { return };
        if side.paused {
            ed.log(Level::Warn, t!("Editing is paused by the host."));
        } else if side.perms.power {
            wire.send(None, serde_json::to_value(Msg::Power { action }).unwrap_or_default());
        } else {
            ed.log(Level::Warn, t!("The bot runs at the session's host: only they can start it."));
        }
    }

    /// `bot` is how the bot stands here: `stopped`, `starting` or `running`.
    pub fn poll(&mut self, ed: &mut Editor, ctx: &egui::Context, bot: &str) {
        self.ctx = Some(ctx.clone());
        ed.live_perms = self.session.as_ref().map(|s| match &s.role {
            Role::Host { .. } => None,
            Role::Guest { side, .. } => Some(side.perms.clone()),
        });
        ed.live_paused = matches!(self.session.as_ref().map(|s| &s.role), Some(Role::Guest { side, .. }) if side.paused);
        if self.session.is_none() {
            if !ed.live_others.is_empty() {
                ed.live_others.clear();
            }
            if !ed.live_edits.is_empty() {
                ed.live_edits.clear();
            }
            ed.live_perm_request = None;
            return;
        }
        let wake = self.wake();
        let Some(mut session) = self.session.take() else { return };
        // After a dropped connection: back in with the same invitation.
        if let Some((when, tries)) = self.retry
            && Instant::now() >= when
        {
            if let Ok(wire) = Wire::join(&self.came_with, wake) {
                session.wire = wire;
            }
            // Under way: the next word from the wire decides what follows.
            self.retry = Some((Instant::now() + Duration::from_secs(3600), tries));
        }
        let mut over: Option<String> = None;
        // Everything here was sent already: then what arrives now, put into
        // the project, needn't be looked at again to find nothing new (the
        // whole project, made into documents).
        let all_sent = session.seen == Some((ed.history.revision(), ed.live_revision));
        let mut own_on_top = false;
        let mut events = std::mem::take(&mut self.held);
        events.extend(session.wire.events());
        let mut events = events.into_iter();
        while let Some(event) = events.next() {
            // A guest's changes only ever go into the session's copy: until
            // it is open (it opens after the welcome), they wait.
            if let Role::Guest { welcomed: true, folder, .. } = &session.role
                && matches!(event, Event::From { .. })
                && !ed.project.as_ref().is_some_and(|p| p.root == *folder)
            {
                self.held.push(event);
                self.held.extend(events);
                if self.held.len() > 20_000 {
                    over = Some(t!("The session's project couldn't be opened.").into());
                }
                break;
            }
            match (&mut session.role, event) {
                (Role::Host { invite, .. }, Event::Opened { invite: text }) => *invite = Some(text),
                // The connection dropped: the relay keeps the room a minute,
                // and the wire takes it back; the guests then say hello again.
                (Role::Host { .. }, Event::Away { why }) => {
                    ed.log(Level::Warn, tf!("The connection to the relay dropped ({why}). Getting the session back…", why = why));
                    self.said = Some((false, t!("The connection dropped. Getting the session back…").into()));
                }
                (Role::Host { .. }, Event::Back) => {
                    ed.log(Level::Success, t!("The session is back."));
                    self.said = Some((true, t!("The session is back.").into()));
                }
                (Role::Guest { .. }, Event::HostAway) => {
                    self.said = Some((false, t!("The host's connection dropped. Waiting for them…").into()));
                    ed.log(Level::Warn, t!("The host's connection dropped. Waiting for them…"));
                }
                (_, Event::Trouble { why }) => ed.log(Level::Warn, tf!("Something couldn't be sent to the session: {why}", why = why)),
                (Role::Host { side, .. }, Event::Peer { id, on: false }) => {
                    let left_name = side.guests.get(&id).map(|g| g.name.clone());
                    if let Some(name) = &left_name {
                        ed.log(Level::Info, tf!("{name} left the session", name = name));
                    }
                    for (to, msg) in side.left(&id) {
                        session.wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap_or_default());
                    }
                    self.others.remove(&id);
                    self.expanded_guests.remove(&id);
                    self.pending_requests.retain(|(gid, _, _)| gid != &id);
                    if let Some(name) = left_name {
                        let entry = ActivityEntry {
                            who_id: id,
                            who: name,
                            summary: t!("Left the session").into(),
                            ws: None,
                            node: None,
                            builder: None,
                            verb: None,
                        };
                        self.record_and_broadcast(vec![entry], &session.wire);
                    }
                }
                (Role::Host { side, files, .. }, Event::From { id, data }) => {
                    let Ok(msg) = serde_json::from_value::<Msg>(data) else { continue };
                    let arriving = matches!(msg, Msg::Hello { .. });
                    let turn = side.receive(&id, msg, files);
                    for (to, msg) in turn.send {
                        session.wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap_or_default());
                    }
                    let mut activity_out: Vec<ActivityEntry> = Vec::new();
                    let actor = turn.actor.clone().unwrap_or_else(|| {
                        let name = side.guests.get(&id).map(|g| g.name.clone()).unwrap_or_else(|| "Guest".into());
                        (id.clone(), name)
                    });
                    for (key, before, after) in turn.changed {
                        let entries = summarize_doc_change(&key, before.as_ref(), after.as_ref(), &ed.reg, &actor.0, &actor.1);
                        apply_live_edit_highlights(ed, &entries, None);
                        activity_out.extend(entries);
                        // An earlier state gets the guest's change too.
                        let (before, after2) = (before.clone(), after.clone());
                        put(ed, &key, after.as_ref(), move |earlier| match (&before, &after2) {
                            (Some(b), Some(a)) => json::workspace_numbered(Some(b), earlier, a, &|_| Some(Side::Theirs), Side::Theirs).value,
                            _ => earlier.clone(),
                        });
                    }
                    if arriving && let Some(guest) = side.guests.get(&id) {
                        let guest_name = guest.name.clone();
                        ed.log(Level::Info, tf!("{name} joined the session", name = guest_name));
                        // Send recent activity catch-up (with `verb: None` so old edits don't flash on canvas).
                        if !self.activity.is_empty() {
                            let start = self.activity.len().saturating_sub(50);
                            let catchup: Vec<ActivityEntry> = self.activity[start..]
                                .iter()
                                .map(|a| ActivityEntry { verb: None, ..a.entry.clone() })
                                .collect();
                            session.wire.send(Some(&id), serde_json::to_value(Msg::Activity { entries: catchup }).unwrap_or_default());
                        }
                        activity_out.push(ActivityEntry {
                            who_id: id.clone(),
                            who: guest_name,
                            summary: t!("Joined the session").into(),
                            ws: None,
                            node: None,
                            builder: None,
                            verb: None,
                        });
                        // The plugins the guest may lack follow, in parts.
                        for (plugin, version, dir) in &self.plugin_dirs {
                            match pack_plugin(dir) {
                                Some(text) => {
                                    let parts = text_parts(&text, 120_000);
                                    for (part, text) in parts.iter().enumerate() {
                                        session.wire.send(Some(&id), serde_json::to_value(Msg::Plugin { id: plugin.clone(), version: version.clone(), part, parts: parts.len(), text: text.clone() }).unwrap_or_default());
                                    }
                                }
                                None => ed.log(Level::Warn, tf!("The plugin {plugin} is too big to pass on to guests: they see its blocks as unknown.", plugin = plugin)),
                            }
                        }
                        // The newcomer learns where everyone is, and how the bot stands.
                        self.here = None;
                        self.told.1.clear();
                        self.told_profile = None;
                    }
                    if let Some(here) = turn.presence {
                        self.others.insert(here.id.clone(), here);
                    }
                    if let Some(action) = turn.power {
                        self.power = Some(action);
                        self.guest_power_at = Some(Instant::now());
                        activity_out.push(ActivityEntry {
                            who_id: actor.0.clone(),
                            who: actor.1.clone(),
                            summary: if action == Power::Start { t!("Started the bot") } else { t!("Stopped the bot") }.into(),
                            ws: None,
                            node: None,
                            builder: None,
                            verb: None,
                        });
                    }
                    if let Some(notice) = turn.notice {
                        ed.log(Level::Info, notice);
                    }
                    if let Some((gid, gname, req)) = turn.perm_request {
                        let text = describe_request(&gname, &req, ed.project.as_ref());
                        self.pending_requests.retain(|(existing, _, _)| existing != &gid);
                        self.pending_requests.push((gid, gname, req));
                        ed.notes.push((Level::Info, text.clone()));
                        ed.log(Level::Info, text);
                    }
                    self.record_and_broadcast(activity_out, &session.wire);
                }
                (Role::Guest { name, side, welcomed, .. }, Event::Joined) => {
                    let hello = if *welcomed { side.hello_again(name, VERSION) } else { GuestSide::hello(name, VERSION) };
                    session.wire.send(None, serde_json::to_value(hello).unwrap_or_default());
                }
                (Role::Guest { side, folder, welcomed, .. }, Event::From { data, .. }) => {
                    let Ok(msg) = serde_json::from_value::<Msg>(data) else { continue };
                    let now = if *welcomed { docs_for(ed, &msg) } else { Docs::new() };
                    let turn = side.receive(msg, &now);
                    if let Some(why) = turn.refused {
                        over = Some(why);
                        continue;
                    }
                    if turn.back {
                        self.retry = None;
                        // What changed here while away is looked at again, and sent.
                        session.seen = None;
                        self.said = Some((true, t!("Back in the session.").into()));
                        ed.log(Level::Success, t!("Back in the session."));
                    }
                    if let Some((_, files, docs)) = turn.welcome {
                        // The copy to work in: written as a project, then opened.
                        match write_copy(folder, &files, &docs) {
                            Ok(()) => {
                                self.arrive = Some(folder.clone());
                                *welcomed = true;
                                session.seen = None;
                            }
                            Err(e) => over = Some(format!("{e:#}")),
                        }
                        continue;
                    }
                    for a in turn.apply {
                        // Kept changes of one's own on top: those go out again.
                        own_on_top |= a.local != a.after;
                        let (before, after) = (a.before.clone(), a.after.clone());
                        put(ed, &a.key, a.local.as_ref(), move |earlier| match (&before, &after) {
                            (Some(b), Some(n)) => json::workspace_numbered(Some(b), earlier, n, &|_| Some(Side::Theirs), Side::Theirs).value,
                            _ => earlier.clone(),
                        });
                    }
                    if !turn.activity.is_empty() {
                        let my_id = side.my_id.clone();
                        apply_live_edit_highlights(ed, &turn.activity, (!my_id.is_empty()).then_some(my_id.as_str()));
                        for entry in turn.activity {
                            self.record_activity(entry);
                        }
                    }
                    if turn.perms_changed {
                        let msg = if side.paused {
                            tf!("{host} paused editing in this session.", host = side.host)
                        } else {
                            tf!("{host} updated your role: {role}", host = side.host, role = role_name(side.perms.preset()))
                        };
                        ed.notes.push((Level::Info, msg.clone()));
                        ed.log(Level::Info, msg);
                    }
                    if let Some(notice) = turn.notice {
                        ed.log(Level::Warn, notice.clone());
                        self.said = Some((false, notice));
                    }
                    if let Some(here) = turn.presence {
                        self.others.insert(here.id.clone(), here);
                    }
                    if let Some(id) = turn.gone {
                        self.others.remove(&id);
                    }
                    for (level, text) in turn.console {
                        ed.log(level_of(&level), text);
                    }
                    if let Some(state) = turn.bot {
                        self.bot = Some(state);
                    }
                    for msg in turn.show {
                        match msg {
                            Msg::Profile { name, picture } => {
                                // The picture goes beside the copy, as a file to show.
                                let file = picture.and_then(|p| base64::Engine::decode(&base64::engine::general_purpose::STANDARD, p).ok()).filter(|b| b.len() <= 2_000_000).and_then(|bytes| {
                                    let path = folder.join(".circuit").join("bot-picture.png");
                                    std::fs::create_dir_all(path.parent()?).ok()?;
                                    std::fs::write(&path, bytes).ok()?;
                                    Some(path)
                                });
                                self.given_profile = Some(crate::bot::profile::BotProfile { name, avatar: file });
                            }
                            Msg::Servers { servers } => {
                                self.given_servers = serde_json::from_value::<Vec<crate::bot::servers::Server>>(servers).ok().filter(|l| !l.is_empty()).map(std::sync::Arc::new);
                                if self.given_servers.is_none() {
                                    ed.servers.shown = None;
                                }
                            }
                            Msg::Ran { blocks } => {
                                for (ws, node, error, ms) in blocks {
                                    let now = Instant::now();
                                    ed.activity.insert((ws, node), crate::bot::Activity { at: now, error, ms: ms.map(|ms| (ms, now)) });
                                }
                            }
                            Msg::Values { values } => {
                                for (ws, node, pin, value) in values {
                                    ed.wire_values.insert((ws, node, pin), (value, Instant::now()));
                                }
                            }
                            Msg::Plugin { id, version, part, parts, text } => {
                                const MAX_PLUGIN_TEXT: usize = 16 * 1024 * 1024;
                                if parts == 0 || parts > 200 || part >= parts || text.len() > MAX_PLUGIN_TEXT {
                                    continue;
                                }
                                let entry = self.plugin_parts.entry(id.clone()).or_insert_with(|| (version.clone(), vec![None; parts]));
                                if entry.1.len() != parts {
                                    *entry = (version.clone(), vec![None; parts]);
                                }
                                entry.1[part] = Some(text);
                                let total: usize = entry.1.iter().filter_map(|p| p.as_ref().map(String::len)).sum();
                                if total > MAX_PLUGIN_TEXT {
                                    self.plugin_parts.remove(&id);
                                    continue;
                                }
                                if entry.1.iter().all(Option::is_some) {
                                    let (version, pieces) = self.plugin_parts.remove(&id).unwrap_or_default();
                                    let text: String = pieces.into_iter().flatten().collect();
                                    // One this app has the same version of is used as it is.
                                    let have = ed.reg.plugins.iter().any(|p| p.manifest.id == id && p.manifest.version == version && !p.dir.starts_with(&*folder));
                                    if !have && unpack_plugin(folder, &id, &text).is_ok() {
                                        // Someone else's code: the app asks before it loads.
                                        ed.reload_plugins();
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                // A guest whose connection dropped tries to get back in,
                // for a while; a session that is over is over.
                (Role::Guest { welcomed, .. }, Event::Closed { why }) if *welcomed && !why.is_empty() && !why.contains("isn't open") && self.retry.is_none_or(|(_, tries)| tries < 40) => {
                    let tries = self.retry.map_or(0, |(_, tries)| tries);
                    self.retry = Some((Instant::now() + Duration::from_secs(3), tries + 1));
                    self.said = Some((false, t!("The connection dropped. Trying to get back in…").into()));
                }
                (_, Event::Closed { why }) => over = Some(why),
                _ => {}
            }
        }
        if all_sent && !own_on_top && session.seen.is_some() {
            session.seen = Some((ed.history.revision(), ed.live_revision));
        }
        if let Some(why) = over {
            self.ended = matches!(session.role, Role::Guest { .. });
            self.retry = None;
            self.held.clear();
            self.drawn.clear();
            self.others.clear();
            self.activity.clear();
            self.activity_filter = None;
            self.guest_power_at = None;
            self.expanded_guests.clear();
            self.pending_requests.clear();
            self.last_request_sent = None;
            ed.live_others.clear();
            ed.live_edits.clear();
            ed.live_perms = None;
            ed.live_paused = false;
            ed.live_perm_request = None;
            self.bot = None;
            self.given_servers = None;
            self.given_profile = None;
            self.told_servers.clear();
            self.told_profile = None;
            let text = if why.is_empty() { t!("The session is over.").to_string() } else { tf!("The session is over: {why}", why = why) };
            ed.log(Level::Info, text.clone());
            self.said = Some((why.is_empty(), text));
            return;
        }
        // What changed here goes out: looked at when the project's revision
        // (or a live-syncing builder) moved, a few times a second at most.
        let revision = (ed.history.revision(), ed.live_revision);
        let typed = ed.edited && ctx.input(|i| i.events.iter().any(|e| !matches!(e, egui::Event::PointerMoved(_) | egui::Event::MouseMoved(_))));
        let ready = match &session.role {
            // Not while the connection is away: nothing would arrive.
            Role::Guest { welcomed, folder, .. } => *welcomed && self.retry.is_none() && ed.project.as_ref().is_some_and(|p| p.root == *folder),
            Role::Host { .. } => true,
        };
        // Forward a guest's queued "Request edit access" click to the host (rate-limited).
        if let Some(request) = ed.live_perm_request.take()
            && let Role::Guest { side, .. } = &session.role
            && ready
            && !side.paused
        {
            if self.last_request_sent.is_none_or(|t| t.elapsed() >= Duration::from_secs(5)) {
                session.wire.send(None, serde_json::to_value(Msg::RequestPerms { request }).unwrap_or_default());
                self.last_request_sent = Some(Instant::now());
                ed.notes.push((Level::Info, t!("Asked the host for edit access.").into()));
            } else {
                ed.notes.push((Level::Info, t!("Already asked the host — waiting for their reply.").into()));
            }
        }
        if ready && (session.seen != Some(revision) || typed) && session.looked.elapsed() > Duration::from_millis(200) {
            session.seen = Some(revision);
            session.looked = Instant::now();
            let docs = docs_of(ed);
            let mut host_entries: Vec<ActivityEntry> = Vec::new();
            match &mut session.role {
                Role::Host { side, .. } => {
                    let host_name = side.name().to_string();
                    let (send, diffs) = side.local_diff(&docs);
                    for (to, msg) in send {
                        session.wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap_or_default());
                    }
                    for (key, before, after) in diffs {
                        host_entries.extend(summarize_doc_change(&key, before.as_ref(), after.as_ref(), &ed.reg, "host", &host_name));
                    }
                }
                Role::Guest { side, .. } => {
                    for msg in side.local(&docs) {
                        session.wire.send(None, serde_json::to_value(&msg).unwrap_or_default());
                    }
                }
            }
            if !host_entries.is_empty() {
                self.record_and_broadcast(host_entries, &session.wire);
            }
        }
        // Where this one is, for the others: said when it changed, twenty times
        // a second at most (including which builder tab is currently focused).
        if ready {
            let builder = ed.active_builder.clone();
            let builder_target = builder.as_deref().and_then(crate::builders::parse_live_key);
            let ws = match &builder_target {
                Some(LiveBuilderTarget::Block { ws, .. }) if ed.project.as_ref().is_some_and(|p| p.workspaces.contains_key(ws)) => Some(ws.clone()),
                _ => ed.active_workspace.clone().filter(|k| ed.project.as_ref().is_some_and(|p| p.workspaces.contains_key(k))),
            };
            let at = if builder.is_some() {
                None
            } else {
                ws.as_ref().and_then(|k| ed.views.get(k)).and_then(|v| v.pointer).map(|p| [p.x.round(), p.y.round()])
            };
            let mut selected: Vec<String> = match (&builder_target, &ed.selected, &ws) {
                (Some(LiveBuilderTarget::Block { node, .. }), _, _) => vec![node.clone()],
                (_, Some((k, id)), Some(ws)) if k == ws => ed.multi.iter().cloned().chain([id.clone()]).collect::<BTreeSet<String>>().into_iter().collect(),
                _ => Vec::new(),
            };
            selected.truncate(200);
            let here = Presence { ws, at, selected, builder, ..Default::default() };
            if self.here.as_ref().is_none_or(|(last, when)| *last != here && when.elapsed() > Duration::from_millis(50)) {
                match &session.role {
                    Role::Host { side, .. } => {
                        for (to, msg) in side.presence(here.clone()) {
                            session.wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap_or_default());
                        }
                    }
                    Role::Guest { .. } => session.wire.send(None, serde_json::to_value(Msg::Presence(here.clone())).unwrap_or_default()),
                }
                self.here = Some((here, Instant::now()));
            }
        }
        // The host passes on what the bot wrote, and whether it runs.
        if let Role::Host { side, .. } = &session.role
            && !side.guests.is_empty()
        {
            // Counted by every line ever written, not by place in the
            // Console: it drops its oldest lines now and then. Skip MCP agent
            // audit lines and scrub project secrets before forwarding.
            let new = (ed.log_count.saturating_sub(self.told.0) as usize).min(ed.log.len());
            let token_env = ed.token_env();
            let secrets: Vec<String> = ed
                .project
                .as_ref()
                .map(|p| {
                    let mut list: Vec<String> = crate::bot::settings::secret_keys(ed)
                        .into_iter()
                        .filter_map(|(k, _)| circuit_runner::secrets::get_bot(&p.root, token_env, &k))
                        .chain(circuit_runner::secrets::all_env_values(&p.root))
                        .collect();
                    list.sort_by_key(|v| std::cmp::Reverse(v.len()));
                    list.dedup();
                    list
                })
                .unwrap_or_default();
            let batch = &ed.log[ed.log.len() - new..];
            let take = batch.len().min(100);
            let lines: Vec<(String, String)> = batch[..take]
                .iter()
                .filter(|l| l.level != Level::Mcp)
                .map(|l| {
                    let mut text = l.text.clone();
                    circuit_runner::protocol::hide_in(&mut text, &secrets);
                    (level_name(l.level).to_string(), text)
                })
                .collect();
            self.told.0 = ed.log_count - (new - take) as u64;
            if !lines.is_empty() {
                session.wire.send(None, serde_json::to_value(Msg::Console { lines }).unwrap_or_default());
            }
            if self.told.1 != bot {
                let prev = std::mem::replace(&mut self.told.1, bot.to_string());
                session.wire.send(None, serde_json::to_value(Msg::Bot { state: bot.to_string() }).unwrap_or_default());
                let recent_guest = self.guest_power_at.is_some_and(|t| t.elapsed() < Duration::from_secs(2));
                if !prev.is_empty() && !recent_guest {
                    let verb = match (prev.as_str(), bot) {
                        ("stopped", "starting" | "running") => Some(t!("Started the bot")),
                        ("starting" | "running", "stopped") => Some(t!("Stopped the bot")),
                        _ => None,
                    };
                    if let Some(summary) = verb {
                        let entry = ActivityEntry {
                            who_id: "host".into(),
                            who: side.name().to_string(),
                            summary: summary.into(),
                            ws: None,
                            node: None,
                            builder: None,
                            verb: None,
                        };
                        self.record_and_broadcast(vec![entry], &session.wire);
                    }
                }
            }
        } else if matches!(session.role, Role::Host { .. }) {
            // Nobody to tell: what was written before a guest came stays here.
            self.told = (ed.log_count, String::new());
        }
        // The host passes on what it read with the bot's token, and what
        // the bot just did; a guest shows what it was given.
        match &session.role {
            Role::Host { side, .. } if !side.guests.is_empty() => {
                if self.told_profile != ed.bot_profile.shown
                    && let Some(profile) = ed.bot_profile.shown.clone()
                {
                    let picture = profile.avatar.as_ref().and_then(|p| std::fs::read(p).ok()).filter(|b| b.len() <= 150_000).map(|b| base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b));
                    session.wire.send(None, serde_json::to_value(Msg::Profile { name: profile.name.clone(), picture }).unwrap_or_default());
                    self.told_profile = Some(profile);
                }
                self.told_servers.retain(|id, _| side.guests.contains_key(id));
                for (id, guest) in &side.guests {
                    let list = ed.servers.shown.as_ref().filter(|_| guest.perms.servers);
                    let which = list.map_or(0, |l| std::sync::Arc::as_ptr(l) as usize);
                    if self.told_servers.get(id).copied().unwrap_or(0) != which {
                        self.told_servers.insert(id.clone(), which);
                        let servers = list.map(|l| serde_json::to_value(&**l).unwrap_or_default()).unwrap_or_else(|| serde_json::json!([]));
                        session.wire.send(Some(id), serde_json::to_value(Msg::Servers { servers }).unwrap_or_default());
                    }
                }
                // Blocks that ran since the last look, and the values on
                // their wires for those who may see them.
                let since = self.told_ran.unwrap_or_else(Instant::now);
                let now = Instant::now();
                let blocks: Vec<(String, String, Option<String>, Option<f64>)> = ed.activity.iter().filter(|(_, a)| a.at > since && a.at <= now).map(|((ws, node), a)| (ws.clone(), node.clone(), a.error.clone(), a.ms.map(|(ms, _)| ms))).collect();
                if !blocks.is_empty() {
                    session.wire.send(None, serde_json::to_value(Msg::Ran { blocks }).unwrap_or_default());
                }
                let values: Vec<(String, String, String, String)> = ed.wire_values.iter().filter(|(_, (_, at))| *at > since && *at <= now).map(|((ws, node, pin), (value, _))| (ws.clone(), node.clone(), pin.clone(), value.chars().take(2000).collect())).take(500).collect();
                if !values.is_empty() {
                    for (id, _) in side.guests.iter().filter(|(_, g)| g.perms.values) {
                        session.wire.send(Some(id), serde_json::to_value(Msg::Values { values: values.clone() }).unwrap_or_default());
                    }
                }
                self.told_ran = Some(now);
            }
            Role::Host { .. } => self.told_ran = Some(Instant::now()),
            Role::Guest { .. } => {
                if let Some(list) = &self.given_servers
                    && !ed.servers.busy()
                    && !ed.servers.shown.as_ref().is_some_and(|s| std::sync::Arc::ptr_eq(s, list))
                {
                    ed.servers.show(list.clone());
                }
                if let Some(profile) = &self.given_profile
                    && !ed.bot_profile.busy()
                    && ed.bot_profile.shown.as_ref() != Some(profile)
                {
                    ed.bot_profile.show(profile.clone());
                }
            }
        }
        // Each pointer glides towards where its owner last said it is: a
        // share of the way every frame, so it moves evenly between the few
        // places a second that come over the wire.
        let step = (ctx.input(|i| i.stable_dt).min(0.1) * 14.0).clamp(0.05, 1.0);
        let mut moving = false;
        self.drawn.retain(|id, _| self.others.get(id).is_some_and(|o| o.at.is_some()));
        for (id, other) in &self.others {
            let Some(to) = other.at else { continue };
            let at = self.drawn.entry(id.clone()).or_insert(to);
            let (dx, dy) = (to[0] - at[0], to[1] - at[1]);
            // Far away (another part of the canvas): there at once.
            if dx.abs() + dy.abs() > 1500.0 || dx.abs() + dy.abs() < 0.5 {
                *at = to;
            } else {
                *at = [at[0] + dx * step, at[1] + dy * step];
                moving = true;
            }
        }
        ed.live_others = self
            .others
            .iter()
            .filter(|(_, o)| o.ws.is_some() || o.builder.is_some())
            .map(|(id, o)| crate::editor::LiveOther {
                id: o.id.clone(),
                name: o.name.clone(),
                color: colour_of(&o.id),
                ws: o.ws.clone().unwrap_or_default(),
                at: self.drawn.get(id).copied(),
                selected: o.selected.clone(),
                builder: o.builder.clone(),
            })
            .collect();
        // Refresh live_perms and live_paused in case guest perms changed during this poll.
        ed.live_perms = Some(match &session.role {
            Role::Host { .. } => None,
            Role::Guest { side, .. } => Some(side.perms.clone()),
        });
        ed.live_paused = matches!(&session.role, Role::Guest { side, .. } if side.paused);
        let seen_now = session.seen;
        self.session = Some(session);
        // What arrives wakes the window itself (see `wake`): drawn again
        // only while a pointer glides, a change waits to go out, or a
        // reconnection is due.
        if moving {
            ctx.request_repaint();
        } else if seen_now != Some((ed.history.revision(), ed.live_revision)) {
            ctx.request_repaint_after(Duration::from_millis(200));
        } else if let Some((when, _)) = self.retry {
            ctx.request_repaint_after(when.saturating_duration_since(Instant::now()));
        } else {
            // Now and then all the same: the console and the bot's state
            // are passed on from here.
            ctx.request_repaint_after(Duration::from_secs(1));
        }
    }

    pub fn tab(&mut self, ui: &mut egui::Ui, ed: &mut Editor) {
        if !self.open {
            return;
        }
        let theme = ed.theme.clone();
        let icons = ed.reg.icons.clone();
        let icon = icons.get("user-plus").cloned();
        let has_project = ed.project.is_some();
        let workspaces: Vec<(String, String)> = ed.project.as_ref().map(|p| p.workspaces.iter().map(|(k, w)| (k.clone(), w.name.clone())).collect()).unwrap_or_default();
        let (mut start, mut join, mut end, mut close) = (false, false, false, false);
        let mut allow: Vec<(String, Perms)> = Vec::new();
        let mut kick: Option<String> = None;
        let mut jump: Option<JumpTarget> = None;
        let mut clear_activity = false;
        let mut set_default_role: Option<RolePreset> = None;
        let mut set_locked: Option<bool> = None;
        let mut set_paused: Option<bool> = None;
        let mut bulk_role: Option<RolePreset> = None;
        let mut approve_req: Option<(String, String, PermRequest)> = None;
        let mut dismiss_req: Option<String> = None;
        let mut guest_req_editor = false;
        let my_here = self.here.as_ref().map(|(p, _)| p.clone());
        let project_ref = ed.project.as_ref();
        dialog::tab(
            ui,
            &theme,
            dialog::Spec { id: "live", title: t!("Live session"), subtitle: Some(t!("Work in one project together, at the same time")), icon: icon.as_deref(), width: 640.0 },
            |ui, part| match part {
                Part::Body => {
                    let active_session = match self.session.as_ref().map(|s| &s.role) {
                        None => {
                            kit::note(
                                ui,
                                &icons,
                                &theme,
                                "info",
                                t!("How it works"),
                                t!("One person hosts: the project is theirs, it is saved on their computer, and the bot runs there. Guests see every change as it happens and may change what the host lets them. Everything between you is sealed; the relay in the middle only passes it on."),
                            );
                            ui.add_space(8.0);
                            kit::field(ui, &theme, t!("Your name"), Some(t!("How the others see you.")), |ui| kit::text_input(ui, &mut self.name, "", false));
                            ui.add_space(6.0);
                            kit::section(ui, &theme, t!("Host a session"));
                            kit::field(ui, &theme, t!("Relay"), Some(t!("Where the session meets: the public relay, or your own host's address.")), |ui| kit::text_input(ui, &mut self.relay, PUBLIC_RELAY, false));
                            let mut def = self.default_role.unwrap_or(RolePreset::Viewer);
                            kit::field(ui, &theme, t!("New guests join as"), Some(t!("You can change each person's role at any time.")), |ui| {
                                role_dropdown(ui, ui.scope_id().with("live-default-role-pre"), &mut def, false)
                            });
                            self.default_role = Some(def);
                            ui.add_enabled_ui(has_project && !self.name.trim().is_empty(), |ui| {
                                start = kit::primary_button(ui, &theme, t!("Start a session for this project")).clicked();
                            });
                            ui.add_space(10.0);
                            kit::section(ui, &theme, t!("Join a session"));
                            kit::field(ui, &theme, t!("Invitation"), Some(t!("The text the host sent you. It starts with xc-live:")), |ui| kit::text_input(ui, &mut self.invite, "xc-live:…", false));
                            ui.add_enabled_ui(!self.invite.trim().is_empty() && !self.name.trim().is_empty(), |ui| {
                                join = kit::secondary_button(ui, &theme, t!("Join")).clicked();
                            });
                            false
                        }
                        Some(Role::Host { side, invite, .. }) => {
                            kit::section(ui, &theme, t!("Invitation"));
                            match invite {
                                Some(invite) => {
                                    ui.label(t!("Send this to the people you want in. Whoever has it can join, so only give it to them."));
                                    ui.horizontal(|ui| {
                                        let short: String = invite.chars().take(54).collect();
                                        ui.label(RichText::new(format!("{short}…")).monospace().size(11.5).color(theme.text_muted));
                                        if kit::secondary_button(ui, &theme, t!("Copy")).clicked() {
                                            ui.ctx().copy_text(invite.clone());
                                        }
                                    });
                                }
                                None => {
                                    ui.horizontal(|ui| {
                                        ui.spinner();
                                        ui.label(RichText::new(t!("Opening the session…")).color(theme.text_muted));
                                    });
                                }
                            }
                            ui.add_space(8.0);
                            kit::section(ui, &theme, t!("Session access"));
                            egui::Frame::new()
                                .fill(theme.panel_header)
                                .stroke(Stroke::new(1.0, theme.line))
                                .corner_radius(7)
                                .inner_margin(egui::Margin::same(8))
                                .show(ui, |ui| {
                                    ui.set_width(ui.available_width());
                                    ui.horizontal_wrapped(|ui| {
                                        ui.label(RichText::new(t!("New guests join as")).size(12.0).color(theme.text_muted));
                                        let cur_def = side.default_perms.preset();
                                        let mut picked = if cur_def == RolePreset::Custom { RolePreset::Viewer } else { cur_def };
                                        if role_dropdown(ui, ui.scope_id().with("live-default-role-active"), &mut picked, false) {
                                            set_default_role = Some(picked);
                                        }
                                    });
                                    ui.add_space(4.0);
                                    ui.horizontal_wrapped(|ui| {
                                        let mut locked = side.locked;
                                        if kit::checkbox(ui, &theme, &mut locked, t!("Lock session"))
                                            .on_hover_text(t!("Stops new people from joining. Guests already in the session can still reconnect."))
                                            .changed()
                                        {
                                            set_locked = Some(locked);
                                        }
                                        let mut paused = side.paused;
                                        if kit::checkbox(ui, &theme, &mut paused, t!("Pause guest edits"))
                                            .on_hover_text(t!("Temporarily switches every guest to view-only without changing their roles."))
                                            .changed()
                                        {
                                            set_paused = Some(paused);
                                        }
                                    });
                                });
                            if !self.pending_requests.is_empty() {
                                ui.add_space(8.0);
                                egui::Frame::new()
                                    .fill(crate::ui::theme::with_alpha(theme.warning, 22))
                                    .stroke(Stroke::new(1.0, crate::ui::theme::with_alpha(theme.warning, 130)))
                                    .corner_radius(7)
                                    .inner_margin(egui::Margin::same(8))
                                    .show(ui, |ui| {
                                        ui.set_width(ui.available_width());
                                        ui.label(RichText::new(t!("Access requests")).font(crate::ui::fonts::semibold(ui.ctx(), 12.0)).color(theme.warning));
                                        ui.add_space(4.0);
                                        for (gid, gname, req) in &self.pending_requests {
                                            ui.horizontal_wrapped(|ui| {
                                                let (dot, _) = ui.allocate_exact_size(vec2(8.0, 8.0), egui::Sense::hover());
                                                ui.painter().circle_filled(dot.center(), 3.6, colour_of(gid));
                                                ui.label(RichText::new(describe_request(gname, req, project_ref)).size(12.0).color(theme.text));
                                                if kit::primary_button(ui, &theme, t!("Approve")).clicked() {
                                                    approve_req = Some((gid.clone(), gname.clone(), req.clone()));
                                                }
                                                if kit::secondary_button(ui, &theme, t!("Dismiss")).clicked() {
                                                    dismiss_req = Some(gid.clone());
                                                }
                                            });
                                        }
                                    });
                            }
                            ui.add_space(8.0);
                            ui.horizontal(|ui| {
                                ui.label(RichText::new(t!("People here")).font(crate::ui::fonts::semibold(ui.ctx(), 13.0)).color(theme.text));
                                if side.guests.len() >= 2 {
                                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                        if kit::link(ui, &theme, t!("All Editor"), FontId::proportional(11.5)).clicked() {
                                            bulk_role = Some(RolePreset::Editor);
                                        }
                                        ui.label(RichText::new("·").size(11.5).color(theme.text_muted));
                                        if kit::link(ui, &theme, t!("All Viewer"), FontId::proportional(11.5)).clicked() {
                                            bulk_role = Some(RolePreset::Viewer);
                                        }
                                    });
                                }
                            });
                            ui.add_space(4.0);
                            // The host (you) at top.
                            person_row(ui, &theme, "host", side.name(), Some(t!("You")), my_here.as_ref(), project_ref, false, &mut jump);
                            if side.guests.is_empty() {
                                ui.add_space(2.0);
                                ui.label(RichText::new(t!("Nobody else is here yet.")).size(12.0).color(theme.text_muted));
                            }
                            for (id, guest) in &side.guests {
                                ui.add_space(4.0);
                                egui::Frame::new()
                                    .fill(theme.panel_header)
                                    .stroke(Stroke::new(1.0, theme.line))
                                    .corner_radius(7)
                                    .inner_margin(egui::Margin::same(8))
                                    .show(ui, |ui| {
                                        ui.set_width(ui.available_width());
                                        let presence = self.others.get(id);
                                        person_row(ui, &theme, id, &guest.name, None, presence, project_ref, true, &mut jump);
                                        ui.add_space(4.0);
                                        let mut perms = guest.perms.clone();
                                        let mut role = perms.preset();
                                        let expanded = self.expanded_guests.contains(id);
                                        let is_custom = role == RolePreset::Custom;
                                        ui.horizontal_wrapped(|ui| {
                                            if role_dropdown(ui, ui.scope_id().with(("guest-role", id)), &mut role, is_custom) && role != RolePreset::Custom {
                                                perms = Perms::from_preset(role);
                                            }
                                            let toggle_label = if expanded { t!("Hide permissions") } else { t!("Permissions…") };
                                            if kit::link(ui, &theme, toggle_label, FontId::proportional(11.5)).clicked() {
                                                if expanded {
                                                    self.expanded_guests.remove(id);
                                                } else {
                                                    self.expanded_guests.insert(id.clone());
                                                }
                                            }
                                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                                if kit::link(ui, &theme, t!("Send away"), FontId::proportional(11.5)).clicked() {
                                                    kick = Some(id.clone());
                                                }
                                            });
                                        });
                                        if expanded {
                                            ui.add_space(4.0);
                                            ui.separator();
                                            ui.add_space(2.0);
                                            ui.label(RichText::new(t!("Editing")).size(11.0).color(theme.text_muted));
                                            ui.horizontal_wrapped(|ui| {
                                                let mut all = perms.blocks == Blocks::All;
                                                if kit::checkbox(ui, &theme, &mut all, t!("Blocks, everywhere")).changed() {
                                                    perms.blocks = if all { Blocks::All } else { Blocks::None };
                                                }
                                                kit::checkbox(ui, &theme, &mut perms.commands, t!("Slash commands"));
                                                kit::checkbox(ui, &theme, &mut perms.workspaces, t!("Workspaces"));
                                            });
                                            if perms.blocks != Blocks::All && !workspaces.is_empty() {
                                                let mut only: BTreeSet<String> = match &perms.blocks {
                                                    Blocks::Only(keys) => keys.clone(),
                                                    _ => BTreeSet::new(),
                                                };
                                                ui.horizontal_wrapped(|ui| {
                                                    ui.label(RichText::new(t!("Blocks in:")).size(11.5).color(theme.text_muted));
                                                    for (key, name) in &workspaces {
                                                        let mut on = only.contains(key);
                                                        if kit::checkbox(ui, &theme, &mut on, name.as_str()).changed() {
                                                            if on { only.insert(key.clone()) } else { only.remove(key) };
                                                        }
                                                    }
                                                });
                                                perms.blocks = if only.is_empty() { Blocks::None } else { Blocks::Only(only) };
                                            }
                                            ui.add_space(4.0);
                                            ui.label(RichText::new(t!("Bot and data")).size(11.0).color(theme.text_muted));
                                            ui.horizontal_wrapped(|ui| {
                                                kit::checkbox(ui, &theme, &mut perms.power, t!("The bot (start, stop)"));
                                                kit::checkbox(ui, &theme, &mut perms.servers, t!("Servers, channels, roles")).on_hover_text(t!("Lets the guest pick from the bot's servers, channels and roles, which you read with the bot's token. Without it a field only shows the id in it."));
                                                kit::checkbox(ui, &theme, &mut perms.values, t!("Values on wires")).on_hover_text(t!("Lets the guest see what went through the wires when the bot ran: real members' names and messages. Which blocks ran and what failed, every guest sees."));
                                            });
                                        }
                                        if perms != guest.perms {
                                            allow.push((id.clone(), perms));
                                        }
                                    });
                            }
                            true
                        }
                        Some(Role::Guest { side, name, welcomed, .. }) => {
                            if *welcomed {
                                ui.horizontal_wrapped(|ui| {
                                    kit::done_label(ui, tf!("You are in {name}'s session", name = side.host), theme.action);
                                    let (badge_text, badge_color) = if side.paused {
                                        (t!("Paused"), theme.warning)
                                    } else {
                                        let role = side.perms.preset();
                                        let col = match role {
                                            RolePreset::Viewer => theme.text_muted,
                                            RolePreset::Editor | RolePreset::Custom => theme.accent,
                                            RolePreset::CoHost => theme.action,
                                        };
                                        (role_name(role), col)
                                    };
                                    role_badge(ui, &theme, badge_text, badge_color);
                                });
                                if side.paused {
                                    ui.add_space(4.0);
                                    ui.label(RichText::new(t!("Editing is paused by the host. Your permissions will resume when they unpause.")).size(12.0).color(theme.warning));
                                } else {
                                    let p = &side.perms;
                                    let mut may: Vec<String> = Vec::new();
                                    if p.power {
                                        may.push(t!("the bot").into());
                                    }
                                    if p.commands {
                                        may.push(t!("slash commands").into());
                                    }
                                    if p.workspaces {
                                        may.push(t!("workspaces").into());
                                    }
                                    match &p.blocks {
                                        Blocks::All => may.push(t!("blocks, everywhere").into()),
                                        Blocks::Only(keys) => {
                                            let names: Vec<String> = keys
                                                .iter()
                                                .map(|k| project_ref.and_then(|pr| pr.workspaces.get(k)).map(|w| w.name.clone()).unwrap_or_else(|| k.clone()))
                                                .collect();
                                            may.push(tf!("blocks in {list}", list = names.join(", ")));
                                        }
                                        Blocks::None => {}
                                    }
                                    ui.label(if may.is_empty() { t!("You are watching: the host hasn't let you change anything yet.").to_string() } else { tf!("You may change: {list}", list = may.join(", ")) });
                                    if p.preset() == RolePreset::Viewer {
                                        ui.add_space(4.0);
                                        if kit::secondary_button(ui, &theme, t!("Request edit access")).clicked() {
                                            guest_req_editor = true;
                                        }
                                    }
                                }
                                if let Some(state) = &self.bot {
                                    ui.label(match state.as_str() {
                                        "running" => t!("The bot is running at the host's."),
                                        "starting" => t!("The bot is starting at the host's."),
                                        _ => t!("The bot is stopped."),
                                    });
                                }
                                ui.add_space(8.0);
                                kit::section(ui, &theme, t!("People here"));
                                let my_id = if side.my_id.is_empty() { "me" } else { side.my_id.as_str() };
                                person_row(ui, &theme, my_id, name, Some(t!("You")), my_here.as_ref(), project_ref, false, &mut jump);
                                // Host first, then any other guests.
                                let host_presence = self.others.get("host");
                                person_row(ui, &theme, "host", &side.host, Some(t!("Host")), host_presence, project_ref, true, &mut jump);
                                for (id, p) in &self.others {
                                    if id == "host" || id == my_id {
                                        continue;
                                    }
                                    person_row(ui, &theme, id, &p.name, None, Some(p), project_ref, true, &mut jump);
                                }
                                ui.add_space(4.0);
                                kit::caption(ui, &theme, t!("The project is saved at the host's, and the bot runs there. Your copy is only for this session."));
                                true
                            } else {
                                ui.horizontal(|ui| {
                                    ui.spinner();
                                    ui.label(RichText::new(t!("Joining…")).color(theme.text_muted));
                                });
                                false
                            }
                        }
                    };
                    if active_session {
                        ui.add_space(10.0);
                        activity_section(ui, &theme, &self.activity, &mut self.activity_filter, &mut clear_activity, &mut jump);
                    }
                    ui.add_space(8.0);
                    if let Some((ok, text)) = &self.said {
                        ui.label(RichText::new(text).color(if *ok { theme.action } else { theme.warning }));
                    }
                }
                Part::Footer => {
                    match self.session.as_ref().map(|s| &s.role) {
                        Some(Role::Host { .. }) => end = kit::secondary_button(ui, &theme, t!("End the session")).clicked(),
                        Some(Role::Guest { .. }) => end = kit::secondary_button(ui, &theme, t!("Leave the session")).clicked(),
                        None => {}
                    }
                    close = kit::secondary_button(ui, &theme, t!("Close")).clicked();
                }
            },
        );
        if clear_activity {
            self.activity.clear();
        }
        if guest_req_editor {
            ed.live_perm_request = Some(PermRequest::Editor);
        }
        if let Some(target) = jump {
            jump_to(ed, target);
        }
        let mut host_log_entries: Vec<ActivityEntry> = Vec::new();
        if let Some(Session { wire, role: Role::Host { side, .. }, .. }) = self.session.as_mut() {
            let host_name = side.name().to_string();
            let host_entry = |summary: String| ActivityEntry {
                who_id: "host".into(),
                who: host_name.clone(),
                summary,
                ws: None,
                node: None,
                builder: None,
                verb: None,
            };
            if let Some(role) = set_default_role {
                self.default_role = Some(role);
                side.default_perms = Perms::from_preset(role);
            }
            if let Some(locked) = set_locked {
                side.locked = locked;
                host_log_entries.push(host_entry(if locked { t!("Locked the session").into() } else { t!("Unlocked the session").into() }));
            }
            if let Some(paused) = set_paused {
                for (to, msg) in side.set_paused(paused) {
                    wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap_or_default());
                }
                host_log_entries.push(host_entry(if paused { t!("Paused guest edits").into() } else { t!("Resumed guest edits").into() }));
            }
            if let Some(role) = bulk_role {
                for (to, msg) in side.allow_all(Perms::from_preset(role)) {
                    wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap_or_default());
                }
                host_log_entries.push(host_entry(tf!("Set everyone's role to {role}", role = role_name(role))));
            }
            if let Some((gid, gname, req)) = approve_req {
                self.pending_requests.retain(|(id, _, _)| id != &gid);
                if let Some(guest) = side.guests.get(&gid) {
                    let mut next = guest.perms.clone();
                    next.grant(&req);
                    for (to, msg) in side.allow(&gid, next) {
                        wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap_or_default());
                    }
                    host_log_entries.push(host_entry(tf!("Approved {name}'s access request", name = gname)));
                }
            }
            if let Some(gid) = dismiss_req {
                self.pending_requests.retain(|(id, _, _)| id != &gid);
            }
            for (id, perms) in allow {
                let gname = side.guests.get(&id).map(|g| g.name.clone()).unwrap_or_else(|| "Guest".into());
                let role = perms.preset();
                for (to, msg) in side.allow(&id, perms) {
                    wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap_or_default());
                }
                let summary = if role == RolePreset::Custom {
                    tf!("Updated {name}'s permissions", name = gname)
                } else {
                    tf!("Set {name}'s role to {role}", name = gname, role = role_name(role))
                };
                host_log_entries.push(host_entry(summary));
            }
            if let Some(id) = kick {
                let kicked_name = side.guests.get(&id).map(|g| g.name.clone());
                wire.kick(&id);
                for (to, msg) in side.sent_away(&id) {
                    wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap_or_default());
                }
                self.others.remove(&id);
                self.expanded_guests.remove(&id);
                self.pending_requests.retain(|(gid, _, _)| gid != &id);
                if let Some(name) = kicked_name {
                    host_log_entries.push(ActivityEntry {
                        who_id: id,
                        who: name,
                        summary: t!("Removed from the session").into(),
                        ws: None,
                        node: None,
                        builder: None,
                        verb: None,
                    });
                }
            }
        }
        if !host_log_entries.is_empty() {
            for e in &host_log_entries {
                self.record_activity(e.clone());
            }
            if let Some(session) = self.session.as_ref() {
                session.wire.send(None, serde_json::to_value(Msg::Activity { entries: host_log_entries }).unwrap_or_default());
            }
        }
        if start {
            self.start(ed);
        }
        if join {
            self.join();
        }
        if end {
            self.end();
            ed.live_perms = None;
            ed.live_paused = false;
            ed.live_perm_request = None;
            ed.live_others.clear();
            ed.live_edits.clear();
        }
        if close {
            self.open = false;
        }
    }
}

/// Plain-English label for a guest role preset.
fn role_name(role: RolePreset) -> &'static str {
    match role {
        RolePreset::Viewer => t!("Viewer"),
        RolePreset::Editor => t!("Editor"),
        RolePreset::CoHost => t!("Co-host"),
        RolePreset::Custom => t!("Custom"),
    }
}

/// Compact pill badge for displaying a guest's current role or paused state.
fn role_badge(ui: &mut egui::Ui, _theme: &crate::ui::theme::Theme, text: &str, color: egui::Color32) {
    egui::Frame::new()
        .fill(crate::ui::theme::with_alpha(color, 28))
        .stroke(Stroke::new(1.0, crate::ui::theme::with_alpha(color, 120)))
        .corner_radius(5)
        .inner_margin(egui::Margin::symmetric(7, 2))
        .show(ui, |ui| {
            ui.label(RichText::new(text).font(crate::ui::fonts::semibold(ui.ctx(), 11.0)).color(color));
        });
}

/// Role selector dropdown (`Viewer` / `Editor` / `Co-host`, plus `Custom` when already customized).
fn role_dropdown(ui: &mut egui::Ui, id: egui::Id, role: &mut RolePreset, show_custom: bool) -> bool {
    let mut changed = false;
    kit::dropdown(ui, id, 108.0, role_name(*role), |ui| {
        for preset in [RolePreset::Viewer, RolePreset::Editor, RolePreset::CoHost] {
            let tip = match preset {
                RolePreset::Viewer => t!("Watch only: inspect blocks and live previews"),
                RolePreset::Editor => t!("Edit blocks everywhere, slash commands and workspaces"),
                RolePreset::CoHost => t!("Full access: editing, bot control, server pickers and wire values"),
                RolePreset::Custom => "",
            };
            if kit::option(ui, *role == preset, role_name(preset)).on_hover_text(tip).clicked() && *role != preset {
                *role = preset;
                changed = true;
            }
        }
        if show_custom {
            let _ = kit::option(ui, *role == RolePreset::Custom, role_name(RolePreset::Custom));
        }
    });
    changed
}

/// Plain-English description of a guest's access request.
fn describe_request(name: &str, request: &PermRequest, project: Option<&circuit_core::Project>) -> String {
    match request {
        PermRequest::Workspace { ws } => {
            let ws_name = project.and_then(|p| p.workspaces.get(ws)).map(|w| w.name.as_str()).unwrap_or(ws);
            tf!("{name} asked to edit blocks in {ws}", name = name, ws = ws_name)
        }
        PermRequest::Commands => tf!("{name} asked to edit slash commands", name = name),
        PermRequest::Power => tf!("{name} asked to start and stop the bot", name = name),
        PermRequest::Editor => tf!("{name} asked for edit access", name = name),
    }
}

/// Where clicking "Go to" or "Show" in the Live session panel jumps.
#[derive(Clone, Debug)]
struct JumpTarget {
    ws: Option<String>,
    node: Option<String>,
    builder: Option<String>,
    at: Option<[f32; 2]>,
}

/// Navigates the editor to a peer's location or an activity log target.
fn jump_to(ed: &mut Editor, target: JumpTarget) {
    if let Some(builder) = target.builder.as_deref().and_then(crate::builders::parse_live_key) {
        match builder {
            LiveBuilderTarget::Slash => {
                crate::builders::slash::open(ed);
                ed.actions.push(Action::OpenSlashCommands);
                return;
            }
            LiveBuilderTarget::Block { kind, ws, node, field } => {
                if ed.workspace(&ws).is_some_and(|w| w.nodes.contains_key(&node)) {
                    match kind {
                        BuilderKind::Embed => crate::builders::embed::open(ed, &ws, &node, &field),
                        BuilderKind::Layout => crate::builders::layout::open(ed, &ws, &node, &field),
                        BuilderKind::Modal => crate::builders::modal::open(ed, &ws, &node, &field),
                        BuilderKind::Canvas => crate::builders::canvas::open(ed, &ws, &node, &field),
                    }
                    return;
                }
                if ed.workspace(&ws).is_some() {
                    ed.actions.push(Action::OpenWorkspace(ws));
                    return;
                }
            }
        }
    }
    if let Some(ws) = target.ws {
        if ed.workspace(&ws).is_none() {
            return;
        }
        if let Some(node) = target.node
            && ed.workspace(&ws).is_some_and(|w| w.nodes.contains_key(&node))
        {
            ed.reveal(&ws, &node);
        } else if let Some([x, y]) = target.at {
            ed.focus_point(&ws, egui::pos2(x, y));
        } else {
            ed.actions.push(Action::OpenWorkspace(ws));
        }
    }
}

/// Human-readable location string for a participant's presence.
fn describe_location(presence: Option<&Presence>, project: Option<&circuit_core::Project>) -> String {
    let Some(p) = presence else { return t!("Idle").into() };
    let ws_label = |key: &str| -> String {
        project.and_then(|pr| pr.workspaces.get(key)).map(|w| w.name.clone()).unwrap_or_else(|| key.to_string())
    };
    if let Some(target) = p.builder.as_deref().and_then(crate::builders::parse_live_key) {
        return match target {
            LiveBuilderTarget::Slash => t!("Slash Commands").into(),
            LiveBuilderTarget::Block { kind, ws, node, .. } => format!("{} › {} #{node}", ws_label(&ws), crate::builders::name(kind)),
        };
    }
    match &p.ws {
        Some(ws) if !p.selected.is_empty() => format!("{} (#{})", ws_label(ws), p.selected[0]),
        Some(ws) => ws_label(ws).to_string(),
        None => t!("Idle").into(),
    }
}

/// Draws one participant row with colored dot, name, live location and optional "Go to" link.
#[allow(clippy::too_many_arguments)]
fn person_row(
    ui: &mut egui::Ui,
    theme: &crate::ui::theme::Theme,
    id: &str,
    name: &str,
    badge: Option<&str>,
    presence: Option<&Presence>,
    project: Option<&circuit_core::Project>,
    can_jump: bool,
    jump: &mut Option<JumpTarget>,
) {
    let color = colour_of(id);
    let loc = describe_location(presence, project);
    let jumpable = can_jump && presence.is_some_and(|p| p.builder.is_some() || p.ws.is_some());
    ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let (dot, _) = ui.allocate_exact_size(vec2(9.0, 9.0), egui::Sense::hover());
        ui.painter().circle_filled(dot.center(), 4.0, color);
        ui.label(RichText::new(name).font(crate::ui::fonts::semibold(ui.ctx(), 12.5)).color(theme.text));
        if let Some(tag) = badge {
            ui.label(RichText::new(format!("({tag})")).size(11.5).color(theme.text_muted));
        }
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            if jumpable
                && let Some(p) = presence
                && kit::link(ui, theme, t!("Go to"), FontId::proportional(11.5)).clicked()
            {
                *jump = Some(JumpTarget {
                    ws: p.ws.clone(),
                    node: p.selected.first().cloned(),
                    builder: p.builder.clone(),
                    at: p.at,
                });
            }
            ui.add(egui::Label::new(RichText::new(&loc).size(11.5).color(theme.text_muted)).truncate());
        });
    });
}

/// Draws the shared Activity Log section with person filter, Clear button and clickable "Show" links.
fn activity_section(
    ui: &mut egui::Ui,
    theme: &crate::ui::theme::Theme,
    activity: &[LiveActivity],
    filter: &mut Option<String>,
    clear: &mut bool,
    jump: &mut Option<JumpTarget>,
) {
    // Collect distinct people who appear in the log for the filter dropdown.
    let mut actors: Vec<(String, String)> = Vec::new();
    for item in activity {
        if !actors.iter().any(|(id, _)| *id == item.entry.who_id) {
            actors.push((item.entry.who_id.clone(), item.entry.who.clone()));
        }
    }
    if let Some(f) = filter.as_ref()
        && !actors.iter().any(|(id, _)| id == f)
    {
        *filter = None;
    }
    ui.horizontal(|ui| {
        ui.label(RichText::new(t!("Activity")).font(crate::ui::fonts::semibold(ui.ctx(), 13.0)).color(theme.text));
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            if !activity.is_empty() && kit::link(ui, theme, t!("Clear"), FontId::proportional(11.5)).clicked() {
                *clear = true;
            }
            if actors.len() > 1 {
                let current = filter
                    .as_deref()
                    .and_then(|id| actors.iter().find(|(k, _)| k == id).map(|(_, n)| n.as_str()))
                    .unwrap_or_else(|| t!("Everyone"));
                kit::dropdown(ui, ui.scope_id().with("live-activity-filter"), 120.0, current, |ui| {
                    if kit::option(ui, filter.is_none(), t!("Everyone")).clicked() {
                        *filter = None;
                    }
                    for (id, name) in &actors {
                        if kit::option(ui, filter.as_deref() == Some(id.as_str()), name.as_str()).clicked() {
                            *filter = Some(id.clone());
                        }
                    }
                });
            }
        });
    });
    ui.add_space(4.0);
    if activity.is_empty() {
        ui.label(RichText::new(t!("Changes made in this session appear here.")).size(12.0).color(theme.text_muted));
        return;
    }
    egui::Frame::new()
        .fill(theme.panel_header)
        .stroke(Stroke::new(1.0, theme.line))
        .corner_radius(7)
        .inner_margin(egui::Margin::symmetric(8, 6))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ScrollArea::vertical().id_salt("live-activity-log").max_height(240.0).auto_shrink([false, true]).show(ui, |ui| {
                ui.spacing_mut().item_spacing.y = 4.0;
                for item in activity.iter().rev() {
                    if let Some(f) = filter.as_deref()
                        && item.entry.who_id != f
                    {
                        continue;
                    }
                    let e = &item.entry;
                    let color = colour_of(&e.who_id);
                    let can_show = e.ws.is_some() || e.builder.is_some();
                    ui.horizontal_wrapped(|ui| {
                        ui.spacing_mut().item_spacing.x = 5.0;
                        ui.label(RichText::new(&item.time).monospace().size(10.5).color(theme.text_muted));
                        let (dot, _) = ui.allocate_exact_size(vec2(7.0, 7.0), egui::Sense::hover());
                        ui.painter().circle_filled(dot.center(), 3.2, color);
                        ui.label(RichText::new(&e.who).font(crate::ui::fonts::semibold(ui.ctx(), 11.5)).color(theme.text));
                        ui.label(RichText::new(&e.summary).size(11.5).color(theme.text_muted));
                        if can_show && kit::link(ui, theme, t!("Show"), FontId::proportional(11.0)).clicked() {
                            *jump = Some(JumpTarget {
                                ws: e.ws.clone(),
                                node: e.node.clone(),
                                builder: e.builder.clone(),
                                at: None,
                            });
                        }
                    });
                }
            });
        });
}

/// Appends an entry to the activity log, coalescing rapid identical edits by the same actor.
fn push_activity(log: &mut Vec<LiveActivity>, entry: ActivityEntry, now: Instant) {
    let time = crate::editor::clock();
    if let Some(last) = log.last_mut()
        && now.saturating_duration_since(last.at) <= COALESCE_WINDOW
        && last.entry.who_id == entry.who_id
        && last.entry.ws == entry.ws
        && last.entry.node == entry.node
        && last.entry.builder == entry.builder
        && last.entry.summary == entry.summary
    {
        last.time = time;
        last.at = now;
        return;
    }
    log.push(LiveActivity { time, at: now, entry });
    if log.len() > MAX_ACTIVITY {
        let extra = log.len() - MAX_ACTIVITY;
        log.drain(..extra);
    }
}

/// Populates fading remote-edit highlights on the canvas from incoming activity entries.
fn apply_live_edit_highlights(ed: &mut Editor, entries: &[ActivityEntry], skip_id: Option<&str>) {
    let now = Instant::now();
    for entry in entries {
        if skip_id == Some(entry.who_id.as_str()) {
            continue;
        }
        if let (Some(ws), Some(node), Some(verb)) = (&entry.ws, &entry.node, &entry.verb) {
            ed.live_edits.insert(
                (ws.clone(), node.clone()),
                LiveEdit { who: entry.who.clone(), color: colour_of(&entry.who_id), verb: verb.clone(), at: now },
            );
        }
    }
}

/// Human-readable block label like `"Send Message (#4)"`.
fn block_label(node: &Value, id: &str, reg: &Registry) -> String {
    let raw = node.get("block").and_then(Value::as_str).unwrap_or("");
    let name = reg.block(raw).map(|d| d.name.as_str()).unwrap_or_else(|| raw.split('@').next().unwrap_or("Block"));
    format!("{name} (#{id})")
}

/// Detects whether a field on a block belongs to a visual Builder.
fn builder_field_kind(node: &Value, field_key: &str, field_val: &Value, reg: &Registry) -> Option<BuilderKind> {
    if let Some(raw) = node.get("block").and_then(Value::as_str)
        && let Some(field) = reg.block(raw).and_then(|d| d.fields.get(field_key))
    {
        return match field.type_name.as_str() {
            "embed" => Some(BuilderKind::Embed),
            "layout" => Some(BuilderKind::Layout),
            "modal" => Some(BuilderKind::Modal),
            "canvas" => Some(BuilderKind::Canvas),
            _ => None,
        };
    }
    // Fallback for builder fields added dynamically in a block's define().
    if field_val.is_object() {
        match field_key {
            "embed" => Some(BuilderKind::Embed),
            "layout" if field_val.get("components").is_some() => Some(BuilderKind::Layout),
            "form" | "modal" if field_val.get("components").is_some() => Some(BuilderKind::Modal),
            "canvas" if field_val.get("layers").is_some() => Some(BuilderKind::Canvas),
            _ => None,
        }
    } else {
        None
    }
}

fn builder_short_name(kind: BuilderKind) -> &'static str {
    match kind {
        BuilderKind::Embed => t!("Embed"),
        BuilderKind::Layout => t!("Layout"),
        BuilderKind::Modal => t!("Modal"),
        BuilderKind::Canvas => t!("Canvas"),
    }
}

/// Turns a `(before, after)` document diff into concise, human-readable activity entries
/// (with target block/builder metadata and canvas highlight verbs).
fn summarize_doc_change(
    key: &str,
    before: Option<&Value>,
    after: Option<&Value>,
    reg: &Registry,
    who_id: &str,
    who: &str,
) -> Vec<ActivityEntry> {
    let make = |summary: String, ws: Option<String>, node: Option<String>, builder: Option<String>, verb: Option<String>| ActivityEntry {
        who_id: who_id.to_string(),
        who: who.to_string(),
        summary,
        ws,
        node,
        builder,
        verb,
    };
    if key == META {
        fn cmds(v: Option<&Value>) -> Vec<(&str, &Value)> {
            v.and_then(|d| d.get("slashCommands"))
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(|c| Some((c.get("name")?.as_str()?, c))).collect())
                .unwrap_or_default()
        }
        let b_list = cmds(before);
        let a_list = cmds(after);
        let b_map: BTreeMap<&str, &Value> = b_list.iter().copied().collect();
        let a_map: BTreeMap<&str, &Value> = a_list.iter().copied().collect();
        let added: Vec<&str> = a_list.iter().filter(|(n, _)| !b_map.contains_key(n)).map(|(n, _)| *n).collect();
        let removed: Vec<&str> = b_list.iter().filter(|(n, _)| !a_map.contains_key(n)).map(|(n, _)| *n).collect();
        let edited: Vec<&str> = a_list.iter().filter(|(n, v)| b_map.get(n).is_some_and(|old| *old != *v)).map(|(n, _)| *n).collect();
        let mut out = Vec::new();
        let slash = Some(crate::builders::SLASH_LIVE_KEY.to_string());
        if added.len() == 1 {
            out.push(make(tf!("Added slash command /{name}", name = added[0]), None, None, slash.clone(), None));
        } else if added.len() > 1 {
            out.push(make(tf!("Added {count} slash commands", count = added.len()), None, None, slash.clone(), None));
        }
        if removed.len() == 1 {
            out.push(make(tf!("Deleted slash command /{name}", name = removed[0]), None, None, slash.clone(), None));
        } else if removed.len() > 1 {
            out.push(make(tf!("Deleted {count} slash commands", count = removed.len()), None, None, slash.clone(), None));
        }
        if edited.len() == 1 {
            out.push(make(tf!("Edited slash command /{name}", name = edited[0]), None, None, slash.clone(), None));
        } else if edited.len() > 1 {
            out.push(make(t!("Updated slash commands").into(), None, None, slash.clone(), None));
        }
        if out.is_empty() && before != after {
            out.push(make(t!("Updated slash commands").into(), None, None, slash, None));
        }
        return out;
    }

    let ws_name_of = |v: &Value| v.get("name").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(key).to_string();
    match (before, after) {
        (None, Some(a)) => {
            let name = ws_name_of(a);
            return vec![make(tf!("Created workspace {name}", name = name), Some(key.to_string()), None, None, None)];
        }
        (Some(b), None) => {
            let name = ws_name_of(b);
            return vec![make(tf!("Deleted workspace {name}", name = name), None, None, None, None)];
        }
        (None, None) => return Vec::new(),
        _ => {}
    }
    let (b, a) = (before.unwrap(), after.unwrap());
    let ws_name = ws_name_of(a);
    let mut out = Vec::new();

    // Workspace metadata changes.
    let old_name = ws_name_of(b);
    if old_name != ws_name {
        out.push(make(tf!("Renamed workspace {old} to {new}", old = old_name, new = ws_name), Some(key.to_string()), None, None, None));
    }
    let b_off = b.get("disabled").and_then(Value::as_bool).unwrap_or(false);
    let a_off = a.get("disabled").and_then(Value::as_bool).unwrap_or(false);
    if b_off != a_off {
        let msg = if a_off { tf!("Turned off workspace {name}", name = ws_name) } else { tf!("Turned on workspace {name}", name = ws_name) };
        out.push(make(msg, Some(key.to_string()), None, None, None));
    }
    if b.get("folder") != a.get("folder") {
        out.push(make(tf!("Moved workspace {name}", name = ws_name), Some(key.to_string()), None, None, None));
    }

    // Node diffs.
    let b_nodes = b.get("nodes").and_then(Value::as_object);
    let a_nodes = a.get("nodes").and_then(Value::as_object);
    let mut added: Vec<(String, String)> = Vec::new();
    let mut removed: Vec<(String, String)> = Vec::new();
    let mut moved: Vec<(String, String)> = Vec::new();
    if let Some(an) = a_nodes {
        for (id, node) in an {
            match b_nodes.and_then(|bn| bn.get(id)) {
                None => added.push((id.clone(), block_label(node, id, reg))),
                Some(old) if old != node => {
                    let b_vals = old.get("values").and_then(Value::as_object);
                    let a_vals = node.get("values").and_then(Value::as_object);
                    let vals_changed = b_vals != a_vals;
                    let pins_changed = old.get("pins") != node.get("pins");
                    let block_changed = old.get("block") != node.get("block");
                    let at_changed = old.get("at") != node.get("at");
                    if vals_changed || pins_changed || block_changed {
                        let label = block_label(node, id, reg);
                        // Check whether a specific Builder field changed (Embed/Layout/Modal/Canvas).
                        let mut changed_builder: Option<(BuilderKind, String)> = None;
                        if let Some(av) = a_vals {
                            for (fk, fv) in av {
                                if b_vals.and_then(|bv| bv.get(fk)) != Some(fv)
                                    && let Some(kind) = builder_field_kind(node, fk, fv, reg)
                                {
                                    changed_builder = Some((kind, fk.clone()));
                                    break;
                                }
                            }
                        }
                        if let Some((kind, fk)) = changed_builder {
                            let bname = builder_short_name(kind);
                            let bkey = crate::builders::live_key(kind, key, id, &fk);
                            out.push(make(
                                tf!("Edited {builder} on {block} in {ws}", builder = bname, block = label, ws = ws_name),
                                Some(key.to_string()),
                                Some(id.clone()),
                                Some(bkey),
                                Some(tf!("edited {builder}", builder = bname)),
                            ));
                        } else {
                            out.push(make(
                                tf!("Edited {block} in {ws}", block = label, ws = ws_name),
                                Some(key.to_string()),
                                Some(id.clone()),
                                None,
                                Some(t!("edited").into()),
                            ));
                        }
                    } else if at_changed {
                        moved.push((id.clone(), block_label(node, id, reg)));
                    }
                }
                _ => {}
            }
        }
    }
    if let Some(bn) = b_nodes {
        for (id, node) in bn {
            if a_nodes.is_none_or(|an| !an.contains_key(id)) {
                removed.push((id.clone(), block_label(node, id, reg)));
            }
        }
    }
    if added.len() == 1 {
        let (id, label) = &added[0];
        out.push(make(tf!("Added {block} in {ws}", block = label, ws = ws_name), Some(key.to_string()), Some(id.clone()), None, Some(t!("added").into())));
    } else if added.len() > 1 {
        out.push(make(tf!("Added {count} blocks in {ws}", count = added.len(), ws = ws_name), Some(key.to_string()), Some(added[0].0.clone()), None, Some(t!("added").into())));
    }
    if removed.len() == 1 {
        out.push(make(tf!("Deleted {block} in {ws}", block = removed[0].1, ws = ws_name), Some(key.to_string()), None, None, None));
    } else if removed.len() > 1 {
        out.push(make(tf!("Deleted {count} blocks in {ws}", count = removed.len(), ws = ws_name), Some(key.to_string()), None, None, None));
    }
    if moved.len() == 1 {
        let (id, label) = &moved[0];
        out.push(make(tf!("Moved {block} in {ws}", block = label, ws = ws_name), Some(key.to_string()), Some(id.clone()), None, Some(t!("moved").into())));
    } else if moved.len() > 1 {
        out.push(make(tf!("Moved {count} blocks in {ws}", count = moved.len(), ws = ws_name), Some(key.to_string()), Some(moved[0].0.clone()), None, Some(t!("moved").into())));
    }

    // Wire diffs (only for wires whose endpoints already existed / still exist, avoiding duplicate spam on block delete/paste).
    let link_set = |v: &Value| -> BTreeSet<String> {
        v.get("links").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
    };
    let parse_endpoints = |s: &str| -> Option<(String, String)> {
        let (left, right) = s.split_once('>')?;
        let from = left.trim().split('.').next()?.to_string();
        let to = right.trim().split('.').next()?.to_string();
        Some((from, to))
    };
    let b_links = link_set(b);
    let a_links = link_set(a);
    let added_links: Vec<(String, String)> = a_links
        .difference(&b_links)
        .filter_map(|s| parse_endpoints(s))
        .filter(|(f, t)| b_nodes.is_some_and(|bn| bn.contains_key(f) && bn.contains_key(t)))
        .collect();
    let removed_links: Vec<(String, String)> = b_links
        .difference(&a_links)
        .filter_map(|s| parse_endpoints(s))
        .filter(|(f, t)| a_nodes.is_some_and(|an| an.contains_key(f) && an.contains_key(t)))
        .collect();
    if added_links.len() == 1 {
        let (from, to) = &added_links[0];
        out.push(make(tf!("Connected #{from} to #{to} in {ws}", from = from, to = to, ws = ws_name), Some(key.to_string()), Some(to.clone()), None, None));
    } else if added_links.len() > 1 {
        out.push(make(tf!("Connected {count} wires in {ws}", count = added_links.len(), ws = ws_name), Some(key.to_string()), Some(added_links[0].1.clone()), None, None));
    }
    if removed_links.len() == 1 {
        let (from, to) = &removed_links[0];
        out.push(make(tf!("Disconnected #{from} from #{to} in {ws}", from = from, to = to, ws = ws_name), Some(key.to_string()), Some(to.clone()), None, None));
    } else if removed_links.len() > 1 {
        out.push(make(tf!("Disconnected {count} wires in {ws}", count = removed_links.len(), ws = ws_name), Some(key.to_string()), None, None, None));
    }

    // Notes and zones.
    let b_notes = b.get("notes").and_then(Value::as_object);
    let a_notes = a.get("notes").and_then(Value::as_object);
    if b_notes != a_notes {
        let b_len = b_notes.map_or(0, |m| m.len());
        let a_len = a_notes.map_or(0, |m| m.len());
        let summary = if a_len > b_len {
            tf!("Added a note in {ws}", ws = ws_name)
        } else if a_len < b_len {
            tf!("Deleted a note in {ws}", ws = ws_name)
        } else {
            tf!("Edited a note in {ws}", ws = ws_name)
        };
        out.push(make(summary, Some(key.to_string()), None, None, None));
    }
    if b.get("zones") != a.get("zones") {
        out.push(make(tf!("Updated groups in {ws}", ws = ws_name), Some(key.to_string()), None, None, None));
    }
    out
}

/// A plugin's files as one text, to pass on: each file by its path, as
/// base64. `None` when it is more than a session should carry.
fn pack_plugin(dir: &std::path::Path) -> Option<String> {
    fn walk(dir: &std::path::Path, base: &std::path::Path, files: &mut BTreeMap<String, String>, total: &mut usize) -> Option<()> {
        for entry in std::fs::read_dir(dir).ok()?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name == "node_modules" {
                continue;
            }
            let path = entry.path();
            if entry.file_type().ok()?.is_dir() {
                walk(&path, base, files, total)?;
            } else {
                let bytes = std::fs::read(&path).ok()?;
                *total += bytes.len();
                if *total > 4_000_000 {
                    return None;
                }
                let rel = path.strip_prefix(base).ok()?.to_string_lossy().replace('\\', "/");
                files.insert(rel, base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes));
            }
        }
        Some(())
    }
    let mut files = BTreeMap::new();
    walk(dir, dir, &mut files, &mut 0)?;
    serde_json::to_string(&files).ok()
}

/// Writes a plugin the host passed on into the guest's copy, as one of the
/// project's own plugins: those only load once the user said yes.
fn unpack_plugin(folder: &std::path::Path, id: &str, text: &str) -> anyhow::Result<()> {
    let plain = |part: &str| !part.is_empty() && part != "." && part != ".." && !part.contains([':', '\\']);
    if !plain(id) || id.contains('/') {
        anyhow::bail!("not a plugin's id");
    }
    let files: BTreeMap<String, String> = serde_json::from_str(text)?;
    let to = folder.join("plugins").join(id);
    let _ = std::fs::remove_dir_all(&to);
    for (path, data) in files {
        // Only plain paths: nothing that could land outside the folder.
        if !path.split('/').all(plain) {
            continue;
        }
        let file = to.join(&path);
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(file, base64::Engine::decode(&base64::engine::general_purpose::STANDARD, data)?)?;
    }
    Ok(())
}

/// A colour for someone in the session: the same for the same person, one
/// of a few that stand out on the canvas.
fn colour_of(id: &str) -> egui::Color32 {
    const COLOURS: [(u8, u8, u8); 6] = [(0xE9, 0x5A, 0x8C), (0xF0, 0x8A, 0x24), (0x8E, 0x6C, 0xEF), (0x2B, 0xA8, 0x7E), (0x3D, 0x8B, 0xFD), (0xD9, 0x48, 0x41)];
    let n = id.bytes().fold(0usize, |n, b| n.wrapping_mul(31).wrapping_add(b as usize));
    let (r, g, b) = COLOURS[n % COLOURS.len()];
    egui::Color32::from_rgb(r, g, b)
}

fn level_name(level: Level) -> &'static str {
    match level {
        Level::Info => "info",
        Level::Success => "success",
        Level::Warn => "warn",
        Level::Error => "error",
        Level::Mcp => "mcp",
    }
}

fn level_of(name: &str) -> Level {
    match name {
        "success" => Level::Success,
        "warn" => Level::Warn,
        "error" => Level::Error,
        _ => Level::Info,
    }
}

/// Writes a guest's copy of the session's project: its shared project file,
/// workspaces and slash commands (preserving layout 3 `.circuit/` or layout 2).
/// Never writes `.env`, `.circuit/local.json`, plugins, or traversal paths.
fn write_copy(folder: &std::path::Path, files: &BTreeMap<String, String>, docs: &Docs) -> anyhow::Result<()> {
    let _ = std::fs::remove_dir_all(folder);
    let is_v3 = files.contains_key(V3_PROJECT_REL);
    let shared_base = if is_v3 { folder.join(circuit_core::project::LOCAL_DIR) } else { folder.to_path_buf() };
    std::fs::create_dir_all(shared_base.join("workspaces"))?;
    for (path, text) in files {
        // Strict allowlist: only the shared project metadata file may arrive in Welcome.files
        // (never `.env`, `.circuit/local.json`, plugins, or paths outside the folder).
        if path != circuit_core::project::PROJECT_FILE && path != V3_PROJECT_REL {
            continue;
        }
        let target = folder.join(path);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(target, text)?;
    }
    for (key, state) in docs.iter().filter(|(k, _)| *k != META) {
        if circuit_core::project::is_valid_workspace_key(key) {
            std::fs::write(shared_base.join("workspaces").join(format!("{key}.json")), serde_json::to_string_pretty(state)? + "\n")?;
        }
    }
    if let Some(commands) = docs.get(META).map(|m| &m["slashCommands"]).and_then(Value::as_array).filter(|c| !c.is_empty()) {
        std::fs::create_dir_all(shared_base.join("commands"))?;
        let mut written: Vec<String> = Vec::new();
        for command in commands {
            let root = command["name"].as_str().unwrap_or("command").split_whitespace().next().unwrap_or("command");
            let base = circuit_core::project::command_stem(root);
            let stem = if written.iter().any(|w| w.eq_ignore_ascii_case(&base)) {
                (2..).map(|i| format!("{base}-{i}")).find(|s| !written.iter().any(|w| w.eq_ignore_ascii_case(s))).expect("unbounded range")
            } else {
                base
            };
            written.push(stem.clone());
            std::fs::write(shared_base.join("commands").join(format!("{stem}.json")), serde_json::to_string_pretty(&serde_json::json!([command]))? + "\n")?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use circuit_core::graph::Node;

    fn editor(dir: &std::path::Path, name: &str) -> Editor {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        circuit_core::Project::create(dir, name, "none").unwrap();
        let mut ed = Editor::new(vec![root.join("plugins")], None).unwrap();
        ed.open_project(dir);
        ed
    }

    /// A plugin passed on in parts: every part small enough, none cutting
    /// a letter, and all together the same text again.
    #[test]
    fn texts_are_cut_between_letters() {
        let text = "aé€😀".repeat(5000);
        let parts = text_parts(&text, 1000);
        assert!(parts.len() > 1 && parts.iter().all(|p| p.len() <= 1000 && !p.is_empty()));
        assert_eq!(parts.concat(), text);
        assert!(text_parts("", 10).is_empty());
    }

    /// A message from the host looks at as much of the guest's project as
    /// it needs: one workspace for a change, none for a pointer.
    #[test]
    fn a_message_reads_only_what_it_needs() {
        let dir = std::env::temp_dir().join(format!("xc-live-docs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut ed = editor(&dir.join("bot"), "Bot");
        ed.project.as_mut().unwrap().workspaces.insert("other".into(), Workspace::new("Other"));
        assert!(docs_for(&mut ed, &Msg::Presence(Presence::default())).is_empty());
        let update = Msg::Update { key: "main".into(), rev: 1, state: None };
        assert_eq!(docs_for(&mut ed, &update).keys().collect::<Vec<_>>(), ["main"]);
        assert_eq!(docs_for(&mut ed, &update)["main"], docs_of(&mut ed)["main"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The project goes into documents and comes back the same, and a
    /// change from someone else doesn't end up in one's own undo.
    #[test]
    fn a_project_follows_the_sessions_documents() {
        let dir = std::env::temp_dir().join(format!("xc-live-ui-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut ed = editor(&dir.join("bot"), "Bot");
        let log = |text: &str| Node { block: "core.log@1".into(), values: serde_json::json!({ "message": text }).as_object().cloned().unwrap(), ..Default::default() };
        ed.project.as_mut().unwrap().workspaces["main"].nodes.insert("1".into(), log("mine"));
        ed.history.track(ed.project.as_ref().unwrap(), true);
        let docs = docs_of(&mut ed);
        assert!(docs.contains_key(META) && docs["main"]["nodes"]["1"]["uid"].as_str().is_some_and(|u| !u.is_empty()), "blocks get their ids");
        assert_eq!(docs_of(&mut ed), docs, "the same again");

        // Someone else adds a block: it is there, and Undo leaves it there
        // while taking back my own block.
        let before = docs["main"].clone();
        let mut theirs = before.clone();
        theirs["nodes"]["2"] = serde_json::to_value(Node { uid: "theirs".into(), ..log("theirs") }).unwrap();
        let (b, a) = (before.clone(), theirs.clone());
        put(&mut ed, "main", Some(&theirs), move |earlier| json::workspace_numbered(Some(&b), earlier, &a, &|_| Some(Side::Theirs), Side::Theirs).value);
        assert_eq!(docs_of(&mut ed)["main"], theirs, "back out as it went in");
        let project = ed.project.as_mut().unwrap();
        let ws = project.workspaces.get_mut("main").unwrap();
        assert!(ed.history.undo("main", ws));
        assert!(!ws.nodes.contains_key("1") && ws.nodes.contains_key("2"), "my block is undone, theirs stays: {:?}", ws.nodes.keys().collect::<Vec<_>>());
        assert!(ed.history.redo("main", ws) && ws.nodes.len() == 2);

        // A workspace made and deleted by someone else, and the slash commands.
        put(&mut ed, "extra", Some(&serde_json::json!({ "name": "Extra" })), |v| v.clone());
        assert_eq!(ed.project.as_ref().unwrap().workspaces["extra"].name, "Extra");
        put(&mut ed, "extra", None, |v| v.clone());
        assert!(!ed.project.as_ref().unwrap().workspaces.contains_key("extra"));
        put(&mut ed, META, Some(&serde_json::json!({ "slashCommands": [{ "name": "ping" }] })), |v| v.clone());
        assert_eq!(docs_of(&mut ed)[META]["slashCommands"][0]["name"], "ping");

        // A guest's copy is a project that opens, and never receives .env or .circuit/local.json.
        let copy = dir.join("copy");
        write_copy(&copy, &other_files(&dir.join("bot")), &docs_of(&mut ed)).unwrap();
        write_copy(
            &copy,
            &BTreeMap::from([
                ("../outside.txt".to_string(), "x".to_string()),
                (".env".to_string(), "DISCORD_TOKEN=secret".to_string()),
                (".circuit/local.json".to_string(), "{}".to_string()),
            ]),
            &Docs::new(),
        )
        .unwrap();
        assert!(!dir.join("outside.txt").exists(), "nothing lands outside the folder");
        assert!(!copy.join(".env").exists() && !copy.join(".circuit/local.json").exists(), "secrets and local settings never arrive");
        write_copy(&copy, &other_files(&dir.join("bot")), &docs_of(&mut ed)).unwrap();
        assert!(circuit_core::project::is_layout_3(&copy), "guest copy preserves layout 3");
        let opened = circuit_core::Project::load(&copy).unwrap();
        assert_eq!((opened.meta.name.as_str(), opened.workspaces["main"].nodes.len()), ("Bot", 2));
        assert_eq!(opened.meta.data["slashCommands"][0]["name"], "ping");
        assert!(guest_folder("xc-live:https://relay.example/0123abcd#KEY").ends_with("0123abcd"));

        // A plugin goes over as text and lands among the copy's own
        // plugins, which only load after a yes; nothing lands elsewhere.
        let plugin = dir.join("my.plugin");
        std::fs::create_dir_all(plugin.join("blocks").join("fun")).unwrap();
        std::fs::create_dir_all(plugin.join("node_modules").join("x")).unwrap();
        std::fs::write(plugin.join("plugin.toml"), "id = \"my.plugin\"\nname = \"Mine\"\nversion = \"1.0.0\"\n").unwrap();
        std::fs::write(plugin.join("blocks").join("fun").join("hi.js"), [0u8, 159, 146, 150]).unwrap();
        std::fs::write(plugin.join("node_modules").join("x").join("big.js"), "not passed on").unwrap();
        let text = pack_plugin(&plugin).unwrap();
        assert!(!text.contains("node_modules"));
        unpack_plugin(&copy, "my.plugin", &text).unwrap();
        assert_eq!(std::fs::read(copy.join("plugins/my.plugin/blocks/fun/hi.js")).unwrap(), [0u8, 159, 146, 150]);
        assert_eq!(crate::editor::trust::own_plugins(&copy).iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), ["my.plugin"]);
        let evil = serde_json::json!({ "../../outside.js": "eA==", "ok.js": "eA==", "C:/x.js": "eA==" }).to_string();
        unpack_plugin(&copy, "other", &evil).unwrap();
        assert!(copy.join("plugins/other/ok.js").is_file() && !dir.join("outside.js").exists() && !copy.join("outside.js").exists());
        assert!(unpack_plugin(&copy, "../x", &text).is_err() && unpack_plugin(&copy, "a/b", &text).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Two editors in one session over a relay (`XC_RELAY_TEST` is its
    /// address): the guest arrives, watches, is let change blocks, and both
    /// end up the same. Skipped without one.
    #[test]
    fn two_apps_in_one_session() {
        let Ok(relay) = std::env::var("XC_RELAY_TEST") else { return };
        let dir = std::env::temp_dir().join(format!("xc-live-two-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        // SAFETY: only this test, run by hand, sets it.
        unsafe { std::env::set_var("XC_CIRCUIT_DATA", dir.join("data")) };
        let ctx = egui::Context::default();
        let mut host_ed = editor(&dir.join("bot"), "Bot");
        let mut host = LiveUi::new();
        host.open();
        host.name = "Ada".into();
        host.relay = relay;
        host.start(&mut host_ed);
        let mut guest_ed = editor(&dir.join("other"), "Other");
        let mut guest = LiveUi::new();
        guest.name = "Grace".into();
        let turn = |host: &mut LiveUi, host_ed: &mut Editor, guest: &mut LiveUi, guest_ed: &mut Editor, until: &mut dyn FnMut(&LiveUi, &Editor, &LiveUi, &Editor) -> bool| {
            for _ in 0..400 {
                host_ed.history.track(host_ed.project.as_ref().unwrap(), true);
                host.poll(host_ed, &ctx, "stopped");
                if let Some(project) = guest_ed.project.as_ref() {
                    guest_ed.history.track(project, true);
                }
                guest.poll(guest_ed, &ctx, "stopped");
                if let Some(folder) = guest.arrive.take() {
                    guest_ed.open_project(&folder);
                }
                if until(host, host_ed, guest, guest_ed) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            panic!("it didn't happen: host says {:?}, guest says {:?}", host.said, guest.said);
        };
        let invite_of = |ui: &LiveUi| match ui.session.as_ref().map(|s| &s.role) {
            Some(Role::Host { invite, .. }) => invite.clone(),
            _ => None,
        };
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |h, _, _, _| invite_of(h).is_some());
        guest.invite = invite_of(&host).unwrap();
        guest.join();
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, g, ged| g.is_guest() && ged.project.as_ref().is_some_and(|p| p.meta.name == "Bot"));
        assert_eq!(host.status().as_deref(), Some("Live: 1 guests"));

        // The host adds a block: the guest sees it.
        let log = |text: &str| Node { block: "core.log@1".into(), values: serde_json::json!({ "message": text }).as_object().cloned().unwrap(), ..Default::default() };
        host_ed.project.as_mut().unwrap().workspaces["main"].nodes.insert("1".into(), log("from the host"));
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, _, ged| ged.project.as_ref().unwrap().workspaces["main"].nodes.contains_key("1"));
        // The guest only watches: their block is taken back.
        guest_ed.project.as_mut().unwrap().workspaces["main"].nodes.insert("2".into(), log("from the guest"));
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, g, ged| !ged.project.as_ref().unwrap().workspaces["main"].nodes.contains_key("2") && g.said.as_ref().is_some_and(|(_, t)| t.contains("may not change the blocks")));
        assert_eq!(host_ed.project.as_ref().unwrap().workspaces["main"].nodes.len(), 1);
        // Let in: now it arrives at the host's.
        if let Some(Session { wire, role: Role::Host { side, .. }, .. }) = host.session.as_mut() {
            let id = side.guests.keys().next().unwrap().clone();
            for (to, msg) in side.allow(&id, Perms { blocks: Blocks::All, ..Default::default() }) {
                wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap());
            }
        }
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, g, _| matches!(g.session.as_ref().map(|s| &s.role), Some(Role::Guest { side, .. }) if side.perms.blocks == Blocks::All));
        guest_ed.project.as_mut().unwrap().workspaces["main"].nodes.insert("2".into(), log("from the guest"));
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, hed, _, _| hed.project.as_ref().unwrap().workspaces["main"].nodes.values().any(|n| n.values["message"] == "from the guest"));
        let said = |ed: &Editor| -> BTreeSet<String> { ed.project.as_ref().unwrap().workspaces["main"].nodes.values().map(|n| format!("{} {}", n.uid, n.values["message"])).collect() };
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, hed, _, ged| said(hed).len() == 2 && said(hed) == said(ged));

        // Where the guest is shows at the host's: the workspace, the
        // pointer, and the block they have selected.
        let block = guest_ed.project.as_ref().unwrap().workspaces["main"].nodes.keys().next().unwrap().clone();
        guest_ed.active_workspace = Some("main".into());
        guest_ed.selected = Some(("main".into(), block.clone()));
        guest_ed.views.entry("main".into()).or_default().pointer = Some(egui::pos2(120.0, 80.0));
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, hed, _, _| hed.live_others.iter().any(|o| o.name == "Grace" && o.ws == "main" && o.at == Some([120.0, 80.0]) && o.selected == [block.clone()]));
        host_ed.active_workspace = Some("main".into());
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, _, ged| ged.live_others.iter().any(|o| o.name == "Ada" && o.ws == "main"));

        // What the host's console says reaches the guest.
        host_ed.log(Level::Success, "Bot ready, says the host's console");
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, _, ged| ged.log.iter().any(|l| l.text == "Bot ready, says the host's console" && l.level == Level::Success));

        // The bot: a guest's Run is refused until the host allows it.
        guest.ask_power(&mut guest_ed, Power::Start);
        assert!(guest_ed.log.last().unwrap().text.contains("only they can start it") && host.power.is_none());
        if let Some(Session { wire, role: Role::Host { side, .. }, .. }) = host.session.as_mut() {
            let id = side.guests.keys().next().unwrap().clone();
            for (to, msg) in side.allow(&id, Perms { blocks: Blocks::All, power: true, ..Default::default() }) {
                wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap());
            }
        }
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, g, _| matches!(g.session.as_ref().map(|s| &s.role), Some(Role::Guest { side, .. }) if side.perms.power));
        guest.ask_power(&mut guest_ed, Power::Start);
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |h, _, _, _| h.power == Some(Power::Start));
        assert!(host_ed.log.iter().any(|l| l.text == "Grace started the bot"));

        // What the host read with the bot's token: the profile reaches
        // every guest, the servers only one who may see them.
        host_ed.bot_profile.show(crate::bot::profile::BotProfile { name: "Circuit Bot".into(), avatar: None });
        let servers = std::sync::Arc::new(vec![crate::bot::servers::Server { id: "1".into(), name: "My server".into(), channels: vec![crate::bot::servers::Channel { id: "2".into(), name: "general".into(), kind: 0, parent: None, position: 0 }], roles: Vec::new() }]);
        host_ed.servers.show(servers.clone());
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, _, ged| ged.bot_profile.shown.as_ref().is_some_and(|p| p.name == "Circuit Bot"));
        assert!(guest_ed.servers.shown.is_none(), "not without the leave for it");
        if let Some(Session { wire, role: Role::Host { side, .. }, .. }) = host.session.as_mut() {
            let id = side.guests.keys().next().unwrap().clone();
            for (to, msg) in side.allow(&id, Perms { blocks: Blocks::All, power: true, servers: true, ..Default::default() }) {
                wire.send(to.as_deref(), serde_json::to_value(&msg).unwrap());
            }
        }
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, _, ged| ged.servers.shown.as_deref() == Some(&*servers));

        // A block that ran at the host's lights up at the guest's; the
        // value on its wire stays the host's without the leave for it.
        let now = Instant::now() + Duration::from_millis(5);
        std::thread::sleep(Duration::from_millis(30));
        host_ed.activity.insert(("main".into(), "1".into()), crate::bot::Activity { at: now, error: None, ms: Some((12.0, now)) });
        host_ed.wire_values.insert(("main".into(), "1".into(), "result".into()), ("a member's message".into(), now));
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, _, ged| ged.activity.get(&("main".to_string(), "1".to_string())).is_some_and(|a| a.ms.map(|m| m.0) == Some(12.0)));
        assert!(guest_ed.wire_values.is_empty());

        // The guest's connection drops, with a block of theirs not sent
        // yet: they get back in as who they were, and the block arrives.
        guest_ed.project.as_mut().unwrap().workspaces["main"].nodes.insert("7".into(), log("made while away"));
        guest.retry = Some((Instant::now(), 1));
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, g, _| g.retry.is_none() && g.said.as_ref().is_some_and(|(ok, text)| *ok && text.contains("Back in")));
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |h, hed, _, _| {
            let Some(Role::Host { side, .. }) = h.session.as_ref().map(|s| &s.role) else { return false };
            side.guests.len() == 1 && side.guests.values().all(|g| g.name == "Grace" && g.perms.power && g.perms.servers) && hed.project.as_ref().unwrap().workspaces["main"].nodes.values().any(|n| n.values["message"] == "made while away")
        });

        // The host ends it: over for the guest, whose copy stays open.
        host.end();
        turn(&mut host, &mut host_ed, &mut guest, &mut guest_ed, &mut |_, _, g, _| !g.is_guest());
        assert!(guest.said.as_ref().unwrap().1.contains("over") && guest_ed.live_others.is_empty(), "and the pointers are gone");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn activity_diff_coalescing_and_builder_sync() {
        let dir = std::env::temp_dir().join(format!("xc-live-activity-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut ed = editor(&dir.join("bot"), "Bot");

        // Workspace create / rename / delete.
        let ws_empty = serde_json::json!({ "name": "Main", "nodes": {}, "links": [] });
        let created = summarize_doc_change("main", None, Some(&ws_empty), &ed.reg, "host", "Ada");
        assert_eq!(created.len(), 1);
        assert!(created[0].summary.contains("Created workspace Main"));

        // Add block -> edit Embed -> move block -> connect wire -> delete block.
        let with_send = serde_json::json!({
            "name": "Main",
            "nodes": {
                "1": { "block": "core.log@1", "at": [0.0, 0.0], "values": { "message": "hi" } },
                "2": { "block": "discord.build_embed@2", "at": [200.0, 0.0], "values": { "embed": { "title": "Old" } } }
            },
            "links": []
        });
        let added = summarize_doc_change("main", Some(&ws_empty), Some(&with_send), &ed.reg, "g1", "Grace");
        assert!(added.iter().any(|e| e.summary.contains("Added 2 blocks") && e.verb.as_deref() == Some("added")));

        let mut edited_embed = with_send.clone();
        edited_embed["nodes"]["2"]["values"]["embed"] = serde_json::json!({ "title": "New" });
        let emb = summarize_doc_change("main", Some(&with_send), Some(&edited_embed), &ed.reg, "g1", "Grace");
        assert_eq!(emb.len(), 1);
        assert!(emb[0].summary.contains("Edited Embed on"), "{:?}", emb[0]);
        assert_eq!(emb[0].builder.as_deref(), Some("embed:main:2:embed"));
        assert_eq!(emb[0].verb.as_deref(), Some("edited Embed"));

        let mut moved = edited_embed.clone();
        moved["nodes"]["1"]["at"] = serde_json::json!([40.0, 80.0]);
        let mv = summarize_doc_change("main", Some(&edited_embed), Some(&moved), &ed.reg, "host", "Ada");
        assert_eq!(mv.len(), 1);
        assert!(mv[0].summary.contains("Moved Log (#1) in Main"));
        assert_eq!(mv[0].verb.as_deref(), Some("moved"));

        let mut wired = moved.clone();
        wired["links"] = serde_json::json!(["1.next > 2.in"]);
        let wr = summarize_doc_change("main", Some(&moved), Some(&wired), &ed.reg, "host", "Ada");
        assert_eq!(wr.len(), 1);
        assert!(wr[0].summary.contains("Connected #1 to #2 in Main"));

        // Slash commands diff.
        let meta0 = serde_json::json!({ "slashCommands": [] });
        let meta1 = serde_json::json!({ "slashCommands": [{ "name": "ping", "description": "Pong" }] });
        let sc = summarize_doc_change(META, Some(&meta0), Some(&meta1), &ed.reg, "g1", "Grace");
        assert_eq!(sc.len(), 1);
        assert!(sc[0].summary.contains("Added slash command /ping"));
        assert_eq!(sc[0].builder.as_deref(), Some("slash"));

        // Coalescing: rapid identical edits by same person stay 1 entry; different person stays separate.
        let mut log = Vec::new();
        let t0 = Instant::now();
        push_activity(&mut log, emb[0].clone(), t0);
        push_activity(&mut log, emb[0].clone(), t0 + Duration::from_secs(2));
        assert_eq!(log.len(), 1, "rapid edits on same target coalesce");
        push_activity(&mut log, mv[0].clone(), t0 + Duration::from_secs(2));
        assert_eq!(log.len(), 2, "different actor/target is a new entry");

        // Remote edit highlight respects skip_id.
        apply_live_edit_highlights(&mut ed, &emb, Some("g1"));
        assert!(ed.live_edits.is_empty(), "own edits do not highlight locally");
        apply_live_edit_highlights(&mut ed, &emb, Some("host"));
        assert!(ed.live_edits.contains_key(&("main".into(), "2".into())));

        // Builder incoming follow_project 3-way merge on an open Embed Builder.
        let mut embed_node = Node { block: "discord.build_embed@2".into(), ..Default::default() };
        embed_node.values.insert("embed".into(), serde_json::json!({ "title": "Base", "description": "Old" }));
        ed.project.as_mut().unwrap().workspaces["main"].nodes.insert("5".into(), embed_node);
        crate::builders::embed::open(&mut ed, "main", "5", "embed");
        let bid = ed.builders.open_list()[0].1;
        // Local user changes title in draft; remote peer changes description in project.
        ed.builders.get_embed_mut(bid).unwrap().draft.title = "Local Title".into();
        ed.project.as_mut().unwrap().workspaces["main"].nodes.get_mut("5").unwrap().values.insert(
            "embed".into(),
            serde_json::json!({ "title": "Base", "description": "Remote Description" }),
        );
        crate::builders::embed::follow_project(&mut ed, bid);
        let merged = &ed.builders.get_embed(bid).unwrap().draft;
        assert_eq!(merged.title, "Local Title");
        assert_eq!(merged.description, "Remote Description");

        // Location formatting for canvas, builder, slash commands and idle.
        let p_builder = Presence { ws: Some("main".into()), builder: Some("embed:main:5:embed".into()), ..Default::default() };
        assert_eq!(describe_location(Some(&p_builder), ed.project.as_ref()), "Main › Embed Builder #5");
        let p_slash = Presence { builder: Some("slash".into()), ..Default::default() };
        assert_eq!(describe_location(Some(&p_slash), ed.project.as_ref()), "Slash Commands");
        assert_eq!(describe_location(None, ed.project.as_ref()), "Idle");

        // Role labels, request descriptions, and local read-only editor guardrails.
        assert_eq!(role_name(RolePreset::Viewer), "Viewer");
        assert_eq!(role_name(RolePreset::Editor), "Editor");
        assert_eq!(role_name(RolePreset::CoHost), "Co-host");
        assert_eq!(role_name(RolePreset::Custom), "Custom");
        assert_eq!(describe_request("Grace", &PermRequest::Workspace { ws: "main".into() }, ed.project.as_ref()), "Grace asked to edit blocks in Main");
        assert_eq!(describe_request("Grace", &PermRequest::Commands, ed.project.as_ref()), "Grace asked to edit slash commands");
        assert_eq!(describe_request("Grace", &PermRequest::Editor, ed.project.as_ref()), "Grace asked for edit access");

        // Viewer guest cannot mutate blocks locally; Editor guest can; paused guest cannot.
        ed.live_perms = Some(Some(Perms::viewer()));
        ed.live_paused = false;
        assert!(!ed.live_can_edit_blocks("main") && !ed.live_can_edit_workspaces() && !ed.live_can_edit_commands() && !ed.live_can_control_bot());
        assert!(ed.add_node("main", "core.log", egui::Pos2::ZERO).is_none());
        ed.live_perms = Some(Some(Perms::editor()));
        assert!(ed.live_can_edit_blocks("main") && ed.live_can_edit_workspaces() && ed.live_can_edit_commands() && !ed.live_can_control_bot());
        assert!(ed.add_node("main", "core.log", egui::Pos2::ZERO).is_some());
        ed.live_paused = true;
        assert!(!ed.live_can_edit_blocks("main") && !ed.live_can_edit_workspaces() && !ed.live_can_edit_commands());
        assert!(ed.add_node("main", "core.log", egui::Pos2::ZERO).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
