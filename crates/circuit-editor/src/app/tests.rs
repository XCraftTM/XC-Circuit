use super::*;
use crate::editor::prefs::SideView;
use crate::ui::dock::Target;

fn leaves(dock: &Dock<Tab>) -> Vec<Vec<Tab>> {
    dock.main.iter().flat_map(|m| m.leaves()).map(|l| l.tabs.clone()).collect()
}

fn whole(dock: &Dock<Tab>) -> bool {
    dock.main.as_ref().is_some_and(|m| m.whole())
}

#[test]
fn panels_open_next_to_their_kind() {
    let mut dock = default_layout();
    close_tabs(&mut dock, |t| *t == Tab::Problems);
    place_panel(&mut dock, Tab::Problems);
    let bottom = leaves(&dock).into_iter().find(|l| l.contains(&Tab::Console)).unwrap();
    assert!(bottom.contains(&Tab::Problems), "it joins Console: {bottom:?}");
    assert_eq!(leaves(&dock).len(), 2, "no new area");

    // With the whole bottom group closed, it gets a new area below.
    close_tabs(&mut dock, |t| t.side() == Side::Bottom);
    assert_eq!(leaves(&dock).len(), 1);
    place_panel(&mut dock, Tab::Problems);
    assert_eq!(leaves(&dock).len(), 2);
    assert!(whole(&dock));

    // Workspaces dragged out of the activity bar gets a column on the left,
    // and panels opened after that stay out of it.
    place_panel(&mut dock, Tab::Side(SideView::Workspaces));
    close_tabs(&mut dock, |t| t.side() == Side::Bottom);
    place_panel(&mut dock, Tab::Console);
    assert!(whole(&dock));
    let Some(Node::Split(s)) = &dock.main else { panic!("a split") };
    assert!(matches!(&*s.first, Node::Leaf(l) if l.tabs == [Tab::Side(SideView::Workspaces)]), "the column is still the left half");
    assert_eq!(dock.focused(), Some(&Tab::Console), "what opens is the tab the user is in");
}

/// Workspaces, Stored Data and Plugins start in the activity bar, not the dock.
#[test]
fn the_default_layout_leaves_the_side_bar_s_views_to_the_activity_bar() {
    let dock = default_layout();
    assert!(dock.find(|t| matches!(t, Tab::Side(_))).is_none());
    assert_eq!(leaves(&dock), [vec![Tab::Inspector], vec![Tab::Console, Tab::Problems]]);
    let prefs = crate::editor::prefs::Prefs::default();
    assert_eq!(prefs.activity, ["workspaces", "search", "git", "stored-data", "live", "plugins"]);
    assert_eq!(prefs.side_shown.as_deref(), Some("workspaces"));
}

/// What can be an icon in the activity bar has a key that comes back as the
/// same tab; workspaces, builders and pages can't.
#[test]
fn activity_bar_keys_come_back_as_the_same_tab() {
    use crate::editor::prefs::SideView;
    let side = SideView::ALL.map(Tab::Side);
    for tab in side.into_iter().chain([Tab::Inspector, Tab::Console, Tab::Problems, Tab::Git, Tab::Host, Tab::Live, Tab::Plugin("my.plugin".into(), "stats".into())]) {
        let key = tab.side_key().expect("it can");
        assert_eq!(Tab::from_side_key(&key), Some(tab));
    }
    for tab in [Tab::Canvas("main".into()), Tab::Settings, Tab::BotSettings, Tab::Start, Tab::EmbedBuilder, Tab::ServerConsole] {
        assert_eq!(tab.side_key(), None, "{tab:?}");
    }
    assert_eq!(Tab::from_side_key("nonsense"), None);
}

