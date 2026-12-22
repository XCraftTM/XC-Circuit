//! Secret settings (such as the bot token):
//! - For layout 3 projects, bot secrets live directly in `<project>/.env`
//!   (written with `0600` permissions on Unix and always gitignored), with
//!   automatic fallback/migration from the OS credential store.
//! - App-wide credentials (GitHub sign-in, XC Circuit Host pairing) and
//!   remote hosting credentials (`hosting.*`) always stay in Windows
//!   Credential Manager or the Linux Secret Service.
//!
//! For OS credential store entries, a project's secrets go by the project's
//! id, so they stay with it when its folder is moved or renamed. A second
//! folder with the same id (a copy) gets secrets of its own: the first place
//! a project's secrets were saved from is remembered, and while a project
//! with that id is still there, another folder with it doesn't get them.
//!
//! What's read from the credential store is kept in memory, so the window
//! doesn't wait on it. [`prefetch`] reads a project's secrets in the
//! background when it opens.

use std::collections::HashMap;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use anyhow::{Result, anyhow};
use keyring::Entry;

use crate::export::{env_value, keep_ignored, sanitize_one_line, write_private_file};

const SERVICE: &str = "xc-circuit";

fn canonical(project_root: &Path) -> PathBuf {
    project_root.canonicalize().unwrap_or_else(|_| project_root.to_path_buf())
}

/// FNV-1a: a fixed algorithm, so an entry's name stays the same across Rust
/// versions (std's `DefaultHasher` may change and would lose saved tokens).
fn stable_hash(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ b as u64).wrapping_mul(0x0100_0000_01b3))
}

fn open(account: String) -> Result<Entry> {
    Entry::new(SERVICE, &account).map_err(|e| anyhow!("the system credential store is not available: {e}"))
}

/// The entry names' start for a project folder without an id (a project of
/// the layout before): from its path.
fn path_prefix(project_root: &Path) -> String {
    format!("p{:016x}", stable_hash(&canonical(project_root).to_string_lossy()))
}

/// The setting under which the place a project's secrets belong to is kept.
const PLACE: &str = "@place";

/// The start of the entry names for a project with `id` in folder `root`,
/// and whether `root` is to be remembered as the place of its secrets.
/// `recorded` is the place remembered so far; `still_there` says whether a
/// project with this id is still in that folder.
fn prefix_for(id: &str, root: &str, recorded: Option<&str>, still_there: impl FnOnce(&str) -> bool) -> (String, bool) {
    match recorded {
        // Nothing saved for it yet, or this is its place.
        None => (format!("i{id}"), false),
        Some(place) if place == root => (format!("i{id}"), false),
        // The project is still where its secrets were saved: this is a copy.
        Some(place) if still_there(place) => (format!("i{id}@{:016x}", stable_hash(root)), false),
        // It was moved or renamed: its secrets come along.
        Some(_) => (format!("i{id}"), true),
    }
}

/// The start of the entry names per project folder, worked out once (until
/// the project is opened again).
static PREFIXES: Mutex<Option<HashMap<PathBuf, String>>> = Mutex::new(None);

fn prefix(project_root: &Path) -> String {
    let known = PREFIXES.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(project_root).cloned());
    if let Some(p) = known {
        return p;
    }
    let found = match circuit_core::project::id_of(project_root) {
        None => path_prefix(project_root),
        Some(id) => {
            let root = canonical(project_root).to_string_lossy().into_owned();
            let place = open(format!("i{id}:{PLACE}")).ok();
            let recorded = place.as_ref().and_then(|e| e.get_password().ok()).filter(|p| !p.is_empty());
            let (prefix, moved) = prefix_for(&id, &root, recorded.as_deref(), |there| circuit_core::project::id_of(Path::new(there)).as_deref() == Some(id.as_str()));
            if moved && let Some(e) = &place {
                let _ = e.set_password(&root);
            }
            prefix
        }
    };
    PREFIXES.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default().insert(project_root.to_path_buf(), found.clone());
    found
}

/// One entry per project and setting.
fn entry(project_root: &Path, name: &str) -> Result<Entry> {
    open(format!("{}:{name}", prefix(project_root)))
}

