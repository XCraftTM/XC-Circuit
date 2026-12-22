//! The `embed` field type: a Discord-style preview (drawn inside blocks and in the
//! builder) and the Embed Builder dialog.


use eframe::egui::{self, Color32, FontId, Painter, Pos2, Rect, RichText, ScrollArea, Stroke, Ui, pos2, vec2};
use serde_json::Value;

use circuit_schemas::embed::{
    EmbedParseError, MAX_AUTHOR, MAX_DESCRIPTION, MAX_FIELD_NAME, MAX_FIELD_VALUE, MAX_FIELDS,
    MAX_FOOTER, MAX_TITLE, MAX_TOTAL,
};
pub use circuit_schemas::embed::{EmbedData, EmbedField, FooterData, NameIcon};

use crate::builders::json_view::{self, JsonText};
use crate::builders::markdown::{Kind, Marked};
use crate::editor::Editor;
use crate::ui::dialog::{self, Part};
use crate::ui::kit;
use crate::ui::theme::{Theme, hex_color};

/// Localized parse wrapper around [`EmbedData::from_discord`].
pub fn from_discord_localized(v: &Value) -> Result<EmbedData, String> {
    EmbedData::from_discord(v).map_err(|err| match err {
        EmbedParseError::NoEmbeds => t!("the message has no embeds").to_string(),
        EmbedParseError::NotAnObject => t!("paste an embed object { … }").to_string(),
    })
}

/// Everything Discord would refuse the embed for.
pub fn problems(e: &EmbedData) -> Vec<String> {
    use crate::builders::{fixed_len, too_long, web_address_ok};
    let mut out = Vec::new();
    let mut over = |text: &str, max: usize, what: &str| {
        if too_long(text, max) {
            out.push(tf!("{what} has {count} characters: Discord allows {max}.", what = what, count = fixed_len(text), max = max));
        }
    };
    over(&e.title, MAX_TITLE, t!("The title"));
    over(&e.description, MAX_DESCRIPTION, t!("The description"));
    if let Some(a) = &e.author {
        over(&a.name, MAX_AUTHOR, t!("The author's name"));
    }
    if let Some(f) = &e.footer {
        over(&f.text, MAX_FOOTER, t!("The footer"));
    }
    for (i, f) in e.fields.iter().enumerate() {
        let n = i + 1;
        if too_long(&f.name, MAX_FIELD_NAME) {
            out.push(tf!("Field {n}'s name has {count} characters: Discord allows {max}.", n = n, count = fixed_len(&f.name), max = MAX_FIELD_NAME));
        }
        if too_long(&f.value, MAX_FIELD_VALUE) {
            out.push(tf!("Field {n}'s value has {count} characters: Discord allows {max}.", n = n, count = fixed_len(&f.value), max = MAX_FIELD_VALUE));
        }
    }
    if e.fields.len() > MAX_FIELDS {
        out.push(tf!("{count} fields: Discord allows {max}.", count = e.fields.len(), max = MAX_FIELDS));
    }
    let total: usize = [e.title.as_str(), &e.description, e.author.as_ref().map_or("", |a| a.name.as_str()), e.footer.as_ref().map_or("", |f| f.text.as_str())]
        .iter()
        .map(|s| fixed_len(s))
        .sum::<usize>()
        + e.fields.iter().map(|f| fixed_len(&f.name) + fixed_len(&f.value)).sum::<usize>();
    if total > MAX_TOTAL {
        out.push(tf!("{count} characters in all: Discord allows {max} in an embed.", count = total, max = MAX_TOTAL));
    }
    let links = [
        (e.url.as_str(), t!("The title's link")),
        (e.image.as_str(), t!("The image")),
        (e.thumbnail.as_str(), t!("The thumbnail")),
        (e.author.as_ref().map_or("", |a| a.icon.as_str()), t!("The author's icon")),
        (e.author.as_ref().map_or("", |a| a.url.as_str()), t!("The author's link")),
        (e.footer.as_ref().map_or("", |f| f.icon.as_str()), t!("The footer's icon")),
    ];
    for (link, what) in links {
        if !web_address_ok(link) {
            out.push(tf!("{what} must be a web address starting with https:// (or attachment://).", what = what));
        }
    }
    if let Some(a) = &e.author
        && a.name.trim().is_empty()
        && (!a.icon.trim().is_empty() || !a.url.trim().is_empty())
    {
        out.push(t!("Author icon URL needs an Author name to show in Discord.").into());
    }
    if let Some(f) = &e.footer
        && f.text.trim().is_empty()
        && !f.icon.trim().is_empty()
    {
        out.push(t!("Footer icon URL needs Footer text to show in Discord.").into());
    }
    // Discord refuses an embed with nothing to show.
    let empty = [e.title.as_str(), &e.description, &e.image, &e.thumbnail, &e.fields_from, e.author.as_ref().map_or("", |a| a.name.as_str()), e.footer.as_ref().map_or("", |f| f.text.as_str())].iter().all(|s| s.trim().is_empty())
        && e.fields.iter().all(|f| f.name.trim().is_empty() && f.value.trim().is_empty());
    if empty {
        out.push(t!("The embed is empty: give it a title, a description, a field or a picture.").into());
    }
    out.dedup();
    out
}

