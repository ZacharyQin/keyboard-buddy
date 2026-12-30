use serde_json::{Map, Value, json};
use std::ffi::CString;
use std::fs;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const PROTOCOL_VERSION: u32 = 2;
pub const NATIVE_PINYIN_ENGINE: &str = "/usr/lib/ibus/ibus-engine-pinyin";
pub const NATIVE_SIMPLE_ENGINE: &str = "/usr/lib/ibus/ibus-engine-simple";
pub const CRASH_WINDOW_SEC: f64 = 15.0;
pub const MAX_CRASHES: usize = 3;

pub fn compute_crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xffff_ffff;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

pub fn binary_identity_for_path(path: &Path) -> Option<(u64, String)> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.file_type().is_file() {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let size = bytes.len() as u64;
    let crc = compute_crc32_ieee(&bytes);
    Some((size, format!("{size}:{crc:08x}")))
}

pub fn current_binary_identity() -> (u64, &'static str) {
    static IDENTITY: OnceLock<(u64, String)> = OnceLock::new();
    let (sz, fp) = IDENTITY.get_or_init(|| {
        let exe_bytes = fs::read("/proc/self/exe")
            .or_else(|_| std::env::current_exe().and_then(fs::read));
        match exe_bytes {
            Ok(bytes) => {
                let size = bytes.len() as u64;
                let crc = compute_crc32_ieee(&bytes);
                (size, format!("{size}:{crc:08x}"))
            }
            Err(_) => (0, String::new()),
        }
    });
    (*sz, fp.as_str())
}

/// Pre-computes and caches the binary size + IEEE CRC32 build fingerprint once during startup
/// so `ping` and `capture_live_snapshot` on the single-threaded event loop perform 0 disk I/O.
pub fn prewarm_binary_identity() {
    let _ = current_binary_identity();
}

#[derive(Clone, Debug)]
pub struct KBPaths {
    pub uid: u32,
    pub home: PathBuf,
    pub data_dir: PathBuf,
    pub socket_file_override: Option<PathBuf>,
    pub crash_file_override: Option<PathBuf>,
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

        Self {
            uid,
            home,
            data_dir,
            socket_file_override: None,
            crash_file_override: None,
        }
    }

    /// Creates a fully isolated `KBPaths` instance whose Unix IPC socket and crash counter file
    /// reside strictly under `data_dir/run/`, never touching `/run/user/<uid>` or `XDG_RUNTIME_DIR`.
    pub fn isolated_for_test(uid: u32, home: PathBuf, data_dir: PathBuf) -> Self {
        let sock = data_dir.join("run/ibus.sock");
        let crash = data_dir.join("run/crashes.json");
        Self {
            uid,
            home,
            data_dir,
            socket_file_override: Some(sock),
            crash_file_override: Some(crash),
        }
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
    pub fn wallpapers_dir(&self) -> PathBuf {
        self.data_dir.join("wallpapers")
    }
    pub fn ibus_dir(&self) -> PathBuf {
        self.data_dir.join("ibus")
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
        if let Some(ref sock) = self.socket_file_override
            && let Some(parent) = sock.parent()
        {
            return parent.to_path_buf();
        }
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
        if let Some(ref sock) = self.socket_file_override {
            return sock.clone();
        }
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

/// Normalize `raw_path` by stripping all trailing `/` and `.` (`Component::CurDir`) components,
/// rejecting `..` (`Component::ParentDir`) or paths without a final `Component::Normal` leaf.
/// On Linux/POSIX, passing `symlink_dir/` or `symlink_dir/.` to `symlink_metadata` or
/// `open(..., O_DIRECTORY | O_NOFOLLOW)` traverses the symlink as an intermediate component;
/// normalizing and opening via `openat(parent_fd, leaf, O_DIRECTORY | O_NOFOLLOW)` closes that bypass.
fn normalize_anchored_dir_path(raw_path: &Path) -> std::io::Result<(PathBuf, PathBuf, CString)> {
    let mut clean = PathBuf::new();
    let mut last_normal: Option<std::ffi::OsString> = None;
    for comp in raw_path.components() {
        match comp {
            Component::Prefix(p) => {
                clean.push(p.as_os_str());
                last_normal = None;
            }
            Component::RootDir => {
                clean.push(comp.as_os_str());
                last_normal = None;
            }
            Component::CurDir => {}
            Component::ParentDir => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "Refusing data_dir containing parent traversal '..'",
                ));
            }
            Component::Normal(seg) => {
                clean.push(seg);
                last_normal = Some(seg.to_os_string());
            }
        }
    }
    let Some(leaf) = last_normal else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refusing root or empty data_dir without leaf directory component",
        ));
    };
    let parent = match clean.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => PathBuf::from("."),
    };
    let c_leaf = CString::new(leaf.as_os_str().as_bytes()).map_err(|_| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "data_dir leaf contains NUL")
    })?;
    Ok((clean, parent, c_leaf))
}

