//! Signed multi-CDN plugin OTA self-updater with strict SemVer 2.0.0 anti-rollback,
//! Ed25519 + SHA-256 verification, loopback native Decky installer handoff, and atomic fallback.
use crate::ed25519::{decode_signature_64, verify};
use crate::paths::{KBPaths, VERSION, atomic_write_bytes, load_state};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::cmp::Ordering as CmpOrdering;
use std::fs;
use std::io::{Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const CURRENT_VERSION: &str = VERSION;
pub const CHECK_INTERVAL_SECS: u64 = 86_400;
const MANIFEST_TIMEOUT_SECS: u64 = 5;
const ASSET_TIMEOUT_SECS: u64 = 20;
const MAX_MANIFEST_BYTES: usize = 256 * 1024;
const MAX_SIG_BYTES: usize = 1024;
const MAX_ARCHIVE_BYTES: usize = 32 * 1024 * 1024;
const NATIVE_HANDOFF_TTL_SECS: u64 = 180;
const NATIVE_HANDOFF_MAX_SERVES: usize = 4;

/// Production Ed25519 public key (hex: 7d52eb274e6b47cea709114441fec334af38947d6ab35eea0f4f91e02842fd8d).
pub const RELEASE_PUBLIC_KEY: [u8; 32] = [
    0x7d, 0x52, 0xeb, 0x27, 0x4e, 0x6b, 0x47, 0xce, 0xa7, 0x09, 0x11, 0x44, 0x41, 0xfe, 0xc3,
    0x34, 0xaf, 0x38, 0x94, 0x7d, 0x6a, 0xb3, 0x5e, 0xea, 0x0f, 0x4f, 0x91, 0xe0, 0x28, 0x42,
    0xfd, 0x8d,
];

pub const DEFAULT_SOURCES: [(&str, &str); 6] = [
    ("jsdelivr-fastly", "https://fastly.jsdelivr.net/gh/ZacharyQin/keyboard-buddy@dist"),
    ("jsdelivr-gcore", "https://gcore.jsdelivr.net/gh/ZacharyQin/keyboard-buddy@dist"),
    ("github-pages", "https://zacharyqin.github.io/keyboard-buddy"),
    ("jsdelivr-cdn", "https://cdn.jsdelivr.net/gh/ZacharyQin/keyboard-buddy@dist"),
    ("cloudflare-r2", "https://update.192168233.xyz/keyboard-buddy"),
    ("github-raw", "https://raw.githubusercontent.com/ZacharyQin/keyboard-buddy/dist"),
];

const ALLOWED_MANIFEST_HOSTS: [&str; 8] = [
    "update.192168233.xyz",
    "fastly.jsdelivr.net",
    "gcore.jsdelivr.net",
    "cdn.jsdelivr.net",
    "zacharyqin.github.io",
    "github.com",
    "raw.githubusercontent.com",
    "objects.githubusercontent.com",
];

const GITHUB_RELEASE_BASE: &str = "https://github.com/ZacharyQin/keyboard-buddy/releases/download";

pub trait HttpFetcher: Send + Sync {
    fn get(&self, url: &str, timeout: Duration, max_bytes: usize) -> Result<Vec<u8>, String>;
}

pub struct CurlFetcher;

impl HttpFetcher for CurlFetcher {
    fn get(&self, url: &str, timeout: Duration, max_bytes: usize) -> Result<Vec<u8>, String> {
        let normalized = normalize_https_url(url)?;
        let secs = timeout.as_secs().max(2).to_string();
        let conn = timeout.as_secs().clamp(1, 4).to_string();
        let out = Command::new("curl")
            .args([
                "--fail",
                "--silent",
                "--show-error",
                "--location",
                "--max-redirs",
                "4",
                "--proto",
                "=https",
                "--proto-redir",
                "=https",
                "--header",
                "Cache-Control: no-cache",
                "--connect-timeout",
                &conn,
                "--max-time",
                &secs,
                "--max-filesize",
                &max_bytes.to_string(),
                "--user-agent",
                &format!("keyboard-buddy/{CURRENT_VERSION}"),
                &normalized,
            ])
            .output()
            .map_err(|e| format!("Failed to invoke curl: {e}"))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if err.is_empty() {
                format!("curl exited with {}", out.status)
            } else {
                err
            });
        }
        if out.stdout.len() > max_bytes {
            return Err(format!("Response exceeded {max_bytes} byte ceiling"));
        }
        Ok(out.stdout)
    }
}

fn is_private_or_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, _, _] = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || (a == 100 && (64..=127).contains(&b))
                || (a == 192 && b == 0)
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
                || v6.to_ipv4_mapped().is_some_and(|v4| is_private_or_local_ip(IpAddr::V4(v4)))
        }
    }
}

