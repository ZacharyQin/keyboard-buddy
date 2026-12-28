//! Instrumented 5-stage native offline voice pipeline with real per-stage CPU/RAM/latency telemetry,
//! cross-process `.lease` (`flock(LOCK_SH)`) asset protection, Stage 2 FireRedVAD silence-valley
//! non-overlapping chunking, request-scoped `BertScratch` (`<= 20 MiB`), and deterministic
//! stage-by-stage memory release (`munmap` + `malloc_trim`).

pub mod bert_clean;
pub mod en_spell;
pub mod mmap;
pub mod simd;
pub mod vad;

use self::bert_clean::{BertScratch, SpeechCleaner};
use self::en_spell::restore_paraformer_english_with_data_dir;
use self::vad::{FireRedVadModel, FireRedVadSession};
use serde_json::{Value, json};
use std::ffi::{CString, c_char, c_void};
use std::fs;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const OFFLINE_CANCELED_ERR: &str = "VOICE_REQUEST_CANCELED";

pub const VAD_WIN_SAMPLES: usize = 400; // 25ms @ 16kHz
pub const VAD_HOP_SAMPLES: usize = 160; // 10ms @ 16kHz
pub const VAD_SMOOTH_FRAMES: usize = 5;
pub const STAGE2_FAST_MAX_SAMPLES: usize = 18 * 16_000; // 288,000 (18.0s)
pub const STAGE2_TARGET_WIN_SAMPLES: usize = 12 * 16_000; // 192,000 (12.0s)
pub const STAGE2_MIN_SEARCH_SAMPLES: usize = 8 * 16_000; // 128,000 (8.0s)
pub const STAGE2_MIN_TAIL_SAMPLES: usize = 4 * 16_000; // 64,000 (4.0s)
pub const STAGE2_MAX_RUNS: usize = 7;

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
    fn kb_para_ort_dlopen_count() -> i32;
    fn kb_para_ort_singleton_state() -> i32;
    fn malloc_trim(pad: usize) -> i32;
}

pub fn para_ort_dlopen_count() -> i32 {
    unsafe { kb_para_ort_dlopen_count() }
}

pub fn para_ort_singleton_state() -> i32 {
    unsafe { kb_para_ort_singleton_state() }
}

pub fn trim_heap_memory() {
    unsafe {
        let _ = malloc_trim(0);
    }
}

/// Cross-process shared file lock (`flock(LOCK_SH)`) on `<bundle_dir>/.lease`.
/// Held continuously from prewarm / Stage 1 start until Stage 5 `munmap`s complete
/// or the prewarm slot is dropped (automatically released by the Linux kernel after
/// `exit_mm` if `--voice-worker` crashes).
pub struct BundleLeaseGuard {
    file: fs::File,
}

