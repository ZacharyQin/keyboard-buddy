use serde_json::{Value, json};
use std::fs::File;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::os::fd::RawFd;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const DEFAULT_TTL_SECS: u64 = 600;
const MIN_TTL_SECS: u64 = 15;
const MAX_TTL_SECS: u64 = 3600;
const MAX_CONCURRENT_CONNS: usize = 6;
const MAX_HTTP_HEADER_BYTES: usize = 8 * 1024;
const MAX_HTTP_BODY_BYTES: usize = 64 * 1024;

const ALLOWED_KEYS: &[&str] = &[
    "ArrowLeft",
    "ArrowRight",
    "ArrowUp",
    "ArrowDown",
    "Backspace",
    "Delete",
    "Enter",
    "Tab",
    "Home",
    "End",
];

#[derive(Debug, Clone)]
pub enum LanInputWorkerEvent {
    PeerState {
        session_id: u64,
        peer_connected: bool,
    },
    Delta {
        session_id: u64,
        bs: u32,
        text: String,
        sensitive: bool,
    },
    Key {
        session_id: u64,
        key: String,
        count: u32,
    },
    Expired {
        session_id: u64,
    },
}

struct WakePipe {
    read_fd: RawFd,
    write_fd: RawFd,
}

impl WakePipe {
    fn new() -> Option<Self> {
        let mut fds = [-1i32; 2];
        let rc = unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_NONBLOCK | libc::O_CLOEXEC) };
        if rc == 0 {
            Some(Self {
                read_fd: fds[0],
                write_fd: fds[1],
            })
        } else {
            None
        }
    }

    fn notify(&self) {
        let b = [1u8; 1];
        unsafe {
            let _ = libc::write(self.write_fd, b.as_ptr() as *const libc::c_void, 1);
        }
    }

    fn drain(&self) {
        let mut buf = [0u8; 64];
        loop {
            let n = unsafe { libc::read(self.read_fd, buf.as_mut_ptr() as *mut libc::c_void, buf.len()) };
            if n <= 0 {
                break;
            }
        }
    }
}

impl Drop for WakePipe {
    fn drop(&mut self) {
        unsafe {
            if self.read_fd >= 0 {
                libc::close(self.read_fd);
            }
            if self.write_fd >= 0 {
                libc::close(self.write_fd);
            }
        }
    }
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn random_token_128() -> String {
    let mut bytes = [0u8; 16];
    if let Ok(mut f) = File::open("/dev/urandom")
        && f.read_exact(&mut bytes).is_ok()
    {
        let mut out = String::with_capacity(32);
        for b in bytes {
            use std::fmt::Write as _;
            let _ = write!(&mut out, "{b:02x}");
        }
        return out;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{nanos:032x}")
}

fn rank_ipv4(ip: Ipv4Addr) -> u8 {
    let oct = ip.octets();
    if ip.is_loopback() || ip.is_unspecified() || ip.is_link_local() || ip.is_multicast() {
        return 0;
    }
    // RFC1918 LAN addresses get top priority
    if oct[0] == 192 && oct[1] == 168 {
        return 5;
    }
    if oct[0] == 10 {
        return 4;
    }
    if oct[0] == 172 && (16..=31).contains(&oct[1]) {
        return 4;
    }
    // Tailscale / CGNAT mesh fallback
    if oct[0] == 100 && (64..=127).contains(&oct[1]) {
        return 2;
    }
    3
}

fn enumerate_lan_ipv4_via_ifaddrs() -> Option<Ipv4Addr> {
    unsafe {
        let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut ifap) != 0 || ifap.is_null() {
            return None;
        }
        let mut best: Option<(u8, Ipv4Addr)> = None;
        let mut cur = ifap;
        while !cur.is_null() {
            let ifa = &*cur;
            let flags = ifa.ifa_flags as i32;
            if (flags & libc::IFF_UP) != 0
                && (flags & libc::IFF_LOOPBACK) == 0
                && !ifa.ifa_addr.is_null()
                && (*ifa.ifa_addr).sa_family as i32 == libc::AF_INET
            {
                let sin = &*(ifa.ifa_addr as *const libc::sockaddr_in);
                let ip = Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr));
                let r = rank_ipv4(ip);
                if r > 0 && best.map(|(br, _)| r > br).unwrap_or(true) {
                    best = Some((r, ip));
                }
            }
            cur = ifa.ifa_next;
        }
        libc::freeifaddrs(ifap);
        best.map(|(_, ip)| ip)
    }
}

pub fn detect_lan_ipv4() -> Ipv4Addr {
    if let Ok(socket) = UdpSocket::bind("0.0.0.0:0")
        && socket.connect("192.0.2.1:80").is_ok()
        && let Ok(local) = socket.local_addr()
        && let IpAddr::V4(ip) = local.ip()
        && rank_ipv4(ip) >= 3
    {
        return ip;
    }
    enumerate_lan_ipv4_via_ifaddrs().unwrap_or(Ipv4Addr::LOCALHOST)
}

