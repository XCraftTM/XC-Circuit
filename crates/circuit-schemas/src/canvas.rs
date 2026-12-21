//! Canvas design data model (`Build Canvas` layers and `${…}` preview helper).

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct CanvasData {
    pub width: f32,
    pub height: f32,
    /// A colour, or empty for a see-through background.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub background: String,
    /// Bottom first: later layers are drawn over earlier ones.
    pub layers: Vec<Layer>,
    /// What `${…}` shows in the preview, by expression: `user.username` → `Alex`.
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    pub samples: IndexMap<String, String>,
}

impl Default for CanvasData {
    fn default() -> Self {
        CanvasData {
            width: 934.0,
            height: 282.0,
            background: "#1E1F22".into(),
            layers: Vec::new(),
            samples: IndexMap::new(),
        }
    }
}

/// One layer. Which keys matter depends on `kind`: `rect`, `circle`,
/// `image`, `text` or `bar`.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Layer {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub name: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    /// 0 to 100; none is 100.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f32>,
    #[serde(skip_serializing_if = "is_false")]
    pub hidden: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub locked: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub color: String,
    /// A second colour makes a gradient, at `angle` degrees.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub color2: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub angle: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radius: Option<f32>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub outline: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline_width: Option<f32>,
    /// Pictures: a web address, file path or `${…}`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub src: String,
    /// Pictures: `rect`, `rounded` or `circle`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub shape: String,
    /// Pictures: `cover`, `contain` or `stretch`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub fit: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub text: String,
    /// Texts: `regular`, `bold` or `mono`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub font: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f32>,
    /// Texts: `left`, `center` or `right` within the width.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub align: String,
    #[serde(skip_serializing_if = "is_false")]
    pub shadow: bool,
    /// Texts: one line, made smaller until it fits the width.
    #[serde(skip_serializing_if = "is_false")]
    pub shrink: bool,
    /// Bars: how full, out of `max`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub value: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub max: String,
    /// Bars: the colour of the empty part.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub back: String,
}

/// The five built-in layer kinds.
pub const LAYER_KINDS: [&str; 5] = ["rect", "circle", "image", "text", "bar"];

impl Layer {
    pub fn new(kind: &str, d: &CanvasData) -> Layer {
        let (w, h) = (d.width, d.height);
        let mut l = Layer { kind: kind.into(), ..Default::default() };
        match kind {
            "rect" => {
                (l.x, l.y, l.w, l.h) = (w * 0.25, h * 0.25, w * 0.5, h * 0.5);
                (l.color, l.radius) = ("#2B2D31".into(), Some(16.0));
            }
            "circle" => {
                let s = w.min(h) * 0.4;
                (l.x, l.y, l.w, l.h) = ((w - s) / 2.0, (h - s) / 2.0, s, s);
                l.color = "#00D8F0".into();
            }
            "image" => {
                let s = w.min(h) * 0.6;
                (l.x, l.y, l.w, l.h) = ((w - s) / 2.0, (h - s) / 2.0, s, s);
                (l.src, l.shape, l.fit) = (
                    "${user.displayAvatarURL({ extension: 'png', size: 256 })}".into(),
                    "circle".into(),
                    "cover".into(),
                );
            }
            "bar" => {
                (l.x, l.y, l.w, l.h) = (w * 0.1, h * 0.7, w * 0.8, 30.0);
                (l.value, l.max, l.color, l.back, l.radius) =
                    ("${xp}".into(), "100".into(), "#00D8F0".into(), "#3F4147".into(), Some(15.0));
            }
            _ => {
                (l.x, l.y, l.w, l.h) = (w * 0.1, h * 0.4, w * 0.8, 0.0);
                (l.text, l.size, l.color, l.font) =
                    ("Hello ${user.username}".into(), Some(40.0), "#FFFFFF".into(), "bold".into());
            }
        }
        l
    }
}

impl CanvasData {
    pub fn from_value(v: &Value) -> CanvasData {
        serde_json::from_value(v.clone()).unwrap_or_default()
    }

    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }

    /// Every `${…}` in the layers, in order, once each.
    pub fn expressions(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        let mut add = |s: &str| {
            for e in expressions_in(s) {
                if !out.contains(&e) {
                    out.push(e);
                }
            }
        };
        add(&self.background);
        for l in &self.layers {
            for s in [&l.text, &l.src, &l.value, &l.max, &l.color, &l.color2, &l.back, &l.outline] {
                add(s);
            }
        }
        out
    }
}

/// The expressions of the `${…}` in `s`.
pub fn expressions_in(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = s;
    while let Some(start) = rest.find("${") {
        let after = &rest[start + 2..];
        let mut depth = 0;
        let mut end = None;
        for (i, c) in after.char_indices() {
            match c {
                '{' => depth += 1,
                '}' if depth == 0 => {
                    end = Some(i);
                    break;
                }
                '}' => depth -= 1,
                _ => {}
            }
        }
        let Some(end) = end else { break };
        out.push(after[..end].trim().to_string());
        rest = &after[end + 1..];
    }
    out
}

/// `s` as the preview shows it: each `${…}` as its preview value, or else its expression.
pub fn shown(s: &str, samples: &IndexMap<String, String>) -> String {
    let mut out = String::new();
    let mut rest = s;
    for e in expressions_in(s) {
        let start = rest.find("${").unwrap_or(rest.len());
        out.push_str(&rest[..start]);
        out.push_str(samples.get(&e).map(String::as_str).filter(|v| !v.is_empty()).unwrap_or(&e));
        let after = &rest[start + 2..];
        let mut depth = 0;
        let mut cut = after.len();
        for (i, c) in after.char_indices() {
            match c {
                '{' => depth += 1,
                '}' if depth == 0 => {
                    cut = i + 1;
                    break;
                }
                '}' => depth -= 1,
                _ => {}
            }
        }
        rest = &after[cut..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn golden_canvas_roundtrip_and_expressions() {
        let mut d = CanvasData::default();
        d.layers.push(Layer::new("rect", &d));
        d.layers.push(Layer::new("text", &d));
        d.layers.push(Layer::new("bar", &d));
        d.samples.insert("user.username".into(), "Alex".into());
        assert_eq!(d.expressions(), vec!["user.username", "xp"]);
        assert_eq!(shown("Hello ${user.username} (${xp})", &d.samples), "Hello Alex (xp)");
        assert_eq!(CanvasData::from_value(&d.to_value()), d);
    }
}
