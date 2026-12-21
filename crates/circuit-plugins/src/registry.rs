//! Everything loaded from plugin folders, in dependency order.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use circuit_core::{BlockDef, PinType, TypeInfo};
use indexmap::IndexMap;

use crate::engine::BlockEngine;
use crate::manifest::{PluginManifest, app_supported, compare_versions, engine_supported};
use crate::mode::BuildMode;
use crate::theme::ThemeDef;
use crate::types_def::{PinTypeDef, PinTypeFile};

#[derive(Clone, Debug)]
pub struct LoadedPlugin {
    pub manifest: PluginManifest,
    pub dir: PathBuf,
}

/// Something that went wrong while loading, shown in the Problems panel.
#[derive(Clone, Debug)]
pub struct Problem {
    pub source: String,
    pub message: String,
}

#[derive(Default)]
pub struct Registry {
    pub plugins: Vec<LoadedPlugin>,
    /// Plugins found but turned off: not loaded, listed so they can be turned on again.
    pub disabled: Vec<LoadedPlugin>,
    pub blocks: IndexMap<String, BlockDef>,
    pub types: IndexMap<String, PinTypeDef>,
    /// Pin types that can be found by an id (their own `fromId`, or one of
    /// a type they extend).
    pub id_types: std::collections::HashSet<String>,
    /// Class catalogs: class name → members, shared with text boxes.
    pub classes: std::sync::Arc<HashMap<String, crate::ClassDef>>,
    /// The class behind each pin type, from the catalogs' `roots`.
    pub type_classes: HashMap<String, String>,
    pub themes: Vec<ThemeDef>,
    pub modes: Vec<BuildMode>,
    /// Plugins' parts of Bot › Settings.
    pub bot_settings: Vec<crate::bot_settings::SettingsFile>,
    /// Translations, one per language code (files for the same language are merged).
    pub locales: Vec<crate::LocaleDef>,
    /// Named icons: file stem → file path, shared cheaply across frames.
    pub icons: std::sync::Arc<HashMap<String, PathBuf>>,
    /// Blocks whose icon is a file next to them: block id → that file, when
    /// it exists (checked once, when loading).
    block_icons: HashMap<String, PathBuf>,
    pub problems: Vec<Problem>,
    /// Engine key for each block id, used for `define()` calls.
    pub engine_keys: HashMap<String, String>,
}

impl Registry {
    /// Loads every plugin found directly inside the given folders.
    pub fn load(dirs: &[PathBuf], engine: &BlockEngine) -> Registry {
        Self::load_except(dirs, engine, &[])
    }

    /// [`Self::load`], leaving out the plugins with these ids (turned off).
    pub fn load_except(dirs: &[PathBuf], engine: &BlockEngine, disabled: &[String]) -> Registry {
        Self::load_without(dirs, engine, disabled, &[])
    }

    /// [`Self::load_except`], also leaving out the plugins in the folders
    /// `skip`: a project's own plugins the user hasn't said yes to. They
    /// aren't read at all.
    pub fn load_without(dirs: &[PathBuf], engine: &BlockEngine, disabled: &[String], skip: &[PathBuf]) -> Registry {
        let mut reg = Registry::default();
        let mut found = Vec::new();
        for dir in dirs {
            let Ok(entries) = fs::read_dir(dir) else { continue };
            for entry in entries.flatten() {
                let path = entry.path();
                // A folder starting with a dot is an install under way (or
                // what one left behind), not a plugin.
                if entry.file_name().to_string_lossy().starts_with('.') || skip.contains(&path) {
                    continue;
                }
                if path.join("plugin.toml").is_file() {
                    match read_manifest(&path) {
                        Ok(manifest) => found.push(LoadedPlugin { manifest, dir: path }),
                        Err(e) => reg.problem(path.display().to_string(), format!("{e:#}")),
                    }
                }
            }
        }

        // The same plugin in several folders (the bundled one and a
        // downloaded update, say): the highest version loads.
        let mut best: Vec<LoadedPlugin> = Vec::new();
        for p in found {
            match best.iter().position(|b| b.manifest.id == p.manifest.id) {
                Some(i) if compare_versions(&p.manifest.version, &best[i].manifest.version) == std::cmp::Ordering::Greater => best[i] = p,
                Some(_) => {}
                None => best.push(p),
            }
        }

        let (off, best): (Vec<_>, Vec<_>) = best.into_iter().partition(|p| disabled.contains(&p.manifest.id));
        reg.disabled = off;
        for plugin in order_by_dependencies(best, &mut reg) {
            reg.load_plugin(&plugin, engine);
            reg.plugins.push(plugin);
        }
        reg.mark_id_fields();
        // Blocks' define() can then list what a connected value has (Get Property).
        if let Err(e) = engine.set_classes(&reg.type_classes, &reg.classes) {
            reg.problem("class catalogs", format!("{e:#}"));
        }
        reg
    }

