//! The side panels: Workspaces, Inspector, Console and Problems.

use circuit_core::graph::ACTION_IN;
use circuit_core::PinMode;
use eframe::egui::{self, Color32, Frame, Margin, RichText, ScrollArea, Ui};
use serde_json::Value;

use crate::ui::fonts;
use crate::ui::kit;
use crate::editor::{Editor, Level, node_shape};
use crate::ui::theme::with_alpha;
use crate::ui::widgets;

fn padded(ui: &mut Ui, add: impl FnOnce(&mut Ui)) {
    Frame::new().inner_margin(Margin::symmetric(12, 10)).show(ui, |ui| {
        ui.set_width(ui.available_width());
        add(ui)
    });
}

/// Something the Inspector asks for that needs the whole editor.
enum InspectorAsk {
    EmbedBuilder(String, String, String),
    LayoutBuilder(String, String, String),
    ModalBuilder(String, String, String),
    CanvasBuilder(String, String, String),
    SlashCommands,
}

pub fn inspector(ui: &mut Ui, ed: &mut Editor) {
    let mut ask = None;
    // Text boxes offer the values of earlier blocks after `{`.
    let values = ed.selected.clone().map(|(ws, node)| std::sync::Arc::new(ed.values_for(&ws, &node)));
    crate::editor::values::set_scope(ui.ctx(), values);
    inspector_body(ui, ed, &mut ask);
    crate::editor::values::set_scope(ui.ctx(), None);
    match ask {
        Some(InspectorAsk::EmbedBuilder(ws, node, key)) => crate::builders::embed::open(ed, &ws, &node, &key),
        Some(InspectorAsk::LayoutBuilder(ws, node, key)) => crate::builders::layout::open(ed, &ws, &node, &key),
        Some(InspectorAsk::ModalBuilder(ws, node, key)) => crate::builders::modal::open(ed, &ws, &node, &key),
        Some(InspectorAsk::CanvasBuilder(ws, node, key)) => crate::builders::canvas::open(ed, &ws, &node, &key),
        Some(InspectorAsk::SlashCommands) => crate::builders::slash::open(ed),
        None => {}
    }
}

