use crate::paths::{KBPaths, atomic_write_bytes, load_state};
use crate::swipe::canonicalize_trace_and_keys;
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

pub const TRACE_SCHEMA_VERSION: i32 = 1;
pub const MAX_TRACE_RECORDS: usize = 2500;
pub const MAX_TRACE_BYTES: usize = 24 * 1024 * 1024;

static TRACE_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug)]
pub struct TraceStats {
    pub record_count: usize,
    pub accepted_count: usize,
    pub bytes: u64,
    pub file_path: String,
    pub max_records: usize,
    pub max_bytes: usize,
}

pub fn get_trace_recording_stats(paths: &KBPaths) -> TraceStats {
    let tf = paths.swipe_traces_file();
    let mut total = 0usize;
    let mut accepted = 0usize;
    let mut bytes = 0u64;
    if let Ok(meta) = fs::metadata(&tf)
        && meta.is_file()
    {
        bytes = meta.len();
        if let Ok(f) = fs::File::open(&tf) {
            for line in BufReader::new(f).lines().map_while(Result::ok) {
                let s = line.trim();
                if s.is_empty() {
                    continue;
                }
                total += 1;
                if let Ok(rec) = serde_json::from_str::<Value>(s)
                    && rec.get("accepted_word").and_then(Value::as_str).map(|w| !w.is_empty()).unwrap_or(false)
                    && !rec.get("rejected").and_then(Value::as_bool).unwrap_or(false)
                {
                    accepted += 1;
                }
            }
        }
    }
    TraceStats {
        record_count: total,
        accepted_count: accepted,
        bytes,
        file_path: tf.to_string_lossy().into_owned(),
        max_records: MAX_TRACE_RECORDS,
        max_bytes: MAX_TRACE_BYTES,
    }
}

pub fn clear_recorded_traces(paths: &KBPaths) {
    let _ = fs::remove_file(paths.swipe_traces_file());
}

fn extract_canvas_bbox(keys: &[Value]) -> Option<([f64; 2], f64, f64, f64)> {
    let mut by_char: [Option<(f64, f64, f64, f64)>; 26] = [None; 26];
    let mut widths = Vec::with_capacity(26);
    for item in keys {
        let Some(obj) = item.as_object() else { continue };
        let Some(k) = obj.get("key").and_then(Value::as_str) else { continue };
        let kl = k.trim().to_ascii_lowercase();
        if kl.len() != 1 {
            continue;
        }
        let b = kl.as_bytes()[0];
        if !b.is_ascii_lowercase() {
            continue;
        }
        let (Some(x), Some(y), Some(w), Some(h)) = (
            obj.get("x").and_then(Value::as_f64),
            obj.get("y").and_then(Value::as_f64),
            obj.get("width").and_then(Value::as_f64),
            obj.get("height").and_then(Value::as_f64),
        ) else {
            continue;
        };
        if !(x.is_finite() && y.is_finite() && w > 0.0 && h > 0.0) {
            continue;
        }
        let idx = (b - b'a') as usize;
        if by_char[idx].is_none() {
            widths.push(w);
        }
        by_char[idx] = Some((x, y, w, h));
    }
    if widths.len() != 26 {
        return None;
    }
    widths.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let unit = widths[13].max(1e-3);
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for slot in by_char.into_iter().flatten() {
        min_x = min_x.min(slot.0);
        min_y = min_y.min(slot.1);
        max_x = max_x.max(slot.0 + slot.2);
        max_y = max_y.max(slot.1 + slot.3);
    }
    let round2 = |v: f64| (v * 100.0).round() / 100.0;
    Some((
        [round2(min_x), round2(min_y)],
        round2((max_x - min_x).max(1.0)),
        round2((max_y - min_y).max(1.0)),
        unit,
    ))
}

