//! The project folder (layout 3):
//!
//! ```text
//! My Bot/
//!   index.js                        runnable bot (kept in sync on Save & Run)
//!   package.json                    npm dependencies
//!   .env                            bot token and secrets (private, gitignored)
//!   .gitignore                      keeps secrets, runtime caches and data out of Git
//!   store.json                      stored values & timers (created when used)
//!   <user files & folders>          Read File / Write File act directly here
//!   .circuit/
//!     project.json                  id, layout, name, mode, plugins, shared settings, folders
//!     commands/<name>.json          one slash command each, with its subcommands
//!     workspaces/<key>.json         one workspace each
//!     local.json                    what stays on this computer: remote hosting,
//!                                   database connections, private settings
//!     backups/                      store.json backups
//!     assets/                       extracted plugin assets
//! ```
//!
//! In memory a project is whole: [`ProjectMeta::settings`] and
//! [`ProjectMeta::data`] hold the shared and the local parts together, as the
//! editor and the runtime use them. Only [`Project::load`] and
//! [`Project::save`] know which file each part is kept in.
//!
//! Older projects of layout 2 (`circuit.project.json`, `workspaces/`,
//! `commands/`) and layout 1 (`circuit.json`) still open and save without
//! silently rewriting their layout; [`Project::migrate_to_layout_3`] upgrades
//! them explicitly when the user chooses to.

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::graph::Workspace;

/// The project file of layout 2 (in the project root).
pub const PROJECT_FILE: &str = "circuit.project.json";
/// The project file of layout 1 (in the project root).
pub const OLD_PROJECT_FILE: &str = "circuit.json";
/// The project file of layout 3 (inside `.circuit/`).
pub const V3_PROJECT_FILE: &str = "project.json";
pub const WORKSPACE_DIR: &str = "workspaces";
pub const COMMANDS_DIR: &str = "commands";
/// The folder for XC Circuit's project & machine-local files, and the local settings file.
pub const LOCAL_DIR: &str = ".circuit";
pub const LOCAL_FILE: &str = "local.json";
/// The layout this app writes for new projects, and the newest it reads.
pub const LAYOUT: u32 = 3;

/// Default `.gitignore` entries for a layout 3 project.
/// `index.js`, `package.json`, `.circuit/project.json`, `.circuit/workspaces/`
/// and `.circuit/commands/` are intentionally tracked so cloning and running
/// `npm install` + `node index.js` works directly.
pub const LAYOUT3_GITIGNORE: &str = "\
.env
.env.*
!.env.example
node_modules/
store.json
*.db
*.db-wal
*.db-shm
.circuit/local.json
.circuit/backups/
.circuit/assets/
.circuit/registered-commands.json
.circuit/upload.json
.circuit/run/
.circuit/layout-1/
";

/// Keys of `data` that aren't kept in the project file.
const SLASH_COMMANDS: &str = "slashCommands";
const HOSTING: &str = "hosting";
/// What of a database connection is shared: which databases there are, by
/// the names blocks use. Where each one is stays on this computer.
const DATABASE_SHARED: [&str; 3] = ["id", "name", "kind"];
const DATABASES: &str = "databases";

/// Whether `dir` holds a layout 3 project (`.circuit/project.json`).
pub fn is_layout_3(dir: &Path) -> bool {
    dir.join(LOCAL_DIR).join(V3_PROJECT_FILE).is_file()
}

/// Whether `dir` holds a project (layout 3, layout 2 or layout 1).
pub fn is_project(dir: &Path) -> bool {
    is_layout_3(dir) || dir.join(PROJECT_FILE).is_file() || dir.join(OLD_PROJECT_FILE).is_file()
}

/// Whether `id` is a safe project id: one path component of ASCII letters,
/// digits, `-` and `_`, and not a Windows device name.
pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        && !is_device_name(id)
}

/// Whether `stem` is a safe workspace file stem (one file inside `workspaces/`,
/// never traversing directories or using Windows device names).
pub fn is_valid_workspace_key(stem: &str) -> bool {
    !stem.is_empty()
        && stem.len() <= 128
        && !stem.starts_with('.')
        && !stem.starts_with(' ')
        && !stem.ends_with('.')
        && !stem.ends_with(' ')
        && !stem.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        && !stem.contains("..")
        && !stem.chars().any(char::is_control)
        && !is_device_name(stem)
}

/// The id in the project file of `dir`, when it has a valid one (checks
/// `.circuit/project.json` first, then `circuit.project.json`).
pub fn id_of(dir: &Path) -> Option<String> {
    for path in [dir.join(LOCAL_DIR).join(V3_PROJECT_FILE), dir.join(PROJECT_FILE)] {
        let Ok(text) = fs::read_to_string(&path) else { continue };
        let Some(id) = serde_json::from_str::<Value>(&text).ok().and_then(|v| v.get("id")?.as_str().map(str::to_string)) else {
            continue;
        };
        if is_valid_id(&id) {
            return Some(id);
        }
    }
    None
}

/// Gives the project in `dir` a new id, in its project file: for a copy that
/// is to be a project of its own (a starter, the example bot), not the one
/// it was copied from again.
pub fn give_new_id(dir: &Path) -> Result<()> {
    let v3 = dir.join(LOCAL_DIR).join(V3_PROJECT_FILE);
    let path = if v3.is_file() { v3 } else { dir.join(PROJECT_FILE) };
    let mut meta: ProjectMeta = serde_json::from_str(&fs::read_to_string(&path).with_context(|| format!("reading {}", path.display()))?)?;
    meta.id = new_id();
    write_json(&path, &meta)
}

/// Ensures `<root>/.gitignore` contains every entry in [`LAYOUT3_GITIGNORE`]
/// without clobbering user entries, and removes any bare `.circuit/` line so
/// shared layout 3 files inside `.circuit/` are tracked in Git.
pub fn ensure_layout3_gitignore(root: &Path) -> Result<()> {
    let path = root.join(".gitignore");
    let old = fs::read_to_string(&path).ok();
    let mut lines: Vec<String> = match &old {
        Some(text) => text
            .lines()
            .filter(|l| {
                let t = l.trim();
                t != ".circuit/" && t != ".circuit"
            })
            .map(str::to_string)
            .collect(),
        None => Vec::new(),
    };
    for rule in LAYOUT3_GITIGNORE.lines() {
        if !lines.iter().any(|l| l.trim() == rule) {
            lines.push(rule.to_string());
        }
    }
    let mut next = lines.join("\n");
    if !next.is_empty() {
        next.push('\n');
    }
    if old.as_deref() == Some(next.as_str()) {
        return Ok(());
    }
    fs::write(&path, next).with_context(|| format!("writing {}", path.display()))
}

/// A new project's id: 128 random bits, as hex. Not a secret, only never the
/// same twice.
pub fn new_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    // Each RandomState is seeded by the system; time and process are added
    // for good measure.
    let part = |salt: u64| {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(salt);
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        h.write_u32(std::process::id());
        h.finish()
    };
    format!("{:016x}{:016x}", part(1), part(2))
}

/// The id of a project that has none in its file yet (layout 1): made from
/// its folder's path, so it is the same each time until a save writes it.
fn path_id(root: &Path) -> String {
    let path = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let fnv = |seed: u64| path.to_string_lossy().bytes().fold(seed, |h, b| (h ^ b as u64).wrapping_mul(0x0100_0000_01b3));
    format!("{:016x}{:016x}", fnv(0xcbf2_9ce4_8422_2325), fnv(0x8422_2325_cbf2_9ce4))
}

/// The project as a whole (see the module's text). Secrets never go in here.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjectMeta {
    /// The version of the project folder's layout (`format` in layout 1).
    #[serde(alias = "format")]
    pub layout: u32,
    /// What tells this project from every other, wherever its folder is:
    /// secrets, backups and what was allowed for it go by this.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub id: String,
    pub name: String,
    pub mode: String,
    pub plugins: IndexMap<String, String>,
    pub settings: Map<String, Value>,
    /// Project-wide data owned by project editors, such as `slashCommands`.
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub data: Map<String, Value>,
    /// Workspace folders in sidebar order, kept even while empty.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<String>,
    /// Workspace keys in sidebar order, when it isn't their files' order (by
    /// name). Workspaces it doesn't name come after these, by name.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub order: Vec<String>,
    /// Slash commands (their first words) in their order, in the project
    /// file only, when it isn't their files' order. In memory the order is
    /// that of `data.slashCommands`.
    #[serde(rename = "commandOrder", skip_serializing_if = "Vec::is_empty")]
    pub command_order: Vec<String>,
}