/// Icons dragged in the activity bar, or dropped on it, go where they're let go.
#[test]
fn activity_bar_icons_go_where_they_are_dropped() {
    use super::activity::{icon_after, put_in_activity};
    let mut list: Vec<String> = ["a", "b", "c"].map(String::from).to_vec();
    put_in_activity(&mut list, "c", Some("a"));
    assert_eq!(list, ["c", "a", "b"]);
    put_in_activity(&mut list, "c", None);
    assert_eq!(list, ["a", "b", "c"], "to the end");
    put_in_activity(&mut list, "b", Some("b"));
    assert_eq!(list, ["a", "b", "c"], "onto itself: stays");
    put_in_activity(&mut list, "new", Some("b"));
    assert_eq!(list, ["a", "new", "b", "c"], "a tab from the dock");

    let slot = |k: &str, top: f32| (k.to_string(), egui::Rect::from_min_size(egui::pos2(0.0, top), egui::vec2(44.0, 40.0)));
    let slots = [slot("a", 0.0), slot("b", 42.0), slot("c", 84.0)];
    assert_eq!(icon_after(&slots, 5.0), Some("a"), "over the top half of the first: before it");
    assert_eq!(icon_after(&slots, 30.0), Some("b"));
    assert_eq!(icon_after(&slots, 120.0), None, "below the middle of the last: at the end");
}

/// An icon dropped on the main area becomes a tab where it was let go.
#[test]
fn an_icon_dropped_on_the_main_area_becomes_a_tab_there() {
    let mut dock = Dock::new(vec![Tab::Canvas("main".into())]);
    dock.main.as_mut().unwrap().split(Edge::Right, 0.75, vec![Tab::Inspector]);
    dock.put(Tab::Side(SideView::Workspaces), &Target::Join(Tab::Inspector));
    assert_eq!(leaves(&dock)[1], [Tab::Inspector, Tab::Side(SideView::Workspaces)], "next to the Inspector");
    dock.put(Tab::Console, &Target::Split(Tab::Canvas("main".into()), Edge::Bottom));
    assert_eq!(leaves(&dock), [vec![Tab::Canvas("main".into())], vec![Tab::Console], vec![Tab::Inspector, Tab::Side(SideView::Workspaces)]]);
    // The area it was dropped on is gone meanwhile: it still gets a place.
    dock.put(Tab::Problems, &Target::Join(Tab::Backups));
    assert!(dock.contains(&Tab::Problems));
    assert!(whole(&dock));
}

#[test]
fn a_saved_layout_without_tabs_in_an_area_is_tidied() {
    let mut dock = default_layout();
    assert!(!repair_layout(&mut dock), "a whole layout is left alone");
    for leaf in dock.main.as_mut().unwrap().leaves_mut() {
        if leaf.tabs.contains(&Tab::Console) {
            leaf.tabs.clear();
        }
    }
    assert!(repair_layout(&mut dock), "an empty area goes");
    assert_eq!(leaves(&dock), [vec![Tab::Inspector]]);
}

#[test]
fn a_new_project_s_canvas_opens_where_the_old_ones_were() {
    // Inspector on the right, the full height; the Console only under the canvas.
    let mut dock = Dock::new(vec![Tab::Canvas("old".into()), Tab::Canvas("other".into())]);
    let main = dock.main.as_mut().unwrap();
    main.split(Edge::Right, 0.8, vec![Tab::Inspector]);
    main.at_mut(&[false]).unwrap().split(Edge::Bottom, 0.7, vec![Tab::Console]);
    let canvas_area = |dock: &Dock<Tab>| leaves(dock).iter().position(|l| l.iter().any(|t| matches!(t, Tab::Canvas(_))));

    let before = canvas_area(&dock);
    clear_canvases(&mut dock);
    assert!(dock.find(|t| matches!(t, Tab::Canvas(_))).is_none());
    assert_eq!(leaves(&dock).len(), 3, "the canvas area stays, with a Start tab");
    open_canvas(&mut dock, "new".into());
    assert_eq!(canvas_area(&dock), before, "in the old canvas area");
    close_tabs(&mut dock, |t| matches!(t, Tab::Start));
    assert_eq!(canvas_area(&dock), before);
    assert_eq!(dock.tabs().count(), 3, "new canvas, Inspector, Console");
}

