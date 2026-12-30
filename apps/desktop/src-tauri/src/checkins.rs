//! Check-ins on the desktop (SPEC 4.4): a background loop that follows the server's schedule,
//! claims due check-ins while you're at the PC, shows them in a small popup, hands them to the
//! phone after 10 min idle, and sends answers through an offline queue. The schedule is fetched
//! every few minutes and after every change, another device's too.

use crate::activity::{self, Ask, Effect, Game, Observation};
use crate::api::{Answer, ApiError, Client};
use crate::connect;
use crate::daystart::{self, Prefs};
use crate::glance;
use crate::pairing::{self, Pairing};
use crate::shortcuts;
use crate::store::{self, Phase, QueuedOp, SlotState, State, Store};
use crate::tokens;
use crate::updates;
use crate::win;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::image::Image;
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::window::Color;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_autostart::ManagerExt;

/// Claim only if there was input this recently.
const ACTIVE_MS: u64 = 5 * 60_000;
/// Hand an unanswered check-in to the phone after this much idle time.
const RELEASE_IDLE_MS: u64 = 10 * 60_000;
const TICK: Duration = Duration::from_secs(15);
const SCHEDULE_MAX_AGE: Duration = Duration::from_secs(10 * 60);
/// After another device's change, the ones right behind it (a phone's queue) are shown together.
const CHANGES_SETTLE: Duration = Duration::from_millis(300);
/// Connecting by itself: the server may still be starting, so for this long it's tried again
/// quickly. After that, once per tick.
const CONNECT_QUICK: Duration = Duration::from_secs(9);
const CONNECT_PAUSE: Duration = Duration::from_millis(500);
/// How long the windows wait for that before they show the pairing form.
const CONNECT_WAIT: Duration = Duration::from_secs(11);
pub const POPUP: &str = "popup";
/// Popup keys for breaks are `break|<id>`; game questions use [`ask_key`].
const BREAK: &str = "break";
const POPUP_WIDTH: f64 = 360.0;
const POPUP_MARGIN: f64 = 16.0;
/// Popup keys for the day start are `day_start|<logical date>`; check-ins use `slot|date`.
const DAY_START: &str = "day_start";

const TRAY_IDLE: Image<'_> = tauri::include_image!("icons/tray/idle.png");
const TRAY_PENDING: Image<'_> = tauri::include_image!("icons/tray/pending.png");
const TRAY_ATTENTION: Image<'_> = tauri::include_image!("icons/tray/attention.png");

struct Inner {
    state: State,
    schedule: Option<Value>,
    fetched_at: Option<Instant>,
    /// Set by commands to make the loop run now (and refetch the schedule).
    kicked: bool,
    refetch: bool,
    /// The slot key the popup shows.
    popup_key: Option<String>,
    /// The popup waits out of sight, as it was left, behind a game, a full-screen app or a pause.
    popup_hidden: bool,
    /// The server's self-checks (SPEC §6), refreshed with the schedule. Their messages.
    alerts: Vec<String>,
    /// What the tray shows now: icon (pending, attention) and tooltip.
    tray: Option<(bool, bool, String)>,
    /// The last `GET /api/today`, for the tray's tooltip and panel.
    today: Option<Value>,
    /// The last schedule fetch failed for lack of a connection (the Glance window says so).
    offline: bool,
    /// What was waiting at the last tick (a check-in, break or question), so windows that show
    /// it inline hear when that changes.
    waiting: Option<String>,
}

impl Inner {
    fn new(state: State, schedule: Option<Value>) -> Self {
        Self {
            state,
            schedule,
            fetched_at: None,
            kicked: false,
            refetch: false,
            popup_key: None,
            popup_hidden: false,
            alerts: Vec::new(),
            tray: None,
            today: None,
            offline: false,
            waiting: None,
        }
    }

    /// Drops what the server said, once this PC isn't paired. Whether there was anything.
    fn forget_server(&mut self) -> bool {
        self.alerts.clear();
        self.today = None;
        self.offline = false;
        self.fetched_at = None;
        let any = self.schedule.is_some() || !self.state.slots.is_empty();
        self.schedule = None;
        self.state.slots.clear();
        self.state.games.clear();
        any
    }
}

pub struct Engine {
    app: AppHandle,
    store: Store,
    client: Client,
    inner: Mutex<Inner>,
    wake: Condvar,
    op_seq: Mutex<u64>,
    /// The file the installer leaves to connect with (connect.rs).
    connect_file: Option<PathBuf>,
    /// Connecting with it has been tried since this PC was last without a pairing.
    /// Never taken while holding `inner`.
    connect_tried: Mutex<bool>,
    connect_done: Condvar,
    /// Nothing was saved here before this start, and it hasn't been paired since.
    first_run: AtomicBool,
}

impl Engine {
    /// The engine, idle until `start_loop`: the caller shows the Glance window first, so the
    /// first pass already knows the day start is covered (SPEC 4.9d).
    pub fn new(app: &AppHandle) -> Arc<Self> {
        let data = app.path().app_data_dir().expect("no app data folder");
        let store = Store::new(&data);
        let first_run = !store.has_state();
        let inner = Inner::new(store.state(), store.schedule());
        Arc::new(Self {
            app: app.clone(),
            store,
            client: Client::new(),
            inner: Mutex::new(inner),
            wake: Condvar::new(),
            op_seq: Mutex::new(0),
            connect_file: connect::file(&app.package_info().name),
            connect_tried: Mutex::new(false),
            connect_done: Condvar::new(),
            first_run: AtomicBool::new(first_run),
        })
    }

    pub fn start_loop(self: &Arc<Self>) {
        let looped = Arc::clone(self);
        std::thread::Builder::new()
            .name("checkins".into())
            .spawn(move || looped.run())
            .expect("failed to start the check-in loop");
        let watching = Arc::clone(self);
        std::thread::Builder::new()
            .name("changes".into())
            .spawn(move || watching.watch_changes())
            .expect("failed to start watching for changes");
    }

    /// Follows other devices' changes, so the windows reload at once and not at their next poll
    /// (SPEC 4.9). After an error everything is reloaded once: anything may have changed. It's
    /// also how this PC hears at once that it was removed.
    fn watch_changes(&self) {
        let mut since = String::new();
        loop {
            let answer = pairing::load_saved().map(|p| (self.client.changes(&p, &since), p));
            match answer {
                Some((Ok(answer), _)) => {
                    since = answer["version"].as_str().unwrap_or_default().to_string();
                    if answer["changed"].as_bool().unwrap_or(false) {
                        self.kick(true);
                        let _ = self.app.emit("data-changed", ());
                        std::thread::sleep(CHANGES_SETTLE);
                    }
                    continue;
                }
                Some((Err(e), pairing)) if e.removed() => self.sign_out(&pairing),
                _ => {}
            }
            since.clear();
            std::thread::sleep(TICK);
        }
    }

    // ---- The pairing ----

    /// Paired, for the first time or again. What's still queued goes to this server.
    pub fn pair(&self, pairing: &Pairing) -> Result<(), String> {
        pairing::save(pairing)?;
        self.first_run.store(false, Ordering::Relaxed);
        self.pairing_changed(None);
        Ok(())
    }

