use crate::paths::{KBPaths, atomic_write_bytes, load_state};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::ffi::{CString, c_char, c_float, c_int, c_void};
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

unsafe extern "C" {
    fn kb_swipe_ctc_is_model_loaded() -> c_int;
    fn kb_swipe_ctc_load_weights_mem(data: *const u8, len: usize) -> c_int;
    fn kb_swipe_ctc_resample(
        raw_pts_xyt_seg: *const c_float,
        n_raw: c_int,
        key_cxcyrxry: *const c_float,
        n_keys: c_int,
        out_frames_xyt_seg: *mut c_float,
        max_out: c_int,
        out_is_tap: *mut c_int,
        out_path_len: *mut c_float,
    ) -> c_int;
    fn kb_swipe_ctc_score_stream(
        pts_xyt_seg: *const c_float,
        n_pts: c_int,
        key_cxcyrxry: *const c_float,
        n_keys: c_int,
        out_log_probs_27: *mut c_float,
    ) -> c_int;
    fn kb_swipe_ctc_score_kinematic(
        pts_xyt_seg: *const c_float,
        n_pts: c_int,
        key_cxcyrxry: *const c_float,
        n_keys: c_int,
        out_log_probs_27: *mut c_float,
    ) -> c_int;
    fn kb_swipe_ctc_trie_create(
        n_nodes: c_int,
        children_26: *const i32,
        min_sub_prior: *const c_float,
        comp_offsets: *const i32,
        n_comps: c_int,
        comp_str_offsets: *const i32,
        str_pool_len: c_int,
        comp_str_pool: *const c_char,
        comp_prior: *const c_float,
        comp_first_syl: *const i32,
        comp_last_syl: *const i32,
        comp_n_syl: *const i32,
        comp_can_loop: *const u8,
        n_syls: c_int,
        bigram_1syl: *const c_float,
        bigram_2syl: *const c_float,
    ) -> *mut c_void;
    fn kb_swipe_ctc_trie_destroy(ptr: *mut c_void);
    fn kb_swipe_ctc_decode_trie(
        trie_ptr: *const c_void,
        log_probs_27: *const c_float,
        t: c_int,
        loop_syllables: c_int,
        beam_width: c_int,
        max_syllables: c_int,
        acoustic_scale: c_float,
        prior_scale: c_float,
        top_k: c_int,
        out_texts_buf: *mut c_char,
        out_costs_3: *mut c_float,
    ) -> c_int;
    fn kb_swipe_ctc_ptrie_create(
        dict_files_newline_sep: *const c_char,
        cache_bin_path: *const c_char,
        cache_sig: *const c_char,
    ) -> *mut c_void;
    fn kb_swipe_ctc_ptrie_destroy(ptr: *mut c_void);
    fn kb_swipe_ctc_ptrie_set_shuangpin_mode(ptr: *mut c_void, mode: c_int);
    fn kb_swipe_ctc_ptrie_has_phrase(ptr: *const c_void, skeleton: *const c_char) -> c_int;
    fn kb_swipe_ctc_decode_ptrie(
        ptrie_ptr: *const c_void,
        log_probs_27: *const c_float,
        t: c_int,
        beam_width: c_int,
        max_syllables: c_int,
        acoustic_scale: c_float,
        prior_scale: c_float,
        top_k: c_int,
        out_texts_buf: *mut c_char,
        out_costs_3: *mut c_float,
    ) -> c_int;
}

const CANONICAL_SD_REF_UNIT: f64 = 60.5729;
const CANONICAL_SD_MEAN_ADJ_RATIO: f64 = (9.0 + (9.865 - 1.884) + (8.534 - 2.531)) / 23.0;
const CANONICAL_SD_ROW_ASPECT: f64 = 0.7755;
const CANONICAL_SD_KEY_HEIGHT_RATIO: f64 = 0.7760;
const CANONICAL_SD_CENTROID_X: f64 = 5.8390;
const CANONICAL_SD_CENTROID_Y: f64 = 6.7700;

const NON_PINYIN_DICT_SUBSTRINGS: &[&str] = &[
    "radical",
    "stroke",
    "melt_eng",
    "liangfen",
    "cangjie",
    "wubi",
    "zhengma",
    "double_pinyin",
];

const BASELINE_EMBEDDED_ENGLISH: &[(&str, u32)] = &[
    ("the", 900000), ("and", 820000), ("you", 780000), ("for", 700000), ("are", 620000),
    ("with", 590000), ("this", 560000), ("that", 550000), ("have", 520000), ("from", 500000),
    ("not", 490000), ("but", 450000), ("what", 430000), ("all", 420000), ("can", 410000),
    ("hello", 360000), ("world", 340000), ("steam", 330000), ("deck", 310000), ("game", 350000),
    ("games", 300000), ("linux", 290000), ("keyboard", 280000), ("input", 250000), ("valve", 245000),
    ("video", 260000), ("audio", 220000), ("voice", 215000), ("music", 240000), ("player", 250000),
    ("online", 245000), ("server", 235000), ("system", 270000), ("update", 255000), ("install", 230000),
    ("config", 190000), ("screen", 225000), ("touch", 210000), ("button", 205000), ("switch", 215000),
    ("women", 230000), ("time", 390000), ("good", 340000), ("nice", 240000), ("thanks", 265000),
    ("please", 275000), ("sorry", 245000), ("help", 285000), ("start", 270000), ("stop", 220000),
    ("open", 245000), ("close", 225000), ("test", 235000), ("work", 310000), ("play", 305000),
    ("discord", 210000), ("github", 205000), ("google", 240000), ("python", 215000), ("power", 260000),
    ("form", 210000), ("user", 235000), ("mode", 210000), ("menu", 195000), ("save", 215000),
];

#[derive(Clone, Debug)]
pub struct DecodedCandidate {
    pub text: String,
    pub cost: f64,
    pub spatial_cost: f64,
    pub prior_cost: f64,
}

#[derive(Clone, Debug)]
pub struct KeyLayout {
    pub centers: [(f32, f32); 26],
    pub radii: [(f32, f32); 26],
    pub key_unit: f32,
}

impl KeyLayout {
    pub fn from_payload(keys: &[Value]) -> Option<Self> {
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
        let mut centers = [(0.0f32, 0.0f32); 26];
        let mut radii = [(0.0f32, 0.0f32); 26];
        for idx in 0..26 {
            let (x, y, w, h) = by_char[idx]?;
            centers[idx] = (((x + 0.5 * w) / unit) as f32, ((y + 0.5 * h) / unit) as f32);
            radii[idx] = ((0.5 * w / unit) as f32, (0.5 * h / unit) as f32);
        }
        Some(Self {
            centers,
            radii,
            key_unit: unit as f32,
        })
    }

