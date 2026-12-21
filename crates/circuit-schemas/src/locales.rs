//! Discord's locale codes and localized name/description payloads.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The 32 locale codes Discord supports for application commands and choices.
pub const DISCORD_LOCALE_CODES: [&str; 32] = [
    "bg", "cs", "da", "de", "el", "en-GB", "en-US", "es-ES", "es-419", "fi", "fr", "hi", "hr",
    "hu", "id", "it", "ja", "ko", "lt", "nl", "no", "pl", "pt-BR", "ro", "ru", "sv-SE", "th",
    "tr", "uk", "vi", "zh-CN", "zh-TW",
];

/// A map of Discord locale code to its translated name and description.
pub type LocaleMap = BTreeMap<String, Localized>;

/// A name (and description) in one language.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct Localized {
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub description: String,
}

/// The JSON form Discord uses: `{ "de": "…" }` from each translation's name or description.
pub fn to_discord(map: &LocaleMap, description: bool) -> Option<Value> {
    let out: Map<String, Value> = map
        .iter()
        .map(|(c, l)| (c.clone(), if description { &l.description } else { &l.name }))
        .filter(|(_, s)| !s.is_empty())
        .map(|(c, s)| (c, Value::from(s.clone())))
        .collect();
    (!out.is_empty()).then_some(Value::Object(out))
}

/// Reads Discord's `name_localizations` and `description_localizations` back.
pub fn from_discord(names: Option<&Value>, descriptions: Option<&Value>) -> LocaleMap {
    let mut out: LocaleMap = BTreeMap::new();
    for (v, is_desc) in [(names, false), (descriptions, true)] {
        for (code, text) in v.and_then(Value::as_object).into_iter().flatten() {
            let Some(text) = text.as_str() else { continue };
            let entry = out.entry(code.clone()).or_default();
            if is_desc {
                entry.description = text.into();
            } else {
                entry.name = text.into();
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn locales_roundtrip_discord_json() {
        let mut map = LocaleMap::new();
        map.insert("de".into(), Localized { name: "hilfe".into(), description: "Zeigt Hilfe".into() });
        map.insert("fr".into(), Localized { name: "aide".into(), description: String::new() });

        let names = to_discord(&map, false).unwrap();
        let descs = to_discord(&map, true).unwrap();
        assert_eq!(names, json!({ "de": "hilfe", "fr": "aide" }));
        assert_eq!(descs, json!({ "de": "Zeigt Hilfe" }));
        assert_eq!(from_discord(Some(&names), Some(&descs)), map);
    }
}