struct ActiveLanSession {
    session_id: u64,
    url: String,
    lan_ip: String,
    port: u16,
    locale: String,
    ttl_secs: u64,
    started_at: Instant,
    deadline_offset_ms: Arc<AtomicU64>,
    peer_connected: Arc<AtomicBool>,
    ops_count: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl ActiveLanSession {
    fn remaining_seconds(&self) -> u64 {
        let elapsed_ms = self.started_at.elapsed().as_millis() as u64;
        let dl_ms = self.deadline_offset_ms.load(Ordering::Acquire);
        dl_ms.saturating_sub(elapsed_ms) / 1000
    }

    fn is_expired(&self) -> bool {
        let elapsed_ms = self.started_at.elapsed().as_millis() as u64;
        let dl_ms = self.deadline_offset_ms.load(Ordering::Acquire);
        elapsed_ms >= dl_ms || self.stop.load(Ordering::Acquire)
    }

    fn status_json(&self) -> Value {
        json!({
            "ok": true,
            "active": !self.is_expired(),
            "sessionId": self.session_id,
            "url": self.url,
            "lanIp": self.lan_ip,
            "port": self.port,
            "locale": self.locale,
            "peerConnected": self.peer_connected.load(Ordering::Acquire),
            "ttlSeconds": self.ttl_secs,
            "remainingSeconds": self.remaining_seconds(),
            "opsCount": self.ops_count.load(Ordering::Acquire),
        })
    }

    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for ActiveLanSession {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub struct LanInputEngine {
    next_session_id: u64,
    active: Option<ActiveLanSession>,
    tx: mpsc::Sender<LanInputWorkerEvent>,
    rx: Mutex<mpsc::Receiver<LanInputWorkerEvent>>,
    wake: Option<Arc<WakePipe>>,
}

impl Default for LanInputEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl LanInputEngine {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel();
        Self {
            next_session_id: 1,
            active: None,
            tx,
            rx: Mutex::new(rx),
            wake: WakePipe::new().map(Arc::new),
        }
    }

    pub fn wake_fd(&self) -> Option<RawFd> {
        self.wake.as_ref().map(|w| w.read_fd)
    }

    pub fn inactive_json() -> Value {
        json!({
            "ok": true,
            "active": false,
            "sessionId": 0,
            "url": "",
            "lanIp": "",
            "port": 0,
            "locale": "zh-cn",
            "peerConnected": false,
            "ttlSeconds": DEFAULT_TTL_SECS,
            "remainingSeconds": 0,
            "opsCount": 0,
        })
    }

    pub fn status(&mut self) -> Value {
        if let Some(sess) = self.active.as_ref()
            && sess.is_expired()
        {
            if let Some(mut old) = self.active.take() {
                old.shutdown();
            }
            return Self::inactive_json();
        }
        match self.active.as_ref() {
            Some(sess) => sess.status_json(),
            None => Self::inactive_json(),
        }
    }

    pub fn stop(&mut self) -> Value {
        if let Some(mut old) = self.active.take() {
            old.shutdown();
        }
        Self::inactive_json()
    }

    pub fn start(&mut self, bind_local_only: bool, ttl_seconds: u64, locale: &str) -> Value {
        self.stop();
        let bind_addr = if bind_local_only { "127.0.0.1:0" } else { "0.0.0.0:0" };
        let listener = match TcpListener::bind(bind_addr) {
            Ok(l) => l,
            Err(e) => {
                return json!({
                    "ok": false,
                    "active": false,
                    "error": format!("Failed to bind LAN listener: {e}"),
                });
            }
        };
        if let Err(e) = listener.set_nonblocking(true) {
            return json!({
                "ok": false,
                "active": false,
                "error": format!("Failed to configure nonblocking listener: {e}"),
            });
        }
        let port = match listener.local_addr() {
            Ok(a) => a.port(),
            Err(e) => {
                return json!({
                    "ok": false,
                    "active": false,
                    "error": format!("Failed to inspect listener port: {e}"),
                });
            }
        };

        let lan_ip = if bind_local_only {
            Ipv4Addr::LOCALHOST
        } else {
            detect_lan_ipv4()
        };
        let norm_locale = if locale.trim().to_ascii_lowercase().starts_with("en") {
            "en".to_string()
        } else {
            "zh-cn".to_string()
        };
        let ttl = ttl_seconds.clamp(MIN_TTL_SECS, MAX_TTL_SECS);
        let ttl_ms = ttl * 1000;
        let token = random_token_128();
        let url = format!("http://{lan_ip}:{port}/i/{token}");

        let session_id = self.next_session_id;
        self.next_session_id += 1;

        let started_at = Instant::now();
        let deadline_offset_ms = Arc::new(AtomicU64::new(ttl_ms));
        let peer_connected = Arc::new(AtomicBool::new(false));
        let ops_count = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let active_conns = Arc::new(AtomicUsize::new(0));

        let html_bytes = Arc::new(render_mobile_companion_html(&token, &norm_locale).into_bytes());
        let token_arc = Arc::new(token);

        let th_stop = stop.clone();
        let th_dl = deadline_offset_ms.clone();
        let th_peer = peer_connected.clone();
        let th_ops = ops_count.clone();
        let th_tx = self.tx.clone();
        let th_wake = self.wake.clone();

        let handle = thread::spawn(move || {
            let mut workers: Vec<JoinHandle<()>> = Vec::new();
            let mut expired_emitted = false;
            loop {
                if th_stop.load(Ordering::Acquire) {
                    break;
                }
                let elapsed_ms = started_at.elapsed().as_millis() as u64;
                if elapsed_ms >= th_dl.load(Ordering::Acquire) {
                    expired_emitted = true;
                    break;
                }
                workers.retain(|h| !h.is_finished());
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nodelay(true);
                        let prev = active_conns.fetch_add(1, Ordering::AcqRel);
                        if prev >= MAX_CONCURRENT_CONNS {
                            active_conns.fetch_sub(1, Ordering::AcqRel);
                            let _ = write_http_response(
                                &mut stream,
                                "503 Service Unavailable",
                                "text/plain; charset=utf-8",
                                false,
                                b"Busy",
                            );
                            continue;
                        }
                        let c_stop = th_stop.clone();
                        let c_dl = th_dl.clone();
                        let c_peer = th_peer.clone();
                        let c_ops = th_ops.clone();
                        let c_tok = token_arc.clone();
                        let c_html = html_bytes.clone();
                        let c_conns = active_conns.clone();
                        let c_tx = th_tx.clone();
                        let c_wake = th_wake.clone();
                        workers.push(thread::spawn(move || {
                            handle_lan_client(
                                stream,
                                session_id,
                                started_at,
                                ttl_ms,
                                &c_tok,
                                &c_html,
                                &c_stop,
                                &c_dl,
                                &c_peer,
                                &c_ops,
                                &c_tx,
                                c_wake.as_deref(),
                            );
                            c_conns.fetch_sub(1, Ordering::AcqRel);
                        }));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(25));
                    }
                    Err(_) => break,
                }
            }
            th_stop.store(true, Ordering::Release);
            drop(listener);
            if expired_emitted {
                let _ = th_tx.send(LanInputWorkerEvent::Expired { session_id });
                if let Some(w) = th_wake.as_ref() {
                    w.notify();
                }
            }
            for w in workers {
                let _ = w.join();
            }
        });

