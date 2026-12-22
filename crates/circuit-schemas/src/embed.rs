//! Discord embed data model, character limits and JSON conversions.

use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::parse_hex_rgb;

/// Discord's character and count limits for an embed.
pub const MAX_TITLE: usize = 256;
pub const MAX_DESCRIPTION: usize = 4096;
pub const MAX_FIELDS: usize = 25;
pub const MAX_FIELD_NAME: usize = 256;
pub const MAX_FIELD_VALUE: usize = 1024;
pub const MAX_FOOTER: usize = 2048;
pub const MAX_AUTHOR: usize = 256;
/// All of title, description, fields, footer and author together.
pub const MAX_TOTAL: usize = 6000;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct EmbedData {
    pub color: String,
    pub title: String,
    pub url: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<NameIcon>,
    pub fields: Vec<EmbedField>,
    /// Optional `${…}` list expression supplying additional fields at runtime.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub fields_from: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footer: Option<FooterData>,
    pub image: String,
    pub thumbnail: String,
    /// Show when the message was sent, next to the footer.
    pub timestamp: bool,
    /// A set time to show instead: a date such as `2026-12-24T18:00:00Z`, or a `${…}`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub time: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct NameIcon {
    pub name: String,
    pub icon: String,
    /// The page the author's name links to.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub url: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct FooterData {
    pub text: String,
    pub icon: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct EmbedField {
    pub name: String,
    pub value: String,
    pub inline: bool,
}

/// Why a JSON value could not be parsed as a Discord embed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EmbedParseError {
    NoEmbeds,
    NotAnObject,
}

impl fmt::Display for EmbedParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            EmbedParseError::NoEmbeds => f.write_str("the message has no embeds"),
            EmbedParseError::NotAnObject => f.write_str("paste an embed object { … }"),
        }
    }
}

impl std::error::Error for EmbedParseError {}

impl EmbedData {
    pub fn from_value(v: &Value) -> EmbedData {
        serde_json::from_value(v.clone()).unwrap_or_default()
    }

    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }

    /// The embed as Discord's JSON. "When it's sent" is written as `"timestamp": "now"`.
    pub fn to_discord(&self) -> Value {
        let mut out = Map::new();
        let mut put = |k: &str, v: Value| {
            out.insert(k.into(), v);
        };
        for (k, v) in [("title", &self.title), ("description", &self.description), ("url", &self.url)] {
            if !v.is_empty() {
                put(k, json!(v));
            }
        }
        if let Some((r, g, b)) = parse_hex_rgb(&self.color) {
            put("color", json!(((r as u32) << 16) | ((g as u32) << 8) | b as u32));
        }
        if let Some(a) = &self.author {
            let mut m = json!({ "name": a.name });
            if !a.url.is_empty() {
                m["url"] = json!(a.url);
            }
            if !a.icon.is_empty() {
                m["icon_url"] = json!(a.icon);
            }
            put("author", m);
        }
        if !self.fields.is_empty() {
            put(
                "fields",
                self.fields
                    .iter()
                    .map(|f| json!({ "name": f.name, "value": f.value, "inline": f.inline }))
                    .collect(),
            );
        }
        if !self.fields_from.is_empty() {
            put("fields_from", json!(self.fields_from));
        }
        if !self.image.is_empty() {
            put("image", json!({ "url": self.image }));
        }
        if !self.thumbnail.is_empty() {
            put("thumbnail", json!({ "url": self.thumbnail }));
        }
        if let Some(f) = &self.footer {
            let mut m = json!({ "text": f.text });
            if !f.icon.is_empty() {
                m["icon_url"] = json!(f.icon);
            }
            put("footer", m);
        }
        if !self.time.is_empty() {
            put("timestamp", json!(self.time));
        } else if self.timestamp {
            put("timestamp", json!("now"));
        }
        Value::Object(out)
    }

    /// An embed in Discord's JSON, or a whole message with `embeds` (its first one).
    pub fn from_discord(v: &Value) -> Result<EmbedData, EmbedParseError> {
        let v = match v.get("embeds").and_then(Value::as_array) {
            Some(list) => list.first().ok_or(EmbedParseError::NoEmbeds)?,
            None => v,
        };
        if !v.is_object() {
            return Err(EmbedParseError::NotAnObject);
        }
        let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let url_of = |k: &str| v.get(k).map(|i| s(i, "url")).unwrap_or_default();
        let color = match v.get("color") {
            Some(Value::Number(n)) => format!("#{:06X}", n.as_u64().unwrap_or(0) & 0xFF_FFFF),
            Some(Value::String(c)) => c.clone(),
            _ => String::new(),
        };
        let time = s(v, "timestamp");
        Ok(EmbedData {
            color,
            title: s(v, "title"),
            url: s(v, "url"),
            description: s(v, "description"),
            author: v.get("author").map(|a| NameIcon {
                name: s(a, "name"),
                icon: s(a, "icon_url"),
                url: s(a, "url"),
            }),
            fields: v
                .get("fields")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .map(|f| EmbedField {
                    name: s(f, "name"),
                    value: s(f, "value"),
                    inline: f.get("inline").and_then(Value::as_bool).unwrap_or(false),
                })
                .collect(),
            fields_from: s(v, "fields_from"),
            footer: v.get("footer").map(|f| FooterData { text: s(f, "text"), icon: s(f, "icon_url") }),
            image: url_of("image"),
            thumbnail: url_of("thumbnail"),
            timestamp: time == "now",
            time: if time == "now" { String::new() } else { time },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn golden_embed_discord_roundtrip() {
        let e = EmbedData {
            color: "#5865F2".into(),
            title: "Welcome".into(),
            url: "https://example.com".into(),
            description: "**${xp}** XP".into(),
            author: Some(NameIcon { name: "${user}".into(), icon: "${avatar}".into(), url: "https://a.example".into() }),
            fields: vec![EmbedField { name: "Level".into(), value: "${level}".into(), inline: true }],
            fields_from: String::new(),
            footer: Some(FooterData { text: "DemoBot".into(), icon: String::new() }),
            image: "https://i.example/a.png".into(),
            thumbnail: String::new(),
            timestamp: true,
            time: String::new(),
        };
        let v = e.to_discord();
        assert_eq!(v["color"], 0x5865F2);
        assert_eq!(v["author"]["icon_url"], "${avatar}");
        assert_eq!(v["timestamp"], "now");
        assert_eq!(EmbedData::from_discord(&v).unwrap(), e);
        assert_eq!(EmbedData::from_value(&e.to_value()), e);

        let message = json!({ "content": "hi", "embeds": [{ "title": "T", "color": 16711680, "timestamp": "2026-12-24T18:00:00.000Z" }] });
        let back = EmbedData::from_discord(&message).unwrap();
        assert_eq!((back.title.as_str(), back.color.as_str(), back.time.as_str(), back.timestamp), ("T", "#FF0000", "2026-12-24T18:00:00.000Z", false));
        assert_eq!(EmbedData::from_discord(&json!({ "embeds": [] })), Err(EmbedParseError::NoEmbeds));
        assert_eq!(EmbedData::from_discord(&json!([1])), Err(EmbedParseError::NotAnObject));

        let dyn_embed = EmbedData { fields_from: "${rows}".into(), ..Default::default() };
        let dv = dyn_embed.to_discord();
        assert_eq!(dv["fields_from"], "${rows}");
        assert_eq!(EmbedData::from_discord(&dv).unwrap().fields_from, "${rows}");
    }
}
