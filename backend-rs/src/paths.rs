use serde_json::{Map, Value, json};
use std::ffi::CString;
use std::fs;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const VERSION: &str = "0.1.0";
pub const NATIVE_PINYIN_ENGINE: &str = "/usr/lib/ibus/ibus-engine-pinyin";
pub const NATIVE_SIMPLE_ENGINE: &str = "/usr/lib/ibus/ibus-engine-simple";
pub const CRASH_WINDOW_SEC: f64 = 15.0;
pub const MAX_CRASHES: usize = 3;

#[derive(Clone, Debug)]
pub struct KBPaths {
    pub uid: u32,
    pub home: PathBuf,
    pub data_dir: PathBuf,
}

impl KBPaths {
    pub fn resolve(data_dir_override: Option<&Path>) -> Self {
        let uid = unsafe { libc::getuid() };
        let home = std::env::var_os("KB_HOME_DIR")
            .or_else(|| std::env::var_os("DECKY_USER_HOME"))
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/home/deck"));

        let data_dir = if let Some(d) = data_dir_override {
            d.to_path_buf()
        } else if let Some(env_d) = std::env::var_os("KB_DATA_DIR") {
            PathBuf::from(env_d)
        } else {
            home.join(".local/share/keyboard-buddy")
        };

        Self { uid, home, data_dir }
    }

    pub fn state_file(&self) -> PathBuf {
        self.data_dir.join("state.json")
    }
    pub fn voice_secret_file(&self) -> PathBuf {
        self.data_dir.join("voice-secret.json")
    }
    pub fn lan_bookmark_file(&self) -> PathBuf {
        self.data_dir.join("lan-bookmark.json")
    }
    pub fn runtime_dir(&self) -> PathBuf {
        self.data_dir.join("runtime")
    }
    pub fn librime_so(&self) -> PathBuf {
        self.runtime_dir().join("lib/librime.so")
    }
    pub fn shared_data_dir(&self) -> PathBuf {
        self.runtime_dir().join("share/rime-data")
    }
    pub fn rime_user_dir(&self) -> PathBuf {
        self.data_dir.join("rime-user")
    }
    pub fn custom_phrase_file(&self) -> PathBuf {
        self.rime_user_dir().join("custom_phrase.txt")
    }
    pub fn repos_dir(&self) -> PathBuf {
        self.data_dir.join("repos")
    }
    pub fn bundles_dir(&self) -> PathBuf {
        self.data_dir.join("bundles")
    }
    pub fn cache_dir(&self) -> PathBuf {
        self.data_dir.join("cache")
    }
    pub fn traces_dir(&self) -> PathBuf {
        self.data_dir.join("traces")
    }
    pub fn swipe_traces_file(&self) -> PathBuf {
        self.traces_dir().join("swipe-traces-v1.jsonl")
    }
    pub fn voice_dev_traces_dir(&self) -> PathBuf {
        self.traces_dir().join("voice-dev")
    }
    pub fn voice_dev_manifest_file(&self) -> PathBuf {
        self.voice_dev_traces_dir().join("voice-recordings-v1.jsonl")
    }
    pub fn ptrie_cache_file(&self) -> PathBuf {
        self.cache_dir().join("pinyin-ptrie-v5.bin")
    }
    pub fn embedded_en_cache_file(&self) -> PathBuf {
        self.cache_dir().join("rime-embedded-en-v1.json")
    }
    pub fn ibus_socket_dir(&self) -> PathBuf {
        if let Some(ov) = std::env::var_os("KB_RUNTIME_SOCK_DIR").or_else(|| std::env::var_os("KB_SOCKET_DIR")) {
            return PathBuf::from(ov);
        }
        if let Some(xdg) = std::env::var_os("XDG_RUNTIME_DIR") {
            let p = PathBuf::from(xdg);
            if p.is_dir() {
                return p.join("keyboard-buddy");
            }
        }
        let run_u = PathBuf::from(format!("/run/user/{}", self.uid));
        if run_u.is_dir() {
            return run_u.join("keyboard-buddy");
        }
        self.data_dir.join("run")
    }
    pub fn ibus_socket_file(&self) -> PathBuf {
        if let Some(ov) = std::env::var_os("KB_IBUS_SOCKET") {
            return PathBuf::from(ov);
        }
        self.ibus_socket_dir().join("ibus.sock")
    }
}

pub fn default_state_map() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("schemaVersion".into(), json!(1));
    m.insert("enabled".into(), json!(false));
    m.insert("activeRepoId".into(), Value::Null);
    m.insert("activeSchema".into(), json!("rime_ice"));
    m.insert("enabledAddons".into(), json!([]));
    m.insert("cdnBaseUrl".into(), json!(""));
    m.insert("reloadEpoch".into(), json!(0));
    m.insert("swipeEnabled".into(), json!(false));
    m.insert("swipeTouchEnabled".into(), json!(true));
    m.insert("swipePadsEnabled".into(), json!(false));
    m.insert("swipeTrailEnabled".into(), json!(true));
    m.insert("swipeTraceRecordingEnabled".into(), json!(false));
    m.insert("enabledBundles".into(), json!(["swipe-en-lexicon"]));
    m
}

pub fn load_state(paths: &KBPaths) -> Map<String, Value> {
    let mut base = default_state_map();
    if let Ok(raw) = fs::read_to_string(paths.state_file())
        && let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw)
    {
        for (k, v) in obj {
            base.insert(k, v);
        }
    }
    base
}

