//! QuickJS sandbox for JavaScript/TypeScript editor plugins (`[editor] script`)
//! and isolated MCP `run_script` evaluation.
//!
//! Kept completely free of UI dependencies (`egui`/`eframe`): `circuit-editor`
//! renders the returned [`Item`] trees and overlays using its UI kit.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rquickjs::{Context, Ctx, Function, Object, Runtime};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::editor_api::{self, BotEvent, Command, Host, PanelInfo, Problem, Tool};

/// Commands and clicks may do more work than drawing a panel or a check,
/// which run often.
pub const QUICK: Duration = Duration::from_millis(100);
pub const SLOW: Duration = Duration::from_millis(1000);
/// How long an AI agent's tool may take.
pub const TOOL: Duration = Duration::from_secs(5);
const MEMORY_LIMIT: usize = 32 * 1024 * 1024;
/// How often an open panel is drawn again, at most, without a click.
pub const RENDER_EVERY: Duration = Duration::from_millis(250);
/// How often an overlay is drawn again without a click, timer or event.
pub const OVERLAY_EVERY: Duration = Duration::from_secs(1);
/// The shortest wait for a timer, and between a repeating timer's runs.
const TIMER_MIN: Duration = Duration::from_millis(16);
const REPEAT_MIN: Duration = Duration::from_millis(50);

/// What the script keeps in the editor between calls: its timers and where
/// its overlays are.
#[derive(Default)]
struct State {
    timers: Vec<Timer>,
    /// Overlays the user or the script moved, by id: their top-left corner `[x, y]`.
    overlays: HashMap<String, [f32; 2]>,
    /// The editor window's size `[width, height]`, for `xc.screen()`.
    screen: [f32; 2],
}

struct Timer {
    id: u32,
    due: Instant,
    every: Option<Duration>,
}

/// The `xc` object and the calls the editor makes into the script.
const PRELUDE: &str = include_str!("script_prelude.js");

type HostPtr = Rc<Cell<Option<*mut (dyn Host + 'static)>>>;

/// Lends the editor to the script for one call, and takes it back even if
/// the call panics.
struct Lend<'a>(&'a HostPtr);

impl<'a> Lend<'a> {
    fn new(slot: &'a HostPtr, host: &mut dyn Host) -> Lend<'a> {
        let ptr: *mut (dyn Host + '_) = host;
        // SAFETY: only the lifetime is erased. The pointer is used by `__host`
        // calls the script makes during this call (scripts can't run between
        // calls: there are no timers and pending jobs aren't run), and `Drop`
        // clears it before the borrow ends.
        let ptr: *mut (dyn Host + 'static) = unsafe { std::mem::transmute(ptr) };
        slot.set(Some(ptr));
        Lend(slot)
    }
}

impl Drop for Lend<'_> {
    fn drop(&mut self) {
        self.0.set(None);
    }
}

/// What the script registered.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Registered {
    commands: Vec<CommandInfo>,
    panels: Vec<PanelEntry>,
    checks: usize,
    save: usize,
    #[serde(rename = "botEvent")]
    bot_event: usize,
    selection: usize,
    overlays: Vec<OverlayEntry>,
    tools: Vec<ToolEntry>,
}

/// A tool for AI agents (`xc.tool`).
#[derive(Clone, Deserialize)]
struct ToolEntry {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    input: Value,
}

/// Something floating over the editor (`xc.overlay`).
#[derive(Clone, Deserialize)]
pub struct OverlayEntry {
    pub id: String,
    /// Where it starts; negative: from the right or bottom edge.
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    /// Drawn on a panel-coloured card (otherwise only its items).
    #[serde(default)]
    pub frame: bool,
    #[serde(default = "yes")]
    pub draggable: bool,
    /// It has an onClick handler.
    #[serde(default)]
    pub click: bool,
}

#[derive(Deserialize)]
struct CommandInfo {
    id: String,
    title: String,
    #[serde(default)]
    description: String,
}

#[derive(Deserialize)]
struct PanelEntry {
    id: String,
    title: String,
}

#[derive(Deserialize)]
struct Reply {
    ok: Option<Value>,
    error: Option<String>,
}

#[derive(Deserialize)]
struct ProblemEntry {
    message: String,
    workspace: Option<String>,
    block: Option<String>,
}

/// A panel's or overlay's last drawing.
#[derive(Default)]
pub struct View {
    pub items: Vec<Item>,
    pub error: Option<String>,
    pub drawn: Option<Instant>,
    /// Something was clicked or typed: draw again now.
    pub stale: bool,
}

/// What `render(ui)` built: `ui.heading("…")` adds a `heading`, and so on.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Item {
    Heading {
        text: String,
    },
    Text {
        text: String,
        #[serde(default)]
        muted: bool,
        #[serde(default)]
        mono: bool,
        #[serde(default)]
        bold: bool,
        size: Option<f32>,
        color: Option<String>,
    },
    Stat {
        label: String,
        value: String,
    },
    Separator,
    Space {
        size: f32,
    },
    Button {
        text: String,
        on: Option<usize>,
        #[serde(default)]
        primary: bool,
        tooltip: Option<String>,
    },
    Link {
        text: String,
        on: Option<usize>,
        tooltip: Option<String>,
    },
    Checkbox {
        text: String,
        value: bool,
        on: Option<usize>,
    },
    Input {
        value: String,
        on: Option<usize>,
        #[serde(default)]
        hint: String,
        #[serde(default)]
        multiline: bool,
        key: Option<String>,
    },
    Progress {
        value: f32,
        #[serde(default)]
        text: String,
    },
    Image {
        file: String,
        width: Option<f32>,
        height: Option<f32>,
        tint: Option<String>,
    },
    Row {
        items: Vec<Item>,
    },
    /// A switch with its text.
    Toggle {
        text: String,
        value: bool,
        on: Option<usize>,
    },
    /// A dropdown: `(value, what it shows)`.
    Select {
        value: String,
        choices: Vec<(String, String)>,
        on: Option<usize>,
        #[serde(default = "select_width")]
        width: f32,
    },
    /// A number to type or drag.
    Number {
        value: f64,
        on: Option<usize>,
        min: Option<f64>,
        max: Option<f64>,
        step: Option<f64>,
        #[serde(default)]
        suffix: String,
    },
    /// A slider with its number.
    Slider {
        value: f64,
        min: f64,
        max: f64,
        on: Option<usize>,
        step: Option<f64>,
        #[serde(default)]
        suffix: String,
    },
    /// A colour, as `#RRGGBB`.
    Color {
        value: String,
        on: Option<usize>,
    },
    /// A box of text: info, warning or success.
    Note {
        text: String,
        #[serde(default)]
        title: String,
        #[serde(default)]
        tone: String,
    },
    Section {
        text: String,
        items: Vec<Item>,
        #[serde(default = "yes")]
        open: bool,
    },
}