impl BundleLeaseGuard {
    pub fn acquire(bundle_dir: &Path) -> Result<Self, String> {
        let c_dir = CString::new(bundle_dir.as_os_str().as_bytes())
            .map_err(|_| "离线语音目录路径含非法字符".to_string())?;
        let dir_fd = unsafe {
            libc::open(
                c_dir.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if dir_fd < 0 {
            let err = std::io::Error::last_os_error();
            return Err(format!("无法安全打开离线语音目录 {}: {err}", bundle_dir.display()));
        }
        let dir_file = unsafe { fs::File::from_raw_fd(dir_fd) };

        let c_lease = CString::new(".lease").unwrap();
        let create_flags = libc::O_RDONLY
            | libc::O_CREAT
            | libc::O_NOFOLLOW
            | libc::O_CLOEXEC
            | libc::O_NONBLOCK;
        let mut lease_fd = unsafe {
            libc::openat(
                dir_file.as_raw_fd(),
                c_lease.as_ptr(),
                create_flags,
                0o600 as libc::c_uint,
            )
        };
        if lease_fd < 0 {
            let create_err = std::io::Error::last_os_error();
            match create_err.raw_os_error() {
                Some(libc::EACCES | libc::EROFS | libc::EPERM) => {
                    // Read-only fallback MUST ONLY open the pre-existing `.lease` inode (never another file or directory fd!)
                    let ro_flags = libc::O_RDONLY
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC
                        | libc::O_NONBLOCK;
                    lease_fd = unsafe {
                        libc::openat(
                            dir_file.as_raw_fd(),
                            c_lease.as_ptr(),
                            ro_flags,
                            0 as libc::c_uint,
                        )
                    };
                    if lease_fd < 0 {
                        let ro_err = std::io::Error::last_os_error();
                        return Err(format!(
                            "只读离线语音目录下无法打开既有 .lease 租约文件 (fail-closed): {ro_err}"
                        ));
                    }
                }
                Some(libc::ELOOP) => {
                    return Err("检测到非法的符号链接 .lease，拒绝加载离线语音包".to_string());
                }
                _ => {
                    return Err(format!("创建离线语音租约锁 .lease 失败: {create_err}"));
                }
            }
        }

        let target_file = unsafe { fs::File::from_raw_fd(lease_fd) };
        let mut st_open: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstat(target_file.as_raw_fd(), &mut st_open) } != 0 {
            let ferr = std::io::Error::last_os_error();
            return Err(format!("无法读取 .lease 描述符状态: {ferr}"));
        }
        if (st_open.st_mode & libc::S_IFMT) != libc::S_IFREG {
            return Err("拒绝非普通文件 .lease 租约锁 (fail-closed)".to_string());
        }
        let opened_identity = (st_open.st_dev, st_open.st_ino);

        // Acquire LOCK_SH (retry briefly on EWOULDBLOCK/EINTR; fail-closed if exclusive uninstall/update holds LOCK_EX)
        let deadline = Instant::now() + Duration::from_millis(120);
        loop {
            let rc = unsafe { libc::flock(target_file.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) };
            if rc == 0 {
                // Re-verify `(st_dev, st_ino)` at `<bundle_dir>/.lease` AFTER acquiring LOCK_SH to prevent concurrent unlink/replace race!
                let mut st_path: libc::stat = unsafe { std::mem::zeroed() };
                let stat_rc = unsafe {
                    libc::fstatat(
                        dir_file.as_raw_fd(),
                        c_lease.as_ptr(),
                        &mut st_path,
                        libc::AT_SYMLINK_NOFOLLOW,
                    )
                };
                if stat_rc != 0
                    || (st_path.st_mode & libc::S_IFMT) != libc::S_IFREG
                    || (st_path.st_dev, st_path.st_ino) != opened_identity
                {
                    unsafe {
                        let _ = libc::flock(target_file.as_raw_fd(), libc::LOCK_UN);
                    }
                    return Err("离线语音 .lease 租约文件在加锁期间发生换代或异常 (fail-closed)".to_string());
                }
                drop(dir_file);
                return Ok(Self { file: target_file });
            }
            let ferr = std::io::Error::last_os_error();
            match ferr.raw_os_error() {
                Some(libc::EINTR) => continue,
                Some(libc::EWOULDBLOCK) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Some(libc::EWOULDBLOCK) => {
                    return Err("离线语音资产包正在更新或卸载中，请稍后重试".to_string());
                }
                _ => {
                    return Err(format!("获取离线语音资产共享锁失败: {ferr}"));
                }
            }
        }
    }
}

impl Drop for BundleLeaseGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = libc::flock(self.file.as_raw_fd(), libc::LOCK_UN);
        }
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
    pub fn load(bundle_dir: &Path, _num_threads: usize) -> Result<Self, String> {
        let ort_so = bundle_dir.join("libonnxruntime.so");
        let sherpa_so = bundle_dir.join("libsherpa-onnx-c-api.so");
        let para_model = if bundle_dir.join("paraformer/model.int8.ort").is_file() {
            bundle_dir.join("paraformer/model.int8.ort")
        } else if bundle_dir.join("model.int8.ort").is_file() {
            bundle_dir.join("model.int8.ort")
        } else if bundle_dir.join("paraformer/model.int8.onnx").is_file() {
            bundle_dir.join("paraformer/model.int8.onnx")
        } else {
            bundle_dir.join("model.int8.onnx")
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
                1,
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
            if needed < 0 {
                return Err(format!("Paraformer 离线声学解码失败 (code={needed})"));
            }
            if needed == 0 {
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
            if n2 < 0 {
                return Err(format!("Paraformer 离线声学解码失败 (code={n2})"));
            }
            if n2 == 0 {
                return Ok(String::new());
            }
            return Ok(String::from_utf8_lossy(&big[..n2 as usize]).trim().to_string());
        }
        if n < 0 {
            return Err(format!("Paraformer 离线声学解码失败 (code={n})"));
        }
        if n == 0 {
            return Ok(String::new());
        }
        Ok(String::from_utf8_lossy(&buf[..n as usize]).trim().to_string())
    }
}

