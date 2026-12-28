//! Categorized disk usage inspection and safe non-destructive cache/trace cleanup.
use crate::paths::KBPaths;
use serde_json::{Value, json};
use std::fs;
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

fn is_real_non_symlink_dir(dir: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                Err(format!("Refusing to traverse symlinked storage directory: {}", dir.display()))
            } else if meta.file_type().is_dir() {
                Ok(true)
            } else {
                Err(format!("Expected directory but found non-directory entry: {}", dir.display()))
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("Failed to inspect {}: {e}", dir.display())),
    }
}

fn inspect_cache_split(cache_dir: &Path) -> ((u64, u64), (u64, u64)) {
    if !matches!(is_real_non_symlink_dir(cache_dir), Ok(true)) {
        return ((0, 0), (0, 0));
    }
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

pub fn compute_storage_usage(paths: &KBPaths) -> Value {
    let voice_dir = paths.bundles_dir().join("voice-zh-offline");
    let (voice_bytes, voice_files) = walk_size_and_files(&voice_dir);

    let (repos_bytes, repos_files) = walk_size_and_files(&paths.repos_dir());
    let (rime_user_bytes, rime_user_files) = walk_size_and_files(&paths.rime_user_dir());
    let rime_bytes = repos_bytes.saturating_add(rime_user_bytes);
    let rime_files = repos_files.saturating_add(rime_user_files);

    let mut swipe_bundle_bytes = 0u64;
    let mut swipe_bundle_files = 0u64;
    if matches!(is_real_non_symlink_dir(&paths.bundles_dir()), Ok(true))
        && let Ok(entries) = fs::read_dir(paths.bundles_dir())
    {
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
    let (trace_bytes, trace_files) = walk_size_and_files(&paths.traces_dir());

    let total_bytes = voice_bytes
        .saturating_add(rime_bytes)
        .saturating_add(swipe_bytes)
        .saturating_add(rt_bytes)
        .saturating_add(dl_bytes)
        .saturating_add(trace_bytes);

    let pct = |b: u64| -> f64 {
        if total_bytes == 0 {
            0.0
        } else {
            (((b as f64) * 1000.0) / (total_bytes as f64)).round() / 10.0
        }
    };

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
        "categories": categories,
    })
}

fn remove_entry_safely(path: &Path) -> Result<u64, String> {
    let (bytes, _) = walk_size_and_files(path);
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_dir() && !meta.file_type().is_symlink() {
                fs::remove_dir_all(path)
                    .map_err(|e| format!("Failed to remove directory {}: {e}", path.display()))?;
            } else {
                fs::remove_file(path)
                    .map_err(|e| format!("Failed to remove file {}: {e}", path.display()))?;
            }
            Ok(bytes)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(format!("Failed to inspect {}: {e}", path.display())),
    }
}

pub fn clear_storage_category(paths: &KBPaths, category: &str) -> Result<Value, String> {
    if let Ok(dm) = fs::symlink_metadata(&paths.data_dir)
        && dm.file_type().is_symlink()
    {
        return Err(format!(
            "Refusing to clean inside symlinked data root: {}",
            paths.data_dir.display()
        ));
    }
    let mut freed = 0u64;
    match category {
        "downloadCache" => {
            let cdir = paths.cache_dir();
            if is_real_non_symlink_dir(&cdir)? {
                let entries = fs::read_dir(&cdir)
                    .map_err(|e| format!("Failed to read cache directory {}: {e}", cdir.display()))?;
                for entry in entries {
                    let entry = entry.map_err(|e| format!("Failed reading cache entry: {e}"))?;
                    let name = entry.file_name().to_string_lossy().to_string();
                    if is_active_swipe_cache_name(&name) {
                        continue;
                    }
                    freed = freed.saturating_add(remove_entry_safely(&entry.path())?);
                }
            }
        }
        "devTraces" => {
            let tdir = paths.traces_dir();
            if is_real_non_symlink_dir(&tdir)? {
                let entries = fs::read_dir(&tdir)
                    .map_err(|e| format!("Failed to read traces directory {}: {e}", tdir.display()))?;
                for entry in entries {
                    let entry = entry.map_err(|e| format!("Failed reading traces entry: {e}"))?;
                    freed = freed.saturating_add(remove_entry_safely(&entry.path())?);
                }
            }
        }
        "swipeAssets" | "compiledCaches" => {
            let cdir = paths.cache_dir();
            if is_real_non_symlink_dir(&cdir)? {
                let entries = fs::read_dir(&cdir)
                    .map_err(|e| format!("Failed to read cache directory {}: {e}", cdir.display()))?;
                for entry in entries {
                    let entry = entry.map_err(|e| format!("Failed reading cache entry: {e}"))?;
                    let name = entry.file_name().to_string_lossy().to_string();
                    if is_active_swipe_cache_name(&name) {
                        freed = freed.saturating_add(remove_entry_safely(&entry.path())?);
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

    #[test]
    fn storage_usage_separates_swipe_ptrie_from_download_cache_and_protects_phrases() {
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

        fs::write(paths.ptrie_cache_file(), vec![1u8; 4096]).unwrap();
        fs::write(paths.cache_dir().join("old-archive.tar.zst"), vec![2u8; 8192]).unwrap();
        fs::write(paths.voice_dev_traces_dir().join("voice-1.wav"), vec![3u8; 2048]).unwrap();
        fs::write(paths.custom_phrase_file(), "Steam Deck	steam	100000
").unwrap();

        let snap = compute_storage_usage(&paths);
        assert_eq!(snap["reclaimableBytes"].as_u64(), Some(8192 + 2048));
        assert_eq!(snap["compiledSwipeCacheBytes"].as_u64(), Some(4096));

        let after = clear_storage_category(&paths, "allSafe").unwrap();
        assert_eq!(after["freedBytes"].as_u64(), Some(8192 + 2048));
        assert_eq!(after["reclaimableBytes"].as_u64(), Some(0));
        // Active swipe P-Trie and custom_phrase.txt MUST remain intact!
        assert!(paths.ptrie_cache_file().is_file());
        assert!(paths.custom_phrase_file().is_file());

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
}