/// Open `raw_path` as an `O_DIRECTORY | O_NOFOLLOW` directory FD, creating it only if absent
/// and strictly refusing symlinked `data_dir` (including trailing `/` or `/.` variants) or
/// symlinked parent. Keeping the returned `fs::File` alive anchors subsequent `mkdirat` /
/// `openat` calls against TOCTOU symlink swaps.
pub fn open_anchored_data_dir(raw_path: &Path) -> std::io::Result<fs::File> {
    let (clean_dir, parent_dir, c_leaf) = normalize_anchored_dir_path(raw_path)?;

    match fs::symlink_metadata(&clean_dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "Refusing to operate through symlinked data_dir",
                ));
            }
            if !meta.file_type().is_dir() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "data_dir exists and is not a directory",
                ));
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            match fs::symlink_metadata(&parent_dir) {
                Ok(pmeta) if pmeta.file_type().is_symlink() => {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidInput,
                        "Refusing to create data_dir inside symlinked parent directory",
                    ));
                }
                Ok(pmeta) if !pmeta.file_type().is_dir() => {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidInput,
                        "data_dir parent exists and is not a directory",
                    ));
                }
                Ok(_) => {}
                Err(pe) if pe.kind() == std::io::ErrorKind::NotFound => {
                    fs::create_dir_all(&parent_dir)?;
                }
                Err(pe) => return Err(pe),
            }
        }
        Err(e) => return Err(e),
    }

    let c_parent = CString::new(parent_dir.as_os_str().as_bytes()).map_err(|_| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "data_dir parent contains NUL")
    })?;
    let dir_flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    let pfd = unsafe { libc::open(c_parent.as_ptr(), dir_flags) };
    if pfd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let parent_folder = unsafe { fs::File::from_raw_fd(pfd) };

    let mk_rc = unsafe { libc::mkdirat(parent_folder.as_raw_fd(), c_leaf.as_ptr(), 0o700) };
    if mk_rc != 0 {
        let mk_err = std::io::Error::last_os_error();
        if mk_err.raw_os_error() != Some(libc::EEXIST) {
            return Err(mk_err);
        }
    }

    let dfd = unsafe { libc::openat(parent_folder.as_raw_fd(), c_leaf.as_ptr(), dir_flags) };
    if dfd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(unsafe { fs::File::from_raw_fd(dfd) })
}