// Discord's own colors, so the preview looks like the real thing in every theme.
const BG: Color32 = Color32::from_rgb(0x2B, 0x2D, 0x31);
const TEXT: Color32 = Color32::from_rgb(0xDB, 0xDE, 0xE1);
const STRONG: Color32 = Color32::from_rgb(0xF2, 0xF3, 0xF5);
const MUTED: Color32 = Color32::from_rgb(0x94, 0x9B, 0xA4);
const LINK: Color32 = Color32::from_rgb(0x00, 0xA8, 0xFC);

/// A laid-out embed: galleys at offsets from the card's top-left corner.
pub struct EmbedLayout {
    /// How wide the card is: as wide as its content, up to what it was given.
    pub width: f32,
    pub height: f32,
    pub bar: Color32,
    pieces: Vec<(Pos2, Marked)>,
    image_slot: Option<Rect>,
    thumb_slot: Option<Rect>,
    author_icon_slot: Option<Rect>,
    footer_icon_slot: Option<Rect>,
}

/// Discord's widest embed, in points (at 100%).
pub const MAX_WIDTH: f32 = 516.0;

/// Lays out an embed as Discord does: as wide as its content needs (its
/// longest line, its fields side by side, a picture), up to `width` and
/// Discord's own [`MAX_WIDTH`]. `max_desc_lines` shortens long descriptions
/// (blocks use 4).
pub fn layout(painter: &Painter, e: &EmbedData, width: f32, max_desc_lines: Option<usize>, scale: f32) -> EmbedLayout {
    let max = width.min(MAX_WIDTH * scale);
    // Laid out without wrapping first, to see how wide it wants to be.
    let first = layout_at(painter, e, 10_000.0, max_desc_lines, scale);
    let wanted = first.natural.clamp((120.0 * scale).min(max), max);
    // When nothing wrapped and no thumbnail/image/inline-field columns depend on
    // the card width, reuse the first pass directly instead of laying out twice.
    let width_dependent = !e.thumbnail.trim().is_empty() || !e.image.trim().is_empty() || e.fields.iter().any(|f| f.inline);
    if !width_dependent && first.natural <= max + 0.5 {
        let mut out = first.layout;
        out.width = wanted;
        return out;
    }
    layout_at(painter, e, wanted, max_desc_lines, scale).layout
}

