//! Adapter over the standalone [`circuit_dock`] crate, bridging the editor's
//! [`Theme`] and localized strings.

pub use circuit_dock::{Dir, Dock, DockStrings, DockStyle, DockViewer, Drop, Edge, Node, Target, legacy, prune};

use std::path::Path;

use eframe::egui::{self, Pos2};

use crate::ui::theme::Theme;

/// Maps the editor's [`Theme`] into [`DockStyle`].
pub fn style(theme: &Theme) -> DockStyle {
    DockStyle {
        frame: theme.frame,
        panel: theme.panel,
        panel_header: theme.panel_header,
        field: theme.field,
        line: theme.line,
        accent: theme.accent,
        text: theme.text,
        text_muted: theme.text_muted,
        touch: theme.touch,
        window_suffix: "XC Circuit".into(),
    }
}

/// Localized labels for dock tabs, menus, and detached windows.
pub fn strings() -> DockStrings {
    DockStrings {
        close: t!("Close").into(),
        close_named_template: tf!("Close {name}", name = "{name}"),
        back_into_app: t!("Back into the app").into(),
        back_into_app_tip: t!("Put this back into XC Circuit's window").into(),
        back_into_main: t!("Back into the main window").into(),
        open_in_window: t!("Open in its own window").into(),
        open_in_window_tip: t!("A window outside the app's, to put on another monitor").into(),
    }
}

/// Paints a dragged tab preview using the editor's [`Theme`].
pub fn paint_ghost(ctx: &egui::Context, theme: &Theme, icon: Option<&Path>, title: &str, pos: Pos2) {
    circuit_dock::paint_ghost(ctx, &style(theme), icon, title, pos);
}

/// Paints a dock drop preview using the editor's [`Theme`].
pub fn paint_drop<T>(ctx: &egui::Context, theme: &Theme, drop: &Drop<T>) {
    circuit_dock::paint_drop(ctx, &style(theme), drop);
}
