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
    KBPaths, PROTOCOL_VERSION, VERSION, binary_identity_for_path, write_bytes_anchored_in_dir,
    format_user_display_path, load_state, read_recent_crashes_for_paths,
    save_user_download_anchored_no_overwrite_with_euid,
};
use crate::storage::compute_storage_usage;
use crate::trigger::probe_neptune_hidraw;
use crate::updater::random_hex_128;
use crate::voice::{VoiceDiagnosticMetadata, is_offline_voice_bundle_ready};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::ffi::CString;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::os::fd::{AsRawFd, FromRawFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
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

fn now_unix_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

fn utc_iso_and_slug() -> (String, String) {
    static FILE_SEQ: AtomicU64 = AtomicU64::new(0);
    let dur = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let now = dur.as_secs() as i64;
    let millis = dur.subsec_millis();
    let seq = (FILE_SEQ.fetch_add(1, Ordering::Relaxed) % 1000) as u32;
    let pid = unsafe { libc::getpid() }.unsigned_abs();
    let rand_tail = &random_hex_128()[..8];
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
        format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.{millis:03}Z"),
        format!("{y:04}{m:02}{d:02}-{hh:02}{mm:02}{ss:02}-{millis:03}-p{pid}-{seq:03}-{rand_tail}"),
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

fn consume_url_span(url_start: &str) -> usize {
    let scheme_len = ["https://", "http://", "wss://", "ws://"]
        .iter()
        .find(|&&p| starts_with_ignore_ascii_case(url_start, p))
        .map(|p| p.len())
        .unwrap_or(0);
    let after_scheme = &url_start[scheme_len..];
    // Allow RFC 3986 IPv6 literal brackets inside authority: `https://[2001:db8::1]:8443/private/path`
    let mut in_ipv6_host = after_scheme.starts_with('[');
    for (off, ch) in after_scheme.char_indices() {
        if in_ipv6_host {
            if ch == ']' {
                in_ipv6_host = false;
            } else if ch.is_whitespace() || matches!(ch, '"' | '\'' | '<' | '>') {
                return scheme_len + off;
            }
            continue;
        }
        if is_token_delimiter(ch) {
            return scheme_len + off;
        }
    }
    url_start.len()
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
            let span = consume_url_span(rest);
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

fn consume_quoted_or_token_value(after_assign: &str) -> usize {
    // B-04: Strictly iterative scanner (zero recursion!) consuming optional auth-scheme prefixes
    // (`Bearer` / `Basic` / `Token`, capped at 4 prefix hops) followed by the secret token/quoted value,
    // so pathological inputs like `"Authorization: " + "Bearer ".repeat(100_000)` never grow the stack!
    let mut cursor = 0usize;
    let mut consumed_any = false;

    for _hop in 0..5 {
        let rest = &after_assign[cursor..];
        let mut ws = 0usize;
        for (off, ch) in rest.char_indices() {
            if ch.is_whitespace() {
                ws = off + ch.len_utf8();
            } else {
                break;
            }
        }
        let trimmed = &rest[ws..];
        if trimmed.is_empty() {
            break;
        }
        let first = trimmed.as_bytes()[0];
        if first == b'"' || first == b'\'' {
            let quote_ch = first as char;
            let inner = &trimmed[1..];
            let mut escaped = false;
            for (off, ch) in inner.char_indices() {
                if escaped {
                    escaped = false;
                    continue;
                }
                if ch == '\\' {
                    escaped = true;
                    continue;
                }
                if ch == quote_ch {
                    return cursor + ws + 1 + off + 1;
                }
            }
            return after_assign.len();
        }

        let mut tok_len = 0usize;
        for (off, ch) in trimmed.char_indices() {
            if is_token_delimiter(ch) || ch == '&' {
                break;
            }
            tok_len = off + ch.len_utf8();
        }
        if tok_len == 0 {
            break;
        }
        cursor += ws + tok_len;
        consumed_any = true;

        let word = &trimmed[..tok_len];
        let is_scheme = word.eq_ignore_ascii_case("bearer")
            || word.eq_ignore_ascii_case("basic")
            || word.eq_ignore_ascii_case("token");
        if !is_scheme || cursor >= after_assign.len() {
            break;
        }
    }

    // If input had >5 chained auth-scheme words, consume remaining contiguous scheme words + 1 final value iteratively
    while cursor < after_assign.len() {
        let rest = &after_assign[cursor..];
        let ws: usize = rest
            .char_indices()
            .take_while(|(_, c)| c.is_whitespace())
            .last()
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        if ws == 0 {
            break;
        }
        let trimmed = &rest[ws..];
        let tok_len: usize = trimmed
            .char_indices()
            .take_while(|(_, c)| !is_token_delimiter(*c) && *c != '&')
            .last()
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        if tok_len == 0 {
            break;
        }
        cursor += ws + tok_len;
        let word = &trimmed[..tok_len];
        if !(word.eq_ignore_ascii_case("bearer")
            || word.eq_ignore_ascii_case("basic")
            || word.eq_ignore_ascii_case("token"))
        {
            break;
        }
    }

    if consumed_any { cursor } else { 0 }
}

fn redact_secrets_pass(input: &str) -> String {
    // Longer & multi-word keys MUST come before shorter suffixes (e.g. "api key" before "key")
    const SECRET_KEYS: &[&str] = &[
        "authorization",
        "access_token",
        "access token",
        "refresh_token",
        "refresh token",
        "client_secret",
        "client secret",
        "private_key",
        "private key",
        "secret_key",
        "secret key",
        "session_token",
        "session token",
        "bearer_token",
        "bearer token",
        "auth_token",
        "auth token",
        "x-api-key",
        "api_key",
        "api-key",
        "api key",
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
            if after_kw.starts_with(char::is_whitespace) {
                let consumed = consume_quoted_or_token_value(after_kw);
                if consumed > 0 {
                    out.push_str("<redacted>");
                    i += 6 + consumed;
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
                    break;
                } else if ch.is_whitespace() || ch == '"' || ch == '\'' {
                    k = off + ch.len_utf8();
                } else {
                    break;
                }
            }
            if saw_assign && k <= after_key.len() {
                let consumed = consume_quoted_or_token_value(&after_key[k..]);
                if consumed > 0 {
                    out.push_str("<redacted>");
                    i += key_kw.len() + k + consumed;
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

        // Unbracketed IPv6 address literal (e.g. `2001:db8::1`, `fe80::1ff:fe23:4567:890a`)
        if (bytes[i].is_ascii_hexdigit() || (bytes[i] == b':' && i + 1 < bytes.len() && bytes[i + 1] == b':'))
            && (i == 0 || (!bytes[i - 1].is_ascii_alphanumeric() && bytes[i - 1] != b':'))
        {
            let mut j = i;
            let mut colon_count = 0usize;
            let mut has_double_colon = false;
            while j < bytes.len() && (bytes[j].is_ascii_hexdigit() || bytes[j] == b':') {
                if bytes[j] == b':' {
                    colon_count += 1;
                    if j + 1 < bytes.len() && bytes[j + 1] == b':' {
                        has_double_colon = true;
                    }
                }
                j += 1;
            }
            if (colon_count >= 3 || (has_double_colon && colon_count >= 2))
                && (j - i) >= 4
                && input[i..j].parse::<std::net::Ipv6Addr>().is_ok()
            {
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

/// Non-blocking Unix domain socket connect with deadline returning exact kernel `io::Result`.
pub(crate) fn connect_unix_nonblocking_result(
    sock_path: &Path,
    deadline: Instant,
) -> std::io::Result<UnixStream> {
    let bytes = sock_path.as_os_str().as_bytes();
    let mut sun: libc::sockaddr_un = unsafe { std::mem::zeroed() };
    sun.sun_family = libc::AF_UNIX as libc::sa_family_t;
    if bytes.is_empty() || bytes.len() >= sun.sun_path.len() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "invalid unix socket path",
        ));
    }
    for (idx, &b) in bytes.iter().enumerate() {
        sun.sun_path[idx] = b as libc::c_char;
    }
    let fd = unsafe {
        libc::socket(
            libc::AF_UNIX,
            libc::SOCK_STREAM | libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC,
            0,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let addr_len = (std::mem::size_of::<libc::sa_family_t>() + bytes.len() + 1) as libc::socklen_t;
    let rc = unsafe {
        libc::connect(
            fd,
            &sun as *const libc::sockaddr_un as *const libc::sockaddr,
            addr_len,
        )
    };
    if rc != 0 {
        let io_err = std::io::Error::last_os_error();
        let err = io_err.raw_os_error().unwrap_or(0);
        if err != libc::EINPROGRESS && err != libc::EAGAIN {
            unsafe {
                libc::close(fd);
            }
            return Err(io_err);
        }
        let rem = deadline.saturating_duration_since(Instant::now()).as_millis() as i32;
        if rem <= 0 {
            unsafe {
                libc::close(fd);
            }
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "unix connect deadline exceeded",
            ));
        }
        let mut pfd = libc::pollfd {
            fd,
            events: libc::POLLOUT,
            revents: 0,
        };
        let prc = unsafe { libc::poll(&mut pfd, 1, rem) };
        if prc == 0 {
            unsafe {
                libc::close(fd);
            }
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "unix connect poll timed out",
            ));
        }
        if prc < 0 {
            let e = std::io::Error::last_os_error();
            unsafe {
                libc::close(fd);
            }
            return Err(e);
        }
        let mut so_err: libc::c_int = 0;
        let mut opt_len = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
        let g_rc = unsafe {
            libc::getsockopt(
                fd,
                libc::SOL_SOCKET,
                libc::SO_ERROR,
                &mut so_err as *mut libc::c_int as *mut libc::c_void,
                &mut opt_len,
            )
        };
        if g_rc != 0 {
            let e = std::io::Error::last_os_error();
            unsafe {
                libc::close(fd);
            }
            return Err(e);
        }
        if so_err != 0 {
            unsafe {
                libc::close(fd);
            }
            return Err(std::io::Error::from_raw_os_error(so_err));
        }
        if (pfd.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL)) != 0 {
            unsafe {
                libc::close(fd);
            }
            return Err(std::io::Error::new(
                std::io::ErrorKind::ConnectionRefused,
                "unix connect peer hung up",
            ));
        }
    }
    Ok(unsafe { UnixStream::from_raw_fd(fd) })
}

/// Short-timeout Unix socket `ping` probe used ONLY outside `CoreDaemon` (e.g. `--maintenance` CLI).
pub(crate) fn connect_unix_nonblocking_deadline(sock_path: &Path, deadline: Instant) -> Option<UnixStream> {
    connect_unix_nonblocking_result(sock_path, deadline).ok()
}

pub(crate) fn unix_roundtrip_line_deadline(
    stream: &mut UnixStream,
    req: &[u8],
    deadline: Instant,
    max_bytes: usize,
) -> Option<String> {
    let fd = stream.as_raw_fd();
    let mut written = 0usize;
    while written < req.len() {
        let rem = deadline.saturating_duration_since(Instant::now()).as_millis() as i32;
        if rem <= 0 {
            return None;
        }
        match stream.write(&req[written..]) {
            Ok(0) => return None,
            Ok(n) => written += n,
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                let mut pfd = libc::pollfd {
                    fd,
                    events: libc::POLLOUT,
                    revents: 0,
                };
                if unsafe { libc::poll(&mut pfd, 1, rem) } <= 0 {
                    return None;
                }
            }
            Err(_) => return None,
        }
    }

    let mut out = Vec::with_capacity(512);
    let mut chunk = [0u8; 1024];
    while out.len() < max_bytes {
        if let Some(nl) = out.iter().position(|&b| b == b'\n') {
            return Some(String::from_utf8_lossy(&out[..nl]).into_owned());
        }
        let rem = deadline.saturating_duration_since(Instant::now()).as_millis() as i32;
        if rem <= 0 {
            return None;
        }
        let mut pfd = libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        };
        let prc = unsafe { libc::poll(&mut pfd, 1, rem) };
        if prc <= 0 {
            return None;
        }
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => out.extend_from_slice(&chunk[..n]),
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => continue,
            Err(_) => return None,
        }
    }
    out.iter()
        .position(|&b| b == b'\n')
        .map(|nl| String::from_utf8_lossy(&out[..nl]).into_owned())
}