    /// Fields whose type (or one it extends) can be found by an id (see
    /// [`Registry::mark_id_field`]).
    fn mark_id_fields(&mut self) {
        self.id_types = self
            .types
            .keys()
            .filter(|id| {
                let mut at = Some(id.as_str());
                for _ in 0..16 {
                    let Some(t) = at.and_then(|a| self.types.get(a)) else { break };
                    if t.from_id.is_some() {
                        return true;
                    }
                    at = t.extends.as_deref();
                }
                false
            })
            .cloned()
            .collect();
        let types = std::mem::take(&mut self.id_types);
        for def in self.blocks.values_mut() {
            for f in def.fields.values_mut() {
                Self::mark(&types, f);
            }
        }
        self.id_types = types;
    }

    /// When a field's type can be found by an id, the field can be switched
    /// from its pin to a box for the id: `pin: "only"` becomes a pin that can
    /// be turned off. For the fields a block adds in `define()` too.
    pub fn mark_id_field(&self, f: &mut circuit_core::FieldDef) {
        Self::mark(&self.id_types, f);
    }

    fn mark(types: &std::collections::HashSet<String>, f: &mut circuit_core::FieldDef) {
        if !f.by_id && types.contains(f.type_name.trim_end_matches('?')) {
            f.by_id = true;
            if f.pin == circuit_core::block::PinMode::Only {
                f.pin = circuit_core::block::PinMode::Pin;
            }
        }
    }

    fn problem(&mut self, source: impl Into<String>, message: impl Into<String>) {
        self.problems.push(Problem { source: source.into(), message: message.into() });
    }

    fn load_plugin(&mut self, plugin: &LoadedPlugin, engine: &BlockEngine) {
        let m = &plugin.manifest;
        let c = &m.contributes;

        // A plugin's files are its own folder's: a pattern that leads out of
        // it finds nothing (see `expand`), and says so here.
        for pattern in [&c.icons, &c.pin_types, &c.classes, &c.themes, &c.locales, &c.build_modes, &c.bot_settings, &c.blocks].into_iter().flatten() {
            if leaves_folder(pattern) {
                self.problem(display(&plugin.dir.join("plugin.toml")), format!("`{pattern}` leads out of the plugin's folder, so it's left out: a plugin only has its own files"));
            }
        }

        for path in expand(&plugin.dir, &c.icons) {
            if let Some(stem) = path.file_stem() {
                std::sync::Arc::make_mut(&mut self.icons).insert(stem.to_string_lossy().into_owned(), path);
            }
        }

        for path in expand(&plugin.dir, &c.pin_types) {
            match read_toml::<PinTypeFile>(&path) {
                Ok(file) => {
                    for t in file.types {
                        self.types.insert(t.id.clone(), t);
                    }
                }
                Err(e) => self.problem(display(&path), format!("{e:#}")),
            }
        }

        for path in expand(&plugin.dir, &c.classes) {
            match std::fs::read_to_string(&path).map_err(anyhow::Error::from).and_then(|t| serde_json::from_str::<crate::types_def::ClassFile>(&t).map_err(anyhow::Error::from)) {
                Ok(file) => {
                    self.type_classes.extend(file.roots);
                    std::sync::Arc::make_mut(&mut self.classes).extend(file.classes);
                }
                Err(e) => self.problem(display(&path), format!("{e:#}")),
            }
        }

        for path in expand(&plugin.dir, &c.themes) {
            match read_toml::<ThemeDef>(&path) {
                Ok(t) => {
                    self.themes.retain(|old| old.id != t.id);
                    self.themes.push(t);
                }
                Err(e) => self.problem(display(&path), format!("{e:#}")),
            }
        }

        for path in expand(&plugin.dir, &c.locales) {
            match read_toml::<crate::LocaleDef>(&path) {
                Ok(l) if l.meta.code.trim().is_empty() => self.problem(display(&path), "a translation needs [meta] code, such as \"de\""),
                Ok(l) => match self.locales.iter_mut().find(|old| old.meta.code == l.meta.code) {
                    Some(old) => old.merge(l),
                    None => {
                        let mut first = crate::LocaleDef { meta: l.meta.clone(), ..Default::default() };
                        first.merge(l);
                        self.locales.push(first);
                    }
                },
                Err(e) => self.problem(display(&path), format!("{e:#}")),
            }
        }

        for path in expand(&plugin.dir, &c.build_modes) {
            match read_toml::<BuildMode>(&path) {
                Ok(mut mode) => {
                    mode.plugin = m.id.clone();
                    self.modes.retain(|old| old.id != mode.id);
                    self.modes.push(mode);
                }
                Err(e) => self.problem(display(&path), format!("{e:#}")),
            }
        }

        self.bot_settings.retain(|f| f.plugin != m.id);
        for path in expand(&plugin.dir, &c.bot_settings) {
            match read_toml::<crate::bot_settings::SettingsFile>(&path) {
                Ok(mut file) => {
                    file.plugin = m.id.clone();
                    self.bot_settings.push(file);
                }
                Err(e) => self.problem(display(&path), format!("{e:#}")),
            }
        }

        for path in expand(&plugin.dir, &c.blocks) {
            self.load_block(plugin, &path, engine);
        }
    }