    /// Connects this PC to a server on another machine. An error is for the form (server.rs).
    pub fn connect_to(
        &self,
        server_url: &str,
        certificate: Option<String>,
        code: &str,
    ) -> Result<(), String> {
        let name = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "PC".into());
        let pairing = self
            .client
            .connect(server_url, certificate, code, &name)
            .map_err(|e| match e.status {
                0 if !matches!(&*e.code, "wrong_certificate" | "short_code") => {
                    eprintln!("connect: {}", e.code);
                    "unreachable".into()
                }
                _ => e.code,
            })?;
        let first_run = self.first_run.load(Ordering::Relaxed);
        self.pair(&pairing)?;
        self.start_with_windows(first_run);
        Ok(())
    }

    /// Once: whoever turns it off keeps it off, also after another install.
    fn start_with_windows(&self, first_run: bool) {
        // Not a build from the repo: that would start instead of the installed one.
        if first_run
            && !cfg!(debug_assertions)
            && let Err(e) = self.app.autolaunch().enable()
        {
            eprintln!("autostart: {e}");
        }
    }

    /// A request for a window, or for the browser that Google sent back (google.rs).
    pub fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<String>,
        timeout: Duration,
    ) -> Result<Answer, String> {
        let pairing = pairing::load()?.ok_or("not connected")?;
        self.client
            .ask(&pairing, method, path, body, timeout)
            .map_err(|e| e.code)
    }

    pub fn is_away(&self) -> bool {
        self.client.is_away()
    }

    /// Whether the server answers at `url` too.
    pub fn answers_at(&self, url: &str) -> Result<bool, String> {
        let pairing = pairing::load()?.ok_or("not connected")?;
        self.client.answers_at(&pairing, url).map_err(|e| e.code)
    }

    /// Connects with the file the installer left, if there is one (connect.rs). Only the loop
    /// calls it, while there's no pairing.
    fn connect(&self) {
        let quick = !*self.connect_tried();
        if let Some(path) = &self.connect_file {
            let started = Instant::now();
            let found = connect::pair(
                path,
                |url, body| self.client.pair(url, body),
                || {
                    let again = quick && started.elapsed() < CONNECT_QUICK;
                    if again {
                        std::thread::sleep(CONNECT_PAUSE);
                    }
                    again
                },
            );
            // Paired in the form meanwhile, that one stays. So does one that can't be read.
            if let Some(pairing) = found
                && matches!(pairing::load(), Ok(None))
            {
                let first_run = self.first_run.load(Ordering::Relaxed);
                match self.pair(&pairing) {
                    Ok(()) => {
                        connect::delete(path);
                        self.start_with_windows(first_run);
                    }
                    Err(e) => eprintln!("connect: {e}"),
                }
            }
        }
        *self.connect_tried() = true;
        self.connect_done.notify_all();
    }

    fn connect_tried(&self) -> MutexGuard<'_, bool> {
        self.connect_tried
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The saved pairing, for the windows. Without one but with the installer's file, it first
    /// waits for the loop to try that, so the pairing form doesn't flash by. Blocks.
    pub fn load_pairing(&self) -> Result<Option<Pairing>, String> {
        // The file first: it's deleted only once the pairing is saved.
        let file = self.connect_file.as_deref().is_some_and(connect::waiting);
        let saved = pairing::load()?;
        if saved.is_some() || !file {
            return Ok(saved);
        }
        let tried = self.connect_tried();
        drop(
            self.connect_done
                .wait_timeout_while(tried, CONNECT_WAIT, |tried| !*tried),
        );
        pairing::load()
    }

    /// Unpair: forgets the server and all it said, and what it hasn't been sent.
    pub fn unpair(&self) -> Result<(), String> {
        // Or an unused one from the installer would connect it again at once.
        if let Some(path) = &self.connect_file {
            connect::delete(path);
        }
        pairing::clear()?;
        {
            let _guard = self.lock();
            self.store.save_queue(&[]);
        }
        self.pairing_changed(None);
        Ok(())
    }

    /// The server said this PC was removed (SPEC 4.13). What's queued stays: it's sent once the PC
    /// is paired again.
    fn sign_out(&self, used: &Pairing) {
        // Unpaired or paired again since that request: its answer isn't about now.
        if pairing::load_saved().is_none_or(|now| now.token != used.token) {
            return;
        }
        // Held until all is told, so the loop can't connect again halfway.
        let mut tried = self.connect_tried();
        *tried = false;
        match pairing::clear() {
            Ok(()) => self.pairing_changed(Some(used.server_url.clone())),
            Err(e) => eprintln!("sign out: {e}"),
        }
    }

    /// Tells the windows, and the loop, which drops what the last server said.
    fn pairing_changed(&self, removed_from: Option<String>) {
        {
            let mut inner = self.lock();
            inner.state.removed_from = removed_from;
            self.store.save_state(&inner.state);
        }
        let _ = self.app.emit("pairing-changed", ());
        self.kick(true);
    }

    /// Where this PC was removed from, and whether something still waits to be sent. None unless
    /// it was removed and hasn't been paired since.
    pub fn removal(&self) -> Option<Value> {
        let inner = self.lock();
        let server_url = inner.state.removed_from.as_ref()?;
        Some(json!({ "server_url": server_url, "unsent": !self.store.queue().is_empty() }))
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Runs the loop now; `refetch` also refreshes the schedule (settings or basics changed).
    pub fn kick(&self, refetch: bool) {
        let mut inner = self.lock();
        inner.kicked = true;
        inner.refetch |= refetch;
        self.wake.notify_all();
    }

    fn run(&self) {
        loop {
            self.tick();
            let inner = self.lock();
            let (mut inner, _) = self
                .wake
                .wait_timeout_while(inner, TICK, |i| !i.kicked)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            inner.kicked = false;
        }
    }

    fn tick(&self) {
        let Some(pairing) = pairing::load_saved() else {
            self.close_popup();
            {
                // Here and not where it's unpaired: a request under way then would bring it back.
                let mut inner = self.lock();
                if inner.forget_server() {
                    self.store.delete_schedule();
                    self.store.save_state(&inner.state);
                    drop(inner);
                    self.changed();
                }
            }
            self.set_tray(false, false);
            self.connect();
            return;
        };
        self.flush_queue(&pairing);
        self.refresh_schedule(&pairing);
        self.run_slots(&pairing);
        let on_top = self.lock().state.glance_prefs.on_top;
        let in_game = win::busy() || activity::PLAYING.load(Ordering::Relaxed);
        glance::apply_on_top(&self.app, on_top, in_game);
        glance::save_if_moved(&self.app);
    }

    fn refresh_schedule(&self, pairing: &Pairing) {
        let due = {
            let inner = self.lock();
            inner.refetch
                || inner
                    .fetched_at
                    .is_none_or(|t| t.elapsed() > SCHEDULE_MAX_AGE)
        };
        if !due {
            return;
        }
        match self.client.get(pairing, "/api/schedule") {
            Ok(schedule) => {
                self.store.save_schedule(&schedule);
                let mut inner = self.lock();
                if drop_turned_off(&mut inner.state.slots, &schedule) {
                    self.store.save_state(&inner.state);
                }
                inner.schedule = Some(schedule);
                inner.fetched_at = Some(Instant::now());
                inner.refetch = false;
                inner.offline = false;
                drop(inner);
                self.refresh_alerts(pairing);
                self.refresh_games(pairing);
                self.refresh_today(pairing);
                self.client.learn(pairing);
            }
            Err(e) => {
                // Offline: keep using the cached schedule, try again next tick.
                if e.transient() {
                    self.lock().offline = true;
                } else {
                    eprintln!("schedule: {} {}", e.status, e.code);
                }
            }
        }
    }

    /// Today's picks and events, as often as the schedule (and when the UI changes them), for the
    /// tray's tooltip.
    fn refresh_today(&self, pairing: &Pairing) {
        if let Ok(today) = self.client.get(pairing, "/api/today") {
            self.lock().today = Some(today);
        }
    }

    /// The game list, as often as the schedule. Offline, the saved list stays.
    fn refresh_games(&self, pairing: &Pairing) {
        match self.client.get(pairing, "/api/games") {
            Ok(body) => {
                let games: Vec<Game> = body["games"]
                    .as_array()
                    .map(|list| list.iter().filter_map(Game::from_api).collect())
                    .unwrap_or_default();
                let mut inner = self.lock();
                if inner.state.games != games {
                    inner.state.games = games;
                    self.store.save_state(&inner.state);
                }
            }
            Err(e) => {
                if !e.transient() {
                    eprintln!("games: {} {}", e.status, e.code);
                }
            }
        }
    }

    /// Alerts are checked as often as the schedule. Offline, the last ones stay.
    fn refresh_alerts(&self, pairing: &Pairing) {
        match self.client.get(pairing, "/api/alerts") {
            Ok(body) => {
                let alerts = alert_messages(&body);
                self.lock().alerts = alerts;
            }
            Err(e) => {
                if !e.transient() {
                    eprintln!("alerts: {} {}", e.status, e.code);
                }
            }
        }
    }

    fn run_slots(&self, pairing: &Pairing) {
        let now = now_ms();
        let idle = win::idle_ms();
        // A listed game in a borderless window holds popups back too (last tick's reading).
        let busy = win::busy() || activity::PLAYING.load(Ordering::Relaxed);
        let (schedule, today) = {
            let inner = self.lock();
            let Some(schedule) = inner.schedule.clone() else {
                drop(inner);
                self.set_tray(false, false);
                return;
            };
            let today = schedule["today"]["logical_date"]
                .as_str()
                .unwrap_or_default()
                .to_string();
            (schedule, today)
        };
        let on = schedule["checkins_on"].as_bool().unwrap_or(false);
        let slots = schedule["slots"].as_array().cloned().unwrap_or_default();

        let mut open: Option<String> = None;
        for slot in slots.iter().filter(|_| on) {
            let (Some(name), Some(date)) = (slot["slot"].as_str(), slot["logical_date"].as_str())
            else {
                continue;
            };
            let (Some(at), Some(expires)) = (
                slot["at"].as_str().and_then(parse_ms),
                slot["expires_at"].as_str().and_then(parse_ms),
            ) else {
                continue;
            };
            if now < at || now >= expires {
                continue;
            }
            let key = store::key(name, date);
            let phase = self.lock().state.slots.get(&key).map(|s| s.phase);
            match phase {
                None if idle < ACTIVE_MS && !busy => {
                    if let Some(next) = self.claim(pairing, slot, name, date) {
                        let shown = next.phase == Phase::Shown;
                        self.set_slot(&key, next);
                        if shown {
                            open = Some(key);
                        }
                    }
                }
                Some(Phase::Shown) if idle >= RELEASE_IDLE_MS => self.release(pairing, &key),
                Some(Phase::Shown) => open = Some(key),
                // The popup stays open after the first 2am answer, for the follow-up.
                Some(Phase::Answered) if self.lock().popup_key.as_deref() == Some(key.as_str()) => {
                    open = Some(key);
                }
                _ => {}
            }
        }
        // The check-in on screen can stay past its window: closing it mid-answer loses the answer,
        // and a late one still counts (it replaces `expired`).
        if open.is_none() {
            let inner = self.lock();
            open = inner.popup_key.clone().filter(|k| {
                inner
                    .state
                    .slots
                    .get(k)
                    .is_some_and(|s| outlives_window(s.phase, idle))
            });
        }

        // "Pause reminders 1h": check-ins still wait in the tray and the Glance window, but nothing
        // pops up and breaks hold.
        let paused = self.paused_until().is_some();

        // Breaks, sessions and screen time (SPEC 4.6). A check-in goes first; then a break, a
        // question about a game, and the day start.
        // `over_game`: a break for a game that lets them through.
        let mut over_game = false;
        if let Some((key, over)) =
            self.activity_step(now, idle, busy, &schedule, open.is_none() && !paused)
        {
            open = Some(key);
            over_game = over;
        }

        // Nothing to answer: maybe the day start (SPEC 4.9d).
        if open.is_none() && !today.is_empty() {
            open = self.day_start_step(now, idle, busy || paused, &today);
        }

        let pending = open
            .as_ref()
            .is_some_and(|k| self.phase(k) == Some(Phase::Shown));
        let break_due = self
            .lock()
            .state
            .activity
            .reminder
            .as_ref()
            .is_some_and(|r| r.delivered_at.is_some());
        self.set_tray(pending, break_due);
        let announce = {
            let mut inner = self.lock();
            let changed = inner.waiting != open;
            inner.waiting.clone_from(&open);
            changed
        };
        if announce {
            self.changed();
        }
        // Everything pops up even while the Glance window shows it: it may be covered or not looked
        // at (owner's calls, 2026-12-13 and 2026-12-23). Check-ins and breaks are answered in either.
        match open {
            Some(key) if (!busy || over_game) && !paused => self.open_popup(&key),
            // A full-screen game or app: keep the tray dot, hold the popup back. A check-in is
            // only hidden, so a note half written is still there afterwards.
            Some(key) if self.phase(&key).is_some() => self.hide_popup(),
            _ => self.close_popup(),
        }
        self.prune(&today);
    }

    fn phase(&self, key: &str) -> Option<Phase> {
        self.lock().state.slots.get(key).map(|s| s.phase)
    }

    fn set_slot(&self, key: &str, next: SlotState) {
        let mut inner = self.lock();
        inner.state.slots.insert(key.to_string(), next);
        self.store.save_state(&inner.state);
    }

    /// Asks the server for the check-in. None: not created yet (clock skew), try next tick.
    fn claim(&self, pairing: &Pairing, entry: &Value, slot: &str, date: &str) -> Option<SlotState> {
        let body = json!({ "slot": slot, "logical_date": date });
        let state = |phase, checkin_id| SlotState {
            phase,
            checkin_id,
            answer_id: None,
            offline: false,
            slot: Some(entry.clone()),
        };
        match self.client.post(pairing, "/api/checkins/claim", &body) {
            Ok(res) => {
                let claimed = res["claimed"].as_bool() == Some(true);
                let id = res["checkin"]["id"].as_str().map(str::to_string);
                Some(state(if claimed { Phase::Shown } else { Phase::Done }, id))
            }
            // Offline: show it anyway and send the answer later, as the phone does (SPEC 4.4).
            Err(e) if e.transient() => {
                eprintln!("claim {slot} {date}: unreachable, showing it anyway");
                Some(SlotState {
                    offline: true,
                    ..state(Phase::Shown, None)
                })
            }
            Err(e) if e.code == "not_due" || e.removed() => None,
            Err(ApiError { status, code }) => {
                eprintln!("claim {slot} {date}: {status} {code}");
                Some(state(Phase::Done, None))
            }
        }
    }

    fn release(&self, pairing: &Pairing, key: &str) {
        let id = self
            .lock()
            .state
            .slots
            .get(key)
            .and_then(|s| s.checkin_id.clone());
        if let Some(id) = id {
            let path = format!("/api/checkins/{id}/release");
            if let Err(e) = self.client.post(pairing, &path, &json!({})) {
                // Couldn't hand it off; keep showing it and try again next tick.
                if e.transient() {
                    return;
                }
                eprintln!("release: {} {}", e.status, e.code);
            }
        }
        if let Some(state) = self.lock().state.slots.get_mut(key) {
            state.phase = Phase::Done;
        }
        let inner = self.lock();
        self.store.save_state(&inner.state);
        drop(inner);
        self.close_popup();
        self.changed();
    }

    /// Drops state for logical days before today: all of their slots have expired.
    fn prune(&self, today: &str) {
        if today.is_empty() {
            return;
        }
        let mut inner = self.lock();
        let before = inner.state.slots.len();
        inner
            .state
            .slots
            .retain(|key, _| key.rsplit('|').next().is_some_and(|d| d >= today));
        if inner.state.slots.len() != before {
            self.store.save_state(&inner.state);
        }
    }

    fn flush_queue(&self, pairing: &Pairing) {
        let queue = self.store.queue();
        if queue.is_empty() {
            return;
        }
        let mut sent = 0;
        for op in &queue {
            let result = if op.method == "PUT" {
                self.client.put(pairing, &op.path, &op.body)
            } else {
                self.client.post(pairing, &op.path, &op.body)
            };
            match result {
                Err(e) if e.transient() || e.status == 401 => break,
                // Rejected for good (e.g. a basic that no longer exists): drop it, keep going.
                Err(e) => eprintln!("dropped queued {}: {} {}", op.path, e.status, e.code),
                Ok(_) => {}
            }
            sent += 1;
        }
        // Ops queued while flushing were appended after the ones sent.
        let _guard = self.lock();
        let rest: Vec<QueuedOp> = self.store.queue().into_iter().skip(sent).collect();
        self.store.save_queue(&rest);
        drop(_guard);
        if sent > 0 {
            // The server's view (today's basics, answered check-ins) changed.
            self.lock().refetch = true;
        }
    }

    fn enqueue(&self, method: &str, path: String, body: Value) {
        let id = {
            let mut seq = self
                .op_seq
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            *seq += 1;
            format!("{}-{}", now_ms(), *seq)
        };
        let _guard = self.lock();
        let mut queue = self.store.queue();
        queue.push(QueuedOp {
            id,
            method: method.to_string(),
            path,
            body,
        });
        self.store.save_queue(&queue);
    }

    fn changed(&self) {
        let _ = self.app.emit("checkin-changed", ());
    }

    /// A waiting check-in wins the dot; a break that's due or an alert shows in the attention
    /// color. The tooltip says what's waiting, or else what's next today (SPEC 4.9).
    fn set_tray(&self, pending: bool, break_due: bool) {
        let name = &self.app.package_info().name;
        let (attention, tooltip) = {
            let inner = self.lock();
            let alert = inner.alerts.first().cloned();
            let attention = break_due || alert.is_some();
            let tooltip = if pending {
                format!("{name} · check-in waiting")
            } else if break_due {
                format!("{name} · time to stand up")
            } else if let Some(message) = alert {
                format!("{name} · {message}")
            } else {
                match inner.today.as_ref().map(|t| tray_summary(t, now_ms())) {
                    Some(summary) if !summary.is_empty() => format!("{name} · {summary}"),
                    _ => name.clone(),
                }
            };
            (attention, tooltip)
        };
        let next = (pending, attention, tooltip.clone());
        {
            let mut inner = self.lock();
            if inner.tray.as_ref() == Some(&next) {
                return;
            }
            inner.tray = Some(next);
        }
        let Some(tray) = self.app.tray_by_id("main") else {
            return;
        };
        let icon = match (pending, attention) {
            (true, _) => TRAY_PENDING,
            (false, true) => TRAY_ATTENTION,
            (false, false) => TRAY_IDLE,
        };
        let _ = tray.set_icon(Some(icon));
        let _ = tray.set_tooltip(Some(tooltip));
    }

    fn open_popup(&self, key: &str) {
        let (same, hidden) = {
            let mut inner = self.lock();
            let same = inner.popup_key.as_deref() == Some(key);
            inner.popup_key = Some(key.to_string());
            (same, std::mem::take(&mut inner.popup_hidden))
        };
        if let Some(window) = self.app.get_webview_window(POPUP) {
            if hidden && let Ok(hwnd) = window.hwnd() {
                win::set_shown(hwnd.0, true);
            }
            if same {
                return;
            }
        }
        if let Some(existing) = self.app.get_webview_window(POPUP) {
            // A different slot is due: the popup reloads its content.
            let _ = existing.emit("checkin-changed", ());
            return;
        }
        let late = key.starts_with("late_night|");
        let height = if late { 200.0 } else { 240.0 };
        let title = if key.starts_with("day_start|") {
            "Cairn · today"
        } else if key.starts_with("break|") {
            "Cairn · break"
        } else if key.starts_with("ask|") {
            "Cairn"
        } else {
            "Cairn check-in"
        };
        let (x, y) = self.popup_position(height).unwrap_or((0.0, 0.0));
        let built =
            WebviewWindowBuilder::new(&self.app, POPUP, WebviewUrl::App("index.html#popup".into()))
                .title(title)
                .initialization_script(win::clock_script())
                .inner_size(POPUP_WIDTH, height)
                .position(x, y)
                .decorations(false)
                .resizable(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .shadow(true)
                // Never take focus, even when clicked (WS_EX_NOACTIVATE): you keep typing or
                // playing in whatever window you were in.
                .focused(false)
                .focusable(false)
                // The check-in note's mic (SPEC 4.9a). The popup only ever shows Cairn's own page.
                .on_permission_request(|_, kind| match kind {
                    PermissionKind::Microphone => PermissionResponse::Allow,
                    _ => PermissionResponse::Default,
                })
                // Hidden until the page has measured itself (fit_popup), on the token color so
                // there's no white flash.
                .visible(false)
                .background_color(color(if late {
                    tokens::NIGHT_SURFACE
                } else {
                    tokens::SURFACE
                }))
                .build();
        if let Err(e) = built {
            eprintln!("popup: {e}");
        }
    }

    /// Takes the popup off the screen without losing what's in it; `open_popup` brings it back.
    fn hide_popup(&self) {
        let Some(window) = self.app.get_webview_window(POPUP) else {
            return;
        };
        if std::mem::replace(&mut self.lock().popup_hidden, true) {
            return;
        }
        // The page stops a recording: nothing should listen while it can't be seen.
        let _ = window.emit("popup-hidden", ());
        if let Ok(hwnd) = window.hwnd() {
            win::set_shown(hwnd.0, false);
        }
    }

    fn close_popup(&self) {
        {
            let mut inner = self.lock();
            inner.popup_key = None;
            inner.popup_hidden = false;
        }
        if let Some(window) = self.app.get_webview_window(POPUP) {
            let _ = window.destroy();
        }
    }

    /// Bottom-right of the primary monitor's work area, 16 px from the edges, in logical pixels.
    fn popup_position(&self, height: f64) -> Option<(f64, f64)> {
        let monitor = self.app.primary_monitor().ok()??;
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        let right = f64::from(area.position.x) + f64::from(area.size.width);
        let bottom = f64::from(area.position.y) + f64::from(area.size.height);
        Some((
            right / scale - POPUP_WIDTH - POPUP_MARGIN,
            bottom / scale - height - POPUP_MARGIN,
        ))
    }

    /// The tallest a popup can be with its margin above and below it; the page scrolls past that.
    fn popup_max_height(&self) -> Option<f64> {
        let monitor = self.app.primary_monitor().ok()??;
        let area = monitor.work_area();
        Some(f64::from(area.size.height) / monitor.scale_factor() - 2.0 * POPUP_MARGIN)
    }

    // ---- Commands from the web UI ----

    /// The check-in the popup (or the main window) should show, with the cached schedule.
    /// Today's logical date from the last schedule (refetched at least every 10 min), for clients
    /// that need "today" without doing the day-boundary math themselves.
    pub fn logical_today(&self) -> Option<String> {
        let inner = self.lock();
        let date = inner.schedule.as_ref()?["today"]["logical_date"].as_str()?;
        Some(date.to_string())
    }

    ///
    /// `unanswered` is the server's latest unanswered check-in (`GET /api/today`), which a window
    /// can offer when nothing is waiting here: one that was missed, or went to the phone.
    pub fn context(&self, for_popup: bool, unanswered: Option<&Value>) -> Option<Value> {
        let inner = self.lock();
        let schedule = inner.schedule.as_ref()?;
        let slots = &inner.state.slots;
        let popup_key = inner.popup_key.as_deref();
        let (key, entry) = if for_popup {
            let key = popup_key?;
            (key.to_string(), slot_entry(key, slots.get(key)?, schedule)?)
        } else {
            inline_slot(slots, schedule, popup_key, unanswered, now_ms())?
        };
        let answered = slots.get(&key).is_some_and(|s| s.phase == Phase::Answered);
        let today = schedule["today"].clone();
        let basics = schedule["basics"].clone();
        let reasons = schedule["late_night_reasons"].clone();
        drop(inner);
        Some(json!({
            "slot": entry,
            "answered": answered,
            "basics": basics,
            "late_night_reasons": reasons,
            "today": today,
            "game": self.watched_game(),
        }))
    }

    /// Queues an answer the UI built (an AnswerRequest). Every answer for a slot reuses the first
    /// answer id, so the server updates one answer. `close` closes the popup if it shows this
    /// check-in.
    pub fn answer(&self, mut body: Value, close: bool) -> Result<(), String> {
        let slot = body["slot"].as_str().ok_or("missing slot")?.to_string();
        let date = body["logical_date"]
            .as_str()
            .ok_or("missing logical_date")?
            .to_string();
        let key = store::key(&slot, &date);
        {
            let mut inner = self.lock();
            let entry = inner.state.slots.entry(key.clone()).or_insert(SlotState {
                phase: Phase::Answered,
                checkin_id: None,
                answer_id: None,
                offline: false,
                slot: None,
            });
            match &entry.answer_id {
                Some(id) => body["answer_id"] = json!(id),
                None => entry.answer_id = body["answer_id"].as_str().map(str::to_string),
            }
            entry.phase = Phase::Answered;
            self.store.save_state(&inner.state);
        }
        self.enqueue("POST", "/api/checkins/answer".into(), body);
        if close && self.lock().popup_key.as_deref() == Some(key.as_str()) {
            self.close_popup();
        }
        self.changed();
        self.kick(false);
        Ok(())
    }

    /// Queues a basic tick (a BasicLogRequest).
    pub fn log_basic(&self, id: &str, body: Value) {
        self.enqueue("PUT", format!("/api/basics/{id}/log"), body);
        self.kick(false);
    }

    /// The popup measured its content: fit the window to it and keep it in the corner.
    pub fn fit_popup(&self, height: f64) {
        let Some(window) = self.app.get_webview_window(POPUP) else {
            return;
        };
        let height = height.min(self.popup_max_height().unwrap_or(height));
        let Some((x, y)) = self.popup_position(height) else {
            return;
        };
        let scale = window.scale_factor().unwrap_or(1.0);
        let _ = window.set_size(PhysicalSize::new(
            (POPUP_WIDTH * scale).round() as u32,
            (height * scale).round() as u32,
        ));
        let _ = window.set_position(PhysicalPosition::new(
            (x * scale).round() as i32,
            (y * scale).round() as i32,
        ));
        // Shown without activation: the window was built with focused(false).
        let _ = window.show();
    }

    /// The popup never takes focus on its own (WS_EX_NOACTIVATE). Clicking "Add a note" asks for
    /// it, so the note can be typed; the window is destroyed on close, so this lasts one card.
    pub fn focus_popup(&self) {
        if let Some(window) = self.app.get_webview_window(POPUP) {
            let _ = window.set_focusable(true);
            let _ = window.set_focus();
        }
    }

    pub fn dismiss_popup(&self) {
        // Closing a break or a game question answers it, or the next tick would bring it back.
        let key = self.lock().popup_key.clone().unwrap_or_default();
        if key.starts_with("break|") {
            self.answer_break("dismissed");
        } else if key.starts_with("ask|") {
            self.answer_ask(None, None);
        } else {
            self.close_popup();
        }
    }

    // ---- Activity: breaks, games, screen time (SPEC 4.6) ----

    /// Settings' game search: `{recent: [{exe, title}], running: [...]}` (SPEC 4.6a).
    pub fn game_candidates(&self) -> Value {
        let names: HashMap<u32, String> = win::processes().into_iter().collect();
        let windows: Vec<(String, String)> = win::windows()
            .into_iter()
            .filter_map(|(pid, title)| names.get(&pid).map(|exe| (exe.clone(), title)))
            .collect();
        let seen = self.lock().state.activity.recently_seen(now_ms());
        let (recent, running) = activity::candidates(&seen, &windows);
        json!({ "recent": recent, "running": running })
    }

    /// Reads Windows, runs the activity rules, queues their writes. Returns the popup key a break
    /// or a game question wants, if the popup is free, and whether it comes up over the game in
    /// front.
    fn activity_step(
        &self,
        now: u64,
        idle: u64,
        busy: bool,
        schedule: &Value,
        popup_free: bool,
    ) -> Option<(String, bool)> {
        let processes = win::processes();
        let names: HashMap<u32, &String> = processes.iter().map(|(p, n)| (*p, n)).collect();
        let (pid, title) = win::foreground().unwrap_or_default();
        activity::IN_FRONT.store(pid, Ordering::Relaxed);
        let fg_exe = names.get(&pid).map(|n| (*n).clone());
        // Only look at the windows when something is playing.
        let media = win::media_playing();
        let youtube_playing = !media.is_empty() && {
            let browser_titles: Vec<String> = win::shown_windows()
                .into_iter()
                .filter(|(pid, _)| {
                    names
                        .get(pid)
                        .is_some_and(|n| activity::BROWSERS.contains(&n.as_str()))
                })
                .map(|(_, t)| t)
                .collect();
            activity::youtube_playing(&media, &browser_titles)
        };
        let obs = Observation {
            now,
            idle,
            fg_exe,
            title,
            fullscreen: win::fullscreen(),
            busy,
            youtube_playing,
            running: processes.into_iter().map(|(_, n)| n).collect(),
            today: current_logical_date(schedule, now).unwrap_or_default(),
        };
        let (outcome, key) = {
            let mut inner = self.lock();
            let prefs = inner.state.activity_prefs;
            let games = inner.state.games.clone();
            let outcome =
                activity::step(&mut inner.state.activity, &prefs, &games, &obs, popup_free);
            let key = if outcome.show_break {
                inner
                    .state
                    .activity
                    .reminder
                    .as_ref()
                    .map(|r| store::key(BREAK, &r.id))
            } else {
                inner.state.activity.asks.first().map(ask_key)
            };
            self.store.save_state(&inner.state);
            (outcome, key)
        };
        for effect in outcome.effects {
            self.queue_effect(effect);
        }
        if outcome.remind_again {
            // Closed and reopened, so it catches the eye once more.
            self.close_popup();
        }
        key.filter(|_| popup_free)
            .map(|key| (key, outcome.over_game))
    }

    fn queue_effect(&self, effect: Effect) {
        let Effect::Put { path, body } = effect;
        // Screen time sends running totals: only the latest one matters.
        if path.starts_with("/api/screen-time/") {
            let _guard = self.lock();
            let queue: Vec<QueuedOp> = self
                .store
                .queue()
                .into_iter()
                .filter(|op| op.path != path)
                .collect();
            self.store.save_queue(&queue);
        }
        self.enqueue("PUT", path, body);
    }

    /// What the popup shows for a break or a game question, or None for other popups.
    pub fn activity_popup(&self) -> Option<Value> {
        let inner = self.lock();
        let key = inner.popup_key.as_deref()?;
        let a = &inner.state.activity;
        if key.starts_with("break|") {
            let r = a.reminder.as_ref()?;
            return Some(json!({ "kind": "break", "minutes": r.minutes }));
        }
        let ask = a.asks.iter().find(|ask| ask_key(ask) == key)?;
        let mut popup = serde_json::to_value(ask).ok()?;
        if let Ask::AddGame { .. } = ask {
            // With breaks off there's nothing to ask about them.
            popup["breaks"] = json!(inner.state.activity_prefs.breaks);
        }
        Some(popup)
    }

    /// Done, Snooze 10m or Skip on a break reminder.
    pub fn answer_break(&self, outcome: &str) {
        let effect = {
            let mut inner = self.lock();
            let effect = activity::answer_break(&mut inner.state.activity, outcome, now_ms());
            self.store.save_state(&inner.state);
            effect
        };
        if let Some(effect) = effect {
            self.queue_effect(effect);
        }
        self.close_popup();
        self.changed();
        self.kick(false);
    }

    /// The answer to the question in the popup: "yes" / "meh" / "no" for Worth it?, "yes" / "no"
    /// to adding a game. None closes it without an answer. `breaks_during`: whether break
    /// reminders come up while the added game is played, if that was asked.
    pub fn answer_ask(&self, answer: Option<&str>, breaks_during: Option<bool>) {
        let now = now_ms();
        let effect = {
            let mut inner = self.lock();
            let Some(key) = inner.popup_key.clone() else {
                return;
            };
            let a = &mut inner.state.activity;
            let Some(index) = a.asks.iter().position(|ask| ask_key(ask) == key) else {
                return;
            };
            let ask = a.asks.remove(index);
            let effect = match (ask, answer) {
                (Ask::WorthIt { session_id, .. }, Some(value @ ("yes" | "meh" | "no"))) => Some((
                    "POST",
                    format!("/api/game-sessions/{session_id}/worth-it"),
                    json!({ "worth_it": value }),
                )),
                (Ask::AddGame { exe }, Some("yes")) => {
                    let id = activity::new_id("game", now);
                    let (game, body) = activity::added_game(&id, &exe, breaks_during);
                    inner.state.games.push(game);
                    Some(("PUT", format!("/api/games/{id}"), body))
                }
                _ => None,
            };
            self.store.save_state(&inner.state);
            effect
        };
        if let Some((method, path, body)) = effect {
            self.enqueue(method, path, body);
        }
        self.close_popup();
        self.kick(false);
    }

    pub fn activity_prefs(&self) -> activity::Prefs {
        self.lock().state.activity_prefs
    }

    pub fn set_activity_prefs(&self, prefs: activity::Prefs) {
        let mut inner = self.lock();
        inner.state.activity_prefs = prefs;
        self.store.save_state(&inner.state);
    }

    /// The watched game being played, if any, for the 2am check-in's header.
    fn watched_game(&self) -> Option<String> {
        let inner = self.lock();
        let s = inner.state.activity.session.as_ref()?;
        s.game.watched.then(|| s.game.name.clone())
    }

    // ---- Glance window and tray panel (SPEC 4.9) ----

    /// "Pause reminders" until then, if that's still ahead.
    fn paused_until(&self) -> Option<u64> {
        self.lock().state.paused_until.filter(|&t| t > now_ms())
    }

    /// Pauses popups and breaks for `minutes`, or ends a pause (None).
    pub fn pause(&self, minutes: Option<u64>) {
        {
            let mut inner = self.lock();
            inner.state.paused_until = minutes.map(|m| now_ms() + m * 60_000);
            self.store.save_state(&inner.state);
        }
        self.changed();
        self.kick(false);
    }

    pub fn glance_prefs(&self) -> glance::Prefs {
        self.lock().state.glance_prefs
    }

    pub fn set_glance_prefs(&self, prefs: glance::Prefs) {
        let mut inner = self.lock();
        inner.state.glance_prefs = prefs;
        self.store.save_state(&inner.state);
    }

    pub fn shortcut_prefs(&self) -> shortcuts::Prefs {
        self.lock().state.shortcut_prefs.clone()
    }

    pub fn set_shortcut_prefs(&self, prefs: shortcuts::Prefs) {
        let mut inner = self.lock();
        inner.state.shortcut_prefs = prefs;
        self.store.save_state(&inner.state);
    }

    pub fn updates(&self) -> updates::Saved {
        self.lock().state.updates.clone()
    }

    pub fn change_updates(&self, how: impl FnOnce(&mut updates::Saved)) {
        let mut inner = self.lock();
        how(&mut inner.state.updates);
        self.store.save_state(&inner.state);
    }

    /// What only the desktop knows, for the Glance window and the tray panel: a break to answer,
    /// screen time today, this stretch toward the next break, a pause, and whether the server
    /// can be reached.
    pub fn glance_state(&self) -> Value {
        let now = now_ms();
        let paused_until = self.paused_until();
        let inner = self.lock();
        let a = &inner.state.activity;
        let prefs = inner.state.activity_prefs;
        let break_due = a
            .reminder
            .as_ref()
            .filter(|r| r.delivered_at.is_some())
            .map(|r| json!({ "minutes": r.minutes }));
        let stretch = a
            .stretch_start
            .map_or(0, |start| now.saturating_sub(start) / 60_000);
        let today = inner
            .schedule
            .as_ref()
            .and_then(|s| current_logical_date(s, now));
        let screen = (today.as_deref() == Some(a.screen.date.as_str())).then(|| {
            json!({
                "games": a.screen.games / 60_000,
                "youtube": a.screen.youtube / 60_000,
                "reddit": a.screen.reddit / 60_000,
                "other": a.screen.other / 60_000,
            })
        });
        json!({
            "break": break_due,
            "screen": screen,
            "stretch_minutes": stretch,
            "break_minutes": prefs.breaks.then_some(prefs.minutes),
            "paused_until": paused_until.map(activity::iso),
            "offline": inner.offline,
        })
    }

    // ---- Day start (SPEC 4.9d) ----

    /// Runs the day-start rules; the popup key if it should be up now.
    fn day_start_step(&self, now: u64, idle: u64, busy: bool, today: &str) -> Option<String> {
        let mut inner = self.lock();
        let prefs = inner.state.day_start_prefs;
        if daystart::step(&mut inner.state.day_start, &prefs, today, now, idle, busy) {
            self.store.save_state(&inner.state);
        }
        inner
            .state
            .day_start
            .showing
            .then(|| store::key(DAY_START, today))
    }

    /// The logical date the popup's day start is for, if the popup shows one.
    pub fn day_start_date(&self) -> Option<String> {
        let inner = self.lock();
        let key = inner.popup_key.as_deref()?;
        Some(key.strip_prefix("day_start|")?.to_string())
    }

    pub fn day_start_later(&self) {
        {
            let mut inner = self.lock();
            let prefs = inner.state.day_start_prefs;
            daystart::later(&mut inner.state.day_start, &prefs, now_ms());
            self.store.save_state(&inner.state);
        }
        self.close_popup();
    }

    /// Cairn was opened (its main window got focus): the day start is done for today.
    pub fn day_start_opened(&self) {
        let Some(today) = self.logical_today() else {
            return;
        };
        let was_popup = {
            let mut inner = self.lock();
            if !daystart::opened(&mut inner.state.day_start, &today) {
                return;
            }
            self.store.save_state(&inner.state);
            inner
                .popup_key
                .as_deref()
                .is_some_and(|k| k.starts_with("day_start|"))
        };
        if was_popup {
            self.close_popup();
        }
    }

    pub fn day_start_prefs(&self) -> Prefs {
        self.lock().state.day_start_prefs
    }

    pub fn set_day_start_prefs(&self, prefs: Prefs) {
        {
            let mut inner = self.lock();
            inner.state.day_start_prefs = prefs;
            self.store.save_state(&inner.state);
        }
        self.kick(false);
    }
}

/// Whether the check-in on screen stays once its window is over. Waiting for an answer: while
/// you're at the PC. Answered: until the page closes it, since a note may be open.
fn outlives_window(phase: Phase, idle: u64) -> bool {
    match phase {
        Phase::Shown => idle < RELEASE_IDLE_MS,
        Phase::Answered => true,
        Phase::Done => false,
    }
}

/// The schedule's entry for a slot, kept from when it was claimed. State saved by an older build
/// has none, so the schedule is asked too.
fn slot_entry(key: &str, state: &SlotState, schedule: &Value) -> Option<Value> {
    state
        .slot
        .clone()
        .or_else(|| listed(key, schedule).cloned())
}

/// A slot's entry in the schedule, which lists the ones whose window isn't over.
fn listed<'a>(key: &str, schedule: &'a Value) -> Option<&'a Value> {
    let (slot, date) = key.split_once('|')?;
    let slots = schedule["slots"].as_array()?;
    slots
        .iter()
        .find(|s| s["slot"] == slot && s["logical_date"] == date)
}

