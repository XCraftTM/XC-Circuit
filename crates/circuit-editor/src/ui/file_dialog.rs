//! Non-blocking native file and folder pickers backed by `rfd::AsyncFileDialog`.
//!
//! Calling `rfd::FileDialog::pick_*` directly blocks the UI/winit thread while
//! the OS picker is open. On Linux (Wayland/X11) this stops `winit` from
//! answering compositor pings (`xdg_wm_base.ping` / `_NET_WM_PING`), triggering
//! "Not Responding" dialogs; on Windows it freezes repaints, live sessions, the
//! bot console and triggers the freeze watchdog.
//!
//! `rfd::AsyncFileDialog` runs the native dialog on a dedicated OS thread on
//! Windows (`win_cid`) and Linux (`xdg-desktop-portal` / `gtk3`), and as a
//! non-blocking sheet modal on macOS (`NSOpenPanel::beginWithCompletionHandler`).
//! Polling the future once on creation starts the OS dialog immediately and
//! registers an `egui::Context::request_repaint` waker so the app stays idle at
//! 0 % CPU and wakes the instant the user finishes or cancels.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Wake, Waker};

use eframe::egui;

struct RepaintWake(egui::Context);

impl Wake for RepaintWake {
    fn wake(self: Arc<Self>) {
        self.0.request_repaint();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        self.0.request_repaint();
    }
}

enum State<T> {
    Pending {
        fut: Pin<Box<dyn Future<Output = T> + Send>>,
        waker: Waker,
    },
    Ready(T),
    Taken,
}

/// An in-flight native file or folder dialog.
///
/// `Clone + Send + Sync` so it can live in app state or `egui` temporary widget
/// data (`ctx.data_mut`) without ever polling a finished future twice.
pub struct FilePick<T> {
    inner: Arc<Mutex<State<T>>>,
}

impl<T> Clone for FilePick<T> {
    fn clone(&self) -> Self {
        Self { inner: Arc::clone(&self.inner) }
    }
}

impl<T: Send + 'static> FilePick<T> {
    /// Wraps a dialog future and polls it once immediately so lazy `rfd`
    /// backends (`win_cid`, `xdg-desktop-portal`) spawn their worker thread and
    /// register our repaint waker right away.
    pub(crate) fn from_future(ctx: &egui::Context, fut: impl Future<Output = T> + Send + 'static) -> Self {
        let waker = Waker::from(Arc::new(RepaintWake(ctx.clone())));
        let mut boxed: Pin<Box<dyn Future<Output = T> + Send>> = Box::pin(fut);
        let state = {
            let mut cx = Context::from_waker(&waker);
            match boxed.as_mut().poll(&mut cx) {
                Poll::Ready(val) => State::Ready(val),
                Poll::Pending => State::Pending { fut: boxed, waker },
            }
        };
        Self { inner: Arc::new(Mutex::new(state)) }
    }

    /// Checks whether the dialog has finished. Returns `Some(result)` exactly
    /// once when done, and `None` while the dialog is still open (or after the
    /// result has already been taken).
    pub fn poll(&self) -> Option<T> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        match std::mem::replace(&mut *guard, State::Taken) {
            State::Ready(val) => Some(val),
            State::Taken => None,
            State::Pending { mut fut, waker } => {
                let mut cx = Context::from_waker(&waker);
                match fut.as_mut().poll(&mut cx) {
                    Poll::Ready(val) => Some(val),
                    Poll::Pending => {
                        *guard = State::Pending { fut, waker };
                        None
                    }
                }
            }
        }
    }
}

/// Polls an optional `FilePick` slot, clearing it to `None` as soon as the
/// dialog closes (whether the user picked something or cancelled).
pub fn poll<T: Send + 'static>(slot: &mut Option<FilePick<T>>) -> Option<T> {
    let result = slot.as_ref()?.poll()?;
    *slot = None;
    Some(result)
}

/// Configures an `rfd::AsyncFileDialog` without attaching a parent window handle.
///
/// Deliberately omits `.set_parent(...)`:
/// - On Linux Wayland, `xdg-desktop-portal` exports the window handle from its
///   background thread via `wl_display_roundtrip`, which deadlocks against
///   `winit`'s main-thread Wayland connection.
/// - On Windows, passing a main-thread `HWND` to worker-thread `IFileDialog`
///   disables the parent window cross-thread and can deadlock input queues.
/// - On macOS, omitting a parent falls back safely to `NSApp.mainWindow`.
fn base_dialog(title: Option<&str>, dir: Option<&Path>, filters: &[(&str, &[&str])]) -> rfd::AsyncFileDialog {
    let mut d = rfd::AsyncFileDialog::new();
    if let Some(title) = title {
        d = d.set_title(title);
    }
    if let Some(dir) = dir.filter(|p| p.is_dir()) {
        d = d.set_directory(dir);
    }
    for (name, exts) in filters {
        d = d.add_filter(*name, exts);
    }
    d
}