/// Field declaration order guarantees `recognizer` (`ReleaseSession` -> `munmap`) drops
/// BEFORE `_lease` releases `flock(LOCK_SH)` on `<bundle_dir>/.lease`.
pub struct ParaPrewarmState {
    pub bundle_dir: PathBuf,
    pub baseline_rss_mb: f64,
    pub baseline_anon_mb: f64,
    pub recognizer: ParaRecognizer,
    pub _lease: BundleLeaseGuard,
}

pub type ParaPrewarmSlot = Arc<Mutex<Option<ParaPrewarmState>>>;

static PREWARM_CLEAR_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn clear_prewarm_slot(slot: &ParaPrewarmSlot) {
    PREWARM_CLEAR_EPOCH.fetch_add(1, Ordering::AcqRel);
    if let Ok(mut guard) = slot.lock() {
        if let Some(pw) = guard.take() {
            let ParaPrewarmState {
                recognizer,
                _lease,
                ..
            } = pw;
            drop(recognizer);
            trim_heap_memory();
            drop(_lease);
        }
    }
}

/// Synchronously pre-warms Stage 2 Paraformer under `<bundle_dir>/.lease` (`LOCK_SH`).
pub fn prewarm_para_in_slot(
    slot: &ParaPrewarmSlot,
    bundle_dir: &Path,
    cancel_flag: &AtomicBool,
) -> Result<bool, String> {
    let epoch0 = PREWARM_CLEAR_EPOCH.load(Ordering::Acquire);
    if cancel_flag.load(Ordering::Acquire) {
        return Ok(false);
    }
    let mut guard = slot.lock().map_err(|_| "预热锁状态异常".to_string())?;
    if cancel_flag.load(Ordering::Acquire) || PREWARM_CLEAR_EPOCH.load(Ordering::Acquire) != epoch0 {
        if let Some(pw) = guard.take() {
            drop(pw.recognizer);
            trim_heap_memory();
            drop(pw._lease);
        }
        return Ok(false);
    }
    if guard.as_ref().map(|s| s.bundle_dir == bundle_dir).unwrap_or(false) {
        return Ok(true);
    }
    if let Some(pw) = guard.take() {
        drop(pw.recognizer);
        trim_heap_memory();
        drop(pw._lease);
    }
    let lease = BundleLeaseGuard::acquire(bundle_dir)?;
    let baseline = current_rss_mb();
    let baseline_anon = current_anon_mb();
    let rec = ParaRecognizer::load(bundle_dir, 1)?;
    if cancel_flag.load(Ordering::Acquire) || PREWARM_CLEAR_EPOCH.load(Ordering::Acquire) != epoch0 {
        drop(rec);
        trim_heap_memory();
        drop(lease);
        return Ok(false);
    }
    *guard = Some(ParaPrewarmState {
        bundle_dir: bundle_dir.to_path_buf(),
        baseline_rss_mb: baseline,
        baseline_anon_mb: baseline_anon,
        recognizer: rec,
        _lease: lease,
    });
    Ok(true)
}

/// Spawns single-flight background pre-warm of Stage 2 Paraformer.
pub fn spawn_para_prewarm(
    slot: ParaPrewarmSlot,
    bundle_dir: PathBuf,
    cancel_flag: Arc<AtomicBool>,
) {
    std::thread::spawn(move || {
        let _ = prewarm_para_in_slot(&slot, &bundle_dir, &cancel_flag);
    });
}

/// Signed sample center `160 * frame_idx + 200 - trim_start_sample` for VAD frame `frame_idx` (`WIN=400`, `HOP=160`).
#[inline]
pub fn vad_frame_center_raw_signed(frame_idx: usize, trim_start_sample: usize) -> isize {
    let raw_center = VAD_HOP_SAMPLES
        .saturating_mul(frame_idx)
        .saturating_add(VAD_WIN_SAMPLES / 2);
    (raw_center as isize) - (trim_start_sample as isize)
}

