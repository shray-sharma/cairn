//! The Glance window (SPEC 4.9): a narrow, frameless window meant for the second monitor, built
//! from the web UI's `#glance` route; and the tray panel (`#tray`), Cairn's own window in place of
//! the native tray menu (design system: no native chrome).

use crate::{activity, checkins, tokens, win};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_window_state::{AppHandleExt, StateFlags, WindowExt};

pub const GLANCE: &str = "glance";
pub const TRAY: &str = "tray";
/// Fixed: the window can be made taller or shorter but not wider (a maximize or snap included).
const GLANCE_WIDTH: f64 = 360.0;
/// Taller than any screen: the height is free.
const GLANCE_MAX_HEIGHT: f64 = 16_384.0;
const GLANCE_HEIGHT: f64 = 760.0;
pub const TRAY_WIDTH: f64 = 232.0;
const TRAY_GAP: f64 = 8.0;

/// The panel is up: only then does losing focus close it. Windows can report focus changes for
/// the hidden window, which used to close it unseen.
static TRAY_ARMED: AtomicBool = AtomicBool::new(false);
/// When a click elsewhere last closed the panel. A click on the tray icon closes it that way
/// first, so the click itself mustn't open it again.
static TRAY_CLOSED_AT: Mutex<Option<Instant>> = Mutex::new(None);

/// What the window-state plugin keeps for the Glance window: where it is and its size (only the
/// height matters; the width is fixed). Whether it's open is ours ([`Prefs::open`]).
pub const STATE_FLAGS: StateFlags = StateFlags::POSITION.union(StateFlags::SIZE);

/// Moved or resized since the window state was last saved; the check-in loop saves it.
static MOVED: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(default)]
pub struct Prefs {
    /// Shown at startup and after a restart; the toggle sets it.
    pub open: bool,
    /// Kept above other windows, except while a game or full-screen app is on its monitor.
    pub on_top: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            open: true,
            on_top: false,
        }
    }
}

/// It can be seen: shown, and not behind other windows. Between maximized windows it's often open
/// but covered, and then the shortcut brings it to the front instead of hiding it unseen.
pub fn in_view(app: &AppHandle) -> bool {
    app.get_webview_window(GLANCE)
        .and_then(|w| w.hwnd().ok())
        .is_some_and(|h| win::in_view(h.0))
}

/// Shows the Glance window, creating it where it was last left.
pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(GLANCE) {
        on_main(app, move |_| appear(&window));
        return;
    }
    let built = WebviewWindowBuilder::new(app, GLANCE, WebviewUrl::App("index.html#glance".into()))
        .title("Cairn · Glance")
        .initialization_script(win::clock_script())
        .inner_size(GLANCE_WIDTH, GLANCE_HEIGHT)
        .min_inner_size(GLANCE_WIDTH, 320.0)
        .max_inner_size(GLANCE_WIDTH, GLANCE_MAX_HEIGHT)
        // Kept maximizable: Windows offers Snap (edges, Win+arrows, Win+Z layouts) only to
        // windows with a maximize box. The max size holds the width, so a snap or a maximize
        // gives a full-height column at 360 px.
        // Tauri's file-drop handler swallows the page's own drag and drop (picks / backlog).
        .disable_drag_drop_handler()
        .decorations(false)
        .shadow(true)
        .resizable(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .background_color(checkins::color(tokens::BG))
        .build();
    match built {
        Ok(window) => on_main(app, move |_| place(&window)),
        Err(e) => eprintln!("glance: {e}"),
    }
}

/// Puts a new Glance window where it was last left, and shows it. On the main thread (`on_main`).
fn place(window: &WebviewWindow) {
    let _ = window.restore_state(STATE_FLAGS);
    // A size saved before the width was fixed (or a maximized one) comes back narrow.
    let _ = window.unmaximize();
    if let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) {
        let height = f64::from(size.height) / scale;
        let _ = window.set_size(LogicalSize::new(GLANCE_WIDTH, height));
    }
    if let Ok(hwnd) = window.hwnd() {
        win::style_title_bar(hwnd.0, tokens::BG, tokens::TEXT_MUTED, tokens::BORDER);
    }
    window.on_window_event(|event| {
        if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
            MOVED.store(true, Ordering::Relaxed);
        }
    });
    appear(window);
}

