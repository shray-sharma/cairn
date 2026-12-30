//! A page of Settings opened from another window. The main window is made anew each time it's
//! opened, so the page waits here until that window takes it: as it starts, or when it's told.

use serde::{Deserialize, Serialize};
use std::sync::{Mutex, PoisonError};

/// Settings' pages, by their names in apps/web (`SettingsPage` in desktop.ts). A command that's
/// given any other name fails.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Page {
    Day,
    Basics,
    Breaks,
    Games,
    Calendar,
    Journal,
    Desktop,
    Devices,
    Server,
}

/// The page that was asked for and hasn't been shown yet.
#[derive(Default)]
pub struct Waiting(Mutex<Option<Page>>);

impl Waiting {
    /// The latest one wins.
    pub fn ask(&self, page: Page) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(page);
    }

    /// Gives it once: the next main window opens as usual.
    pub fn take(&self) -> Option<Page> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).take()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    #[test]
    fn only_known_pages() {
        for name in [
            "day", "basics", "breaks", "games", "calendar", "journal", "desktop", "devices",
            "server",
        ] {
            let page: Page = from_value(json!(name)).expect(name);
            assert_eq!(json!(page), json!(name));
        }
        for name in ["", "Server", "history", "server/../day"] {
            assert!(from_value::<Page>(json!(name)).is_err(), "{name}");
        }
    }

    #[test]
    fn a_page_is_given_once() {
        let waiting = Waiting::default();
        assert_eq!(waiting.take(), None);
        waiting.ask(Page::Server);
        waiting.ask(Page::Calendar);
        assert_eq!(waiting.take(), Some(Page::Calendar));
        assert_eq!(waiting.take(), None);
    }
}