impl Default for ProjectMeta {
    fn default() -> Self {
        Self {
            layout: LAYOUT,
            id: String::new(),
            name: "New Bot".into(),
            mode: "discord-bot".into(),
            plugins: IndexMap::new(),
            settings: Map::new(),
            data: Map::new(),
            folders: Vec::new(),
            order: Vec::new(),
            command_order: Vec::new(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Project {
    pub root: PathBuf,
    pub meta: ProjectMeta,
    /// Keyed by file stem, so `workspaces/rank-command.json` is `rank-command`.
    pub workspaces: IndexMap<String, Workspace>,
    /// Workspace files that couldn't be read, with the reason. They are never
    /// overwritten or deleted, so nothing in them is lost.
    pub unreadable: Vec<(String, String)>,
    /// Workspaces deleted since the last save; their files go when saving.
    pub removed: Vec<String>,
    /// Settings that are private: kept in `.circuit/local.json`, not in the
    /// project file. The editor names them (plugins say which of theirs are);
    /// those read from local.json stay there whatever this says.
    pub private_settings: Vec<String>,
    /// The layout the project was read from, when it was an older one: it is
    /// brought to the current layout with the next save.
    pub converted_from: Option<u32>,
    /// Command files that couldn't be read: never overwritten or deleted.
    pub unreadable_commands: Vec<(String, String)>,
    /// `.circuit/local.json` existed on disk but couldn't be parsed: kept
    /// untouched on save instead of silently overwriting or deleting it.
    pub unreadable_local: Option<String>,
    /// Settings that came from local.json.
    local_settings: Vec<String>,
}

/// Summary of an explicit upgrade from layout 1 or 2 to layout 3.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MigrationReport {
    pub from_layout: u32,
    pub moved_files: usize,
    pub skipped_files: Vec<String>,
    pub moved_store: bool,
    pub moved_databases: Vec<String>,
}

/// `.circuit/local.json`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Local {
    /// Where Bot › Host… uploads the bot.
    #[serde(skip_serializing_if = "Option::is_none")]
    hosting: Option<Value>,
    /// Private settings, by key.
    #[serde(skip_serializing_if = "Map::is_empty")]
    settings: Map<String, Value>,
    /// Where each database is, by its id: everything but its id, name and kind.
    #[serde(skip_serializing_if = "Map::is_empty")]
    databases: Map<String, Value>,
    /// The blocks whose More options are open, by workspace: their uids.
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    more: IndexMap<String, Vec<String>>,
}

/// The first word of a command's name: `ticket` of `ticket open`.
fn command_root(entry: &Value) -> String {
    entry.get("name").and_then(Value::as_str).unwrap_or_default().split_whitespace().next().unwrap_or_default().to_string()
}

/// A file name (without its ending) for a command: its name, as far as a
/// file can be called that.
pub fn command_stem(root: &str) -> String {
    let stem: String = root.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect();
    let stem = stem.trim_matches('-').to_string();
    if stem.is_empty() {
        "command".to_string()
    } else if is_device_name(&stem) {
        format!("{stem}-command")
    } else {
        stem
    }
}

fn json_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir).into_iter().flatten().filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|e| e == "json")).collect();
    files.sort();
    files
}