    pub fn to_keys_buf(&self) -> [f32; 104] {
        let mut buf = [0.0f32; 104];
        for k in 0..26 {
            buf[4 * k] = self.centers[k].0;
            buf[4 * k + 1] = self.centers[k].1;
            buf[4 * k + 2] = self.radii[k].0;
            buf[4 * k + 3] = self.radii[k].1;
        }
        buf
    }
}

fn qwerty_adj_pairs() -> Vec<(usize, usize)> {
    let mut out = Vec::with_capacity(23);
    for row in ["qwertyuiop", "asdfghjkl", "zxcvbnm"] {
        let b = row.as_bytes();
        for i in 0..(b.len() - 1) {
            out.push(((b[i] - b'a') as usize, (b[i + 1] - b'a') as usize));
        }
    }
    out
}

pub fn canonicalize_trace_and_keys(
    trace: &Value,
    keys: &[Value],
) -> (Value, Vec<Value>, Option<(f64, f64)>) {
    let mut by_char: [Option<(f64, f64, f64, f64)>; 26] = [None; 26];
    let mut count = 0usize;
    for item in keys {
        let Some(obj) = item.as_object() else { continue };
        let Some(k) = obj.get("key").and_then(Value::as_str) else { continue };
        let kl = k.trim().to_ascii_lowercase();
        if kl.len() != 1 || !kl.as_bytes()[0].is_ascii_lowercase() {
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
        let idx = (kl.as_bytes()[0] - b'a') as usize;
        if by_char[idx].is_none() {
            count += 1;
        }
        by_char[idx] = Some((x, y, w, h));
    }
    if count != 26 {
        return (trace.clone(), keys.to_vec(), None);
    }

    let mut cx = [0.0f64; 26];
    let mut cy = [0.0f64; 26];
    let mut min_cx = f64::INFINITY;
    let mut max_cx = f64::NEG_INFINITY;
    for idx in 0..26 {
        let (x, y, w, h) = by_char[idx].unwrap();
        cx[idx] = x + 0.5 * w;
        cy[idx] = y + 0.5 * h;
        min_cx = min_cx.min(cx[idx]);
        max_cx = max_cx.max(cx[idx]);
    }
    let span_x = ((max_cx - min_cx) / 9.0).max(1e-3);
    let mut adj_steps: Vec<f64> = qwerty_adj_pairs()
        .into_iter()
        .map(|(u, v)| cx[v] - cx[u])
        .filter(|&d| (0.25 * span_x..=2.5 * span_x).contains(&d))
        .collect();
    let pitch_x = if adj_steps.len() >= 8 {
        adj_steps.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let core = if adj_steps.len() < 23 {
            let q1 = adj_steps.len() / 4;
            let q3 = (adj_steps.len() - q1).max(q1 + 1);
            &adj_steps[q1..q3]
        } else {
            &adj_steps[..]
        };
        (core.iter().sum::<f64>() / (core.len() as f64)).max(1e-3)
    } else {
        span_x
    };

    let mut cy_sorted = cy;
    cy_sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let y_top = cy_sorted[..10].iter().sum::<f64>() / 10.0;
    let y_bot = cy_sorted[19..].iter().sum::<f64>() / 7.0;
    let raw_pitch_y = (y_bot - y_top) / 2.0;
    let pitch_y = if raw_pitch_y > 0.15 * pitch_x {
        raw_pitch_y
    } else {
        CANONICAL_SD_ROW_ASPECT * pitch_x
    };

    let mx = cx.iter().sum::<f64>() / 26.0;
    let my = cy.iter().sum::<f64>() / 26.0;

    let ref_u = CANONICAL_SD_REF_UNIT;
    let ref_pitch_x = CANONICAL_SD_MEAN_ADJ_RATIO * ref_u;
    let ref_pitch_y = CANONICAL_SD_ROW_ASPECT * ref_u;
    let ref_cx0 = CANONICAL_SD_CENTROID_X * ref_u;
    let ref_cy0 = CANONICAL_SD_CENTROID_Y * ref_u;
    let inv_sx = ref_pitch_x / pitch_x;
    let inv_sy = ref_pitch_y / pitch_y;
    let ref_w = ref_u;
    let ref_h = CANONICAL_SD_KEY_HEIGHT_RATIO * ref_u;

    let round4 = |v: f64| (v * 10000.0).round() / 10000.0;
    let mut canon_keys = Vec::with_capacity(26);
    for idx in 0..26 {
        let ncx = ref_cx0 + (cx[idx] - mx) * inv_sx;
        let ncy = ref_cy0 + (cy[idx] - my) * inv_sy;
        canon_keys.push(json!({
            "key": ((b'a' + idx as u8) as char).to_string(),
            "x": round4(ncx - 0.5 * ref_w),
            "y": round4(ncy - 0.5 * ref_h),
            "width": round4(ref_w),
            "height": round4(ref_h),
        }));
    }

    let mut canon_trace = trace.clone();
    if let Some(t_obj) = canon_trace.as_object_mut()
        && let Some(points_map) = t_obj.get_mut("points").and_then(Value::as_object_mut)
    {
        for (_hand, pts_val) in points_map.iter_mut() {
            if let Some(pts_arr) = pts_val.as_array_mut() {
                for pt in pts_arr.iter_mut() {
                    if let Some(p_obj) = pt.as_object_mut()
                        && let (Some(px), Some(py)) = (
                            p_obj.get("x").and_then(Value::as_f64),
                            p_obj.get("y").and_then(Value::as_f64),
                        )
                        && px.is_finite()
                        && py.is_finite()
                    {
                        p_obj.insert("x".into(), json!(round4(ref_cx0 + (px - mx) * inv_sx)));
                        p_obj.insert("y".into(), json!(round4(ref_cy0 + (py - my) * inv_sy)));
                    }
                }
            }
        }
    }

    (
        canon_trace,
        canon_keys,
        Some((pitch_x / ref_pitch_x, pitch_y / ref_pitch_y)),
    )
}

/// Unified multi-segment & dual-trackpad point packer into `[x, y, t, seg]` key-unit triples.
/// Eliminates the Python dual-stream fallback by cleanly ordering & splicing alternating or
/// handoff-overlapping left/right trackpad substrokes into monotonic C-native segments!
fn pack_unified_raw_points(trace: &Value, layout: &KeyLayout) -> Vec<f32> {
    let Some(points_obj) = trace.get("points").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mode = trace
        .get("mode")
        .or_else(|| trace.get("source"))
        .and_then(Value::as_str)
        .unwrap_or("touch");
    let inv_u = 1.0f64 / (layout.key_unit.max(1e-3) as f64);

    if mode.eq_ignore_ascii_case("touch") {
        let Some(arr) = points_obj.get("touch").and_then(Value::as_array) else {
            return Vec::new();
        };
        let mut out = Vec::with_capacity(arr.len() * 4);
        for item in arr {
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
            let seg = obj.get("seg").and_then(Value::as_f64).unwrap_or(0.0);
            if px.is_finite() && py.is_finite() && pt.is_finite() && seg.is_finite() {
                out.push((px * inv_u) as f32);
                out.push((py * inv_u) as f32);
                out.push(pt as f32);
                out.push(seg as f32);
            }
        }
        return out;
    }

    // Dual-trackpad ("pads") mode: collect (hand, seg) substroke groups
    struct SubGroup {
        hand_id: u8, // 0=left, 1=right
        orig_seg: i64,
        pts: Vec<(f64, f32, f32)>, // (t_ms, x_u, y_u)
    }
    let mut groups: Vec<SubGroup> = Vec::new();
    for (hand_name, hand_id) in [("left", 0u8), ("right", 1u8)] {
        let Some(arr) = points_obj.get(hand_name).and_then(Value::as_array) else { continue };
        for item in arr {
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
            let seg = obj.get("seg").and_then(Value::as_i64).unwrap_or(0);
            if !(px.is_finite() && py.is_finite() && pt.is_finite()) {
                continue;
            }
            if let Some(g) = groups.iter_mut().find(|g| g.hand_id == hand_id && g.orig_seg == seg) {
                g.pts.push((pt, (px * inv_u) as f32, (py * inv_u) as f32));
            } else {
                groups.push(SubGroup {
                    hand_id,
                    orig_seg: seg,
                    pts: vec![(pt, (px * inv_u) as f32, (py * inv_u) as f32)],
                });
            }
        }
    }
    if groups.is_empty() {
        return Vec::new();
    }
    for g in &mut groups {
        g.pts.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    }

    // Check if there is genuine deep simultaneous two-hand overlap (>95ms):
    // When two hands move simultaneously, split at inflection/dwell anchors into chronological micro-substrokes!
    groups.sort_by(|a, b| {
        a.pts[0]
            .0
            .partial_cmp(&b.pts[0].0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.hand_id.cmp(&b.hand_id))
            .then_with(|| a.orig_seg.cmp(&b.orig_seg))
    });

    let mut deep_overlap = false;
    for i in 1..groups.len() {
        if groups[i].hand_id != groups[i - 1].hand_id {
            let prev_end = groups[i - 1].pts.last().unwrap().0;
            let cur_start = groups[i].pts[0].0;
            if prev_end - cur_start > 95.0 {
                deep_overlap = true;
                break;
            }
        }
    }

    if !deep_overlap {
        let mut out = Vec::new();
        let mut running_t = groups[0].pts[0].0;
        for (g_idx, g) in groups.into_iter().enumerate() {
            let seg_f = g_idx as f32;
            for (pt, xu, yu) in g.pts {
                if pt > running_t {
                    running_t = pt;
                }
                out.push(xu);
                out.push(yu);
                out.push(running_t as f32);
                out.push(seg_f);
            }
            running_t += 1.0;
        }
        return out;
    }

    // Simultaneous two-thumb overlap: merge chronologically and assign increment seg ID whenever active hand flips
    let mut all_pts: Vec<(f64, u8, i64, f32, f32)> = Vec::new();
    for g in groups {
        for (pt, xu, yu) in g.pts {
            all_pts.push((pt, g.hand_id, g.orig_seg, xu, yu));
        }
    }
    all_pts.sort_by(|a, b| {
        a.0.partial_cmp(&b.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1.cmp(&b.1))
    });
    let mut out = Vec::with_capacity(all_pts.len() * 4);
    let mut cur_seg_id = 0i32;
    let mut prev_tag = (all_pts[0].1, all_pts[0].2);
    for (pt, hid, oseg, xu, yu) in all_pts {
        if (hid, oseg) != prev_tag {
            cur_seg_id += 1;
            prev_tag = (hid, oseg);
        }
        out.push(xu);
        out.push(yu);
        out.push(pt as f32);
        out.push(cur_seg_id as f32);
    }
    out
}

struct NativeCtcTrie {
    ptr: *mut c_void,
}
unsafe impl Send for NativeCtcTrie {}
impl Drop for NativeCtcTrie {
    fn drop(&mut self) {
        if !self.ptr.is_null() {
            unsafe { kb_swipe_ctc_trie_destroy(self.ptr) };
        }
    }
}

struct NativePTrie {
    ptr: *mut c_void,
}
unsafe impl Send for NativePTrie {}
impl Drop for NativePTrie {
    fn drop(&mut self) {
        if !self.ptr.is_null() {
            unsafe { kb_swipe_ctc_ptrie_destroy(self.ptr) };
        }
    }
}

fn build_english_native_trie(entries: &[(String, u64)]) -> Option<NativeCtcTrie> {
    if entries.is_empty() {
        return None;
    }
    let mut valid: Vec<(String, f64)> = Vec::with_capacity(entries.len());
    let mut max_log = 1.0f64;
    for (w, freq) in entries {
        let wl = w.trim().to_ascii_lowercase();
        if wl.len() < 2 || !wl.is_ascii() || !wl.bytes().all(|b| b.is_ascii_alphabetic()) {
            continue;
        }
        let lf = ((*freq).max(1) as f64).ln_1p();
        if lf > max_log {
            max_log = lf;
        }
        valid.push((wl, lf));
    }
    if valid.is_empty() {
        return None;
    }

    let mut children: Vec<[i32; 26]> = vec![[-1; 26]];
    let mut min_sub_prior: Vec<f32> = vec![f32::INFINITY];
    let mut node_comp: Vec<Option<(String, f32)>> = vec![None];

    for (word, lf) in valid {
        let prior = (2.35 * (1.0 - (lf / max_log))) as f32;
        let mut u = 0usize;
        if prior < min_sub_prior[u] {
            min_sub_prior[u] = prior;
        }
        for &b in word.as_bytes() {
            let ci = (b - b'a') as usize;
            let mut nxt = children[u][ci];
            if nxt < 0 {
                nxt = children.len() as i32;
                children.push([-1; 26]);
                min_sub_prior.push(f32::INFINITY);
                node_comp.push(None);
                children[u][ci] = nxt;
            }
            u = nxt as usize;
            if prior < min_sub_prior[u] {
                min_sub_prior[u] = prior;
            }
        }
        match &mut node_comp[u] {
            Some(existing) if prior < existing.1 => *existing = (word, prior),
            None => node_comp[u] = Some((word, prior)),
            _ => {}
        }
    }

    for v in &mut min_sub_prior {
        if !v.is_finite() {
            *v = 0.0;
        }
    }

    let n_nodes = children.len();
    let mut flat_children = Vec::with_capacity(n_nodes * 26);
    for row in &children {
        flat_children.extend_from_slice(row);
    }

    let mut comp_offsets = Vec::with_capacity(n_nodes + 1);
    let mut comp_str_offsets = vec![0i32];
    let mut str_pool = Vec::<u8>::new();
    let mut comp_prior = Vec::<f32>::new();
    let mut n_comps = 0i32;

    for slot in node_comp {
        comp_offsets.push(n_comps);
        if let Some((w, pr)) = slot {
            str_pool.extend_from_slice(w.as_bytes());
            comp_str_offsets.push(str_pool.len() as i32);
            comp_prior.push(pr);
            n_comps += 1;
        }
    }
    comp_offsets.push(n_comps);
    if n_comps == 0 || str_pool.is_empty() {
        return None;
    }

    let nc = n_comps as usize;
    let zeros_i32 = vec![-1i32; nc];
    let ones_i32 = vec![1i32; nc];
    let zeros_u8 = vec![0u8; nc];

    let ptr = unsafe {
        kb_swipe_ctc_trie_create(
            n_nodes as c_int,
            flat_children.as_ptr(),
            min_sub_prior.as_ptr(),
            comp_offsets.as_ptr(),
            n_comps,
            comp_str_offsets.as_ptr(),
            str_pool.len() as c_int,
            str_pool.as_ptr() as *const c_char,
            comp_prior.as_ptr(),
            zeros_i32.as_ptr(),
            zeros_i32.as_ptr(),
            ones_i32.as_ptr(),
            zeros_u8.as_ptr(),
            0,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if ptr.is_null() {
        None
    } else {
        Some(NativeCtcTrie { ptr })
    }
}

fn walk_safe_dict_files(paths: &KBPaths, prefer_active_workspace: bool) -> Vec<PathBuf> {
    let mut result = Vec::new();
    for root in [paths.rime_user_dir(), paths.repos_dir()] {
        if !root.is_dir() || root.is_symlink() {
            continue;
        }
        let Ok(base) = fs::canonicalize(&root) else { continue };
        let mut stack = vec![root];
        let mut root_files = Vec::new();
        while let Some(cur) = stack.pop() {
            let Ok(rd) = fs::read_dir(&cur) else { continue };
            for ent in rd.flatten() {
                let p = ent.path();
                let Ok(ft) = ent.file_type() else { continue };
                if ft.is_symlink() {
                    continue;
                }
                let Ok(resolved) = fs::canonicalize(&p) else { continue };
                if !resolved.starts_with(&base) {
                    continue;
                }
                if ft.is_dir() {
                    stack.push(p);
                } else if ft.is_file() {
                    let fname = ent.file_name();
                    let Some(s) = fname.to_str() else { continue };
                    if s.ends_with(".dict.yaml") || s == "custom_phrase.txt" {
                        if !root_files.contains(&resolved) && !result.contains(&resolved) {
                            root_files.push(resolved);
                        }
                    }
                }
            }
        }
        let has_yaml = root_files
            .iter()
            .any(|p| p.file_name().and_then(|s| s.to_str()).map(|s| s.ends_with(".dict.yaml")).unwrap_or(false));
        result.extend(root_files);
        if prefer_active_workspace && has_yaml {
            break;
        }
    }
    result.sort();
    result
}

pub fn list_mandarin_dict_files_and_sig(paths: &KBPaths) -> (Vec<String>, String) {
    let st = load_state(paths);
    let repo = st.get("activeRepoId").and_then(Value::as_str).unwrap_or("");
    let cp_mtime = fs::metadata(paths.custom_phrase_file())
        .map(|m| m.mtime_nsec())
        .unwrap_or(0);

    let files = walk_safe_dict_files(paths, true);
    let mut hasher = Sha256::new();
    hasher.update(format!("v5:{repo}:{cp_mtime}\n").as_bytes());

    let mut out_paths = Vec::new();
    for p in files {
        let fname = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
        let is_phrase_dict = if fname == "custom_phrase.txt" {
            true
        } else if p.components().any(|c| c.as_os_str() == "en_dicts") {
            false
        } else {
            let low = fname.to_ascii_lowercase();
            low.ends_with(".dict.yaml") && !low.starts_with("kb_merged_") && !NON_PINYIN_DICT_SUBSTRINGS.iter().any(|sub| low.contains(sub))
        };
        if !is_phrase_dict {
            continue;
        }
        if let Ok(meta) = fs::metadata(&p) {
            let p_str = p.to_string_lossy().into_owned();
            hasher.update(format!("{p_str}:{}:{}:{}\n", meta.len(), meta.mtime(), meta.mtime_nsec()).as_bytes());
            out_paths.push(p_str);
        }
    }
    let hex_digest: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    (out_paths, format!("ptrie-v5:{}", &hex_digest[..24]))
}

pub fn load_english_bundle_entries(paths: &KBPaths) -> (String, Vec<(String, u64)>) {
    let en_json = paths.bundles_dir().join("swipe-en-lexicon/en.json");
    if !en_json.is_file() || en_json.is_symlink() {
        return (String::new(), Vec::new());
    }
    let Ok(raw) = fs::read_to_string(&en_json) else {
        return (String::new(), Vec::new());
    };
    let Ok(payload) = serde_json::from_str::<Value>(&raw) else {
        return (String::new(), Vec::new());
    };
    let ver = payload
        .get("version")
        .and_then(Value::as_str)
        .unwrap_or("en-v1")
        .to_string();
    let Some(arr) = payload.get("entries").and_then(Value::as_array) else {
        return (String::new(), Vec::new());
    };
    let mut out = Vec::with_capacity(arr.len());
    for row in arr {
        if let Some(pair) = row.as_array()
            && pair.len() >= 2
            && let (Some(w), Some(freq)) = (pair[0].as_str(), pair[1].as_u64())
        {
            out.push((w.to_string(), freq));
        }
    }
    (ver, out)
}

pub fn load_rime_embedded_english_entries(paths: &KBPaths, max_entries: usize) -> (String, Vec<(String, u64)>) {
    let st = load_state(paths);
    let epoch = st.get("reloadEpoch").and_then(Value::as_i64).unwrap_or(0);
    let repo = st.get("activeRepoId").and_then(Value::as_str).unwrap_or("");
    let cache_key = format!("{epoch}:{repo}");
    let cache_path = paths.embedded_en_cache_file();

    if let Ok(raw) = fs::read_to_string(&cache_path)
        && let Ok(val) = serde_json::from_str::<Value>(&raw)
        && val.get("rustKey").and_then(Value::as_str) == Some(cache_key.as_str())
        && let Some(arr) = val.get("entries").and_then(Value::as_array)
    {
        let mut out = Vec::with_capacity(arr.len().min(max_entries));
        for row in arr.iter().take(max_entries) {
            if let Some(p) = row.as_array()
                && p.len() >= 2
                && let (Some(w), Some(f)) = (p[0].as_str(), p[1].as_u64())
            {
                out.push((w.to_string(), f));
            }
        }
        if !out.is_empty() {
            let v = val.get("version").and_then(Value::as_str).unwrap_or("rime-en-v1").to_string();
            return (v, out);
        }
    }

    let mut merged: HashMap<String, u64> = BASELINE_EMBEDDED_ENGLISH
        .iter()
        .map(|&(w, wt)| (w.to_string(), wt as u64))
        .collect();

    for path in walk_safe_dict_files(paths, true) {
        let fname = path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
        let in_en_dir = path.components().any(|c| c.as_os_str() == "en_dicts");
        if !in_en_dir && !fname.starts_with("melt_eng") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else { continue };
        let mut yaml_body = false;
        for line in raw.lines() {
            let s = line.trim();
            if s.is_empty() || s.starts_with('#') {
                continue;
            }
            if s == "..." {
                yaml_body = true;
                continue;
            }
            if !yaml_body || s.starts_with("---") {
                continue;
            }
            let mut parts = s.split('\t');
            let Some(surface) = parts.next().map(str::trim) else { continue };
            if surface.len() < 3 || surface.len() > 20 || !surface.is_ascii() {
                continue;
            }
            if surface.bytes().all(|b| b.is_ascii_uppercase()) || !surface.bytes().all(|b| b.is_ascii_alphabetic()) {
                continue;
            }
            let _code = parts.next();
            let mut wt = parts.next().and_then(|x| x.trim().parse::<u64>().ok()).unwrap_or(1200);
            if surface.as_bytes()[0].is_ascii_uppercase() && wt <= 1200 {
                wt = 700;
            }
            let word = surface.to_ascii_lowercase();
            let slot = merged.entry(word).or_insert(0);
            if wt > *slot {
                *slot = wt;
            }
        }
    }

    let mut ordered: Vec<(String, u64)> = merged.into_iter().collect();
    ordered.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    ordered.truncate(max_entries.max(64));
    let ver = format!("rime-en-v1:{epoch}:{}", ordered.len());

    let json_entries: Vec<Value> = ordered.iter().map(|(w, f)| json!([w, f])).collect();
    if let Ok(bytes) = serde_json::to_vec(&json!({
        "rustKey": cache_key,
        "version": ver,
        "entries": json_entries,
    })) {
        let _ = atomic_write_bytes(&cache_path, &bytes, 0o644);
    }
    (ver, ordered)
}

fn file_mtime_stamp(path: &Path) -> (i64, i64) {
    fs::metadata(path)
        .map(|m| (m.mtime(), m.mtime_nsec()))
        .unwrap_or((-1, -1))
}

fn is_compiled_swipe_cache_filename(name: &str) -> bool {
    (name.starts_with("pinyin-ptrie-") && name.ends_with(".bin"))
        || (name.starts_with("rime-embedded-en-") && name.ends_with(".json"))
        || (name.starts_with("pinyin-swipe-skeletons-") && name.ends_with(".json"))
        || name == "pinyin-swipe-lexicon.json"
}

pub fn purge_compiled_swipe_cache_files(paths: &KBPaths) {
    let cache_dir = paths.cache_dir();
    let Ok(dir_meta) = fs::symlink_metadata(&cache_dir) else {
        return;
    };
    if !dir_meta.file_type().is_dir() || dir_meta.file_type().is_symlink() {
        return;
    }
    let Ok(rd) = fs::read_dir(&cache_dir) else {
        return;
    };
    for ent in rd.flatten() {
        let Ok(ft) = ent.file_type() else {
            continue;
        };
        if ft.is_dir() {
            continue;
        }
        let name = ent.file_name();
        let name_str = name.to_string_lossy();
        if is_compiled_swipe_cache_filename(&name_str) {
            let _ = fs::remove_file(ent.path());
        }
    }
}

pub struct SwipeEngine {
    ptrie: Option<NativePTrie>,
    ptrie_sig: String,
    mandarin_mtime_guard: Option<((i64, i64), (i64, i64))>,
    en_bundle_trie: Option<NativeCtcTrie>,
    en_bundle_sig: (String, usize),
    en_bundle_mtime_guard: Option<((i64, i64), (i64, i64), bool)>,
    bilingual_en_trie: Option<NativeCtcTrie>,
    bilingual_en_sig: (String, usize),
    bilingual_en_mtime_guard: Option<(i64, i64)>,
    weights_checked_mtime: i64,
    ctc_enabled_cached: bool,
}

impl SwipeEngine {
    pub fn new() -> Self {
        Self {
            ptrie: None,
            ptrie_sig: String::new(),
            mandarin_mtime_guard: None,
            en_bundle_trie: None,
            en_bundle_sig: (String::new(), 0),
            en_bundle_mtime_guard: None,
            bilingual_en_trie: None,
            bilingual_en_sig: (String::new(), 0),
            bilingual_en_mtime_guard: None,
            weights_checked_mtime: -1,
            ctc_enabled_cached: true,
        }
    }

    pub fn ensure_neural_weights(&mut self, paths: &KBPaths) -> bool {
        if unsafe { kb_swipe_ctc_is_model_loaded() } != 0 {
            return true;
        }
        let so_path = paths.bundles_dir().join("swipe-ctc-encoder/libkb_swipe_ctc.so");
        let Ok(meta) = fs::metadata(&so_path) else {
            return false;
        };
        if !meta.is_file() {
            return false;
        }
        let mtime = meta.mtime();
        if mtime == self.weights_checked_mtime {
            return unsafe { kb_swipe_ctc_is_model_loaded() } != 0;
        }
        self.weights_checked_mtime = mtime;

        // Locate KBTN\x01... 28-byte magic header inside libkb_swipe_ctc.so and load directly into C model!
        let Ok(bytes) = fs::read(&so_path) else { return false };
        const KBTN_MAGIC: [u8; 28] = [
            b'K', b'B', b'T', b'N',
            1, 0, 0, 0,    // ver = 1
            70, 0, 0, 0,   // fdim = 70
            192, 0, 0, 0,  // cdim = 192
            6, 0, 0, 0,    // nblks = 6
            27, 0, 0, 0,   // ncls = 27
            44, 0, 0, 0,   // ntensors = 44
        ];
        if let Some(off) = bytes.windows(28).position(|w| w == KBTN_MAGIC) {
            let slice = &bytes[off..];
            let rc = unsafe { kb_swipe_ctc_load_weights_mem(slice.as_ptr(), slice.len()) };
            return rc == 0;
        }
        false
    }

    pub fn is_ctc_bundle_enabled(paths: &KBPaths) -> bool {
        if !paths.state_file().is_file() {
            return true;
        }
        let st = load_state(paths);
        match st.get("enabledBundles").and_then(Value::as_array) {
            Some(arr) => arr.iter().any(|x| x.as_str() == Some("swipe-ctc-encoder")),
            None => true,
        }
    }

    pub fn encoder_name(&mut self, paths: &KBPaths) -> &'static str {
        let en = Self::is_ctc_bundle_enabled(paths);
        self.ctc_enabled_cached = en;
        if en && self.ensure_neural_weights(paths) {
            "native-so-ctc-d-v1"
        } else {
            "native-kinematic-c-v2"
        }
    }

    pub fn encoder_name_in_memory(&self) -> &'static str {
        if self.ctc_enabled_cached && unsafe { kb_swipe_ctc_is_model_loaded() } != 0 {
            "native-so-ctc-d-v1"
        } else {
            "native-kinematic-c-v2"
        }
    }

    pub fn release_mandarin_caches(&mut self, paths: &KBPaths) {
        // Drop NativePTrie (munmap + close) BEFORE unlinking pinyin-ptrie-v5.bin so kernel reclaims 50 MiB immediately.
        self.ptrie = None;
        self.ptrie_sig.clear();
        self.mandarin_mtime_guard = None;
        self.bilingual_en_trie = None;
        self.bilingual_en_sig = (String::new(), 0);
        self.bilingual_en_mtime_guard = None;
        purge_compiled_swipe_cache_files(paths);
    }

    pub fn release_and_purge_caches(&mut self, paths: &KBPaths) {
        self.release_mandarin_caches(paths);
        self.en_bundle_trie = None;
        self.en_bundle_sig = (String::new(), 0);
        self.en_bundle_mtime_guard = None;
    }

    pub fn sync_mandarin(&mut self, paths: &KBPaths) -> bool {
        self.ctc_enabled_cached = Self::is_ctc_bundle_enabled(paths);
        let _ = self.ensure_neural_weights(paths);
        let guard_now = (
            file_mtime_stamp(&paths.state_file()),
            file_mtime_stamp(&paths.custom_phrase_file()),
        );
        if self.ptrie.is_some() && self.mandarin_mtime_guard == Some(guard_now) {
            return true;
        }
        let sp_mode = crate::shuangpin::resolve_swipe_shuangpin_mode(&load_state(paths));
        let (dict_files, sig) = list_mandarin_dict_files_and_sig(paths);
        if let Some(pt) = &self.ptrie
            && self.ptrie_sig == sig
        {
            unsafe { kb_swipe_ctc_ptrie_set_shuangpin_mode(pt.ptr, sp_mode) };
            self.mandarin_mtime_guard = Some(guard_now);
            return true;
        }
        let _ = fs::create_dir_all(paths.cache_dir());
        let joined = dict_files.join("\n");
        let Ok(c_files) = CString::new(joined) else { return false };
        let Ok(c_cache) = CString::new(paths.ptrie_cache_file().to_string_lossy().as_bytes()) else {
            return false;
        };
        let Ok(c_sig) = CString::new(sig.as_str()) else { return false };
        let ptr = unsafe { kb_swipe_ctc_ptrie_create(c_files.as_ptr(), c_cache.as_ptr(), c_sig.as_ptr()) };
        if ptr.is_null() {
            return false;
        }
        unsafe { kb_swipe_ctc_ptrie_set_shuangpin_mode(ptr, sp_mode) };
        self.ptrie = Some(NativePTrie { ptr });
        self.ptrie_sig = sig;
        self.mandarin_mtime_guard = Some(guard_now);
        true
    }

    pub fn sync_english_bundle(&mut self, paths: &KBPaths) -> bool {
        let _ = self.ensure_neural_weights(paths);
        let en_json = paths.bundles_dir().join("swipe-en-lexicon/en.json");
        let st_stamp = file_mtime_stamp(&paths.state_file());
        let en_stamp = file_mtime_stamp(&en_json);
        if let Some((prev_st, prev_en, prev_res)) = self.en_bundle_mtime_guard
            && prev_st == st_stamp
            && prev_en == en_stamp
        {
            return prev_res;
        }
        let st = load_state(paths);
        let has_en = st
            .get("enabledBundles")
            .and_then(Value::as_array)
            .map(|a| a.iter().any(|x| x.as_str() == Some("swipe-en-lexicon")))
            .unwrap_or(false);
        if !has_en {
            self.en_bundle_trie = None;
            self.en_bundle_sig = (String::new(), 0);
            self.en_bundle_mtime_guard = Some((st_stamp, en_stamp, false));
            return false;
        }
        let (ver, entries) = load_english_bundle_entries(paths);
        if entries.is_empty() {
            self.en_bundle_trie = None;
            self.en_bundle_sig = (String::new(), 0);
            self.en_bundle_mtime_guard = Some((st_stamp, en_stamp, false));
            return false;
        }
        let key = (ver, entries.len());
        if self.en_bundle_trie.is_some() && self.en_bundle_sig == key {
            self.en_bundle_mtime_guard = Some((st_stamp, en_stamp, true));
            return true;
        }
        self.en_bundle_trie = build_english_native_trie(&entries);
        self.en_bundle_sig = key;
        let ok = self.en_bundle_trie.is_some();
        self.en_bundle_mtime_guard = Some((st_stamp, en_stamp, ok));
        ok
    }

    pub fn sync_bilingual_english(&mut self, paths: &KBPaths) -> bool {
        if self.sync_english_bundle(paths) {
            return true;
        }
        let st_stamp = file_mtime_stamp(&paths.state_file());
        if self.bilingual_en_trie.is_some() && self.bilingual_en_mtime_guard == Some(st_stamp) {
            return true;
        }
        let (ver, entries) = load_rime_embedded_english_entries(paths, 8000);
        let key = (ver, entries.len());
        if self.bilingual_en_trie.is_some() && self.bilingual_en_sig == key {
            self.bilingual_en_mtime_guard = Some(st_stamp);
            return true;
        }
        self.bilingual_en_trie = build_english_native_trie(&entries);
        self.bilingual_en_sig = key;
        let ok = self.bilingual_en_trie.is_some();
        if ok {
            self.bilingual_en_mtime_guard = Some(st_stamp);
        }
        ok
    }

    pub fn is_known_phrase(&self, skeleton: &str) -> bool {
        let sk = skeleton.trim().trim_matches('\'').to_ascii_lowercase();
        if sk.is_empty() || !sk.contains('\'') {
            return false;
        }
        let Some(pt) = &self.ptrie else { return false };
        let Ok(c_sk) = CString::new(sk) else { return false };
        unsafe { kb_swipe_ctc_ptrie_has_phrase(pt.ptr, c_sk.as_ptr()) != 0 }
    }

    fn score_frames(&mut self, paths: &KBPaths, frames: &[f32], n_frames: usize, keys_buf: &[f32; 104]) -> Option<Vec<f32>> {
        let mut lp = vec![0.0f32; 27 * n_frames];
        let rc = if Self::is_ctc_bundle_enabled(paths) && self.ensure_neural_weights(paths) {
            unsafe {
                kb_swipe_ctc_score_stream(
                    frames.as_ptr(),
                    n_frames as c_int,
                    keys_buf.as_ptr(),
                    26,
                    lp.as_mut_ptr(),
                )
            }
        } else {
            unsafe {
                kb_swipe_ctc_score_kinematic(
                    frames.as_ptr(),
                    n_frames as c_int,
                    keys_buf.as_ptr(),
                    26,
                    lp.as_mut_ptr(),
                )
            }
        };
        if rc == 0 { Some(lp) } else { None }
    }

    fn decode_ptrie_from_lp(
        pt_ptr: *const c_void,
        lp: &[f32],
        n_frames: usize,
        beam_width: i32,
        max_syllables: i32,
        top_k: usize,
        deform_penalty: f64,
    ) -> Vec<DecodedCandidate> {
        let k = top_k.max(1);
        let mut txt_buf = vec![0u8; k * 128];
        let mut costs = vec![0.0f32; k * 3];
        let n = unsafe {
            kb_swipe_ctc_decode_ptrie(
                pt_ptr,
                lp.as_ptr(),
                n_frames as c_int,
                beam_width.max(16),
                max_syllables.max(1),
                0.55,
                0.75,
                k as c_int,
                txt_buf.as_mut_ptr() as *mut c_char,
                costs.as_mut_ptr(),
            )
        };
        if n <= 0 {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(n as usize);
        for i in 0..(n as usize) {
            let chunk = &txt_buf[i * 128..(i + 1) * 128];
            let nul = chunk.iter().position(|&b| b == 0).unwrap_or(128);
            let text = String::from_utf8_lossy(&chunk[..nul]).into_owned();
            if text.is_empty() {
                continue;
            }
            out.push(DecodedCandidate {
                text,
                cost: (costs[3 * i] as f64) + deform_penalty,
                spatial_cost: (costs[3 * i + 1] as f64) + deform_penalty,
                prior_cost: costs[3 * i + 2] as f64,
            });
        }
        out
    }

    fn decode_en_trie_from_lp(
        tr_ptr: *const c_void,
        lp: &[f32],
        n_frames: usize,
        beam_width: i32,
        top_k: usize,
    ) -> Vec<DecodedCandidate> {
        let k = top_k.max(1);
        let mut txt_buf = vec![0u8; k * 128];
        let mut costs = vec![0.0f32; k * 3];
        let n = unsafe {
            kb_swipe_ctc_decode_trie(
                tr_ptr,
                lp.as_ptr(),
                n_frames as c_int,
                0,
                beam_width.max(16),
                1,
                0.55,
                0.75,
                k as c_int,
                txt_buf.as_mut_ptr() as *mut c_char,
                costs.as_mut_ptr(),
            )
        };
        if n <= 0 {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(n as usize);
        for i in 0..(n as usize) {
            let chunk = &txt_buf[i * 128..(i + 1) * 128];
            let nul = chunk.iter().position(|&b| b == 0).unwrap_or(128);
            let text = String::from_utf8_lossy(&chunk[..nul]).into_owned();
            if text.is_empty() {
                continue;
            }
            out.push(DecodedCandidate {
                text,
                cost: costs[3 * i] as f64,
                spatial_cost: costs[3 * i + 1] as f64,
                prior_cost: costs[3 * i + 2] as f64,
            });
        }
        out
    }

    /// Single-pass shared CTC log-prob matrix decoding BOTH Mandarin P-Trie and Bilingual English Trie!
    pub fn decode_pinyin_and_bilingual(
        &mut self,
        paths: &KBPaths,
        trace: &Value,
        keys: &[Value],
        py_top_k: usize,
        en_top_k: usize,
    ) -> (Vec<DecodedCandidate>, Vec<DecodedCandidate>) {
        self.decode_pinyin_and_bilingual_with_schema(paths, trace, keys, py_top_k, en_top_k, None)
    }

    pub fn decode_pinyin_and_bilingual_with_schema(
        &mut self,
        paths: &KBPaths,
        trace: &Value,
        keys: &[Value],
        py_top_k: usize,
        en_top_k: usize,
        _override_schema: Option<&str>,
    ) -> (Vec<DecodedCandidate>, Vec<DecodedCandidate>) {
        self.sync_mandarin(paths);
        self.sync_bilingual_english(paths);
        self.decode_pinyin_and_bilingual_inner(paths, trace, keys, py_top_k, en_top_k)
    }

    fn decode_pinyin_and_bilingual_inner(
        &mut self,
        paths: &KBPaths,
        trace: &Value,
        keys: &[Value],
        py_top_k: usize,
        en_top_k: usize,
    ) -> (Vec<DecodedCandidate>, Vec<DecodedCandidate>) {

        let (canon_trace, canon_keys, _) = canonicalize_trace_and_keys(trace, keys);
        let Some(layout) = KeyLayout::from_payload(&canon_keys) else {
            return (Vec::new(), Vec::new());
        };
        let raw_arr = pack_unified_raw_points(&canon_trace, &layout);
        let n_raw = raw_arr.len() / 4;
        if n_raw < 2 {
            return (Vec::new(), Vec::new());
        }

        let keys_buf = layout.to_keys_buf();
        let mut frames_buf = [0.0f32; 4 * 224];
        let mut is_tap: c_int = 0;
        let mut path_len: c_float = 0.0;
        let t_frames = unsafe {
            kb_swipe_ctc_resample(
                raw_arr.as_ptr(),
                n_raw as c_int,
                keys_buf.as_ptr(),
                26,
                frames_buf.as_mut_ptr(),
                224,
                &mut is_tap,
                &mut path_len,
            )
        };
        if t_frames <= 0 || is_tap != 0 {
            return (Vec::new(), Vec::new());
        }
        let nf = t_frames as usize;

        // ONE shared neural CTC forward pass serves both Mandarin P-Trie AND Bilingual English Trie!
        let Some(lp_pass0) = self.score_frames(paths, &frames_buf, nf, &keys_buf) else {
            return (Vec::new(), Vec::new());
        };

        let en_trie_ptr = self
            .en_bundle_trie
            .as_ref()
            .or(self.bilingual_en_trie.as_ref())
            .map(|t| t.ptr as *const c_void);
        let en_cands = if let Some(tp) = en_trie_ptr {
            Self::decode_en_trie_from_lp(tp, &lp_pass0, nf, 64, en_top_k)
        } else {
            Vec::new()
        };

        let Some(pt_ptr) = self.ptrie.as_ref().map(|p| p.ptr as *const c_void) else {
            return (Vec::new(), en_cands);
        };

        let pass0 = Self::decode_ptrie_from_lp(pt_ptr, &lp_pass0, nf, 128, 12, py_top_k, 0.0);
        let mut best_by_text: HashMap<String, DecodedCandidate> =
            pass0.into_iter().map(|c| (c.text.clone(), c)).collect();

        // Mandarin-only elastic radial expansion on horizontally compressed multi-syllable gestures
        if nf >= 20 {
            let mut min_x = f32::INFINITY;
            let mut max_x = f32::NEG_INFINITY;
            let mut min_y = f32::INFINITY;
            let mut max_y = f32::NEG_INFINITY;
            for i in 0..nf {
                let fx = frames_buf[4 * i];
                let fy = frames_buf[4 * i + 1];
                min_x = min_x.min(fx);
                max_x = max_x.max(fx);
                min_y = min_y.min(fy);
                max_y = max_y.max(fy);
            }
            let mut kx_min = f32::INFINITY;
            let mut kx_max = f32::NEG_INFINITY;
            let mut ky_min = f32::INFINITY;
            let mut ky_max = f32::NEG_INFINITY;
            for k in 0..26 {
                kx_min = kx_min.min(layout.centers[k].0);
                kx_max = kx_max.max(layout.centers[k].0);
                ky_min = ky_min.min(layout.centers[k].1);
                ky_max = ky_max.max(layout.centers[k].1);
            }
            let kb_w = (kx_max - kx_min).max(1.0);
            let kb_h = (ky_max - ky_min).max(0.5);
            let x_span = max_x - min_x;
            let y_span = max_y - min_y;
            let plen = path_len;

            if x_span < 0.70 * kb_w && plen >= 1.85 * x_span.max(1.2) {
                let mut sum_x = 0.0f32;
                let mut sum_y = 0.0f32;
                for i in 0..n_raw {
                    sum_x += raw_arr[4 * i];
                    sum_y += raw_arr[4 * i + 1];
                }
                let mx_r = sum_x / (n_raw as f32);
                let my_r = sum_y / (n_raw as f32);
                let sx = ((0.86 * kb_w) / x_span.max(2.0)).clamp(1.18, 1.38);
                let sy = if y_span < 0.72 * kb_h {
                    (1.0 + 0.72 * (sx - 1.0)).min(1.32)
                } else {
                    1.04
                };
                let mut exp_raw = raw_arr.clone();
                let x_lo = kx_min - 0.30;
                let x_hi = kx_max + 0.30;
                let y_lo = ky_min - 0.30;
                let y_hi = ky_max + 0.30;
                for i in 0..n_raw {
                    let b = 4 * i;
                    exp_raw[b] = (mx_r + (raw_arr[b] - mx_r) * sx).clamp(x_lo, x_hi);
                    exp_raw[b + 1] = (my_r + (raw_arr[b + 1] - my_r) * sy).clamp(y_lo, y_hi);
                }
                let mut exp_frames = [0.0f32; 4 * 224];
                let mut exp_tap: c_int = 0;
                let mut exp_plen: c_float = 0.0;
                let t_exp = unsafe {
                    kb_swipe_ctc_resample(
                        exp_raw.as_ptr(),
                        n_raw as c_int,
                        keys_buf.as_ptr(),
                        26,
                        exp_frames.as_mut_ptr(),
                        224,
                        &mut exp_tap,
                        &mut exp_plen,
                    )
                };
                if t_exp > 0
                    && exp_tap == 0
                    && let Some(lp_pass1) = self.score_frames(paths, &exp_frames, t_exp as usize, &keys_buf)
                {
                    let deform_pen =
                        1.12 + 1.25 * ((sx - 1.0).max(0.0) as f64 + 0.4 * ((sy - 1.0).max(0.0) as f64));
                    let pass1 = Self::decode_ptrie_from_lp(
                        pt_ptr,
                        &lp_pass1,
                        t_exp as usize,
                        102,
                        12,
                        py_top_k,
                        deform_pen,
                    );
                    for cand in pass1 {
                        match best_by_text.get(&cand.text) {
                            Some(prev) if prev.cost <= cand.cost => {}
                            _ => {
                                best_by_text.insert(cand.text.clone(), cand);
                            }
                        }
                    }
                }
            }
        }

        let mut merged_py: Vec<DecodedCandidate> = best_by_text.into_values().collect();
        merged_py.sort_by(|a, b| {
            a.cost
                .partial_cmp(&b.cost)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.text.cmp(&b.text))
        });
        merged_py.truncate(py_top_k.max(1));
        (merged_py, en_cands)
    }

    pub fn decode_english_only(
        &mut self,
        paths: &KBPaths,
        trace: &Value,
        keys: &[Value],
        top_k: usize,
    ) -> Vec<DecodedCandidate> {
        if !self.sync_english_bundle(paths) {
            return Vec::new();
        }
        let Some(tp) = self.en_bundle_trie.as_ref().map(|t| t.ptr as *const c_void) else {
            return Vec::new();
        };
        let (canon_trace, canon_keys, _) = canonicalize_trace_and_keys(trace, keys);
        let Some(layout) = KeyLayout::from_payload(&canon_keys) else {
            return Vec::new();
        };
        let raw_arr = pack_unified_raw_points(&canon_trace, &layout);
        let n_raw = raw_arr.len() / 4;
        if n_raw < 2 {
            return Vec::new();
        }
        let keys_buf = layout.to_keys_buf();
        let mut frames_buf = [0.0f32; 4 * 224];
        let mut is_tap: c_int = 0;
        let mut path_len: c_float = 0.0;
        let t_frames = unsafe {
            kb_swipe_ctc_resample(
                raw_arr.as_ptr(),
                n_raw as c_int,
                keys_buf.as_ptr(),
                26,
                frames_buf.as_mut_ptr(),
                224,
                &mut is_tap,
                &mut path_len,
            )
        };
        if t_frames <= 0 || is_tap != 0 {
            return Vec::new();
        }
        let Some(lp) = self.score_frames(paths, &frames_buf, t_frames as usize, &keys_buf) else {
            return Vec::new();
        };
        Self::decode_en_trie_from_lp(tp, &lp, t_frames as usize, 72, top_k)
    }
}
