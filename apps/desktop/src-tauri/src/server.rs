//! The windows' requests to a server on another machine. A browser only accepts certificates that
//! everyone does, and the app's pages may only ask this PC and Tailscale, so the shell asks for
//! them (way.rs). Also the first one, which connects this PC.

use crate::checkins::Engine;
use serde::Serialize;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, ipc};

/// For the slowest there is: setting up backups on a drive that has to wake up.
const LONGEST: Duration = Duration::from_secs(300);

#[derive(Serialize)]
pub struct Reply {
    status: u16,
    body: String,
}

/// Sends a request to the paired server, which can only be a path there. An error means it couldn't
/// be reached.
#[tauri::command]
pub async fn server_request(
    app: AppHandle,
    method: String,
    path: String,
    body: Option<String>,
    timeout_ms: u64,
) -> Result<Reply, String> {
    let answer = ask(&app, method, path, body, timeout_ms).await?;
    Ok(Reply {
        status: answer.status,
        body: String::from_utf8_lossy(&answer.body).into_owned(),
    })
}

/// The same for a file: its bytes, or an error with the server's status.
#[tauri::command]
pub async fn server_file(
    app: AppHandle,
    path: String,
    timeout_ms: u64,
) -> Result<ipc::Response, String> {
    let answer = ask(&app, "GET".into(), path, None, timeout_ms).await?;
    if answer.status == 200 {
        Ok(ipc::Response::new(answer.body))
    } else {
        Err(format!("HTTP {}", answer.status))
    }
}

async fn ask(
    app: &AppHandle,
    method: String,
    path: String,
    body: Option<String>,
    timeout_ms: u64,
) -> Result<crate::api::Answer, String> {
    if !path.starts_with('/') {
        return Err("Not a path".into());
    }
    let timeout = Duration::from_millis(timeout_ms).min(LONGEST);
    on_engine(app, move |engine| {
        engine.request(&method, &path, body, timeout)
    })
    .await
}

/// Why this PC couldn't be connected: the server's own word for it, or `unreachable`,
/// `wrong_certificate` (the code or the link isn't that server's) or `short_code`.
#[tauri::command]
pub async fn connect_server(
    app: AppHandle,
    server_url: String,
    certificate: Option<String>,
    code: String,
) -> Result<(), String> {
    on_engine(&app, move |engine| {
        engine.connect_to(&server_url, certificate, &code)
    })
    .await
}

/// Whether the server was reached at its address away from home.
#[tauri::command]
pub async fn server_is_away(app: AppHandle) -> Result<bool, String> {
    on_engine(&app, |engine| Ok(engine.is_away())).await
}

/// Whether the paired server answers at `url` too, and not some other one. It isn't told who asks.
#[tauri::command]
pub async fn server_answers_at(app: AppHandle, url: String) -> Result<bool, String> {
    on_engine(&app, move |engine| engine.answers_at(&url)).await
}

/// Whether the installer put a server on this PC.
#[tauri::command]
pub fn server_on_this_pc() -> bool {
    // It's in one of two folders next to the app (deploy/installer).
    let app = std::env::current_exe().unwrap_or_default();
    ["server-a", "server-b"]
        .iter()
        .any(|folder| app.with_file_name(folder).is_dir())
}

/// On a thread where it may take its time.
async fn on_engine<T: Send + 'static>(
    app: &AppHandle,
    work: impl FnOnce(&Engine) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let engine = Arc::clone(app.state::<Arc<Engine>>().inner());
    tauri::async_runtime::spawn_blocking(move || work(&engine))
        .await
        .map_err(|e| e.to_string())?
}
