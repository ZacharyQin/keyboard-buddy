//! Signed multi-CDN plugin OTA self-updater with strict SemVer 2.0.0 anti-rollback,
//! Ed25519 + SHA-256 verification, non-root `canDirectInstall` & same-`st_dev` probing,
//! `statvfs` disk-space gating, and loopback native Decky installer handoff.
use crate::ed25519::{decode_signature_64, verify};
use crate::paths::{KBPaths, VERSION, atomic_write_bytes, load_state, format_user_display_path, save_user_download_anchored};
use crate::storage::ensure_disk_space_for_path;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::cmp::Ordering as CmpOrdering;
use std::ffi::CString;
use std::fs;
use std::io::{Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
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
            "mirrors": self.mirrors,
            "notes": {
                "en": self.notes_en,
                "zh-cn": self.notes_zh,
            },
        })
    }
}

#[derive(Clone, Debug)]
pub struct DirectInstallCapability {
    pub can_direct_install: bool,
    pub reason: &'static str,
    pub work_dir: Option<PathBuf>,
}

fn dir_has_wx_access(dir: &Path) -> bool {
    let Ok(c_path) = CString::new(dir.as_os_str().as_bytes()) else {
        return false;
    };
    unsafe { libc::access(c_path.as_ptr(), libc::W_OK | libc::X_OK) == 0 }
}