        let sess = ActiveLanSession {
            session_id,
            url,
            lan_ip: lan_ip.to_string(),
            port,
            locale: norm_locale,
            ttl_secs: ttl,
            started_at,
            deadline_offset_ms,
            peer_connected,
            ops_count,
            stop,
            handle: Some(handle),
        };
        let status = sess.status_json();
        self.active = Some(sess);
        status
    }

    pub fn drain_events(&mut self) -> Vec<LanInputWorkerEvent> {
        if let Some(w) = self.wake.as_ref() {
            w.drain();
        }
        let mut out = Vec::new();
        if let Ok(rx) = self.rx.lock() {
            while let Ok(ev) = rx.try_recv() {
                out.push(ev);
            }
        }
        if let Some(sess) = self.active.as_ref()
            && sess.is_expired()
            && let Some(mut old) = self.active.take()
        {
            old.shutdown();
        }
        out
    }
}

fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    keep_alive: bool,
    body: &[u8],
) -> std::io::Result<()> {
    let conn = if keep_alive { "keep-alive" } else { "close" };
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: {conn}\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n").map(|idx| idx + 4)
}

#[allow(clippy::too_many_arguments)]
fn handle_lan_client(
    mut stream: TcpStream,
    session_id: u64,
    started_at: Instant,
    ttl_ms: u64,
    expected_token: &str,
    html_bytes: &[u8],
    stop: &AtomicBool,
    deadline_offset_ms: &AtomicU64,
    peer_connected: &AtomicBool,
    ops_count: &AtomicU64,
    tx: &mpsc::Sender<LanInputWorkerEvent>,
    wake: Option<&WakePipe>,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let page_path = format!("/i/{expected_token}");
    let act_path = format!("/i/{expected_token}/act");

    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];

    for _req_num in 0..16_384 {
        if stop.load(Ordering::Acquire) {
            break;
        }
        // Read until \r\n\r\n
        let header_end = loop {
            if let Some(pos) = find_header_end(&buf) {
                break Some(pos);
            }
            if buf.len() >= MAX_HTTP_HEADER_BYTES {
                let _ = write_http_response(&mut stream, "431 Request Header Fields Too Large", "text/plain", false, b"Header too large");
                return;
            }
            match stream.read(&mut chunk) {
                Ok(0) => return,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
                Err(_) => return,
            }
        };
        let Some(hend) = header_end else { return };
        if stop.load(Ordering::Acquire) {
            return;
        }

        let header_str = match std::str::from_utf8(&buf[..hend]) {
            Ok(s) => s,
            Err(_) => {
                let _ = write_http_response(&mut stream, "400 Bad Request", "text/plain", false, b"Invalid header");
                return;
            }
        };

        let mut lines = header_str.split("\r\n");
        let req_line = lines.next().unwrap_or("");
        let mut parts = req_line.split_whitespace();
        let method = parts.next().unwrap_or("");
        let raw_target = parts.next().unwrap_or("");
        let http_ver = parts.next().unwrap_or("HTTP/1.1");
        let path_only = raw_target.split('?').next().unwrap_or("");

        let mut content_len: usize = 0;
        let mut client_wants_close = http_ver.eq_ignore_ascii_case("HTTP/1.0");
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                let k_trim = k.trim();
                let v_trim = v.trim();
                if k_trim.eq_ignore_ascii_case("content-length") {
                    content_len = v_trim.parse::<usize>().unwrap_or(0);
                } else if k_trim.eq_ignore_ascii_case("connection") {
                    if v_trim.eq_ignore_ascii_case("close") {
                        client_wants_close = true;
                    } else if v_trim.eq_ignore_ascii_case("keep-alive") {
                        client_wants_close = false;
                    }
                }
            }
        }

        let method_owned = method.to_string();
        let path_owned = path_only.to_string();

        if content_len > MAX_HTTP_BODY_BYTES {
            let _ = write_http_response(&mut stream, "413 Payload Too Large", "text/plain", false, b"Payload too large");
            return;
        }

        let total_needed = hend + content_len;
        while buf.len() < total_needed {
            match stream.read(&mut chunk) {
                Ok(0) => return,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
                Err(_) => return,
            }
        }
        let body_bytes = buf[hend..total_needed].to_vec();
        buf.drain(..total_needed);

        let elapsed_ms = started_at.elapsed().as_millis() as u64;
        if elapsed_ms >= deadline_offset_ms.load(Ordering::Acquire) {
            let _ = write_http_response(&mut stream, "410 Gone", "text/plain", false, b"Session expired");
            return;
        }

        let is_page = ct_eq(path_owned.as_bytes(), page_path.as_bytes());
        let is_act = ct_eq(path_owned.as_bytes(), act_path.as_bytes());

        if !is_page && !is_act {
            let _ = write_http_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", false, b"Not Found");
            return;
        }

        // Refresh rolling idle TTL on every authenticated hit
        let next_dl = elapsed_ms.saturating_add(ttl_ms);
        deadline_offset_ms.store(next_dl, Ordering::Release);
        let keep_alive = !client_wants_close;

        if is_page {
            if method_owned != "GET" && method_owned != "HEAD" {
                let _ = write_http_response(&mut stream, "405 Method Not Allowed", "text/plain", false, b"Method Not Allowed");
                return;
            }
            if !peer_connected.swap(true, Ordering::AcqRel) {
                let _ = tx.send(LanInputWorkerEvent::PeerState {
                    session_id,
                    peer_connected: true,
                });
                if let Some(w) = wake {
                    w.notify();
                }
            }
            let payload = if method_owned == "HEAD" { &[][..] } else { html_bytes };
            if write_http_response(&mut stream, "200 OK", "text/html; charset=utf-8", keep_alive, payload).is_err() || !keep_alive {
                return;
            }
            continue;
        }

        // POST /i/{token}/act
        if method_owned != "POST" {
            let _ = write_http_response(&mut stream, "405 Method Not Allowed", "text/plain", false, b"Method Not Allowed");
            return;
        }

        let parsed: Value = match serde_json::from_slice(&body_bytes) {
            Ok(v) => v,
            Err(_) => {
                let _ = write_http_response(&mut stream, "400 Bad Request", "application/json", keep_alive, br#"{"ok":false,"error":"invalid_json"}"#);
                if !keep_alive {
                    return;
                }
                continue;
            }
        };

        let op = parsed.get("op").and_then(Value::as_str).unwrap_or("");
        let mut resp_ok = true;
        match op {
            "hello" => {
                if !peer_connected.swap(true, Ordering::AcqRel) {
                    let _ = tx.send(LanInputWorkerEvent::PeerState {
                        session_id,
                        peer_connected: true,
                    });
                    if let Some(w) = wake {
                        w.notify();
                    }
                }
            }
            "bye" => {
                if peer_connected.swap(false, Ordering::AcqRel) {
                    let _ = tx.send(LanInputWorkerEvent::PeerState {
                        session_id,
                        peer_connected: false,
                    });
                    if let Some(w) = wake {
                        w.notify();
                    }
                }
            }
            "delta" => {
                if !peer_connected.swap(true, Ordering::AcqRel) {
                    let _ = tx.send(LanInputWorkerEvent::PeerState {
                        session_id,
                        peer_connected: true,
                    });
                }
                let bs = parsed.get("bs").and_then(Value::as_u64).unwrap_or(0).min(512) as u32;
                let text = parsed.get("text").and_then(Value::as_str).unwrap_or("").to_string();
                let sensitive = parsed.get("sensitive").and_then(Value::as_bool).unwrap_or(false);
                if bs > 0 || !text.is_empty() {
                    ops_count.fetch_add(1, Ordering::AcqRel);
                    let _ = tx.send(LanInputWorkerEvent::Delta {
                        session_id,
                        bs,
                        text,
                        sensitive,
                    });
                    if let Some(w) = wake {
                        w.notify();
                    }
                }
            }
            "key" => {
                if !peer_connected.swap(true, Ordering::AcqRel) {
                    let _ = tx.send(LanInputWorkerEvent::PeerState {
                        session_id,
                        peer_connected: true,
                    });
                }
                let key = parsed.get("key").and_then(Value::as_str).unwrap_or("");
                let count = parsed.get("count").and_then(Value::as_u64).unwrap_or(1).clamp(1, 32) as u32;
                if ALLOWED_KEYS.contains(&key) {
                    ops_count.fetch_add(1, Ordering::AcqRel);
                    let _ = tx.send(LanInputWorkerEvent::Key {
                        session_id,
                        key: key.to_string(),
                        count,
                    });
                    if let Some(w) = wake {
                        w.notify();
                    }
                } else {
                    resp_ok = false;
                }
            }
            _ => {
                resp_ok = false;
            }
        }

        let rem_secs = (next_dl.saturating_sub(elapsed_ms)) / 1000;
        let reply = if resp_ok {
            format!(r#"{{"ok":true,"ttl":{rem_secs}}}"#)
        } else {
            r#"{"ok":false,"error":"unsupported_op"}"#.to_string()
        };
        if write_http_response(
            &mut stream,
            if resp_ok { "200 OK" } else { "400 Bad Request" },
            "application/json; charset=utf-8",
            keep_alive,
            reply.as_bytes(),
        )
        .is_err()
            || !keep_alive
        {
            return;
        }
    }
}