pub fn with_state_flock<T, F: FnOnce() -> Result<T, String>>(paths: &KBPaths, f: F) -> Result<T, String> {
    let data_folder = open_anchored_data_dir(&paths.data_dir)
        .map_err(|e| format!("Refusing or failed opening data_dir: {e}"))?;
    let c_lock = CString::new(".state.lock")
        .map_err(|_| "Invalid lock filename".to_string())?;
    let lock_flags = libc::O_RDWR | libc::O_CREAT | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    // SAFETY: c_lock is NUL-terminated single filename anchored to `data_folder` (`O_DIRECTORY | O_NOFOLLOW`).
    let lock_fd = unsafe {
        libc::openat(
            data_folder.as_raw_fd(),
            c_lock.as_ptr(),
            lock_flags,
            0o600 as libc::c_uint,
        )
    };
    if lock_fd < 0 {
        return Err(format!(
            "Failed opening anchored .state.lock: {}",
            std::io::Error::last_os_error()
        ));
    }
    let lock_file = unsafe { fs::File::from_raw_fd(lock_fd) };
    let lock_meta = lock_file
        .metadata()
        .map_err(|e| format!("Failed stating .state.lock: {e}"))?;
    if !lock_meta.is_file() {
        return Err("Refusing non-regular .state.lock".to_string());
    }
    if let Ok(owner) = data_folder.metadata() {
        let (euid, egid) = unsafe { (libc::geteuid(), libc::getegid()) };
        if euid == 0 && (owner.uid(), owner.gid()) != (euid, egid) {
            let _ = std::os::unix::fs::fchown(&lock_file, Some(owner.uid()), Some(owner.gid()));
        }
    }
    let rc = unsafe { libc::flock(lock_file.as_raw_fd(), libc::LOCK_EX) };
    if rc != 0 {
        return Err("Failed acquiring flock on .state.lock".to_string());
    }
    let out = f();
    unsafe {
        let _ = libc::flock(lock_file.as_raw_fd(), libc::LOCK_UN);
    }
    // Keep both lock_file and anchored data_folder alive until unlock completes
    drop(lock_file);
    drop(data_folder);
    out
}

fn random_tmp_suffix() -> String {
    let mut bytes = [0u8; 16];
    if let Ok(mut f) = fs::File::open("/dev/urandom")
        && f.read_exact(&mut bytes).is_ok()
    {
        let mut out = String::with_capacity(32);
        for b in bytes {
            use std::fmt::Write as _;
            let _ = write!(&mut out, "{b:02x}");
        }
        return out;
    }
    let pid = unsafe { libc::getpid() };
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{pid}-{nanos:x}")
}

/// Directory-handle anchored, symlink-refusing atomic file writer (`O_DIRECTORY | O_NOFOLLOW`
/// + `openat(..., O_CREAT | O_EXCL | O_NOFOLLOW, mode)` + conditional `fchown` when `euid == 0`
/// + `renameat` + `unlinkat` cleanup on failure), ported from Power Timeline v0.6.7.
pub fn write_bytes_anchored_in_dir(
    dir: &Path,
    filename: &str,
    bytes: &[u8],
    mode: u32,
) -> std::io::Result<PathBuf> {
    write_bytes_anchored_in_dir_opts(dir, filename, bytes, mode, false)
}

pub fn write_bytes_anchored_in_dir_no_overwrite(
    dir: &Path,
    filename: &str,
    bytes: &[u8],
    mode: u32,
) -> std::io::Result<PathBuf> {
    write_bytes_anchored_in_dir_opts(dir, filename, bytes, mode, true)
}

fn write_bytes_anchored_in_dir_opts(
    dir: &Path,
    filename: &str,
    bytes: &[u8],
    mode: u32,
    no_overwrite: bool,
) -> std::io::Result<PathBuf> {
    let c_dir = CString::new(dir.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "NUL in dir path"))?;
    let dir_flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    // SAFETY: c_dir is NUL-terminated; fd ownership transfers immediately to `folder`.
    let dir_fd = unsafe { libc::open(c_dir.as_ptr(), dir_flags) };
    if dir_fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let folder = unsafe { fs::File::from_raw_fd(dir_fd) };
    write_bytes_anchored_in_folder(&folder, dir, filename, bytes, mode, no_overwrite)
}

