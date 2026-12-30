//! Updates (SPEC 4.16). A Cairn from an installer asks GitHub once a day whether there's a newer
//! one, and installs it when somebody chooses Update. Tauri's updater downloads the installer and
//! checks that it was signed, for that version, with the key this Cairn came with. The installer
//! closes nothing it has to ask about, and opens Cairn again, whichever way it went.
//!
//! A Cairn built in any other way has no address to ask, and shows nothing of this.

use crate::checkins::{Engine, POPUP, now_ms};
use crate::{capture, glance, journal};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tauri_plugin_window_state::AppHandleExt;

/// Told to every window when any of `View` changes.
const CHANGED: &str = "updates-changed";
const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// Later hides the line over the pages this long, like the phone's.
const LATER_MS: u64 = 7 * DAY_MS;
/// Starting with Windows is busy enough.
const FIRST_LOOK: Duration = Duration::from_secs(60);
const LOOK_EVERY: Duration = Duration::from_secs(10 * 60);
/// After GitHub couldn't be reached.
const RETRY_MS: u64 = 60 * 60 * 1000;
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// 55 MB on a slow connection.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(60 * 60);

/// What's kept between starts.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(default)]
pub struct Saved {
    /// Ask once a day.
    daily: bool,
    /// When GitHub last answered (ms).
    checked_at: Option<u64>,
    /// The newest version then, if it was newer than the one that asked.
    found: Option<String>,
    later_until: Option<u64>,
}

impl Default for Saved {
    fn default() -> Self {
        Self {
            daily: true,
            checked_at: None,
            found: None,
            later_until: None,
        }
    }
}

impl Saved {
    fn due(&self, now: u64) -> bool {
        // A clock that was set back counts as a day, too.
        self.daily
            && self
                .checked_at
                .is_none_or(|at| now < at || now - at >= DAY_MS)
    }

    fn answered(&mut self, found: Option<String>, now: u64) {
        self.checked_at = Some(now);
        self.found = found;
    }
}

/// What the windows show (`Updates` in apps/web's desktop.ts).
#[derive(Serialize, PartialEq, Eq, Debug)]
pub struct View {
    version: String,
    daily: bool,
    checked_at: Option<u64>,
    found: Option<String>,
    /// Later was chosen: only Settings still says it.
    later: bool,
    /// Percent of the download; null while there's none.
    progress: Option<u8>,
}

fn view(saved: &Saved, version: &str, progress: Option<u8>, now: u64) -> View {
    View {
        version: version.to_string(),
        daily: saved.daily,
        checked_at: saved.checked_at,
        // It's still remembered on the first start after the update to it.
        found: saved.found.clone().filter(|found| newer(found, version)),
        later: saved
            .later_until
            .is_some_and(|until| now < until && until - now <= LATER_MS),
        progress,
    }
}

/// Cairn's versions are three numbers; anything else is never newer.
fn newer(version: &str, than: &str) -> bool {
    let parts = |v: &str| -> Option<[u64; 3]> {
        let numbers: Result<Vec<u64>, _> = v.split('.').map(str::parse).collect();
        numbers.ok()?.try_into().ok()
    };
    match (parts(version), parts(than)) {
        (Some(version), Some(than)) => version > than,
        _ => false,
    }
}

fn percent(done: u64, total: Option<u64>) -> u8 {
    match total {
        Some(total) if total > 0 => (done.min(total) * 100 / total) as u8,
        _ => 0,
    }
}

/// The download that's under way, if there is one.
#[derive(Default)]
pub struct Progress(Mutex<Option<u8>>);

impl Progress {
    fn get(&self) -> Option<u8> {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether that's a change.
    fn set(&self, next: Option<u8>) -> bool {
        let mut now = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        std::mem::replace(&mut *now, next) != next
    }

    /// False if one is under way already.
    fn start(&self) -> bool {
        let mut now = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let free = now.is_none();
        if free {
            *now = Some(0);
        }
        free
    }
}

/// The windows with something in them that isn't saved yet, as their pages say.
#[derive(Default)]
pub struct Unsaved(Mutex<HashSet<String>>);

impl Unsaved {
    fn set(&self, window: &str, unsaved: bool) {
        let mut windows = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if unsaved {
            windows.insert(window.to_string());
        } else {
            windows.remove(window);
        }
    }

