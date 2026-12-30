//! Quick capture (SPEC 4.1): a small window near the cursor, prefilled from the clipboard. Its
//! shortcut is in shortcuts.rs.

use crate::{activity, clipboard, shortcuts, win};
use serde::Serialize;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};
use tauri::ipc::Response;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Theme, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
    window::{Effect, EffectsBuilder},
};
use tauri_plugin_clipboard_manager::ClipboardExt;

pub const CAPTURE: &str = "capture";
const WIDTH: f64 = 460.0;
/// The height it opens at; the page then fits it to its content (`fit_capture`).
const HEIGHT: f64 = 320.0;
/// Height changes ease over this many frames of FRAME (about 140 ms).
const RESIZE_STEPS: u32 = 9;
const FRAME: Duration = Duration::from_millis(16);
/// Bumped by each fit; a running resize stops when it's no longer the latest.
static RESIZE_GEN: AtomicU64 = AtomicU64::new(0);
/// The first fit after the window opens snaps instead of easing, and shows the window.
static SNAP_NEXT_FIT: AtomicBool = AtomicBool::new(false);

/// The tallest it grows before the items scroll.
const MAX_HEIGHT: f64 = 720.0;
/// Gap between the cursor and the window's corner, in logical pixels.
const CURSOR_GAP: f64 = 12.0;
/// When the clipboard last changed, as seen by the watcher: the sequence number and the time, or
/// no time if it hasn't changed since Cairn started (Windows doesn't say when it was copied).
static CLIPBOARD_CHANGED: Mutex<Option<(u32, Option<Instant>)>> = Mutex::new(None);

/// Notes a clipboard change seen now.
fn note_clipboard() {
    let seq = win::clipboard_sequence();
    if let Ok(mut last) = CLIPBOARD_CHANGED.lock() {
        match *last {
            None => *last = Some((seq, None)),
            Some((old, _)) if old != seq => *last = Some((seq, Some(Instant::now()))),
            Some(_) => {}
        }
    }
}

/// Seconds since the clipboard last changed, or None if that was before Cairn started.
fn clipboard_age() -> Option<u64> {
    note_clipboard();
    let last = *CLIPBOARD_CHANGED.lock().ok()?;
    last.and_then(|(_, at)| at).map(|at| at.elapsed().as_secs())
}

/// How often the clipboard is looked at, and whether a game is in front.
const WATCH_EVERY: Duration = Duration::from_secs(2);

/// Watches the clipboard, and keeps the shortcuts registered while they should be.
pub fn watch(app: AppHandle) {
    thread::spawn(move || {
        loop {
            note_clipboard();
            shortcuts::tick(&app);
            thread::sleep(WATCH_EVERY);
        }
    });
}

/// Opens the capture window near the cursor, or focuses it if it's already open.
pub fn open(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(CAPTURE) {
        let _ = window.unminimize();
        bring_up(&window);
        return;
    }
    let (x, y) = position(app).unwrap_or((CURSOR_GAP, CURSOR_GAP));
    SNAP_NEXT_FIT.store(true, Ordering::Relaxed);
    let built =
        WebviewWindowBuilder::new(app, CAPTURE, WebviewUrl::App("index.html#capture".into()))
            .title("Capture")
            .initialization_script(win::clock_script())
            .inner_size(WIDTH, HEIGHT)
            .position(x, y)
            .resizable(false)
            .decorations(false)
            .skip_taskbar(true)
            .always_on_top(true)
            // Acrylic, like the Windows calendar flyout: the page paints a mostly opaque tint
            // over it (styles.css), so what's behind shows through faintly.
            .transparent(true)
            .theme(Some(Theme::Dark))
            .effects(EffectsBuilder::new().effect(Effect::Acrylic).build())
            // Shown by the first fit, already at its content's height (no grow on open).
            .visible(false)
            .disable_drag_drop_handler()
            .focused(true)
            .build();
    if let Err(e) = built {
        eprintln!("capture window: {e}");
    }
}

/// Shows it and gives it the keyboard. In a game that's only asked for once: what Tauri does when
/// Windows says no would press a key there (`win::focus`), and a click in the window does it too.
fn bring_up(window: &WebviewWindow) {
    let in_game = activity::game_in_front();
    let _ = window.show();
    match window.hwnd() {
        Ok(hwnd) if in_game => win::focus(hwnd.0),
        _ => drop(window.set_focus()),
    }
}

/// Just below and right of the cursor, kept inside that monitor's work area. Logical pixels.
fn position(app: &AppHandle) -> Option<(f64, f64)> {
    near_cursor(app, WIDTH, HEIGHT)
}

/// Where a window of this size opens: just below and right of the cursor, inside that monitor's
/// work area. Logical pixels.
pub fn near_cursor(app: &AppHandle, width: f64, height: f64) -> Option<(f64, f64)> {
    let cursor = app.cursor_position().ok()?;
    let monitor = app.monitor_from_point(cursor.x, cursor.y).ok()??;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let left = f64::from(area.position.x) / scale;
    let top = f64::from(area.position.y) / scale;
    let right = left + f64::from(area.size.width) / scale;
    let bottom = top + f64::from(area.size.height) / scale;
    let x = keep_inside(cursor.x / scale + CURSOR_GAP, width, left, right);
    let y = keep_inside(cursor.y / scale + CURSOR_GAP, height, top, bottom);
    Some((x, y))
}