pub fn render_mobile_companion_html(token: &str, locale: &str) -> String {
    let is_en = locale == "en";
    let placeholder = if is_en { "Type to stream live…" } else { "输入即刻同步上屏…" };
    let secret_placeholder = if is_en { "Masked secret stream…" } else { "无痕掩码直传…" };
    let title = if is_en { "Steam Deck Input" } else { "Steam Deck 协同输入" };
    let act_url = format!("/i/{token}/act");

    format!(
        r##"<!doctype html>
<html lang="{lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,interactive-widget=resizes-content" />
<title>{title}</title>
<style>
:root {{
  --bg: #080d14;
  --card: rgba(17, 25, 38, 0.92);
  --line: rgba(123, 220, 197, 0.18);
  --mint: #7bdcc5;
  --cyan: #62d9f5;
  --amber: #f5b962;
  --rose: #ff7a7a;
  --txt: #eef6ff;
  --muted: rgba(200, 218, 240, 0.52);
  --vvh: 100dvh;
}}
* {{ box-sizing: border-box; -webkit-tap-highlight-color: transparent; }}
html, body {{
  margin: 0; padding: 0; width: 100%; height: var(--vvh);
  overflow: hidden; background: radial-gradient(circle at 50% -10%, rgba(98,217,245,0.14), transparent 58%), var(--bg);
  color: var(--txt); font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
}}
.shell {{
  display: flex; flex-direction: column; width: 100%; height: 100%;
  max-width: 540px; margin: 0 auto; padding: 10px 12px max(10px, env(safe-area-inset-bottom));
  gap: 8px;
}}
.top {{
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-shrink: 0;
}}
.brand {{
  display: inline-flex; align-items: center; gap: 8px; padding: 6px 11px;
  border-radius: 999px; background: var(--card); border: 1px solid var(--line);
  font-size: 12.5px; font-weight: 700; letter-spacing: 0.02em;
}}
.dot {{
  width: 8px; height: 8px; border-radius: 999px; background: var(--mint);
  box-shadow: 0 0 10px var(--mint); animation: pulse 2s ease-in-out infinite;
}}
.brand[data-state="err"] .dot {{ background: var(--rose); box-shadow: 0 0 10px var(--rose); animation: none; }}
.brand[data-state="secret"] .dot {{ background: var(--amber); box-shadow: 0 0 10px var(--amber); }}
@keyframes pulse {{ 0%, 100% {{ transform: scale(1); opacity: 0.9; }} 50% {{ transform: scale(1.28); opacity: 0.45; }} }}
.tools {{ display: flex; align-items: center; gap: 6px; }}
.ibtn {{
  appearance: none; border: 1px solid rgba(255,255,255,0.1); background: var(--card);
  color: var(--txt); width: 38px; height: 38px; border-radius: 12px;
  display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
  transition: transform 90ms ease, border-color 140ms ease, background 140ms ease, color 140ms ease;
}}
.ibtn:active {{ transform: scale(0.92); }}
.ibtn svg {{ width: 18px; height: 18px; stroke: currentColor; fill: none; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }}
.ibtn[data-on="1"] {{
  color: #10161f; background: linear-gradient(135deg, var(--amber), #ffd79a);
  border-color: transparent; box-shadow: 0 0 14px rgba(245,185,98,0.38);
}}
.ibtn.ok-flash {{
  color: #091512; background: var(--mint); border-color: transparent;
}}
.stage {{
  position: relative; flex: 1; min-height: 76px; border-radius: 16px;
  background: var(--card); border: 1.5px solid var(--line);
  display: flex; flex-direction: column; overflow: hidden;
  transition: border-color 150ms ease, box-shadow 150ms ease;
}}
.stage[data-composing="1"] {{ border-color: rgba(98,217,245,0.65); box-shadow: 0 0 18px rgba(98,217,245,0.16); }}
.stage[data-secret="1"] {{ border-color: rgba(245,185,98,0.52); }}
.stage::after {{
  content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 2.5px;
  background: linear-gradient(90deg, transparent, var(--mint), var(--cyan), transparent);
  opacity: 0; transform: scaleX(0.35); transition: opacity 160ms ease, transform 220ms ease;
  pointer-events: none;
}}
.stage[data-ripple="1"]::after {{ opacity: 1; transform: scaleX(1); }}
#pad {{
  flex: 1; width: 100%; border: 0; outline: 0; resize: none; background: transparent;
  color: var(--txt); font-size: 17px; line-height: 1.45; padding: 13px 14px 28px;
  font-family: inherit; caret-color: var(--cyan);
}}
.stage[data-secret="1"] #pad {{ -webkit-text-security: disc; letter-spacing: 0.08em; caret-color: var(--amber); }}
.hint {{
  position: absolute; left: 14px; top: 13px; color: var(--muted); font-size: 16px;
  pointer-events: none; transition: opacity 100ms ease;
}}
.hint[data-hide="1"] {{ opacity: 0; }}
.echo {{
  position: absolute; right: 10px; bottom: 7px; display: inline-flex; align-items: center; gap: 5px;
  padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600;
  color: var(--mint); background: rgba(123,220,197,0.11); opacity: 0;
  transform: translateY(3px); transition: opacity 130ms ease, transform 130ms ease; pointer-events: none;
}}
.echo[data-show="1"] {{ opacity: 1; transform: translateY(0); }}
.scrub {{
  position: relative; height: 38px; border-radius: 12px; flex-shrink: 0;
  background: rgba(18, 28, 42, 0.94); border: 1px solid rgba(98,217,245,0.2);
  display: flex; align-items: center; justify-content: space-between; padding: 0 16px;
  touch-action: none; user-select: none; overflow: hidden;
}}
.scrub svg {{ width: 14px; height: 14px; stroke: var(--muted); fill: none; stroke-width: 2.1; stroke-linecap: round; stroke-linejoin: round; }}
.puck {{
  width: 28px; height: 6px; border-radius: 999px;
  background: linear-gradient(90deg, var(--mint), var(--cyan));
  box-shadow: 0 0 10px rgba(98,217,245,0.5);
  transition: transform 60ms linear;
}}
.scrub[data-active="1"] {{ border-color: var(--cyan); background: rgba(24, 38, 58, 0.98); }}
.dock {{ display: flex; flex-direction: column; gap: 7px; flex-shrink: 0; }}
.row6 {{ display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; }}
.row2 {{ display: grid; grid-template-columns: 1fr 2.4fr; gap: 6px; }}
.kbtn {{
  appearance: none; border: 1px solid rgba(255,255,255,0.1); border-radius: 13px;
  background: rgba(20, 30, 44, 0.95); color: var(--txt); height: 44px;
  display: flex; align-items: center; justify-content: center; gap: 6px;
  cursor: pointer; touch-action: manipulation; user-select: none;
  transition: transform 75ms ease, background 120ms ease, border-color 120ms ease;
}}
.kbtn:active, .kbtn[data-held="1"] {{
  transform: scale(0.94); background: rgba(98,217,245,0.18); border-color: rgba(98,217,245,0.55);
}}
.kbtn svg {{ width: 20px; height: 20px; stroke: currentColor; fill: none; stroke-width: 2.1; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }}
.kbtn.del {{ color: #ffb4b4; border-color: rgba(255,122,122,0.2); }}
.kbtn.submit {{
  color: #061412; font-weight: 800; border: 0;
  background: linear-gradient(135deg, var(--mint), var(--cyan));
  box-shadow: 0 4px 16px rgba(98,217,245,0.28);
}}
.kbtn.submit:active {{ transform: scale(0.97); filter: brightness(1.06); }}
</style>
</head>
<body>
<div class="shell">
  <div class="top">
    <div class="brand" id="brand" data-state="ok">
      <span class="dot"></span>
      <span>{title}</span>
    </div>
    <div class="tools">
      <button class="ibtn" id="btnLock" type="button" data-on="0" aria-label="Secret Lock">
        <svg id="icoUnlock" viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 7.6-1.7"/></svg>
        <svg id="icoLock" viewBox="0 0 24 24" style="display:none"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
      </button>
      <button class="ibtn" id="btnPaste" type="button" aria-label="Paste Clipboard">
        <svg viewBox="0 0 24 24"><path d="M9 4h6a1 1 0 0 1 1 1v2H8V5a1 1 0 0 1 1-1z"/><path d="M8 6H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-2"/><path d="M12 11v6"/><path d="M9.5 14.5 12 17l2.5-2.5"/></svg>
      </button>
      <button class="ibtn" id="btnClear" type="button" aria-label="Reset Pad">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>
      </button>
    </div>
  </div>

  <div class="stage" id="stage" data-secret="0" data-composing="0" data-ripple="0">
    <span class="hint" id="hint">{placeholder}</span>
    <textarea id="pad" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea>
    <span class="echo" id="echo"></span>
  </div>

  <div class="scrub" id="scrub" aria-label="Cursor Trackpad">
    <svg viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg>
    <div class="puck" id="puck"></div>
    <svg viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg>
  </div>

  <div class="dock">
    <div class="row6">
      <button class="kbtn" type="button" data-rkey="ArrowLeft" aria-label="Left">
        <svg viewBox="0 0 24 24"><path d="M19 12H5"/><path d="m11 18-6-6 6-6"/></svg>
      </button>
      <button class="kbtn" type="button" data-rkey="ArrowUp" aria-label="Up">
        <svg viewBox="0 0 24 24"><path d="M12 19V5"/><path d="m6 11 6-6 6 6"/></svg>
      </button>
      <button class="kbtn" type="button" data-rkey="ArrowDown" aria-label="Down">
        <svg viewBox="0 0 24 24"><path d="M12 5v14"/><path d="m18 13-6 6-6-6"/></svg>
      </button>
      <button class="kbtn" type="button" data-rkey="ArrowRight" aria-label="Right">
        <svg viewBox="0 0 24 24"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>
      </button>
      <button class="kbtn del" type="button" data-rkey="Backspace" aria-label="Backspace">
        <svg viewBox="0 0 24 24"><path d="M21 5H9l-7 7 7 7h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z"/><path d="m17 9-6 6"/><path d="m11 9 6 6"/></svg>
      </button>
      <button class="kbtn del" type="button" data-rkey="Delete" aria-label="Forward Delete">
        <svg viewBox="0 0 24 24"><path d="M3 5h12l7 7-7 7H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/><path d="m13 9-6 6"/><path d="m7 9 6 6"/></svg>
      </button>
    </div>
    <div class="row2">
      <button class="kbtn" type="button" data-rkey="Tab" aria-label="Tab">
        <svg viewBox="0 0 24 24"><path d="M4 12h12"/><path d="m11 7 5 5-5 5"/><path d="M20 6v12"/></svg>
      </button>
      <button class="kbtn submit" id="btnSubmit" type="button" data-rkey="Enter" aria-label="Submit">
        <svg viewBox="0 0 24 24"><path d="M19 7v5a3 3 0 0 1-3 3H5"/><path d="m9 11-4 4 4 4"/></svg>
      </button>
    </div>
  </div>
</div>
<script>
(() => {{
  const ACT = {act_json};
  const PH_NORMAL = {ph_normal};
  const PH_SECRET = {ph_secret};
  const SENTINEL = "\u200B";

  const pad = document.getElementById("pad");
  const hint = document.getElementById("hint");
  const stage = document.getElementById("stage");
  const brand = document.getElementById("brand");
  const echo = document.getElementById("echo");
  const btnLock = document.getElementById("btnLock");
  const icoUnlock = document.getElementById("icoUnlock");
  const icoLock = document.getElementById("icoLock");
  const btnPaste = document.getElementById("btnPaste");
  const btnClear = document.getElementById("btnClear");
  const scrub = document.getElementById("scrub");
  const puck = document.getElementById("puck");

  let isSecret = false;
  let composing = false;
  let prevMirror = "";
  let rippleTimer = 0;
  let echoTimer = 0;

  // Viewport tracking so mobile keyboard never hides cursor scrub bar or action dock
  const syncViewport = () => {{
    const vv = window.visualViewport;
    if (vv) {{
      document.documentElement.style.setProperty("--vvh", vv.height + "px");
      window.scrollTo(0, 0);
    }}
  }};
  if (window.visualViewport) {{
    window.visualViewport.addEventListener("resize", syncViewport);
    window.visualViewport.addEventListener("scroll", syncViewport);
    syncViewport();
  }}

  // Serialized persistent HTTP/1.1 Keep-Alive action queue
  const queue = [];
  let pumping = false;

  const flashEcho = (label) => {{
    clearTimeout(rippleTimer);
    stage.setAttribute("data-ripple", "1");
    rippleTimer = setTimeout(() => stage.setAttribute("data-ripple", "0"), 190);
    if (!label) return;
    echo.textContent = isSecret ? "••••" : label;
    echo.setAttribute("data-show", "1");
    clearTimeout(echoTimer);
    echoTimer = setTimeout(() => echo.setAttribute("data-show", "0"), 680);
  }};

  const pump = async () => {{
    if (pumping) return;
    pumping = true;
    while (queue.length > 0) {{
      // Coalesce adjacent pure-append delta packets while in flight for ultra-fast burst typing
      let pkt = queue.shift();
      while (
        queue.length > 0 &&
        pkt.op === "delta" &&
        queue[0].op === "delta" &&
        queue[0].bs === 0 &&
        pkt.sensitive === queue[0].sensitive
      ) {{
        pkt = {{ op: "delta", bs: pkt.bs, text: pkt.text + queue.shift().text, sensitive: pkt.sensitive }};
      }}
      try {{
        const res = await fetch(ACT, {{
          method: "POST",
          headers: {{ "Content-Type": "application/json" }},
          body: JSON.stringify(pkt),
          keepalive: true,
        }});
        if (res.ok) {{
          brand.setAttribute("data-state", isSecret ? "secret" : "ok");
        }} else {{
          brand.setAttribute("data-state", "err");
        }}
      }} catch (_) {{
        brand.setAttribute("data-state", "err");
      }}
    }}
    pumping = false;
  }};

  const enqueue = (pkt, echoText) => {{
    queue.push(pkt);
    if (echoText !== undefined) flashEcho(echoText);
    void pump();
  }};

  const resetMirror = () => {{
    prevMirror = "";
    pad.value = SENTINEL;
    hint.setAttribute("data-hide", "0");
    try {{ pad.setSelectionRange(1, 1); }} catch (_) {{}}
  }};

  resetMirror();
  enqueue({{ op: "hello" }});

  const syncCommittedPad = () => {{
    if (composing) return;
    const raw = pad.value;
    const hasSentinel = raw.startsWith(SENTINEL);
    let body = hasSentinel ? raw.slice(SENTINEL.length) : raw.replace(/\u200B/g, "");

    // Empty-buffer phone Backspace destroyed the sentinel!
    if (!hasSentinel && prevMirror.length === 0 && body.length === 0) {{
      resetMirror();
      enqueue({{ op: "key", key: "Backspace", count: 1 }}, "⌫");
      return;
    }}

    // Phone keyboard Return / Enter pressed -> stream any prefix characters + trigger remote Enter!
    if (body.includes("\n") || body.includes("\r")) {{
      const clean = body.replace(/[\r\n]+/g, "");
      const prevCps = Array.from(prevMirror);
      const curCps = Array.from(clean);
      let lcp = 0;
      const lim = Math.min(prevCps.length, curCps.length);
      while (lcp < lim && prevCps[lcp] === curCps[lcp]) lcp++;
      const bs = prevCps.length - lcp;
      const ins = curCps.slice(lcp).join("");
      if (bs > 0 || ins.length > 0) {{
        enqueue({{ op: "delta", bs, text: ins, sensitive: isSecret }}, ins || "⌫");
      }}
      resetMirror();
      enqueue({{ op: "key", key: "Enter", count: 1 }}, "↵");
      return;
    }}

    const prevCps = Array.from(prevMirror);
    const curCps = Array.from(body);
    let lcp = 0;
    const lim = Math.min(prevCps.length, curCps.length);
    while (lcp < lim && prevCps[lcp] === curCps[lcp]) lcp++;
    const bs = prevCps.length - lcp;
    const ins = curCps.slice(lcp).join("");

    if (bs > 0 || ins.length > 0) {{
      enqueue({{ op: "delta", bs, text: ins, sensitive: isSecret }}, ins ? ins.slice(-6) : "⌫");
    }}

    // Bound local mirror length gracefully
    if (curCps.length > 240) {{
      const trimmed = curCps.slice(curCps.length - 120).join("");
      prevMirror = trimmed;
      pad.value = SENTINEL + trimmed;
    }} else {{
      prevMirror = body;
      if (!hasSentinel) {{
        pad.value = SENTINEL + body;
      }}
    }}
    hint.setAttribute("data-hide", prevMirror.length > 0 ? "1" : "0");
  }};

  pad.addEventListener("compositionstart", () => {{
    composing = true;
    stage.setAttribute("data-composing", "1");
    hint.setAttribute("data-hide", "1");
  }});
  pad.addEventListener("compositionend", () => {{
    composing = false;
    stage.setAttribute("data-composing", "0");
    queueMicrotask(syncCommittedPad);
  }});
  pad.addEventListener("input", () => {{
    if (!composing) syncCommittedPad();
  }});
  pad.addEventListener("keydown", (ev) => {{
    if (composing) return;
    if (ev.key === "Backspace" && prevMirror.length === 0) {{
      ev.preventDefault();
      resetMirror();
      enqueue({{ op: "key", key: "Backspace", count: 1 }}, "⌫");
    }} else if (ev.key === "Enter" && !ev.shiftKey) {{
      ev.preventDefault();
      resetMirror();
      enqueue({{ op: "key", key: "Enter", count: 1 }}, "↵");
    }}
  }});

  // Dual-state Secret Lock toggle
  btnLock.addEventListener("click", () => {{
    isSecret = !isSecret;
    btnLock.setAttribute("data-on", isSecret ? "1" : "0");
    stage.setAttribute("data-secret", isSecret ? "1" : "0");
    brand.setAttribute("data-state", isSecret ? "secret" : "ok");
    icoUnlock.style.display = isSecret ? "none" : "";
    icoLock.style.display = isSecret ? "" : "none";
    hint.textContent = isSecret ? PH_SECRET : PH_NORMAL;
    resetMirror();
    pad.focus();
  }});

  // 1-tap Phone Clipboard direct stream
  btnPaste.addEventListener("click", async () => {{
    try {{
      const txt = await navigator.clipboard.readText();
      if (txt) {{
        resetMirror();
        enqueue({{ op: "delta", bs: 0, text: txt, sensitive: isSecret }}, "📋");
        btnPaste.classList.add("ok-flash");
        setTimeout(() => btnPaste.classList.remove("ok-flash"), 360);
      }}
    }} catch (_) {{
      pad.focus();
    }}
  }});

  btnClear.addEventListener("click", () => {{
    resetMirror();
    pad.focus();
  }});

  // Tactile Cursor Scrubbing Trackpad Strip
  let scrubId = null;
  let lastX = 0;
  let lastAt = 0;
  let accum = 0;
  scrub.addEventListener("pointerdown", (ev) => {{
    ev.preventDefault();
    scrubId = ev.pointerId;
    scrub.setPointerCapture?.(ev.pointerId);
    lastX = ev.clientX;
    lastAt = performance.now();
    accum = 0;
    scrub.setAttribute("data-active", "1");
    resetMirror();
  }});
  scrub.addEventListener("pointermove", (ev) => {{
    if (ev.pointerId !== scrubId) return;
    const now = performance.now();
    const dx = ev.clientX - lastX;
    const dt = Math.max(1, now - lastAt);
    lastX = ev.clientX;
    lastAt = now;
    puck.style.transform = `translateX(${{Math.max(-52, Math.min(52, accum * 2.2 + dx * 1.8))}}px)`;
    const speed = (Math.abs(dx) / dt) * 1000;
    const stepPx = speed >= 460 ? 6.5 : speed <= 120 ? 13.0 : 13.0 - ((speed - 120) / 340) * 6.5;
    accum += dx;
    const steps = Math.trunc(accum / stepPx);
    if (steps !== 0) {{
      accum -= steps * stepPx;
      navigator.vibrate?.(5);
      enqueue({{
        op: "key",
        key: steps > 0 ? "ArrowRight" : "ArrowLeft",
        count: Math.min(16, Math.abs(steps)),
      }});
    }}
  }});
  const endScrub = (ev) => {{
    if (ev.pointerId !== scrubId) return;
    scrubId = null;
    accum = 0;
    puck.style.transform = "translateX(0px)";
    scrub.setAttribute("data-active", "0");
  }};
  scrub.addEventListener("pointerup", endScrub);
  scrub.addEventListener("pointercancel", endScrub);

  // Remote Action Buttons (tap + hold-to-repeat without stealing mobile keyboard focus)
  for (const btn of document.querySelectorAll("[data-rkey]")) {{
    const rkey = btn.getAttribute("data-rkey");
    let delayT = 0;
    let repT = 0;
    const stopRep = () => {{
      clearTimeout(delayT);
      clearInterval(repT);
      btn.removeAttribute("data-held");
    }};
    const fire = () => {{
      navigator.vibrate?.(6);
      resetMirror();
      enqueue({{ op: "key", key: rkey, count: 1 }}, rkey === "Enter" ? "↵" : undefined);
    }};
    btn.addEventListener("pointerdown", (ev) => {{
      ev.preventDefault();
      stopRep();
      btn.setAttribute("data-held", "1");
      fire();
      if (rkey !== "Enter" && rkey !== "Tab") {{
        delayT = setTimeout(() => {{
          repT = setInterval(fire, 58);
        }}, 260);
      }}
    }});
    btn.addEventListener("pointerup", stopRep);
    btn.addEventListener("pointercancel", stopRep);
    btn.addEventListener("pointerleave", stopRep);
  }}

  window.addEventListener("pagehide", () => {{
    try {{
      navigator.sendBeacon?.(ACT, JSON.stringify({{ op: "bye" }}));
    }} catch (_) {{}}
  }});
}})();
</script>
</body>
</html>
"##,
        lang = if is_en { "en" } else { "zh-CN" },
        title = title,
        placeholder = placeholder,
        act_json = serde_json::to_string(&act_url).unwrap_or_else(|_| "\"\"".into()),
        ph_normal = serde_json::to_string(placeholder).unwrap_or_else(|_| "\"\"".into()),
        ph_secret = serde_json::to_string(secret_placeholder).unwrap_or_else(|_| "\"\"".into()),
    )
}
