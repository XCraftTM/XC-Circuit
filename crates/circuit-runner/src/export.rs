//! Exports a project as a folder that runs with `node index.js`.

use std::fs;
use std::path::Path;

use anyhow::{Context, Result, bail};
use serde_json::json;

use crate::RUNTIME_SOURCE;
use crate::bundle::Bundle;
use crate::node::ensure_packages;

pub struct ExportOptions {
    pub name: String,
    /// Written to `.env` (as `token_env`) when given.
    pub token: Option<String>,
    /// The variable the bot reads its token from: the mode's, such as `DISCORD_TOKEN`.
    pub token_env: String,
    /// The build mode's other secrets (music logins …), each a line in `.env`.
    pub secrets: Vec<ExportSecret>,
    /// Run `npm install` in the export folder.
    pub install: bool,
}

/// A secret setting in the exported `.env`.
pub struct ExportSecret {
    /// The variable the bot reads it from, such as `XC_SECRET_YOUTUBECOOKIE`.
    pub env: String,
    /// What it is, as a comment above it.
    pub label: String,
    /// Its value, when it is exported.
    pub value: Option<String>,
}

/// In the first lines of an exported `index.js`, so an earlier export is
/// recognised and may be replaced.
const MARKER: &str = "exported from XC Circuit";

/// A folder name made from a bot's name: letters, digits, `-` and `_` only, so
/// a name can't point the export somewhere else (`..`, `/`, `C:`).
pub fn folder_name(name: &str) -> String {
    let s: String = name.chars().map(|c| if c.is_alphanumeric() || c == '_' || c == '-' { c } else { '-' }).collect();
    let s = s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    format!("{}-bot", if s.is_empty() { "my" } else { s.as_str() })
}

/// Refuses folders holding other things: only an empty folder, or an earlier
/// export of a bot, is written into.
fn check_target(dir: &Path) -> Result<()> {
    let Ok(mut entries) = fs::read_dir(dir) else { return Ok(()) };
    if entries.next().is_none() {
        return Ok(());
    }
    let earlier = fs::read_to_string(dir.join("index.js")).is_ok_and(|t| t.lines().take(3).any(|l| l.contains(MARKER)));
    if earlier {
        return Ok(());
    }
    bail!("{} already has other files in it. Choose an empty folder, or one you exported a bot to before.", dir.display())
}

/// Writes `index.js` and `package.json` directly into a project root (layout 3),
/// ensures `.gitignore` has the layout 3 protection rules, and creates a
/// placeholder `.env` only when none exists yet. Never overwrites `.env`,
/// `store.json`, or any user files.
pub fn write_runnable_project(dir: &Path, bundle: &Bundle, name: &str, token_env: &str) -> Result<()> {
    fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    let index = build_index_js(bundle, name)?;
    write_if_changed(&dir.join("index.js"), &index)?;

    let package = build_package_json(bundle, name);
    let package_text = serde_json::to_string_pretty(&package)? + "\n";
    write_if_changed(&dir.join("package.json"), &package_text)?;

    circuit_core::project::ensure_layout3_gitignore(dir)?;

    let env_path = dir.join(".env");
    if !env_path.exists() {
        let token_env = if token_env.trim().is_empty() { "DISCORD_TOKEN" } else { token_env.trim() };
        write_private_file(&env_path, &format!("# Put your bot token here.\n{token_env}=\n"))?;
    }
    Ok(())
}