    fn load_block(&mut self, plugin: &LoadedPlugin, path: &Path, engine: &BlockEngine) {
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default();
        let source = match fs::read_to_string(path) {
            Ok(s) => s,
            Err(e) => return self.problem(display(path), e.to_string()),
        };
        // TypeScript is converted to JavaScript; `import` lines become require().
        let compiled = if ext == "ts" {
            match crate::ts::to_javascript(path, &source) {
                Ok(js) => Some(js),
                Err(e) => return self.problem(display(path), format!("TypeScript: {e:#}")),
            }
        } else if source.lines().any(|l| l.trim_start().starts_with("import ")) {
            Some(crate::ts::imports_to_require(&source))
        } else {
            None
        };
        let source = compiled.clone().unwrap_or(source);
        let key = display(path);
        let mut def = match engine.load_block(&key, &source) {
            Ok(def) => def,
            Err(e) => return self.problem(display(path), format!("{e:#}")),
        };
        for p in def.finish() {
            self.problem(display(path), p);
        }
        if def.id.is_empty() {
            return;
        }
        if def.category.is_none() {
            def.category = path.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned());
        }
        def.plugin = plugin.manifest.id.clone();
        def.source = path.to_path_buf();
        def.compiled = compiled;

        if let Some(existing) = self.blocks.get(&def.id)
            && existing.plugin != def.plugin
            && !plugin.manifest.overrides.contains(&def.id)
        {
            self.problem(
                display(path),
                format!("block id `{}` is already used by plugin `{}`; add it to `overrides` to replace it", def.id, existing.plugin),
            );
            return;
        }
        let dir = path.parent().unwrap_or(Path::new("."));
        // The files a block brings along go into the bot (and into exports):
        // only the plugin's own, never one from elsewhere on the computer.
        let mut outside = Vec::new();
        for asset in &def.assets {
            if !dir.join(asset).is_file() {
                self.problem(display(path), format!("`requires.assets` lists {asset}, but there's no such file next to the block"));
            } else if !inside_plugin(&plugin.dir, &dir.join(asset)) {
                self.problem(display(path), format!("`requires.assets` lists {asset}, which is outside the plugin's folder, so it's left out"));
                outside.push(asset.clone());
            }
        }
        def.assets.retain(|a| !outside.contains(a));
        self.engine_keys.insert(def.id.clone(), key);
        self.block_icons.remove(&def.id);
        if let Some(icon) = def.icon.as_deref().filter(|i| i.ends_with(".svg") || i.ends_with(".png")) {
            let file = path.parent().unwrap_or(Path::new(".")).join(icon);
            if file.is_file() && inside_plugin(&plugin.dir, &file) {
                self.block_icons.insert(def.id.clone(), file);
            }
        }
        self.blocks.insert(def.id.clone(), def);
    }

    pub fn block(&self, id: &str) -> Option<&BlockDef> {
        self.blocks.get(id.split('@').next().unwrap_or(id))
    }

    pub fn mode(&self, id: &str) -> Option<&BuildMode> {
        self.modes.iter().find(|m| m.id == id)
    }

    /// Whether a kind of bot offers a block (in the block picker). It does
    /// when its build mode lists the block's plugin. A plugin no build mode
    /// lists is an add-on: its blocks are offered in every kind of bot, or,
    /// when its plugin.toml names some (`[contributes] blockModes`), in
    /// those. So a plugin that only adds blocks needs no build mode of its
    /// own, and no change to someone else's.
    pub fn offers(&self, mode: &BuildMode, def: &BlockDef) -> bool {
        if mode.includes(&def.plugin, &def.id) {
            return true;
        }
        let own = self.plugins.iter().find(|p| p.manifest.id == def.plugin).map(|p| p.manifest.contributes.block_modes.as_slice()).unwrap_or_default();
        if !own.is_empty() {
            return own.contains(&mode.id);
        }
        // Listed by another kind of bot: it belongs to that one.
        !self.modes.iter().any(|m| m.blocks.iter().any(|pattern| pattern.split('/').next() == Some(def.plugin.as_str())))
    }

    pub fn theme(&self, id: &str) -> Option<&ThemeDef> {
        self.themes.iter().find(|t| t.id == id)
    }

    /// Resolves a block's icon to a file: its own path, a named icon, the category's icon, or `block`.
    pub fn block_icon(&self, def: &BlockDef, mode: Option<&BuildMode>) -> Option<PathBuf> {
        if let Some(icon) = &def.icon {
            if icon.ends_with(".svg") || icon.ends_with(".png") {
                if let Some(path) = self.block_icons.get(&def.id) {
                    return Some(path.clone());
                }
            } else if let Some(p) = self.icons.get(icon) {
                return Some(p.clone());
            }
        }
        let category_icon = def
            .category
            .as_deref()
            .and_then(|c| mode.and_then(|m| m.category(c)))
            .and_then(|c| c.icon.as_deref())
            .and_then(|i| self.icons.get(i));
        category_icon.or_else(|| self.icons.get("block")).cloned()
    }
}