fn yes() -> bool {
    true
}

fn select_width() -> f32 {
    200.0
}

type SoundPlayer = Rc<dyn Fn(Vec<u8>, f32)>;

/// A loaded editor plugin script running in its own QuickJS sandbox.
pub struct EditorScript {
    name: String,
    runtime: Runtime,
    context: Context,
    deadline: Arc<Mutex<Option<Instant>>>,
    host: HostPtr,
    /// The call under way was asked for by the user (a command, a click) or
    /// an agent (a tool), not made by the script on its own.
    by_user: Rc<Cell<bool>>,
    registered: Registered,
    commands: Vec<Command>,
    panels: Vec<PanelInfo>,
    views: HashMap<String, View>,
    /// The plugin's folder: files for images, sounds and `require`.
    root: PathBuf,
    state: Rc<RefCell<State>>,
    /// The selection last seen, for `xc.on("selection")`.
    last_selection: Option<(Option<String>, Vec<String>)>,
}

/// Loads a plugin's script. Also returns every file it read, to reload it
/// when one of them changes (even when loading failed).
pub fn load(
    name: &str,
    dir: &Path,
    script: &str,
    play_sound: impl Fn(Vec<u8>, f32) + 'static,
) -> (Result<EditorScript, String>, Vec<PathBuf>) {
    let read = Rc::new(RefCell::new(Vec::new()));
    let sound: SoundPlayer = Rc::new(play_sound);
    let result = EditorScript::load_inner(name, dir, script, read.clone(), sound);
    let files = read.borrow().clone();
    (result, if files.is_empty() { vec![dir.join(script)] } else { files })
}

