//! Dialogs over the editor: crash reports, recovering unsaved changes, updates, shortcuts, the new project chooser and the rest.

use crate::ui::kit;
use super::*;

impl CircuitApp {
    /// After a crash: what happened, with a ready bug report.
    pub(super) fn crash_dialog(&mut self, ctx: &egui::Context) {
        // Not over the first-start page (or the tour): it waits until they're done.
        if self.setup.is_some() || self.tour.is_some() {
            return;
        }
        let Some(crash) = self.crash_offer.clone() else { return };
        let theme = self.ed.theme.clone();
        let (mut report, mut open_log, mut later) = (false, false, false);
        // The graphics card's device was lost: said as what it is, not as a
        // mistake to report.
        if crash.graphics.is_some() {
            let close = dialog::show(
                ctx,
                &theme,
                dialog::Spec { id: "crash-graphics", title: t!("The graphics driver stopped"), subtitle: Some(t!("XC Circuit had to close because the graphics card stopped drawing for a moment.")), icon: None, width: 520.0 },
                |ui, part| match part {
                    dialog::Part::Body => {
                        if crate::app::crash::started_again() {
                            ui.label(RichText::new(t!("It started again by itself. Unsaved changes are offered back if there were any.")).size(12.5).color(theme.text));
                            ui.add_space(6.0);
                        }
                        ui.label(RichText::new(t!("This happens when Windows resets a graphics driver that hangs, when the driver is updated while the app is open, after sleep, or when a laptop switches graphics cards or a screen is plugged in or out. It isn't a mistake in XC Circuit.")).size(12.0).color(theme.text_muted));
                        ui.add_space(6.0);
                        ui.label(RichText::new(t!("If it happens often: update the graphics driver, or pick another way to draw in Settings › Window › Graphics.")).size(12.0).color(theme.text_muted));
                    }
                    dialog::Part::Footer => {
                        later = kit::primary_button(ui, &theme, t!("OK")).clicked();
                        open_log = kit::secondary_button(ui, &theme, t!("Show crash log")).clicked();
                    }
                },
            );
            if open_log {
                let _ = open::that(crash.path.parent().unwrap_or(&crash.path));
            }
            if later || close {
                self.ed.prefs.last_crash_seen = crash.at;
                self.crash_offer = None;
            }
            return;
        }
        let close = dialog::show(
            ctx,
            &theme,
            dialog::Spec { id: "crash", title: t!("XC Circuit stopped unexpectedly"), subtitle: Some(t!("Sorry about that. A report helps fix it.")), icon: None, width: 520.0 },
            |ui, part| match part {
                dialog::Part::Body => {
                    ui.label(RichText::new(t!("What went wrong:")).size(12.5).color(theme.text_muted));
                    ui.add(egui::Label::new(RichText::new(&crash.panic).monospace().size(12.0).color(theme.text)).wrap());
                    ui.add_space(6.0);
                    ui.label(RichText::new(t!("Report on GitHub opens a bug report with this filled in; you can read and change everything before sending it. Please attach the crash log too.")).size(12.0).color(theme.text_muted));
                }
                dialog::Part::Footer => {
                    report = kit::primary_button(ui, &theme, t!("Report on GitHub")).clicked();
                    open_log = kit::secondary_button(ui, &theme, t!("Show crash log")).clicked();
                    later = kit::secondary_button(ui, &theme, t!("Not now")).clicked();
                }
            },
        );
        if report {
            let _ = open::that(crate::app::crash::report_url(crate::app::crash::Report::Crash(&crash)));
        }
        if open_log {
            let _ = open::that(crash.path.parent().unwrap_or(&crash.path));
        }
        if report || later || close {
            self.ed.prefs.last_crash_seen = crash.at;
            self.crash_offer = None;
        }
    }

    /// After a crash: offers the unsaved changes that were left behind.
    /// Asks before the open project's own plugins load (see `editor::trust`).
    /// Asks before replacing an already installed plugin from a .zip file.
    pub(super) fn plugin_replace_dialog(&mut self, ctx: &egui::Context, theme: &crate::ui::theme::Theme) {
        let Some((path, name)) = self.plugin_replace_ask.clone() else { return };
        let icon = self.ed.reg.icons.get("alert").cloned();
        let (mut replace, mut cancel) = (false, false);
        let close = dialog::show(
            ctx,
            theme,
            dialog::Spec { id: "plugin-replace", title: t!("Install a plugin"), subtitle: None, icon: icon.as_deref(), width: 460.0 },
            |ui, part| match part {
                dialog::Part::Body => {
                    ui.label(RichText::new(tf!("{name} is installed already. Replace it with the version in this file?", name = name)).size(13.5).color(theme.text));
                }
                dialog::Part::Footer => {
                    replace = kit::primary_button(ui, theme, t!("Replace")).clicked();
                    cancel = kit::secondary_button(ui, theme, t!("Cancel")).clicked();
                }
            },
        );
        if replace {
            self.plugin_replace_ask = None;
            self.install_plugin_zip_force(&path, ctx);
        } else if cancel || close {
            self.plugin_replace_ask = None;
        }
    }