impl TypeInfo for Registry {
    fn parent(&self, id: &str) -> Option<PinType> {
        self.types.get(id).map(|t| PinType::parse(t.extends.as_deref().unwrap_or("object")))
    }

    fn converts(&self, from: &str, to: &str) -> bool {
        self.types.get(from).is_some_and(|t| t.converts.iter().any(|c| c.to == to))
    }

    fn display_name(&self, id: &str) -> Option<String> {
        self.types.get(id).map(|t| t.name.clone())
    }
}

fn read_manifest(dir: &Path) -> Result<PluginManifest> {
    let m: PluginManifest = read_toml(&dir.join("plugin.toml"))?;
    anyhow::ensure!(!m.id.is_empty(), "plugin.toml has no `id`");
    anyhow::ensure!(
        engine_supported(m.engines.circuit.as_deref()),
        "needs host API {}, this build has {}.{}",
        m.engines.circuit.as_deref().unwrap_or("?"),
        crate::manifest::HOST_API.0,
        crate::manifest::HOST_API.1
    );
    anyhow::ensure!(
        app_supported(m.engines.app.as_deref()),
        "needs XC Circuit {} or newer (this is {})",
        m.engines.app.as_deref().unwrap_or("?"),
        crate::manifest::APP_VERSION
    );
    Ok(m)
}

fn read_toml<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let text = fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    toml::from_str(&text).with_context(|| format!("parsing {}", path.display()))
}

/// Whether a file really is in a plugin's folder, also going by where links
/// lead. A plugin's files are read from nowhere else.
pub fn inside_plugin(plugin_dir: &Path, file: &Path) -> bool {
    match (plugin_dir.canonicalize(), file.canonicalize()) {
        (Ok(dir), Ok(file)) => file.starts_with(dir),
        _ => false,
    }
}

/// Whether a pattern or path of a plugin's leads out of its folder: one that
/// starts at the top of the disk or on a drive, or goes up with `..`.
fn leaves_folder(pattern: &str) -> bool {
    let p = pattern.replace('\\', "/");
    p.starts_with('/') || p.contains(':') || p.split('/').any(|part| part == "..")
}