fn inspector_body(ui: &mut Ui, ed: &mut Editor, ask: &mut Option<InspectorAsk>) {
    let theme = ed.theme.clone();
    let Some((ws_key, node_id)) = ed.selected.clone() else {
        padded(ui, |ui| {
            ui.label(RichText::new(t!("Select a block to see its settings.")).color(theme.text_muted));
        });
        return;
    };
    let can_edit = ed.live_can_edit_blocks(&ws_key);
    let in_live = ed.in_live_session();
    let Editor { reg, engine, project, shapes, edited, define_ctx, ui_rects, tour_parts, .. } = ed;
    let mode = project.as_ref().and_then(|p| reg.mode(&p.meta.mode));
    let Some(ws) = project.as_mut().and_then(|p| p.workspaces.get_mut(&ws_key)) else { return };
    shapes.begin();
    let Some(shape) = node_shape(reg, engine, shapes, &ws_key, ws, &node_id, define_ctx) else {
        padded(ui, |ui| {
            ui.label(RichText::new(t!("This block's plugin is not loaded.")).color(theme.error));
        });
        return;
    };
    let Some(def) = ws.nodes.get(&node_id).and_then(|n| reg.block(&n.block)).cloned() else { return };

    ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
        padded(ui, |ui| {
            ui.horizontal(|ui| {
                if let Some(path) = reg.block_icon(&def, mode) {
                    ui.add(egui::Image::from_uri(crate::editor::file_uri(&path)).tint(theme.text).fit_to_exact_size(egui::vec2(20.0, 20.0)));
                }
                ui.vertical(|ui| {
                    ui.spacing_mut().item_spacing.y = 2.0;
                    // Draw the right-aligned id badge first so a long block name truncates
                    // cleanly instead of pushing the ScrollArea wider than a narrow Inspector.
                    let row_w = ui.available_width().max(40.0);
                    let row_h = ui.text_style_height(&egui::TextStyle::Body).max(20.0);
                    ui.allocate_ui_with_layout(egui::vec2(row_w, row_h), egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        Frame::new()
                            .fill(theme.field)
                            .stroke(egui::Stroke::new(1.0, theme.line))
                            .corner_radius(kit::RADIUS_SM as u8)
                            .inner_margin(Margin::symmetric(6, 1))
                            .show(ui, |ui| {
                                ui.label(RichText::new(format!("#{node_id}")).monospace().size(10.5).color(theme.text_muted));
                            });
                        if in_live && !can_edit {
                            ui.label(RichText::new(t!("View only")).size(11.0).color(theme.warning));
                        }
                        ui.with_layout(egui::Layout::left_to_right(egui::Align::Center), |ui| {
                            ui.add(egui::Label::new(RichText::new(&def.name).font(fonts::semibold(ui.ctx(), 14.5)).color(theme.text)).truncate());
                        });
                    });
                    ui.label(RichText::new(tf!("by {author} (v{version})", author = def.author, version = def.version)).size(11.0).color(theme.text_muted));
                });
            });
            ui.add_space(4.0);
            ui.label(RichText::new(&def.description).color(theme.text_muted));
        });
        ui.separator();

        let mut toggle: Option<String> = None;
        // The options used less often are listed under More options, as on
        // the block (open here: the Inspector has room).
        let mut fields = |ui: &mut Ui, advanced: bool| {
            for (key, f) in shape.visible_fields().filter(|(_, f)| f.advanced == advanced) {
                let node = &ws.nodes[&node_id];
                let pinned = f.pin == PinMode::Only || node.pins.contains(key);
                let shown_as_pin = node.pins.contains(key);
                let source = ws.links_into(&node_id, key).next().map(|l| l.from.clone());
                let top = ui.cursor().top();
                padded(ui, |ui| {
                    ui.horizontal(|ui| {
                        let label = ui.label(RichText::new(f.label(key)).color(theme.text_muted));
                        if let Some(d) = &f.description {
                            label.on_hover_text(d);
                        }
                        if f.required {
                            ui.label(RichText::new(t!("required")).size(10.0).color(theme.warning));
                        }
                        // An advanced field that can only be connected: the chip puts its pin on the block.
                        let only_advanced = f.advanced && f.pin == PinMode::Only;
                        if can_edit && (matches!(f.pin, PinMode::Auto | PinMode::Pin) || only_advanced) && source.is_none() {
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                // The chip shows whether it's on; the fonts have no filled circle.
                                let text = t!("pin");
                                let on = if only_advanced { shown_as_pin } else { pinned };
                                let color = if on { theme.pin_color(&f.ty, reg) } else { theme.text_muted };
                                let tip = if only_advanced { t!("Show its pin on the block, to connect it") } else { t!("Switch between typing a value and connecting a pin") };
                                if kit::filter_chip(ui, &theme, text, color, on).on_hover_text(tip).clicked() {
                                    toggle = Some(key.clone());
                                }
                            });
                        }
                    });
                    if let Some(src) = &source {
                        let from = ws.nodes.get(&src.node).and_then(|n| reg.block(&n.block)).map(|d| d.name.clone()).unwrap_or_default();
                        Frame::new().fill(theme.field).corner_radius(kit::RADIUS_MD as u8).inner_margin(Margin::symmetric(8, 5)).show(ui, |ui| {
                            ui.set_width(ui.available_width());
                            ui.label(tf!("Connected to {block} ({pin})", block = from, pin = src.pin));
                        });
                    } else if pinned && f.label.as_deref().is_some_and(|l| l.starts_with("${")) {
                        // A text's {name} input: connecting it is up to you.
                        kit::hint(ui, &theme, t!("Optional: connect what goes there. Unconnected, the name is looked up in the event and earlier blocks."));
                    } else if pinned {
                        ui.label(RichText::new(tf!("Waiting for a {type} wire", type = f.ty.display(reg))).italics().color(theme.text_muted));
                    } else if f.type_name == "embed" {
                        if crate::ui::kit::button(ui, &theme, t!("Open Embed Builder")).clicked() {
                            *ask = Some(InspectorAsk::EmbedBuilder(ws_key.clone(), node_id.clone(), key.clone()));
                        }
                    } else if f.type_name == "canvas" {
                        if crate::ui::kit::button(ui, &theme, t!("Open Canvas Builder")).clicked() {
                            *ask = Some(InspectorAsk::CanvasBuilder(ws_key.clone(), node_id.clone(), key.clone()));
                        }
                    } else if f.type_name == "layout" {
                        if crate::ui::kit::button(ui, &theme, t!("Open Layout Builder")).clicked() {
                            *ask = Some(InspectorAsk::LayoutBuilder(ws_key.clone(), node_id.clone(), key.clone()));
                        }
                    } else if f.type_name == "modal" {
                        if crate::ui::kit::button(ui, &theme, t!("Open Modal Builder")).clicked() {
                            *ask = Some(InspectorAsk::ModalBuilder(ws_key.clone(), node_id.clone(), key.clone()));
                        }
                    } else {
                        let mut value = ws.nodes[&node_id].values.get(key).cloned().or_else(|| f.default.clone()).unwrap_or(Value::Null);
                        let id = ui.scope_id().with(("inspector", &node_id, key));
                        let changed = ui
                            .add_enabled_ui(can_edit, |ui| kit::called(ui, &f.label(key), |ui| widgets::value_editor(ui, id, f, &mut value, ui.available_width(), true, &theme)))
                            .inner;
                        if changed && can_edit {
                            ws.nodes.get_mut(&node_id).unwrap().values.insert(key.clone(), value);
                            *edited = true;
                        }
                        if f.templated() {
                            ui.label(RichText::new(t!("${…} holds JavaScript: type ${ for values from earlier blocks, or ${xp * 2}")).size(11.0).color(theme.text_muted));
                        }
                        if f.type_name == "slash-command-ref" && crate::ui::kit::button(ui, &theme, t!("Edit slash commands…")).clicked() {
                            *ask = Some(InspectorAsk::SlashCommands);
                        }
                    }
                });
                if *tour_parts {
                    let x = ui.max_rect().x_range();
                    ui_rects.insert(format!("field:{key}"), egui::Rect::from_x_y_ranges(x.min + 6.0..=x.max - 8.0, top + 2.0..=ui.cursor().top() - 2.0));
                }
            }
        };
        fields(ui, false);
        if shape.visible_fields().any(|(_, f)| f.advanced) {
            egui::CollapsingHeader::new(t!("More options")).default_open(true).show(ui, |ui| fields(ui, true));
        }
        if let Some(key) = toggle {
            let n = ws.nodes.get_mut(&node_id).unwrap();
            if let Some(i) = n.pins.iter().position(|p| *p == key) {
                n.pins.remove(i);
            } else {
                n.pins.push(key);
            }
            *edited = true;
        }

        if !shape.outputs.is_empty() {
            ui.separator();
            padded(ui, |ui| {
                ui.label(RichText::new(t!("Outputs")).font(fonts::semibold(ui.ctx(), 12.0)).color(theme.text_muted));
                for (k, o) in &shape.outputs {
                    ui.horizontal(|ui| {
                        let color = theme.pin_color(&o.ty, reg);
                        let (dot, _) = ui.allocate_exact_size(egui::vec2(10.0, 14.0), egui::Sense::hover());
                        ui.painter().circle_filled(dot.center(), 4.0, color);
                        let l = ui.label(o.label(k));
                        if let Some(d) = &o.description {
                            l.on_hover_text(d);
                        }
                        ui.label(RichText::new(o.ty.display(reg)).size(11.0).color(theme.text_muted));
                    });
                }
            });
        }

        ui.separator();
        padded(ui, |ui| {
            ui.horizontal(|ui| {
                if crate::ui::kit::button(ui, &theme, t!("Block source")).on_hover_text(t!("Shows the block's file in its folder")).clicked() {
                    crate::editor::show_in_folder(&def.source);
                }
                // Only a web page: a block's file says where its docs are.
                if let Some(docs) = &def.docs
                    && ui.add_enabled_ui(crate::editor::is_web_link(docs), |ui| crate::ui::kit::button(ui, &theme, t!("Docs"))).inner.on_hover_text(docs).clicked()
                {
                    crate::editor::open_link(docs);
                }
            });
        });
    });
}

/// The console's level filter, kept between sessions: None shows every line.
const CONSOLE_LEVEL_KEY: &str = "console-level";

/// A level's tag in the console and its color.
fn level_look(level: Level, theme: &crate::ui::theme::Theme) -> (&'static str, Color32) {
    match level {
        Level::Info => ("INFO ", Color32::from_rgb(0x6F, 0xA8, 0xFF)),
        Level::Success => ("DONE ", Color32::from_rgb(0x3D, 0xDC, 0x97)),
        Level::Warn => ("WARN ", theme.warning),
        Level::Error => ("ERROR", theme.error),
        Level::Mcp => ("MCP  ", Color32::from_rgb(0xB9, 0x8C, 0xFF)),
    }
}