/// The panels next to the canvases keep their size when the window grows.
#[test]
fn panels_keep_their_size_when_the_window_grows() {
    let mut dock = Dock::new(vec![Tab::Canvas("main".into())]);
    let main = dock.main.as_mut().unwrap();
    main.split(Edge::Right, 0.8, vec![Tab::Inspector]);
    let Node::Split(s) = main else { panic!() };
    s.rect = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(1000.0, 600.0));
    keep_panel_sizes(main, egui::vec2(500.0, 0.0));
    let Node::Split(s) = main else { panic!() };
    assert!((s.fraction * 1500.0 - 1300.0).abs() < 0.5, "the Inspector stays 200 wide: {}", s.fraction);
}

#[test]
fn projects_start_from_templates() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let base = std::env::temp_dir().join(format!("xc-templates-{}", std::process::id()));
    for entry in std::fs::read_dir(root.join("examples/templates")).unwrap().flatten() {
        let dir = base.join(entry.file_name());
        std::fs::create_dir_all(&dir).unwrap();
        create_from_template(&entry.path(), &dir, "My Bot").unwrap();
        let made = Project::load(&dir).unwrap();
        let template = Project::load(entry.path()).unwrap();
        assert_eq!(made.meta.name, "My Bot");
        assert!(!made.is_legacy_layout(), "new projects from templates always start in layout 3");
        assert_eq!(made.workspaces.len(), template.workspaces.len());
        assert_eq!(made.meta.data, template.meta.data, "slash commands come along");
        let ignore = std::fs::read_to_string(dir.join(".gitignore")).unwrap();
        assert!(ignore.contains(".env") && ignore.contains(".circuit/local.json"), "layout 3 .gitignore written");
        assert!(create_from_template(&entry.path(), &dir, "Again").is_err(), "an existing project isn't overwritten");
    }
    let _ = std::fs::remove_dir_all(base);
}

/// Every tab has an icon, and it's one the bundled plugins have.
#[test]
fn every_tab_has_an_icon() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let ed = Editor::new(vec![root.join("plugins")], None).unwrap();
    let tabs = [
        Tab::Canvas("x".into()),
        Tab::Inspector,
        Tab::Console,
        Tab::Problems,
        Tab::Settings,
        Tab::Backups,
        Tab::Plugin("p".into(), "q".into()),
        Tab::Builder(crate::builders::Kind::Embed, 1),
        Tab::Builder(crate::builders::Kind::Layout, 2),
        Tab::Builder(crate::builders::Kind::Modal, 3),
        Tab::Builder(crate::builders::Kind::Canvas, 4),
        Tab::SlashCommands,
        Tab::BotSettings,
        Tab::Export,
        Tab::Hosting,
        Tab::Git,
        Tab::GitSettings,
        Tab::Host,
        Tab::Live,
        Tab::NewProject,
        Tab::ServerConsole,
        Tab::Plugins,
        Tab::WorkspaceExport,
        Tab::WorkspaceImport,
        Tab::Start,
    ];
    for tab in tabs {
        assert!(ed.reg.icons.contains_key(tab.icon()), "{tab:?}: no icon {}", tab.icon());
    }
}