fn probe_daemon_via_ipc_socket(paths: &KBPaths) -> DaemonLiveSnapshot {
    let sock_path = paths.ibus_socket_file();
    let Ok(meta) = fs::symlink_metadata(&sock_path) else {
        return DaemonLiveSnapshot::unreachable();
    };
    if (meta.mode() & libc::S_IFMT) != libc::S_IFSOCK {
        return DaemonLiveSnapshot::unreachable();
    }
    let deadline = Instant::now() + Duration::from_millis(350);
    let Some(mut stream) = connect_unix_nonblocking_deadline(&sock_path, deadline) else {
        return DaemonLiveSnapshot::unreachable();
    };
    let Some(line) = unix_roundtrip_line_deadline(&mut stream, b"{\"action\":\"ping\"}\n", deadline, 16384) else {
        return DaemonLiveSnapshot::unreachable();
    };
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
        "rime-wanxiang-gram" => {
            is_real_dir_non_symlink(&dir)
                && is_regular_non_symlink(&dir.join("wanxiang-lts-zh-hans.gram"))
                && is_real_dir_non_symlink(&dir.join("licenses"))
                && is_regular_non_symlink(&dir.join("licenses/CC-BY-4.0.txt"))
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

const ALLOWED_FUSE_SCOPES: &[&str] = &[
    "reconcileAll",
    "forwardPadClick",
    "syntheticTriggerEdge",
    "vkmInterceptor",
    "navTreePatch",
    "passiveFocus",
    "trackpadHook",
    "softTrigger",
    "domObserver",
    "imeChrome",
    "floatingGeom",
    "guard",
];

const ALLOWED_DIAG_ERR_CATEGORIES: &[&str] = &[
    "Error",
    "TypeError",
    "ReferenceError",
    "RangeError",
    "SyntaxError",
    "URIError",
    "EvalError",
    "DOMException",
    "AbortError",
    "TimeoutError",
    "NetworkError",
    "SecurityError",
    "PluginError",
];

const ALLOWED_DIAG_ERR_CODES: &[&str] = &[
    "RUNTIME_FAULT",
    "CONTRACT_MISMATCH",
    "EACCES",
    "EPERM",
    "ENOSPC",
    "ENOENT",
    "EEXIST",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "EPIPE",
    "EADDRINUSE",
    "EINVAL",
    "EROFS",
    "EBUSY",
    "ELOOP",
    "EXDEV",
    "TIMEOUT",
    "VERIFY_FAILED",
    "MANIFEST_ERROR",
    "DISK_FULL",
    "PERMISSION_DENIED",
    "IPC_ERROR",
    "IBUS_SERVICE_ERROR",
    "NETWORK_ERROR",
    "UNSUPPORTED",
    "UNSTRUCTURED_DROPPED",
    "HTTP_400",
    "HTTP_401",
    "HTTP_403",
    "HTTP_404",
    "HTTP_408",
    "HTTP_429",
    "HTTP_500",
    "HTTP_502",
    "HTTP_503",
    "HTTP_504",
];

const ALLOWED_DIAG_FRAME_SYMBOLS: &[&str] = &[
    "bundle",
    "reconcileAll",
    "OskAppearanceController.reconcileAll",
    "OskAppearanceController",
    "InputCoordinator.decode",
    "InputCoordinator.commit",
    "InputCoordinator.run",
    "InputCoordinator",
    "VoiceController",
    "LanInputController",
    "SpaceCursorController",
    "UpdatePanel",
    "DiagnosticsPanel",
    "StorageUsagePanel",
    "LicensesPage",
    "ManagerPage",
];

const ALLOWED_FE_SOURCE_PREFIXES: &[&str] = &[
    "window.error",
    "window.unhandledrejection",
    "updater.",
    "storage.",
    "diag.",
    "voice.",
    "swipe.",
    "lexicon.",
    "appearance.",
    "lan.",
    "cursor.",
    "osk.",
    "plugin",
];

/// B-04: Enforces a strict finite whitelist on `frontendProbe.safetyFuse.reason`.
/// Rejects ANY arbitrary `Error.message` or free text so user phrases/transcripts can never leak.
pub fn validate_structured_safety_fuse_reason(tripped: bool, raw: &str) -> String {
    if !tripped {
        return String::new();
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "[KB_FUSE] guard:PluginError:RUNTIME_FAULT".to_string();
    }
    if let Some(body) = trimmed.strip_prefix("[KB_FUSE] ") {
        let parts: Vec<&str> = body.split(':').collect();
        if parts.len() == 3
            && ALLOWED_FUSE_SCOPES.contains(&parts[0])
            && ALLOWED_DIAG_ERR_CATEGORIES.contains(&parts[1])
            && ALLOWED_DIAG_ERR_CODES.contains(&parts[2])
        {
            return format!("[KB_FUSE] {}:{}:{}", parts[0], parts[1], parts[2]);
        }
    }
    "[KB_FUSE] guard:PluginError:RUNTIME_FAULT".to_string()
}

/// B-04: Enforces a strict finite whitelist on `frontendErrors` (`source` and `message`).
/// Any non-conforming or free-text payload is replaced with a fixed enumerated marker.
pub fn validate_structured_frontend_error(raw_source: &str, raw_message: &str) -> Option<(String, String)> {
    let trimmed_msg = raw_message.trim();
    if trimmed_msg.is_empty() {
        return None;
    }
    let clean_src = {
        let s = raw_source.trim();
        let valid_chars = !s.is_empty()
            && s.len() <= 40
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
        let allowed_prefix = ALLOWED_FE_SOURCE_PREFIXES
            .iter()
            .any(|pref| s == *pref || (pref.ends_with('.') && s.starts_with(pref)) || (*pref == "plugin" && s.starts_with("plugin.")));
        if valid_chars && allowed_prefix {
            s.to_string()
        } else {
            "plugin.external".to_string()
        }
    };

    if let Some(rest) = trimmed_msg.strip_prefix("[KB_ERR] ") {
        let (cat_code, opt_frame) = match rest.split_once(" (") {
            Some((cc, tail)) => (cc, tail.strip_suffix(')')),
            None => (rest, Some("")),
        };
        if let (Some((cat, code)), Some(frame_raw)) = (cat_code.split_once(':'), opt_frame)
            && ALLOWED_DIAG_ERR_CATEGORIES.contains(&cat)
            && ALLOWED_DIAG_ERR_CODES.contains(&code)
        {
            if frame_raw.is_empty() {
                return Some((clean_src, format!("[KB_ERR] {cat}:{code}")));
            }
            if let Some((sym, loc)) = frame_raw.split_once('@')
                && let Some((line_s, col_s)) = loc.split_once(':')
                && !line_s.is_empty()
                && line_s.len() <= 6
                && line_s.bytes().all(|b| b.is_ascii_digit())
                && !col_s.is_empty()
                && col_s.len() <= 6
                && col_s.bytes().all(|b| b.is_ascii_digit())
            {
                let safe_sym = if ALLOWED_DIAG_FRAME_SYMBOLS.contains(&sym) {
                    sym
                } else {
                    "bundle"
                };
                return Some((clean_src, format!("[KB_ERR] {cat}:{code} ({safe_sym}@{line_s}:{col_s})")));
            }
            return Some((clean_src, format!("[KB_ERR] {cat}:{code}")));
        }
    }

    Some((clean_src, "[KB_ERR] PluginError:UNSTRUCTURED_DROPPED".to_string()))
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
        .map(|r| validate_structured_safety_fuse_reason(fuse_tripped, r))
        .unwrap_or_else(|| validate_structured_safety_fuse_reason(fuse_tripped, ""));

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

    // Step 3: Drop bulky optional arrays / sections progressively to strictly uphold <= 40 KiB guarantee
    if let Some(assets) = report.get_mut("assets").and_then(Value::as_object_mut) {
        assets.insert("installedRepos".into(), json!([]));
    }
    bytes = serde_json::to_vec(report).map_err(|e| e.to_string())?;
    if bytes.len() <= MAX_DIAGNOSTIC_REPORT_BYTES {
        return Ok(bytes);
    }
    if let Some(storage) = report.get_mut("storage").and_then(Value::as_object_mut) {
        storage.insert("categories".into(), json!([]));
        storage.insert("categoriesTruncated".into(), json!(true));
    }
    bytes = serde_json::to_vec(report).map_err(|e| e.to_string())?;
    if bytes.len() <= MAX_DIAGNOSTIC_REPORT_BYTES {
        return Ok(bytes);
    }
    if let Some(probes) = report.get_mut("probes").and_then(Value::as_object_mut) {
        probes.insert("frontend".into(), Value::Null);
    }
    bytes = serde_json::to_vec(report).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_DIAGNOSTIC_REPORT_BYTES {
        return Err(format!(
            "Diagnostic report size {} bytes exceeded {} byte ceiling even after compaction",
            bytes.len(),
            MAX_DIAGNOSTIC_REPORT_BYTES
        ));
    }
    Ok(bytes)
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
    let plugin_binary_present = plugin_ident.is_some();
    let expected_fp = plugin_ident
        .as_ref()
        .map(|(_, fp)| fp.as_str())
        .unwrap_or("");
    let expected_size = plugin_ident.as_ref().map(|(sz, _)| *sz).unwrap_or(0);

    let daemon_snap = match live_daemon {
        Some(snap) => snap.clone(),
        None => probe_daemon_via_ipc_socket(paths),
    };

    // H-02: Authoritative baseline is strictly the current plugin's `bin/keyboard-buddy-core`.
    // When missing, report `false` (unverified / out-of-sync) rather than self-comparing a deployed copy!
    let deployed_in_sync = match (&plugin_ident, &deployed_ident) {
        (Some((_, p_fp)), Some((_, d_fp))) => !p_fp.is_empty() && p_fp == d_fp,
        _ => false,
    };
    let daemon_in_sync = plugin_binary_present
        && daemon_snap.reachable
        && daemon_snap.version == VERSION
        && daemon_snap.protocol_version == PROTOCOL_VERSION
        && !daemon_snap.build_fingerprint.is_empty()
        && !expected_fp.is_empty()
        && daemon_snap.build_fingerprint == expected_fp;
    let binary_in_sync = plugin_binary_present
        && deployed_in_sync
        && (!daemon_snap.reachable || daemon_in_sync);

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

    // B-02: Zero-hotword voice metadata probe — NEVER opens `custom_phrase.txt` or `.dict.yaml`,
    // rejects symlinked `voice-secret.json` BEFORE opening, and unifies `hasApiKey`, `mode`, `ready`.
    let v_meta = VoiceDiagnosticMetadata::from_state_and_paths(paths, &st);
    let has_valid_api_key = v_meta.has_api_key;
    let offline_ready = v_meta.offline_ready;
    let eff_v_mode = v_meta.mode;
    let voice_ready = v_meta.engine_ready;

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
    let recent_crashes = read_recent_crashes_for_paths(paths).len();

    let mut clean_fe_errors = Vec::new();
    for item in frontend_errors.iter().take(20) {
        let raw_src = item.get("source").and_then(Value::as_str).unwrap_or("plugin");
        let raw_msg = item.get("message").and_then(Value::as_str).unwrap_or("");
        let at = item.get("at").and_then(Value::as_u64).unwrap_or(0);
        if let Some((src, msg)) = validate_structured_frontend_error(raw_src, raw_msg) {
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
            "pluginBinaryPresent": plugin_binary_present,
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
                "enabled": v_meta.enabled,
                "ready": voice_ready,
                "mode": eff_v_mode,
                "provider": v_meta.provider,
                "hasApiKey": has_valid_api_key,
                "offlineReady": offline_ready,
                "offlineFormat": if has_ort { "ort-mmap" } else if has_onnx { "onnx" } else { "none" },
                "devRecordingEnabled": v_meta.dev_recording_enabled,
            },
            "appearance": app_summary,
        },
        "assets": {
            "librimeSoReady": is_regular_non_symlink(&paths.librime_so()),
            "installedRepos": installed_repos,
            "swipeEnLexicon": inspect_bundle_status(paths, "swipe-en-lexicon"),
            "swipeCtcEncoder": inspect_bundle_status(paths, "swipe-ctc-encoder"),
            "voiceZhOffline": inspect_bundle_status(paths, "voice-zh-offline"),
            "rimeWanxiangGram": inspect_bundle_status(paths, "rime-wanxiang-gram"),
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
    let payload = serialize_report_within_ceiling(&mut report)?;
    let euid = unsafe { libc::geteuid() };
    let mut file_name = String::new();
    let mut saved_path_res = Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "Diagnostic filename collision",
    ));
    for _ in 0..5 {
        let (_, slug) = utc_iso_and_slug();
        let cand_name = format!("keyboard-buddy-diag-{slug}.json");
        match save_user_download_anchored_no_overwrite_with_euid(
            paths,
            "diagnostics",
            &cand_name,
            &payload,
            0o600,
            euid,
        ) {
            Ok(p) => {
                file_name = cand_name;
                saved_path_res = Ok(p);
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => {
                saved_path_res = Err(e);
                break;
            }
        }
    }
    let out_path = saved_path_res
        .map_err(|e| format!("Failed to save diagnostic report safely: {e}"))?;

    let display_path = format_user_display_path(paths, &out_path);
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

pub const DIAG_CLOUD_GATEWAY_URL: &str = "https://diag.192168233.xyz";
const DIAG_UPLOAD_TIMEOUT_SECS: u64 = 14;
const MAX_DIAG_GATEWAY_RESP_BYTES: usize = 4096;
pub const VALID_KB_DIAG_CATEGORIES: [&str; 7] = [
    "general",
    "ime",
    "swipe",
    "voice",
    "appearance",
    "lan",
    "storage",
];

pub fn normalize_kb_diag_category(raw: &str) -> &'static str {
    let cleaned = raw.trim().to_ascii_lowercase();
    for cand in VALID_KB_DIAG_CATEGORIES {
        if cleaned == cand {
            return cand;
        }
    }
    "general"
}

fn sha256_hex_bytes(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Solves a lightweight 12-bit SHA-256 prefix puzzle (`000` hex = ~4096 hashes, < 1 ms).
pub fn solve_diag_pow_12bit(prefix: &str) -> String {
    let mut counter: u64 = 0;
    loop {
        let nonce = format!("{counter:x}");
        let mut hasher = Sha256::new();
        hasher.update(prefix.as_bytes());
        hasher.update(nonce.as_bytes());
        let digest = hasher.finalize();
        if digest[0] == 0 && (digest[1] & 0xf0) == 0 {
            return nonce;
        }
        counter = counter.wrapping_add(1);
    }
}

pub fn sanitize_diag_gateway_error(raw: &str) -> String {
    let mut cleaned = raw
        .replace(DIAG_CLOUD_GATEWAY_URL, "cloud-gateway")
        .replace("diag.192168233.xyz", "cloud-gateway")
        .replace("192168233.xyz", "cloud-gateway");
    cleaned = truncate_utf8_bytes(&cleaned, 180).trim().to_string();
    cleaned
}

pub trait DiagnosticCloudTransport: Send + Sync {
    fn post_json(
        &self,
        path: &str,
        body: &[u8],
        headers: &[(&str, &str)],
        timeout: Duration,
    ) -> Result<Vec<u8>, String>;
}

pub struct CurlDiagnosticTransport {
    scratch_dir: PathBuf,
}

impl CurlDiagnosticTransport {
    pub fn new(scratch_dir: PathBuf) -> Self {
        Self { scratch_dir }
    }
}

struct TempDiagUploadGuard(PathBuf);
impl Drop for TempDiagUploadGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

impl DiagnosticCloudTransport for CurlDiagnosticTransport {
    fn post_json(
        &self,
        path: &str,
        body: &[u8],
        headers: &[(&str, &str)],
        timeout: Duration,
    ) -> Result<Vec<u8>, String> {
        fs::create_dir_all(&self.scratch_dir)
            .map_err(|e| format!("Failed to prepare diagnostic scratch directory: {e}"))?;
        let token = &random_hex_128()[..16];
        let tmp_path = self.scratch_dir.join(format!(".kb-diag-upload-{token}.tmp"));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp_path)
            .map_err(|e| format!("Failed to stage diagnostic upload payload: {e}"))?;
        let guard = TempDiagUploadGuard(tmp_path.clone());
        file.write_all(body)
            .and_then(|_| file.flush())
            .map_err(|e| format!("Failed to write diagnostic upload payload: {e}"))?;
        drop(file);

        let secs = timeout.as_secs().max(2).to_string();
        let conn = timeout.as_secs().clamp(2, 4).to_string();
        let url = format!("{DIAG_CLOUD_GATEWAY_URL}{path}");
        let mut cmd = Command::new("curl");
        cmd.args([
            "--fail",
            "--silent",
            "--show-error",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--connect-timeout",
            &conn,
            "--max-time",
            &secs,
            "--max-filesize",
            &MAX_DIAG_GATEWAY_RESP_BYTES.to_string(),
            "--user-agent",
            &format!("keyboard-buddy/{VERSION}"),
            "--header",
            "Content-Type: application/json; charset=utf-8",
        ]);
        for (k, v) in headers {
            cmd.arg("--header").arg(format!("{k}: {v}"));
        }
        cmd.arg("--data-binary")
            .arg(format!("@{}", tmp_path.display()))
            .arg(&url)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to invoke curl for diagnostic upload: {e}"))?;
        let deadline = Instant::now() + timeout + Duration::from_secs(2);
        let status = loop {
            match child.try_wait() {
                Ok(Some(st)) => break st,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        drop(guard);
                        return Err("Diagnostic upload timed out".to_string());
                    }
                    thread::sleep(Duration::from_millis(20));
                }
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    drop(guard);
                    return Err(sanitize_diag_gateway_error(&e.to_string()));
                }
            }
        };

        let mut stdout_buf = Vec::with_capacity(512);
        if let Some(out) = child.stdout.take() {
            let _ = out
                .take((MAX_DIAG_GATEWAY_RESP_BYTES + 1) as u64)
                .read_to_end(&mut stdout_buf);
        }
        let mut stderr_buf = Vec::with_capacity(256);
        if let Some(err) = child.stderr.take() {
            let _ = err.take(1024).read_to_end(&mut stderr_buf);
        }
        drop(guard);

        if !status.success() {
            let err_str = String::from_utf8_lossy(&stderr_buf).trim().to_string();
            let msg = if err_str.is_empty() {
                format!("curl exited with {status}")
            } else {
                err_str
            };
            return Err(sanitize_diag_gateway_error(&msg));
        }
        if stdout_buf.len() > MAX_DIAG_GATEWAY_RESP_BYTES {
            return Err("Diagnostic upload response exceeded size ceiling".to_string());
        }
        Ok(stdout_buf)
    }
}

