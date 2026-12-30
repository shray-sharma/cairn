//! The device pairing (server URL, device id, bearer token), kept in Windows Credential
//! Manager rather than a file. Each edition has its own entry, and so do debug builds, so a dev
//! or test pairing never overwrites the real one.

use serde::{Deserialize, Serialize};
use std::sync::{Mutex, MutexGuard, OnceLock};

/// The entry's name, set once at startup.
static SERVICE: OnceLock<String> = OnceLock::new();
const ACCOUNT: &str = "pairing";

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Pairing {
    pub server_url: String,
    pub device_id: String,
    pub token: String,
    /// The SHA-256 of the server's own certificate, if this PC was connected to it on the home
    /// network. Only then are there the other two (way.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub certificate: Option<String>,
    /// Its address away from home.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub away_url: Option<String>,
    /// Windows' id of the network where the server last answered at home.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network: Option<String>,
}

/// Picks the entry for this app. Comes before anything else here.
pub fn init(identifier: &str) {
    let _ = SERVICE.set(service(identifier, cfg!(debug_assertions)));
}

/// `app.cairn.desktop` is `cairn-desktop`, `app.cairn.desktop.test` is `cairn-desktop-test`.
fn service(identifier: &str, debug: bool) -> String {
    if debug {
        return "cairn-desktop-dev".into();
    }
    identifier
        .strip_prefix("app.")
        .unwrap_or(identifier)
        .replace('.', "-")
}

fn entry() -> Result<keyring::Entry, String> {
    let service = SERVICE.get().ok_or("no credential name yet")?;
    keyring::Entry::new(service, ACCOUNT).map_err(|e| e.to_string())
}

/// The saved pairing, for the background loop. Errors read as unpaired.
pub fn load_saved() -> Option<Pairing> {
    load().ok().flatten()
}

pub fn load() -> Result<Option<Pairing>, String> {
    match entry()?.get_password() {
        Ok(json) => serde_json::from_str(&json)
            .map(Some)
            .map_err(|e| e.to_string()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Held for every change, so `update` can't bring back what's just gone.
static CHANGING: Mutex<()> = Mutex::new(());

fn changing() -> MutexGuard<'static, ()> {
    CHANGING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn write(pairing: &Pairing) -> Result<(), String> {
    let json = serde_json::to_string(pairing).map_err(|e| e.to_string())?;
    entry()?.set_password(&json).map_err(|e| e.to_string())
}

pub fn save(pairing: &Pairing) -> Result<(), String> {
    let _guard = changing();
    write(pairing)
}

/// Changes what's known of the server, unless this PC was unpaired or paired again meanwhile.
pub fn update(token: &str, change: impl FnOnce(&mut Pairing)) -> Result<(), String> {
    let _guard = changing();
    match load()? {
        Some(mut pairing) if pairing.token == token => {
            change(&mut pairing);
            write(&pairing)
        }
        _ => Ok(()),
    }
}

pub fn clear() -> Result<(), String> {
    let _guard = changing();
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::{Pairing, service};

    #[test]
    fn a_pairing_from_before_still_opens_and_stays_the_same() {
        let old = r#"{"server_url":"http://127.0.0.1:4180","device_id":"d","token":"t"}"#;
        let read: Pairing = serde_json::from_str(old).expect("a pairing");
        assert!(read.certificate.is_none());
        assert_eq!(serde_json::to_string(&read).expect("json"), old);
    }

    #[test]
    fn each_edition_has_its_own_entry() {
        // The first is where existing pairings are.
        assert_eq!(service("app.cairn.desktop", false), "cairn-desktop");
        assert_eq!(
            service("app.cairn.desktop.test", false),
            "cairn-desktop-test"
        );
        assert_eq!(service("app.cairn.desktop.dev", true), "cairn-desktop-dev");
        assert_eq!(service("app.cairn.desktop", true), "cairn-desktop-dev");
    }
}