/// Where it was kept while secrets went by the project's folder.
fn path_entry(project_root: &Path, name: &str) -> Result<Entry> {
    open(format!("{}:{name}", path_prefix(project_root)))
}

/// Remembers this folder as the place of the project's secrets, when none is
/// remembered yet (see the module's text).
fn remember_place(project_root: &Path) {
    let Some(id) = circuit_core::project::id_of(project_root) else { return };
    // A copy keeps its own secrets and never becomes the place.
    if prefix(project_root) != format!("i{id}") {
        return;
    }
    if let Ok(e) = open(format!("i{id}:{PLACE}"))
        && e.get_password().ok().filter(|p| !p.is_empty()).is_none()
    {
        let _ = e.set_password(&canonical(project_root).to_string_lossy());
    }
}

/// Where earlier versions kept it.
fn legacy_entry(project_root: &Path, name: &str) -> Result<Entry> {
    let mut h = DefaultHasher::new();
    canonical(project_root).hash(&mut h);
    open(format!("{:016x}:{name}", h.finish()))
}

/// Secrets read or saved so far, per project folder and name; `None` when
/// none is saved.
type Kept = HashMap<(PathBuf, String), Option<String>>;
static CACHE: Mutex<Option<Kept>> = Mutex::new(None);

fn cache() -> MutexGuard<'static, Option<Kept>> {
    CACHE.lock().unwrap_or_else(|e| e.into_inner())
}

fn cached(project_root: &Path, name: &str) -> Option<Option<String>> {
    cache().as_ref()?.get(&(project_root.to_path_buf(), name.to_string())).cloned()
}

/// Keeps what was read, unless something newer is kept already (saved meanwhile).
fn keep_read(project_root: &Path, name: &str, value: Option<String>) {
    cache().get_or_insert_default().entry((project_root.to_path_buf(), name.to_string())).or_insert(value);
}

fn keep_saved(project_root: &Path, name: &str, value: Option<String>) {
    cache().get_or_insert_default().insert((project_root.to_path_buf(), name.to_string()), value);
}

/// Reads a project's secrets in the background, so [`get`] has them at once.
/// What was kept for the project before is read again (it may have been
/// changed elsewhere).
pub fn prefetch(project_root: &Path, names: Vec<String>) {
    if let Some(c) = cache().as_mut() {
        c.retain(|(root, _), _| root != project_root);
    }
    // Its id may be new (a project just brought to the new layout).
    if let Some(p) = PREFIXES.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        p.remove(project_root);
    }
    let root = project_root.to_path_buf();
    let _ = std::thread::Builder::new().name("reading secrets".into()).spawn(move || {
        for name in names {
            if cached(&root, &name).is_none() {
                keep_read(&root, &name, read(&root, &name));
            }
        }
    });
}

/// The secret, if one is saved: kept in memory once read.
pub fn get(project_root: &Path, name: &str) -> Option<String> {
    if let Some(v) = cached(project_root, name) {
        return v;
    }
    let v = read(project_root, name);
    keep_read(project_root, name, v.clone());
    v
}

/// Whether a secret is kept in memory already, so [`get`] answers at once.
pub fn is_known(project_root: &Path, name: &str) -> bool {
    cached(project_root, name).is_some()
}

fn read(project_root: &Path, name: &str) -> Option<String> {
    let current = entry(project_root, name).ok()?;
    if let Some(v) = current.get_password().ok().filter(|s| !s.is_empty()) {
        return Some(v);
    }
    // Moved over from where an earlier version kept it: by the project's
    // folder, or before that under another name for the folder.
    for old in [path_entry(project_root, name), legacy_entry(project_root, name)].into_iter().flatten() {
        let Some(v) = old.get_password().ok().filter(|s| !s.is_empty()) else { continue };
        if current.set_password(&v).is_ok() {
            let _ = old.delete_credential();
            remember_place(project_root);
        }
        return Some(v);
    }
    None
}