/// The side bar shows one view, or two: a second one in its lower half.
#[test]
fn the_side_bar_shows_a_second_view_below() {
    use activity::{click_in_side, show_in_side, tidy_side};
    let mut p = crate::editor::prefs::Prefs::default();
    let shown = |p: &crate::editor::prefs::Prefs| (p.side_shown.clone(), p.side_lower.clone());
    let s = |k: &str| Some(k.to_string());
    assert_eq!(shown(&p), (s("workspaces"), None));
    // Stored Data dropped on the lower half: under Workspaces.
    show_in_side(&mut p, "stored-data", true);
    assert_eq!(shown(&p), (s("workspaces"), s("stored-data")));
    // Plugins on the upper half: it takes Workspaces' place.
    show_in_side(&mut p, "plugins", false);
    assert_eq!(shown(&p), (s("plugins"), s("stored-data")));
    // The upper one dropped below: the two swap.
    show_in_side(&mut p, "plugins", true);
    assert_eq!(shown(&p), (s("stored-data"), s("plugins")));
    // Clicking the upper one's icon hides it: the lower one takes the whole bar.
    click_in_side(&mut p, "stored-data");
    assert_eq!(shown(&p), (s("plugins"), None));
    // Nothing above: one dropped below is simply shown.
    click_in_side(&mut p, "plugins");
    assert_eq!(shown(&p), (None, None));
    show_in_side(&mut p, "workspaces", true);
    assert_eq!(shown(&p), (s("workspaces"), None));
    // An icon taken out of the activity bar leaves its half.
    show_in_side(&mut p, "stored-data", true);
    p.activity.retain(|k| k != "stored-data");
    tidy_side(&mut p);
    assert_eq!(shown(&p), (s("workspaces"), None));
    // The split stays in a sensible range.
    p.side_split = 2.0;
    tidy_side(&mut p);
    assert_eq!(p.side_split, 0.85);
}

/// A builder opens as a tab beside the workspaces, and panels at the bottom;
/// neither floats over the canvas.
#[test]
fn builders_open_in_the_middle_and_the_remote_console_at_the_bottom() {
    let mut dock = default_layout();
    open_canvas(&mut dock, "main".into());
    let embed = Tab::Builder(crate::builders::Kind::Embed, 1);
    place_panel(&mut dock, embed.clone());
    place_panel(&mut dock, Tab::BotSettings);
    assert!(dock.windows.is_empty(), "nothing floats");
    let all = leaves(&dock);
    let middle = all.iter().find(|l| l.contains(&Tab::Canvas("main".into()))).unwrap();
    assert!(middle.contains(&embed) && middle.contains(&Tab::BotSettings), "{middle:?}");
    let bottom = all.iter().find(|l| l.contains(&Tab::Console)).unwrap();
    assert!(bottom.contains(&Tab::Problems), "{bottom:?}");
    for dialog in [Tab::Hosting, Tab::Export, Tab::GitSettings, Tab::NewProject, Tab::Host, Tab::Live] {
        place_panel(&mut dock, dialog.clone());
    }
    assert!(dock.windows.is_empty(), "dialogs open as in-app tabs, not floating windows");
    let middle = leaves(&dock).into_iter().find(|l| l.contains(&Tab::Canvas("main".into()))).unwrap();
    for dialog in [Tab::Hosting, Tab::Export, Tab::GitSettings, Tab::NewProject, Tab::Host, Tab::Live] {
        assert!(middle.contains(&dialog), "missing {dialog:?} in {middle:?}");
    }
}

/// Ctrl+W closes a tab of the middle, never a panel: the one the user is
/// in, or the one in front there while a panel has the focus.
#[test]
fn close_tab_picks_a_tab_of_the_middle() {
    let mut dock = default_layout();
    open_canvas(&mut dock, "main".into());
    open_canvas(&mut dock, "other".into());
    assert_eq!(tab_to_close(&dock), Some(Tab::Canvas("other".into())));
    dock.focus(&Tab::Canvas("main".into()));
    assert_eq!(tab_to_close(&dock), Some(Tab::Canvas("main".into())));
    // In the Console: still the workspace in front, not the Console.
    dock.focus(&Tab::Console);
    assert_eq!(tab_to_close(&dock), Some(Tab::Canvas("main".into())));
    // Nothing in the middle: nothing to close.
    close_tabs(&mut dock, |t| matches!(t, Tab::Canvas(_)));
    assert_eq!(tab_to_close(&dock), None);
    use crate::editor::keymap::{Action, Shortcut};
    assert_eq!(Action::CloseTab.defaults(), [Shortcut::parse("Ctrl+W").unwrap()]);
}