impl Project {
    pub fn load(root: impl AsRef<Path>) -> Result<Project> {
        let root = root.as_ref().to_path_buf();
        let v3_path = root.join(LOCAL_DIR).join(V3_PROJECT_FILE);
        let v2_path = root.join(PROJECT_FILE);
        let v1_path = root.join(OLD_PROJECT_FILE);

        let (is_v3, is_v1, meta_path) = if v3_path.is_file() {
            (true, false, v3_path)
        } else if v2_path.is_file() {
            (false, false, v2_path)
        } else {
            (false, v1_path.is_file(), v1_path)
        };

        let raw_text = fs::read_to_string(&meta_path).with_context(|| format!("reading {}", meta_path.display()))?;
        let raw_json: Value = serde_json::from_str(&raw_text).with_context(|| format!("parsing {}", meta_path.display()))?;
        let explicit_layout = raw_json.get("layout").or_else(|| raw_json.get("format")).and_then(Value::as_u64).map(|n| n as u32);
        let mut meta: ProjectMeta = serde_json::from_value(raw_json).with_context(|| format!("parsing {}", meta_path.display()))?;
        if let Some(n) = explicit_layout {
            anyhow::ensure!(
                n <= LAYOUT,
                "this project was saved by a newer XC Circuit (project layout {}; this version reads up to {LAYOUT}). Update XC Circuit to open it.",
                n
            );
        } else if is_v1 {
            meta.layout = 1;
        } else if !is_v3 {
            // A layout 2 file without an explicit `layout` key must stay layout 2
            // instead of inheriting `ProjectMeta::default().layout` (3).
            meta.layout = 2;
        }
        anyhow::ensure!(
            meta.layout <= LAYOUT,
            "this project was saved by a newer XC Circuit (project layout {}; this version reads up to {LAYOUT}). Update XC Circuit to open it.",
            meta.layout
        );

        let shared_base = if is_v3 { root.join(LOCAL_DIR) } else { root.clone() };
        let mut converted_from = None;
        let mut local_settings = Vec::new();
        let mut unreadable_commands = Vec::new();
        let mut unreadable_local = None;
        let mut more_open = IndexMap::new();
        if is_v1 {
            // Layout 1 had everything in its one file: keep layout 2 on save
            // until the user explicitly upgrades to layout 3.
            converted_from = Some(meta.layout.max(1));
            meta.layout = 2;
        } else {
            if is_v3 && meta.layout < LAYOUT {
                meta.layout = LAYOUT;
            }
            unreadable_commands = read_commands(&shared_base, &mut meta);
            (local_settings, more_open, unreadable_local) = read_local(&root, &mut meta);
        }
        if !is_valid_id(&meta.id) {
            meta.id = path_id(&root);
        }
        // No commands is the same as none listed.
        if meta.data.get(SLASH_COMMANDS).and_then(Value::as_array).is_some_and(Vec::is_empty) {
            meta.data.remove(SLASH_COMMANDS);
        }

        let mut workspaces = IndexMap::new();
        let mut unreadable = Vec::new();
        let dir = shared_base.join(WORKSPACE_DIR);
        if dir.is_dir() {
            let mut files: Vec<_> = fs::read_dir(&dir)?
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.extension().is_some_and(|e| e == "json"))
                .collect();
            files.sort();
            for path in files {
                let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
                // One damaged file shouldn't keep the whole project from opening.
                let read = fs::read_to_string(&path).map_err(anyhow::Error::from).and_then(|text| Ok(serde_json::from_str::<Workspace>(&text)?));
                match read {
                    Ok(mut ws) => {
                        ws.pin_wired_fields();
                        ws.give_legacy_uids(&stem);
                        // Which blocks have their More options open is this computer's.
                        if let Some(open) = more_open.get(&stem) {
                            for node in ws.nodes.values_mut().filter(|n| open.contains(&n.uid)) {
                                node.more = true;
                            }
                        }
                        workspaces.insert(stem, ws);
                    }
                    Err(e) => unreadable.push((stem, format!("{e:#}"))),
                }
            }
        }
        // The sidebar order: the saved one first, then the rest as their files came.
        let mut ordered = IndexMap::new();
        for key in &meta.order {
            if let Some(ws) = workspaces.shift_remove(key) {
                ordered.insert(key.clone(), ws);
            }
        }
        ordered.extend(workspaces);
        Ok(Project { root, meta, workspaces: ordered, unreadable, removed: Vec::new(), private_settings: Vec::new(), converted_from, unreadable_commands, unreadable_local, local_settings })
    }

    /// Whether this project uses an older folder layout than [`LAYOUT`].
    pub fn is_legacy_layout(&self) -> bool {
        self.meta.layout < LAYOUT
    }

    /// Where the bot keeps `store.json` and relative SQLite database files:
    /// the project root in layout 3, or `.circuit/data` in earlier layouts.
    pub fn data_dir(&self) -> PathBuf {
        if self.meta.layout >= LAYOUT { self.root.clone() } else { self.root.join(LOCAL_DIR).join("data") }
    }

    /// The `.circuit` directory holding editor and internal runtime metadata.
    pub fn meta_dir(&self) -> PathBuf {
        self.root.join(LOCAL_DIR)
    }

    /// Path to `store.json` for this project's layout.
    pub fn store_file(&self) -> PathBuf {
        self.data_dir().join("store.json")
    }

    /// Root folder for `Read File` / `Write File` blocks: the project root in
    /// layout 3, or `.circuit/data/files` in earlier layouts.
    pub fn files_root(&self) -> PathBuf {
        if self.meta.layout >= LAYOUT { self.root.clone() } else { self.root.join(LOCAL_DIR).join("data").join("files") }
    }

    /// Base folder holding `workspaces/` and `commands/`: `.circuit` in layout 3,
    /// or the project root in earlier layouts.
    fn shared_dir(&self) -> PathBuf {
        if self.meta.layout >= LAYOUT { self.root.join(LOCAL_DIR) } else { self.root.clone() }
    }

    /// Path to the shared project metadata file (`project.json` in `.circuit/`
    /// for layout 3, or `circuit.project.json` in the root for layout 2).
    pub fn project_file(&self) -> PathBuf {
        if self.meta.layout >= LAYOUT {
            self.root.join(LOCAL_DIR).join(V3_PROJECT_FILE)
        } else {
            self.root.join(PROJECT_FILE)
        }
    }

    /// Directory holding `<key>.json` workspace files.
    pub fn workspaces_dir(&self) -> PathBuf {
        self.shared_dir().join(WORKSPACE_DIR)
    }

    /// Directory holding `<name>.json` slash command files.
    pub fn commands_dir(&self) -> PathBuf {
        self.shared_dir().join(COMMANDS_DIR)
    }

    /// Whether a root-relative path `rel` is protected from bot file blocks.
    ///
    /// Blocked for both read and write: `.env`, `.env.*` (except `.env.example`),
    /// `.circuit` (and anything under it), `.git` (and anything under it),
    /// `node_modules` (and anything under it), `index.js`, `package.json`,
    /// `package-lock.json`, `.gitignore`, plus any traversal (`..`) or NUL byte.
    ///
    /// Blocked for write only (`write == true`): `store.json`, `*.db-wal`, `*.db-shm`.
    pub fn is_protected_file(rel: &str, write: bool) -> bool {
        if rel.contains('\0') {
            return true;
        }
        let norm = rel.replace('\\', "/");
        let mut parts: Vec<String> = Vec::new();
        for seg in norm.split('/') {
            if seg.is_empty() || seg == "." {
                continue;
            }
            if seg == ".." {
                return true;
            }
            let cleaned = seg.trim_end_matches(['.', ' ']).to_ascii_lowercase();
            if cleaned.is_empty() {
                return true;
            }
            parts.push(cleaned);
        }
        let Some(first) = parts.first().map(String::as_str) else {
            return false;
        };
        let last = parts.last().map(String::as_str).unwrap_or(first);
        if matches!(first, ".circuit" | ".git" | "node_modules") {
            return true;
        }
        let is_env = |name: &str| name == ".env" || (name.starts_with(".env.") && name != ".env.example");
        if is_env(first) || is_env(last) {
            return true;
        }
        if parts.len() == 1 && matches!(first, "index.js" | "package.json" | "package-lock.json" | ".gitignore") {
            return true;
        }
        if write {
            if parts.len() == 1 && first == "store.json" {
                return true;
            }
            if last.ends_with(".db-wal") || last.ends_with(".db-shm") {
                return true;
            }
        }
        false
    }

    /// Whether setting `key` is kept on this computer only.
    fn is_private(&self, key: &str) -> bool {
        self.private_settings.iter().chain(&self.local_settings).any(|k| k == key)
    }

    /// What goes into the project file, and what into local.json.
    fn split(&self) -> (ProjectMeta, Vec<Value>, Local) {
        let mut shared = self.meta.clone();
        shared.layout = self.meta.layout.max(2);
        let mut local = Local::default();
        for (key, value) in &self.meta.settings {
            if self.is_private(key) {
                shared.settings.remove(key);
                local.settings.insert(key.clone(), value.clone());
            }
        }
        // Databases: which there are is shared, where they are is not.
        if let Some(Value::Array(list)) = self.meta.settings.get(DATABASES) {
            let mut names = Vec::new();
            for db in list {
                let Some(fields) = db.as_object() else { continue };
                let id = fields.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
                let (keep, here): (Map<String, Value>, Map<String, Value>) = fields.clone().into_iter().partition(|(k, _)| DATABASE_SHARED.contains(&k.as_str()));
                names.push(Value::Object(keep));
                if !id.is_empty() && !here.is_empty() {
                    local.databases.insert(id, Value::Object(here));
                }
            }
            shared.settings.insert(DATABASES.into(), Value::Array(names));
        }
        local.hosting = shared.data.remove(HOSTING);
        for (key, ws) in &self.workspaces {
            let open: Vec<String> = ws.nodes.values().filter(|n| n.more && !n.uid.is_empty()).map(|n| n.uid.clone()).collect();
            if !open.is_empty() {
                local.more.insert(key.clone(), open);
            }
        }
        let commands = match shared.data.remove(SLASH_COMMANDS) {
            Some(Value::Array(list)) => list,
            _ => Vec::new(),
        };
        // Their order, when it isn't the files' own (by name).
        let roots = command_roots(&commands);
        let mut by_file = roots.clone();
        by_file.sort_by_key(|r| command_stem(r));
        shared.command_order = if roots == by_file { Vec::new() } else { roots };
        (shared, commands, local)
    }

    /// The order to save: empty while it's the files' own order (by name).
    fn order_to_save(&self) -> Vec<String> {
        let keys: Vec<String> = self.workspaces.keys().cloned().collect();
        let mut by_file = keys.clone();
        by_file.sort_by_key(|k| format!("{k}.json"));
        if keys == by_file { Vec::new() } else { keys }
    }

    /// Creates a new layout 3 project folder with one empty workspace.
    pub fn create(root: impl AsRef<Path>, name: &str, mode: &str) -> Result<Project> {
        let root = root.as_ref().to_path_buf();
        fs::create_dir_all(root.join(LOCAL_DIR).join(WORKSPACE_DIR))?;
        let meta = ProjectMeta { layout: LAYOUT, id: new_id(), name: name.into(), mode: mode.into(), ..Default::default() };
        let mut workspaces = IndexMap::new();
        workspaces.insert("main".to_string(), Workspace::new("Main"));
        let mut project = Project { root, meta, workspaces, unreadable: Vec::new(), removed: Vec::new(), private_settings: Vec::new(), converted_from: None, unreadable_commands: Vec::new(), unreadable_local: None, local_settings: Vec::new() };
        project.save()?;
        Ok(project)
    }

    /// A copy to save elsewhere (on another thread): as `save` would write
    /// it, with the workspaces to delete. Those are no longer this one's to
    /// delete; give them back with [`Project::removed`] if that save fails.
    pub fn take_save(&mut self) -> Project {
        self.meta.order = self.order_to_save();
        self.workspaces.values_mut().for_each(Workspace::give_new_uids);
        let copy = self.clone();
        self.removed.clear();
        copy
    }

    pub fn save(&mut self) -> Result<()> {
        if self.meta.layout < 2 {
            self.meta.layout = 2;
        }
        let shared_base = self.shared_dir();
        fs::create_dir_all(self.workspaces_dir())?;
        self.meta.order = self.order_to_save();
        // New blocks get what tells them apart for good.
        self.workspaces.values_mut().for_each(Workspace::give_new_uids);
        let (shared, commands, local) = self.split();
        write_json(&self.project_file(), &shared)?;
        write_commands(&shared_base, &commands, &self.unreadable_commands)?;
        if self.unreadable_local.is_none() {
            write_local(&self.root, &local)?;
        }
        // A project of layout 1: its file is kept out of the way so an older
        // app no longer opens (and damages) the folder.
        if self.root.join(OLD_PROJECT_FILE).is_file() {
            let keep = self.root.join(LOCAL_DIR).join("layout-1");
            fs::create_dir_all(&keep)?;
            rename_retrying(&self.root.join(OLD_PROJECT_FILE), &keep.join(OLD_PROJECT_FILE))
                .with_context(|| format!("moving {OLD_PROJECT_FILE} to {}", keep.display()))?;
        }
        self.converted_from = None;
        for (stem, ws) in &self.workspaces {
            anyhow::ensure!(is_valid_workspace_key(stem), "invalid workspace key `{stem}`");
            write_json(&self.workspace_path(stem), ws)?;
        }
        for stem in std::mem::take(&mut self.removed) {
            if !is_valid_workspace_key(&stem) {
                continue;
            }
            let unsafe_to_delete = self.workspaces.contains_key(&stem) || self.unreadable.iter().any(|(s, _)| *s == stem);
            if !unsafe_to_delete {
                match fs::remove_file(self.workspace_path(&stem)) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e).with_context(|| format!("deleting {}", self.workspace_path(&stem).display())),
                }
            }
        }
        if self.meta.layout >= LAYOUT {
            ensure_layout3_gitignore(&self.root)?;
        }
        Ok(())
    }

    /// Explicitly upgrades a layout 1 or 2 project in place to layout 3.
    ///
    /// Writes project metadata, workspaces and commands into `.circuit/`,
    /// verifies the new files before cleaning up legacy root folders, moves
    /// `.circuit/data/` (`store.json`, SQLite DBs, `backups/`, `.assets/`,
    /// `registered-commands.json`, `files/*`) into their layout 3 places
    /// without ever overwriting existing or protected root files, and updates
    /// `.gitignore`.
    pub fn migrate_to_layout_3(&mut self) -> Result<MigrationReport> {
        if self.meta.layout >= LAYOUT {
            return Ok(MigrationReport::default());
        }
        let from_layout = self.converted_from.unwrap_or(self.meta.layout);
        let prev_layout = self.meta.layout;
        let prev_converted = self.converted_from;

        self.meta.layout = LAYOUT;
        self.converted_from = None;
        if let Err(e) = self.save() {
            self.meta.layout = prev_layout;
            self.converted_from = prev_converted;
            return Err(e);
        }

        // Verify the new project metadata and every readable workspace exist inside `.circuit/`
        // before touching any legacy files.
        anyhow::ensure!(
            self.project_file().is_file(),
            "layout 3 project file {} was not written",
            self.project_file().display()
        );
        for stem in self.workspaces.keys() {
            anyhow::ensure!(
                self.workspace_path(stem).is_file(),
                "layout 3 workspace {} was not written",
                self.workspace_path(stem).display()
            );
        }

        // Preserve any unreadable workspace/command JSON files by moving them into `.circuit/`.
        let old_ws_dir = self.root.join(WORKSPACE_DIR);
        if old_ws_dir.is_dir() {
            for (stem, _) in &self.unreadable {
                let src = old_ws_dir.join(format!("{stem}.json"));
                let dst = self.workspaces_dir().join(format!("{stem}.json"));
                if src.is_file() && !dst.exists() {
                    move_file(&src, &dst)?;
                }
            }
            for file in json_files(&old_ws_dir) {
                let stem = file.file_stem().unwrap_or_default().to_string_lossy().into_owned();
                if self.workspaces_dir().join(format!("{stem}.json")).is_file() || !self.workspaces.contains_key(&stem) {
                    let _ = fs::remove_file(&file);
                }
            }
            let _ = fs::remove_dir(&old_ws_dir);
        }

        let old_cmd_dir = self.root.join(COMMANDS_DIR);
        if old_cmd_dir.is_dir() {
            let new_cmd_dir = self.commands_dir();
            if !self.unreadable_commands.is_empty() {
                fs::create_dir_all(&new_cmd_dir)?;
            }
            for (stem, _) in &self.unreadable_commands {
                let src = old_cmd_dir.join(format!("{stem}.json"));
                let dst = new_cmd_dir.join(format!("{stem}.json"));
                if src.is_file() && !dst.exists() {
                    move_file(&src, &dst)?;
                }
            }
            for file in json_files(&old_cmd_dir) {
                let _ = fs::remove_file(&file);
            }
            let _ = fs::remove_dir(&old_cmd_dir);
        }

        // Remove legacy layout 2 project file.
        let old_v2 = self.root.join(PROJECT_FILE);
        if old_v2.is_file() {
            fs::remove_file(&old_v2).with_context(|| format!("removing {}", old_v2.display()))?;
        }
        // If a layout 1 file still exists (already moved by `save()`, kept as safeguard).
        let old_v1 = self.root.join(OLD_PROJECT_FILE);
        if old_v1.is_file() {
            let keep = self.root.join(LOCAL_DIR).join("layout-1");
            fs::create_dir_all(&keep)?;
            move_file(&old_v1, &keep.join(OLD_PROJECT_FILE))?;
        }

        let mut report = MigrationReport { from_layout, ..Default::default() };
        let meta_dir = self.root.join(LOCAL_DIR);
        let data_dir = meta_dir.join("data");
        if data_dir.is_dir() {
            // 1. store.json -> <root>/store.json
            let old_store = data_dir.join("store.json");
            let new_store = self.root.join("store.json");
            if old_store.is_file() && !new_store.exists() {
                move_file(&old_store, &new_store)?;
                report.moved_store = true;
            }

            // 2. SQLite database files (*.db, *.sqlite, *.sqlite3 + -wal/-shm) -> <root>/
            let mut db_names: Vec<String> = fs::read_dir(&data_dir)?
                .filter_map(|e| e.ok())
                .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    let lower = name.to_ascii_lowercase();
                    (lower.ends_with(".db") || lower.ends_with(".sqlite") || lower.ends_with(".sqlite3")).then_some(name)
                })
                .collect();
            db_names.sort();
            for name in db_names {
                let src = data_dir.join(&name);
                let dst = self.root.join(&name);
                if src.is_file() && !dst.exists() {
                    move_file(&src, &dst)?;
                    report.moved_databases.push(name.clone());
                    for suffix in ["-wal", "-shm"] {
                        let side_name = format!("{name}{suffix}");
                        let side_src = data_dir.join(&side_name);
                        let side_dst = self.root.join(&side_name);
                        if side_src.is_file() && !side_dst.exists() {
                            move_file(&side_src, &side_dst)?;
                        }
                    }
                }
            }

            // 3. backups/* -> .circuit/backups/*
            move_dir_contents(&data_dir.join("backups"), &meta_dir.join("backups"))?;

            // 4. .assets/* -> .circuit/assets/*
            move_dir_contents(&data_dir.join(".assets"), &meta_dir.join("assets"))?;

            // 5. registered-commands.json -> .circuit/registered-commands.json
            let old_reg = data_dir.join("registered-commands.json");
            let new_reg = meta_dir.join("registered-commands.json");
            if old_reg.is_file() && !new_reg.exists() {
                move_file(&old_reg, &new_reg)?;
            }

            // 6. files/* -> <root>/* (never overwrite existing or protected files)
            let old_files = data_dir.join("files");
            if old_files.is_dir() {
                migrate_user_files(&old_files, &old_files, &self.root, &mut report)?;
                prune_empty_dirs(&old_files);
                let _ = fs::remove_dir(&old_files);
            }
        }

        // Remove temporary .circuit/run/ folder.
        let run_dir = meta_dir.join("run");
        if run_dir.is_dir() {
            let _ = fs::remove_dir_all(&run_dir);
        }

        // Remove .circuit/data/ only when completely empty.
        if data_dir.is_dir() {
            let _ = fs::remove_dir(&data_dir);
        }

        ensure_layout3_gitignore(&self.root)?;
        Ok(report)
    }

    /// Takes a workspace out of the project; its file is deleted on the next save.
    pub fn remove_workspace(&mut self, key: &str) {
        if self.workspaces.shift_remove(key).is_some() {
            self.removed.push(key.to_string());
        }
    }

    pub fn workspace_path(&self, stem: &str) -> PathBuf {
        self.workspaces_dir().join(format!("{stem}.json"))
    }

    /// A file stem not used yet, derived from a display name.
    pub fn new_workspace_key(&self, name: &str) -> String {
        let base: String = name
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect::<String>()
            .split('-')
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("-");
        let base = if base.is_empty() { "workspace".to_string() } else { base };
        // Windows keeps some names for devices, with any ending: con.json
        // can't be written there (and what's written to nul.json is gone).
        let base = if is_device_name(&base) { format!("{base}-workspace") } else { base };
        // Case-insensitive, like file names on Windows, and never the file of a
        // workspace that couldn't be read or is about to be deleted.
        let taken = |k: &str| {
            self.workspaces.keys().chain(self.unreadable.iter().map(|(s, _)| s)).chain(self.removed.iter()).any(|t| t.eq_ignore_ascii_case(k))
        };
        if !taken(&base) {
            return base;
        }
        (2..).map(|i| format!("{base}-{i}")).find(|k| !taken(k)).expect("unbounded range")
    }
}