    /// Confirmation modal for upgrading a legacy layout 1/2 project to layout 3.
    pub(super) fn upgrade_layout_dialog(&mut self, ctx: &egui::Context, theme: &crate::ui::theme::Theme) {
        if !self.upgrade_layout_ask {
            return;
        }
        if !self.ed.project.as_ref().is_some_and(|p| p.is_legacy_layout()) {
            self.upgrade_layout_ask = false;
            return;
        }
        let icon = self.ed.reg.icons.get("package").cloned();
        let bot_running = self.bot.state != BotState::Stopped;
        let (mut upgrade, mut cancel) = (false, false);
        let close = dialog::show(
            ctx,
            theme,
            dialog::Spec {
                id: "upgrade-project-layout",
                title: t!("Upgrade project layout?"),
                subtitle: Some(t!("Turn this project into a directly runnable bot folder")),
                icon: icon.as_deref(),
                width: 520.0,
            },
            |ui, part| match part {
                dialog::Part::Body => {
                    ui.label(RichText::new(t!("What will happen:")).size(13.0).strong().color(theme.text));
                    ui.add_space(6.0);
                    for line in [
                        t!("Saves a backup snapshot first so you can always restore."),
                        t!("Moves project files (circuit.project.json, workspaces/, commands/) into .circuit/."),
                        t!("Moves store.json, SQLite files and files from .circuit/data/files/ into the project root without overwriting existing files."),
                        t!("Moves saved bot secrets from the system credential store into .env."),
                        t!("Updates .gitignore and creates runnable index.js and package.json files."),
                    ] {
                        ui.label(RichText::new(format!("• {line}")).size(12.5).color(theme.text_muted));
                        ui.add_space(3.0);
                    }
                    if bot_running {
                        ui.add_space(6.0);
                        ui.label(RichText::new(t!("The running bot will be stopped first.")).size(12.5).color(theme.warning));
                    }
                    ui.add_space(6.0);
                    ui.label(RichText::new(t!("Note: XC Circuit 0.4 or older can't open projects in the new layout.")).size(12.0).color(theme.text_muted));
                }
                dialog::Part::Footer => {
                    upgrade = kit::primary_button(ui, theme, t!("Upgrade layout")).clicked();
                    cancel = kit::secondary_button(ui, theme, t!("Cancel")).clicked();
                }
            },
        );
        if upgrade {
            self.upgrade_layout_ask = false;
            self.perform_layout_upgrade();
        } else if cancel || close {
            self.upgrade_layout_ask = false;
        }
    }

    /// Executes the explicit layout 1/2 -> layout 3 upgrade for the open project.
    pub(super) fn perform_layout_upgrade(&mut self) {
        if self.bot.state != BotState::Stopped {
            self.bot.stop(&mut self.ed);
        }
        self.ed.finish_saving();
        let Some(project) = self.ed.project.as_ref() else { return };
        if !project.is_legacy_layout() {
            return;
        }
        if let Err(e) = self.ed.backups.snapshot(project, "Before layout upgrade") {
            let msg = tf!("Couldn't create a backup before upgrading, so nothing was changed: {error}", error = format!("{e:#}"));
            self.ed.log(Level::Error, msg.clone());
            self.ed.notes.push((Level::Error, msg));
            return;
        }
        let token_env = self.ed.token_env().to_string();
        let mut secret_keys = crate::bot::settings::secret_keys(&self.ed);
        if !secret_keys.iter().any(|(k, _)| k == "token") {
            secret_keys.insert(0, ("token".into(), "Bot token".into()));
        }
        let report = match self.ed.project.as_mut().expect("project checked").migrate_to_layout_3() {
            Ok(r) => r,
            Err(e) => {
                let msg = tf!("Layout upgrade failed: {error}", error = format!("{e:#}"));
                self.ed.log(Level::Error, msg.clone());
                self.ed.notes.push((Level::Error, msg));
                return;
            }
        };
        let root = self.ed.project.as_ref().expect("project open").root.clone();
        let secrets_moved = match circuit_runner::secrets::migrate_bot_secrets_to_env(&root, &token_env, &secret_keys) {
            Ok(n) => n,
            Err(e) => {
                let msg = tf!("Project upgraded, but moving secrets to .env failed: {error}", error = format!("{e:#}"));
                self.ed.log(Level::Warn, msg.clone());
                self.ed.notes.push((Level::Warn, msg));
                0
            }
        };
        if let Err(e) = self.ed.write_runnable_now() {
            let msg = tf!("Project upgraded, but couldn't write index.js: {error}", error = e);
            self.ed.log(Level::Warn, msg.clone());
            self.ed.notes.push((Level::Warn, msg));
        }
        if let Some(p) = self.ed.project.as_ref() {
            self.ed.history.reset_saved(p);
        }
        self.ed.edited = false;
        self.upgrade_banner_dismissed = None;
        self.stored = Default::default();
        self.restore = Default::default();
        if self.bot.settings.is_some() {
            self.bot.open_settings(&mut self.ed);
        }
        self.ed.fetch_bot_profile();

        let mut parts: Vec<String> = Vec::new();
        if report.moved_store {
            parts.push("store.json".to_string());
        }
        if !report.moved_databases.is_empty() {
            parts.push(tf!("{count} databases", count = report.moved_databases.len()));
        }
        if report.moved_files > 0 {
            parts.push(tf!("{count} files", count = report.moved_files));
        }
        if secrets_moved > 0 {
            parts.push(tf!("{count} secrets into .env", count = secrets_moved));
        }
        let summary = if parts.is_empty() {
            t!("Project upgraded to the portable folder layout. It is now directly runnable with node index.js.").to_string()
        } else {
            tf!("Project upgraded to the portable folder layout (moved {details}).", details = parts.join(", "))
        };
        self.ed.log(Level::Success, summary.clone());
        self.ed.notes.push((Level::Success, summary));
        if !report.skipped_files.is_empty() {
            let warn = tf!("Some files stayed in .circuit/data/files because they already existed or are reserved: {files}", files = report.skipped_files.join(", "));
            self.ed.log(Level::Warn, warn.clone());
            self.ed.notes.push((Level::Warn, warn));
        }
    }

