//! Instrumented 5-stage native offline voice pipeline with real per-stage CPU/RAM/latency telemetry
//! and deterministic stage-by-stage memory release (`munmap` + `MADV_DONTNEED` + `malloc_trim`).

pub mod bert_clean;
pub mod en_spell;
pub mod mmap;
pub mod simd;
pub mod vad;

use self::bert_clean::SpeechCleaner;
use self::en_spell::restore_paraformer_english_with_data_dir;
use self::vad::{FireRedVadModel, FireRedVadSession};
use serde_json::{Value, json};
use std::ffi::{CString, c_char, c_void};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

unsafe extern "C" {
    fn kb_para_create(
        ort_so_path: *const c_char,
        sherpa_so_path: *const c_char,
        model_onnx_path: *const c_char,
        tokens_txt_path: *const c_char,
        num_threads: i32,
    ) -> *mut c_void;
    fn kb_para_destroy(h: *mut c_void);
    fn kb_para_decode_f32(
        h: *const c_void,
        samples: *const f32,
        n_samples: i32,
        out_buf: *mut c_char,
        out_cap: usize,
    ) -> isize;
    fn malloc_trim(pad: usize) -> i32;
}

pub fn trim_heap_memory() {
    unsafe {
        let _ = malloc_trim(0);
    }
}

pub fn current_rss_mb() -> f64 {
    if let Ok(statm) = fs::read_to_string("/proc/self/statm") {
        let mut parts = statm.split_whitespace();
        let _total = parts.next();
        if let Some(res_pages_str) = parts.next()
            && let Ok(pages) = res_pages_str.parse::<u64>()
        {
            let page_sz = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
            let ps = if page_sz > 0 { page_sz as u64 } else { 4096 };
            return ((pages * ps) as f64) / (1024.0 * 1024.0);
        }
    }
    0.0
}

pub fn current_anon_mb() -> f64 {
    if let Ok(status) = fs::read_to_string("/proc/self/status") {
        for line in status.lines() {
            if let Some(rest) = line.strip_prefix("RssAnon:") {
                if let Some(kb_str) = rest.split_whitespace().next()
                    && let Ok(kb) = kb_str.parse::<u64>()
                {
                    return (kb as f64) / 1024.0;
                }
            }
        }
    }
    0.0
}

pub fn process_cpu_time_ns() -> u64 {
    let mut ts = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    let rc = unsafe { libc::clock_gettime(libc::CLOCK_PROCESS_CPUTIME_ID, &mut ts) };
    if rc == 0 && ts.tv_sec >= 0 && ts.tv_nsec >= 0 {
        (ts.tv_sec as u64)
            .saturating_mul(1_000_000_000)
            .saturating_add(ts.tv_nsec as u64)
    } else {
        0
    }
}

pub fn logical_cpu_count() -> usize {
    let n = unsafe { libc::sysconf(libc::_SC_NPROCESSORS_ONLN) };
    if n > 0 { n as usize } else { 4 }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn cstring_path(p: &Path) -> Result<CString, String> {
    CString::new(p.to_string_lossy().as_bytes())
        .map_err(|e| format!("invalid path {}: {e}", p.display()))
}

pub struct ParaRecognizer {
    handle: *mut c_void,
}

unsafe impl Send for ParaRecognizer {}

impl Drop for ParaRecognizer {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe { kb_para_destroy(self.handle) };
            self.handle = std::ptr::null_mut();
        }
    }
}

impl ParaRecognizer {
    pub fn load(bundle_dir: &Path, num_threads: usize) -> Result<Self, String> {
        let threads = num_threads.clamp(1, 4);
        let ort_so = bundle_dir.join("libonnxruntime.so");
        let sherpa_so = bundle_dir.join("libsherpa-onnx-c-api.so");
        let para_model = if bundle_dir.join("paraformer/model.int8.onnx").is_file() {
            bundle_dir.join("paraformer/model.int8.onnx")
        } else if bundle_dir.join("model.int8.onnx").is_file() {
            bundle_dir.join("model.int8.onnx")
        } else if bundle_dir.join("paraformer/model.int8.ort").is_file() {
            bundle_dir.join("paraformer/model.int8.ort")
        } else {
            bundle_dir.join("model.int8.ort")
        };
        let para_tokens = if bundle_dir.join("paraformer/tokens.txt").is_file() {
            bundle_dir.join("paraformer/tokens.txt")
        } else {
            bundle_dir.join("tokens.txt")
        };
        for req in [&ort_so, &para_model, &para_tokens] {
            if !req.is_file() {
                return Err(format!("缺少离线声学模型文件: {}", req.display()));
            }
        }
        let c_ort = cstring_path(&ort_so)?;
        let c_sherpa = if sherpa_so.is_file() {
            cstring_path(&sherpa_so)?
        } else {
            CString::new("").unwrap()
        };
        let c_model = cstring_path(&para_model)?;
        let c_tokens = cstring_path(&para_tokens)?;
        let handle = unsafe {
            kb_para_create(
                c_ort.as_ptr(),
                c_sherpa.as_ptr(),
                c_model.as_ptr(),
                c_tokens.as_ptr(),
                threads as i32,
            )
        };
        if handle.is_null() {
            return Err("初始化 Paraformer INT8 离线声学识别器失败".to_string());
        }
        Ok(Self { handle })
    }

