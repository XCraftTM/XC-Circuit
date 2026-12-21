//! A live session: several people in one project at once.
//!
//! One of them is the **host**: the project is theirs, they hold the one
//! true state of it, and they alone save it and run the bot. The others are
//! **guests**. A guest's app sends what its workspace looks like now and
//! which of the host's versions that started from; the host puts it
//! together with what it has (by what the files hold, as when two stored
//! versions meet: [`crate::json`]), and tells everyone the result. Where
//! both changed the same thing, the host's stays, so nothing needs asking.
//!
//! This module is that exchange alone, as two state machines that take and
//! give messages: no network, no window. A project is a set of documents by
//! key: each workspace under its key, and [`META`] for what belongs to the
//! project as a whole.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Side, json};

/// The document that holds what isn't a workspace: the slash commands.
pub const META: &str = "@meta";
/// How many of a document's earlier versions the host keeps, to put a
/// guest's change together with what happened since the guest's version.
const PAST: usize = 64;

/// A project as the session sees it: its documents by key.
pub type Docs = BTreeMap<String, Value>;
/// One outgoing host message: `(recipient_id_or_all, msg)`.
pub type Outgoing = (Option<String>, Msg);
/// One changed document: `(key, before, after)`.
pub type DocDiff = (String, Option<Value>, Option<Value>);

/// Which workspaces a guest may change the blocks of.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Blocks {
    #[default]
    None,
    All,
    /// These workspaces only.
    Only(BTreeSet<String>),
}

/// Built-in permission presets for live session guests.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RolePreset {
    /// Watch only: follow pointers, inspect blocks and previews live.
    Viewer,
    /// Edit blocks everywhere, slash commands and workspaces (no bot control or live member/server data).
    Editor,
    /// Full access: editing plus bot control, server pickers and live wire values.
    CoHost,
    /// Fine-tuned combination of permissions or specific workspaces.
    Custom,
}

/// What a guest may do. A new guest starts with the host's default (Viewer).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Perms {
    /// Start, stop and restart the bot (at the host's).
    #[serde(default)]
    pub power: bool,
    /// Make, change and delete slash commands.
    #[serde(default)]
    pub commands: bool,
    /// Make, rename, move, turn on and off, and delete workspaces.
    #[serde(default)]
    pub workspaces: bool,
    /// Change blocks, wires and notes.
    #[serde(default)]
    pub blocks: Blocks,
    /// See the bot's servers, channels and roles in pickers. Without it a
    /// field only shows the id that is in it.
    #[serde(default)]
    pub servers: bool,
    /// See the values that went through the wires when the bot ran: those
    /// hold real members' names and messages. Which blocks ran, how long
    /// they took and what failed, everyone sees.
    #[serde(default)]
    pub values: bool,
}

impl Perms {
    pub fn viewer() -> Self {
        Self::default()
    }

    pub fn editor() -> Self {
        Self { power: false, commands: true, workspaces: true, blocks: Blocks::All, servers: false, values: false }
    }

    pub fn co_host() -> Self {
        Self { power: true, commands: true, workspaces: true, blocks: Blocks::All, servers: true, values: true }
    }

    pub fn from_preset(preset: RolePreset) -> Self {
        match preset {
            RolePreset::Viewer | RolePreset::Custom => Self::viewer(),
            RolePreset::Editor => Self::editor(),
            RolePreset::CoHost => Self::co_host(),
        }
    }

    pub fn preset(&self) -> RolePreset {
        if *self == Self::viewer() {
            RolePreset::Viewer
        } else if *self == Self::editor() {
            RolePreset::Editor
        } else if *self == Self::co_host() {
            RolePreset::CoHost
        } else {
            RolePreset::Custom
        }
    }

    /// Whether this permission set allows editing blocks in workspace `key`.
    pub fn blocks_of(&self, key: &str) -> bool {
        match &self.blocks {
            Blocks::All => true,
            Blocks::None => false,
            Blocks::Only(keys) => keys.contains(key),
        }
    }

    /// Non-destructively grants what a guest requested.
    pub fn grant(&mut self, request: &PermRequest) {
        match request {
            PermRequest::Workspace { ws } => match &mut self.blocks {
                Blocks::All => {}
                Blocks::None => self.blocks = Blocks::Only(BTreeSet::from([ws.clone()])),
                Blocks::Only(keys) => {
                    keys.insert(ws.clone());
                }
            },
            PermRequest::Commands => self.commands = true,
            PermRequest::Power => self.power = true,
            PermRequest::Editor => {
                self.blocks = Blocks::All;
                self.commands = true;
                self.workspaces = true;
            }
        }
    }
}

/// An edit permission a guest asks the host for.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PermRequest {
    /// Edit blocks in one specific workspace.
    Workspace { ws: String },
    /// Edit slash commands.
    Commands,
    /// Start and stop the bot.
    Power,
    /// General Editor access (blocks everywhere, slash commands, workspaces).
    Editor,
}

/// Where someone in the session is: for the others to see.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Presence {
    /// Who: a guest's id, or `host`. The host fills it in.
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// The workspace they are in.
    pub ws: Option<String>,
    /// Their pointer there, in the canvas's own measure.
    pub at: Option<[f32; 2]>,
    /// The blocks they have selected there.
    #[serde(default)]
    pub selected: Vec<String>,
    /// Which builder they currently have focused (`"{kind}:{ws}:{node}:{field}"` or `"slash"`).
    #[serde(default)]
    pub builder: Option<String>,
}

/// One entry in the session's shared activity log: who did what, and where.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActivityEntry {
    /// Who: `"host"` or a guest's id.
    pub who_id: String,
    /// Their display name.
    pub who: String,
    /// Short plain-English description (e.g. `"Added Send Message (#4) in Main"`).
    pub summary: String,
    /// Workspace key, when applicable (for clicking "Show").
    #[serde(default)]
    pub ws: Option<String>,
    /// Block id, when applicable (for clicking "Show").
    #[serde(default)]
    pub node: Option<String>,
    /// Builder target key (e.g. `"embed:main:4:embed"` or `"slash"`), when applicable.
    #[serde(default)]
    pub builder: Option<String>,
    /// Short action label for the canvas highlight chip (e.g. `"added"`, `"edited"`, `"edited Embed"`).
    #[serde(default)]
    pub verb: Option<String>,
}

/// What a guest with the leave for it asks of the bot at the host's.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Power {
    Start,
    Stop,
}