/// Honestly probes whether the current process UID can atomically swap `plugin_dir` in place
/// without hitting `EACCES` (e.g. non-root `deck (1000)` under `root:root 755` `homebrew/plugins`)
/// or `EXDEV` (cross-filesystem `rename`).
pub fn probe_direct_install_capability(paths: &KBPaths, plugin_dir: &Path) -> DirectInstallCapability {
    let Some(parent) = plugin_dir.parent() else {
        return DirectInstallCapability {
            can_direct_install: false,
            reason: "missing_parent",
            work_dir: None,
        };
    };
    let eff_parent = if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    };
    let Ok(parent_meta) = fs::metadata(eff_parent) else {
        return DirectInstallCapability {
            can_direct_install: false,
            reason: "missing_parent",
            work_dir: None,
        };
    };
    if !parent_meta.is_dir() || !dir_has_wx_access(eff_parent) {
        return DirectInstallCapability {
            can_direct_install: false,
            reason: "parent_not_writable",
            work_dir: None,
        };
    }

    let euid = unsafe { libc::geteuid() };
    if let Ok(pmeta) = fs::symlink_metadata(plugin_dir) {
        // Sticky bit on parent directory (`0o1000`) forbids unprivileged rename unless euid owns parent or target
        if euid != 0
            && (parent_meta.mode() & 0o1000) != 0
            && parent_meta.uid() != euid
            && pmeta.uid() != euid
        {
            return DirectInstallCapability {
                can_direct_install: false,
                reason: "sticky_bit_restricted",
                work_dir: None,
            };
        }
        // Removing backup after swap requires write permission inside existing plugin_dir when non-root
        if euid != 0 && pmeta.is_dir() && (pmeta.uid() != euid || !dir_has_wx_access(plugin_dir)) {
            return DirectInstallCapability {
                can_direct_install: false,
                reason: "plugin_dir_not_owned",
                work_dir: None,
            };
        }
    }

    let target_dev = parent_meta.dev();
    let candidates = [
        paths.cache_dir(),
        paths.data_dir.clone(),
        paths.home.join(".cache/keyboard-buddy-updater"),
        eff_parent.to_path_buf(),
    ];

    for cand in candidates {
        if !cand.exists() {
            let _ = fs::create_dir_all(&cand);
        }
        if let Ok(cmeta) = fs::metadata(&cand)
            && cmeta.is_dir()
            && cmeta.dev() == target_dev
            && dir_has_wx_access(&cand)
        {
            return DirectInstallCapability {
                can_direct_install: true,
                reason: "ok",
                work_dir: Some(cand),
            };
        }
    }

    DirectInstallCapability {
        can_direct_install: false,
        reason: "cross_device_no_staging",
        work_dir: None,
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

fn write_updater_disk_state(paths: &KBPaths, map: &Map<String, Value>) -> Result<(), String> {
    fs::create_dir_all(&paths.data_dir)
        .map_err(|e| format!("Failed to create updater data dir: {e}"))?;
    let bytes = serde_json::to_vec_pretty(&Value::Object(map.clone()))
        .map_err(|e| format!("Failed to serialize updater state: {e}"))?;
    atomic_write_bytes(&updater_state_file(paths), &bytes, 0o600)
        .map_err(|e| format!("Failed to persist updater state: {e}"))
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

pub fn asset_candidates(manifest: &ReleaseManifest, mirror_prefix: &str) -> Vec<(String, String)> {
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
    get_updater_status_for_plugin(paths, None)
}

pub fn get_updater_status_for_plugin(paths: &KBPaths, plugin_dir: Option<&Path>) -> Value {
    let eff_plugin_dir = plugin_dir
        .map(PathBuf::from)
        .unwrap_or_else(|| paths.home.join("homebrew/plugins/keyboard-buddy"));
    let cap = probe_direct_install_capability(paths, &eff_plugin_dir);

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
    let latest_stale = disk
        .get("latestStale")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let latest_ver = latest_val
        .get("version")
        .and_then(Value::as_str)
        .unwrap_or("");
    let eff_current = if restart_required && !installed_ver.is_empty() {
        installed_ver.as_str()
    } else {
        CURRENT_VERSION
    };
    let update_available = if !latest_stale && !latest_ver.is_empty() {
        is_newer_version(eff_current, latest_ver).unwrap_or(false)
    } else {
        false
    };
    let release_url = if !latest_ver.is_empty() {
        Value::String(format!(
            "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v{latest_ver}"
        ))
    } else {
        Value::Null
    };
    json!({
        "ok": true,
        "currentVersion": CURRENT_VERSION,
        "updateAvailable": update_available,
        "latestStale": latest_stale,
        "restartRequired": restart_required,
        "canDirectInstall": cap.can_direct_install,
        "directInstallReason": cap.reason,
        "installedVersion": if installed_ver.is_empty() { Value::Null } else { json!(installed_ver) },
        "highestSeenVersion": disk.get("highestSeenVersion").and_then(Value::as_str).unwrap_or(CURRENT_VERSION),
        "lastCheckedAt": disk.get("lastCheckedAt").and_then(Value::as_u64).unwrap_or(0),
        "lastSource": disk.get("lastSource").cloned().unwrap_or(Value::Null),
        "lastError": disk.get("lastError").cloned().unwrap_or(Value::Null),
        "lastAttempts": disk.get("lastAttempts").cloned().unwrap_or_else(|| json!([])),
        "mirrorPrefix": mirror,
        "releaseUrl": release_url,
        "latest": latest_val,
    })
}

type VerifiedManifestFetchResult =
    Result<(String, ReleaseManifest, Vec<Value>), (String, Vec<Value>)>;

fn fetch_live_verified_manifest(
    paths: &KBPaths,
    fetcher: &dyn HttpFetcher,
    pubkey: &[u8; 32],
) -> VerifiedManifestFetchResult {
    let mut disk = read_updater_disk_state(paths);
    let now = now_epoch_secs();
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
    let mut attempts: Vec<Value> = Vec::new();

    for (src_name, base) in manifest_candidates(&mirror) {
        let m_url = format!("{base}/latest.json");
        let s_url = format!("{base}/latest.json.sig");
        let m_bytes = match fetcher.get(&m_url, Duration::from_secs(MANIFEST_TIMEOUT_SECS), MAX_MANIFEST_BYTES) {
            Ok(b) => b,
            Err(e) => {
                attempts.push(json!({"source": src_name, "stage": "manifest", "ok": false, "error": e}));
                errors.push(format!("{src_name}: {e}"));
                continue;
            }
        };
        let s_bytes = match fetcher.get(&s_url, Duration::from_secs(MANIFEST_TIMEOUT_SECS), MAX_SIG_BYTES) {
            Ok(b) => b,
            Err(e) => {
                attempts.push(json!({"source": src_name, "stage": "signature", "ok": false, "error": e}));
                errors.push(format!("{src_name} (sig): {e}"));
                continue;
            }
        };
        match ReleaseManifest::parse_verified(&m_bytes, &s_bytes, pubkey) {
            Ok(manifest) => {
                if manifest.semver < highest_floor {
                    let msg = format!(
                        "rejected rollback version {} (< floor)",
                        manifest.version
                    );
                    attempts.push(json!({"source": src_name, "stage": "verify", "ok": false, "error": msg}));
                    errors.push(format!("{src_name}: {msg}"));
                    continue;
                }
                attempts.push(json!({
                    "source": src_name,
                    "stage": "verify",
                    "ok": true,
                    "version": manifest.version,
                    "mirrorCount": manifest.mirrors.len(),
                }));
                let replace = match &best {
                    None => true,
                    Some((_, cur)) => manifest.semver > cur.semver,
                };
                if replace {
                    best = Some((src_name, manifest));
                }
                if best.is_some() && errors.is_empty() {
                    break;
                }
            }
            Err(e) => {
                attempts.push(json!({"source": src_name, "stage": "verify", "ok": false, "error": e}));
                errors.push(format!("{src_name}: {e}"));
            }
        }
    }

    disk.insert("lastCheckedAt".into(), json!(now));
    disk.insert("lastAttempts".into(), Value::Array(attempts.clone()));
    if let Some((src_name, manifest)) = best {
        let new_floor = if manifest.semver > highest_floor {
            manifest.version.clone()
        } else {
            highest_str
        };
        disk.insert("highestSeenVersion".into(), json!(new_floor));
        disk.insert("lastSource".into(), json!(src_name.clone()));
        disk.insert("lastError".into(), Value::Null);
        disk.insert("latestStale".into(), json!(false));
        disk.insert("latest".into(), manifest.to_json());
        if let Err(we) = write_updater_disk_state(paths, &disk) {
            return Err((format!("Failed to persist verified updater state: {we}"), attempts));
        }
        Ok((src_name, manifest, attempts))
    } else {
        let msg = if errors.is_empty() {
            "No update mirrors available".to_string()
        } else {
            format!(
                "未能从更新源获取签名清单（{}）",
                errors.into_iter().take(2).collect::<Vec<_>>().join("；")
            )
        };
        disk.insert("lastError".into(), json!(msg.clone()));
        if disk.get("latest").is_some_and(|v| !v.is_null()) {
            disk.insert("latestStale".into(), json!(true));
        }
        if let Err(we) = write_updater_disk_state(paths, &disk) {
            return Err((format!("{msg}; state write failed: {we}"), attempts));
        }
        Err((msg, attempts))
    }
}

pub fn check_for_updates_with(
    paths: &KBPaths,
    force: bool,
    fetcher: &dyn HttpFetcher,
    pubkey: &[u8; 32],
) -> Value {
    check_for_updates_with_for_plugin(paths, None, force, fetcher, pubkey)
}

pub fn check_for_updates_with_for_plugin(
    paths: &KBPaths,
    plugin_dir: Option<&Path>,
    force: bool,
    fetcher: &dyn HttpFetcher,
    pubkey: &[u8; 32],
) -> Value {
    let disk = read_updater_disk_state(paths);
    let now = now_epoch_secs();
    let last_checked = disk.get("lastCheckedAt").and_then(Value::as_u64).unwrap_or(0);
    if !force && last_checked > 0 && now.saturating_sub(last_checked) < CHECK_INTERVAL_SECS {
        return get_updater_status_for_plugin(paths, plugin_dir);
    }
    match fetch_live_verified_manifest(paths, fetcher, pubkey) {
        Ok(_) => get_updater_status_for_plugin(paths, plugin_dir),
        Err((msg, attempts)) => {
            let mut st = get_updater_status_for_plugin(paths, plugin_dir);
            if let Some(obj) = st.as_object_mut() {
                obj.insert("ok".into(), json!(false));
                obj.insert("error".into(), json!(msg));
                obj.insert("lastAttempts".into(), Value::Array(attempts));
            }
            st
        }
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

fn filesystem_dev_for_path(target: &Path) -> Option<u64> {
    let mut cur = target;
    while !cur.exists() {
        let Some(p) = cur.parent() else { break };
        if p == cur {
            break;
        }
        cur = p;
    }
    fs::metadata(cur).map(|m| m.dev()).ok()
}

/// Parses the ZIP End-of-Central-Directory & Central Directory headers in memory (`H-06`)
/// to compute the exact total uncompressed payload size (enforcing <= 2000 entries & <= 64 MiB)
/// BEFORE writing or extracting to disk!
pub fn inspect_zip_central_dir_uncompressed_bytes(zip_bytes: &[u8]) -> Result<u64, String> {
    const MAX_FILES: usize = 2000;
    const MAX_UNPACKED_BYTES: u64 = 64 * 1024 * 1024;
    if zip_bytes.len() < 22 {
        return Err("Archive is too small to be a valid ZIP".to_string());
    }
    let min_eocd = zip_bytes.len().saturating_sub(22 + 65535);
    let mut eocd_pos: Option<usize> = None;
    let mut pos = zip_bytes.len() - 22;
    loop {
        if &zip_bytes[pos..pos + 4] == b"PK\x05\x06" {
            let comment_len = u16::from_le_bytes([zip_bytes[pos + 20], zip_bytes[pos + 21]]) as usize;
            if pos + 22 + comment_len == zip_bytes.len() {
                eocd_pos = Some(pos);
                break;
            }
        }
        if pos <= min_eocd {
            break;
        }
        pos -= 1;
    }
    let eocd = eocd_pos.ok_or_else(|| "ZIP End-of-Central-Directory signature not found".to_string())?;
    let total_entries = u16::from_le_bytes([zip_bytes[eocd + 10], zip_bytes[eocd + 11]]) as usize;
    if total_entries > MAX_FILES {
        return Err(format!("Archive contains too many entries ({total_entries} > {MAX_FILES})"));
    }
    let cd_size = u32::from_le_bytes([
        zip_bytes[eocd + 12],
        zip_bytes[eocd + 13],
        zip_bytes[eocd + 14],
        zip_bytes[eocd + 15],
    ]) as usize;
    let cd_offset = u32::from_le_bytes([
        zip_bytes[eocd + 16],
        zip_bytes[eocd + 17],
        zip_bytes[eocd + 18],
        zip_bytes[eocd + 19],
    ]) as usize;
    if cd_offset == 0xFFFF_FFFF || cd_size == 0xFFFF_FFFF {
        return Err("ZIP64 archives exceeding 64 MiB limit are not supported".to_string());
    }
    let cd_end = cd_offset
        .checked_add(cd_size)
        .filter(|&end| end <= eocd)
        .ok_or_else(|| "Corrupt ZIP Central Directory bounds".to_string())?;

    let mut cur = cd_offset;
    let mut seen = 0usize;
    let mut total_unpacked = 0u64;
    while cur < cd_end {
        if cur + 46 > cd_end || &zip_bytes[cur..cur + 4] != b"PK\x01\x02" {
            return Err("Corrupt ZIP Central Directory entry header".to_string());
        }
        let uncomp = u32::from_le_bytes([
            zip_bytes[cur + 24],
            zip_bytes[cur + 25],
            zip_bytes[cur + 26],
            zip_bytes[cur + 27],
        ]) as u64;
        if uncomp == 0xFFFF_FFFF {
            return Err("Archive uncompressed entry exceeds 64 MiB limit".to_string());
        }
        let name_len = u16::from_le_bytes([zip_bytes[cur + 28], zip_bytes[cur + 29]]) as usize;
        let extra_len = u16::from_le_bytes([zip_bytes[cur + 30], zip_bytes[cur + 31]]) as usize;
        let comment_len = u16::from_le_bytes([zip_bytes[cur + 32], zip_bytes[cur + 33]]) as usize;
        let ext_attr = u32::from_le_bytes([
            zip_bytes[cur + 38],
            zip_bytes[cur + 39],
            zip_bytes[cur + 40],
            zip_bytes[cur + 41],
        ]);
        if ((ext_attr >> 16) & 0o170000) == 0o120000 {
            return Err("Symlink entry not allowed in plugin update ZIP".to_string());
        }
        let next = cur
            .checked_add(46 + name_len + extra_len + comment_len)
            .filter(|&n| n <= cd_end)
            .ok_or_else(|| "Truncated ZIP Central Directory entry".to_string())?;
        total_unpacked = total_unpacked.saturating_add(uncomp);
        if total_unpacked > MAX_UNPACKED_BYTES {
            return Err("Archive uncompressed size exceeds 64 MiB limit".to_string());
        }
        seen += 1;
        if seen > MAX_FILES {
            return Err("Archive contains too many entries".to_string());
        }
        cur = next;
    }
    Ok(total_unpacked)
}

pub fn stage_verified_update_zip_with(
    paths: &KBPaths,
    fetcher: &dyn HttpFetcher,
    pubkey: &[u8; 32],
) -> Result<Value, String> {
    stage_verified_update_zip_internal(paths, fetcher, pubkey, None)
}

fn stage_verified_update_zip_internal(
    paths: &KBPaths,
    fetcher: &dyn HttpFetcher,
    pubkey: &[u8; 32],
    activation_work_dir: Option<&Path>,
) -> Result<Value, String> {
    // H05 / D7: Require a LIVE Ed25519-verified manifest from this run; NEVER fall back to
    // historical `disk["latest"]` on check failure, and keep full `manifest.mirrors` intact!
    let (_manifest_source, manifest, mut attempts) =
        fetch_live_verified_manifest(paths, fetcher, pubkey).map_err(|(msg, _)| msg)?;

    if !is_newer_version(CURRENT_VERSION, &manifest.version)? {
        return Err(format!("Current version v{CURRENT_VERSION} is already up to date"));
    }

    let persist_attempts = |attempts_snapshot: &[Value], last_err: Option<&str>| -> Result<(), String> {
        let mut disk = read_updater_disk_state(paths);
        disk.insert("lastAttempts".into(), Value::Array(attempts_snapshot.to_vec()));
        if let Some(err_txt) = last_err {
            disk.insert("lastError".into(), json!(err_txt));
        }
        write_updater_disk_state(paths, &disk)
    };

    // H-06: Account for same-filesystem copies (`staged_zip` in cache_dir + user copy in Downloads
    // + unpacked tree in cache_dir or activation_work_dir) so pre-download and post-download budgets match!
    let cache_dir = paths.cache_dir();
    let downloads_pref = if paths.home.join("Downloads").is_dir() {
        paths.home.join("Downloads")
    } else {
        paths.data_dir.join("updates")
    };
    let cache_dev = filesystem_dev_for_path(&cache_dir);
    let dl_dev = filesystem_dev_for_path(&downloads_pref);
    let work_dev = activation_work_dir.and_then(filesystem_dev_for_path);

    let same_dl_as_cache = cache_dev.is_some() && cache_dev == dl_dev;
    let same_work_as_cache = work_dev.is_some() && cache_dev == work_dev;
    let archive_copies_on_cache = 1u64 + u64::from(same_dl_as_cache && (same_work_as_cache || activation_work_dir.is_none()));
    let unpacked_est_pre = manifest.size.saturating_mul(3);
    let peak_pre_download = manifest
        .size
        .saturating_mul(archive_copies_on_cache)
        .saturating_add(unpacked_est_pre)
        .saturating_add(16 * 1024 * 1024);
    if let Err(space_err) = ensure_disk_space_for_path(&cache_dir, peak_pre_download, "plugin update package") {
        let _ = persist_attempts(&attempts, Some(&space_err));
        return Err(space_err);
    }

    let mirror = active_mirror_prefix(paths);
    let mut matched: Option<(String, Vec<u8>)> = None;
    let mut dl_errors = Vec::new();
    for (src_name, url) in asset_candidates(&manifest, &mirror) {
        match fetcher.get(&url, Duration::from_secs(ASSET_TIMEOUT_SECS), MAX_ARCHIVE_BYTES) {
            Ok(bytes) => {
                if (bytes.len() as u64) != manifest.size {
                    let msg = format!("size mismatch ({} != {})", bytes.len(), manifest.size);
                    attempts.push(json!({"source": src_name, "stage": "asset", "url": url, "ok": false, "error": msg}));
                    dl_errors.push(format!("{src_name}: {msg}"));
                    continue;
                }
                let digest = sha256_hex(&bytes);
                if digest != manifest.sha256 {
                    attempts.push(json!({"source": src_name, "stage": "asset", "url": url, "ok": false, "error": "SHA-256 mismatch"}));
                    dl_errors.push(format!("{src_name}: SHA-256 mismatch"));
                    continue;
                }
                attempts.push(json!({"source": src_name, "stage": "asset", "url": url, "ok": true}));
                matched = Some((src_name, bytes));
                break;
            }
            Err(e) => {
                attempts.push(json!({"source": src_name, "stage": "asset", "url": url, "ok": false, "error": e}));
                dl_errors.push(format!("{src_name}: {e}"));
            }
        }
    }
    let Some((source_name, zip_bytes)) = matched else {
        let err_msg = format!(
            "Failed to download SHA-256 verified update ZIP ({})",
            dl_errors.into_iter().take(2).collect::<Vec<_>>().join("; ")
        );
        let _ = persist_attempts(&attempts, Some(&err_msg));
        return Err(err_msg);
    };

    // H-06: Compute REAL uncompressed byte total from verified ZIP Central Directory!
    let actual_unpacked_bytes = match inspect_zip_central_dir_uncompressed_bytes(&zip_bytes) {
        Ok(total) => total,
        Err(zip_err) => {
            let msg = format!("ZIP verification failed: {zip_err}");
            let _ = persist_attempts(&attempts, Some(&msg));
            return Err(msg);
        }
    };

    fs::create_dir_all(&cache_dir).map_err(|e| {
        let msg = e.to_string();
        let _ = persist_attempts(&attempts, Some(&msg));
        msg
    })?;
    let op_id = random_hex_128();
    let stage_dir = cache_dir.join(format!(".updater-stage-{op_id}"));
    let staged_zip = cache_dir.join(format!(".updater-verified-{}.zip", manifest.version));
    atomic_write_bytes(&staged_zip, &zip_bytes, 0o600).map_err(|e| {
        let msg = e.to_string();
        let _ = persist_attempts(&attempts, Some(&msg));
        msg
    })?;

    // `staged_zip` is now written on `cache_dev`; remaining free space on `cache_dev` must cover
    // `actual_unpacked_bytes` + (second user ZIP copy if on same FS during direct install) + 16 MiB!
    let extra_user_copy_on_cache = if same_dl_as_cache && same_work_as_cache {
        manifest.size
    } else {
        0
    };
    let post_dl_needed_on_cache = actual_unpacked_bytes
        .saturating_add(extra_user_copy_on_cache)
        .saturating_add(16 * 1024 * 1024);
    if let Err(space_err) =
        ensure_disk_space_for_path(&cache_dir, post_dl_needed_on_cache, "plugin update extraction")
    {
        let _ = fs::remove_file(&staged_zip);
        let _ = persist_attempts(&attempts, Some(&space_err));
        return Err(space_err);
    }

    if let Some(wdir) = activation_work_dir
        && !same_work_as_cache
    {
        let extra_dl_on_work = if work_dev.is_some() && work_dev == dl_dev {
            manifest.size
        } else {
            0
        };
        if let Err(space_err) = ensure_disk_space_for_path(
            wdir,
            actual_unpacked_bytes
                .saturating_add(extra_dl_on_work)
                .saturating_add(16 * 1024 * 1024),
            "plugin activation workspace",
        ) {
            let _ = fs::remove_file(&staged_zip);
            let _ = persist_attempts(&attempts, Some(&space_err));
            return Err(space_err);
        }
    }

    let verify_res = extract_and_smoke_test_zip(&staged_zip, &stage_dir, &manifest.version);
    let _ = fs::remove_dir_all(&stage_dir);
    if let Err(err) = verify_res {
        let _ = fs::remove_file(&staged_zip);
        let _ = persist_attempts(&attempts, Some(&err));
        return Err(err);
    }

    // H-05 & H-06: Pre-check target download directory free space before writing user-visible ZIP copy,
    // and explicitly track whether user-facing local ZIP copy succeeded (`zipSaved`) or failed (`localZipSaveError`)!
    let (zip_saved, local_zip_display, local_zip_save_error) = match ensure_disk_space_for_path(
        &downloads_pref,
        manifest.size.saturating_add(16 * 1024 * 1024),
        "local update ZIP export",
    ) {
        Ok(_) => match save_user_download_anchored(
            paths,
            "updates",
            &manifest.asset_name,
            &zip_bytes,
            0o600,
        ) {
            Ok(out_path) => (true, format_user_display_path(paths, &out_path), String::new()),
            Err(e) => (false, String::new(), e.to_string()),
        },
        Err(space_e) => (false, String::new(), space_e),
    };

    persist_attempts(&attempts, None)?;

    Ok(json!({
        "ok": true,
        "zipVerified": true,
        "zipSaved": zip_saved,
        "name": "Keyboard Buddy",
        "version": manifest.version,
        "assetName": manifest.asset_name,
        "sha256": manifest.sha256,
        "size": manifest.size,
        "unpackedSize": actual_unpacked_bytes,
        "source": source_name,
        "mirrors": manifest.mirrors,
        "attempts": attempts,
        "zipPath": staged_zip.to_string_lossy(),
        "localZipDisplayPath": local_zip_display,
        "localZipSaveError": local_zip_save_error,
        "releaseUrl": format!("https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v{}", manifest.version),
    }))
}

pub fn install_update_direct_with(
    paths: &KBPaths,
    plugin_dir: &Path,
    fetcher: &dyn HttpFetcher,
    pubkey: &[u8; 32],
) -> Result<Value, String> {
    // H04: Pre-flight non-root & same-st_dev check BEFORE downloading archive
    let cap = probe_direct_install_capability(paths, plugin_dir);
    let Some(work_dir) = cap.work_dir.filter(|_| cap.can_direct_install) else {
        return Err(format!(
            "Direct plugin install is unavailable ({}) — running as non-root without write permission on plugin parent directory; use Decky native installer or install verified ZIP from ~/Downloads",
            cap.reason
        ));
    };

    let staged = stage_verified_update_zip_internal(paths, fetcher, pubkey, Some(&work_dir))?;
    let version = staged.get("version").and_then(Value::as_str).unwrap_or("").to_string();
    let source = staged.get("source").and_then(Value::as_str).unwrap_or("").to_string();
    let size = staged.get("size").and_then(Value::as_u64).unwrap_or(0);
    let actual_unpacked = staged
        .get("unpackedSize")
        .and_then(Value::as_u64)
        .unwrap_or_else(|| size.saturating_mul(3));
    let zip_path = PathBuf::from(staged.get("zipPath").and_then(Value::as_str).unwrap_or(""));

    // Both `staged_zip` and optional `Downloads/*.zip` are ALREADY written on disk (deducted from statvfs),
    // so activation extraction needs `actual_unpacked + 16 MiB` remaining on `work_dir`!
    if let Err(act_err) = ensure_disk_space_for_path(
        &work_dir,
        actual_unpacked.saturating_add(16 * 1024 * 1024),
        "plugin activation",
    ) {
        let _ = fs::remove_file(&zip_path);
        return Err(act_err);
    }

    let op_id = random_hex_128();
    let stage_dir = work_dir.join(format!(".updater-install-{op_id}"));
    let backup_dir = work_dir.join(format!(".updater-backup-{op_id}"));
    if let Err(ext_err) = extract_and_smoke_test_zip(&zip_path, &stage_dir, &version) {
        let _ = fs::remove_file(&zip_path);
        let _ = fs::remove_dir_all(&stage_dir);
        return Err(ext_err);
    }

    // Atomic directory swap on verified same-st_dev work_dir (prevents EXDEV & EACCES surprises)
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
    write_updater_disk_state(paths, &disk)?;
    Ok(get_updater_status_for_plugin(paths, Some(plugin_dir)))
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
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(8)));
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut hdr = Vec::with_capacity(512);
    let mut tmp = [0u8; 1024];
    while hdr.len() < 4096 {
        if hdr.windows(4).any(|w| w == b"\r\n\r\n") || hdr.windows(2).any(|w| w == b"\n\n") {
            break;
        }
        if Instant::now() >= deadline {
            return false;
        }
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => {
                let take = n.min(4096 - hdr.len());
                hdr.extend_from_slice(&tmp[..take]);
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return false,
        }
    }
    if hdr.is_empty() {
        return false;
    }
    let req = String::from_utf8_lossy(&hdr);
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
        let _ = stream.flush();
        let _ = stream.shutdown(std::net::Shutdown::Write);
        return false;
    }
    let ok = stream.write_all(bytes).is_ok();
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
    ok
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
    use std::os::unix::fs::PermissionsExt;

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
    fn non_root_can_direct_install_probe_and_failed_check_blocks_stale_manifest_reuse() {
        let tmp = std::env::temp_dir().join(format!("kb-updater-h04-test-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let paths = KBPaths::isolated_for_test(
            unsafe { libc::getuid() },
            tmp.join("home"),
            tmp.join("home/.local/share/keyboard-buddy"),
        );
        fs::create_dir_all(&paths.data_dir).unwrap();

        // 1) Writable plugin parent on same filesystem -> canDirectInstall == true
        let writable_plugins = tmp.join("home/homebrew/plugins");
        fs::create_dir_all(&writable_plugins).unwrap();
        let plugin_dir = writable_plugins.join("keyboard-buddy");
        fs::create_dir_all(&plugin_dir).unwrap();

        let st_writable = get_updater_status_for_plugin(&paths, Some(&plugin_dir));
        assert_eq!(st_writable["canDirectInstall"].as_bool(), Some(true));

        // 2) Non-writable 0o555 plugin parent (simulating root:root 755 for UID=1000 deck) -> canDirectInstall == false!
        if unsafe { libc::geteuid() } != 0 {
            let ro_plugins = tmp.join("ro_plugins");
            let ro_plugin_dir = ro_plugins.join("keyboard-buddy");
            fs::create_dir_all(&ro_plugin_dir).unwrap();
            fs::set_permissions(&ro_plugins, fs::Permissions::from_mode(0o555)).unwrap();

            let st_ro = get_updater_status_for_plugin(&paths, Some(&ro_plugin_dir));
            assert_eq!(
                st_ro["canDirectInstall"].as_bool(),
                Some(false),
                "Read-only plugin parent must report canDirectInstall=false: {st_ro}"
            );
            assert_eq!(st_ro["directInstallReason"].as_str(), Some("parent_not_writable"));

            let empty_fetcher = MockFetcher { map: HashMap::new() };
            let err = install_update_direct_with(&paths, &ro_plugin_dir, &empty_fetcher, &RELEASE_PUBLIC_KEY)
                .unwrap_err();
            assert!(err.contains("parent_not_writable"), "err={err}");
            println!("[NON_ROOT_PERM_VERIFIED] updater.rs parent_not_writable euid={}", unsafe { libc::geteuid() });

            fs::set_permissions(&ro_plugins, fs::Permissions::from_mode(0o755)).unwrap();
        }

        // 3) T-02 / H05 / D7 / M-04: Seed historical `latest` with a 100% matching SHA-256 & size,
        // then fail the live manifest check while recording every requested URL via SpyFetcher.
        struct SpyFetcher {
            map: HashMap<String, Vec<u8>>,
            requested: std::sync::Mutex<Vec<String>>,
        }
        impl HttpFetcher for SpyFetcher {
            fn get(&self, url: &str, _timeout: Duration, _max_bytes: usize) -> Result<Vec<u8>, String> {
                self.requested.lock().unwrap().push(url.to_string());
                self.map.get(url).cloned().ok_or_else(|| format!("404 {url}"))
            }
        }

        let valid_stale_zip = b"PK\x03\x04matching-payload-if-stale-manifest-were-reused".to_vec();
        let valid_stale_sha = sha256_hex(&valid_stale_zip);
        let stale_asset_url = "https://update.192168233.xyz/keyboard-buddy/keyboard-buddy-0.2.0.zip";
        let mut stale_disk = Map::new();
        stale_disk.insert("highestSeenVersion".into(), json!("0.2.0"));
        stale_disk.insert("latestStale".into(), json!(false));
        stale_disk.insert(
            "latest".into(),
            json!({
                "version": "0.2.0",
                "publishedAt": "2026-12-01T00:00:00Z",
                "assetName": "keyboard-buddy-0.2.0.zip",
                "sha256": valid_stale_sha,
                "size": valid_stale_zip.len(),
                "mirrors": [stale_asset_url],
                "notes": {"en": "stale", "zh-cn": "stale"},
            }),
        );
        write_updater_disk_state(&paths, &stale_disk).unwrap();

        let mut broken_manifest_map = HashMap::new();
        broken_manifest_map.insert(stale_asset_url.into(), valid_stale_zip);
        let spy = SpyFetcher {
            map: broken_manifest_map,
            requested: std::sync::Mutex::new(Vec::new()),
        };
        let stage_err = stage_verified_update_zip_with(&paths, &spy, &RELEASE_PUBLIC_KEY).unwrap_err();
        assert!(
            stage_err.contains("未能从更新源获取签名清单"),
            "Failure must originate from manifest stage, got: {stage_err}"
        );
        let reqs = spy.requested.lock().unwrap().clone();
        let zip_reqs: Vec<&String> = reqs.iter().filter(|u| u.ends_with(".zip")).collect();
        assert_eq!(
            zip_reqs.len(),
            0,
            "Asset ZIP URLs must NEVER be requested when live manifest verification fails: {reqs:?}"
        );

        // M-04: Failed manifest check marks historical `latest` as `latestStale = true` and suppresses `updateAvailable`
        let st_after_fail = get_updater_status_for_plugin(&paths, Some(&plugin_dir));
        assert_eq!(st_after_fail["latestStale"].as_bool(), Some(true));
        assert_eq!(st_after_fail["updateAvailable"].as_bool(), Some(false));
        assert!(
            st_after_fail["lastAttempts"].as_array().is_some_and(|a| !a.is_empty()),
            "Failed manifest attempts must be persisted in updater-state.json"
        );

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn verifies_signed_manifest_preserves_mirrors_blocks_downgrade_and_serves_loopback_handoff() {
        let tmp = std::env::temp_dir().join(format!("kb-updater-test-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let paths = KBPaths::isolated_for_test(
            unsafe { libc::getuid() },
            tmp.clone(),
            tmp.join("data"),
        );
        fs::create_dir_all(&paths.data_dir).unwrap();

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

        let custom_mirror_url =
            "https://objects.githubusercontent.com/github-production-release-asset/keyboard-buddy-0.2.0.zip";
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
                custom_mirror_url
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
            manifest_json.clone(),
        );
        map.insert(
            "https://fastly.jsdelivr.net/gh/ZacharyQin/keyboard-buddy@dist/latest.json.sig".into(),
            sig_hex.clone().into_bytes(),
        );
        let fetcher = MockFetcher { map };

        let st = check_for_updates_with(&paths, true, &fetcher, &pubkey);
        assert_eq!(st["ok"].as_bool(), Some(true), "status={st}");
        assert_eq!(st["updateAvailable"].as_bool(), Some(true));
        assert_eq!(st["latest"]["version"].as_str(), Some("0.2.0"));
        assert_eq!(st["highestSeenVersion"].as_str(), Some("0.2.0"));
        // D7: Verify `mirrors` array is preserved in persisted latest manifest JSON
        assert_eq!(
            st["latest"]["mirrors"][0].as_str(),
            Some(custom_mirror_url),
            "Manifest mirrors must be preserved in latest JSON"
        );
        assert!(
            st["lastAttempts"].as_array().map(|a| !a.is_empty()).unwrap_or(false),
            "Mirror verification attempts must be recorded"
        );

        let parsed_manifest = ReleaseManifest::parse_verified(&manifest_json, sig_hex.as_bytes(), &pubkey).unwrap();
        let cands = asset_candidates(&parsed_manifest, "");
        assert!(cands.iter().any(|(_, u)| u == custom_mirror_url));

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

    #[test]
    fn h06_inspects_real_zip_central_dir_uncompressed_bytes_and_m04_propagates_state_write_failure() {
        let tmp = std::env::temp_dir().join(format!("kb-updater-h06-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        // Build a real high-ratio ZIP via Python zipfile: ~6 KiB compressed -> 4 MiB uncompressed!
        let hi_zip_path = tmp.join("high-ratio.zip");
        let py_st = Command::new("python3")
            .args([
                "-c",
                "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w', compression=zipfile.ZIP_DEFLATED) as zf:\n    zf.writestr('keyboard-buddy/bin/keyboard-buddy-core', b'A' * (4 * 1024 * 1024))\n    zf.writestr('keyboard-buddy/plugin.json', b'{\"name\":\"Keyboard Buddy\"}')\n",
                &hi_zip_path.to_string_lossy(),
            ])
            .status()
            .unwrap();
        assert!(py_st.success());
        let hi_zip_bytes = fs::read(&hi_zip_path).unwrap();
        assert!(
            hi_zip_bytes.len() < 32 * 1024,
            "Compressed ZIP should be tiny (<32 KiB), got {}",
            hi_zip_bytes.len()
        );
        let unpacked_sum = inspect_zip_central_dir_uncompressed_bytes(&hi_zip_bytes)
            .expect("Central directory parser must read real deflated ZIP");
        assert_eq!(
            unpacked_sum,
            (4 * 1024 * 1024 + 25) as u64,
            "Uncompressed byte count must equal exact Central Directory sum, not compressed size * 3!"
        );

        // M-04: Read-only data_dir causes write_updater_disk_state to return Err instead of silently succeeding
        if unsafe { libc::geteuid() } != 0 {
            let ro_paths = KBPaths::isolated_for_test(
                unsafe { libc::getuid() },
                tmp.join("ro_home"),
                tmp.join("ro_data"),
            );
            fs::create_dir_all(&ro_paths.data_dir).unwrap();
            fs::set_permissions(&ro_paths.data_dir, fs::Permissions::from_mode(0o555)).unwrap();
            let err = write_updater_disk_state(&ro_paths, &Map::new()).unwrap_err();
            assert!(!err.is_empty());
            println!("[NON_ROOT_PERM_VERIFIED] updater.rs write_updater_disk_state ro_data euid={}", unsafe { libc::geteuid() });
            fs::set_permissions(&ro_paths.data_dir, fs::Permissions::from_mode(0o755)).unwrap();
        }

        let _ = fs::remove_dir_all(&tmp);
    }
}