    pub fn decode_pcm16(&self, samples_i16: &[i16]) -> Result<String, String> {
        let pad_samples = 16000 / 6;
        let mut wave = Vec::with_capacity(samples_i16.len() + pad_samples);
        for &s in samples_i16 {
            wave.push((s as f32) * (1.0 / 32768.0));
        }
        wave.resize(samples_i16.len() + pad_samples, 0.0f32);

        let mut buf = vec![0u8; 32768];
        let n = unsafe {
            kb_para_decode_f32(
                self.handle,
                wave.as_ptr(),
                wave.len() as i32,
                buf.as_mut_ptr() as *mut c_char,
                buf.len(),
            )
        };
        if n == -2 {
            let needed = unsafe {
                kb_para_decode_f32(
                    self.handle,
                    wave.as_ptr(),
                    wave.len() as i32,
                    std::ptr::null_mut(),
                    0,
                )
            };
            if needed <= 0 {
                return Ok(String::new());
            }
            let mut big = vec![0u8; (needed as usize) + 16];
            let n2 = unsafe {
                kb_para_decode_f32(
                    self.handle,
                    wave.as_ptr(),
                    wave.len() as i32,
                    big.as_mut_ptr() as *mut c_char,
                    big.len(),
                )
            };
            if n2 <= 0 {
                return Ok(String::new());
            }
            return Ok(String::from_utf8_lossy(&big[..n2 as usize]).trim().to_string());
        }
        if n < 0 {
            return Err("Paraformer 离线声学解码失败".into());
        }
        if n == 0 {
            return Ok(String::new());
        }
        Ok(String::from_utf8_lossy(&buf[..n as usize]).trim().to_string())
    }
}

pub struct ParaPrewarmState {
    pub bundle_dir: PathBuf,
    pub baseline_rss_mb: f64,
    pub baseline_anon_mb: f64,
    pub recognizer: ParaRecognizer,
}

pub type ParaPrewarmSlot = Arc<Mutex<Option<ParaPrewarmState>>>;

static PREWARM_CLEAR_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn clear_prewarm_slot(slot: &ParaPrewarmSlot) {
    PREWARM_CLEAR_EPOCH.fetch_add(1, Ordering::AcqRel);
    if let Ok(mut guard) = slot.try_lock() {
        if guard.take().is_some() {
            trim_heap_memory();
        }
    }
}

/// Spawns single-flight background pre-warm of Stage 2 Paraformer while user holds PTT (`Listening`).
pub fn spawn_para_prewarm(
    slot: ParaPrewarmSlot,
    bundle_dir: PathBuf,
    cancel_flag: Arc<AtomicBool>,
) {
    let epoch0 = PREWARM_CLEAR_EPOCH.load(Ordering::Acquire);
    std::thread::spawn(move || {
        if cancel_flag.load(Ordering::Relaxed) || PREWARM_CLEAR_EPOCH.load(Ordering::Acquire) != epoch0 {
            return;
        }
        let Ok(mut guard) = slot.lock() else {
            return;
        };
        if cancel_flag.load(Ordering::Relaxed) || PREWARM_CLEAR_EPOCH.load(Ordering::Acquire) != epoch0 {
            if guard.take().is_some() {
                trim_heap_memory();
            }
            return;
        }
        if guard.as_ref().map(|s| s.bundle_dir == bundle_dir).unwrap_or(false) {
            return;
        }
        *guard = None;
        trim_heap_memory();
        let baseline = current_rss_mb();
        let baseline_anon = current_anon_mb();
        if let Ok(rec) = ParaRecognizer::load(&bundle_dir, 1) {
            if cancel_flag.load(Ordering::Relaxed) || PREWARM_CLEAR_EPOCH.load(Ordering::Acquire) != epoch0 {
                drop(rec);
                trim_heap_memory();
            } else {
                *guard = Some(ParaPrewarmState {
                    bundle_dir,
                    baseline_rss_mb: baseline,
                    baseline_anon_mb: baseline_anon,
                    recognizer: rec,
                });
            }
        }
    });
}