fn layout_at(painter: &Painter, e: &EmbedData, width: f32, max_desc_lines: Option<usize>, scale: f32) -> Laid {
    let pad = 12.0 * scale;
    let thumb = if e.thumbnail.trim().is_empty() { 0.0 } else { 64.0 * scale };
    let inner = (width - pad * 2.0 - 4.0 - if thumb > 0.0 { thumb + 12.0 * scale } else { 0.0 }).max(40.0);
    let mut y = pad;
    let mut pieces = Vec::new();
    // Discord's markdown where Discord reads it (None: plain, as in the author and footer).
    let marked = |s: &str, md: Option<Kind>, size: f32, color: Color32, wrap: f32| match md {
        Some(kind) => crate::builders::markdown::layout(painter, s, kind, size * scale, color, wrap),
        // The author is bold in Discord (it comes in STRONG), the footer not.
        None => {
            let font = if color == STRONG { crate::ui::fonts::bold(size * scale) } else { FontId::proportional(size * scale) };
            Marked::plain(painter.layout_job(crate::ui::fonts::usable(painter.ctx(), crate::ui::chips::job(s, font, color, wrap))))
        }
    };
    #[allow(clippy::too_many_arguments)]
    // The right edge of its widest line, for `natural`.
    let mut right: f32 = 0.0;
    let text = |pieces: &mut Vec<(Pos2, Marked)>, right: &mut f32, s: &str, md: Option<Kind>, size: f32, color: Color32, wrap: f32, y: &mut f32, x: f32, gap: f32| {
        if s.trim().is_empty() {
            return;
        }
        let m = marked(s, md, size, color, wrap);
        *right = right.max(x + m.size().x);
        *y += m.size().y + gap * scale;
        pieces.push((pos2(x, *y - m.size().y - gap * scale), m));
    };
    let x0 = pad + 4.0;
    let mut author_icon_slot = None;
    if let Some(a) = &e.author
        && !a.name.trim().is_empty()
    {
        if !a.icon.trim().is_empty() {
            let sz = 18.0 * scale;
            let row_y = y;
            let gap = 6.0 * scale;
            let m = marked(&a.name, None, 12.0, STRONG, (inner - sz - gap).max(20.0));
            let row_h = m.size().y.max(sz);
            author_icon_slot = Some(Rect::from_min_size(pos2(x0, row_y + (row_h - sz) * 0.5), vec2(sz, sz)));
            right = right.max(x0 + sz + gap + m.size().x);
            pieces.push((pos2(x0 + sz + gap, row_y + (row_h - m.size().y) * 0.5), m));
            y += row_h + 6.0 * scale;
        } else {
            text(&mut pieces, &mut right, &a.name, None, 12.0, STRONG, inner, &mut y, x0, 6.0);
        }
    }
    let title_color = if e.url.trim().is_empty() { STRONG } else { LINK };
    text(&mut pieces, &mut right, &e.title, Some(Kind::Inline), 14.5, title_color, inner, &mut y, x0, 6.0);
    let mut desc = e.description.clone();
    if let Some(max) = max_desc_lines {
        let lines: Vec<&str> = desc.lines().collect();
        if lines.len() > max {
            desc = format!("{}\n…", lines[..max].join("\n"));
        }
        if desc.chars().count() > max * 60 {
            desc = desc.chars().take(max * 60).collect::<String>() + "…";
        }
    }
    text(&mut pieces, &mut right, &desc, Some(Kind::Full), 12.5, TEXT, inner, &mut y, x0, 8.0);

    // Fields: inline ones share a row, up to three.
    let mut row: Vec<&EmbedField> = Vec::new();
    let flush = |row: &mut Vec<&EmbedField>, y: &mut f32, pieces: &mut Vec<(Pos2, Marked)>, right: &mut f32| {
        if row.is_empty() {
            return;
        }
        let col_w = inner / row.len() as f32;
        let mut tallest: f32 = 0.0;
        let mut widest: f32 = 0.0;
        for (i, f) in row.iter().enumerate() {
            let x = x0 + col_w * i as f32;
            let n = marked(&f.name, Some(Kind::Inline), 12.0, STRONG, col_w - 8.0);
            let v = marked(&f.value, Some(Kind::Full), 12.0, TEXT, col_w - 8.0);
            let h = n.size().y + 2.0 + v.size().y;
            widest = widest.max(n.size().x).max(v.size().x);
            let name_h = n.size().y;
            pieces.push((pos2(x, *y), n));
            pieces.push((pos2(x, *y + name_h + 2.0), v));
            tallest = tallest.max(h);
        }
        *y += tallest + 8.0 * scale;
        // Side by side, its columns as wide as the widest of them.
        *right = right.max(x0 + row.len() as f32 * (widest + 8.0));
        row.clear();
    };
    for f in &e.fields {
        if !f.inline || row.len() == 3 {
            flush(&mut row, &mut y, &mut pieces, &mut right);
        }
        row.push(f);
        if !f.inline {
            flush(&mut row, &mut y, &mut pieces, &mut right);
        }
    }
    flush(&mut row, &mut y, &mut pieces, &mut right);
    if !e.fields_from.trim().is_empty() {
        let heading = marked(t!("Dynamic fields"), None, 11.5, STRONG, inner);
        let src = marked(&tf!("From {source}", source = e.fields_from.trim()), None, 11.5, MUTED, inner);
        let h_h = heading.size().y;
        let s_h = src.size().y;
        right = right.max(x0 + heading.size().x.max(src.size().x));
        pieces.push((pos2(x0, y), heading));
        pieces.push((pos2(x0, y + h_h + 2.0), src));
        y += h_h + 2.0 + s_h + 8.0 * scale;
    }

    let image_slot = (!e.image.trim().is_empty()).then(|| {
        let r = Rect::from_min_size(pos2(x0, y), vec2(inner, 90.0 * scale));
        y += 90.0 * scale + 8.0 * scale;
        r
    });
    let footer = match (&e.footer, e.timestamp || !e.time.is_empty()) {
        (Some(f), true) if !f.text.is_empty() => format!("{} · Today at 12:00", f.text),
        (Some(f), _) => f.text.clone(),
        (None, true) => "Today at 12:00".into(),
        (None, false) => String::new(),
    };
    let mut footer_icon_slot = None;
    let has_footer_icon = e.footer.as_ref().is_some_and(|f| !f.text.trim().is_empty() && !f.icon.trim().is_empty());
    if has_footer_icon && !footer.trim().is_empty() {
        let sz = 16.0 * scale;
        let row_y = y;
        let gap = 6.0 * scale;
        let m = marked(&footer, None, 11.0, MUTED, (inner - sz - gap).max(20.0));
        let row_h = m.size().y.max(sz);
        footer_icon_slot = Some(Rect::from_min_size(pos2(x0, row_y + (row_h - sz) * 0.5), vec2(sz, sz)));
        right = right.max(x0 + sz + gap + m.size().x);
        pieces.push((pos2(x0 + sz + gap, row_y + (row_h - m.size().y) * 0.5), m));
        y += row_h;
    } else {
        text(&mut pieces, &mut right, &footer, None, 11.0, MUTED, inner, &mut y, x0, 0.0);
    }
    let thumb_slot = (thumb > 0.0).then(|| Rect::from_min_size(pos2(width - pad - thumb, pad), vec2(thumb, thumb)));
    let height = (y + pad).max(pad * 2.0 + thumb).max(36.0 * scale);
    let bar = hex_color(&e.color).unwrap_or(Color32::from_rgb(0x1E, 0x1F, 0x22));
    // As wide as its widest line, its thumbnail beside it, and a picture
    // (Discord shows those up to 400 wide) below.
    let mut natural = right + pad + if thumb > 0.0 { thumb + 12.0 * scale } else { 0.0 };
    if image_slot.is_some() {
        natural = natural.max(x0 + 400.0 * scale + pad);
    }
    Laid { natural, layout: EmbedLayout { width, height, bar, pieces, image_slot, thumb_slot, author_icon_slot, footer_icon_slot } }
}

/// A layout, and the width its content would like.
struct Laid {
    natural: f32,
    layout: EmbedLayout,
}

impl std::ops::Deref for Laid {
    type Target = EmbedLayout;
    fn deref(&self) -> &EmbedLayout {
        &self.layout
    }
}