    pub(super) fn own_plugins_dialog(&mut self, ctx: &egui::Context, theme: &crate::ui::theme::Theme) {
        if !self.ed.plugin_ask || self.ed.plugins_waiting.is_empty() {
            return;
        }
        let names: Vec<String> = self.ed.plugins_waiting.iter().map(|o| if o.name == o.id { o.id.clone() } else { format!("{} ({})", o.name, o.id) }).collect();
        let icon = self.ed.reg.icons.get("alert").cloned();
        let (mut load, mut later) = (false, false);
        let close = dialog::show(
            ctx,
            theme,
            dialog::Spec { id: "own-plugins", title: t!("Load this project's plugins?"), subtitle: None, icon: icon.as_deref(), width: 480.0 },
            |ui, part| match part {
                dialog::Part::Body => {
                    ui.label(RichText::new(t!("This project brings its own plugins:")).size(13.5).color(theme.text));
                    ui.add_space(4.0);
                    for name in &names {
                        ui.label(RichText::new(format!("· {name}")).size(13.0).strong().color(theme.text));
                    }
                    ui.add_space(8.0);
                    ui.label(RichText::new(t!("Plugins hold code that runs on your computer: their blocks run in your bot, with the same access as any program. Load them only if you trust where this project comes from.")).size(12.5).color(theme.text_muted));
                    ui.add_space(4.0);
                    ui.label(RichText::new(t!("Without them the project opens as usual; blocks from these plugins show as not installed.")).size(12.5).color(theme.text_muted));
                }
                dialog::Part::Footer => {
                    load = kit::primary_button(ui, theme, t!("Load them")).clicked();
                    later = kit::secondary_button(ui, theme, t!("Not now")).clicked();
                }
            },
        );
        if load {
            self.ed.trust_own_plugins();
            self.reload_plugins(ctx);
        } else if later || close {
            self.ed.plugin_ask = false;
        }
    }

    pub(super) fn recovery_dialog(&mut self, ctx: &egui::Context, theme: &crate::ui::theme::Theme) {
        let Some(rec) = &self.ed.recovery_offer else { return };
        let Some(project) = &self.ed.project else { return };
        let changes = circuit_core::backup::compare(&rec.workspaces, &project.workspaces);
        let changed: Vec<String> = changes
            .iter()
            .filter_map(|(_, name, c)| match c {
                circuit_core::backup::Change::Same => None,
                circuit_core::backup::Change::Changed => Some(format!("{name} (changed)")),
                circuit_core::backup::Change::OnlyInBackup => Some(format!("{name} (new)")),
                circuit_core::backup::Change::OnlyNow => Some(format!("{name} (deleted)")),
            })
            .collect();
        let when = format!("{} ({})", crate::editor::local_time(rec.saved_at), crate::editor::ago(rec.saved_at));
        let icon = self.ed.reg.icons.get("clock").cloned();
        let (mut restore, mut discard) = (false, false);
        dialog::show(
            ctx,
            theme,
            dialog::Spec { id: "recovery", title: t!("Unsaved changes found"), subtitle: Some(t!("XC Circuit didn't close normally last time")), icon: icon.as_deref(), width: 500.0 },
            |ui, part| match part {
                dialog::Part::Body => {
                    ui.label(RichText::new(format!("Changes to {} from {when} weren't saved.", project.meta.name)).size(13.5).color(theme.text));
                    ui.add_space(6.0);
                    if changed.is_empty() {
                        ui.label(RichText::new(t!("They change the project's settings.")).size(12.5).color(theme.text_muted));
                    } else {
                        for c in &changed {
                            ui.label(RichText::new(format!("• {c}")).size(12.5).color(theme.text_muted));
                        }
                    }
                    ui.add_space(6.0);
                    ui.label(RichText::new(t!("Bring them back as unsaved changes, then save to keep them.")).size(12.5).color(theme.text_muted));
                }
                dialog::Part::Footer => {
                    restore = kit::primary_button(ui, theme, t!("Bring them back")).clicked();
                    discard = kit::secondary_button(ui, theme, t!("Discard")).clicked();
                }
            },
        );
        if restore && let Some(rec) = self.ed.recovery_offer.take() {
            self.ed.apply_recovery(rec);
        } else if discard {
            self.ed.recovery_offer = None;
            self.ed.clear_recovery();
        }
    }

    /// Help › Check for Updates: opens the Updates window and looks for a newer
    /// app and newer blocks.
    pub(super) fn check_for_updates(&mut self) {
        self.updates_open = true;
        self.block_updates.done = None;
        self.updater.check(true);
        self.block_updates.check(true);
    }

