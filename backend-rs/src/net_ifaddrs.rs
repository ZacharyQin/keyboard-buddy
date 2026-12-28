//! Shared zero-fork LAN IPv4 enumeration and multi-NIC / VPN priority scoring via `libc::getifaddrs`.
//!
//! Priority hierarchy:
//! 1. Physical Wi-Fi (`wlan*`, `wlp*`, `wlx*`) + RFC1918 (`101..=103`)
//! 2. Physical Ethernet (`eth*`, `en*`) + RFC1918 (`91..=93`)
//! 3. Other non-excluded LAN interfaces (`usb*`, `bnep*`, `ap*`) + RFC1918 (`76..=78`)
//! 4. Public routable IPv4 on physical/LAN interfaces (`50..=65`)
//! 5. Overlay / VPN / CGNAT (`tailscale*`, `tun*`, `tap*`, `wg*`, `100.64.0.0/10`) (`20`)
//! 6. Fake-IP / benchmark / TEST-NET (`198.18.0.0/15`, `198.51.100.0/24`, `192.0.2.0/24`, `203.0.113.0/24`) (`10`)
//!
//! Explicitly excluded (`None` / score `0`):
//! - Loopback, unspecified, link-local (`169.254.0.0/16`), multicast, broadcast
//! - Container & virtual bridge interfaces (`lo`, `docker*`, `br-*`, `veth*`, `virbr*`)
use serde_json::{Value, json};
use std::ffi::CStr;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LanIpv4Candidate {
    pub iface: String,
    pub ip: Ipv4Addr,
    pub score: u16,
    pub kind: &'static str,
}

impl LanIpv4Candidate {
    pub fn to_json(&self, port: u16, path_suffix: &str) -> Value {
        let url = if port > 0 {
            format!("http://{}:{port}{path_suffix}", self.ip)
        } else {
            String::new()
        };
        json!({
            "iface": self.iface,
            "ip": self.ip.to_string(),
            "score": self.score,
            "kind": self.kind,
            "url": url,
        })
    }
}

fn is_excluded_iface(low: &str) -> bool {
    low.is_empty()
        || low == "lo"
        || low.starts_with("docker")
        || low.starts_with("br-")
        || low.starts_with("veth")
        || low.starts_with("virbr")
}

fn is_tunnel_iface(low: &str) -> bool {
    low.starts_with("tailscale")
        || low.starts_with("tun")
        || low.starts_with("tap")
        || low.starts_with("wg")
        || low.starts_with("utun")
}

pub fn classify_lan_interface_ipv4(iface: &str, ip: Ipv4Addr) -> Option<(u16, &'static str)> {
    if ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
    {
        return None;
    }
    let low = iface.trim().to_ascii_lowercase();
    if is_excluded_iface(&low) {
        return None;
    }

    let [a, b, c, _] = ip.octets();
    let is_cgnat = a == 100 && (64..=127).contains(&b);
    let is_benchmark_fakeip = a == 198 && (b == 18 || b == 19);
    let is_test_net = (a == 198 && b == 51 && c == 100)
        || (a == 192 && b == 0 && c == 2)
        || (a == 203 && b == 0 && c == 113);

    if is_benchmark_fakeip || is_test_net {
        return Some((10, "vpn"));
    }
    if is_tunnel_iface(&low) || is_cgnat {
        return Some((20, "vpn"));
    }

    let rfc1918_sub = if a == 192 && b == 168 {
        Some(3u16)
    } else if a == 10 {
        Some(2u16)
    } else if a == 172 && (16..=31).contains(&b) {
        Some(1u16)
    } else {
        None
    };

    let is_wifi = low.starts_with("wlan") || low.starts_with("wlp") || low.starts_with("wlx");
    let is_eth = low.starts_with("eth") || low.starts_with("en");

    if is_wifi {
        if let Some(sub) = rfc1918_sub {
            Some((100 + sub, "wifi"))
        } else {
            Some((65, "wifi"))
        }
    } else if is_eth {
        if let Some(sub) = rfc1918_sub {
            Some((90 + sub, "ethernet"))
        } else {
            Some((60, "ethernet"))
        }
    } else if let Some(sub) = rfc1918_sub {
        Some((75 + sub, "lan"))
    } else {
        Some((50, "lan"))
    }
}

pub fn score_lan_interface_ipv4(iface: &str, ip: Ipv4Addr) -> u16 {
    classify_lan_interface_ipv4(iface, ip)
        .map(|(s, _)| s)
        .unwrap_or(0)
}

pub fn rank_lan_ipv4_candidates(
    raw: &[(String, Ipv4Addr)],
    route_hint: Option<Ipv4Addr>,
) -> Vec<LanIpv4Candidate> {
    let mut scored: Vec<LanIpv4Candidate> = Vec::with_capacity(raw.len());
    for (iface, ip) in raw {
        if let Some((score, kind)) = classify_lan_interface_ipv4(iface, *ip) {
            scored.push(LanIpv4Candidate {
                iface: iface.clone(),
                ip: *ip,
                score,
                kind,
            });
        }
    }

    scored.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| {
                let a_hint = route_hint == Some(a.ip);
                let b_hint = route_hint == Some(b.ip);
                b_hint.cmp(&a_hint)
            })
            .then_with(|| a.iface.cmp(&b.iface))
            .then_with(|| a.ip.octets().cmp(&b.ip.octets()))
    });

    let mut deduped: Vec<LanIpv4Candidate> = Vec::with_capacity(scored.len());
    for cand in scored {
        if !deduped.iter().any(|c| c.ip == cand.ip) {
            deduped.push(cand);
        }
    }
    deduped
}