pub fn paint(painter: &Painter, at: Pos2, l: &EmbedLayout) {
    let card = Rect::from_min_size(at, vec2(l.width, l.height));
    painter.rect_filled(card, 4.0, BG);
    painter.rect_filled(Rect::from_min_size(at, vec2(4.0, l.height)), egui::CornerRadius { nw: 4, sw: 4, ne: 0, se: 0 }, l.bar);
    for slot in [l.image_slot, l.thumb_slot].into_iter().flatten() {
        let r = slot.translate(at.to_vec2());
        painter.rect(r, 4.0, Color32::from_rgb(0x1E, 0x1F, 0x22), Stroke::new(1.0, Color32::from_rgb(0x3F, 0x41, 0x47)), egui::StrokeKind::Inside);
        painter.text(r.center(), egui::Align2::CENTER_CENTER, "image", FontId::proportional(11.0), MUTED);
    }
    for slot in [l.author_icon_slot, l.footer_icon_slot].into_iter().flatten() {
        let r = slot.translate(at.to_vec2());
        let rad = r.width().min(r.height()) * 0.5;
        painter.circle(r.center(), rad, Color32::from_rgb(0x1E, 0x1F, 0x22), Stroke::new(1.0, Color32::from_rgb(0x4E, 0x50, 0x58)));
        painter.circle_filled(r.center(), (rad * 0.35).max(2.0), MUTED);
    }
    for (p, m) in &l.pieces {
        m.paint(painter, at + p.to_vec2());
    }
}

/// An open Embed Builder: which field it edits and the draft.
pub struct EmbedEdit {
    pub ws: String,
    pub node: String,
    pub key: String,
    pub draft: EmbedData,
    /// The draft as JSON, while switched to JSON.
    pub json: Option<JsonText>,
    /// "A set time" was picked for the timestamp and no time typed yet.
    pub set_time: bool,
    /// Its number: which tab it's in (see `super::next_id`).
    pub id: u64,
    /// Normalized project value last synced with (for incoming 3-way merge & live sync).
    pub(crate) seen: Value,
    /// When the draft was last pushed live to the project during a live session.
    last_sync: Option<std::time::Instant>,
    /// True if the block or workspace was removed externally while this builder is open.
    missing: bool,
}

impl super::Draft for EmbedEdit {
    fn id(&self) -> u64 {
        self.id
    }
    fn field(&self) -> (&str, &str, &str) {
        (&self.ws, &self.node, &self.key)
    }
}

impl EmbedEdit {
    pub fn new(ws: &str, node: &str, key: &str, value: &Value) -> EmbedEdit {
        let draft = EmbedData::from_value(value);
        let seen = draft.to_value();
        EmbedEdit { ws: ws.into(), node: node.into(), key: key.into(), draft, json: None, set_time: false, id: super::next_id(), seen, last_sync: None, missing: false }
    }
}

/// Syncs incoming project changes (e.g. from a live session peer, undo/redo, or MCP)
/// into an open Embed Builder using a 3-way merge so concurrent edits don't overwrite each other.
pub fn follow_project(ed: &mut Editor, id: u64) {
    let Some((ws, node, key)) = ed.builders.get_embed(id).map(|e| (e.ws.clone(), e.node.clone(), e.key.clone())) else { return };
    let remote = ed.workspace(&ws).and_then(|w| w.nodes.get(&node)).map(|n| EmbedData::from_value(n.values.get(&key).unwrap_or(&Value::Null)).to_value());
    let Some(edit) = ed.builders.get_embed_mut(id) else { return };
    let Some(proj) = remote else {
        edit.missing = true;
        return;
    };
    edit.missing = false;
    if proj == edit.seen {
        return;
    }
    let local = edit.draft.to_value();
    let merged = super::merge_builder_value(&edit.seen, &local, &proj);
    if merged != local {
        edit.draft = EmbedData::from_value(&merged);
        if let Some(jt) = &mut edit.json
            && jt.error.is_none()
        {
            *jt = JsonText::new(&edit.draft.to_discord());
        }
    }
    edit.seen = proj;
}

pub fn open(ed: &mut Editor, ws: &str, node: &str, key: &str) {
    let value = ed
        .workspace(ws)
        .and_then(|w| w.nodes.get(node))
        .and_then(|n| n.values.get(key).cloned())
        .unwrap_or(Value::Null);
    ed.builders.open(&mut ed.actions, super::Kind::Embed, ws, node, key, || super::BuilderDraft::embed(EmbedEdit::new(ws, node, key, &value)));
}

