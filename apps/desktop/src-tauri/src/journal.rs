//! The journal window (SPEC 4.9e): a small window like Capture's, opened from the page header, the
//! tray panel, Glance, History or the evening check-in, to speak an entry or type one. Its own
//! window, so a recording keeps going when the main window closes. The page records or takes the
//! text, saves it and closes the window.

use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Theme, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
    window::{Effect, EffectsBuilder},
};

pub const JOURNAL: &str = "journal";
/// Between this window and the check-in popup, in logical pixels: the popup's own distance from
/// the screen's edges.
const POPUP_GAP: f64 = 16.0;

/// Its size in logical pixels: small to record, larger to write.
fn size(writing: bool) -> (f64, f64) {
    if writing {
        (480.0, 360.0)
    } else {
        (360.0, 150.0)
    }
}

/// Where the window goes when it would cover the check-in popup it was opened from, which stays: just
/// above it, or as high as fits. `at` and `size` are the window's, `popup` is x, y, width, height.
fn clear_of(at: (f64, f64), size: (f64, f64), popup: (f64, f64, f64, f64), top: f64) -> (f64, f64) {
    let (x, y, width, height) = popup;
    let apart = at.0 >= x + width || at.0 + size.0 <= x || at.1 >= y + height || at.1 + size.1 <= y;
    if apart {
        at
    } else {
        (at.0, (y - POPUP_GAP - size.1).max(top))
    }
}

/// `clear_of` the popup that's up now, if there's one.
fn beside_popup(app: &AppHandle, at: (f64, f64), size: (f64, f64)) -> (f64, f64) {
    let Some(popup) = app.get_webview_window(crate::checkins::POPUP) else {
        return at;
    };
    let (Ok(true), Ok(scale), Ok(pos), Ok(outer), Ok(Some(monitor))) = (
        popup.is_visible(),
        popup.scale_factor(),
        popup.outer_position(),
        popup.outer_size(),
        popup.current_monitor(),
    ) else {
        return at;
    };
    let logical = |px: f64| px / scale;
    let popup = (
        logical(f64::from(pos.x)),
        logical(f64::from(pos.y)),
        logical(f64::from(outer.width)),
        logical(f64::from(outer.height)),
    );
    let top = logical(f64::from(monitor.work_area().position.y));
    clear_of(at, size, popup, top)
}

/// Opens the journal window near the cursor, or brings it back if it's already open (what's
/// being recorded or typed in it carries on). `write`: to type, also with voice set up. The other
/// windows hear when it opens and when it's gone: a check-in stays until then.
pub fn open(app: &AppHandle, write: bool) {
    if let Some(window) = app.get_webview_window(JOURNAL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let (width, height) = size(write);
    let at = crate::capture::near_cursor(app, width, height).unwrap_or((12.0, 12.0));
    let (x, y) = beside_popup(app, at, (width, height));
    let page = if write {
        "index.html#journal-write"
    } else {
        "index.html#journal"
    };
    let built = WebviewWindowBuilder::new(app, JOURNAL, WebviewUrl::App(page.into()))
        .title("Journal")
        .initialization_script(crate::win::clock_script())
        .inner_size(width, height)
        .position(x, y)
        .resizable(false)
        .decorations(false)
        .skip_taskbar(true)
        .always_on_top(true)
        // The same acrylic as the capture window (styles.css tints it).
        .transparent(true)
        .theme(Some(Theme::Dark))
        .effects(EffectsBuilder::new().effect(Effect::Acrylic).build())
        // The page only ever shows Cairn's own journal; it records from the microphone.
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Microphone => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        })
        // Shown by the page once it has painted (show_journal), so there's no blank frame.
        .visible(false)
        .disable_drag_drop_handler()
        .focused(true)
        .build();
    match built {
        Ok(window) => {
            let _ = app.emit("journal-opened", ());
            let app = app.clone();
            // However it closes: from the page, or with Alt+F4.
            window.on_window_event(move |event| {
                if matches!(event, WindowEvent::Destroyed) {
                    let _ = app.emit("journal-closed", ());
                }
            });
        }
        Err(e) => eprintln!("journal window: {e}"),
    }
}

// Async, so it runs off the main thread: creating a window from a synchronous command
// deadlocks on Windows.
#[tauri::command]
pub async fn open_journal(app: AppHandle, write: bool) {
    open(&app, write);
}

/// Sizes the window for recording or for writing: only the page knows which it opens in (no voice,
/// or a draft from before) and when it changes. Moved left or up only as far as needed to stay in
/// the work area.
#[tauri::command]
pub fn size_journal(app: AppHandle, writing: bool) {
    let Some(window) = app.get_webview_window(JOURNAL) else {
        return;
    };
    let (width, height) = size(writing);
    if let (Ok(scale), Ok(Some(monitor)), Ok(pos)) = (
        window.scale_factor(),
        window.current_monitor(),
        window.outer_position(),
    ) {
        let area = monitor.work_area();
        let place = |at: i32, size: f64, start: i32, length: u32| {
            let start = f64::from(start) / scale;
            let end = start + f64::from(length) / scale;
            crate::capture::keep_inside(f64::from(at) / scale, size, start, end)
        };
        let x = place(pos.x, width, area.position.x, area.size.width);
        let y = place(pos.y, height, area.position.y, area.size.height);
        let (x, y) = beside_popup(&app, (x, y), (width, height));
        let _ = window.set_position(LogicalPosition::new(x, y));
    }
    let _ = window.set_size(LogicalSize::new(width, height));
}

#[tauri::command]
pub fn show_journal(app: AppHandle) {
    if let Some(window) = app.get_webview_window(JOURNAL) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
pub fn close_journal(app: AppHandle) {
    if let Some(window) = app.get_webview_window(JOURNAL) {
        let _ = window.destroy();
    }
}

#[cfg(test)]
mod tests {
    use super::clear_of;

    // The popup in the corner of a 1920 x 1040 work area.
    const POPUP: (f64, f64, f64, f64) = (1544.0, 764.0, 360.0, 260.0);

    #[test]
    fn it_opens_above_the_popup_it_would_cover() {
        // Near the cursor on the popup's button, moved in from the screen's corner.
        assert_eq!(
            clear_of((1560.0, 890.0), (360.0, 150.0), POPUP, 0.0),
            (1560.0, 598.0)
        );
        // Larger, to write.
        assert_eq!(
            clear_of((1440.0, 598.0), (480.0, 360.0), POPUP, 0.0),
            (1440.0, 388.0)
        );
    }

    #[test]
    fn it_stays_where_it_is_away_from_the_popup() {
        let at = (200.0, 300.0);
        assert_eq!(clear_of(at, (360.0, 150.0), POPUP, 0.0), at);
        // Right above it already.
        let above = (1560.0, 598.0);
        assert_eq!(clear_of(above, (360.0, 150.0), POPUP, 0.0), above);
    }

    #[test]
    fn it_never_leaves_the_top_of_the_screen() {
        assert_eq!(
            clear_of(
                (0.0, 100.0),
                (480.0, 360.0),
                (0.0, 200.0, 360.0, 260.0),
                40.0
            ),
            (0.0, 40.0)
        );
    }
}