/// Ctrl+1 to Ctrl+9 go to that tab of the area the user is in; 9 is its last.
#[test]
fn ctrl_and_a_digit_goes_to_that_tab_of_the_area_in_use() {
    let mut dock = default_layout();
    for key in ["a", "b", "c"] {
        open_canvas(&mut dock, key.into());
    }
    assert_eq!(nth_tab(&mut dock, 1), Some(Tab::Canvas("a".into())));
    assert_eq!(nth_tab(&mut dock, 3), Some(Tab::Canvas("c".into())));
    assert_eq!(nth_tab(&mut dock, 9), Some(Tab::Canvas("c".into())), "9 is the last one");
    assert_eq!(nth_tab(&mut dock, 4), None, "there is no fourth");
    // In the bottom panels: their tabs.
    dock.focus(&Tab::Console);
    assert_eq!(nth_tab(&mut dock, 2), Some(Tab::Problems));
    assert_eq!(nth_tab(&mut dock, 9), Some(Tab::Problems));
}

/// A closed tab is remembered with its place among its area's tabs, and
/// goes back there; builders only with what they were editing.
#[test]
fn a_closed_tab_goes_back_where_it_was() {
    use super::closed::{places, remembered};
    let mut dock = default_layout();
    for key in ["a", "b", "c"] {
        open_canvas(&mut dock, key.into());
    }
    let b = Tab::Canvas("b".into());
    let (anchor, index) = places(&dock)[&b].clone();
    assert_eq!((anchor.clone(), index), (Some(Tab::Canvas("a".into())), 1));
    dock.remove(&b);
    dock.put(b.clone(), &Target::Tabs { anchor: anchor.unwrap(), index });
    let middle = leaves(&dock).into_iter().find(|l| l.contains(&b)).unwrap();
    assert_eq!(middle, [Tab::Canvas("a".into()), b, Tab::Canvas("c".into())], "between the two again");
    // Alone in its area, it has no neighbour to go back to.
    assert_eq!(places(&dock)[&Tab::Inspector], (None, 0));
    assert!(remembered(&Tab::Canvas("a".into()), false) && remembered(&Tab::Settings, false) && remembered(&Tab::Console, false));
    let builder = Tab::Builder(crate::builders::Kind::Layout, 7);
    assert!(remembered(&builder, true) && !remembered(&builder, false), "a builder only with its draft");
    assert!(!remembered(&Tab::LayoutBuilder, true), "an earlier version's builder tab: not at all");
    assert!(!remembered(&Tab::Export, true) && !remembered(&Tab::Start, false) && !remembered(&Tab::ServerConsole, false));
    use crate::editor::keymap::{Action, Shortcut};
    assert_eq!(Action::ReopenTab.defaults(), [Shortcut::parse("Ctrl+Shift+T").unwrap()]);
}

/// The search box keeps out of the way of the menus and of what is beside
/// Run: it gets narrower, moves off the middle, or is left out.
#[test]
fn the_search_box_fits_between_the_menus_and_the_buttons() {
    use super::menus::search_place;
    let bar = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(1440.0, 34.0));
    // Room enough: in the middle, as wide as it likes.
    let r = search_place(bar, 360.0, 1120.0).unwrap();
    assert_eq!((r.center().x, r.width()), (720.0, crate::app::titlebar::SEARCH_W));
    // Local | Remote beside Run reaches into the middle: it moves left.
    let r = search_place(bar, 360.0, 860.0).unwrap();
    assert!(r.right() <= 848.0 && r.left() >= 372.0, "{r:?}");
    assert_eq!(r.width(), crate::app::titlebar::SEARCH_W);
    // A narrow window: narrower, between the two.
    let narrow = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(900.0, 34.0));
    let r = search_place(narrow, 360.0, 620.0).unwrap();
    assert_eq!((r.left(), r.right()), (372.0, 608.0));
    // No room: none.
    assert!(search_place(narrow, 360.0, 500.0).is_none());
}

