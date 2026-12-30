//! What you're doing at the PC (SPEC 4.6–4.6b), as pure rules the check-in loop runs every tick:
//! which game is in front, play sessions, break reminders, the day's screen time by category, and
//! the one-time "add this game?" suggestion. The loop gathers an [`Observation`] from Windows,
//! calls [`step`], and sends the [`Effect`]s to the server through its queue.

use crate::win;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};

const MIN: u64 = 60_000;
/// An idle gap this long is a break: the stretch timer starts over.
pub const BREAK_IDLE_MS: u64 = 5 * MIN;
/// Screen time counts you as away only after this long without input.
const AWAY_MS: u64 = 10 * MIN;
/// A break waits for a game or video to end, but not longer than this. Past it, the tray and the
/// Glance window show it; the popup still waits while a game or full-screen app is in front.
const MAX_DEFER_MS: u64 = 45 * MIN;
/// An unanswered popup comes back once after this long on screen, then counts as ignored.
const REMIND_AGAIN_MS: u64 = 10 * MIN;
const SNOOZE_MS: u64 = 10 * MIN;
/// A session ends after this long away from the game (a quick alt-tab doesn't end it).
const SESSION_GAP_MS: u64 = 5 * MIN;
/// Watched games ask "Worth it?" only after sessions this long.
const WORTH_IT_MIN_MS: u64 = 45 * MIN;
/// An unlisted full-screen app gets the "add to your games?" question after this long.
const SUGGEST_AFTER_MS: u64 = 10 * MIN;
/// Unlisted full-screen apps offered in Settings' game search: this many, seen this recently.
const SEEN_KEEP: usize = 10;
const SEEN_FOR_MS: u64 = 14 * 24 * 60 * MIN;
/// Longer gaps between ticks (sleep, a stalled loop) count as this much at most.
const MAX_TICK_MS: u64 = MIN;

/// Full screen but not a game: browsers and video players (watching still counts as activity),
/// and the shell itself.
const NOT_GAMES: &[&str] = &[
    "firefox.exe",
    "chrome.exe",
    "msedge.exe",
    "brave.exe",
    "opera.exe",
    "vlc.exe",
    "mpc-hc64.exe",
    "mpc-be64.exe",
    "potplayermini64.exe",
    "plex.exe",
    "wmplayer.exe",
    "microsoft.media.player.exe",
    "explorer.exe",
    "cairn-desktop.exe",
    // "Cairn Test", which runs next to the real one.
    "cairn-desktop-test.exe",
];
/// Windows' own windows, never offered as games in Settings' search.
const SYSTEM_WINDOWS: &[&str] = &[
    "applicationframehost.exe",
    "textinputhost.exe",
    "systemsettings.exe",
    "shellexperiencehost.exe",
    "startmenuexperiencehost.exe",
    "searchhost.exe",
    "lockapp.exe",
    "taskmgr.exe",
];
pub const BROWSERS: [&str; 5] = [
    "firefox.exe",
    "chrome.exe",
    "msedge.exe",
    "brave.exe",
    "opera.exe",
];

/// True while a listed game (or an unnamed full-screen app) is in front, as of the loop's last look.
pub static PLAYING: AtomicBool = AtomicBool::new(false);
/// The process in front when [`PLAYING`] was last looked at.
pub static IN_FRONT: AtomicU32 = AtomicU32::new(0);

/// A full-screen app or a listed game is in front now. The loop looks for games only every 15 s, so
/// what it saw counts only while the same process is still in front.
pub fn game_in_front() -> bool {
    win::busy()
        || PLAYING.load(Ordering::Relaxed)
            && IN_FRONT.load(Ordering::Relaxed) == win::foreground_pid()
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(default)]
pub struct Prefs {
    pub breaks: bool,
    /// Minutes of continuous activity before a reminder.
    pub minutes: u32,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            breaks: false,
            minutes: 50,
        }
    }
}

/// A game from the server's list, names lowercased for matching.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Game {
    pub id: String,
    pub name: String,
    pub process_names: Vec<String>,
    pub match_process: Option<String>,
    pub watched: bool,
    /// Break reminders come up while it's played. Not in a list saved by an older build, or from
    /// an older server: then they wait.
    #[serde(default)]
    pub breaks_during: bool,
}

impl Game {
    /// From a `GET /api/games` entry; inactive games are skipped.
    pub fn from_api(v: &Value) -> Option<Self> {
        if v["active"] == false {
            return None;
        }
        let lower = |s: &str| s.trim().to_lowercase();
        Some(Self {
            id: v["id"].as_str()?.to_string(),
            name: v["name"].as_str()?.to_string(),
            process_names: v["process_names"]
                .as_array()?
                .iter()
                .filter_map(|p| p.as_str().map(lower))
                .collect(),
            match_process: v["match_process"].as_str().map(lower),
            watched: v["watched"].as_bool().unwrap_or(false),
            breaks_during: v["breaks_during"].as_bool().unwrap_or(false),
        })
    }
}

/// A game added from the popup, named after its file: as kept here until the server's list comes,
/// and as sent to it. Without `breaks_during` (not asked, as breaks are off) the server decides.
pub fn added_game(id: &str, exe: &str, breaks_during: Option<bool>) -> (Game, Value) {
    let name = exe.strip_suffix(".exe").unwrap_or(exe);
    let mut body = json!({
        "name": name,
        "process_names": [exe],
        "match_process": null,
        "watched": false,
        "active": true,
    });
    if let Some(during) = breaks_during {
        body["breaks_during"] = json!(during);
    }
    let game = Game {
        id: id.to_string(),
        name: name.to_string(),
        process_names: vec![exe.to_string()],
        match_process: None,
        watched: false,
        breaks_during: breaks_during.unwrap_or(false),
    };
    (game, body)
}