/// The Console's text filter, kept while the app runs.
const CONSOLE_FILTER_KEY: &str = "console-filter";

/// Segmented `Local | Remote` source switcher inside the unified Console toolbar.
fn console_source_switch(ui: &mut Ui, theme: &crate::ui::theme::Theme, remote: &mut bool, server_name: &str, dot: Color32) {
    let h = kit::toolbar_height(ui);
    let r = kit::RADIUS_MD as u8;
    ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 0.0;
        for (is_remote, label, tip) in [
            (false, t!("Local"), t!("Editor, upload, Git, plugin and local bot logs").to_string()),
            (true, t!("Remote"), tf!("On the remote: {server}", server = server_name)),
        ] {
            let on = *remote == is_remote;
            let font = if on { fonts::semibold(ui.ctx(), 12.0) } else { egui::FontId::proportional(12.0) };
            let text_color = if on { theme.text } else { theme.text_muted };
            let galley = ui.painter().layout_no_wrap(label.to_string(), font, text_color);
            let dot_w = if is_remote { 12.0 } else { 0.0 };
            let w = (galley.size().x + dot_w + 20.0).max(56.0);
            let (rect, resp) = ui.allocate_exact_size(egui::vec2(w, h), egui::Sense::click());
            kit::describe_selected(&resp, egui::Role::Button, on, label);
            let fill = if on {
                with_alpha(theme.accent, 34)
            } else if resp.hovered() {
                theme.panel_header
            } else {
                theme.panel
            };
            let stroke = if on {
                egui::Stroke::new(1.0, with_alpha(theme.accent, 130))
            } else {
                egui::Stroke::new(1.0, theme.line)
            };
            let corner = if is_remote {
                egui::CornerRadius { nw: 0, sw: 0, ne: r, se: r }
            } else {
                egui::CornerRadius { nw: r, sw: r, ne: 0, se: 0 }
            };
            let p = ui.painter();
            p.rect(rect, corner, fill, stroke, egui::StrokeKind::Inside);
            let content_w = dot_w + galley.size().x;
            let mut x = rect.center().x - content_w / 2.0;
            if is_remote {
                p.circle_filled(egui::pos2(x + 3.5, rect.center().y), 3.5, dot);
                x += dot_w;
            }
            p.galley(egui::pos2(x, rect.center().y - galley.size().y / 2.0), galley, text_color);
            if resp.on_hover_text(tip).on_hover_cursor(egui::CursorIcon::PointingHand).clicked() {
                *remote = is_remote;
            }
        }
    });
}

fn toolbar_divider(ui: &mut Ui, theme: &crate::ui::theme::Theme) {
    let h = (kit::toolbar_height(ui) - 8.0).max(16.0);
    let (r, _) = ui.allocate_exact_size(egui::vec2(10.0, h), egui::Sense::hover());
    ui.painter().vline(r.center().x, r.y_range(), egui::Stroke::new(1.0, theme.line));
}