/// Applying Light theme updates both egui theme slots so an OS or harness
/// dark-mode preference can never leak stock dark inputs or invisible menus.
#[test]
fn light_theme_sets_light_visuals_on_both_egui_theme_slots() {
    let plugins = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
    let ed = Editor::new(vec![plugins], Some("light")).unwrap();
    assert!(!ed.theme.dark, "light theme is not dark");
    let ctx = egui::Context::default();
    ed.theme.apply(&ctx);
    for slot in [egui::Theme::Light, egui::Theme::Dark] {
        let v = ctx.style_of(slot).visuals.clone();
        assert!(!v.dark_mode, "{slot:?} slot must use light visuals");
        let bg = v.extreme_bg_color;
        let bg_luma = bg.r() as u32 + bg.g() as u32 + bg.b() as u32;
        assert!(bg_luma > 550, "{slot:?} input fill too dark: {bg:?}");
        let fg = v.widgets.inactive.fg_stroke.color;
        let fg_luma = fg.r() as u32 + fg.g() as u32 + fg.b() as u32;
        assert!(fg_luma < 200, "{slot:?} text ink too bright on light theme: {fg:?}");
    }
}

/// Inspector pick fields (`pick: "file"` and `by_id` pickers) stay single-row
/// height in top-down panels, and narrow Inspector headers keep `#id` inside.
#[test]
fn inspector_pick_fields_stay_compact_and_narrow_header_never_clips() {
    use egui_kittest::Harness;
    use egui_kittest::kittest::Queryable;

    let plugins = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
    let dir = std::env::temp_dir().join(format!("xc-ui-inv-insp-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut p = circuit_core::Project::create(&dir, "InspTest", "discord-bot").unwrap();
    let ws: circuit_core::Workspace = serde_json::from_value(serde_json::json!({
        "name": "Main",
        "nodes": {
            "1": { "block": "core.read_file@1", "at": [40, 40], "values": { "path": "notes.txt", "as": "text" } },
            "2": { "block": "discord.send_message@3", "at": [320, 40], "values": { "mode": "send", "channel": "123456", "text": "hi" } }
        },
        "links": []
    }))
    .unwrap();
    p.workspaces.insert("main".into(), ws);
    p.save().unwrap();

    let mut ed = Editor::new(vec![plugins], Some("graphite")).unwrap();
    ed.prefs.language = crate::i18n::ENGLISH.into();
    ed.apply_language();
    ed.open_project(&dir);
    ed.selected = Some(("main".into(), "1".into()));

    let mut h = Harness::builder().with_size(egui::vec2(260.0, 700.0)).build_ui(move |ui| {
        crate::pages::panels::inspector(ui, &mut ed);
    });
    h.run_steps(4);
    let path_label = h.query_all_by_label("Path").map(|n| n.rect()).min_by(|a, b| a.top().total_cmp(&b.top())).unwrap();
    let pick_btn = h.get_by_label("Pick a file from the project folder").rect();
    assert!(
        pick_btn.top() - path_label.bottom() < 48.0,
        "Inspector pick field stretched vertically: label={path_label:?}, pick_btn={pick_btn:?}"
    );
    assert!(pick_btn.height() <= 40.0, "pick button height unexpected: {pick_btn:?}");

    // Narrow Inspector (180px): long block title truncates and `#2` stays inside the panel.
    let plugins2 = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
    let mut ed2 = Editor::new(vec![plugins2], Some("graphite")).unwrap();
    ed2.prefs.language = crate::i18n::ENGLISH.into();
    ed2.apply_language();
    ed2.open_project(&dir);
    ed2.selected = Some(("main".into(), "2".into()));
    let mut h2 = Harness::builder().with_size(egui::vec2(180.0, 640.0)).build_ui(move |ui| {
        crate::pages::panels::inspector(ui, &mut ed2);
    });
    h2.run_steps(4);
    let badge = h2.get_by_label("#2").rect();
    assert!(badge.right() <= 181.0, "narrow Inspector #2 badge clipped past right edge: {badge:?}");

    let _ = std::fs::remove_dir_all(&dir);
}

/// Core screens and builders render cleanly across Dark, Light, Narrow and German
/// without panics, keeping key controls (Slash command editor, Layout Builder Hide, etc.) visible.
#[test]
fn core_screens_and_builders_render_across_themes_sizes_and_locales() {
    use egui_kittest::Harness;
    use egui_kittest::kittest::Queryable;

    let plugins = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
    let examples = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples");
    let dir = std::env::temp_dir().join(format!("xc-ui-smoke-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut p = circuit_core::Project::create(&dir, "Smoke Bot", "discord-bot").unwrap();
    let ws: circuit_core::Workspace = serde_json::from_value(serde_json::json!({
        "name": "Main",
        "nodes": {
            "1": { "block": "discord.build_embed@2", "at": [40, 40], "values": { "embed": { "title": "Hi", "color": "#5865F2" } } },
            "2": { "block": "discord.build_layout@1", "at": [340, 40], "values": { "layout": { "components": [{ "type": 10, "content": "Hello" }] } } },
            "3": { "block": "discord.show_modal@1", "at": [640, 40], "values": { "form": { "title": "Form", "custom_id": "f1", "components": [] } } },
            "4": { "block": "core.build_canvas@1", "at": [940, 40], "values": { "canvas": { "width": 400, "height": 200, "background": "#1E1F22", "layers": [] } } }
        },
        "links": []
    }))
    .unwrap();
    p.workspaces.insert("main".into(), ws);
    p.meta.data.insert(
        crate::builders::slash::DATA_KEY.into(),
        serde_json::json!([{ "name": "ping", "description": "Answers pong", "contexts": ["guild"], "installs": ["guild"], "options": [] }]),
    );
    p.save().unwrap();

    for (theme_id, lang, size) in [
        ("graphite", crate::i18n::ENGLISH, egui::vec2(1440.0, 900.0)),
        ("light", crate::i18n::ENGLISH, egui::vec2(1440.0, 900.0)),
        ("graphite", crate::i18n::ENGLISH, egui::vec2(1024.0, 700.0)),
        ("graphite", "de", egui::vec2(1280.0, 820.0)),
    ] {
        let mut ed = Editor::new(vec![plugins.clone()], Some(theme_id)).unwrap();
        ed.examples_dir = Some(examples.clone());
        ed.prefs.language = lang.into();
        ed.prefs.setup_done = true;
        ed.apply_language();
        ed.restyle();
        ed.open_project(&dir);
        let bundled = Some(plugins.clone());
        let mut h = Harness::builder().with_size(size).build_eframe(move |cc| {
            let _ = crate::ui::fonts::install_with(&cc.egui_ctx, None);
            ed.theme.apply(&cc.egui_ctx);
            CircuitApp::with_editor(cc, ed, default_layout(), bundled)
        });
        h.run_steps(4);

        // Open Slash Commands: on 1440px default layout the command editor is immediately visible beside the list.
        crate::builders::slash::open(&mut h.state_mut().ed);
        h.state_mut().sync_dialog_tabs();
        h.state_mut().dock.focus(&Tab::SlashCommands);
        h.run_steps(4);
        if size.x >= 1400.0 && lang == crate::i18n::ENGLISH {
            assert!(h.query_by_label("Description").is_some(), "Slash Commands editor should be visible at {size:?}");
        }

        // Open all 4 block builders and verify they render without panic or clipping Hide on 1440px Layout Builder.
        for (kind, node, field) in [
            (crate::builders::Kind::Embed, "1", "embed"),
            (crate::builders::Kind::Layout, "2", "layout"),
            (crate::builders::Kind::Modal, "3", "form"),
            (crate::builders::Kind::Canvas, "4", "canvas"),
        ] {
            let id = crate::builders::open_for(&mut h.state_mut().ed, kind, "main", node, field).unwrap();
            h.state_mut().sync_dialog_tabs();
            h.state_mut().dock.focus(&Tab::Builder(kind, id));
            h.run_steps(4);
            if kind == crate::builders::Kind::Layout
                && size.x >= 1400.0
                && lang == crate::i18n::ENGLISH
                && let Some(hide) = h.query_by_label("Hide")
            {
                assert!(hide.rect().right() <= size.x, "Layout Builder Hide link clipped off right edge: {:?}", hide.rect());
            }
        }

        // Bot Settings, Export, Backups, App Settings
        {
            let app = h.state_mut();
            app.bot.open_settings(&mut app.ed);
            app.bot.open_export(&app.ed);
            app.open_settings();
            open_center(&mut app.dock, Tab::Backups);
            app.sync_dialog_tabs();
        }
        for tab in [Tab::BotSettings, Tab::Export, Tab::Backups, Tab::Settings] {
            h.state_mut().dock.focus(&tab);
            h.run_steps(3);
        }
    }

    let _ = std::fs::remove_dir_all(&dir);
}

/// Controls sitting in the same toolbar row (Console: Local|Remote switch,
/// Clear button, filter chips, Filter input) and form rows (Start page search +
/// buttons) share one exact height so toolbars line up cleanly.
#[test]
fn toolbar_and_form_rows_share_uniform_control_heights() {
    use egui_kittest::Harness;
    use egui_kittest::kittest::Queryable;

    let plugins = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
    let dir = std::env::temp_dir().join(format!("xc-ui-heights-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut p = circuit_core::Project::create(&dir, "Height Bot", "discord-bot").unwrap();
    p.save().unwrap();

    let mut ed = Editor::new(vec![plugins], Some("graphite")).unwrap();
    ed.prefs.language = crate::i18n::ENGLISH.into();
    ed.apply_language();
    ed.open_project(&dir);
    let mut hosting = crate::bot::hosting::HostingUi::new();
    hosting.populate_demo_for_shots(&mut ed);
    hosting.console_remote = false;

    let mut h = Harness::builder().with_size(egui::vec2(1100.0, 240.0)).build_ui(move |ui| {
        crate::pages::panels::console(ui, &mut ed, &mut hosting);
    });
    h.run_steps(4);
    let local_h = h.get_by_label("Local").rect().height();
    let remote_h = h.get_by_label("Remote").rect().height();
    let clear_h = h.get_by_label("Clear").rect().height();
    let all_h = h.get_by_label("All").rect().height();
    let filter_h = h.get_by_label("Filter the Console").rect().height();
    for (name, val) in [("Remote", remote_h), ("Clear", clear_h), ("All", all_h), ("Filter", filter_h)] {
        assert!(
            (val - local_h).abs() <= 1.0,
            "Console toolbar height mismatch: Local={local_h:.1}, {name}={val:.1}"
        );
    }

    // Remote Console toolbar: switch and all power buttons share the same height.
    h.get_by_label("Remote").click();
    h.run_steps(4);
    let r_local_h = h.get_by_label("Local").rect().height();
    for name in ["Remote", "Clear", "Start", "Restart", "Stop", "Kill"] {
        let val = h.get_by_label(name).rect().height();
        assert!(
            (val - r_local_h).abs() <= 1.0,
            "Remote console toolbar height mismatch: Local={r_local_h:.1}, {name}={val:.1}"
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}
