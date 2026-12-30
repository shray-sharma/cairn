//! The network a phone would find this PC on (M18). The firewall lets phones in only on networks
//! Windows treats as private, and it makes new ones public.

use crate::win;
use serde::Serialize;
use std::cmp::Reverse;
use windows::Win32::Networking::NetworkListManager::{
    INetworkListManager, NLM_NETWORK_CATEGORY_DOMAIN_AUTHENTICATED, NLM_NETWORK_CATEGORY_PRIVATE,
    NetworkListManager,
};
use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance};
use windows_sys::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, ERROR_NO_DATA, NO_ERROR};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER,
    GAA_FLAG_SKIP_MULTICAST, GAA_FLAG_SKIP_UNICAST, GetAdaptersAddresses, GetIfEntry2,
    IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211, IP_ADAPTER_ADDRESSES_LH, MIB_IF_ROW2,
};

/// `MIB_IF_ROW2`'s first flag: Windows has a real device for the adapter. VPNs, Hyper-V and WSL
/// don't.
const HARDWARE: u8 = 1;
/// Windows' name for its own virtual adapters, before a number.
const HYPER_V: &str = "Hyper-V Virtual Ethernet Adapter";

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum NetworkState {
    Private,
    Public,
    None,
}

#[derive(Serialize)]
pub struct PhoneNetwork {
    state: NetworkState,
}

/// Whether phones can reach this PC on the network it's on.
#[tauri::command]
pub async fn phone_network() -> Result<PhoneNetwork, String> {
    let networks = find().await.ok_or("Couldn't read the network")?;
    Ok(PhoneNetwork {
        state: state(&networks),
    })
}

/// Opens Windows' settings where that network is made private.
#[tauri::command]
pub async fn open_network_settings() -> Result<(), String> {
    let page = settings_page(main_network(&find().await.unwrap_or_default()));
    // On a thread with COM, which Windows may need to open its settings.
    match win::on_com_thread(move || win::open_in_browser(page)).await {
        Some(true) => Ok(()),
        _ => Err("Couldn't open Windows' settings".into()),
    }
}

/// A connected network, on one adapter.
#[derive(Clone, PartialEq, Debug)]
struct Network {
    /// Windows' own id for it, the same whenever this PC is on it.
    id: String,
    /// The adapter's type, `IF_TYPE_…`.
    kind: u32,
    hardware: bool,
    hyper_v: bool,
    /// It leads out, so it's a way to the internet and not just to a virtual machine.
    gateway: bool,
    /// Windows uses the lowest first.
    metric: u32,
    /// Private, or a company's own.
    private: bool,
}

impl Network {
    /// Wi-Fi or a cable, and not a VPN or virtual. With a shared Hyper-V switch the PC's own
    /// connection runs through a virtual adapter; that one has a gateway.
    fn real(&self) -> bool {
        matches!(self.kind, IF_TYPE_ETHERNET_CSMACD | IF_TYPE_IEEE80211)
            && (self.hardware || self.hyper_v && self.gateway)
    }
}

/// The network the PC would use without a VPN. Of two equal ones the public one, so a problem
/// doesn't go unseen.
fn main_network(networks: &[Network]) -> Option<&Network> {
    networks
        .iter()
        .filter(|n| n.real())
        .min_by_key(|n| (Reverse(n.gateway), n.metric, n.private))
}

fn state(networks: &[Network]) -> NetworkState {
    match main_network(networks) {
        None => NetworkState::None,
        Some(n) if n.private => NetworkState::Private,
        Some(_) => NetworkState::Public,
    }
}

/// Windows' id of the network this PC is on, if it's a private one. Not for a thread that async work
/// runs on.
pub fn main_id() -> Option<String> {
    let networks = tauri::async_runtime::block_on(find())?;
    let main = main_network(&networks)?;
    main.private.then(|| main.id.clone())
}

/// The connection's own page, a step closer than the general one.
fn settings_page(network: Option<&Network>) -> &'static str {
    match network.map(|n| n.kind) {
        Some(IF_TYPE_IEEE80211) => "ms-settings:network-wifi",
        Some(IF_TYPE_ETHERNET_CSMACD) => "ms-settings:network-ethernet",
        _ => "ms-settings:network-status",
    }
}