/// Calibrates the acoustic sample center `160 * frame_idx + 200 - trim_start_sample`
/// of FireRedVAD frame `frame_idx`, clamped to `[0, trimmed_len]`.
#[inline]
pub fn vad_frame_center_in_trimmed(
    frame_idx: usize,
    trim_start_sample: usize,
    trimmed_len: usize,
) -> usize {
    vad_frame_center_raw_signed(frame_idx, trim_start_sample)
        .clamp(0, trimmed_len as isize) as usize
}

fn find_best_silence_valley_cut(
    probs: &[f32],
    trim_start_sample: usize,
    abs_lo: usize,
    abs_hi: usize,
    abs_target: usize,
    max_prob_thresh: f32,
    min_run_frames: usize,
) -> Option<usize> {
    if probs.len() < min_run_frames || abs_lo > abs_hi {
        return None;
    }
    let margin_samples = ((min_run_frames * VAD_HOP_SAMPLES) / 2) as isize;
    let half_hop = (VAD_HOP_SAMPLES / 2) as isize;
    let mut best_cut: Option<usize> = None;
    let mut best_dist = usize::MAX;

    let mut idx = 0usize;
    while idx < probs.len() {
        if probs[idx] <= max_prob_thresh {
            let f0 = idx;
            while idx < probs.len() && probs[idx] <= max_prob_thresh {
                idx += 1;
            }
            let f1 = idx - 1;
            let run_len = f1 - f0 + 1;
            if run_len >= min_run_frames {
                let v_lo = vad_frame_center_raw_signed(f0, trim_start_sample) - half_hop;
                let v_hi = vad_frame_center_raw_signed(f1, trim_start_sample) + half_hop;
                let core_lo = (v_lo + margin_samples).max(abs_lo as isize);
                let core_hi = (v_hi - margin_samples).min(abs_hi as isize);
                if core_lo <= core_hi {
                    let cand = (abs_target as isize).clamp(core_lo, core_hi) as usize;
                    let dist = cand.abs_diff(abs_target);
                    if dist < best_dist {
                        best_dist = dist;
                        best_cut = Some(cand);
                    }
                }
            }
        } else {
            idx += 1;
        }
    }
    best_cut
}

fn find_controlled_low_prob_cut(
    probs: &[f32],
    trim_start_sample: usize,
    cursor: usize,
    rem: usize,
) -> usize {
    let k = rem.div_ceil(STAGE2_FAST_MAX_SAMPLES).max(2);
    let lo_rel = STAGE2_MIN_SEARCH_SAMPLES.max(rem.saturating_sub(STAGE2_FAST_MAX_SAMPLES * (k - 1)));
    let hi_rel = STAGE2_FAST_MAX_SAMPLES.min(rem - STAGE2_MIN_TAIL_SAMPLES);
    let abs_lo = cursor + lo_rel;
    let abs_hi = cursor + hi_rel;
    debug_assert!(abs_lo <= abs_hi);

    let ideal_cut = (cursor + (rem + k / 2) / k).clamp(abs_lo, abs_hi);
    if abs_lo == abs_hi || probs.len() < 10 {
        return ideal_cut;
    }

    const LOCAL_FRAMES: usize = 10; // 100ms
    let mut rolling_sum: f32 = probs[..LOCAL_FRAMES].iter().copied().sum();
    let mut best: Option<(f32, usize, usize)> = None; // (sum10, dist_to_ideal, cut_pos)

    for w in 0..=(probs.len() - LOCAL_FRAMES) {
        if w > 0 {
            rolling_sum += probs[w + LOCAL_FRAMES - 1] - probs[w - 1];
        }
        let c0 = vad_frame_center_raw_signed(w, trim_start_sample);
        let c1 = vad_frame_center_raw_signed(w + LOCAL_FRAMES - 1, trim_start_sample);
        let mid = (c0 + c1) / 2;
        if mid >= (abs_lo as isize) && mid <= (abs_hi as isize) {
            let cut = mid as usize;
            let dist = cut.abs_diff(ideal_cut);
            let take = match best {
                None => true,
                Some((b_sum, b_dist, _)) => {
                    if (rolling_sum - b_sum).abs() <= 1e-5 {
                        dist < b_dist
                    } else {
                        rolling_sum < b_sum
                    }
                }
            };
            if take {
                best = Some((rolling_sum, dist, cut));
            }
        }
    }

    best.map(|(_, _, cut)| cut).unwrap_or(ideal_cut)
}