pub fn set(project_root: &Path, name: &str, value: &str) -> Result<()> {
    let result = store(project_root, name, value);
    if result.is_ok() {
        keep_saved(project_root, name, (!value.is_empty()).then(|| value.to_string()));
    } else if let Some(c) = cache().as_mut() {
        // Not known any more: read again next time.
        c.remove(&(project_root.to_path_buf(), name.to_string()));
    }
    result
}

fn store(project_root: &Path, name: &str, value: &str) -> Result<()> {
    let e = entry(project_root, name)?;
    // A stale copy at an old place must not come back later.
    let by_path = prefix(project_root) == path_prefix(project_root);
    for old in [(!by_path).then(|| path_entry(project_root, name)), Some(legacy_entry(project_root, name))].into_iter().flatten().flatten() {
        let _ = old.delete_credential();
    }
    if !value.is_empty() {
        remember_place(project_root);
    }
    if value.is_empty() {
        let _ = e.delete_credential();
        return Ok(());
    }
    e.set_password(value).map_err(|e| anyhow!("could not save the secret: {e}"))
}

/// The sign-in for a place projects are stored at (github.com, a GitLab or
/// Gitea of one's own), by its host name: the account's name and its access
/// token. One for all the projects stored there, on this computer only.
pub fn sync_login(host: &str) -> Option<(String, String)> {
    let text = open(sync_account(host)).ok()?.get_password().ok().filter(|p| !p.is_empty())?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    Some((v["user"].as_str().unwrap_or_default().to_string(), v["token"].as_str().filter(|t| !t.is_empty())?.to_string()))
}

/// Keeps the sign-in for `host`; an empty token forgets it.
pub fn set_sync_login(host: &str, user: &str, token: &str) -> Result<()> {
    let e = open(sync_account(host))?;
    if token.is_empty() {
        let _ = e.delete_credential();
        return Ok(());
    }
    e.set_password(&serde_json::json!({ "user": user, "token": token }).to_string()).map_err(|e| anyhow!("couldn't save the sign-in: {e}"))
}

/// What is kept of this computer's pairing with an XC Circuit Host, by the
/// host's name: its token and its key for the secrets, as the app wrote it.
pub fn host_login(host: &str) -> Option<String> {
    open(format!("host:{}", host.trim().to_ascii_lowercase())).ok()?.get_password().ok().filter(|p| !p.is_empty())
}

/// Keeps the pairing with `host`; an empty text forgets it.
pub fn set_host_login(host: &str, entry: &str) -> Result<()> {
    let e = open(format!("host:{}", host.trim().to_ascii_lowercase()))?;
    if entry.is_empty() {
        let _ = e.delete_credential();
        return Ok(());
    }
    e.set_password(entry).map_err(|e| anyhow!("couldn't save the pairing: {e}"))
}

fn sync_account(host: &str) -> String {
    format!("sync:{}", host.trim().to_ascii_lowercase())
}

// ─── Project `.env` secrets (Layout 3) ──────────────────────────────────────

/// Whether `key` is a remote-hosting credential (kept in the OS keyring, never in `.env`).
pub fn is_hosting_secret(key: &str) -> bool {
    key.starts_with("hosting.")
}

/// The environment variable name in `.env` for bot secret `key`.
/// `"token"` maps to the build mode's `token_env` (e.g. `DISCORD_TOKEN`);
/// all other bot secrets map to `XC_SECRET_<KEY>`.
pub fn env_key(key: &str, token_env: &str) -> String {
    if key == "token" {
        if token_env.trim().is_empty() { "DISCORD_TOKEN".to_string() } else { token_env.trim().to_string() }
    } else {
        format!("XC_SECRET_{}", key.to_uppercase())
    }
}

/// Parses the key name from a `.env` line (`KEY=VALUE` or `export KEY=VALUE`).
fn parse_env_line(line: &str) -> Option<(&str, String)> {
    let trimmed = line.trim_start();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let rest = match trimmed.strip_prefix("export") {
        Some(after) if after.starts_with([' ', '\t']) => after.trim_start(),
        _ => trimmed,
    };
    let (key_part, raw_val) = rest.split_once('=')?;
    let key = key_part.trim();
    let mut bytes = key.bytes();
    let first = bytes.next()?;
    if !(first.is_ascii_alphabetic() || first == b'_') || !bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        return None;
    }
    Some((key, parse_env_value(raw_val)))
}