fn write_bytes_anchored_in_folder(
    folder: &fs::File,
    dir: &Path,
    filename: &str,
    bytes: &[u8],
    mode: u32,
    no_overwrite: bool,
) -> std::io::Result<PathBuf> {
    if filename.is_empty() || filename.contains('/') || filename == "." || filename == ".." {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Invalid relative filename for anchored write",
        ));
    }
    let owner = folder.metadata()?;
    let temp_name = format!(".{filename}.{}.tmp", random_tmp_suffix());
    let c_temp = CString::new(temp_name.as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "NUL in temp name"))?;
    let c_final = CString::new(filename.as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "NUL in file name"))?;

    let open_flags =
        libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    // SAFETY: c_temp is NUL-terminated relative name anchored to folder.as_raw_fd().
    let fd = unsafe {
        libc::openat(
            folder.as_raw_fd(),
            c_temp.as_ptr(),
            open_flags,
            mode as libc::c_uint,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let mut file = unsafe { fs::File::from_raw_fd(fd) };
    let write_res = (|| -> std::io::Result<()> {
        file.write_all(bytes)?;
        let chmod_rc = unsafe { libc::fchmod(file.as_raw_fd(), mode as libc::mode_t) };
        if chmod_rc != 0 {
            return Err(std::io::Error::last_os_error());
        }
        let (euid, egid) = unsafe { (libc::geteuid(), libc::getegid()) };
        if euid == 0 && (owner.uid(), owner.gid()) != (euid, egid) {
            std::os::unix::fs::fchown(&file, Some(owner.uid()), Some(owner.gid()))?;
        }
        file.sync_all()?;
        if no_overwrite {
            // M-10: Publish atomically via POSIX `linkat(..., 0)` so an existing file of the
            // same name is NEVER overwritten (`EEXIST` returned instead).
            let linked = unsafe {
                libc::linkat(
                    folder.as_raw_fd(),
                    c_temp.as_ptr(),
                    folder.as_raw_fd(),
                    c_final.as_ptr(),
                    0,
                )
            };
            if linked == 0 {
                unsafe {
                    libc::unlinkat(folder.as_raw_fd(), c_temp.as_ptr(), 0);
                }
                return Ok(());
            }
            let link_err = std::io::Error::last_os_error();
            if link_err.kind() == std::io::ErrorKind::AlreadyExists {
                return Err(link_err);
            }
            // Fallback for filesystems without hardlink support: check non-existence via fstatat
            let mut st_chk: libc::stat = unsafe { std::mem::zeroed() };
            let exists_rc = unsafe {
                libc::fstatat(
                    folder.as_raw_fd(),
                    c_final.as_ptr(),
                    &mut st_chk,
                    libc::AT_SYMLINK_NOFOLLOW,
                )
            };
            if exists_rc == 0 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::AlreadyExists,
                    "Target file already exists",
                ));
            }
        }
        let renamed = unsafe {
            libc::renameat(
                folder.as_raw_fd(),
                c_temp.as_ptr(),
                folder.as_raw_fd(),
                c_final.as_ptr(),
            )
        };
        if renamed != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    })();
    if write_res.is_err() {
        unsafe {
            libc::unlinkat(folder.as_raw_fd(), c_temp.as_ptr(), 0);
        }
    }
    write_res.map(|()| dir.join(filename))
}