/// The commands' first words, in their order, each once.
fn command_roots(commands: &[Value]) -> Vec<String> {
    let mut roots: Vec<String> = Vec::new();
    for entry in commands {
        let root = command_root(entry);
        if !roots.contains(&root) {
            roots.push(root);
        }
    }
    roots
}

/// Writes each command (its entries: itself, or its subcommands and groups)
/// to a file of its own, and removes the files of commands that are gone.
fn write_commands(root: &Path, commands: &[Value], unreadable: &[(String, String)]) -> Result<()> {
    let dir = root.join(COMMANDS_DIR);
    let mut written: Vec<String> = Vec::new();
    for name in command_roots(commands) {
        let entries: Vec<&Value> = commands.iter().filter(|e| command_root(e) == name).collect();
        // Two names that make the same file name (or one a damaged file has) get a number.
        let base = command_stem(&name);
        let taken = |stem: &str, written: &[String]| written.iter().chain(unreadable.iter().map(|(s, _)| s)).any(|w| w.eq_ignore_ascii_case(stem));
        let stem = if taken(&base, &written) { (2..).map(|i| format!("{base}-{i}")).find(|s| !taken(s, &written)).expect("unbounded range") } else { base };
        fs::create_dir_all(&dir)?;
        write_json(&dir.join(format!("{stem}.json")), &entries)?;
        written.push(stem);
    }
    for file in json_files(&dir) {
        let stem = file.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let keep = written.iter().chain(unreadable.iter().map(|(s, _)| s)).any(|w| w.eq_ignore_ascii_case(&stem));
        if !keep {
            fs::remove_file(&file).with_context(|| format!("deleting {}", file.display()))?;
        }
    }
    Ok(())
}

