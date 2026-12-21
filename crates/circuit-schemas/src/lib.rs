//! Pure Discord and Canvas data schemas, constants and JSON conversions.
//!
//! Kept free of UI dependencies (`egui`/`eframe`) so builders, plugins, MCP
//! tools and tests share one source of truth for Discord's payload shapes.

pub mod canvas;
pub mod components;
pub mod embed;
pub mod locales;
pub mod slash;

/// The builders that edit one field of a block.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum BuilderKind {
    Embed,
    Layout,
    Modal,
    Canvas,
}

/// How many characters of `text` are sure to be sent: those outside `${…}`
/// (what a `${…}` becomes is only known when the bot runs). Discord's limits
/// are checked against this, so a text is only called too long when it is.
pub fn fixed_len(text: &str) -> usize {
    let chars: Vec<char> = text.chars().collect();
    let (mut n, mut i) = (0, 0);
    while i < chars.len() {
        if chars[i] == '$' && chars.get(i + 1) == Some(&'{') {
            // Skip to the matching }, counting nested { }.
            let mut depth = 0;
            let mut j = i + 1;
            while j < chars.len() {
                match chars[j] {
                    '{' => depth += 1,
                    '}' => {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            if j < chars.len() {
                i = j + 1;
                continue;
            }
        }
        n += 1;
        i += 1;
    }
    n
}

/// Whether `text` is sure to be over `max` characters (see [`fixed_len`]).
pub fn too_long(text: &str, max: usize) -> bool {
    fixed_len(text) > max
}

/// A web address Discord takes for a link or picture: `http(s)://`, or
/// `attachment://` for a file sent along; `${…}` is only known when it runs.
pub fn web_address_ok(text: &str) -> bool {
    let t = text.trim();
    t.is_empty()
        || t.contains("${")
        || ["http://", "https://", "attachment://"]
            .iter()
            .any(|p| t.to_ascii_lowercase().starts_with(p))
}

/// Parses `#RRGGBB` or `#RRGGBBAA` (with or without `#`) into `(r, g, b)`.
pub fn parse_hex_rgb(s: &str) -> Option<(u8, u8, u8)> {
    let h = s.trim().trim_start_matches('#');
    if h.len() != 6 && h.len() != 8 {
        return None;
    }
    let byte = |i: usize| u8::from_str_radix(h.get(i..i + 2)?, 16).ok();
    Some((byte(0)?, byte(2)?, byte(4)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placeholders_dont_count_toward_limits() {
        assert_eq!(fixed_len("Hi ${user.username}!"), 4);
        assert_eq!(fixed_len("${ {a: 1}.a } x"), 2);
        assert_eq!(fixed_len("cost: $5 {ok}"), 13);
        assert_eq!(fixed_len("open ${never"), 12);
        assert!(too_long(&"x".repeat(257), 256));
        assert!(!too_long(&format!("{}${{x}}", "x".repeat(256)), 256));
        assert!(web_address_ok("https://x.example"));
        assert!(web_address_ok("${avatar}"));
        assert!(web_address_ok("attachment://a.png"));
        assert!(web_address_ok(""));
        assert!(!web_address_ok("x.example/a.png"));
    }

    #[test]
    fn parses_hex_rgb() {
        assert_eq!(parse_hex_rgb("#5865F2"), Some((0x58, 0x65, 0xF2)));
        assert_eq!(parse_hex_rgb("5865f2ff"), Some((0x58, 0x65, 0xF2)));
        assert_eq!(parse_hex_rgb("#123"), None);
        assert_eq!(parse_hex_rgb("not-a-color"), None);
    }
}