fn write_bytes_anchored_in_data_subdir(
    paths: &KBPaths,
    fallback_subdir: &str,
    filename: &str,
    bytes: &[u8],
    mode: u32,
    no_overwrite: bool,
) -> std::io::Result<PathBuf> {
    if fallback_subdir.is_empty()
        || fallback_subdir.contains('/')
        || fallback_subdir == "."
        || fallback_subdir == ".."
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Invalid relative fallback_subdir for anchored write",
        ));
    }
    let data_folder = open_anchored_data_dir(&paths.data_dir)?;
    let data_owner = data_folder.metadata()?;
    let c_sub = CString::new(fallback_subdir).map_err(|_| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "fallback_subdir contains NUL")
    })?;
    let mk_rc = unsafe { libc::mkdirat(data_folder.as_raw_fd(), c_sub.as_ptr(), 0o700) };
    let created_subdir = mk_rc == 0;
    if mk_rc != 0 {
        let mk_err = std::io::Error::last_os_error();
        if mk_err.raw_os_error() != Some(libc::EEXIST) {
            return Err(mk_err);
        }
    }
    // Open `fallback_subdir` strictly relative to `data_folder` (`O_DIRECTORY | O_NOFOLLOW`)
    // without re-resolving `paths.data_dir` by pathname, keeping `data_folder` alive until completion!
    let sub_fd = unsafe {
        libc::openat(
            data_folder.as_raw_fd(),
            c_sub.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if sub_fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    let sub_folder = unsafe { fs::File::from_raw_fd(sub_fd) };
    if created_subdir {
        let (euid, egid) = unsafe { (libc::geteuid(), libc::getegid()) };
        if euid == 0 && (data_owner.uid(), data_owner.gid()) != (euid, egid) {
            let _ = std::os::unix::fs::fchown(
                &sub_folder,
                Some(data_owner.uid()),
                Some(data_owner.gid()),
            );
        }
    }
    let out = write_bytes_anchored_in_folder(
        &sub_folder,
        &paths.data_dir.join(fallback_subdir),
        filename,
        bytes,
        mode,
        no_overwrite,
    );
    drop(sub_folder);
    drop(data_folder);
    out
}

/// Anchored write into user's `~/Downloads` (with `0o600` mode, never following symlinks,
/// and never creating a root-owned `~/Downloads` when `euid == 0`), falling back to
/// `<data_dir>/<fallback_subdir>` when `~/Downloads` is absent or unwritable.
pub fn save_user_download_anchored_with_euid(
    paths: &KBPaths,
    fallback_subdir: &str,
    filename: &str,
    bytes: &[u8],
    mode: u32,
    euid: u32,
) -> std::io::Result<PathBuf> {
    let downloads = paths.home.join("Downloads");

    // When running as non-root user (`euid != 0`), if `home` already exists as a real non-symlink
    // directory and `Downloads` does not exist yet, create `Downloads` safely via `mkdirat`
    // anchored to `home`. When `euid == 0` (root), NEVER create `~/Downloads` itself.
    if euid != 0 && fs::symlink_metadata(&downloads).is_err() {
        if let Ok(c_home) = CString::new(paths.home.as_os_str().as_bytes()) {
            let hfd = unsafe {
                libc::open(
                    c_home.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if hfd >= 0 {
                if let Ok(c_dl) = CString::new("Downloads") {
                    unsafe {
                        let _ = libc::mkdirat(hfd, c_dl.as_ptr(), 0o755);
                    }
                }
                unsafe {
                    libc::close(hfd);
                }
            }
        }
    }

    if let Ok(saved) = write_bytes_anchored_in_dir(&downloads, filename, bytes, mode) {
        return Ok(saved);
    }

    write_bytes_anchored_in_data_subdir(paths, fallback_subdir, filename, bytes, mode, false)
}

pub fn save_user_download_anchored(
    paths: &KBPaths,
    fallback_subdir: &str,
    filename: &str,
    bytes: &[u8],
    mode: u32,
) -> std::io::Result<PathBuf> {
    let euid = unsafe { libc::geteuid() };
    save_user_download_anchored_with_euid(paths, fallback_subdir, filename, bytes, mode, euid)
}

pub fn save_user_download_anchored_no_overwrite_with_euid(
    paths: &KBPaths,
    fallback_subdir: &str,
    filename: &str,
    bytes: &[u8],
    mode: u32,
    euid: u32,
) -> std::io::Result<PathBuf> {
    let downloads = paths.home.join("Downloads");
    if euid != 0 && fs::symlink_metadata(&downloads).is_err() {
        if let Ok(c_home) = CString::new(paths.home.as_os_str().as_bytes()) {
            let hfd = unsafe {
                libc::open(
                    c_home.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if hfd >= 0 {
                if let Ok(c_dl) = CString::new("Downloads") {
                    unsafe {
                        libc::mkdirat(hfd, c_dl.as_ptr(), 0o755);
                    }
                }
                unsafe {
                    libc::close(hfd);
                }
            }
        }
    }
    if let Ok(meta) = fs::symlink_metadata(&downloads)
        && meta.file_type().is_dir()
    {
        match write_bytes_anchored_in_dir_no_overwrite(&downloads, filename, bytes, mode) {
            Ok(saved) => return Ok(saved),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Err(e),
            Err(_) => {}
        }
    }
    write_bytes_anchored_in_data_subdir(paths, fallback_subdir, filename, bytes, mode, true)
}

pub fn format_user_display_path(paths: &KBPaths, out_path: &Path) -> String {
    if let Ok(rel) = out_path.strip_prefix(&paths.home) {
        format!("~/{}", rel.to_string_lossy())
    } else if let Ok(rel) = out_path.strip_prefix(&paths.data_dir) {
        format!("<data>/{}", rel.to_string_lossy())
    } else {
        out_path.to_string_lossy().into_owned()
    }
}

/// Anchored atomic file write: strictly enforces `O_NOFOLLOW` on both the parent directory
/// and the temporary file, propagating the real OS error without degrading to plain path I/O.
pub fn atomic_write_bytes(path: &Path, payload: &[u8], mode: u32) -> std::io::Result<()> {
    let parent = path.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "Target path has no parent")
    })?;
    let fname = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "Invalid file name"))?;
    if fs::symlink_metadata(parent)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refusing to write into symlinked parent directory",
        ));
    }
    if fs::symlink_metadata(path)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Refusing atomic_write_bytes onto symlinked target file",
        ));
    }
    fs::create_dir_all(parent)?;
    write_bytes_anchored_in_dir(parent, fname, payload, mode).map(|_| ())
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