    /// The Updates window: what a check by hand found, for the app and for
    /// each block plugin, with Update Blocks and Download Blocks Again.
    fn updates_dialog(&mut self, ctx: &egui::Context) {
        use crate::plugins::updates::{Status, again, rows};
        if !self.updates_open {
            return;
        }
        // It speaks for itself: the other update windows stay closed meanwhile.
        self.updater.show = false;
        self.block_updates.show = false;
        let theme = self.ed.theme.clone();
        let current = env!("CARGO_PKG_VERSION");
        let loaded: Vec<(String, String)> = self.ed.reg.plugins.iter().map(|p| (p.manifest.id.clone(), p.manifest.version.clone())).collect();
        let index = self.block_updates.last.clone();
        let rows = index.as_ref().and_then(|i| i.as_ref().ok()).map(|i| rows(i, &loaded)).unwrap_or_default();
        let again = index.as_ref().and_then(|i| i.as_ref().ok()).map(|i| again(i, &loaded)).unwrap_or_default();
        let newer: Vec<_> = rows.iter().filter(|r| r.status == Status::Newer).map(|r| r.entry.clone()).collect();
        let checking = self.updater.checking() || self.block_updates.checking();
        let installing = self.block_updates.installing();
        if checking || installing {
            ctx.request_repaint_after(std::time::Duration::from_millis(200));
        }
        let available = self.updater.available.clone();
        let app_check = self.updater.last.clone();
        let done = self.block_updates.done.clone();
        // Installed with the Setup, or an AppImage: the app updates itself from here.
        let install = crate::app::updater::Install::current();
        let asset = available.as_ref().and_then(|r| install.asset(r).cloned());
        let progress = self.updater.progress();
        if progress.is_some() {
            ctx.request_repaint_after(std::time::Duration::from_millis(200));
        }
        let (mut update, mut redo, mut check, mut see_app, mut ok, mut update_app) = (false, false, false, false, false, false);
        let close = dialog::show(
            ctx,
            &theme,
            dialog::Spec { id: "updates", title: t!("Updates"), subtitle: Some(&tf!("You have XC Circuit {version}.", version = current)), icon: None, width: 520.0 },
            |ui, part| match part {
                dialog::Part::Body => {
                    let muted = |ui: &mut egui::Ui, text: &str| {
                        ui.label(RichText::new(text).size(12.5).color(theme.text_muted));
                    };
                    let checking_row = |ui: &mut egui::Ui| {
                        ui.horizontal(|ui| {
                            ui.spinner();
                            ui.label(RichText::new(t!("Checking…")).color(theme.text_muted));
                        });
                    };
                    kit::section(ui, &theme, t!("The app"));
                    if self.updater.checking() {
                        checking_row(ui);
                    } else if let Some(r) = &available {
                        ui.horizontal_wrapped(|ui| {
                            ui.label(RichText::new(tf!("XC Circuit {version} is available.", version = r.version)).strong().color(theme.text));
                            if asset.is_some() {
                                see_app = ui.link(t!("What's new…")).clicked();
                            } else {
                                see_app = ui.link(t!("See what's new and update…")).clicked();
                            }
                        });
                        // Updates itself, with the button at the bottom right.
                        if let Some(p) = progress {
                            ui.add_space(4.0);
                            muted(ui, &tf!("Downloading… {percent} %", percent = (p * 100.0).round() as u32));
                        }
                    } else {
                        match &app_check {
                            Some(Err(e)) => {
                                ui.label(RichText::new(tf!("Couldn't ask GitHub: {error}", error = e)).color(theme.warning));
                            }
                            Some(Ok(())) => muted(ui, &tf!("{version} is the latest version.", version = current)),
                            None => {}
                        }
                    }
                    ui.add_space(8.0);
                    kit::section(ui, &theme, t!("Blocks"));
                    if self.block_updates.checking() {
                        checking_row(ui);
                    } else {
                        match &index {
                            Some(Err(e)) => {
                                ui.label(RichText::new(tf!("Couldn't ask GitHub: {error}", error = e)).color(theme.warning));
                            }
                            Some(Ok(_)) if rows.is_empty() => muted(ui, t!("None of the published blocks are loaded here.")),
                            Some(Ok(_)) => {
                                egui::Grid::new("block-update-rows").num_columns(3).spacing([16.0, 6.0]).show(ui, |ui| {
                                    for r in &rows {
                                        ui.label(RichText::new(&r.entry.name).strong().color(theme.text));
                                        ui.label(RichText::new(&r.current).color(theme.text_muted));
                                        let (text, color) = match &r.status {
                                            Status::UpToDate => (t!("Up to date").to_string(), theme.text_muted),
                                            Status::Newer => (tf!("{version} is available", version = r.entry.version), theme.accent),
                                            Status::NeedsApp(app) => (tf!("{version} needs XC Circuit {app}", version = r.entry.version, app = app), theme.warning),
                                            Status::Older => (tf!("Newer than the published {version}", version = r.entry.version), theme.text_muted),
                                        };
                                        ui.label(RichText::new(text).color(color));
                                        ui.end_row();
                                    }
                                });
                            }
                            None => {}
                        }
                    }
                    if installing {
                        ui.add_space(6.0);
                        ui.horizontal(|ui| {
                            ui.spinner();
                            ui.label(RichText::new(t!("Downloading the blocks…")).color(theme.text_muted));
                        });
                    }
                    match &done {
                        Some(Ok(list)) => {
                            ui.add_space(6.0);
                            ui.label(RichText::new(tf!("Updated: {plugins}", plugins = list.join(", "))).color(theme.accent));
                        }
                        Some(Err(e)) => {
                            ui.add_space(6.0);
                            ui.label(RichText::new(tf!("Couldn't update the blocks: {error}", error = e)).color(theme.error));
                        }
                        None => {}
                    }
                    ui.add_space(6.0);
                    muted(ui, t!("Your projects keep working: blocks that changed are upgraded when a project opens. Help › Undo Block Updates goes back."));
                }
                dialog::Part::Footer => {
                    let busy = checking || installing || progress.is_some();
                    // One button for everything there is: the blocks and the
                    // app; it restarts only when the app itself updates.
                    if let Some(a) = &asset {
                        let label = match progress {
                            Some(p) => tf!("Downloading… {percent} %", percent = (p * 100.0).round() as u32),
                            None => t!("Update and restart").to_string(),
                        };
                        let tip = tf!("Updates the blocks too, downloads {size} MB and installs it when XC Circuit closes, then opens it again. You're asked about unsaved changes first.", size = (a.size as f64 / 1e6).round());
                        update_app = ui.add_enabled_ui(!busy, |ui| kit::primary_button(ui, &theme, &label)).inner.on_hover_text(tip).clicked();
                        update = update_app && !newer.is_empty();
                    } else if !newer.is_empty() {
                        update = ui.add_enabled_ui(!busy, |ui| kit::primary_button(ui, &theme, t!("Update blocks"))).inner.clicked();
                    } else {
                        ok = kit::primary_button(ui, &theme, t!("Close")).clicked();
                    }
                    redo = ui
                        .add_enabled_ui(!busy && !again.is_empty(), |ui| kit::secondary_button(ui, &theme, t!("Download blocks again")))
                        .inner
                        .on_hover_text(t!("Downloads the newest published blocks again, even the ones you have, and replaces the downloaded copies. For when blocks seem out of date or broken."))
                        .clicked();
                    check = ui.add_enabled_ui(!busy, |ui| kit::secondary_button(ui, &theme, t!("Check again"))).inner.clicked();
                }
            },
        );
        if update_app && let Some(a) = &asset {
            self.updater.download(&install, a);
            self.updater.restart_when_ready = true;
        }
        if update {
            self.block_updates.install_entries(newer);
        }
        if redo {
            self.block_updates.install_entries(again);
        }
        if check {
            self.check_for_updates();
        }
        if see_app {
            self.updates_open = false;
            self.updater.show = true;
        } else if (close || ok) && !installing {
            self.updates_open = false;
        }
    }