pub fn console(ui: &mut Ui, ed: &mut Editor, hosting: &mut crate::bot::hosting::HostingUi) {
    let theme = ed.theme.clone();
    let remote_badge = hosting.remote_console_badge(ed, &theme);
    if remote_badge.is_none() {
        hosting.console_remote = false;
    }

    if hosting.console_remote {
        hosting.restore_console(ed);
        let narrow = ui.available_width() < 680.0;
        let bar = Frame::new().inner_margin(Margin::symmetric(12, 8)).show(ui, |ui| {
            ui.set_width(ui.available_width());
            if narrow {
                ui.horizontal_wrapped(|ui| {
                    ui.spacing_mut().item_spacing.x = 8.0;
                    if let Some((name, dot)) = &remote_badge {
                        console_source_switch(ui, &theme, &mut hosting.console_remote, name, *dot);
                        toolbar_divider(ui, &theme);
                    }
                    if let Some(c) = &hosting.console {
                        c.status_items(ui, &theme);
                    }
                });
                if let Some(c) = &mut hosting.console {
                    ui.add_space(6.0);
                    ui.horizontal_wrapped(|ui| {
                        ui.spacing_mut().item_spacing.x = 6.0;
                        c.power_buttons(ui, &theme, false);
                    });
                }
            } else {
                ui.horizontal(|ui| {
                    ui.spacing_mut().item_spacing.x = 8.0;
                    if let Some((name, dot)) = &remote_badge {
                        console_source_switch(ui, &theme, &mut hosting.console_remote, name, *dot);
                        toolbar_divider(ui, &theme);
                    }
                    if let Some(c) = &hosting.console {
                        c.status_items(ui, &theme);
                    }
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        ui.spacing_mut().item_spacing.x = 6.0;
                        if let Some(c) = &mut hosting.console {
                            c.power_buttons(ui, &theme, true);
                        }
                    });
                });
            }
        });
        ui.painter().hline(bar.response.rect.x_range(), bar.response.rect.bottom(), egui::Stroke::new(1.0, theme.line));
        if let Some(c) = &mut hosting.console {
            c.body(ui, ed);
        }
        return;
    }

    let key = egui::Id::unique(CONSOLE_LEVEL_KEY);
    let level: Option<Level> = ui.ctx().data_mut(|d| d.get_persisted::<u8>(key)).and_then(|n| match n {
        1 => Some(Level::Info),
        2 => Some(Level::Success),
        3 => Some(Level::Warn),
        4 => Some(Level::Error),
        5 => Some(Level::Mcp),
        _ => None,
    });
    let filter_key = egui::Id::unique(CONSOLE_FILTER_KEY);
    let mut filter: String = ui.ctx().data(|d| d.get_temp(filter_key)).unwrap_or_default();
    // A toolbar row like the Stored Data panel's: optional Local | Remote switch,
    // Clear, then chips that show one level of lines, each with how many there are.
    let bar = Frame::new().inner_margin(Margin::symmetric(12, 8)).show(ui, |ui| {
        ui.set_width(ui.available_width());
        // Wrapping: in the narrow side bar the chips go on to a second line.
        ui.horizontal_wrapped(|ui| {
            if let Some((name, dot)) = &remote_badge {
                console_source_switch(ui, &theme, &mut hosting.console_remote, name, *dot);
                toolbar_divider(ui, &theme);
            }
            if crate::ui::kit::toolbar_button(ui, &theme, t!("Clear")).clicked() {
                ed.log.clear();
            }
            ui.add_space(4.0);
            ui.spacing_mut().item_spacing.x = 6.0;
            let count = |l: Level| ed.log.iter().filter(|x| x.level == l).count();
            let options = [
                (None, t!("All").to_string(), theme.text),
                (Some(Level::Info), format!("{} {}", t!("Info"), count(Level::Info)), level_look(Level::Info, &theme).1),
                (Some(Level::Success), format!("{} {}", t!("Done"), count(Level::Success)), level_look(Level::Success, &theme).1),
                (Some(Level::Warn), format!("{} {}", t!("Warnings"), count(Level::Warn)), theme.warning),
                (Some(Level::Error), format!("{} {}", t!("Errors"), count(Level::Error)), theme.error),
            ];
            // MCP: what AI agents did, shown once there is some.
            let mcp = count(Level::Mcp);
            let options = options.into_iter().chain((mcp > 0 || level == Some(Level::Mcp)).then(|| (Some(Level::Mcp), format!("MCP {mcp}"), level_look(Level::Mcp, &theme).1)));
            for (l, label, color) in options {
                if crate::ui::kit::toolbar_chip(ui, &theme, &label, color, l == level).clicked() {
                    let n: u8 = match l {
                        None => 0,
                        Some(Level::Info) => 1,
                        Some(Level::Success) => 2,
                        Some(Level::Warn) => 3,
                        Some(Level::Error) => 4,
                        Some(Level::Mcp) => 5,
                    };
                    ui.ctx().data_mut(|d| d.insert_persisted(key, n));
                }
            }
            // Only lines with this text in them.
            ui.add_space(6.0);
            let input = ui.add(crate::ui::kit::TextLine::new(&mut filter).hint(t!("Filter…")).width(180.0).compact());
            crate::ui::kit::describe(&input, egui::Role::SearchInput, t!("Filter the Console"));
            if !filter.is_empty() && crate::ui::kit::link(ui, &theme, t!("Clear filter"), egui::FontId::proportional(12.0)).clicked() {
                filter.clear();
            }
        });
    });
    ui.painter().hline(bar.response.rect.x_range(), bar.response.rect.bottom(), egui::Stroke::new(1.0, theme.line));
    ui.add_space(4.0);
    ui.ctx().data_mut(|d| d.insert_temp(filter_key, filter.clone()));
    let needle = filter.trim().to_lowercase();
    let mut jump: Option<(String, String)> = None;
    // One screen row per line of text (stack traces span several), all as tall
    // as the Show block button, so only the rows in view are laid out. A line
    // too long for the width is broken into rows here (between words where it
    // can be), under its text: a narrow Console (in the side bar) shows it all.
    // The font and size picked in Settings › Editor › Console.
    let font = crate::ui::fonts::console(ui.ctx(), ed.prefs.console_font_size);
    let char_w = ui.fonts_mut(|f| f.glyph_width(&font, 'm')).max(1.0);
    let gap = ui.spacing().item_spacing.x;
    // Time (8) and level (5) with their gaps; the Show block link on lines that have it.
    let lead = char_w * 13.0 + gap * 3.0;
    let link_font = egui::FontId::proportional((font.size * 0.9).max(10.0));
    let button = ui.fonts_mut(|f| f.layout_no_wrap(t!("Show block").to_string(), link_font.clone(), theme.accent).size().x) + gap * 2.0;
    let width = ui.available_width() - 24.0 - ui.spacing().scroll.bar_width - 4.0;
    // Narrow (the side bar): the time and level get a row of their own, and the
    // text the whole width under it, a little indented.
    let indent = char_w * 2.0;
    let stacked = width - lead - button < char_w * 32.0;
    let columns = |has_button: bool| {
        let room = if stacked { width - indent } else { width - lead - if has_button { button } else { 0.0 } };
        ((room / char_w).floor() as usize).max(8)
    };
    let cols_plain = columns(false);
    let cols_btn = columns(true);
    let level_tag: u8 = match level {
        None => 0,
        Some(Level::Info) => 1,
        Some(Level::Success) => 2,
        Some(Level::Warn) => 3,
        Some(Level::Error) => 4,
        Some(Level::Mcp) => 5,
    };
    type ConsoleRows = std::sync::Arc<Vec<(usize, usize, std::ops::Range<usize>)>>;
    type ConsoleKey = (u64, usize, u8, String, usize, usize, bool);
    let cache_id = egui::Id::unique("console-wrap-cache");
    let cache_key: ConsoleKey = (ed.log_count, ed.log.len(), level_tag, needle.clone(), cols_plain, cols_btn, stacked);
    let rows: ConsoleRows = if let Some(hit) = ui.ctx().data(|d| {
        d.get_temp::<(ConsoleKey, ConsoleRows)>(cache_id).and_then(|(k, r)| (k == cache_key).then_some(r))
    }) {
        hit
    } else {
        let mut built: Vec<(usize, usize, std::ops::Range<usize>)> = Vec::new();
        for (i, l) in ed.log.iter().enumerate() {
            if !level.is_none_or(|want| l.level == want) {
                continue;
            }
            if !needle.is_empty() && !l.text.to_lowercase().contains(&needle) {
                continue;
            }
            let cols = if l.target.is_some() { cols_btn } else { cols_plain };
            let base = l.text.as_ptr() as usize;
            let mut n = 0usize;
            if stacked {
                built.push((i, n, 0..0));
                n += 1;
            }
            for part in l.text.split('\n') {
                for slice in wrap_columns(part.trim_end_matches('\r'), cols) {
                    let start = slice.as_ptr() as usize - base;
                    built.push((i, n, start..start + slice.len()));
                    n += 1;
                }
            }
        }
        let arc = std::sync::Arc::new(built);
        ui.ctx().data_mut(|d| d.insert_temp(cache_id, (cache_key, arc.clone())));
        arc
    };
    // As tall as the text, and the room between lines set in Settings › Editor › Console.
    let row_h = ui.fonts_mut(|f| f.row_height(&font)) + ed.prefs.console_line_spacing.max(0.0);
    ui.spacing_mut().item_spacing.y = 0.0;
    ScrollArea::vertical().auto_shrink([false, false]).stick_to_bottom(true).show_rows(ui, row_h, rows.len(), |ui, range| {
        Frame::new().inner_margin(Margin::symmetric(12, 0)).show(ui, |ui| {
            for &(i, n, ref span) in &rows[range] {
                let line = &ed.log[i];
                let part = line.text.get(span.clone()).unwrap_or("");
                let (tag, color) = level_look(line.level, &theme);
                ui.horizontal(|ui| {
                    ui.set_height(row_h);
                    if stacked && n > 0 {
                        ui.add_space(indent);
                        ui.label(RichText::new(part).font(font.clone()));
                    } else {
                        // The time and level only on a line's first row.
                        let (time, tag) = if n == 0 { (line.time.as_str(), tag) } else { ("        ", "     ") };
                        ui.label(RichText::new(time).font(font.clone()).color(theme.text_muted));
                        ui.label(RichText::new(tag).font(font.clone()).color(color));
                        if !stacked {
                            ui.label(RichText::new(part).font(font.clone()));
                        }
                    }
                    if n == 0
                        && let Some(t) = &line.target
                        && crate::ui::kit::link(ui, &theme, t!("Show block"), link_font.clone()).on_hover_text(t!("Show the block that wrote this")).clicked()
                    {
                        jump = Some(t.clone());
                    }
                });
            }
        });
    });
    if let Some((ws, node)) = jump {
        ed.reveal(&ws, &node);
    }
}

