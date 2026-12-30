//! A thin HTTP client for the server. Payloads stay `serde_json::Value`: their shapes are defined
//! once, as zod schemas in packages/shared (CLAUDE.md), and the web UI builds the typed ones. Rust
//! only reads the few fields it acts on.

use crate::pairing::{self, Pairing};
use crate::pinned::{self, Expected};
use crate::way::{Way, home_address, home_url};
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use ureq::{Agent, http};

const TIMEOUT: Duration = Duration::from_secs(10);
/// Tailscale gets its certificate when it's first asked for it.
const FIRST_ANSWER: Duration = Duration::from_secs(30);
/// A recording can be long: 30 minutes are 15 to 30 MB.
const MAX_ANSWER: u64 = 128 * 1024 * 1024;

#[derive(Debug)]
pub struct ApiError {
    /// 0 when the server couldn't be reached.
    pub status: u16,
    pub code: String,
}

impl ApiError {
    fn unreachable(why: impl ToString) -> Self {
        Self {
            status: 0,
            code: why.to_string(),
        }
    }

    /// Worth retrying later: offline, or the server failed.
    pub fn transient(&self) -> bool {
        self.status == 0 || self.status >= 500
    }

    /// The server doesn't know this PC any more: it was removed. Only Cairn's own answer counts,
    /// not a sign-in page somewhere on the way.
    pub fn removed(&self) -> bool {
        self.status == 401 && self.code == "unauthorized"
    }
}

/// What the server said, whatever it was.
pub struct Answer {
    pub status: u16,
    pub body: Vec<u8>,
}

impl Answer {
    fn json(&self) -> Result<Value, ApiError> {
        let json: Value = serde_json::from_slice(&self.body).unwrap_or(Value::Null);
        if (200..300).contains(&self.status) {
            Ok(json)
        } else {
            let code = json["error"].as_str().unwrap_or("unknown").to_string();
            Err(ApiError {
                status: self.status,
                code,
            })
        }
    }
}

pub struct Client {
    /// For this PC's own server, and certificates that everyone accepts.
    plain: Agent,
    way: Way,
}

impl Client {
    pub fn new() -> Self {
        let plain: Agent = Agent::config_builder()
            .timeout_global(Some(TIMEOUT))
            .http_status_as_error(false)
            .build()
            .into();
        Self {
            way: Way::new(plain.clone()),
            plain,
        }
    }

    /// Trades a pairing code for a device token: `{device_id, token}`. With this PC's own server.
    pub fn pair(&self, server_url: &str, body: &Value) -> Result<Value, ApiError> {
        post(&self.plain, server_url, body)
    }

    /// Connects this PC to a server with a code. One at an address on the home network has to show
    /// the certificate that came with the link, or that the code goes with; until then it's sent
    /// nothing.
    pub fn connect(
        &self,
        server_url: &str,
        certificate: Option<String>,
        code: &str,
        name: &str,
    ) -> Result<Pairing, ApiError> {
        let body = json!({ "code": code, "name": name, "kind": "desktop" });
        let paired = |answer: Value, pairing: Pairing| {
            let text = |field: &str| answer[field].as_str().map(str::to_string);
            match (text("device_id"), text("token")) {
                (Some(device_id), Some(token)) => Ok(Pairing {
                    device_id,
                    token,
                    ..pairing
                }),
                _ => Err(ApiError::unreachable("not a Cairn server")),
            }
        };
        let Some((address, port)) = home_address(server_url) else {
            let pairing = Pairing {
                server_url: server_url.into(),
                ..Pairing::default()
            };
            return paired(post(&self.plain, server_url, &body)?, pairing);
        };
        let expected = certificate
            .map(Expected::Certificate)
            .or_else(|| Expected::from_code(code))
            .ok_or_else(|| ApiError::unreachable("short_code"))?;
        let server_url = home_url(address, port);
        let (agent, check) = pinned::agent(expected);
        let answer = post(&agent, &server_url, &body).map_err(|e| {
            if check.refused() {
                ApiError::unreachable("wrong_certificate")
            } else {
                e
            }
        })?;
        let pairing = Pairing {
            server_url,
            certificate: check.accepted().map(str::to_string),
            ..Pairing::default()
        };
        paired(answer, pairing)
    }