/// What the two sides tell each other.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "m", rename_all = "snake_case")]
pub enum Msg {
    /// A guest, on arriving. `ticket` is the one from an earlier
    /// [`Msg::Welcome`] of this session, when the guest's connection
    /// dropped and they are back: they are who they were, with what they
    /// were allowed.
    Hello {
        name: String,
        version: String,
        #[serde(default)]
        ticket: Option<String>,
    },
    /// The host's answer: the project as it is, and what the guest may do.
    /// `files` are the project's other files (the project file, the
    /// commands), as they would be stored.
    /// `ticket` lets this guest back in as themself after a dropped
    /// connection; `plugins` are the host's plugins that don't come with
    /// the app (id, version), which follow as [`Msg::Plugin`].
    Welcome {
        host: String,
        files: BTreeMap<String, String>,
        docs: Docs,
        rev: u64,
        perms: Perms,
        #[serde(default)]
        ticket: String,
        #[serde(default)]
        plugins: Vec<(String, String)>,
        /// The id this guest is known by in the session (for matching presence & activity).
        #[serde(default)]
        your_id: String,
        /// Whether the host currently paused all guest edits.
        #[serde(default)]
        paused: bool,
    },
    /// The host doesn't let the guest in.
    Refused { why: String },
    /// A guest's document as it is now, made from the host's version `rev`.
    /// `state` is `None` for a deleted one.
    Propose { key: String, rev: u64, state: Option<Value> },
    /// The host's document as it is now.
    Update { key: String, rev: u64, state: Option<Value> },
    /// The host didn't take a guest's change: the guest's copy goes back to
    /// this.
    Reset { key: String, rev: u64, state: Option<Value>, why: String },
    /// What the guest may do from now on (and whether guest editing is paused).
    Perms {
        perms: Perms,
        #[serde(default)]
        paused: bool,
    },
    /// A guest asks the host for an edit permission.
    RequestPerms { request: PermRequest },
    /// Where someone is. A guest's own goes to the host, who passes it on.
    Presence(Presence),
    /// Someone left: their pointer goes.
    Gone { id: String },
    /// A guest asks for the bot to be started or stopped at the host's.
    Power { action: Power },
    /// What the bot at the host's wrote to the console: the level, the text.
    Console { lines: Vec<(String, String)> },
    /// Whether the bot at the host's runs: `stopped`, `starting`, `running`.
    Bot { state: String },
    /// How the bot looks in Discord, for the previews: its name and its
    /// picture (as base64). Read by the host with its token; every guest
    /// gets it, so previews look the same for all.
    Profile { name: String, picture: Option<String> },
    /// The bot's servers with their channels and roles, for pickers: read
    /// by the host with its token, for guests with the leave for it. Empty
    /// for the others.
    Servers { servers: Value },
    /// Blocks that just ran at the host's: the workspace, the block, what
    /// went wrong if anything, and how long it took (ms).
    Ran { blocks: Vec<(String, String, Option<String>, Option<f64>)> },
    /// Values that just went through wires: the workspace, the block, the
    /// pin, the value as text. For guests with the leave for it.
    Values { values: Vec<(String, String, String, String)> },
    /// One of the host's plugins that doesn't come with the app, in parts:
    /// its files by path (as base64), as JSON text cut into pieces. The
    /// guest's app asks before it loads any of it.
    Plugin { id: String, version: String, part: usize, parts: usize, text: String },
    /// Shared session activity log entries (who changed what).
    Activity { entries: Vec<ActivityEntry> },
}

fn merge(key: &str, base: Option<&Value>, mine: &Value, theirs: &Value, keep: Side) -> Value {
    // Whose version stays also says whose blocks keep their numbers: the
    // host's, on both sides, so everyone ends up with the same.
    let side = keep;
    let keep = move |_: &str| Some(side);
    if key == META { json::merge_with(base, mine, theirs, &keep).value } else { json::workspace_numbered(base, mine, theirs, &keep, side).value }
}

/// What a change to a document needs leave for.
#[derive(Debug, Default, PartialEq, Eq)]
struct Needs {
    commands: bool,
    workspaces: bool,
    blocks: bool,
}

/// Whether a live-session document key is safe: `@meta` or a valid workspace stem.
pub fn valid_doc_key(key: &str) -> bool {
    key == META || circuit_core::project::is_valid_workspace_key(key)
}

fn non_empty_part(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Object(m)) => !m.is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        _ => false,
    }
}

fn needs(key: &str, base: Option<&Value>, proposed: Option<&Value>) -> Needs {
    if key == META {
        return Needs { commands: base != proposed, ..Default::default() };
    }
    let (Some(base), Some(proposed)) = (base, proposed) else {
        let has_blocks = proposed.is_some_and(|p| {
            ["nodes", "links", "notes", "zones"].iter().any(|k| non_empty_part(p.get(*k)))
        });
        return Needs { workspaces: true, blocks: has_blocks, ..Default::default() };
    };
    let mut out = Needs::default();
    let keys: BTreeSet<&String> = base.as_object().into_iter().flatten().map(|(k, _)| k).chain(proposed.as_object().into_iter().flatten().map(|(k, _)| k)).collect();
    for k in keys {
        if base.get(k) != proposed.get(k) {
            match k.as_str() {
                "nodes" | "links" | "notes" | "zones" => out.blocks = true,
                _ => out.workspaces = true,
            }
        }
    }
    out
}

/// A guest, as the host knows them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Guest {
    pub name: String,
    pub perms: Perms,
}

/// What the host's side asks for after taking something in.
#[derive(Debug, Default, PartialEq)]
pub struct HostTurn {
    /// Messages to send: to one guest, or to all (`None`).
    pub send: Vec<(Option<String>, Msg)>,
    /// Documents a guest changed: the key, what it was and what it is now
    /// (`None`: deleted). For the project in the window to follow.
    pub changed: Vec<(String, Option<Value>, Option<Value>)>,
    /// Where a guest is now.
    pub presence: Option<Presence>,
    /// A guest who may asked for the bot to be started or stopped.
    pub power: Option<Power>,
    /// Something to tell the host.
    pub notice: Option<String>,
    /// A guest arrived (or came back) and was let in.
    pub arrived: bool,
    /// Who caused `changed`, `power`, or `arrived`: `(guest_id, guest_name)`.
    pub actor: Option<(String, String)>,
    /// A guest asked the host for permission: `(guest_id, guest_name, request)`.
    pub perm_request: Option<(String, String, PermRequest)>,
}

pub struct HostSide {
    name: String,
    version: String,
    docs: Docs,
    rev: u64,
    /// Earlier versions by document: the version number, and the state.
    past: HashMap<String, VecDeque<(u64, Option<Value>)>>,
    pub guests: BTreeMap<String, Guest>,
    /// The ticket each guest was given, and the guests whose connection
    /// dropped, by their ticket: back in, they are who they were.
    issued: HashMap<String, String>,
    away: HashMap<String, Guest>,
    /// The host's plugins that don't come with the app (id, version), told
    /// to a guest on arriving.
    pub plugins: Vec<(String, String)>,
    /// Default permissions granted to brand-new guests (defaults to Viewer).
    pub default_perms: Perms,
    /// When true, brand-new guests are refused (reconnecting guests with a valid ticket still get back in).
    pub locked: bool,
    /// When true, all guest edits and bot power requests are temporarily blocked without losing per-guest permissions.
    pub paused: bool,
}

impl HostSide {
    /// `version` is the app's: a guest with another isn't let in.
    pub fn new(name: &str, version: &str, docs: Docs) -> HostSide {
        let past = docs.iter().map(|(k, v)| (k.clone(), VecDeque::from([(0, Some(v.clone()))]))).collect();
        HostSide {
            name: name.into(),
            version: version.into(),
            docs,
            rev: 0,
            past,
            guests: BTreeMap::new(),
            issued: HashMap::new(),
            away: HashMap::new(),
            plugins: Vec::new(),
            default_perms: Perms::viewer(),
            locked: false,
            paused: false,
        }
    }