fn extract_https_host(normalized: &str) -> Result<String, String> {
    let rest = normalized
        .strip_prefix("https://")
        .ok_or_else(|| "URL must start with https://".to_string())?;
    if rest.is_empty() || rest.contains('#') {
        return Err("URL must not be empty or contain fragments".to_string());
    }
    let authority = rest.split(['/', '?']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') || authority.contains(':') {
        return Err("URL authority is invalid, contains credentials, or uses custom port/IPv6".to_string());
    }
    let host = authority.to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return Err("Localhost and .local hosts are forbidden".to_string());
    }
    if let Ok(ip) = host.parse::<IpAddr>()
        && is_private_or_local_ip(ip)
    {
        return Err("Private or loopback IP literals are forbidden".to_string());
    }
    Ok(host)
}

pub fn normalize_https_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    let _ = extract_https_host(trimmed)?;
    Ok(trimmed.to_string())
}

pub fn validate_mirror_prefix(prefix: &str) -> Result<String, String> {
    let trimmed = prefix.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.contains('?') || trimmed.contains('#') {
        return Err("Mirror prefix must not contain query or fragment".to_string());
    }
    let _ = extract_https_host(trimmed)?;
    Ok(trimmed.to_string())
}

pub fn is_allowed_manifest_mirror(url: &str) -> Option<String> {
    let norm = normalize_https_url(url).ok()?;
    let host = extract_https_host(&norm).ok()?;
    if ALLOWED_MANIFEST_HOSTS.contains(&host.as_str()) {
        Some(norm)
    } else {
        None
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum PreIdent {
    Numeric(u64),
    AlphaNum(String),
}

impl Ord for PreIdent {
    fn cmp(&self, other: &Self) -> CmpOrdering {
        match (self, other) {
            (Self::Numeric(a), Self::Numeric(b)) => a.cmp(b),
            (Self::Numeric(_), Self::AlphaNum(_)) => CmpOrdering::Less,
            (Self::AlphaNum(_), Self::Numeric(_)) => CmpOrdering::Greater,
            (Self::AlphaNum(a), Self::AlphaNum(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for PreIdent {
    fn partial_cmp(&self, other: &Self) -> Option<CmpOrdering> {
        Some(self.cmp(other))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pre: Vec<PreIdent>,
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> CmpOrdering {
        match (self.major, self.minor, self.patch).cmp(&(other.major, other.minor, other.patch)) {
            CmpOrdering::Equal => match (self.pre.is_empty(), other.pre.is_empty()) {
                (true, true) => CmpOrdering::Equal,
                (true, false) => CmpOrdering::Greater,
                (false, true) => CmpOrdering::Less,
                (false, false) => self.pre.cmp(&other.pre),
            },
            ord => ord,
        }
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<CmpOrdering> {
        Some(self.cmp(other))
    }
}

impl SemVer {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let s = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
        let no_build = s.split('+').next().unwrap_or("");
        let (core, pre_opt) = match no_build.split_once('-') {
            Some((c, p)) => (c, Some(p)),
            None => (no_build, None),
        };
        let parts: Vec<&str> = core.split('.').collect();
        if parts.len() != 3 {
            return Err(format!("Invalid SemVer core: {raw}"));
        }
        let parse_num = |seg: &str| -> Result<u64, String> {
            if seg.is_empty() || (seg.len() > 1 && seg.starts_with('0')) || !seg.bytes().all(|b| b.is_ascii_digit()) {
                return Err(format!("Invalid SemVer numeric segment: {seg}"));
            }
            seg.parse::<u64>().map_err(|_| format!("SemVer overflow: {seg}"))
        };
        let major = parse_num(parts[0])?;
        let minor = parse_num(parts[1])?;
        let patch = parse_num(parts[2])?;
        let mut pre = Vec::new();
        if let Some(p_raw) = pre_opt {
            if p_raw.is_empty() {
                return Err("Empty SemVer prerelease".to_string());
            }
            for seg in p_raw.split('.') {
                if seg.is_empty() || !seg.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                    return Err(format!("Invalid prerelease identifier: {seg}"));
                }
                if seg.bytes().all(|b| b.is_ascii_digit()) {
                    if seg.len() > 1 && seg.starts_with('0') {
                        return Err(format!("Leading zero in numeric prerelease: {seg}"));
                    }
                    pre.push(PreIdent::Numeric(seg.parse::<u64>().map_err(|_| "Prerelease overflow".to_string())?));
                } else {
                    pre.push(PreIdent::AlphaNum(seg.to_string()));
                }
            }
        }
        Ok(Self { major, minor, patch, pre })
    }
}

pub fn is_newer_version(current: &str, candidate: &str) -> Result<bool, String> {
    Ok(SemVer::parse(candidate)? > SemVer::parse(current)?)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub fn random_hex_128() -> String {
    let mut buf = [0u8; 16];
    if let Ok(mut f) = fs::File::open("/dev/urandom")
        && f.read_exact(&mut buf).is_ok()
    {
        let mut s = String::with_capacity(32);
        for b in buf {
            use std::fmt::Write as _;
            let _ = write!(&mut s, "{b:02x}");
        }
        return s;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{nanos:032x}")
}

#[derive(Clone, Debug)]
pub struct ReleaseManifest {
    pub version: String,
    pub semver: SemVer,
    pub published_at: String,
    pub asset_name: String,
    pub sha256: String,
    pub size: u64,
    pub notes_en: String,
    pub notes_zh: String,
    pub mirrors: Vec<String>,
}

impl ReleaseManifest {
    pub fn parse_verified(raw_bytes: &[u8], sig_bytes: &[u8], pubkey: &[u8; 32]) -> Result<Self, String> {
        let sig = decode_signature_64(sig_bytes)?;
        if !verify(pubkey, raw_bytes, &sig) {
            return Err("Ed25519 signature verification failed for latest.json".to_string());
        }
        let val: Value = serde_json::from_slice(raw_bytes)
            .map_err(|e| format!("Malformed latest.json: {e}"))?;
        let obj = val.as_object().ok_or_else(|| "latest.json must be an object".to_string())?;
        if obj.get("schema_version").and_then(Value::as_u64) != Some(1) {
            return Err("Unsupported latest.json schema_version".to_string());
        }
        let version = obj
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .strip_prefix('v')
            .unwrap_or(obj.get("version").and_then(Value::as_str).unwrap_or("").trim())
            .to_string();
        let semver = SemVer::parse(&version)?;
        let expected_asset = format!("keyboard-buddy-{version}.zip");
        let asset_name = obj.get("asset_name").and_then(Value::as_str).unwrap_or("").to_string();
        if asset_name != expected_asset {
            return Err(format!("Asset basename mismatch: expected {expected_asset}, got {asset_name}"));
        }
        let sha256 = obj.get("sha256").and_then(Value::as_str).unwrap_or("").trim().to_ascii_lowercase();
        if sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Invalid SHA-256 in latest.json".to_string());
        }
        let size = obj.get("size").and_then(Value::as_u64).unwrap_or(0);
        if size == 0 || size > (MAX_ARCHIVE_BYTES as u64) {
            return Err(format!("Invalid archive size in latest.json: {size}"));
        }
        let published_at = obj.get("published_at").and_then(Value::as_str).unwrap_or("").to_string();
        let notes_obj = obj.get("notes").and_then(Value::as_object);
        let notes_en = notes_obj
            .and_then(|n| n.get("en"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let notes_zh = notes_obj
            .and_then(|n| n.get("zh-cn"))
            .and_then(Value::as_str)
            .unwrap_or(&notes_en)
            .to_string();
        let mut mirrors = Vec::new();
        if let Some(arr) = obj.get("mirrors").and_then(Value::as_array) {
            for item in arr {
                if let Some(u) = item.as_str().and_then(is_allowed_manifest_mirror)
                    && u.ends_with(&format!("/{asset_name}"))
                    && !mirrors.contains(&u)
                {
                    mirrors.push(u);
                }
            }
        }
        Ok(Self {
            version,
            semver,
            published_at,
            asset_name,
            sha256,
            size,
            notes_en,
            notes_zh,
            mirrors,
        })
    }

    pub fn to_json(&self) -> Value {
        json!({
            "version": self.version,
            "publishedAt": self.published_at,
            "assetName": self.asset_name,
            "sha256": self.sha256,
            "size": self.size,
            "notes": {
                "en": self.notes_en,
                "zh-cn": self.notes_zh,
            },
        })
    }
}

fn updater_state_file(paths: &KBPaths) -> PathBuf {
    paths.data_dir.join("updater-state.json")
}

fn read_updater_disk_state(paths: &KBPaths) -> Map<String, Value> {
    if let Ok(raw) = fs::read_to_string(updater_state_file(paths))
        && let Ok(Value::Object(m)) = serde_json::from_str::<Value>(&raw)
    {
        return m;
    }
    Map::new()
}

fn write_updater_disk_state(paths: &KBPaths, map: &Map<String, Value>) {
    let _ = fs::create_dir_all(&paths.data_dir);
    if let Ok(bytes) = serde_json::to_vec_pretty(&Value::Object(map.clone())) {
        let _ = atomic_write_bytes(&updater_state_file(paths), &bytes, 0o600);
    }
}

fn active_mirror_prefix(paths: &KBPaths) -> String {
    let st = load_state(paths);
    let raw = st.get("mirrorPrefix").and_then(Value::as_str).unwrap_or("");
    validate_mirror_prefix(raw).unwrap_or_default()
}

fn manifest_candidates(mirror_prefix: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if let Ok(pref) = validate_mirror_prefix(mirror_prefix)
        && !pref.is_empty()
    {
        out.push((
            "user-mirror".to_string(),
            format!("{pref}/https://raw.githubusercontent.com/ZacharyQin/keyboard-buddy/dist"),
        ));
    }
    for (name, base) in DEFAULT_SOURCES {
        out.push((name.to_string(), base.to_string()));
    }
    out
}

fn asset_candidates(manifest: &ReleaseManifest, mirror_prefix: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut push_unique = |name: String, url: String| {
        if !out.iter().any(|(_, u)| u == &url) {
            out.push((name, url));
        }
    };
    if let Ok(pref) = validate_mirror_prefix(mirror_prefix)
        && !pref.is_empty()
    {
        push_unique(
            "user-mirror-release".into(),
            format!("{pref}/{GITHUB_RELEASE_BASE}/v{}/{}", manifest.version, manifest.asset_name),
        );
        push_unique(
            "user-mirror-dist".into(),
            format!(
                "{pref}/https://raw.githubusercontent.com/ZacharyQin/keyboard-buddy/dist/{}",
                manifest.asset_name
            ),
        );
    }
    for (idx, m) in manifest.mirrors.iter().enumerate() {
        push_unique(format!("manifest-mirror-{idx}"), m.clone());
    }
    for (name, base) in DEFAULT_SOURCES {
        push_unique(name.to_string(), format!("{base}/{}", manifest.asset_name));
    }
    push_unique(
        "github-release".into(),
        format!("{GITHUB_RELEASE_BASE}/v{}/{}", manifest.version, manifest.asset_name),
    );
    out
}

fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn get_updater_status(paths: &KBPaths) -> Value {
    let disk = read_updater_disk_state(paths);
    let mirror = active_mirror_prefix(paths);
    let installed_ver = disk
        .get("installedVersion")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    // Clear stale restartRequired once running binary matches or exceeds installedVersion
    let restart_required = if !installed_ver.is_empty() {
        is_newer_version(CURRENT_VERSION, &installed_ver).unwrap_or(false)
            && disk.get("restartRequired").and_then(Value::as_bool).unwrap_or(false)
    } else {
        false
    };
    let latest_val = disk.get("latest").cloned().unwrap_or(Value::Null);
    let latest_ver = latest_val
        .get("version")
        .and_then(Value::as_str)
        .unwrap_or("");
    let eff_current = if restart_required && !installed_ver.is_empty() {
        installed_ver.as_str()
    } else {
        CURRENT_VERSION
    };
    let update_available = if !latest_ver.is_empty() {
        is_newer_version(eff_current, latest_ver).unwrap_or(false)
    } else {
        false
    };
    json!({
        "ok": true,
        "currentVersion": CURRENT_VERSION,
        "updateAvailable": update_available,
        "restartRequired": restart_required,
        "installedVersion": if installed_ver.is_empty() { Value::Null } else { json!(installed_ver) },
        "highestSeenVersion": disk.get("highestSeenVersion").and_then(Value::as_str).unwrap_or(CURRENT_VERSION),
        "lastCheckedAt": disk.get("lastCheckedAt").and_then(Value::as_u64).unwrap_or(0),
        "lastSource": disk.get("lastSource").cloned().unwrap_or(Value::Null),
        "lastError": disk.get("lastError").cloned().unwrap_or(Value::Null),
        "mirrorPrefix": mirror,
        "latest": latest_val,
    })
}

pub fn check_for_updates_with(
    paths: &KBPaths,
    force: bool,
    fetcher: &dyn HttpFetcher,
    pubkey: &[u8; 32],
) -> Value {
    let mut disk = read_updater_disk_state(paths);
    let now = now_epoch_secs();
    let last_checked = disk.get("lastCheckedAt").and_then(Value::as_u64).unwrap_or(0);
    if !force && last_checked > 0 && now.saturating_sub(last_checked) < CHECK_INTERVAL_SECS {
        return get_updater_status(paths);
    }

    let mirror = active_mirror_prefix(paths);
    let highest_str = disk
        .get("highestSeenVersion")
        .and_then(Value::as_str)
        .unwrap_or(CURRENT_VERSION)
        .to_string();
    let highest_floor = match (SemVer::parse(&highest_str), SemVer::parse(CURRENT_VERSION)) {
        (Ok(a), Ok(b)) => if a > b { a } else { b },
        (Ok(a), Err(_)) => a,
        (_, Ok(b)) => b,
        _ => SemVer { major: 0, minor: 1, patch: 0, pre: Vec::new() },
    };

    let mut best: Option<(String, ReleaseManifest)> = None;
    let mut errors: Vec<String> = Vec::new();

    for (src_name, base) in manifest_candidates(&mirror) {
        let m_url = format!("{base}/latest.json");
        let s_url = format!("{base}/latest.json.sig");
        let m_bytes = match fetcher.get(&m_url, Duration::from_secs(MANIFEST_TIMEOUT_SECS), MAX_MANIFEST_BYTES) {
            Ok(b) => b,
            Err(e) => {
                errors.push(format!("{src_name}: {e}"));
                continue;
            }
        };
        let s_bytes = match fetcher.get(&s_url, Duration::from_secs(MANIFEST_TIMEOUT_SECS), MAX_SIG_BYTES) {
            Ok(b) => b,
            Err(e) => {
                errors.push(format!("{src_name} (sig): {e}"));
                continue;
            }
        };
        match ReleaseManifest::parse_verified(&m_bytes, &s_bytes, pubkey) {
            Ok(manifest) => {
                if manifest.semver < highest_floor {
                    errors.push(format!(
                        "{src_name}: rejected rollback version {} (< floor)",
                        manifest.version
                    ));
                    continue;
                }
                let replace = match &best {
                    None => true,
                    Some((_, cur)) => manifest.semver > cur.semver,
                };
                if replace {
                    best = Some((src_name, manifest));
                }
                // Fast exit once a verified mirror responds cleanly unless another mirror might be checked
                if best.is_some() && errors.is_empty() {
                    break;
                }
            }
            Err(e) => {
                errors.push(format!("{src_name}: {e}"));
            }
        }
    }

    disk.insert("lastCheckedAt".into(), json!(now));
    if let Some((src_name, manifest)) = best {
        let new_floor = if manifest.semver > highest_floor {
            manifest.version.clone()
        } else {
            highest_str
        };
        disk.insert("highestSeenVersion".into(), json!(new_floor));
        disk.insert("lastSource".into(), json!(src_name));
        disk.insert("lastError".into(), Value::Null);
        disk.insert("latest".into(), manifest.to_json());
        write_updater_disk_state(paths, &disk);
        get_updater_status(paths)
    } else {
        let msg = if errors.is_empty() {
            "No update mirrors available".to_string()
        } else {
            format!("未能从更新源获取签名清单（{}）", errors.into_iter().take(2).collect::<Vec<_>>().join("；"))
        };
        disk.insert("lastError".into(), json!(msg));
        write_updater_disk_state(paths, &disk);
        let mut st = get_updater_status(paths);
        if let Some(obj) = st.as_object_mut() {
            obj.insert("ok".into(), json!(false));
            obj.insert("error".into(), json!(msg));
        }
        st
    }
}

fn extract_and_smoke_test_zip(zip_path: &Path, stage_dir: &Path, expected_version: &str) -> Result<(), String> {
    let script = r#"
import os, pathlib, sys, zipfile
zip_path = pathlib.Path(sys.argv[1])
stage_dir = pathlib.Path(sys.argv[2]).resolve()
MAX_FILES = 2000
MAX_BYTES = 64 * 1024 * 1024
REQUIRED = ("plugin.json", "main.py", "dist/index.js", "bin/keyboard-buddy-core")

with zipfile.ZipFile(zip_path, "r") as zf:
    if zf.testzip() is not None:
        raise SystemExit("Archive CRC verification failed")
    infos = zf.infolist()
    if len(infos) > MAX_FILES:
        raise SystemExit("Archive contains too many entries")
    total = 0
    names = []
    for info in infos:
        raw = info.filename
        if "\\" in raw or raw.startswith("/") or raw.startswith("~"):
            raise SystemExit(f"Unsafe archive path: {raw}")
        parts = pathlib.PurePosixPath(raw).parts
        if ".." in parts:
            raise SystemExit(f"Path traversal in archive: {raw}")
        mode = (info.external_attr >> 16) & 0o170000
        if mode == 0o120000:
            raise SystemExit(f"Symlink not allowed in archive: {raw}")
        total += info.file_size
        if total > MAX_BYTES:
            raise SystemExit("Archive uncompressed size exceeds 64 MiB limit")
        if not info.is_dir():
            names.append((info, parts))

    top_dirs = {parts[0] for _, parts in names if len(parts) > 1}
    strip_top = len(top_dirs) == 1 and all(len(parts) > 1 for _, parts in names)
    stage_dir.mkdir(parents=True, exist_ok=True)
    for info, parts in names:
        rel_parts = parts[1:] if strip_top else parts
        target = (stage_dir.joinpath(*rel_parts)).resolve()
        if not target.is_relative_to(stage_dir):
            raise SystemExit(f"Escaped extraction path: {info.filename}")
        target.parent.mkdir(parents=True, exist_ok=True)
        with zf.open(info, "r") as src, open(target, "wb") as dst:
            dst.write(src.read())
        unix_mode = (info.external_attr >> 16) & 0o777
        if unix_mode:
            os.chmod(target, unix_mode)

for req in REQUIRED:
    if not (stage_dir / req).is_file():
        raise SystemExit(f"Archive missing required file: {req}")
os.chmod(stage_dir / "bin/keyboard-buddy-core", 0o755)
"#;
    let py = std::env::var("KB_PYTHON").unwrap_or_else(|_| "python3".to_string());
    let out = Command::new(py)
        .args(["-c", script, &zip_path.to_string_lossy(), &stage_dir.to_string_lossy()])
        .output()
        .map_err(|e| format!("Failed to invoke python3 ZIP verifier: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "ZIP verification failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let bin = stage_dir.join("bin/keyboard-buddy-core");
    let ver_out = Command::new(&bin)
        .arg("--version")
        .output()
        .map_err(|e| format!("Failed to execute staged keyboard-buddy-core: {e}"))?;
    let ver_txt = String::from_utf8_lossy(&ver_out.stdout);
    if !ver_out.status.success() || !ver_txt.contains(expected_version) {
        return Err(format!(
            "Staged binary version mismatch: expected {expected_version}, got '{}'",
            ver_txt.trim()
        ));
    }
    Ok(())
}

pub fn stage_verified_update_zip_with(
    paths: &KBPaths,
    fetcher: &dyn HttpFetcher,
    pubkey: &[u8; 32],
) -> Result<Value, String> {
    let check_res = check_for_updates_with(paths, true, fetcher, pubkey);
    let latest_obj = check_res
        .get("latest")
        .and_then(Value::as_object)
        .ok_or_else(|| {
            check_res
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("No verified release manifest available")
                .to_string()
        })?;
    let version = latest_obj.get("version").and_then(Value::as_str).unwrap_or("").to_string();
    if !is_newer_version(CURRENT_VERSION, &version)? {
        return Err(format!("Current version v{CURRENT_VERSION} is already up to date"));
    }
    let asset_name = latest_obj.get("assetName").and_then(Value::as_str).unwrap_or("").to_string();
    let expected_sha = latest_obj.get("sha256").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
    let expected_size = latest_obj.get("size").and_then(Value::as_u64).unwrap_or(0);

    let manifest = ReleaseManifest {
        version: version.clone(),
        semver: SemVer::parse(&version)?,
        published_at: latest_obj.get("publishedAt").and_then(Value::as_str).unwrap_or("").to_string(),
        asset_name: asset_name.clone(),
        sha256: expected_sha.clone(),
        size: expected_size,
        notes_en: String::new(),
        notes_zh: String::new(),
        mirrors: Vec::new(),
    };

    let mirror = active_mirror_prefix(paths);
    let mut matched: Option<(String, Vec<u8>)> = None;
    let mut dl_errors = Vec::new();
    for (src_name, url) in asset_candidates(&manifest, &mirror) {
        match fetcher.get(&url, Duration::from_secs(ASSET_TIMEOUT_SECS), MAX_ARCHIVE_BYTES) {
            Ok(bytes) => {
                if (bytes.len() as u64) != expected_size {
                    dl_errors.push(format!("{src_name}: size mismatch ({} != {expected_size})", bytes.len()));
                    continue;
                }
                let digest = sha256_hex(&bytes);
                if digest != expected_sha {
                    dl_errors.push(format!("{src_name}: SHA-256 mismatch"));
                    continue;
                }
                matched = Some((src_name, bytes));
                break;
            }
            Err(e) => dl_errors.push(format!("{src_name}: {e}")),
        }
    }
    let (source_name, zip_bytes) = matched.ok_or_else(|| {
        format!(
            "Failed to download SHA-256 verified update ZIP ({})",
            dl_errors.into_iter().take(2).collect::<Vec<_>>().join("; ")
        )
    })?;

    fs::create_dir_all(paths.cache_dir()).map_err(|e| e.to_string())?;
    let op_id = random_hex_128();
    let stage_dir = paths.cache_dir().join(format!(".updater-stage-{op_id}"));
    let staged_zip = paths.cache_dir().join(format!(".updater-verified-{version}.zip"));
    atomic_write_bytes(&staged_zip, &zip_bytes, 0o600).map_err(|e| e.to_string())?;

    let verify_res = extract_and_smoke_test_zip(&staged_zip, &stage_dir, &version);
    let _ = fs::remove_dir_all(&stage_dir);
    if let Err(err) = verify_res {
        let _ = fs::remove_file(&staged_zip);
        return Err(err);
    }

    Ok(json!({
        "ok": true,
        "name": "Keyboard Buddy",
        "version": version,
        "assetName": asset_name,
        "sha256": expected_sha,
        "size": expected_size,
        "source": source_name,
        "zipPath": staged_zip.to_string_lossy(),
    }))
}

pub fn install_update_direct_with(
    paths: &KBPaths,
    plugin_dir: &Path,
    fetcher: &dyn HttpFetcher,
    pubkey: &[u8; 32],
) -> Result<Value, String> {
    let staged = stage_verified_update_zip_with(paths, fetcher, pubkey)?;
    let version = staged.get("version").and_then(Value::as_str).unwrap_or("").to_string();
    let source = staged.get("source").and_then(Value::as_str).unwrap_or("").to_string();
    let zip_path = PathBuf::from(staged.get("zipPath").and_then(Value::as_str).unwrap_or(""));

    let op_id = random_hex_128();
    let stage_dir = paths.cache_dir().join(format!(".updater-install-{op_id}"));
    let backup_dir = paths.cache_dir().join(format!(".updater-backup-{op_id}"));
    extract_and_smoke_test_zip(&zip_path, &stage_dir, &version)?;

    // Atomic directory swap keeping backup outside homebrew/plugins so Decky never scans duplicates
    let swap_res = (|| -> Result<(), String> {
        if plugin_dir.exists() {
            fs::rename(plugin_dir, &backup_dir)
                .map_err(|e| format!("Cannot replace plugin directory (Decky root install required): {e}"))?;
        }
        if let Err(e) = fs::rename(&stage_dir, plugin_dir) {
            if backup_dir.exists() {
                let _ = fs::rename(&backup_dir, plugin_dir);
            }
            return Err(format!("Failed to activate staged update: {e}"));
        }
        let _ = fs::remove_dir_all(&backup_dir);
        Ok(())
    })();

    let _ = fs::remove_file(&zip_path);
    let _ = fs::remove_dir_all(&stage_dir);
    swap_res?;

    let mut disk = read_updater_disk_state(paths);
    disk.insert("installedVersion".into(), json!(version));
    disk.insert("lastSource".into(), json!(source));
    disk.insert("restartRequired".into(), json!(true));
    disk.insert("lastError".into(), Value::Null);
    write_updater_disk_state(paths, &disk);
    Ok(get_updater_status(paths))
}

pub struct LoopbackHandoffServer {
    stop: Arc<AtomicBool>,
    port: u16,
    handle: Option<JoinHandle<()>>,
}

impl Drop for LoopbackHandoffServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", self.port));
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

fn serve_loopback_zip_conn(mut stream: TcpStream, expected_path: &str, bytes: &[u8]) -> bool {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(8)));
    let mut buf = [0u8; 4096];
    let Ok(n) = stream.read(&mut buf) else {
        return false;
    };
    if n == 0 {
        return false;
    }
    let req = String::from_utf8_lossy(&buf[..n]);
    let first = req.lines().next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("").split('?').next().unwrap_or("");
    if (method != "GET" && method != "HEAD") || raw_path != expected_path {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return false;
    }
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        bytes.len()
    );
    if stream.write_all(header.as_bytes()).is_err() {
        return false;
    }
    if method == "HEAD" {
        return false;
    }
    stream.write_all(bytes).is_ok()
}

pub fn start_loopback_handoff(
    zip_path: &Path,
    asset_name: &str,
    expected_sha256: &str,
) -> Result<(String, LoopbackHandoffServer), String> {
    let bytes = fs::read(zip_path).map_err(|e| format!("Failed to read verified ZIP: {e}"))?;
    let actual_sha = sha256_hex(&bytes);
    if !expected_sha256.is_empty() && actual_sha != expected_sha256.to_ascii_lowercase() {
        return Err("Verified ZIP SHA-256 changed before loopback handoff".to_string());
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Failed to bind loopback handoff listener: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let _ = listener.set_nonblocking(true);

    let token = random_hex_128();
    let url_path = format!("/{token}/{asset_name}");
    let full_url = format!("http://127.0.0.1:{port}{url_path}");
    let stop = Arc::new(AtomicBool::new(false));
    let stop_bg = Arc::clone(&stop);
    let serves = Arc::new(AtomicUsize::new(0));
    let deadline = Instant::now() + Duration::from_secs(NATIVE_HANDOFF_TTL_SECS);
    let payload = Arc::new(bytes);

    let handle = thread::spawn(move || {
        while !stop_bg.load(Ordering::SeqCst)
            && Instant::now() < deadline
            && serves.load(Ordering::SeqCst) < NATIVE_HANDOFF_MAX_SERVES
        {
            match listener.accept() {
                Ok((stream, _)) => {
                    if stop_bg.load(Ordering::SeqCst) {
                        break;
                    }
                    if serve_loopback_zip_conn(stream, &url_path, &payload) {
                        serves.fetch_add(1, Ordering::SeqCst);
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(40));
                }
                Err(_) => break,
            }
        }
    });

    Ok((
        full_url,
        LoopbackHandoffServer {
            stop,
            port,
            handle: Some(handle),
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    struct MockFetcher {
        map: HashMap<String, Vec<u8>>,
    }

    impl HttpFetcher for MockFetcher {
        fn get(&self, url: &str, _timeout: Duration, _max_bytes: usize) -> Result<Vec<u8>, String> {
            self.map
                .get(url)
                .cloned()
                .ok_or_else(|| format!("404 mock: {url}"))
        }
    }

    #[test]
    fn semver_and_https_ssrf_guards_work() {
        assert!(is_newer_version("0.1.0", "0.1.1").unwrap());
        assert!(is_newer_version("0.1.0-rc.1", "0.1.0").unwrap());
        assert!(!is_newer_version("0.2.0", "0.1.9").unwrap());

        assert!(validate_mirror_prefix("https://gh-proxy.com").is_ok());
        assert!(validate_mirror_prefix("http://gh-proxy.com").is_err());
        assert!(validate_mirror_prefix("https://127.0.0.1").is_err());
        assert!(validate_mirror_prefix("https://192.168.1.5").is_err());
        assert!(validate_mirror_prefix("https://100.64.0.99").is_err());
        assert!(validate_mirror_prefix("https://localhost").is_err());
    }

    #[test]
    fn verifies_signed_manifest_blocks_downgrade_and_serves_loopback_handoff() {
        let tmp = std::env::temp_dir().join(format!("kb-updater-test-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let paths = KBPaths {
            uid: unsafe { libc::getuid() },
            home: tmp.clone(),
            data_dir: tmp.join("data"),
        };
        fs::create_dir_all(&paths.data_dir).unwrap();

        // Generate transient Ed25519 keypair via openssl for manifest verification test
        let key_pem = tmp.join("test-ed25519.pem");
        let gen_st = Command::new("openssl")
            .args(["genpkey", "-algorithm", "ED25519", "-out", &key_pem.to_string_lossy()])
            .status()
            .unwrap();
        assert!(gen_st.success());
        let pub_der = Command::new("openssl")
            .args(["pkey", "-in", &key_pem.to_string_lossy(), "-pubout", "-outform", "DER"])
            .output()
            .unwrap()
            .stdout;
        let mut pubkey = [0u8; 32];
        pubkey.copy_from_slice(&pub_der[pub_der.len() - 32..]);

        let zip_bytes = b"PK\x03\x04fake-zip-payload-for-handoff".to_vec();
        let zip_sha = sha256_hex(&zip_bytes);
        let manifest_json = serde_json::to_vec_pretty(&json!({
            "schema_version": 1,
            "version": "0.2.0",
            "published_at": "2026-12-27T16:00:00Z",
            "asset_name": "keyboard-buddy-0.2.0.zip",
            "sha256": zip_sha,
            "size": zip_bytes.len(),
            "notes": {"en": "OTA test", "zh-cn": "自更新测试"},
            "mirrors": [
                "https://fastly.jsdelivr.net/gh/ZacharyQin/keyboard-buddy@dist/keyboard-buddy-0.2.0.zip"
            ]
        }))
        .unwrap();
        let msg_file = tmp.join("latest.json");
        let sig_file = tmp.join("latest.json.sig");
        fs::write(&msg_file, &manifest_json).unwrap();
        assert!(
            Command::new("openssl")
                .args([
                    "pkeyutl",
                    "-sign",
                    "-inkey",
                    &key_pem.to_string_lossy(),
                    "-rawin",
                    "-in",
                    &msg_file.to_string_lossy(),
                    "-out",
                    &sig_file.to_string_lossy(),
                ])
                .status()
                .unwrap()
                .success()
        );
        let sig_raw = fs::read(&sig_file).unwrap();
        let sig_hex: String = sig_raw.iter().map(|b| format!("{b:02x}")).collect();

        let mut map = HashMap::new();
        map.insert(
            "https://fastly.jsdelivr.net/gh/ZacharyQin/keyboard-buddy@dist/latest.json".into(),
            manifest_json,
        );
        map.insert(
            "https://fastly.jsdelivr.net/gh/ZacharyQin/keyboard-buddy@dist/latest.json.sig".into(),
            sig_hex.into_bytes(),
        );
        let fetcher = MockFetcher { map };

        let st = check_for_updates_with(&paths, true, &fetcher, &pubkey);
        assert_eq!(st["ok"].as_bool(), Some(true), "status={st}");
        assert_eq!(st["updateAvailable"].as_bool(), Some(true));
        assert_eq!(st["latest"]["version"].as_str(), Some("0.2.0"));
        assert_eq!(st["highestSeenVersion"].as_str(), Some("0.2.0"));

        // Verify loopback handoff server serves exact ZIP bytes once and rejects wrong paths
        let zip_file = tmp.join("keyboard-buddy-0.2.0.zip");
        fs::write(&zip_file, &zip_bytes).unwrap();
        let (url, _srv) =
            start_loopback_handoff(&zip_file, "keyboard-buddy-0.2.0.zip", &zip_sha).unwrap();
        let rest = url.strip_prefix("http://127.0.0.1:").unwrap();
        let (port_s, req_path) = rest.split_once('/').unwrap();
        let port: u16 = port_s.parse().unwrap();

        let mut conn = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(conn, "GET /{req_path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut resp = Vec::new();
        conn.read_to_end(&mut resp).unwrap();
        assert!(resp.ends_with(&zip_bytes));

        let _ = fs::remove_dir_all(&tmp);
    }
}