    pub fn get(&self, pairing: &Pairing, path: &str) -> Result<Value, ApiError> {
        self.ask(pairing, "GET", path, None, TIMEOUT)?.json()
    }

    /// Waits for another device's change (SPEC 4.9): the server answers then, or after 25 s.
    /// `since` is the last answer's version, or empty.
    pub fn changes(&self, pairing: &Pairing, since: &str) -> Result<Value, ApiError> {
        self.way.recheck(pairing);
        let path = format!("/api/changes?since={}", encoded(since));
        self.ask(pairing, "GET", &path, None, Duration::from_secs(35))?
            .json()
    }

    pub fn post(&self, pairing: &Pairing, path: &str, body: &Value) -> Result<Value, ApiError> {
        self.ask(pairing, "POST", path, Some(body.to_string()), TIMEOUT)?
            .json()
    }

    pub fn put(&self, pairing: &Pairing, path: &str, body: &Value) -> Result<Value, ApiError> {
        self.ask(pairing, "PUT", path, Some(body.to_string()), TIMEOUT)?
            .json()
    }

    pub fn is_away(&self) -> bool {
        self.way.is_away()
    }

    /// Whether `url` leads to the paired server: both say when they were started, in a random word
    /// (HealthResponse). An error if the server itself doesn't answer.
    pub fn answers_at(&self, pairing: &Pairing, url: &str) -> Result<bool, ApiError> {
        let ours = self.get(pairing, "/healthz")?;
        let theirs = send(
            &self.plain,
            http::Request::get(format!("{url}/healthz")),
            None,
            FIRST_ANSWER,
        );
        let theirs = theirs.map_err(ApiError::unreachable).and_then(|a| a.json());
        Ok(ours["run"].is_string() && theirs.is_ok_and(|theirs| theirs["run"] == ours["run"]))
    }

