//! Translations. Interface texts are written in English in the code, wrapped
//! in `t!("…")` (or `tf!` when they have `{placeholders}`, or `n("…")` where
//! a macro can't run, such as in constants, then `t()` where shown), and
//! looked up in the chosen language. Languages come from plugin locale files
//! (`contributes.locales`); a missing entry shows the English text. Blocks
//! (their names, descriptions and labels) are not translated.

pub mod ui_strings;

use std::borrow::Cow;
use std::collections::HashMap;
use std::fmt::Display;
use std::path::{Path, PathBuf};

use circuit_plugins::Registry;

/// `t!("English text")`: the text in the current language.
macro_rules! t {
    ($s:literal) => {
        $crate::i18n::t($s)
    };
}

/// `tf!("{count} to fix", count = n)`: the text in the current language,
/// with its placeholders filled in.
macro_rules! tf {
    ($s:literal $(, $k:ident = $v:expr)* $(,)?) => {
        $crate::i18n::tf($s, &[$((stringify!($k), &$v as &dyn std::fmt::Display)),*])
    };
}

/// The texts the code wraps in `t!`, `tf!` or `n`; kept current by a test.
pub use crate::i18n::ui_strings::UI_STRINGS;

/// The language everything is written in.
pub const ENGLISH: &str = "en";

struct Catalog {
    /// Values are leaked: `t` hands out `&'static str`. Only a language change
    /// loads new ones, so this stays small.
    strings: HashMap<String, &'static str>,
}

#[cfg(not(test))]
static CURRENT: std::sync::RwLock<Option<Catalog>> = std::sync::RwLock::new(None);

#[cfg(test)]
thread_local! {
    // Isolate active language per test thread so parallel locale tests cannot
    // flip other tests' assertions into another language.
    static CURRENT: std::cell::RefCell<Option<Catalog>> = const { std::cell::RefCell::new(None) };
}

fn with_current<R>(f: impl FnOnce(Option<&Catalog>) -> R) -> R {
    #[cfg(not(test))]
    {
        match CURRENT.read() {
            Ok(guard) => f(guard.as_ref()),
            Err(_) => f(None),
        }
    }
    #[cfg(test)]
    {
        CURRENT.with(|cell| f(cell.borrow().as_ref()))
    }
}

fn store_current(catalog: Option<Catalog>) {
    #[cfg(not(test))]
    if let Ok(mut current) = CURRENT.write() {
        *current = catalog;
    }
    #[cfg(test)]
    CURRENT.with(|cell| *cell.borrow_mut() = catalog);
}

