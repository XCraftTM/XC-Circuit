//! Files on disk: new projects from templates, the bundled plugins and examples, and the guides.

use super::*;

/// A new project at `dir` from a template folder: its workspaces, slash
/// commands and settings, under the folder's name. Always writes layout 3.
pub(super) fn create_from_template(template: &Path, dir: &Path, name: &str) -> anyhow::Result<()> {
    anyhow::ensure!(!circuit_core::project::is_project(dir), "there is already a project in that folder");
    let mut project = Project::load(template)?;
    project.root = dir.to_path_buf();
    project.meta.name = name.to_string();
    project.meta.layout = circuit_core::project::LAYOUT;
    project.converted_from = None;
    // A project of its own, not the template again.
    project.meta.id = circuit_core::project::new_id();
    project.save()?;
    let ignore = dir.join(".gitignore");
    if !ignore.exists() {
        std::fs::write(ignore, circuit_core::project::LAYOUT3_GITIGNORE)?;
    } else {
        circuit_core::project::ensure_layout3_gitignore(dir)?;
    }
    Ok(())
}

/// Plugin folders: `XC_CIRCUIT_PLUGINS`, the bundled `plugins/` next to the program
/// (or in a parent folder while developing), and the user's plugin folder.
/// Also returns the folder that holds the bundled `plugins/`.
pub(super) fn find_plugin_dirs() -> (Vec<PathBuf>, Option<PathBuf>) {
    let mut dirs = Vec::new();
    if let Ok(list) = env::var("XC_CIRCUIT_PLUGINS") {
        dirs.extend(env::split_paths(&list));
    }
    let starts = [env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)), env::current_dir().ok()];
    let bundled_root = starts
        .into_iter()
        .flatten()
        .find_map(|start| start.ancestors().find(|a| a.join("plugins").join("xc.core").join("plugin.toml").is_file()).map(Path::to_path_buf));
    if let Some(root) = &bundled_root {
        dirs.push(root.join("plugins"));
    }
    if let Some(data) = dirs::data_dir() {
        let name = if cfg!(windows) { "XC Circuit" } else { "xc-circuit" };
        // Downloaded block updates; of two copies of a plugin, the higher version loads.
        dirs.push(data.join(name).join("plugin-updates"));
        dirs.push(data.join(name).join("plugins"));
    }
    dirs.dedup();
    (dirs, bundled_root)
}

/// DemoBot as the user's own copy (in the app's data folder), so it can be
/// saved and run also when XC Circuit is installed in a read-only place. It's
/// copied the first time; later the copy is opened, with the user's changes.
pub(super) fn writable_example(examples: &Path) -> Option<PathBuf> {
    let from = examples.join("DemoBot");
    if !from.is_dir() {
        return None;
    }
    let to = crate::bot::app_data_dir().join("examples").join("DemoBot");
    if circuit_core::project::is_project(&to) {
        return Some(to);
    }
    fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(to)?;
        for e in std::fs::read_dir(from)? {
            let e = e?;
            let ft = e.file_type()?;
            if ft.is_symlink() {
                continue;
            }
            let dst = to.join(e.file_name());
            if ft.is_dir() {
                copy_tree(&e.path(), &dst)?;
            } else if ft.is_file() {
                std::fs::copy(e.path(), dst)?;
            }
        }
        Ok(())
    }
    fn copy_example_root(from: &Path, to: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(to)?;
        for e in std::fs::read_dir(from)? {
            let e = e?;
            let ft = e.file_type()?;
            if ft.is_symlink() {
                continue;
            }
            let name = e.file_name();
            let lossy = name.to_string_lossy();
            let lower = lossy.to_ascii_lowercase();
            // Never copy secrets, runtime data, node_modules or git metadata.
            if lower == ".git"
                || lower == "node_modules"
                || lower == "store.json"
                || lower == ".env"
                || (lower.starts_with(".env.") && lower != ".env.example")
                || lower.ends_with(".db")
                || lower.ends_with(".db-wal")
                || lower.ends_with(".db-shm")
                || lower.ends_with(".sqlite")
                || lower.ends_with(".sqlite3")
            {
                continue;
            }
            if name == circuit_core::project::LOCAL_DIR {
                // Layout 3 keeps shared project files inside `.circuit/`; copy only those
                // and skip local.json, run/, backups/, assets/, data/ and caches.
                let src_meta = e.path();
                let dst_meta = to.join(&name);
                let v3 = src_meta.join(circuit_core::project::V3_PROJECT_FILE);
                if v3.is_file() {
                    std::fs::create_dir_all(&dst_meta)?;
                    std::fs::copy(&v3, dst_meta.join(circuit_core::project::V3_PROJECT_FILE))?;
                }
                for shared_dir in ["workspaces", "commands"] {
                    let src_sub = src_meta.join(shared_dir);
                    if src_sub.is_dir() {
                        copy_tree(&src_sub, &dst_meta.join(shared_dir))?;
                    }
                }
                continue;
            }
            let dst = to.join(&name);
            if ft.is_dir() {
                copy_tree(&e.path(), &dst)?;
            } else if ft.is_file() {
                std::fs::copy(e.path(), dst)?;
            }
        }
        Ok(())
    }
    match copy_example_root(&from, &to) {
        Ok(()) => {
            // The user's own project from here on, not the example everyone has.
            let _ = circuit_core::project::give_new_id(&to);
            Some(to)
        }
        // Can't copy: open it where it is.
        Err(_) => Some(from),
    }
}

/// Opens a document that releases have next to the program (LICENSE,
/// THIRD-PARTY-NOTICES.txt); its page on GitHub when it isn't there.
pub(super) fn open_doc(app_root: Option<&Path>, file: &str) {
    match app_root.map(|r| r.join(file)).filter(|p| p.is_file()) {
        Some(path) => {
            let _ = open::that(path);
        }
        None if file == "LICENSE" => {
            let _ = open::that(format!("{}/blob/main/LICENSE", crate::app::crash::REPO));
        }
        // The notices are made for each release.
        None => {
            let _ = open::that(format!("{}/releases/latest", crate::app::crash::REPO));
        }
    }
}
