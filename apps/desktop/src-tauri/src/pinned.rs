//! Connections to a server that signed its certificate itself, as every Cairn does on the home
//! network (SPEC §6). There's no authority to check that with, so it's the one that was expected or
//! none: known by its hash, or, with a typed code, by the code's last group. Its name and dates
//! don't matter.

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{CryptoProvider, verify_tls12_signature, verify_tls13_signature};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{
    CertificateError, ClientConfig, ClientConnection, DigitallySignedStruct, SignatureScheme,
    StreamOwned,
};
use std::fmt;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use ureq::unversioned::resolver::DefaultResolver;
use ureq::unversioned::transport::{
    Buffers, ConnectionDetails, Connector, LazyBuffers, NextTimeout, TcpConnector, Transport,
    TransportAdapter,
};

/// A server at home answers at once, or it isn't there.
const CONNECT: Duration = Duration::from_secs(2);
const REQUEST: Duration = Duration::from_secs(10);

/// As in apps/server/src/tokens.ts.
const ALPHABET: &[u8] = b"23456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE: usize = 8;
const PROOF: usize = 4;

/// How the right certificate is recognized.
#[derive(Clone)]
pub enum Expected {
    /// Its SHA-256, in hex.
    Certificate(String),
    /// A typed code of three groups. The last one follows from the first two and the certificate,
    /// so it can't be right for another one.
    Code { code: String, proof: String },
}

impl Expected {
    /// A code as it was typed. None if the group for the certificate isn't there.
    pub fn from_code(typed: &str) -> Option<Self> {
        let all: String = typed
            .chars()
            .filter(|c| !c.is_whitespace() && *c != '-')
            .collect::<String>()
            .to_ascii_uppercase();
        if !all.is_ascii() || all.len() != CODE + PROOF {
            return None;
        }
        let (code, proof) = all.split_at(CODE);
        Some(Self::Code {
            code: code.into(),
            proof: proof.into(),
        })
    }

    fn accepts(&self, certificate: &str) -> bool {
        match self {
            Self::Certificate(expected) => expected == certificate,
            Self::Code { code, proof } => *proof == proof_of(code, certificate),
        }
    }
}

/// The group that says which certificate a code goes with.
fn proof_of(code: &str, certificate: &str) -> String {
    let hash = sha256(format!("{code} {certificate}").as_bytes());
    hash.as_chunks()
        .0
        .iter()
        .take(PROOF)
        .map(|part| ALPHABET[u32::from_be_bytes(*part) as usize % ALPHABET.len()] as char)
        .collect()
}

/// ureq uses the same one for everything else.
#[expect(
    deprecated,
    reason = "the one with post-quantum algorithms is another library, and Node's side has them off by default"
)]
fn provider() -> Arc<CryptoProvider> {
    static PROVIDER: OnceLock<Arc<CryptoProvider>> = OnceLock::new();
    Arc::clone(PROVIDER.get_or_init(|| Arc::new(rustls::crypto::ring::default_provider())))
}

fn sha256(data: &[u8]) -> Vec<u8> {
    // The one that TLS itself uses.
    let suite = rustls::crypto::ring::cipher_suite::TLS13_AES_128_GCM_SHA256;
    let suite = suite.tls13().expect("a TLS 1.3 suite");
    suite.common.hash_provider.hash(data).as_ref().to_vec()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Accepts the expected certificate and no other.
pub struct Check {
    expected: Expected,
    provider: Arc<CryptoProvider>,
    accepted: OnceLock<String>,
    refused: AtomicBool,
}

impl Check {
    /// The hash of the certificate that was accepted.
    pub fn accepted(&self) -> Option<&str> {
        self.accepted.get().map(String::as_str)
    }

    /// Something answered with another certificate.
    pub fn refused(&self) -> bool {
        self.refused.load(Ordering::Relaxed)
    }
}

impl fmt::Debug for Check {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Check")
    }
}

impl ServerCertVerifier for Check {
    fn verify_server_cert(
        &self,
        shown: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let certificate = hex(&sha256(shown.as_ref()));
        if !self.expected.accepts(&certificate) {
            self.refused.store(true, Ordering::Relaxed);
            return Err(CertificateError::ApplicationVerificationFailure.into());
        }
        let _ = self.accepted.set(certificate);
        Ok(ServerCertVerified::assertion())
    }