/// `text` in pieces of at most `cols` characters, broken after a space where
/// there is one (a long word is cut).
fn wrap_columns(text: &str, cols: usize) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = text;
    // Where the character after `cols` of them starts, while there is one:
    // found from the start of what's left, not by counting all of it each
    // time (a line of a million characters took a tenth of a second, in
    // every frame the Console was drawn).
    while let Some((cut, _)) = rest.char_indices().nth(cols) {
        let at = rest[..cut].rfind(' ').filter(|&i| i > 0).map_or(cut, |i| i + 1);
        out.push(&rest[..at]);
        rest = &rest[at..];
    }
    out.push(rest);
    out
}

/// One entry in the Problems panel: where, what, and the block to jump to.
pub type ProblemItem = (String, String, Option<(String, String)>);
/// The Problems list, shared (not copied) by everything that shows it each frame.
pub type Problems = std::sync::Arc<Vec<ProblemItem>>;

/// Plugin problems plus checks of every workspace in the open project.
pub fn collect_problems(ed: &mut Editor) -> Vec<ProblemItem> {
    let mut items: Vec<ProblemItem> = ed.reg.problems.iter().map(|p| (p.source.clone(), p.message.clone(), None)).collect();
    // The project's own plugins that wait for the user's yes.
    if !ed.plugins_waiting.is_empty() {
        let names = ed.plugins_waiting.iter().map(|o| o.name.as_str()).collect::<Vec<_>>().join(", ");
        items.push(("plugins".to_string(), tf!("This project's own plugins aren't loaded: {names}. Plugins › Load This Project's Plugins… loads them.", names = names), None));
    }
    // Custom ids: events waiting for an id nothing gives, and buttons nothing handles.
    let id_problems = crate::editor::custom_ids::collect_for(ed).problems();
    if let Some(project) = &ed.project {
        for (stem, why) in &project.unreadable {
            items.push((format!("workspaces/{stem}.json"), tf!("couldn't be read, so it isn't open (the file is kept as it is): {why}", why = why), None));
        }
        // Call blocks in workspaces that are on, whose When Called block is
        // only in workspaces that are off: the call would find nothing.
        let called_in = |on: bool| -> Vec<(String, String)> {
            let mut out = Vec::new();
            for ws in project.workspaces.values().filter(|ws| ws.disabled != on) {
                for node in ws.nodes.values().filter(|n| n.block_id() == "core.on_called") {
                    if let Some(name) = node.values.get("name").and_then(Value::as_str) {
                        out.push((name.to_string(), ws.name.clone()));
                    }
                }
            }
            out
        };
        let (live, off) = (called_in(true), called_in(false));
        for (key, ws) in project.workspaces.iter().filter(|(_, ws)| !ws.disabled) {
            for (id, node) in ws.nodes.iter().filter(|(_, n)| n.block_id() == "core.call_workspace") {
                let Some(name) = node.values.get("name").and_then(Value::as_str) else { continue };
                if live.iter().any(|(n, _)| n == name) {
                    continue;
                }
                if let Some((_, there)) = off.iter().find(|(n, _)| n == name) {
                    items.push((
                        format!("{} › Call", ws.name),
                        tf!("calls {name}, but its When Called block is in {workspace}, which is turned off", name = name, workspace = there),
                        Some((key.clone(), id.clone())),
                    ));
                }
            }
        }
        for (ws_key, node, why) in id_problems {
            let Some(ws) = project.workspaces.get(&ws_key) else { continue };
            let name = ws.nodes.get(&node).and_then(|n| ed.reg.block(&n.block)).map(|d| d.name.clone()).unwrap_or_default();
            items.push((format!("{} › {name}", ws.name), why, Some((ws_key, node))));
        }
        // Workspaces that are off don't run, so their blocks aren't checked.
        for (key, ws) in project.workspaces.iter().filter(|(_, ws)| !ws.disabled) {
            // What runs after what, by the Action wires alone.
            let actions = ws.flow(|_| false);
            for (id, node) in &ws.nodes {
                let Some(def) = ed.reg.block(&node.block) else {
                    items.push((format!("{} › #{id}", ws.name), tf!("block `{block}` is not installed", block = node.block), Some((key.clone(), id.clone()))));
                    continue;
                };
                if def.kind == circuit_core::BlockKind::Action && ws.links_into(id, ACTION_IN).next().is_none() {
                    items.push((format!("{} › {}", ws.name, def.name), t!("nothing runs this block (no Action wire into it)").into(), Some((key.clone(), id.clone()))));
                }
                // The fields as drawn: with the ones the block adds from its settings
                // (Send Message's Channel when sending to one) and without hidden ones.
                let shape = crate::editor::node_shape(&ed.reg, &ed.engine, &mut ed.shapes, key, ws, id, &ed.define_ctx);
                let fields: Vec<(String, circuit_core::FieldDef)> = match &shape {
                    Some(s) => s.visible_fields().map(|(k, f)| (k.clone(), f.clone())).collect(),
                    None => def.fields.iter().filter(|(_, f)| f.show.is_none()).map(|(k, f)| (k.clone(), f.clone())).collect(),
                };
                for (k, f) in &fields {
                    let connected = ws.links_into(id, k).next().is_some();
                    let empty = node.values.get(k).or(f.default.as_ref()).is_none_or(|v| v.is_null() || *v == Value::String(String::new()));
                    if f.required && !connected && empty && !crate::editor::values::from_event(ws, id, k, &f.type_name, &ed.reg) {
                        items.push((format!("{} › {}", ws.name, def.name), tf!("`{field}` needs a value", field = f.label(k)), Some((key.clone(), id.clone()))));
                    }
                    // An embed, layout or form Discord would refuse (a text
                    // over its limit, too many parts …), as its builder says.
                    let designed = node.values.get(k).or(f.default.as_ref());
                    let refused = match (f.type_name.as_str(), designed) {
                        ("embed", Some(v)) => crate::builders::embed::problems(&crate::builders::embed::EmbedData::from_value(v)),
                        ("layout", Some(v)) => crate::builders::layout::problems(v),
                        ("modal", Some(v)) => crate::builders::modal::problems(v),
                        _ => Vec::new(),
                    };
                    for p in refused {
                        items.push((format!("{} › {}", ws.name, def.name), format!("{}: {p}", f.label(k)), Some((key.clone(), id.clone()))));
                    }
                }
                // `${#4.…}` that can't get anything when the bot runs: a block
                // this workspace doesn't have (a copy pasted without it, or a
                // block since deleted), one that runs later or on another
                // path, or an output the block doesn't have.
                let mut said = std::collections::HashSet::new();
                for (k, v) in &node.values {
                    let mut refs = Vec::new();
                    circuit_core::graph::block_outputs_read_in(v, &mut refs);
                    for (r, output) in refs {
                        use circuit_core::graph::RefProblem;
                        let field = def.fields.get(k).map(|f| f.label(k).to_string()).unwrap_or_else(|| k.clone());
                        let why = match ws.ref_problem(&actions, id, &r) {
                            Some(RefProblem::Missing) => Some(tf!("`{field}` uses #{block}, but this workspace has no block #{block}", field = field, block = r)),
                            Some(RefProblem::Itself) => Some(tf!("`{field}` uses #{block}, but that is this block itself: its outputs are only there once it has run", field = field, block = r)),
                            Some(RefProblem::Later) => Some(tf!("`{field}` uses #{block}, but that block runs after this one, so it has nothing to give yet", field = field, block = r)),
                            Some(RefProblem::Elsewhere) => Some(tf!("`{field}` uses #{block}, but that block isn't on the path that leads here, so it has nothing to give", field = field, block = r)),
                            None => output.and_then(|output| {
                                // The outputs it has, as drawn (a Try Zone's are fixed).
                                let has: Vec<String> = if ws.zones.contains_key(&r) {
                                    vec!["message".into(), "details".into()]
                                } else {
                                    crate::editor::node_shape(&ed.reg, &ed.engine, &mut ed.shapes, key, ws, &r, &ed.define_ctx).map(|s| s.outputs.iter().map(|(name, _)| name.clone()).collect()).unwrap_or_default()
                                };
                                (!has.is_empty() && !has.contains(&output)).then(|| tf!("`{field}` uses #{block}.{output}, but that block has no output of that name (it has: {list})", field = field, block = r, output = output, list = has.join(", ")))
                            }),
                        };
                        if let Some(why) = why
                            && said.insert(why.clone())
                        {
                            items.push((format!("{} › {}", ws.name, def.name), why, Some((key.clone(), id.clone()))));
                        }
                    }
                }
            }
            for (from, count) in ws.split_paths() {
                let name = ws.nodes.get(&from.node).and_then(|n| ed.reg.block(&n.block)).map(|d| d.name.clone()).or_else(|| ws.zones.get(&from.node).map(|z| format!("Try {}", z.title))).unwrap_or_default();
                items.push((
                    format!("{} › {name}", ws.name),
                    tf!("its {pin} output leads to {count} blocks: an action path can't split. Chain them one after another, or branch with If or Switch", pin = from.pin, count = count),
                    Some((key.clone(), from.node.clone())),
                ));
            }
            for link in ws.loops(|id| crate::canvas::is_value_block(ws, &ed.reg, id)) {
                let name = ws.nodes.get(&link.from.node).and_then(|n| ed.reg.block(&n.block)).map(|d| d.name.clone()).or_else(|| ws.zones.get(&link.from.node).map(|z| format!("Try {}", z.title))).unwrap_or_default();
                let why = if link.to.pin == ACTION_IN {
                    tf!("its {pin} wire leads back to a block before it, so this path never ends. To repeat blocks, use Repeat, Loop While or For Each", pin = link.from.pin)
                } else {
                    tf!("its {pin} wire goes to a block it reads from, so they would wait for each other forever", pin = link.from.pin)
                };
                items.push((format!("{} › {name}", ws.name), why, Some((key.clone(), link.from.node.clone()))));
            }
            for link in &ws.links {
                let from_ok = ws.nodes.contains_key(&link.from.node) || ws.zones.contains_key(&link.from.node);
                if !from_ok || !ws.nodes.contains_key(&link.to.node) {
                    items.push((ws.name.clone(), tf!("wire `{wire}` points to a missing block", wire = link), None));
                    continue;
                }
                // Action wires leave a Try Zone only through its Done / Error outputs.
                if link.to.pin == ACTION_IN
                    && let Some(zone) = ws.nodes.get(&link.from.node).and_then(|n| n.zone.as_ref())
                    && ws.nodes[&link.to.node].zone.as_ref() != Some(zone)
                {
                    let name = ws.zones.get(zone).map(|z| z.title.clone()).unwrap_or_default();
                    items.push((
                        format!("{} › Try {name}", ws.name),
                        t!("an Action wire leaves the Try Zone; connect the zone's Done output instead").into(),
                        Some((key.clone(), link.from.node.clone())),
                    ));
                }
            }
        }
    }
    items
}