pub const DIAG_UPLOAD_TOKEN_FILENAME: &str = "diag-upload-token";

pub fn is_valid_uuid_v4(raw: &str) -> bool {
    let b = raw.as_bytes();
    if b.len() != 36 {
        return false;
    }
    for (idx, &ch) in b.iter().enumerate() {
        match idx {
            8 | 13 | 18 | 23 => {
                if ch != b'-' {
                    return false;
                }
            }
            14 => {
                if ch != b'4' {
                    return false;
                }
            }
            19 => {
                if !matches!(ch, b'8' | b'9' | b'a' | b'b' | b'A' | b'B') {
                    return false;
                }
            }
            _ => {
                if !ch.is_ascii_hexdigit() {
                    return false;
                }
            }
        }
    }
    true
}

fn generate_random_uuid_v4() -> String {
    let hex = random_hex_128();
    let mut bytes = [0u8; 16];
    for i in 0..16 {
        bytes[i] = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap_or(0);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3],
        bytes[4], bytes[5],
        bytes[6], bytes[7],
        bytes[8], bytes[9],
        bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15],
    )
}

/// Lazily reads or generates a local 0600 random UUID v4 token under `paths.data_dir`
/// used solely in the `X-KB-Diag-Token` upload request header (never inside report JSON).
pub fn get_or_create_diag_upload_token(paths: &KBPaths) -> Result<String, String> {
    if let Ok(meta) = fs::symlink_metadata(&paths.data_dir) {
        if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
            return Err("Unsafe data_dir for diagnostic upload token".to_string());
        }
    } else {
        fs::create_dir_all(&paths.data_dir)
            .map_err(|e| format!("Failed to create data_dir for diagnostic token: {e}"))?;
    }

    let token_path = paths.data_dir.join(DIAG_UPLOAD_TOKEN_FILENAME);
    if let Ok(meta) = fs::symlink_metadata(&token_path) {
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            return Err("Refusing symlink or non-regular diagnostic upload token file".to_string());
        }
        if meta.len() <= 128
            && let Ok(mut file) = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW)
                .open(&token_path)
        {
            let mut raw = String::new();
            if file.read_to_string(&mut raw).is_ok() {
                let trimmed = raw.trim().to_ascii_lowercase();
                if is_valid_uuid_v4(&trimmed) {
                    return Ok(trimmed);
                }
            }
        }
    }

    let fresh = generate_random_uuid_v4();
    let payload = format!("{fresh}
");
    write_bytes_anchored_in_dir(&paths.data_dir, DIAG_UPLOAD_TOKEN_FILENAME, payload.as_bytes(), 0o600)
        .map_err(|e| format!("Failed to persist diagnostic upload token: {e}"))?;
    Ok(fresh)
}

pub fn upload_diagnostic_payload_bytes(
    payload: &[u8],
    category: &str,
    transport: &dyn DiagnosticCloudTransport,
) -> Result<Value, String> {
    upload_diagnostic_payload_bytes_with_token(payload, category, None, transport)
}

pub fn upload_diagnostic_payload_bytes_with_token(
    payload: &[u8],
    category: &str,
    diag_token: Option<&str>,
    transport: &dyn DiagnosticCloudTransport,
) -> Result<Value, String> {
    let norm_cat = normalize_kb_diag_category(category);
    let body_sha = sha256_hex_bytes(payload);
    let nonce = solve_diag_pow_12bit(&format!("kb-diag-v1:{body_sha}:"));
    let mut headers: Vec<(&str, &str)> = vec![
        ("X-Diag-Plugin", "keyboard-buddy"),
        ("X-KB-Nonce", nonce.as_str()),
        ("X-KB-Category", norm_cat),
    ];
    if let Some(tok) = diag_token.map(str::trim).filter(|s| is_valid_uuid_v4(s)) {
        headers.push(("X-KB-Diag-Token", tok));
    }
    let raw_resp = transport
        .post_json(
            "/v1/diagnostics",
            payload,
            &headers,
            Duration::from_secs(DIAG_UPLOAD_TIMEOUT_SECS),
        )
        .map_err(|e| sanitize_diag_gateway_error(&e))?;
    let parsed: Value = serde_json::from_slice(&raw_resp)
        .map_err(|_| "Invalid response from diagnostic upload service".to_string())?;
    if parsed.get("ok").and_then(Value::as_bool) != Some(true) {
        let reason = parsed
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("upload_rejected");
        return Err(format!("Diagnostic upload failed ({reason})"));
    }
    let code = parsed
        .get("code")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Diagnostic upload response missing code".to_string())?;
    Ok(json!({
        "code": code,
        "category": norm_cat,
        "expiresAt": parsed.get("expires_at").and_then(Value::as_i64),
        "retentionDays": parsed.get("retention_days").and_then(Value::as_i64).unwrap_or(90),
        "deduped": parsed.get("deduped").and_then(Value::as_bool).unwrap_or(false),
    }))
}