/// Opens a non-blocking native folder picker.
pub fn pick_folder(ctx: &egui::Context, title: Option<&str>, dir: Option<&Path>) -> FilePick<Option<PathBuf>> {
    let fut = base_dialog(title, dir, &[]).pick_folder();
    FilePick::from_future(ctx, async move { fut.await.map(PathBuf::from) })
}

/// Opens a non-blocking native single-file picker.
pub fn pick_file(ctx: &egui::Context, title: Option<&str>, filters: &[(&str, &[&str])], dir: Option<&Path>) -> FilePick<Option<PathBuf>> {
    let fut = base_dialog(title, dir, filters).pick_file();
    FilePick::from_future(ctx, async move { fut.await.map(PathBuf::from) })
}

/// Opens a non-blocking native multi-file picker.
pub fn pick_files(ctx: &egui::Context, title: Option<&str>, filters: &[(&str, &[&str])], dir: Option<&Path>) -> FilePick<Option<Vec<PathBuf>>> {
    let fut = base_dialog(title, dir, filters).pick_files();
    FilePick::from_future(ctx, async move { fut.await.map(|list| list.into_iter().map(PathBuf::from).collect()) })
}

/// Opens a non-blocking native save-file dialog.
pub fn save_file(ctx: &egui::Context, title: Option<&str>, file_name: &str, filters: &[(&str, &[&str])], dir: Option<&Path>) -> FilePick<Option<PathBuf>> {
    let mut dialog = base_dialog(title, dir, filters);
    if !file_name.is_empty() {
        dialog = dialog.set_file_name(file_name);
    }
    let fut = dialog.save_file();
    FilePick::from_future(ctx, async move { fut.await.map(PathBuf::from) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    struct OneshotSlot<T> {
        value: Option<T>,
        waker: Option<Waker>,
    }

    struct OneshotFuture<T>(Arc<Mutex<OneshotSlot<T>>>);

    impl<T: Unpin> Future for OneshotFuture<T> {
        type Output = T;

        fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
            let mut slot = self.0.lock().unwrap();
            if let Some(val) = slot.value.take() {
                Poll::Ready(val)
            } else {
                slot.waker = Some(cx.waker().clone());
                Poll::Pending
            }
        }
    }

    #[test]
    fn ready_future_resolves_once_and_never_repolls() {
        let ctx = egui::Context::default();
        let polled_after_ready = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&polled_after_ready);
        let mut done = false;

        let pick = FilePick::from_future(
            &ctx,
            std::future::poll_fn(move |_| {
                if done {
                    flag.store(true, Ordering::SeqCst);
                    panic!("completed future was polled again");
                }
                done = true;
                Poll::Ready(Some(PathBuf::from("project")))
            }),
        );

        assert_eq!(pick.poll(), Some(Some(PathBuf::from("project"))));
        assert_eq!(pick.poll(), None);
        assert!(!polled_after_ready.load(Ordering::SeqCst));
    }

    #[test]
    fn background_future_wakes_context_and_delivers_result() {
        let ctx = egui::Context::default();
        let repainted = Arc::new(AtomicBool::new(false));
        let repainted_cb = Arc::clone(&repainted);
        ctx.set_request_repaint_callback(move |_| {
            repainted_cb.store(true, Ordering::SeqCst);
        });

        let shared = Arc::new(Mutex::new(OneshotSlot { value: None, waker: None }));
        let mut slot = Some(FilePick::from_future(&ctx, OneshotFuture(Arc::clone(&shared))));

        // Still pending right after start: poll returns None and keeps slot active.
        assert!(poll(&mut slot).is_none());
        assert!(slot.is_some());

        // Complete from a background thread (just like rfd's OS dialog thread).
        let sender = Arc::clone(&shared);
        let handle = std::thread::spawn(move || {
            let waker = {
                let mut guard = sender.lock().unwrap();
                guard.value = Some(Some(PathBuf::from("picked/dir")));
                guard.waker.take()
            };
            if let Some(w) = waker {
                w.wake();
            }
        });
        handle.join().unwrap();

        let deadline = Instant::now() + Duration::from_secs(2);
        while !repainted.load(Ordering::SeqCst) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(repainted.load(Ordering::SeqCst), "RepaintWake should request an egui repaint");

        assert_eq!(poll(&mut slot), Some(Some(PathBuf::from("picked/dir"))));
        assert!(slot.is_none(), "slot must be cleared once resolved");
    }

    #[test]
    fn cancelled_dialog_clears_slot() {
        let ctx = egui::Context::default();
        let mut slot = Some(FilePick::from_future(&ctx, std::future::ready(None::<PathBuf>)));
        assert_eq!(poll(&mut slot), Some(None));
        assert!(slot.is_none());
    }
}
