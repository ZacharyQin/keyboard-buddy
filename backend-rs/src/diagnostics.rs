//! Strict zero-input-content privacy-whitelisted diagnostic bundle collector
//! and 10-minute one-time-token LAN QR read-only pickup micro-page.
//!
//! PRIVACY INVARIANT:
//! Never reads or exports custom_phrase.txt, *.userdb, swipe/voice trace payloads,
//! voice-secret.json API keys, online ASR baseUrl credentials, serial numbers,
//! hardware UUIDs, MAC/IP addresses, hostnames, usernames, or SteamIDs.
use crate::ibus_dbus::resolve_ibus_address;
use crate::paths::{KBPaths, VERSION, atomic_write_bytes, load_state, read_recent_crashes};
use crate::storage::compute_storage_usage;
use crate::updater::random_hex_128;
use crate::voice::is_offline_voice_bundle_ready;
use serde_json::{Value, json};
use std::fs;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket};
use std::path::Path;
use std::process::Command;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const FEEDBACK_EMAIL: &str = "eliasjohnston2732@gmail.com";
pub const FEEDBACK_ISSUE_URL: &str =
    "https://github.com/ZacharyQin/keyboard-buddy/issues/new?template=bug_report.yml";
const DEFAULT_DIAG_SHARE_TTL_SECS: u64 = 600;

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

pub fn redact_sensitive_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(200));
    for token in raw.split_whitespace() {
        let low = token.to_ascii_lowercase();
        let redacted = if low.starts_with("http://")
            || low.starts_with("https://")
            || low.starts_with("ws://")
            || low.starts_with("wss://")
        {
            "<url>"
        } else if token.starts_with("/home/")
            || token.starts_with("/Users/")
            || token.starts_with("/run/user/")
            || token.contains("/.local/")
            || token.contains("/.config/")
        {
            "<path>"
        } else if low.starts_with("sk-")
            || low.starts_with("key-")
            || low.starts_with("ghp_")
            || low.starts_with("bearer")
            || low.contains("apikey")
            || low.contains("api_key")
            || low.contains("token=")
        {
            "<redacted>"
        } else if token.split('.').count() == 4
            && token
                .trim_matches(|c: char| !c.is_ascii_digit() && c != '.')
                .parse::<Ipv4Addr>()
                .is_ok()
        {
            "<ip>"
        } else {
            token
        };
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(redacted);
        if out.len() >= 180 {
            out.truncate(180);
            break;
        }
    }
    out
}

fn read_trimmed_line(path: &Path, max_len: usize) -> String {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| s.lines().next().map(|l| l.trim().chars().take(max_len).collect()))
        .unwrap_or_default()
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
    })
}

fn systemd_ibus_gamescope_state() -> String {
    Command::new("systemctl")
        .args(["--user", "is-active", "ibus-gamescope.service"])
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().chars().take(24).collect())
        .filter(|s: &String| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string())
}

fn read_receipt_summary(dir: &Path) -> Value {
    let fp = dir.join(".installed.json");
    if let Ok(raw) = fs::read_to_string(fp)
        && let Ok(val) = serde_json::from_str::<Value>(&raw)
    {
        let ver = val.get("version").and_then(Value::as_str).unwrap_or("").to_string();
        let sha = val
            .get("sha256")
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(12)
            .collect::<String>();
        return json!({
            "installed": true,
            "version": ver,
            "sha256Prefix": sha,
        });
    }
    json!({"installed": false})
}