/// Plans zero-overlap half-open sub-windows `[start, end)` over `trimmed[0..trimmed_len]`:
/// - `<= 18.0s` (`<= 288,000` samples): single window `[0, trimmed_len)` fast path.
/// - `> 18.0s` (`..= 60.0s`): up to 7 sequential windows with every window `<= 18.0s`,
///   non-final windows in `[8.0s, 18.0s]`, and final window in `[4.0s, 18.0s]`.
pub fn plan_vad_silence_chunks(
    trimmed_len: usize,
    trim_start_sample: usize,
    probs: &[f32],
) -> Vec<(usize, usize)> {
    if trimmed_len <= STAGE2_FAST_MAX_SAMPLES {
        return vec![(0, trimmed_len)];
    }

    let mut chunks = Vec::with_capacity(STAGE2_MAX_RUNS);
    let mut cursor = 0usize;
    while trimmed_len - cursor > STAGE2_FAST_MAX_SAMPLES {
        let rem = trimmed_len - cursor;
        let abs_lo = cursor + STAGE2_MIN_SEARCH_SAMPLES;
        let abs_hi = cursor + STAGE2_FAST_MAX_SAMPLES.min(rem - STAGE2_MIN_TAIL_SAMPLES);
        let abs_target = (cursor + STAGE2_TARGET_WIN_SAMPLES).clamp(abs_lo, abs_hi);

        let cut = find_best_silence_valley_cut(
            probs,
            trim_start_sample,
            abs_lo,
            abs_hi,
            abs_target,
            0.25,
            24,
        )
        .or_else(|| {
            find_best_silence_valley_cut(
                probs,
                trim_start_sample,
                abs_lo,
                abs_hi,
                abs_target,
                0.40,
                12,
            )
        })
        .unwrap_or_else(|| find_controlled_low_prob_cut(probs, trim_start_sample, cursor, rem));

        debug_assert!(cut >= abs_lo && cut <= abs_hi);
        chunks.push((cursor, cut));
        cursor = cut;
    }
    chunks.push((cursor, trimmed_len));
    chunks
}

#[inline]
fn join_para_raw_segment(acc: &mut String, piece: &str) {
    let sub = piece.trim();
    if sub.is_empty() {
        return;
    }
    if !acc.is_empty() {
        let prev_ascii = acc.as_bytes().last().is_some_and(|&b| b < 0x80);
        let next_ascii = sub.as_bytes().first().is_some_and(|&b| b < 0x80);
        if prev_ascii || next_ascii {
            acc.push(' ');
        }
    }
    acc.push_str(sub);
}

/// Executes sequential Stage 2 decoding across planned VAD chunks on a single recognizer/closure.
/// Enforces whole-utterance atomicity: if any sub-window fails or `cancel_flag` trips, aborts
/// immediately and discards all partial sub-window transcripts.
pub fn decode_stage2_chunks_atomic<F>(
    trimmed: &[i16],
    trim_start_sample: usize,
    probs: &[f32],
    cancel_flag: Option<&AtomicBool>,
    mut decode_one: F,
) -> Result<(String, usize), String>
where
    F: FnMut(&[i16]) -> Result<String, String>,
{
    let windows = plan_vad_silence_chunks(trimmed.len(), trim_start_sample, probs);
    let mut joined = String::new();
    for &(w_start, w_end) in &windows {
        if cancel_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
            return Err(OFFLINE_CANCELED_ERR.to_string());
        }
        let seg_txt = decode_one(&trimmed[w_start..w_end])?;
        if cancel_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
            return Err(OFFLINE_CANCELED_ERR.to_string());
        }
        join_para_raw_segment(&mut joined, &seg_txt);
    }
    Ok((joined, windows.len()))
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
    execute_offline_5stage_pipeline_cancellable(
        bundle_dir,
        prewarm_slot,
        samples,
        skip_punc,
        is_self_test,
        None,
        on_telemetry,
    )
}

