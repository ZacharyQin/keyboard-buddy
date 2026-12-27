//! Strict zero-input-content privacy-whitelisted diagnostic bundle collector
//! and 10-minute one-time-token LAN QR read-only pickup micro-page.
//!
//! PRIVACY INVARIANT:
//! Never reads or exports custom_phrase.txt, *.userdb, swipe/voice trace payloads,
//! voice-secret.json API keys, online ASR baseUrl credentials, serial numbers (HID_UNIQ),
//! hardware UUIDs, MAC/IP addresses, hostnames, usernames, SteamIDs, or audio recordings.
use crate::ibus_dbus::resolve_ibus_address;
use crate::net_ifaddrs::{LanIpv4Candidate, enumerate_lan_ipv4_candidates};
use crate::paths::{
    KBPaths, PROTOCOL_VERSION, VERSION, binary_identity_for_path, current_binary_identity,
    load_state, read_recent_crashes, save_user_download_anchored,
};
use crate::storage::compute_storage_usage;
use crate::trigger::probe_neptune_hidraw;
use crate::updater::random_hex_128;
use crate::voice::{ResolvedVoiceConfig, is_offline_voice_bundle_ready};
use serde_json::{Value, json};
use std::ffi::CString;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::fs::MetadataExt;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const FEEDBACK_EMAIL: &str = "eliasjohnston2732@gmail.com";
pub const FEEDBACK_ISSUE_URL: &str =
    "https://github.com/ZacharyQin/keyboard-buddy/issues/new?template=bug_report.yml";
pub const MAX_DIAGNOSTIC_REPORT_BYTES: usize = 40 * 1024;
const DEFAULT_DIAG_SHARE_TTL_SECS: u64 = 600;
const MAX_DIAG_CONCURRENT_CONNS: usize = 4;
const DIAG_HTTP_READ_TIMEOUT_MS: u64 = 1200;

const VALID_PRESETS: &[&str] = &["native-docked", "phone-compact", "balanced-float", "custom"];
const VALID_THEMES: &[&str] = &["native-compat", "kb-slate-glass", "custom"];

#[derive(Clone, Debug)]
pub struct DaemonLiveSnapshot {
    pub reachable: bool,
    pub source: &'static str, // "in_process" | "ipc_ping" | "unreachable"
    pub version: String,
    pub protocol_version: u32,
    pub binary_size: u64,
    pub build_fingerprint: String,
    pub ibus_mode: bool,
    pub ibus_connected: bool,
    pub enabled: bool,
    pub schema: String,
    pub focused_engine: String,
    pub english_engine_active: bool,
    pub encoder: String,
    pub trigger_open: bool,
}

impl DaemonLiveSnapshot {
    pub fn unreachable() -> Self {
        Self {
            reachable: false,
            source: "unreachable",
            version: String::new(),
            protocol_version: 0,
            binary_size: 0,
            build_fingerprint: String::new(),
            ibus_mode: false,
            ibus_connected: false,
            enabled: false,
            schema: String::new(),
            focused_engine: "none".to_string(),
            english_engine_active: false,
            encoder: String::new(),
            trigger_open: false,
        }
    }
}

fn utc_iso_and_slug() -> (String, String) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let t = now as libc::time_t;
    unsafe {
        libc::gmtime_r(&t, &mut tm);
    }
    let y = tm.tm_year + 1900;
    let m = tm.tm_mon + 1;
    let d = tm.tm_mday;
    let hh = tm.tm_hour;
    let mm = tm.tm_min;
    let ss = tm.tm_sec;
    (
        format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z"),
        format!("{y:04}{m:02}{d:02}-{hh:02}{mm:02}{ss:02}"),
    )
}

/// UTF-8 safe byte-ceiling slice: NEVER panics when `max_bytes` lands inside a multi-byte
/// CJK character (3 bytes) or emoji (4 bytes).
pub fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = 0usize;
    for (idx, ch) in s.char_indices() {
        let next = idx + ch.len_utf8();
        if next > max_bytes {
            break;
        }
        end = next;
    }
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn is_token_delimiter(ch: char) -> bool {
    ch.is_whitespace()
        || matches!(
            ch,
            '"' | '\'' | ')' | '(' | ']' | '[' | '}' | '{' | '>' | '<' | ',' | ';'
        )
}