async fn find() -> Option<Vec<Network>> {
    let found = win::on_com_thread(|| {
        let adapters = adapters()?;
        // SAFETY: COM is set up on this thread.
        match unsafe { connections() } {
            Ok(connections) => Some(join(&adapters, &connections)),
            Err(e) => {
                eprintln!("networks: {e}");
                None
            }
        }
    });
    found.await.flatten()
}

/// Each connection with its adapter, matched by the adapter's id.
fn join(adapters: &[(String, Network)], connections: &[Connection]) -> Vec<Network> {
    connections
        .iter()
        .filter_map(|(id, network, private)| {
            let (_, adapter) = adapters.iter().find(|(a, _)| a.eq_ignore_ascii_case(id))?;
            Some(Network {
                id: network.clone(),
                private: *private,
                ..adapter.clone()
            })
        })
        .collect()
}

/// The adapter's id, the network's, and whether Windows treats that as private.
type Connection = (String, String, bool);

/// The connected networks.
///
/// # Safety
/// COM must be set up on this thread.
unsafe fn connections() -> windows::core::Result<Vec<Connection>> {
    // SAFETY: plain COM calls.
    unsafe {
        let manager: INetworkListManager = CoCreateInstance(&NetworkListManager, None, CLSCTX_ALL)?;
        let list = manager.GetNetworkConnections()?;
        let mut found = Vec::new();
        loop {
            let mut next = [None];
            list.Next(&mut next, None)?;
            let [Some(connection)] = next else {
                return Ok(found);
            };
            if !connection.IsConnected()?.as_bool() {
                continue;
            }
            let network = connection.GetNetwork()?;
            let category = network.GetCategory()?;
            let private = category == NLM_NETWORK_CATEGORY_PRIVATE
                || category == NLM_NETWORK_CATEGORY_DOMAIN_AUTHENTICATED;
            found.push((
                format!("{{{:?}}}", connection.GetAdapterId()?),
                format!("{:?}", network.GetNetworkId()?),
                private,
            ));
        }
    }
}