impl EditorScript {
    fn load_inner(
        name: &str,
        dir: &Path,
        script: &str,
        read: Rc<RefCell<Vec<PathBuf>>>,
        sound: SoundPlayer,
    ) -> Result<EditorScript, String> {
        let runtime = Runtime::new().map_err(|e| e.to_string())?;
        runtime.set_memory_limit(MEMORY_LIMIT);
        let deadline: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));
        let watch = deadline.clone();
        runtime.set_interrupt_handler(Some(Box::new(move || {
            watch.lock().ok().and_then(|d| *d).is_some_and(|d| Instant::now() > d)
        })));
        let context = Context::full(&runtime).map_err(|e| e.to_string())?;
        let host: HostPtr = Rc::new(Cell::new(None));
        let root = plain_path(dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf()));
        let state: Rc<RefCell<State>> = Rc::default();
        let slot = host.clone();
        let by_user: Rc<Cell<bool>> = Rc::default();
        let asked = by_user.clone();
        let (own_state, own_root) = (state.clone(), root.clone());
        let plugin_root = root.clone();
        context
            .with(|ctx| -> rquickjs::Result<()> {
                let g = ctx.globals();
                g.set(
                    "__host",
                    Function::new(ctx.clone(), move |method: String, args: String| -> String {
                        let result = match slot.get() {
                            // SAFETY: see `Lend`: set only while the editor waits for this script.
                            Some(ptr) => host_call(unsafe { &mut *ptr }, &method, &args, asked.get()),
                            None => Err("the app can only be used from a command, panel, check or event handler, not while the script loads".into()),
                        };
                        reply(result)
                    })?,
                )?;
                g.set(
                    "__read",
                    Function::new(ctx.clone(), move |from: String, name: String| -> String {
                        let result = read_module(&root, &from, &name);
                        if let Ok((path, ..)) = &result {
                            read.borrow_mut().push(path.clone());
                        }
                        reply(result.map(|(_, rel, dir, source)| json!({ "path": rel, "dir": dir, "source": source })))
                    })?,
                )?;
                g.set("__compile", Function::new(ctx.clone(), compile)?)?;
                // What the script asks of its own part in the editor (timers,
                // overlays, sounds); also works while it loads.
                g.set(
                    "__self",
                    Function::new(ctx.clone(), move |method: String, args: String| -> String {
                        reply(self_call(&own_state, &own_root, &sound, &method, &args))
                    })?,
                )?;
                g.set("__pluginName", name)?;
                ctx.eval::<(), _>(PRELUDE)
            })
            .map_err(|e| format!("the editor's script setup failed: {e}"))?;

        let mut plugin = EditorScript {
            name: name.to_string(),
            runtime,
            context,
            deadline,
            host,
            by_user,
            registered: Registered::default(),
            commands: Vec::new(),
            panels: Vec::new(),
            views: HashMap::new(),
            root: plugin_root,
            state,
            last_selection: None,
        };
        let main = format!("./{}", script.trim_start_matches("./"));
        let registered: Registered =
            serde_json::from_value(plugin.run(None, SLOW, "load", vec![json!(main)])?).map_err(|e| e.to_string())?;
        plugin.commands = registered.commands.iter().map(|c| Command::new(&c.id, &c.title).description(&c.description)).collect();
        plugin.panels = registered.panels.iter().map(|p| PanelInfo::new(&p.id, &p.title)).collect();
        plugin.registered = registered;
        Ok(plugin)
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn commands(&self) -> Vec<Command> {
        self.commands.clone()
    }

    pub fn panels(&self) -> Vec<PanelInfo> {
        self.panels.clone()
    }

    pub fn overlays(&self) -> &[OverlayEntry] {
        &self.registered.overlays
    }

    pub fn tools(&self) -> Vec<Tool> {
        self.registered
            .tools
            .iter()
            .map(|t| Tool { name: t.name.clone(), description: t.description.clone(), input: t.input.clone() })
            .collect()
    }

    pub fn set_screen(&self, width: f32, height: f32) {
        self.state.borrow_mut().screen = [width, height];
    }

    pub fn overlay_pos(&self, id: &str) -> Option<[f32; 2]> {
        self.state.borrow().overlays.get(id).copied()
    }

    pub fn set_overlay_pos(&self, id: &str, pos: [f32; 2]) {
        self.state.borrow_mut().overlays.insert(id.to_string(), pos);
    }

    pub fn view(&self, key: &str) -> Option<&View> {
        self.views.get(key)
    }

    pub fn timer_count(&self) -> usize {
        self.state.borrow().timers.len()
    }

    /// Calls `__xc[method](...args)`, lending the editor when there is one.
    pub fn run(&self, host: Option<&mut dyn Host>, budget: Duration, method: &str, args: Vec<Value>) -> Result<Value, String> {
        let _lent = host.map(|h| Lend::new(&self.host, h));
        self.by_user.set(matches!(method, "command" | "event" | "overlayClick" | "tool"));
        let end = Instant::now() + budget;
        self.set_deadline(Some(end));
        let text = self.context.with(|ctx| {
            let call = || -> rquickjs::Result<String> {
                let xc: Object = ctx.globals().get("__xc")?;
                let f: Function = xc.get(method)?;
                f.call((Value::Array(args).to_string(),))
            };
            call().map_err(|e| match e {
                rquickjs::Error::Exception => {
                    let caught = ctx.catch();
                    if Instant::now() > end {
                        format!("stopped after {} ms: it took too long (is there an endless loop?)", budget.as_millis())
                    } else {
                        caught.as_exception().and_then(|e| e.message()).unwrap_or_else(|| "an error the script didn't catch".into())
                    }
                }
                other => other.to_string(),
            })
        });
        self.set_deadline(None);
        if budget == SLOW {
            self.runtime.run_gc();
        }
        let reply: Reply = serde_json::from_str(&text?).map_err(|e| e.to_string())?;
        match (reply.ok, reply.error) {
            (_, Some(e)) => Err(e),
            (ok, None) => Ok(ok.unwrap_or(Value::Null)),
        }
    }

    fn set_deadline(&self, deadline: Option<Instant>) {
        if let Ok(mut d) = self.deadline.lock() {
            *d = deadline;
        }
    }

    pub fn fail(&self, host: &mut dyn Host, what: &str, e: &str) {
        host.log(editor_api::Level::Error, &format!("{} ({what}): {e}", self.name));
    }

    pub fn run_command(&mut self, id: &str, host: &mut dyn Host) {
        if let Err(e) = self.run(Some(&mut *host), SLOW, "command", vec![json!(id)]) {
            self.fail(host, id, &e);
        }
    }

    pub fn check(&mut self, host: &mut dyn Host) -> Vec<Problem> {
        if self.registered.checks == 0 {
            return Vec::new();
        }
        let found = self
            .run(Some(host), QUICK, "check", Vec::new())
            .and_then(|v| serde_json::from_value::<Vec<ProblemEntry>>(v).map_err(|e| e.to_string()));
        match found {
            Ok(list) => list
                .into_iter()
                .map(|p| match (p.workspace, p.block) {
                    (Some(ws), Some(node)) => Problem::new(p.message).at(ws, node),
                    _ => Problem::new(p.message),
                })
                .collect(),
            Err(e) => vec![Problem::new(format!("A check failed: {e}"))],
        }
    }

    pub fn on_bot_event(&mut self, event: &BotEvent, host: &mut dyn Host) {
        if self.registered.bot_event > 0
            && let Err(e) = self.run(Some(&mut *host), QUICK, "botEvent", vec![bot_event_json(event)])
        {
            self.fail(host, "botEvent", &e);
        }
    }

    pub fn on_save(&mut self, host: &mut dyn Host) {
        if self.registered.save > 0
            && let Err(e) = self.run(Some(&mut *host), SLOW, "save", Vec::new())
        {
            self.fail(host, "save", &e);
        }
    }

    pub fn tick(&mut self, host: &mut dyn Host, timer_stopped_label: &str) -> Option<Duration> {
        let now = Instant::now();
        let due: Vec<u32> = {
            let mut st = self.state.borrow_mut();
            let due = st.timers.iter().filter(|t| t.due <= now).map(|t| t.id).collect();
            for t in st.timers.iter_mut().filter(|t| t.due <= now) {
                if let Some(every) = t.every {
                    t.due = now + every;
                }
            }
            st.timers.retain(|t| t.due > now);
            due
        };
        for id in &due {
            if let Err(e) = self.run(Some(&mut *host), QUICK, "timer", vec![json!(id)]) {
                // A failing timer would fail again and again: it stops.
                self.state.borrow_mut().timers.retain(|t| t.id != *id);
                self.fail(host, timer_stopped_label, &e);
            }
        }
        // xc.on("selection"): when other blocks are selected.
        if self.registered.selection > 0 {
            let now_selected = (host.active_workspace(), host.selection());
            if self.last_selection.as_ref() != Some(&now_selected) {
                let first = self.last_selection.is_none();
                self.last_selection = Some(now_selected.clone());
                if !first {
                    let event = json!({ "workspace": now_selected.0, "blocks": now_selected.1 });
                    if let Err(e) = self.run(Some(&mut *host), QUICK, "selection", vec![event]) {
                        self.fail(host, "selection", &e);
                    }
                }
                self.views.values_mut().for_each(|v| v.stale = true);
            }
        }
        if !due.is_empty() {
            self.views.values_mut().for_each(|v| v.stale = true);
        }
        let next = self.state.borrow().timers.iter().map(|t| t.due).min();
        next.map(|d| d.saturating_duration_since(Instant::now()))
    }

    pub fn call_tool(&mut self, name: &str, args: &Value, host: &mut dyn Host) -> Result<Value, String> {
        self.run(Some(host), TOOL, "tool", vec![json!(name), args.clone()])
    }

    /// Re-renders a panel if due or stale, returning its view and how soon to repaint next.
    pub fn ensure_panel_view(&mut self, id: &str, host: &mut dyn Host) -> (&mut View, Option<Duration>) {
        let since = self.views.get(id).and_then(|v| v.drawn).map(|t| t.elapsed());
        let due = self.views.get(id).is_none_or(|v| v.stale) || since.is_none_or(|s| s >= RENDER_EVERY);
        let mut repaint_after = None;
        if due {
            let result = self
                .run(Some(&mut *host), QUICK, "render", vec![json!(id)])
                .and_then(|v| serde_json::from_value::<Vec<Item>>(v).map_err(|e| format!("render() built something the panel can't show: {e}")));
            let view = self.views.entry(id.to_string()).or_default();
            match result {
                Ok(items) => {
                    view.items = items;
                    view.error = None;
                }
                Err(e) => view.error = Some(e),
            }
            view.drawn = Some(Instant::now());
            view.stale = false;
        } else if let Some(s) = since {
            repaint_after = Some(RENDER_EVERY.saturating_sub(s));
        }
        (self.views.entry(id.to_string()).or_default(), repaint_after)
    }

    /// Dispatches UI events emitted while drawing a panel and marks it stale.
    pub fn dispatch_panel_events(&mut self, id: &str, events: Vec<(usize, Value)>, host: &mut dyn Host) {
        for (handler, value) in events {
            if let Err(e) = self.run(Some(&mut *host), SLOW, "event", vec![json!(id), json!(handler), value]) {
                self.fail(host, id, &e);
            }
        }
        if let Some(v) = self.views.get_mut(id) {
            v.stale = true;
        }
    }

    /// Re-renders an overlay if due or stale, returning its view.
    pub fn ensure_overlay_view(&mut self, overlay_id: &str, host: &mut dyn Host) -> &mut View {
        let key = format!("overlay:{overlay_id}");
        let since = self.views.get(&key).and_then(|v| v.drawn).map(|t| t.elapsed());
        if self.views.get(&key).is_none_or(|v| v.stale) || since.is_none_or(|s| s >= OVERLAY_EVERY) {
            let result = self
                .run(Some(&mut *host), QUICK, "renderOverlay", vec![json!(overlay_id)])
                .and_then(|v| serde_json::from_value::<Vec<Item>>(v).map_err(|e| e.to_string()));
            let view = self.views.entry(key.clone()).or_default();
            match result {
                Ok(items) => (view.items, view.error) = (items, None),
                Err(e) => view.error = Some(e),
            }
            (view.drawn, view.stale) = (Some(Instant::now()), false);
        }
        self.views.entry(key).or_default()
    }

    /// Dispatches UI events (or `usize::MAX` for an overlay click) and marks the overlay stale.
    pub fn dispatch_overlay_events(&mut self, overlay_id: &str, events: Vec<(usize, Value)>, host: &mut dyn Host) {
        let key = format!("overlay:{overlay_id}");
        for (handler, value) in events {
            let result = if handler == usize::MAX {
                self.run(Some(&mut *host), SLOW, "overlayClick", vec![json!(overlay_id)])
            } else {
                self.run(Some(&mut *host), SLOW, "event", vec![json!(key), json!(handler), value])
            };
            if let Err(e) = result {
                self.fail(host, overlay_id, &e);
            }
            if let Some(v) = self.views.get_mut(&key) {
                v.stale = true;
            }
        }
    }
}