/// The Embed Builder tab.
pub fn tab(ui: &mut Ui, ed: &mut Editor, id: u64) {
    follow_project(ed, id);
    let Some((ws, node, key)) = ed.builders.get_embed(id).map(|e| (e.ws.clone(), e.node.clone(), e.key.clone())) else { return };
    let live_key = super::live_key(super::Kind::Embed, &ws, &node, &key);
    let in_live = ed.in_live_session();
    let can_edit = ed.live_can_edit_blocks(&ws);
    let paused = ed.live_paused;
    let peers = super::peers_in_builder(ed, &live_key);
    let icons = ed.reg.icons.clone();
    // Texts offer the values of earlier blocks after `{`, and list them on the right.
    let values = std::sync::Arc::new(ed.values_for(&ws, &node));
    crate::editor::values::set_scope(ui.ctx(), Some(values.clone()));
    let bot = ed.bot_profile.shown.clone();
    let Some(edit) = ed.builders.get_embed_mut(id) else { return };
    let theme = ed.theme.clone();
    let icon = icons.get("embed").cloned();
    let (mut apply, mut close, mut cancel, mut req_access) = (false, false, false, false);
    dialog::tab(
        ui,
        &theme,
        dialog::Spec {
            id: "embed-builder",
            title: t!("Embed Builder"),
            subtitle: Some(t!("${…} in any text holds JavaScript: type ${ for values from earlier blocks")),
            icon: icon.as_deref(),
            width: 1040.0,
        },
        |ui, part| match part {
            // Side by side when there's room; in a narrow tab the preview
            // goes on top of the form and the values to its end.
            Part::Body if ui.available_width() < SIDE_BY_SIDE => {
                req_access |= super::live_banner(ui, &theme, &icons, &peers, in_live && !can_edit, paused, edit.missing);
                kit::section(ui, &theme, t!("Preview"));
                dialog::preview_on_top(ui, "embed-preview", 0.4, |ui| preview_message(ui, &theme, &edit.draft, bot.as_ref()));
                form_column(ui, &theme, edit, Some(&values));
            }
            Part::Body => {
                req_access |= super::live_banner(ui, &theme, &icons, &peers, in_live && !can_edit, paused, edit.missing);
                let form_w = (ui.available_width() * 0.54).clamp(380.0, FORM_W);
                ui.horizontal_top(|ui| {
                    let h = dialog::remaining_height(ui, 420.0);
                    ui.allocate_ui_with_layout(vec2(form_w, h), egui::Layout::top_down(egui::Align::Min), |ui| form_column(ui, &theme, edit, None));
                    ui.add_space(14.0);
                    let right_w = ui.available_width().max(260.0);
                    ui.allocate_ui_with_layout(vec2(right_w, h), egui::Layout::top_down(egui::Align::Min), |ui| {
                        dialog::preview_and_values(ui, &theme, "embed-preview", |ui| preview_message(ui, &theme, &edit.draft, bot.as_ref()), |ui| crate::editor::values::list(ui, &theme, &values));
                    });
                });
            }
            Part::Footer => {
                let broken = edit.json.as_ref().is_some_and(|j| j.error.is_some());
                let editable = !broken && !edit.missing && can_edit;
                let pending = in_live && editable && edit.draft.to_value() != edit.seen;
                if in_live && !can_edit {
                    cancel = kit::secondary_button(ui, &theme, t!("Close")).clicked();
                } else {
                    ui.add_enabled_ui(editable, |ui| {
                        let primary = if in_live { t!("Done") } else { t!("Apply and close") };
                        if kit::primary_button(ui, &theme, primary).clicked() {
                            (apply, close) = (true, true);
                        }
                        apply |= kit::secondary_button(ui, &theme, t!("Apply")).on_hover_text(t!("Put it on the block and keep editing")).clicked();
                    });
                    if !in_live {
                        cancel = kit::secondary_button(ui, &theme, t!("Cancel")).clicked();
                    }
                }
                if broken {
                    ui.label(RichText::new(t!("Fix the JSON first")).size(12.0).color(theme.warning));
                } else {
                    super::live_footer_status(ui, &theme, in_live, can_edit, pending);
                }
            }
        },
    );
    crate::editor::values::set_scope(ui.ctx(), None);
    if req_access {
        ed.live_perm_request = Some(circuit_sync::live::PermRequest::Workspace { ws: ws.clone() });
    }
    if apply {
        let Some(edit) = ed.builders.get_embed(id) else { return };
        let (ws, node, key, value) = (edit.ws.clone(), edit.node.clone(), edit.key.clone(), edit.draft.to_value());
        if let Some(n) = ed.project.as_mut().and_then(|p| p.workspaces.get_mut(&ws)).and_then(|w| w.nodes.get_mut(&node)) {
            n.values.insert(key, value.clone());
            ed.edited = true;
            if in_live {
                ed.live_revision += 1;
            }
            if close {
                ed.builders.remove(id);
            } else if let Some(edit) = ed.builders.get_embed_mut(id) {
                edit.seen = value;
                edit.last_sync = Some(std::time::Instant::now());
            }
        } else {
            ed.log(crate::editor::Level::Error, t!("That block is no longer in the workspace, so the changes couldn't be applied."));
        }
    } else if cancel {
        ed.builders.remove(id);
    } else if in_live && can_edit {
        // Debounced live sync while editing inside a multiplayer session.
        let sync_now = ed.builders.get_embed(id).and_then(|edit| {
            let broken = edit.json.as_ref().is_some_and(|j| j.error.is_some());
            if edit.missing || broken {
                return None;
            }
            let value = edit.draft.to_value();
            if value == edit.seen {
                return None;
            }
            match edit.last_sync {
                Some(t) if t.elapsed() < super::LIVE_PUSH_DELAY => {
                    ui.ctx().request_repaint_after(super::LIVE_PUSH_DELAY.saturating_sub(t.elapsed()));
                    None
                }
                _ => Some((edit.ws.clone(), edit.node.clone(), edit.key.clone(), value)),
            }
        });
        if let Some((ws, node, key, value)) = sync_now
            && let Some(n) = ed.project.as_mut().and_then(|p| p.workspaces.get_mut(&ws)).and_then(|w| w.nodes.get_mut(&node))
        {
            n.values.insert(key, value.clone());
            ed.edited = true;
            ed.live_revision += 1;
            if let Some(edit) = ed.builders.get_embed_mut(id) {
                edit.seen = value;
                edit.last_sync = Some(std::time::Instant::now());
            }
        }
    }
}

/// The form's width beside the preview.
const FORM_W: f32 = 470.0;
/// Below this the preview goes on top of the form.
const SIDE_BY_SIDE: f32 = 760.0;

