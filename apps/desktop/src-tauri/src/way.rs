//! The way to a server on another machine that this PC was connected to at home (SPEC §6): its
//! address there, or the one for away from home. When the router gave the server another address,
//! a look around for it, as the phone does.
//!
//! A server on this PC, or one that's reached over Tailscale only, has one address and no use for
//! any of this.

use crate::pairing::{self, Pairing};
use crate::{network, pinned};
use std::net::{Ipv4Addr, SocketAddr, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, mpsc};
use std::time::{Duration, Instant};
use ureq::Agent;

/// The home network's port, unless the server has another one.
const HOME_PORT: u16 = 4182;
/// How long an address may take to answer.
const ANSWER: Duration = Duration::from_secs(3);
/// How much longer home may take than away: at home it's the better way.
const HOME_LEAD: Duration = Duration::from_millis(500);
/// Every window asks for something at once: without a way, they don't all look for one.
const MISS: Duration = Duration::from_secs(10);
/// Away, whether this PC has come home.
const RECHECK: Duration = Duration::from_secs(60);
const SEARCH_APART: Duration = Duration::from_secs(60 * 60);
const SEARCH_CONNECT: Duration = Duration::from_millis(400);
const SEARCH_AT_ONCE: usize = 32;

#[derive(Clone)]
struct Found {
    url: String,
    away: bool,
    at: Instant,
}

#[derive(Default)]
struct State {
    /// What the rest is about.
    certificate: String,
    home: Option<Agent>,
    found: Option<Found>,
    missed: Option<Instant>,
    searched: Option<Instant>,
}

impl State {
    /// For another server, everything starts again.
    fn of(&mut self, certificate: &str) -> Agent {
        if self.certificate != certificate {
            *self = Self {
                certificate: certificate.into(),
                ..Self::default()
            };
        }
        self.home
            .get_or_insert_with(|| {
                pinned::agent(pinned::Expected::Certificate(certificate.into())).0
            })
            .clone()
    }
}

pub struct Way {
    state: Mutex<State>,
    /// For certificates that everyone accepts.
    plain: Agent,
}