/// Shows it without giving it the keyboard: it can come up during a game.
///
/// Tauri's `show` always takes the keyboard. It also keeps a note of whether the window is shown and
/// acts on it whenever it changes something else, so showing, hiding and staying on top all go past
/// it, for this window.
fn appear(window: &WebviewWindow) {
    if let Ok(hwnd) = window.hwnd() {
        win::show_quietly(hwnd.0);
    }
}

/// Runs this on the main thread: at once if that's where it's called.
///
/// Every call to the window-state plugin goes through here. It holds a lock while it asks the main
/// thread where the window is, and the main thread takes the same lock when the window moves. Called
/// from another thread at that moment, both wait forever and Cairn is frozen (2026-12-26, at sign-in).
fn on_main(app: &AppHandle, task: impl FnOnce(&AppHandle) + Send + 'static) {
    let handle = app.clone();
    if let Err(e) = app.run_on_main_thread(move || task(&handle)) {
        eprintln!("glance: {e}");
    }
}

/// Its shortcut, the tray panel's Glance item: hides it if it can be seen, and otherwise opens it
/// or brings it to the front. During a game it only comes up: the game keeps the keyboard.
pub fn toggle(app: &AppHandle) {
    if in_view(app) {
        hide(app);
        return;
    }
    let in_game = activity::game_in_front();
    show(app);
    // After `place`, for a window that was only made now.
    on_main(app, move |app| {
        if let Some(hwnd) = app.get_webview_window(GLANCE).and_then(|w| w.hwnd().ok()) {
            win::raise(hwnd.0);
            if !in_game {
                win::focus(hwnd.0);
            }
        }
    });
    remember_open(app, true);
}

pub fn hide(app: &AppHandle) {
    save_if_moved(app);
    if let Some(hwnd) = app.get_webview_window(GLANCE).and_then(|w| w.hwnd().ok()) {
        win::set_shown(hwnd.0, false);
    }
    remember_open(app, false);
}

fn remember_open(app: &AppHandle, open: bool) {
    let engine = app.state::<std::sync::Arc<checkins::Engine>>();
    let prefs = engine.glance_prefs();
    engine.set_glance_prefs(Prefs { open, ..prefs });
    engine.kick(false);
}

/// Saves the Glance window's place after a move or resize (from the check-in loop's tick, so a
/// drag writes the file once, not on every pixel).
pub fn save_if_moved(app: &AppHandle) {
    if MOVED.swap(false, Ordering::Relaxed) {
        on_main(app, |app| {
            let _ = app.save_window_state(STATE_FLAGS);
        });
    }
}

/// Keeps the window on top when asked to, except while a game or full-screen app is in front on
/// its monitor (the game must never be covered).
pub fn apply_on_top(app: &AppHandle, on_top: bool, game_in_front: bool) {
    let Some(hwnd) = app.get_webview_window(GLANCE).and_then(|w| w.hwnd().ok()) else {
        return;
    };
    let want = on_top && !(game_in_front && win::foreground_on_monitor_of(hwnd.0));
    if win::on_top(hwnd.0) != want {
        win::set_on_top(hwnd.0, want);
    }
}