    /// What's new in an available update, with its download.
    /// Newer bundled blocks: what they are, with Update and Later.
    pub(super) fn block_updates_window(&mut self, ctx: &egui::Context) {
        if !self.block_updates.show || self.block_updates.offers.is_empty() {
            return;
        }
        let theme = self.ed.theme.clone();
        let offers = self.block_updates.offers.clone();
        let installing = self.block_updates.installing();
        // An app update that installs itself goes along with the same button.
        let install = crate::app::updater::Install::current();
        let app_asset = self.updater.available.as_ref().and_then(|r| install.asset(r).cloned());
        let app_version = self.updater.available.as_ref().map(|r| r.version.clone());
        let downloading = self.updater.progress().is_some();
        let (mut update, mut later) = (false, false);
        let close = dialog::show(
            ctx,
            &theme,
            dialog::Spec {
                id: "block-updates",
                title: t!("Block updates are available"),
                subtitle: Some(t!("New and improved blocks, without updating the app.")),
                icon: None,
                width: 480.0,
            },
            |ui, part| match part {
                dialog::Part::Body => {
                    for o in &offers {
                        ui.horizontal(|ui| {
                            ui.label(RichText::new(&o.entry.name).strong().color(theme.text));
                            // In words: egui's fonts have no arrow.
                            ui.label(RichText::new(tf!("{from} to {to}", from = o.current, to = o.entry.version)).color(theme.text_muted));
                        });
                    }
                    if let (Some(_), Some(v)) = (&app_asset, &app_version) {
                        ui.add_space(4.0);
                        ui.horizontal(|ui| {
                            ui.label(RichText::new(t!("XC Circuit")).strong().color(theme.text));
                            ui.label(RichText::new(tf!("{from} to {to}", from = env!("CARGO_PKG_VERSION"), to = v)).color(theme.text_muted));
                        });
                    }
                    ui.add_space(6.0);
                    ui.label(RichText::new(t!("Your projects keep working: blocks that changed are upgraded when a project opens. Help › Undo Block Updates goes back.")).size(12.0).color(theme.text_muted));
                }
                dialog::Part::Footer => {
                    let label = if installing || downloading {
                        t!("Updating…")
                    } else if app_asset.is_some() {
                        t!("Update and restart")
                    } else {
                        t!("Update")
                    };
                    update = ui.add_enabled_ui(!installing && !downloading, |ui| kit::primary_button(ui, &theme, label)).inner.clicked();
                    later = kit::secondary_button(ui, &theme, t!("Later")).clicked();
                }
            },
        );
        if update {
            self.block_updates.install_all();
            if let Some(a) = &app_asset {
                self.updater.download(&install, a);
                self.updater.restart_when_ready = true;
                self.updater.show = false;
            }
        }
        if (later || close) && !installing {
            self.block_updates.show = false;
        }
    }