/// Reads `commands/*.json` into `data.slashCommands`, in the project file's
/// order (then by file name). Gives the files that couldn't be read.
fn read_commands(root: &Path, meta: &mut ProjectMeta) -> Vec<(String, String)> {
    let order = std::mem::take(&mut meta.command_order);
    let mut found: Vec<(String, Vec<Value>)> = Vec::new();
    let mut unreadable = Vec::new();
    for file in json_files(&root.join(COMMANDS_DIR)) {
        let stem = file.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let read = fs::read_to_string(&file).map_err(anyhow::Error::from).and_then(|text| Ok(serde_json::from_str::<Vec<Value>>(&text)?));
        match read {
            Ok(entries) if !entries.is_empty() => found.push((command_root(&entries[0]), entries)),
            Ok(_) => {}
            Err(e) => unreadable.push((stem, format!("{e:#}"))),
        }
    }
    let mut commands: Vec<Value> = Vec::new();
    for name in &order {
        if let Some(i) = found.iter().position(|(root, _)| root == name) {
            commands.extend(found.remove(i).1);
        }
    }
    commands.extend(found.into_iter().flat_map(|(_, entries)| entries));
    if !commands.is_empty() {
        meta.data.insert(SLASH_COMMANDS.into(), Value::Array(commands));
    }
    unreadable
}

/// Writes `.circuit/local.json`; with nothing to keep there, the file goes.
fn write_local(root: &Path, local: &Local) -> Result<()> {
    let path = root.join(LOCAL_DIR).join(LOCAL_FILE);
    if *local == Local::default() {
        return match fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e).with_context(|| format!("deleting {}", path.display())),
            _ => Ok(()),
        };
    }
    fs::create_dir_all(root.join(LOCAL_DIR))?;
    write_json(&path, local)
}

/// Puts what `.circuit/local.json` holds back into the project: private
/// settings, where the databases are, and where the bot is uploaded to.
/// Gives the keys of the settings it held, and the blocks whose More options
/// are open. A file that can't be read is left as it is: the project opens
/// without its local part.
fn read_local(root: &Path, meta: &mut ProjectMeta) -> (Vec<String>, IndexMap<String, Vec<String>>, Option<String>) {
    let path = root.join(LOCAL_DIR).join(LOCAL_FILE);
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Default::default(),
        Err(e) => return (Vec::new(), IndexMap::new(), Some(format!("{e:#}"))),
    };
    let local = match serde_json::from_str::<Local>(&text) {
        Ok(local) => local,
        Err(e) => return (Vec::new(), IndexMap::new(), Some(format!("{e:#}"))),
    };
    let keys: Vec<String> = local.settings.keys().cloned().collect();
    meta.settings.extend(local.settings);
    if let Some(Value::Array(list)) = meta.settings.get_mut(DATABASES) {
        for db in list {
            let id = db.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            if let (Some(fields), Some(Value::Object(here))) = (db.as_object_mut(), local.databases.get(&id)) {
                fields.extend(here.clone());
            }
        }
    }
    if let Some(hosting) = local.hosting {
        meta.data.insert(HOSTING.into(), hosting);
    }
    (keys, local.more, None)
}

/// Whether Windows keeps this file name (without its ending) for a device.
fn is_device_name(stem: &str) -> bool {
    let s = stem.to_ascii_lowercase();
    matches!(s.as_str(), "con" | "prn" | "aux" | "nul") || (s.len() == 4 && (s.starts_with("com") || s.starts_with("lpt")) && s.as_bytes()[3].is_ascii_digit())
}

/// Writes pretty JSON through a temporary file, so a crash never leaves half
/// a file. A file that already says the same is left alone: a save writes
/// only what changed (the other workspaces keep their dates, and aren't
/// waited for to reach the disk).
pub(crate) fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let mut text = serde_json::to_string_pretty(value)?;
    text.push('\n');
    if fs::read_to_string(path).is_ok_and(|old| old == text) {
        return Ok(());
    }
    // A name of its own for each write: two saves (or a save and a backup)
    // at once don't write into one temporary file.
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.{}-{n}.tmp", std::process::id()));
    // On the disk before it takes the old file's place: after a power cut
    // the file is the old one or the new one, never an empty one.
    let written = fs::File::create(&tmp).and_then(|mut f| {
        std::io::Write::write_all(&mut f, text.as_bytes())?;
        f.sync_all()
    });
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e).with_context(|| format!("writing {}", tmp.display()));
    }
    if let Err(e) = rename_retrying(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(e).with_context(|| format!("replacing {}", path.display()));
    }
    Ok(())
}

/// Renames, trying again a few times over a quarter second when the file is
/// in use: on Windows a virus scanner, the search indexer or Git looking at
/// the old file for a moment makes the rename fail ("access denied").
fn rename_retrying(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut wait = std::time::Duration::from_millis(10);
    for _ in 0..5 {
        match fs::rename(from, to) {
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied || is_sharing_violation(&e) => {
                std::thread::sleep(wait);
                wait *= 2;
            }
            other => return other,
        }
    }
    fs::rename(from, to)
}

/// Moves a file from `from` to `to`, creating parent directories as needed
/// and falling back to copy + remove if rename fails across volumes.
fn move_file(from: &Path, to: &Path) -> Result<()> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    match rename_retrying(from, to) {
        Ok(()) => Ok(()),
        Err(_) => {
            fs::copy(from, to).with_context(|| format!("copying {} to {}", from.display(), to.display()))?;
            fs::remove_file(from).with_context(|| format!("removing {}", from.display()))?;
            Ok(())
        }
    }
}

/// Recursively moves files from `src_dir` into `dst_dir` without overwriting
/// existing files, removing empty directories from `src_dir` afterwards.
fn move_dir_contents(src_dir: &Path, dst_dir: &Path) -> Result<()> {
    if !src_dir.is_dir() {
        return Ok(());
    }
    let mut entries: Vec<_> = fs::read_dir(src_dir)?.filter_map(|e| e.ok()).collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let src = entry.path();
        let dst = dst_dir.join(entry.file_name());
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_dir() {
            move_dir_contents(&src, &dst)?;
        } else if ft.is_file() && !dst.exists() {
            move_file(&src, &dst)?;
        }
    }
    let _ = fs::remove_dir(src_dir);
    Ok(())
}

/// Recursively migrates files from `.circuit/data/files/` into `<root>/`
/// without ever overwriting existing files or touching protected paths.
fn migrate_user_files(base: &Path, dir: &Path, target_root: &Path, report: &mut MigrationReport) -> Result<()> {
    let mut entries: Vec<_> = fs::read_dir(dir)?.filter_map(|e| e.ok()).collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let src = entry.path();
        let Ok(ft) = entry.file_type() else { continue };
        let rel = src.strip_prefix(base).unwrap_or(&src).to_string_lossy().replace('\\', "/");
        if ft.is_symlink() {
            report.skipped_files.push(rel);
            continue;
        }
        if ft.is_dir() {
            migrate_user_files(base, &src, target_root, report)?;
            continue;
        }
        if !ft.is_file() {
            continue;
        }
        let dst = target_root.join(&rel);
        if Project::is_protected_file(&rel, true) || dst.exists() {
            report.skipped_files.push(rel);
            continue;
        }
        move_file(&src, &dst)?;
        report.moved_files += 1;
    }
    Ok(())
}

/// Removes empty subdirectories under `dir` (bottom-up).
fn prune_empty_dirs(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            let path = entry.path();
            prune_empty_dirs(&path);
            let _ = fs::remove_dir(&path);
        }
    }
}