/// A module's source as a function of `module`, `exports` and `require`,
/// named after its file in error messages.
fn compile<'js>(ctx: Ctx<'js>, path: String, source: String) -> rquickjs::Result<rquickjs::Value<'js>> {
    let mut options = rquickjs::context::EvalOptions::default();
    options.global = true;
    options.strict = false;
    options.filename = Some(path);
    ctx.eval_with_options(format!("(function (module, exports, require, __filename) {{{source}\n}})"), options)
}

/// What `__self` does: the script's timers, overlays and sounds.
fn self_call(state: &RefCell<State>, root: &Path, sound: &SoundPlayer, method: &str, args: &str) -> Result<Value, String> {
    let a: Vec<Value> = serde_json::from_str(args).map_err(|e| e.to_string())?;
    let num = |i: usize| a.get(i).and_then(Value::as_f64).unwrap_or(0.0);
    let text = |i: usize| a.get(i).and_then(Value::as_str).unwrap_or_default().to_string();
    let mut st = state.borrow_mut();
    Ok(match method {
        "timer" => {
            const MAX_TIMERS: usize = 128;
            const MAX_TIMER_MS: f64 = 86_400_000.0; // 24 hours
            if st.timers.len() >= MAX_TIMERS {
                return Err(format!("too many timers (at most {MAX_TIMERS} per plugin)"));
            }
            let raw = num(1);
            let ms = if raw.is_finite() { raw.clamp(0.0, MAX_TIMER_MS) as u64 } else { 0 };
            let wait = Duration::from_millis(ms);
            let every = a.get(2).and_then(Value::as_bool).unwrap_or(false).then(|| wait.max(REPEAT_MIN));
            let due = Instant::now().checked_add(wait.max(TIMER_MIN)).unwrap_or_else(Instant::now);
            st.timers.push(Timer { id: num(0) as u32, due, every });
            Value::Null
        }
        "cancel" => {
            let id = num(0) as u32;
            st.timers.retain(|t| t.id != id);
            Value::Null
        }
        "screen" => json!({ "width": st.screen[0], "height": st.screen[1] }),
        "overlayMove" => {
            st.overlays.insert(text(0), [num(1) as f32, num(2) as f32]);
            Value::Null
        }
        "overlayPos" => st.overlays.get(&text(0)).map_or(Value::Null, |p| json!({ "x": p[0], "y": p[1] })),
        "sound" => {
            let path = plugin_file(root, &text(0)).ok_or_else(|| format!("xc.playSound: no file `{}` in the plugin", text(0)))?;
            let bytes = std::fs::read(&path).map_err(|e| format!("xc.playSound: {e}"))?;
            sound(bytes, num(1) as f32);
            Value::Null
        }
        other => return Err(format!("xc has no `{other}`")),
    })
}