/// This PC's network adapters by id, not yet with their network. None if Windows doesn't say.
fn adapters() -> Option<Vec<(String, Network)>> {
    // Both IPv4 and IPv6 (AF_UNSPEC).
    const ANY_FAMILY: u32 = 0;
    let flags = GAA_FLAG_INCLUDE_GATEWAYS
        | GAA_FLAG_SKIP_UNICAST
        | GAA_FLAG_SKIP_ANYCAST
        | GAA_FLAG_SKIP_MULTICAST
        | GAA_FLAG_SKIP_DNS_SERVER;
    // In u64s, for the alignment. 16 KB is usually enough; if not, Windows says how much is.
    let mut size = 16 * 1024u32;
    let mut buf: Vec<u64> = Vec::new();
    let mut status = ERROR_BUFFER_OVERFLOW;
    for _ in 0..3 {
        buf = vec![0; (size as usize).div_ceil(8)];
        // SAFETY: a buffer of at least `size` bytes, aligned for the struct.
        status = unsafe {
            GetAdaptersAddresses(
                ANY_FAMILY,
                flags,
                std::ptr::null(),
                buf.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if status != ERROR_BUFFER_OVERFLOW {
            break;
        }
    }
    if status == ERROR_NO_DATA {
        return Some(Vec::new());
    }
    if status != NO_ERROR {
        eprintln!("adapters: {status}");
        return None;
    }
    let mut found = Vec::new();
    let mut next: *const IP_ADAPTER_ADDRESSES_LH = buf.as_ptr().cast();
    // SAFETY: Windows filled the buffer with a list that ends in null; its strings are
    // null-terminated and in the same buffer, which outlives the loop.
    while let Some(adapter) = unsafe { next.as_ref() } {
        next = adapter.Next;
        let mut row = MIB_IF_ROW2 {
            InterfaceLuid: adapter.Luid,
            ..Default::default()
        };
        // SAFETY: a row with its id set, as the API requires.
        let known = unsafe { GetIfEntry2(&mut row) } == NO_ERROR;
        // SAFETY: as above.
        let (id, description) = unsafe {
            (
                std::ffi::CStr::from_ptr(adapter.AdapterName.cast()).to_string_lossy(),
                windows::core::PCWSTR(adapter.Description)
                    .to_string()
                    .unwrap_or_default(),
            )
        };
        found.push((
            id.into_owned(),
            Network {
                id: String::new(),
                kind: adapter.IfType,
                hardware: known && row.InterfaceAndOperStatusFlags._bitfield & HARDWARE != 0,
                hyper_v: description.starts_with(HYPER_V),
                gateway: !adapter.FirstGatewayAddress.is_null(),
                metric: adapter.Ipv4Metric,
                private: false,
            },
        ));
    }
    Some(found)
}

#[cfg(test)]
mod tests {
    use super::{Network, NetworkState, find, join, main_network, settings_page, state};

    const VPN: u32 = 53;

    fn network(kind: u32, metric: u32, private: bool) -> Network {
        Network {
            id: String::new(),
            kind,
            hardware: true,
            hyper_v: false,
            gateway: true,
            metric,
            private,
        }
    }

    fn wifi(metric: u32, private: bool) -> Network {
        network(71, metric, private)
    }

    fn cable(metric: u32, private: bool) -> Network {
        network(6, metric, private)
    }

    /// WSL's or Hyper-V's own network: no way out.
    fn inner() -> Network {
        Network {
            hardware: false,
            hyper_v: true,
            gateway: false,
            ..cable(15, false)
        }
    }

    /// Some VPNs call themselves a cable.
    fn vpn(kind: u32, private: bool) -> Network {
        Network {
            hardware: false,
            ..network(kind, 1, private)
        }
    }

    #[test]
    fn a_vpn_or_virtual_network_doesnt_hide_the_real_one() {
        for (own, expected) in [(true, NetworkState::Private), (false, NetworkState::Public)] {
            let all = [vpn(VPN, !own), vpn(6, !own), inner(), wifi(40, own)];
            assert_eq!(state(&all), expected);
        }
        assert_eq!(
            state(&[vpn(VPN, true), vpn(6, true), inner()]),
            NetworkState::None
        );
        assert_eq!(state(&[]), NetworkState::None);
        // A phone's mobile connection isn't a home network.
        assert_eq!(state(&[network(243, 1, true)]), NetworkState::None);
    }

    #[test]
    fn of_several_real_ones_the_one_in_use_counts() {
        let state = |a, b| state(&[a, b]);
        assert_eq!(
            state(wifi(40, false), cable(25, true)),
            NetworkState::Private
        );
        assert_eq!(
            state(wifi(40, true), cable(25, false)),
            NetworkState::Public
        );
        // A cable to a device, without a way out.
        let device = Network {
            gateway: false,
            ..cable(5, false)
        };
        assert_eq!(state(device, wifi(40, true)), NetworkState::Private);
        assert_eq!(
            state(wifi(25, true), cable(25, false)),
            NetworkState::Public
        );
    }

    #[test]
    fn a_shared_hyper_v_switch_is_the_pcs_own_connection() {
        let shared = Network {
            gateway: true,
            private: true,
            ..inner()
        };
        assert_eq!(state(&[inner(), shared]), NetworkState::Private);
    }

    #[test]
    fn matches_connections_to_their_adapters() {
        let adapters = [("{AB-1}".to_string(), wifi(40, false))];
        let connection = |id: &str| (id.to_string(), "home".to_string(), true);
        let connections = [connection("{ab-1}"), connection("{CD-2}")];
        let home = Network {
            id: "home".into(),
            ..wifi(40, true)
        };
        assert_eq!(join(&adapters, &connections), [home]);
    }

    #[test]
    fn opens_the_page_of_the_connection() {
        let page = |all: &[Network]| settings_page(main_network(all));
        assert_eq!(page(&[wifi(40, false)]), "ms-settings:network-wifi");
        assert_eq!(page(&[cable(25, false)]), "ms-settings:network-ethernet");
        assert_eq!(page(&[]), "ms-settings:network-status");
    }

    #[test]
    fn reads_this_pcs_networks() {
        // Whatever they are; run with --nocapture to see. No names in it.
        let found = tauri::async_runtime::block_on(find()).unwrap();
        println!("{:?}", state(&found));
        for network in found {
            println!("{network:?}");
        }
    }
}