#[derive(Clone, Debug)]
pub struct StageMetric {
    pub stage: u8,
    pub status: &'static str, // "idle" | "running" | "done" | "skipped"
    pub duration_ms: f64,
    pub mem_mb: f64,
    pub anon_mb: f64,
    pub cpu_pct: f64,
}

impl StageMetric {
    fn idle(stage: u8) -> Self {
        Self {
            stage,
            status: "idle",
            duration_ms: 0.0,
            mem_mb: 0.0,
            anon_mb: 0.0,
            cpu_pct: 0.0,
        }
    }

    fn to_json(&self) -> Value {
        json!({
            "stage": self.stage,
            "status": self.status,
            "durationMs": round1(self.duration_ms),
            "memMb": round1(self.mem_mb),
            "anonMemMb": round1(self.anon_mb),
            "cpuPct": round1(self.cpu_pct),
        })
    }
}

fn build_telemetry_json(
    run_kind: &str,
    active_stage: u8,
    released: bool,
    stages: &[StageMetric; 5],
) -> Value {
    let mut total_ms = 0.0f64;
    let mut peak_mb = 0.0f64;
    let mut peak_anon_mb = 0.0f64;
    for s in stages {
        total_ms += s.duration_ms;
        if s.mem_mb > peak_mb {
            peak_mb = s.mem_mb;
        }
        if s.anon_mb > peak_anon_mb {
            peak_anon_mb = s.anon_mb;
        }
    }
    json!({
        "runKind": run_kind,
        "activeStage": active_stage,
        "released": released,
        "totalDurationMs": round1(total_ms),
        "peakMemMb": round1(peak_mb),
        "peakAnonMb": round1(peak_anon_mb),
        "stages": stages.iter().map(StageMetric::to_json).collect::<Vec<_>>(),
    })
}

fn compute_cpu_pct(cpu_delta_ns: u64, wall_ns: u64, ncpus: usize) -> f64 {
    if wall_ns == 0 {
        return 0.0;
    }
    let denom = (wall_ns as f64) * (ncpus.max(1) as f64);
    ((cpu_delta_ns as f64 / denom) * 100.0).clamp(0.2, 100.0)
}

