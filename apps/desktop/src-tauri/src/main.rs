// No console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Cairn desktop shell. Rust here is limited to Windows-specific work (SPEC §2): the tray icon,
//! window behavior, idle time, the credential store and the check-in loop that must run while
//! no window is open. The UI is apps/web.

mod activity;
mod api;
mod backups;
mod capture;
mod checkins;
mod clipboard;
mod connect;
mod daystart;
mod glance;
mod google;
mod journal;
mod network;
mod pairing;
mod pinned;
mod server;
mod settings;
mod shortcuts;
mod store;
mod tailscale;
mod tokens;
mod updates;
mod way;
mod win;

use checkins::Engine;
use serde_json::Value;
use std::sync::Arc;
use tauri::tray::{MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

/// Passed by the autostart entry: start in the tray, without the main window.
const AUTOSTART_ARG: &str = "--autostart";

/// Opens the main window, creating it if needed. It is destroyed on close rather than hidden:
/// a WebView2 window costs ~300 MB, the tray alone ~35 MB.
fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main") else {
        return;
    };
    let built = WebviewWindowBuilder::from_config(app, config).and_then(|b| {
        b.title(&app.package_info().name)
            .initialization_script(win::clock_script())
            .background_color(checkins::color(tokens::BG))
            .build()
    });
    match built {
        Ok(window) => {
            if let Ok(hwnd) = window.hwnd() {
                win::style_title_bar(hwnd.0, tokens::BG, tokens::TEXT_MUTED, tokens::BORDER);
            }
            let _ = window.set_focus();
        }
        Err(e) => eprintln!("main window: {e}"),
    }
}