    fn has(&self, window: &str) -> bool {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains(window)
    }
}

/// Whether this Cairn has an address to ask: only one from an installer does.
pub fn supported(config: &tauri::Config) -> bool {
    config.plugins.0.contains_key("updater")
}

fn current(app: &AppHandle) -> Option<View> {
    supported(app.config()).then(|| {
        let saved = app.state::<Arc<Engine>>().updates();
        let version = app.package_info().version.to_string();
        view(&saved, &version, app.state::<Progress>().get(), now_ms())
    })
}

fn change(app: &AppHandle, how: impl FnOnce(&mut Saved)) {
    app.state::<Arc<Engine>>().change_updates(how);
    let _ = app.emit(CHANGED, ());
}

fn progress(app: &AppHandle, next: Option<u8>) {
    if app.state::<Progress>().set(next) {
        let _ = app.emit(CHANGED, ());
    }
}

/// Asks GitHub for the newest version, and remembers the answer.
async fn ask(app: &AppHandle) -> Result<Option<Update>, Error> {
    let leaving = app.clone();
    let updater = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        // In place of Tauri's own clean-up, which can't be taken back when somebody says No to
        // Windows' question: that comes after this.
        .on_before_exit(move || step_aside(&leaving, true))
        .build()?;
    let found = updater.check().await?;
    let version = found.as_ref().map(|update| update.version.clone());
    change(app, |saved| saved.answered(version, now_ms()));
    Ok(found)
}

/// Ready to close, or not after all.
fn step_aside(app: &AppHandle, aside: bool) {
    if aside {
        let _ = app.save_window_state(glance::STATE_FLAGS);
    }
    // Windows keeps the icon of a program that ends without taking it away.
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_visible(!aside);
    }
}

/// Asks once a day, from a thread of its own.
pub fn watch(app: &AppHandle) {
    if !supported(app.config()) {
        return;
    }
    let app = app.clone();
    std::thread::Builder::new()
        .name("updates".into())
        .spawn(move || {
            std::thread::sleep(FIRST_LOOK);
            let mut not_before = 0;
            loop {
                let now = now_ms();
                let busy = app.state::<Progress>().get().is_some();
                let due =
                    !busy && now >= not_before && app.state::<Arc<Engine>>().updates().due(now);
                if due && let Err(e) = tauri::async_runtime::block_on(ask(&app)) {
                    eprintln!("looking for an update: {e}");
                    not_before = now + RETRY_MS;
                }
                std::thread::sleep(LOOK_EVERY);
            }
        })
        .expect("failed to start looking for updates");
}

#[tauri::command]
pub fn updates(app: AppHandle) -> Option<View> {
    current(&app)
}

/// Check now.
#[tauri::command]
pub async fn check_updates(app: AppHandle) -> Result<Option<View>, String> {
    if supported(app.config()) {
        ask(&app).await.map_err(|e| {
            eprintln!("looking for an update: {e}");
            "failed".to_string()
        })?;
    }
    Ok(current(&app))
}

#[tauri::command]
pub fn set_update_checks(app: AppHandle, daily: bool) {
    change(&app, |saved| saved.daily = daily);
}

#[tauri::command]
pub fn update_later(app: AppHandle) {
    change(&app, |saved| saved.later_until = Some(now_ms() + LATER_MS));
}

/// What a window's page has that would be lost if Cairn closed now.
#[tauri::command]
pub fn set_unsaved(window: WebviewWindow, state: State<'_, Unsaved>, unsaved: bool) {
    state.set(window.label(), unsaved);
}

/// Downloads the newest version and starts its installer, which closes Cairn. Only returns if that
/// didn't work, with why: `writing` while the journal, the capture window or a check-in is open, or
/// something in Cairn or Glance isn't saved, because it would be lost; `refused` for No to Windows' question; `failed` for the rest.
#[tauri::command]
pub async fn install_update(app: AppHandle, state: State<'_, Progress>) -> Result<(), String> {
    if !supported(app.config()) {
        return Err("failed".into());
    }
    if writing(&app) {
        return Err("writing".into());
    }
    if !state.start() {
        return Ok(());
    }
    let _ = app.emit(CHANGED, ());
    let result = download_and_install(&app).await;
    progress(&app, None);
    result
}