fn normalize_trace_points(trace: &Value, source: &str, key_unit: f64) -> Vec<Value> {
    let Some(points_map) = trace.get("points").and_then(Value::as_object) else {
        return Vec::new();
    };
    let hands: &[&str] = if source == "touch" { &["touch"] } else { &["left", "right"] };
    let mut grouped: Vec<((String, i64), Vec<(f64, f64, f64, String, i64)>)> = Vec::new();

    for &hand in hands {
        let Some(raw_list) = points_map.get(hand).and_then(Value::as_array) else { continue };
        for item in raw_list {
            let Some(obj) = item.as_object() else { continue };
            let (Some(px), Some(py)) = (
                obj.get("x").and_then(Value::as_f64),
                obj.get("y").and_then(Value::as_f64),
            ) else {
                continue;
            };
            let pt = obj
                .get("t")
                .or_else(|| obj.get("time"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let h_seg = obj.get("seg").and_then(Value::as_i64).unwrap_or(0);
            if !(px.is_finite() && py.is_finite() && pt.is_finite()) {
                continue;
            }
            let key = (hand.to_string(), h_seg);
            if let Some(entry) = grouped.iter_mut().find(|g| g.0 == key) {
                entry.1.push((pt, px, py, hand.to_string(), h_seg));
            } else {
                grouped.push((key, vec![(pt, px, py, hand.to_string(), h_seg)]));
            }
        }
    }
    if grouped.is_empty() {
        return Vec::new();
    }
    grouped.sort_by(|a, b| {
        let t_cmp = a.1[0].0.partial_cmp(&b.1[0].0).unwrap_or(std::cmp::Ordering::Equal);
        let ha = if a.0.0 != "right" { 0 } else { 1 };
        let hb = if b.0.0 != "right" { 0 } else { 1 };
        t_cmp.then_with(|| ha.cmp(&hb)).then_with(|| a.0.1.cmp(&b.0.1))
    });

    let mut flat: Vec<(f64, usize, f64, f64, String, i64)> = Vec::new();
    for (g_seg, (_k, pts)) in grouped.into_iter().enumerate() {
        for (pt, px, py, hand, h_seg) in pts {
            flat.push((pt, g_seg, px, py, hand, h_seg));
        }
    }
    flat.sort_by(|a, b| {
        a.0.partial_cmp(&b.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1.cmp(&b.1))
    });
    let t0 = flat[0].0;
    let unit = key_unit.max(1e-3);
    let round4 = |v: f64| (v * 10000.0).round() / 10000.0;
    flat.into_iter()
        .map(|(pt, g_seg, px, py, hand, h_seg)| {
            json!({
                "x": round4(px / unit),
                "y": round4(py / unit),
                "t": (pt - t0).max(0.0).round() as i64,
                "seg": g_seg,
                "hand": hand,
                "hand_seg": h_seg,
            })
        })
        .collect()
}

fn write_record_sync(trace_file: &Path, line: &str) {
    if let Some(parent) = trace_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let mut existing: Vec<String> = Vec::new();
    if let Ok(raw) = fs::read_to_string(trace_file) {
        existing = raw
            .lines()
            .filter(|s| !s.trim().is_empty())
            .map(ToOwned::to_owned)
            .collect();
    }
    let need_prune = existing.len() >= MAX_TRACE_RECORDS
        || trace_file.metadata().map(|m| m.len() as usize + line.len() + 1 > MAX_TRACE_BYTES).unwrap_or(false);

    if !need_prune {
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(trace_file) {
            let _ = f.set_permissions(fs::Permissions::from_mode(0o600));
            let _ = writeln!(f, "{line}");
        }
        return;
    }

    existing.push(line.to_string());
    if existing.len() > MAX_TRACE_RECORDS {
        let drop_n = existing.len() - MAX_TRACE_RECORDS;
        existing.drain(0..drop_n);
    }
    while existing.len() > 1 {
        let total_b: usize = existing.iter().map(|s| s.len() + 1).sum();
        if total_b <= MAX_TRACE_BYTES {
            break;
        }
        existing.remove(0);
    }
    let mut payload = existing.join("\n");
    payload.push('\n');
    let _ = atomic_write_bytes(trace_file, payload.as_bytes(), 0o600);
}

fn patch_outcome_sync(
    trace_file: &Path,
    trace_id: &str,
    accepted_word: Option<String>,
    accepted_skeleton: Option<String>,
    accepted_slot: Option<i64>,
    accept_via: Option<String>,
    rejected: Option<bool>,
) {
    let Ok(raw) = fs::read_to_string(trace_file) else { return };
    let mut lines: Vec<String> = raw.lines().map(ToOwned::to_owned).collect();
    let mut modified = false;
    for idx in (0..lines.len()).rev() {
        if !lines[idx].contains(trace_id) {
            continue;
        }
        let Ok(mut obj) = serde_json::from_str::<Value>(&lines[idx]) else { continue };
        if obj.get("trace_id").and_then(Value::as_str) != Some(trace_id) {
            continue;
        }
        if let Some(map) = obj.as_object_mut() {
            if let Some(w) = accepted_word {
                map.insert("accepted_word".into(), Value::String(w));
            }
            if let Some(sk) = accepted_skeleton {
                map.insert("accepted_skeleton".into(), Value::String(sk));
            }
            if let Some(sl) = accepted_slot {
                map.insert("accepted_slot".into(), json!(sl));
            }
            if let Some(via) = accept_via {
                map.insert("accept_via".into(), Value::String(via));
            }
            if let Some(rej) = rejected {
                map.insert("rejected".into(), Value::Bool(rej));
                if rej {
                    map.insert("accepted_word".into(), Value::Null);
                    map.insert("accepted_skeleton".into(), Value::Null);
                    map.insert("accepted_slot".into(), Value::Null);
                }
            }
        }
        if let Ok(new_line) = serde_json::to_string(&obj) {
            lines[idx] = new_line;
            modified = true;
        }
        break;
    }
    if modified {
        let mut payload = lines.into_iter().filter(|s| !s.trim().is_empty()).collect::<Vec<_>>().join("\n");
        payload.push('\n');
        let _ = atomic_write_bytes(trace_file, payload.as_bytes(), 0o600);
    }
}

enum TraceJob {
    Append { file: std::path::PathBuf, line: String },
    Patch {
        file: std::path::PathBuf,
        trace_id: String,
        accepted_word: Option<String>,
        accepted_skeleton: Option<String>,
        accepted_slot: Option<i64>,
        accept_via: Option<String>,
        rejected: Option<bool>,
    },
    Flush(Sender<()>),
}

pub struct AsyncTraceRecorder {
    tx: Sender<TraceJob>,
}

impl AsyncTraceRecorder {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel::<TraceJob>();
        thread::Builder::new()
            .name("kb-trace-io".into())
            .spawn(move || {
                while let Ok(job) = rx.recv() {
                    match job {
                        TraceJob::Append { file, line } => write_record_sync(&file, &line),
                        TraceJob::Patch {
                            file,
                            trace_id,
                            accepted_word,
                            accepted_skeleton,
                            accepted_slot,
                            accept_via,
                            rejected,
                        } => patch_outcome_sync(
                            &file,
                            &trace_id,
                            accepted_word,
                            accepted_skeleton,
                            accepted_slot,
                            accept_via,
                            rejected,
                        ),
                        TraceJob::Flush(done) => {
                            let _ = done.send(());
                        }
                    }
                }
            })
            .expect("failed to spawn kb-trace-io");
        Self { tx }
    }

    pub fn flush(&self) {
        let (dtx, drx) = mpsc::channel();
        if self.tx.send(TraceJob::Flush(dtx)).is_ok() {
            let _ = drx.recv();
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_swipe_trace(
        &self,
        paths: &KBPaths,
        language: &str,
        trace: &Value,
        keys: &[Value],
        candidates: &[String],
        decoded_pinyin: &str,
        decoded_paths: &[String],
        ibus_sensitive: bool,
        accepted_word: Option<String>,
        accepted_skeleton: Option<String>,
        accepted_slot: Option<i64>,
        accept_via: Option<String>,
    ) -> Option<String> {
        if ibus_sensitive || trace.get("sensitive").and_then(Value::as_bool).unwrap_or(false) {
            return None;
        }
        let st = load_state(paths);
        if !st.get("swipeTraceRecordingEnabled").and_then(Value::as_bool).unwrap_or(false) {
            return None;
        }
        let (origin, cw, ch, _raw_unit) = extract_canvas_bbox(keys)?;
        let (canon_trace, canon_keys, canon_meta) = canonicalize_trace_and_keys(trace, keys);
        let (_, _, _, canon_unit) = extract_canvas_bbox(&canon_keys)?;

        let mode = canon_trace
            .get("mode")
            .or_else(|| canon_trace.get("source"))
            .and_then(Value::as_str)
            .unwrap_or("touch");
        let source = if mode.eq_ignore_ascii_case("pads") { "pads" } else { "touch" };
        let norm_points = normalize_trace_points(&canon_trace, source, canon_unit);
        if norm_points.len() < 2 {
            return None;
        }

        let round4 = |v: f64| (v * 10000.0).round() / 10000.0;
        let mut key_map = serde_json::Map::new();
        for item in &canon_keys {
            if let (Some(k), Some(x), Some(y), Some(w), Some(h)) = (
                item.get("key").and_then(Value::as_str),
                item.get("x").and_then(Value::as_f64),
                item.get("y").and_then(Value::as_f64),
                item.get("width").and_then(Value::as_f64),
                item.get("height").and_then(Value::as_f64),
            ) {
                key_map.insert(
                    k.to_string(),
                    json!([
                        round4((x + 0.5 * w) / canon_unit),
                        round4((y + 0.5 * h) / canon_unit),
                        round4(0.5 * w / canon_unit),
                        round4(0.5 * h / canon_unit),
                    ]),
                );
            }
        }

        let ts_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let seq = TRACE_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
        let pid = unsafe { libc::getpid() };
        let trace_id = format!("tr-{ts_ms:x}-{pid:x}-{seq:x}");
        let scale_xy = canon_meta
            .map(|(sx, sy)| json!([round4(sx), round4(sy)]))
            .unwrap_or_else(|| json!([1.0, 1.0]));

        let record = json!({
            "schema_version": TRACE_SCHEMA_VERSION,
            "trace_id": trace_id,
            "timestamp_ms": ts_ms,
            "source": source,
            "engine_lang": if language == "en" { "en" } else { "pinyin" },
            "canvas_origin": origin,
            "canvas_width": cw,
            "canvas_height": ch,
            "key_unit": round4(canon_unit),
            "live_scale_xy": scale_xy,
            "key_cxcyrxry": key_map,
            "points": norm_points,
            "candidates": candidates.iter().take(12).collect::<Vec<_>>(),
            "decoded_pinyin": decoded_pinyin,
            "decoded_paths": decoded_paths.iter().take(8).collect::<Vec<_>>(),
            "accepted_word": accepted_word,
            "accepted_skeleton": accepted_skeleton,
            "accepted_slot": accepted_slot,
            "accept_via": accept_via,
            "rejected": false,
        });

        if let Ok(line) = serde_json::to_string(&record) {
            let _ = self.tx.send(TraceJob::Append {
                file: paths.swipe_traces_file(),
                line,
            });
            return Some(trace_id);
        }
        None
    }

    pub fn update_trace_outcome(
        &self,
        paths: &KBPaths,
        trace_id: &str,
        accepted_word: Option<String>,
        accepted_skeleton: Option<String>,
        accepted_slot: Option<i64>,
        accept_via: Option<String>,
        rejected: Option<bool>,
    ) {
        if trace_id.is_empty() {
            return;
        }
        let _ = self.tx.send(TraceJob::Patch {
            file: paths.swipe_traces_file(),
            trace_id: trace_id.to_string(),
            accepted_word,
            accepted_skeleton,
            accepted_slot,
            accept_via,
            rejected,
        });
    }
}