pub fn problems(ui: &mut Ui, ed: &mut Editor, items: &[ProblemItem]) {
    let theme = ed.theme.clone();
    ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
        Frame::new().inner_margin(Margin::symmetric(12, 8)).show(ui, |ui| {
            if items.is_empty() {
                ui.label(RichText::new(t!("No problems")).color(theme.text_muted));
            }
            let alert = ed.reg.icons.get("alert").cloned();
            for (source, message, target) in items {
                // Wrapping: a long message (or a narrow panel) goes on to more lines.
                ui.horizontal_wrapped(|ui| {
                    if let Some(path) = &alert {
                        let (r, _) = ui.allocate_exact_size(egui::vec2(14.0, 16.0), egui::Sense::hover());
                        egui::Image::from_uri(crate::editor::file_uri(path)).tint(theme.warning).paint_at(ui, egui::Rect::from_center_size(r.center(), egui::vec2(14.0, 14.0)));
                    } else {
                        ui.label(RichText::new("!").font(fonts::semibold(ui.ctx(), 12.0)).color(theme.warning));
                    }
                    let resp = ui.add(egui::Label::new(RichText::new(message.as_str())).sense(egui::Sense::click()));
                    ui.label(RichText::new(source.as_str()).size(11.0).color(with_alpha(theme.text_muted, 200)));
                    if let Some(t) = target
                        && resp.clicked()
                    {
                        let (ws, node) = t.clone();
                        ed.reveal(&ws, &node);
                    }
                });
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn console_lines_wrap_between_words() {
        assert_eq!(wrap_columns("Loaded 5 plugins, 267 blocks", 12), ["Loaded 5 ", "plugins, ", "267 blocks"]);
        assert_eq!(wrap_columns("short", 12), ["short"]);
        assert_eq!(wrap_columns("C:/Users/Admin/AppData/Local", 10), ["C:/Users/A", "dmin/AppDa", "ta/Local"], "a long word is cut");
        assert_eq!(wrap_columns("äöü äöü äöü", 5), ["äöü ", "äöü ", "äöü"], "by characters, not bytes");
        assert_eq!(wrap_columns("12345", 5), ["12345"], "just fits");
        assert_eq!(wrap_columns("", 5), [""]);
        // A very long line in time that grows with its length.
        let long = "{\"id\":\"123456789012345678\"},".repeat(100_000);
        let start = std::time::Instant::now();
        let rows = wrap_columns(&long, 100);
        assert_eq!(rows.concat(), long);
        assert!(rows.iter().all(|r| r.chars().count() <= 100));
        assert!(start.elapsed() < std::time::Duration::from_secs(2), "{:?}", start.elapsed());
    }
    use circuit_core::{Node, Workspace};

    /// A Call whose When Called block is only in a workspace that is off is a
    /// problem; the blocks of a workspace that is off aren't checked.
    #[test]
    fn calls_into_workspaces_that_are_off() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut ed = Editor::new(vec![root.join("plugins")], None).unwrap();
        let dir = std::env::temp_dir().join(format!("xc-problems-off-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        circuit_core::Project::create(&dir, "Off", "none").unwrap();
        ed.open_project(&dir);
        let node = |block: &str, name: &str| Node { block: block.into(), values: serde_json::json!({ "name": name }).as_object().cloned().unwrap(), ..Default::default() };
        let project = ed.project.as_mut().unwrap();
        let mut caller = Workspace::new("Main");
        caller.nodes.insert("go".into(), node("core.on_start@1", ""));
        caller.nodes.insert("call".into(), node("core.call_workspace@1", "greet"));
        caller.links.push("go.next > call.in".parse().unwrap());
        let mut helper = Workspace::new("Helpers");
        helper.nodes.insert("w".into(), node("core.on_called@1", "greet"));
        // A block nothing runs: a problem only while the workspace is on.
        helper.nodes.insert("lonely".into(), node("core.log@1", ""));
        project.workspaces.insert("main".into(), caller);
        project.workspaces.insert("helpers".into(), helper);
        let about = |items: &[ProblemItem], what: &str| items.iter().filter(|(_, why, _)| why.contains(what)).count();
        let items = collect_problems(&mut ed);
        assert_eq!(about(&items, "turned off"), 0);
        assert_eq!(about(&items, "nothing runs this block"), 1);

        ed.project.as_mut().unwrap().workspaces.get_mut("helpers").unwrap().disabled = true;
        let items = collect_problems(&mut ed);
        assert_eq!(about(&items, "calls greet, but its When Called block is in Helpers, which is turned off"), 1, "{items:?}");
        assert_eq!(about(&items, "nothing runs this block"), 0, "blocks of a workspace that is off aren't checked");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// An embed, layout or form on a block that Discord would refuse shows
    /// in Problems, as its builder says, without opening the builder.
    #[test]
    fn designs_over_discords_limits_are_problems() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut ed = Editor::new(vec![root.join("plugins")], None).unwrap();
        let dir = std::env::temp_dir().join(format!("xc-problems-designs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        circuit_core::Project::create(&dir, "Designs", "discord-bot").unwrap();
        ed.open_project(&dir);
        let block = |block: &str, values: serde_json::Value| Node { block: block.into(), values: values.as_object().cloned().unwrap(), ..Default::default() };
        let project = ed.project.as_mut().unwrap();
        let mut ws = Workspace::new("Main");
        ws.nodes.insert("go".into(), Node { block: "core.on_start@1".into(), ..Default::default() });
        ws.nodes.insert("embed".into(), block("discord.build_embed@2", serde_json::json!({ "embed": { "title": "t".repeat(300), "fields": [] } })));
        ws.nodes.insert("layout".into(), block("discord.build_layout@1", serde_json::json!({ "layout": { "components": [{ "type": 1, "components": [{ "type": 2, "style": 1, "label": "b".repeat(90), "custom_id": "x" }] }] } })));
        ws.links.push("go.next > embed.in".parse().unwrap());
        ws.links.push("embed.next > layout.in".parse().unwrap());
        project.workspaces.clear();
        project.workspaces.insert("main".into(), ws);
        let items = collect_problems(&mut ed);
        let at = |node: &str, what: &str| items.iter().any(|(_, why, at)| at.as_ref().is_some_and(|(_, n)| n == node) && why.contains(what));
        assert!(at("embed", "Embed: The title has 300 characters: Discord allows 256."), "{items:?}");
        assert!(at("layout", "label has up to 80 characters"), "{items:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// `${#4.…}` that can't get anything when the bot runs is a problem on
    /// the block that uses it: an output the block doesn't have, a block
    /// that runs later, one on another path.
    #[test]
    fn references_that_get_nothing_are_problems() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut ed = Editor::new(vec![root.join("plugins")], None).unwrap();
        let dir = std::env::temp_dir().join(format!("xc-problems-nothing-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        circuit_core::Project::create(&dir, "Refs", "none").unwrap();
        ed.open_project(&dir);
        let log = |message: &str| Node { block: "core.log@1".into(), values: serde_json::json!({ "message": message }).as_object().cloned().unwrap(), ..Default::default() };
        let project = ed.project.as_mut().unwrap();
        let mut ws = Workspace::new("Main");
        ws.nodes.insert("1".into(), Node { block: "core.on_start@1".into(), ..Default::default() });
        ws.nodes.insert("2".into(), Node { block: "core.increase_stored@1".into(), values: serde_json::json!({ "scope": "global", "key": "n" }).as_object().cloned().unwrap(), ..Default::default() });
        ws.nodes.insert("3".into(), log("fine: ${#2.value} at ${#1.startedAt}"));
        ws.nodes.insert("4".into(), log("typo: ${#2.valeu}"));
        ws.nodes.insert("5".into(), log("too early: ${#6.value} and itself ${#5.x}"));
        ws.nodes.insert("6".into(), Node { block: "core.increase_stored@1".into(), values: serde_json::json!({ "scope": "global", "key": "m" }).as_object().cloned().unwrap(), ..Default::default() });
        ws.nodes.insert("7".into(), Node { block: "core.on_start@1".into(), ..Default::default() });
        ws.nodes.insert("8".into(), log("elsewhere: ${#2.value}"));
        for link in ["1.next > 2.in", "2.next > 3.in", "3.next > 4.in", "4.next > 5.in", "5.next > 6.in", "7.next > 8.in"] {
            ws.links.push(link.parse().unwrap());
        }
        project.workspaces.clear();
        project.workspaces.insert("main".into(), ws);
        let items = collect_problems(&mut ed);
        let on = |node: &str| -> Vec<&str> { items.iter().filter(|(_, why, at)| at.as_ref().is_some_and(|(_, n)| n == node) && why.contains("uses #")).map(|(_, why, _)| why.as_str()).collect() };
        assert!(on("3").is_empty(), "{:?}", on("3"));
        assert_eq!(on("4").len(), 1);
        assert!(on("4")[0].contains("uses #2.valeu, but that block has no output of that name (it has: value"), "{:?}", on("4"));
        assert!(on("5").iter().any(|w| w.contains("#6, but that block runs after this one")) && on("5").iter().any(|w| w.contains("#5, but that is this block itself")), "{:?}", on("5"));
        assert!(on("8").len() == 1 && on("8")[0].contains("isn't on the path that leads here"), "{:?}", on("8"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// `${#7.…}` pointing at a block the workspace doesn't have (a copy
    /// pasted without it) is a problem on the block that uses it.
    #[test]
    fn a_reference_to_a_missing_block_is_a_problem() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut ed = Editor::new(vec![root.join("plugins")], None).unwrap();
        let dir = std::env::temp_dir().join(format!("xc-problems-refs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        circuit_core::Project::create(&dir, "Refs", "discord-bot").unwrap();
        ed.open_project(&dir);
        let log = |text: &str| Node { block: "core.log@1".into(), values: serde_json::json!({ "message": text }).as_object().cloned().unwrap(), ..Default::default() };
        let project = ed.project.as_mut().unwrap();
        let mut ws = Workspace::new("Main");
        ws.nodes.insert("1".into(), Node { block: "core.on_start@1".into(), ..Default::default() });
        ws.nodes.insert("2".into(), log("${#7.user.id} and ${#7.user.name}"));
        ws.nodes.insert("3".into(), log("${#1.anything} ${'#9'}"));
        ws.links.push("1.next > 2.in".parse().unwrap());
        ws.links.push("2.next > 3.in".parse().unwrap());
        project.workspaces.clear();
        project.workspaces.insert("main".into(), ws);
        let items = collect_problems(&mut ed);
        let on = |node: &str| items.iter().filter(|(_, why, at)| at.as_ref().is_some_and(|(_, n)| n == node) && why.contains("but this workspace has no block")).count();
        assert_eq!(on("2"), 1, "said once: {items:?}");
        assert!(items.iter().any(|(_, why, _)| why.contains("uses #7, but this workspace has no block #7")), "{items:?}");
        assert_eq!(on("3"), 0, "#1 is there, and '#9' is a text");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Inputs a block adds from its settings count too: Send Message sending to a
    /// channel needs one, and replying needs the interaction instead.
    #[test]
    fn inputs_a_block_adds_are_checked() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut ed = Editor::new(vec![root.join("plugins")], None).unwrap();
        let dir = std::env::temp_dir().join(format!("xc-problems-added-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        circuit_core::Project::create(&dir, "Added", "discord-bot").unwrap();
        ed.open_project(&dir);
        let send = |mode: &str, channel: &str| Node {
            block: "discord.send_message@3".into(),
            values: serde_json::json!({ "mode": mode, "text": "hi", "channel": channel }).as_object().cloned().unwrap(),
            ..Default::default()
        };
        let project = ed.project.as_mut().unwrap();
        let mut ws = Workspace::new("Main");
        ws.nodes.insert("go".into(), Node { block: "core.on_start@1".into(), ..Default::default() });
        ws.nodes.insert("empty".into(), send("send", ""));
        ws.nodes.insert("typed".into(), send("send", "123456789012345678"));
        ws.links.push("go.next > empty.in".parse().unwrap());
        ws.links.push("empty.next > typed.in".parse().unwrap());
        project.workspaces.clear();
        project.workspaces.insert("main".into(), ws);
        let items = collect_problems(&mut ed);
        let channel: Vec<_> = items.iter().filter(|(_, why, _)| why.contains("`Channel` needs a value")).collect();
        assert_eq!(channel.len(), 1, "only the empty one: {items:?}");
        assert_eq!(channel[0].2.as_ref().map(|(_, b)| b.as_str()), Some("empty"));
        assert!(!items.iter().any(|(_, why, _)| why.contains("Interaction")), "sending to a channel needs no interaction: {items:?}");

        // Replying: after a Slash Command, its interaction is taken without a wire;
        // after On Start there is none to take.
        let project = ed.project.as_mut().unwrap();
        let mut ws = Workspace::new("Replies");
        ws.nodes.insert("cmd".into(), Node { block: "discord.on_slash_command@1".into(), values: serde_json::json!({ "command": "ping" }).as_object().cloned().unwrap(), ..Default::default() });
        ws.nodes.insert("answer".into(), send("reply", ""));
        ws.nodes.insert("go".into(), Node { block: "core.on_start@1".into(), ..Default::default() });
        ws.nodes.insert("lost".into(), send("reply", ""));
        ws.links.push("cmd.next > answer.in".parse().unwrap());
        ws.links.push("go.next > lost.in".parse().unwrap());
        project.workspaces.clear();
        project.workspaces.insert("replies".into(), ws);
        let items = collect_problems(&mut ed);
        let needs: Vec<_> = items.iter().filter(|(_, why, _)| why.contains("`Interaction` needs a value")).map(|(_, _, at)| at.as_ref().map(|(_, b)| b.clone())).collect();
        assert_eq!(needs, [Some("lost".to_string())], "from the event after the command; missing after On Start: {items:?}");
        let ws = ed.project.as_ref().unwrap().workspaces["replies"].clone();
        assert!(crate::editor::values::from_event(&ws, "answer", "interaction", "discord.interaction", &ed.reg));
        assert!(!crate::editor::values::from_event(&ws, "answer", "user", "discord.user", &ed.reg), "never users");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