fn starts_with_ignore_ascii_case(hay: &str, prefix: &str) -> bool {
    hay.len() >= prefix.len()
        && hay.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

fn consume_until_delimiter(s: &str) -> usize {
    for (off, ch) in s.char_indices() {
        if is_token_delimiter(ch) {
            return off;
        }
    }
    s.len()
}

fn redact_urls_pass(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < input.len() {
        let rest = &input[i..];
        let matched_scheme = ["https://", "http://", "wss://", "ws://"]
            .iter()
            .any(|p| starts_with_ignore_ascii_case(rest, p));
        if matched_scheme {
            let span = consume_until_delimiter(rest);
            out.push_str("<url>");
            i += span.max(1);
            continue;
        }
        let ch = rest.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_secrets_pass(input: &str) -> String {
    const SECRET_KEYS: &[&str] = &[
        "authorization",
        "access_token",
        "refresh_token",
        "client_secret",
        "auth_token",
        "x-api-key",
        "api_key",
        "api-key",
        "apikey",
        "password",
        "passwd",
        "secret",
        "token",
    ];
    const TOKEN_PREFIXES: &[&str] = &[
        "github_pat_",
        "sk-",
        "pk-",
        "key-",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "glpat-",
        "hf_",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "xoxs-",
        "aiza",
        "eyjhbg",
    ];

    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;

    while i < input.len() {
        let prev_is_word = i > 0 && (bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
        let rest = &input[i..];

        if !prev_is_word && starts_with_ignore_ascii_case(rest, "bearer") {
            let after_kw = &rest[6..];
            let mut k = 0usize;
            for (off, ch) in after_kw.char_indices() {
                if ch.is_whitespace() || matches!(ch, ':' | '=' | '"' | '\'') {
                    k = off + ch.len_utf8();
                } else {
                    break;
                }
            }
            if k > 0 && k < after_kw.len() {
                let tok_len = consume_until_delimiter(&after_kw[k..]);
                if tok_len > 0 {
                    out.push_str("<redacted>");
                    i += 6 + k + tok_len;
                    continue;
                }
            }
        }

        if !prev_is_word
            && let Some(&key_kw) = SECRET_KEYS
                .iter()
                .find(|&&kw| starts_with_ignore_ascii_case(rest, kw))
        {
            let after_key = &rest[key_kw.len()..];
            let mut k = 0usize;
            let mut saw_assign = false;
            for (off, ch) in after_key.char_indices() {
                if ch == ':' || ch == '=' {
                    saw_assign = true;
                    k = off + 1;
                } else if ch.is_whitespace() || ch == '"' || ch == '\'' {
                    k = off + ch.len_utf8();
                } else {
                    break;
                }
            }
            if saw_assign && k <= after_key.len() {
                let val_rest = &after_key[k..];
                let mut val_len = 0usize;
                for (off, ch) in val_rest.char_indices() {
                    if is_token_delimiter(ch) || ch == '&' {
                        break;
                    }
                    val_len = off + ch.len_utf8();
                }
                // Handle two-word auth schemes like `Authorization: Bearer <jwt>` or `Authorization: Basic <b64>`
                if (val_rest[..val_len].eq_ignore_ascii_case("bearer")
                    || val_rest[..val_len].eq_ignore_ascii_case("basic")
                    || val_rest[..val_len].eq_ignore_ascii_case("token"))
                    && val_len < val_rest.len()
                {
                    let tail = &val_rest[val_len..];
                    let mut ws_len = 0usize;
                    for (off, ch) in tail.char_indices() {
                        if ch.is_whitespace() || ch == '"' || ch == '\'' {
                            ws_len = off + ch.len_utf8();
                        } else {
                            break;
                        }
                    }
                    if ws_len > 0 && ws_len < tail.len() {
                        let tok2 = consume_until_delimiter(&tail[ws_len..]);
                        if tok2 > 0 {
                            val_len += ws_len + tok2;
                        }
                    }
                }
                if val_len > 0 {
                    out.push_str("<redacted>");
                    i += key_kw.len() + k + val_len;
                    continue;
                }
            }
        }

        if !prev_is_word
            && let Some(&pref) = TOKEN_PREFIXES
                .iter()
                .find(|&&p| starts_with_ignore_ascii_case(rest, p))
        {
            let after_p = &rest[pref.len()..];
            let mut body_len = 0usize;
            for (off, ch) in after_p.char_indices() {
                if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.') {
                    body_len = off + 1;
                } else {
                    break;
                }
            }
            if body_len >= 4 {
                out.push_str("<redacted>");
                i += pref.len() + body_len;
                continue;
            }
        }

        let ch = rest.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_paths_pass(input: &str) -> String {
    const PATH_ANCHORS: &[&str] = &[
        "/home/",
        "/Users/",
        "/run/user/",
        "~/",
        "/.local/",
        "/.config/",
        "/.cache/",
        "/.steam/",
    ];
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < input.len() {
        let rest = &input[i..];
        if PATH_ANCHORS.iter().any(|p| rest.starts_with(p)) {
            // Rewind any leading relative path prefix already pushed into `out` before `/.local/` etc.
            if rest.starts_with("/.") {
                while let Some(last) = out.chars().next_back() {
                    if !is_token_delimiter(last) && last != '=' && last != ':' {
                        out.pop();
                    } else {
                        break;
                    }
                }
            }
            let span = consume_until_delimiter(rest);
            out.push_str("<path>");
            i += span.max(1);
            continue;
        }
        let ch = rest.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_uuids_and_macs_pass(input: &str) -> String {
    let bytes = input.as_bytes();
    let is_hex = |b: u8| b.is_ascii_hexdigit();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < input.len() {
        // 8-4-4-4-12 UUID
        if i + 36 <= bytes.len()
            && bytes[i + 8] == b'-'
            && bytes[i + 13] == b'-'
            && bytes[i + 18] == b'-'
            && bytes[i + 23] == b'-'
            && bytes[i..i + 36]
                .iter()
                .enumerate()
                .all(|(k, &b)| matches!(k, 8 | 13 | 18 | 23) || is_hex(b))
            && (i == 0 || !is_hex(bytes[i - 1]))
            && (i + 36 == bytes.len() || !is_hex(bytes[i + 36]))
        {
            out.push_str("<uuid>");
            i += 36;
            continue;
        }
        // MAC address XX:XX:XX:XX:XX:XX, XX-XX-XX-XX-XX-XX, or XX_XX_XX_XX_XX_XX
        if i + 17 <= bytes.len() {
            let sep = bytes[i + 2];
            if matches!(sep, b':' | b'-' | b'_')
                && [5usize, 8, 11, 14].iter().all(|&p| bytes[i + p] == sep)
                && [0usize, 1, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16]
                    .iter()
                    .all(|&p| is_hex(bytes[i + p]))
                && (i == 0 || !is_hex(bytes[i - 1]))
                && (i + 17 == bytes.len() || !is_hex(bytes[i + 17]))
            {
                out.push_str("<mac>");
                i += 17;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_ips_and_ports_pass(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < input.len() {
        // Bracketed IPv6 literal e.g. [fe80::1]:8080 or [::1]:18080
        if bytes[i] == b'['
            && let Some(rel_end) = bytes[i + 1..].iter().position(|&b| b == b']')
        {
            let inner = &bytes[i + 1..i + 1 + rel_end];
            let colons = inner.iter().filter(|&&b| b == b':').count();
            if !inner.is_empty()
                && colons >= 2
                && inner
                    .iter()
                    .all(|&b| b.is_ascii_hexdigit() || b == b':' || b == b'.' || b == b'%')
            {
                let mut end = i + 2 + rel_end;
                if end < bytes.len() && bytes[end] == b':' {
                    let p_start = end + 1;
                    let mut p_end = p_start;
                    while p_end < bytes.len() && bytes[p_end].is_ascii_digit() && p_end - p_start < 5 {
                        p_end += 1;
                    }
                    if p_end > p_start {
                        end = p_end;
                    }
                }
                out.push_str("<ip>");
                i = end;
                continue;
            }
        }

        // IPv4 literal a.b.c.d with optional :port (leaves 3-part SemVer/kernel 6.12.10 untouched)
        if bytes[i].is_ascii_digit()
            && (i == 0 || (!bytes[i - 1].is_ascii_alphanumeric() && bytes[i - 1] != b'.'))
        {
            let mut j = i;
            let mut parts = 0usize;
            let mut valid = true;
            while parts < 4 {
                let start = j;
                while j < bytes.len() && bytes[j].is_ascii_digit() && j - start < 3 {
                    j += 1;
                }
                if j == start {
                    valid = false;
                    break;
                }
                let oct: u16 = input[start..j].parse().unwrap_or(999);
                if oct > 255 {
                    valid = false;
                    break;
                }
                parts += 1;
                if parts < 4 {
                    if j < bytes.len() && bytes[j] == b'.' {
                        j += 1;
                    } else {
                        valid = false;
                        break;
                    }
                }
            }
            if valid
                && parts == 4
                && (j == bytes.len() || (!bytes[j].is_ascii_alphanumeric() && bytes[j] != b'.'))
            {
                // Also consume optional `:port` suffix
                if j < bytes.len() && bytes[j] == b':' {
                    let p_start = j + 1;
                    let mut p_end = p_start;
                    while p_end < bytes.len() && bytes[p_end].is_ascii_digit() && p_end - p_start <= 5 {
                        p_end += 1;
                    }
                    if p_end > p_start
                        && (p_end - p_start) <= 5
                        && input[p_start..p_end].parse::<u32>().unwrap_or(99999) <= 65535
                        && (p_end == bytes.len() || !bytes[p_end].is_ascii_alphanumeric())
                    {
                        j = p_end;
                    }
                }
                out.push_str("<ip>");
                i = j;
                continue;
            }
        }

        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub fn redact_sensitive_text_with_limit(raw: &str, max_bytes: usize) -> String {
    let s = redact_urls_pass(raw);
    let s = redact_secrets_pass(&s);
    let s = redact_paths_pass(&s);
    let s = redact_uuids_and_macs_pass(&s);
    let s = redact_ips_and_ports_pass(&s);

    let mut collapsed = String::with_capacity(s.len().min(max_bytes + 8));
    for tok in s.split_whitespace() {
        if !collapsed.is_empty() {
            collapsed.push(' ');
        }
        collapsed.push_str(tok);
        if collapsed.len() >= max_bytes {
            break;
        }
    }
    truncate_utf8_bytes(&collapsed, max_bytes).to_string()
}

pub fn redact_sensitive_text(raw: &str) -> String {
    redact_sensitive_text_with_limit(raw, 180)
}

fn read_trimmed_line(path: &Path, max_len: usize) -> String {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| s.lines().next().map(|l| l.trim().chars().take(max_len).collect()))
        .unwrap_or_default()
}

fn run_cmd_timeout(program: &str, args: &[&str], timeout: Duration) -> Option<(i32, String)> {
    let mut child = Command::new(program)
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                thread::sleep(Duration::from_millis(12));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let mut buf = Vec::with_capacity(1024);
    if let Some(out) = child.stdout.take() {
        let _ = out.take(8192).read_to_end(&mut buf);
    }
    Some((
        status.code().unwrap_or(-1),
        String::from_utf8_lossy(&buf).into_owned(),
    ))
}

fn collect_platform_whitelist() -> Value {
    let mut os_id = String::new();
    let mut os_ver = String::new();
    let mut os_build = String::new();
    if let Ok(os_rel) = fs::read_to_string("/etc/os-release") {
        for line in os_rel.lines() {
            if let Some((k, v)) = line.split_once('=') {
                let val = v.trim().trim_matches('"').chars().take(48).collect::<String>();
                match k.trim() {
                    "ID" => os_id = val,
                    "VERSION_ID" => os_ver = val,
                    "BUILD_ID" => os_build = val,
                    _ => {}
                }
            }
        }
    }
    let mut uts: libc::utsname = unsafe { std::mem::zeroed() };
    let (kernel, arch) = if unsafe { libc::uname(&mut uts) } == 0 {
        let rel = unsafe { std::ffi::CStr::from_ptr(uts.release.as_ptr()) }
            .to_string_lossy()
            .into_owned();
        let mach = unsafe { std::ffi::CStr::from_ptr(uts.machine.as_ptr()) }
            .to_string_lossy()
            .into_owned();
        (rel, mach)
    } else {
        (String::new(), std::env::consts::ARCH.to_string())
    };
    let board_vendor = read_trimmed_line(Path::new("/sys/class/dmi/id/board_vendor"), 48);
    let board_name = read_trimmed_line(Path::new("/sys/class/dmi/id/board_name"), 48);

    json!({
        "osId": os_id,
        "osVersionId": os_ver,
        "osBuildId": os_build,
        "kernel": kernel,
        "arch": arch,
        "boardVendor": board_vendor,
        "boardName": board_name,
        "isRoot": unsafe { libc::geteuid() == 0 },
    })
}

fn sanitize_ascii_state_word(raw: &str, fallback: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return fallback.to_string();
    }
    let clean: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .take(28)
        .collect();
    if clean.is_empty() {
        fallback.to_string()
    } else {
        clean
    }
}

fn probe_systemd_ibus_gamescope() -> (String, Value) {
    if let Some((_, stdout)) = run_cmd_timeout(
        "systemctl",
        &[
            "--user",
            "show",
            "ibus-gamescope.service",
            "--no-pager",
            "-p",
            "ActiveState,SubState,Result,ExecMainStatus,NRestarts",
        ],
        Duration::from_millis(850),
    ) {
        let mut active_state = String::new();
        let mut sub_state = String::new();
        let mut result = String::new();
        let mut exec_main_status = 0i64;
        let mut n_restarts = 0u64;
        for line in stdout.lines() {
            if let Some((k, v)) = line.split_once('=') {
                match k.trim() {
                    "ActiveState" => active_state = sanitize_ascii_state_word(v, "unknown"),
                    "SubState" => sub_state = sanitize_ascii_state_word(v, "unknown"),
                    "Result" => result = sanitize_ascii_state_word(v, "unknown"),
                    "ExecMainStatus" => exec_main_status = v.trim().parse::<i64>().unwrap_or(0),
                    "NRestarts" => n_restarts = v.trim().parse::<u64>().unwrap_or(0),
                    _ => {}
                }
            }
        }
        if !active_state.is_empty() {
            return (
                active_state.clone(),
                json!({
                    "activeState": active_state,
                    "subState": sub_state,
                    "result": result,
                    "execMainStatus": exec_main_status,
                    "nRestarts": n_restarts,
                }),
            );
        }
    }
    (
        "unknown".to_string(),
        json!({
            "activeState": "unknown",
            "subState": "unknown",
            "result": "unknown",
            "execMainStatus": 0,
            "nRestarts": 0,
        }),
    )
}

pub fn whitelist_ibus_engine_id(raw: &str) -> String {
    let s = raw.trim();
    if s.is_empty() {
        return "empty".to_string();
    }
    const EXACT_ALLOW: &[&str] = &[
        "pinyin",
        "xkb:us::eng",
        "libpinyin",
        "bopomofo",
        "chewing",
        "anthy",
        "mozc-jp",
        "hangul",
        "rime",
        "table",
    ];
    if EXACT_ALLOW.contains(&s) {
        return s.to_string();
    }
    if (s.starts_with("xkb:") || s.starts_with("m17n:"))
        && s.len() <= 36
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'_' | b'-' | b'+'))
    {
        return s.to_string();
    }
    "other".to_string()
}

fn probe_current_ibus_engine() -> String {
    match run_cmd_timeout("ibus", &["engine"], Duration::from_millis(750)) {
        Some((0, out)) => whitelist_ibus_engine_id(&out),
        _ => "unavailable".to_string(),
    }
}

/// Short-timeout Unix socket `ping` probe used ONLY outside `CoreDaemon` (e.g. `--maintenance` CLI).
pub fn probe_daemon_via_ipc_socket(paths: &KBPaths) -> DaemonLiveSnapshot {
    let sock_path = paths.ibus_socket_file();
    let Ok(meta) = fs::symlink_metadata(&sock_path) else {
        return DaemonLiveSnapshot::unreachable();
    };
    if (meta.mode() & libc::S_IFMT) != libc::S_IFSOCK {
        return DaemonLiveSnapshot::unreachable();
    }
    let Ok(mut stream) = UnixStream::connect(&sock_path) else {
        return DaemonLiveSnapshot::unreachable();
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(350)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(350)));
    if stream.write_all(b"{\"action\":\"ping\"}\n").is_err() {
        return DaemonLiveSnapshot::unreachable();
    }
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    if reader.read_line(&mut line).unwrap_or(0) == 0 {
        return DaemonLiveSnapshot::unreachable();
    }
    let Ok(val) = serde_json::from_str::<Value>(line.trim()) else {
        return DaemonLiveSnapshot::unreachable();
    };
    if val.get("ok").and_then(Value::as_bool) != Some(true) {
        return DaemonLiveSnapshot::unreachable();
    }
    DaemonLiveSnapshot {
        reachable: true,
        source: "ipc_ping",
        version: val
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(32)
            .collect(),
        protocol_version: val.get("protocolVersion").and_then(Value::as_u64).unwrap_or(1) as u32,
        binary_size: val.get("binarySize").and_then(Value::as_u64).unwrap_or(0),
        build_fingerprint: val
            .get("buildFingerprint")
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(48)
            .collect(),
        ibus_mode: val.get("ibusMode").and_then(Value::as_bool).unwrap_or(false),
        ibus_connected: val.get("ibusConnected").and_then(Value::as_bool).unwrap_or(false),
        enabled: val.get("enabled").and_then(Value::as_bool).unwrap_or(false),
        schema: val
            .get("schema")
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(40)
            .collect(),
        focused_engine: val
            .get("focusedEngine")
            .and_then(Value::as_str)
            .unwrap_or("none")
            .chars()
            .take(16)
            .collect(),
        english_engine_active: val
            .get("englishEngineActive")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        encoder: val
            .get("encoder")
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(24)
            .collect(),
        trigger_open: val.get("triggerOpen").and_then(Value::as_bool).unwrap_or(false),
    }
}

/// Classifies raw PipeWire/PulseAudio source identifier into a strict privacy-safe enum
/// (`internal | usb | bluetooth | monitor_loopback | none | other`), discarding raw device names & MACs.
pub fn classify_audio_source_kind(raw_source: &str) -> &'static str {
    let trimmed = raw_source.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("none")
        || trimmed.eq_ignore_ascii_case("n/a")
        || trimmed == "@DEFAULT_SOURCE@"
    {
        return "none";
    }
    let low = trimmed.to_ascii_lowercase();
    if low.ends_with(".monitor") || low.contains(".monitor") || low.starts_with("monitor_of_") {
        return "monitor_loopback";
    }
    if low.starts_with("bluez_") || low.contains("bluetooth") || low.contains("bluez") {
        return "bluetooth";
    }
    if low.contains("usb-")
        || low.contains("_usb_")
        || low.contains(".usb-")
        || low.starts_with("alsa_input.usb")
    {
        return "usb";
    }
    if low.contains("acp5x")
        || low.contains("acp6x")
        || low.contains("vangogh")
        || low.contains("galileo")
        || low.contains("pci-")
        || low.contains("platform-")
        || low.contains("internal")
        || low.contains("dmic")
        || low.contains("sof-")
    {
        return "internal";
    }
    "other"
}

fn executable_in_path(bin_name: &str) -> bool {
    if let Some(path_os) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_os) {
            let cand = dir.join(bin_name);
            if let Ok(c_str) = CString::new(cand.to_string_lossy().as_bytes())
                && unsafe { libc::access(c_str.as_ptr(), libc::X_OK) == 0 }
            {
                return true;
            }
        }
    }
    let fallback = format!("/usr/bin/{bin_name}");
    if let Ok(c_str) = CString::new(fallback.as_str()) {
        unsafe { libc::access(c_str.as_ptr(), libc::X_OK) == 0 }
    } else {
        false
    }
}

fn probe_libpulse_simple_dlopen() -> bool {
    let Ok(c_lib) = CString::new("libpulse-simple.so.0") else {
        return false;
    };
    // Strictly RTLD_LAZY symbol check + immediate dlclose: ZERO audio stream opened, ZERO recording!
    unsafe {
        let handle = libc::dlopen(c_lib.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL);
        if handle.is_null() {
            false
        } else {
            libc::dlclose(handle);
            true
        }
    }
}

fn is_unix_socket(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|m| (m.mode() & libc::S_IFMT) == libc::S_IFSOCK)
        .unwrap_or(false)
}

fn probe_zero_recording_audio_env(paths: &KBPaths) -> Value {
    let run_dir = std::env::var_os("XDG_RUNTIME_DIR")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| std::path::PathBuf::from(format!("/run/user/{}", paths.uid)));

    let pipewire_sock = is_unix_socket(&run_dir.join("pipewire-0"));
    let pulse_sock = is_unix_socket(&run_dir.join("pulse/native"));
    let libpulse_ok = probe_libpulse_simple_dlopen();
    let parecord_ok = executable_in_path("parecord");

    let mut pactl_ok = false;
    let mut source_kind = "none";
    let mut source_muted: Option<bool> = None;

    if (pipewire_sock || pulse_sock) && executable_in_path("pactl") {
        if let Some((0, out)) =
            run_cmd_timeout("pactl", &["get-default-source"], Duration::from_millis(650))
        {
            pactl_ok = true;
            let raw_src = out.lines().next().unwrap_or("").trim();
            source_kind = classify_audio_source_kind(raw_src);
        } else if let Some((0, info_out)) =
            run_cmd_timeout("pactl", &["info"], Duration::from_millis(650))
        {
            pactl_ok = true;
            for ln in info_out.lines() {
                if let Some(rest) = ln.strip_prefix("Default Source:") {
                    source_kind = classify_audio_source_kind(rest);
                    break;
                }
            }
        }

        if pactl_ok
            && source_kind != "none"
            && let Some((0, mute_out)) = run_cmd_timeout(
                "pactl",
                &["get-source-mute", "@DEFAULT_SOURCE@"],
                Duration::from_millis(550),
            )
        {
            let low = mute_out.to_ascii_lowercase();
            if low.contains("yes") {
                source_muted = Some(true);
            } else if low.contains("no") {
                source_muted = Some(false);
            }
        }
    }

    json!({
        "pipewireSocket": pipewire_sock,
        "pulseSocket": pulse_sock,
        "libpulseSimpleReady": libpulse_ok,
        "parecordReady": parecord_ok,
        "pactlReachable": pactl_ok,
        "defaultSourceKind": source_kind,
        "defaultSourceMuted": source_muted,
    })
}

fn is_regular_non_symlink(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|m| m.file_type().is_file() && !m.file_type().is_symlink())
        .unwrap_or(false)
}

fn is_real_dir_non_symlink(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|m| m.file_type().is_dir() && !m.file_type().is_symlink())
        .unwrap_or(false)
}

/// Aligns 100% with `bundles.py:148-157`: actual payload file on disk (without symlinks) is the
/// authoritative installation signal; `.installed.json` enriches version/sha256 metadata.
fn inspect_bundle_status(paths: &KBPaths, bundle_id: &str) -> Value {
    let dir = paths.bundles_dir().join(bundle_id);
    let payload_ready = match bundle_id {
        "voice-zh-offline" => is_offline_voice_bundle_ready(paths),
        "swipe-ctc-encoder" => {
            is_real_dir_non_symlink(&dir) && is_regular_non_symlink(&dir.join("libkb_swipe_ctc.so"))
        }
        "swipe-en-lexicon" => {
            is_real_dir_non_symlink(&dir) && is_regular_non_symlink(&dir.join("en.json"))
        }
        _ => false,
    };

    let receipt_fp = dir.join(".installed.json");
    let receipt_val = if is_regular_non_symlink(&receipt_fp) {
        fs::read_to_string(&receipt_fp)
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
    } else {
        None
    };

    if payload_ready {
        let ver = receipt_val
            .as_ref()
            .and_then(|v| v.get("version"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(40)
            .collect::<String>();
        let sha = receipt_val
            .as_ref()
            .and_then(|v| v.get("sha256"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(12)
            .collect::<String>();
        json!({
            "installed": true,
            "hasReceipt": receipt_val.is_some(),
            "version": ver,
            "sha256Prefix": sha,
        })
    } else {
        json!({
            "installed": false,
            "staleReceipt": receipt_val.is_some(),
        })
    }
}

fn sanitize_contract_probe(raw: Option<&Value>) -> Value {
    const ALLOWED_MISSING: &[&str] = &[
        "kbNode",
        "m_keyboardDiv",
        "HandleTrackpadClick",
        "TypeKey",
        "m_trackpadInput",
        "RegisterForGamepadButtonDown",
        "RegisterForGamepadButtonUp",
        "NavTree.SetIsEnabled",
        "m_AnalogCallbacks.Dispatch",
        "m_ButtonDownCallbacks.Dispatch",
        "m_ButtonUpCallbacks.Dispatch",
    ];
    let Some(obj) = raw.and_then(Value::as_object) else {
        return json!({
            "tested": false,
            "ok": false,
            "missing": [],
        });
    };
    let tested = obj.get("tested").and_then(Value::as_bool).unwrap_or(true);
    let ok = obj.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let missing: Vec<&str> = obj
        .get("missing")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .filter(|s| ALLOWED_MISSING.contains(s))
                .take(12)
                .collect()
        })
        .unwrap_or_default();
    json!({
        "tested": tested,
        "ok": ok,
        "missing": missing,
    })
}

fn sanitize_frontend_probe(raw: Option<&Value>) -> Value {
    let Some(obj) = raw.and_then(Value::as_object) else {
        return Value::Null;
    };
    let decky_ver: String = obj
        .get("deckyVersion")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'))
        .take(32)
        .collect();
    let fuse_obj = obj.get("safetyFuse").and_then(Value::as_object);
    let fuse_tripped = fuse_obj
        .and_then(|f| f.get("tripped"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let fuse_reason = fuse_obj
        .and_then(|f| f.get("reason"))
        .and_then(Value::as_str)
        .map(|r| redact_sensitive_text_with_limit(r, 120))
        .unwrap_or_default();

    json!({
        "deckyVersion": if decky_ver.is_empty() { "unknown".to_string() } else { decky_ver },
        "steamUiWindowCount": obj.get("steamUiWindowCount").and_then(Value::as_u64).unwrap_or(0).min(32),
        "vkmReachable": obj.get("vkmReachable").and_then(Value::as_bool).unwrap_or(false),
        "vkmShowing": obj.get("vkmShowing").and_then(Value::as_bool).unwrap_or(false),
        "oskDomPresent": obj.get("oskDomPresent").and_then(Value::as_bool).unwrap_or(false),
        "oskStandardRowsFound": obj.get("oskStandardRowsFound").and_then(Value::as_bool).unwrap_or(false),
        "oskRowCount": obj.get("oskRowCount").and_then(Value::as_u64).unwrap_or(0).min(16),
        "passiveFocusContract": sanitize_contract_probe(obj.get("passiveFocusContract")),
        "trackpadPipelineContract": sanitize_contract_probe(obj.get("trackpadPipelineContract")),
        "safetyFuse": {
            "tripped": fuse_tripped,
            "reason": fuse_reason,
        },
        "softTriggerListeners": obj.get("softTriggerListeners").and_then(Value::as_u64).unwrap_or(0).min(64),
        "softTriggerActiveLeases": obj.get("softTriggerActiveLeases").and_then(Value::as_u64).unwrap_or(0).min(64),
        "activeSwipeBindings": obj.get("activeSwipeBindings").and_then(Value::as_u64).unwrap_or(0).min(32),
        "knownOskBindings": obj.get("knownOskBindings").and_then(Value::as_u64).unwrap_or(0).min(32),
        "nativeInstallerAvailable": obj.get("nativeInstallerAvailable").and_then(Value::as_bool).unwrap_or(false),
    })
}

fn serialize_report_within_ceiling(report: &mut Value) -> Result<Vec<u8>, String> {
    let mut bytes = serde_json::to_vec_pretty(report).map_err(|e| e.to_string())?;
    if bytes.len() <= MAX_DIAGNOSTIC_REPORT_BYTES {
        return Ok(bytes);
    }

    // Step 1: Trim oldest frontendErrors entries until under 40 KiB
    loop {
        let can_pop = report
            .get_mut("health")
            .and_then(Value::as_object_mut)
            .and_then(|h| {
                h.insert("frontendErrorsTruncated".into(), json!(true));
                h.get_mut("frontendErrors").and_then(Value::as_array_mut)
            })
            .map(|arr| {
                if !arr.is_empty() {
                    arr.remove(0);
                    true
                } else {
                    false
                }
            })
            .unwrap_or(false);
        bytes = serde_json::to_vec_pretty(report).map_err(|e| e.to_string())?;
        if bytes.len() <= MAX_DIAGNOSTIC_REPORT_BYTES || !can_pop {
            break;
        }
    }
    if bytes.len() <= MAX_DIAGNOSTIC_REPORT_BYTES {
        return Ok(bytes);
    }

    // Step 2: Switch from pretty indentation to compact JSON if still near ceiling
    bytes = serde_json::to_vec(report).map_err(|e| e.to_string())?;
    if bytes.len() <= MAX_DIAGNOSTIC_REPORT_BYTES {
        return Ok(bytes);
    }

    // Step 3: Drop bulky optional arrays if needed to strictly uphold <= 40 KiB guarantee
    if let Some(assets) = report.get_mut("assets").and_then(Value::as_object_mut) {
        assets.insert("installedRepos".into(), json!([]));
    }
    serde_json::to_vec(report).map_err(|e| e.to_string())
}

pub fn build_whitelisted_diagnostic_report(
    paths: &KBPaths,
    plugin_dir: &Path,
    frontend_errors: &[Value],
) -> (Value, String) {
    build_whitelisted_diagnostic_report_with(paths, plugin_dir, frontend_errors, None, None)
}

pub fn build_whitelisted_diagnostic_report_with(
    paths: &KBPaths,
    plugin_dir: &Path,
    frontend_errors: &[Value],
    frontend_probe: Option<&Value>,
    live_daemon: Option<&DaemonLiveSnapshot>,
) -> (Value, String) {
    let (iso_ts, _) = utc_iso_and_slug();
    let st = load_state(paths);
    let platform = collect_platform_whitelist();

    let dropin = paths
        .home
        .join(".config/systemd/user/ibus-gamescope.service.d/keyboard-buddy.conf")
        .is_file();

    let plugin_bin_cand = if plugin_dir.join("bin/keyboard-buddy-core").is_file() {
        Some(plugin_dir.join("bin/keyboard-buddy-core"))
    } else if plugin_dir.join("ibus/keyboard-buddy-core").is_file() {
        Some(plugin_dir.join("ibus/keyboard-buddy-core"))
    } else {
        None
    };
    let deployed_bin_path = paths.ibus_dir().join("keyboard-buddy-core");
    let core_bin = plugin_bin_cand.is_some() || deployed_bin_path.is_file();

    let plugin_ident = plugin_bin_cand
        .as_deref()
        .and_then(binary_identity_for_path);
    let deployed_ident = binary_identity_for_path(&deployed_bin_path);
    let (self_size, self_fp) = current_binary_identity();
    let expected_fp = plugin_ident
        .as_ref()
        .map(|(_, fp)| fp.as_str())
        .unwrap_or(self_fp);
    let expected_size = plugin_ident.as_ref().map(|(sz, _)| *sz).unwrap_or(self_size);

    let daemon_snap = match live_daemon {
        Some(snap) => snap.clone(),
        None => probe_daemon_via_ipc_socket(paths),
    };

    let deployed_in_sync = match (&plugin_ident, &deployed_ident) {
        (Some((_, p_fp)), Some((_, d_fp))) => p_fp == d_fp,
        (None, Some((_, d_fp))) => d_fp == self_fp,
        _ => false,
    };
    let daemon_in_sync = daemon_snap.reachable
        && daemon_snap.version == VERSION
        && (daemon_snap.build_fingerprint.is_empty() || daemon_snap.build_fingerprint == expected_fp);
    let binary_in_sync = if plugin_ident.is_some() && deployed_ident.is_some() {
        deployed_in_sync && (!daemon_snap.reachable || daemon_in_sync)
    } else if daemon_snap.reachable {
        daemon_in_sync
    } else {
        deployed_in_sync || core_bin
    };

    let sock_ready = is_unix_socket(&paths.ibus_socket_file());
    let ibus_addr_ok = resolve_ibus_address(paths).is_some();
    let (svc_state, svc_unit) = probe_systemd_ibus_gamescope();
    let cur_ibus_engine = probe_current_ibus_engine();

    let enabled = st.get("enabled").and_then(Value::as_bool).unwrap_or(false);
    let active_repo = st
        .get("activeRepoId")
        .and_then(Value::as_str)
        .unwrap_or("none")
        .chars()
        .take(40)
        .collect::<String>();
    let active_schema = st
        .get("activeSchema")
        .and_then(Value::as_str)
        .unwrap_or("rime_ice")
        .chars()
        .take(40)
        .collect::<String>();
    let addons: Vec<String> = st
        .get("enabledAddons")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .take(16)
                .map(|s| s.chars().take(40).collect())
                .collect()
        })
        .unwrap_or_default();
    let deployed = paths.rime_user_dir().join("build/default.yaml").is_file();

    let sp_obj = st.get("shuangpin").and_then(Value::as_object);
    let sp_enabled = sp_obj.and_then(|o| o.get("enabled")).and_then(Value::as_bool).unwrap_or(false);
    let sp_scheme = sp_obj
        .and_then(|o| o.get("scheme"))
        .and_then(Value::as_str)
        .unwrap_or("flypy")
        .chars()
        .take(24)
        .collect::<String>();

    // Unified voice config resolution aligned with `rpc_voice.py:29-38, 100-110` & `ResolvedVoiceConfig::load`
    let v_cfg = ResolvedVoiceConfig::load(paths, None);
    let has_valid_api_key = is_regular_non_symlink(&paths.voice_secret_file()) && !v_cfg.api_key.is_empty();
    let offline_ready = is_offline_voice_bundle_ready(paths);
    let raw_v_mode = st
        .get("voice")
        .and_then(Value::as_object)
        .and_then(|o| o.get("mode"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let eff_v_mode = match raw_v_mode {
        "local" => "local",
        "online" => "online",
        _ if offline_ready => "local",
        _ if has_valid_api_key => "online",
        _ => "local",
    };
    let voice_ready = v_cfg.is_engine_ready(paths);

    // Unified appearance state aligned with `appearance.py:46-79` (`layoutPreset` & `themeId`)
    let app_obj = st.get("appearance").and_then(Value::as_object);
    let app_floating = app_obj
        .and_then(|o| o.get("floating"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let app_compact = app_obj
        .and_then(|o| o.get("compactLayout"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let raw_preset = app_obj
        .and_then(|o| o.get("layoutPreset"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let layout_preset = if VALID_PRESETS.contains(&raw_preset) {
        raw_preset
    } else if app_floating && app_compact {
        "phone-compact"
    } else if app_floating {
        "balanced-float"
    } else {
        "native-docked"
    };
    let raw_theme = app_obj
        .and_then(|o| o.get("themeId"))
        .and_then(Value::as_str)
        .unwrap_or("native-compat");
    let theme_id = if VALID_THEMES.contains(&raw_theme) {
        raw_theme
    } else {
        "native-compat"
    };
    let app_summary = json!({
        "enabled": app_obj.and_then(|o| o.get("enabled")).and_then(Value::as_bool).unwrap_or(true),
        "layoutPreset": layout_preset,
        "themeId": theme_id,
        "compactLayout": app_compact,
        "floating": app_floating,
        "passiveTouchFocus": app_obj.and_then(|o| o.get("passiveTouchFocus")).and_then(Value::as_bool).unwrap_or(true),
        "widthPct": app_obj.and_then(|o| o.get("widthPct")).and_then(Value::as_i64).unwrap_or(100),
        "keyHeightPx": app_obj.and_then(|o| o.get("keyHeightPx")).and_then(Value::as_i64).unwrap_or(44),
        "trackpadDirectEnabled": app_obj.and_then(|o| o.get("trackpadDirectEnabled")).and_then(Value::as_bool).unwrap_or(true),
        "trackpadTriggerSoftPullPct": app_obj.and_then(|o| o.get("trackpadTriggerSoftPullPct")).and_then(Value::as_i64).unwrap_or(35),
    });

    let voice_dir = paths.bundles_dir().join("voice-zh-offline");
    let has_ort = is_regular_non_symlink(&voice_dir.join("paraformer/model.int8.ort"))
        || is_regular_non_symlink(&voice_dir.join("model.int8.ort"));
    let has_onnx = is_regular_non_symlink(&voice_dir.join("paraformer/model.int8.onnx"))
        || is_regular_non_symlink(&voice_dir.join("model.int8.onnx"));

    let mut installed_repos = Vec::new();
    if let Ok(entries) = fs::read_dir(paths.repos_dir()) {
        for e in entries.flatten().take(16) {
            if is_real_dir_non_symlink(&e.path()) {
                let name = e.file_name().to_string_lossy().into_owned();
                if !name.starts_with('.') {
                    installed_repos.push(name.chars().take(40).collect::<String>());
                }
            }
        }
    }
    installed_repos.sort();

    let storage = compute_storage_usage(paths);
    let audio_probe = probe_zero_recording_audio_env(paths);
    let hidraw_probe = probe_neptune_hidraw();
    let fe_probe_clean = sanitize_frontend_probe(frontend_probe);
    let recent_crashes = read_recent_crashes(paths.uid).len();

    let mut clean_fe_errors = Vec::new();
    for item in frontend_errors.iter().take(20) {
        let raw_src = item.get("source").and_then(Value::as_str).unwrap_or("ui");
        let redacted_src = redact_sensitive_text_with_limit(raw_src, 48);
        let src = if redacted_src.is_empty() {
            "ui".to_string()
        } else {
            redacted_src
        };
        let msg = redact_sensitive_text(item.get("message").and_then(Value::as_str).unwrap_or(""));
        let at = item.get("at").and_then(Value::as_u64).unwrap_or(0);
        if !msg.is_empty() {
            clean_fe_errors.push(json!({"at": at, "source": src, "message": msg}));
        }
    }

    let report = json!({
        "schemaVersion": 2,
        "privacyPolicy": "strict-whitelist-zero-user-input-zero-identifiers-redacted-errors",
        "generatedAt": iso_ts,
        "plugin": {
            "name": "Keyboard Buddy",
            "version": VERSION,
            "protocolVersion": PROTOCOL_VERSION,
            "binarySize": expected_size,
            "buildFingerprint": expected_fp,
        },
        "platform": platform,
        "ibus": {
            "systemdService": svc_state,
            "systemdUnit": svc_unit,
            "dropinInstalled": dropin,
            "coreBinaryReady": core_bin,
            "ipcSocketExists": sock_ready,
            "ibusAddressResolved": ibus_addr_ok,
            "currentEngine": cur_ibus_engine,
            "binaryInSync": binary_in_sync,
            "deployedBinaryInSync": deployed_in_sync,
            "daemonBinaryInSync": daemon_in_sync,
            "daemonPing": {
                "reachable": daemon_snap.reachable,
                "source": daemon_snap.source,
                "version": daemon_snap.version,
                "protocolVersion": daemon_snap.protocol_version,
                "binarySize": daemon_snap.binary_size,
                "buildFingerprint": daemon_snap.build_fingerprint,
                "ibusMode": daemon_snap.ibus_mode,
                "ibusConnected": daemon_snap.ibus_connected,
                "enabled": daemon_snap.enabled,
                "focusedEngine": daemon_snap.focused_engine,
                "englishEngineActive": daemon_snap.english_engine_active,
                "encoder": daemon_snap.encoder,
                "triggerOpen": daemon_snap.trigger_open,
            },
        },
        "probes": {
            "audio": audio_probe,
            "neptuneHidraw": {
                "status": hidraw_probe.status,
                "matchedNodes": hidraw_probe.matched_nodes,
                "readableNodes": hidraw_probe.readable_nodes,
            },
            "frontend": fe_probe_clean,
        },
        "features": {
            "rimeEnabled": enabled,
            "deployed": deployed,
            "activeRepoId": active_repo,
            "activeSchema": active_schema,
            "enabledAddons": addons,
            "hasMirrorPrefix": !st.get("mirrorPrefix").and_then(Value::as_str).unwrap_or("").trim().is_empty(),
            "shuangpin": {
                "enabled": sp_enabled,
                "scheme": sp_scheme,
                "keycapHints": sp_enabled && sp_obj.and_then(|o| o.get("keycapHints")).and_then(Value::as_bool).unwrap_or(false),
                "swipeFollowScheme": sp_obj.and_then(|o| o.get("swipeFollowScheme")).and_then(Value::as_bool).unwrap_or(false),
            },
            "swipe": {
                "enabled": st.get("swipeEnabled").and_then(Value::as_bool).unwrap_or(false),
                "touchEnabled": st.get("swipeTouchEnabled").and_then(Value::as_bool).unwrap_or(true),
                "padsEnabled": st.get("swipePadsEnabled").and_then(Value::as_bool).unwrap_or(false),
                "traceRecordingEnabled": st.get("swipeTraceRecordingEnabled").and_then(Value::as_bool).unwrap_or(false),
            },
            "voice": {
                "enabled": v_cfg.enabled,
                "ready": voice_ready,
                "mode": eff_v_mode,
                "provider": v_cfg.provider,
                "hasApiKey": has_valid_api_key,
                "offlineReady": offline_ready,
                "offlineFormat": if has_ort { "ort-mmap" } else if has_onnx { "onnx" } else { "none" },
                "devRecordingEnabled": v_cfg.dev_recording_enabled,
            },
            "appearance": app_summary,
        },
        "assets": {
            "librimeSoReady": is_regular_non_symlink(&paths.librime_so()),
            "installedRepos": installed_repos,
            "swipeEnLexicon": inspect_bundle_status(paths, "swipe-en-lexicon"),
            "swipeCtcEncoder": inspect_bundle_status(paths, "swipe-ctc-encoder"),
            "voiceZhOffline": inspect_bundle_status(paths, "voice-zh-offline"),
            "ptrieCacheReady": is_regular_non_symlink(&paths.ptrie_cache_file()),
        },
        "storage": {
            "totalBytes": storage.get("totalBytes").and_then(Value::as_u64).unwrap_or(0),
            "reclaimableBytes": storage.get("reclaimableBytes").and_then(Value::as_u64).unwrap_or(0),
            "compiledSwipeCacheBytes": storage.get("compiledSwipeCacheBytes").and_then(Value::as_u64).unwrap_or(0),
            "availableBytes": storage.get("availableBytes").and_then(Value::as_u64).unwrap_or(0),
            "filesystemTotalBytes": storage.get("filesystemTotalBytes").and_then(Value::as_u64).unwrap_or(0),
            "categories": storage.get("categories").cloned().unwrap_or_else(|| json!([])),
        },
        "health": {
            "recentCrashCount": recent_crashes,
            "frontendErrors": clean_fe_errors,
        },
    });

    let avail_mib = report["storage"]["availableBytes"].as_u64().unwrap_or(0) / (1024 * 1024);
    let summary = format!(
        "Keyboard Buddy v{VERSION} ({iso_ts})\nPlatform: {} {} (build {}, kernel {}, board {} {})\nIBus: service={}, engine={}, ping={} (inSync={}), dropin={}, core={}, sock={}, addr={}\nProbes: hidraw={}, audio={} (muted={:?}, pw={}, pulse={}), freeDisk={} MiB\nRime: enabled={}, deployed={}, repo={}, schema={}, shuangpin={} ({}), addons={}\nVoice: mode={}, ready={}, offlineReady={} ({}), Swipe: enabled={} (pads={}, touch={})\nAppearance: preset={}, theme={}, floating={}\nHealth: crashes={}, feErrors={}",
        report["platform"]["osId"].as_str().unwrap_or("linux"),
        report["platform"]["osVersionId"].as_str().unwrap_or("-"),
        report["platform"]["osBuildId"].as_str().unwrap_or("-"),
        report["platform"]["kernel"].as_str().unwrap_or("-"),
        report["platform"]["boardVendor"].as_str().unwrap_or("-"),
        report["platform"]["boardName"].as_str().unwrap_or("-"),
        report["ibus"]["systemdService"].as_str().unwrap_or("-"),
        report["ibus"]["currentEngine"].as_str().unwrap_or("-"),
        daemon_snap.reachable,
        binary_in_sync,
        dropin,
        core_bin,
        sock_ready,
        ibus_addr_ok,
        hidraw_probe.status,
        report["probes"]["audio"]["defaultSourceKind"].as_str().unwrap_or("none"),
        report["probes"]["audio"]["defaultSourceMuted"].as_bool(),
        report["probes"]["audio"]["pipewireSocket"].as_bool().unwrap_or(false),
        report["probes"]["audio"]["pulseSocket"].as_bool().unwrap_or(false),
        avail_mib,
        enabled,
        deployed,
        active_repo,
        active_schema,
        sp_enabled,
        sp_scheme,
        addons.len(),
        eff_v_mode,
        voice_ready,
        offline_ready,
        report["features"]["voice"]["offlineFormat"].as_str().unwrap_or("none"),
        report["features"]["swipe"]["enabled"].as_bool().unwrap_or(false),
        report["features"]["swipe"]["padsEnabled"].as_bool().unwrap_or(false),
        report["features"]["swipe"]["touchEnabled"].as_bool().unwrap_or(true),
        layout_preset,
        theme_id,
        app_floating,
        recent_crashes,
        report["health"]["frontendErrors"].as_array().map(Vec::len).unwrap_or(0),
    );

    (report, summary)
}

pub fn export_diagnostic_report(
    paths: &KBPaths,
    plugin_dir: &Path,
    frontend_errors: &[Value],
) -> Result<Value, String> {
    export_diagnostic_report_with(paths, plugin_dir, frontend_errors, None, None)
}

pub fn export_diagnostic_report_with(
    paths: &KBPaths,
    plugin_dir: &Path,
    frontend_errors: &[Value],
    frontend_probe: Option<&Value>,
    live_daemon: Option<&DaemonLiveSnapshot>,
) -> Result<Value, String> {
    let (mut report, summary) = build_whitelisted_diagnostic_report_with(
        paths,
        plugin_dir,
        frontend_errors,
        frontend_probe,
        live_daemon,
    );
    let (_, slug) = utc_iso_and_slug();
    let file_name = format!("keyboard-buddy-diag-{slug}.json");
    let payload = serialize_report_within_ceiling(&mut report)?;
    let out_path = save_user_download_anchored(paths, "diagnostics", &file_name, &payload, 0o600)
        .map_err(|e| format!("Failed to save diagnostic report safely: {e}"))?;

    // Return display path masked to ~/Downloads/... so UI never leaks full OS username
    let display_path = if out_path.starts_with(&paths.home) {
        format!("~/{}", out_path.strip_prefix(&paths.home).unwrap().to_string_lossy())
    } else {
        out_path.file_name().unwrap_or_default().to_string_lossy().into_owned()
    };
    Ok(json!({
        "ok": true,
        "fileName": file_name,
        "displayPath": display_path,
        "sizeBytes": payload.len(),
        "summaryText": summary,
        "feedbackEmail": FEEDBACK_EMAIL,
        "issueUrl": FEEDBACK_ISSUE_URL,
        "report": report,
    }))
}

fn html_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            use std::fmt::Write as _;
            let _ = write!(&mut out, "%{b:02X}");
        }
    }
    out
}

pub fn render_diag_pickup_html(file_name: &str, dl_href: &str, summary: &str, zh: bool) -> String {
    let title = if zh { "Keyboard Buddy 隐私诊断包" } else { "Keyboard Buddy Diagnostic Bundle" };
    let note = if zh {
        "严格零输入内容白名单：仅含版本与功能配置状态、IBus/音频/手柄探针、存储指标与经启发式脱敏的插件异常摘要；绝不含任何击键、候选词、个人短语、语音录音/转写文本、API 密钥或设备序列号。"
    } else {
        "Strict zero-input-content whitelist: includes plugin version, feature flags, IBus/audio/controller probes, storage metrics, and heuristically redacted plugin error summaries. Zero keystrokes, candidates, custom phrases, voice audio/transcripts, API keys, or serials."
    };
    let dl_label = if zh { "⬇ 下载诊断 JSON 文件" } else { "⬇ Download Diagnostic JSON" };
    let copy_label = if zh { "复制摘要文本" } else { "Copy Summary" };
    let copy_email_label = if zh { "复制反馈邮箱" } else { "Copy Email" };
    let copied_label = if zh { "✓ 已复制" } else { "✓ Copied" };
    let mail_label = if zh { "发送反馈邮件" } else { "Send Feedback Email" };
    let issue_label = if zh { "提交 GitHub Issue" } else { "Open GitHub Issue" };

    let subject = url_encode(&format!("[KeyboardBuddy] Diagnostic Report ({file_name})"));
    let body = url_encode(&format!("{summary}\n\n(Please attach {file_name} if downloaded.)"));
    let mailto = format!("mailto:{FEEDBACK_EMAIL}?subject={subject}&body={body}");

    format!(
        r#"<!doctype html><html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title_esc}</title>
<style>
body{{margin:0;padding:18px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0d131c;color:#e6edf5}}
.card{{max-width:540px;margin:0 auto;background:#151f2e;border:1px solid rgba(125,211,252,.22);border-radius:14px;padding:18px;box-shadow:0 14px 36px rgba(0,0,0,.45)}}
h1{{font-size:18px;margin:0 0 8px;color:#7dd3fc}}
p{{font-size:13px;line-height:1.5;color:#9fb2c8;margin:0 0 14px}}
pre{{background:#0a0f17;border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:12px;font-size:12px;line-height:1.45;overflow-x:auto;white-space:pre-wrap;word-break:break-word;color:#cbd5e1}}
.btns{{display:grid;gap:10px;margin-top:14px}}
.row{{display:flex;gap:8px;align-items:center}}
.row .grow{{flex:1;min-width:0}}
a.btn,button.btn{{display:block;width:100%;box-sizing:border-box;text-align:center;text-decoration:none;padding:12px 14px;border-radius:10px;font-weight:600;font-size:14px;border:1px solid rgba(255,255,255,.14);cursor:pointer;background:#1e293b;color:#f8fafc}}
a.primary{{background:#0284c7;border-color:#38bdf8;color:#fff}}
textarea.kb-clip-fallback{{position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none}}
</style></head><body><div class="card">
<h1>{title_esc}</h1><p>{note_esc}</p>
<pre id="sum">{sum_esc}</pre>
<span id="fb-email" style="display:none">{email_esc}</span>
<textarea id="kb-clip-ta" class="kb-clip-fallback" readonly aria-hidden="true" tabindex="-1"></textarea>
<div class="btns">
<a class="btn primary" href="{dl_href_esc}" download="{fname_esc}">{dl_label_esc}</a>
<button class="btn" type="button" data-orig="{copy_label_esc}" onclick="kbCopyText('sum',this)">{copy_label_esc}</button>
<div class="row">
<a class="btn grow" href="{mailto_esc}">{mail_label_esc} ({email_esc})</a>
<button class="btn" style="width:auto;white-space:nowrap" type="button" data-orig="{copy_email_esc}" onclick="kbCopyText('fb-email',this)">{copy_email_esc}</button>
</div>
<a class="btn" href="{issue_esc}" target="_blank" rel="noopener">{issue_label_esc}</a>
</div></div>
<script>
function kbCopyText(srcId, btn) {{
  var el = document.getElementById(srcId);
  var text = el ? (el.textContent || el.innerText || '') : '';
  var orig = btn.getAttribute('data-orig') || btn.textContent;
  var done = function() {{
    btn.textContent = '{copied_esc}';
    setTimeout(function() {{ btn.textContent = orig; }}, 2000);
  }};
  var ta = document.getElementById('kb-clip-ta') || document.createElement('textarea');
  var dynamic = !ta.parentNode;
  ta.value = text;
  if (dynamic) {{
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
  }}
  ta.focus();
  ta.select();
  if (ta.setSelectionRange) ta.setSelectionRange(0, text.length);
  var ok = false;
  try {{ ok = document.execCommand('copy'); }} catch (_e) {{ ok = false; }}
  if (dynamic && ta.parentNode) document.body.removeChild(ta);
  if (ok) {{ done(); return; }}
  if (navigator.clipboard && navigator.clipboard.writeText) {{
    navigator.clipboard.writeText(text).then(done).catch(function() {{}});
  }}
}}
</script>
</body></html>"#,
        lang = if zh { "zh-CN" } else { "en" },
        title_esc = html_escape(title),
        note_esc = html_escape(note),
        sum_esc = html_escape(summary),
        dl_href_esc = html_escape(dl_href),
        fname_esc = html_escape(file_name),
        dl_label_esc = html_escape(dl_label),
        copy_label_esc = html_escape(copy_label),
        copy_email_esc = html_escape(copy_email_label),
        copied_esc = html_escape(copied_label),
        mailto_esc = html_escape(&mailto),
        mail_label_esc = html_escape(mail_label),
        email_esc = html_escape(FEEDBACK_EMAIL),
        issue_esc = html_escape(FEEDBACK_ISSUE_URL),
        issue_label_esc = html_escape(issue_label),
    )
}

struct DiagWakePipe {
    read_fd: RawFd,
    write_fd: RawFd,
}

impl DiagWakePipe {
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
}

impl Drop for DiagWakePipe {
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

fn write_diag_http_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    extra_headers: &str,
    send_body: bool,
    body: &[u8],
) {
    let hdr = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n{extra_headers}\r\n",
        body.len()
    );
    let _ = stream.write_all(hdr.as_bytes());
    if send_body && !body.is_empty() {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn handle_diag_http_client(
    mut stream: TcpStream,
    page_path: &str,
    json_path: &str,
    alt_json_path: &str,
    file_name: &str,
    html_bytes: &[u8],
    json_bytes: &[u8],
) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(DIAG_HTTP_READ_TIMEOUT_MS)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(4)));
    let mut buf = [0u8; 4096];
    let Ok(n) = stream.read(&mut buf) else {
        return;
    };
    if n == 0 {
        return;
    }
    let req = String::from_utf8_lossy(&buf[..n]);
    let first = req.lines().next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("").split('?').next().unwrap_or("");

    if method != "GET" && method != "HEAD" {
        write_diag_http_response(
            &mut stream,
            "405 Method Not Allowed",
            "text/plain; charset=utf-8",
            "Allow: GET, HEAD\r\n",
            true,
            b"Method Not Allowed",
        );
        return;
    }
    let send_body = method == "GET";
    let page_slash = format!("{page_path}/");

    if raw_path == "/favicon.ico" {
        write_diag_http_response(
            &mut stream,
            "204 No Content",
            "text/plain; charset=utf-8",
            "",
            false,
            b"",
        );
    } else if raw_path == page_path || raw_path == page_slash {
        write_diag_http_response(
            &mut stream,
            "200 OK",
            "text/html; charset=utf-8",
            "",
            send_body,
            html_bytes,
        );
    } else if raw_path == json_path || raw_path == alt_json_path {
        let disp = format!("Content-Disposition: attachment; filename=\"{file_name}\"\r\n");
        write_diag_http_response(
            &mut stream,
            "200 OK",
            "application/json; charset=utf-8",
            &disp,
            send_body,
            json_bytes,
        );
    } else {
        write_diag_http_response(
            &mut stream,
            "404 Not Found",
            "text/plain; charset=utf-8",
            "",
            send_body,
            b"Not Found",
        );
    }
}

struct ActiveDiagShare {
    stop: Arc<AtomicBool>,
    listener_closed: Arc<AtomicBool>,
    active_conns: Arc<AtomicUsize>,
    wake: Option<Arc<DiagWakePipe>>,
    port: u16,
    lan_ip: String,
    url: String,
    page_path: String,
    candidates: Vec<LanIpv4Candidate>,
    file_name: String,
    locale: String,
    expires_at: Instant,
    ttl_secs: u64,
    handle: Option<JoinHandle<()>>,
}

impl ActiveDiagShare {
    fn signal_stop_nonblocking(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(w) = self.wake.as_ref() {
            w.notify();
        } else {
            let _ = TcpStream::connect_timeout(
                &std::net::SocketAddr::from(([127, 0, 0, 1], self.port)),
                Duration::from_millis(15),
            );
        }
        if let Some(h) = self.handle.take() {
            // Reap background accept thread asynchronously so the CoreDaemon single-threaded
            // input event loop NEVER stalls on `JoinHandle::join()`!
            let _ = thread::spawn(move || {
                let _ = h.join();
            });
        }
    }
}

impl Drop for ActiveDiagShare {
    fn drop(&mut self) {
        self.signal_stop_nonblocking();
    }
}

pub struct DiagnosticShareManager {
    generation: AtomicU64,
    inner: Mutex<Option<ActiveDiagShare>>,
}

impl Default for DiagnosticShareManager {
    fn default() -> Self {
        Self::new()
    }
}

impl DiagnosticShareManager {
    pub fn new() -> Self {
        Self {
            generation: AtomicU64::new(0),
            inner: Mutex::new(None),
        }
    }

    pub fn stop(&self) -> Value {
        self.generation.fetch_add(1, Ordering::SeqCst);
        let mut old_opt = match self.inner.lock() {
            Ok(mut guard) => guard.take(),
            Err(_) => return json!({"ok": false, "active": false, "status": "error", "error": "Share lock poisoned"}),
        };
        if let Some(mut old) = old_opt.take() {
            let closed_flag = Arc::clone(&old.listener_closed);
            let conns_flag = Arc::clone(&old.active_conns);
            old.signal_stop_nonblocking();
            // Brief bounded spin/yield (<= 25ms) so listener_closed settles immediately via WakePipe
            let wait_until = Instant::now() + Duration::from_millis(25);
            while !closed_flag.load(Ordering::Acquire) && Instant::now() < wait_until {
                thread::sleep(Duration::from_millis(1));
            }
            let listener_done = closed_flag.load(Ordering::Acquire);
            let in_flight = conns_flag.load(Ordering::Acquire);
            let stopping = !listener_done || in_flight > 0;
            return json!({
                "ok": true,
                "active": !listener_done,
                "stopping": stopping,
                "status": if stopping { "stopping" } else { "stopped" },
                "lanIp": "",
                "candidates": [],
                "url": "",
                "port": 0,
                "fileName": "",
                "ttlSeconds": DEFAULT_DIAG_SHARE_TTL_SECS,
                "remainingSeconds": 0,
                "feedbackEmail": FEEDBACK_EMAIL,
                "issueUrl": FEEDBACK_ISSUE_URL,
            });
        }
        self.status()
    }

    pub fn status(&self) -> Value {
        let Ok(mut guard) = self.inner.lock() else {
            return json!({"ok": false, "active": false, "status": "error"});
        };
        if let Some(active) = guard.as_ref() {
            let now = Instant::now();
            if now < active.expires_at && !active.stop.load(Ordering::SeqCst) {
                let rem = active.expires_at.saturating_duration_since(now).as_secs();
                let cand_json: Vec<Value> = active
                    .candidates
                    .iter()
                    .map(|c| c.to_json(active.port, &active.page_path))
                    .collect();
                return json!({
                    "ok": true,
                    "active": true,
                    "stopping": false,
                    "status": "active",
                    "lanIp": active.lan_ip,
                    "candidates": cand_json,
                    "locale": active.locale,
                    "url": active.url,
                    "port": active.port,
                    "fileName": active.file_name,
                    "ttlSeconds": active.ttl_secs,
                    "remainingSeconds": rem,
                    "feedbackEmail": FEEDBACK_EMAIL,
                    "issueUrl": FEEDBACK_ISSUE_URL,
                });
            }
        }
        if let Some(mut expired) = guard.take() {
            expired.signal_stop_nonblocking();
        }
        json!({
            "ok": true,
            "active": false,
            "stopping": false,
            "status": "stopped",
            "lanIp": "",
            "candidates": [],
            "url": "",
            "port": 0,
            "fileName": "",
            "ttlSeconds": DEFAULT_DIAG_SHARE_TTL_SECS,
            "remainingSeconds": 0,
            "feedbackEmail": FEEDBACK_EMAIL,
            "issueUrl": FEEDBACK_ISSUE_URL,
        })
    }

    pub fn start(
        &self,
        paths: &KBPaths,
        plugin_dir: &Path,
        frontend_errors: &[Value],
        locale: &str,
        local_only: bool,
        ttl_secs: u64,
    ) -> Value {
        self.start_with_context(paths, plugin_dir, frontend_errors, None, None, locale, local_only, ttl_secs)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start_with_context(
        &self,
        paths: &KBPaths,
        plugin_dir: &Path,
        frontend_errors: &[Value],
        frontend_probe: Option<&Value>,
        live_daemon: Option<&DaemonLiveSnapshot>,
        locale: &str,
        local_only: bool,
        ttl_secs: u64,
    ) -> Value {
        let my_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        // Signal any previous share to retire immediately without holding lock across collection
        if let Ok(mut guard) = self.inner.lock()
            && let Some(mut prev) = guard.take()
        {
            prev.signal_stop_nonblocking();
        }

        let ttl = ttl_secs.clamp(30, 1800);
        let export = match export_diagnostic_report_with(
            paths,
            plugin_dir,
            frontend_errors,
            frontend_probe,
            live_daemon,
        ) {
            Ok(v) => v,
            Err(e) => return json!({"ok": false, "active": false, "status": "error", "error": e}),
        };
        let file_name = export["fileName"]
            .as_str()
            .unwrap_or("keyboard-buddy-diag.json")
            .to_string();
        let summary = export["summaryText"].as_str().unwrap_or("").to_string();
        let mut report_clone = export["report"].clone();
        let json_bytes = serialize_report_within_ceiling(&mut report_clone).unwrap_or_default();

        let candidates: Vec<LanIpv4Candidate> = if local_only {
            vec![LanIpv4Candidate {
                iface: "lo".to_string(),
                ip: Ipv4Addr::LOCALHOST,
                score: 255,
                kind: "loopback",
            }]
        } else {
            enumerate_lan_ipv4_candidates()
        };

        let Some(primary) = candidates.first() else {
            return json!({
                "ok": false,
                "active": false,
                "status": "no_lan",
                "error": "No active LAN Wi-Fi/Ethernet IPv4 interface detected; saved diagnostic report locally to ~/Downloads",
                "displayPath": export["displayPath"],
                "fileName": file_name,
                "summaryText": summary,
            });
        };
        let host = primary.ip.to_string();

        let bind_addr = if local_only { "127.0.0.1:0" } else { "0.0.0.0:0" };
        let listener = match TcpListener::bind(bind_addr) {
            Ok(l) => l,
            Err(e) => {
                return json!({"ok": false, "active": false, "status": "error", "error": format!("Bind failed: {e}")});
            }
        };
        let port = match listener.local_addr() {
            Ok(a) => a.port(),
            Err(e) => return json!({"ok": false, "active": false, "status": "error", "error": e.to_string()}),
        };
        let _ = listener.set_nonblocking(true);

        let token = random_hex_128();
        let page_path = format!("/d/{token}");
        let json_path = format!("/d/{token}/{file_name}");
        let alt_json_path = format!("/d/{token}/report.json");
        let norm_locale = if locale.trim().to_ascii_lowercase().starts_with("en") {
            "en".to_string()
        } else {
            "zh-cn".to_string()
        };
        let zh = norm_locale == "zh-cn";
        let html_bytes = render_diag_pickup_html(&file_name, &json_path, &summary, zh).into_bytes();
        let url = format!("http://{host}:{port}{page_path}");

        let stop = Arc::new(AtomicBool::new(false));
        let listener_closed = Arc::new(AtomicBool::new(false));
        let active_conns = Arc::new(AtomicUsize::new(0));
        let wake = DiagWakePipe::new().map(Arc::new);

        let stop_bg = Arc::clone(&stop);
        let closed_bg = Arc::clone(&listener_closed);
        let conns_bg = Arc::clone(&active_conns);
        let wake_bg = wake.clone();
        let expires_at = Instant::now() + Duration::from_secs(ttl);
        let html_arc = Arc::new(html_bytes);
        let json_arc = Arc::new(json_bytes);
        let page_path_arc = Arc::new(page_path.clone());
        let json_path_arc = Arc::new(json_path);
        let alt_json_arc = Arc::new(alt_json_path);
        let fname_arc = Arc::new(file_name.clone());

        let handle = thread::spawn(move || {
            let listen_fd = listener.as_raw_fd();
            let wake_fd = wake_bg.as_ref().map(|w| w.read_fd).unwrap_or(-1);
            let mut workers: Vec<JoinHandle<()>> = Vec::new();

            while !stop_bg.load(Ordering::Acquire) && Instant::now() < expires_at {
                workers.retain(|h| !h.is_finished());
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if stop_bg.load(Ordering::Acquire) {
                            break;
                        }
                        let prev = conns_bg.fetch_add(1, Ordering::AcqRel);
                        if prev >= MAX_DIAG_CONCURRENT_CONNS {
                            conns_bg.fetch_sub(1, Ordering::AcqRel);
                            write_diag_http_response(
                                &mut stream,
                                "503 Service Unavailable",
                                "text/plain; charset=utf-8",
                                "",
                                true,
                                b"Busy",
                            );
                            continue;
                        }
                        let c_conns = Arc::clone(&conns_bg);
                        let p_page = Arc::clone(&page_path_arc);
                        let p_json = Arc::clone(&json_path_arc);
                        let p_alt = Arc::clone(&alt_json_arc);
                        let p_fname = Arc::clone(&fname_arc);
                        let p_html = Arc::clone(&html_arc);
                        let p_body = Arc::clone(&json_arc);
                        workers.push(thread::spawn(move || {
                            handle_diag_http_client(
                                stream,
                                &p_page,
                                &p_json,
                                &p_alt,
                                &p_fname,
                                &p_html,
                                &p_body,
                            );
                            c_conns.fetch_sub(1, Ordering::AcqRel);
                        }));
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        let rem_ms = expires_at
                            .saturating_duration_since(Instant::now())
                            .as_millis()
                            .min(200) as i32;
                        if wake_fd >= 0 {
                            let mut pfds = [
                                libc::pollfd {
                                    fd: listen_fd,
                                    events: libc::POLLIN,
                                    revents: 0,
                                },
                                libc::pollfd {
                                    fd: wake_fd,
                                    events: libc::POLLIN,
                                    revents: 0,
                                },
                            ];
                            let _ = unsafe { libc::poll(pfds.as_mut_ptr(), 2, rem_ms.max(1)) };
                        } else {
                            thread::sleep(Duration::from_millis(25));
                        }
                    }
                    Err(_) => break,
                }
            }
            stop_bg.store(true, Ordering::Release);
            drop(listener);
            closed_bg.store(true, Ordering::Release);
            for w in workers {
                let _ = w.join();
            }
        });

        let mut candidate = ActiveDiagShare {
            stop,
            listener_closed,
            active_conns,
            wake,
            port,
            lan_ip: host,
            url,
            page_path,
            candidates,
            file_name,
            locale: norm_locale,
            expires_at,
            ttl_secs: ttl,
            handle: Some(handle),
        };

        if let Ok(mut guard) = self.inner.lock() {
            if self.generation.load(Ordering::SeqCst) != my_gen {
                candidate.signal_stop_nonblocking();
                return self.status();
            }
            if let Some(mut prev) = guard.take() {
                prev.signal_stop_nonblocking();
            }
            *guard = Some(candidate);
        }

        let mut st = self.status();
        if let Some(obj) = st.as_object_mut() {
            obj.insert("displayPath".into(), export["displayPath"].clone());
            obj.insert("summaryText".into(), json!(summary));
        }
        st
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn utf8_multibyte_cjk_and_emoji_truncation_never_panics_and_redacts_substrings() {
        // B3 / D1 regression: byte 180 lands directly inside the 60th 3-byte '中' (1 + 59*3 = 178..181)
        let cjk_bomb = format!("a{}", "中".repeat(60));
        assert_eq!(cjk_bomb.len(), 181);
        assert!(!cjk_bomb.is_char_boundary(180));
        let redacted_cjk = redact_sensitive_text(&cjk_bomb);
        assert!(redacted_cjk.len() <= 180);
        assert_eq!(redacted_cjk, format!("a{}", "中".repeat(59)));

        // 4-byte emoji boundary check: 2 + 45 * 4 = 182 (byte 180 is mid-emoji 178..182)
        let emoji_bomb = format!("ab{}", "🚀".repeat(45));
        assert!(!emoji_bomb.is_char_boundary(180));
        let redacted_emoji = redact_sensitive_text(&emoji_bomb);
        assert!(redacted_emoji.len() <= 180);
        assert_eq!(redacted_emoji, format!("ab{}", "🚀".repeat(44)));

        // Substring redaction inside quotes, parentheses, brackets, and key=value pairs
        let dirty = concat!(
            " Err('https://admin:pwd@100.64.0.42:18080/v1?token=abc') ",
            "[wss://asr.tail99.ts.net:8443/stream] ",
            "open(\"/home/deckuser/.local/share/keyboard-buddy/voice-secret.json\") ",
            "uuid={550e8400-e29b-41d4-a716-446655440000} ",
            "mac=[AA:BB:CC:DD:EE:FF] pw=bluez_input.11_22_33_44_55_66.0 ",
            "peer=(192.168.50.12:39871) kernel=6.11.5-valve1 ",
            "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret ",
            "apiKey=\"sk-LIVE-987654321\""
        );
        let clean = redact_sensitive_text_with_limit(dirty, 500);
        for leaked in [
            "100.64.0.42",
            "18080",
            "tail99.ts.net",
            "/home/deckuser",
            "voice-secret.json",
            "550e8400-e29b-41d4",
            "AA:BB:CC:DD:EE:FF",
            "11_22_33_44_55_66",
            "192.168.50.12",
            "39871",
            "eyJhbGciOiJIUzI1NiJ9",
            "sk-LIVE-987654321",
        ] {
            assert!(
                !clean.contains(leaked),
                "Substring redaction missed '{leaked}' in '{clean}'"
            );
        }
        // Kernel version 6.11.5-valve1 MUST NOT be falsely redacted as an IPv4 address!
        assert!(clean.contains("kernel=6.11.5-valve1"), "clean={clean}");
    }

    #[test]
    fn diagnostic_report_aligns_layout_preset_theme_id_bundles_voice_0600_and_http_copy() {
        let tmp = std::env::temp_dir().join(format!("kb-diag-test-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        let paths = KBPaths {
            uid: unsafe { libc::getuid() },
            home: tmp.join("home"),
            data_dir: tmp.join("home/.local/share/keyboard-buddy"),
        };
        let plugin_dir = tmp.join("plugin");
        fs::create_dir_all(&paths.data_dir).unwrap();
        fs::create_dir_all(paths.rime_user_dir()).unwrap();
        fs::create_dir_all(&plugin_dir).unwrap();

        // Seed state with real `layoutPreset` / `themeId`, stale receipt vs real payload, and secret data
        fs::write(
            paths.state_file(),
            serde_json::to_vec(&json!({
                "enabled": true,
                "activeRepoId": "rime-ice",
                "activeSchema": "double_pinyin_flypy",
                "mirrorPrefix": "https://private-mirror.example.com",
                "appearance": {
                    "enabled": true,
                    "floating": true,
                    "compactLayout": true,
                    "layoutPreset": "phone-compact",
                    "themeId": "kb-slate-glass",
                    "widthPct": 54,
                    "keyHeightPx": 42,
                },
                "voice": {
                    "enabled": true,
                    "provider": "openai_compat",
                    "baseUrl": "http://100.64.0.42:18080/v1",
                    "apiKey": "sk-SUPER-SECRET-INLINE-9999",
                }
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            paths.voice_secret_file(),
            r#"{"apiKey":"sk-TOP-SECRET-GATEWAY-KEY-12345"}"#,
        )
        .unwrap();
        fs::write(
            paths.custom_phrase_file(),
            "我的私人密码短语\tmimaduanyu\t100000\n",
        )
        .unwrap();

        // Bundle 1: swipe-en-lexicon has real en.json payload WITHOUT .installed.json -> installed MUST be true!
        let en_dir = paths.bundles_dir().join("swipe-en-lexicon");
        fs::create_dir_all(&en_dir).unwrap();
        fs::write(en_dir.join("en.json"), r#"{"entries":[["deck",1]]}"#).unwrap();

        // Bundle 2: swipe-ctc-encoder has stale .installed.json WITHOUT libkb_swipe_ctc.so -> installed MUST be false!
        let ctc_dir = paths.bundles_dir().join("swipe-ctc-encoder");
        fs::create_dir_all(&ctc_dir).unwrap();
        fs::write(ctc_dir.join(".installed.json"), r#"{"version":"v1","sha256":"abcd"}"#).unwrap();

        let fe_errs = vec![json!({
            "at": 1700000000u64,
            "source": "https://100.64.0.42:18080/plugins/keyboard-buddy/index.js",
            "message": format!("Failed 'https://100.64.0.42:18080/v1' with sk-LEAKED-KEY at (/home/deckuser/secret.txt) {}", "中".repeat(70))
        })];
        let fe_probe = json!({
            "deckyVersion": "3.1.2",
            "steamUiWindowCount": 2,
            "vkmReachable": true,
            "oskDomPresent": true,
            "oskStandardRowsFound": true,
            "oskRowCount": 5,
            "passiveFocusContract": {"tested": true, "ok": true, "missing": []},
            "trackpadPipelineContract": {"tested": true, "ok": true, "missing": []},
            "safetyFuse": {"tripped": false, "reason": "/home/deckuser/should-redact"},
            "softTriggerListeners": 1,
            "activeSwipeBindings": 1,
        });

        let exported =
            export_diagnostic_report_with(&paths, &plugin_dir, &fe_errs, Some(&fe_probe), None)
                .unwrap();
        let serialized = serde_json::to_string(&exported).unwrap();

        for forbidden in [
            "sk-SUPER-SECRET",
            "sk-TOP-SECRET",
            "sk-LEAKED-KEY",
            "我的私人密码短语",
            "mimaduanyu",
            "100.64.0.42",
            "private-mirror.example.com",
            "/home/deckuser",
        ] {
            assert!(
                !serialized.contains(forbidden),
                "Privacy violation: leaked '{forbidden}' in diagnostic output: {serialized}"
            );
        }

        // Verify D2/H06 parity: layoutPreset, themeId, inferred online voice mode, payload-based bundle state, storage.categories
        assert_eq!(
            exported["report"]["features"]["appearance"]["layoutPreset"].as_str(),
            Some("phone-compact")
        );
        assert_eq!(
            exported["report"]["features"]["appearance"]["themeId"].as_str(),
            Some("kb-slate-glass")
        );
        assert_eq!(
            exported["report"]["features"]["voice"]["hasApiKey"].as_bool(),
            Some(true)
        );
        assert_eq!(
            exported["report"]["features"]["voice"]["mode"].as_str(),
            Some("online")
        );
        assert_eq!(
            exported["report"]["assets"]["swipeEnLexicon"]["installed"].as_bool(),
            Some(true)
        );
        assert_eq!(
            exported["report"]["assets"]["swipeCtcEncoder"]["installed"].as_bool(),
            Some(false)
        );
        assert_eq!(
            exported["report"]["assets"]["swipeCtcEncoder"]["staleReceipt"].as_bool(),
            Some(true)
        );
        assert!(
            exported["report"]["storage"]["categories"]
                .as_array()
                .map(|a| a.len() >= 8)
                .unwrap_or(false)
        );
        assert!(exported["sizeBytes"].as_u64().unwrap() <= (MAX_DIAGNOSTIC_REPORT_BYTES as u64));

        // Verify anchored 0o600 permissions on saved diagnostic file
        let fname = exported["fileName"].as_str().unwrap();
        let disk_file = paths.home.join("Downloads").join(fname);
        assert!(disk_file.is_file());
        let mode = fs::symlink_metadata(&disk_file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "Diagnostic file must be saved with 0o600 permissions");

        // Verify empty apiKey in voice-secret.json reports hasApiKey == false
        fs::write(paths.voice_secret_file(), r#"{"apiKey":"   "}"#).unwrap();
        let (rep_empty_key, _) = build_whitelisted_diagnostic_report(&paths, &plugin_dir, &[]);
        assert_eq!(rep_empty_key["features"]["voice"]["hasApiKey"].as_bool(), Some(false));
        assert_eq!(rep_empty_key["features"]["voice"]["mode"].as_str(), Some("local"));

        // Verify local read-only QR share pickup page: <textarea> execCommand('copy'), 405 on POST, & JSON download
        let mgr = DiagnosticShareManager::new();
        let started = mgr.start_with_context(
            &paths,
            &plugin_dir,
            &fe_errs,
            Some(&fe_probe),
            None,
            "zh-cn",
            true,
            120,
        );
        assert_eq!(started["ok"].as_bool(), Some(true), "started={started}");
        assert_eq!(started["active"].as_bool(), Some(true));
        let url = started["url"].as_str().unwrap();
        let share_fname = started["fileName"].as_str().unwrap();
        let rest = url.strip_prefix("http://127.0.0.1:").unwrap();
        let (port_s, page_p) = rest.split_once('/').unwrap();
        let port: u16 = port_s.parse().unwrap();

        let mut c1 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(c1, "GET /{page_p} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut r1 = String::new();
        c1.read_to_string(&mut r1).unwrap();
        assert!(r1.contains("HTTP/1.1 200 OK") && r1.contains(FEEDBACK_EMAIL));
        assert!(r1.contains("document.execCommand('copy')") && r1.contains("<textarea"));

        // Non-GET/HEAD MUST return 405 Method Not Allowed
        let mut c_post = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(c_post, "POST /{page_p} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\n\r\n").unwrap();
        let mut r_post = String::new();
        c_post.read_to_string(&mut r_post).unwrap();
        assert!(r_post.contains("HTTP/1.1 405 Method Not Allowed"), "r_post={r_post}");

        let mut c2 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(c2, "GET /{page_p}/{share_fname} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut r2 = String::new();
        c2.read_to_string(&mut r2).unwrap();
        assert!(r2.contains("Content-Disposition: attachment") && r2.contains("strict-whitelist"));

        let stopped = mgr.stop();
        assert_eq!(stopped["ok"].as_bool(), Some(true));
        assert_eq!(stopped["active"].as_bool(), Some(false));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn audio_source_classifier_never_leaks_bluetooth_mac_or_device_names() {
        assert_eq!(
            classify_audio_source_kind("bluez_input.AA_BB_CC_DD_EE_FF.0"),
            "bluetooth"
        );
        assert_eq!(
            classify_audio_source_kind("alsa_output.pci-0000_04_00.5.analog-stereo.monitor"),
            "monitor_loopback"
        );
        assert_eq!(
            classify_audio_source_kind("alsa_input.usb-Blue_Microphones_Yeti-00.mono-fallback"),
            "usb"
        );
        assert_eq!(
            classify_audio_source_kind("alsa_input.pci-0000_04_00.5-platform-acp5x_mach.0.HiFi__Mic1__source"),
            "internal"
        );
        assert_eq!(classify_audio_source_kind(""), "none");
    }

    #[test]
    fn rejects_symlinked_downloads_enforces_40kib_ceiling_and_serves_concurrent_http_clients() {
        use std::os::unix::fs::{PermissionsExt, symlink};

        let tmp = std::env::temp_dir().join(format!("kb-diag-hardening-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let paths = KBPaths {
            uid: unsafe { libc::getuid() },
            home: tmp.join("home"),
            data_dir: tmp.join("data"),
        };
        let plugin_dir = tmp.join("plugin");
        fs::create_dir_all(&paths.home).unwrap();
        fs::create_dir_all(&paths.data_dir).unwrap();
        fs::create_dir_all(plugin_dir.join("config")).unwrap();

        // H07/D5: Symlink ~/Downloads -> evil_dir MUST be rejected by O_NOFOLLOW anchored open!
        let evil_dir = tmp.join("evil-redirect");
        fs::create_dir_all(&evil_dir).unwrap();
        symlink(&evil_dir, paths.home.join("Downloads")).unwrap();

        // L2: Stuff 20 maximum-length multi-byte error entries + 80 repos to push raw report size pressure
        let mut repos_state = serde_json::Map::new();
        for i in 0..80 {
            repos_state.insert(
                format!("rime-repo-pack-{i:02}-with-extra-long-diagnostic-identifier"),
                json!({"installedAt": 1700000000 + i}),
            );
        }
        fs::write(paths.data_dir.join("repos-state.json"), Value::Object(repos_state).to_string()).unwrap();

        let heavy_errs: Vec<Value> = (0..20)
            .map(|i| {
                json!({
                    "at": 1700000000u64 + i,
                    "source": format!("plugin.subsystem.{i}.{}", "甲".repeat(20)),
                    "message": format!("Diagnostic stress message #{i}: {}", "诊断边界测试".repeat(35)),
                })
            })
            .collect();

        let exported =
            export_diagnostic_report_with(&paths, &plugin_dir, &heavy_errs, None, None).unwrap();
        assert_eq!(exported["ok"].as_bool(), Some(true));
        let size_bytes = exported["sizeBytes"].as_u64().unwrap() as usize;
        assert!(
            size_bytes <= MAX_DIAGNOSTIC_REPORT_BYTES,
            "Report size {size_bytes} exceeded 40 KiB ceiling"
        );

        // Evil symlink target MUST have 0 files, and fallback data_dir/diagnostics file MUST be 0o600
        assert_eq!(
            fs::read_dir(&evil_dir).unwrap().count(),
            0,
            "Anchored openat(O_NOFOLLOW) must never write through a symlinked ~/Downloads directory"
        );
        let fname = exported["fileName"].as_str().unwrap();
        let fallback_file = paths.data_dir.join("diagnostics").join(fname);
        assert!(fallback_file.is_file(), "Must fall back to anchored data_dir/diagnostics");
        let fmode = fs::symlink_metadata(&fallback_file).unwrap().permissions().mode() & 0o777;
        assert_eq!(fmode, 0o600);

        // H09/D3: Slow half-open connections MUST NOT block concurrent download or WakePipe stop
        let mgr = DiagnosticShareManager::new();
        let started = mgr.start_with_context(
            &paths,
            &plugin_dir,
            &heavy_errs[..2],
            None,
            None,
            "en",
            true,
            120,
        );
        let url = started["url"].as_str().unwrap();
        let share_fname = started["fileName"].as_str().unwrap();
        let rest = url.strip_prefix("http://127.0.0.1:").unwrap();
        let (port_s, page_p) = rest.split_once('/').unwrap();
        let port: u16 = port_s.parse().unwrap();

        // Hold 2 slow clients without sending 


        let mut slow1 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let mut slow2 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(slow1, "GET /{page_p} HTTP/1.1
").unwrap();
        write!(slow2, "GET /{page_p} HTTP/1.1
").unwrap();
        thread::sleep(Duration::from_millis(25));

        // Concurrent 3rd client MUST still complete immediately without waiting for slow1/slow2's 1.2s read timeout!
        let t0 = Instant::now();
        let mut fast = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(fast, "GET /{page_p}/{share_fname} HTTP/1.1
Host: 127.0.0.1

").unwrap();
        let mut fast_resp = String::new();
        fast.read_to_string(&mut fast_resp).unwrap();
        assert!(fast_resp.contains("HTTP/1.1 200 OK"));
        assert!(
            t0.elapsed() < Duration::from_millis(500),
            "Concurrent HTTP client blocked behind slow connections: {:?}",
            t0.elapsed()
        );

        // Stop while slow1/slow2 are still connected MUST return non-blocking via WakePipe (< 120ms)!
        let stop_t0 = Instant::now();
        let stop_res = mgr.stop();
        assert_eq!(stop_res["ok"].as_bool(), Some(true));
        assert!(
            stop_t0.elapsed() < Duration::from_millis(150),
            "DiagnosticShareManager::stop blocked for {:?}",
            stop_t0.elapsed()
        );

        drop(slow1);
        drop(slow2);
        let _ = fs::remove_dir_all(&tmp);
    }
}