/// The text in the current language.
pub fn t(english: &'static str) -> &'static str {
    with_current(|c| c.and_then(|c| c.strings.get(english).copied()).unwrap_or(english))
}

/// Marks a text for translation where `t` can't be called (constants); pass
/// it through `t` where it is shown.
pub const fn n(english: &'static str) -> &'static str {
    english
}

/// `t` with `{name}` placeholders filled in.
pub fn tf(english: &'static str, args: &[(&str, &dyn Display)]) -> String {
    let mut s = t(english).to_string();
    for (name, value) in args {
        s = s.replace(&format!("{{{name}}}"), &value.to_string());
    }
    s
}

/// A text that isn't a literal in the code (a mode's category name, say).
pub fn tr(english: &str) -> Cow<'_, str> {
    with_current(|c| match c.and_then(|c| c.strings.get(english)) {
        Some(s) => Cow::Owned(s.to_string()),
        None => Cow::Borrowed(english),
    })
}

/// The languages to choose from: English, then every language a plugin
/// translates to, as (code, name in that language).
pub fn languages(reg: &Registry) -> Vec<(String, String)> {
    let mut list = vec![(ENGLISH.to_string(), "English".to_string())];
    for l in &reg.locales {
        if l.meta.code != ENGLISH && !list.iter().any(|(c, _)| *c == l.meta.code) {
            let name = if l.meta.name.is_empty() { l.meta.code.clone() } else { l.meta.name.clone() };
            list.push((l.meta.code.clone(), name));
        }
    }
    list
}

/// Switches the interface to `code`. An unknown code means English.
pub fn set_language(reg: &Registry, code: &str) {
    let locale = reg.locales.iter().find(|l| l.meta.code == code && code != ENGLISH).cloned();
    let catalog = locale.map(|l| Catalog {
        strings: l.strings.into_iter().filter(|(_, v)| !v.trim().is_empty()).map(|(k, v)| (k, &*Box::leak(v.into_boxed_str()))).collect(),
    });
    store_current(catalog);
}

/// Writes a translation file with every interface text to fill in. Entries of
/// `base` (a language being extended) are filled in already; the rest are
/// empty and show in English until translated. `extra` carries any additional
/// interface strings (such as starter template names and descriptions) so
/// `i18n` stays a pure leaf module with no upward dependencies.
pub fn template(reg: &Registry, extra: &[String], code: &str, name: &str, english_name: &str) -> String {
    let base = reg.locales.iter().find(|l| l.meta.code == code);
    let q = |s: &str| toml_quote(s);
    let mut out = String::new();
    out.push_str("# An XC Circuit translation. Fill in the text after each = sign; entries\n");
    out.push_str("# left empty show in English. Placeholders such as {count} stay as they are.\n");
    out.push_str("# Saved changes show right away while XC Circuit is open.\n\n");
    out.push_str(&format!("[meta]\ncode = {}\nname = {}\nenglish_name = {}\n\n", q(code), q(name), q(english_name)));

    out.push_str("[strings]\n");
    let mut strings: Vec<String> = UI_STRINGS.iter().map(|s| s.to_string()).collect();
    for mode in &reg.modes {
        strings.push(mode.name.clone());
        strings.push(mode.description.clone());
        strings.extend(mode.categories.iter().map(|c| c.name.clone()));
        settings_strings(&mode.pages, &mode.settings, &mut strings);
    }
    for file in &reg.bot_settings {
        settings_strings(&file.pages, &file.settings, &mut strings);
    }
    strings.extend(extra.iter().cloned());
    let mut seen = std::collections::HashSet::new();
    for s in strings.into_iter().filter(|s| !s.trim().is_empty() && seen.insert(s.clone())) {
        let have = base.and_then(|b| b.strings.get(&s)).map(String::as_str).unwrap_or("");
        out.push_str(&format!("{} = {}\n", q(&s), q(have)));
    }

    out
}

/// The texts of Bot › Settings pages and their settings.
fn settings_strings(pages: &[circuit_plugins::SettingsPage], settings: &indexmap::IndexMap<String, serde_json::Value>, out: &mut Vec<String>) {
    let mut add = |s: Option<&str>| {
        if let Some(s) = s.filter(|s| s.chars().any(char::is_alphabetic)) {
            out.push(s.to_string());
        }
    };
    for page in pages {
        add(Some(&page.name));
        add(page.description.as_deref());
    }
    for spec in settings.values() {
        for key in ["group", "label", "description", "placeholder", "patternHint"] {
            add(spec.get(key).and_then(|v| v.as_str()));
        }
        match spec.get("choices") {
            Some(serde_json::Value::Object(map)) => map.values().for_each(|l| add(l.as_str())),
            Some(serde_json::Value::Array(list)) => list.iter().for_each(|l| add(l.as_str())),
            _ => {}
        }
    }
}

fn toml_quote(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Creates a plugin that holds a new translation in the user's plugin
/// folder and returns the file to edit. An existing file is kept.
pub fn create_translation(plugins_dir: &Path, reg: &Registry, extra: &[String], code: &str, name: &str, english_name: &str) -> anyhow::Result<PathBuf> {
    let code = code.trim();
    anyhow::ensure!(!code.is_empty() && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'), "a language code is letters such as de, fr or pt-BR");
    let dir = plugins_dir.join(format!("translation-{}", code.to_lowercase()));
    let file = dir.join("locales").join(format!("{code}.toml"));
    if file.exists() {
        return Ok(file);
    }
    std::fs::create_dir_all(file.parent().unwrap())?;
    let title = if english_name.trim().is_empty() { name } else { english_name };
    let manifest = format!(
        "id          = {}\nname        = {}\nversion     = \"1.0.0\"\nauthor      = \"\"\ndescription = {}\n\n[engines]\ncircuit = \"^1.0\"\n\n[contributes]\nlocales = [\"locales/*.toml\"]\n",
        toml_quote(&format!("translation.{}", code.to_lowercase())),
        toml_quote(&format!("{title} translation")),
        toml_quote(&format!("XC Circuit in {title}")),
    );
    std::fs::write(dir.join("plugin.toml"), manifest)?;
    std::fs::write(&file, template(reg, extra, code, name, english_name))?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use circuit_plugins::LocaleDef;

    /// Every text wrapped in `t!`, `tf!` or `n` in the editor's code, read from the source files.
    fn wrapped_in_source() -> Vec<String> {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut found = Vec::new();
        // Every .rs file in src and its folders, in a fixed order.
        fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
            for p in std::fs::read_dir(dir).unwrap().flatten().map(|e| e.path()) {
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().is_some_and(|e| e == "rs") {
                    out.push(p);
                }
            }
        }
        let mut files = Vec::new();
        walk(&src, &mut files);
        files.sort();
        // The list itself, and this file (its tests use made-up texts).
        let skip = [src.join("i18n").join("ui_strings.rs"), src.join("i18n").join("mod.rs")];
        for path in files {
            if skip.contains(&path) {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            found.extend(literals(&text));
        }
        let mut seen = std::collections::HashSet::new();
        found.retain(|s| seen.insert(s.clone()));
        found
    }

    /// The string literals passed to `t!(`, `tf!(` and `n(`, as written in the source (escapes kept).
    fn literals(text: &str) -> Vec<String> {
        let bytes = text.as_bytes();
        let mut out = Vec::new();
        for marker in ["t!(\"", "tf!(\"", "n(\""] {
            let mut from = 0;
            while let Some(i) = text[from..].find(marker) {
                let start = from + i;
                from = start + marker.len();
                // A whole word: `t!(` but not `print!(`; `n(` but not `open(`.
                if start > 0 && (bytes[start - 1].is_ascii_alphanumeric() || bytes[start - 1] == b'_') {
                    continue;
                }
                let mut j = from;
                let mut escaped = false;
                while j < bytes.len() {
                    match bytes[j] {
                        b'\\' if !escaped => escaped = true,
                        b'"' if !escaped => break,
                        _ => escaped = false,
                    }
                    j += 1;
                }
                out.push(text[from..j].to_string());
                from = j;
            }
        }
        out
    }

    fn unescape(s: &str) -> String {
        s.replace("\\\"", "\"").replace("\\n", "\n").replace("\\\\", "\\")
    }

    #[test]
    fn the_string_list_is_current() {
        let found = wrapped_in_source();
        let listed: Vec<String> = UI_STRINGS.iter().map(|s| s.to_string()).collect();
        let found_plain: Vec<String> = found.iter().map(|s| unescape(s)).collect();
        if found_plain != listed {
            if std::env::var_os("XC_UPDATE_STRINGS").is_some() {
                let mut file = String::from("//! Every interface text wrapped in `t!`, `tf!` or `n`, for translation\n//! templates and checks. Generated: run the tests with XC_UPDATE_STRINGS=1.\n\npub const UI_STRINGS: &[&str] = &[\n");
                for s in &found {
                    file.push_str(&format!("    \"{s}\",\n"));
                }
                file.push_str("];\n");
                std::fs::write(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/i18n/ui_strings.rs"), file).unwrap();
            } else {
                panic!("src/i18n/ui_strings.rs is out of date: run the tests with XC_UPDATE_STRINGS=1");
            }
        }
    }

    /// Every character of the interface's texts, English and German, has a
    /// glyph in the fonts the app installs: none shows as an empty box.
    #[test]
    fn every_text_can_be_drawn() {
        use eframe::egui;
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/xc.core/locales/de.toml");
        let de: LocaleDef = toml::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let ctx = egui::Context::default();
        crate::ui::fonts::install(&ctx);
        let mut out = ctx.run_ui(egui::RawInput::default(), |_| {});
        out.textures_delta.clear();
        // Plus symbols the app draws as text without translating them (the unsaved mark in the title).
        let texts = UI_STRINGS.iter().map(|s| s.to_string()).chain(de.strings.values().cloned()).chain(["• ".to_string()]);
        let mut missing = std::collections::BTreeMap::<char, String>::new();
        for text in texts {
            for c in text.chars().filter(|c| !c.is_control() && !c.is_whitespace()) {
                if !ctx.fonts_mut(|f| f.has_glyph(&egui::FontId::proportional(14.0), c)) {
                    missing.entry(c).or_insert(text.clone());
                }
            }
        }
        let list: Vec<String> = missing.iter().map(|(c, t)| format!("{c:?} (U+{:04X}) in {t:?}", *c as u32)).collect();
        assert!(missing.is_empty(), "no glyph for:
{}", list.join("
"));
    }

    #[test]
    fn german_translates_everything() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/xc.core/locales/de.toml");
        let de: LocaleDef = toml::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let missing: Vec<&str> = UI_STRINGS.iter().copied().filter(|s| de.strings.get(*s).is_none_or(|v| v.trim().is_empty())).collect();
        assert!(missing.is_empty(), "German is missing {} texts:\n{}", missing.len(), missing.join("\n"));
        // Placeholders survive translation.
        for (en, de_text) in &de.strings {
            for part in en.split('{').skip(1) {
                if let Some(name) = part.split('}').next().filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')) {
                    assert!(de_text.contains(&format!("{{{name}}}")), "{en:?} → {de_text:?} lost {{{name}}}");
                }
            }
        }
    }

    fn starter_strings(ed: &crate::editor::Editor) -> Vec<String> {
        crate::pages::new_project::templates(ed.examples_dir.as_deref(), &ed.reg)
            .into_iter()
            .flat_map(|s| [s.name, s.description])
            .collect()
    }

    /// Every interface text, the Build Modes' and starters' ones included,
    /// has German, and German has nothing the app no longer shows.
    #[test]
    fn german_covers_the_build_modes() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut ed = crate::editor::Editor::new(vec![root.join("plugins")], None).unwrap();
        ed.examples_dir = Some(root.join("examples"));
        let extra = starter_strings(&ed);
        let full: LocaleDef = toml::from_str(&template(&ed.reg, &extra, "de", "Deutsch", "German")).unwrap();
        let strings: Vec<&String> = full.strings.iter().filter(|(_, v)| v.trim().is_empty()).map(|(k, _)| k).collect();
        assert!(strings.is_empty(), "German is missing texts: {strings:?}");
        // And nothing it translates is gone from the app.
        let fresh: LocaleDef = toml::from_str(&template(&ed.reg, &extra, "xx", "Test", "Test")).unwrap();
        let path = root.join("plugins/xc.core/locales/de.toml");
        let de: LocaleDef = toml::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let gone: Vec<&String> = de.strings.keys().filter(|k| !fresh.strings.contains_key(*k)).collect();
        assert!(gone.is_empty(), "de.toml translates texts the app no longer has: {gone:?}");
    }

    #[test]
    fn switching_language_and_back() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let ed = crate::editor::Editor::new(vec![root.join("plugins")], None).unwrap();
        assert!(languages(&ed.reg).iter().any(|(c, n)| c == "de" && n == "Deutsch"));
        set_language(&ed.reg, "de");
        assert_eq!(t("Save and close"), "Speichern und schließen");
        assert_eq!(tf("{count} to fix", &[("count", &3)]), "3 zu beheben");
        assert_eq!(ed.reg.block("core.math").unwrap().name, "Math", "blocks stay as they are written");
        // Other test threads stay on English while this thread switches locales.
        assert_eq!(std::thread::spawn(|| t("Save and close")).join().unwrap(), "Save and close");
        set_language(&ed.reg, ENGLISH);
        assert_eq!(t("Save and close"), "Save and close");
    }

    /// Writes a full template for `XC_TEMPLATE_CODE` (default `de`) to `XC_TEMPLATE_OUT`:
    /// `XC_TEMPLATE_OUT=de.toml cargo test -p circuit-editor write_template -- --ignored`
    #[test]
    #[ignore]
    fn write_template() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let ed = crate::editor::Editor::new(vec![root.join("plugins")], None).unwrap();
        let code = std::env::var("XC_TEMPLATE_CODE").unwrap_or_else(|_| "de".into());
        let out = std::env::var("XC_TEMPLATE_OUT").expect("XC_TEMPLATE_OUT");
        let extra = starter_strings(&ed);
        std::fs::write(out, template(&ed.reg, &extra, &code, "", "")).unwrap();
    }

    #[test]
    fn templates_list_everything_and_keep_existing_entries() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let ed = crate::editor::Editor::new(vec![root.join("plugins")], None).unwrap();
        let extra = starter_strings(&ed);
        let fresh: LocaleDef = toml::from_str(&template(&ed.reg, &extra, "fr", "Français", "French")).unwrap();
        assert_eq!(fresh.meta.code, "fr");
        assert!(fresh.strings.len() >= UI_STRINGS.len(), "every interface text is listed");
        assert!(fresh.strings.values().all(String::is_empty));
        let german: LocaleDef = toml::from_str(&template(&ed.reg, &extra, "de", "Deutsch", "German")).unwrap();
        assert_eq!(german.strings["Save and close"], "Speichern und schließen", "extending a language starts from what it has");

        let dir = std::env::temp_dir().join(format!("xc-translation-{}", std::process::id()));
        let file = create_translation(&dir, &ed.reg, &extra, "fr", "Français", "French").unwrap();
        assert!(file.ends_with("translation-fr/locales/fr.toml"));
        assert!(dir.join("translation-fr/plugin.toml").is_file());
        assert!(create_translation(&dir, &ed.reg, &extra, "../x", "", "").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}