pub fn read_recent_crashes_for_paths(paths: &KBPaths) -> Vec<f64> {
    if let Some(ref cf) = paths.crash_file_override {
        return read_recent_crashes_at(cf);
    }
    read_recent_crashes(paths.uid)
}

pub fn read_recent_crashes(uid: u32) -> Vec<f64> {
    read_recent_crashes_at(&crash_file_path(uid))
}

fn read_recent_crashes_at(cf: &Path) -> Vec<f64> {
    let now = now_unix_secs_f64();
    let Ok(raw) = fs::read_to_string(cf) else {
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


#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn p1_03_anchored_data_dir_refuses_symlinked_data_root_lock_and_diagnostic_export_fallback() {
        let tmp = std::env::temp_dir().join(format!(
            "kb-paths-p1-03-test-{}-{}",
            unsafe { libc::getpid() },
            random_tmp_suffix()
        ));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let missing_home = tmp.join("nonexistent-home");
        let outside_victim = tmp.join("outside-victim");
        fs::create_dir_all(&outside_victim).unwrap();

        // 1) Symlinked `data_dir` -> `outside_victim`:
        //    BOTH `with_state_flock` AND diagnostic export fallback (`save_user_download_anchored_no_overwrite_with_euid`
        //    & `save_user_download_anchored_with_euid`) MUST reject without creating `.state.lock` or subdirs in `outside_victim`!
        let sym_data = tmp.join("symlink-data-dir");
        symlink(&outside_victim, &sym_data).unwrap();
        let sym_variants = [
            sym_data.clone(),
            PathBuf::from(format!("{}/", sym_data.display())),
            PathBuf::from(format!("{}/.", sym_data.display())),
        ];
        for variant in &sym_variants {
            let sym_paths = KBPaths::isolated_for_test(
                unsafe { libc::getuid() },
                missing_home.clone(),
                variant.clone(),
            );

            assert!(
                open_anchored_data_dir(variant).is_err(),
                "open_anchored_data_dir MUST reject symlinked data_dir variant {variant:?}"
            );

            let flock_sym_err = with_state_flock(&sym_paths, || Ok("must-not-run"));
            assert!(
                flock_sym_err.is_err(),
                "with_state_flock MUST reject symlinked data_dir variant {variant:?}: {flock_sym_err:?}"
            );
            assert!(
                !outside_victim.join(".state.lock").exists(),
                "Must NEVER create .state.lock inside symlink target for {variant:?}"
            );

            let diag_fb_sym_err = save_user_download_anchored_no_overwrite_with_euid(
                &sym_paths,
                "diagnostics",
                "kb-diag.json",
                b"{\"ok\":true}",
                0o600,
                0,
            );
            assert!(
                diag_fb_sym_err.is_err(),
                "Diagnostic export fallback MUST reject symlinked data_dir variant {variant:?}: {diag_fb_sym_err:?}"
            );
            assert!(
                !outside_victim.join("diagnostics").exists(),
                "Must NEVER create fallback_subdir inside symlink target for {variant:?}"
            );

            let upd_fb_sym_err = save_user_download_anchored_with_euid(
                &sym_paths,
                "updates",
                "kb-update.zip",
                b"PK",
                0o600,
                0,
            );
            assert!(
                upd_fb_sym_err.is_err(),
                "Download fallback MUST reject symlinked data_dir variant {variant:?}: {upd_fb_sym_err:?}"
            );
            assert!(!outside_victim.join("updates").exists());
        }

        // 2) Real `data_dir`, but `.state.lock` or `data_dir/diagnostics` is a symlink pointing outside!
        let real_data = tmp.join("real-data-dir");
        fs::create_dir_all(&real_data).unwrap();
        let outside_lock = outside_victim.join("victim.lock");
        symlink(&outside_lock, real_data.join(".state.lock")).unwrap();
        symlink(&outside_victim, real_data.join("diagnostics")).unwrap();

        let real_paths = KBPaths::isolated_for_test(unsafe { libc::getuid() }, missing_home, real_data.clone());
        let flock_inner_sym = with_state_flock(&real_paths, || Ok("must-not-run"));
        assert!(
            flock_inner_sym.is_err(),
            "with_state_flock MUST reject symlinked .state.lock via O_NOFOLLOW: {flock_inner_sym:?}"
        );
        assert!(!outside_lock.exists(), "Symlinked .state.lock target must NOT be created");

        let diag_inner_sym = save_user_download_anchored_no_overwrite_with_euid(
            &real_paths,
            "diagnostics",
            "kb-diag.json",
            b"{\"ok\":true}",
            0o600,
            0,
        );
        assert!(
            diag_inner_sym.is_err(),
            "Diagnostic fallback MUST reject symlinked fallback_subdir via openat(O_NOFOLLOW): {diag_inner_sym:?}"
        );
        assert!(!outside_victim.join("kb-diag.json").exists());

        // 3) Clean real `data_dir`: anchored `with_state_flock` and no-overwrite diagnostic fallback succeed!
        fs::remove_file(real_data.join(".state.lock")).unwrap();
        fs::remove_file(real_data.join("diagnostics")).unwrap();

        let locked_val = with_state_flock(&real_paths, || Ok(777)).unwrap();
        assert_eq!(locked_val, 777);
        assert!(real_data.join(".state.lock").is_file());

        let saved_diag = save_user_download_anchored_no_overwrite_with_euid(
            &real_paths,
            "diagnostics",
            "kb-diag.json",
            b"{\"ok\":true}",
            0o600,
            0,
        )
        .unwrap();
        assert_eq!(saved_diag, real_data.join("diagnostics/kb-diag.json"));
        assert_eq!(fs::read(&saved_diag).unwrap(), b"{\"ok\":true}");

        let dup_err = save_user_download_anchored_no_overwrite_with_euid(
            &real_paths,
            "diagnostics",
            "kb-diag.json",
            b"overwrite-attempt",
            0o600,
            0,
        );
        assert_eq!(dup_err.unwrap_err().kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&saved_diag).unwrap(), b"{\"ok\":true}");

        let _ = fs::remove_dir_all(&tmp);
    }
}