/// Where something of this size goes along one axis: at `at`, or back from the end only as far as
/// needed to fit. Too large for the space, it starts where the space does.
pub fn keep_inside(at: f64, size: f64, start: f64, end: f64) -> f64 {
    at.min(end - size).max(start)
}

/// Fits the window to its content's height (logical pixels), moving it up if it would run past
/// the bottom of the work area. Eases between heights, except right after opening.
#[tauri::command]
pub fn fit_capture(app: AppHandle, height: f64) {
    let Some(window) = app.get_webview_window(CAPTURE) else {
        return;
    };
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    let Ok(Some(monitor)) = window.current_monitor() else {
        return;
    };
    let (Ok(size), Ok(pos)) = (window.inner_size(), window.outer_position()) else {
        return;
    };
    let area = monitor.work_area();
    let top = f64::from(area.position.y) / scale;
    let bottom = top + f64::from(area.size.height) / scale;
    let to_height = height.clamp(120.0, MAX_HEIGHT.min(bottom - top));
    let from_height = f64::from(size.height) / scale;
    let x = f64::from(pos.x) / scale;
    let from_y = f64::from(pos.y) / scale;
    // Moved up only as far as needed to keep the bottom on screen.
    let to_y = keep_inside(from_y, to_height, top, bottom);

    let generation = RESIZE_GEN.fetch_add(1, Ordering::Relaxed) + 1;
    let shown = window.clone();
    let apply = move |h: f64, y: f64| {
        let _ = window.set_size(LogicalSize::new(WIDTH, h));
        if (y - from_y).abs() >= 0.5 {
            let _ = window.set_position(LogicalPosition::new(x, y));
        }
    };
    if SNAP_NEXT_FIT.swap(false, Ordering::Relaxed) {
        apply(to_height, to_y);
        bring_up(&shown);
        return;
    }
    if (to_height - from_height).abs() < 1.0 {
        apply(to_height, to_y);
        return;
    }
    thread::spawn(move || {
        for step in 1..=RESIZE_STEPS {
            if RESIZE_GEN.load(Ordering::Relaxed) != generation {
                return;
            }
            let t = f64::from(step) / f64::from(RESIZE_STEPS);
            let eased = 1.0 - (1.0 - t).powi(3);
            apply(
                from_height + (to_height - from_height) * eased,
                from_y + (to_y - from_y) * eased,
            );
            thread::sleep(FRAME);
        }
    });
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Clipboard {
    Image {
        width: u32,
        height: u32,
        copied_secs_ago: Option<u64>,
    },
    Text {
        text: String,
        copied_secs_ago: Option<u64>,
    },
    Empty,
}

/// The clipboard's text, for Paste in the right-click menu of a text field.
#[tauri::command]
pub fn clipboard_text(app: AppHandle) -> Option<String> {
    app.clipboard().read_text().ok()
}

/// What the clipboard holds. An image wins over text: screenshot tools copy only the image, and
/// an image copied from a browser can carry its URL as text too. Something marked as secret, like
/// a password, reads as empty.
#[tauri::command]
pub fn read_clipboard(app: AppHandle) -> Clipboard {
    if clipboard::marked() {
        return Clipboard::Empty;
    }
    let found = clipboard_contents(&app);
    // Again, in case a secret was copied just before it was read.
    if clipboard::marked() {
        return Clipboard::Empty;
    }
    found
}

fn clipboard_contents(app: &AppHandle) -> Clipboard {
    let clipboard = app.clipboard();
    let copied_secs_ago = clipboard_age();
    if let Ok(image) = clipboard.read_image()
        && image.width() > 0
        && image.height() > 0
    {
        return Clipboard::Image {
            width: image.width(),
            height: image.height(),
            copied_secs_ago,
        };
    }
    match clipboard.read_text() {
        Ok(text) if !text.trim().is_empty() => Clipboard::Text {
            text,
            copied_secs_ago,
        },
        _ => Clipboard::Empty,
    }
}

/// The clipboard image as raw RGBA bytes; the page turns it into a PNG.
#[tauri::command]
pub fn clipboard_image(app: AppHandle) -> Result<Response, String> {
    let image = app.clipboard().read_image().map_err(|e| e.to_string())?;
    Ok(Response::new(image.rgba().to_vec()))
}

#[tauri::command]
pub fn close_capture(app: AppHandle) {
    if let Some(window) = app.get_webview_window(CAPTURE) {
        let _ = window.destroy();
    }
}

#[cfg(test)]
mod tests {
    use super::keep_inside;

    #[test]
    fn stays_put_when_it_fits_and_moves_back_only_as_needed() {
        assert_eq!(keep_inside(100.0, 480.0, 0.0, 1920.0), 100.0);
        assert_eq!(keep_inside(1500.0, 480.0, 0.0, 1920.0), 1440.0);
        // A monitor left of the main one, and one that's too small.
        assert_eq!(keep_inside(-300.0, 480.0, -1920.0, 0.0), -480.0);
        assert_eq!(keep_inside(50.0, 480.0, 0.0, 400.0), 0.0);
    }
}