/// A canonical path without Windows' `\\?\` prefix, which file URLs (for
/// images) don't understand.
fn plain_path(p: PathBuf) -> PathBuf {
    match p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => p,
    }
}

/// A file inside the plugin's folder, if it is one.
pub fn plugin_file(root: &Path, name: &str) -> Option<PathBuf> {
    inside(root, Path::new(name)).filter(|p| p.is_file() && really_inside(root, p))
}

fn reply(result: Result<Value, String>) -> String {
    match result {
        Ok(v) => json!({ "ok": v }).to_string(),
        Err(e) => json!({ "error": e }).to_string(),
    }
}

fn level(name: &str) -> editor_api::Level {
    match name {
        "success" => editor_api::Level::Success,
        "warn" => editor_api::Level::Warn,
        "error" => editor_api::Level::Error,
        _ => editor_api::Level::Info,
    }
}

/// JSON text from the editor, parsed (null when missing or broken).
fn parsed(text: Option<String>) -> Value {
    text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null)
}

/// What `xc.*` does in the editor. `args` is a JSON array.
fn host_call(h: &mut dyn Host, method: &str, args: &str, by_user: bool) -> Result<Value, String> {
    let a: Vec<Value> = serde_json::from_str(args).map_err(|e| e.to_string())?;
    let s = |i: usize| match a.get(i) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => String::new(),
        Some(v) => v.to_string(),
    };
    let value = |i: usize| a.get(i).cloned().unwrap_or(Value::Null);
    Ok(match method {
        "project" => match h.project_name() {
            Some(name) => json!({ "name": name, "root": h.project_root().map(|p| p.display().to_string()) }),
            None => Value::Null,
        },
        "workspaces" => Value::Array(h.workspaces().into_iter().map(|w| json!({ "key": w.key, "name": w.name })).collect()),
        "workspace" => parsed(h.workspace_json(&s(0))),
        "setWorkspace" => {
            h.set_workspace_json(&s(0), &value(1).to_string())?;
            Value::Null
        }
        "activeWorkspace" => json!(h.active_workspace()),
        "selection" => json!(h.selection()),
        "reveal" => {
            let zoom = a.get(2).and_then(Value::as_f64).filter(|p| p.is_finite() && *p > 0.0).map(|p| p as f32 / 100.0);
            h.reveal(&s(0), &s(1), zoom);
            Value::Null
        }
        "blockName" => json!(h.block_name(&s(0))),
        "getData" => parsed(h.project_data(&s(0))),
        "setData" => {
            h.set_project_data(&s(0), &value(1).to_string())?;
            Value::Null
        }
        "log" => {
            h.log(level(&s(0)), &s(1));
            Value::Null
        }
        "notify" => {
            h.notify(level(&s(0)), &s(1));
            Value::Null
        }
        "run" => {
            h.run_command(&s(0), by_user)?;
            Value::Null
        }
        "botRunning" => json!(h.bot_running()),
        "storageGet" => parsed(h.storage_get(&s(0))),
        "storageSet" => {
            h.storage_set(&s(0), &value(1).to_string());
            Value::Null
        }
        "addBlock" => {
            let at = [a.get(2).and_then(Value::as_f64).unwrap_or(0.0) as f32, a.get(3).and_then(Value::as_f64).unwrap_or(0.0) as f32];
            json!(h.add_block(&s(0), &s(1), at, &value(4).to_string())?)
        }
        "select" => {
            let ids: Vec<String> = value(1).as_array().map(|l| l.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
            h.select(&s(0), &ids);
            Value::Null
        }
        "blockTypes" => h.block_types(&s(0)),
        "blockType" => h.block_type(&s(0)).unwrap_or(Value::Null),
        "blockPins" => h.block_pins(&s(0), &s(1))?,
        "connect" => {
            h.connect(&s(0), &s(1), &s(2))?;
            Value::Null
        }
        "addWorkspace" => {
            let folder = s(1);
            json!(h.add_workspace(&s(0), (!folder.is_empty()).then_some(folder.as_str()))?)
        }
        "problems" => h.problems(),
        "console" => h.console(a.first().and_then(Value::as_u64).unwrap_or(50).min(1000) as usize),
        "t" => json!(h.translate(&s(0))),
        "fieldValue" => h.field_value(&s(0), &s(1), &value(2))?,
        "blockRects" => h.block_rects(&s(0)),
        "openBuilder" => json!(h.open_builder(&s(0), &s(1), &s(2))?),
        "copyText" => {
            h.copy_text(&s(0));
            Value::Null
        }
        "agentClients" => h.agent_clients(),
        "agentInstall" => {
            if !by_user {
                return Err("xc.agents.install/remove only works from a user click".into());
            }
            json!(h.agent_install(&s(0), a.get(1).and_then(Value::as_bool).unwrap_or(false))?)
        }
        "agentSnippet" => json!(h.agent_snippet()),
        "agentLink" => h.agent_link(),
        "appSettings" => h.app_settings(),
        "botSettings" => h.bot_settings(),
        "setBotSettings" => h.set_bot_settings(&value(0))?,
        "server" => h.server(),
        "git" => h.git(),
        "askDeleteWorkspace" => {
            h.ask_delete_workspace(&s(0))?;
            Value::Null
        }
        "plugins" => h.plugins(),
        "blockSource" => h.block_source(&s(0))?,
        other => return Err(format!("xc has no `{other}`")),
    })
}