fn line_env_key(line: &str) -> Option<&str> {
    parse_env_line(line).map(|(k, _)| k)
}

/// Parses a `.env` value matching the runtime's `dotEnvValue` semantics:
/// double-quoted strings unescape `\"` and `\\`, single-quoted strings return
/// their literal contents, and unquoted strings strip comments after ` #`.
fn parse_env_value(raw: &str) -> String {
    let text = raw.trim_start();
    if let Some(after) = text.strip_prefix('"') {
        let mut out = String::new();
        let mut chars = after.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\\' && matches!(chars.peek(), Some('"' | '\\')) {
                if let Some(escaped) = chars.next() {
                    out.push(escaped);
                }
            } else if c == '"' {
                return out;
            } else {
                out.push(c);
            }
        }
    }
    if let Some(after) = text.strip_prefix('\'')
        && let Some(end) = after.find('\'')
    {
        return after[..end].to_string();
    }
    let mut cut = raw.len();
    let mut prev_ws = true;
    for (i, c) in raw.char_indices() {
        if c == '#' && prev_ws {
            cut = i;
            break;
        }
        prev_ws = c.is_whitespace();
    }
    raw[..cut].trim().to_string()
}

/// Reads a single variable from `<project_root>/.env` (returns `None` if absent or empty).
pub fn get_env(project_root: &Path, env_name: &str) -> Option<String> {
    let text = fs::read_to_string(project_root.join(".env")).ok()?;
    for line in text.lines() {
        if let Some((key, val)) = parse_env_line(line)
            && key == env_name
        {
            return (!val.is_empty()).then_some(val);
        }
    }
    None
}

/// Updates or inserts `env_name` in `<project_root>/.env`, preserving comments
/// and unrelated keys. Empty values remove the variable.
pub fn set_env(project_root: &Path, env_name: &str, value: &str) -> Result<()> {
    set_env_with_comment(project_root, env_name, value, None)
}

fn set_env_with_comment(project_root: &Path, env_name: &str, value: &str, comment: Option<&str>) -> Result<()> {
    let clean = value.trim().replace(['\r', '\n'], "");
    if clean.is_empty() {
        return delete_env(project_root, env_name);
    }
    let env_path = project_root.join(".env");
    let existing = fs::read_to_string(&env_path).ok();
    let formatted = format!("{env_name}={}", env_value(&clean));
    let mut out_lines: Vec<String> = Vec::new();
    let mut replaced = false;

    if let Some(text) = &existing {
        for line in text.lines() {
            if line_env_key(line) == Some(env_name) {
                if !replaced {
                    out_lines.push(formatted.clone());
                    replaced = true;
                }
            } else {
                out_lines.push(line.to_string());
            }
        }
    } else {
        out_lines.push("# Keep this file private: it holds your bot's secrets.".to_string());
    }

    if !replaced {
        if let Some(label) = comment
            && !label.trim().is_empty()
        {
            out_lines.push(format!("# {}", sanitize_one_line(label.trim())));
        }
        out_lines.push(formatted);
    }

    let mut content = out_lines.join("\n");
    content.push('\n');
    write_private_file(&env_path, &content)
}

/// Removes `env_name` from `<project_root>/.env` if present, preserving all
/// other keys and comments.
pub fn delete_env(project_root: &Path, env_name: &str) -> Result<()> {
    let env_path = project_root.join(".env");
    let Ok(text) = fs::read_to_string(&env_path) else { return Ok(()) };
    let mut removed = false;
    let mut out_lines: Vec<String> = Vec::new();
    for line in text.lines() {
        if line_env_key(line) == Some(env_name) {
            removed = true;
        } else {
            out_lines.push(line.to_string());
        }
    }
    if !removed {
        return Ok(());
    }
    let mut content = out_lines.join("\n");
    if !content.is_empty() {
        content.push('\n');
    }
    write_private_file(&env_path, &content)
}

