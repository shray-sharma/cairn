//! Day start (SPEC 4.9d): a popup on the first PC use of a logical day that points at the day's
//! events, picks and open tasks. Later brings it back after a while, a few times at most; opening
//! Cairn any way ends it for the day, but an open Glance window doesn't. Pure rules here; the
//! check-in engine shows the popup.

use serde::{Deserialize, Serialize};

/// Counts as "using the PC": input this recently.
pub const IN_USE_MS: u64 = 60_000;

/// The owner's settings, kept on the desktop (the feature is desktop-only).
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub struct Prefs {
    pub enabled: bool,
    /// How long Later hides it.
    pub later_minutes: u32,
    /// How many times it comes back after the first.
    pub repeats: u32,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            enabled: true,
            later_minutes: 120,
            repeats: 2,
        }
    }
}

/// Where today's day start stands.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Eq, Debug)]
pub struct DayStart {
    /// The logical date this is about; a new day starts over.
    pub date: String,
    /// How many times it has been shown today.
    pub shown: u32,
    /// Shown now and not answered.
    pub showing: bool,
    /// Not before this (epoch ms); set by Later.
    pub next_at: u64,
    /// Cairn was opened today: done.
    pub opened: bool,
}

/// Advances the state for this moment. Returns true if it changed (so it's saved).
/// `busy`: a full-screen game or app is in front, so nothing new shows.
pub fn step(s: &mut DayStart, prefs: &Prefs, today: &str, now: u64, idle: u64, busy: bool) -> bool {
    let before = s.clone();
    if s.date != today {
        *s = DayStart {
            date: today.to_string(),
            ..DayStart::default()
        };
    }
    if !prefs.enabled || s.opened {
        s.showing = false;
    } else if !s.showing
        && !busy
        && idle < IN_USE_MS
        && now >= s.next_at
        && s.shown <= prefs.repeats
    {
        s.showing = true;
        s.shown += 1;
    }
    *s != before
}

pub fn later(s: &mut DayStart, prefs: &Prefs, now: u64) {
    s.showing = false;
    s.next_at = now + u64::from(prefs.later_minutes) * 60_000;
}

/// Cairn was opened (the main window got focus). Returns true if that changed anything.
pub fn opened(s: &mut DayStart, today: &str) -> bool {
    if s.date != today {
        *s = DayStart {
            date: today.to_string(),
            ..DayStart::default()
        };
    }
    if s.opened {
        return false;
    }
    s.opened = true;
    s.showing = false;
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: u64 = 60_000;
    const P: Prefs = Prefs {
        enabled: true,
        later_minutes: 120,
        repeats: 2,
    };

    fn fresh() -> DayStart {
        DayStart::default()
    }

    #[test]
    fn shows_on_first_use_of_a_new_day() {
        let mut s = fresh();
        // Away from the PC: nothing yet.
        assert!(step(&mut s, &P, "2026-12-14", 0, 10 * MIN, false));
        assert!(!s.showing);
        assert!(step(&mut s, &P, "2026-12-14", MIN, 5_000, false));
        assert!(s.showing);
        assert_eq!(s.shown, 1);
        // Stays up, and isn't counted again, while it waits for an answer.
        assert!(!step(&mut s, &P, "2026-12-14", 2 * MIN, 0, false));
        assert_eq!(s.shown, 1);
    }

    #[test]
    fn holds_during_a_game() {
        let mut s = fresh();
        step(&mut s, &P, "2026-12-14", 0, 0, true);
        assert!(!s.showing);
        step(&mut s, &P, "2026-12-14", MIN, 0, false);
        assert!(s.showing);
    }

    #[test]
    fn later_brings_it_back_at_most_twice() {
        let mut s = fresh();
        let mut now = 0;
        for round in 1..=3 {
            step(&mut s, &P, "2026-12-14", now, 0, false);
            assert!(s.showing, "round {round}");
            later(&mut s, &P, now);
            assert!(!s.showing);
            step(&mut s, &P, "2026-12-14", now + 119 * MIN, 0, false);
            assert!(!s.showing, "too early in round {round}");
            now += 120 * MIN;
        }
        // Three shows (the first and two more): done for the day.
        step(&mut s, &P, "2026-12-14", now, 0, false);
        assert!(!s.showing);
        // The next day starts over.
        step(&mut s, &P, "2026-12-15", now + MIN, 0, false);
        assert!(s.showing);
        assert_eq!(s.shown, 1);
    }

    #[test]
    fn opening_cairn_ends_it_for_the_day() {
        let mut s = fresh();
        step(&mut s, &P, "2026-12-14", 0, 0, false);
        assert!(opened(&mut s, "2026-12-14"));
        assert!(!s.showing);
        assert!(!opened(&mut s, "2026-12-14"));
        step(&mut s, &P, "2026-12-14", 500 * MIN, 0, false);
        assert!(!s.showing);
        step(&mut s, &P, "2026-12-15", 600 * MIN, 0, false);
        assert!(s.showing);
    }

    #[test]
    fn opening_before_it_shows_counts() {
        let mut s = fresh();
        opened(&mut s, "2026-12-14");
        step(&mut s, &P, "2026-12-14", 0, 0, false);
        assert!(!s.showing);
    }

    #[test]
    fn off_hides_it() {
        let mut s = fresh();
        step(&mut s, &P, "2026-12-14", 0, 0, false);
        let off = Prefs {
            enabled: false,
            ..P
        };
        step(&mut s, &off, "2026-12-14", MIN, 0, false);
        assert!(!s.showing);
    }
}
