//! Categorized disk usage inspection, `statvfs` free-space gating, and truthful cache/trace cleanup.
use crate::paths::KBPaths;
use serde_json::{Value, json};
use std::ffi::CString;
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

fn is_active_swipe_cache_name(name: &str) -> bool {
    (name.starts_with("pinyin-ptrie-") && name.ends_with(".bin"))
        || (name.starts_with("rime-embedded-en-") && name.ends_with(".json"))
        || (name.starts_with("pinyin-swipe-skeletons-") && name.ends_with(".json"))
}

fn walk_size_and_files(path: &Path) -> (u64, u64) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return (0, 0);
    };
    if meta.file_type().is_symlink() {
        return (0, 0);
    }
    if meta.file_type().is_file() {
        return (meta.len(), 1);
    }
    if !meta.file_type().is_dir() {
        return (0, 0);
    }
    let mut bytes = 0u64;
    let mut files = 0u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let (b, f) = walk_size_and_files(&entry.path());
            bytes = bytes.saturating_add(b);
            files = files.saturating_add(f);
        }
    }
    (bytes, files)
}

fn inspect_cache_split(cache_dir: &Path) -> ((u64, u64), (u64, u64)) {
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return ((0, 0), (0, 0));
    };
    let mut swipe_bytes = 0u64;
    let mut swipe_files = 0u64;
    let mut dl_bytes = 0u64;
    let mut dl_files = 0u64;
    for entry in entries.flatten() {
        let fname = entry.file_name();
        let name = fname.to_string_lossy();
        let (b, f) = walk_size_and_files(&entry.path());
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
    let voice_dir = paths.bundles_dir().join("voice-zh-offline");
    let (voice_bytes, voice_files) = walk_size_and_files(&voice_dir);

    let (repos_bytes, repos_files) = walk_size_and_files(&paths.repos_dir());
    let (rime_user_bytes, rime_user_files) = walk_size_and_files(&paths.rime_user_dir());
    let rime_bytes = repos_bytes.saturating_add(rime_user_bytes);
    let rime_files = repos_files.saturating_add(rime_user_files);

    let mut swipe_bundle_bytes = 0u64;
    let mut swipe_bundle_files = 0u64;
    if let Ok(entries) = fs::read_dir(paths.bundles_dir()) {
        for entry in entries.flatten() {
            let fname = entry.file_name();
            if fname.to_string_lossy() == "voice-zh-offline" {
                continue;
            }
            let (b, f) = walk_size_and_files(&entry.path());
            swipe_bundle_bytes = swipe_bundle_bytes.saturating_add(b);
            swipe_bundle_files = swipe_bundle_files.saturating_add(f);
        }
    }
    let ((ptrie_bytes, ptrie_files), (dl_bytes, dl_files)) = inspect_cache_split(&paths.cache_dir());
    let swipe_bytes = swipe_bundle_bytes.saturating_add(ptrie_bytes);
    let swipe_files = swipe_bundle_files.saturating_add(ptrie_files);

    let (rt_bytes, rt_files) = walk_size_and_files(&paths.runtime_dir());
    let (ibus_bytes, ibus_files) = walk_size_and_files(&paths.ibus_dir());
    let (wall_bytes, wall_files) = walk_size_and_files(&paths.wallpapers_dir());
    let (trace_bytes, trace_files) = walk_size_and_files(&paths.traces_dir());

    let total_bytes = voice_bytes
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

/// Truthfully removes files/directories without following symlinks and accumulates ONLY bytes
/// of regular files whose `fs::remove_file` actually succeeded (`Ok(())`).
fn remove_entry_counting_actual_bytes(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    let ft = meta.file_type();
    if ft.is_symlink() {
        let _ = fs::remove_file(path);
        return 0;
    }
    if ft.is_file() {
        let sz = meta.len();
        return if fs::remove_file(path).is_ok() { sz } else { 0 };
    }
    if ft.is_dir() {
        let mut freed = 0u64;
        if let Ok(entries) = fs::read_dir(path) {
            for entry in entries.flatten() {
                freed = freed.saturating_add(remove_entry_counting_actual_bytes(&entry.path()));
            }
        }
        let _ = fs::remove_dir(path);
        return freed;
    }
    0
}

pub fn clear_storage_category(paths: &KBPaths, category: &str) -> Result<Value, String> {
    let mut freed = 0u64;
    match category {
        "downloadCache" => {
            if let Ok(entries) = fs::read_dir(paths.cache_dir()) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if is_active_swipe_cache_name(&name) {
                        continue;
                    }
                    freed = freed.saturating_add(remove_entry_counting_actual_bytes(&entry.path()));
                }
            }
        }
        "devTraces" => {
            if let Ok(entries) = fs::read_dir(paths.traces_dir()) {
                for entry in entries.flatten() {
                    freed = freed.saturating_add(remove_entry_counting_actual_bytes(&entry.path()));
                }
            }
        }
        "swipeAssets" | "compiledCaches" => {
            if let Ok(entries) = fs::read_dir(paths.cache_dir()) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if is_active_swipe_cache_name(&name) {
                        freed = freed.saturating_add(remove_entry_counting_actual_bytes(&entry.path()));
                    }
                }
            }
        }
        "allSafe" => {
            let a = clear_storage_category(paths, "downloadCache")?;
            let b = clear_storage_category(paths, "devTraces")?;
            freed = a
                .get("freedBytes")
                .and_then(Value::as_u64)
                .unwrap_or(0)
                .saturating_add(b.get("freedBytes").and_then(Value::as_u64).unwrap_or(0));
        }
        other => {
            return Err(format!("Unsupported storage cleanup category: {other}"));
        }
    }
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
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn storage_usage_counts_wallpapers_ibus_statvfs_and_only_reports_actually_deleted_bytes() {
        let tmp = std::env::temp_dir().join(format!("kb-storage-test-{}", unsafe { libc::getpid() }));
        let _ = fs::remove_dir_all(&tmp);
        let paths = KBPaths {
            uid: unsafe { libc::getuid() },
            home: tmp.clone(),
            data_dir: tmp.join("data"),
        };
        fs::create_dir_all(paths.cache_dir()).unwrap();
        fs::create_dir_all(paths.voice_dev_traces_dir()).unwrap();
        fs::create_dir_all(paths.rime_user_dir()).unwrap();
        fs::create_dir_all(paths.wallpapers_dir()).unwrap();
        fs::create_dir_all(paths.ibus_dir()).unwrap();

        fs::write(paths.ptrie_cache_file(), vec![1u8; 4096]).unwrap();
        fs::write(paths.cache_dir().join("old-archive.tar.zst"), vec![2u8; 8192]).unwrap();
        fs::write(paths.voice_dev_traces_dir().join("voice-1.wav"), vec![3u8; 2048]).unwrap();
        fs::write(paths.wallpapers_dir().join("wp-112233445566.png"), vec![4u8; 3000]).unwrap();
        fs::write(paths.ibus_dir().join("keyboard-buddy-core"), vec![5u8; 5000]).unwrap();
        fs::write(paths.custom_phrase_file(), "Steam Deck\tsteam\t100000\n").unwrap();

        let snap = compute_storage_usage(&paths);
        assert_eq!(snap["reclaimableBytes"].as_u64(), Some(8192 + 2048));
        assert_eq!(snap["compiledSwipeCacheBytes"].as_u64(), Some(4096));
        assert!(snap["availableBytes"].as_u64().unwrap_or(0) > 0);

        let cats = snap["categories"].as_array().unwrap();
        let wp_cat = cats.iter().find(|c| c["id"] == "wallpapers").unwrap();
        let ibus_cat = cats.iter().find(|c| c["id"] == "ibus").unwrap();
        assert_eq!(wp_cat["bytes"].as_u64(), Some(3000));
        assert_eq!(ibus_cat["bytes"].as_u64(), Some(5000));

        // Verify statvfs space gate rejects insufficient free space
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
            let locked_dir = paths.cache_dir().join("locked-sub");
            fs::create_dir_all(&locked_dir).unwrap();
            fs::write(locked_dir.join("stuck.bin"), vec![9u8; 1024]).unwrap();
            fs::set_permissions(&locked_dir, fs::Permissions::from_mode(0o500)).unwrap();

            let partial = clear_storage_category(&paths, "downloadCache").unwrap();
            // Only old-archive.tar.zst (8192) was actually deleted; stuck.bin (1024) failed with EACCES
            assert_eq!(partial["freedBytes"].as_u64(), Some(8192));
            assert_eq!(partial["reclaimableBytes"].as_u64(), Some(1024 + 2048));

            fs::set_permissions(&locked_dir, fs::Permissions::from_mode(0o700)).unwrap();
        }

        let after = clear_storage_category(&paths, "allSafe").unwrap();
        assert_eq!(after["reclaimableBytes"].as_u64(), Some(0));
        // Active swipe P-Trie, wallpapers, ibus binary, and custom_phrase.txt MUST remain intact!
        assert!(paths.ptrie_cache_file().is_file());
        assert!(paths.custom_phrase_file().is_file());
        assert!(paths.wallpapers_dir().join("wp-112233445566.png").is_file());
        assert!(paths.ibus_dir().join("keyboard-buddy-core").is_file());

        let _ = fs::remove_dir_all(&tmp);
    }
}
