//! Small JSON files in the app data folder: the cached schedule, per-slot state and the offline
//! queue. Debug builds use a separate folder, like the separate pairing entry.

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// Claimed here (or shown offline) and waiting for an answer.
    Shown,
    /// Answered here; the popup may still be open (the 2am follow-up).
    Answered,
    /// Handed to the phone after 10 min idle, or another device had it. Not shown again here.
    Done,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SlotState {
    pub phase: Phase,
    /// The server's check-in id, needed to release it.
    #[serde(default)]
    pub checkin_id: Option<String>,
    /// Reused by every answer for the slot, so the server updates one answer.
    #[serde(default)]
    pub answer_id: Option<String>,
    /// Shown without the server's OK (it couldn't be reached), so another device may show it too.
    #[serde(default)]
    pub offline: bool,
    /// The schedule's entry for the slot. The schedule drops it once its window is over, and the
    /// check-in can still be on screen then.
    #[serde(default)]
    pub slot: Option<Value>,
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct State {
    /// Keyed by `slot|logical_date`.
    pub slots: BTreeMap<String, SlotState>,
    #[serde(default)]
    pub day_start: crate::daystart::DayStart,
    #[serde(default)]
    pub day_start_prefs: crate::daystart::Prefs,
    /// Breaks, play sessions and screen time (SPEC 4.6).
    #[serde(default)]
    pub activity: crate::activity::Activity,
    #[serde(default)]
    pub activity_prefs: crate::activity::Prefs,
    /// The server's game list, kept for offline starts.
    #[serde(default)]
    pub games: Vec<crate::activity::Game>,
    #[serde(default)]
    pub glance_prefs: crate::glance::Prefs,
    #[serde(default)]
    pub shortcut_prefs: crate::shortcuts::Prefs,
    #[serde(default)]
    pub updates: crate::updates::Saved,
    /// "Pause reminders 1h" from the tray: no popups or breaks until then (ms).
    #[serde(default)]
    pub paused_until: Option<u64>,
    /// The server this PC was removed from (SPEC 4.13), until it's paired again.
    #[serde(default)]
    pub removed_from: Option<String>,
}

/// A write waiting to reach the server. The body is the API payload as the UI built it.
#[derive(Serialize, Deserialize, Clone)]
pub struct QueuedOp {
    pub id: String,
    pub method: String,
    pub path: String,
    pub body: Value,
}

pub fn key(slot: &str, logical_date: &str) -> String {
    format!("{slot}|{logical_date}")
}

pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(app_data: &Path) -> Self {
        let dir = if cfg!(debug_assertions) {
            app_data.join("dev")
        } else {
            app_data.to_path_buf()
        };
        let _ = fs::create_dir_all(&dir);
        Self { dir }
    }

    fn read<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        let text = fs::read_to_string(self.dir.join(name)).ok()?;
        serde_json::from_str(&text).ok()
    }

    /// Writes via a temp file and rename, so a crash never leaves half a file.
    fn write<T: Serialize>(&self, name: &str, value: &T) {
        let Ok(text) = serde_json::to_string_pretty(value) else {
            return;
        };
        let tmp = self.dir.join(format!("{name}.tmp"));
        if fs::write(&tmp, text).is_ok() {
            let _ = fs::rename(&tmp, self.dir.join(name));
        }
    }

    pub fn schedule(&self) -> Option<Value> {
        self.read("schedule.json")
    }

    pub fn save_schedule(&self, schedule: &Value) {
        self.write("schedule.json", schedule);
    }

    pub fn delete_schedule(&self) {
        let _ = fs::remove_file(self.dir.join("schedule.json"));
    }

    /// Whether Cairn has saved anything on this Windows account before.
    pub fn has_state(&self) -> bool {
        self.dir.join("state.json").exists()
    }

    pub fn state(&self) -> State {
        self.read("state.json").unwrap_or_default()
    }

    pub fn save_state(&self, state: &State) {
        self.write("state.json", state);
    }

    pub fn queue(&self) -> Vec<QueuedOp> {
        self.read("queue.json").unwrap_or_default()
    }

    pub fn save_queue(&self, queue: &[QueuedOp]) {
        self.write("queue.json", &queue);
    }
}