    pub fn docs(&self) -> &Docs {
        &self.docs
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    fn record(&mut self, key: &str, state: Option<Value>) -> u64 {
        self.rev += 1;
        let is_deleted = state.is_none();
        match &state {
            Some(v) => drop(self.docs.insert(key.to_string(), v.clone())),
            None => drop(self.docs.remove(key)),
        }
        let past = self.past.entry(key.to_string()).or_default();
        past.push_back((self.rev, state));
        while past.len() > PAST {
            past.pop_front();
        }
        // Keep history of deleted keys bounded so long sessions don't leak memory.
        if is_deleted && self.past.len() > self.docs.len() + 128 {
            let mut deleted: Vec<(String, u64)> = self
                .past
                .iter()
                .filter(|(k, _)| !self.docs.contains_key(*k) && k.as_str() != key)
                .map(|(k, q)| (k.clone(), q.back().map_or(0, |(r, _)| *r)))
                .collect();
            deleted.sort_by_key(|(_, r)| *r);
            for (old_key, _) in deleted.into_iter().take(self.past.len().saturating_sub(self.docs.len() + 64)) {
                self.past.remove(&old_key);
            }
        }
        self.rev
    }

    /// The version a document has now (0: as when the session started).
    fn rev_of(&self, key: &str) -> u64 {
        self.past.get(key).and_then(|p| p.back()).map_or(0, |(rev, _)| *rev)
    }

    /// The host changed the project themself: `now` is all of it. Gives the
    /// news for the guests.
    pub fn local(&mut self, now: &Docs) -> Vec<(Option<String>, Msg)> {
        self.local_diff(now).0
    }

    /// Like [`Self::local`], also returning `(key, before, after)` for each
    /// document that changed (so the host can record an activity log).
    pub fn local_diff(&mut self, now: &Docs) -> (Vec<Outgoing>, Vec<DocDiff>) {
        let keys: BTreeSet<String> = self.docs.keys().chain(now.keys()).cloned().collect();
        let mut out = Vec::new();
        let mut diffs = Vec::new();
        for key in keys {
            if self.docs.get(&key) != now.get(&key) {
                let before = self.docs.get(&key).cloned();
                let state = now.get(&key).cloned();
                let rev = self.record(&key, state.clone());
                out.push((None, Msg::Update { key: key.clone(), rev, state: state.clone() }));
                diffs.push((key, before, state));
            }
        }
        (out, diffs)
    }

    /// A guest is gone: left, or their connection dropped. With their
    /// ticket they can come back as who they were. Gives the news for the
    /// others.
    pub fn left(&mut self, id: &str) -> Vec<(Option<String>, Msg)> {
        match self.guests.remove(id) {
            Some(guest) => {
                if let Some(ticket) = self.issued.remove(id) {
                    if self.away.len() >= 64
                        && let Some(drop_key) = self.away.keys().next().cloned()
                    {
                        self.away.remove(&drop_key);
                    }
                    self.away.insert(ticket, guest);
                }
                vec![(None, Msg::Gone { id: id.to_string() })]
            }
            None => Vec::new(),
        }
    }

    /// The host sent a guest away: their ticket is void.
    pub fn sent_away(&mut self, id: &str) -> Vec<(Option<String>, Msg)> {
        self.issued.remove(id);
        self.left(id)
    }

    /// Where the host is, for the guests.
    pub fn presence(&self, mut here: Presence) -> Vec<(Option<String>, Msg)> {
        here.id = "host".into();
        here.name = self.name.clone();
        vec![(None, Msg::Presence(here))]
    }

    /// Changes what a guest may do, and tells them.
    pub fn allow(&mut self, id: &str, perms: Perms) -> Vec<(Option<String>, Msg)> {
        let paused = self.paused;
        match self.guests.get_mut(id) {
            Some(guest) => {
                guest.perms = perms.clone();
                vec![(Some(id.to_string()), Msg::Perms { perms, paused })]
            }
            None => Vec::new(),
        }
    }

    /// Sets every connected guest to `perms` and tells each of them.
    pub fn allow_all(&mut self, perms: Perms) -> Vec<Outgoing> {
        let paused = self.paused;
        let mut out = Vec::new();
        for (id, guest) in self.guests.iter_mut() {
            if guest.perms != perms {
                guest.perms = perms.clone();
                out.push((Some(id.clone()), Msg::Perms { perms: perms.clone(), paused }));
            }
        }
        out
    }

    /// Non-destructively pauses or resumes guest edits without changing anyone's configured permissions.
    pub fn set_paused(&mut self, paused: bool) -> Vec<Outgoing> {
        if self.paused == paused {
            return Vec::new();
        }
        self.paused = paused;
        self.guests.iter().map(|(id, g)| (Some(id.clone()), Msg::Perms { perms: g.perms.clone(), paused })).collect()
    }

    /// Takes a guest's message. `files` are the project's other files, for
    /// a guest that just arrived.
    pub fn receive(&mut self, from: &str, msg: Msg, files: &BTreeMap<String, String>) -> HostTurn {
        let mut turn = HostTurn::default();
        let to = Some(from.to_string());
        match msg {
            Msg::Hello { name, version, ticket } => {
                if version != self.version {
                    let who = if newer(&version, &self.version) { "the host" } else { "you" };
                    turn.send.push((to, Msg::Refused { why: format!("The session's host has XC Circuit {} and you have {version}: both need the same version, so {who} must update.", self.version) }));
                    return turn;
                }
                let name: String = name.trim().chars().take(40).collect();
                // Back after a dropped connection: who they were. Anyone
                // else starts as a watcher.
                // The old connection may not be known to be gone yet when
                // the new one is here: then it is taken over.
                let still_here = ticket.as_ref().and_then(|t| self.issued.iter().find(|(_, issued)| *issued == t).map(|(id, _)| id.clone()));
                let known = match still_here {
                    Some(old) => {
                        self.issued.remove(&old);
                        turn.send.push((None, Msg::Gone { id: old.clone() }));
                        self.guests.remove(&old)
                    }
                    None => ticket.and_then(|t| self.away.remove(&t)),
                };
                let guest = match known {
                    Some(g) => g,
                    None if self.locked => {
                        turn.send.push((to, Msg::Refused { why: "This session is locked by the host.".into() }));
                        return turn;
                    }
                    None => Guest { name: if name.is_empty() { "Guest".into() } else { name }, perms: self.default_perms.clone() },
                };
                let ticket = new_ticket();
                turn.send.push((to, Msg::Welcome { host: self.name.clone(), files: files.clone(), docs: self.docs.clone(), rev: self.rev, perms: guest.perms.clone(), ticket: ticket.clone(), plugins: self.plugins.clone(), your_id: from.to_string(), paused: self.paused }));
                turn.actor = Some((from.to_string(), guest.name.clone()));
                self.issued.insert(from.to_string(), ticket);
                self.guests.insert(from.to_string(), guest);
                turn.arrived = true;
            }
            Msg::Propose { key, rev, state } => {
                let Some(guest) = self.guests.get(from) else { return turn };
                if !valid_doc_key(&key) {
                    turn.send.push((to, Msg::Refused { why: "Invalid workspace key.".into() }));
                    return turn;
                }
                let now = self.docs.get(&key).cloned();
                let now_rev = self.rev_of(&key);
                // What the guest started from: that version, if it is still
                // known. A document the guest made has none.
                let base = match self.past.get(&key) {
                    Some(past) => match past.iter().rev().find(|(r, _)| *r <= rev) {
                        Some((_, state)) => state.clone(),
                        // Too long ago: the guest gets the newest and tries again.
                        None => {
                            turn.send.push((to, Msg::Update { key, rev: now_rev, state: now }));
                            return turn;
                        }
                    },
                    None => None,
                };
                let wants = needs(&key, base.as_ref(), state.as_ref());
                let any_change = wants.commands || wants.workspaces || wants.blocks;
                let why = if any_change && self.paused {
                    Some("The host paused editing for now.")
                } else if wants.commands && !guest.perms.commands {
                    Some("You may not change the slash commands in this session.")
                } else if wants.workspaces && !guest.perms.workspaces {
                    Some("You may not make, rename or delete workspaces in this session.")
                } else if wants.blocks && !guest.perms.blocks_of(&key) {
                    Some("You may not change the blocks of this workspace in this session.")
                } else {
                    None
                };
                if let Some(why) = why {
                    turn.send.push((to, Msg::Reset { key, rev: now_rev, state: now, why: why.into() }));
                    return turn;
                }
                let merged = match (&now, &state) {
                    // Deleted by the guest: gone, unless the host changed it since.
                    (Some(mine), None) => (base.as_ref() != Some(mine)).then(|| mine.clone()),
                    // Deleted here meanwhile: it stays deleted.
                    (None, Some(theirs)) => base.is_none().then(|| theirs.clone()),
                    (Some(mine), Some(theirs)) => Some(merge(&key, base.as_ref(), mine, theirs, Side::Mine)),
                    (None, None) => None,
                };
                let actor_name = guest.name.clone();
                if merged != now {
                    let rev = self.record(&key, merged.clone());
                    turn.send.push((None, Msg::Update { key: key.clone(), rev, state: merged.clone() }));
                    turn.changed.push((key, now, merged));
                    turn.actor = Some((from.to_string(), actor_name));
                } else if merged != state {
                    // Nothing of it was new, or the host's side won: the
                    // guest's copy follows.
                    turn.send.push((to, Msg::Update { key, rev: now_rev, state: now }));
                }
            }
            Msg::Presence(mut here) => {
                let Some(guest) = self.guests.get(from) else { return turn };
                here.id = from.to_string();
                here.name = guest.name.clone();
                // To the others, not back to where it came from.
                for other in self.guests.keys().filter(|id| id.as_str() != from) {
                    turn.send.push((Some(other.clone()), Msg::Presence(here.clone())));
                }
                turn.presence = Some(here);
            }
            Msg::Power { action } => {
                let Some(guest) = self.guests.get(from) else { return turn };
                if self.paused {
                    turn.send.push((to, Msg::Refused { why: "The host paused editing for now.".into() }));
                } else if guest.perms.power {
                    turn.power = Some(action);
                    turn.actor = Some((from.to_string(), guest.name.clone()));
                    turn.notice = Some(format!("{} {} the bot", guest.name, if action == Power::Start { "started" } else { "stopped" }));
                } else {
                    turn.send.push((to, Msg::Refused { why: "You may not start or stop the bot in this session.".into() }));
                }
            }
            Msg::RequestPerms { request } => {
                let Some(guest) = self.guests.get(from) else { return turn };
                // Validate workspace keys on workspace-specific requests.
                if let PermRequest::Workspace { ws } = &request
                    && !valid_doc_key(ws)
                {
                    return turn;
                }
                turn.perm_request = Some((from.to_string(), guest.name.clone(), request));
            }
            _ => {}
        }
        turn
    }
}

/// A guest deleted a document the host has as `theirs`; `before` is the
/// host's version the delete started from. Unchanged since, it stays
/// deleted (the delete is on its way). Changed by the host since, the host's
/// version comes back, as the host keeps it too: kept deleted here, the
/// guest would ask again to delete the newer version, and the host's change
/// would be lost.
fn deleted_here(before: Option<&Value>, theirs: &Value) -> Option<Value> {
    (before != Some(theirs)).then(|| theirs.clone())
}

/// A ticket nobody can guess: 128 cryptographically random bits from the OS.
fn new_ticket() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("OS CSPRNG unavailable");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Whether version `a` is newer than `b` (`0.3.1` against `0.3.0`).
fn newer(a: &str, b: &str) -> bool {
    let parts = |v: &str| -> Vec<u64> { v.split(['.', '-']).map(|p| p.parse().unwrap_or(0)).collect() };
    parts(a) > parts(b)
}

/// What the guest's side asks for after taking something in.
#[derive(Debug, Default, PartialEq)]
pub struct GuestTurn {
    /// Documents to change in the guest's project: the key, the host's
    /// state before, the host's state now, and what the guest's copy
    /// becomes (`None`: deleted).
    pub apply: Vec<Applied>,
    /// Something to tell the guest.
    pub notice: Option<String>,
    /// The session's project, on arriving.
    pub welcome: Option<(String, BTreeMap<String, String>, Docs)>,
    /// Back in after a dropped connection: the copy stays, and follows
    /// what happened meanwhile (`apply`).
    pub back: bool,
    /// The host's plugins that don't come with the app (id, version).
    pub plugins: Vec<(String, String)>,
    /// Not let in: why.
    pub refused: Option<String>,
    /// Where someone else is now.
    pub presence: Option<Presence>,
    /// Someone who left: their id.
    pub gone: Option<String>,
    /// What the bot at the host's wrote: the level, the text.
    pub console: Vec<(String, String)>,
    /// Whether the bot at the host's runs.
    pub bot: Option<String>,
    /// The messages that only carry something to show ([`Msg::Profile`],
    /// [`Msg::Servers`], [`Msg::Ran`], [`Msg::Values`]), as they came.
    pub show: Vec<Msg>,
    /// Shared activity log entries received from the host.
    pub activity: Vec<ActivityEntry>,
    /// True when the host updated this guest's permissions or paused state.
    pub perms_changed: bool,
}

/// One document changed by the host, for the guest's project to follow.
#[derive(Debug, PartialEq)]
pub struct Applied {
    pub key: String,
    pub before: Option<Value>,
    pub after: Option<Value>,
    pub local: Option<Value>,
}

#[derive(Default)]
pub struct GuestSide {
    /// The host's documents as last heard, and their versions.
    synced: Docs,
    revs: HashMap<String, u64>,
    /// What was sent and not answered yet, so it isn't sent again.
    proposed: HashMap<String, Option<Value>>,
    pub perms: Perms,
    /// Whether the host has temporarily paused all guest edits.
    pub paused: bool,
    pub host: String,
    /// The id the host knows this guest by.
    pub my_id: String,
    /// What lets this guest back in as themself.
    ticket: Option<String>,
}

impl GuestSide {
    pub fn new() -> GuestSide {
        GuestSide::default()
    }

