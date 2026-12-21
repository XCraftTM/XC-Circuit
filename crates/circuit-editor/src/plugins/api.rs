//! What editor plugins see of the editor ([`Host`]) and what the editor
//! calls on them ([`PluginObject`]): commands, panels, checks and the bot's
//! events. Project data passes as JSON text, in the project files' shape.

use eframe::egui;

pub use circuit_plugins::editor_api::{
    BotEvent, Command, Host, Level, PanelInfo, Problem, Tool, WorkspaceInfo,
};

/// What the editor calls on a plugin (a script, see [`crate::plugins::script`]).
/// Each call reports what went wrong as an error.
pub trait PluginObject {
    fn commands(&self) -> Result<Vec<Command>, String>;
    fn run_command(&mut self, id: &str, host: &mut dyn Host) -> Result<(), String>;
    fn panels(&self) -> Result<Vec<PanelInfo>, String>;
    fn panel_ui(&mut self, id: &str, ui: &mut egui::Ui, host: &mut dyn Host) -> Result<(), String>;
    fn check(&mut self, host: &mut dyn Host) -> Result<Vec<Problem>, String>;
    fn on_bot_event(&mut self, event: &BotEvent, host: &mut dyn Host) -> Result<(), String>;
    fn on_save(&mut self, host: &mut dyn Host) -> Result<(), String>;
    fn tick(&mut self, host: &mut dyn Host) -> Result<Option<std::time::Duration>, String>;
    fn overlay_ui(&mut self, ctx: &egui::Context, host: &mut dyn Host) -> Result<(), String>;
    /// What it offers AI agents.
    fn tools(&self) -> Vec<Tool> {
        Vec::new()
    }
    /// Runs one of its tools with `args` (an object). Its answer: text, or
    /// any JSON value.
    fn call_tool(&mut self, name: &str, _args: &serde_json::Value, _host: &mut dyn Host) -> Result<serde_json::Value, String> {
        Err(format!("no tool `{name}`"))
    }
}