pub fn with_state_flock<T, F: FnOnce() -> Result<T, String>>(paths: &KBPaths, f: F) -> Result<T, String> {
    use std::os::unix::io::AsRawFd;
    fs::create_dir_all(&paths.data_dir).map_err(|e| format!("Failed creating data_dir: {e}"))?;
    let lock_path = paths.data_dir.join(".state.lock");
    if let Ok(meta) = fs::symlink_metadata(&lock_path)
        && meta.file_type().is_symlink()
    {
        return Err("Refusing to open symlinked .state.lock".to_string());
    }
    let lock_file = fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&lock_path)
        .map_err(|e| format!("Failed opening .state.lock: {e}"))?;
    let rc = unsafe { libc::flock(lock_file.as_raw_fd(), libc::LOCK_EX) };
    if rc != 0 {
        return Err("Failed acquiring flock on .state.lock".to_string());
    }
    let out = f();
    unsafe {
        let _ = libc::flock(lock_file.as_raw_fd(), libc::LOCK_UN);
    }
    out
}

pub fn atomic_write_bytes(path: &Path, payload: &[u8], mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    if let Some(parent) = path.parent() {
        if let Ok(pm) = fs::symlink_metadata(parent)
            && pm.file_type().is_symlink()
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Refusing atomic_write_bytes inside symlinked parent directory",
            ));
        }
        fs::create_dir_all(parent)?;
    }
    if let Ok(tm) = fs::symlink_metadata(path)
        && tm.file_type().is_symlink()
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refusing atomic_write_bytes onto symlinked target file",
        ));
    }
    let pid = unsafe { libc::getpid() };
    for attempt in 0..16u32 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp = path.with_file_name(format!(
            ".{}.{}.{}.{}.tmp",
            path.file_name().and_then(|s| s.to_str()).unwrap_or("tmp"),
            pid,
            nanos,
            attempt
        ));
        let opened = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .custom_flags(libc::O_NOFOLLOW)
            .mode(mode)
            .open(&tmp);
        let mut f = match opened {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        };
        let res = (|| -> std::io::Result<()> {
            f.set_permissions(fs::Permissions::from_mode(mode))?;
            f.write_all(payload)?;
            f.sync_all()?;
            drop(f);
            fs::rename(&tmp, path)?;
            Ok(())
        })();
        if res.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        return res;
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "Unable to allocate unique atomic temporary file",
    ))
}

pub fn check_modes(paths: &KBPaths) -> (bool, bool) {
    let sf = paths.state_file();
    if !sf.is_file() {
        return (false, false);
    }
    let Ok(raw) = fs::read_to_string(&sf) else {
        return (false, false);
    };
    let Ok(Value::Object(state)) = serde_json::from_str::<Value>(&raw) else {
        return (false, false);
    };
    let enabled = state.get("enabled").and_then(Value::as_bool).unwrap_or(false);
    let rime_ready = enabled
        && paths.librime_so().is_file()
        && paths.rime_user_dir().join("build/default.yaml").is_file();

    let swipe_enabled = state.get("swipeEnabled").and_then(Value::as_bool).unwrap_or(false);
    let has_en_bundle = state
        .get("enabledBundles")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().any(|v| v.as_str() == Some("swipe-en-lexicon")))
        .unwrap_or(false);
    let en_ready = swipe_enabled
        && has_en_bundle
        && paths.bundles_dir().join("swipe-en-lexicon/en.json").is_file();

    (rime_ready, en_ready)
}

pub fn crash_file_path(uid: u32) -> PathBuf {
    if let Some(ov) = std::env::var_os("KB_CRASH_FILE") {
        return PathBuf::from(ov);
    }
    PathBuf::from(format!("/tmp/keyboard-buddy-ibus-crashes-{uid}.json"))
}

pub fn now_unix_secs_f64() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

pub fn read_recent_crashes(uid: u32) -> Vec<f64> {
    let cf = crash_file_path(uid);
    let now = now_unix_secs_f64();
    let Ok(raw) = fs::read_to_string(&cf) else {
        return Vec::new();
    };
    let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    arr.into_iter()
        .filter_map(|v| v.as_f64())
        .filter(|&t| (now - t) < CRASH_WINDOW_SEC)
        .collect()
}

pub fn record_crash(uid: u32, mut recent: Vec<f64>) {
    recent.push(now_unix_secs_f64());
    let start = recent.len().saturating_sub(MAX_CRASHES);
    let slice = &recent[start..];
    if let Ok(txt) = serde_json::to_string(slice) {
        let _ = fs::write(crash_file_path(uid), txt);
    }
}

pub fn fallback_to_native_execv(prefer_simple: bool, extra_args: &[String]) -> ! {
    let target = if let Ok(ov) = std::env::var("KB_NATIVE_ENGINE")
        && !ov.is_empty()
    {
        ov
    } else if prefer_simple && Path::new(NATIVE_SIMPLE_ENGINE).is_file() {
        NATIVE_SIMPLE_ENGINE.to_string()
    } else {
        NATIVE_PINYIN_ENGINE.to_string()
    };

    let c_prog = CString::new(target.as_str()).unwrap_or_else(|_| CString::new(NATIVE_PINYIN_ENGINE).unwrap());
    let mut c_args: Vec<CString> = Vec::with_capacity(extra_args.len() + 1);
    c_args.push(c_prog.clone());
    for a in extra_args {
        if let Ok(cs) = CString::new(a.as_str()) {
            c_args.push(cs);
        }
    }
    let mut ptrs: Vec<*const libc::c_char> = c_args.iter().map(|s| s.as_ptr()).collect();
    ptrs.push(std::ptr::null());
    unsafe {
        libc::execv(c_prog.as_ptr(), ptrs.as_ptr());
    }
    std::process::exit(127);
}