    // Anyone can show the certificate. These say that the other side has its key.
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let algorithms = &self.provider.signature_verification_algorithms;
        verify_tls12_signature(message, certificate, signed, algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let algorithms = &self.provider.signature_verification_algorithms;
        verify_tls13_signature(message, certificate, signed, algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// An agent for one server, and what it saw of its certificate. It never sends anything to another.
pub fn agent(expected: Expected) -> (ureq::Agent, Arc<Check>) {
    let check = Arc::new(Check {
        expected,
        provider: provider(),
        accepted: OnceLock::new(),
        refused: AtomicBool::new(false),
    });
    let mut tls = ClientConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&rustls::version::TLS13])
        .expect("TLS 1.3")
        .dangerous()
        .with_custom_certificate_verifier(Arc::clone(&check) as Arc<dyn ServerCertVerifier>)
        .with_no_client_auth();
    tls.enable_sni = false;
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(REQUEST))
        .timeout_connect(Some(CONNECT))
        .http_status_as_error(false)
        .https_only(true)
        .max_redirects(0)
        .proxy(None)
        .build();
    let connector = ().chain(TcpConnector::default()).chain(Tls(Arc::new(tls)));
    let agent = ureq::Agent::with_parts(config, connector, DefaultResolver::default());
    (agent, check)
}

/// What ureq's own TLS does, with the check above. It has no setting for that.
struct Tls(Arc<ClientConfig>);

impl fmt::Debug for Tls {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Tls")
    }
}

impl<In: Transport> Connector<In> for Tls {
    type Out = TlsTransport;

    fn connect(
        &self,
        details: &ConnectionDetails,
        chained: Option<In>,
    ) -> Result<Option<TlsTransport>, ureq::Error> {
        let Some(transport) = chained else {
            return Ok(None);
        };
        // The check doesn't look at the name, and it isn't sent.
        let name = ServerName::try_from("cairn").expect("a name");
        let mut conn = ClientConnection::new(Arc::clone(&self.0), name)?;
        let boxed: Box<dyn Transport> = Box::new(transport);
        let mut sock = TransportAdapter::new(boxed, Arc::clone(&details.current_time));
        sock.set_timeout(details.timeout);
        conn.complete_io(&mut sock)?;
        let config = details.config;
        Ok(Some(TlsTransport {
            buffers: LazyBuffers::new(config.input_buffer_size(), config.output_buffer_size()),
            stream: StreamOwned { conn, sock },
        }))
    }
}

struct TlsTransport {
    buffers: LazyBuffers,
    stream: StreamOwned<ClientConnection, TransportAdapter>,
}

impl fmt::Debug for TlsTransport {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("TlsTransport")
    }
}

impl Transport for TlsTransport {
    fn buffers(&mut self) -> &mut dyn Buffers {
        &mut self.buffers
    }

    fn transmit_output(&mut self, amount: usize, timeout: NextTimeout) -> Result<(), ureq::Error> {
        self.stream.get_mut().set_timeout(timeout);
        self.stream.write_all(&self.buffers.output()[..amount])?;
        Ok(())
    }

    fn await_input(&mut self, timeout: NextTimeout) -> Result<bool, ureq::Error> {
        self.stream.get_mut().set_timeout(timeout);
        let amount = self.stream.read(self.buffers.input_append_buf())?;
        self.buffers.input_appended(amount);
        Ok(amount > 0)
    }

    fn is_open(&mut self) -> bool {
        self.stream.get_mut().get_mut().is_open()
    }

    fn is_tls(&self) -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::{Expected, hex, proof_of, sha256};

    #[test]
    fn hashes_like_the_server() {
        assert_eq!(
            hex(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        // The same ones are in apps/server/src/tokens.test.ts.
        let (a, b) = ("a".repeat(64), "b".repeat(64));
        assert_eq!(proof_of("K7QM3XRD", &a), "DR9E");
        assert_eq!(proof_of("K7QM3XRD", &b), "T4S5");
        assert_eq!(proof_of("K7QM3XRE", &a), "QFBK");
    }

    #[test]
    fn a_typed_code_accepts_its_own_certificate_only() {
        let (a, b) = ("a".repeat(64), "b".repeat(64));
        let typed = Expected::from_code(" k7qm 3xrd-dr9e ").expect("three groups");
        assert!(typed.accepts(&a));
        assert!(!typed.accepts(&b));
        // Without the last group there's nothing to go by.
        for short in [
            "",
            "K7QM-3XRD",
            "K7QM-3XRD-DR9",
            "K7QM-3XRD-DR9EE",
            "K7QM-3XRD-DR9é",
        ] {
            assert!(Expected::from_code(short).is_none());
        }
    }
}