/// Builder | JSON, and the form or the JSON. `values` (the values from
/// earlier blocks) are listed at the form's end, when given.
fn form_column(ui: &mut Ui, theme: &Theme, edit: &mut EmbedEdit, values: Option<&crate::editor::values::Scope>) {
    if let Some(json) = json_view::switch(ui, theme, edit.json.is_some()) {
        if json {
            edit.json = Some(JsonText::new(&edit.draft.to_discord()));
        } else if edit.json.as_ref().is_none_or(|j| j.error.is_none()) {
            edit.json = None;
        }
    }
    ui.add_space(8.0);
    if let Some(jt) = &mut edit.json {
        let help = t!("The embed as Discord's JSON. Edit it, or paste an embed or a whole message (from an embed generator, say); it applies as soon as it is valid. \"timestamp\": \"now\" shows when it's sent.");
        if let Some(v) = json_view::editor(ui, theme, ui.scope_id().with("embed-json"), jt, help) {
            match from_discord_localized(&v) {
                Ok(e) => edit.draft = e,
                Err(e) => jt.error = Some(e),
            }
        }
        return;
    }
    // What Discord would refuse it for.
    for p in problems(&edit.draft).iter().take(4) {
        ui.label(RichText::new(format!("• {p}")).size(12.0).color(theme.warning));
    }
    ScrollArea::vertical().id_salt("embed-form").max_height(dialog::remaining_height(ui, 300.0)).auto_shrink([false, false]).show(ui, |ui| {
        ui.set_width(ui.available_width() - 18.0);
        form(ui, theme, &mut edit.draft, &mut edit.set_time);
        if let Some(values) = values {
            ui.add_space(12.0);
            if dialog::values_heading(ui, theme) {
                crate::editor::values::list(ui, theme, values);
            }
        }
    });
}

