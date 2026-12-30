//! Google's sign-in for a server on another machine (SPEC §4.10). Google sends the browser back to
//! this PC and to nowhere else, so Cairn waits for it here and passes on what it brings. The server
//! knows what it asked Google for, and refuses anything else.

use crate::checkins::Engine;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// As long as the server waits for it (google.ts).
const WAIT: Duration = Duration::from_secs(10 * 60);
const LOOK: Duration = Duration::from_millis(200);
const REQUEST: Duration = Duration::from_secs(5);
/// The server asks Google for the calendars before it answers.
const ANSWER: Duration = Duration::from_secs(60);
const CALLBACK: &str = "/oauth/google?";
const LONGEST_REQUEST: usize = 16 * 1024;

/// The latest sign-in: the one before it stops waiting.
static LATEST: AtomicU64 = AtomicU64::new(0);

/// Waits for Google's answer on this PC. Returns the port, for the server to tell Google.
#[tauri::command]
pub async fn wait_for_google(app: AppHandle) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let engine = Arc::clone(app.state::<Arc<Engine>>().inner());
    let turn = LATEST.fetch_add(1, Ordering::Relaxed) + 1;
    std::thread::Builder::new()
        .name("google".into())
        .spawn(move || {
            wait(
                &listener,
                || LATEST.load(Ordering::Relaxed) == turn,
                |path| {
                    let answer = engine.request("GET", path, None, ANSWER)?;
                    let page = String::from_utf8_lossy(&answer.body).into_owned();
                    Ok((answer.status, page))
                },
            );
        })
        .map_err(|e| e.to_string())?;
    Ok(port)
}

/// Until the sign-in worked, or a newer one was started, or it's been too long.
fn wait(
    listener: &TcpListener,
    wanted: impl Fn() -> bool,
    pass_on: impl Fn(&str) -> Result<(u16, String), String>,
) {
    let started = Instant::now();
    while wanted() && started.elapsed() < WAIT {
        match listener.accept() {
            Ok((stream, _)) => {
                if answer(stream, &pass_on).unwrap_or(false) {
                    return;
                }
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => std::thread::sleep(LOOK),
            Err(_) => return,
        }
    }
}

/// One request from the browser. True once the server said that the sign-in worked.
fn answer(
    mut stream: TcpStream,
    pass_on: impl Fn(&str) -> Result<(u16, String), String>,
) -> std::io::Result<bool> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(REQUEST))?;
    stream.set_write_timeout(Some(REQUEST))?;
    let mut head = Vec::new();
    let mut part = [0; 2048];
    while !head.windows(4).any(|end| end == b"\r\n\r\n") && head.len() < LONGEST_REQUEST {
        match stream.read(&mut part)? {
            0 => break,
            n => head.extend_from_slice(&part[..n]),
        }
    }
    let (status, page) = match callback(&head) {
        Some(path) => pass_on(path).unwrap_or_else(|_| {
            let page = "<!doctype html><meta charset=\"utf-8\"><title>Cairn</title><p>Can't reach your server. Try again in Cairn.</p>";
            (502, page.into())
        }),
        // Such as the browser asking for an icon.
        None => (404, String::new()),
    };
    write!(
        stream,
        "HTTP/1.1 {status} -\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{page}",
        page.len()
    )?;
    stream.flush()?;
    Ok(status == 200)
}

/// The path of Google's redirect, with what it brings.
fn callback(head: &[u8]) -> Option<&str> {
    let line = std::str::from_utf8(head).ok()?.lines().next()?;
    let path = line.strip_prefix("GET ")?.strip_suffix(" HTTP/1.1")?;
    let plain = |b: u8| b.is_ascii_graphic();
    (path.starts_with(CALLBACK) && path.bytes().all(plain)).then_some(path)
}

#[cfg(test)]
mod tests {
    use super::{callback, wait};
    use std::cell::RefCell;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};

    #[test]
    fn takes_googles_redirect_and_nothing_else() {
        let head = |line: &str| format!("{line}\r\nHost: 127.0.0.1\r\n\r\n");
        let good = head("GET /oauth/google?state=a&code=4%2Fb HTTP/1.1");
        assert_eq!(
            callback(good.as_bytes()),
            Some("/oauth/google?state=a&code=4%2Fb")
        );
        for other in [
            "GET /favicon.ico HTTP/1.1",
            "GET /oauth/google HTTP/1.1",
            "GET /api/journal?/oauth/google? HTTP/1.1",
            "POST /oauth/google?state=a HTTP/1.1",
            "GET /oauth/google?a b HTTP/1.1",
            "GET /oauth/google?a",
            "",
        ] {
            assert_eq!(callback(head(other).as_bytes()), None, "{other}");
        }
    }

    #[test]
    fn passes_it_on_and_shows_the_servers_page() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        listener.set_nonblocking(true).expect("nonblocking");
        let at = listener.local_addr().expect("an address");
        let browser = std::thread::spawn(move || {
            ["/favicon.ico", "/oauth/google?no", "/oauth/google?yes"].map(|path| {
                let mut stream = TcpStream::connect(at).expect("connected");
                write!(stream, "GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").expect("sent");
                let mut page = String::new();
                stream.read_to_string(&mut page).expect("an answer");
                page
            })
        });
        let asked = RefCell::new(Vec::new());
        // Only ends once the server said yes.
        wait(
            &listener,
            || true,
            |path| {
                asked.borrow_mut().push(path.to_string());
                let ok = path.ends_with("yes");
                Ok((if ok { 200 } else { 400 }, format!("<p>{ok}</p>")))
            },
        );
        assert_eq!(*asked.borrow(), ["/oauth/google?no", "/oauth/google?yes"]);
        let [icon, no, yes] = browser.join().expect("the browser");
        assert!(icon.starts_with("HTTP/1.1 404 "));
        assert!(no.starts_with("HTTP/1.1 400 ") && no.ends_with("<p>false</p>"));
        assert!(yes.starts_with("HTTP/1.1 200 ") && yes.ends_with("<p>true</p>"));
    }
}
