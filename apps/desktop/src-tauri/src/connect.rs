//! Connecting by itself (M18). The installer leaves a file with a code that works once, which only
//! the person's own Windows account can read: `%ProgramData%\<product name>\connect.json`. A PC
//! without a pairing trades it for one, like the form does with a typed code.

use crate::api::ApiError;
use crate::pairing::Pairing;
use serde::Deserialize;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
struct Connect {
    server_url: String,
    code: String,
}

/// Where the installer leaves the file. None in debug builds: they never use the installed server.
pub fn file(product_name: &str) -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        return None;
    }
    let data = PathBuf::from(std::env::var_os("ProgramData")?);
    Some(data.join(product_name).join("connect.json"))
}

/// Whether there's a file to connect with.
pub fn waiting(path: &Path) -> bool {
    read(path).is_some()
}

/// The file, if it's one the installer could have written: the server is on this PC.
fn read(path: &Path) -> Option<Connect> {
    let text = fs::read_to_string(path).ok()?;
    // Windows tools may start a UTF-8 file with a byte order mark.
    let found: Connect = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    is_loopback(&found.server_url).then_some(found)
}

/// Exactly `http://127.0.0.1:<port>`.
fn is_loopback(url: &str) -> bool {
    url.strip_prefix("http://127.0.0.1:").is_some_and(|port| {
        port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok_and(|p| p > 0)
    })
}

pub fn delete(path: &Path) {
    if let Err(e) = fs::remove_file(path)
        && e.kind() != std::io::ErrorKind::NotFound
    {
        eprintln!("connect file: {e}");
    }
}

/// Trades the file's code for a pairing. `post` sends the body to the server's `/api/pair`. While
/// the server gives no useful answer, `again` waits a moment and says whether to go on.
///
/// The file stays after a pairing, for the caller to delete once that's saved. A code the server
/// refuses can't work any more, so then it goes.
pub fn pair(
    path: &Path,
    mut post: impl FnMut(&str, &Value) -> Result<Value, ApiError>,
    mut again: impl FnMut() -> bool,
) -> Option<Pairing> {
    loop {
        let Connect { server_url, code } = read(path)?;
        let body = json!({ "code": code, "name": "PC", "kind": "desktop" });
        match post(&server_url, &body) {
            Ok(answer) => {
                let text = |field: &str| answer[field].as_str().map(str::to_string);
                if let (Some(device_id), Some(token)) = (text("device_id"), text("token")) {
                    return Some(Pairing {
                        server_url,
                        device_id,
                        token,
                        ..Pairing::default()
                    });
                }
            }
            // Only Cairn's own answer counts, not another program's on that port.
            Err(e) if e.status == 401 && e.code == "invalid_code" => {
                delete(path);
                return None;
            }
            Err(_) => {}
        }
        if !again() {
            return None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{is_loopback, pair, waiting};
    use crate::api::ApiError;
    use serde_json::{Value, json};
    use std::fs;
    use std::path::PathBuf;

    const CODE: &str = "abcdefghijklmnopqrstuvwx";

    /// A connect file in a temp folder of its own, gone after the test.
    struct Temp(PathBuf);

    impl Temp {
        fn new(name: &str, text: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("cairn-{}-{name}", std::process::id()));
            fs::create_dir_all(&dir).unwrap();
            let path = dir.join("connect.json");
            fs::write(&path, text).unwrap();
            Self(path)
        }

        fn good(name: &str) -> Self {
            let file = json!({ "server_url": "http://127.0.0.1:4999", "code": CODE });
            Self::new(name, &file.to_string())
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.0.parent().unwrap());
        }
    }

    fn error(status: u16, code: &str) -> Result<Value, ApiError> {
        let code = code.into();
        Err(ApiError { status, code })
    }

    #[test]
    fn reads_only_a_file_for_a_server_on_this_pc() {
        let good = Temp::good("good");
        assert!(waiting(&good.0));
        let text = fs::read_to_string(&good.0).unwrap();
        assert!(waiting(&Temp::new("bom", &format!("\u{feff}{text}")).0));

        assert!(!waiting(&good.0.with_file_name("missing.json")));
        assert!(!waiting(&Temp::new("garbage", "{ \"server_url\": ").0));
        assert!(!waiting(
            &Temp::new("no-code", r#"{ "server_url": "http://127.0.0.1:4999" }"#).0
        ));
        let elsewhere = text.replace("127.0.0.1", "192.168.1.20");
        assert!(!waiting(&Temp::new("elsewhere", &elsewhere).0));
    }

    #[test]
    fn knows_a_loopback_address() {
        assert!(is_loopback("http://127.0.0.1:4180"));
        for url in [
            "https://127.0.0.1:4180",
            "http://localhost:4180",
            "http://127.0.0.1",
            "http://127.0.0.1:",
            "http://127.0.0.1:0",
            "http://127.0.0.1:+80",
            "http://127.0.0.1:70000",
            "http://127.0.0.1:4180/",
            "http://127.0.0.1:4180@pc.example",
            "http://127.0.0.1.example:4180",
        ] {
            assert!(!is_loopback(url), "{url}");
        }
    }

    #[test]
    fn trades_the_code_for_a_pairing() {
        let file = Temp::good("paired");
        let post = |url: &str, body: &Value| {
            assert_eq!(url, "http://127.0.0.1:4999");
            assert_eq!(
                body,
                &json!({ "code": CODE, "name": "PC", "kind": "desktop" })
            );
            Ok(json!({ "device_id": "d1", "token": "t1" }))
        };
        let pairing = pair(&file.0, post, || panic!("tried again")).unwrap();
        assert_eq!(pairing.server_url, "http://127.0.0.1:4999");
        assert_eq!((&*pairing.device_id, &*pairing.token), ("d1", "t1"));
        // Not saved yet.
        assert!(file.0.exists());
    }

    #[test]
    fn a_refused_code_is_thrown_away() {
        let file = Temp::good("refused");
        let post = |_: &str, _: &Value| error(401, "invalid_code");
        assert!(pair(&file.0, post, || panic!("tried again")).is_none());
        assert!(!file.0.exists());
    }

    #[test]
    fn without_a_useful_answer_it_tries_again_and_keeps_the_file() {
        let file = Temp::good("unreachable");
        // Nothing there yet, too many attempts, and another program on that port.
        let mut answers = vec![
            error(0, "refused"),
            error(429, "too_many_attempts"),
            error(401, "unknown"),
            Ok(Value::Null),
        ]
        .into_iter();
        let mut tries = 0;
        let post = |_: &str, _: &Value| answers.next().unwrap();
        let again = || {
            tries += 1;
            tries < 4
        };
        assert!(pair(&file.0, post, again).is_none());
        assert_eq!(tries, 4);
        assert!(file.0.exists());

        // The server has started by the second try.
        let mut answers = vec![
            error(0, "refused"),
            Ok(json!({ "device_id": "d1", "token": "t1" })),
        ]
        .into_iter();
        assert!(pair(&file.0, |_, _| answers.next().unwrap(), || true).is_some());
    }
}