fn probe_default_route_ipv4() -> Option<Ipv4Addr> {
    let sock = UdpSocket::bind(("0.0.0.0", 0)).ok()?;
    sock.connect(("192.0.2.1", 80)).ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip),
        _ => None,
    }
}

pub fn enumerate_lan_ipv4_candidates() -> Vec<LanIpv4Candidate> {
    let mut raw: Vec<(String, Ipv4Addr)> = Vec::new();
    let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: POSIX getifaddrs allocates a linked list freed unconditionally by freeifaddrs below.
    if unsafe { libc::getifaddrs(&mut ifap) } == 0 && !ifap.is_null() {
        let mut cur = ifap;
        while !cur.is_null() {
            // SAFETY: cur is a valid node in the getifaddrs list.
            let ifa = unsafe { &*cur };
            let flags = ifa.ifa_flags as i32;
            let is_up = (flags & libc::IFF_UP) != 0 && (flags & libc::IFF_LOOPBACK) == 0;
            if is_up
                && !ifa.ifa_name.is_null()
                && !ifa.ifa_addr.is_null()
                && unsafe { (*ifa.ifa_addr).sa_family as i32 } == libc::AF_INET
            {
                let name = unsafe { CStr::from_ptr(ifa.ifa_name) }
                    .to_string_lossy()
                    .into_owned();
                let sin = unsafe { &*(ifa.ifa_addr as *const libc::sockaddr_in) };
                let ip = Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr));
                raw.push((name, ip));
            }
            cur = ifa.ifa_next;
        }
        unsafe {
            libc::freeifaddrs(ifap);
        }
    }
    let route_hint = probe_default_route_ipv4();
    rank_lan_ipv4_candidates(&raw, route_hint)
}

pub fn detect_best_lan_ipv4() -> Option<Ipv4Addr> {
    enumerate_lan_ipv4_candidates().into_iter().next().map(|c| c.ip)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lan_scoring_prefers_wifi_over_eth_excludes_docker_and_demotes_tailscale_and_clash_tun() {
        let raw = vec![
            ("lo".to_string(), Ipv4Addr::new(127, 0, 0, 1)),
            ("docker0".to_string(), Ipv4Addr::new(172, 17, 0, 1)),
            ("br-9f8e7d".to_string(), Ipv4Addr::new(172, 18, 0, 1)),
            ("veth123abc".to_string(), Ipv4Addr::new(192, 168, 99, 1)),
            ("virbr0".to_string(), Ipv4Addr::new(192, 168, 122, 1)),
            ("tun0".to_string(), Ipv4Addr::new(198, 18, 0, 1)),
            ("utun3".to_string(), Ipv4Addr::new(198, 51, 100, 7)),
            ("tailscale0".to_string(), Ipv4Addr::new(100, 95, 85, 58)),
            ("wg0".to_string(), Ipv4Addr::new(10, 8, 0, 2)),
            ("enp4s0".to_string(), Ipv4Addr::new(192, 168, 1, 88)),
            ("wlan0".to_string(), Ipv4Addr::new(192, 168, 1, 42)),
        ];

        // Even if TUN (198.18.0.1) hijacked the default route, physical Wi-Fi MUST win!
        let ranked = rank_lan_ipv4_candidates(&raw, Some(Ipv4Addr::new(198, 18, 0, 1)));
        let ips: Vec<Ipv4Addr> = ranked.iter().map(|c| c.ip).collect();

        // Excluded virtual bridges MUST NOT appear at all
        assert!(!ips.contains(&Ipv4Addr::new(127, 0, 0, 1)));
        assert!(!ips.contains(&Ipv4Addr::new(172, 17, 0, 1)));
        assert!(!ips.contains(&Ipv4Addr::new(172, 18, 0, 1)));
        assert!(!ips.contains(&Ipv4Addr::new(192, 168, 99, 1)));
        assert!(!ips.contains(&Ipv4Addr::new(192, 168, 122, 1)));

        // Exact ordering: wlan0 (wifi RFC1918) > enp4s0 (eth RFC1918) > tailscale0/wg0 (vpn 20) > tun0/utun3 (198.18 / 198.51.100 10)
        assert_eq!(ranked[0].iface, "wlan0");
        assert_eq!(ranked[0].ip, Ipv4Addr::new(192, 168, 1, 42));
        assert_eq!(ranked[0].kind, "wifi");

        assert_eq!(ranked[1].iface, "enp4s0");
        assert_eq!(ranked[1].ip, Ipv4Addr::new(192, 168, 1, 88));
        assert_eq!(ranked[1].kind, "ethernet");

        // VPNs and fake-ip tunnels sit strictly at the bottom as last-resort fallbacks
        assert!(ranked[2].score <= 20 && ranked[2].kind == "vpn");
        let last_two: Vec<Ipv4Addr> = ranked[ranked.len() - 2..].iter().map(|c| c.ip).collect();
        assert!(last_two.contains(&Ipv4Addr::new(198, 18, 0, 1)));
        assert!(last_two.contains(&Ipv4Addr::new(198, 51, 100, 7)));
    }
}