fn writing(app: &AppHandle) -> bool {
    let unsaved = app.state::<Unsaved>();
    // Hidden, they still have it. One that was closed for good doesn't.
    let typed = ["main", glance::GLANCE]
        .iter()
        .any(|label| unsaved.has(label) && app.get_webview_window(label).is_some());
    typed
        || [capture::CAPTURE, journal::JOURNAL, POPUP]
            .iter()
            .any(|label| {
                app.get_webview_window(label)
                    .is_some_and(|window| window.is_visible().unwrap_or(false))
            })
}

async fn download_and_install(app: &AppHandle) -> Result<(), String> {
    let failed = |e: Error| {
        eprintln!("update: {e}");
        "failed".to_string()
    };
    // Asked again, so it's the newest one and not the one found a week ago.
    let Some(mut update) = ask(app).await.map_err(failed)? else {
        return Ok(());
    };
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    let mut done = 0;
    let installer = update
        .download(
            |bytes, total| {
                done += bytes as u64;
                progress(app, Some(percent(done, total)));
            },
            || {},
        )
        .await
        .map_err(failed)?;
    // It took a while: something may have been opened since.
    if writing(app) {
        return Err("writing".into());
    }
    // Doesn't return when it works.
    let result = update.install(installer);
    step_aside(app, false);
    result.map_err(|e| match e {
        Error::Io(e) if e.kind() == std::io::ErrorKind::PermissionDenied => "refused".to_string(),
        e => failed(e),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    const NOW: u64 = 1_800_000_000_000;

    #[test]
    fn asks_once_a_day_unless_told_not_to() {
        let mut saved = Saved::default();
        assert!(saved.due(NOW));
        saved.answered(None, NOW);
        assert!(!saved.due(NOW + DAY_MS - 1));
        assert!(saved.due(NOW + DAY_MS));
        assert!(saved.due(NOW - 1), "the clock was set back");
        saved.daily = false;
        assert!(!saved.due(NOW + 2 * DAY_MS));
    }

    #[test]
    fn knows_which_windows_have_something_unsaved() {
        let unsaved = Unsaved::default();
        unsaved.set("main", true);
        unsaved.set("main", true);
        assert!(unsaved.has("main") && !unsaved.has("glance"));
        unsaved.set("main", false);
        assert!(!unsaved.has("main"));
    }

    #[test]
    fn a_state_from_before_updates_asks() {
        assert_eq!(from_value::<Saved>(json!({})).unwrap(), Saved::default());
    }

    #[test]
    fn compares_numbers() {
        assert!(newer("1.10.0", "1.9.9"));
        assert!(newer("2.0.0", "1.99.99"));
        for not in ["1.9.9", "1.9.8", "1.10", "1.10.0-beta", "", "1.10.0.1", "x"] {
            assert!(!newer(not, "1.9.9"), "{not}");
        }
    }

    #[test]
    fn says_nothing_of_the_version_that_runs() {
        let mut saved = Saved::default();
        saved.answered(Some("1.6.0".into()), NOW);
        assert_eq!(
            view(&saved, "1.5.1", None, NOW).found.as_deref(),
            Some("1.6.0")
        );
        assert_eq!(view(&saved, "1.6.0", None, NOW).found, None);
    }

    #[test]
    fn later_is_a_week() {
        let mut saved = Saved::default();
        assert!(!view(&saved, "1.5.1", None, NOW).later);
        saved.later_until = Some(NOW + LATER_MS);
        assert!(view(&saved, "1.5.1", None, NOW).later);
        assert!(!view(&saved, "1.5.1", None, NOW + LATER_MS).later);
        // The clock was years ahead when it was chosen.
        assert!(!view(&saved, "1.5.1", None, NOW - 1).later);
    }

    #[test]
    fn one_download_at_a_time() {
        let progress = Progress::default();
        assert!(progress.start());
        assert!(!progress.start());
        assert!(progress.set(Some(40)));
        assert!(!progress.set(Some(40)));
        progress.set(None);
        assert!(progress.start());
    }

    #[test]
    fn percent_of_what_is_known() {
        assert_eq!(percent(50, Some(200)), 25);
        assert_eq!(percent(300, Some(200)), 100);
        assert_eq!(percent(300, None), 0);
        assert_eq!(percent(300, Some(0)), 0);
    }

    #[test]
    fn only_an_installed_cairn_asks() {
        let config = |plugins| -> tauri::Config {
            from_value(json!({ "identifier": "app.cairn.test", "plugins": plugins })).unwrap()
        };
        assert!(!supported(&config(json!({}))));
        assert!(supported(&config(json!({ "updater": { "pubkey": "" } }))));
    }
}