/// `set_time`: "A set time" is picked for the timestamp while its box is
/// still empty. Kept with the builder that is open, not for all embeds: it
/// used to carry over to the next embed opened, whose "When it's sent" then
/// showed as a set time and was lost.
fn form(ui: &mut Ui, theme: &Theme, e: &mut EmbedData, set_time: &mut bool) {
    let heading = kit::section(ui, theme, t!("Color")).id;
    ui.horizontal(|ui| {
        // A colour, or ${…} for one from the bot or an input.
        if e.color.trim().is_empty() {
            e.color = "#00D8F0".into();
        }
        let id = ui.scope_id().with("embed-color");
        kit::labelled(ui, heading, |ui| crate::builders::color::color_or_text(ui, theme, id, &mut e.color, 200.0));
        for preset in ["#00D8F0", "#3DFF6E", "#5865F2", "#FEE75C", "#ED4245", "#EB459E"] {
            let col = hex_color(preset).unwrap();
            let (r, resp) = ui.allocate_exact_size(vec2(20.0, 20.0), egui::Sense::click());
            kit::describe_selected(&resp, egui::Role::RadioButton, e.color.eq_ignore_ascii_case(preset), preset);
            ui.painter().rect_filled(r, 5.0, col);
            if e.color.eq_ignore_ascii_case(preset) {
                ui.painter().rect_stroke(r.expand(2.0), 6.0, Stroke::new(2.0, theme.text), egui::StrokeKind::Outside);
            }
            if resp.clicked() {
                e.color = preset.into();
            }
        }
    });
    ui.add_space(10.0);

    kit::section(ui, theme, t!("Author"));
    let author = e.author.get_or_insert_with(NameIcon::default);
    two(ui, theme, (t!("Name"), &mut author.name, "${user}"), (t!("Icon URL"), &mut author.icon, "https://…"));
    kit::field(ui, theme, t!("Name link"), None, |ui| kit::text_input(ui, &mut author.url, "https://…", false));
    if author.name.is_empty() && author.icon.is_empty() && author.url.is_empty() {
        e.author = None;
    }

    kit::section(ui, theme, t!("Body"));
    kit::field(ui, theme, t!("Title"), None, |ui| kit::text_input(ui, &mut e.title, t!("Rank of ${user}"), false));
    kit::field(ui, theme, t!("Title link"), None, |ui| kit::text_input(ui, &mut e.url, "https://…", false));
    kit::field(ui, theme, t!("Description"), Some(t!("Markdown works: **bold**, *italic*, `code`. Drag the corner to make the box taller.")), |ui| {
        ui.add(crate::ui::kit::TextArea::new("embed-description", &mut e.description).hint(t!("You have **${xp} XP**…")).rows(5))
    });

    kit::section(ui, theme, &tf!("Fields · {count} of 25", count = e.fields.len()));
    let mut remove = None;
    let mut swap = None;
    let count = e.fields.len();
    // Every row gets the same width, measured once: sizing each row from what is
    // left after the previous one made every row a little wider than the last.
    let inner_w = ui.available_width() - 2.0 * 10.0 - 2.0;
    for (i, f) in e.fields.iter_mut().enumerate() {
        egui::Frame::new().fill(theme.panel_header).stroke(Stroke::new(1.0, theme.line)).corner_radius(8).inner_margin(10).show(ui, |ui| {
            ui.set_width(inner_w);
            ui.add(crate::ui::kit::TextLine::new(&mut f.name).hint(t!("Name")).width(inner_w));
            ui.add_space(6.0);
            ui.add(crate::ui::kit::TextArea::new(("embed-field-value", i), &mut f.value).hint(t!("Value")).rows(2).min_rows(2));
            ui.add_space(4.0);
            // The switch and buttons below, so the texts get the whole width.
            ui.horizontal(|ui| {
                ui.set_min_height(crate::ui::kit::input_height(ui));
                let name = ui.label(RichText::new(t!("Inline")).size(12.0).color(theme.text_muted)).id;
                kit::labelled(ui, name, |ui| crate::ui::kit::toggle(ui, &mut f.inline, theme)).on_hover_text(t!("Inline: share a row with other inline fields"));
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if kit::danger_button(ui, theme, t!("Remove")).clicked() {
                        remove = Some(i);
                    }
                    if ui.add_enabled_ui(i + 1 < count, |ui| kit::button(ui, theme, t!("Down"))).inner.clicked() {
                        swap = Some((i, i + 1));
                    }
                    if ui.add_enabled_ui(i > 0, |ui| kit::button(ui, theme, t!("Up"))).inner.clicked() {
                        swap = Some((i, i - 1));
                    }
                });
            });
        });
        ui.add_space(6.0);
    }
    if let Some((a, b)) = swap {
        e.fields.swap(a, b);
    }
    if let Some(i) = remove {
        e.fields.remove(i);
    }
    if e.fields.len() < 25 && kit::secondary_button(ui, theme, t!("+ Add field")).clicked() {
        e.fields.push(EmbedField { inline: true, ..Default::default() });
    }
    ui.add_space(6.0);
    kit::field(
        ui,
        theme,
        t!("More fields from a list"),
        Some(t!("Optional: ${items} with { name, value, inline } objects or \"Name | Value\" texts.")),
        |ui| kit::text_input(ui, &mut e.fields_from, "${fields}", false),
    );
    ui.add_space(12.0);

    kit::section(ui, theme, t!("Images"));
    two(ui, theme, (t!("Image URL"), &mut e.image, "https://…"), (t!("Thumbnail URL"), &mut e.thumbnail, "https://… or ${avatar}"));

    kit::section(ui, theme, t!("Footer"));
    let footer = e.footer.get_or_insert_with(FooterData::default);
    two(ui, theme, (t!("Text"), &mut footer.text, "DemoBot"), (t!("Icon URL"), &mut footer.icon, "https://…"));
    if footer.text.is_empty() && footer.icon.is_empty() {
        e.footer = None;
    }
    let heading = kit::section(ui, theme, t!("Timestamp")).id;
    kit::labelled(ui, heading, |ui| ui.horizontal(|ui| {
        ui.set_min_height(crate::ui::kit::input_height(ui));
        // None, when it's sent, or a set time (kept in `time`).
        let mut kind = if !e.time.is_empty() || *set_time { 2 } else if e.timestamp { 1 } else { 0 };
        let labels = [t!("None"), t!("When it's sent"), t!("A set time")];
        crate::ui::kit::dropdown(ui, ui.scope_id().with("timestamp"), 160.0, labels[kind], |ui| {
            for (i, l) in labels.iter().enumerate() {
                ui.selectable_value(&mut kind, i, *l);
            }
        });
        e.timestamp = kind == 1;
        if kind != 2 {
            e.time.clear();
        }
        *set_time = kind == 2;
        if kind == 2 {
            let w = ui.available_width();
            ui.add(crate::ui::kit::TextLine::new(&mut e.time).hint("2026-12-24T18:00:00Z or ${date}").width(w));
        }
    }));
    kit::hint(ui, theme, t!("Shown next to the footer, in each reader's own time zone."));
}

fn two(ui: &mut Ui, theme: &Theme, a: (&str, &mut String, &str), b: (&str, &mut String, &str)) {
    ui.columns(2, |cols| {
        kit::field(&mut cols[0], theme, a.0, None, |ui| kit::text_input(ui, a.1, a.2, false));
        kit::field(&mut cols[1], theme, b.0, None, |ui| kit::text_input(ui, b.1, b.2, false));
    });
}