/// What Windows says this tick.
pub struct Observation {
    pub now: u64,
    pub idle: u64,
    /// The foreground window's process name, lowercased.
    pub fg_exe: Option<String>,
    /// The foreground window's title.
    pub title: String,
    pub fullscreen: bool,
    /// Popups are held back: a game, a full-screen app or a locked screen.
    pub busy: bool,
    /// A YouTube video is playing in a browser window on some screen ([`youtube_playing`]).
    pub youtube_playing: bool,
    /// Every running process name, lowercased.
    pub running: HashSet<String>,
    /// Today's logical date, from the schedule.
    pub today: String,
}

#[derive(Clone, PartialEq, Debug)]
pub enum Playing {
    Listed(Game),
    /// Full screen and not on the list: treated as a game without a name.
    Unnamed(String),
}

/// "In game" (SPEC 4.6a): a listed game's process is in front and, if it has a match process,
/// that's running. Otherwise a full-screen app that isn't a browser.
pub fn playing(obs: &Observation, games: &[Game]) -> Option<Playing> {
    let fg = obs.fg_exe.as_deref()?;
    for game in games {
        let in_front =
            game.process_names.iter().any(|p| p == fg) || game.match_process.as_deref() == Some(fg);
        let in_match = game
            .match_process
            .as_ref()
            .is_none_or(|m| obs.running.contains(m));
        if in_front && in_match {
            return Some(Playing::Listed(game.clone()));
        }
    }
    (obs.fullscreen && !NOT_GAMES.contains(&fg)).then(|| Playing::Unnamed(fg.to_string()))
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Category {
    Games,
    Youtube,
    Reddit,
    Other,
}

fn is_youtube_title(title: &str) -> bool {
    let title = title.to_lowercase();
    title.contains("- youtube") || title.starts_with("youtube")
}

/// A video is playing (Windows' media sessions) whose title is in a browser window showing
/// YouTube, on any screen: watched on the second monitor, or with no input. A YouTube tab that
/// isn't the one shown in its window doesn't count (likely music).
pub fn youtube_playing(media: &[String], browser_titles: &[String]) -> bool {
    media.iter().any(|m| {
        let m = m.trim().to_lowercase();
        !m.is_empty()
            && browser_titles
                .iter()
                .any(|t| is_youtube_title(t) && t.to_lowercase().contains(&m))
    })
}

/// Games first; then YouTube playing anywhere; then YouTube or Reddit by the title of the browser
/// in front; everything else is other. Only the category is kept, never the title.
pub fn category(obs: &Observation, playing: Option<&Playing>) -> Category {
    if playing.is_some() {
        return Category::Games;
    }
    if obs.youtube_playing {
        return Category::Youtube;
    }
    if obs.fg_exe.as_deref().is_some_and(|e| BROWSERS.contains(&e)) {
        let title = obs.title.to_lowercase();
        if is_youtube_title(&title) {
            return Category::Youtube;
        }
        if title.contains("reddit") || title.starts_with("r/") || title.contains(" r/") {
            return Category::Reddit;
        }
    }
    Category::Other
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
pub struct ScreenDay {
    pub date: String,
    pub games: u64,
    pub youtube: u64,
    pub reddit: u64,
    pub other: u64,
}

impl ScreenDay {
    fn add(&mut self, category: Category, ms: u64) {
        let slot = match category {
            Category::Games => &mut self.games,
            Category::Youtube => &mut self.youtube,
            Category::Reddit => &mut self.reddit,
            Category::Other => &mut self.other,
        };
        *slot += ms;
    }

    /// The `PUT /api/screen-time/:date` body, in whole seconds.
    pub fn body(&self) -> Value {
        json!({
            "games": self.games / 1000,
            "youtube": self.youtube / 1000,
            "reddit": self.reddit / 1000,
            "other": self.other / 1000,
        })
    }
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Reminder {
    pub id: String,
    pub due_at: u64,
    /// Minutes at the desk when it was due, for "55 min at the desk."
    pub minutes: u64,
    pub deferred: bool,
    /// When the popup came up, or the tray and the Glance window showed it during a long game.
    pub delivered_at: Option<u64>,
    /// How long the popup has been on screen; None until it has been.
    #[serde(default)]
    pub popup_ms: Option<u64>,
    pub reminded: bool,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Session {
    pub id: String,
    pub game: Game,
    pub started_at: u64,
    pub last_seen: u64,
}

/// A question waiting for the popup.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Ask {
    WorthIt { session_id: String, game: String },
    AddGame { exe: String },
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
#[serde(default)]
pub struct Activity {
    pub last_tick: Option<u64>,
    /// When the current stretch of activity began.
    pub stretch_start: Option<u64>,
    pub reminder: Option<Reminder>,
    /// A snoozed reminder comes back at this time.
    pub snoozed_until: Option<u64>,
    pub session: Option<Session>,
    pub screen: ScreenDay,
    /// Seconds the screen-time total last sent, to send only on change.
    pub screen_sent: Option<Value>,
    /// The unlisted full-screen app in front, and how long it's been in front.
    pub unnamed: Option<(String, u64)>,
    /// Apps already asked about; never asked twice.
    pub asked: Vec<String>,
    pub asks: Vec<Ask>,
    /// Unlisted apps seen full screen lately, newest first, for Settings' game search.
    pub seen_full_screen: Vec<Seen>,
}

/// An unlisted program seen full screen: its process name, window title and when.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Seen {
    pub exe: String,
    pub title: String,
    pub at: u64,
}

/// A program offered in Settings' game search: its process name and a window title to name it by.
#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct Candidate {
    pub exe: String,
    pub title: String,
}

/// Settings' game search (SPEC 4.6a): unlisted apps seen full screen lately, newest first, then
/// the programs with a window open now, by title. Browsers, video players, Windows' own windows
/// and Cairn are left out; so is a program already in the first list.
pub fn candidates(seen: &[Seen], windows: &[(String, String)]) -> (Vec<Candidate>, Vec<Candidate>) {
    let skip = |exe: &str| NOT_GAMES.contains(&exe) || SYSTEM_WINDOWS.contains(&exe);
    let recent: Vec<Candidate> = seen
        .iter()
        .filter(|s| !skip(&s.exe))
        .map(|s| Candidate {
            exe: s.exe.clone(),
            title: s.title.clone(),
        })
        .collect();
    let mut running: Vec<Candidate> = Vec::new();
    for (exe, title) in windows {
        if skip(exe)
            || recent.iter().any(|c| &c.exe == exe)
            || running.iter().any(|c| &c.exe == exe)
        {
            continue;
        }
        running.push(Candidate {
            exe: exe.clone(),
            title: title.clone(),
        });
    }
    running.sort_by_key(|c| c.title.to_lowercase());
    (recent, running)
}

impl Activity {
    /// The full-screen apps seen in the last 14 days, newest first.
    pub fn recently_seen(&self, now: u64) -> Vec<Seen> {
        self.seen_full_screen
            .iter()
            .filter(|s| now.saturating_sub(s.at) < SEEN_FOR_MS)
            .cloned()
            .collect()
    }
}

/// A write for the server, through the offline queue.
#[derive(Clone, PartialEq, Debug)]
pub enum Effect {
    Put { path: String, body: Value },
}

/// What the loop should show after a step.
#[derive(PartialEq, Debug)]
pub struct Outcome {
    pub effects: Vec<Effect>,
    pub playing: Option<Playing>,
    /// A break reminder should be up now.
    pub show_break: bool,
    /// The reminder should flash again (closed and reopened).
    pub remind_again: bool,
    /// It comes up over the game in front, which lets break reminders through.
    pub over_game: bool,
}

static SEQ: AtomicU64 = AtomicU64::new(0);

/// A client id the API accepts (8–64 of `[A-Za-z0-9_-]`).
pub fn new_id(prefix: &str, now: u64) -> String {
    format!("{prefix}-{now}-{}", SEQ.fetch_add(1, Ordering::Relaxed))
}

/// Milliseconds since the epoch as the API's UTC timestamp, `2027-01-11T15:00:00.000Z`.
pub fn iso(ms: u64) -> String {
    let secs = ms / 1000;
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // Civil date from days since 1970-01-01 (H. Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        rem / 60 % 60,
        rem % 60,
        ms % 1000
    )
}

fn break_body(r: &Reminder, outcome: Option<&str>, resolved_at: Option<u64>) -> Effect {
    Effect::Put {
        path: format!("/api/breaks/{}", r.id),
        body: json!({
            "due_at": iso(r.due_at),
            "delivered_at": r.delivered_at.map(iso),
            "outcome": outcome,
            "deferred_for_game": r.deferred,
            "resolved_at": resolved_at.map(iso),
        }),
    }
}

fn session_body(s: &Session, ended_at: Option<u64>) -> Effect {
    Effect::Put {
        path: format!("/api/game-sessions/{}", s.id),
        body: json!({
            "game_id": s.game.id,
            "started_at": iso(s.started_at),
            "ended_at": ended_at.map(iso),
        }),
    }
}

/// One tick. `popup_free`: no check-in is using the popup, so a break may show.
pub fn step(
    a: &mut Activity,
    prefs: &Prefs,
    games: &[Game],
    obs: &Observation,
    popup_free: bool,
) -> Outcome {
    let now = obs.now;
    let dt = a
        .last_tick
        .map_or(0, |t| now.saturating_sub(t).min(MAX_TICK_MS));
    a.last_tick = Some(now);
    let mut effects = Vec::new();
    let playing = playing(obs, games);
    PLAYING.store(playing.is_some(), Ordering::Relaxed);
    // Watching (full screen, or a YouTube video playing) or playing counts as activity even
    // with no input.
    let watching = playing.is_some() || obs.fullscreen || obs.youtube_playing;

    // ---- Screen time: errs high (SPEC 4.6b) ----
    if !obs.today.is_empty() && a.screen.date != obs.today {
        a.screen = ScreenDay {
            date: obs.today.clone(),
            ..ScreenDay::default()
        };
        a.screen_sent = None;
    }
    if !obs.today.is_empty() && (obs.idle < AWAY_MS || watching) {
        a.screen.add(category(obs, playing.as_ref()), dt);
    }
    let body = a.screen.body();
    if !obs.today.is_empty() && a.screen_sent.as_ref() != Some(&body) {
        // Whole minutes are plenty; this keeps the queue to one write a minute.
        let minutes = |v: &Value| {
            ["games", "youtube", "reddit", "other"]
                .iter()
                .map(|k| v[k].as_u64().unwrap_or(0) / 60)
                .collect::<Vec<_>>()
        };
        if a.screen_sent
            .as_ref()
            .is_none_or(|s| minutes(s) != minutes(&body))
        {
            effects.push(Effect::Put {
                path: format!("/api/screen-time/{}", a.screen.date),
                body: body.clone(),
            });
            a.screen_sent = Some(body);
        }
    }

    // ---- Game sessions (SPEC 4.6a) ----
    let listed = match &playing {
        Some(Playing::Listed(game)) => Some(game),
        _ => None,
    };
    if let Some(s) = &a.session {
        let same = listed.is_some_and(|g| g.id == s.game.id);
        let gone = !same && (listed.is_some() || now.saturating_sub(s.last_seen) >= SESSION_GAP_MS);
        if gone {
            let s = a.session.take().expect("checked above");
            effects.push(session_body(&s, Some(s.last_seen)));
            if s.game.watched && s.last_seen.saturating_sub(s.started_at) >= WORTH_IT_MIN_MS {
                a.asks.push(Ask::WorthIt {
                    session_id: s.id.clone(),
                    game: s.game.name.clone(),
                });
            }
        }
    }
    if let Some(game) = listed {
        match &mut a.session {
            Some(s) => s.last_seen = now,
            None => {
                let s = Session {
                    id: new_id("ses", now),
                    game: game.clone(),
                    started_at: now,
                    last_seen: now,
                };
                effects.push(session_body(&s, None));
                a.session = Some(s);
            }
        }
    }

    // ---- "Add to your games?" (SPEC 4.6a) ----
    if let Some(Playing::Unnamed(exe)) = &playing {
        a.seen_full_screen.retain(|s| &s.exe != exe);
        a.seen_full_screen.insert(
            0,
            Seen {
                exe: exe.clone(),
                title: obs.title.clone(),
                at: obs.now,
            },
        );
        a.seen_full_screen.truncate(SEEN_KEEP);
    }
    match &playing {
        Some(Playing::Unnamed(exe)) if !a.asked.contains(exe) => {
            let seen = match &a.unnamed {
                Some((e, ms)) if e == exe => ms + dt,
                _ => 0,
            };
            if seen >= SUGGEST_AFTER_MS {
                a.asked.push(exe.clone());
                a.asks.push(Ask::AddGame { exe: exe.clone() });
                a.unnamed = None;
            } else {
                a.unnamed = Some((exe.clone(), seen));
            }
        }
        // Time away from it doesn't reset the count; another app in front does.
        _ => {}
    }

    // ---- Break reminders (SPEC 4.6) ----
    let mut show_break = false;
    let mut remind_again = false;
    // A listed game set to let them through: they come up over it, as anywhere else.
    let breaks_during = matches!(&playing, Some(Playing::Listed(g)) if g.breaks_during);
    if !prefs.breaks {
        a.reminder = None;
        a.snoozed_until = None;
        a.stretch_start = None;
    } else {
        // Sitting through a film or a match without touching anything isn't a break.
        let idle = if watching { 0 } else { obs.idle };
        if idle >= BREAK_IDLE_MS {
            if let Some(r) = a.reminder.take() {
                effects.push(break_body(&r, Some("auto_idle"), Some(now)));
            }
            a.stretch_start = None;
            a.snoozed_until = None;
        } else {
            let start = *a.stretch_start.get_or_insert(now.saturating_sub(idle));
            let interval = u64::from(prefs.minutes.max(1)) * MIN;
            let due = match a.snoozed_until {
                Some(until) => now >= until,
                None => now.saturating_sub(start) >= interval,
            };
            if a.reminder.is_none() && due {
                let r = Reminder {
                    id: new_id("brk", now),
                    due_at: now,
                    minutes: now.saturating_sub(start) / MIN,
                    deferred: false,
                    delivered_at: None,
                    popup_ms: None,
                    reminded: false,
                };
                effects.push(break_body(&r, None, None));
                a.reminder = Some(r);
                a.snoozed_until = None;
            }
            if let Some(r) = &mut a.reminder {
                // The loop closes every other popup while busy, so only time without that counts
                // as shown.
                let can_pop_up = popup_free && (breaks_during || (!obs.busy && playing.is_none()));
                let wait =
                    watching && !breaks_during && now.saturating_sub(r.due_at) < MAX_DEFER_MS;
                if r.delivered_at.is_none() && wait {
                    r.deferred = true;
                } else if (r.delivered_at.is_none() && popup_free)
                    || (r.popup_ms.is_none() && can_pop_up)
                {
                    r.delivered_at = Some(now);
                    r.popup_ms = can_pop_up.then_some(0);
                    r.minutes = now.saturating_sub(start) / MIN;
                    effects.push(break_body(r, None, None));
                    show_break = true;
                } else if r.delivered_at.is_some() {
                    show_break = true;
                    if can_pop_up {
                        let shown = r.popup_ms.unwrap_or(0) + dt;
                        r.popup_ms = Some(shown);
                        if shown >= 2 * REMIND_AGAIN_MS {
                            effects.push(break_body(r, Some("ignored"), Some(now)));
                            a.reminder = None;
                            a.stretch_start = Some(now);
                            show_break = false;
                        } else if !r.reminded && shown >= REMIND_AGAIN_MS {
                            r.reminded = true;
                            remind_again = true;
                        }
                    }
                }
            }
        }
    }

    Outcome {
        effects,
        playing,
        show_break,
        remind_again,
        over_game: show_break && breaks_during,
    }
}

/// The answer to a shown reminder: `done`, `snoozed` or `dismissed` (Skip).
pub fn answer_break(a: &mut Activity, outcome: &str, now: u64) -> Option<Effect> {
    let r = a.reminder.take()?;
    match outcome {
        "snoozed" => a.snoozed_until = Some(now + SNOOZE_MS),
        _ => {
            a.stretch_start = Some(now);
            a.snoozed_until = None;
        }
    }
    let outcome = match outcome {
        "done" | "snoozed" | "dismissed" => outcome,
        _ => "dismissed",
    };
    Some(break_body(&r, Some(outcome), Some(now)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::checkins::parse_ms;

    const T0: u64 = 1_800_000_000_000;

    fn game(watched: bool, match_process: Option<&str>) -> Game {
        Game {
            id: "game-0001".into(),
            name: "League".into(),
            process_names: vec!["leagueclientux.exe".into(), "league of legends.exe".into()],
            match_process: match_process.map(str::to_string),
            watched,
            breaks_during: false,
        }
    }

    fn obs(now: u64, idle: u64, fg: &str) -> Observation {
        Observation {
            now,
            idle,
            fg_exe: Some(fg.into()),
            title: String::new(),
            fullscreen: false,
            busy: false,
            youtube_playing: false,
            running: HashSet::from([fg.to_string()]),
            today: "2027-01-11".into(),
        }
    }

    fn breaks_on() -> Prefs {
        Prefs {
            breaks: true,
            ..Prefs::default()
        }
    }

    /// Runs ticks every 15 s from `from` to `to` with the same observation shape.
    fn run(
        a: &mut Activity,
        prefs: &Prefs,
        games: &[Game],
        from: u64,
        to: u64,
        make: impl Fn(u64) -> Observation,
    ) -> Vec<Outcome> {
        let mut out = Vec::new();
        let mut t = from;
        while t <= to {
            out.push(step(a, prefs, games, &make(t), true));
            t += 15_000;
        }
        out
    }

    #[test]
    fn formats_timestamps_the_server_parses() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        let t = parse_ms("2027-03-14T06:30:05.250Z").unwrap();
        assert_eq!(iso(t), "2027-03-14T06:30:05.250Z");
        let leap = parse_ms("2028-02-29T23:59:59.999Z").unwrap();
        assert_eq!(iso(leap), "2028-02-29T23:59:59.999Z");
    }

    #[test]
    fn a_match_process_must_be_running() {
        let games = [game(false, Some("league of legends.exe"))];
        let mut client = obs(T0, 0, "leagueclientux.exe");
        assert_eq!(playing(&client, &games), None);
        client.running.insert("league of legends.exe".into());
        assert!(matches!(playing(&client, &games), Some(Playing::Listed(_))));
    }

    #[test]
    fn full_screen_browsers_are_video_not_games() {
        let mut o = obs(T0, 0, "firefox.exe");
        o.fullscreen = true;
        o.title = "Some talk - YouTube — Mozilla Firefox".into();
        assert_eq!(playing(&o, &[]), None);
        assert_eq!(category(&o, None), Category::Youtube);
        o.fg_exe = Some("eldenring.exe".into());
        assert_eq!(
            playing(&o, &[]),
            Some(Playing::Unnamed("eldenring.exe".into()))
        );
    }

    #[test]
    fn youtube_playing_on_any_screen_needs_a_matching_youtube_window() {
        let media = vec!["Some talk".to_string()];
        let shown = |t: &str| vec![t.to_string(), "Inbox — Mozilla Firefox".to_string()];
        assert!(youtube_playing(
            &media,
            &shown("(2) Some talk - YouTube — Mozilla Firefox")
        ));
        // Playing elsewhere (another site, or a tab that isn't the one shown).
        assert!(!youtube_playing(
            &media,
            &shown("Some talk | Vimeo — Mozilla Firefox")
        ));
        assert!(!youtube_playing(
            &media,
            &shown("Other video - YouTube — Mozilla Firefox")
        ));
        assert!(!youtube_playing(
            &[],
            &shown("Some talk - YouTube — Mozilla Firefox")
        ));
    }

    #[test]
    fn youtube_playing_wins_over_the_window_in_front_and_counts_with_no_input() {
        let mut o = obs(T0, AWAY_MS * 2, "code.exe");
        o.youtube_playing = true;
        assert_eq!(category(&o, None), Category::Youtube);
        let mut a = Activity::default();
        o.today = "2027-01-11".into();
        step(&mut a, &Prefs::default(), &[], &o, true);
        o.now += 30_000;
        step(&mut a, &Prefs::default(), &[], &o, true);
        assert!(a.screen.youtube > 0);
        // A game still comes first.
        let game = Playing::Unnamed("game.exe".into());
        assert_eq!(category(&o, Some(&game)), Category::Games);
    }

    #[test]
    fn categorizes_reddit_by_title() {
        let mut o = obs(T0, 0, "firefox.exe");
        o.title = "r/buildapc — Mozilla Firefox".into();
        assert_eq!(category(&o, None), Category::Reddit);
        o.title = "Inbox — Mozilla Firefox".into();
        assert_eq!(category(&o, None), Category::Other);
        // Only browser titles are looked at.
        o.fg_exe = Some("code.exe".into());
        o.title = "reddit-scraper.ts — Visual Studio Code".into();
        assert_eq!(category(&o, None), Category::Other);
    }

    #[test]
    fn breaks_start_off_and_a_saved_choice_stays() {
        assert!(!Prefs::default().breaks);
        let saved = json!({ "breaks": true, "minutes": 30 });
        let prefs: Prefs = serde_json::from_value(saved).unwrap();
        assert!(prefs.breaks && prefs.minutes == 30);

        let mut a = Activity::default();
        let out = run(&mut a, &Prefs::default(), &[], T0, T0 + 60 * MIN, |t| {
            obs(t, 0, "code.exe")
        });
        assert!(out.iter().all(|o| !o.show_break));
    }

    #[test]
    fn reminds_after_the_interval_and_resets_on_a_5_minute_gap() {
        let prefs = breaks_on();
        let mut a = Activity::default();
        let out = run(&mut a, &prefs, &[], T0, T0 + 49 * MIN, |t| {
            obs(t, 0, "code.exe")
        });
        assert!(out.iter().all(|o| !o.show_break));
        let out = run(&mut a, &prefs, &[], T0 + 50 * MIN, T0 + 50 * MIN, |t| {
            obs(t, 0, "code.exe")
        });
        assert!(out[0].show_break);
        assert_eq!(a.reminder.as_ref().unwrap().minutes, 50);

        // Walking away for 5 min resolves it as a break taken.
        let o = step(
            &mut a,
            &prefs,
            &[],
            &obs(T0 + 56 * MIN, 5 * MIN, "code.exe"),
            true,
        );
        assert!(!o.show_break);
        assert!(a.reminder.is_none() && a.stretch_start.is_none());
        let Effect::Put { body, .. } = o.effects.last().unwrap();
        assert_eq!(body["outcome"], "auto_idle");
    }

    #[test]
    fn a_long_game_shows_it_in_the_tray_after_45_minutes_and_the_popup_after_the_game() {
        let prefs = breaks_on();
        let games = [game(false, None)];
        let mut a = Activity::default();
        let playing_at = |t| obs(t, 0, "league of legends.exe");
        run(&mut a, &prefs, &games, T0, T0 + 60 * MIN, playing_at);
        let r = a.reminder.clone().unwrap();
        assert!(r.deferred && r.delivered_at.is_none());
        // Still in the match 45 min after it was due: the tray and Glance show it.
        let out = run(
            &mut a,
            &prefs,
            &games,
            T0 + 61 * MIN,
            T0 + 95 * MIN,
            playing_at,
        );
        assert!(out.last().unwrap().show_break);
        let r = a.reminder.clone().unwrap();
        assert!(r.delivered_at.is_some() && r.popup_ms.is_none());

        // Two more hours in the match: no popup could show, so it isn't ignored.
        let out = run(
            &mut a,
            &prefs,
            &games,
            T0 + 96 * MIN,
            T0 + 215 * MIN,
            playing_at,
        );
        assert!(out.iter().all(|o| o.show_break && !o.remind_again));
        assert_eq!(a.reminder.as_ref().unwrap().id, r.id);

        // The match ends: the popup comes up, with the time it is by now.
        let end = T0 + 216 * MIN;
        let o = step(&mut a, &prefs, &games, &obs(end, 0, "code.exe"), true);
        assert!(o.show_break);
        let shown = a.reminder.clone().unwrap();
        assert_eq!(
            (shown.delivered_at, shown.popup_ms, shown.minutes),
            (Some(end), Some(0), 216)
        );
        let Effect::Put { body, .. } = o.effects.last().unwrap();
        assert_eq!(body["delivered_at"], iso(end));
        assert_eq!(body["deferred_for_game"], true);

        // Only now does unanswered start to count.
        let out = run(&mut a, &prefs, &games, end + 15_000, end + 20 * MIN, |t| {
            obs(t, 0, "code.exe")
        });
        assert_eq!(out.iter().filter(|o| o.remind_again).count(), 1);
        assert!(!out.last().unwrap().show_break && a.reminder.is_none());
    }

    #[test]
    fn going_back_to_a_game_stops_the_ignored_clock() {
        let prefs = breaks_on();
        let games = [game(false, None)];
        let mut a = Activity::default();
        // Up for 5 min, then another match.
        run(&mut a, &prefs, &games, T0, T0 + 55 * MIN, |t| {
            obs(t, 0, "code.exe")
        });
        let id = a.reminder.as_ref().unwrap().id.clone();
        run(
            &mut a,
            &prefs,
            &games,
            T0 + 55 * MIN + 15_000,
            T0 + 115 * MIN,
            |t| obs(t, 0, "league of legends.exe"),
        );
        let r = a.reminder.as_ref().unwrap();
        assert_eq!((&r.id, r.popup_ms, r.reminded), (&id, Some(5 * MIN), false));
    }

    /// A game that lets break reminders through, in front and full screen.
    fn valheim() -> Game {
        Game {
            id: "game-0002".into(),
            name: "Valheim".into(),
            process_names: vec!["valheim.exe".into()],
            match_process: None,
            watched: false,
            breaks_during: true,
        }
    }

    fn full_screen(now: u64, fg: &str) -> Observation {
        Observation {
            fullscreen: true,
            busy: true,
            ..obs(now, 0, fg)
        }
    }

    #[test]
    fn comes_up_over_a_game_that_lets_reminders_through() {
        let prefs = breaks_on();
        let games = [game(false, None), valheim()];
        let mut a = Activity::default();
        let out = run(&mut a, &prefs, &games, T0, T0 + 50 * MIN, |t| {
            full_screen(t, "valheim.exe")
        });
        let (last, before) = out.split_last().unwrap();
        assert!(before.iter().all(|o| !o.show_break && !o.over_game));
        assert!(last.show_break && last.over_game);
        let r = a.reminder.clone().unwrap();
        assert!(!r.deferred && r.popup_ms == Some(0) && r.minutes == 50);

        // Unanswered, it goes like anywhere else: once more after 10 min, gone after 20.
        let out = run(
            &mut a,
            &prefs,
            &games,
            T0 + 50 * MIN + 15_000,
            T0 + 70 * MIN,
            |t| full_screen(t, "valheim.exe"),
        );
        assert_eq!(out.iter().filter(|o| o.remind_again).count(), 1);
        let last = out.last().unwrap();
        assert!(!last.show_break && !last.over_game && a.reminder.is_none());
        // The time played is still counted, under its own name.
        assert_eq!(a.session.as_ref().unwrap().game.name, "Valheim");
        assert_eq!(a.screen.games, 70 * MIN);
    }

    #[test]
    fn a_reminder_up_in_one_game_waits_through_the_next_that_holds_them() {
        let prefs = breaks_on();
        let games = [game(false, None), valheim()];
        let mut a = Activity::default();
        run(&mut a, &prefs, &games, T0, T0 + 52 * MIN, |t| {
            full_screen(t, "valheim.exe")
        });
        let match_at = T0 + 52 * MIN + 15_000;
        let o = step(
            &mut a,
            &prefs,
            &games,
            &full_screen(match_at, "league of legends.exe"),
            true,
        );
        // Still due, but not over this one.
        assert!(o.show_break && !o.over_game);
        assert_eq!(a.reminder.as_ref().unwrap().popup_ms, Some(2 * MIN));
    }

    #[test]
    fn a_check_in_or_a_pause_holds_it_even_then() {
        let prefs = breaks_on();
        let games = [valheim()];
        let mut a = Activity::default();
        run(&mut a, &prefs, &games, T0, T0 + 49 * MIN, |t| {
            full_screen(t, "valheim.exe")
        });
        let at = T0 + 50 * MIN;
        let o = step(
            &mut a,
            &prefs,
            &games,
            &full_screen(at, "valheim.exe"),
            false,
        );
        assert!(!o.show_break && a.reminder.as_ref().unwrap().delivered_at.is_none());
        let o = step(
            &mut a,
            &prefs,
            &games,
            &full_screen(at + 15_000, "valheim.exe"),
            true,
        );
        assert!(o.over_game);
    }

    #[test]
    fn a_game_without_the_choice_holds_reminders() {
        let v = json!({
            "id": "g1", "name": "Celeste", "process_names": ["Celeste.exe"],
            "match_process": null, "watched": false, "active": true,
        });
        assert!(!Game::from_api(&v).unwrap().breaks_during);
        let mut chosen = v.clone();
        chosen["breaks_during"] = json!(true);
        assert!(Game::from_api(&chosen).unwrap().breaks_during);
        // A list saved by an older build still loads.
        assert!(!serde_json::from_value::<Game>(v).unwrap().breaks_during);
    }

    #[test]
    fn a_full_screen_video_holds_the_popup_too() {
        let prefs = breaks_on();
        let mut a = Activity::default();
        let film = |t| {
            let mut o = obs(t, 0, "vlc.exe");
            o.fullscreen = true;
            o.busy = true;
            o
        };
        run(&mut a, &prefs, &[], T0, T0 + 120 * MIN, film);
        assert!(a.reminder.as_ref().unwrap().popup_ms.is_none());
        let o = step(
            &mut a,
            &prefs,
            &[],
            &obs(T0 + 121 * MIN, 0, "vlc.exe"),
            true,
        );
        assert!(o.show_break);
        assert_eq!(a.reminder.as_ref().unwrap().popup_ms, Some(0));
    }

    #[test]
    fn reads_a_reminder_saved_by_an_older_build() {
        let old = json!({
            "id": "brk-1", "due_at": T0, "minutes": 50, "deferred": false,
            "delivered_at": T0, "reminded": false,
        });
        let r: Reminder = serde_json::from_value(old).unwrap();
        assert_eq!(r.popup_ms, None);
    }

    #[test]
    fn shows_right_away_when_the_game_ends() {
        let prefs = breaks_on();
        let games = [game(false, None)];
        let mut a = Activity::default();
        run(&mut a, &prefs, &games, T0, T0 + 55 * MIN, |t| {
            obs(t, 0, "league of legends.exe")
        });
        let o = step(
            &mut a,
            &prefs,
            &games,
            &obs(T0 + 56 * MIN, 0, "code.exe"),
            true,
        );
        assert!(o.show_break);
    }

    #[test]
    fn reminds_once_more_then_counts_as_ignored() {
        let prefs = breaks_on();
        let mut a = Activity::default();
        // Input keeps coming (e.g. typing) but nobody answers.
        let out = run(&mut a, &prefs, &[], T0, T0 + 71 * MIN, |t| {
            obs(t, 0, "code.exe")
        });
        assert_eq!(out.iter().filter(|o| o.remind_again).count(), 1);
        assert!(a.reminder.is_none());
        assert_eq!(a.stretch_start, Some(T0 + 70 * MIN));
    }

    #[test]
    fn snooze_brings_it_back_in_10_minutes() {
        let prefs = breaks_on();
        let mut a = Activity::default();
        run(&mut a, &prefs, &[], T0, T0 + 50 * MIN, |t| {
            obs(t, 0, "code.exe")
        });
        let e = answer_break(&mut a, "snoozed", T0 + 50 * MIN).unwrap();
        let Effect::Put { body, .. } = e;
        assert_eq!(body["outcome"], "snoozed");
        let out = run(
            &mut a,
            &prefs,
            &[],
            T0 + 50 * MIN + 15_000,
            T0 + 60 * MIN,
            |t| obs(t, 0, "code.exe"),
        );
        assert_eq!(out.iter().filter(|o| o.show_break).count(), 1);
        assert!(out.last().unwrap().show_break);
    }

    #[test]
    fn sessions_end_after_5_minutes_away_and_ask_about_watched_games() {
        let prefs = Prefs::default();
        let games = [game(true, None)];
        let mut a = Activity::default();
        run(&mut a, &prefs, &games, T0, T0 + 50 * MIN, |t| {
            obs(t, 0, "league of legends.exe")
        });
        // A quick alt-tab doesn't end it.
        run(&mut a, &prefs, &games, T0 + 51 * MIN, T0 + 53 * MIN, |t| {
            obs(t, 0, "discord.exe")
        });
        assert!(a.session.is_some());
        run(&mut a, &prefs, &games, T0 + 54 * MIN, T0 + 56 * MIN, |t| {
            obs(t, 0, "league of legends.exe")
        });
        run(&mut a, &prefs, &games, T0 + 57 * MIN, T0 + 63 * MIN, |t| {
            obs(t, 0, "discord.exe")
        });
        assert!(a.session.is_none());
        assert!(matches!(&a.asks[..], [Ask::WorthIt { game, .. }] if game == "League"));
    }

    #[test]
    fn short_sessions_dont_ask() {
        let prefs = Prefs::default();
        let games = [game(true, None)];
        let mut a = Activity::default();
        run(&mut a, &prefs, &games, T0, T0 + 30 * MIN, |t| {
            obs(t, 0, "league of legends.exe")
        });
        run(&mut a, &prefs, &games, T0 + 31 * MIN, T0 + 40 * MIN, |t| {
            obs(t, 0, "code.exe")
        });
        assert!(a.session.is_none() && a.asks.is_empty());
    }

    #[test]
    fn suggests_an_unlisted_full_screen_app_once() {
        let prefs = Prefs::default();
        let mut a = Activity::default();
        let full = |t| {
            let mut o = obs(t, 0, "eldenring.exe");
            o.fullscreen = true;
            o
        };
        run(&mut a, &prefs, &[], T0, T0 + 11 * MIN, full);
        assert_eq!(
            a.asks,
            [Ask::AddGame {
                exe: "eldenring.exe".into()
            }]
        );
        run(&mut a, &prefs, &[], T0 + 12 * MIN, T0 + 30 * MIN, full);
        assert_eq!(a.asks.len(), 1);
    }

    #[test]
    fn an_added_game_keeps_what_was_said_about_breaks() {
        for during in [true, false] {
            let (game, body) = added_game("game-1", "valheim.exe", Some(during));
            assert_eq!(
                (game.name.as_str(), game.breaks_during),
                ("valheim", during)
            );
            assert_eq!(body["breaks_during"], during);
        }
        // Not asked: it's left out, so the server decides.
        let (game, body) = added_game("game-1", "valheim.exe", None);
        assert!(!game.breaks_during && body.get("breaks_during").is_none());
        assert_eq!(body["process_names"], json!(["valheim.exe"]));
    }

    #[test]
    fn remembers_full_screen_apps_for_the_game_search() {
        let prefs = Prefs::default();
        let mut a = Activity::default();
        let full = |exe: &'static str, title: &'static str| {
            move |t| {
                let mut o = obs(t, 0, exe);
                o.fullscreen = true;
                o.title = title.into();
                o
            }
        };
        run(&mut a, &prefs, &[], T0, T0 + MIN, full("a.exe", "Game A"));
        run(
            &mut a,
            &prefs,
            &[],
            T0 + 2 * MIN,
            T0 + 3 * MIN,
            full("b.exe", "Game B"),
        );
        // A browser full screen isn't a game; one in a window isn't full screen.
        run(
            &mut a,
            &prefs,
            &[],
            T0 + 4 * MIN,
            T0 + 5 * MIN,
            full("firefox.exe", "Video"),
        );
        run(&mut a, &prefs, &[], T0 + 6 * MIN, T0 + 7 * MIN, |t| {
            obs(t, 0, "c.exe")
        });
        run(
            &mut a,
            &prefs,
            &[],
            T0 + 8 * MIN,
            T0 + 9 * MIN,
            full("a.exe", "Game A"),
        );
        let seen: Vec<_> = a
            .recently_seen(T0 + 10 * MIN)
            .into_iter()
            .map(|s| s.exe)
            .collect();
        assert_eq!(seen, ["a.exe", "b.exe"]);
        assert_eq!(a.recently_seen(T0 + 9 * MIN + SEEN_FOR_MS).len(), 0);
    }

    #[test]
    fn offers_recent_then_running_programs_for_the_game_search() {
        let seen = [Seen {
            exe: "b.exe".into(),
            title: "Game B".into(),
            at: T0,
        }];
        let windows = [
            ("zed.exe".to_string(), "zed".to_string()),
            ("b.exe".to_string(), "Game B".to_string()),
            ("firefox.exe".to_string(), "Mozilla Firefox".to_string()),
            (
                "applicationframehost.exe".to_string(),
                "Settings".to_string(),
            ),
            ("a.exe".to_string(), "Alpha".to_string()),
            ("a.exe".to_string(), "Alpha, second window".to_string()),
        ];
        let (recent, running) = candidates(&seen, &windows);
        assert_eq!(
            recent.iter().map(|c| c.exe.as_str()).collect::<Vec<_>>(),
            ["b.exe"]
        );
        assert_eq!(
            running.iter().map(|c| c.title.as_str()).collect::<Vec<_>>(),
            ["Alpha", "zed"]
        );
    }

    #[test]
    fn screen_time_counts_until_10_minutes_away_and_full_screen_always() {
        let prefs = Prefs::default();
        let mut a = Activity::default();
        run(&mut a, &prefs, &[], T0, T0 + 10 * MIN, |t| {
            obs(t, 0, "code.exe")
        });
        assert_eq!(a.screen.other, 10 * MIN);
        // Idle 9 minutes still counts; at 10 it stops.
        step(
            &mut a,
            &prefs,
            &[],
            &obs(T0 + 10 * MIN + 15_000, 9 * MIN, "code.exe"),
            true,
        );
        step(
            &mut a,
            &prefs,
            &[],
            &obs(T0 + 10 * MIN + 30_000, AWAY_MS, "code.exe"),
            true,
        );
        assert_eq!(a.screen.other, 10 * MIN + 15_000);
        // A full-screen film with no input still counts, and isn't a game.
        let mut film = obs(T0 + 10 * MIN + 45_000, AWAY_MS * 3, "vlc.exe");
        film.fullscreen = true;
        let o = step(&mut a, &prefs, &[], &film, true);
        assert_eq!(o.playing, None);
        assert_eq!(a.screen.other, 10 * MIN + 30_000);
    }

    #[test]
    fn screen_time_starts_over_on_a_new_day() {
        let prefs = Prefs::default();
        let mut a = Activity::default();
        run(&mut a, &prefs, &[], T0, T0 + 5 * MIN, |t| {
            obs(t, 0, "code.exe")
        });
        let mut next = obs(T0 + 5 * MIN + 15_000, 0, "code.exe");
        next.today = "2027-01-12".into();
        let o = step(&mut a, &prefs, &[], &next, true);
        assert_eq!(a.screen.date, "2027-01-12");
        assert_eq!(a.screen.other, 15_000);
        assert!(
            o.effects
                .iter()
                .any(|Effect::Put { path, .. }| path == "/api/screen-time/2027-01-12")
        );
    }
}