/// Request from an isolated MCP `run_script` sandbox back to the editor or another tool.
pub enum SandboxCall<'a> {
    Host(&'a str, &'a str),
    Tool(&'a str, Value),
}

/// Executes an MCP `run_script` body in a fresh ephemeral QuickJS runtime
/// completely isolated from `xc.agents`: no `globalThis.xc`, no `__xc`, no
/// `xc.agents`, no timers/events/panels, and no shared prototypes.
pub fn eval_agent_script(
    code: &str,
    tool_names: &[String],
    mut dispatch: &mut dyn FnMut(SandboxCall<'_>) -> Result<Value, String>,
) -> Result<Value, String> {
    const SANDBOX_RUNNER: &str = r#"
"use strict";
(function () {
  const { __s_host, __s_tool, __s_print, __s_tools, __s_code } = globalThis;
  for (const k of ["__s_host", "__s_tool", "__s_print", "__s_tools", "__s_code"]) delete globalThis[k];

  const host = (method, ...args) => {
    const r = JSON.parse(__s_host(method, JSON.stringify(args)));
    if (r.error !== undefined) throw new Error(r.error);
    return r.ok;
  };
  const text = (v) => (v === undefined || v === null ? "" : typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v));
  const log = (level) => (...parts) => host("log", level, parts.map(text).join(" "));

  const api = {
    project: () => host("project"),
    workspaces: () => host("workspaces"),
    workspace: (key) => host("workspace", key),
    setWorkspace: (key, workspace) => host("setWorkspace", key, workspace),
    blocks() {
      const out = [];
      for (const w of host("workspaces")) {
        const ws = host("workspace", w.key);
        for (const [id, node] of Object.entries((ws && ws.nodes) || {})) {
          out.push({ ...node, values: node.values || {}, workspace: w.key, id, type: String(node.block).split("@")[0] });
        }
      }
      return out;
    },
    activeWorkspace: () => host("activeWorkspace"),
    selection: () => host("selection"),
    reveal: (workspace, block, zoom) => host("reveal", workspace, block, zoom ?? null),
    select: (workspace, blocks) => host("select", workspace, Array.isArray(blocks) ? blocks.map(String) : [String(blocks)]),
    addBlock: (workspace, type, o = {}) => host("addBlock", workspace, String(type), Number(o.x) || 0, Number(o.y) || 0, o.values || {}),
    blockName: (type) => host("blockName", String(type).split("@")[0]),
    data: Object.freeze({ get: (key) => host("getData", key), set: (key, value) => host("setData", key, value === undefined ? null : value) }),
    storage: Object.freeze({ get: (key) => host("storageGet", key), set: (key, value) => host("storageSet", key, value === undefined ? null : value) }),
    log: log("info"),
    success: log("success"),
    warn: log("warn"),
    error: log("error"),
    notify: (message, level = "info") => host("notify", String(level), text(message)),
    run: (id) => host("run", id),
    botRunning: () => host("botRunning"),
    blockTypes: (query) => host("blockTypes", text(query)),
    blockType: (type) => host("blockType", String(type).split("@")[0]),
    blockSource: (type) => host("blockSource", String(type).split("@")[0]),
    plugins: () => host("plugins"),
    appSettings: () => host("appSettings"),
    botSettings: () => host("botSettings"),
    setBotSettings: (values) => host("setBotSettings", values),
    remote: () => host("server"),
    server: () => host("server"),
    git: () => host("git"),
    deleteWorkspace: (key) => host("askDeleteWorkspace", text(key)),
    blockPins: (workspace, block) => host("blockPins", workspace, String(block)),
    connect: (workspace, from, to) => host("connect", workspace, String(from), String(to)),
    addWorkspace: (name, o = {}) => host("addWorkspace", text(name), o.folder ? text(o.folder) : ""),
    problems: () => host("problems"),
    console: (lines) => host("console", Number(lines) || 50),
    t: (t) => host("t", text(t)),
    fieldValue: (type, field, value) => host("fieldValue", String(type).split("@")[0], text(field), value === undefined ? null : value),
    openBuilder: (workspace, block, field) => host("openBuilder", workspace, String(block), text(field)),
    blockRects: (workspace) => host("blockRects", workspace),
    copyText: (t) => host("copyText", text(t)),
  };
  Object.freeze(api);

  const toolsObj = {};
  for (const name of JSON.parse(__s_tools)) {
    toolsObj[name] = (args) => {
      const r = JSON.parse(__s_tool(name, JSON.stringify(args && typeof args === "object" ? args : {})));
      if (r.error !== undefined) throw new Error(r.error);
      return r.ok;
    };
  }
  const tools = Object.freeze(toolsObj);

  const output = [];
  const print = (...parts) => {
    const line = parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ");
    output.push(line);
    __s_print(line);
  };

  let fn;
  try {
    fn = new Function("xc", "tools", "print", '"use strict";\n' + __s_code);
  } catch (e) {
    return JSON.stringify({ error: "The script doesn't parse: " + (e && e.message !== undefined ? e.message : String(e)) });
  }
  try {
    const result = fn(api, tools, print);
    return JSON.stringify({ ok: { output, result: result === undefined ? null : result } });
  } catch (e) {
    const said = output.length ? "\nPrinted before it stopped:\n" + output.join("\n") : "";
    return JSON.stringify({ error: "The script stopped: " + (e && e.message !== undefined ? e.message : String(e)) + said });
  }
})();
"#;

    let runtime = Runtime::new().map_err(|e| e.to_string())?;
    runtime.set_memory_limit(MEMORY_LIMIT);
    let until = Instant::now() + TOOL;
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() > until)));
    let context = Context::full(&runtime).map_err(|e| e.to_string())?;

    // SAFETY: `dispatch_ptr` is only dereferenced synchronously inside `context.with`
    // below, and `context` + `runtime` are dropped before `eval_agent_script` returns.
    let dispatch_cell: Rc<Cell<*mut ()>> = Rc::new(Cell::new(
        &mut dispatch as *mut &mut dyn FnMut(SandboxCall<'_>) -> Result<Value, String> as *mut (),
    ));
    let output_cap: Rc<RefCell<usize>> = Rc::new(RefCell::new(0));

    let raw = context.with(|ctx| -> Result<String, String> {
        let g = ctx.globals();
        let d_host = dispatch_cell.clone();
        g.set(
            "__s_host",
            Function::new(ctx.clone(), move |method: String, args: String| -> String {
                if matches!(method.as_str(), "agentClients" | "agentInstall" | "agentSnippet" | "agentLink") {
                    return reply(Err("run_script cannot access xc.agents".into()));
                }
                let ptr = d_host.get() as *mut &mut dyn FnMut(SandboxCall<'_>) -> Result<Value, String>;
                if ptr.is_null() {
                    return reply(Err("sandbox closed".into()));
                }
                // SAFETY: valid for the synchronous `context.with` call.
                let cb = unsafe { &mut *ptr };
                reply(cb(SandboxCall::Host(&method, &args)))
            })
            .map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;

        let d_tool = dispatch_cell.clone();
        g.set(
            "__s_tool",
            Function::new(ctx.clone(), move |name: String, args: String| -> String {
                if name == "run_script" {
                    return reply(Err("run_script cannot call itself".into()));
                }
                let ptr = d_tool.get() as *mut &mut dyn FnMut(SandboxCall<'_>) -> Result<Value, String>;
                if ptr.is_null() {
                    return reply(Err("sandbox closed".into()));
                }
                let parsed: Value = serde_json::from_str(&args).unwrap_or(Value::Object(Default::default()));
                // SAFETY: valid for the synchronous `context.with` call.
                let cb = unsafe { &mut *ptr };
                reply(cb(SandboxCall::Tool(&name, parsed)))
            })
            .map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;

        let cap = output_cap.clone();
        g.set(
            "__s_print",
            Function::new(ctx.clone(), move |line: String| {
                let mut total = cap.borrow_mut();
                *total = total.saturating_add(line.len());
            })
            .map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;

        let filtered_tools: Vec<&String> = tool_names.iter().filter(|n| n.as_str() != "run_script").collect();
        g.set("__s_tools", serde_json::to_string(&filtered_tools).unwrap_or_else(|_| "[]".into()))
            .map_err(|e| e.to_string())?;
        g.set("__s_code", code).map_err(|e| e.to_string())?;

        ctx.eval::<String, _>(SANDBOX_RUNNER).map_err(|e| {
            if Instant::now() > until {
                format!("The script took longer than {} s and was stopped", TOOL.as_secs())
            } else {
                format!("The script stopped: {e}")
            }
        })
    });
    dispatch_cell.set(std::ptr::null_mut());
    drop(context);
    drop(runtime);

    let text = raw?;
    let r: Reply = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    match (r.ok, r.error) {
        (Some(v), _) => Ok(v),
        (_, Some(e)) => Err(e),
        _ => Err("empty sandbox reply".into()),
    }
}

/// Public wrapper over `host_call` for `PluginHost`'s isolated `run_script` sandbox.
pub fn dispatch_host_call(h: &mut dyn Host, method: &str, args: &str, by_user: bool) -> Result<Value, String> {
    host_call(h, method, args, by_user)
}

/// `path` relative to `root`, with `.` and `..` worked out; None when it
/// leaves `root`.
fn inside(root: &Path, path: &Path) -> Option<PathBuf> {
    let mut out = root.to_path_buf();
    let depth = root.components().count();
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir if out.components().count() > depth => {
                out.pop();
            }
            Component::Normal(part) if !part.to_string_lossy().contains(':') => out.push(part),
            _ => return None,
        }
    }
    out.starts_with(root).then_some(out)
}

/// Whether a file found by [`inside`] really is in the plugin's folder: a
/// link in the folder may point anywhere.
fn really_inside(root: &Path, file: &Path) -> bool {
    file.canonicalize().is_ok_and(|real| plain_path(real).starts_with(root))
}

/// A file for `require(name)` from a module in the plugin folder `from`
/// (relative to the plugin). Only the plugin's own files can be loaded.
fn read_module(root: &Path, from: &str, name: &str) -> Result<(PathBuf, String, String, String), String> {
    if !(name.starts_with("./") || name.starts_with("../")) {
        return Err(format!("require(\"{name}\"): editor plugins can only load their own files (\"./file.js\")"));
    }
    let base = inside(root, &Path::new(from).join(name))
        .ok_or_else(|| format!("require(\"{name}\"): that's outside the plugin's folder"))?;
    let candidates = [base.clone(), base.with_extension("js"), base.with_extension("ts"), base.join("index.js")];
    let path = candidates
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| format!("require(\"{name}\"): no such file in the plugin"))?;
    if !really_inside(root, &path) {
        return Err(format!("require(\"{name}\"): that's outside the plugin's folder"));
    }
    let text = std::fs::read_to_string(&path).map_err(|e| format!("could not read {}: {e}", path.display()))?;
    let source = match path.extension().and_then(|e| e.to_str()) {
        Some("ts") => crate::ts::to_javascript(&path, &text).map_err(|e| format!("{}: {e}", path.display()))?,
        Some("json") => format!("module.exports = {text};"),
        _ => crate::ts::imports_to_require(&text),
    };
    let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
    let dir = Path::new(&rel).parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    Ok((path, rel, dir, source))
}

fn bot_event_json(event: &BotEvent) -> Value {
    match event {
        BotEvent::Started => json!({ "type": "started" }),
        BotEvent::Stopped => json!({ "type": "stopped" }),
        BotEvent::Log { level, text } => {
            let level = match level {
                editor_api::Level::Info => "info",
                editor_api::Level::Success => "success",
                editor_api::Level::Warn => "warn",
                editor_api::Level::Error => "error",
            };
            json!({ "type": "log", "level": level, "text": text })
        }
        BotEvent::Block { workspace, node, phase, ms, error } => {
            json!({ "type": "block", "workspace": workspace, "block": node, "phase": phase, "ms": ms, "error": error })
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    #[derive(Default)]
    struct FakeHost {
        log: Vec<(editor_api::Level, String)>,
        ran: Vec<String>,
        by_user: Vec<bool>,
        workspaces: BTreeMap<String, Value>,
    }

    impl Host for FakeHost {
        fn project_name(&self) -> Option<String> { Some("Test".into()) }
        fn project_root(&self) -> Option<PathBuf> { None }
        fn workspaces(&self) -> Vec<editor_api::WorkspaceInfo> { Vec::new() }
        fn workspace_json(&self, key: &str) -> Option<String> { self.workspaces.get(key).map(Value::to_string) }
        fn set_workspace_json(&mut self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
        fn active_workspace(&self) -> Option<String> { Some("main".into()) }
        fn selection(&self) -> Vec<String> { Vec::new() }
        fn reveal(&mut self, _: &str, _: &str, _: Option<f32>) {}
        fn block_name(&self, _: &str) -> Option<String> { None }
        fn project_data(&self, _: &str) -> Option<String> { None }
        fn set_project_data(&mut self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
        fn log(&mut self, level: editor_api::Level, text: &str) { self.log.push((level, text.into())); }
        fn run_command(&mut self, id: &str, by_user: bool) -> Result<(), String> {
            self.ran.push(id.into());
            self.by_user.push(by_user);
            Ok(())
        }
        fn bot_running(&self) -> bool { false }
        fn storage_get(&self, _: &str) -> Option<String> { None }
        fn storage_set(&mut self, _: &str, _: &str) {}
    }

    fn plugin_dir(files: &[(&str, &str)]) -> PathBuf {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("xc-plugins-script-test-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for (name, text) in files {
            let path = dir.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        dir
    }

    #[test]
    fn keeps_requires_inside_the_plugin() {
        let root = Path::new("/plugins/demo");
        assert_eq!(inside(root, Path::new("lib/../util.js")), Some(PathBuf::from("/plugins/demo/util.js")));
        assert_eq!(inside(root, Path::new("../../etc/passwd")), None);
        for name in ["./C:/Windows/win.ini", "./C:Windows/win.ini", "./D:/secret.txt", "lib/C:.ssh/config", "util.js:other"] {
            assert_eq!(inside(root, Path::new(name)), None, "{name}");
        }
        let err = read_module(root, "", "fs").unwrap_err();
        assert!(err.contains("only load their own files"), "{err}");

        let dir = plugin_dir(&[("editor.js", ""), ("lib/util.js", "module.exports = 1;")]);
        let root = plain_path(dir.canonicalize().unwrap());
        assert!(read_module(&root, "", "./lib/util").is_ok());
        assert!(plugin_file(&root, "lib/util.js").is_some());
        let err = read_module(&root, "lib", "./C:/Windows/win.ini").unwrap_err();
        assert!(err.contains("outside the plugin's folder"), "{err}");
        assert!(plugin_file(&root, "C:/Windows/win.ini").is_none());
        let outside = dir.with_extension("outside.js");
        std::fs::write(&outside, "module.exports = 'secret';").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, root.join("link.js")).unwrap();
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&outside, root.join("link.js")).is_ok();
        #[cfg(unix)]
        let linked = true;
        if linked {
            let err = read_module(&root, "", "./link.js").unwrap_err();
            assert!(err.contains("outside the plugin's folder"), "{err}");
            assert!(plugin_file(&root, "link.js").is_none());
        }
        let _ = std::fs::remove_file(outside);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_editor_knows_who_asked_for_a_command() {
        let dir = plugin_dir(&[(
            "editor.js",
            "xc.command({ id: 't.go', title: 'Go', run() { xc.run('bot.run') } });\nxc.after(0, () => xc.run('bot.run'));\nxc.panel({ id: 'p', title: 'P', render(ui) { ui.button('Run', () => xc.run('bot.run')) } });",
        )]);
        let mut p = load("P", &dir, "editor.js", |_, _| {}).0.unwrap();
        let mut h = FakeHost::default();
        p.run_command("t.go", &mut h);
        std::thread::sleep(Duration::from_millis(30));
        p.tick(&mut h, "timer (stopped)");
        p.run(Some(&mut h), QUICK, "render", vec![json!("p")]).unwrap();
        p.run(Some(&mut h), SLOW, "event", vec![json!("p"), json!(0), Value::Null]).unwrap();
        assert_eq!(h.ran, ["bot.run", "bot.run", "bot.run"]);
        assert_eq!(h.by_user, [true, false, true], "the command, the timer, the click");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn scripts_cannot_reach_the_editor_s_own_functions() {
        let dir = plugin_dir(&[(
            "editor.js",
            "xc.command({ id: 't.look', title: 'Look', run() { xc.log(['__host', '__read', '__self', '__compile'].map((n) => typeof globalThis[n]).join(' ')); xc.log(typeof xc.project, typeof require) } });",
        )]);
        let mut p = load("P", &dir, "editor.js", |_, _| {}).0.unwrap();
        let mut h = FakeHost::default();
        p.run_command("t.look", &mut h);
        assert_eq!(h.log[0].1, "undefined undefined undefined undefined");
        assert_eq!(h.log[1].1, "function function");
        let _ = std::fs::remove_dir_all(dir);
    }
}
