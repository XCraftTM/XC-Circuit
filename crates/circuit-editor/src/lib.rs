//! XC Circuit editor library: exposes the desktop app entrypoint (`run`) and
//! internal subsystems so integration tests and tools can drive the editor
//! directly.

#[macro_use]
mod i18n;
mod app;
mod bench;
mod bot;
mod builders;
mod canvas;
mod collab;
mod editor;
mod mcp;
mod pages;
mod plugins;
mod ui;

use eframe::egui;

/// Runs the XC Circuit desktop application (or one of its CLI helper modes:
/// `--mcp`, `--dump-process`, `--export-icon`, `--fps`).
pub fn run() -> eframe::Result {
    circuit_runner::hosting::ensure_tls_provider();
    // `xc-circuit --export-icon <folder>`: the icon as PNGs and an .ico, for packaging.
    let args: Vec<String> = std::env::args().collect();
    // `xc-circuit --mcp`: the MCP server AI clients start (see circuit-mcp).
    if args.get(1).map(String::as_str) == Some("--mcp") {
        std::process::exit(mcp::stdio::run());
    }
    // `xc-circuit --dump-process <pid> <file>`: the freeze detector's helper (see app/watchdog.rs).
    if args.get(1).map(String::as_str) == Some(app::watchdog::DUMP_ARG) {
        std::process::exit(app::watchdog::dump_process(&args[2..]));
    }
    if args.get(1).map(String::as_str) == Some("--export-icon") {
        let dir = std::path::PathBuf::from(args.get(2).map(String::as_str).unwrap_or("."));
        if let Err(e) = export_icon(&dir) {
            eprintln!("{e}");
            std::process::exit(1);
        }
        return Ok(());
    }
    // --fps [results.json]: measure real frame rates (see app/fps.rs).
    let fps = args.get(1).map(String::as_str) == Some("--fps");
    if fps {
        let out = std::path::PathBuf::from(args.get(2).map(String::as_str).unwrap_or("fps-results.json"));
        let out = std::path::absolute(&out).unwrap_or(out);
        if let Err(e) = app::fps::prepare(&out) {
            eprintln!("fps: couldn't prepare the project: {e}");
            std::process::exit(1);
        }
    }
    app::crash::install();
    let mut options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("XC™ Circuit")
            .with_app_id("xc-circuit")
            .with_inner_size([1440.0, 900.0])
            .with_min_inner_size([900.0, 600.0])
            // XC Circuit draws its own title bar; View › Use system title bar turns the system one back on.
            .with_decorations(false)
            .with_icon(app_icon(64)),
        window_builder: Some(Box::new(app::reveal::defer_maximize)),
        ..Default::default()
    };
    // The best graphics first; when they can't start, the next, more widely
    // supported ones (see graphics.rs).
    let stage = app::graphics::stage();
    app::graphics::configure(&mut options, stage);
    if fps {
        // As fast as it can draw, at a fixed size.
        options.wgpu_options.surface.present_mode = eframe::wgpu::PresentMode::AutoNoVsync;
        // The same for eframe's own OpenGL renderer (Older OpenGL).
        options.glow_options.vsync = false;
        options.window_builder = None;
    }
    let result = eframe::run_native(
        "XC Circuit",
        options,
        Box::new(move |cc| {
            // Drawing in software although OpenGL may have a graphics card: start again
            // with Older OpenGL (or, when that draws in software too, back again).
            if let Some(stand_in) = app::graphics::opengl_instead(cc, stage) {
                return Ok(stand_in);
            }
            Ok(Box::new(app::CircuitApp::new(cc)))
        }),
    );
    if result.is_ok()
        && let Some((stage, why)) = app::graphics::switching()
        && let Some(code) = app::graphics::restart_with(stage, why)
    {
        std::process::exit(code);
    }
    if let Err(e) = &result
        && app::graphics::is_graphics_error(e)
        && let Some(code) = app::graphics::restart_with_next(stage, e)
    {
        std::process::exit(code);
    }
    result
}

/// Writes the icon as `xc-circuit-<size>.png` (16 to 512) and `xc-circuit.ico`.
fn export_icon(dir: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let png = |size: u32| -> Result<Vec<u8>, String> {
        let img = image::RgbaImage::from_raw(size, size, app::icon::icon_rgba(size)).ok_or("icon size")?;
        let mut bytes = std::io::Cursor::new(Vec::new());
        img.write_to(&mut bytes, image::ImageFormat::Png).map_err(|e| e.to_string())?;
        Ok(bytes.into_inner())
    };
    for size in [16, 24, 32, 48, 64, 128, 256, 512] {
        std::fs::write(dir.join(format!("xc-circuit-{size}.png")), png(size)?).map_err(|e| e.to_string())?;
    }
    // An .ico holding PNG images, for the Windows installer.
    let sizes = [16u32, 24, 32, 48, 64, 128, 256];
    let images: Vec<Vec<u8>> = sizes.iter().map(|&s| png(s)).collect::<Result<_, _>>()?;
    let mut ico = vec![0, 0, 1, 0];
    ico.extend_from_slice(&(sizes.len() as u16).to_le_bytes());
    let mut offset = 6 + 16 * sizes.len() as u32;
    for (&size, data) in sizes.iter().zip(&images) {
        let side = if size >= 256 { 0 } else { size as u8 };
        ico.extend_from_slice(&[side, side, 0, 0]);
        ico.extend_from_slice(&1u16.to_le_bytes());
        ico.extend_from_slice(&32u16.to_le_bytes());
        ico.extend_from_slice(&(data.len() as u32).to_le_bytes());
        ico.extend_from_slice(&offset.to_le_bytes());
        offset += data.len() as u32;
    }
    for data in images {
        ico.extend_from_slice(&data);
    }
    std::fs::write(dir.join("xc-circuit.ico"), ico).map_err(|e| e.to_string())
}

/// Draws the XC monogram (the C as a wire with two pins, an X inside) into an RGBA icon.
fn app_icon(size: u32) -> egui::IconData {
    egui::IconData { rgba: app::icon::icon_rgba(size), width: size, height: size }
}