    /// A server on the home network says where it is away from it, and what its address is now: the
    /// saved one may be old, if it was reached the other way.
    pub fn learn(&self, pairing: &Pairing) {
        if pairing.certificate.is_none() {
            return;
        }
        let Ok(answer) = self.get(pairing, "/api/home-network") else {
            return;
        };
        let away_url = answer["tailscale_url"].as_str().map(str::to_string);
        let urls: Vec<&str> = answer["urls"]
            .as_array()
            .map(|urls| urls.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        let moved = moved_to(&pairing.server_url, &urls).filter(|_| self.way.is_away());
        if away_url == pairing.away_url && moved.is_none() {
            return;
        }
        let kept = pairing::update(&pairing.token, |p| {
            p.away_url = away_url;
            if let Some(url) = moved {
                p.server_url = url;
            }
        });
        if let Err(e) = kept {
            eprintln!("server address: {e}");
        }
    }

    /// Sends a request the way that works now. If that has just stopped working, it tries the other
    /// one, unless the server may have done what was asked already.
    pub fn ask(
        &self,
        pairing: &Pairing,
        method: &str,
        path: &str,
        body: Option<String>,
        timeout: Duration,
    ) -> Result<Answer, ApiError> {
        let started = Instant::now();
        let mut again = pairing.certificate.is_some();
        loop {
            let Some((agent, base)) = self.way.find(pairing) else {
                return Err(ApiError::unreachable("no way to the server"));
            };
            // Whoever asked has given up by then, and may be asking again.
            let left = timeout.saturating_sub(started.elapsed());
            if left.is_zero() {
                return Err(ApiError::unreachable("too late"));
            }
            let request = http::Request::builder()
                .method(method)
                .uri(format!("{base}{path}"))
                .header("Authorization", format!("Bearer {}", pairing.token));
            match send(&agent, request, body.clone(), left) {
                Ok(answer) => return Ok(answer),
                Err(e) => {
                    self.way.lost(pairing, &base);
                    if !again || !(method == "GET" || never_sent(&e)) {
                        return Err(ApiError::unreachable(e));
                    }
                    again = false;
                }
            }
        }
    }
}

/// The server's address at home now, if it's another than the saved one. A PC can have several, also
/// ones that only it can reach, such as Hyper-V's: then it's the one on the same network as before,
/// or it isn't clear and the saved one stays.
fn moved_to(saved: &str, urls: &[&str]) -> Option<String> {
    if urls.contains(&saved) {
        return None;
    }
    let network =
        |url: &str| home_address(url).map(|(a, _)| [a.octets()[0], a.octets()[1], a.octets()[2]]);
    let before = network(saved);
    let same = urls
        .iter()
        .find(|url| before.is_some() && network(url) == before);
    let only = urls.first().filter(|_| urls.len() == 1);
    same.or(only).map(|url| url.to_string())
}

fn post(agent: &Agent, server_url: &str, body: &Value) -> Result<Value, ApiError> {
    let request = http::Request::post(format!("{server_url}/api/pair"));
    send(agent, request, Some(body.to_string()), TIMEOUT)
        .map_err(ApiError::unreachable)?
        .json()
}

fn send(
    agent: &Agent,
    request: http::request::Builder,
    body: Option<String>,
    timeout: Duration,
) -> Result<Answer, ureq::Error> {
    let mut answer = match body {
        Some(json) => {
            let request = request
                .header("Content-Type", "application/json")
                .body(json)?;
            let request = agent.configure_request(request);
            agent.run(request.timeout_global(Some(timeout)).build())?
        }
        None => {
            let request = agent.configure_request(request.body(())?);
            agent.run(request.timeout_global(Some(timeout)).build())?
        }
    };
    let status = answer.status().as_u16();
    let body = answer
        .body_mut()
        .with_config()
        .limit(MAX_ANSWER)
        .read_to_vec()?;
    Ok(Answer { status, body })
}

/// The server can't have got the request: there was no connection yet.
fn never_sent(e: &ureq::Error) -> bool {
    use std::io::ErrorKind;
    match e {
        ureq::Error::ConnectionFailed | ureq::Error::HostNotFound | ureq::Error::Rustls(_) => true,
        ureq::Error::Timeout(t) => matches!(t, ureq::Timeout::Connect | ureq::Timeout::Resolve),
        ureq::Error::Io(e) => matches!(
            e.kind(),
            ErrorKind::ConnectionRefused
                | ErrorKind::HostUnreachable
                | ErrorKind::NetworkUnreachable
        ),
        _ => false,
    }
}

/// For a value in a URL's query.
fn encoded(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{Client, TIMEOUT, encoded, moved_to};
    use crate::pairing::Pairing;
    use serde_json::{Value, json};
    use std::io::{BufRead, BufReader};
    use std::path::Path;
    use std::process::{Child, Command, Stdio};

    /// The real server, on this PC only and with nothing in it.
    struct Server {
        process: Child,
        about: Value,
    }

    impl Server {
        fn start() -> Self {
            let script =
                Path::new(env!("CARGO_MANIFEST_DIR")).join("../../server/src/test-home-server.ts");
            let mut process = Command::new("node")
                .arg(script)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .expect("node");
            let mut line = String::new();
            BufReader::new(process.stdout.take().expect("its output"))
                .read_line(&mut line)
                .expect("a line");
            let about = serde_json::from_str(&line).expect("what it says");
            Self { process, about }
        }

        fn text(&self, name: &str) -> &str {
            self.about[name].as_str().expect("a text")
        }

        fn code(&self, n: usize) -> &str {
            self.about["codes"][n].as_str().expect("a code")
        }
    }

    impl Drop for Server {
        fn drop(&mut self) {
            let _ = self.process.kill();
            let _ = self.process.wait();
        }
    }

    #[test]
    fn connects_to_a_server_with_its_own_certificate() {
        let server = Server::start();
        let client = Client::new();
        let connect = |certificate: Option<&str>, code: &str| {
            let certificate = certificate.map(str::to_string);
            client.connect(server.text("home"), certificate, code, "Laptop")
        };
        let why = |certificate: Option<&str>, code: &str| {
            let e = connect(certificate, code).err().expect("refused");
            (e.status, e.code)
        };

        // It's sent nothing until its certificate is the right one, so the codes still work after.
        let (first, second) = (server.code(0), server.code(1));
        let (typed, group) = first.split_at(10);
        let wrong = if group == "AAAA" { "BBBB" } else { "AAAA" };
        assert_eq!(why(None, typed), (0, "short_code".into()));
        let refused = (0, "wrong_certificate".to_string());
        assert_eq!(why(None, &format!("{typed}{wrong}")), refused);
        assert_eq!(why(Some(&"0".repeat(64)), first), refused);

        // With a typed code, and with the certificate that comes with a link.
        let pairing = connect(None, &first.to_lowercase()).expect("connected");
        let certificate = server.text("certificate");
        assert_eq!(pairing.certificate.as_deref(), Some(certificate));
        assert_eq!(pairing.server_url, server.text("home"));
        connect(Some(certificate), &second[..9]).expect("connected");
        assert_eq!(why(Some(certificate), second), (401, "invalid_code".into()));

        let me = client.get(&pairing, "/api/devices/me").expect("an answer");
        assert_eq!(me["name"], "Laptop");
        let long = "a".repeat(20_000);
        let note = json!({ "text": long });
        client.put(&pairing, "/api/note", &note).expect("saved");
        assert_eq!(
            client.get(&pairing, "/api/note").expect("a note")["text"],
            long
        );

        // Another server at that address gets nothing, the token least of all.
        let other = Pairing {
            certificate: Some("0".repeat(64)),
            ..pairing.clone()
        };
        let e = Client::new().get(&other, "/api/note").expect_err("refused");
        assert_eq!(e.status, 0);

        // Not at home: the other address, until that's gone too.
        let left = Pairing {
            server_url: "https://127.0.0.1:9".into(),
            away_url: Some(server.text("away").into()),
            ..pairing.clone()
        };
        let laptop = Client::new();
        assert_eq!(
            laptop.get(&left, "/api/note").expect("a note")["text"],
            long
        );
        assert!(laptop.is_away());
        // The same server at its other address, and nobody at another one.
        let at = |url: &str| laptop.answers_at(&left, url).expect("an answer");
        assert!(at(server.text("away")));
        assert!(!at("http://127.0.0.1:9"));
        let both = Pairing {
            away_url: left.away_url.clone(),
            ..pairing
        };
        let desk = Client::new();
        desk.get(&both, "/api/note").expect("a note");
        assert!(!desk.is_away());

        drop(server);
        for (client, pairing) in [(&laptop, &left), (&desk, &both)] {
            let answer = client.ask(pairing, "GET", "/api/note", None, TIMEOUT);
            assert_eq!(answer.err().expect("gone").status, 0);
        }
    }

    #[test]
    fn follows_the_server_to_an_address_that_others_reach() {
        let saved = "https://192.168.1.20:4182";
        let virtual_one = "https://172.20.0.1:4182";
        let now = "https://192.168.1.35:4182";
        assert_eq!(moved_to(saved, &[virtual_one, now]).as_deref(), Some(now));
        assert_eq!(moved_to(saved, &[virtual_one, saved]), None);
        // A new router: clear with one address only.
        let other = "https://10.0.0.5:4182";
        assert_eq!(moved_to(saved, &[other]).as_deref(), Some(other));
        assert_eq!(moved_to(saved, &[virtual_one, other]), None);
        assert_eq!(moved_to(saved, &[]), None);
    }

    #[test]
    fn encodes_what_a_query_cant_have() {
        assert_eq!(encoded("a-1_Z.~"), "a-1_Z.~");
        assert_eq!(encoded("a b&c=é"), "a%20b%26c%3D%C3%A9");
    }
}