#[tauri::command]
// Async, and on a thread where it may block: it can wait about 10 s for the first connection.
async fn load_pairing(app: AppHandle) -> Result<Option<pairing::Pairing>, String> {
    let engine = Arc::clone(app.state::<Arc<Engine>>().inner());
    tauri::async_runtime::spawn_blocking(move || engine.load_pairing())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn clear_pairing(engine: State<'_, Arc<Engine>>) -> Result<(), String> {
    engine.unpair()
}

/// For the page that connects this PC: whether it was removed, from where, and whether something is
/// still unsent.
#[tauri::command]
fn removal(engine: State<'_, Arc<Engine>>) -> Option<Value> {
    engine.removal()
}

#[tauri::command]
fn day_start_date(engine: State<'_, Arc<Engine>>) -> Option<String> {
    engine.day_start_date()
}

#[tauri::command]
fn day_start_later(engine: State<'_, Arc<Engine>>) {
    engine.day_start_later();
}

/// Done in the day-start popup: the day is planned, nothing opens.
#[tauri::command]
fn day_start_done(engine: State<'_, Arc<Engine>>) {
    engine.day_start_opened();
}

/// Open Cairn in the day-start popup: the main window, on today.
#[tauri::command]
// Async, so it runs off the main thread: creating a window from a synchronous command
// deadlocks on Windows, and this one may create one.
async fn day_start_open(app: AppHandle) {
    app.state::<Arc<Engine>>().day_start_opened();
    show_main(&app);
}

/// A page of Settings, from a button in any window. Opening Cairn this way ends the day start too.
#[tauri::command]
// Async, so it runs off the main thread: creating a window from a synchronous command
// deadlocks on Windows, and this one may create one.
async fn open_settings(app: AppHandle, page: settings::Page) {
    // Before the window: a new one asks for it as it starts.
    app.state::<settings::Waiting>().ask(page);
    app.state::<Arc<Engine>>().day_start_opened();
    show_main(&app);
    // One that was open already takes it now.
    let _ = app.emit("settings-page", ());
}

/// For the main window: the page of Settings to show, if one was asked for.
#[tauri::command]
fn take_settings_page(waiting: State<'_, settings::Waiting>) -> Option<settings::Page> {
    waiting.take()
}

#[tauri::command]
fn get_day_start_prefs(engine: State<'_, Arc<Engine>>) -> daystart::Prefs {
    engine.day_start_prefs()
}

#[tauri::command]
fn set_day_start_prefs(engine: State<'_, Arc<Engine>>, prefs: daystart::Prefs) {
    engine.set_day_start_prefs(prefs);
}

#[tauri::command]
fn hide_glance(app: AppHandle) {
    glance::hide(&app);
}

/// Whether the tray panel's item hides Glance, or shows it.
#[tauri::command]
fn glance_in_view(app: AppHandle) -> bool {
    glance::in_view(&app)
}

#[tauri::command]
fn get_glance_prefs(engine: State<'_, Arc<Engine>>) -> glance::Prefs {
    engine.glance_prefs()
}

#[tauri::command]
fn set_glance_prefs(engine: State<'_, Arc<Engine>>, prefs: glance::Prefs) {
    engine.set_glance_prefs(prefs);
    engine.kick(false);
}

#[tauri::command]
fn glance_state(engine: State<'_, Arc<Engine>>) -> Value {
    engine.glance_state()
}

/// "Pause reminders 1h" (minutes) from the tray panel, or Resume (None).
#[tauri::command]
fn pause_reminders(engine: State<'_, Arc<Engine>>, minutes: Option<u64>) {
    engine.pause(minutes);
}

#[tauri::command]
fn fit_tray(app: AppHandle, height: f64) {
    glance::fit_tray(&app, height);
}

#[tauri::command]
fn close_tray(app: AppHandle) {
    glance::close_tray(&app);
}

/// The tray panel's items: Open Cairn, Capture, Journal, Quit.
#[tauri::command]
// Async, so it runs off the main thread: creating a window from a synchronous command
// deadlocks on Windows, and this one may create one.
async fn tray_action(app: AppHandle, action: String) {
    glance::close_tray(&app);
    match action.as_str() {
        "open" => show_main(&app),
        "capture" => capture::open(&app),
        "journal" => journal::open(&app, false),
        "glance" => glance::toggle(&app),
        "quit" => app.exit(0),
        _ => {}
    }
}

#[tauri::command]
fn game_candidates(engine: State<'_, Arc<Engine>>) -> Value {
    engine.game_candidates()
}

#[tauri::command]
fn activity_popup(engine: State<'_, Arc<Engine>>) -> Option<Value> {
    engine.activity_popup()
}

#[tauri::command]
fn answer_break(engine: State<'_, Arc<Engine>>, outcome: String) {
    engine.answer_break(&outcome);
}

#[tauri::command]
fn answer_ask(engine: State<'_, Arc<Engine>>, answer: Option<String>, breaks_during: Option<bool>) {
    engine.answer_ask(answer.as_deref(), breaks_during);
}

#[tauri::command]
fn get_activity_prefs(engine: State<'_, Arc<Engine>>) -> activity::Prefs {
    engine.activity_prefs()
}

#[tauri::command]
fn set_activity_prefs(engine: State<'_, Arc<Engine>>, prefs: activity::Prefs) {
    engine.set_activity_prefs(prefs);
}

#[tauri::command]
fn checkin_context(
    engine: State<'_, Arc<Engine>>,
    for_popup: bool,
    unanswered: Option<Value>,
) -> Option<Value> {
    engine.context(for_popup, unanswered.as_ref())
}

#[tauri::command]
fn logical_today(engine: State<'_, Arc<Engine>>) -> Option<String> {
    engine.logical_today()
}

#[tauri::command]
fn answer_checkin(
    window: WebviewWindow,
    engine: State<'_, Arc<Engine>>,
    body: Value,
    finished: bool,
) -> Result<(), String> {
    // Answered in another window, the popup has nothing left to ask.
    engine.answer(body, finished || window.label() != checkins::POPUP)
}

#[tauri::command]
fn log_basic(engine: State<'_, Arc<Engine>>, id: String, body: Value) {
    engine.log_basic(&id, body);
}

#[tauri::command]
fn fit_popup(engine: State<'_, Arc<Engine>>, height: f64) {
    engine.fit_popup(height);
}

#[tauri::command]
fn dismiss_popup(engine: State<'_, Arc<Engine>>) {
    engine.dismiss_popup();
}

#[tauri::command]
fn focus_popup(engine: State<'_, Arc<Engine>>) {
    engine.focus_popup();
}

/// Settings or basics changed: refetch the schedule now.
#[tauri::command]
fn schedule_changed(engine: State<'_, Arc<Engine>>) {
    engine.kick(true);
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    let launcher = app.autolaunch();
    let result = if enabled {
        launcher.enable()
    } else {
        launcher.disable()
    };
    result.map_err(|e| e.to_string())
}

/// The pages the app opens in the browser: Google sign-in for Calendar (SPEC §4.10), and an
/// event in Google Calendar (Open in Google Calendar, SPEC 4.3). And how to get a Google client.
const GOOGLE_CLIENT_HELP: &str =
    "https://github.com/shray-sharma/cairn/blob/main/docs/google-calendar.md";
const SIGN_IN_PREFIX: &str = "https://accounts.google.com/";
const CALENDAR_PREFIXES: [&str; 2] = [
    "https://www.google.com/calendar/",
    "https://calendar.google.com/",
];

#[tauri::command]
fn open_sign_in(url: String) -> Result<(), String> {
    if !url.starts_with(SIGN_IN_PREFIX) {
        return Err("Not a Google sign-in URL".into());
    }
    if win::open_in_browser(&url) {
        Ok(())
    } else {
        Err("Couldn't open the browser".into())
    }
}

#[tauri::command]
fn open_google_client_help() -> Result<(), String> {
    if win::open_in_browser(GOOGLE_CLIENT_HELP) {
        Ok(())
    } else {
        Err("Couldn't open the browser".into())
    }
}

#[tauri::command]
fn open_calendar_link(url: String) -> Result<(), String> {
    if !CALENDAR_PREFIXES.iter().any(|p| url.starts_with(p)) {
        return Err("Not a Google Calendar link".into());
    }
    if win::open_in_browser(&url) {
        Ok(())
    } else {
        Err("Couldn't open the browser".into())
    }
}

fn main() {
    let context = tauri::generate_context!();
    let mut builder = tauri::Builder::default();
    // It doesn't start without its settings, which only an installer's Cairn has.
    if updates::supported(context.config()) {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    let app = builder
        // A second launch opens the main window of the running instance instead.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app)
        }))
        .plugin(tauri_plugin_clipboard_manager::init())
        // Only the Glance window's place is remembered; it restores itself when created.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(glance::STATE_FLAGS)
                .with_denylist(&["main", "popup", "capture", journal::JOURNAL, glance::TRAY])
                .skip_initial_state(glance::GLANCE)
                .build(),
        )
        .plugin(shortcuts::plugin())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        // Opening Cairn any way (tray, taskbar, the day-start popup) counts as seeing the day.
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(event, tauri::WindowEvent::Focused(true))
                && let Some(engine) = window.app_handle().try_state::<Arc<Engine>>()
            {
                engine.day_start_opened();
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_pairing,
            clear_pairing,
            removal,
            checkin_context,
            logical_today,
            day_start_date,
            day_start_later,
            day_start_done,
            day_start_open,
            open_settings,
            take_settings_page,
            get_day_start_prefs,
            set_day_start_prefs,
            hide_glance,
            glance_in_view,
            get_glance_prefs,
            set_glance_prefs,
            glance_state,
            pause_reminders,
            fit_tray,
            game_candidates,
            close_tray,
            tray_action,
            activity_popup,
            answer_break,
            answer_ask,
            get_activity_prefs,
            set_activity_prefs,
            answer_checkin,
            log_basic,
            fit_popup,
            dismiss_popup,
            focus_popup,
            schedule_changed,
            get_autostart,
            set_autostart,
            open_sign_in,
            open_google_client_help,
            open_calendar_link,
            capture::read_clipboard,
            capture::clipboard_text,
            capture::clipboard_image,
            clipboard::copy_secret,
            clipboard::copy_text,
            capture::close_capture,
            journal::open_journal,
            journal::size_journal,
            journal::show_journal,
            journal::close_journal,
            capture::fit_capture,
            shortcuts::shortcuts,
            shortcuts::record_shortcut,
            shortcuts::set_shortcut,
            backups::suggest_backup_folder,
            backups::pick_backup_folder,
            backups::prepare_backup_folder,
            network::phone_network,
            network::open_network_settings,
            server::server_request,
            server::server_file,
            server::connect_server,
            server::server_on_this_pc,
            server::server_is_away,
            server::server_answers_at,
            google::wait_for_google,
            tailscale::tailscale,
            tailscale::get_tailscale,
            updates::updates,
            updates::check_updates,
            updates::set_update_checks,
            updates::update_later,
            updates::install_update,
            updates::set_unsaved,
        ])
        .setup(|app| {
            pairing::init(&app.config().identifier);
            let icon = app
                .default_window_icon()
                .cloned()
                .ok_or("missing app icon")?;

            // Either click opens Cairn's tray panel; there's no native menu (design system: no
            // native chrome).
            TrayIconBuilder::with_id("main")
                .icon(icon)
                .tooltip(&app.package_info().name)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button_state: MouseButtonState::Up,
                        rect,
                        ..
                    } = event
                    {
                        // The icon's rectangle, in physical pixels (Windows reports those).
                        let p = rect.position.to_physical::<f64>(1.0);
                        let s = rect.size.to_physical::<f64>(1.0);
                        glance::toggle_tray(tray.app_handle(), (p.x, p.y, s.width, s.height));
                    }
                })
                .build(app)?;

            let engine = Engine::new(app.handle());
            // Before any window: the first thing a page asks for is the pairing.
            app.manage(Arc::clone(&engine));
            app.manage(settings::Waiting::default());
            app.manage(updates::Progress::default());
            app.manage(updates::Unsaved::default());
            if engine.glance_prefs().open {
                glance::show(app.handle());
            }
            engine.start_loop();
            glance::make_tray(app.handle());
            capture::watch(app.handle().clone());
            updates::watch(app.handle());
            if !std::env::args().any(|a| a == AUTOSTART_ARG) {
                show_main(app.handle());
            }
            Ok(())
        })
        .build(context)
        .expect("failed to build Cairn");

    app.run(|_app, event| {
        // Closing the last window keeps Cairn in the tray; Quit in the tray menu exits.
        if let RunEvent::ExitRequested {
            code: None, api, ..
        } = event
        {
            api.prevent_exit();
        }
    });
}
