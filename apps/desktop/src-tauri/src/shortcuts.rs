//! Cairn's global shortcuts (SPEC 4.9b): capture and the Glance window. Each is changed in Settings,
//! kept on this PC, and written the way it's shown: "Ctrl+Alt+Space".
//!
//! Games: the shortcuts work there too (owner, 2026-12-27). Only a mouse button's keys are let go of
//! while a full-screen app or a listed game is in front, because the game may use that button.
//! Nothing here injects input or looks inside other processes.

use crate::checkins::Engine;
use crate::{activity, capture, glance};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Emitter, Manager, State, Wry};
use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutEvent, ShortcutState,
};

const CHANGED: &str = "shortcuts-changed";
/// Settings lets them go while it waits for new keys. It says when it's done; this is for when it
/// can't, so they always come back.
const RECORDING_ENDS: Duration = Duration::from_secs(60);

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Which {
    Capture,
    Glance,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(default)]
pub struct Prefs {
    pub capture: String,
    pub glance: String,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            capture: "Ctrl+Alt+Space".into(),
            glance: "Ctrl+Alt+G".into(),
        }
    }
}

impl Prefs {
    /// Its keys. One that can't be read (the file was edited) is the default.
    fn keys(&self, which: Which) -> Shortcut {
        let of = |prefs: &Self| match which {
            Which::Capture => parse(&prefs.capture),
            Which::Glance => parse(&prefs.glance),
        };
        of(self)
            .or_else(|| of(&Self::default()))
            .expect("the defaults can be read")
    }

    fn set(&mut self, which: Which, keys: Shortcut) {
        let text = text(keys);
        match which {
            Which::Capture => self.capture = text,
            Which::Glance => self.glance = text,
        }
    }

    /// Every key Cairn listens for and what it does. Ctrl+F13 opens capture too: what the owner's
    /// mouse button sends (mapped in G HUB), and no keyboard has it.
    fn all(&self) -> Vec<(Shortcut, Which)> {
        let mut all = vec![
            (self.keys(Which::Capture), Which::Capture),
            (self.keys(Which::Glance), Which::Glance),
        ];
        let mouse = Shortcut::new(Some(Modifiers::CONTROL), Code::F13);
        if !all.iter().any(|(keys, _)| *keys == mouse) {
            all.push((mouse, Which::Capture));
        }
        all
    }
}

/// "G", "1", "Up", "F13": the keys that can be chosen. The rest are left alone: their place differs
/// between keyboards (punctuation), or they mean something everywhere (Enter, Delete).
fn key_name(key: Code) -> Option<String> {
    let name = key.to_string();
    for prefix in ["Key", "Digit", "Arrow"] {
        if let Some(rest) = name.strip_prefix(prefix) {
            return Some(rest.into());
        }
    }
    let known = function_key(&name).is_some()
        || ["Space", "Insert", "Home", "End", "PageUp", "PageDown"].contains(&name.as_str());
    known.then_some(name)
}

/// The number of "F13".
fn function_key(name: &str) -> Option<u32> {
    name.strip_prefix('F')?.parse().ok()
}

/// Two of Ctrl, Alt and Shift with a key, so that no app loses a key of its own (Ctrl+C, Alt+F4).
/// F13 to F24 are on no keyboard, only in a mouse's software, so they're fine alone.
fn parse(keys: &str) -> Option<Shortcut> {
    let shortcut: Shortcut = keys.parse().ok()?;
    key_name(shortcut.key)?;
    let mods = [Modifiers::CONTROL, Modifiers::ALT, Modifiers::SHIFT]
        .into_iter()
        .filter(|m| shortcut.mods.contains(*m))
        .count();
    let fine = !shortcut.mods.contains(Modifiers::SUPER) && (mods >= 2 || from_mouse(shortcut.key));
    fine.then_some(shortcut)
}

/// F13 to F24: only a mouse button's software sends them.
fn from_mouse(key: Code) -> bool {
    function_key(&key.to_string()).is_some_and(|n| n >= 13)
}

/// Whether they do something now. In a game a mouse button is the game's.
fn works(keys: Shortcut, in_game: bool) -> bool {
    !(in_game && from_mouse(keys.key))
}

