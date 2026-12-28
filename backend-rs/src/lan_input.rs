use crate::lan_input_page::{render_companion_html, render_pin_gate_html};
use crate::paths::{KBPaths, atomic_write_bytes, load_state};
use serde_json::{Map, Value, json};
use std::fs::File;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::os::fd::RawFd;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const DEFAULT_LAN_INPUT_PORT: u16 = 39871;
const DEFAULT_TTL_SECS: u64 = 600;
const MIN_TTL_SECS: u64 = 15;
const MAX_TTL_SECS: u64 = 3600;
const MAX_CONCURRENT_CONNS: usize = 6;
const MAX_PIN_ATTEMPTS: usize = 5;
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

const VALID_THEMES: &[&str] = &["native-compat", "kb-slate-glass", "custom"];
const VALID_PRESETS: &[&str] = &["native-docked", "phone-compact", "balanced-float", "custom"];
const VALID_ANCHORS: &[&str] = &[
    "center-bottom",
    "center-top",
    "lower-left",
    "lower-right",
    "upper-left",
    "upper-right",
    "custom",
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
    ConfigUpdated {
        session_id: u64,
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

fn random_pin_4() -> String {
    let mut bytes = [0u8; 4];
    if let Ok(mut f) = File::open("/dev/urandom")
        && f.read_exact(&mut bytes).is_ok()
    {
        let v = 1000 + (u32::from_le_bytes(bytes) % 9000);
        return format!("{v:04}");
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_nanos();
    format!("{:04}", 1000 + (nanos % 9000))
}

fn rank_ipv4(ip: Ipv4Addr) -> u8 {
    let oct = ip.octets();
    if ip.is_loopback() || ip.is_unspecified() || ip.is_link_local() || ip.is_multicast() {
        return 0;
    }
    if oct[0] == 192 && oct[1] == 168 {
        return 5;
    }
    if oct[0] == 10 {
        return 4;
    }
    if oct[0] == 172 && (16..=31).contains(&oct[1]) {
        return 4;
    }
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

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn round4(v: f64) -> f64 {
    (v * 10000.0).round() / 10000.0
}

/// Strictly non-secret remote tuner snapshot. Never reads `voice-secret.json` or exposes endpoints/keys.
pub fn read_safe_remote_config(paths: &KBPaths) -> Value {
    let st = load_state(paths);
    let app = st.get("appearance").and_then(Value::as_object);
    let floating = app.and_then(|a| a.get("floating")).and_then(Value::as_bool).unwrap_or(false);
    let compact = app.and_then(|a| a.get("compactLayout")).and_then(Value::as_bool).unwrap_or(false);
    let raw_preset = app
        .and_then(|a| a.get("layoutPreset"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let preset = if VALID_PRESETS.contains(&raw_preset) {
        raw_preset
    } else if floating && compact {
        "phone-compact"
    } else if floating {
        "balanced-float"
    } else {
        "native-docked"
    };
    let width_pct = app
        .and_then(|a| a.get("widthPct"))
        .and_then(Value::as_i64)
        .unwrap_or(100)
        .clamp(44, 100);
    let key_height_px = app
        .and_then(|a| a.get("keyHeightPx"))
        .and_then(Value::as_i64)
        .unwrap_or(44)
        .clamp(30, 54);
    let bg_opacity = round2(
        app.and_then(|a| a.get("bgOpacity"))
            .and_then(Value::as_f64)
            .unwrap_or(1.0)
            .clamp(0.05, 1.0),
    );
    let key_opacity = round2(
        app.and_then(|a| a.get("keyOpacity"))
            .and_then(Value::as_f64)
            .unwrap_or(1.0)
            .clamp(0.15, 1.0),
    );
    let raw_theme = app
        .and_then(|a| a.get("themeId"))
        .and_then(Value::as_str)
        .unwrap_or("native-compat");
    let theme_id = if VALID_THEMES.contains(&raw_theme) {
        raw_theme
    } else {
        "native-compat"
    };
    let raw_anchor = app
        .and_then(|a| a.get("anchor"))
        .and_then(Value::as_str)
        .unwrap_or("center-bottom");
    let anchor = if VALID_ANCHORS.contains(&raw_anchor) {
        raw_anchor
    } else {
        "center-bottom"
    };
    let custom_x = round4(
        app.and_then(|a| a.get("customX"))
            .and_then(Value::as_f64)
            .unwrap_or(0.50)
            .clamp(0.0, 1.0),
    );
    let custom_y = round4(
        app.and_then(|a| a.get("customY"))
            .and_then(Value::as_f64)
            .unwrap_or(0.96)
            .clamp(0.0, 1.0),
    );

    let swipe_enabled = st.get("swipeEnabled").and_then(Value::as_bool).unwrap_or(false);
    let rime_active = st.get("enabled").and_then(Value::as_bool).unwrap_or(false)
        && paths.librime_so().is_file()
        && paths.rime_user_dir().join("build/default.yaml").is_file();
    let en_active = st
        .get("enabledBundles")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().any(|v| v.as_str() == Some("swipe-en-lexicon")))
        .unwrap_or(false)
        && paths.bundles_dir().join("swipe-en-lexicon/en.json").is_file();
    let swipe_can_enable = rime_active || en_active;
    let space_cursor_enabled = st
        .get("cursor")
        .and_then(Value::as_object)
        .and_then(|c| c.get("spaceCursorEnabled"))
        .and_then(Value::as_bool)
        .or_else(|| {
            st.get("voice")
                .and_then(Value::as_object)
                .and_then(|v| v.get("spaceCursorEnabled"))
                .and_then(Value::as_bool)
        })
        .unwrap_or(true);
    let voice_cfg = crate::voice::ResolvedVoiceConfig::load(paths, None);
    let voice_can_enable = voice_cfg.is_engine_ready(paths);
    let voice_enabled = voice_can_enable && voice_cfg.enabled;
    let swipe_effective = swipe_can_enable && swipe_enabled;

    json!({
        "appearance": {
            "floating": floating,
            "layoutPreset": preset,
            "compactLayout": compact,
            "widthPct": width_pct,
            "keyHeightPx": key_height_px,
            "bgOpacity": bg_opacity,
            "keyOpacity": key_opacity,
            "themeId": theme_id,
            "anchor": anchor,
            "customX": custom_x,
            "customY": custom_y,
        },
        "pillars": {
            "swipeEnabled": swipe_effective,
            "swipeCanEnable": swipe_can_enable,
            "spaceCursorEnabled": space_cursor_enabled,
            "voiceEnabled": voice_enabled,
            "voiceCanEnable": voice_can_enable,
        }
    })
}

fn apply_preset_to_appearance(app: &mut Map<String, Value>, preset: &str) {
    match preset {
        "phone-compact" => {
            app.insert("enabled".into(), json!(true));
            app.insert("floating".into(), json!(true));
            app.insert("layoutPreset".into(), json!("phone-compact"));
            app.insert("compactLayout".into(), json!(true));
            app.insert("passiveTouchFocus".into(), json!(true));
            app.insert("widthPct".into(), json!(54));
            app.insert("scale".into(), json!(0.54));
            app.insert("keyHeightPx".into(), json!(42));
            app.insert("keyRadiusPx".into(), json!(9));
            app.insert("keyGapPx".into(), json!(4));
            app.insert("backdropBlurPx".into(), json!(12));
            app.insert("bgOpacity".into(), json!(0.92));
            app.insert("keyOpacity".into(), json!(0.94));
        }
        "balanced-float" => {
            app.insert("enabled".into(), json!(true));
            app.insert("floating".into(), json!(true));
            app.insert("layoutPreset".into(), json!("balanced-float"));
            app.insert("compactLayout".into(), json!(false));
            app.insert("passiveTouchFocus".into(), json!(true));
            app.insert("widthPct".into(), json!(76));
            app.insert("scale".into(), json!(0.76));
            app.insert("keyHeightPx".into(), json!(40));
            app.insert("keyRadiusPx".into(), json!(8));
            app.insert("keyGapPx".into(), json!(3));
            app.insert("backdropBlurPx".into(), json!(12));
            app.insert("bgOpacity".into(), json!(0.92));
            app.insert("keyOpacity".into(), json!(0.94));
        }
        "native-docked" => {
            app.insert("enabled".into(), json!(true));
            app.insert("floating".into(), json!(false));
            app.insert("layoutPreset".into(), json!("native-docked"));
            app.insert("compactLayout".into(), json!(false));
            app.insert("widthPct".into(), json!(100));
            app.insert("scale".into(), json!(1.0));
            app.insert("keyHeightPx".into(), json!(44));
            app.insert("themeId".into(), json!("native-compat"));
            app.insert("keyRadiusPx".into(), json!(0));
            app.insert("keyGapPx".into(), json!(3));
            app.insert("backdropBlurPx".into(), json!(0));
            app.insert("bgOpacity".into(), json!(1.0));
            app.insert("keyOpacity".into(), json!(1.0));
        }
        _ => {}
    }
}

/// Applies strictly whitelisted non-sensitive tuner fields to `state.json`.
/// Rejects or ignores any secret/network fields (`apiKey`, `baseUrl`, `cdnBaseUrl`, etc.).
pub fn apply_safe_remote_config_patch(paths: &KBPaths, body: &Value) -> Result<Value, String> {
    let obj = body.as_object().ok_or_else(|| "Patch must be a JSON object".to_string())?;
    crate::paths::with_state_flock(paths, || {
    let mut st = load_state(paths);
    let mut changed = false;

    let mut app_map = st
        .get("appearance")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    app_map.entry("enabled".to_string()).or_insert_with(|| json!(true));

    if let Some(preset) = obj.get("preset").and_then(Value::as_str)
        && matches!(preset, "phone-compact" | "balanced-float" | "native-docked")
    {
        apply_preset_to_appearance(&mut app_map, preset);
        changed = true;
    }

    if let Some(ap) = obj.get("appearance").and_then(Value::as_object) {
        if let Some(preset) = ap.get("layoutPreset").and_then(Value::as_str)
            && matches!(preset, "phone-compact" | "balanced-float" | "native-docked")
        {
            apply_preset_to_appearance(&mut app_map, preset);
            changed = true;
        }
        if let Some(fl) = ap.get("floating").and_then(Value::as_bool) {
            app_map.insert("floating".into(), json!(fl));
            if fl {
                app_map.insert("enabled".into(), json!(true));
                app_map.insert("passiveTouchFocus".into(), json!(true));
            } else {
                app_map.insert("layoutPreset".into(), json!("native-docked"));
            }
            changed = true;
        }
        if let Some(cl) = ap.get("compactLayout").and_then(Value::as_bool) {
            app_map.insert("compactLayout".into(), json!(cl));
            changed = true;
        }
        if let Some(w) = ap.get("widthPct").and_then(Value::as_f64)
            && w.is_finite()
        {
            let wc = (w.round() as i64).clamp(44, 100);
            app_map.insert("floating".into(), json!(true));
            app_map.insert("enabled".into(), json!(true));
            app_map.insert("widthPct".into(), json!(wc));
            app_map.insert("scale".into(), json!(round2(wc as f64 / 100.0)));
            app_map.insert("layoutPreset".into(), json!("custom"));
            changed = true;
        }
        if let Some(kh) = ap.get("keyHeightPx").and_then(Value::as_f64)
            && kh.is_finite()
        {
            let khc = (kh.round() as i64).clamp(30, 54);
            app_map.insert("keyHeightPx".into(), json!(khc));
            if app_map.get("floating").and_then(Value::as_bool).unwrap_or(false) {
                app_map.insert("layoutPreset".into(), json!("custom"));
            }
            changed = true;
        }
        if let Some(bg) = ap.get("bgOpacity").and_then(Value::as_f64)
            && bg.is_finite()
        {
            app_map.insert("bgOpacity".into(), json!(round2(bg.clamp(0.05, 1.0))));
            changed = true;
        }
        if let Some(ko) = ap.get("keyOpacity").and_then(Value::as_f64)
            && ko.is_finite()
        {
            app_map.insert("keyOpacity".into(), json!(round2(ko.clamp(0.15, 1.0))));
            changed = true;
        }
        if let Some(th) = ap.get("themeId").and_then(Value::as_str)
            && VALID_THEMES.contains(&th)
        {
            app_map.insert("themeId".into(), json!(th));
            changed = true;
        }
        if let Some(anc) = ap.get("anchor").and_then(Value::as_str)
            && VALID_ANCHORS.contains(&anc)
        {
            app_map.insert("anchor".into(), json!(anc));
            changed = true;
        }
        if let Some(cx) = ap.get("customX").and_then(Value::as_f64)
            && cx.is_finite()
        {
            app_map.insert("customX".into(), json!(round4(cx.clamp(0.0, 1.0))));
            changed = true;
        }
        if let Some(cy) = ap.get("customY").and_then(Value::as_f64)
            && cy.is_finite()
        {
            app_map.insert("customY".into(), json!(round4(cy.clamp(0.0, 1.0))));
            changed = true;
        }
    }

    if changed {
        st.insert("appearance".into(), Value::Object(app_map));
    }

    if let Some(pil) = obj.get("pillars").and_then(Value::as_object) {
        if let Some(sw) = pil.get("swipeEnabled").and_then(Value::as_bool) {
            let rime_active = st.get("enabled").and_then(Value::as_bool).unwrap_or(false)
                && paths.librime_so().is_file()
                && paths.rime_user_dir().join("build/default.yaml").is_file();
            let en_active = st
                .get("enabledBundles")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().any(|v| v.as_str() == Some("swipe-en-lexicon")))
                .unwrap_or(false)
                && paths.bundles_dir().join("swipe-en-lexicon/en.json").is_file();
            if !sw || rime_active || en_active {
                st.insert("swipeEnabled".into(), json!(sw));
                changed = true;
            }
        }
        if let Some(sc) = pil.get("spaceCursorEnabled").and_then(Value::as_bool) {
            let mut cur_map = st
                .get("cursor")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            cur_map.insert("spaceCursorEnabled".into(), json!(sc));
            st.insert("cursor".into(), Value::Object(cur_map));
            if let Some(Value::Object(vm)) = st.get_mut("voice") {
                vm.remove("spaceCursorEnabled");
            }
            changed = true;
        }
        if let Some(ve) = pil.get("voiceEnabled").and_then(Value::as_bool) {
            let voice_ready = crate::voice::ResolvedVoiceConfig::load(paths, None).is_engine_ready(paths);
            if !ve || voice_ready {
                let mut v_map = st
                    .get("voice")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                v_map.insert("enabled".into(), json!(ve));
                st.insert("voice".into(), Value::Object(v_map));
                changed = true;
            }
        }
    }

    if changed {
        let epoch = st.get("reloadEpoch").and_then(Value::as_i64).unwrap_or(0) + 1;
        st.insert("reloadEpoch".into(), json!(epoch));
        let bytes = serde_json::to_vec_pretty(&Value::Object(st))
            .map_err(|e| format!("Failed to encode state: {e}"))?;
        atomic_write_bytes(&paths.state_file(), &bytes, 0o600)
            .map_err(|e| format!("Failed to write state: {e}"))?;
    }

    Ok(read_safe_remote_config(paths))
    })
}

struct ActiveLanSession {
    session_id: u64,
    url: String,
    pin: String,
    pin_url: String,
    lan_ip: String,
    port: u16,
    locale: String,
    ttl_secs: u64,
    started_at: Instant,
    deadline_offset_ms: Arc<AtomicU64>,
    peer_connected: Arc<AtomicBool>,
    pin_locked: Arc<AtomicBool>,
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
            "pin": self.pin,
            "pinUrl": self.pin_url,
            "pinLocked": self.pin_locked.load(Ordering::Acquire),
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

    pub fn drain_events(&self) -> Vec<LanInputWorkerEvent> {
        if let Some(w) = self.wake.as_ref() {
            w.drain();
        }
        let mut out = Vec::new();
        if let Ok(rx) = self.rx.lock() {
            while let Ok(ev) = rx.try_recv() {
                out.push(ev);
            }
        }
        out
    }

    pub fn inactive_json() -> Value {
        json!({
            "ok": true,
            "active": false,
            "sessionId": 0,
            "url": "",
            "pin": "",
            "pinUrl": "",
            "pinLocked": false,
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

    pub fn start(
        &mut self,
        paths: &KBPaths,
        bind_local_only: bool,
        ttl_seconds: u64,
        locale: &str,
    ) -> Value {
        self.start_with_options(paths, bind_local_only, ttl_seconds, locale, !bind_local_only, None, false)
    }

    pub fn start_with_options(
        &mut self,
        paths: &KBPaths,
        bind_local_only: bool,
        ttl_seconds: u64,
        locale: &str,
        persist_bookmark: bool,
        preferred_port: Option<u16>,
        rotate_token: bool,
    ) -> Value {
        self.stop();
        let bind_host = if bind_local_only { "127.0.0.1" } else { "0.0.0.0" };
        let bm_path = paths.lan_bookmark_file();
        let bm_map: Map<String, Value> = if persist_bookmark {
            std::fs::read(&bm_path)
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .and_then(|v| v.as_object().cloned())
                .unwrap_or_default()
        } else {
            Map::new()
        };
        let saved_port = bm_map
            .get("port")
            .and_then(Value::as_u64)
            .filter(|&p| (1024..=65535).contains(&p))
            .map(|p| p as u16);
        let desired_port = preferred_port
            .filter(|&p| p >= 1024)
            .or(if persist_bookmark {
                Some(saved_port.unwrap_or(DEFAULT_LAN_INPUT_PORT))
            } else {
                None
            })
            .unwrap_or(0);

        let listener = match TcpListener::bind((bind_host, desired_port)).or_else(|e| {
            if desired_port != 0 {
                TcpListener::bind((bind_host, 0))
            } else {
                Err(e)
            }
        }) {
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

        let token = if persist_bookmark {
            let existing = if rotate_token {
                None
            } else {
                bm_map
                    .get("token")
                    .and_then(Value::as_str)
                    .filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                    .map(ToOwned::to_owned)
            };
            let chosen = existing.unwrap_or_else(random_token_128);
            let port_changed = saved_port != Some(port);
            let tok_changed = bm_map.get("token").and_then(Value::as_str) != Some(chosen.as_str());
            if port_changed || tok_changed {
                let payload = json!({
                    "port": port,
                    "token": chosen,
                });
                if let Ok(bytes) = serde_json::to_vec_pretty(&payload) {
                    let _ = atomic_write_bytes(&bm_path, &bytes, 0o600);
                }
            }
            chosen
        } else {
            random_token_128()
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
        let pin = random_pin_4();
        let url = format!("http://{lan_ip}:{port}/i/{token}");
        let pin_url = format!("http://{lan_ip}:{port}/");

        let session_id = self.next_session_id;
        self.next_session_id += 1;

        let started_at = Instant::now();
        let deadline_offset_ms = Arc::new(AtomicU64::new(ttl_ms));
        let peer_connected = Arc::new(AtomicBool::new(false));
        let pin_locked = Arc::new(AtomicBool::new(false));
        let pin_fails = Arc::new(AtomicUsize::new(0));
        let ops_count = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let active_conns = Arc::new(AtomicUsize::new(0));
        let cfg_lock = Arc::new(Mutex::new(()));

        let html_bytes = Arc::new(render_companion_html(&token, &norm_locale).into_bytes());
        let pin_html_bytes = Arc::new(render_pin_gate_html(&norm_locale).into_bytes());
        let token_arc = Arc::new(token);
        let pin_arc = Arc::new(pin.clone());
        let paths_arc = Arc::new(paths.clone());

        let th_stop = stop.clone();
        let th_dl = deadline_offset_ms.clone();
        let th_peer = peer_connected.clone();
        let th_pin_locked = pin_locked.clone();
        let th_pin_fails = pin_fails.clone();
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
                        let ctx = ClientCtx {
                            session_id,
                            started_at,
                            ttl_ms,
                            token: token_arc.clone(),
                            pin: pin_arc.clone(),
                            paths: paths_arc.clone(),
                            cfg_lock: cfg_lock.clone(),
                            html: html_bytes.clone(),
                            pin_html: pin_html_bytes.clone(),
                            stop: th_stop.clone(),
                            deadline_offset_ms: th_dl.clone(),
                            peer_connected: th_peer.clone(),
                            pin_locked: th_pin_locked.clone(),
                            pin_fails: th_pin_fails.clone(),
                            ops_count: th_ops.clone(),
                            tx: th_tx.clone(),
                            wake: th_wake.clone(),
                        };
                        let c_conns = active_conns.clone();
                        workers.push(thread::spawn(move || {
                            handle_lan_client(stream, &ctx);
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
            pin,
            pin_url,
            lan_ip: lan_ip.to_string(),
            port,
            locale: norm_locale,
            ttl_secs: ttl,
            started_at,
            deadline_offset_ms,
            peer_connected,
            pin_locked,
            ops_count,
            stop,
            handle: Some(handle),
        };
        let status = sess.status_json();
        self.active = Some(sess);
        status
    }
}

struct ClientCtx {
    session_id: u64,
    started_at: Instant,
    ttl_ms: u64,
    token: Arc<String>,
    pin: Arc<String>,
    paths: Arc<KBPaths>,
    cfg_lock: Arc<Mutex<()>>,
    html: Arc<Vec<u8>>,
    pin_html: Arc<Vec<u8>>,
    stop: Arc<AtomicBool>,
    deadline_offset_ms: Arc<AtomicU64>,
    peer_connected: Arc<AtomicBool>,
    pin_locked: Arc<AtomicBool>,
    pin_fails: Arc<AtomicUsize>,
    ops_count: Arc<AtomicU64>,
    tx: mpsc::Sender<LanInputWorkerEvent>,
    wake: Option<Arc<WakePipe>>,
}

fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    keep_alive: bool,
    body: &[u8],
) -> std::io::Result<()> {
    let conn_hdr = if keep_alive { "keep-alive" } else { "close" };
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: {conn_hdr}\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes())?;
    if !body.is_empty() {
        stream.write_all(body)?;
    }
    stream.flush()
}

struct ParsedHttpReq {
    method: String,
    path: String,
    keep_alive: bool,
    body: Vec<u8>,
}

fn read_next_http_request(
    stream: &mut TcpStream,
    carry: &mut Vec<u8>,
    stop: &AtomicBool,
) -> Option<ParsedHttpReq> {
    let idle_deadline = Instant::now() + Duration::from_secs(45);
    let hdr_end = loop {
        if let Some(pos) = carry.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
        if carry.len() > MAX_HTTP_HEADER_BYTES || stop.load(Ordering::Acquire) {
            return None;
        }
        if Instant::now() >= idle_deadline {
            return None;
        }
        let mut tmp = [0u8; 2048];
        match stream.read(&mut tmp) {
            Ok(0) => return None,
            Ok(n) => carry.extend_from_slice(&tmp[..n]),
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                if stop.load(Ordering::Acquire) {
                    return None;
                }
                continue;
            }
            Err(_) => return None,
        }
    };

    let hdr_str = std::str::from_utf8(&carry[..hdr_end]).ok()?.to_string();
    let mut lines = hdr_str.split("\r\n");
    let req_line = lines.next()?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next()?.to_string();
    let raw_target = parts.next()?;
    let version = parts.next().unwrap_or("HTTP/1.1");
    let path = raw_target.split('?').next().unwrap_or(raw_target).to_string();

    let mut content_len = 0usize;
    let mut keep_alive = version.eq_ignore_ascii_case("HTTP/1.1");
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            let kt = k.trim();
            let vt = v.trim();
            if kt.eq_ignore_ascii_case("content-length") {
                content_len = vt.parse::<usize>().ok()?;
                if content_len > MAX_HTTP_BODY_BYTES {
                    return None;
                }
            } else if kt.eq_ignore_ascii_case("connection") {
                if vt.to_ascii_lowercase().contains("close") {
                    keep_alive = false;
                } else if vt.to_ascii_lowercase().contains("keep-alive") {
                    keep_alive = true;
                }
            }
        }
    }

    let total_needed = hdr_end + content_len;
    let body_deadline = Instant::now() + Duration::from_secs(10);
    while carry.len() < total_needed {
        if stop.load(Ordering::Acquire) || Instant::now() >= body_deadline {
            return None;
        }
        let mut tmp = [0u8; 2048];
        match stream.read(&mut tmp) {
            Ok(0) => return None,
            Ok(n) => carry.extend_from_slice(&tmp[..n]),
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => return None,
        }
    }

    let body = carry[hdr_end..total_needed].to_vec();
    carry.drain(..total_needed);
    Some(ParsedHttpReq {
        method,
        path,
        keep_alive,
        body,
    })
}

fn mark_peer_alive(ctx: &ClientCtx) {
    let now_off = ctx.started_at.elapsed().as_millis() as u64;
    ctx.deadline_offset_ms
        .store(now_off.saturating_add(ctx.ttl_ms), Ordering::Release);
    if !ctx.peer_connected.swap(true, Ordering::AcqRel) {
        let _ = ctx.tx.send(LanInputWorkerEvent::PeerState {
            session_id: ctx.session_id,
            peer_connected: true,
        });
        if let Some(w) = ctx.wake.as_ref() {
            w.notify();
        }
    }
}

fn handle_lan_client(mut stream: TcpStream, ctx: &ClientCtx) {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(4)));
    let mut carry = Vec::with_capacity(2048);

    while !ctx.stop.load(Ordering::Acquire) {
        let elapsed_ms = ctx.started_at.elapsed().as_millis() as u64;
        if elapsed_ms >= ctx.deadline_offset_ms.load(Ordering::Acquire) {
            break;
        }
        let Some(req) = read_next_http_request(&mut stream, &mut carry, &ctx.stop) else {
            break;
        };

        if req.path == "/favicon.ico" {
            let _ = write_http_response(&mut stream, "204 No Content", "text/plain", req.keep_alive, b"");
            if !req.keep_alive {
                break;
            }
            continue;
        }

        if req.method == "GET" && (req.path == "/" || req.path == "/pair") {
            if ctx.pin_locked.load(Ordering::Acquire) {
                let _ = write_http_response(
                    &mut stream,
                    "423 Locked",
                    "text/plain; charset=utf-8",
                    false,
                    b"PIN locked after too many failed attempts.",
                );
                break;
            }
            let _ = write_http_response(
                &mut stream,
                "200 OK",
                "text/html; charset=utf-8",
                req.keep_alive,
                &ctx.pin_html,
            );
            if !req.keep_alive {
                break;
            }
            continue;
        }

        if req.method == "POST" && req.path == "/pair" {
            if ctx.pin_locked.load(Ordering::Acquire) {
                let b = serde_json::to_vec(&json!({
                    "ok": false,
                    "locked": true,
                    "remainingAttempts": 0,
                }))
                .unwrap_or_default();
                let _ = write_http_response(&mut stream, "423 Locked", "application/json", false, &b);
                break;
            }
            let parsed: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let candidate = parsed
                .get("pin")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if ct_eq(candidate.as_bytes(), ctx.pin.as_bytes()) {
                ctx.pin_fails.store(0, Ordering::Release);
                let b = serde_json::to_vec(&json!({
                    "ok": true,
                    "redirect": format!("/i/{}", ctx.token),
                }))
                .unwrap_or_default();
                let _ = write_http_response(&mut stream, "200 OK", "application/json", req.keep_alive, &b);
                if !req.keep_alive {
                    break;
                }
                continue;
            }
            let fails = ctx.pin_fails.fetch_add(1, Ordering::AcqRel) + 1;
            if fails >= MAX_PIN_ATTEMPTS {
                ctx.pin_locked.store(true, Ordering::Release);
                ctx.stop.store(true, Ordering::Release);
                let _ = ctx.tx.send(LanInputWorkerEvent::Expired {
                    session_id: ctx.session_id,
                });
                if let Some(w) = ctx.wake.as_ref() {
                    w.notify();
                }
                let b = serde_json::to_vec(&json!({
                    "ok": false,
                    "locked": true,
                    "remainingAttempts": 0,
                }))
                .unwrap_or_default();
                let _ = write_http_response(&mut stream, "423 Locked", "application/json", false, &b);
                break;
            }
            let rem = MAX_PIN_ATTEMPTS.saturating_sub(fails);
            let b = serde_json::to_vec(&json!({
                "ok": false,
                "locked": false,
                "remainingAttempts": rem,
            }))
            .unwrap_or_default();
            let _ = write_http_response(&mut stream, "403 Forbidden", "application/json", req.keep_alive, &b);
            if !req.keep_alive {
                break;
            }
            continue;
        }

        let Some(rest) = req.path.strip_prefix("/i/") else {
            let _ = write_http_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", false, b"Not Found");
            break;
        };
        let (cand_tok, sub) = match rest.split_once('/') {
            Some((t, s)) => (t, s),
            None => (rest, ""),
        };
        if !ct_eq(cand_tok.as_bytes(), ctx.token.as_bytes()) {
            if req.method == "GET" && sub.is_empty() {
                let _ = write_http_response(
                    &mut stream,
                    "404 Not Found",
                    "text/html; charset=utf-8",
                    false,
                    br#"<!DOCTYPE html><meta charset="utf-8"><script>try{localStorage.removeItem("kb_lan_bookmark_path");}catch(_e){}location.replace("/");</script><a href="/">PIN Pairing</a>"#,
                );
            } else {
                let _ = write_http_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", false, b"Not Found");
            }
            break;
        }

        if req.method == "GET" && sub.is_empty() {
            mark_peer_alive(ctx);
            let _ = write_http_response(
                &mut stream,
                "200 OK",
                "text/html; charset=utf-8",
                req.keep_alive,
                &ctx.html,
            );
            if !req.keep_alive {
                break;
            }
            continue;
        }

        if req.method == "GET" && sub == "config" {
            mark_peer_alive(ctx);
            let cfg = {
                let _guard = ctx.cfg_lock.lock().unwrap_or_else(|e| e.into_inner());
                read_safe_remote_config(&ctx.paths)
            };
            let b = serde_json::to_vec(&json!({ "ok": true, "config": cfg })).unwrap_or_default();
            let _ = write_http_response(&mut stream, "200 OK", "application/json", req.keep_alive, &b);
            if !req.keep_alive {
                break;
            }
            continue;
        }

        if req.method == "POST" && sub == "config" {
            let parsed: Value = match serde_json::from_slice(&req.body) {
                Ok(v) => v,
                Err(_) => {
                    let _ = write_http_response(
                        &mut stream,
                        "400 Bad Request",
                        "application/json",
                        req.keep_alive,
                        br#"{"ok":false,"error":"Invalid JSON"}"#,
                    );
                    if !req.keep_alive {
                        break;
                    }
                    continue;
                }
            };
            mark_peer_alive(ctx);
            let res = {
                let _guard = ctx.cfg_lock.lock().unwrap_or_else(|e| e.into_inner());
                apply_safe_remote_config_patch(&ctx.paths, &parsed)
            };
            match res {
                Ok(cfg) => {
                    let ops = ctx.ops_count.fetch_add(1, Ordering::AcqRel) + 1;
                    let _ = ctx.tx.send(LanInputWorkerEvent::ConfigUpdated {
                        session_id: ctx.session_id,
                    });
                    if let Some(w) = ctx.wake.as_ref() {
                        w.notify();
                    }
                    let b = serde_json::to_vec(&json!({
                        "ok": true,
                        "opsCount": ops,
                        "config": cfg,
                    }))
                    .unwrap_or_default();
                    let _ = write_http_response(&mut stream, "200 OK", "application/json", req.keep_alive, &b);
                }
                Err(err) => {
                    let b = serde_json::to_vec(&json!({ "ok": false, "error": err })).unwrap_or_default();
                    let _ = write_http_response(&mut stream, "400 Bad Request", "application/json", req.keep_alive, &b);
                }
            }
            if !req.keep_alive {
                break;
            }
            continue;
        }

        if req.method == "POST" && sub == "bye" {
            ctx.peer_connected.store(false, Ordering::Release);
            let _ = ctx.tx.send(LanInputWorkerEvent::PeerState {
                session_id: ctx.session_id,
                peer_connected: false,
            });
            if let Some(w) = ctx.wake.as_ref() {
                w.notify();
            }
            let _ = write_http_response(&mut stream, "200 OK", "application/json", false, br#"{"ok":true}"#);
            break;
        }

        if req.method == "POST" && sub == "act" {
            let parsed: Value = match serde_json::from_slice(&req.body) {
                Ok(v) => v,
                Err(_) => {
                    let _ = write_http_response(
                        &mut stream,
                        "400 Bad Request",
                        "application/json",
                        req.keep_alive,
                        br#"{"ok":false,"error":"Invalid JSON"}"#,
                    );
                    if !req.keep_alive {
                        break;
                    }
                    continue;
                }
            };
            mark_peer_alive(ctx);
            let op = parsed.get("op").and_then(Value::as_str).unwrap_or("");
            match op {
                "ping" => {
                    let b = serde_json::to_vec(&json!({
                        "ok": true,
                        "opsCount": ctx.ops_count.load(Ordering::Acquire),
                    }))
                    .unwrap_or_default();
                    let _ = write_http_response(&mut stream, "200 OK", "application/json", req.keep_alive, &b);
                }
                "delta" => {
                    let bs = (parsed.get("bs").and_then(Value::as_u64).unwrap_or(0) as u32).min(512);
                    let raw_text = parsed.get("text").and_then(Value::as_str).unwrap_or("");
                    let text: String = raw_text.chars().take(4096).collect();
                    let sensitive = parsed.get("sensitive").and_then(Value::as_bool).unwrap_or(false);
                    if bs > 0 || !text.is_empty() {
                        ctx.ops_count.fetch_add(1, Ordering::AcqRel);
                        let _ = ctx.tx.send(LanInputWorkerEvent::Delta {
                            session_id: ctx.session_id,
                            bs,
                            text,
                            sensitive,
                        });
                        if let Some(w) = ctx.wake.as_ref() {
                            w.notify();
                        }
                    }
                    let b = serde_json::to_vec(&json!({
                        "ok": true,
                        "opsCount": ctx.ops_count.load(Ordering::Acquire),
                    }))
                    .unwrap_or_default();
                    let _ = write_http_response(&mut stream, "200 OK", "application/json", req.keep_alive, &b);
                }
                "key" => {
                    let key = parsed.get("key").and_then(Value::as_str).unwrap_or("");
                    if !ALLOWED_KEYS.contains(&key) {
                        let _ = write_http_response(
                            &mut stream,
                            "400 Bad Request",
                            "application/json",
                            req.keep_alive,
                            br#"{"ok":false,"error":"Unsupported key"}"#,
                        );
                    } else {
                        let count = (parsed.get("count").and_then(Value::as_u64).unwrap_or(1) as u32).clamp(1, 32);
                        let ops = ctx.ops_count.fetch_add(1, Ordering::AcqRel) + 1;
                        let _ = ctx.tx.send(LanInputWorkerEvent::Key {
                            session_id: ctx.session_id,
                            key: key.to_string(),
                            count,
                        });
                        if let Some(w) = ctx.wake.as_ref() {
                            w.notify();
                        }
                        let b = serde_json::to_vec(&json!({
                            "ok": true,
                            "opsCount": ops,
                        }))
                        .unwrap_or_default();
                        let _ = write_http_response(&mut stream, "200 OK", "application/json", req.keep_alive, &b);
                    }
                }
                _ => {
                    let _ = write_http_response(
                        &mut stream,
                        "400 Bad Request",
                        "application/json",
                        req.keep_alive,
                        br#"{"ok":false,"error":"Unknown op"}"#,
                    );
                }
            }
            if !req.keep_alive {
                break;
            }
            continue;
        }

        let _ = write_http_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", false, b"Not Found");
        break;
    }
}