/// The tray panel's window, made once and hidden at startup so a click only has to place and
/// show it. It measures its own height (`fit_tray`).
pub fn make_tray(app: &AppHandle) {
    let built = WebviewWindowBuilder::new(app, TRAY, WebviewUrl::App("index.html#tray".into()))
        .title("Cairn")
        .initialization_script(win::clock_script())
        .inner_size(TRAY_WIDTH, 200.0)
        .decorations(false)
        .shadow(true)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focused(false)
        .visible(false)
        .background_color(checkins::color(tokens::SURFACE))
        .build();
    match built {
        Ok(window) => {
            let hiding = window.clone();
            // A click anywhere else closes it, like a menu, once it has been up. Windows can
            // report focus changes while it's hidden; those mean nothing.
            window.on_window_event(move |event| match event {
                WindowEvent::Focused(true) if hiding.is_visible().unwrap_or(false) => {
                    TRAY_ARMED.store(true, Ordering::Relaxed);
                }
                WindowEvent::Focused(false) if TRAY_ARMED.swap(false, Ordering::Relaxed) => {
                    if let Ok(mut t) = TRAY_CLOSED_AT.lock() {
                        *t = Some(Instant::now());
                    }
                    let _ = hiding.hide();
                }
                _ => {}
            });
        }
        Err(e) => eprintln!("tray: {e}"),
    }
}

/// Shows the tray panel just above the tray icon (`icon`, its rectangle in physical pixels), or
/// hides it if it's up.
pub fn toggle_tray(app: &AppHandle, icon: (f64, f64, f64, f64)) {
    let Some(window) = app.get_webview_window(TRAY) else {
        make_tray(app);
        return;
    };
    if window.is_visible().unwrap_or(false) {
        close_tray(app);
        return;
    }
    // A click on the icon while it's up first takes its focus, which hides it: that click
    // mustn't open it again.
    let just_closed = TRAY_CLOSED_AT
        .lock()
        .ok()
        .and_then(|t| *t)
        .is_some_and(|t| t.elapsed() < Duration::from_millis(400));
    if just_closed {
        return;
    }
    place_tray(app, &window, icon);
    let _ = window.show();
    let _ = window.set_focus();
    TRAY_ARMED.store(true, Ordering::Relaxed);
}

/// Puts the panel above the icon, centred on it and inside its monitor. The work area isn't
/// enough: with an auto-hiding taskbar it's the whole screen, so the icon's top edge counts too.
fn place_tray(app: &AppHandle, window: &WebviewWindow, icon: (f64, f64, f64, f64)) {
    let (ix, iy, iw, ih) = icon;
    let centre = (ix + iw / 2.0, iy + ih / 2.0);
    let monitor = app
        .available_monitors()
        .ok()
        .and_then(|list| {
            list.into_iter().find(|m| {
                let (p, s) = (m.position(), m.size());
                centre.0 >= f64::from(p.x)
                    && centre.0 < f64::from(p.x) + f64::from(s.width)
                    && centre.1 >= f64::from(p.y)
                    && centre.1 < f64::from(p.y) + f64::from(s.height)
            })
        })
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return;
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let (left, top) = (f64::from(area.position.x), f64::from(area.position.y));
    let (right, bottom) = (
        left + f64::from(area.size.width),
        top + f64::from(area.size.height),
    );
    let (width, gap) = (TRAY_WIDTH * scale, TRAY_GAP * scale);
    let height = window
        .outer_size()
        .map_or(200.0 * scale, |s| f64::from(s.height));
    let x = (centre.0 - width / 2.0).clamp(left + gap, (right - width - gap).max(left + gap));
    // The taskbar is usually at the bottom; if it's at the top, the panel goes under it.
    let y = if centre.1 > (top + bottom) / 2.0 {
        bottom.min(iy) - height - gap
    } else {
        top.max(iy + ih) + gap
    };
    let _ = window.set_position(PhysicalPosition::new(x, y));
}

/// Sizes the tray panel to its menu. Placing and showing happen on the click.
pub fn fit_tray(app: &AppHandle, height: f64) {
    if let Some(window) = app.get_webview_window(TRAY) {
        let _ = window.set_size(tauri::LogicalSize::new(TRAY_WIDTH, height.max(40.0)));
    }
}

pub fn close_tray(app: &AppHandle) {
    TRAY_ARMED.store(false, Ordering::Relaxed);
    if let Some(window) = app.get_webview_window(TRAY) {
        let _ = window.hide();
    }
}