/// Returns every value of length >= [`crate::protocol::SECRET_MIN`] in
/// `<project_root>/.env`, longest first, for console/log redaction.
pub fn all_env_values(project_root: &Path) -> Vec<String> {
    let Ok(text) = fs::read_to_string(project_root.join(".env")) else { return Vec::new() };
    let mut values: Vec<String> = text
        .lines()
        .filter_map(parse_env_line)
        .map(|(_, v)| v.trim().to_string())
        .filter(|v| v.len() >= crate::protocol::SECRET_MIN)
        .collect();
    values.sort_by_key(|v| std::cmp::Reverse(v.len()));
    values.dedup();
    values
}

/// Reads a bot secret, preferring `<project>/.env` on layout 3 projects (with
/// OS keyring fallback) and the OS keyring on legacy layouts (with `.env`
/// fallback). Hosting secrets always use the OS keyring.
pub fn get_bot(project_root: &Path, token_env: &str, key: &str) -> Option<String> {
    if is_hosting_secret(key) {
        return get(project_root, key);
    }
    let env_name = env_key(key, token_env);
    if circuit_core::project::is_layout_3(project_root) {
        get_env(project_root, &env_name).or_else(|| get(project_root, key))
    } else {
        get(project_root, key).or_else(|| get_env(project_root, &env_name))
    }
}

/// Saves a bot secret to `<project>/.env` on layout 3 projects (updating the
/// in-memory cache too), or to the OS keyring on legacy layouts.
pub fn set_bot(project_root: &Path, token_env: &str, key: &str, value: &str) -> Result<()> {
    if is_hosting_secret(key) {
        return set(project_root, key, value);
    }
    if circuit_core::project::is_layout_3(project_root) {
        let env_name = env_key(key, token_env);
        let clean = value.trim().replace(['\r', '\n'], "");
        if clean.is_empty() {
            delete_env(project_root, &env_name)?;
            // Also clear any keyring copy so fallback in `get_bot` doesn't resurrect it.
            let _ = set(project_root, key, "");
            keep_saved(project_root, key, None);
        } else {
            set_env(project_root, &env_name, &clean)?;
            keep_saved(project_root, key, Some(clean));
        }
        Ok(())
    } else {
        set(project_root, key, value)
    }
}

/// Removes a bot secret from `<project>/.env` (and any keyring copy) on layout 3,
/// or from the OS keyring on legacy layouts.
pub fn delete_bot(project_root: &Path, token_env: &str, key: &str) -> Result<()> {
    if is_hosting_secret(key) {
        return set(project_root, key, "");
    }
    if circuit_core::project::is_layout_3(project_root) {
        delete_env(project_root, &env_key(key, token_env))?;
        let _ = set(project_root, key, "");
        keep_saved(project_root, key, None);
        Ok(())
    } else {
        set(project_root, key, "")
    }
}