/// Expands contribution globs such as `blocks/**/*.{js,ts}` inside a plugin
/// folder. Patterns that lead out of the folder, or symlinks pointing outside
/// it, find nothing.
fn expand(dir: &Path, patterns: &[String]) -> Vec<PathBuf> {
    let raw = dir.to_string_lossy();
    // Strip Windows verbatim prefix `\\?\` before escaping glob metacharacters
    // (escaping `?` into `[?]` breaks `glob::glob` on canonicalized paths).
    let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    };
    let base = glob::Pattern::escape(&stripped.replace('\\', "/"));
    let mut out = Vec::new();
    for pattern in patterns.iter().filter(|p| !leaves_folder(p)) {
        for p in brace_expand(pattern) {
            let rel = p.replace('\\', "/");
            let full = format!("{}/{}", base.trim_end_matches('/'), rel.trim_start_matches('/'));
            if let Ok(paths) = glob::glob(&full) {
                out.extend(paths.flatten().filter(|p| p.is_file() && inside_plugin(dir, p)));
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

/// `blocks/*.{js,ts}` → `blocks/*.js`, `blocks/*.ts` (the glob crate has no braces).
/// Bounded to prevent exponential expansion bombs and safe against malformed braces.
fn brace_expand(pattern: &str) -> Vec<String> {
    const MAX_EXPANSIONS: usize = 64;
    let mut out = Vec::new();
    let mut queue = std::collections::VecDeque::from([pattern.to_string()]);
    while let Some(cur) = queue.pop_front() {
        let Some(open) = cur.find('{') else {
            out.push(cur);
            if out.len() >= MAX_EXPANSIONS {
                break;
            }
            continue;
        };
        let Some(rel_close) = cur[open + 1..].find('}') else {
            out.push(cur);
            if out.len() >= MAX_EXPANSIONS {
                break;
            }
            continue;
        };
        let close = open + 1 + rel_close;
        for alt in cur[open + 1..close].split(',') {
            if out.len() + queue.len() >= MAX_EXPANSIONS {
                break;
            }
            queue.push_back(format!("{}{}{}", &cur[..open], alt, &cur[close + 1..]));
        }
    }
    out
}

/// Sorts plugins so dependencies load first. Plugins in a cycle or with a
/// missing dependency are dropped and reported.
fn order_by_dependencies(plugins: Vec<LoadedPlugin>, reg: &mut Registry) -> Vec<LoadedPlugin> {
    let mut pending: Vec<LoadedPlugin> = plugins;
    let mut done: Vec<LoadedPlugin> = Vec::new();
    loop {
        let before = pending.len();
        let (ready, rest): (Vec<_>, Vec<_>) = pending.into_iter().partition(|p| {
            p.manifest.dependencies.keys().all(|d| done.iter().any(|x| &x.manifest.id == d))
        });
        done.extend(ready);
        pending = rest;
        if pending.is_empty() || pending.len() == before {
            break;
        }
    }
    for p in pending {
        reg.problem(
            p.manifest.id.clone(),
            format!(
                "not loaded: dependencies {:?} are missing or form a cycle",
                p.manifest.dependencies.keys().collect::<Vec<_>>()
            ),
        );
    }
    done
}

fn display(p: &Path) -> String {
    p.display().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Of the same plugin in two folders, the higher version loads; one that
    /// needs a newer app doesn't load at all.
    #[test]
    fn the_highest_version_of_a_plugin_loads() {
        let base = std::env::temp_dir().join(format!("xc-plugin-versions-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let put = |folder: &str, version: &str, app: &str| {
            let dir = base.join(folder).join("acme.tools");
            fs::create_dir_all(&dir).unwrap();
            let engines = if app.is_empty() { String::new() } else { format!("
[engines]
app = \"{app}\"
") };
            fs::write(dir.join("plugin.toml"), format!("id = \"acme.tools\"
name = \"Tools\"
version = \"{version}\"
{engines}")).unwrap();
            base.join(folder)
        };
        let bundled = put("bundled", "1.2.0", "");
        let update = put("updates", "1.10.0", "");
        let engine = BlockEngine::new().unwrap();
        let reg = Registry::load(&[bundled.clone(), update.clone()], &engine);
        assert_eq!(reg.plugins.len(), 1);
        assert_eq!(reg.plugins[0].manifest.version, "1.10.0", "1.10 is newer than 1.2");
        let reg = Registry::load(&[update.clone(), bundled.clone()], &engine);
        assert_eq!(reg.plugins[0].manifest.version, "1.10.0", "whatever the order");

        let future = put("future", "9.0.0", "99.0.0");
        let reg = Registry::load(&[bundled, future], &engine);
        assert_eq!(reg.plugins[0].manifest.version, "1.2.0", "the one for a newer app is left out");
        assert!(reg.problems.iter().any(|p| p.message.contains("needs XC Circuit 99.0.0 or newer")), "{:?}", reg.problems.iter().map(|p| &p.message).collect::<Vec<_>>());

        // A plugin has only its own files: patterns and a block's files that
        // lead out of its folder are left out, and reported.
        let greedy = base.join("greedy").join("acme.greedy");
        fs::create_dir_all(greedy.join("blocks")).unwrap();
        fs::create_dir_all(base.join("greedy").join("elsewhere")).unwrap();
        fs::write(greedy.join("plugin.toml"), "id = \"acme.greedy\"\nname = \"Greedy\"\nversion = \"1.0.0\"\n\n[contributes]\nblocks = [\"blocks/*.js\", \"../elsewhere/*.js\"]\n").unwrap();
        let block = |id: &str, assets: &str| format!("module.exports = {{ id: '{id}', kind: 'action', info: {{ name: 'B', version: '1.0.0' }}, requires: {{ assets: [{assets}] }}, run() {{}} }};");
        fs::write(greedy.join("blocks").join("own.js"), block("greedy.own", "'own.txt', '../../elsewhere/secret.txt'")).unwrap();
        fs::write(greedy.join("blocks").join("own.txt"), "mine").unwrap();
        fs::write(base.join("greedy").join("elsewhere").join("secret.txt"), "not the plugin's").unwrap();
        fs::write(base.join("greedy").join("elsewhere").join("other.js"), block("greedy.other", "")).unwrap();
        let reg = Registry::load(&[base.join("greedy")], &engine);
        assert_eq!(reg.block("greedy.own").unwrap().assets, ["own.txt"], "its own file stays, the one from elsewhere goes");
        assert!(reg.block("greedy.other").is_none(), "a block file outside the folder isn't loaded");
        let said: Vec<&str> = reg.problems.iter().map(|p| p.message.as_str()).collect();
        assert!(said.iter().any(|m| m.contains("../elsewhere/*.js") && m.contains("leads out of the plugin's folder")), "{said:?}");
        assert!(said.iter().any(|m| m.contains("secret.txt") && m.contains("outside the plugin's folder")), "{said:?}");
        assert!(leaves_folder("/etc/*.js") && leaves_folder("C:/Users/*.js") && leaves_folder("blocks/../../x.js") && !leaves_folder("blocks/**/*.{js,ts}"));

        // A folder to leave out isn't read at all.
        let reg = Registry::load_without(std::slice::from_ref(&update), &engine, &[], &[update.join("acme.tools")]);
        assert!(reg.plugins.is_empty() && reg.problems.is_empty());

        // What an install left behind (its folder starts with a dot) isn't a plugin.
        let left = base.join("updates").join(".replaced-acme.tools");
        fs::create_dir_all(&left).unwrap();
        fs::write(left.join("plugin.toml"), "id = \"acme.tools\"\nname = \"Tools\"\nversion = \"50.0.0\"\n").unwrap();
        let reg = Registry::load(&[update], &engine);
        assert_eq!(reg.plugins.iter().map(|p| p.manifest.version.as_str()).collect::<Vec<_>>(), ["1.10.0"]);
        let _ = fs::remove_dir_all(&base);

        assert_eq!(compare_versions("0.1.0", "0.1"), std::cmp::Ordering::Equal);
        assert_eq!(compare_versions("1.2.0-beta", "1.1.9"), std::cmp::Ordering::Greater);
    }

    #[test]
    fn brace_patterns() {
        assert_eq!(brace_expand("blocks/**/*.{js,cjs}"), vec!["blocks/**/*.js", "blocks/**/*.cjs"]);
        assert_eq!(brace_expand("themes/*.toml"), vec!["themes/*.toml"]);
    }

    /// Loads the real plugins shipped in the repository.
    #[test]
    fn loads_bundled_plugins() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
        let engine = BlockEngine::new().unwrap();
        let reg = Registry::load(&[root], &engine);
        for p in &reg.problems {
            eprintln!("{}: {}", p.source, p.message);
        }
        assert!(reg.problems.is_empty(), "bundled plugins have problems");
        assert!(reg.block("discord.send_message@3").is_some());
        assert!(reg.mode("discord-bot").is_some());
        assert!(reg.theme("graphite").is_some());
    }

    /// A plugin that only adds blocks shows them in every kind of bot, or in
    /// the kinds it names; the blocks of one kind of bot stay out of another.
    #[test]
    fn an_add_on_plugin_s_blocks_are_offered_without_a_build_mode() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
        let tmp = std::env::temp_dir().join(format!("xc-addon-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let block = |id: &str| format!("module.exports = {{ id: \"{id}\", kind: \"action\", info: {{ name: \"Hi\", description: \"Says hi\", version: \"1.0.0\" }}, run() {{}} }};");
        for (plugin, extra) in [("acme.everywhere", ""), ("acme.fluxer-only", "blockModes = [\"fluxer-bot\"]
")] {
            let dir = tmp.join(plugin);
            fs::create_dir_all(dir.join("blocks")).unwrap();
            fs::write(dir.join("plugin.toml"), format!("id = \"{plugin}\"
name = \"{plugin}\"
version = \"1.0.0\"

[contributes]
blocks = [\"blocks/*.js\"]
{extra}")).unwrap();
            fs::write(dir.join("blocks").join("hi.js"), block(&format!("{}.hi", plugin.replace(['.', '-'], "_")))).unwrap();
        }
        let engine = BlockEngine::new().unwrap();
        let reg = Registry::load(&[root, tmp.clone()], &engine);
        let (discord, fluxer) = (reg.mode("discord-bot").unwrap(), reg.mode("fluxer-bot").unwrap());
        let everywhere = reg.blocks.values().find(|b| b.plugin == "acme.everywhere").expect("its block loaded");
        let fluxer_only = reg.blocks.values().find(|b| b.plugin == "acme.fluxer-only").expect("its block loaded");
        assert!(reg.offers(discord, everywhere) && reg.offers(fluxer, everywhere), "an add-on shows in every kind of bot");
        assert!(reg.offers(fluxer, fluxer_only) && !reg.offers(discord, fluxer_only), "or in the kinds it names");
        // What a kind of bot lists is that kind's: Discord's blocks stay out of Fluxer.
        let send = reg.block("discord.send_message@3").unwrap();
        assert!(reg.offers(discord, send) && !reg.offers(fluxer, send));
        let log = reg.blocks.values().find(|b| b.plugin == "xc.core").unwrap();
        assert!(reg.offers(discord, log) && reg.offers(fluxer, log));
        let _ = fs::remove_dir_all(&tmp);
    }

    /// A plugin turned off isn't loaded (its blocks aren't there) but is still listed.
    /// Channel inputs (categories, threads and voice channels too) can be
    /// switched from their pin to a box for the channel's id.
    #[test]
    fn channel_fields_can_take_an_id() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
        let engine = BlockEngine::new().unwrap();
        let reg = Registry::load(&[root], &engine);
        for t in ["discord.channel", "discord.thread", "discord.voice_channel", "fluxer.channel"] {
            assert!(reg.id_types.contains(t), "{t}");
        }
        assert!(!reg.id_types.contains("discord.user"));
        for (block, key) in [("discord.delete_channel", "channel"), ("discord.create_channel", "category"), ("fluxer.create_invite", "channel")] {
            let f = &reg.block(block).unwrap_or_else(|| panic!("{block}")).fields[key];
            assert!(f.by_id, "{block}.{key}");
            assert_eq!(f.pin, circuit_core::block::PinMode::Pin, "{block}.{key}: starts as a pin that can be turned off");
        }
        // Fields a block adds itself are marked when its shape is built.
        let mut added = circuit_core::FieldDef { type_name: "discord.channel".into(), pin: circuit_core::block::PinMode::Only, ..Default::default() };
        reg.mark_id_field(&mut added);
        assert!(added.by_id && added.pin == circuit_core::block::PinMode::Pin);
        let mut user = circuit_core::FieldDef { type_name: "discord.user".into(), pin: circuit_core::block::PinMode::Only, ..Default::default() };
        reg.mark_id_field(&mut user);
        assert!(!user.by_id && user.pin == circuit_core::block::PinMode::Only);
    }

    #[test]
    fn plugins_turned_off_are_listed_not_loaded() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
        let engine = BlockEngine::new().unwrap();
        let reg = Registry::load_except(&[root], &engine, &["xc.server".to_string()]);
        assert!(reg.plugins.iter().all(|p| p.manifest.id != "xc.server"));
        assert_eq!(reg.disabled.iter().map(|p| p.manifest.id.as_str()).collect::<Vec<_>>(), ["xc.server"]);
        assert!(!reg.blocks.keys().any(|k| k.starts_with("server.")), "its blocks aren't loaded");
        assert!(reg.block("discord.send_message@3").is_some(), "the others are");
    }

    /// Every bundled block sits in one of the Discord mode's categories (not
    /// the folder it happens to be in) and has other names to be found by.
    #[test]
    fn bundled_blocks_have_a_known_category_and_aliases() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
        let engine = BlockEngine::new().unwrap();
        let reg = Registry::load(&[root], &engine);
        let mode = reg.mode("discord-bot").unwrap();
        let mut wrong = Vec::new();
        for def in reg.blocks.values().filter(|d| d.plugin == "xc.core" || d.plugin == "xc.discord") {
            let cat = def.category.as_deref().unwrap_or("");
            if mode.categories.iter().all(|c| c.id != cat) {
                wrong.push(format!("{}: unknown category `{cat}`", def.id));
            }
            if def.aliases.is_empty() {
                wrong.push(format!("{}: no aliases", def.id));
            }
        }
        assert!(wrong.is_empty(), "{wrong:#?}");
        // No category is left empty.
        let empty: Vec<&str> = mode.categories.iter().filter(|c| !reg.blocks.values().any(|d| d.category.as_deref() == Some(c.id.as_str()))).map(|c| c.id.as_str()).collect();
        assert!(empty.is_empty(), "categories without blocks: {empty:?}");
    }

    /// The Discord blocks' define() and migrate() as the editor calls them.
    #[test]
    fn discord_blocks_define_and_migrate() {
        use circuit_core::BlockShape;
        use serde_json::{Map, json};

        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
        let engine = BlockEngine::new().unwrap();
        let reg = Registry::load(&[root], &engine);
        let key = |id: &str| reg.engine_keys[id].clone();

        // Names used in an embed's ${…} become input pins, except names earlier blocks give.
        let values = json!({ "embed": { "title": "Rank of ${user}", "description": "${xp * 2} XP", "fields": [{ "name": "L", "value": "${level}" }] } });
        let known = ["user".to_string()].into_iter().collect();
        let shape = BlockShape::build_with(reg.block("discord.build_embed").unwrap(), values.as_object().unwrap(), None, &known);
        assert!(shape.field("xp").is_some() && shape.field("level").is_some() && shape.field("user").is_none());

        // Version 1 values move into the embed object.
        let old = json!({ "title": "Hi", "description": "There", "color": "#FF0000" });
        let migrated = engine.migrate(&key("discord.build_embed"), old.as_object().unwrap(), "1").unwrap();
        assert_eq!(migrated["embed"]["title"], "Hi");
        assert_eq!(migrated["embed"]["color"], "#FF0000");

        // Slash command options become typed outputs.
        let project = json!({ "data": { "slashCommands": [
            { "name": "rank", "description": "d", "options": [{ "name": "target", "type": "user", "description": "x", "required": false }] }
        ] } });
        let values = json!({ "command": "rank" });
        let def = reg.block("discord.on_slash_command").unwrap();
        let d = engine.define(&key("discord.on_slash_command"), values.as_object().unwrap(), &Map::new(), &project).unwrap();
        let shape = BlockShape::build(def, values.as_object().unwrap(), Some(&d));
        assert_eq!(shape.output("target").unwrap().type_name, "discord.user?");
        assert_eq!(shape.field("command").unwrap().choice_list().len(), 1);
    }

    #[test]
    fn brace_expand_handles_malformed_and_exponential_patterns() {
        assert_eq!(brace_expand("a}b{c"), vec!["a}b{c"]);
        assert_eq!(brace_expand("}{"), vec!["}{"]);
        let bomb = "{a,b}".repeat(20);
        assert!(brace_expand(&bomb).len() <= 64);
    }
}