/// Copies optional user files and/or saved data (`store.json` and SQLite
/// databases) from `from_root` into an export folder `to_dir`. Never copies
/// `.env`, `.circuit/`, `.git/`, `node_modules/`, `index.js`, `package.json`,
/// or symlinks. Returns the number of files copied.
pub fn copy_project_extras(from_root: &Path, to_dir: &Path, include_files: bool, include_data: bool) -> Result<usize> {
    let mut copied = 0usize;
    let is_v3 = circuit_core::project::is_layout_3(from_root);

    if include_data {
        let data_src = if is_v3 { from_root.to_path_buf() } else { from_root.join(circuit_core::project::LOCAL_DIR).join("data") };
        if data_src.is_dir() {
            let store = data_src.join("store.json");
            if store.is_file() && !fs::symlink_metadata(&store).is_ok_and(|m| m.file_type().is_symlink()) {
                fs::create_dir_all(to_dir)?;
                fs::copy(&store, to_dir.join("store.json")).with_context(|| format!("copying {}", store.display()))?;
                copied += 1;
            }
            let mut entries: Vec<_> = fs::read_dir(&data_src)?.filter_map(|e| e.ok()).collect();
            entries.sort_by_key(|e| e.file_name());
            for entry in entries {
                let Ok(ft) = entry.file_type() else { continue };
                if !ft.is_file() || ft.is_symlink() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                let lower = name.to_ascii_lowercase();
                if lower.ends_with(".db") || lower.ends_with(".sqlite") || lower.ends_with(".sqlite3") {
                    fs::create_dir_all(to_dir)?;
                    fs::copy(entry.path(), to_dir.join(&name)).with_context(|| format!("copying {}", entry.path().display()))?;
                    copied += 1;
                    for suffix in ["-wal", "-shm"] {
                        let side_name = format!("{name}{suffix}");
                        let side = data_src.join(&side_name);
                        if side.is_file() && !fs::symlink_metadata(&side).is_ok_and(|m| m.file_type().is_symlink()) {
                            fs::copy(&side, to_dir.join(&side_name)).with_context(|| format!("copying {}", side.display()))?;
                            copied += 1;
                        }
                    }
                }
            }
        }
    }

    if include_files {
        if is_v3 {
            for rel in crate::hosting::collect_user_files(from_root)? {
                let src = from_root.join(&rel);
                let dst = to_dir.join(&rel);
                if let Some(parent) = dst.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::copy(&src, &dst).with_context(|| format!("copying {rel}"))?;
                copied += 1;
            }
        } else {
            let files_src = from_root.join(circuit_core::project::LOCAL_DIR).join("data").join("files");
            if files_src.is_dir() {
                copy_legacy_user_files(&files_src, &files_src, to_dir, 0, &mut copied)?;
            }
        }
    }

    Ok(copied)
}

fn copy_legacy_user_files(base: &Path, dir: &Path, to_dir: &Path, depth: usize, copied: &mut usize) -> Result<()> {
    if depth > 16 || *copied >= 2000 {
        return Ok(());
    }
    let mut entries: Vec<_> = fs::read_dir(dir)?.filter_map(|e| e.ok()).collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        if *copied >= 2000 {
            break;
        }
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        let rel = path.strip_prefix(base).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        if circuit_core::Project::is_protected_file(&rel, true) {
            continue;
        }
        if ft.is_dir() {
            copy_legacy_user_files(base, &path, to_dir, depth + 1, copied)?;
        } else if ft.is_file() {
            let dst = to_dir.join(&rel);
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::copy(&path, &dst).with_context(|| format!("copying {rel}"))?;
            *copied += 1;
        }
    }
    Ok(())
}

fn build_index_js(bundle: &Bundle, name: &str) -> Result<String> {
    // The name goes into a comment and a text file: one line, no control
    // characters or Unicode line terminators (\u{2028}/\u{2029} end JS `//` comments).
    let one_line = sanitize_one_line(name);
    Ok(format!(
        "#!/usr/bin/env node\n// {name}: {MARKER}. Start it with: node index.js\n// The XC Circuit runtime in this file: Copyright (c) 2026 XCraftTM, all rights reserved.\n// You may run and share this bot as exported (XC Circuit licence, section 2).\n\nconst __XC_BUNDLE__ = {bundle};\n\n{runtime}",
        name = one_line,
        bundle = serde_json::to_string(&bundle.value)?,
        runtime = RUNTIME_SOURCE
    ))
}