/// As it's shown.
fn text(keys: Shortcut) -> String {
    let mut text = String::new();
    for (modifier, name) in [
        (Modifiers::CONTROL, "Ctrl+"),
        (Modifiers::ALT, "Alt+"),
        (Modifiers::SHIFT, "Shift+"),
    ] {
        if keys.mods.contains(modifier) {
            text.push_str(name);
        }
    }
    text + &key_name(keys.key).unwrap_or_default()
}

/// What Windows has given Cairn so far.
///
/// Registering waits for the main thread, so the main thread must never wait for this.
#[derive(Default)]
struct Held {
    registered: Vec<Shortcut>,
    /// Asked for and refused: another app has them. Asked for again until it lets go.
    taken: Vec<Shortcut>,
    recording: Option<Instant>,
}

static HELD: Mutex<Held> = Mutex::new(Held {
    registered: Vec::new(),
    taken: Vec::new(),
    recording: None,
});

fn held() -> MutexGuard<'static, Held> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Held {
    fn is_recording(&self) -> bool {
        self.recording
            .is_some_and(|at| at.elapsed() < RECORDING_ENDS)
    }

    /// Asks Windows for the ones that should work now, and lets go of the others.
    fn sync(&mut self, app: &AppHandle) {
        let all = app.state::<Arc<Engine>>().shortcut_prefs().all();
        let before = self.taken.clone();
        let (recording, in_game) = (self.is_recording(), activity::game_in_front());
        let wanted = |keys: &Shortcut| {
            !recording && works(*keys, in_game) && all.iter().any(|(k, _)| k == keys)
        };
        let shortcuts = app.global_shortcut();
        self.registered
            .retain(|keys| wanted(keys) || shortcuts.unregister(*keys).is_err());
        self.taken.retain(|keys| all.iter().any(|(k, _)| k == keys));
        for (keys, _) in &all {
            if wanted(keys) && !self.registered.contains(keys) {
                self.register(app, *keys);
            }
        }
        if self.taken != before {
            let _ = app.emit(CHANGED, ());
        }
    }

    fn register(&mut self, app: &AppHandle, keys: Shortcut) -> bool {
        let refused = app.global_shortcut().register(keys).err();
        if let Some(e) = &refused {
            // Reported once, not at every try.
            if !self.taken.contains(&keys) {
                eprintln!("shortcut {}: {e}", text(keys));
                self.taken.push(keys);
            }
        } else {
            self.registered.push(keys);
            self.taken.retain(|k| *k != keys);
        }
        refused.is_none()
    }
}

pub fn plugin() -> TauriPlugin<Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app: &AppHandle, keys: &Shortcut, event: ShortcutEvent| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            let all = app.state::<Arc<Engine>>().shortcut_prefs().all();
            match all.iter().find(|(k, _)| k == keys) {
                Some((_, Which::Capture)) => capture::open(app),
                Some((_, Which::Glance)) => glance::toggle(app),
                None => {}
            }
        })
        .build()
}

/// Every couple of seconds: a game may have come to the front or left it, or another app let go of its keys.
pub fn tick(app: &AppHandle) {
    held().sync(app);
}

#[derive(Serialize)]
pub struct Info {
    keys: String,
    /// Another app has them, so they do nothing here.
    taken: bool,
}

#[derive(Serialize)]
pub struct Shortcuts {
    capture: Info,
    glance: Info,
}

// These are async, so they run off the main thread: they wait for `HELD` (see there).

#[tauri::command]
pub async fn shortcuts(engine: State<'_, Arc<Engine>>) -> Result<Shortcuts, ()> {
    let prefs = engine.shortcut_prefs();
    let held = held();
    let info = |which| {
        let keys = prefs.keys(which);
        Info {
            keys: text(keys),
            taken: held.taken.contains(&keys),
        }
    };
    Ok(Shortcuts {
        capture: info(Which::Capture),
        glance: info(Which::Glance),
    })
}

/// Settings waits for new keys, or is done: meanwhile Cairn's own go to the page instead.
#[tauri::command]
pub async fn record_shortcut(app: AppHandle, on: bool) {
    let mut held = held();
    held.recording = on.then(Instant::now);
    held.sync(&app);
}