    pub(super) fn update_window(&mut self, ctx: &egui::Context) {
        let Some(r) = self.updater.available.clone().filter(|_| self.updater.show) else { return };
        let theme = self.ed.theme.clone();
        // Installed with the Setup, or an AppImage: it updates itself.
        let install = crate::app::updater::Install::current();
        let asset = install.asset(&r).cloned();
        let progress = self.updater.progress();
        let (mut download, mut update, mut skip, mut later) = (false, false, false, false);
        let close = dialog::show(
            ctx,
            &theme,
            dialog::Spec {
                id: "update",
                title: &tf!("XC™ Circuit {version} is available", version = r.version),
                subtitle: Some(&tf!("You have {version}.", version = env!("CARGO_PKG_VERSION"))),
                icon: None,
                width: 520.0,
            },
            |ui, part| match part {
                dialog::Part::Body => {
                    kit::section(ui, &theme, t!("What's new"));
                    egui::ScrollArea::vertical().max_height(300.0).show(ui, |ui| {
                        if r.notes.trim().is_empty() {
                            ui.label(RichText::new(t!("The release has no notes.")).size(12.5).color(theme.text_muted));
                        } else {
                            crate::ui::notes::show(ui, &theme, &r.notes, 12.5);
                        }
                    });
                }
                dialog::Part::Footer => {
                    if let Some(a) = &asset {
                        let label = match progress {
                            Some(p) => tf!("Downloading… {percent} %", percent = (p * 100.0).round() as u32),
                            None => t!("Update and restart").to_string(),
                        };
                        let tip = tf!("Downloads {size} MB and installs it when XC Circuit closes, then opens it again. You're asked about unsaved changes first.", size = (a.size as f64 / 1e6).round());
                        update = ui.add_enabled_ui(progress.is_none(), |ui| kit::primary_button(ui, &theme, &label)).inner.on_hover_text(tip).clicked();
                    } else {
                        download = kit::primary_button(ui, &theme, t!("Download")).on_hover_text(&r.url).clicked();
                    }
                    later = kit::secondary_button(ui, &theme, t!("Later")).clicked();
                    skip = kit::secondary_button(ui, &theme, t!("Skip this version")).on_hover_text(t!("Not mentioned at start any more; Help › Check for Updates still finds it")).clicked();
                }
            },
        );
        if download {
            crate::editor::open_link(&r.url);
        }
        if update && let Some(a) = &asset {
            // Newer blocks come along, before the app restarts.
            if !self.block_updates.offers.is_empty() && !self.block_updates.installing() {
                self.block_updates.install_all();
                self.block_updates.show = false;
            }
            self.updater.download(&install, a);
            self.updater.restart_when_ready = true;
        }
        if skip {
            self.ed.prefs.skipped_update = Some(r.version.clone());
            self.updater.available = None;
        }
        // Downloading, the window stays: when the download is done, the app closes.
        if download || skip || later || close {
            self.updater.show = false;
        }
    }

    /// Undo, clipboard and selection shortcuts, unless a text box or modal dialog has focus.
    pub(super) fn edit_shortcuts(&mut self, ctx: &egui::Context) {
        let focused = self.dock.focused().cloned();
        // The settings and data tabs undo changes to them; others a workspace.
        self.ed.undo_project = matches!(focused, Some(Tab::SlashCommands | Tab::BotSettings));
        let modal_open = self.setup.is_some()
            || self.palette.is_some()
            || self.updater.show
            || self.updates_open
            || self.show_about
            || self.confirm_close
            || self.crash_offer.is_some()
            || self.ed.ask_delete_workspaces.is_some()
            || self.ed.plugin_ask
            || self.plugin_replace_ask.is_some()
            || self.upgrade_layout_ask
            || self.ed.recovery_offer.is_some();
        if modal_open || ctx.text_edit_focused() || self.ed.picker.is_some() || self.ed.recording_shortcut(ctx) {
            return;
        }
        let on_canvas = matches!(focused, Some(Tab::Canvas(_) | Tab::Inspector));
        let on_ws_list = matches!(focused, Some(Tab::Side(SideView::Workspaces))) || (on_canvas && ctx.cumulative_frame_nr() <= self.ed.ws_list_frame + 1);
        let keys = self.ed.prefs.shortcuts.clone();
        let hit = |action| keymap::consume(ctx, &keys, action);
        if on_canvas || self.ed.undo_project {
            if hit(Hotkey::Redo) {
                self.redo();
            } else if hit(Hotkey::Undo) {
                self.undo();
            }
        }
        if on_canvas {
            if hit(Hotkey::Duplicate) {
                self.ed.duplicate();
            }
            if hit(Hotkey::SelectAll) {
                self.ed.select_all();
            }
        }
        if (on_canvas || on_ws_list) && hit(Hotkey::Delete) {
            // Workspaces selected in the list (while it's on screen) go, after asking; else blocks.
            let list_shown = ctx.cumulative_frame_nr() <= self.ed.ws_list_frame + 1;
            if list_shown && !self.ed.ws_selection.is_empty() {
                if self.ed.live_can_edit_workspaces() {
                    self.ed.ask_delete_workspaces = Some(self.ed.ws_selection.clone());
                }
            } else if on_canvas {
                self.ed.delete_selection();
            }
        }
        if on_canvas {
            let events = ctx.input(|i| i.events.clone());
            for e in events {
                match e {
                    egui::Event::Copy => {
                        self.ed.copy(ctx);
                    }
                    egui::Event::Cut => {
                        if self.ed.copy(ctx) {
                            self.ed.delete_selection();
                        }
                    }
                    egui::Event::Paste(text) => {
                        let at = self.ed.active_workspace.as_ref().and_then(|k| self.ed.views.get(k)).and_then(|v| v.pointer);
                        self.ed.paste(&text, at);
                    }
                    _ => {}
                }
            }
        }
    }

    pub(super) fn finish_new_project(&mut self, outcome: crate::pages::new_project::Outcome) {
        use crate::pages::new_project::Outcome;
        let Some(state) = self.new_project.take() else { return };
        match outcome {
            Outcome::Cancel => {}
            Outcome::MorePlugins => self.open_plugins(),
            Outcome::Create { dir, name, mode, template } => {
                self.ed.prefs.new_project_location = Some(state.location.trim().to_string());
                let made = match template {
                    Some(from) => create_from_template(&from, &dir, &name),
                    None => Project::create(&dir, &name, &mode).map(|_| ()),
                };
                match made {
                    Ok(()) => {
                        self.switch_project(&dir);
                        if let Err(e) = self.ed.write_runnable_now() {
                            self.ed.log(Level::Warn, tf!("Project created, but couldn't write index.js: {error}", error = e));
                        }
                        // Kept in a Git repository: which one is asked next.
                        if state.in_git {
                            self.bot.git.open(&self.ed);
                        }
                    }
                    Err(e) => {
                        self.ed.log(Level::Error, tf!("Could not create the project: {error}", error = format!("{e:#}")));
                        self.new_project = Some(state);
                    }
                }
            }
        }
    }