/// Lets go of check-ins waiting here that a new schedule doesn't list, though their window wasn't
/// over when it was made: they've been turned off. Whether there were any.
fn drop_turned_off(slots: &mut BTreeMap<String, SlotState>, schedule: &Value) -> bool {
    let time = |value: &Value, field: &str| value[field].as_str().and_then(parse_ms);
    let Some(made) = time(schedule, "generated_at") else {
        return false;
    };
    let mut dropped = false;
    for (key, state) in slots.iter_mut().filter(|(_, s)| s.phase == Phase::Shown) {
        let expires = state.slot.as_ref().and_then(|s| time(s, "expires_at"));
        if expires.is_some_and(|t| t > made) && listed(key, schedule).is_none() {
            state.phase = Phase::Done;
            dropped = true;
        }
    }
    dropped
}

/// The check-in the Glance and main windows show inline: the latest one waiting here (past its
/// window only while the popup still shows it), or else `unanswered`. One answered here is never
/// offered again, though the answer may still be on its way to the server.
fn inline_slot(
    slots: &BTreeMap<String, SlotState>,
    schedule: &Value,
    popup_key: Option<&str>,
    unanswered: Option<&Value>,
    now: u64,
) -> Option<(String, Value)> {
    let time = |entry: &Value, field: &str| entry[field].as_str().and_then(parse_ms);
    let waiting = slots
        .iter()
        .filter(|(_, s)| s.phase == Phase::Shown)
        .filter_map(|(key, s)| Some((key.clone(), slot_entry(key, s, schedule)?)))
        .filter(|(key, entry)| {
            popup_key == Some(key.as_str()) || time(entry, "expires_at").is_some_and(|t| now < t)
        })
        .max_by_key(|(_, entry)| time(entry, "at"));
    waiting.or_else(|| {
        let entry = unanswered?;
        let key = store::key(entry["slot"].as_str()?, entry["logical_date"].as_str()?);
        let answered = slots.get(&key).is_some_and(|s| s.phase == Phase::Answered);
        (!answered).then(|| (key, entry.clone()))
    })
}