fn build_package_json(bundle: &Bundle, name: &str) -> serde_json::Value {
    let package_name: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_string();
    json!({
        "name": if package_name.is_empty() { "bot".to_string() } else { package_name },
        "private": true,
        "main": "index.js",
        "scripts": { "start": "node index.js" },
        "engines": { "node": ">=22" },
        "dependencies": bundle.dependencies,
        "overrides": crate::node::npm_overrides(),
    })
}

fn write_if_changed(path: &Path, content: &str) -> Result<()> {
    if fs::read_to_string(path).is_ok_and(|old| old == content) {
        return Ok(());
    }
    fs::write(path, content).with_context(|| format!("writing {}", path.display()))
}

/// Writes `index.js` (runtime + project + blocks), `package.json`, `.env`,
/// `.gitignore` and `README.txt`.
pub fn export(dir: &Path, bundle: &Bundle, opts: &ExportOptions, log: &mut dyn FnMut(String)) -> Result<()> {
    check_target(dir)?;
    fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    let one_line = sanitize_one_line(&opts.name);

    let index = build_index_js(bundle, &opts.name)?;
    fs::write(dir.join("index.js"), index)?;

    let package = build_package_json(bundle, &opts.name);
    fs::write(dir.join("package.json"), serde_json::to_string_pretty(&package)? + "\n")?;

    let env = dir.join(".env");
    let existing = fs::read_to_string(&env).ok();
    write_private_file(&env, &env_file(existing.as_deref(), &opts.token_env, opts.token.as_deref(), &opts.secrets))?;
    keep_ignored(&dir.join(".gitignore"), &[".env", "node_modules/", "data/"])?;
    fs::write(
        dir.join("README.txt"),
        format!(
            "{name}\n\nMade with XC Circuit.\n\n1. Install Node.js 22 or newer: https://nodejs.org\n2. In this folder, run: npm install   (once)\n3. Start the bot:      node index.js\n\nThe bot token is read from .env ({env}=...). Never share that file.\nSaved data is kept in the data/ folder.\n\nIf the bot crashes, it starts again by itself after a few seconds.\nTo run it without that (under pm2, systemd, Docker or a panel that restarts it): node index.js --no-restart\n",
            name = one_line,
            env = opts.token_env
        ),
    )?;

    if opts.install {
        let name = package["name"].as_str().unwrap_or("bot");
        ensure_packages(dir, name, &bundle.dependencies, log, &|| false)?;
        // ensure_packages wrote a minimal package.json; put the full one back.
        fs::write(dir.join("package.json"), serde_json::to_string_pretty(&package)? + "\n")?;
    }
    Ok(())
}

/// The `.env` file: the token and every secret. A file from an earlier export
/// is kept as it is (with what the user filled in) when no token is written,
/// and only gets the secrets it doesn't list yet.
fn env_file(existing: Option<&str>, token_env: &str, token: Option<&str>, secrets: &[ExportSecret]) -> String {
    let clean = |v: &str| v.trim().replace(['\r', '\n'], "");
    let mut text = match (token, existing) {
        (Some(token), _) => format!("# Keep this file private: it holds your bot token.\n{token_env}={}\n", env_value(&clean(token))),
        (None, Some(old)) => old.to_string(),
        (None, None) => format!("# Put your bot token here.\n{token_env}=\n"),
    };
    let keep_values = token.is_none() && existing.is_some();
    for s in secrets {
        let listed = text.lines().any(|l| l.trim_start().strip_prefix(&s.env).is_some_and(|rest| rest.trim_start().starts_with('=')));
        if keep_values && listed {
            continue;
        }
        if !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&format!("# {}\n{}={}\n", sanitize_one_line(&s.label), s.env, s.value.as_deref().map(|v| env_value(&clean(v))).unwrap_or_default()));
    }
    text
}

