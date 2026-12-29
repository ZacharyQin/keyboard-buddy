//! Categorized disk usage inspection, `statvfs` free-space gating, and FD-anchored cache/trace cleanup.
use crate::paths::KBPaths;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::ffi::{CStr, CString};
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::os::unix::io::RawFd;
use std::path::Path;

const MAX_DIR_WALK_DEPTH: usize = 16;

fn is_active_swipe_cache_name(name: &str) -> bool {
    (name.starts_with("pinyin-ptrie-") && name.ends_with(".bin"))
        || (name.starts_with("rime-embedded-en-") && name.ends_with(".json"))
        || (name.starts_with("pinyin-swipe-skeletons-") && name.ends_with(".json"))
}

struct OwnedDirFd(RawFd);

impl Drop for OwnedDirFd {
    fn drop(&mut self) {
        if self.0 >= 0 {
            unsafe {
                libc::close(self.0);
            }
        }
    }
}

fn open_dir_nofollow(path: &Path) -> Option<OwnedDirFd> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.file_type().is_dir() || meta.file_type().is_symlink() {
        return None;
    }
    let c_path = CString::new(path.as_os_str().as_bytes()).ok()?;
    let fd = unsafe {
        libc::open(
            c_path.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd >= 0 { Some(OwnedDirFd(fd)) } else { None }
}

fn open_subdir_at_nofollow(parent_fd: RawFd, name: &CStr) -> Option<OwnedDirFd> {
    let fd = unsafe {
        libc::openat(
            parent_fd,
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd >= 0 { Some(OwnedDirFd(fd)) } else { None }
}

fn list_dir_entries_fd(dir_fd: RawFd) -> Vec<(CString, String)> {
    let dup_fd = unsafe { libc::fcntl(dir_fd, libc::F_DUPFD_CLOEXEC, 0) };
    if dup_fd < 0 {
        return Vec::new();
    }
    let dirp = unsafe { libc::fdopendir(dup_fd) };
    if dirp.is_null() {
        unsafe {
            libc::close(dup_fd);
        }
        return Vec::new();
    }
    let mut out = Vec::new();
    loop {
        let ent = unsafe { libc::readdir(dirp) };
        if ent.is_null() {
            break;
        }
        let c_name = unsafe { CStr::from_ptr((*ent).d_name.as_ptr()) };
        let bytes = c_name.to_bytes();
        if bytes == b"." || bytes == b".." {
            continue;
        }
        if let Ok(owned_c) = CString::new(bytes) {
            let lossy = String::from_utf8_lossy(bytes).into_owned();
            out.push((owned_c, lossy));
        }
    }
    unsafe {
        libc::closedir(dirp);
    }
    out
}

fn is_voice_bundle_entry(name: &str) -> bool {
    name == "voice-zh-offline" || name.starts_with(".voice-zh-offline.")
}

fn is_rime_gram_bundle_entry(name: &str) -> bool {
    name == "rime-wanxiang-gram" || name.starts_with(".rime-wanxiang-gram.")
}

fn count_regular_stat(st: &libc::stat, seen_hardlinks: &mut HashSet<(u64, u64)>) -> (u64, u64) {
    if (st.st_nlink as u64) > 1 && !seen_hardlinks.insert((st.st_dev as u64, st.st_ino as u64)) {
        return (0, 0);
    }
    (st.st_size.max(0) as u64, 1)
}

fn walk_size_and_files_fd(
    dir_fd: RawFd,
    depth: usize,
    seen_hardlinks: &mut HashSet<(u64, u64)>,
) -> (u64, u64) {
    if depth > MAX_DIR_WALK_DEPTH {
        return (0, 0);
    }
    let mut bytes = 0u64;
    let mut files = 0u64;
    for (c_name, _name) in list_dir_entries_fd(dir_fd) {
        let mut st: libc::stat = unsafe { std::mem::zeroed() };
        let rc = unsafe {
            libc::fstatat(
                dir_fd,
                c_name.as_ptr(),
                &mut st,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if rc != 0 {
            continue;
        }
        let ftype = st.st_mode & libc::S_IFMT;
        if ftype == libc::S_IFREG {
            let (b, f) = count_regular_stat(&st, seen_hardlinks);
            bytes = bytes.saturating_add(b);
            files = files.saturating_add(f);
        } else if ftype == libc::S_IFDIR
            && let Some(sub) = open_subdir_at_nofollow(dir_fd, &c_name)
        {
            let (b, f) = walk_size_and_files_fd(sub.0, depth + 1, seen_hardlinks);
            bytes = bytes.saturating_add(b);
            files = files.saturating_add(f);
        }
    }
    (bytes, files)
}

fn walk_size_and_files(path: &Path, seen_hardlinks: &mut HashSet<(u64, u64)>) -> (u64, u64) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return (0, 0);
    };
    if meta.file_type().is_symlink() {
        return (0, 0);
    }
    if meta.file_type().is_file() {
        if meta.nlink() > 1 && !seen_hardlinks.insert((meta.dev(), meta.ino())) {
            return (0, 0);
        }
        return (meta.len(), 1);
    }
    let Some(dir_fd) = open_dir_nofollow(path) else {
        return (0, 0);
    };
    walk_size_and_files_fd(dir_fd.0, 0, seen_hardlinks)
}

fn inspect_cache_split(
    paths: &KBPaths,
    seen_hardlinks: &mut HashSet<(u64, u64)>,
) -> ((u64, u64), (u64, u64)) {
    let Some(data_fd) = open_dir_nofollow(&paths.data_dir) else {
        return ((0, 0), (0, 0));
    };
    let Ok(c_cache) = CString::new("cache") else {
        return ((0, 0), (0, 0));
    };
    let Some(cache_fd) = open_subdir_at_nofollow(data_fd.0, &c_cache) else {
        return ((0, 0), (0, 0));
    };

    let mut swipe_bytes = 0u64;
    let mut swipe_files = 0u64;
    let mut dl_bytes = 0u64;
    let mut dl_files = 0u64;

    for (c_name, name) in list_dir_entries_fd(cache_fd.0) {
        let mut st: libc::stat = unsafe { std::mem::zeroed() };
        let rc = unsafe {
            libc::fstatat(
                cache_fd.0,
                c_name.as_ptr(),
                &mut st,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if rc != 0 {
            continue;
        }
        let ftype = st.st_mode & libc::S_IFMT;
        let (b, f) = if ftype == libc::S_IFREG {
            count_regular_stat(&st, seen_hardlinks)
        } else if ftype == libc::S_IFDIR {
            open_subdir_at_nofollow(cache_fd.0, &c_name)
                .map(|sub| walk_size_and_files_fd(sub.0, 1, seen_hardlinks))
                .unwrap_or((0, 0))
        } else {
            (0, 0)
        };
        if is_active_swipe_cache_name(&name) {
            swipe_bytes = swipe_bytes.saturating_add(b);
            swipe_files = swipe_files.saturating_add(f);
        } else {
            dl_bytes = dl_bytes.saturating_add(b);
            dl_files = dl_files.saturating_add(f);
        }
    }
    ((swipe_bytes, swipe_files), (dl_bytes, dl_files))
}

/// Returns `(available_bytes_for_unprivileged_user, total_filesystem_bytes)` via `libc::statvfs`,
/// walking up parent directories if `path` has not been created yet.
pub fn statvfs_space(path: &Path) -> Option<(u64, u64)> {
    let mut cur: Option<&Path> = Some(path);
    while let Some(p) = cur {
        let target = if p.as_os_str().is_empty() {
            Path::new(".")
        } else {
            p
        };
        if target.exists()
            && let Ok(c_path) = CString::new(target.as_os_str().as_bytes())
        {
            let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
            if unsafe { libc::statvfs(c_path.as_ptr(), &mut st) } == 0 {
                let unit = if st.f_frsize > 0 {
                    st.f_frsize as u64
                } else {
                    st.f_bsize as u64
                };
                let avail = (st.f_bavail as u64).saturating_mul(unit);
                let total = (st.f_blocks as u64).saturating_mul(unit);
                return Some((avail, total));
            }
        }
        cur = p.parent();
    }
    None
}

pub fn ensure_sufficient_disk_space_with_avail(
    avail_bytes: u64,
    required_peak_bytes: u64,
    label: &str,
) -> Result<u64, String> {
    if avail_bytes < required_peak_bytes {
        let req_mib = (required_peak_bytes as f64) / (1024.0 * 1024.0);
        let avail_mib = (avail_bytes as f64) / (1024.0 * 1024.0);
        return Err(format!(
            "Insufficient disk space for {label}: requires {req_mib:.1} MiB peak free space, only {avail_mib:.1} MiB available"
        ));
    }
    Ok(avail_bytes)
}

pub fn ensure_disk_space_for_path(
    path: &Path,
    required_peak_bytes: u64,
    label: &str,
) -> Result<u64, String> {
    if let Some((avail, _total)) = statvfs_space(path) {
        ensure_sufficient_disk_space_with_avail(avail, required_peak_bytes, label)
    } else {
        Ok(u64::MAX)
    }
}

pub fn compute_storage_usage(paths: &KBPaths) -> Value {
    let data_is_real_dir = open_dir_nofollow(&paths.data_dir).is_some();
    if !data_is_real_dir && paths.data_dir.exists() {
        return json!({
            "ok": false,
            "error": "Refusing to inspect symlinked data_dir",
            "totalBytes": 0,
            "reclaimableBytes": 0,
            "compiledSwipeCacheBytes": 0,
            "availableBytes": 0,
            "filesystemTotalBytes": 0,
            "categories": [],
        });
    }

    let mut seen_hardlinks: HashSet<(u64, u64)> = HashSet::new();

    // Scan primary large opt-in bundles (`voice-zh-offline` and `rime-wanxiang-gram`) FIRST
    // so cross-directory hardlinks mounted into `rime-user/` are attributed once to their bundle
    // without doubling `totalBytes` or leaking into `rimeData` / `swipeAssets`.
    let bundles_dir = paths.bundles_dir();
    let mut voice_bytes = 0u64;
    let mut voice_files = 0u64;
    let mut gram_bytes = 0u64;
    let mut gram_files = 0u64;
    let mut swipe_bundle_bytes = 0u64;
    let mut swipe_bundle_files = 0u64;

    if let Some(bfd) = open_dir_nofollow(&bundles_dir) {
        let bundle_entries = list_dir_entries_fd(bfd.0);
        for (c_name, name) in &bundle_entries {
            if is_voice_bundle_entry(name) {
                if let Some(sub) = open_subdir_at_nofollow(bfd.0, c_name) {
                    let (b, f) = walk_size_and_files_fd(sub.0, 1, &mut seen_hardlinks);
                    voice_bytes = voice_bytes.saturating_add(b);
                    voice_files = voice_files.saturating_add(f);
                }
            } else if is_rime_gram_bundle_entry(name) {
                if let Some(sub) = open_subdir_at_nofollow(bfd.0, c_name) {
                    let (b, f) = walk_size_and_files_fd(sub.0, 1, &mut seen_hardlinks);
                    gram_bytes = gram_bytes.saturating_add(b);
                    gram_files = gram_files.saturating_add(f);
                }
            }
        }
        for (c_name, name) in &bundle_entries {
            if is_voice_bundle_entry(name) || is_rime_gram_bundle_entry(name) {
                continue;
            }
            if let Some(sub) = open_subdir_at_nofollow(bfd.0, c_name) {
                let (b, f) = walk_size_and_files_fd(sub.0, 1, &mut seen_hardlinks);
                swipe_bundle_bytes = swipe_bundle_bytes.saturating_add(b);
                swipe_bundle_files = swipe_bundle_files.saturating_add(f);
            }
        }
    }

    let (repos_bytes, repos_files) = walk_size_and_files(&paths.repos_dir(), &mut seen_hardlinks);
    let (rime_user_bytes, rime_user_files) =
        walk_size_and_files(&paths.rime_user_dir(), &mut seen_hardlinks);
    let rime_bytes = repos_bytes.saturating_add(rime_user_bytes);
    let rime_files = repos_files.saturating_add(rime_user_files);

    let ((ptrie_bytes, ptrie_files), (dl_bytes, dl_files)) =
        inspect_cache_split(paths, &mut seen_hardlinks);
    let swipe_bytes = swipe_bundle_bytes.saturating_add(ptrie_bytes);
    let swipe_files = swipe_bundle_files.saturating_add(ptrie_files);

    let (rt_bytes, rt_files) = walk_size_and_files(&paths.runtime_dir(), &mut seen_hardlinks);
    let (ibus_bytes, ibus_files) = walk_size_and_files(&paths.ibus_dir(), &mut seen_hardlinks);
    let (wall_bytes, wall_files) =
        walk_size_and_files(&paths.wallpapers_dir(), &mut seen_hardlinks);
    let (trace_bytes, trace_files) = walk_size_and_files(&paths.traces_dir(), &mut seen_hardlinks);

    let total_bytes = voice_bytes
        .saturating_add(gram_bytes)
        .saturating_add(rime_bytes)
        .saturating_add(swipe_bytes)
        .saturating_add(rt_bytes)
        .saturating_add(ibus_bytes)
        .saturating_add(wall_bytes)
        .saturating_add(dl_bytes)
        .saturating_add(trace_bytes);

    let pct = |b: u64| -> f64 {
        if total_bytes == 0 {
            0.0
        } else {
            (((b as f64) * 1000.0) / (total_bytes as f64)).round() / 10.0
        }
    };

    let (avail_bytes, fs_total_bytes) = statvfs_space(&paths.data_dir)
        .or_else(|| statvfs_space(&paths.home))
        .unwrap_or((0, 0));

    let categories = vec![
        json!({
            "id": "offlineVoice",
            "bytes": voice_bytes,
            "files": voice_files,
            "percent": pct(voice_bytes),
            "cleanable": false,
        }),
        json!({
            "id": "rimeGrammar",
            "bytes": gram_bytes,
            "files": gram_files,
            "percent": pct(gram_bytes),
            "cleanable": false,
        }),
        json!({
            "id": "rimeData",
            "bytes": rime_bytes,
            "files": rime_files,
            "percent": pct(rime_bytes),
            "cleanable": false,
        }),
        json!({
            "id": "swipeAssets",
            "bytes": swipe_bytes,
            "files": swipe_files,
            "percent": pct(swipe_bytes),
            "cleanable": ptrie_bytes > 0,
        }),
        json!({
            "id": "runtime",
            "bytes": rt_bytes,
            "files": rt_files,
            "percent": pct(rt_bytes),
            "cleanable": false,
        }),
        json!({
            "id": "ibus",
            "bytes": ibus_bytes,
            "files": ibus_files,
            "percent": pct(ibus_bytes),
            "cleanable": false,
        }),
        json!({
            "id": "wallpapers",
            "bytes": wall_bytes,
            "files": wall_files,
            "percent": pct(wall_bytes),
            "cleanable": false,
        }),
        json!({
            "id": "downloadCache",
            "bytes": dl_bytes,
            "files": dl_files,
            "percent": pct(dl_bytes),
            "cleanable": dl_bytes > 0,
        }),
        json!({
            "id": "devTraces",
            "bytes": trace_bytes,
            "files": trace_files,
            "percent": pct(trace_bytes),
            "cleanable": trace_bytes > 0,
        }),
    ];

    json!({
        "ok": true,
        "totalBytes": total_bytes,
        "reclaimableBytes": dl_bytes.saturating_add(trace_bytes),
        "compiledSwipeCacheBytes": ptrie_bytes,
        "availableBytes": avail_bytes,
        "filesystemTotalBytes": fs_total_bytes,
        "categories": categories,
    })
}

/// FD-anchored recursive directory cleanup (`B-03` & `M07`):
/// - Traverses strictly relative to anchored `O_DIRECTORY | O_NOFOLLOW` file descriptors.
/// - Symlinks (files or directories) are unlinked in place via `unlinkat(..., 0)` without EVER
///   following their target and count `0` toward `freedBytes`.
/// - Subdirectories are opened via `openat(..., O_DIRECTORY | O_NOFOLLOW)`, eliminating any
///   TOCTOU window where a directory is replaced by a symlink mid-cleanup.
/// - Regular files contribute their byte size to `freedBytes` ONLY when `unlinkat` returns `0`.
#[cfg(test)]
type MidCleanupHook = std::sync::Arc<dyn Fn(&str) + Send + Sync>;

#[cfg(test)]
static MID_CLEANUP_HOOK: std::sync::Mutex<Option<MidCleanupHook>> = std::sync::Mutex::new(None);

fn clear_anchored_dir_contents(dir_fd: RawFd, skip_top_entry: fn(&str) -> bool, depth: usize) -> u64
{
    if depth > MAX_DIR_WALK_DEPTH {
        return 0;
    }
    let mut freed = 0u64;
    for (c_name, name) in list_dir_entries_fd(dir_fd) {
        if depth == 0 && skip_top_entry(&name) {
            continue;
        }
        let mut st: libc::stat = unsafe { std::mem::zeroed() };
        let rc = unsafe {
            libc::fstatat(
                dir_fd,
                c_name.as_ptr(),
                &mut st,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if rc != 0 {
            continue;
        }
        #[cfg(test)]
        {
            let hook = MID_CLEANUP_HOOK.lock().ok().and_then(|g| g.clone());
            if let Some(cb) = hook {
                cb(&name);
            }
        }
        let ftype = st.st_mode & libc::S_IFMT;
        if ftype == libc::S_IFLNK {
            unsafe {
                let _ = libc::unlinkat(dir_fd, c_name.as_ptr(), 0);
            }
        } else if ftype == libc::S_IFREG {
            // Re-stat immediately before unlinkat so mid-cleanup replacement by a symlink or
            // differently-sized file NEVER attributes stale pre-swap bytes to `freedBytes`!
            let mut pre_unlink: libc::stat = unsafe { std::mem::zeroed() };
            if unsafe {
                libc::fstatat(
                    dir_fd,
                    c_name.as_ptr(),
                    &mut pre_unlink,
                    libc::AT_SYMLINK_NOFOLLOW,
                )
            } != 0
            {
                continue;
            }
            let cur_type = pre_unlink.st_mode & libc::S_IFMT;
            if cur_type == libc::S_IFLNK {
                unsafe {
                    let _ = libc::unlinkat(dir_fd, c_name.as_ptr(), 0);
                }
            } else if cur_type == libc::S_IFREG {
                let actual_sz = pre_unlink.st_size.max(0) as u64;
                let unlinked = unsafe { libc::unlinkat(dir_fd, c_name.as_ptr(), 0) == 0 };
                if unlinked {
                    freed = freed.saturating_add(actual_sz);
                }
            }
        } else if ftype == libc::S_IFDIR {
            if let Some(sub_fd) = open_subdir_at_nofollow(dir_fd, &c_name) {
                freed = freed.saturating_add(clear_anchored_dir_contents(
                    sub_fd.0,
                    |_| false,
                    depth + 1,
                ));
                drop(sub_fd);
                unsafe {
                    let _ = libc::unlinkat(dir_fd, c_name.as_ptr(), libc::AT_REMOVEDIR);
                }
            } else {
                // If replaced by a symlink between fstatat and openat(O_NOFOLLOW), unlink the symlink only!
                let mut recheck: libc::stat = unsafe { std::mem::zeroed() };
                if unsafe {
                    libc::fstatat(
                        dir_fd,
                        c_name.as_ptr(),
                        &mut recheck,
                        libc::AT_SYMLINK_NOFOLLOW,
                    )
                } == 0
                    && (recheck.st_mode & libc::S_IFMT) == libc::S_IFLNK
                {
                    unsafe {
                        let _ = libc::unlinkat(dir_fd, c_name.as_ptr(), 0);
                    }
                }
            }
        }
    }
    freed
}

fn clear_named_subdir_anchored(
    paths: &KBPaths,
    subdir_name: &str,
    skip_top_entry: fn(&str) -> bool,
) -> Result<u64, String>
{
    if !paths.data_dir.exists() {
        return Ok(0);
    }
    let data_fd = open_dir_nofollow(&paths.data_dir)
        .ok_or_else(|| "Refusing storage cleanup: data_dir is a symlink or not a directory".to_string())?;
    let c_sub = CString::new(subdir_name).map_err(|_| "Invalid subdir name".to_string())?;
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    let rc = unsafe {
        libc::fstatat(
            data_fd.0,
            c_sub.as_ptr(),
            &mut st,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    if rc != 0 {
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() == Some(libc::ENOENT) {
            return Ok(0);
        }
        return Err(format!("Failed to inspect {subdir_name}: {err}"));
    }
    if (st.st_mode & libc::S_IFMT) == libc::S_IFLNK {
        return Err(format!(
            "Refusing storage cleanup: {subdir_name} directory is a symbolic link"
        ));
    }
    if (st.st_mode & libc::S_IFMT) != libc::S_IFDIR {
        return Err(format!(
            "Refusing storage cleanup: {subdir_name} is not a real directory"
        ));
    }
    let sub_fd = open_subdir_at_nofollow(data_fd.0, &c_sub)
        .ok_or_else(|| format!("Refusing storage cleanup: failed anchored open on {subdir_name}"))?;
    Ok(clear_anchored_dir_contents(sub_fd.0, skip_top_entry, 0))
}

pub fn clear_storage_category(paths: &KBPaths, category: &str) -> Result<Value, String> {
    let freed = match category {
        "downloadCache" => clear_named_subdir_anchored(paths, "cache", is_active_swipe_cache_name)?,
        "devTraces" => clear_named_subdir_anchored(paths, "traces", |_| false)?,
        "swipeCache" | "swipeAssets" | "compiledCaches" => clear_named_subdir_anchored(paths, "cache", |n| !is_active_swipe_cache_name(n))?,
        "allSafe" => {
            let a = clear_named_subdir_anchored(paths, "cache", is_active_swipe_cache_name)?;
            let b = clear_named_subdir_anchored(paths, "traces", |_| false)?;
            a.saturating_add(b)
        }
        other => {
            return Err(format!("Unsupported storage cleanup category: {other}"));
        }
    };
    let mut snap = compute_storage_usage(paths);
    if let Some(obj) = snap.as_object_mut() {
        obj.insert("freedBytes".into(), json!(freed));
        obj.insert("clearedCategory".into(), json!(category));
    }
    Ok(snap)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};

    #[test]
    fn storage_usage_counts_wallpapers_ibus_statvfs_blocks_root_and_nested_symlinks_and_counts_actual_bytes() {
        let tmp = std::env::temp_dir().join(format!("kb-storage-test-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        let paths = KBPaths::isolated_for_test(
            unsafe { libc::getuid() },
            tmp.join("home"),
            tmp.join("data"),
        );
        let outside_dir = tmp.join("outside-sentinel");
        fs::create_dir_all(&outside_dir).unwrap();
        let sentinel_a = outside_dir.join("precious-a.txt");
        let sentinel_b = outside_dir.join("precious-b.txt");
        fs::write(&sentinel_a, b"NEVER-DELETE-ME-A").unwrap();
        fs::write(&sentinel_b, b"NEVER-DELETE-ME-B").unwrap();

        fs::create_dir_all(&paths.data_dir).unwrap();
        // B-03 Test 1: Root `cache/` is a symlink pointing to `outside_dir`!
        symlink(&outside_dir, paths.cache_dir()).unwrap();
        let root_sym_err = clear_storage_category(&paths, "downloadCache");
        assert!(
            root_sym_err.is_err(),
            "Root symlinked cache/ MUST be rejected: {root_sym_err:?}"
        );
        assert_eq!(fs::read(&sentinel_a).unwrap(), b"NEVER-DELETE-ME-A");
        assert_eq!(fs::read(&sentinel_b).unwrap(), b"NEVER-DELETE-ME-B");
        fs::remove_file(paths.cache_dir()).unwrap();

        // Real directories with nested symlinks pointing outside
        fs::create_dir_all(paths.cache_dir()).unwrap();
        fs::create_dir_all(paths.voice_dev_traces_dir()).unwrap();
        fs::create_dir_all(paths.rime_user_dir()).unwrap();
        fs::create_dir_all(paths.wallpapers_dir()).unwrap();
        fs::create_dir_all(paths.ibus_dir()).unwrap();

        fs::write(paths.ptrie_cache_file(), vec![1u8; 4096]).unwrap();
        fs::write(paths.cache_dir().join("old-archive.tar.zst"), vec![2u8; 8192]).unwrap();
        symlink(&outside_dir, paths.cache_dir().join("escape-dir-link")).unwrap();
        symlink(&sentinel_b, paths.traces_dir().join("escape-file-link")).unwrap();
        fs::write(paths.voice_dev_traces_dir().join("voice-1.wav"), vec![3u8; 2048]).unwrap();
        fs::write(paths.wallpapers_dir().join("wp-112233445566.png"), vec![4u8; 3000]).unwrap();
        fs::write(paths.ibus_dir().join("keyboard-buddy-core"), vec![5u8; 5000]).unwrap();
        fs::write(paths.custom_phrase_file(), "Steam Deck\tsteam\t100000\n").unwrap();

        let snap = compute_storage_usage(&paths);
        // Symlinks MUST NOT inflate reclaimableBytes with outside sentinel file sizes!
        assert_eq!(snap["reclaimableBytes"].as_u64(), Some(8192 + 2048));
        assert_eq!(snap["compiledSwipeCacheBytes"].as_u64(), Some(4096));
        assert!(snap["availableBytes"].as_u64().unwrap_or(0) > 0);

        let cats = snap["categories"].as_array().unwrap();
        let wp_cat = cats.iter().find(|c| c["id"] == "wallpapers").unwrap();
        let ibus_cat = cats.iter().find(|c| c["id"] == "ibus").unwrap();
        assert_eq!(wp_cat["bytes"].as_u64(), Some(3000));
        assert_eq!(ibus_cat["bytes"].as_u64(), Some(5000));

        assert!(
            ensure_sufficient_disk_space_with_avail(10 * 1024 * 1024, 50 * 1024 * 1024, "voice bundle")
                .is_err()
        );
        assert!(
            ensure_sufficient_disk_space_with_avail(100 * 1024 * 1024, 50 * 1024 * 1024, "voice bundle")
                .is_ok()
        );

        // Verify M07: undeletable files in read-only directory are NOT falsely counted in freedBytes
        if unsafe { libc::geteuid() } != 0 {
            println!("[NON_ROOT_PERM_VERIFIED] storage.rs locked_dir skippedEntries euid={}", unsafe { libc::geteuid() });
            let locked_dir = paths.cache_dir().join("locked-sub");
            fs::create_dir_all(&locked_dir).unwrap();
            fs::write(locked_dir.join("stuck.bin"), vec![9u8; 1024]).unwrap();
            fs::set_permissions(&locked_dir, fs::Permissions::from_mode(0o500)).unwrap();

            let partial = clear_storage_category(&paths, "downloadCache").unwrap();
            assert_eq!(partial["freedBytes"].as_u64(), Some(8192));
            assert_eq!(partial["reclaimableBytes"].as_u64(), Some(1024 + 2048));

            fs::set_permissions(&locked_dir, fs::Permissions::from_mode(0o700)).unwrap();
        }

        let after = clear_storage_category(&paths, "allSafe").unwrap();
        assert_eq!(after["reclaimableBytes"].as_u64(), Some(0));
        // Nested symlinks inside cache/ and traces/ were unlinked, while outside sentinels are 100% untouched!
        assert!(fs::symlink_metadata(paths.cache_dir().join("escape-dir-link")).is_err());
        assert!(fs::symlink_metadata(paths.traces_dir().join("escape-file-link")).is_err());
        assert_eq!(fs::read(&sentinel_a).unwrap(), b"NEVER-DELETE-ME-A");
        assert_eq!(fs::read(&sentinel_b).unwrap(), b"NEVER-DELETE-ME-B");

        // Active swipe P-Trie, wallpapers, ibus binary, and custom_phrase.txt MUST remain intact!
        assert!(paths.ptrie_cache_file().is_file());
        assert!(paths.custom_phrase_file().is_file());
        assert!(paths.wallpapers_dir().join("wp-112233445566.png").is_file());
        assert!(paths.ibus_dir().join("keyboard-buddy-core").is_file());

        // B-03 Concurrent Replacement Tests (deterministic mid-cleanup hook between initial fstatat and openat/unlinkat):
        // Case A: Subdirectory `swap-dir` is atomically replaced by a symlink to `outside_dir`,
        //         AND regular 8192-byte `swap-to-link.bin` is replaced by a symlink to `sentinel_a`,
        //         AND regular 8192-byte `swap-to-small.bin` is replaced by a 512-byte regular file!
        let swap_dir = paths.cache_dir().join("swap-dir");
        fs::create_dir_all(&swap_dir).unwrap();
        fs::write(swap_dir.join("inner.bin"), vec![7u8; 4096]).unwrap();
        fs::write(paths.cache_dir().join("swap-to-link.bin"), vec![8u8; 8192]).unwrap();
        fs::write(paths.cache_dir().join("swap-to-small.bin"), vec![6u8; 8192]).unwrap();

        let cache_for_hook = paths.cache_dir();
        let out_for_hook = outside_dir.clone();
        let sent_a_for_hook = sentinel_a.clone();
        *MID_CLEANUP_HOOK.lock().unwrap() = Some(std::sync::Arc::new(move |entry_name: &str| {
            if entry_name == "swap-dir" {
                let target = cache_for_hook.join("swap-dir");
                let _ = fs::remove_dir_all(&target);
                let _ = symlink(&out_for_hook, &target);
            } else if entry_name == "swap-to-link.bin" {
                let target = cache_for_hook.join("swap-to-link.bin");
                let _ = fs::remove_file(&target);
                let _ = symlink(&sent_a_for_hook, &target);
            } else if entry_name == "swap-to-small.bin" {
                let target = cache_for_hook.join("swap-to-small.bin");
                let _ = fs::write(&target, vec![1u8; 512]);
            }
        }));

        let race_res = clear_storage_category(&paths, "downloadCache").unwrap();
        *MID_CLEANUP_HOOK.lock().unwrap() = None;

        // Only the actual 512-byte unlinked regular file may be counted (NEVER 8192+8192+4096!),
        // both swapped symlinks are unlinked in place, and outside sentinels remain 100% untouched!
        assert_eq!(race_res["freedBytes"].as_u64(), Some(512));
        assert!(fs::symlink_metadata(paths.cache_dir().join("swap-dir")).is_err());
        assert!(fs::symlink_metadata(paths.cache_dir().join("swap-to-link.bin")).is_err());
        assert!(fs::symlink_metadata(paths.cache_dir().join("swap-to-small.bin")).is_err());
        assert_eq!(fs::read(&sentinel_a).unwrap(), b"NEVER-DELETE-ME-A");
        assert_eq!(fs::read(&sentinel_b).unwrap(), b"NEVER-DELETE-ME-B");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn clear_storage_category_rejects_symlinked_cache_and_traces_roots_without_touching_external_victim() {
        use std::os::unix::fs::symlink;
        let tmp = std::env::temp_dir().join(format!("kb-storage-symlink-test-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        let data_dir = tmp.join("data");
        let outside_cache = tmp.join("outside-cache");
        let outside_traces = tmp.join("outside-traces");
        fs::create_dir_all(&data_dir).unwrap();
        fs::create_dir_all(&outside_cache).unwrap();
        fs::create_dir_all(&outside_traces).unwrap();
        fs::write(outside_cache.join("precious-archive.tar.gz"), b"keep-cache").unwrap();
        fs::write(outside_traces.join("precious-trace.jsonl"), b"keep-trace").unwrap();

        symlink(&outside_cache, data_dir.join("cache")).unwrap();
        symlink(&outside_traces, data_dir.join("traces")).unwrap();

        let paths = KBPaths::resolve(Some(&data_dir));
        let usage = compute_storage_usage(&paths);
        assert_eq!(usage["reclaimableBytes"].as_u64().unwrap(), 0);

        assert!(clear_storage_category(&paths, "downloadCache").is_err());
        assert!(clear_storage_category(&paths, "devTraces").is_err());
        assert!(clear_storage_category(&paths, "allSafe").is_err());
        assert!(outside_cache.join("precious-archive.tar.gz").is_file());
        assert!(outside_traces.join("precious-trace.jsonl").is_file());

        // Dangling symlink inside real traces/ dir is unlinked cleanly without error
        fs::remove_file(data_dir.join("traces")).unwrap();
        fs::create_dir_all(data_dir.join("traces")).unwrap();
        symlink(tmp.join("non-existent-target"), data_dir.join("traces/dangling.wav")).unwrap();
        let res = clear_storage_category(&paths, "devTraces").unwrap();
        assert_eq!(res["ok"].as_bool(), Some(true));
        assert!(fs::symlink_metadata(data_dir.join("traces/dangling.wav")).is_err());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn storage_usage_deduplicates_rime_grammar_hardlink_and_attributes_unmanaged_single_gram_to_rime_data() {
        let tmp = std::env::temp_dir().join(format!("kb-storage-gram-test-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        let paths = KBPaths::isolated_for_test(
            unsafe { libc::getuid() },
            tmp.join("home"),
            tmp.join("data"),
        );

        let gram_bundle_dir = paths.bundles_dir().join("rime-wanxiang-gram");
        let gram_stage_dir = paths.bundles_dir().join(".rime-wanxiang-gram.stage-123");
        let voice_stage_dir = paths.bundles_dir().join(".voice-zh-offline.stage-123");
        let swipe_en_dir = paths.bundles_dir().join("swipe-en-lexicon");
        fs::create_dir_all(gram_bundle_dir.join("licenses")).unwrap();
        fs::create_dir_all(&gram_stage_dir).unwrap();
        fs::create_dir_all(&voice_stage_dir).unwrap();
        fs::create_dir_all(&swipe_en_dir).unwrap();
        fs::create_dir_all(paths.rime_user_dir()).unwrap();

        let bundle_gram_fp = gram_bundle_dir.join("wanxiang-lts-zh-hans.gram");
        fs::write(&bundle_gram_fp, vec![0x42u8; 65_536]).unwrap();
        fs::write(gram_bundle_dir.join("licenses/CC-BY-4.0.txt"), vec![0x41u8; 1024]).unwrap();
        fs::write(gram_stage_dir.join("partial.bin"), vec![0x11u8; 512]).unwrap();
        fs::write(voice_stage_dir.join("vstage.bin"), vec![0x22u8; 256]).unwrap();
        fs::write(swipe_en_dir.join("en.json"), vec![0x33u8; 2048]).unwrap();
        fs::write(paths.rime_user_dir().join("rime_ice.schema.yaml"), vec![0x55u8; 1000]).unwrap();

        // Mount zero-copy hardlink into rime-user/wanxiang-lts-zh-hans.gram (st_nlink == 2)
        let mounted_gram_fp = paths.rime_user_dir().join("wanxiang-lts-zh-hans.gram");
        fs::hard_link(&bundle_gram_fp, &mounted_gram_fp).unwrap();
        assert_eq!(fs::symlink_metadata(&mounted_gram_fp).unwrap().nlink(), 2);

        let snap = compute_storage_usage(&paths);
        assert_eq!(snap["ok"].as_bool(), Some(true));
        let cats = snap["categories"].as_array().unwrap();

        // Verify category ordering: offlineVoice -> rimeGrammar -> rimeData -> swipeAssets
        assert_eq!(cats[0]["id"].as_str(), Some("offlineVoice"));
        assert_eq!(cats[1]["id"].as_str(), Some("rimeGrammar"));
        assert_eq!(cats[2]["id"].as_str(), Some("rimeData"));
        assert_eq!(cats[3]["id"].as_str(), Some("swipeAssets"));

        // rimeGrammar includes bundle + .rime-wanxiang-gram.* stage, swipeAssets NEVER includes grammar/voice stages,
        // and rimeData has ZERO duplicate bytes for the hardlinked .gram!
        assert_eq!(cats[0]["bytes"].as_u64(), Some(256));
        assert_eq!(cats[1]["bytes"].as_u64(), Some(65_536 + 1024 + 512));
        assert_eq!(cats[1]["files"].as_u64(), Some(3));
        assert_eq!(cats[1]["cleanable"].as_bool(), Some(false));
        assert_eq!(cats[2]["bytes"].as_u64(), Some(1000));
        assert_eq!(cats[2]["files"].as_u64(), Some(1));
        assert_eq!(cats[3]["bytes"].as_u64(), Some(2048));
        assert_eq!(
            snap["totalBytes"].as_u64(),
            Some(256 + (65_536 + 1024 + 512) + 1000 + 2048),
            "Hardlinked .gram MUST NOT double totalBytes!"
        );

        // Remove bundle & managed hardlink -> rimeGrammar drops to 0
        fs::remove_file(&mounted_gram_fp).unwrap();
        fs::remove_dir_all(&gram_bundle_dir).unwrap();
        fs::remove_dir_all(&gram_stage_dir).unwrap();
        let snap_removed = compute_storage_usage(&paths);
        let cats_removed = snap_removed["categories"].as_array().unwrap();
        assert_eq!(cats_removed[1]["id"].as_str(), Some("rimeGrammar"));
        assert_eq!(cats_removed[1]["bytes"].as_u64(), Some(0));
        assert_eq!(cats_removed[1]["files"].as_u64(), Some(0));

        // Standalone unmanaged rime-user/wanxiang-lts-zh-hans.gram (st_nlink == 1, no bundle) -> counted in rimeData, rimeGrammar == 0
        fs::write(&mounted_gram_fp, vec![0x77u8; 32_768]).unwrap();
        assert_eq!(fs::symlink_metadata(&mounted_gram_fp).unwrap().nlink(), 1);
        let snap_unmanaged = compute_storage_usage(&paths);
        let cats_unmanaged = snap_unmanaged["categories"].as_array().unwrap();
        assert_eq!(cats_unmanaged[1]["bytes"].as_u64(), Some(0));
        assert_eq!(cats_unmanaged[2]["bytes"].as_u64(), Some(1000 + 32_768));
        assert_eq!(cats_unmanaged[2]["files"].as_u64(), Some(2));

        let _ = fs::remove_dir_all(&tmp);
    }
}
