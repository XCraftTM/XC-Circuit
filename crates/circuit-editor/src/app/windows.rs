//! Dialog window placement rules: every configuration page (Remote, Export,
//! Git, Host, Live, New Project, Import/Export workspaces) opens as an in-app
//! tab inside the dock so windows stay cohesive. Users can still drag any tab
//! out into its own floating window via the dock.

#[cfg(test)]
mod tests {
    use super::super::*;

    #[test]
    fn a_window_of_its_own_sits_over_the_app_and_fits_the_screen() {
        let app = egui::Rect::from_min_size(egui::pos2(100.0, 100.0), egui::vec2(1400.0, 900.0));
        let (pos, size) = dialog::centered(Some(app), Some(egui::vec2(1920.0, 1080.0)), egui::vec2(700.0, 780.0));
        assert_eq!(size, egui::vec2(700.0, 780.0));
        assert_eq!(pos, egui::pos2(450.0, 160.0));
        // A small screen: it gets shorter instead of hanging off it.
        let (_, size) = dialog::centered(Some(app), Some(egui::vec2(1280.0, 720.0)), egui::vec2(700.0, 780.0));
        assert_eq!(size, egui::vec2(700.0, 600.0));
    }
}