/// "Next: Dentist 3:00 · 2 picks left" from a `GET /api/today` body: the next timed event still
/// to start, and the open picks. Empty when there's neither.
fn tray_summary(today: &Value, now: u64) -> String {
    let next = today["events"].as_array().and_then(|events| {
        events
            .iter()
            .filter(|e| e["all_day"] != true)
            .filter_map(|e| Some((e["start"].as_str().and_then(parse_ms)?, e)))
            .filter(|(start, _)| *start > now)
            .min_by_key(|(start, _)| *start)
            .and_then(|(start, e)| {
                Some(format!(
                    "Next: {} {}",
                    e["title"].as_str()?,
                    win::local_clock(start)?
                ))
            })
    });
    let open = today["picks"]
        .as_array()
        .map_or(0, |p| p.iter().filter(|t| t["status"] == "open").count());
    let picks = match open {
        0 => None,
        1 => Some("1 pick left".to_string()),
        n => Some(format!("{n} picks left")),
    };
    [next, picks]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" · ")
}

/// The popup key for a game question.
fn ask_key(ask: &Ask) -> String {
    match ask {
        Ask::WorthIt { session_id, .. } => format!("ask|worth_it:{session_id}"),
        Ask::AddGame { exe } => format!("ask|add_game:{exe}"),
    }
}