pub fn build_whitelisted_diagnostic_report(
    paths: &KBPaths,
    plugin_dir: &Path,
    frontend_errors: &[Value],
) -> (Value, String) {
    let (iso_ts, _) = utc_iso_and_slug();
    let st = load_state(paths);
    let platform = collect_platform_whitelist();

    let dropin = paths
        .home
        .join(".config/systemd/user/ibus-gamescope.service.d/keyboard-buddy.conf")
        .is_file();
    let core_bin = plugin_dir.join("bin/keyboard-buddy-core").is_file()
        || plugin_dir.join("ibus/keyboard-buddy-core").is_file()
        || paths.data_dir.join("ibus/keyboard-buddy-core").is_file();
    let sock_ready = paths.ibus_socket_file().exists();
    let ibus_addr_ok = resolve_ibus_address(paths).is_some();
    let svc_state = systemd_ibus_gamescope_state();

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

    let v_obj = st.get("voice").and_then(Value::as_object);
    let v_enabled = v_obj.and_then(|o| o.get("enabled")).and_then(Value::as_bool).unwrap_or(true);
    let v_mode = v_obj
        .and_then(|o| o.get("mode"))
        .and_then(Value::as_str)
        .unwrap_or("local")
        .chars()
        .take(16)
        .collect::<String>();
    let v_provider = v_obj
        .and_then(|o| o.get("provider"))
        .and_then(Value::as_str)
        .unwrap_or("openai_compat")
        .chars()
        .take(24)
        .collect::<String>();
    let v_dev_rec = v_obj
        .and_then(|o| o.get("devRecordingEnabled"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let has_voice_secret = paths.voice_secret_file().is_file();

    let app_obj = st.get("appearance").and_then(Value::as_object);
    let app_summary = json!({
        "enabled": app_obj.and_then(|o| o.get("enabled")).and_then(Value::as_bool).unwrap_or(false),
        "preset": app_obj.and_then(|o| o.get("preset")).and_then(Value::as_str).unwrap_or("native-docked"),
        "theme": app_obj.and_then(|o| o.get("theme")).and_then(Value::as_str).unwrap_or("native-compat"),
        "compactLayout": app_obj.and_then(|o| o.get("compactLayout")).and_then(Value::as_bool).unwrap_or(false),
        "floating": app_obj.and_then(|o| o.get("floating")).and_then(Value::as_bool).unwrap_or(false),
        "widthPct": app_obj.and_then(|o| o.get("widthPct")).and_then(Value::as_i64).unwrap_or(100),
        "keyHeightPx": app_obj.and_then(|o| o.get("keyHeightPx")).and_then(Value::as_i64).unwrap_or(40),
    });

    let voice_dir = paths.bundles_dir().join("voice-zh-offline");
    let has_ort = voice_dir.join("paraformer/model.int8.ort").is_file()
        || voice_dir.join("model.int8.ort").is_file();
    let has_onnx = voice_dir.join("paraformer/model.int8.onnx").is_file()
        || voice_dir.join("model.int8.onnx").is_file();

    let mut installed_repos = Vec::new();
    if let Ok(entries) = fs::read_dir(paths.repos_dir()) {
        for e in entries.flatten().take(16) {
            if e.path().is_dir() {
                installed_repos.push(e.file_name().to_string_lossy().chars().take(40).collect::<String>());
            }
        }
    }
    installed_repos.sort();

    let storage = compute_storage_usage(paths);
    let recent_crashes = read_recent_crashes(paths.uid).len();

    let mut clean_fe_errors = Vec::new();
    for item in frontend_errors.iter().take(20) {
        let src = item
            .get("source")
            .and_then(Value::as_str)
            .unwrap_or("ui")
            .chars()
            .take(40)
            .collect::<String>();
        let msg = redact_sensitive_text(item.get("message").and_then(Value::as_str).unwrap_or(""));
        let at = item.get("at").and_then(Value::as_u64).unwrap_or(0);
        if !msg.is_empty() {
            clean_fe_errors.push(json!({"at": at, "source": src, "message": msg}));
        }
    }

    let report = json!({
        "schemaVersion": 1,
        "privacyPolicy": "strict-whitelist-zero-user-input-zero-identifiers",
        "generatedAt": iso_ts,
        "plugin": {
            "name": "Keyboard Buddy",
            "version": VERSION,
        },
        "platform": platform,
        "ibus": {
            "systemdService": svc_state,
            "dropinInstalled": dropin,
            "coreBinaryReady": core_bin,
            "ipcSocketExists": sock_ready,
            "ibusAddressResolved": ibus_addr_ok,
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
                "enabled": v_enabled,
                "mode": v_mode,
                "provider": v_provider,
                "hasApiKey": has_voice_secret,
                "offlineReady": is_offline_voice_bundle_ready(paths),
                "offlineFormat": if has_ort { "ort-mmap" } else if has_onnx { "onnx" } else { "none" },
                "devRecordingEnabled": v_dev_rec,
            },
            "appearance": app_summary,
        },
        "assets": {
            "librimeSoReady": paths.librime_so().is_file(),
            "installedRepos": installed_repos,
            "swipeEnLexicon": read_receipt_summary(&paths.bundles_dir().join("swipe-en-lexicon")),
            "swipeCtcEncoder": read_receipt_summary(&paths.bundles_dir().join("swipe-ctc-encoder")),
            "voiceZhOffline": read_receipt_summary(&voice_dir),
            "ptrieCacheReady": paths.ptrie_cache_file().is_file(),
        },
        "storage": {
            "totalBytes": storage.get("totalBytes").and_then(Value::as_u64).unwrap_or(0),
            "reclaimableBytes": storage.get("reclaimableBytes").and_then(Value::as_u64).unwrap_or(0),
        },
        "health": {
            "recentCrashCount": recent_crashes,
            "frontendErrors": clean_fe_errors,
        },
    });

    let summary = format!(
        "Keyboard Buddy v{VERSION} ({iso_ts})\nPlatform: {} {} (build {}, kernel {}, board {} {})\nIBus: service={}, dropin={}, core={}, sock={}, addr={}\nRime: enabled={}, deployed={}, repo={}, schema={}, shuangpin={} ({}), addons={}\nVoice: mode={}, offlineReady={} ({}), Swipe: enabled={} (pads={}, touch={})\nHealth: crashes={}, feErrors={}",
        report["platform"]["osId"].as_str().unwrap_or("linux"),
        report["platform"]["osVersionId"].as_str().unwrap_or("-"),
        report["platform"]["osBuildId"].as_str().unwrap_or("-"),
        report["platform"]["kernel"].as_str().unwrap_or("-"),
        report["platform"]["boardVendor"].as_str().unwrap_or("-"),
        report["platform"]["boardName"].as_str().unwrap_or("-"),
        report["ibus"]["systemdService"].as_str().unwrap_or("-"),
        dropin,
        core_bin,
        sock_ready,
        ibus_addr_ok,
        enabled,
        deployed,
        active_repo,
        active_schema,
        sp_enabled,
        sp_scheme,
        addons.len(),
        v_mode,
        report["features"]["voice"]["offlineReady"].as_bool().unwrap_or(false),
        report["features"]["voice"]["offlineFormat"].as_str().unwrap_or("none"),
        report["features"]["swipe"]["enabled"].as_bool().unwrap_or(false),
        report["features"]["swipe"]["padsEnabled"].as_bool().unwrap_or(false),
        report["features"]["swipe"]["touchEnabled"].as_bool().unwrap_or(true),
        recent_crashes,
        clean_fe_errors.len(),
    );

    (report, summary)
}

pub fn export_diagnostic_report(
    paths: &KBPaths,
    plugin_dir: &Path,
    frontend_errors: &[Value],
) -> Result<Value, String> {
    let (report, summary) = build_whitelisted_diagnostic_report(paths, plugin_dir, frontend_errors);
    let (_, slug) = utc_iso_and_slug();
    let file_name = format!("keyboard-buddy-diag-{slug}.json");
    let downloads = paths.home.join("Downloads");
    let out_dir = if fs::create_dir_all(&downloads).is_ok() {
        downloads
    } else {
        let fallback = paths.data_dir.join("diagnostics");
        fs::create_dir_all(&fallback).map_err(|e| format!("Failed to create diagnostics dir: {e}"))?;
        fallback
    };
    let out_path = out_dir.join(&file_name);
    let payload = serde_json::to_vec_pretty(&report).map_err(|e| e.to_string())?;
    atomic_write_bytes(&out_path, &payload, 0o644).map_err(|e| e.to_string())?;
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

fn detect_lan_ipv4() -> Option<Ipv4Addr> {
    let sock = UdpSocket::bind(("0.0.0.0", 0)).ok()?;
    sock.connect(("198.51.100.1", 80)).ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip),
        _ => None,
    }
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

fn render_diag_pickup_html(file_name: &str, dl_href: &str, summary: &str, zh: bool) -> String {
    let title = if zh { "Keyboard Buddy 隐私诊断包" } else { "Keyboard Buddy Diagnostic Bundle" };
    let note = if zh {
        "严格白名单导出：不含任何击键、候选词、个人短语、语音录音/文本、API 密钥或设备序列号。"
    } else {
        "Strict privacy whitelist: zero keystrokes, candidates, custom phrases, voice audio/text, API keys, or serials."
    };
    let dl_label = if zh { "⬇ 下载诊断 JSON 文件" } else { "⬇ Download Diagnostic JSON" };
    let copy_label = if zh { "复制摘要文本" } else { "Copy Summary" };
    let mail_label = if zh { "发送反馈邮件" } else { "Send Feedback Email" };
    let issue_label = if zh { "提交 GitHub Issue" } else { "Open GitHub Issue" };

    let subject = url_encode(&format!("[KeyboardBuddy] Diagnostic Report ({file_name})"));
    let body = url_encode(&format!("{summary}\n\n(Please attach {file_name} if downloaded.)"));
    let mailto = format!("mailto:{FEEDBACK_EMAIL}?subject={subject}&body={body}");

    format!(
        r#"<!doctype html><html lang="{}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{}</title>
<style>
body{{margin:0;padding:18px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0d131c;color:#e6edf5}}
.card{{max-width:540px;margin:0 auto;background:#151f2e;border:1px solid rgba(125,211,252,.22);border-radius:14px;padding:18px;box-shadow:0 14px 36px rgba(0,0,0,.45)}}
h1{{font-size:18px;margin:0 0 8px;color:#7dd3fc}}
p{{font-size:13px;line-height:1.5;color:#9fb2c8;margin:0 0 14px}}
pre{{background:#0a0f17;border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:12px;font-size:12px;line-height:1.45;overflow-x:auto;white-space:pre-wrap;color:#cbd5e1}}
.btns{{display:grid;gap:10px;margin-top:14px}}
a.btn,button.btn{{display:block;text-align:center;text-decoration:none;padding:12px 14px;border-radius:10px;font-weight:600;font-size:14px;border:1px solid rgba(255,255,255,.14);cursor:pointer;background:#1e293b;color:#f8fafc}}
a.primary{{background:#0284c7;border-color:#38bdf8;color:#fff}}
</style></head><body><div class="card">
<h1>{}</h1><p>{}</p>
<pre id="sum">{}</pre>
<div class="btns">
<a class="btn primary" href="{}" download="{}">{}</a>
<button class="btn" type="button" onclick="navigator.clipboard&&navigator.clipboard.writeText(document.getElementById('sum').innerText).then(()=>this.innerText='✓ OK')">{}</button>
<a class="btn" href="{}">{} ({})</a>
<a class="btn" href="{}" target="_blank" rel="noopener">{}</a>
</div></div></body></html>"#,
        if zh { "zh-CN" } else { "en" },
        html_escape(title),
        html_escape(title),
        html_escape(note),
        html_escape(summary),
        html_escape(dl_href),
        html_escape(file_name),
        html_escape(dl_label),
        html_escape(copy_label),
        html_escape(&mailto),
        html_escape(mail_label),
        html_escape(FEEDBACK_EMAIL),
        html_escape(FEEDBACK_ISSUE_URL),
        html_escape(issue_label),
    )
}

struct ActiveDiagShare {
    stop: Arc<AtomicBool>,
    port: u16,
    url: String,
    file_name: String,
    expires_at: Instant,
    ttl_secs: u64,
    handle: Option<JoinHandle<()>>,
}

impl Drop for ActiveDiagShare {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", self.port));
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

pub struct DiagnosticShareManager {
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
            inner: Mutex::new(None),
        }
    }

    pub fn stop(&self) -> Value {
        if let Ok(mut guard) = self.inner.lock() {
            *guard = None;
        }
        self.status()
    }

    pub fn status(&self) -> Value {
        let Ok(mut guard) = self.inner.lock() else {
            return json!({"ok": false, "active": false});
        };
        if let Some(active) = guard.as_ref() {
            let now = Instant::now();
            if now < active.expires_at && !active.stop.load(Ordering::SeqCst) {
                let rem = active.expires_at.saturating_duration_since(now).as_secs();
                return json!({
                    "ok": true,
                    "active": true,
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
        *guard = None;
        json!({
            "ok": true,
            "active": false,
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
        self.stop();
        let ttl = ttl_secs.clamp(30, 1800);
        let export = match export_diagnostic_report(paths, plugin_dir, frontend_errors) {
            Ok(v) => v,
            Err(e) => return json!({"ok": false, "active": false, "error": e}),
        };
        let file_name = export["fileName"].as_str().unwrap_or("keyboard-buddy-diag.json").to_string();
        let summary = export["summaryText"].as_str().unwrap_or("").to_string();
        let json_bytes = serde_json::to_vec_pretty(&export["report"]).unwrap_or_default();

        let bind_addr = if local_only { "127.0.0.1:0" } else { "0.0.0.0:0" };
        let listener = match TcpListener::bind(bind_addr) {
            Ok(l) => l,
            Err(e) => return json!({"ok": false, "active": false, "error": format!("Bind failed: {e}")}),
        };
        let port = match listener.local_addr() {
            Ok(a) => a.port(),
            Err(e) => return json!({"ok": false, "active": false, "error": e.to_string()}),
        };
        let _ = listener.set_nonblocking(true);

        let host = if local_only {
            "127.0.0.1".to_string()
        } else {
            match detect_lan_ipv4() {
                Some(ip) => ip.to_string(),
                None => {
                    return json!({
                        "ok": false,
                        "active": false,
                        "error": "未检测到可用局域网 Wi-Fi/以太网地址，已将诊断包保存至本地 ~/Downloads",
                        "displayPath": export["displayPath"],
                        "fileName": file_name,
                        "summaryText": summary,
                    });
                }
            }
        };

        let token = random_hex_128();
        let page_path = format!("/d/{token}");
        let json_path = format!("/d/{token}/{file_name}");
        let zh = locale.to_ascii_lowercase().starts_with("zh");
        let html_bytes = render_diag_pickup_html(&file_name, &json_path, &summary, zh).into_bytes();
        let url = format!("http://{host}:{port}{page_path}");

        let stop = Arc::new(AtomicBool::new(false));
        let stop_bg = Arc::clone(&stop);
        let expires_at = Instant::now() + Duration::from_secs(ttl);
        let html_arc = Arc::new(html_bytes);
        let json_arc = Arc::new(json_bytes);
        let fname_hdr = file_name.clone();

        let handle = thread::spawn(move || {
            while !stop_bg.load(Ordering::SeqCst) && Instant::now() < expires_at {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if stop_bg.load(Ordering::SeqCst) {
                            break;
                        }
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                        let _ = stream.set_write_timeout(Some(Duration::from_secs(6)));
                        let mut buf = [0u8; 4096];
                        if let Ok(n) = stream.read(&mut buf)
                            && n > 0
                        {
                            let req = String::from_utf8_lossy(&buf[..n]);
                            let first = req.lines().next().unwrap_or("");
                            let mut parts = first.split_whitespace();
                            let method = parts.next().unwrap_or("");
                            let path = parts.next().unwrap_or("").split('?').next().unwrap_or("");
                            if (method == "GET" || method == "HEAD") && path == page_path {
                                let hdr = format!(
                                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
                                    html_arc.len()
                                );
                                let _ = stream.write_all(hdr.as_bytes());
                                if method == "GET" {
                                    let _ = stream.write_all(&html_arc);
                                }
                            } else if (method == "GET" || method == "HEAD") && path == json_path {
                                let hdr = format!(
                                    "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Disposition: attachment; filename=\"{}\"\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
                                    fname_hdr,
                                    json_arc.len()
                                );
                                let _ = stream.write_all(hdr.as_bytes());
                                if method == "GET" {
                                    let _ = stream.write_all(&json_arc);
                                }
                            } else {
                                let _ = stream.write_all(
                                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                                );
                            }
                        }
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(45));
                    }
                    Err(_) => break,
                }
            }
            stop_bg.store(true, Ordering::SeqCst);
        });

        if let Ok(mut guard) = self.inner.lock() {
            *guard = Some(ActiveDiagShare {
                stop,
                port,
                url,
                file_name,
                expires_at,
                ttl_secs: ttl,
                handle: Some(handle),
            });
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

    #[test]
    fn diagnostic_report_enforces_strict_zero_user_content_and_serves_pickup_page() {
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

        // Seed highly sensitive secrets, typed phrases, and private URLs that MUST NOT leak!
        fs::write(
            paths.state_file(),
            serde_json::to_vec(&json!({
                "enabled": true,
                "activeRepoId": "rime-ice",
                "activeSchema": "double_pinyin_flypy",
                "mirrorPrefix": "https://private-mirror.example.com",
                "voice": {
                    "enabled": true,
                    "mode": "online",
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

        let fe_errs = vec![json!({
            "at": 1700000000u64,
            "source": "voice.test",
            "message": "Failed connecting https://100.64.0.42:18080/v1 with sk-LEAKED-KEY at /home/deckuser/secret.txt"
        })];

        let exported = export_diagnostic_report(&paths, &plugin_dir, &fe_errs).unwrap();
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
        assert!(exported["displayPath"].as_str().unwrap().starts_with("~/Downloads/keyboard-buddy-diag-"));

        // Verify local read-only QR share pickup page & JSON attachment download
        let mgr = DiagnosticShareManager::new();
        let started = mgr.start(&paths, &plugin_dir, &fe_errs, "zh-cn", true, 120);
        assert_eq!(started["ok"].as_bool(), Some(true), "started={started}");
        assert_eq!(started["active"].as_bool(), Some(true));
        let url = started["url"].as_str().unwrap();
        let fname = started["fileName"].as_str().unwrap();
        let rest = url.strip_prefix("http://127.0.0.1:").unwrap();
        let (port_s, page_p) = rest.split_once('/').unwrap();
        let port: u16 = port_s.parse().unwrap();

        let mut c1 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(c1, "GET /{page_p} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut r1 = String::new();
        c1.read_to_string(&mut r1).unwrap();
        assert!(r1.contains("HTTP/1.1 200 OK") && r1.contains(FEEDBACK_EMAIL));

        let mut c2 = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(c2, "GET /{page_p}/{fname} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut r2 = String::new();
        c2.read_to_string(&mut r2).unwrap();
        assert!(r2.contains("Content-Disposition: attachment") && r2.contains("strict-whitelist"));

        mgr.stop();
        let _ = fs::remove_dir_all(&tmp);
    }
}