impl Way {
    pub fn new(plain: Agent) -> Self {
        Self {
            state: Mutex::default(),
            plain,
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The address to use now, and what to ask it with. None if the server can't be reached. The
    /// first one looks, and may take a few seconds; the others wait for what it finds.
    pub fn find(&self, pairing: &Pairing) -> Option<(Agent, String)> {
        let Some(certificate) = &pairing.certificate else {
            return Some((self.plain.clone(), pairing.server_url.clone()));
        };
        let mut state = self.lock();
        let home = state.of(certificate);
        if state.found.is_none() {
            if state.missed.is_some_and(|at| at.elapsed() < MISS) {
                return None;
            }
            state.found = self.look(pairing, &home, &mut state.searched);
            state.missed = state.found.is_none().then(Instant::now);
        }
        let found = state.found.as_ref()?;
        let agent = if found.away { &self.plain } else { &home };
        Some((agent.clone(), found.url.clone()))
    }

    /// Whether the server was reached away from home.
    pub fn is_away(&self) -> bool {
        self.lock().found.as_ref().is_some_and(|f| f.away)
    }

    /// A request there failed: the next one looks again.
    pub fn lost(&self, pairing: &Pairing, url: &str) {
        let mut state = self.lock();
        if Some(&state.certificate) == pairing.certificate.as_ref()
            && state.found.as_ref().is_some_and(|f| f.url == url)
        {
            state.found = None;
        }
    }

    /// Away, now and then looks whether this PC has come home. Holds nobody up.
    pub fn recheck(&self, pairing: &Pairing) {
        let Some(certificate) = &pairing.certificate else {
            return;
        };
        let home = {
            let mut state = self.lock();
            let home = state.of(certificate);
            match &mut state.found {
                Some(found) if found.away && found.at.elapsed() > RECHECK => {
                    found.at = Instant::now();
                }
                _ => return,
            }
            home
        };
        if answers(&home, &pairing.server_url) {
            let mut state = self.lock();
            if state.certificate == *certificate {
                state.found = Some(Found {
                    url: pairing.server_url.clone(),
                    away: false,
                    at: Instant::now(),
                });
            }
        }
    }

    fn look(
        &self,
        pairing: &Pairing,
        home: &Agent,
        searched: &mut Option<Instant>,
    ) -> Option<Found> {
        let found = |url: String, away: bool| Found {
            url,
            away,
            at: Instant::now(),
        };
        match first(
            home,
            &pairing.server_url,
            &self.plain,
            pairing.away_url.as_deref(),
        ) {
            Some(false) => {
                remember(pairing, &pairing.server_url);
                return Some(found(pairing.server_url.clone(), false));
            }
            Some(true) => return Some(found(pairing.away_url.clone()?, true)),
            None => {}
        }
        if searched.is_some_and(|at| at.elapsed() < SEARCH_APART) {
            return None;
        }
        let url = search(pairing, home, searched)?;
        remember(pairing, &url);
        Some(found(url, false))
    }
}

/// Whether the server answered away from home (true) or at home (false). Asks both at once.
fn first(home: &Agent, home_url: &str, plain: &Agent, away_url: Option<&str>) -> Option<bool> {
    let Some(away_url) = away_url else {
        return answers(home, home_url).then_some(false);
    };
    let (say, hear) = mpsc::channel();
    for (agent, url, away) in [(home, home_url, false), (plain, away_url, true)] {
        let (agent, url, say) = (agent.clone(), url.to_string(), say.clone());
        std::thread::spawn(move || say.send((away, answers(&agent, &url))));
    }
    drop(say);
    let (away, ok) = hear.recv().ok()?;
    if ok && !away {
        return Some(false);
    }
    // One that failed says nothing about the other, which gets its whole time.
    let other = if ok {
        hear.recv_timeout(HOME_LEAD).ok()
    } else {
        hear.recv().ok()
    };
    match other {
        Some((away, true)) if !away || !ok => Some(away),
        _ => ok.then_some(away),
    }
}

fn answers(agent: &Agent, url: &str) -> bool {
    agent
        .get(format!("{url}/healthz"))
        .config()
        .timeout_global(Some(ANSWER))
        .build()
        .call()
        .is_ok_and(|answer| answer.status() == 200)
}

/// Keeps where the server answered at home, and on which network that was.
fn remember(pairing: &Pairing, url: &str) {
    let network = network::main_id();
    if url == pairing.server_url && (network.is_none() || network == pairing.network) {
        return;
    }
    let kept = pairing::update(&pairing.token, |p| {
        p.server_url = url.into();
        if network.is_some() {
            p.network = network;
        }
    });
    if let Err(e) = kept {
        eprintln!("server address: {e}");
    }
}

/// Asks the addresses around the last one, on that same network only.
fn search(pairing: &Pairing, home: &Agent, searched: &mut Option<Instant>) -> Option<String> {
    let known = home_address(&pairing.server_url)?;
    let own = own_address(known)?;
    if pairing.network.is_none() || network::main_id() != pairing.network {
        return None;
    }
    *searched = Some(Instant::now());
    first_of(&around(own), |address| {
        let at = SocketAddr::from((*address, known.1));
        let url = home_url(*address, known.1);
        (TcpStream::connect_timeout(&at, SEARCH_CONNECT).is_ok() && answers(home, &url))
            .then_some(url)
    })
}

/// This PC's address on the server's network, if it's on it: Windows says which one it would use.
/// Nothing is sent.
fn own_address(server: (Ipv4Addr, u16)) -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect(server).ok()?;
    let SocketAddr::V4(own) = socket.local_addr().ok()? else {
        return None;
    };
    (own.ip().octets()[..3] == server.0.octets()[..3]).then_some(*own.ip())
}

/// A home network's other addresses, the nearest first.
fn around(own: Ipv4Addr) -> Vec<Ipv4Addr> {
    let [a, b, c, d] = own.octets();
    let mut all: Vec<u8> = (1..=254).filter(|&other| other != d).collect();
    all.sort_by_key(|other| other.abs_diff(d));
    all.into_iter().map(|d| Ipv4Addr::new(a, b, c, d)).collect()
}

/// The first answer of any, asking many at once.
fn first_of<T: Sync, R: Send + Sync>(all: &[T], ask: impl Fn(&T) -> Option<R> + Sync) -> Option<R> {
    let next = AtomicUsize::new(0);
    let found = OnceLock::new();
    std::thread::scope(|scope| {
        for _ in 0..SEARCH_AT_ONCE.min(all.len()) {
            scope.spawn(|| {
                while found.get().is_none()
                    && let Some(one) = all.get(next.fetch_add(1, Ordering::Relaxed))
                {
                    if let Some(answer) = ask(one) {
                        let _ = found.set(answer);
                    }
                }
            });
        }
    });
    found.into_inner()
}

pub fn home_url(address: Ipv4Addr, port: u16) -> String {
    format!("https://{address}:{port}")
}

/// The address and port of a server at home, from its URL. None for any other: one with a name has
/// a certificate that everyone accepts.
pub fn home_address(url: &str) -> Option<(Ipv4Addr, u16)> {
    let rest = url.strip_prefix("https://")?;
    let (host, port) = match rest.split_once(':') {
        Some((host, port)) => (host, port.parse().ok()?),
        None => (rest, HOME_PORT),
    };
    let address: Ipv4Addr = host.parse().ok()?;
    (address.is_private() || address.is_loopback()).then_some((address, port))
}

#[cfg(test)]
mod tests {
    use super::{around, first_of, home_address};
    use std::net::Ipv4Addr;

    #[test]
    fn knows_a_server_at_home_by_its_address() {
        let at = |a, b, c, d, port| Some((Ipv4Addr::new(a, b, c, d), port));
        assert_eq!(
            home_address("https://192.168.1.50:4182"),
            at(192, 168, 1, 50, 4182)
        );
        assert_eq!(home_address("https://10.0.0.7"), at(10, 0, 0, 7, 4182));
        for other in [
            "http://192.168.1.50:4182",
            "https://8.8.8.8",
            "https://100.77.1.2:4182",
            "https://pc-name.tailnet.ts.net",
            "https://192.168.1.50:x",
            "https://192.168.1.50/path",
        ] {
            assert_eq!(home_address(other), None, "{other}");
        }
    }

    #[test]
    fn asks_the_nearest_addresses_first_and_never_itself() {
        let own = Ipv4Addr::new(192, 168, 1, 20);
        let all = around(own);
        assert_eq!(all.len(), 253);
        assert!(!all.contains(&own));
        assert_eq!(all[0].octets()[3].abs_diff(20), 1);
        assert_eq!(all[252], Ipv4Addr::new(192, 168, 1, 254));
    }

    #[test]
    fn stops_at_the_first_answer() {
        let all: Vec<u32> = (0..1000).collect();
        assert_eq!(first_of(&all, |n| (*n == 700).then_some(*n)), Some(700));
        assert_eq!(first_of(&all, |_| None::<u32>), None);
        assert_eq!(first_of(&[], |n: &u32| Some(*n)), None);
    }
}