    pub(super) fn dialogs(&mut self, ctx: &egui::Context) {
        self.update_window(ctx);
        self.block_updates_window(ctx);
        self.updates_dialog(ctx);
        crate::pages::sidebar::delete_dialog(ctx, &mut self.ed);
        self.crash_dialog(ctx);
        let theme = self.ed.theme.clone();
        self.plugin_replace_dialog(ctx, &theme);
        if self.setup.is_none() && self.tour.is_none() {
            self.recovery_dialog(ctx, &theme);
            self.own_plugins_dialog(ctx, &theme);
            self.upgrade_layout_dialog(ctx, &theme);
        }
        if let Some(root) = self.bot.git.get_dialog(ctx, &mut self.ed) {
            self.switch_project(&root);
        }
        // A copy the user asked to delete from this computer.
        if let Some(root) = self.bot.git.removed.take()
            && self.ed.project.as_ref().is_some_and(|p| p.root == root)
            && root.starts_with(crate::bot::remotes_dir())
        {
            self.close_project();
            self.ed.prefs.forget_project(&root.display().to_string());
            match std::fs::remove_dir_all(&root) {
                Ok(()) => self.ed.log(Level::Info, tf!("Deleted the copy in {path}", path = root.display())),
                Err(e) => self.ed.log(Level::Warn, tf!("Couldn't delete {path}: {error}", path = root.display(), error = e)),
            }
        }
        // A project moved out of the app's own folder: opened where it is
        // now, and the old place cleared away.
        if let Some((to, from)) = self.bot.git.moved.take() {
            self.switch_project(&to);
            if self.ed.project.as_ref().is_some_and(|p| p.root == to) {
                self.ed.prefs.forget_project(&from.display().to_string());
                if let Err(e) = std::fs::remove_dir_all(&from) {
                    self.ed.log(Level::Warn, tf!("The project is in {to} now, but the old copy couldn't be removed: {error}", to = to.display(), error = e));
                }
            }
        }
        if self.show_about {
            let app_root = self.bundled_plugins.as_ref().and_then(|p| p.parent()).map(Path::to_path_buf);
            let info = tf!("{plugins} plugins · {blocks} blocks · {themes} themes loaded", plugins = self.ed.reg.plugins.len(), blocks = self.ed.reg.blocks.len(), themes = self.ed.reg.themes.len());
            let mut ok = false;
            let close = dialog::show(
                ctx,
                &theme,
                dialog::Spec { id: "about", title: t!("About XC™ Circuit"), subtitle: None, icon: None, width: 420.0 },
                |ui, part| match part {
                    dialog::Part::Body => {
                        ui.vertical_centered(|ui| {
                            ui.add_space(6.0);
                            ui.add(egui::Image::new(egui::include_image!("../../assets/icon.svg")).fit_to_exact_size(egui::vec2(76.0, 76.0)));
                            ui.add_space(10.0);
                            ui.label(RichText::new(t!("XC™ Circuit")).size(22.0).strong().color(theme.text));
                            ui.label(RichText::new(tf!("Version {version} · {channel}", version = env!("CARGO_PKG_VERSION"), channel = crate::app::crash::CHANNEL)).size(12.5).color(theme.text_muted));
                            ui.add_space(10.0);
                            ui.label(RichText::new(t!("Build bots by connecting blocks.")).size(13.5).color(theme.text));
                            ui.add_space(4.0);
                            kit::hint(ui, &theme, &info);
                            ui.add_space(12.0);
                            ui.label(RichText::new(tf!("Made by {name}", name = CREATOR)).size(13.0).color(theme.text));
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                // Centred: the links' width, then them.
                                let links = [(t!("GitHub profile"), CREATOR_URL.to_string()), (t!("XC Circuit on GitHub"), crate::app::crash::REPO.to_string())];
                                let width: f32 = links.iter().map(|(l, _)| ui.painter().layout_no_wrap(l.to_string(), egui::FontId::proportional(13.0), theme.accent).size().x).sum::<f32>() + 24.0;
                                ui.add_space(((ui.available_width() - width) / 2.0).max(0.0));
                                ui.spacing_mut().item_spacing.x = 24.0;
                                for (label, url) in links {
                                    ui.hyperlink_to(RichText::new(label).size(13.0).color(theme.accent), url);
                                }
                            });
                            ui.add_space(10.0);
                            kit::hint(ui, &theme, t!("Designed and directed by XCraftTM, built with AI assistance (Claude)."));
                            ui.hyperlink_to(RichText::new(t!("How XC Circuit is made")).size(11.5).color(theme.accent), "https://xcrafttm.github.io/XC-Circuit/made-with-ai");
                            ui.add_space(6.0);
                            kit::hint(ui, &theme, t!("Copyright © 2026 XCraftTM. All rights reserved."));
                            ui.horizontal(|ui| {
                                let licence = t!("Licence");
                                let notices = t!("Third-party licences");
                                let width = ui.painter().layout_no_wrap(format!("{licence}{notices}"), egui::FontId::proportional(11.5), theme.accent).size().x + 18.0;
                                ui.add_space(((ui.available_width() - width) / 2.0).max(0.0));
                                ui.spacing_mut().item_spacing.x = 18.0;
                                for (label, file) in [(licence, "LICENSE"), (notices, "THIRD-PARTY-NOTICES.txt")] {
                                    if ui.link(RichText::new(label).size(11.5).color(theme.accent)).clicked() {
                                        open_doc(app_root.as_deref(), file);
                                    }
                                }
                            });
                            ui.add_space(6.0);
                        });
                    }
                    dialog::Part::Footer => ok = kit::primary_button(ui, &theme, t!("Close")).clicked(),
                },
            );
            if ok || close {
                self.show_about = false;
            }
        }
        if self.confirm_close {
            let name = self.ed.project.as_ref().map(|p| p.meta.name.clone()).unwrap_or_default();
            let title = format!("Save changes to {name}?");
            let icon = self.ed.reg.icons.get("alert").cloned();
            let (mut save, mut discard, mut cancel) = (false, false, false);
            let close = dialog::show(
                ctx,
                &theme,
                dialog::Spec { id: "confirm-close", title: &title, subtitle: None, icon: icon.as_deref(), width: 460.0 },
                |ui, part| match part {
                    dialog::Part::Body => {
                        ui.label(RichText::new(t!("Your changes are lost if you close without saving.")).size(13.5).color(theme.text));
                        if self.bot.state != BotState::Stopped {
                            ui.add_space(4.0);
                            ui.label(RichText::new(t!("The running bot will be stopped.")).size(12.0).color(theme.text_muted));
                        }
                    }
                    dialog::Part::Footer => {
                        save = kit::primary_button(ui, &theme, t!("Save and close")).clicked();
                        discard = kit::secondary_button(ui, &theme, t!("Don't save")).clicked();
                        cancel = kit::secondary_button(ui, &theme, t!("Cancel")).clicked();
                    }
                },
            );
            if save {
                // Written before closing: if it fails, the window stays open
                // with the changes, and the Console says why.
                self.ed.save();
                watchdog::mark("saving before closing");
                self.ed.finish_saving();
                if self.ed.unsaved() {
                    self.confirm_close = false;
                    self.ed.log(Level::Error, t!("The project couldn't be saved, so XC Circuit stays open: your changes are still here. Save again, or close without saving."));
                } else {
                    self.allow_close = true;
                    ctx.send_viewport_cmd(ViewportCommand::Close);
                }
            } else if discard {
                // Chosen on purpose: no recovery offer next time.
                self.ed.clear_recovery();
                self.allow_close = true;
                ctx.send_viewport_cmd(ViewportCommand::Close);
            } else if cancel || close {
                self.confirm_close = false;
            }
        }
    }

    /// A finished update check: an update shows in the status bar (and its
    /// window, when asked for by hand); by hand, "the latest" goes to the console.
    pub(super) fn poll_updates(&mut self, ctx: &egui::Context) {
        use crate::app::updater::Found;
        if self.updater.busy() {
            ctx.request_repaint_after(std::time::Duration::from_millis(500));
        }
        match self.updater.poll(self.ed.prefs.skipped_update.as_deref()) {
            Some(Found::UpToDate) => match &self.updater.last {
                Some(Err(e)) => self.ed.log(Level::Warn, tf!("Couldn't ask GitHub for app updates: {error}", error = e)),
                _ => self.ed.log(Level::Info, tf!("XC Circuit {version} is the latest version", version = env!("CARGO_PKG_VERSION"))),
            },
            Some(Found::Newer) | None => {}
        }
        match self.updater.poll_download() {
            // Waiting in the update window: close now (asking about unsaved
            // changes as always); the update is installed as the app closes.
            Some(Ok(_)) if self.updater.show || self.updater.restart_when_ready => {
                self.updater.show = false;
                self.updater.restart_when_ready = false;
                self.updates_open = false;
                self.restart_for_update = true;
            }
            Some(Ok(_)) => {
                let version = self.updater.available.as_ref().map(|r| r.version.clone()).unwrap_or_default();
                self.ed.log(Level::Success, tf!("XC Circuit {version} is downloaded: it's installed when you close XC Circuit", version = version));
            }
            Some(Err(e)) => self.ed.log(Level::Error, tf!("Couldn't download the update: {error}. The release page has it too (Help › Check for Updates).", error = e)),
            None => {}
        }
        // The app's update is downloaded: close (asking about unsaved changes
        // as always) to install it, once block updates are in as well.
        if self.restart_for_update && !self.block_updates.installing() {
            self.restart_for_update = false;
            ctx.send_viewport_cmd(ViewportCommand::Close);
        } else if self.restart_for_update {
            ctx.request_repaint_after(std::time::Duration::from_millis(200));
        }
        // Block updates: what's offered for the plugins loaded now.
        if self.block_updates.busy() {
            ctx.request_repaint_after(std::time::Duration::from_millis(300));
        }
        let loaded: Vec<(String, String)> = self.ed.reg.plugins.iter().map(|p| (p.manifest.id.clone(), p.manifest.version.clone())).collect();
        if let Some(crate::plugins::updates::Found::None) = self.block_updates.poll(&loaded) {
            match &self.block_updates.last {
                Some(Err(e)) => self.ed.log(Level::Warn, tf!("Couldn't ask GitHub for block updates: {error}", error = e)),
                _ => self.ed.log(Level::Info, t!("The blocks are up to date")),
            }
        }
        match self.block_updates.poll_install() {
            Some(Ok(done)) => {
                self.reload_plugins(ctx);
                self.ed.log(Level::Success, tf!("Blocks updated: {plugins}", plugins = done.join(", ")));
            }
            Some(Err(e)) => self.ed.log(Level::Error, tf!("Couldn't update the blocks: {error}", error = e)),
            None => {}
        }
    }
}