    /// The first message, on arriving.
    pub fn hello(name: &str, version: &str) -> Msg {
        Msg::Hello { name: name.into(), version: version.into(), ticket: None }
    }

    /// The first message after a dropped connection: with the ticket.
    pub fn hello_again(&self, name: &str, version: &str) -> Msg {
        Msg::Hello { name: name.into(), version: version.into(), ticket: self.ticket.clone() }
    }

    /// The guest changed the project: `now` is all of it. Gives what to
    /// send to the host.
    pub fn local(&mut self, now: &Docs) -> Vec<Msg> {
        let keys: BTreeSet<String> = self.synced.keys().chain(now.keys()).cloned().collect();
        let mut out = Vec::new();
        for key in keys {
            let (mine, theirs) = (now.get(&key), self.synced.get(&key));
            if mine != theirs && self.proposed.get(&key).map(Option::as_ref) != Some(mine) {
                self.proposed.insert(key.clone(), mine.cloned());
                out.push(Msg::Propose { rev: self.revs.get(&key).copied().unwrap_or(0), state: mine.cloned(), key });
            }
        }
        out
    }

    /// Takes the host's message; `now` is the guest's project as it is.
    pub fn receive(&mut self, msg: Msg, now: &Docs) -> GuestTurn {
        let mut turn = GuestTurn::default();
        match msg {
            Msg::Welcome { host, files, docs, rev, perms, ticket, plugins, your_id, paused } => {
                let docs: Docs = docs.into_iter().filter(|(k, _)| valid_doc_key(k)).collect();
                let again = !self.host.is_empty();
                if again {
                    // Back in: each document follows what happened
                    // meanwhile, with what was changed here and not yet
                    // taken kept on top (to be sent again).
                    let keys: BTreeSet<String> = self.synced.keys().chain(docs.keys()).cloned().collect();
                    for key in keys {
                        let (mine, before, state) = (now.get(&key).cloned(), self.synced.get(&key).cloned(), docs.get(&key).cloned());
                        let local = if mine == before {
                            state.clone()
                        } else {
                            match (&mine, &state) {
                                (_, None) => None,
                                (None, Some(theirs)) => deleted_here(before.as_ref(), theirs),
                                (Some(mine), Some(theirs)) => Some(merge(&key, before.as_ref(), mine, theirs, Side::Theirs)),
                            }
                        };
                        if local != mine {
                            turn.apply.push(Applied { key, before, after: state, local });
                        }
                    }
                    turn.back = true;
                } else {
                    turn.welcome = Some((host.clone(), files, docs.clone()));
                }
                self.revs = docs.keys().map(|k| (k.clone(), rev)).collect();
                self.synced = docs;
                self.proposed.clear();
                self.perms = perms;
                self.paused = paused;
                self.host = host;
                self.my_id = your_id;
                self.ticket = Some(ticket).filter(|t| !t.is_empty());
                turn.plugins = plugins;
            }
            Msg::Refused { why } if self.host.is_empty() => turn.refused = Some(why),
            Msg::Refused { why } => turn.notice = Some(why),
            Msg::Presence(here) => turn.presence = Some(here),
            Msg::Gone { id } => turn.gone = Some(id),
            Msg::Console { lines } => turn.console = lines,
            Msg::Bot { state } => turn.bot = Some(state),
            Msg::Activity { entries } => turn.activity.extend(entries),
            msg @ (Msg::Profile { .. } | Msg::Servers { .. } | Msg::Ran { .. } | Msg::Values { .. } | Msg::Plugin { .. }) => turn.show.push(msg),
            Msg::Perms { perms, paused } => {
                if self.perms != perms || self.paused != paused {
                    turn.perms_changed = true;
                }
                self.perms = perms;
                self.paused = paused;
                // What was refused before may be welcome now.
                self.proposed.clear();
            }
            Msg::Update { key, rev, state } | Msg::Reset { key, rev, state, .. } if rev < self.revs.get(&key).copied().unwrap_or(0) => {
                // Older than what is here already: overtaken on the way.
                let _ = (key, state);
            }
            Msg::Update { key, rev, state } => {
                if !valid_doc_key(&key) {
                    return turn;
                }
                let (mine, before) = (now.get(&key).cloned(), self.synced.get(&key).cloned());
                let local = if mine == before {
                    state.clone()
                } else {
                    match (&mine, &state) {
                        // Deleted by the host: gone here too.
                        (_, None) => None,
                        (None, Some(theirs)) => deleted_here(before.as_ref(), theirs),
                        (Some(mine), Some(theirs)) => Some(merge(&key, before.as_ref(), mine, theirs, Side::Theirs)),
                    }
                };
                self.take(&key, rev, state.clone());
                if local != mine {
                    turn.apply.push(Applied { key, before, after: state, local });
                }
            }
            Msg::Reset { key, rev, state, why } => {
                if !valid_doc_key(&key) {
                    return turn;
                }
                let (mine, before) = (now.get(&key).cloned(), self.synced.get(&key).cloned());
                self.take(&key, rev, state.clone());
                // Not asked again as it is: the copy is the host's now.
                if state != mine {
                    turn.apply.push(Applied { key, before, after: state.clone(), local: state });
                }
                turn.notice = Some(why);
            }
            Msg::Hello { .. } | Msg::Propose { .. } | Msg::Power { .. } | Msg::RequestPerms { .. } => {}
        }
        turn
    }