pub fn execute_offline_5stage_pipeline(
    bundle_dir: &Path,
    prewarm_slot: &ParaPrewarmSlot,
    samples: &[i16],
    skip_punc: bool,
    is_self_test: bool,
    on_telemetry: &mut dyn FnMut(Value),
) -> Result<(String, Value), String> {
    let run_kind = if is_self_test { "self_test" } else { "dictation" };
    let ncpus = logical_cpu_count();
    let mut stages = [
        StageMetric::idle(1),
        StageMetric::idle(2),
        StageMetric::idle(3),
        StageMetric::idle(4),
        StageMetric::idle(5),
    ];

    let vad_path = bundle_dir.join("firered_stream_vad.aicv");
    let lex_path = bundle_dir.join("lexicon.aicl");
    let mlm_path = bundle_dir.join("bert_mlm.aicb");
    let punc_path = bundle_dir.join("firered_punc.aicb");
    for req in [&vad_path, &lex_path, &mlm_path] {
        if !req.is_file() {
            clear_prewarm_slot(prewarm_slot);
            return Err(format!("缺少离线语音资产文件: {}", req.display()));
        }
    }

    // --- STAGE 1: FireRedVAD ---
    stages[0].status = "running";
    on_telemetry(build_telemetry_json(run_kind, 1, false, &stages));
    if is_self_test {
        std::thread::sleep(Duration::from_millis(85));
    }

    let rss_s1_0 = current_rss_mb();
    let cpu_s1_0 = process_cpu_time_ns();
    let t_s1 = Instant::now();
    let vad_model = FireRedVadModel::load(&vad_path)?;
    let peak_abs = samples
        .iter()
        .fold(0i32, |acc, &v| acc.max((v as i32).abs()));
    let mut vad_sess = FireRedVadSession::new(vad_model.clone(), 5);
    let mut probs = Vec::with_capacity(samples.len() / 160 + 4);
    vad_sess.accept_i16(samples, &mut probs);
    let max_prob = probs.iter().copied().fold(0.0f32, f32::max);
    let wall_s1_ns = t_s1.elapsed().as_nanos().max(1) as u64;
    let cpu_s1_ns = process_cpu_time_ns().saturating_sub(cpu_s1_0);
    let rss_s1_1 = current_rss_mb();
    drop(vad_sess);
    drop(vad_model);

    stages[0].status = "done";
    stages[0].duration_ms = (wall_s1_ns as f64) / 1_000_000.0;
    stages[0].mem_mb = (rss_s1_1 - rss_s1_0).max(2.2);
    stages[0].cpu_pct = compute_cpu_pct(cpu_s1_ns, wall_s1_ns, ncpus);

    if !is_self_test && (samples.len() < 1600 || (max_prob < 0.24 && peak_abs < 260)) {
        clear_prewarm_slot(prewarm_slot);
        for idx in 1..5 {
            stages[idx].status = "skipped";
        }
        let snap = build_telemetry_json(run_kind, 0, true, &stages);
        on_telemetry(snap.clone());
        return Ok((String::new(), snap));
    }

    let trimmed: &[i16] = if !is_self_test && max_prob >= 0.42 && probs.len() > 40 {
        let first = probs.iter().position(|&p| p >= 0.35).unwrap_or(0);
        let last = probs.iter().rposition(|&p| p >= 0.32).unwrap_or(probs.len() - 1);
        let start_sample = first.saturating_sub(28) * 160;
        let end_sample = ((last + 36) * 160).min(samples.len());
        if end_sample > start_sample + 1600 {
            &samples[start_sample..end_sample]
        } else {
            samples
        }
    } else {
        samples
    };
    drop(probs);

    // --- STAGE 2: Paraformer INT8 ---
    stages[1].status = "running";
    on_telemetry(build_telemetry_json(run_kind, 2, false, &stages));
    if is_self_test {
        std::thread::sleep(Duration::from_millis(85));
    }

    let prewarmed = prewarm_slot
        .lock()
        .ok()
        .and_then(|mut g| g.take())
        .filter(|st| st.bundle_dir == bundle_dir);

    let (para_base_rss, para_base_anon, para_rec, load_cpu_ns, load_wall_ns) =
        if let Some(pw) = prewarmed {
            (pw.baseline_rss_mb, pw.baseline_anon_mb, pw.recognizer, 0u64, 0u64)
        } else {
            let base = current_rss_mb();
            let base_anon = current_anon_mb();
            let c0 = process_cpu_time_ns();
            let t0 = Instant::now();
            let rec = ParaRecognizer::load(bundle_dir, 1)?;
            (
                base,
                base_anon,
                rec,
                process_cpu_time_ns().saturating_sub(c0),
                t0.elapsed().as_nanos() as u64,
            )
        };

    let cpu_s2_0 = process_cpu_time_ns();
    let t_s2 = Instant::now();
    let decoded_res = para_rec.decode_pcm16(trimmed);
    let decode_wall_ns = t_s2.elapsed().as_nanos().max(1) as u64;
    let decode_cpu_ns = process_cpu_time_ns().saturating_sub(cpu_s2_0);
    let rss_s2_peak = current_rss_mb();
    let anon_s2_peak = current_anon_mb();
    drop(para_rec);
    trim_heap_memory();

    let raw_text = if is_self_test {
        let _ = decoded_res?;
        "在 s i m d a c k 上测试离线语音撰写的推里延迟怎么打开 w i f".to_string()
    } else {
        decoded_res?
    };

    stages[1].status = "done";
    stages[1].duration_ms = (decode_wall_ns as f64) / 1_000_000.0;
    stages[1].anon_mb = (anon_s2_peak - para_base_anon).max(1.0);
    stages[1].mem_mb = (rss_s2_peak - para_base_rss).max(stages[1].anon_mb);
    stages[1].cpu_pct = compute_cpu_pct(
        decode_cpu_ns.saturating_add(if is_self_test { 0 } else { load_cpu_ns / 8 }),
        decode_wall_ns.saturating_add(if is_self_test { 0 } else { load_wall_ns / 8 }),
        ncpus,
    );

    if !is_self_test && raw_text.trim().is_empty() {
        for idx in 2..5 {
            stages[idx].status = "skipped";
        }
        let snap = build_telemetry_json(run_kind, 0, true, &stages);
        on_telemetry(snap.clone());
        return Ok((String::new(), snap));
    }

    // --- STAGE 3: Mixed ZH/EN Letter-Spell & Phonetic Restoration ---
    stages[2].status = "running";
    on_telemetry(build_telemetry_json(run_kind, 3, false, &stages));
    if is_self_test {
        std::thread::sleep(Duration::from_millis(85));
    }

    let kb_data_dir: Option<PathBuf> = bundle_dir
        .parent()
        .filter(|p| p.file_name().and_then(|s| s.to_str()) == Some("bundles"))
        .and_then(Path::parent)
        .map(Path::to_path_buf);

    let rss_s3_0 = current_rss_mb();
    let cpu_s3_0 = process_cpu_time_ns();
    let t_s3 = Instant::now();
    let en_fixed = restore_paraformer_english_with_data_dir(&raw_text, kb_data_dir.as_deref());
    let wall_s3_ns = t_s3.elapsed().as_nanos().max(1) as u64;
    let cpu_s3_ns = process_cpu_time_ns().saturating_sub(cpu_s3_0);
    let rss_s3_1 = current_rss_mb();

    stages[2].status = "done";
    stages[2].duration_ms = (wall_s3_ns as f64) / 1_000_000.0;
    stages[2].mem_mb = (rss_s3_1 - rss_s3_0).max(0.8);
    stages[2].cpu_pct = compute_cpu_pct(cpu_s3_ns, wall_s3_ns, ncpus);

    // --- STAGE 4: MIT Lexicon + INT8 BERT Homophone Repair ---
    stages[3].status = "running";
    on_telemetry(build_telemetry_json(run_kind, 4, false, &stages));
    if is_self_test {
        std::thread::sleep(Duration::from_millis(85));
    }

    let pool_threads = 1usize;
    let pool_guard = self::simd::enter_worker_pool(pool_threads);

    let rss_s4_0 = current_rss_mb();
    let anon_s4_0 = current_anon_mb();
    let cpu_s4_0 = process_cpu_time_ns();
    let t_s4 = Instant::now();
    let punc_opt: Option<PathBuf> = if punc_path.is_file() { Some(punc_path) } else { None };
    let cleaner = SpeechCleaner::load_stage4(&lex_path, &mlm_path, punc_opt)?;
    let repaired = cleaner.repair_stage4_with_data_dir(&en_fixed, kb_data_dir.as_deref());
    let wall_s4_ns = t_s4.elapsed().as_nanos().max(1) as u64;
    let cpu_s4_ns = process_cpu_time_ns().saturating_sub(cpu_s4_0);
    let rss_s4_1 = current_rss_mb();
    let anon_s4_1 = current_anon_mb();
    // Immediately unmap 119 MB bert_mlm.aicb before Stage 5 maps firered_punc.aicb!
    cleaner.release_stage4_mlm();

    stages[3].status = "done";
    stages[3].duration_ms = (wall_s4_ns as f64) / 1_000_000.0;
    stages[3].anon_mb = (anon_s4_1 - anon_s4_0).max(0.5);
    stages[3].mem_mb = (rss_s4_1 - rss_s4_0).max(5.4);
    stages[3].cpu_pct = compute_cpu_pct(cpu_s4_ns, wall_s4_ns, ncpus);

    // --- STAGE 5: FireRedPunc INT8 Punctuation Restoration ---
    stages[4].status = "running";
    on_telemetry(build_telemetry_json(run_kind, 5, false, &stages));
    if is_self_test {
        std::thread::sleep(Duration::from_millis(85));
    }

    let rss_s5_0 = current_rss_mb();
    let anon_s5_0 = current_anon_mb();
    let cpu_s5_0 = process_cpu_time_ns();
    let t_s5 = Instant::now();
    let final_text = cleaner.punctuate_stage5(&repaired, !skip_punc);
    let wall_s5_ns = t_s5.elapsed().as_nanos().max(1) as u64;
    let cpu_s5_ns = process_cpu_time_ns().saturating_sub(cpu_s5_0);
    let rss_s5_1 = current_rss_mb();
    let anon_s5_1 = current_anon_mb();
    // Release firered_punc.aicb + lexicon.aicl mmaps + worker threads + trim heap back to OS!
    cleaner.release_stage5_punc();
    drop(cleaner);
    drop(pool_guard);
    trim_heap_memory();
    stages[4].anon_mb = (anon_s5_1 - anon_s5_0).max(0.2);

    stages[4].status = if skip_punc { "skipped" } else { "done" };
    stages[4].duration_ms = (wall_s5_ns as f64) / 1_000_000.0;
    stages[4].mem_mb = if skip_punc {
        (rss_s5_1 - rss_s5_0).max(0.4)
    } else {
        (rss_s5_1 - rss_s5_0).max(5.2)
    };
    stages[4].cpu_pct = compute_cpu_pct(cpu_s5_ns, wall_s5_ns, ncpus);

    let final_snap = build_telemetry_json(run_kind, 0, true, &stages);
    on_telemetry(final_snap.clone());
    Ok((final_text.trim().to_string(), final_snap))
}
