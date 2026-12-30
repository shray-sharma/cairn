//! Tailscale on this PC (SPEC 4.14), for phones to sync away from home. Cairn only reads what it
//! serves: the person installs it, and turns it on with a command.

use crate::win;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;

const DOWNLOAD: &str = "https://tailscale.com/download/windows";

/// The usual port first, then ones to go to if Tailscale serves something else there.
const PORTS: [u16; 4] = [443, 8443, 10443, 4443];

#[derive(Serialize, PartialEq, Debug)]
pub struct Tailscale {
    installed: bool,
    /// Where Cairn is in the person's own network, `https://pc-name.tailnet.ts.net`, once it's
    /// served there.
    address: Option<String>,
    /// The port to serve it on.
    https_port: u16,
}

/// How Tailscale is set up for the server on `port`.
#[tauri::command]
pub async fn tailscale(port: u16) -> Result<Tailscale, String> {
    tauri::async_runtime::spawn_blocking(move || look(port))
        .await
        .map_err(|e| e.to_string())
}

/// Opens Tailscale's page to download it.
#[tauri::command]
pub async fn get_tailscale() -> Result<(), String> {
    if win::open_in_browser(DOWNLOAD) {
        Ok(())
    } else {
        Err("Couldn't open the browser".into())
    }
}

fn look(port: u16) -> Tailscale {
    let exe = program();
    let installed = exe.is_file();
    let served = if installed { serving(exe) } else { None }.unwrap_or_default();
    Tailscale {
        installed,
        address: served.address(port),
        https_port: served.free_port(),
    }
}

/// By its full path: another program with that name isn't it.
fn program() -> PathBuf {
    let files = std::env::var_os("ProgramFiles").unwrap_or_else(|| r"C:\Program Files".into());
    PathBuf::from(files).join(r"Tailscale\tailscale.exe")
}

/// None while it's signed out or not running.
fn serving(exe: PathBuf) -> Option<Served> {
    let output = Command::new(exe)
        .args(["serve", "status", "--json"])
        .creation_flags(win::CREATE_NO_WINDOW)
        .output()
        .ok()?;
    serde_json::from_slice(&output.stdout).ok()
}

/// The part of Tailscale's settings that matters here. It leaves out what's empty.
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "PascalCase")]
struct Served {
    #[serde(rename = "TCP")]
    tcp: HashMap<String, Port>,
    /// By `pc-name.tailnet.ts.net:443`.
    web: HashMap<String, Site>,
    /// Open to the whole internet.
    allow_funnel: HashMap<String, bool>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Port {
    #[serde(rename = "HTTPS")]
    https: bool,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "PascalCase")]
struct Site {
    handlers: HashMap<String, Handler>,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "PascalCase")]
struct Handler {
    proxy: String,
}

impl Served {
    /// Never one that's open to the internet (SPEC §6).
    fn address(&self, port: u16) -> Option<String> {
        let ours = [
            format!("http://127.0.0.1:{port}"),
            format!("http://localhost:{port}"),
        ];
        let mut found: Vec<_> = self
            .web
            .iter()
            .filter(|(at, site)| {
                let whole = site
                    .handlers
                    .get("/")
                    .map(|h| h.proxy.trim_end_matches('/'));
                whole.is_some_and(|proxy| ours.iter().any(|url| url == proxy))
                    && !self.allow_funnel.get(*at).is_some_and(|open| *open)
            })
            .filter_map(|(at, _)| at.rsplit_once(':'))
            .filter(|(_, at)| self.tcp.get(*at).is_some_and(|p| p.https))
            .collect();
        // The usual port first.
        found.sort_by_key(|(_, at)| (*at != "443", *at));
        found.first().map(|(host, at)| match *at {
            "443" => format!("https://{host}"),
            at => format!("https://{host}:{at}"),
        })
    }

    fn free_port(&self) -> u16 {
        let free = |port: &u16| !self.tcp.contains_key(&port.to_string());
        PORTS.into_iter().find(free).unwrap_or(PORTS[0])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn served(json: &str) -> Served {
        serde_json::from_str(json).unwrap()
    }

    /// One site as Tailscale 1.104 writes it.
    fn site(at: &str, proxy: &str) -> String {
        format!(r#""pc-name.tailnet.ts.net:{at}":{{"Handlers":{{"/":{{"Proxy":"{proxy}"}}}}}}"#)
    }

    #[test]
    fn finds_the_server() {
        let web = site("443", "http://127.0.0.1:4180");
        let s = served(&format!(
            r#"{{"TCP":{{"443":{{"HTTPS":true}}}},"Web":{{{web}}}}}"#
        ));
        assert_eq!(
            s.address(4180).as_deref(),
            Some("https://pc-name.tailnet.ts.net")
        );
        // Another server on this PC goes beside it, not in its place.
        assert_eq!(s.address(4280), None);
        assert_eq!(s.free_port(), 8443);
    }

    #[test]
    fn beside_something_else() {
        let (first, second) = (
            site("443", "http://127.0.0.1:3000"),
            site("8443", "http://localhost:4180/"),
        );
        let s = served(&format!(
            r#"{{"TCP":{{"443":{{"HTTPS":true}},"8443":{{"HTTPS":true}}}},"Web":{{{first},{second}}}}}"#
        ));
        assert_eq!(
            s.address(4180).as_deref(),
            Some("https://pc-name.tailnet.ts.net:8443")
        );
        assert_eq!(s.free_port(), 10443);
    }

    #[test]
    fn never_without_encryption_or_open_to_the_internet() {
        let plain = site("80", "http://127.0.0.1:4180");
        let s = served(&format!(
            r#"{{"TCP":{{"80":{{"HTTP":true}}}},"Web":{{{plain}}}}}"#
        ));
        assert_eq!(s.address(4180), None);
        let open = site("443", "http://127.0.0.1:4180");
        let s = served(&format!(
            r#"{{"TCP":{{"443":{{"HTTPS":true}}}},"Web":{{{open}}},"AllowFunnel":{{"pc-name.tailnet.ts.net:443":true}}}}"#
        ));
        assert_eq!(s.address(4180), None);
    }

    #[test]
    fn serving_nothing() {
        let s = served("{}");
        assert_eq!((s.address(4180), s.free_port()), (None, 443));
    }
}