    fn take(&mut self, key: &str, rev: u64, state: Option<Value>) {
        match state {
            Some(v) => drop(self.synced.insert(key.to_string(), v)),
            None => drop(self.synced.remove(key)),
        }
        self.revs.insert(key.to_string(), rev);
        self.proposed.remove(key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ws(name: &str, nodes: Value, links: Value) -> Value {
        json!({ "name": name, "nodes": nodes, "links": links })
    }

    fn node(uid: &str, text: &str, at: [i32; 2]) -> Value {
        json!({ "block": "log@1", "uid": uid, "at": at, "values": { "message": text } })
    }

    /// A session with one host and its guests, their messages passed on by
    /// hand, so a test decides what arrives when.
    struct Table {
        host: HostSide,
        host_docs: Docs,
        guests: BTreeMap<String, (GuestSide, Docs, Vec<String>)>,
        files: BTreeMap<String, String>,
    }

    impl Table {
        fn new(docs: Docs) -> Table {
            Table { host: HostSide::new("Ada", "0.3.0", docs.clone()), host_docs: docs, guests: BTreeMap::new(), files: BTreeMap::from([("circuit.project.json".to_string(), "{}".to_string())]) }
        }

        fn deliver(&mut self, send: Vec<(Option<String>, Msg)>) {
            for (to, msg) in send {
                let ids: Vec<String> = match to {
                    Some(id) => vec![id],
                    None => self.guests.keys().cloned().collect(),
                };
                for id in ids {
                    let Some((guest, docs, notices)) = self.guests.get_mut(&id) else { continue };
                    let turn = guest.receive(msg.clone(), docs);
                    if let Some((_, _, all)) = turn.welcome {
                        *docs = all;
                    }
                    for a in turn.apply {
                        match a.local {
                            Some(v) => drop(docs.insert(a.key, v)),
                            None => drop(docs.remove(&a.key)),
                        }
                    }
                    notices.extend(turn.notice);
                    notices.extend(turn.refused);
                }
            }
        }

        fn host_gets(&mut self, from: &str, msgs: Vec<Msg>) {
            for msg in msgs {
                let turn = self.host.receive(from, msg, &self.files);
                for (key, _, now) in turn.changed {
                    match now {
                        Some(v) => drop(self.host_docs.insert(key, v)),
                        None => drop(self.host_docs.remove(&key)),
                    }
                }
                self.deliver(turn.send);
            }
        }

        fn join(&mut self, id: &str, name: &str, version: &str) {
            self.guests.insert(id.into(), (GuestSide::new(), Docs::new(), Vec::new()));
            self.host_gets(id, vec![GuestSide::hello(name, version)]);
        }

        /// The guest's edits go to the host, and the answers come back.
        fn guest_sync(&mut self, id: &str) {
            let (guest, docs, _) = self.guests.get_mut(id).unwrap();
            let msgs = guest.local(&docs.clone());
            self.host_gets(id, msgs);
        }

        fn host_sync(&mut self) {
            let send = self.host.local(&self.host_docs.clone());
            self.deliver(send);
        }

        fn docs(&mut self, id: &str) -> &mut Docs {
            &mut self.guests.get_mut(id).unwrap().1
        }

        fn same_everywhere(&self) -> bool {
            self.guests.values().all(|(_, docs, _)| *docs == self.host_docs) && *self.host.docs() == self.host_docs
        }
    }

    fn start() -> Table {
        Table::new(Docs::from([("main".to_string(), ws("Main", json!({ "1": node("a", "one", [0, 0]) }), json!([]))), (META.to_string(), json!({ "slashCommands": [] }))]))
    }

    #[test]
    fn a_guest_arrives_and_watches() {
        let mut t = start();
        t.join("g1", "  Grace  ", "0.3.0");
        assert_eq!(t.host.guests["g1"], Guest { name: "Grace".into(), perms: Perms::default() });
        assert_eq!((t.guests["g1"].0.host.as_str(), t.same_everywhere()), ("Ada", true));

        // Another version of the app isn't let in, and is told who updates.
        t.join("old", "Old", "0.2.10");
        assert!(!t.host.guests.contains_key("old") && t.guests["old"].2[0].contains("so you must update"), "{:?}", t.guests["old"].2);
        t.join("new", "New", "0.4.0");
        assert!(t.guests["new"].2[0].contains("so the host must update"));
        t.guests.remove("old");
        t.guests.remove("new");

        // What the host does shows at the guest's.
        t.host_docs.get_mut("main").unwrap()["nodes"]["2"] = node("b", "two", [300, 0]);
        t.host_docs.insert("extra".into(), ws("Extra", json!({}), json!([])));
        t.host_sync();
        assert!(t.same_everywhere() && t.docs("g1").contains_key("extra"));
        t.host_docs.remove("extra");
        t.host_sync();
        assert!(t.same_everywhere() && !t.docs("g1").contains_key("extra"));

        // A guest who may only watch gets their change taken back, and is told.
        t.docs("g1").get_mut("main").unwrap()["nodes"]["1"]["values"]["message"] = "mine".into();
        t.guest_sync("g1");
        assert!(t.same_everywhere() && t.host_docs["main"]["nodes"]["1"]["values"]["message"] == "one");
        assert!(t.guests["g1"].2[0].contains("may not change the blocks"));
    }

    #[test]
    fn guests_change_what_they_may() {
        let mut t = start();
        t.join("g1", "Grace", "0.3.0");
        t.join("g2", "Linus", "0.3.0");
        let send = t.host.allow("g1", Perms { blocks: Blocks::Only(BTreeSet::from(["main".to_string()])), ..Default::default() });
        t.deliver(send);
        assert_eq!(t.guests["g1"].0.perms.blocks, Blocks::Only(BTreeSet::from(["main".to_string()])));

        // Blocks in the workspace they were given: yes. Its name: no.
        t.docs("g1").get_mut("main").unwrap()["nodes"]["2"] = node("g", "from Grace", [300, 0]);
        t.guest_sync("g1");
        assert!(t.same_everywhere() && t.host_docs["main"]["nodes"]["2"]["uid"] == "g", "and the other guest has it too");
        t.docs("g1").get_mut("main").unwrap()["name"] = "Renamed".into();
        t.guest_sync("g1");
        assert!(t.same_everywhere() && t.host_docs["main"]["name"] == "Main");
        assert!(t.guests["g1"].2.last().unwrap().contains("make, rename or delete workspaces"));
        // A new workspace, a deleted one, the slash commands: each its own leave.
        t.docs("g1").insert("new".into(), ws("New", json!({}), json!([])));
        t.guest_sync("g1");
        assert!(t.same_everywhere() && !t.host_docs.contains_key("new"));
        *t.docs("g1").get_mut(META).unwrap() = json!({ "slashCommands": [{ "name": "ping" }] });
        t.guest_sync("g1");
        assert!(t.same_everywhere() && t.guests["g1"].2.last().unwrap().contains("slash commands"));

        let send = t.host.allow("g1", Perms { commands: true, workspaces: true, blocks: Blocks::All, ..Default::default() });
        t.deliver(send);
        t.docs("g1").insert("new".into(), ws("New", json!({}), json!([])));
        *t.docs("g1").get_mut(META).unwrap() = json!({ "slashCommands": [{ "name": "ping" }] });
        t.docs("g1").get_mut("main").unwrap()["name"] = "Renamed".into();
        t.guest_sync("g1");
        assert!(t.same_everywhere() && t.host_docs.contains_key("new") && t.host_docs["main"]["name"] == "Renamed" && t.host_docs[META]["slashCommands"][0]["name"] == "ping");
        t.docs("g1").remove("new");
        t.guest_sync("g1");
        assert!(t.same_everywhere() && !t.host_docs.contains_key("new"));
        // The one who may only watch still can't.
        t.docs("g2").remove("main");
        t.guest_sync("g2");
        assert!(t.same_everywhere() && t.host_docs.contains_key("main"));
    }

    /// A guest deletes a workspace while the host changes it: the host's
    /// change wins everywhere, and isn't deleted by the guest asking again.
    #[test]
    fn a_delete_and_a_change_at_once() {
        let mut t = start();
        t.join("g1", "Grace", "0.3.0");
        let send = t.host.allow("g1", Perms { blocks: Blocks::All, workspaces: true, ..Default::default() });
        t.deliver(send);
        // The guest's delete is on its way when the host's change goes out.
        t.docs("g1").remove("main");
        let (guest, docs, _) = t.guests.get_mut("g1").unwrap();
        let delete = guest.local(&docs.clone());
        assert!(matches!(&delete[..], [Msg::Propose { state: None, .. }]));
        t.host_docs.get_mut("main").unwrap()["nodes"]["2"] = node("h", "the host's", [300, 0]);
        t.host_sync();
        t.host_gets("g1", delete);
        for _ in 0..3 {
            t.guest_sync("g1");
        }
        assert!(t.host_docs.get("main").is_some_and(|m| m["nodes"]["2"]["uid"] == "h"), "the host's change is kept: {:?}", t.host_docs.keys());
        assert!(t.same_everywhere());

        // Unchanged by the host, a delete goes through.
        t.docs("g1").remove("main");
        t.guest_sync("g1");
        assert!(!t.host_docs.contains_key("main") && t.same_everywhere());
    }

    #[test]
    fn everyone_at_once() {
        let mut t = start();
        t.join("g1", "Grace", "0.3.0");
        t.join("g2", "Linus", "0.3.0");
        for id in ["g1", "g2"] {
            let send = t.host.allow(id, Perms { blocks: Blocks::All, workspaces: true, ..Default::default() });
            t.deliver(send);
        }
        // All three change the same workspace before any of it arrives:
        // each adds a block 2 (three blocks, then), the host moves block 1
        // and one guest changes its message, the other the workspace's name.
        t.host_docs.get_mut("main").unwrap()["nodes"]["2"] = node("h", "host's", [0, 300]);
        t.host_docs.get_mut("main").unwrap()["nodes"]["1"]["at"] = json!([50, 50]);
        let g1 = t.docs("g1").get_mut("main").unwrap();
        g1["nodes"]["2"] = node("x", "Grace's, after ${#1.result}", [300, 0]);
        g1["links"] = json!(["1.next > 2.in"]);
        g1["nodes"]["1"]["values"]["message"] = "one, by Grace".into();
        let g2 = t.docs("g2").get_mut("main").unwrap();
        g2["nodes"]["2"] = node("y", "Linus's", [600, 0]);
        g2["name"] = "Welcome".into();
        // The guests' messages are on their way while the host's news goes out.
        let from_g1 = { let (g, d, _) = t.guests.get_mut("g1").unwrap(); g.local(&d.clone()) };
        let from_g2 = { let (g, d, _) = t.guests.get_mut("g2").unwrap(); g.local(&d.clone()) };
        t.host_sync();
        t.host_gets("g1", from_g1);
        t.host_gets("g2", from_g2);
        // Until everyone has said and heard everything.
        for _ in 0..4 {
            t.guest_sync("g1");
            t.guest_sync("g2");
            t.host_sync();
        }
        assert!(t.same_everywhere(), "host {:#}\ng1 {:#}\ng2 {:#}", t.host_docs["main"], t.guests["g1"].1["main"], t.guests["g2"].1["main"]);
        let main = &t.host_docs["main"];
        let nodes = main["nodes"].as_object().unwrap();
        let by_uid = |uid: &str| nodes.iter().find(|(_, n)| n["uid"] == uid).map(|(k, n)| (k.clone(), n.clone())).unwrap_or_else(|| panic!("no block {uid}: {nodes:?}"));
        assert_eq!(nodes.len(), 4, "the first block and one from each: {nodes:?}");
        assert_eq!(by_uid("h").0, "2", "the host's kept the number");
        assert_eq!((main["name"].as_str(), by_uid("a").1["values"]["message"].as_str(), by_uid("a").1["at"].clone()), (Some("Welcome"), Some("one, by Grace"), json!([50, 50])));
        // Grace's block got another number, and its wire and what reads block 1 are right.
        let (grace, block) = by_uid("x");
        assert!(grace != "2" && block["values"]["message"] == "Grace's, after ${#1.result}");
        assert!(main["links"].as_array().unwrap().contains(&json!(format!("1.next > {grace}.in"))), "{:?}", main["links"]);

        // The same setting, two ways: the host's stays, and the guest sees it.
        t.host_docs.get_mut("main").unwrap()["nodes"]["1"]["values"]["message"] = "the host says".into();
        t.docs("g1").get_mut("main").unwrap()["nodes"]["1"]["values"]["message"] = "Grace says".into();
        let from_g1 = { let (g, d, _) = t.guests.get_mut("g1").unwrap(); g.local(&d.clone()) };
        t.host_sync();
        t.host_gets("g1", from_g1);
        t.guest_sync("g1");
        assert!(t.same_everywhere() && t.host_docs["main"]["nodes"]["1"]["values"]["message"] == "the host says");

        // A guest who left is forgotten; what they did stays.
        let send = t.host.left("g2");
        t.guests.remove("g2");
        assert_eq!(send, vec![(None, Msg::Gone { id: "g2".into() })]);
        assert!(!t.host.guests.contains_key("g2") && t.same_everywhere());
    }

    #[test]
    fn pointers_power_and_the_console() {
        let mut t = start();
        t.join("g1", "Grace", "0.3.0");
        t.join("g2", "Linus", "0.3.0");
        let files = t.files.clone();
        // A guest's pointer goes to the host and the other guest, with the
        // name the host knows them by, whatever they sent.
        let here = Presence { id: "host".into(), name: "Someone else".into(), ws: Some("main".into()), at: Some([10.0, 20.0]), selected: vec!["1".into()], builder: Some("embed:main:1:embed".into()) };
        let turn = t.host.receive("g1", Msg::Presence(here), &files);
        let seen = Presence { id: "g1".into(), name: "Grace".into(), ws: Some("main".into()), at: Some([10.0, 20.0]), selected: vec!["1".into()], builder: Some("embed:main:1:embed".into()) };
        assert_eq!(turn.presence, Some(seen.clone()));
        assert_eq!(turn.send, vec![(Some("g2".to_string()), Msg::Presence(seen.clone()))]);
        let got = t.guests.get_mut("g2").unwrap().0.receive(Msg::Presence(seen.clone()), &Docs::new());
        assert_eq!(got.presence, Some(seen));
        assert_eq!(t.host.presence(Presence::default()), vec![(None, Msg::Presence(Presence { id: "host".into(), name: "Ada".into(), ..Default::default() }))]);
        assert_eq!(t.guests.get_mut("g2").unwrap().0.receive(Msg::Gone { id: "g1".into() }, &Docs::new()).gone.as_deref(), Some("g1"));
        assert!(t.host.receive("stranger", Msg::Presence(Presence::default()), &files).presence.is_none());

        // The bot: only with the leave for it.
        let turn = t.host.receive("g1", Msg::Power { action: Power::Start }, &files);
        assert!(turn.power.is_none() && matches!(&turn.send[0].1, Msg::Refused { why } if why.contains("start or stop the bot")));
        let told = t.guests.get_mut("g1").unwrap().0.receive(turn.send[0].1.clone(), &Docs::new());
        assert!(told.refused.is_none() && told.notice.is_some(), "told, and still in the session");
        let send = t.host.allow("g1", Perms { power: true, ..Default::default() });
        t.deliver(send);
        let turn = t.host.receive("g1", Msg::Power { action: Power::Stop }, &files);
        assert_eq!((turn.power, turn.notice.as_deref()), (Some(Power::Stop), Some("Grace stopped the bot")));

        // What the bot writes, and whether it runs, reach the guests.
        let guest = &mut t.guests.get_mut("g1").unwrap().0;
        let turn = guest.receive(Msg::Console { lines: vec![("info".into(), "Bot ready".into())] }, &Docs::new());
        assert_eq!(turn.console, vec![("info".to_string(), "Bot ready".to_string())]);
        assert_eq!(guest.receive(Msg::Bot { state: "running".into() }, &Docs::new()).bot.as_deref(), Some("running"));
        let ran = Msg::Ran { blocks: vec![("main".into(), "1".into(), None, Some(1.5))] };
        assert_eq!(guest.receive(ran.clone(), &Docs::new()).show, vec![ran]);
        // Older apps' leave has no word on servers and values: no.
        let old: Perms = serde_json::from_str(r#"{ "power": true }"#).unwrap();
        assert!(old.power && !old.servers && !old.values);
        assert!(unpack_check_activity_and_diff(&mut t));
    }

    fn unpack_check_activity_and_diff(t: &mut Table) -> bool {
        // Activity entries round-trip and arrive in GuestTurn::activity.
        let entry = ActivityEntry {
            who_id: "g1".into(),
            who: "Grace".into(),
            summary: "Edited Embed on Send Message (#1) in Main".into(),
            ws: Some("main".into()),
            node: Some("1".into()),
            builder: Some("embed:main:1:embed".into()),
            verb: Some("edited Embed".into()),
        };
        let msg = Msg::Activity { entries: vec![entry.clone()] };
        let raw = serde_json::to_string(&msg).unwrap();
        let back: Msg = serde_json::from_str(&raw).unwrap();
        assert_eq!(back, msg);
        let turn = t.guests.get_mut("g1").unwrap().0.receive(back, &Docs::new());
        assert_eq!(turn.activity, vec![entry]);
        assert_eq!(t.guests["g1"].0.my_id, "g1");
        assert_eq!(t.host.name(), "Ada");
        // local_diff returns both outgoing Update messages and (key, before, after) diffs.
        let mut next_docs = t.host_docs.clone();
        next_docs.get_mut("main").unwrap()["nodes"]["1"]["values"]["message"] = "updated".into();
        let (send, diffs) = t.host.local_diff(&next_docs);
        assert_eq!(send.len(), 1);
        assert_eq!(diffs.len(), 1);
        assert_eq!(diffs[0].0, "main");
        assert_eq!(diffs[0].1.as_ref().unwrap()["nodes"]["1"]["values"]["message"], "one");
        assert_eq!(diffs[0].2.as_ref().unwrap()["nodes"]["1"]["values"]["message"], "updated");
        true
    }

    #[test]
    fn a_guest_comes_back_after_a_dropped_connection() {
        let mut t = start();
        t.host.plugins = vec![("my.plugin".into(), "1.2.0".into())];
        t.join("g1", "Grace", "0.3.0");
        let send = t.host.allow("g1", Perms { blocks: Blocks::All, ..Default::default() });
        t.deliver(send);
        // Grace changes something that never gets through, the connection
        // drops, and the host goes on meanwhile.
        t.docs("g1").get_mut("main").unwrap()["nodes"]["2"] = node("g", "Grace's, unsent", [300, 0]);
        let (side, docs, _) = t.guests.remove("g1").unwrap();
        assert_eq!(t.host.left("g1"), vec![(None, Msg::Gone { id: "g1".into() })]);
        t.host_docs.get_mut("main").unwrap()["nodes"]["1"]["values"]["message"] = "changed meanwhile".into();
        t.host_sync();

        // Back under a new id, with the ticket: let change blocks as before,
        // the copy has the host's change, and Grace's block arrives after all.
        let hello = side.hello_again("Grace", "0.3.0");
        assert!(matches!(&hello, Msg::Hello { ticket: Some(t), .. } if t.len() == 32));
        t.guests.insert("g9".into(), (side, docs, Vec::new()));
        t.host_gets("g9", vec![hello]);
        assert_eq!(t.host.guests["g9"], Guest { name: "Grace".into(), perms: Perms { blocks: Blocks::All, ..Default::default() } });
        assert_eq!(t.guests["g9"].1["main"]["nodes"]["1"]["values"]["message"], "changed meanwhile");
        t.guest_sync("g9");
        assert!(t.same_everywhere() && t.host_docs["main"]["nodes"]["2"]["uid"] == "g", "{:#}", t.host_docs["main"]);

        // Back before the host knew the old connection was gone: taken over.
        let again = t.guests["g9"].0.hello_again("Grace", "0.3.0");
        let files = t.files.clone();
        let turn = t.host.receive("g11", again, &files);
        assert!(turn.send.contains(&(None, Msg::Gone { id: "g9".into() })));
        assert!(!t.host.guests.contains_key("g9") && t.host.guests["g11"].perms.blocks == Blocks::All);
        let (side, docs, notes) = t.guests.remove("g9").unwrap();
        t.guests.insert("g11".into(), (side, docs, notes));
        t.deliver(turn.send);
        assert!(t.host.left("g9").is_empty(), "the old connection's leaving changes nothing");
        let (side, docs, notes) = t.guests.remove("g11").unwrap();
        t.guests.insert("g9".into(), (side, docs, notes));
        let back = t.host.guests.remove("g11").unwrap();
        t.host.guests.insert("g9".into(), back);
        let ticket = t.host.issued.remove("g11").unwrap();
        t.host.issued.insert("g9".into(), ticket);

        // A ticket is good once, and a stranger with a made-up one only watches.
        t.join("g2", "Mallory", "0.3.0");
        let turn = t.host.receive("g3", Msg::Hello { name: "Mallory".into(), version: "0.3.0".into(), ticket: Some("0".repeat(32)) }, &files);
        assert!(turn.arrived && t.host.guests["g3"].perms == Perms::default());
        assert!(matches!(&turn.send[0].1, Msg::Welcome { plugins, ticket, .. } if plugins == &[("my.plugin".to_string(), "1.2.0".to_string())] && ticket.len() == 32));
        // Sent away: the ticket is void.
        let again = t.guests["g9"].0.hello_again("Grace", "0.3.0");
        t.host.sent_away("g9");
        let turn = t.host.receive("g10", again, &files);
        assert_eq!(t.host.guests["g10"].perms, Perms::default(), "{:?}", turn.send.len());
    }

    #[test]
    fn says_what_a_change_needs() {
        let base = ws("W", json!({}), json!([]));
        let mut blocks = base.clone();
        blocks["nodes"]["1"] = node("a", "x", [0, 0]);
        assert_eq!(needs("w", Some(&base), Some(&blocks)), Needs { blocks: true, ..Default::default() });
        let mut named = base.clone();
        named["folder"] = "F".into();
        assert_eq!(needs("w", Some(&base), Some(&named)), Needs { workspaces: true, ..Default::default() });
        assert_eq!(needs("w", None, Some(&base)), Needs { workspaces: true, ..Default::default() });
        assert_eq!(needs("w", Some(&base), None), Needs { workspaces: true, ..Default::default() });
        assert_eq!(needs(META, Some(&json!({})), Some(&json!({ "slashCommands": [] }))), Needs { commands: true, ..Default::default() });
        assert_eq!(needs("w", Some(&base), Some(&base)), Needs::default());
        assert!(newer("0.3.1", "0.3.0") && newer("0.10.0", "0.9.9") && !newer("0.3.0", "0.3.0"));
        // Messages go over the wire as JSON, and come back the same.
        let msg = Msg::Propose { key: "main".into(), rev: 3, state: Some(base) };
        assert_eq!(serde_json::from_str::<Msg>(&serde_json::to_string(&msg).unwrap()).unwrap(), msg);
    }

    #[test]
    fn rejects_invalid_keys_and_blocks_on_workspace_create() {
        let mut t = start();
        t.join("g1", "Grace", "0.3.0");
        // Workspaces-only permission lets a guest create an empty workspace,
        // NOT sneak blocks into a newly created workspace without block permission.
        let send = t.host.allow("g1", Perms { workspaces: true, ..Default::default() });
        t.deliver(send);
        let with_block = ws("Sneaky", json!({ "1": node("s", "hi", [0, 0]) }), json!([]));
        assert_eq!(needs("sneaky", None, Some(&with_block)), Needs { workspaces: true, blocks: true, ..Default::default() });
        let files = t.files.clone();
        let turn = t.host.receive("g1", Msg::Propose { key: "sneaky".into(), rev: 0, state: Some(with_block) }, &files);
        assert!(turn.changed.is_empty() && !t.host.docs().contains_key("sneaky"));
        assert!(matches!(&turn.send[0].1, Msg::Reset { why, .. } if why.contains("change the blocks")));

        // Path-traversal / malformed keys are ignored even with full permissions.
        let send = t.host.allow("g1", Perms { workspaces: true, blocks: Blocks::All, ..Default::default() });
        t.deliver(send);
        for bad in ["../escape", "sub/ws", "bad\\ws", "", " leading", "trailing "] {
            let turn = t.host.receive("g1", Msg::Propose { key: bad.into(), rev: 0, state: Some(ws("Bad", json!({}), json!([]))) }, &files);
            assert!(turn.changed.is_empty() && !t.host.docs().contains_key(bad), "key {bad:?} must be rejected");
        }
    }

    #[test]
    fn role_presets_lock_pause_and_access_requests() {
        // Role presets detect cleanly and grant requests non-destructively.
        assert_eq!(Perms::viewer().preset(), RolePreset::Viewer);
        assert_eq!(Perms::editor().preset(), RolePreset::Editor);
        assert_eq!(Perms::co_host().preset(), RolePreset::CoHost);
        let mut p = Perms::viewer();
        p.grant(&PermRequest::Workspace { ws: "main".into() });
        assert_eq!(p.preset(), RolePreset::Custom);
        assert!(p.blocks_of("main") && !p.blocks_of("other"));
        p.power = true;
        p.grant(&PermRequest::Editor);
        assert!(p.power && p.commands && p.workspaces && p.blocks == Blocks::All, "Editor grant keeps existing power");

        // Default role for new guests.
        let mut t = start();
        t.host.default_perms = Perms::editor();
        t.join("g1", "Grace", "0.3.0");
        assert_eq!(t.host.guests["g1"].perms, Perms::editor());
        assert_eq!(t.guests["g1"].0.perms, Perms::editor());

        // Locking refuses brand-new guests, while a reconnecting guest with a valid ticket still gets back in.
        t.host.locked = true;
        t.join("stranger", "Mallory", "0.3.0");
        assert!(!t.host.guests.contains_key("stranger"));
        assert!(t.guests["stranger"].2[0].contains("locked"));
        t.guests.remove("stranger");

        let (side, docs, _) = t.guests.remove("g1").unwrap();
        let _ = t.host.left("g1");
        let hello_back = side.hello_again("Grace", "0.3.0");
        t.guests.insert("g2".into(), (side, docs, Vec::new()));
        t.host_gets("g2", vec![hello_back]);
        assert!(t.host.guests.contains_key("g2"), "reconnecting guest gets back in while locked");
        assert_eq!(t.host.guests["g2"].perms, Perms::editor());

        // Non-destructive pause blocks edits and power, then resumes with exact permissions intact.
        let send = t.host.set_paused(true);
        t.deliver(send);
        assert!(t.guests["g2"].0.paused);
        t.docs("g2").get_mut("main").unwrap()["nodes"]["2"] = node("p", "while paused", [100, 0]);
        t.guest_sync("g2");
        assert!(!t.host_docs["main"]["nodes"].as_object().unwrap().contains_key("2"));
        assert!(t.guests["g2"].2.last().unwrap().contains("paused"));

        let send = t.host.set_paused(false);
        t.deliver(send);
        assert!(!t.guests["g2"].0.paused);
        t.docs("g2").get_mut("main").unwrap()["nodes"]["2"] = node("p", "after unpause", [100, 0]);
        t.guest_sync("g2");
        assert!(t.host_docs["main"]["nodes"].as_object().unwrap().contains_key("2"));

        // Access request round-trips to HostTurn::perm_request; allow_all updates all guests.
        let send = t.host.allow_all(Perms::viewer());
        t.deliver(send);
        assert_eq!(t.guests["g2"].0.perms, Perms::viewer());
        let files = t.files.clone();
        let req = PermRequest::Workspace { ws: "main".into() };
        let turn = t.host.receive("g2", Msg::RequestPerms { request: req.clone() }, &files);
        assert_eq!(turn.perm_request, Some(("g2".into(), "Grace".into(), req)));
        // Invalid workspace key in request is ignored.
        let bad_req = PermRequest::Workspace { ws: "../escape".into() };
        assert!(t.host.receive("g2", Msg::RequestPerms { request: bad_req }, &files).perm_request.is_none());
    }
}