pub fn upload_diagnostic_report_with(
    paths: &KBPaths,
    plugin_dir: &Path,
    category: &str,
    frontend_errors: &[Value],
    frontend_probe: Option<&Value>,
    live_daemon: Option<&DaemonLiveSnapshot>,
    transport: &dyn DiagnosticCloudTransport,
) -> Result<Value, String> {
    let (mut report, summary) = build_whitelisted_diagnostic_report_with(
        paths,
        plugin_dir,
        frontend_errors,
        frontend_probe,
        live_daemon,
    );
    let payload = serialize_report_within_ceiling(&mut report)?;
    let diag_token = get_or_create_diag_upload_token(paths)?;
    let uploaded = upload_diagnostic_payload_bytes_with_token(
        &payload,
        category,
        Some(diag_token.as_str()),
        transport,
    )?;
    Ok(json!({
        "ok": true,
        "code": uploaded["code"],
        "category": uploaded["category"],
        "expiresAt": uploaded["expiresAt"],
        "retentionDays": uploaded["retentionDays"],
        "deduped": uploaded["deduped"],
        "sizeBytes": payload.len(),
        "summaryText": summary,
        "feedbackEmail": FEEDBACK_EMAIL,
        "issueUrl": FEEDBACK_ISSUE_URL,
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
        "结构化白名单诊断摘要：包含插件与系统版本、外观/语音/滑行配置状态、IBus/音频/hidraw 只读探针、存储空间分类统计、离线包校验哈希及受控枚举异常码。采集过程不读取个人短语与词典正文、击键、候选词或语音录音；仅在本地校验在线语音密钥是否已配置有效并导出布尔就绪状态，绝不导出密钥内容或设备序列号。"
    } else {
        "Structured diagnostic bundle: includes plugin/OS versions, appearance/voice/swipe configuration flags, read-only IBus/audio/hidraw probes, storage & disk metrics, bundle hashes, and enumerated error codes. Does not read custom phrases, dictionary entries, keystrokes, candidates, or voice recordings; checks online voice key presence locally and exports only boolean readiness (never API key values or hardware serials)."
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

fn write_all_cancellable(
    stream: &mut TcpStream,
    stop: &AtomicBool,
    wake_fd: RawFd,
    deadline: Instant,
    mut buf: &[u8],
) -> bool {
    let _ = stream.set_nonblocking(true);
    let stream_fd = stream.as_raw_fd();
    while !buf.is_empty() {
        if stop.load(Ordering::Acquire) {
            return false;
        }
        let rem_ms = deadline
            .saturating_duration_since(Instant::now())
            .as_millis() as i32;
        if rem_ms <= 0 {
            return false;
        }
        match stream.write(buf) {
            Ok(0) => return false,
            Ok(n) => {
                buf = &buf[n..];
                continue;
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
            Err(_) => return false,
        }
        let prc = if wake_fd >= 0 {
            let mut pfds = [
                libc::pollfd {
                    fd: stream_fd,
                    events: libc::POLLOUT,
                    revents: 0,
                },
                libc::pollfd {
                    fd: wake_fd,
                    events: libc::POLLIN,
                    revents: 0,
                },
            ];
            unsafe { libc::poll(pfds.as_mut_ptr(), 2, rem_ms.min(250).max(1)) }
        } else {
            let mut pfd = libc::pollfd {
                fd: stream_fd,
                events: libc::POLLOUT,
                revents: 0,
            };
            unsafe { libc::poll(&mut pfd, 1, rem_ms.min(50).max(1)) }
        };
        if stop.load(Ordering::Acquire) {
            return false;
        }
        if prc < 0 {
            let err = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
            if err == libc::EINTR {
                continue;
            }
            return false;
        }
    }
    true
}

#[allow(clippy::too_many_arguments)]
fn write_diag_http_response(
    stream: &mut TcpStream,
    stop: &AtomicBool,
    wake_fd: RawFd,
    status: &str,
    content_type: &str,
    extra_headers: &str,
    send_body: bool,
    body: &[u8],
) {
    let deadline = Instant::now() + Duration::from_secs(4);
    let hdr = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n{extra_headers}\r\n",
        body.len()
    );
    if !write_all_cancellable(stream, stop, wake_fd, deadline, hdr.as_bytes()) {
        let _ = stream.shutdown(Shutdown::Both);
        return;
    }
    if send_body
        && !body.is_empty()
        && !write_all_cancellable(stream, stop, wake_fd, deadline, body)
    {
        let _ = stream.shutdown(Shutdown::Both);
        return;
    }
    let _ = stream.shutdown(Shutdown::Write);
}

fn read_http_request_headers_cancellable(
    stream: &mut TcpStream,
    stop: &AtomicBool,
    wake_fd: RawFd,
    timeout: Duration,
) -> Option<Vec<u8>> {
    let _ = stream.set_nonblocking(true);
    let stream_fd = stream.as_raw_fd();
    let deadline = Instant::now() + timeout;
    let mut buf = Vec::with_capacity(1024);
    let mut tmp = [0u8; 1024];

    while buf.len() < 4096 {
        if stop.load(Ordering::Acquire) {
            return None;
        }
        if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.windows(2).any(|w| w == b"\n\n") {
            return Some(buf);
        }
        let rem_ms = deadline
            .saturating_duration_since(Instant::now())
            .as_millis() as i32;
        if rem_ms <= 0 {
            return None;
        }
        let prc = if wake_fd >= 0 {
            let mut pfds = [
                libc::pollfd {
                    fd: stream_fd,
                    events: libc::POLLIN,
                    revents: 0,
                },
                libc::pollfd {
                    fd: wake_fd,
                    events: libc::POLLIN,
                    revents: 0,
                },
            ];
            unsafe { libc::poll(pfds.as_mut_ptr(), 2, rem_ms.min(250).max(1)) }
        } else {
            let mut pfd = libc::pollfd {
                fd: stream_fd,
                events: libc::POLLIN,
                revents: 0,
            };
            unsafe { libc::poll(&mut pfd, 1, rem_ms.min(50).max(1)) }
        };
        if stop.load(Ordering::Acquire) {
            return None;
        }
        if prc < 0 {
            let err = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
            if err == libc::EINTR {
                continue;
            }
            return None;
        }
        if prc == 0 {
            continue;
        }
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => {
                let take = n.min(4096 - buf.len());
                buf.extend_from_slice(&tmp[..take]);
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => continue,
            Err(_) => return None,
        }
    }

    if stop.load(Ordering::Acquire) {
        return None;
    }
    if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.windows(2).any(|w| w == b"\n\n") {
        Some(buf)
    } else {
        None
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_diag_http_client(
    mut stream: TcpStream,
    stop: &AtomicBool,
    wake_fd: RawFd,
    page_path: &str,
    json_path: &str,
    alt_json_path: &str,
    file_name: &str,
    html_bytes: &[u8],
    json_bytes: &[u8],
) {
    let _ = stream.set_nodelay(true);
    let Some(raw_hdr) = read_http_request_headers_cancellable(
        &mut stream,
        stop,
        wake_fd,
        Duration::from_millis(DIAG_HTTP_READ_TIMEOUT_MS),
    ) else {
        let _ = stream.shutdown(Shutdown::Both);
        return;
    };
    if stop.load(Ordering::Acquire) {
        let _ = stream.shutdown(Shutdown::Both);
        return;
    }

    let req = String::from_utf8_lossy(&raw_hdr);
    let first = req.lines().next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("").split('?').next().unwrap_or("");

    if method != "GET" && method != "HEAD" {
        write_diag_http_response(
            &mut stream,
            stop,
            wake_fd,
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

    if stop.load(Ordering::Acquire) {
        let _ = stream.shutdown(Shutdown::Both);
        return;
    }

    if raw_path == "/favicon.ico" {
        write_diag_http_response(
            &mut stream,
            stop,
            wake_fd,
            "204 No Content",
            "text/plain; charset=utf-8",
            "",
            false,
            b"",
        );
    } else if raw_path == page_path || raw_path == page_slash {
        write_diag_http_response(
            &mut stream,
            stop,
            wake_fd,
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
            stop,
            wake_fd,
            "200 OK",
            "application/json; charset=utf-8",
            &disp,
            send_body,
            json_bytes,
        );
    } else {
        write_diag_http_response(
            &mut stream,
            stop,
            wake_fd,
            "404 Not Found",
            "text/plain; charset=utf-8",
            "",
            send_body,
            b"Not Found",
        );
    }
}

struct ActiveDiagShare {
    session_id: u64,
    client_token: String,
    stop: Arc<AtomicBool>,
    listener_closed: Arc<AtomicBool>,
    accept_done: Arc<AtomicBool>,
    active_conns: Arc<AtomicUsize>,
    wake: Arc<DiagWakePipe>,
    port: u16,
    lan_ip: String,
    url: String,
    page_path: String,
    candidates: Vec<LanIpv4Candidate>,
    file_name: String,
    locale: String,
    local_only: bool,
    expires_at: Instant,
    expires_at_epoch_ms: u64,
    ttl_secs: u64,
    handle: Option<JoinHandle<()>>,
}

impl ActiveDiagShare {
    fn is_fully_closed(&self) -> bool {
        self.listener_closed.load(Ordering::Acquire)
            && self.accept_done.load(Ordering::Acquire)
            && self.active_conns.load(Ordering::Acquire) == 0
    }

    fn signal_stop_nonblocking(&mut self) {
        // M-01: Strictly 0 ms non-blocking 1-byte pipe write (`DiagWakePipe` is mandatory;
        // zero synchronous `TcpStream::connect_timeout` on the main event loop or under lock!).
        self.stop.store(true, Ordering::SeqCst);
        self.wake.notify();
        if let Some(h) = self.handle.take() {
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

#[derive(Clone)]
pub struct ShareStartTicket {
    pub generation: u64,
    pub session_id: u64,
    pub client_token: String,
    pub cancel: Arc<AtomicBool>,
    pub locale: String,
    pub local_only: bool,
    pub ttl_secs: u64,
    pub expires_at: Instant,
    pub expires_at_epoch_ms: u64,
    pub already_expired: bool,
}

impl ShareStartTicket {
    fn is_cancelled(&self, global_gen: &AtomicU64) -> bool {
        self.cancel.load(Ordering::Acquire) || global_gen.load(Ordering::SeqCst) != self.generation
    }
}

enum SharePhase {
    Stopped,
    Starting {
        generation: u64,
        client_token: String,
        cancel: Arc<AtomicBool>,
        locale: String,
        local_only: bool,
        ttl_secs: u64,
        expires_at_epoch_ms: u64,
    },
    Active {
        inst: ActiveDiagShare,
    },
    Stopping,
}

struct ShareSlotState {
    phase: SharePhase,
    retired: Vec<ActiveDiagShare>,
}

type ShareBarrierHookFn = Arc<dyn Fn(u64) + Send + Sync>;
type SharePrePublishHookFn = Arc<dyn Fn(u64, u16) + Send + Sync>;

pub struct DiagnosticShareManager {
    generation: AtomicU64,
    inner: Mutex<ShareSlotState>,
    collection_hook: Mutex<Option<ShareBarrierHookFn>>,
    pre_publish_hook: Mutex<Option<SharePrePublishHookFn>>,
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
            inner: Mutex::new(ShareSlotState {
                phase: SharePhase::Stopped,
                retired: Vec::new(),
            }),
            collection_hook: Mutex::new(None),
            pre_publish_hook: Mutex::new(None),
        }
    }

    pub fn set_collection_hook_for_test(&self, hook: Option<ShareBarrierHookFn>) {
        if let Ok(mut guard) = self.collection_hook.lock() {
            *guard = hook;
        }
    }

    pub fn set_pre_publish_hook_for_test(&self, hook: Option<SharePrePublishHookFn>) {
        if let Ok(mut guard) = self.pre_publish_hook.lock() {
            *guard = hook;
        }
    }

    pub fn active_connection_count(&self) -> usize {
        let Ok(guard) = self.inner.lock() else {
            return 0;
        };
        let cur = match &guard.phase {
            SharePhase::Active { inst } => inst.active_conns.load(Ordering::Acquire),
            _ => 0,
        };
        let ret: usize = guard
            .retired
            .iter()
            .map(|r| r.active_conns.load(Ordering::Acquire))
            .sum();
        cur + ret
    }

    /// Computes JSON status strictly on an ALREADY-LOCKED `ShareSlotState`.
    /// NEVER calls `self.inner.lock()`, making self-reentrant `Mutex` deadlock impossible (`B-01`).
    fn compute_status_locked(slot: &mut ShareSlotState) -> Value {
        slot.retired.retain(|inst| !inst.is_fully_closed());

        let expire_now = match &slot.phase {
            SharePhase::Active { inst } => {
                Instant::now() >= inst.expires_at || inst.stop.load(Ordering::Acquire)
            }
            _ => false,
        };
        if expire_now {
            let prev = std::mem::replace(&mut slot.phase, SharePhase::Stopping);
            if let SharePhase::Active { mut inst } = prev {
                inst.signal_stop_nonblocking();
                if !inst.is_fully_closed() {
                    slot.retired.push(inst);
                }
            }
        }

        if matches!(slot.phase, SharePhase::Stopping) && slot.retired.is_empty() {
            slot.phase = SharePhase::Stopped;
        }

        let retired_conns: usize = slot
            .retired
            .iter()
            .map(|r| r.active_conns.load(Ordering::Acquire))
            .sum();

        match &slot.phase {
            SharePhase::Active { inst } => {
                let rem_dur = inst.expires_at.saturating_duration_since(Instant::now());
                let rem_ms = rem_dur.as_millis().min(u128::from(u64::MAX)) as u64;
                // Ceiling seconds so sub-second active shares report `1` rather than deceptive `0`!
                let rem_secs = if rem_ms == 0 { 0 } else { (rem_ms + 999) / 1000 };
                let cur_conns = inst.active_conns.load(Ordering::Acquire) + retired_conns;
                let cand_json: Vec<Value> = inst
                    .candidates
                    .iter()
                    .map(|c| c.to_json(inst.port, &inst.page_path))
                    .collect();
                json!({
                    "ok": true,
                    "sessionId": inst.session_id,
                    "clientToken": inst.client_token,
                    "active": true,
                    "starting": false,
                    "stopping": false,
                    "status": "active",
                    "bindLocalOnly": inst.local_only,
                    "lanIp": inst.lan_ip,
                    "candidates": cand_json,
                    "locale": inst.locale,
                    "url": inst.url,
                    "port": inst.port,
                    "fileName": inst.file_name,
                    "ttlSeconds": inst.ttl_secs,
                    "remainingSeconds": rem_secs,
                    "remainingMs": rem_ms,
                    "expiresAtEpochMs": inst.expires_at_epoch_ms,
                    "inFlightConnections": cur_conns,
                    "feedbackEmail": FEEDBACK_EMAIL,
                    "issueUrl": FEEDBACK_ISSUE_URL,
                })
            }
            SharePhase::Starting {
                generation,
                client_token,
                locale,
                local_only,
                ttl_secs,
                expires_at_epoch_ms,
                ..
            } => json!({
                "ok": true,
                "sessionId": *generation,
                "clientToken": client_token,
                "active": false,
                "starting": true,
                "stopping": false,
                "status": "starting",
                "bindLocalOnly": *local_only,
                "locale": locale,
                "lanIp": "",
                "candidates": [],
                "url": "",
                "port": 0,
                "fileName": "",
                "ttlSeconds": *ttl_secs,
                "remainingSeconds": *ttl_secs,
                "expiresAtEpochMs": *expires_at_epoch_ms,
                "inFlightConnections": retired_conns,
                "feedbackEmail": FEEDBACK_EMAIL,
                "issueUrl": FEEDBACK_ISSUE_URL,
            }),
            SharePhase::Stopping | SharePhase::Stopped => {
                let still_winding_down = !slot.retired.is_empty();
                json!({
                    "ok": true,
                    "sessionId": 0,
                    "clientToken": "",
                    "active": false,
                    "starting": false,
                    "stopping": still_winding_down,
                    "status": if still_winding_down { "stopping" } else { "stopped" },
                    "lanIp": "",
                    "candidates": [],
                    "url": "",
                    "port": 0,
                    "fileName": "",
                    "ttlSeconds": DEFAULT_DIAG_SHARE_TTL_SECS,
                    "remainingSeconds": 0,
                    "remainingMs": 0,
                    "expiresAtEpochMs": 0,
                    "inFlightConnections": retired_conns,
                    "feedbackEmail": FEEDBACK_EMAIL,
                    "issueUrl": FEEDBACK_ISSUE_URL,
                })
            }
        }
    }

    pub fn begin_start_ticket(
        &self,
        locale: &str,
        local_only: bool,
        ttl_secs: u64,
    ) -> ShareStartTicket {
        self.begin_start_ticket_with(locale, local_only, ttl_secs, None, "")
    }

    /// Allocates a generation/session ticket synchronously when `diag_share_start` arrives over IPC.
    /// When `preserve_expires_at_ms` is supplied (locale refresh), strictly preserves the original
    /// absolute expiration timestamp without EVER extending a 0..29s expiring share!
    pub fn begin_start_ticket_with(
        &self,
        locale: &str,
        local_only: bool,
        ttl_secs: u64,
        preserve_expires_at_ms: Option<u64>,
        client_token: &str,
    ) -> ShareStartTicket {
        let my_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let now_inst = Instant::now();
        let now_ms = now_unix_epoch_ms();
        let clean_tok: String = client_token
            .trim()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
            .take(48)
            .collect();

        let (ttl, expires_at, expires_at_epoch_ms, already_expired) =
            if let Some(target_ms) = preserve_expires_at_ms {
                if target_ms <= now_ms {
                    (0, now_inst, target_ms, true)
                } else {
                    let rem_ms = (target_ms - now_ms).min(1800 * 1000);
                    let rem_s = ((rem_ms + 999) / 1000).max(1);
                    (rem_s, now_inst + Duration::from_millis(rem_ms), target_ms, false)
                }
            } else {
                let clamped = ttl_secs.clamp(30, 1800);
                (
                    clamped,
                    now_inst + Duration::from_secs(clamped),
                    now_ms.saturating_add(clamped * 1000),
                    false,
                )
            };

        let norm_locale = if locale.trim().to_ascii_lowercase().starts_with("en") {
            "en".to_string()
        } else {
            "zh-cn".to_string()
        };
        let cancel = Arc::new(AtomicBool::new(already_expired));

        if let Ok(mut slot) = self.inner.lock() {
            let next_phase = if already_expired {
                SharePhase::Stopping
            } else {
                SharePhase::Starting {
                    generation: my_gen,
                    client_token: clean_tok.clone(),
                    cancel: Arc::clone(&cancel),
                    locale: norm_locale.clone(),
                    local_only,
                    ttl_secs: ttl,
                    expires_at_epoch_ms,
                }
            };
            let prev = std::mem::replace(&mut slot.phase, next_phase);
            match prev {
                SharePhase::Starting { cancel: old_c, .. } => {
                    old_c.store(true, Ordering::SeqCst);
                }
                SharePhase::Active { mut inst } => {
                    inst.signal_stop_nonblocking();
                    if !inst.is_fully_closed() {
                        slot.retired.push(inst);
                    }
                }
                SharePhase::Stopping | SharePhase::Stopped => {}
            }
            slot.retired.retain(|inst| !inst.is_fully_closed());
            if matches!(slot.phase, SharePhase::Stopping) && slot.retired.is_empty() {
                slot.phase = SharePhase::Stopped;
            }
        }

        ShareStartTicket {
            generation: my_gen,
            session_id: my_gen,
            client_token: clean_tok,
            cancel,
            locale: norm_locale,
            local_only,
            ttl_secs: ttl,
            expires_at,
            expires_at_epoch_ms,
            already_expired,
        }
    }

    pub fn stop(&self) -> Value {
        self.stop_session(None, None)
    }

    /// Session-attributed non-blocking stop (`H-03` & `M-01`):
    /// When `target_session_id` or `target_client_token` is supplied (unmount cleanup, late Promise
    /// defense, or start-timeout reconciliation), stops ONLY if the running/starting share belongs
    /// to that session — NEVER killing a newer Share B created by a remounted component!
    pub fn stop_session(
        &self,
        target_session_id: Option<u64>,
        target_client_token: Option<&str>,
    ) -> Value {
        let Ok(mut slot) = self.inner.lock() else {
            return json!({"ok": false, "active": false, "stopping": false, "status": "error", "error": "Share lock poisoned"});
        };

        let cur_identity: Option<(u64, &str)> = match &slot.phase {
            SharePhase::Starting {
                generation,
                client_token,
                ..
            } => Some((*generation, client_token.as_str())),
            SharePhase::Active { inst } => Some((inst.session_id, inst.client_token.as_str())),
            SharePhase::Stopping | SharePhase::Stopped => None,
        };

        if let Some(want_sid) = target_session_id {
            if cur_identity.map(|(sid, _)| sid) != Some(want_sid) {
                let mut st = Self::compute_status_locked(&mut slot);
                if let Some(obj) = st.as_object_mut() {
                    obj.insert("ignoredStaleStop".into(), json!(true));
                }
                return st;
            }
        } else if let Some(want_tok) = target_client_token.map(str::trim).filter(|s| !s.is_empty()) {
            if cur_identity.map(|(_, tok)| tok) != Some(want_tok) {
                let mut st = Self::compute_status_locked(&mut slot);
                if let Some(obj) = st.as_object_mut() {
                    obj.insert("ignoredStaleStop".into(), json!(true));
                }
                return st;
            }
        }

        self.generation.fetch_add(1, Ordering::SeqCst);
        let prev = std::mem::replace(&mut slot.phase, SharePhase::Stopping);
        match prev {
            SharePhase::Starting { cancel, .. } => {
                cancel.store(true, Ordering::SeqCst);
            }
            SharePhase::Active { mut inst } => {
                inst.signal_stop_nonblocking();
                if !inst.is_fully_closed() {
                    slot.retired.push(inst);
                }
            }
            SharePhase::Stopping | SharePhase::Stopped => {}
        }
        Self::compute_status_locked(&mut slot)
    }

    pub fn status(&self) -> Value {
        let Ok(mut slot) = self.inner.lock() else {
            return json!({"ok": false, "active": false, "stopping": false, "status": "error"});
        };
        Self::compute_status_locked(&mut slot)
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
        self.start_with_context(
            paths,
            plugin_dir,
            frontend_errors,
            None,
            None,
            locale,
            local_only,
            ttl_secs,
        )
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
        let ticket = self.begin_start_ticket(locale, local_only, ttl_secs);
        self.finish_start_with_ticket(
            ticket,
            paths,
            plugin_dir,
            frontend_errors,
            frontend_probe,
            live_daemon,
        )
    }

    pub fn finish_start_with_ticket(
        &self,
        ticket: ShareStartTicket,
        paths: &KBPaths,
        plugin_dir: &Path,
        frontend_errors: &[Value],
        frontend_probe: Option<&Value>,
        live_daemon: Option<&DaemonLiveSnapshot>,
    ) -> Value {
        let sid = ticket.session_id;
        let tok_copy = ticket.client_token.clone();

        if ticket.already_expired || Instant::now() >= ticket.expires_at {
            return json!({
                "ok": true,
                "sessionId": 0,
                "clientToken": tok_copy,
                "active": false,
                "starting": false,
                "stopping": false,
                "expired": true,
                "status": "stopped",
                "url": "",
                "port": 0,
                "fileName": "",
                "remainingSeconds": 0,
                "expiresAtEpochMs": 0,
            });
        }

        let cancelled_payload = || {
            json!({
                "ok": false,
                "sessionId": sid,
                "clientToken": tok_copy,
                "active": false,
                "starting": false,
                "cancelled": true,
                "status": "cancelled",
                "error": "Diagnostic share startup was superseded or stopped",
                "url": "",
                "port": 0,
                "fileName": "",
                "remainingSeconds": 0,
            })
        };

        if ticket.is_cancelled(&self.generation) {
            return cancelled_payload();
        }

        let fail_ticket = |err_msg: String, extra_status: &'static str| -> Value {
            if let Ok(mut slot) = self.inner.lock()
                && matches!(slot.phase, SharePhase::Starting { generation, .. } if generation == ticket.generation)
            {
                slot.phase = if slot.retired.is_empty() {
                    SharePhase::Stopped
                } else {
                    SharePhase::Stopping
                };
            }
            json!({
                "ok": false,
                "sessionId": sid,
                "clientToken": ticket.client_token,
                "active": false,
                "starting": false,
                "status": extra_status,
                "error": err_msg,
            })
        };

        let export = match export_diagnostic_report_with(
            paths,
            plugin_dir,
            frontend_errors,
            frontend_probe,
            live_daemon,
        ) {
            Ok(v) => v,
            Err(e) => return fail_ticket(e, "error"),
        };

        let hook_opt = self.collection_hook.lock().ok().and_then(|g| g.clone());
        if let Some(hook) = hook_opt {
            hook(ticket.generation);
        }

        if ticket.is_cancelled(&self.generation) {
            return cancelled_payload();
        }

        let file_name = export["fileName"]
            .as_str()
            .unwrap_or("keyboard-buddy-diag.json")
            .to_string();
        let summary = export["summaryText"].as_str().unwrap_or("").to_string();
        let mut report_clone = export["report"].clone();
        let json_bytes = match serialize_report_within_ceiling(&mut report_clone) {
            Ok(b) => b,
            Err(e) => return fail_ticket(e, "error"),
        };

        let candidates: Vec<LanIpv4Candidate> = if ticket.local_only {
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
            if let Ok(mut slot) = self.inner.lock()
                && matches!(slot.phase, SharePhase::Starting { generation, .. } if generation == ticket.generation)
            {
                slot.phase = if slot.retired.is_empty() {
                    SharePhase::Stopped
                } else {
                    SharePhase::Stopping
                };
            }
            return json!({
                "ok": false,
                "sessionId": sid,
                "clientToken": ticket.client_token,
                "active": false,
                "starting": false,
                "status": "no_lan",
                "error": "No active LAN Wi-Fi/Ethernet IPv4 interface detected; saved diagnostic report locally to ~/Downloads",
                "displayPath": export["displayPath"],
                "fileName": file_name,
                "summaryText": summary,
            });
        };
        let host = primary.ip.to_string();

        let wake = match DiagWakePipe::new() {
            Some(w) => Arc::new(w),
            None => return fail_ticket("Failed to allocate diagnostic wake pipe".to_string(), "error"),
        };

        let bind_addr = if ticket.local_only { "127.0.0.1:0" } else { "0.0.0.0:0" };
        let listener = match TcpListener::bind(bind_addr) {
            Ok(l) => l,
            Err(e) => return fail_ticket(format!("Bind failed: {e}"), "error"),
        };
        let port = match listener.local_addr() {
            Ok(a) => a.port(),
            Err(e) => return fail_ticket(e.to_string(), "error"),
        };
        let _ = listener.set_nonblocking(true);

        let token = random_hex_128();
        let page_path = format!("/d/{token}");
        let json_path = format!("/d/{token}/{file_name}");
        let alt_json_path = format!("/d/{token}/report.json");
        let zh = ticket.locale == "zh-cn";
        let html_bytes = render_diag_pickup_html(&file_name, &json_path, &summary, zh).into_bytes();
        let url = format!("http://{host}:{port}{page_path}");

        let published = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let listener_closed = Arc::new(AtomicBool::new(false));
        let accept_done = Arc::new(AtomicBool::new(false));
        let active_conns = Arc::new(AtomicUsize::new(0));

        let pub_bg = Arc::clone(&published);
        let stop_bg = Arc::clone(&stop);
        let closed_bg = Arc::clone(&listener_closed);
        let done_bg = Arc::clone(&accept_done);
        let conns_bg = Arc::clone(&active_conns);
        let wake_bg = Arc::clone(&wake);
        let expires_at = ticket.expires_at;
        let html_arc = Arc::new(html_bytes);
        let json_arc = Arc::new(json_bytes);
        let page_path_arc = Arc::new(page_path.clone());
        let json_path_arc = Arc::new(json_path);
        let alt_json_arc = Arc::new(alt_json_path);
        let fname_arc = Arc::new(file_name.clone());

        let handle = thread::spawn(move || {
            let listen_fd = listener.as_raw_fd();
            let wake_fd = wake_bg.read_fd;
            let mut workers: Vec<JoinHandle<()>> = Vec::new();

            // H-03 #5: Hold off accepting ANY connection until `self.inner.lock()` atomically
            // commits this candidate into `SharePhase::Active` and sets `published = true`!
            while !pub_bg.load(Ordering::Acquire)
                && !stop_bg.load(Ordering::Acquire)
                && Instant::now() < expires_at
            {
                let mut pfd = libc::pollfd {
                    fd: wake_fd,
                    events: libc::POLLIN,
                    revents: 0,
                };
                let _ = unsafe { libc::poll(&mut pfd, 1, 50) };
                if (pfd.revents & libc::POLLIN) != 0 {
                    let mut drain = [0u8; 32];
                    let _ = unsafe {
                        libc::read(wake_fd, drain.as_mut_ptr() as *mut libc::c_void, drain.len())
                    };
                }
            }

            while pub_bg.load(Ordering::Acquire)
                && !stop_bg.load(Ordering::Acquire)
                && Instant::now() < expires_at
            {
                workers.retain(|h| !h.is_finished());
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if stop_bg.load(Ordering::Acquire) {
                            let _ = stream.shutdown(Shutdown::Both);
                            break;
                        }
                        let prev = conns_bg.fetch_add(1, Ordering::AcqRel);
                        if prev >= MAX_DIAG_CONCURRENT_CONNS {
                            conns_bg.fetch_sub(1, Ordering::AcqRel);
                            let _ = stream.set_nonblocking(true);
                            let mut pfd = libc::pollfd {
                                fd: stream.as_raw_fd(),
                                events: libc::POLLIN,
                                revents: 0,
                            };
                            let _ = unsafe { libc::poll(&mut pfd, 1, 15) };
                            let mut drain = [0u8; 1024];
                            let _ = stream.read(&mut drain);
                            write_diag_http_response(
                                &mut stream,
                                &stop_bg,
                                wake_fd,
                                "503 Service Unavailable",
                                "text/plain; charset=utf-8",
                                "",
                                true,
                                b"Busy",
                            );
                            continue;
                        }
                        let c_conns = Arc::clone(&conns_bg);
                        let c_stop = Arc::clone(&stop_bg);
                        let c_wake = Arc::clone(&wake_bg);
                        let p_page = Arc::clone(&page_path_arc);
                        let p_json = Arc::clone(&json_path_arc);
                        let p_alt = Arc::clone(&alt_json_arc);
                        let p_fname = Arc::clone(&fname_arc);
                        let p_html = Arc::clone(&html_arc);
                        let p_body = Arc::clone(&json_arc);
                        workers.push(thread::spawn(move || {
                            handle_diag_http_client(
                                stream,
                                &c_stop,
                                c_wake.read_fd,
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
                    }
                    Err(_) => break,
                }
            }
            stop_bg.store(true, Ordering::Release);
            drop(listener);
            closed_bg.store(true, Ordering::Release);
            wake_bg.notify();
            for w in workers {
                let _ = w.join();
            }
            done_bg.store(true, Ordering::Release);
            drop(wake_bg);
        });

        let candidate = ActiveDiagShare {
            session_id: ticket.session_id,
            client_token: ticket.client_token.clone(),
            stop,
            listener_closed,
            accept_done,
            active_conns,
            wake: Arc::clone(&wake),
            port,
            lan_ip: host,
            url,
            page_path,
            candidates,
            file_name,
            locale: ticket.locale.clone(),
            local_only: ticket.local_only,
            expires_at,
            expires_at_epoch_ms: ticket.expires_at_epoch_ms,
            ttl_secs: ticket.ttl_secs,
            handle: Some(handle),
        };

        // T-09: Deterministic pre-publish test barrier right before entering final commit lock!
        let pre_pub_opt = self.pre_publish_hook.lock().ok().and_then(|g| g.clone());
        if let Some(hook) = pre_pub_opt {
            hook(ticket.generation, port);
        }

        // B-01 & H-03 #5: Single non-reentrant lock scope — if cancelled/expired before commit,
        // `candidate` is signaled to stop BEFORE `published` is ever set (so 0 requests are served)
        // and tracked in `slot.retired` until its listener & thread close completely!
        let mut status_out: Option<Value> = None;
        let mut was_cancelled = false;
        if let Ok(mut slot) = self.inner.lock() {
            let expired_now = Instant::now() >= ticket.expires_at;
            if ticket.is_cancelled(&self.generation) || expired_now {
                was_cancelled = true;
                let mut retired_cand = candidate;
                retired_cand.signal_stop_nonblocking();
                if !retired_cand.is_fully_closed() {
                    slot.retired.push(retired_cand);
                    if matches!(slot.phase, SharePhase::Stopped) {
                        slot.phase = SharePhase::Stopping;
                    }
                }
            } else {
                published.store(true, Ordering::Release);
                wake.notify();
                let prev = std::mem::replace(
                    &mut slot.phase,
                    SharePhase::Active {
                        inst: candidate,
                    },
                );
                if let SharePhase::Active { mut inst } = prev {
                    inst.signal_stop_nonblocking();
                    if !inst.is_fully_closed() {
                        slot.retired.push(inst);
                    }
                }
                status_out = Some(Self::compute_status_locked(&mut slot));
            }
        } else {
            let mut discarded = candidate;
            discarded.signal_stop_nonblocking();
            return cancelled_payload();
        }

        if was_cancelled {
            return cancelled_payload();
        }

        let mut st = status_out.unwrap_or_else(cancelled_payload);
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
    use crate::paths::{current_binary_identity, save_user_download_anchored_with_euid};
    use std::path::PathBuf;
    use crate::server::CoreDaemon;
    use crate::voice::{ResolvedVoiceConfig, set_voice_file_read_hook_for_test};
    use std::io::{BufRead, BufReader};
    use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
    use std::os::unix::net::UnixListener;
    use std::sync::Condvar;

    #[test]
    fn utf8_multibyte_cjk_emoji_nonrecursive_auth_and_b04_whitelist_guards() {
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

        // B-04: 50,000 repeated "Bearer " tokens on a small 256 KiB stack thread MUST NOT overflow stack!
        let deep_chain = format!("{}sk-FINAL-SECRET-TOKEN-999", "Bearer ".repeat(50_000));
        let bounded_res = thread::Builder::new()
            .name("b04-small-stack".into())
            .stack_size(256 * 1024)
            .spawn(move || redact_sensitive_text_with_limit(&deep_chain, 512))
            .unwrap()
            .join()
            .expect("Iterative consume_quoted_or_token_value must never overflow small stack");
        assert!(
            !bounded_res.contains("sk-FINAL-SECRET-TOKEN-999"),
            "Final secret after 50,000 auth markers must still be redacted: {bounded_res}"
        );

        // H-04 + H07: Substring redaction including multi-word "API Key:", quoted spaces, and IPv6 URLs
        let dirty = concat!(
            " Err('https://admin:pwd@100.64.0.42:18080/v1?token=abc') ",
            "[wss://asr.tail99.ts.net:8443/stream] ",
            "ipv6url=(https://[2001:db8::1]:8443/private/voice/path?k=secret99) ",
            "rawv6=2001:db8:85a3::8a2e:370:7334 ",
            "open(\"/home/deckuser/.local/share/keyboard-buddy/voice-secret.json\") ",
            "uuid={550e8400-e29b-41d4-a716-446655440000} ",
            "mac=[AA:BB:CC:DD:EE:FF] pw=bluez_input.11_22_33_44_55_66.0 ",
            "peer=(192.168.50.12:39871) kernel=6.11.5-valve1 ",
            "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret ",
            "API Key: secret-spaced-key-7788 ",
            "token=\"alpha_part beta_part_secret\" ",
            "client secret='two words here' ",
            "apiKey=\"sk-LIVE-987654321\""
        );
        let clean = redact_sensitive_text_with_limit(dirty, 800);
        for leaked in [
            "100.64.0.42",
            "18080",
            "tail99.ts.net",
            "2001:db8::1",
            "/private/voice/path",
            "secret99",
            "8a2e:370:7334",
            "/home/deckuser",
            "voice-secret.json",
            "550e8400-e29b-41d4",
            "AA:BB:CC:DD:EE:FF",
            "11_22_33_44_55_66",
            "192.168.50.12",
            "39871",
            "eyJhbGciOiJIUzI1NiJ9",
            "secret-spaced-key-7788",
            "alpha_part",
            "beta_part_secret",
            "two words here",
            "sk-LIVE-987654321",
        ] {
            assert!(
                !clean.contains(leaked),
                "Substring redaction missed '{leaked}' in '{clean}'"
            );
        }
        assert!(clean.contains("kernel=6.11.5-valve1"), "clean={clean}");

        // B-04: Strict structured whitelist validators reject arbitrary free-text phrases/transcripts
        assert_eq!(
            validate_structured_safety_fuse_reason(true, "reconcileAll: 我的私人语音听写内容与银行卡密码"),
            "[KB_FUSE] guard:PluginError:RUNTIME_FAULT"
        );
        assert_eq!(
            validate_structured_safety_fuse_reason(true, "[KB_FUSE] reconcileAll:TypeError:RUNTIME_FAULT"),
            "[KB_FUSE] reconcileAll:TypeError:RUNTIME_FAULT"
        );
        assert_eq!(
            validate_structured_safety_fuse_reason(false, "[KB_FUSE] reconcileAll:TypeError:RUNTIME_FAULT"),
            ""
        );
        assert_eq!(
            validate_structured_frontend_error(
                "https://100.64.0.42:18080/plugins/keyboard-buddy/index.js",
                "Failed with user input 私人输入句子 and secret"
            ),
            Some((
                "plugin.external".to_string(),
                "[KB_ERR] PluginError:UNSTRUCTURED_DROPPED".to_string()
            ))
        );
        assert_eq!(
            validate_structured_frontend_error(
                "plugin.bundle",
                "[KB_ERR] TypeError:RUNTIME_FAULT (reconcileAll@120:14)"
            ),
            Some((
                "plugin.bundle".to_string(),
                "[KB_ERR] TypeError:RUNTIME_FAULT (reconcileAll@120:14)".to_string()
            ))
        );
    }

    #[test]
    fn diagnostic_report_aligns_layout_preset_theme_id_bundles_voice_0600_h02_and_http_copy() {
        let tmp = std::env::temp_dir().join(format!("kb-diag-test-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        let paths = KBPaths::isolated_for_test(
            unsafe { libc::getuid() },
            tmp.join("home"),
            tmp.join("home/.local/share/keyboard-buddy"),
        );
        let plugin_dir = tmp.join("plugin");
        fs::create_dir_all(&paths.data_dir).unwrap();
        fs::create_dir_all(paths.rime_user_dir()).unwrap();
        fs::create_dir_all(plugin_dir.join("bin")).unwrap();

        // T-07: Root (euid=0) NEVER creates ~/Downloads when missing; non-root (euid=1000) creates ~/Downloads with 0o600
        let root_saved = save_user_download_anchored_with_euid(
            &paths,
            "diagnostics",
            "root-mode-check.json",
            b"{}",
            0o600,
            0,
        )
        .unwrap();
        assert!(
            !paths.home.join("Downloads").exists(),
            "Root mode (euid=0) must NEVER create ~/Downloads"
        );
        assert_eq!(root_saved, paths.data_dir.join("diagnostics/root-mode-check.json"));
        assert_eq!(
            fs::symlink_metadata(&root_saved).unwrap().permissions().mode() & 0o777,
            0o600
        );

        let user_saved = save_user_download_anchored_with_euid(
            &paths,
            "diagnostics",
            "user-mode-check.json",
            b"{}",
            0o600,
            1000,
        )
        .unwrap();
        assert_eq!(user_saved, paths.home.join("Downloads/user-mode-check.json"));
        assert_eq!(
            fs::symlink_metadata(&user_saved).unwrap().permissions().mode() & 0o777,
            0o600
        );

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

        let en_dir = paths.bundles_dir().join("swipe-en-lexicon");
        fs::create_dir_all(&en_dir).unwrap();
        fs::write(en_dir.join("en.json"), r#"{"entries":[["deck",1]]}"#).unwrap();

        let ctc_dir = paths.bundles_dir().join("swipe-ctc-encoder");
        fs::create_dir_all(&ctc_dir).unwrap();
        fs::write(ctc_dir.join(".installed.json"), r#"{"version":"v1","sha256":"abcd"}"#).unwrap();

        // B-04: Attempt to inject raw user phrases via BOTH frontendErrors AND safetyFuse.reason!
        let fe_errs = vec![json!({
            "at": 1700000000u64,
            "source": "https://100.64.0.42:18080/plugins/keyboard-buddy/index.js",
            "message": format!("Failed 'https://100.64.0.42:18080/v1' with sk-LEAKED-KEY 私人短语泄露测试 {}", "中".repeat(70))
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
            "safetyFuse": {"tripped": true, "reason": "reconcileAll: 私人语音听写文本与家庭住址异常"},
            "softTriggerListeners": 1,
            "activeSwipeBindings": 1,
        });

        // H-02: Missing plugin binary (`plugin_dir/bin/keyboard-buddy-core` absent) MUST report
        // `pluginBinaryPresent == false` and `daemonBinaryInSync == false` even if live daemon matches self_fp!
        let self_matching_snap = DaemonLiveSnapshot {
            reachable: true,
            source: "ipc_ping",
            version: VERSION.to_string(),
            protocol_version: PROTOCOL_VERSION,
            binary_size: current_binary_identity().0,
            build_fingerprint: current_binary_identity().1.to_string(),
            ibus_mode: true,
            ibus_connected: true,
            enabled: true,
            schema: "rime_ice".to_string(),
            focused_engine: "pinyin".to_string(),
            english_engine_active: false,
            encoder: "kinematic".to_string(),
            trigger_open: false,
        };
        let exported_missing_bin = export_diagnostic_report_with(
            &paths,
            &plugin_dir,
            &fe_errs,
            Some(&fe_probe),
            Some(&self_matching_snap),
        )
        .unwrap();
        assert_eq!(
            exported_missing_bin["report"]["ibus"]["pluginBinaryPresent"].as_bool(),
            Some(false)
        );
        assert_eq!(
            exported_missing_bin["report"]["ibus"]["daemonBinaryInSync"].as_bool(),
            Some(false),
            "Missing plugin binary must NEVER fall back to self_fp and claim daemonBinaryInSync=true"
        );

        // Now populate real plugin binary and verify empty buildFingerprint is still rejected
        let fake_plugin_bin = b"fake-plugin-core-binary-v0.1.0";
        fs::write(plugin_dir.join("bin/keyboard-buddy-core"), fake_plugin_bin).unwrap();
        let legacy_no_fp_snap = DaemonLiveSnapshot {
            build_fingerprint: String::new(),
            ..self_matching_snap.clone()
        };
        let exported = export_diagnostic_report_with(
            &paths,
            &plugin_dir,
            &fe_errs,
            Some(&fe_probe),
            Some(&legacy_no_fp_snap),
        )
        .unwrap();
        assert_eq!(
            exported["report"]["ibus"]["pluginBinaryPresent"].as_bool(),
            Some(true)
        );
        assert_eq!(
            exported["report"]["ibus"]["daemonBinaryInSync"].as_bool(),
            Some(false),
            "Empty buildFingerprint must NEVER be marked daemonBinaryInSync=true"
        );
        assert_eq!(
            exported["report"]["probes"]["frontend"]["safetyFuse"]["reason"].as_str(),
            Some("[KB_FUSE] guard:PluginError:RUNTIME_FAULT"),
            "Free-text safetyFuse.reason must be normalized to strict enum tag"
        );
        assert_eq!(
            exported["report"]["health"]["frontendErrors"][0]["message"].as_str(),
            Some("[KB_ERR] PluginError:UNSTRUCTURED_DROPPED")
        );

        // M-10: Back-to-back export produces distinct cross-process unique filenames with -p<pid>-<seq>-<rand>
        let exported2 = export_diagnostic_report_with(
            &paths,
            &plugin_dir,
            &fe_errs,
            Some(&fe_probe),
            None,
        )
        .unwrap();
        let fn1 = exported["fileName"].as_str().unwrap();
        let fn2 = exported2["fileName"].as_str().unwrap();
        assert_ne!(fn1, fn2);
        assert!(
            fn1.contains(&format!("-p{}-", unsafe { libc::getpid() })),
            "Filename must carry cross-process pid+random suffix: {fn1}"
        );

        let serialized = serde_json::to_string(&exported).unwrap();
        for forbidden in [
            "sk-SUPER-SECRET",
            "sk-TOP-SECRET",
            "sk-LEAKED-KEY",
            "我的私人密码短语",
            "私人短语泄露测试",
            "私人语音听写文本与家庭住址异常",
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

        assert_eq!(
            exported["report"]["features"]["appearance"]["layoutPreset"].as_str(),
            Some("phone-compact")
        );
        assert_eq!(
            exported["report"]["features"]["appearance"]["themeId"].as_str(),
            Some("kb-slate-glass")
        );
        assert_eq!(exported["report"]["features"]["voice"]["hasApiKey"].as_bool(), Some(true));
        assert_eq!(exported["report"]["features"]["voice"]["mode"].as_str(), Some("online"));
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

        let disk_file = paths.home.join("Downloads").join(fn1);
        assert!(disk_file.is_file());
        let mode = fs::symlink_metadata(&disk_file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "Diagnostic file must be saved with 0o600 permissions");

        fs::write(paths.voice_secret_file(), r#"{"apiKey":"   "}"#).unwrap();
        let (rep_empty_key, _) = build_whitelisted_diagnostic_report(&paths, &plugin_dir, &[]);
        assert_eq!(rep_empty_key["features"]["voice"]["hasApiKey"].as_bool(), Some(false));
        assert_eq!(rep_empty_key["features"]["voice"]["mode"].as_str(), Some("local"));

        // Verify local read-only QR share pickup page: calibrated API key disclosure, <textarea> execCommand('copy'), 405 on POST, & JSON download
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
        assert!(
            r1.contains("布尔就绪状态") && r1.contains("绝不导出密钥内容"),
            "Pickup page must accurately state local API key boolean verification: {r1}"
        );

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
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn t08_b02_real_regular_files_inotify_and_positive_control_prove_zero_hotword_reads_and_voice_default() {
        let tmp = std::env::temp_dir().join(format!("kb-diag-b02-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        let paths = KBPaths::isolated_for_test(
            unsafe { libc::getuid() },
            tmp.join("home"),
            tmp.join("home/.local/share/keyboard-buddy"),
        );
        let plugin_dir = tmp.join("plugin");
        fs::create_dir_all(paths.rime_user_dir()).unwrap();
        let steam_addon_dir = paths.repos_dir().join("steam-local-library");
        fs::create_dir_all(&steam_addon_dir).unwrap();
        fs::create_dir_all(&plugin_dir).unwrap();

        // 1) Voice Default Parity: When `state.json` has NO `"voice"` section at all,
        // `VoiceDiagnosticMetadata::load` MUST match `ResolvedVoiceConfig::load` (`enabled == true`)!
        fs::write(paths.state_file(), br#"{"enabled": true}"#).unwrap();
        let (rep_default_voice, _) = build_whitelisted_diagnostic_report(&paths, &plugin_dir, &[]);
        let real_default_voice = ResolvedVoiceConfig::load(&paths, None);
        assert!(real_default_voice.enabled);
        assert_eq!(
            rep_default_voice["features"]["voice"]["enabled"].as_bool(),
            Some(real_default_voice.enabled),
            "VoiceDiagnosticMetadata default enabled must match ResolvedVoiceConfig::load"
        );

        // 2) Create REAL regular files (`is_file() == true`, NOT FIFOs!) at `custom_phrase.txt`
        // and `steam_local_library.dict.yaml`!
        let cp_file = paths.custom_phrase_file();
        let dict_file = steam_addon_dir.join("steam_local_library.dict.yaml");
        fs::write(&cp_file, "绝密短语内容\tmimi\t100\n").unwrap();
        fs::write(&dict_file, "---\nname: steam_local_library\n...\n黑神话悟空\theishenhua\t100\n").unwrap();
        assert!(cp_file.is_file() && dict_file.is_file());

        // Configure online voice + enabledAddons=["steam-local-library"]
        fs::write(
            paths.state_file(),
            serde_json::to_vec(&json!({
                "enabled": true,
                "enabledAddons": ["steam-local-library"],
                "voice": {
                    "enabled": true,
                    "provider": "openai_compat",
                    "baseUrl": "https://api.openai.com/v1",
                }
            }))
            .unwrap(),
        )
        .unwrap();

        // Symlink voice-secret.json -> external secret file: MUST be rejected BEFORE open!
        let outside_secret = tmp.join("outside-secret.json");
        fs::write(&outside_secret, r#"{"apiKey":"sk-SYMLINK-SHOULD-NOT-BE-READ"}"#).unwrap();
        symlink(&outside_secret, paths.voice_secret_file()).unwrap();

        // Arm BOTH Linux kernel `inotify(IN_OPEN)` AND `set_voice_file_read_hook_for_test`!
        let ino_fd = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
        assert!(ino_fd >= 0, "inotify_init1 must succeed on Linux");
        let c_cp = CString::new(cp_file.as_os_str().as_bytes()).unwrap();
        let c_dict = CString::new(dict_file.as_os_str().as_bytes()).unwrap();
        let c_outside = CString::new(outside_secret.as_os_str().as_bytes()).unwrap();
        let wd_cp = unsafe { libc::inotify_add_watch(ino_fd, c_cp.as_ptr(), libc::IN_OPEN) };
        let wd_dict = unsafe { libc::inotify_add_watch(ino_fd, c_dict.as_ptr(), libc::IN_OPEN) };
        let wd_outside = unsafe { libc::inotify_add_watch(ino_fd, c_outside.as_ptr(), libc::IN_OPEN) };
        assert!(wd_cp >= 0 && wd_dict >= 0 && wd_outside >= 0);

        let drain_inotify_opens = |fd: RawFd| -> Vec<i32> {
            let mut wds = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                let n = unsafe { libc::read(fd, buf.as_mut_ptr() as *mut libc::c_void, buf.len()) };
                if n <= 0 {
                    break;
                }
                let mut off = 0usize;
                let n_usize = n as usize;
                while off + std::mem::size_of::<libc::inotify_event>() <= n_usize {
                    let ev = unsafe {
                        &*(buf.as_ptr().add(off) as *const libc::inotify_event)
                    };
                    if (ev.mask & libc::IN_OPEN) != 0 {
                        wds.push(ev.wd);
                    }
                    off += std::mem::size_of::<libc::inotify_event>() + (ev.len as usize);
                }
            }
            wds
        };
        let _ = drain_inotify_opens(ino_fd);

        let hook_reads: Arc<Mutex<Vec<PathBuf>>> = Arc::new(Mutex::new(Vec::new()));
        let hook_reads_cb = Arc::clone(&hook_reads);
        set_voice_file_read_hook_for_test(Some(Arc::new(move |p: &Path| {
            hook_reads_cb.lock().unwrap().push(p.to_path_buf());
        })));

        // Execute real diagnostic export
        let exported = export_diagnostic_report_with(&paths, &plugin_dir, &[], None, None).unwrap();
        let diag_open_wds = drain_inotify_opens(ino_fd);
        let diag_hook_paths = hook_reads.lock().unwrap().clone();

        assert!(
            !diag_open_wds.contains(&wd_cp),
            "B-02 violation: kernel inotify detected IN_OPEN on custom_phrase.txt during diagnostics!"
        );
        assert!(
            !diag_open_wds.contains(&wd_dict),
            "B-02 violation: kernel inotify detected IN_OPEN on steam_local_library.dict.yaml during diagnostics!"
        );
        assert!(
            !diag_open_wds.contains(&wd_outside),
            "B-02 violation: kernel inotify detected IN_OPEN on symlinked outside-secret.json!"
        );
        assert!(
            !diag_hook_paths.contains(&cp_file)
                && !diag_hook_paths.contains(&dict_file)
                && !diag_hook_paths.contains(&paths.voice_secret_file()),
            "Voice read hook recorded forbidden read during diagnostics: {diag_hook_paths:?}"
        );
        assert_eq!(exported["report"]["features"]["voice"]["hasApiKey"].as_bool(), Some(false));
        assert_eq!(exported["report"]["features"]["voice"]["mode"].as_str(), Some("local"));
        assert_eq!(exported["report"]["features"]["voice"]["ready"].as_bool(), Some(false));

        // 3) POSITIVE CONTROL (`T-08` requirement!): Replace symlinked secret with a real regular secret file,
        // call `ResolvedVoiceConfig::load(&paths, None)` (which invokes `build_online_hotword_prompt`),
        // and prove BOTH `inotify(IN_OPEN)` AND `VOICE_FILE_READ_HOOK` deterministically catch the real opens!
        let _ = fs::remove_file(paths.voice_secret_file());
        fs::write(paths.voice_secret_file(), r#"{"apiKey":"sk-REAL-REGULAR-KEY-123"}"#).unwrap();
        hook_reads.lock().unwrap().clear();
        let _ = drain_inotify_opens(ino_fd);

        let full_cfg = ResolvedVoiceConfig::load(&paths, None);
        assert!(!full_cfg.hotword_prompt.is_empty());
        let control_wds = drain_inotify_opens(ino_fd);
        let control_hook_paths = hook_reads.lock().unwrap().clone();
        set_voice_file_read_hook_for_test(None);
        unsafe {
            libc::close(ino_fd);
        }

        assert!(
            control_wds.contains(&wd_cp) && control_wds.contains(&wd_dict),
            "Positive control failed: kernel inotify MUST detect ResolvedVoiceConfig::load opening regular custom_phrase.txt & dict.yaml (got wds={control_wds:?})"
        );
        assert!(
            control_hook_paths.contains(&cp_file) && control_hook_paths.contains(&dict_file),
            "Positive control failed: VOICE_FILE_READ_HOOK MUST detect ResolvedVoiceConfig::load reading regular custom_phrase.txt & dict.yaml (got {control_hook_paths:?})"
        );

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
    fn t01_t05_real_zero_byte_slow_clients_503_segmented_headers_stopping_eof_and_40kib_compaction() {
        let tmp = std::env::temp_dir().join(format!("kb-diag-hardening-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let paths = KBPaths::isolated_for_test(
            unsafe { libc::getuid() },
            tmp.join("home"),
            tmp.join("data"),
        );
        let plugin_dir = tmp.join("plugin");
        fs::create_dir_all(&paths.home).unwrap();
        fs::create_dir_all(&paths.data_dir).unwrap();
        fs::create_dir_all(plugin_dir.join("config")).unwrap();

        let evil_dir = tmp.join("evil-redirect");
        fs::create_dir_all(&evil_dir).unwrap();
        symlink(&evil_dir, paths.home.join("Downloads")).unwrap();

        // T-05 / M-05: Construct a REAL pre-serialization report > 40 KiB (> 40,960 bytes) using valid structured entries
        let (mut bloated_report, _) = build_whitelisted_diagnostic_report(&paths, &plugin_dir, &[]);
        let big_fe: Vec<Value> = (0..320)
            .map(|i| {
                json!({
                    "at": 1700000000u64 + i,
                    "source": format!("plugin.module.{i:03}"),
                    "message": format!("[KB_ERR] PluginError:RUNTIME_FAULT (reconcileAll@{i}:12)"),
                })
            })
            .collect();
        bloated_report["health"]["frontendErrors"] = Value::Array(big_fe);
        let raw_pretty_len = serde_json::to_vec_pretty(&bloated_report).unwrap().len();
        assert!(
            raw_pretty_len > MAX_DIAGNOSTIC_REPORT_BYTES,
            "Test setup must exceed 40 KiB before compaction, got {raw_pretty_len}"
        );
        let compacted = serialize_report_within_ceiling(&mut bloated_report).unwrap();
        assert!(
            compacted.len() <= MAX_DIAGNOSTIC_REPORT_BYTES,
            "Compacted bytes {} exceeded 40 KiB",
            compacted.len()
        );
        assert_eq!(
            bloated_report["health"]["frontendErrorsTruncated"].as_bool(),
            Some(true)
        );

        let mut impossible = json!({"mandatory": "Z".repeat(MAX_DIAGNOSTIC_REPORT_BYTES + 512)});
        assert!(serialize_report_within_ceiling(&mut impossible).is_err());

        for i in 0..16 {
            fs::create_dir_all(
                paths
                    .repos_dir()
                    .join(format!("rime-repo-pack-{i:02}-diagnostic-check")),
            )
            .unwrap();
        }
        let heavy_errs: Vec<Value> = (0..20)
            .map(|i| {
                json!({
                    "at": 1700000000u64 + i,
                    "source": format!("plugin.subsystem.{i}"),
                    "message": format!("[KB_ERR] TypeError:RUNTIME_FAULT (reconcileAll@{i}:4)"),
                })
            })
            .collect();

        let exported =
            export_diagnostic_report_with(&paths, &plugin_dir, &heavy_errs, None, None).unwrap();
        let size_bytes = exported["sizeBytes"].as_u64().unwrap() as usize;
        assert!(size_bytes <= MAX_DIAGNOSTIC_REPORT_BYTES);
        assert_eq!(fs::read_dir(&evil_dir).unwrap().count(), 0);
        let fname = exported["fileName"].as_str().unwrap();
        let fallback_file = paths.data_dir.join("diagnostics").join(fname);
        assert!(fallback_file.is_file());
        assert!(fs::metadata(&fallback_file).unwrap().len() as usize <= MAX_DIAGNOSTIC_REPORT_BYTES);
        assert_eq!(
            fs::symlink_metadata(&fallback_file).unwrap().permissions().mode() & 0o777,
            0o600
        );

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

        let mut slow1 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let mut slow2 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let wait_workers = Instant::now() + Duration::from_millis(400);
        while mgr.active_connection_count() < 2 && Instant::now() < wait_workers {
            thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(mgr.active_connection_count(), 2);

        // Segmented HTTP headers on 3rd slot succeed fast
        let t0 = Instant::now();
        let mut seg_fast = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let _ = seg_fast.set_nodelay(true);
        write!(seg_fast, "GET /{page_p}/{share_fname}").unwrap();
        seg_fast.flush().unwrap();
        thread::sleep(Duration::from_millis(20));
        write!(seg_fast, " HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        seg_fast.flush().unwrap();
        let mut fast_resp = Vec::new();
        seg_fast.read_to_end(&mut fast_resp).unwrap();
        let fast_str = String::from_utf8_lossy(&fast_resp);
        assert!(fast_str.starts_with("HTTP/1.1 200 OK"), "fast_str={fast_str}");
        assert!(t0.elapsed() < Duration::from_millis(450));

        // Fill slots 3 & 4 -> 5th connection gets 503
        let mut slow3 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let mut slow4 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let wait_4 = Instant::now() + Duration::from_millis(400);
        while mgr.active_connection_count() < 4 && Instant::now() < wait_4 {
            thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(mgr.active_connection_count(), 4);

        let mut fifth = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(fifth, "GET /{page_p} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut fifth_resp = String::new();
        fifth.read_to_string(&mut fifth_resp).unwrap();
        assert!(fifth_resp.contains("HTTP/1.1 503 Service Unavailable"));

        // T-01: Verify `stopping` state persists while an active connection guard is still alive!
        let hold_guard = {
            let g = mgr.inner.lock().unwrap();
            let SharePhase::Active { inst } = &g.phase else {
                panic!("expected active share phase");
            };
            inst.active_conns.fetch_add(1, Ordering::AcqRel);
            Arc::clone(&inst.active_conns)
        };

        let stop_t0 = Instant::now();
        let stop_res = mgr.stop();
        assert_eq!(stop_res["ok"].as_bool(), Some(true));
        assert!(
            stop_t0.elapsed() < Duration::from_millis(20),
            "stop() must return without sleeping, took {:?}",
            stop_t0.elapsed()
        );

        // Because `hold_guard` keeps active_conns > 0, status MUST stay `"stopping"` (NOT prematurely `"stopped"`)!
        thread::sleep(Duration::from_millis(25));
        let mid_stop_st = mgr.status();
        assert_eq!(
            mid_stop_st["status"].as_str(),
            Some("stopping"),
            "Status must remain 'stopping' until all worker connections exit: {mid_stop_st}"
        );
        assert_eq!(mid_stop_st["stopping"].as_bool(), Some(true));
        assert_eq!(mid_stop_st["active"].as_bool(), Some(false));

        // T-01: Server MUST actively close slow1..slow4 via WakePipe -> `read()` returns `Ok(0)` (EOF) or `ECONNRESET`, NEVER `WouldBlock`/`TimedOut` and 0 bytes leaked!
        for slow in [&mut slow1, &mut slow2, &mut slow3, &mut slow4] {
            slow.set_read_timeout(Some(Duration::from_millis(350))).unwrap();
            let mut buf = [0u8; 256];
            match slow.read(&mut buf) {
                Ok(0) => {}
                Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => {}
                Ok(n) => panic!(
                    "Slow connection received {n} unexpected bytes after stop(): {:?}",
                    String::from_utf8_lossy(&buf[..n])
                ),
                Err(e) => panic!(
                    "Server failed to close slow connection promptly after stop() (got {e:?})"
                ),
            }
        }

        // Release simulated worker guard -> reaper transitions cleanly from `stopping` to `stopped`
        hold_guard.fetch_sub(1, Ordering::AcqRel);
        let settle_deadline = Instant::now() + Duration::from_millis(400);
        while mgr.status()["status"].as_str() != Some("stopped") && Instant::now() < settle_deadline {
            thread::sleep(Duration::from_millis(5));
        }
        let final_st = mgr.status();
        assert_eq!(final_st["status"].as_str(), Some("stopped"), "final_st={final_st}");
        assert_eq!(final_st["stopping"].as_bool(), Some(false));
        assert_eq!(final_st["active"].as_bool(), Some(false));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn t09_b01_h01_h02_h03_daemon_concurrency_prepublish_cancel_session_ownership_takeover_and_reload() {
        let tmp = std::env::temp_dir().join(format!("kb-b01-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        let paths = KBPaths::isolated_for_test(
            unsafe { libc::getuid() },
            tmp.join("h"),
            tmp.join("d"),
        );
        let plugin_dir = tmp.join("p");
        fs::create_dir_all(&paths.home).unwrap();
        fs::create_dir_all(&paths.data_dir).unwrap();
        fs::create_dir_all(&plugin_dir).unwrap();

        // --- H-01 Test A: `CoreDaemon::bind_ipc_socket(&foreign_sock, true)` MUST REFUSE to unlink
        // a non-Keyboard-Buddy / `ok:false` Unix socket and preserve its exact `(dev, ino)`! ---
        let foreign_sock = tmp.join("foreign.sock");
        let foreign_listener = UnixListener::bind(&foreign_sock).unwrap();
        let foreign_ino_before = fs::symlink_metadata(&foreign_sock).unwrap().ino();
        let foreign_srv = thread::spawn(move || {
            if let Ok((mut conn, _)) = foreign_listener.accept() {
                let mut line = String::new();
                let _ = BufReader::new(&mut conn).read_line(&mut line);
                let _ = conn.write_all(b"{\"ok\":false,\"error\":\"unknown_command\"}\n");
            }
        });
        let takeover_err = CoreDaemon::bind_ipc_socket(&foreign_sock, true).unwrap_err();
        foreign_srv.join().unwrap();
        assert_eq!(takeover_err.kind(), std::io::ErrorKind::AddrInUse);
        assert!(
            foreign_sock.exists()
                && fs::symlink_metadata(&foreign_sock).unwrap().ino() == foreign_ino_before,
            "bind_ipc_socket(true) MUST NOT unlink a foreign socket returning ok:false!"
        );
        let _ = fs::remove_file(&foreign_sock);

        // --- Start isolated live CoreDaemon #1 ---
        let sock_path = paths.ibus_socket_file();
        assert!(
            sock_path.starts_with(&paths.data_dir),
            "H-07: Test daemon socket must be strictly isolated inside temp data_dir, got {sock_path:?}"
        );
        let listener1 = CoreDaemon::bind_ipc_socket(&sock_path, false).unwrap();
        let mut daemon1 = CoreDaemon::new(paths.clone(), false);
        let daemon1_thread = thread::spawn(move || {
            daemon1.run_event_loop(listener1);
        });

        // --- H-01 Test B: Live `CoreDaemon::bind_ipc_socket(&sock_path, true)` verifies `yield_socket`,
        // waits for daemon1 exit, verifies inode, and cleanly binds daemon2! ---
        let listener2 = CoreDaemon::bind_ipc_socket(&sock_path, true)
            .expect("bind_ipc_socket(true) must cleanly take over a yielding CoreDaemon");
        daemon1_thread.join().expect("daemon1 must exit after yield_socket");

        let mut daemon = CoreDaemon::new(paths.clone(), false);
        let diag_mgr = Arc::clone(&daemon.diag_share);
        let daemon_thread = thread::spawn(move || {
            daemon.run_event_loop(listener2);
        });

        let ipc_call = |payload: Value, timeout_ms: u64| -> Value {
            let deadline = Instant::now() + Duration::from_millis(timeout_ms);
            let mut stream = connect_unix_nonblocking_deadline(&sock_path, deadline)
                .expect("CoreDaemon IPC socket timed out or deadlocked!");
            let mut req_b = serde_json::to_vec(&payload).unwrap();
            req_b.push(b'\n');
            let line = unix_roundtrip_line_deadline(&mut stream, &req_b, deadline, 65536)
                .expect("CoreDaemon IPC reply timed out or deadlocked!");
            serde_json::from_str(&line).unwrap()
        };

        // --- H-02 Test: `reload_state` MUST return `ok: false` with reason when `enabled: true`
        // and `librime.so` is corrupt/missing! ---
        fs::create_dir_all(paths.rime_user_dir().join("build")).unwrap();
        fs::write(paths.rime_user_dir().join("build/default.yaml"), b"schema_list: []\n").unwrap();
        fs::create_dir_all(paths.librime_so().parent().unwrap()).unwrap();
        fs::write(paths.librime_so(), b"not-an-elf-shared-object").unwrap();
        fs::write(paths.state_file(), br#"{"enabled": true}"#).unwrap();
        let reload_bad = ipc_call(json!({"action": "reload_state"}), 1000);
        assert_eq!(
            reload_bad["ok"].as_bool(),
            Some(false),
            "reload_state must fail honestly when enabled Rime library is corrupt: {reload_bad}"
        );
        assert_eq!(reload_bad["rimeWanted"].as_bool(), Some(true));
        assert_eq!(reload_bad["rimeReady"].as_bool(), Some(false));
        assert!(
            reload_bad["error"]
                .as_str()
                .is_some_and(|s| !s.is_empty()),
            "reload_state error={reload_bad}"
        );
        fs::write(paths.state_file(), br#"{"enabled": false}"#).unwrap();
        let reload_disabled_ok = ipc_call(json!({"action": "reload_state"}), 500);
        assert_eq!(reload_disabled_ok["ok"].as_bool(), Some(true));

        let wait_barrier = |pair: &Arc<(Mutex<(u64, bool)>, Condvar)>, expected_gen: u64| {
            let (lock, cvar) = &**pair;
            let mut g = lock.lock().unwrap();
            let deadline = Instant::now() + Duration::from_secs(3);
            while g.0 != expected_gen {
                let rem = deadline.saturating_duration_since(Instant::now());
                assert!(!rem.is_zero(), "Timed out waiting for generation {expected_gen} barrier");
                let (ng, _) = cvar.wait_timeout(g, rem).unwrap();
                g = ng;
            }
        };

        // --- Sequence 1 (B-01): `start A` paused in collection -> `ping` -> `stop` -> `A finishes` ---
        let state_pair = Arc::new((Mutex::new((0u64, false)), Condvar::new()));
        let pair_hook = Arc::clone(&state_pair);
        diag_mgr.set_collection_hook_for_test(Some(Arc::new(move |my_gen: u64| {
            if my_gen == 1 || my_gen == 3 {
                let (lock, cvar) = &*pair_hook;
                let mut g = lock.lock().unwrap();
                g.0 = my_gen;
                cvar.notify_all();
                let deadline = Instant::now() + Duration::from_secs(3);
                while !g.1 {
                    let rem = deadline.saturating_duration_since(Instant::now());
                    assert!(!rem.is_zero(), "Collection barrier release timed out");
                    let (ng, _) = cvar.wait_timeout(g, rem).unwrap();
                    g = ng;
                }
            }
        })));

        let sock_a = sock_path.clone();
        let pdir_a = plugin_dir.clone();
        let th_a = thread::spawn(move || {
            let mut s = UnixStream::connect(&sock_a).unwrap();
            let req = json!({
                "action": "diag_share_start",
                "pluginDir": pdir_a.to_string_lossy(),
                "locale": "zh-cn",
                "ttlSeconds": 60,
                "bindLocalOnly": true,
                "clientToken": "tok-a1",
            });
            writeln!(s, "{req}").unwrap();
            let mut line = String::new();
            BufReader::new(s).read_line(&mut line).unwrap();
            serde_json::from_str::<Value>(&line).unwrap()
        });

        wait_barrier(&state_pair, 1);

        let ping1 = ipc_call(json!({"action": "ping"}), 300);
        assert_eq!(ping1["ok"].as_bool(), Some(true));
        let st_starting = ipc_call(json!({"action": "diag_share_status"}), 300);
        assert_eq!(st_starting["status"].as_str(), Some("starting"));
        assert_eq!(st_starting["sessionId"].as_u64(), Some(1));
        assert_eq!(st_starting["clientToken"].as_str(), Some("tok-a1"));

        let stop1 = ipc_call(
            json!({"action": "diag_share_stop", "clientToken": "tok-a1"}),
            300,
        );
        assert_eq!(stop1["ok"].as_bool(), Some(true));

        {
            let (lock, cvar) = &*state_pair;
            let mut g = lock.lock().unwrap();
            g.1 = true;
            cvar.notify_all();
        }
        let res_a = th_a.join().unwrap();
        assert_eq!(res_a["cancelled"].as_bool(), Some(true), "res_a={res_a}");

        // --- Sequence 2 (B-01): `start A2 (gen 3, paused)` -> `start B (gen 4, en)` -> `A2 finishes` ---
        {
            let (lock, _) = &*state_pair;
            let mut g = lock.lock().unwrap();
            g.1 = false;
        }
        let sock_a2 = sock_path.clone();
        let pdir_a2 = plugin_dir.clone();
        let th_a2 = thread::spawn(move || {
            let mut s = UnixStream::connect(&sock_a2).unwrap();
            let req = json!({
                "action": "diag_share_start",
                "pluginDir": pdir_a2.to_string_lossy(),
                "locale": "zh-cn",
                "ttlSeconds": 60,
                "bindLocalOnly": true,
                "clientToken": "tok-a2",
            });
            writeln!(s, "{req}").unwrap();
            let mut line = String::new();
            BufReader::new(s).read_line(&mut line).unwrap();
            serde_json::from_str::<Value>(&line).unwrap()
        });

        wait_barrier(&state_pair, 3);

        let res_b = ipc_call(
            json!({
                "action": "diag_share_start",
                "pluginDir": plugin_dir.to_string_lossy(),
                "locale": "en",
                "ttlSeconds": 60,
                "bindLocalOnly": true,
                "clientToken": "tok-b",
            }),
            2000,
        );
        assert_eq!(res_b["ok"].as_bool(), Some(true), "res_b={res_b}");
        let b_session_id = res_b["sessionId"].as_u64().unwrap();
        assert_eq!(b_session_id, 4);

        {
            let (lock, cvar) = &*state_pair;
            let mut g = lock.lock().unwrap();
            g.1 = true;
            cvar.notify_all();
        }
        let res_a2 = th_a2.join().unwrap();
        assert_eq!(res_a2["cancelled"].as_bool(), Some(true), "res_a2={res_a2}");

        // --- H-03 Test A: Stale component A sending `diag_share_stop` with old `sessionId` or `clientToken`
        // MUST BE IGNORED and MUST NOT stop active session B! ---
        let stale_stop_by_id = ipc_call(
            json!({"action": "diag_share_stop", "sessionId": 1}),
            300,
        );
        assert_eq!(stale_stop_by_id["ignoredStaleStop"].as_bool(), Some(true));
        assert_eq!(stale_stop_by_id["active"].as_bool(), Some(true));
        assert_eq!(stale_stop_by_id["sessionId"].as_u64(), Some(b_session_id));

        let stale_stop_by_tok = ipc_call(
            json!({"action": "diag_share_stop", "clientToken": "tok-a1"}),
            300,
        );
        assert_eq!(stale_stop_by_tok["ignoredStaleStop"].as_bool(), Some(true));
        assert_eq!(stale_stop_by_tok["active"].as_bool(), Some(true));

        // --- H-03 Test B: `preserveExpiresAtMs` preserves sub-30s remaining TTL (never extending to 30s!) ---
        let target_exp_ms = now_unix_epoch_ms() + 1800; // 1.8 seconds remaining!
        let refreshed_short = ipc_call(
            json!({
                "action": "diag_share_start",
                "pluginDir": plugin_dir.to_string_lossy(),
                "locale": "zh-cn",
                "ttlSeconds": 600,
                "preserveExpiresAtMs": target_exp_ms,
                "bindLocalOnly": true,
                "clientToken": "tok-short",
            }),
            2000,
        );
        assert_eq!(refreshed_short["ok"].as_bool(), Some(true), "refreshed_short={refreshed_short}");
        assert_eq!(refreshed_short["expiresAtEpochMs"].as_u64(), Some(target_exp_ms));
        assert!(
            refreshed_short["remainingSeconds"].as_u64().unwrap() <= 2,
            "preserveExpiresAtMs must NOT extend remainingSeconds to >= 30s: {refreshed_short}"
        );

        // Already-expired `preserveExpiresAtMs` must stop cleanly without reviving share!
        let refreshed_expired = ipc_call(
            json!({
                "action": "diag_share_start",
                "pluginDir": plugin_dir.to_string_lossy(),
                "locale": "en",
                "ttlSeconds": 600,
                "preserveExpiresAtMs": now_unix_epoch_ms().saturating_sub(50),
                "bindLocalOnly": true,
                "clientToken": "tok-expired",
            }),
            1000,
        );
        assert_eq!(refreshed_expired["expired"].as_bool(), Some(true));
        assert_eq!(refreshed_expired["active"].as_bool(), Some(false));

        // --- T-09 & H-03 Test C: Pre-publish hook right after listener bind & BEFORE final publish lock!
        // Verify candidate listener NEVER accepts HTTP requests before publish and retires cleanly on cancel! ---
        diag_mgr.set_collection_hook_for_test(None);
        let prepub_pair = Arc::new((Mutex::new((0u64, 0u16, false)), Condvar::new()));
        let prepub_cb = Arc::clone(&prepub_pair);
        diag_mgr.set_pre_publish_hook_for_test(Some(Arc::new(move |my_gen: u64, port: u16| {
            let (lock, cvar) = &*prepub_cb;
            let mut g = lock.lock().unwrap();
            g.0 = my_gen;
            g.1 = port;
            cvar.notify_all();
            let deadline = Instant::now() + Duration::from_secs(3);
            while !g.2 {
                let rem = deadline.saturating_duration_since(Instant::now());
                assert!(!rem.is_zero(), "Pre-publish barrier timed out");
                let (ng, _) = cvar.wait_timeout(g, rem).unwrap();
                g = ng;
            }
        })));

        let sock_pre = sock_path.clone();
        let pdir_pre = plugin_dir.clone();
        let th_pre = thread::spawn(move || {
            let mut s = UnixStream::connect(&sock_pre).unwrap();
            let req = json!({
                "action": "diag_share_start",
                "pluginDir": pdir_pre.to_string_lossy(),
                "locale": "en",
                "ttlSeconds": 60,
                "bindLocalOnly": true,
                "clientToken": "tok-prepub",
            });
            writeln!(s, "{req}").unwrap();
            let mut line = String::new();
            BufReader::new(s).read_line(&mut line).unwrap();
            serde_json::from_str::<Value>(&line).unwrap()
        });

        let (_pre_gen, pre_port) = {
            let (lock, cvar) = &*prepub_pair;
            let mut g = lock.lock().unwrap();
            let deadline = Instant::now() + Duration::from_secs(3);
            while g.1 == 0 {
                let rem = deadline.saturating_duration_since(Instant::now());
                assert!(!rem.is_zero(), "Timed out waiting for pre-publish hook");
                let (ng, _) = cvar.wait_timeout(g, rem).unwrap();
                g = ng;
            }
            (g.0, g.1)
        };

        let stop_pre = ipc_call(
            json!({"action": "diag_share_stop", "clientToken": "tok-prepub"}),
            300,
        );
        assert_eq!(stop_pre["ok"].as_bool(), Some(true));

        let mut probe_conn = TcpStream::connect(("127.0.0.1", pre_port)).ok();
        if let Some(ref mut c) = probe_conn {
            let _ = c.set_read_timeout(Some(Duration::from_millis(250)));
            let _ = write!(c, "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        }

        {
            let (lock, cvar) = &*prepub_pair;
            let mut g = lock.lock().unwrap();
            g.2 = true;
            cvar.notify_all();
        }
        let res_pre = th_pre.join().unwrap();
        assert_eq!(res_pre["cancelled"].as_bool(), Some(true), "res_pre={res_pre}");

        if let Some(mut c) = probe_conn {
            let mut resp = String::new();
            let _ = c.read_to_string(&mut resp);
            assert!(
                !resp.contains("HTTP/1.1"),
                "Cancelled pre-publish candidate listener must NEVER serve any HTTP response: {resp}"
            );
        }
        diag_mgr.set_pre_publish_hook_for_test(None);

        let settle_deadline = Instant::now() + Duration::from_millis(400);
        while ipc_call(json!({"action": "diag_share_status"}), 200)["status"].as_str()
            != Some("stopped")
            && Instant::now() < settle_deadline
        {
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            ipc_call(json!({"action": "diag_share_status"}), 200)["status"].as_str(),
            Some("stopped")
        );

        let _ = ipc_call(json!({"action": "shutdown"}), 300);
        daemon_thread.join().unwrap();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn diagnostics_reports_rime_wanxiang_gram_asset_status_and_rejects_symlinks() {
        let tmp = std::env::temp_dir().join(format!("kb-diag-gram-test-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        let plugin_dir = tmp.join("plugin");
        fs::create_dir_all(&plugin_dir).unwrap();
        let paths = KBPaths::isolated_for_test(
            unsafe { libc::getuid() },
            tmp.join("home"),
            tmp.join("data"),
        );
        fs::create_dir_all(&paths.data_dir).unwrap();

        let (rep0, _) = build_whitelisted_diagnostic_report(&paths, &plugin_dir, &[]);
        assert_eq!(rep0["assets"]["rimeWanxiangGram"]["installed"].as_bool(), Some(false));

        let gdir = paths.bundles_dir().join("rime-wanxiang-gram");
        fs::create_dir_all(gdir.join("licenses")).unwrap();
        fs::write(gdir.join("wanxiang-lts-zh-hans.gram"), b"Rime::Grammar/1.0 stub").unwrap();
        fs::write(gdir.join("licenses/CC-BY-4.0.txt"), b"Attribution 4.0 International").unwrap();
        fs::write(
            gdir.join(".installed.json"),
            br#"{"version":"wanxiang-lts-20251207-r1","sha256":"f524299e34277883f36068ec2cd036bac91d16656c39f66279c91408aa0a742b"}"#,
        )
        .unwrap();

        let (rep1, _) = build_whitelisted_diagnostic_report(&paths, &plugin_dir, &[]);
        assert_eq!(rep1["assets"]["rimeWanxiangGram"]["installed"].as_bool(), Some(true));
        assert_eq!(rep1["assets"]["rimeWanxiangGram"]["hasReceipt"].as_bool(), Some(true));
        assert_eq!(
            rep1["assets"]["rimeWanxiangGram"]["version"].as_str(),
            Some("wanxiang-lts-20251207-r1")
        );
        assert_eq!(
            rep1["assets"]["rimeWanxiangGram"]["sha256Prefix"].as_str(),
            Some("f524299e3427")
        );

        // Symlinked license file MUST fail installed readiness!
        fs::remove_file(gdir.join("licenses/CC-BY-4.0.txt")).unwrap();
        let ext_lic = tmp.join("ext-cc.txt");
        fs::write(&ext_lic, b"outside").unwrap();
        std::os::unix::fs::symlink(&ext_lic, gdir.join("licenses/CC-BY-4.0.txt")).unwrap();
        let (rep2, _) = build_whitelisted_diagnostic_report(&paths, &plugin_dir, &[]);
        assert_eq!(rep2["assets"]["rimeWanxiangGram"]["installed"].as_bool(), Some(false));
        assert_eq!(rep2["assets"]["rimeWanxiangGram"]["staleReceipt"].as_bool(), Some(true));

        let _ = fs::remove_dir_all(&tmp);
    }

    struct MockKbCloudTransport {
        seen_tokens: std::sync::Mutex<Vec<String>>,
    }
    impl MockKbCloudTransport {
        fn new() -> Self {
            Self {
                seen_tokens: std::sync::Mutex::new(Vec::new()),
            }
        }
    }
    impl DiagnosticCloudTransport for MockKbCloudTransport {
        fn post_json(
            &self,
            path: &str,
            body: &[u8],
            headers: &[(&str, &str)],
            _timeout: Duration,
        ) -> Result<Vec<u8>, String> {
            assert_eq!(path, "/v1/diagnostics");
            let body_str = std::str::from_utf8(body).map_err(|e| e.to_string())?;
            let doc: Value = serde_json::from_slice(body).map_err(|e| e.to_string())?;
            assert_eq!(doc["plugin"]["name"].as_str(), Some("Keyboard Buddy"));
            let plugin_hdr = headers
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("X-Diag-Plugin"))
                .map(|(_, v)| *v);
            assert_eq!(plugin_hdr, Some("keyboard-buddy"));
            let diag_tok = headers
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("X-KB-Diag-Token"))
                .map(|(_, v)| *v)
                .unwrap_or("");
            assert!(is_valid_uuid_v4(diag_tok), "Expected valid UUID v4 X-KB-Diag-Token, got {diag_tok}");
            assert!(
                !body_str.contains(diag_tok),
                "Raw X-KB-Diag-Token must NEVER be embedded inside diagnostic JSON payload"
            );
            self.seen_tokens.lock().unwrap().push(diag_tok.to_string());
            let nonce = headers
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("X-KB-Nonce"))
                .map(|(_, v)| *v)
                .unwrap_or("");
            let body_sha = sha256_hex_bytes(body);
            let pow = sha256_hex_bytes(format!("kb-diag-v1:{body_sha}:{nonce}").as_bytes());
            assert!(pow.starts_with("000"), "12-bit PoW failed: {pow}");
            Ok(serde_json::to_vec(&json!({
                "ok": true,
                "code": "KB-8F3K-2A9C",
                "expires_at": 1_820_000_000i64,
                "retention_days": 90,
                "deduped": false,
            }))
            .unwrap())
        }
    }

    #[test]
    fn cloud_diagnostic_upload_solves_kb_pow_returns_kb_code_and_redacts_gateway_domain() {
        let tmp = std::env::temp_dir().join(format!("kb-diag-cloud-test-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        let plugin_dir = tmp.join("plugin");
        fs::create_dir_all(&plugin_dir).unwrap();
        let paths = KBPaths::isolated_for_test(
            unsafe { libc::getuid() },
            tmp.join("home"),
            tmp.join("data"),
        );
        fs::create_dir_all(&paths.data_dir).unwrap();
        let token_file = paths.data_dir.join(DIAG_UPLOAD_TOKEN_FILENAME);

        // Local export must NOT lazily generate diag-upload-token
        let _local_exp = export_diagnostic_report_with(&paths, &plugin_dir, &[], None, None).unwrap();
        assert!(!token_file.exists(), "Local diagnostic export must not create upload token");

        let transport = MockKbCloudTransport::new();
        let res = upload_diagnostic_report_with(
            &paths,
            &plugin_dir,
            " VOICE ",
            &[],
            None,
            None,
            &transport,
        )
        .unwrap();
        assert_eq!(res["ok"].as_bool(), Some(true));
        assert_eq!(res["code"].as_str(), Some("KB-8F3K-2A9C"));
        assert_eq!(res["category"].as_str(), Some("voice"));
        assert_eq!(res["retentionDays"].as_i64(), Some(90));
        assert!(res["sizeBytes"].as_u64().unwrap_or(0) > 100);
        assert!(res["sizeBytes"].as_u64().unwrap_or(0) <= MAX_DIAGNOSTIC_REPORT_BYTES as u64);

        let tok_meta = fs::symlink_metadata(&token_file).unwrap();
        assert!(tok_meta.file_type().is_file());
        assert_eq!(tok_meta.mode() & 0o777, 0o600, "diag-upload-token must be mode 0600");

        // Second upload from same installation must reuse identical token for device clustering
        let _res2 = upload_diagnostic_report_with(
            &paths,
            &plugin_dir,
            "ime",
            &[],
            None,
            None,
            &transport,
        )
        .unwrap();
        let tokens = transport.seen_tokens.lock().unwrap().clone();
        assert_eq!(tokens.len(), 2);
        assert_eq!(tokens[0], tokens[1], "Repeated uploads from same device must share token");

        // Deleting local token rotates cleanly on next upload
        fs::remove_file(&token_file).unwrap();
        let _res3 = upload_diagnostic_report_with(
            &paths,
            &plugin_dir,
            "swipe",
            &[],
            None,
            None,
            &transport,
        )
        .unwrap();
        let tokens_after = transport.seen_tokens.lock().unwrap().clone();
        assert_ne!(tokens_after[2], tokens[0], "Deleting token file must rotate upload token");

        // Symlinked token file must be refused fail-closed
        fs::remove_file(&token_file).unwrap();
        std::os::unix::fs::symlink("/etc/hostname", &token_file).unwrap();
        assert!(get_or_create_diag_upload_token(&paths).is_err());
        fs::remove_file(&token_file).unwrap();

        let redacted = sanitize_diag_gateway_error("curl: (6) Could not resolve host: diag.192168233.xyz");
        assert!(!redacted.contains("192168233.xyz"));
        assert_eq!(normalize_kb_diag_category("swipe"), "swipe");
        assert_eq!(normalize_kb_diag_category("unknown"), "general");

        let _ = fs::remove_dir_all(&tmp);
    }
}