/// Changes one of them. Fails with a word for what's wrong, and then nothing has changed.
#[tauri::command]
pub async fn set_shortcut(
    app: AppHandle,
    engine: State<'_, Arc<Engine>>,
    which: Which,
    keys: String,
) -> Result<(), &'static str> {
    let keys = parse(&keys).ok_or("invalid")?;
    let mut prefs = engine.shortcut_prefs();
    let other = match which {
        Which::Capture => Which::Glance,
        Which::Glance => Which::Capture,
    };
    if prefs.keys(other) == keys {
        return Err("used");
    }
    let mut held = held();
    if !held.registered.contains(&keys) && !held.register(&app, keys) {
        // Not one that Cairn should keep asking for, unless it was already.
        if prefs.keys(which) != keys {
            held.taken.retain(|k| *k != keys);
        }
        return Err("taken");
    }
    prefs.set(which, keys);
    engine.set_shortcut_prefs(prefs);
    held.recording = None;
    held.sync(&app);
    let _ = app.emit(CHANGED, ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    #[test]
    fn shown_as_written() {
        for keys in [
            "Ctrl+Alt+Space",
            "Ctrl+Alt+G",
            "Ctrl+Shift+1",
            "Alt+Shift+Up",
            "Ctrl+Alt+Shift+PageDown",
            "Ctrl+Alt+F4",
            "Ctrl+F13",
            "F24",
        ] {
            assert_eq!(parse(keys).map(text).as_deref(), Some(keys));
        }
        assert_eq!(
            parse("shift+alt+ctrl+KeyK").map(text).as_deref(),
            Some("Ctrl+Alt+Shift+K")
        );
    }

    #[test]
    fn no_app_loses_its_own_keys() {
        for keys in [
            "",
            "Ctrl+Alt",
            "G",
            "Ctrl+C",
            "Alt+F4",
            "Shift+F12",
            "F5",
            "Ctrl+Alt+Delete",
            "Ctrl+Shift+Escape",
            "Ctrl+Alt+;",
            "Super+Shift+S",
            "Ctrl+Alt+Super+F13",
            "Ctrl+Alt+G+H",
        ] {
            assert_eq!(parse(keys), None, "{keys}");
        }
    }

    #[test]
    fn the_mouse_opens_capture_until_its_key_is_chosen() {
        let does = |prefs: &Prefs, keys: &str| {
            let keys = parse(keys).unwrap();
            let found: Vec<Which> = prefs
                .all()
                .iter()
                .filter(|(k, _)| *k == keys)
                .map(|(_, w)| *w)
                .collect();
            assert!(found.len() <= 1, "registered twice");
            found.first().copied()
        };
        let mut prefs = Prefs::default();
        assert_eq!(does(&prefs, "Ctrl+Alt+Space"), Some(Which::Capture));
        assert_eq!(does(&prefs, "Ctrl+Alt+G"), Some(Which::Glance));
        assert_eq!(does(&prefs, "Ctrl+F13"), Some(Which::Capture));
        prefs.set(Which::Capture, parse("Ctrl+F13").unwrap());
        assert_eq!(does(&prefs, "Ctrl+F13"), Some(Which::Capture));
        assert_eq!(does(&prefs, "Ctrl+Alt+Space"), None);
        prefs = Prefs::default();
        prefs.set(Which::Glance, parse("Ctrl+F13").unwrap());
        assert_eq!(does(&prefs, "Ctrl+F13"), Some(Which::Glance));
    }

    #[test]
    fn a_game_keeps_the_mouse_buttons_only() {
        for (keys, in_games) in [
            ("Ctrl+Alt+Space", true),
            ("Ctrl+Alt+G", true),
            ("Ctrl+Alt+F12", true),
            ("Ctrl+F13", false),
            ("Ctrl+Alt+F13", false),
            ("F24", false),
        ] {
            let keys = parse(keys).unwrap();
            assert_eq!(works(keys, true), in_games, "{keys}");
            assert!(works(keys, false), "{keys}");
        }
    }

    #[test]
    fn keys_that_cannot_be_read_are_the_defaults() {
        let prefs: Prefs = from_value(json!({ "glance": "Ctrl+C" })).unwrap();
        assert_eq!(text(prefs.keys(Which::Capture)), "Ctrl+Alt+Space");
        assert_eq!(text(prefs.keys(Which::Glance)), "Ctrl+Alt+G");
    }
}