/// The embed as it appears in a Discord message, with the bot's name above it.
fn preview_message(ui: &mut Ui, theme: &Theme, e: &EmbedData, bot: Option<&crate::bot::profile::BotProfile>) {
    // Discord's chat, with room for its widest embed.
    let width = ui.available_width().min(MAX_WIDTH + 76.0);
    let painter = ui.painter().clone();
    let card_w = width - 76.0;
    let l = layout(&painter, e, card_w, None, 1.0);
    let (rect, _) = ui.allocate_exact_size(vec2(width, l.height + 70.0), egui::Sense::hover());
    painter.rect_filled(rect, 8.0, Color32::from_rgb(0x31, 0x33, 0x38));
    let avatar = rect.min + vec2(14.0, 16.0);
    crate::bot::profile::paint_avatar(ui, Rect::from_min_size(avatar, vec2(36.0, 36.0)), bot, theme.accent);
    let name = painter.text(avatar + vec2(48.0, 2.0), egui::Align2::LEFT_TOP, crate::bot::profile::name(bot), FontId::proportional(14.0), STRONG);
    painter.text(pos2(name.right() + 8.0, avatar.y + 4.0), egui::Align2::LEFT_TOP, "APP · Today at 12:00", FontId::proportional(11.0), MUTED);
    paint(&painter, rect.min + vec2(62.0, 44.0), &l);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Field values in the Embed Builder use a multi-line TextArea so Enter inserts a newline.
    #[test]
    fn embed_field_value_supports_enter_newlines() {
        use egui_kittest::kittest::Queryable;
        let theme = Theme::fallback();
        let mut embed = EmbedData { fields: vec![EmbedField { name: "Rules".into(), value: "Line 1".into(), inline: false }], ..Default::default() };
        let mut set_time = false;
        let mut h = egui_kittest::Harness::builder().with_size(vec2(520.0, 900.0)).build_ui(move |ui| {
            form(ui, &theme, &mut embed, &mut set_time);
            // Expose the live field value in AccessKit so we can assert it after typing Enter.
            ui.label(format!("FIELD_VALUE={:?}", embed.fields[0].value));
        });
        h.run_steps(2);
        let value_box = h.query_all_by_role(egui::accesskit::Role::MultilineTextInput).nth(1).expect("field value multiline text input");
        value_box.click();
        h.run_steps(2);
        h.key_press(egui::Key::End);
        h.key_press(egui::Key::Enter);
        h.run_steps(2);
        h.input_mut().events.push(egui::Event::Text("Line 2".into()));
        h.run_steps(2);
        assert!(h.query_by_label("FIELD_VALUE=\"Line 1\\nLine 2\"").is_some(), "Enter inside embed field value must insert a newline");
    }

    /// "A set time" picked in one embed's builder doesn't carry over to the
    /// next embed: its "When it's sent" stays.
    #[test]
    fn the_timestamp_belongs_to_its_embed() {
        let ctx = egui::Context::default();
        crate::ui::fonts::install(&ctx);
        let theme = Theme::fallback();
        let run = |e: &mut EmbedData, set_time: &mut bool| {
            let raw = egui::RawInput { screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), vec2(900.0, 900.0))), ..Default::default() };
            let mut out = ctx.run_ui(raw, |ui| form(ui, &theme, e, set_time));
            out.textures_delta.clear();
        };
        // One with a set time, its box emptied: still "A set time" there.
        let (mut first, mut first_set) = (EmbedData { title: "a".into(), time: "2026-12-24T18:00:00Z".into(), ..Default::default() }, false);
        run(&mut first, &mut first_set);
        first.time.clear();
        run(&mut first, &mut first_set);
        assert!(first_set && !first.timestamp);
        // The next one opened starts on its own.
        let (mut second, mut second_set) = (EmbedData { title: "b".into(), timestamp: true, ..Default::default() }, false);
        run(&mut second, &mut second_set);
        run(&mut second, &mut second_set);
        assert!(second.timestamp && !second_set && second.time.is_empty());
    }

    #[test]
    fn embeds_go_to_discord_json_and_back() {
        let e = EmbedData {
            color: "#5865F2".into(),
            title: "Rank of ${user}".into(),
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
        // A whole message from an embed generator: its first embed, with a set time.
        let message = json!({ "content": "hi", "embeds": [{ "title": "T", "color": 16711680, "timestamp": "2026-12-24T18:00:00.000Z" }] });
        let back = EmbedData::from_discord(&message).unwrap();
        assert_eq!((back.title.as_str(), back.color.as_str(), back.time.as_str(), back.timestamp), ("T", "#FF0000", "2026-12-24T18:00:00.000Z", false));
        assert!(EmbedData::from_discord(&json!([1])).is_err());
    }

    /// Discord's embed limits (from its docs): a text over one is named,
    /// `${…}` doesn't count, and so is an embed with nothing in it.
    #[test]
    fn problems_follow_discords_limits() {
        let ok = EmbedData { title: "Hi ${user.username}".into(), description: "x".repeat(4096), ..Default::default() };
        assert!(problems(&ok).is_empty(), "{:?}", problems(&ok));
        let field = |name: &str, value: &str| EmbedField { name: name.into(), value: value.into(), inline: false };
        let bad = EmbedData {
            title: "t".repeat(257),
            description: "d".repeat(4097),
            url: "example.com".into(),
            image: "${picture}".into(),
            author: Some(NameIcon { name: "a".repeat(257), icon: String::new(), url: String::new() }),
            footer: Some(FooterData { text: "f".repeat(2049), icon: String::new() }),
            fields: (0..26).map(|i| if i == 0 { field(&"n".repeat(257), &"v".repeat(1025)) } else { field("n", "v") }).collect(),
            ..Default::default()
        };
        let p = problems(&bad).join("\n");
        for want in ["The title has 257", "The description has 4097", "The author's name has 257", "The footer has 2049", "Field 1's name has 257", "Field 1's value has 1025", "26 fields", "characters in all", "The title's link must be a web address"] {
            assert!(p.contains(want), "{want} in:\n{p}");
        }
        assert!(!p.contains("The image"), "${{…}} is only known when it runs");
        assert!(problems(&EmbedData { color: "#FF0000".into(), ..Default::default() }).iter().any(|p| p.contains("empty")));
        assert!(problems(&EmbedData { fields_from: "${rows}".into(), ..Default::default() }).is_empty());
        assert!(
            problems(&EmbedData {
                title: "Hi".into(),
                author: Some(NameIcon { name: String::new(), icon: "https://example.com/a.png".into(), url: String::new() }),
                footer: Some(FooterData { text: String::new(), icon: "https://example.com/f.png".into() }),
                ..Default::default()
            })
            .len()
                == 2,
            "icon URLs without author name / footer text warn the user"
        );
    }
}