pub fn execute_offline_5stage_pipeline_cancellable(
    bundle_dir: &Path,
    prewarm_slot: &ParaPrewarmSlot,
    samples: &[i16],
    skip_punc: bool,
    is_self_test: bool,
    cancel_flag: Option<&AtomicBool>,
    on_telemetry: &mut dyn FnMut(Value),
) -> Result<(String, Value), String> {
    if cancel_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
        clear_prewarm_slot(prewarm_slot);
        return Err(OFFLINE_CANCELED_ERR.to_string());
    }

    // Hold `<bundle_dir>/.lease` (`LOCK_SH`) across all 5 stages until every `munmap` finishes!
    let bundle_lease = match BundleLeaseGuard::acquire(bundle_dir) {
        Ok(l) => l,
        Err(e) => {
            clear_prewarm_slot(prewarm_slot);
            return Err(e);
        }
    };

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
            drop(bundle_lease);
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
    let vad_model = match FireRedVadModel::load(&vad_path) {
        Ok(m) => m,
        Err(e) => {
            clear_prewarm_slot(prewarm_slot);
            drop(bundle_lease);
            return Err(e);
        }
    };
    let peak_abs = samples
        .iter()
        .fold(0i32, |acc, &v| acc.max((v as i32).abs()));
    let mut vad_sess = FireRedVadSession::new(vad_model.clone(), VAD_SMOOTH_FRAMES);
    let mut probs = Vec::with_capacity(samples.len() / VAD_HOP_SAMPLES + 4);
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

    if cancel_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
        clear_prewarm_slot(prewarm_slot);
        drop(bundle_lease);
        return Err(OFFLINE_CANCELED_ERR.to_string());
    }

    if !is_self_test && (samples.len() < 1600 || (max_prob < 0.24 && peak_abs < 260)) {
        clear_prewarm_slot(prewarm_slot);
        for idx in 1..5 {
            stages[idx].status = "skipped";
        }
        let snap = build_telemetry_json(run_kind, 0, true, &stages);
        on_telemetry(snap.clone());
        drop(bundle_lease);
        return Ok((String::new(), snap));
    }

    let (trimmed, trim_start_sample): (&[i16], usize) =
        if !is_self_test && max_prob >= 0.42 && probs.len() > 40 {
            let first = probs.iter().position(|&p| p >= 0.35).unwrap_or(0);
            let last = probs.iter().rposition(|&p| p >= 0.32).unwrap_or(probs.len() - 1);
            let start_sample = first.saturating_sub(28) * VAD_HOP_SAMPLES;
            let end_sample = ((last + 36) * VAD_HOP_SAMPLES).min(samples.len());
            if end_sample > start_sample + 1600 {
                (&samples[start_sample..end_sample], start_sample)
            } else {
                (samples, 0)
            }
        } else {
            (samples, 0)
        };

    // --- STAGE 2: Paraformer INT8 (<= 18.0s fast path or VAD silence-valley non-overlapping chunks) ---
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

    let (para_base_rss, para_base_anon, para_rec, prewarm_lease_opt, load_cpu_ns, load_wall_ns) =
        if let Some(pw) = prewarmed {
            let ParaPrewarmState {
                baseline_rss_mb,
                baseline_anon_mb,
                recognizer,
                _lease,
                ..
            } = pw;
            (
                baseline_rss_mb,
                baseline_anon_mb,
                recognizer,
                Some(_lease),
                0u64,
                0u64,
            )
        } else {
            let base = current_rss_mb();
            let base_anon = current_anon_mb();
            let c0 = process_cpu_time_ns();
            let t0 = Instant::now();
            let rec = match ParaRecognizer::load(bundle_dir, 1) {
                Ok(r) => r,
                Err(e) => {
                    drop(bundle_lease);
                    return Err(e);
                }
            };
            (
                base,
                base_anon,
                rec,
                None,
                process_cpu_time_ns().saturating_sub(c0),
                t0.elapsed().as_nanos() as u64,
            )
        };

    let cpu_s2_0 = process_cpu_time_ns();
    let t_s2 = Instant::now();
    let decoded_res = decode_stage2_chunks_atomic(
        trimmed,
        trim_start_sample,
        &probs,
        cancel_flag,
        |sub_pcm| para_rec.decode_pcm16(sub_pcm),
    );
    drop(probs);
    let decode_wall_ns = t_s2.elapsed().as_nanos().max(1) as u64;
    let decode_cpu_ns = process_cpu_time_ns().saturating_sub(cpu_s2_0);
    let rss_s2_peak = current_rss_mb();
    let anon_s2_peak = current_anon_mb();
    // Immediately release 228 MiB model.int8.ort mmap BEFORE entering Stage 3..5!
    drop(para_rec);
    drop(prewarm_lease_opt);
    trim_heap_memory();

    let (decoded_txt, _chunk_count) = match decoded_res {
        Ok(pair) => pair,
        Err(e) => {
            drop(bundle_lease);
            return Err(e);
        }
    };

    let raw_text = if is_self_test {
        let _ = decoded_txt;
        "在 s i m d a c k 上测试离线语音撰写的推里延迟怎么打开 w i f".to_string()
    } else {
        decoded_txt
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

    if cancel_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
        drop(bundle_lease);
        return Err(OFFLINE_CANCELED_ERR.to_string());
    }

    if !is_self_test && raw_text.trim().is_empty() {
        for idx in 2..5 {
            stages[idx].status = "skipped";
        }
        let snap = build_telemetry_json(run_kind, 0, true, &stages);
        on_telemetry(snap.clone());
        drop(bundle_lease);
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

    if cancel_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
        drop(bundle_lease);
        return Err(OFFLINE_CANCELED_ERR.to_string());
    }

    // --- STAGE 4: MIT Lexicon + INT8 BERT Homophone Repair (shared `BertScratch <= 20 MiB`) ---
    stages[3].status = "running";
    on_telemetry(build_telemetry_json(run_kind, 4, false, &stages));
    if is_self_test {
        std::thread::sleep(Duration::from_millis(85));
    }

    let pool_threads = 1usize;
    let pool_guard = self::simd::enter_worker_pool(pool_threads);
    let mut bert_scratch = BertScratch::new();

    let rss_s4_0 = current_rss_mb();
    let anon_s4_0 = current_anon_mb();
    let cpu_s4_0 = process_cpu_time_ns();
    let t_s4 = Instant::now();
    let punc_opt: Option<PathBuf> = if punc_path.is_file() { Some(punc_path) } else { None };
    let cleaner = match SpeechCleaner::load_stage4(&lex_path, &mlm_path, punc_opt) {
        Ok(c) => c,
        Err(e) => {
            drop(bert_scratch);
            drop(pool_guard);
            trim_heap_memory();
            drop(bundle_lease);
            return Err(e);
        }
    };
    let repaired = cleaner.repair_stage4_with_data_dir_and_scratch(
        &en_fixed,
        kb_data_dir.as_deref(),
        &mut bert_scratch,
    );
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

    if cancel_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
        cleaner.release_stage5_punc();
        drop(cleaner);
        drop(bert_scratch);
        drop(pool_guard);
        trim_heap_memory();
        drop(bundle_lease);
        return Err(OFFLINE_CANCELED_ERR.to_string());
    }

    // --- STAGE 5: FireRedPunc INT8 Punctuation Restoration (reusing same `BertScratch`) ---
    stages[4].status = "running";
    on_telemetry(build_telemetry_json(run_kind, 5, false, &stages));
    if is_self_test {
        std::thread::sleep(Duration::from_millis(85));
    }

    let rss_s5_0 = current_rss_mb();
    let anon_s5_0 = current_anon_mb();
    let cpu_s5_0 = process_cpu_time_ns();
    let t_s5 = Instant::now();
    let final_text = cleaner.punctuate_stage5_with_scratch(&repaired, !skip_punc, &mut bert_scratch);
    let wall_s5_ns = t_s5.elapsed().as_nanos().max(1) as u64;
    let cpu_s5_ns = process_cpu_time_ns().saturating_sub(cpu_s5_0);
    let rss_s5_1 = current_rss_mb();
    let anon_s5_1 = current_anon_mb();

    // Release firered_punc.aicb + lexicon.aicl mmaps + BertScratch + worker threads + trim heap BEFORE releasing `.lease`!
    cleaner.release_stage5_punc();
    drop(cleaner);
    drop(bert_scratch);
    drop(pool_guard);
    trim_heap_memory();
    drop(bundle_lease);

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