/// The logical day `now` falls in, from the schedule's day bounds (the day ends at the boundary
/// hour, 05:00). Falls back to the schedule's "today".
pub fn current_logical_date(schedule: &Value, now: u64) -> Option<String> {
    let days = schedule["days"].as_array();
    let found = days.and_then(|days| {
        days.iter().find(|d| {
            let start = d["starts_at"].as_str().and_then(parse_ms);
            let end = d["ends_at"].as_str().and_then(parse_ms);
            matches!((start, end), (Some(s), Some(e)) if now >= s && now < e)
        })
    });
    found
        .map(|d| &d["logical_date"])
        .or(Some(&schedule["today"]["logical_date"]))
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// The messages of a `GET /api/alerts` body, in order. Anything unexpected reads as none.
fn alert_messages(body: &Value) -> Vec<String> {
    body["alerts"]
        .as_array()
        .map(|alerts| {
            alerts
                .iter()
                .filter_map(|a| a["message"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

pub fn color([r, g, b]: [u8; 3]) -> Color {
    Color(r, g, b, 255)
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Parses the server's UTC timestamps (`2026-12-04T21:00:00.000Z`) to epoch milliseconds.
pub fn parse_ms(iso: &str) -> Option<u64> {
    let b = iso.as_bytes();
    if b.len() < 20 || !iso.ends_with('Z') || b[4] != b'-' || b[10] != b'T' {
        return None;
    }
    let num = |r: std::ops::Range<usize>| iso.get(r)?.parse::<i64>().ok();
    let (y, mo, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (h, mi, s) = (num(11..13)?, num(14..16)?, num(17..19)?);
    let ms = if b[19] == b'.' { num(20..23)? } else { 0 };
    // Days from civil (Howard Hinnant's algorithm).
    let y = if mo <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (mo + if mo > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(((days * 24 + h) * 60 + mi) * 60_000 + s * 1000 + ms).ok()
}

#[cfg(test)]
mod tests {
    use super::{
        Inner, RELEASE_IDLE_MS, alert_messages, current_logical_date, drop_turned_off, inline_slot,
        outlives_window, parse_ms, slot_entry, tray_summary,
    };
    use crate::api::ApiError;
    use crate::store::{Phase, SlotState, State};
    use serde_json::{Value, json};
    use std::collections::BTreeMap;

    const DAY: &str = "2027-01-11";

    fn entry(slot: &str, at: &str, expires: &str) -> Value {
        json!({"slot": slot, "logical_date": DAY, "at": at, "expires_at": expires})
    }

    fn morning() -> Value {
        entry(
            "morning",
            "2027-01-11T16:00:00.000Z",
            "2027-01-11T17:30:00.000Z",
        )
    }

    fn afternoon() -> Value {
        entry(
            "afternoon",
            "2027-01-11T21:00:00.000Z",
            "2027-01-11T22:30:00.000Z",
        )
    }

    fn held(phase: Phase, slot: Option<Value>) -> SlotState {
        SlotState {
            phase,
            checkin_id: None,
            answer_id: None,
            offline: false,
            slot,
        }
    }

    fn slot_name(found: Option<(String, Value)>) -> Option<String> {
        found.map(|(key, entry)| {
            assert_eq!(key, format!("{}|{DAY}", entry["slot"].as_str().unwrap()));
            entry["slot"].as_str().unwrap().to_string()
        })
    }

    #[test]
    fn a_check_in_is_still_known_after_the_schedule_drops_it() {
        // Past its window the schedule no longer lists it; answering then used to blank the popup.
        let gone = json!({"slots": []});
        let key = format!("morning|{DAY}");
        let kept = held(Phase::Answered, Some(morning()));
        assert_eq!(slot_entry(&key, &kept, &gone), Some(morning()));
        // State from an older build has no entry of its own.
        let old: SlotState = serde_json::from_value(json!({"phase": "shown"})).unwrap();
        assert_eq!(slot_entry(&key, &old, &gone), None);
        let listed = json!({"slots": [afternoon(), morning()]});
        assert_eq!(slot_entry(&key, &old, &listed), Some(morning()));
    }

    #[test]
    fn a_check_in_turned_off_elsewhere_stops_waiting_here() {
        let key = |slot: &str| format!("{slot}|{DAY}");
        let phase = |slots: &BTreeMap<String, SlotState>, slot: &str| slots[&key(slot)].phase;
        let mut slots = BTreeMap::from([
            (key("morning"), held(Phase::Shown, Some(morning()))),
            (key("afternoon"), held(Phase::Shown, Some(afternoon()))),
        ]);
        let at = |made: &str, list: &[Value]| json!({"generated_at": made, "slots": list});

        // Still listed, or its window is over: on screen it can stay past that.
        let both = [morning(), afternoon()];
        let during = "2027-01-11T17:29:59.000Z";
        assert!(!drop_turned_off(&mut slots, &at(during, &both)));
        let over = "2027-01-11T17:30:00.000Z";
        assert!(!drop_turned_off(&mut slots, &at(over, &[afternoon()])));
        assert_eq!(phase(&slots, "morning"), Phase::Shown);

        assert!(drop_turned_off(&mut slots, &at(during, &[afternoon()])));
        assert_eq!(phase(&slots, "morning"), Phase::Done);
        assert_eq!(phase(&slots, "afternoon"), Phase::Shown);

        // One that's answered stays, for what comes after Yes.
        slots.insert(key("morning"), held(Phase::Answered, Some(morning())));
        assert!(!drop_turned_off(&mut slots, &at(during, &[afternoon()])));
    }

    #[test]
    fn unpaired_it_drops_what_the_server_said() {
        let state: State = serde_json::from_value(json!({
            "slots": { format!("morning|{DAY}"): { "phase": "shown" } },
            "games": [{ "id": "g1", "name": "Celeste", "process_names": ["celeste.exe"], "watched": false }],
            "paused_until": 1,
            "removed_from": "https://pc.example.ts.net",
        }))
        .unwrap();
        let mut inner = Inner::new(state, Some(json!({ "slots": [morning()] })));
        inner.today = Some(json!({ "picks": [] }));
        inner.alerts = vec!["The last backup failed.".into()];

        assert!(inner.forget_server());
        assert!(inner.schedule.is_none() && inner.today.is_none() && inner.alerts.is_empty());
        assert!(inner.state.slots.is_empty() && inner.state.games.is_empty());
        // This PC's own.
        assert_eq!(inner.state.paused_until, Some(1));
        assert!(inner.state.removed_from.is_some());
        // Once is enough.
        assert!(!inner.forget_server());
    }

    #[test]
    fn only_cairns_own_answer_means_removed() {
        let answer = |status, code: &str| {
            let code = code.into();
            ApiError { status, code }.removed()
        };
        assert!(answer(401, "unauthorized"));
        assert!(!answer(401, "unknown"));
        assert!(!answer(0, "unauthorized"));
    }

    #[test]
    fn an_answered_check_in_stays_open_however_long_you_think() {
        assert!(outlives_window(Phase::Shown, RELEASE_IDLE_MS - 1));
        assert!(!outlives_window(Phase::Shown, RELEASE_IDLE_MS));
        assert!(outlives_window(Phase::Answered, RELEASE_IDLE_MS * 6));
        assert!(!outlives_window(Phase::Done, 0));
    }

    #[test]
    fn offers_the_last_unanswered_check_in_once_none_is_waiting() {
        let schedule = json!({"slots": []});
        let at = |iso: &str| parse_ms(iso).unwrap();
        let key = |slot: &str| format!("{slot}|{DAY}");
        let mut slots = BTreeMap::new();
        let missed = afternoon();
        let find = |slots: &BTreeMap<String, SlotState>, popup: Option<&str>, now: &str| {
            slot_name(inline_slot(slots, &schedule, popup, Some(&missed), at(now)))
        };

        // Never shown on this PC, or handed to the phone.
        let later = "2027-01-11T23:00:00.000Z";
        assert_eq!(find(&slots, None, later).as_deref(), Some("afternoon"));
        slots.insert(key("afternoon"), held(Phase::Done, Some(afternoon())));
        assert_eq!(find(&slots, None, later).as_deref(), Some("afternoon"));

        // Answered here: not again, though the server may not know yet.
        slots.insert(key("afternoon"), held(Phase::Answered, Some(afternoon())));
        assert_eq!(find(&slots, None, later), None);

        // An old one left waiting doesn't come before it, unless the popup still shows it.
        slots.remove(&key("afternoon"));
        slots.insert(key("morning"), held(Phase::Shown, Some(morning())));
        assert_eq!(find(&slots, None, later).as_deref(), Some("afternoon"));
        let popup = key("morning");
        assert_eq!(
            find(&slots, Some(&popup), later).as_deref(),
            Some("morning")
        );
        assert_eq!(
            find(&slots, None, "2027-01-11T16:30:00.000Z").as_deref(),
            Some("morning")
        );
        assert_eq!(inline_slot(&slots, &schedule, None, None, at(later)), None);
    }

    #[test]
    fn summarizes_today_for_the_tray() {
        let now = parse_ms("2027-01-11T15:00:00.000Z").unwrap();
        let today = serde_json::json!({
            "events": [
                {"title": "Standup", "all_day": false, "start": "2027-01-11T14:00:00.000Z"},
                {"title": "Holiday", "all_day": true, "start": "2027-01-11"},
                {"title": "Gym", "all_day": false, "start": "2027-01-11T23:00:00.000Z"},
                {"title": "Dentist", "all_day": false, "start": "2027-01-11T20:00:00.000Z"},
            ],
            "picks": [{"status": "open"}, {"status": "done"}, {"status": "open"}],
        });
        let summary = tray_summary(&today, now);
        assert!(summary.starts_with("Next: Dentist "), "{summary}");
        assert!(summary.ends_with(" · 2 picks left"), "{summary}");
        let empty = serde_json::json!({"events": [], "picks": [{"status": "done"}]});
        assert_eq!(tray_summary(&empty, now), "");
    }

    #[test]
    fn finds_the_logical_day_from_the_schedule_bounds() {
        let schedule = serde_json::json!({
            "today": {"logical_date": "2027-01-11"},
            "days": [
                {"logical_date": "2027-01-11", "starts_at": "2027-01-11T10:00:00.000Z", "ends_at": "2027-01-12T10:00:00.000Z"},
                {"logical_date": "2027-01-12", "starts_at": "2027-01-12T10:00:00.000Z", "ends_at": "2027-01-13T10:00:00.000Z"},
            ],
        });
        let at = |iso| parse_ms(iso).unwrap();
        // 04:59 local (EST) is still the 11th; 05:00 is the 12th.
        assert_eq!(
            current_logical_date(&schedule, at("2027-01-12T09:59:00.000Z")).as_deref(),
            Some("2027-01-11")
        );
        assert_eq!(
            current_logical_date(&schedule, at("2027-01-12T10:00:00.000Z")).as_deref(),
            Some("2027-01-12")
        );
        // Past the cached days: the schedule's today.
        assert_eq!(
            current_logical_date(&schedule, at("2027-02-01T00:00:00.000Z")).as_deref(),
            Some("2027-01-11")
        );
    }

    #[test]
    fn reads_alert_messages() {
        let body = serde_json::json!({"alerts": [
            {"id": "backup_failed", "message": "The last backup failed.", "since": null},
            {"id": "phone_not_synced", "message": "The phone hasn't synced in 7 days.", "since": null},
        ]});
        assert_eq!(
            alert_messages(&body),
            [
                "The last backup failed.",
                "The phone hasn't synced in 7 days."
            ]
        );
        assert!(alert_messages(&serde_json::json!({})).is_empty());
    }

    #[test]
    fn parses_server_timestamps() {
        assert_eq!(parse_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(
            parse_ms("2026-12-04T21:00:00.000Z"),
            Some(1_796_418_000_000)
        );
        assert_eq!(
            parse_ms("2024-02-29T12:30:15.250Z"),
            Some(1_709_209_815_250)
        );
        assert_eq!(parse_ms("2026-12-04T21:00:00Z"), Some(1_796_418_000_000));
        assert_eq!(parse_ms("2026-12-04 21:00"), None);
    }
}