/// A value as `.env` holds it, so the bot reads back exactly `value`. The
/// bot takes ` #…` (and a `#` at the start) for a comment and reads a value
/// in quotes without them: a password such as `#secret` or `"a"b` came back
/// empty or cut short. Those are written in double quotes, with `\"` and
/// `\\` for a quote and a backslash; every other value as it is.
pub(crate) fn env_value(value: &str) -> String {
    if !(value.contains('#') || value.starts_with(['"', '\''])) {
        return value.to_string();
    }
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Makes sure `.gitignore` lists `lines`, keeping what the user added to it.
pub(crate) fn keep_ignored(path: &Path, lines: &[&str]) -> Result<()> {
    let mut text = fs::read_to_string(path).unwrap_or_default();
    let missing: Vec<&str> = lines.iter().copied().filter(|l| !text.lines().any(|t| t.trim() == *l)).collect();
    if missing.is_empty() {
        return Ok(());
    }
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    for l in missing {
        text.push_str(l);
        text.push('\n');
    }
    fs::write(path, text)?;
    Ok(())
}

/// Strips control characters and Unicode line terminators (`\u{0085}`,
/// `\u{2028}`, `\u{2029}`) so untrusted names/labels can never break out of
/// single-line comments in `index.js` or `.env`.
pub(crate) fn sanitize_one_line(text: &str) -> String {
    text.chars().map(|c| if c.is_control() || matches!(c, '\u{0085}' | '\u{2028}' | '\u{2029}') { ' ' } else { c }).collect()
}

/// Writes a file holding secrets so only the owner may read it from the very
/// first byte (Linux/Unix; on Windows files in user folders are already private).
pub(crate) fn write_private_file(path: &Path, content: &str) -> Result<()> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut f = fs::OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .mode(0o600)
            .open(path)
            .with_context(|| format!("writing {}", path.display()))?;
        f.write_all(content.as_bytes()).with_context(|| format!("writing {}", path.display()))?;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).with_context(|| format!("protecting {}", path.display()))?;
    }
    #[cfg(not(unix))]
    {
        fs::write(path, content).with_context(|| format!("writing {}", path.display()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use indexmap::IndexMap;

    use super::*;

    #[test]
    fn env_lists_every_secret() {
        let secrets = |v: Option<&str>| vec![ExportSecret { env: "XC_SECRET_YOUTUBECOOKIE".into(), label: "YouTube cookie".into(), value: v.map(String::from) }];
        assert_eq!(env_file(None, "DISCORD_TOKEN", None, &secrets(None)), "# Put your bot token here.\nDISCORD_TOKEN=\n# YouTube cookie\nXC_SECRET_YOUTUBECOOKIE=\n");
        assert_eq!(
            env_file(None, "DISCORD_TOKEN", Some("t"), &secrets(Some("c\n"))),
            "# Keep this file private: it holds your bot token.\nDISCORD_TOKEN=t\n# YouTube cookie\nXC_SECRET_YOUTUBECOOKIE=c\n"
        );
        // An earlier .env keeps what was filled in, and gets the missing lines.
        assert_eq!(env_file(Some("DISCORD_TOKEN=x\nXC_SECRET_YOUTUBECOOKIE = mine\n"), "DISCORD_TOKEN", None, &secrets(None)), "DISCORD_TOKEN=x\nXC_SECRET_YOUTUBECOOKIE = mine\n");
        assert_eq!(env_file(Some("DISCORD_TOKEN=x"), "DISCORD_TOKEN", None, &secrets(None)), "DISCORD_TOKEN=x\n# YouTube cookie\nXC_SECRET_YOUTUBECOOKIE=\n");
    }

    /// Secrets with a # or quotes in them are written so that the bot reads
    /// them back whole (checked against the runtime's own reader).
    #[test]
    fn env_values_come_back_as_they_were() {
        assert_eq!(env_value("abc.DEF-123"), "abc.DEF-123");
        assert_eq!(env_value("a b=c"), "a b=c");
        assert_eq!(env_value("#secret1"), "\"#secret1\"");
        assert_eq!(env_value("pa ss #1"), "\"pa ss #1\"");
        assert_eq!(env_value("\"a\"b\\c"), "\"\\\"a\\\"b\\\\c\"");
        let values = ["abc", "#secret1", "pa ss #1", "\"quoted\"rest", "'single' x", "back\\slash #1", "a\"b#c", "C:\\path\\file"];
        let written: Vec<String> = values.iter().map(|v| env_value(v)).collect();
        let runtime = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../runtime/circuit-runtime.js");
        let script = format!(
            "const {{ dotEnvValue }} = require({}); console.log(JSON.stringify({}.map(dotEnvValue)));",
            serde_json::to_string(&runtime.display().to_string()).unwrap(),
            serde_json::to_string(&written).unwrap()
        );
        let out = Command::new("node").arg("-e").arg(script).output().unwrap();
        let read: Vec<String> = serde_json::from_slice(&out.stdout).unwrap_or_else(|e| panic!("{e}: {}", String::from_utf8_lossy(&out.stderr)));
        assert_eq!(read, values);
    }

    #[test]
    fn gitignore_keeps_added_lines() {
        let dir = std::env::temp_dir().join(format!("xc-ignore-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(".gitignore");
        let _ = fs::remove_file(&file);
        keep_ignored(&file, &[".env", "data/"]).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), ".env\ndata/\n");
        fs::write(&file, "secrets.txt\n.env").unwrap();
        keep_ignored(&file, &[".env", "data/"]).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "secrets.txt\n.env\ndata/\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn export_folders_are_safe() {
        assert_eq!(folder_name("Demo Bot"), "Demo-Bot-bot");
        assert_eq!(folder_name("../../Windows/System32"), "Windows-System32-bot");
        assert_eq!(folder_name(r"C:\evil"), "C-evil-bot");
        assert_eq!(folder_name("..."), "my-bot");

        let dir = std::env::temp_dir().join(format!("xc-export-target-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("package.json"), "{\"name\": \"something-else\"}").unwrap();
        let bundle = Bundle { value: serde_json::json!({}), dependencies: IndexMap::new() };
        let opts = ExportOptions { name: "Name\nrequire('x')".into(), token: None, token_env: "DISCORD_TOKEN".into(), secrets: Vec::new(), install: false };
        assert!(export(&dir, &bundle, &opts, &mut |_| {}).is_err(), "a folder with other files is refused");
        assert_eq!(fs::read_to_string(dir.join("package.json")).unwrap(), "{\"name\": \"something-else\"}");

        fs::remove_dir_all(&dir).unwrap();
        export(&dir, &bundle, &opts, &mut |_| {}).unwrap();
        export(&dir, &bundle, &opts, &mut |_| {}).expect("an earlier export may be replaced");
        let index = fs::read_to_string(dir.join("index.js")).unwrap();
        assert!(index.lines().nth(1).unwrap().starts_with("// Name require('x'): "), "the name stays on its comment line");
        assert!(!index.contains("\nrequire('x')"));
    }

    /// The exported index.js runs on its own and reads its token from .env.
    #[test]
    fn exported_bot_runs_with_node() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/xc.core/blocks");
        let block = |rel: &str| json!({ "source": fs::read_to_string(root.join(rel)).unwrap(), "file": rel });
        let value = json!({
            "project": { "name": "Export Test", "mode": "none", "settings": {} },
            "blocks": { "core.on_start": block("events/on_start.js"), "core.log": block("debug/log.js") },
            "libs": [],
            "workspaces": { "main": {
                "name": "Main",
                "nodes": {
                    "a": { "block": "core.on_start@1", "at": [0, 0] },
                    "l": { "block": "core.log@1", "at": [0, 0], "values": { "message": "exported and running", "level": "success" } }
                },
                "links": ["a.next > l.in"]
            } }
        });
        let bundle = Bundle { value, dependencies: IndexMap::new() };
        let dir = std::env::temp_dir().join(format!("xc-export-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let opts = ExportOptions { name: "Export Test".into(), token: Some("abc".into()), token_env: "DISCORD_TOKEN".into(), secrets: Vec::new(), install: false };
        export(&dir, &bundle, &opts, &mut |_| {}).unwrap();

        assert!(fs::read_to_string(dir.join(".env")).unwrap().contains("DISCORD_TOKEN=abc"));
        let pkg: serde_json::Value = serde_json::from_str(&fs::read_to_string(dir.join("package.json")).unwrap()).unwrap();
        assert_eq!(pkg["name"], "export-test");

        // Start it and wait for the log line (slow machines take a while).
        let mut child = Command::new("node")
            .arg("index.js")
            .current_dir(&dir)
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            use std::io::BufRead;
            for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        let mut text = String::new();
        while !text.contains("exported and running") {
            match rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())) {
                Ok(line) => {
                    text.push_str(&line);
                    text.push('\n');
                }
                Err(_) => break,
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        assert!(text.contains("exported and running"), "output was:\n{text}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_runnable_project_preserves_env_store_and_user_files() {
        let dir = std::env::temp_dir().join(format!("xc-runnable-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let project = circuit_core::Project::create(&dir, "My Bot", "discord-bot").unwrap();
        let _ = project;
        fs::write(dir.join("store.json"), r#"{"global":{"a":1}}"#).unwrap();
        fs::write(dir.join("notes.txt"), "user data").unwrap();

        let bundle = Bundle { value: json!({ "project": { "name": "My Bot" } }), dependencies: IndexMap::new() };
        write_runnable_project(&dir, &bundle, "My Bot", "DISCORD_TOKEN").unwrap();
        assert!(dir.join("index.js").is_file());
        assert!(dir.join("package.json").is_file());
        assert_eq!(fs::read_to_string(dir.join(".env")).unwrap(), "# Put your bot token here.\nDISCORD_TOKEN=\n");
        assert_eq!(fs::read_to_string(dir.join("store.json")).unwrap(), r#"{"global":{"a":1}}"#);
        assert_eq!(fs::read_to_string(dir.join("notes.txt")).unwrap(), "user data");
        assert!(fs::read_to_string(dir.join(".gitignore")).unwrap().contains(".circuit/local.json"));

        // Existing .env must NEVER be overwritten on subsequent updates.
        fs::write(dir.join(".env"), "DISCORD_TOKEN=real-secret\nCUSTOM=1\n").unwrap();
        write_runnable_project(&dir, &bundle, "My Bot", "DISCORD_TOKEN").unwrap();
        assert_eq!(fs::read_to_string(dir.join(".env")).unwrap(), "DISCORD_TOKEN=real-secret\nCUSTOM=1\n");

        // copy_project_extras copies selected files and data while excluding protected files.
        let out = std::env::temp_dir().join(format!("xc-runnable-out-{}", std::process::id()));
        let _ = fs::remove_dir_all(&out);
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::write(dir.join("assets/bg.png"), "png").unwrap();
        fs::write(dir.join("bot.db"), "db-bytes").unwrap();
        let count = copy_project_extras(&dir, &out, true, true).unwrap();
        assert_eq!(count, 4); // store.json, bot.db, assets/bg.png, notes.txt
        assert!(out.join("store.json").is_file());
        assert!(out.join("bot.db").is_file());
        assert!(out.join("notes.txt").is_file());
        assert!(out.join("assets/bg.png").is_file());
        assert!(!out.join(".env").exists());
        assert!(!out.join(".circuit").exists());
        assert!(!out.join("index.js").exists());

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&out);
    }
}