/// Migrates existing bot secrets from the OS credential store into `<project>/.env`
/// without overwriting keys already present in `.env`. Always ensures `.env` exists
/// (with a placeholder for `token_env` if none is saved yet) and `.gitignore` ignores `.env`.
pub fn migrate_bot_secrets_to_env(project_root: &Path, token_env: &str, keys: &[(String, String)]) -> Result<usize> {
    if circuit_core::project::is_layout_3(project_root) {
        circuit_core::project::ensure_layout3_gitignore(project_root)?;
    } else {
        keep_ignored(&project_root.join(".gitignore"), &[".env"])?;
    }
    let token_env = if token_env.trim().is_empty() { "DISCORD_TOKEN" } else { token_env.trim() };
    let mut migrated = 0usize;
    for (key, label) in keys {
        if is_hosting_secret(key) {
            continue;
        }
        let env_name = env_key(key, token_env);
        if get_env(project_root, &env_name).is_some() {
            continue;
        }
        if let Some(val) = get(project_root, key) {
            let comment = (key != "token" && !label.trim().is_empty()).then_some(label.as_str());
            set_env_with_comment(project_root, &env_name, &val, comment)?;
            keep_saved(project_root, key, Some(val));
            migrated += 1;
        }
    }
    let env_path = project_root.join(".env");
    if !env_path.is_file() {
        write_private_file(&env_path, &format!("# Keep this file private: it holds your bot token.\n{token_env}=\n"))?;
    } else {
        let text = fs::read_to_string(&env_path).unwrap_or_default();
        if !text.lines().any(|l| line_env_key(l) == Some(token_env)) {
            let mut next = text;
            if !next.is_empty() && !next.ends_with('\n') {
                next.push('\n');
            }
            next.push_str(&format!("{token_env}=\n"));
            write_private_file(&env_path, &next)?;
        }
    }
    Ok(migrated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entry_names_are_stable() {
        // Published FNV-1a 64-bit test vectors.
        assert_eq!(stable_hash(""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(stable_hash("a"), 0xaf63_dc4c_8601_ec8c);
        assert_eq!(stable_hash("foobar"), 0x8594_4171_f739_67e8);
    }

    /// Secrets go by the project's id: they stay with a project that was
    /// moved, and a copy of it doesn't get them.
    #[test]
    fn secrets_follow_the_project_not_a_copy() {
        let id = "8cd7c5b5ae95edcb6b839ba00c48b6ae";
        let own = format!("i{id}");
        // Nothing saved yet, and at its own place: the project's entries.
        assert_eq!(prefix_for(id, "C:/bots/a", None, |_| unreachable!()), (own.clone(), false));
        assert_eq!(prefix_for(id, "C:/bots/a", Some("C:/bots/a"), |_| unreachable!()), (own.clone(), false));
        // Moved or renamed (nothing at the old place any more): they come along, and the new place is remembered.
        assert_eq!(prefix_for(id, "D:/moved/a", Some("C:/bots/a"), |_| false), (own.clone(), true));
        // The original is still there: a copy, with entries of its own, the same each time.
        let (copy, remember) = prefix_for(id, "C:/bots/copy", Some("C:/bots/a"), |place| place == "C:/bots/a");
        assert!(copy.starts_with(&format!("{own}@")) && copy != own && !remember, "{copy}");
        assert_eq!(prefix_for(id, "C:/bots/copy", Some("C:/bots/a"), |_| true).0, copy);
        assert_ne!(prefix_for(id, "C:/bots/other", Some("C:/bots/a"), |_| true).0, copy);
    }

    #[test]
    fn what_is_read_is_kept_but_never_over_what_was_saved_meanwhile() {
        let root = Path::new("/xc-test/secrets-cache");
        assert!(!is_known(root, "token"));
        keep_read(root, "token", None);
        assert!(is_known(root, "token"), "that none is saved is known too");
        keep_saved(root, "token", Some("new".into()));
        // A read started before the save finishes after it.
        keep_read(root, "token", None);
        assert_eq!(cached(root, "token"), Some(Some("new".into())));
        // Opening the project again reads it again.
        prefetch(root, Vec::new());
        assert!(!is_known(root, "token"));
    }

    #[test]
    fn env_key_and_hosting_distinction() {
        assert!(is_hosting_secret("hosting.password"));
        assert!(is_hosting_secret("hosting.apiKey"));
        assert!(!is_hosting_secret("token"));
        assert!(!is_hosting_secret("db_main_password"));

        assert_eq!(env_key("token", "DISCORD_TOKEN"), "DISCORD_TOKEN");
        assert_eq!(env_key("token", "FLUXER_BOT_TOKEN"), "FLUXER_BOT_TOKEN");
        assert_eq!(env_key("youtubeCookie", "DISCORD_TOKEN"), "XC_SECRET_YOUTUBECOOKIE");
        assert_eq!(env_key("db_main_password", "DISCORD_TOKEN"), "XC_SECRET_DB_MAIN_PASSWORD");
    }

    #[test]
    fn env_file_roundtrip_preserves_comments_custom_keys_and_special_chars() {
        let dir = std::env::temp_dir().join(format!("xc-secrets-env-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        fs::write(
            dir.join(".env"),
            "# User header\nCUSTOM_FLAG=hello # inline comment\nSINGLE='keep # literal'\n\nexport DISCORD_TOKEN=oldtoken123\n",
        )
        .unwrap();

        assert_eq!(get_env(&dir, "CUSTOM_FLAG").as_deref(), Some("hello"));
        assert_eq!(get_env(&dir, "SINGLE").as_deref(), Some("keep # literal"));
        assert_eq!(get_env(&dir, "DISCORD_TOKEN").as_deref(), Some("oldtoken123"));

        // Special characters (#, ", ', \) roundtrip identically.
        let special = [
            ("K_HASH", "#secret1"),
            ("K_SPACE_HASH", "pa ss #1"),
            ("K_QUOTES", "\"quoted\"\\slash"),
            ("K_SINGLE", "'single' value"),
            ("K_BACKSLASH", r"C:\path\file"),
            ("K_MIXED", "a\"b#c\\d"),
        ];
        for (k, v) in special {
            set_env(&dir, k, v).unwrap();
            assert_eq!(get_env(&dir, k).as_deref(), Some(v), "roundtrip failed for {k}");
        }

        // Updating DISCORD_TOKEN preserves all user comments, blank lines, and custom keys.
        set_env(&dir, "DISCORD_TOKEN", "new-secret-token-999").unwrap();
        let text = fs::read_to_string(dir.join(".env")).unwrap();
        assert!(text.contains("# User header"));
        assert!(text.contains("CUSTOM_FLAG=hello # inline comment"));
        assert!(text.contains("SINGLE='keep # literal'"));
        assert_eq!(get_env(&dir, "DISCORD_TOKEN").as_deref(), Some("new-secret-token-999"));

        // all_env_values collects values >= 6 chars, sorted longest-first, skipping short ones.
        set_env(&dir, "SHORT", "12345").unwrap();
        let all = all_env_values(&dir);
        assert!(all.contains(&"new-secret-token-999".to_string()));
        assert!(all.contains(&"keep # literal".to_string()));
        assert!(!all.contains(&"12345".to_string()));
        assert!(!all.contains(&"hello".to_string()));
        assert!(all.windows(2).all(|w| w[0].len() >= w[1].len()), "sorted longest-first: {all:?}");

        // delete_env removes only the target key.
        delete_env(&dir, "K_HASH").unwrap();
        assert_eq!(get_env(&dir, "K_HASH"), None);
        assert_eq!(get_env(&dir, "DISCORD_TOKEN").as_deref(), Some("new-secret-token-999"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn layout3_bot_secrets_and_migration_use_project_env() {
        let dir = std::env::temp_dir().join(format!("xc-secrets-l3-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let _project = circuit_core::Project::create(&dir, "Env Bot", "discord-bot").unwrap();

        // Pre-seed in-memory keyring cache to simulate legacy keyring secrets without touching OS keyring.
        keep_saved(&dir, "token", Some("migrated-token-12345".into()));
        keep_saved(&dir, "youtubeCookie", Some("cookie#value\"1".into()));

        let keys = vec![
            ("token".to_string(), "Bot token".to_string()),
            ("youtubeCookie".to_string(), "YouTube cookie".to_string()),
            ("hosting.password".to_string(), "Remote password".to_string()),
        ];
        let count = migrate_bot_secrets_to_env(&dir, "DISCORD_TOKEN", &keys).unwrap();
        assert_eq!(count, 2);
        assert_eq!(get_env(&dir, "DISCORD_TOKEN").as_deref(), Some("migrated-token-12345"));
        assert_eq!(get_env(&dir, "XC_SECRET_YOUTUBECOOKIE").as_deref(), Some("cookie#value\"1"));
        assert!(fs::read_to_string(dir.join(".gitignore")).unwrap().contains(".env"));

        // Running migration again does not overwrite existing .env values.
        set_bot(&dir, "DISCORD_TOKEN", "token", "updated-token-67890").unwrap();
        assert_eq!(get_bot(&dir, "DISCORD_TOKEN", "token").as_deref(), Some("updated-token-67890"));
        let again = migrate_bot_secrets_to_env(&dir, "DISCORD_TOKEN", &keys).unwrap();
        assert_eq!(again, 0);
        assert_eq!(get_env(&dir, "DISCORD_TOKEN").as_deref(), Some("updated-token-67890"));

        // Clean up in-memory cache for this test path.
        if let Some(c) = cache().as_mut() {
            c.retain(|(r, _), _| r != &dir);
        }
        let _ = fs::remove_dir_all(&dir);
    }
}