/// Windows' "the file is being used by another process" (32) and "locked" (33).
fn is_sharing_violation(e: &std::io::Error) -> bool {
    cfg!(windows) && matches!(e.raw_os_error(), Some(32 | 33))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("xc-project-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    /// A file is written whole and in place, with nothing left beside it,
    /// also when written from several threads at once.
    #[test]
    fn json_is_written_through_a_temporary_file_of_its_own() {
        let dir = temp("write-json");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.json");
        let threads: Vec<_> = (0..8)
            .map(|i| {
                let file = file.clone();
                std::thread::spawn(move || write_json(&file, &serde_json::json!({ "n": i })).unwrap())
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let v: serde_json::Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert!(v["n"].as_u64().is_some_and(|n| n < 8), "one whole write: {v}");
        let names: Vec<String> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["a.json"], "no temporary files left");
        let _ = fs::remove_dir_all(&dir);
    }

    /// A project of layout 3: what is shared is in .circuit/project.json,
    /// .circuit/workspaces/ and .circuit/commands/, what is this computer's
    /// in .circuit/local.json; read back, it is whole again.
    #[test]
    fn each_part_is_kept_in_its_file() {
        use serde_json::json;
        let dir = temp("layout");
        let mut p = Project::create(&dir, "Test", "discord-bot").unwrap();
        let id = p.meta.id.clone();
        assert_eq!(id.len(), 32);
        assert!(is_layout_3(&dir) && !dir.join(PROJECT_FILE).exists() && !dir.join(OLD_PROJECT_FILE).exists() && is_project(&dir));
        assert!(!p.is_legacy_layout());
        assert_eq!(p.data_dir(), dir);
        assert_eq!(p.files_root(), dir);
        assert_eq!(p.store_file(), dir.join("store.json"));
        assert_eq!(p.meta_dir(), dir.join(LOCAL_DIR));
        assert_eq!(id_of(&dir).as_deref(), Some(id.as_str()));

        p.meta.settings.insert("prefix".into(), json!("?"));
        p.meta.settings.insert("devServer".into(), json!("123456789012345678"));
        p.private_settings = vec!["devServer".into()];
        p.meta.settings.insert("storeIn".into(), json!("main"));
        p.meta.settings.insert("databases".into(), json!([{ "id": "main", "name": "Main", "kind": "postgres", "host": "db.example", "port": 5432, "user": "bot" }, { "id": "files", "name": "Files", "kind": "sqlite", "file": "bot.sqlite" }]));
        p.meta.data.insert("hosting".into(), json!({ "kind": "sftp", "host": "203.0.113.7", "user": "erik" }));
        p.meta.data.insert("slashFolders".into(), json!(["Fun"]));
        let commands = json!([
            { "name": "ticket open", "description": "Open" },
            { "name": "rank", "description": "Rank", "folder": "Fun" },
            { "name": "ticket close", "description": "Close" },
            { "name": "Con", "description": "odd" }
        ]);
        p.meta.data.insert("slashCommands".into(), commands);
        p.save().unwrap();

        let v3_file = dir.join(LOCAL_DIR).join(V3_PROJECT_FILE);
        let v3_cmds = dir.join(LOCAL_DIR).join(COMMANDS_DIR);
        let file = fs::read_to_string(&v3_file).unwrap();
        for hidden in ["203.0.113.7", "db.example", "123456789012345678", "ticket open", "bot.sqlite"] {
            assert!(!file.contains(hidden), "{hidden} isn't in the project file:\n{file}");
        }
        let shared: Value = serde_json::from_str(&file).unwrap();
        assert_eq!((shared["layout"].clone(), shared["id"].clone()), (json!(3), json!(id)));
        // A copy made into a project of its own: another id, nothing else changed.
        give_new_id(&dir).unwrap();
        let renamed: Value = serde_json::from_str(&fs::read_to_string(&v3_file).unwrap()).unwrap();
        assert!(renamed["id"] != shared["id"] && renamed["settings"] == shared["settings"] && renamed["commandOrder"] == shared["commandOrder"]);
        p.meta.id = renamed["id"].as_str().unwrap().to_string();
        let id = p.meta.id.clone();
        assert_eq!(shared["settings"], json!({ "prefix": "?", "storeIn": "main", "databases": [{ "id": "main", "name": "Main", "kind": "postgres" }, { "id": "files", "name": "Files", "kind": "sqlite" }] }));
        assert_eq!(shared["data"], json!({ "slashFolders": ["Fun"] }));
        assert_eq!(shared["commandOrder"], json!(["ticket", "rank", "Con"]));
        let names: Vec<String> = json_files(&v3_cmds).iter().map(|f| f.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["con-command.json", "rank.json", "ticket.json"]);
        let ticket: Value = serde_json::from_str(&fs::read_to_string(v3_cmds.join("ticket.json")).unwrap()).unwrap();
        assert_eq!(ticket, json!([{ "name": "ticket open", "description": "Open" }, { "name": "ticket close", "description": "Close" }]));
        let local: Value = serde_json::from_str(&fs::read_to_string(dir.join(LOCAL_DIR).join(LOCAL_FILE)).unwrap()).unwrap();
        assert_eq!(local["hosting"]["host"], "203.0.113.7");
        assert_eq!(local["settings"], json!({ "devServer": "123456789012345678" }));
        assert_eq!(local["databases"], json!({ "main": { "host": "db.example", "port": 5432, "user": "bot" }, "files": { "file": "bot.sqlite" } }));

        // Whole again when read; a command's entries stand together, in the saved order.
        let mut again = Project::load(&dir).unwrap();
        assert_eq!(again.meta.id, id);
        assert_eq!(again.meta.settings, p.meta.settings);
        assert_eq!(again.meta.data["hosting"], p.meta.data["hosting"]);
        let read: Vec<&str> = again.meta.data["slashCommands"].as_array().unwrap().iter().map(|c| c["name"].as_str().unwrap()).collect();
        assert_eq!(read, ["ticket open", "ticket close", "rank", "Con"]);
        // What came from local.json stays there, also when nobody says it is private.
        again.save().unwrap();
        assert!(!fs::read_to_string(&v3_file).unwrap().contains("123456789012345678"));

        // A command that is gone loses its file; one that can't be read keeps it.
        fs::write(v3_cmds.join("broken.json"), "{ nope").unwrap();
        let mut again = Project::load(&dir).unwrap();
        assert_eq!(again.unreadable_commands.len(), 1);
        again.meta.data.insert("slashCommands".into(), json!([{ "name": "rank", "description": "Rank" }]));
        again.meta.data.remove("hosting");
        again.save().unwrap();
        let names: Vec<String> = json_files(&v3_cmds).iter().map(|f| f.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["broken.json", "rank.json"]);
        assert!(!fs::read_to_string(dir.join(LOCAL_DIR).join(LOCAL_FILE)).unwrap().contains("hosting"));
        let _ = fs::remove_dir_all(&dir);
    }

    /// A project of layout 1 opens as it is and becomes layout 2 with the
    /// next save, its old file kept out of an older app's way. A project of a
    /// newer layout than this app knows isn't opened.
    #[test]
    fn layout_1_is_converted_and_newer_ones_refused() {
        use serde_json::json;
        let dir = temp("convert");
        fs::create_dir_all(dir.join(WORKSPACE_DIR)).unwrap();
        let old = json!({
            "format": 1, "name": "Old Bot", "mode": "discord-bot", "plugins": { "xc.core": "1.0.0" },
            "settings": { "prefix": "!", "databases": [{ "id": "main", "name": "Main", "kind": "mariadb", "host": "10.0.0.5" }] },
            "data": { "slashCommands": [{ "name": "ping", "description": "Pong" }], "hosting": { "kind": "ftp", "host": "ftp.example" } },
            "folders": ["Events"]
        });
        fs::write(dir.join(OLD_PROJECT_FILE), serde_json::to_string_pretty(&old).unwrap()).unwrap();
        fs::write(dir.join(WORKSPACE_DIR).join("main.json"), r#"{ "name": "Main", "nodes": {}, "links": [] }"#).unwrap();

        let mut p = Project::load(&dir).unwrap();
        assert_eq!((p.converted_from, p.meta.layout, p.meta.name.as_str()), (Some(1), 2, "Old Bot"));
        assert!(p.is_legacy_layout());
        assert_eq!(p.meta.id.len(), 32);
        assert_eq!(Project::load(&dir).unwrap().meta.id, p.meta.id, "the same id each time, before it is saved");
        assert_eq!(p.meta.data["slashCommands"][0]["name"], "ping");
        assert!(dir.join(OLD_PROJECT_FILE).is_file() && !dir.join(PROJECT_FILE).exists(), "nothing is written by opening it");

        p.save().unwrap();
        assert!(p.converted_from.is_none());
        assert_eq!(p.meta.layout, 2, "saving a layout 1/2 project does not silently upgrade to layout 3");
        assert!(!is_layout_3(&dir));
        assert!(!dir.join(OLD_PROJECT_FILE).exists(), "an older app finds no project here now");
        assert_eq!(serde_json::from_str::<Value>(&fs::read_to_string(dir.join(LOCAL_DIR).join("layout-1").join(OLD_PROJECT_FILE)).unwrap()).unwrap(), old, "the old file is kept");
        assert!(dir.join(COMMANDS_DIR).join("ping.json").is_file());
        let again = Project::load(&dir).unwrap();
        assert_eq!(again.converted_from, None);
        assert_eq!(again.meta, p.meta, "the same project, with the same id");
        assert_eq!(again.meta.folders, ["Events"]);
        assert_eq!(again.meta.settings["databases"][0]["host"], "10.0.0.5");

        // A layout from the future.
        let file = dir.join(PROJECT_FILE);
        let newer = fs::read_to_string(&file).unwrap().replace("\"layout\": 2", "\"layout\": 4");
        fs::write(&file, &newer).unwrap();
        let refused = Project::load(&dir).unwrap_err().to_string();
        assert!(refused.contains("newer XC Circuit") && refused.contains("layout 4"), "{refused}");
        assert_eq!(fs::read_to_string(&file).unwrap(), newer, "and left as it is");
        let _ = fs::remove_dir_all(&dir);
    }

    /// Layout 2 projects stay layout 2 across open & save until explicitly
    /// migrated, and `migrate_to_layout_3` losslessly upgrades metadata, data,
    /// databases, user files (skipping conflicts/protected paths) and .gitignore.
    #[test]
    fn layout_2_stays_until_explicitly_migrated_to_layout_3() {
        use serde_json::json;
        let dir = temp("migrate-v2-v3");
        fs::create_dir_all(dir.join(WORKSPACE_DIR)).unwrap();
        fs::create_dir_all(dir.join(COMMANDS_DIR)).unwrap();
        fs::create_dir_all(dir.join(LOCAL_DIR).join("data/files/images")).unwrap();
        fs::create_dir_all(dir.join(LOCAL_DIR).join("data/backups")).unwrap();
        fs::create_dir_all(dir.join(LOCAL_DIR).join("data/.assets/fonts")).unwrap();
        fs::create_dir_all(dir.join(LOCAL_DIR).join("run")).unwrap();

        let id = new_id();
        let v2_meta = json!({
            "layout": 2,
            "id": id,
            "name": "Legacy Bot",
            "mode": "discord-bot",
            "plugins": { "xc.core": "1.0.0" },
            "settings": { "prefix": "!" }
        });
        fs::write(dir.join(PROJECT_FILE), serde_json::to_string_pretty(&v2_meta).unwrap()).unwrap();
        fs::write(dir.join(WORKSPACE_DIR).join("main.json"), r#"{ "name": "Main", "nodes": {}, "links": [] }"#).unwrap();
        fs::write(dir.join(COMMANDS_DIR).join("ping.json"), r#"[{ "name": "ping", "description": "Pong" }]"#).unwrap();
        fs::write(dir.join(LOCAL_DIR).join(LOCAL_FILE), r#"{ "settings": { "devServer": "999" } }"#).unwrap();
        fs::write(dir.join(".gitignore"), "# keep me\n.circuit/\ncustom-tmp/\n").unwrap();

        // Populate .circuit/data/ with store, DB + WAL/SHM, backups, assets, registered-commands, and user files.
        let data = dir.join(LOCAL_DIR).join("data");
        fs::write(data.join("store.json"), r#"{"global":{"count":42}}"#).unwrap();
        fs::write(data.join("bot.sqlite"), "sqlite-bytes").unwrap();
        fs::write(data.join("bot.sqlite-wal"), "wal-bytes").unwrap();
        fs::write(data.join("bot.sqlite-shm"), "shm-bytes").unwrap();
        fs::write(data.join("backups/store-1.json"), "{}").unwrap();
        fs::write(data.join(".assets/fonts/a.ttf"), "font").unwrap();
        fs::write(data.join("registered-commands.json"), "[]").unwrap();
        fs::write(dir.join(LOCAL_DIR).join("run/bundle.json"), "{}").unwrap();

        // User files: movable, nested, conflict (exists at root), and protected.
        fs::write(data.join("files/notes.txt"), "hello").unwrap();
        fs::write(data.join("files/images/bg.png"), "png").unwrap();
        fs::write(dir.join("existing.txt"), "root-version").unwrap();
        fs::write(data.join("files/existing.txt"), "old-files-version").unwrap();
        fs::write(data.join("files/index.js"), "evil-override").unwrap();
        fs::write(data.join("files/.env"), "FAKE=1").unwrap();

        // Opening and saving a Layout 2 project does NOT silently migrate it.
        let mut p = Project::load(&dir).unwrap();
        assert!(p.is_legacy_layout());
        assert_eq!((p.meta.layout, p.converted_from), (2, None));
        assert_eq!(p.data_dir(), dir.join(LOCAL_DIR).join("data"));
        assert_eq!(p.files_root(), dir.join(LOCAL_DIR).join("data/files"));
        assert_eq!(p.store_file(), dir.join(LOCAL_DIR).join("data/store.json"));
        assert_eq!(id_of(&dir).as_deref(), Some(id.as_str()));
        p.meta.name = "Still V2".into();
        p.save().unwrap();
        assert!(!is_layout_3(&dir) && dir.join(PROJECT_FILE).is_file());
        assert_eq!(Project::load(&dir).unwrap().meta.layout, 2);

        // Explicit migration upgrades everything cleanly.
        let report = p.migrate_to_layout_3().unwrap();
        assert_eq!(report.from_layout, 2);
        assert!(report.moved_store);
        assert_eq!(report.moved_databases, vec!["bot.sqlite"]);
        assert_eq!(report.moved_files, 2);
        assert_eq!(report.skipped_files, vec![".env", "existing.txt", "index.js"]);

        assert!(is_layout_3(&dir) && is_project(&dir) && !p.is_legacy_layout());
        assert!(!dir.join(PROJECT_FILE).exists());
        assert!(!dir.join(WORKSPACE_DIR).exists());
        assert!(!dir.join(COMMANDS_DIR).exists());
        assert!(!dir.join(LOCAL_DIR).join("run").exists());

        assert!(dir.join(LOCAL_DIR).join(V3_PROJECT_FILE).is_file());
        assert!(dir.join(LOCAL_DIR).join(WORKSPACE_DIR).join("main.json").is_file());
        assert!(dir.join(LOCAL_DIR).join(COMMANDS_DIR).join("ping.json").is_file());
        assert!(dir.join(LOCAL_DIR).join(LOCAL_FILE).is_file());
        assert_eq!(fs::read_to_string(dir.join("store.json")).unwrap(), r#"{"global":{"count":42}}"#);
        assert_eq!(fs::read_to_string(dir.join("bot.sqlite")).unwrap(), "sqlite-bytes");
        assert_eq!(fs::read_to_string(dir.join("bot.sqlite-wal")).unwrap(), "wal-bytes");
        assert_eq!(fs::read_to_string(dir.join("bot.sqlite-shm")).unwrap(), "shm-bytes");
        assert!(dir.join(LOCAL_DIR).join("backups/store-1.json").is_file());
        assert!(dir.join(LOCAL_DIR).join("assets/fonts/a.ttf").is_file());
        assert!(dir.join(LOCAL_DIR).join("registered-commands.json").is_file());

        // Moved user files exist at root; conflicted/protected ones stayed untouched in .circuit/data/files/.
        assert_eq!(fs::read_to_string(dir.join("notes.txt")).unwrap(), "hello");
        assert_eq!(fs::read_to_string(dir.join("images/bg.png")).unwrap(), "png");
        assert_eq!(fs::read_to_string(dir.join("existing.txt")).unwrap(), "root-version");
        assert!(!dir.join("index.js").exists());
        assert!(!dir.join(".env").exists());
        assert!(data.join("files/existing.txt").is_file());
        assert!(data.join("files/index.js").is_file());

        // .gitignore replaced bare `.circuit/` while keeping user lines and adding all Layout 3 rules.
        let ignore = fs::read_to_string(dir.join(".gitignore")).unwrap();
        assert!(ignore.contains("# keep me") && ignore.contains("custom-tmp/"));
        assert!(!ignore.lines().any(|l| l.trim() == ".circuit/" || l.trim() == ".circuit"), "{ignore}");
        for rule in LAYOUT3_GITIGNORE.lines() {
            assert!(ignore.lines().any(|l| l.trim() == rule), "missing {rule} in:\n{ignore}");
        }

        // Calling migrate again is a no-op.
        let noop = p.migrate_to_layout_3().unwrap();
        assert_eq!(noop, MigrationReport::default());

        // Reloading returns the full project intact.
        let reloaded = Project::load(&dir).unwrap();
        assert_eq!(reloaded.meta.layout, 3);
        assert_eq!(reloaded.meta.id, id);
        assert_eq!(reloaded.meta.name, "Still V2");
        assert_eq!(reloaded.meta.settings["devServer"], "999");
        assert_eq!(reloaded.meta.data["slashCommands"][0]["name"], "ping");
        let _ = fs::remove_dir_all(&dir);
    }

    /// Layout 1 projects can also be upgraded directly to layout 3, keeping
    /// `circuit.json` archived under `.circuit/layout-1/` and removing an empty
    /// `.circuit/data/` directory once everything moved out.
    #[test]
    fn layout_1_migrates_directly_to_layout_3_and_cleans_empty_data() {
        use serde_json::json;
        let dir = temp("migrate-v1-v3");
        fs::create_dir_all(dir.join(WORKSPACE_DIR)).unwrap();
        fs::create_dir_all(dir.join(LOCAL_DIR).join("data/files")).unwrap();
        let old = json!({ "format": 1, "name": "V1 Bot", "mode": "discord-bot", "settings": {} });
        fs::write(dir.join(OLD_PROJECT_FILE), serde_json::to_string_pretty(&old).unwrap()).unwrap();
        fs::write(dir.join(WORKSPACE_DIR).join("main.json"), r#"{ "name": "Main", "nodes": {}, "links": [] }"#).unwrap();
        fs::write(dir.join(LOCAL_DIR).join("data/files/hello.txt"), "world").unwrap();

        let mut p = Project::load(&dir).unwrap();
        let report = p.migrate_to_layout_3().unwrap();
        assert_eq!(report.from_layout, 1);
        assert_eq!(report.moved_files, 1);
        assert!(report.skipped_files.is_empty());
        assert!(dir.join(LOCAL_DIR).join("layout-1").join(OLD_PROJECT_FILE).is_file());
        assert!(!dir.join(OLD_PROJECT_FILE).exists());
        assert!(!dir.join(LOCAL_DIR).join("data").exists(), "empty .circuit/data removed");
        assert_eq!(fs::read_to_string(dir.join("hello.txt")).unwrap(), "world");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn protected_file_rules_cover_read_and_write() {
        // Blocked for both read and write.
        for path in [
            ".env",
            ".ENV",
            ".env.local",
            ".env.production",
            "sub/.env",
            ".circuit",
            ".circuit/project.json",
            ".circuit\\local.json",
            ".git",
            ".git/config",
            "node_modules",
            "node_modules/discord.js/index.js",
            "index.js",
            "INDEX.JS",
            "./index.js",
            "package.json",
            "package-lock.json",
            ".gitignore",
            "../outside.txt",
            "a/../../outside.txt",
            "bad\0name",
        ] {
            assert!(Project::is_protected_file(path, false), "read should block {path}");
            assert!(Project::is_protected_file(path, true), "write should block {path}");
        }

        // Blocked for write only.
        for path in ["store.json", "STORE.JSON", "bot.db-wal", "sub/data.db-shm"] {
            assert!(!Project::is_protected_file(path, false), "read should allow {path}");
            assert!(Project::is_protected_file(path, true), "write should block {path}");
        }

        // Allowed for both read and write.
        for path in [".env.example", "config.json", "notes.txt", "logs/today.txt", "scripts/index.js", "assets/bg.png", "bot.db"] {
            assert!(!Project::is_protected_file(path, false), "read should allow {path}");
            assert!(!Project::is_protected_file(path, true), "write should allow {path}");
        }
    }

    /// Every block has a uid: one made from its place for blocks saved before
    /// there were uids (the same on every computer), a new one for each new
    /// block and each copy.
    #[test]
    fn blocks_have_uids() {
        use crate::graph::Node;
        let dir = temp("uids");
        let created = Project::create(&dir, "Test", "none").unwrap();
        let main_ws = created.workspace_path("main");
        fs::write(&main_ws, r#"{ "name": "Main", "nodes": { "1": { "block": "core.on_start@1", "at": [0, 0] }, "2": { "block": "core.log@1", "at": [0, 0] } }, "links": ["1.next > 2.in"] }"#).unwrap();
        let mut p = Project::load(&dir).unwrap();
        let before: Vec<String> = p.workspaces["main"].nodes.values().map(|n| n.uid.clone()).collect();
        assert!(before.iter().all(|u| u.len() == 12) && before[0] != before[1], "{before:?}");
        assert_eq!(Project::load(&dir).unwrap().workspaces["main"].nodes.values().map(|n| n.uid.clone()).collect::<Vec<_>>(), before, "read again: the same");

        // A new block and a pasted copy get their own when saved; the others keep theirs.
        let ws = p.workspaces.get_mut("main").unwrap();
        ws.nodes.insert("3".into(), Node { block: "core.log@1".into(), ..Default::default() });
        let clip = ws.extract(&["2".to_string()]);
        let pasted = ws.paste(&clip, [20.0, 20.0]);
        assert!(ws.nodes[&pasted[0]].uid.is_empty());
        p.save().unwrap();
        let after: Vec<String> = Project::load(&dir).unwrap().workspaces["main"].nodes.values().map(|n| n.uid.clone()).collect();
        assert_eq!(after[..2], before[..]);
        let all: HashSet<&String> = after.iter().collect();
        assert_eq!((after.len(), all.len()), (4, 4), "each its own: {after:?}");

        // Whether a block's More options are open is kept on this computer, by its uid.
        p.workspaces.get_mut("main").unwrap().nodes.get_mut("2").unwrap().more = true;
        p.save().unwrap();
        assert!(!fs::read_to_string(&main_ws).unwrap().contains("\"more\""));
        assert!(fs::read_to_string(dir.join(LOCAL_DIR).join(LOCAL_FILE)).unwrap().contains(&before[1]));
        let again = Project::load(&dir).unwrap();
        assert!(again.workspaces["main"].nodes["2"].more && !again.workspaces["main"].nodes["1"].more);
        assert!(fs::read_to_string(&main_ws).unwrap().contains("\"uid\""));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_damaged_workspace_is_kept_and_the_rest_opens() {
        let dir = temp("damaged");
        let mut p = Project::create(&dir, "Test", "none").unwrap();
        p.workspaces.insert("other".into(), Workspace::new("Other"));
        p.save().unwrap();
        let broken = p.workspaces_dir().join("broken.json");
        fs::write(&broken, "{ this is not json").unwrap();

        let mut p = Project::load(&dir).unwrap();
        assert_eq!(p.workspaces.len(), 2, "the readable ones open");
        assert_eq!(p.unreadable.len(), 1);
        assert_eq!(p.unreadable[0].0, "broken");
        // Saving never touches it, and a new workspace can't take its file name.
        assert_eq!(p.new_workspace_key("Broken"), "broken-2");
        p.save().unwrap();
        assert_eq!(fs::read_to_string(&broken).unwrap(), "{ this is not json");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn deleted_workspaces_lose_their_file_only_on_save() {
        let dir = temp("delete");
        let mut p = Project::create(&dir, "Test", "none").unwrap();
        let file = p.workspace_path("main");
        p.remove_workspace("main");
        assert!(file.is_file(), "still there until saved, so Don't save keeps it");
        p.save().unwrap();
        assert!(!file.is_file());
        assert!(Project::load(&dir).unwrap().workspaces.is_empty());
    }

    #[test]
    fn workspace_keys_ignore_case() {
        let dir = temp("case");
        let mut p = Project::create(&dir, "Test", "none").unwrap();
        p.workspaces.insert("Rank".into(), Workspace::new("Rank"));
        assert_eq!(p.new_workspace_key("rank"), "rank-2", "rank.json would overwrite Rank.json on Windows");
        assert_eq!(p.new_workspace_key("../../etc/passwd"), "etc-passwd");
    }

    /// Saving writes the files that changed and leaves the others alone.
    #[test]
    fn saving_leaves_unchanged_files_alone() {
        let dir = temp("unchanged");
        let mut p = Project::create(&dir, "Test", "none").unwrap();
        p.workspaces.insert("other".into(), Workspace::new("Other"));
        p.save().unwrap();
        let (main, other) = (p.workspace_path("main"), p.workspace_path("other"));
        let written = |file: &Path| fs::metadata(file).unwrap().modified().unwrap();
        let (main_before, other_before) = (written(&main), written(&other));
        std::thread::sleep(std::time::Duration::from_millis(50));
        p.workspaces.get_mut("other").unwrap().name = "Renamed".into();
        p.save().unwrap();
        assert_eq!(written(&main), main_before, "the same as before: not written again");
        assert!(written(&other) > other_before, "the changed one is");
        assert!(fs::read_to_string(&other).unwrap().contains("Renamed"));
        // A file that went missing is written again.
        fs::remove_file(&main).unwrap();
        p.save().unwrap();
        assert!(main.is_file());
    }

    /// A workspace named after one of Windows' devices gets a file name that
    /// can be written there, and saves.
    #[test]
    fn workspace_keys_avoid_device_names() {
        let dir = temp("devices");
        let mut p = Project::create(&dir, "Test", "none").unwrap();
        for (name, key) in [("Con", "con-workspace"), ("NUL", "nul-workspace"), ("Aux", "aux-workspace"), ("COM1", "com1-workspace"), ("lpt9", "lpt9-workspace")] {
            assert_eq!(p.new_workspace_key(name), key);
        }
        // Names that only look alike stay as they are.
        for name in ["console", "com", "com10", "comx", "null"] {
            assert_eq!(p.new_workspace_key(name), name);
        }
        let key = p.new_workspace_key("Nul");
        p.workspaces.insert(key.clone(), Workspace::new("Nul"));
        p.save().unwrap();
        assert_eq!(Project::load(&dir).unwrap().workspaces[&key].name, "Nul");
        assert_eq!(p.new_workspace_key("nul"), "nul-workspace-2");
    }

    #[test]
    fn rejects_traversal_ids_and_workspace_keys_and_preserves_unreadable_local() {
        assert!(!is_valid_id("../escape") && !is_valid_id("/etc") && !is_valid_id("CON") && is_valid_id("0123abcd_ef-9"));
        assert!(!is_valid_workspace_key("../circuit.project") && !is_valid_workspace_key("C:\\evil") && !is_valid_workspace_key("nul") && is_valid_workspace_key("main-2"));

        let dir = temp("security-core");
        let mut p = Project::create(&dir, "Sec", "none").unwrap();
        // Corrupted .circuit/local.json must not be erased on save.
        fs::create_dir_all(dir.join(LOCAL_DIR)).unwrap();
        let local_path = dir.join(LOCAL_DIR).join(LOCAL_FILE);
        fs::write(&local_path, "{broken json").unwrap();
        let mut loaded = Project::load(&dir).unwrap();
        assert!(loaded.unreadable_local.is_some());
        loaded.save().unwrap();
        assert_eq!(fs::read_to_string(&local_path).unwrap(), "{broken json");

        // Invalid workspace key injected in memory fails save instead of escaping.
        p.workspaces.insert("../escape".into(), Workspace::new("Escape"));
        assert!(p.save().is_err());
        assert!(!dir.join("escape.json").exists());
    }
}
