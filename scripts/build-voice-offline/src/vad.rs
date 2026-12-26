//! Native Rust streaming FireRedVAD (Stream-VAD 8-layer DFSMN + 80-bin Kaldi Povey FBank + CMVN).
//! Zero-copy mmap of `firered_stream_vad.aicv` (2.17 MiB).

use crate::simd::dot_f32;
use memmap2::Mmap;
use std::collections::VecDeque;
use std::fs::File;
use std::path::Path;
use std::sync::{Arc, OnceLock};

const RATE: usize = 16000;
const WIN_SAMPLES: usize = 400; // 25ms
const HOP_SAMPLES: usize = 160; // 10ms
const NFFT: usize = 512;
const NUM_BINS: usize = 80;
const H_DIM: usize = 256;
const P_DIM: usize = 128;
const LOOKBACK_N: usize = 20;
const LOOKBACK_PAD: usize = LOOKBACK_N - 1; // 19

struct KaldiVadDsp {
    povey: [f32; WIN_SAMPLES],
    twiddle: [(f32, f32); NFFT / 2],
    mel_bins: Vec<(usize, Vec<f32>)>,
}

fn vad_dsp() -> &'static KaldiVadDsp {
    static DSP: OnceLock<KaldiVadDsp> = OnceLock::new();
    DSP.get_or_init(|| {
        let pi = std::f64::consts::PI;
        let mut povey = [0.0f32; WIN_SAMPLES];
        for (n, slot) in povey.iter_mut().enumerate() {
            let h = 0.5 - 0.5 * (2.0 * pi * (n as f64) / ((WIN_SAMPLES - 1) as f64)).cos();
            *slot = h.powf(0.85) as f32;
        }
        let mut twiddle = [(0.0f32, 0.0f32); NFFT / 2];
        for (i, slot) in twiddle.iter_mut().enumerate() {
            let ang = -2.0 * pi * (i as f64) / (NFFT as f64);
            *slot = (ang.cos() as f32, ang.sin() as f32);
        }
        let hz2mel = |f: f64| 1127.0 * (1.0 + f / 700.0).ln();
        let mel_low = hz2mel(20.0);
        let mel_high = hz2mel(8000.0);
        let delta = (mel_high - mel_low) / ((NUM_BINS + 1) as f64);
        let num_fft_bins = NFFT / 2;
        let mut mel_bins = Vec::with_capacity(NUM_BINS);
        for b in 0..NUM_BINS {
            let left = mel_low + (b as f64) * delta;
            let center = mel_low + ((b + 1) as f64) * delta;
            let right = mel_low + ((b + 2) as f64) * delta;
            let mut start = None;
            let mut weights = Vec::new();
            for k in 0..num_fft_bins {
                let freq = (k as f64) * (RATE as f64) / (NFFT as f64);
                let m = hz2mel(freq);
                let up = (m - left) / (center - left);
                let down = (right - m) / (right - center);
                let w = up.min(down);
                if w > 0.0 {
                    if start.is_none() {
                        start = Some(k);
                    }
                    weights.push(w as f32);
                } else if start.is_some() {
                    break;
                }
            }
            mel_bins.push((start.unwrap_or(0), weights));
        }
        KaldiVadDsp {
            povey,
            twiddle,
            mel_bins,
        }
    })
}

fn fft512_f32(re: &mut [f32; NFFT], im: &mut [f32; NFFT], tw: &[(f32, f32); NFFT / 2]) {
    let mut j = 0usize;
    for i in 1..NFFT {
        let mut bit = NFFT >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2usize;
    while len <= NFFT {
        let step = NFFT / len;
        for base in (0..NFFT).step_by(len) {
            for k in 0..len / 2 {
                let (wr, wi) = tw[k * step];
                let a = base + k;
                let b = a + len / 2;
                let tr = re[b] * wr - im[b] * wi;
                let ti = re[b] * wi + im[b] * wr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
            }
        }
        len <<= 1;
    }
}

struct DfsmnBlockOff {
    fc1_w: usize,
    fc1_b: usize,
    fc2_w: usize,
    fsmn_f: usize,
}

pub struct FireRedVadModel {
    mmap: Mmap,
    cmvn_means: usize,
    cmvn_istd: usize,
    fc1_w: usize,
    fc1_b: usize,
    fc2_w: usize,
    fc2_b: usize,
    fsmn0_f: usize,
    blocks: [DfsmnBlockOff; 7],
    dnn_w: usize,
    dnn_b: usize,
    out_w: usize,
    out_b: usize,
}

impl FireRedVadModel {
    pub fn load(path: &Path) -> Result<Arc<Self>, String> {
        let f = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
        let mmap = unsafe { Mmap::map(&f).map_err(|e| format!("mmap vad: {e}"))? };
        if mmap.get(..8) != Some(b"AICV\x01\x00\x00\x00") {
            return Err("Invalid AICV header".into());
        }
        let mut cur = 8usize;
        let mut take_f32 = |count: usize| -> Result<usize, String> {
            let off = cur;
            let bytes = count * 4;
            if off + bytes > mmap.len() {
                return Err("Truncated AICV file".into());
            }
            cur += bytes;
            Ok(off)
        };
        let cmvn_means = take_f32(NUM_BINS)?;
        let cmvn_istd = take_f32(NUM_BINS)?;
        let fc1_w = take_f32(H_DIM * NUM_BINS)?;
        let fc1_b = take_f32(H_DIM)?;
        let fc2_w = take_f32(P_DIM * H_DIM)?;
        let fc2_b = take_f32(P_DIM)?;
        let fsmn0_f = take_f32(P_DIM * LOOKBACK_N)?;
        let mut blocks_vec = Vec::with_capacity(7);
        for _ in 0..7 {
            blocks_vec.push(DfsmnBlockOff {
                fc1_w: take_f32(H_DIM * P_DIM)?,
                fc1_b: take_f32(H_DIM)?,
                fc2_w: take_f32(P_DIM * H_DIM)?,
                fsmn_f: take_f32(P_DIM * LOOKBACK_N)?,
            });
        }
        let dnn_w = take_f32(H_DIM * P_DIM)?;
        let dnn_b = take_f32(H_DIM)?;
        let out_w = take_f32(H_DIM)?;
        let out_b = take_f32(1)?;
        if cur != mmap.len() {
            return Err(format!("AICV size mismatch: expected {cur}, got {}", mmap.len()));
        }
        let blocks: [DfsmnBlockOff; 7] = blocks_vec.try_into().ok().unwrap();
        Ok(Arc::new(Self {
            mmap,
            cmvn_means,
            cmvn_istd,
            fc1_w,
            fc1_b,
            fc2_w,
            fc2_b,
            fsmn0_f,
            blocks,
            dnn_w,
            dnn_b,
            out_w,
            out_b,
        }))
    }

    #[inline]
    fn f32_slice(&self, byte_off: usize, count: usize) -> &[f32] {
        unsafe {
            std::slice::from_raw_parts(self.mmap.as_ptr().add(byte_off) as *const f32, count)
        }
    }

    fn extract_frame_cmvn(&self, win400: &[f32], out_feat: &mut [f32; NUM_BINS]) {
        let dsp = vad_dsp();
        let mean_dc = win400.iter().sum::<f32>() / (WIN_SAMPLES as f32);
        let mut re = [0.0f32; NFFT];
        let mut im = [0.0f32; NFFT];
        let x0 = win400[0] - mean_dc;
        re[0] = (x0 * 0.03) * dsp.povey[0];
        let mut prev = x0;
        for n in 1..WIN_SAMPLES {
            let cur = win400[n] - mean_dc;
            re[n] = (cur - 0.97 * prev) * dsp.povey[n];
            prev = cur;
        }
        fft512_f32(&mut re, &mut im, &dsp.twiddle);
        let mut pwr = [0.0f32; NFFT / 2];
        for k in 0..NFFT / 2 {
            pwr[k] = re[k] * re[k] + im[k] * im[k];
        }
        let means = self.f32_slice(self.cmvn_means, NUM_BINS);
        let istd = self.f32_slice(self.cmvn_istd, NUM_BINS);
        for (b, (start_k, weights)) in dsp.mel_bins.iter().enumerate() {
            let mut mel = 0.0f32;
            for (idx, &w) in weights.iter().enumerate() {
                mel += pwr[*start_k + idx] * w;
            }
            let log_mel = mel.max(f32::EPSILON).ln();
            out_feat[b] = (log_mel - means[b]) * istd[b];
        }
    }

    fn step_one_frame(&self, feat: &[f32; NUM_BINS], caches: &mut [[f32; LOOKBACK_N]; 8 * P_DIM]) -> f32 {
        let mut h = [0.0f32; H_DIM];
        let fc1_w = self.f32_slice(self.fc1_w, H_DIM * NUM_BINS);
        let fc1_b = self.f32_slice(self.fc1_b, H_DIM);
        for o in 0..H_DIM {
            h[o] = (dot_f32(feat, &fc1_w[o * NUM_BINS..(o + 1) * NUM_BINS]) + fc1_b[o]).max(0.0);
        }

        let mut mem = [0.0f32; P_DIM];
        let fc2_w = self.f32_slice(self.fc2_w, P_DIM * H_DIM);
        let fc2_b = self.f32_slice(self.fc2_b, P_DIM);
        for o in 0..P_DIM {
            mem[o] = (dot_f32(&h, &fc2_w[o * H_DIM..(o + 1) * H_DIM]) + fc2_b[o]).max(0.0);
        }
        Self::apply_fsmn(&mut mem, self.f32_slice(self.fsmn0_f, P_DIM * LOOKBACK_N), &mut caches[0..P_DIM]);

        for (bi, blk) in self.blocks.iter().enumerate() {
            let bw1 = self.f32_slice(blk.fc1_w, H_DIM * P_DIM);
            let bb1 = self.f32_slice(blk.fc1_b, H_DIM);
            for o in 0..H_DIM {
                h[o] = (dot_f32(&mem, &bw1[o * P_DIM..(o + 1) * P_DIM]) + bb1[o]).max(0.0);
            }
            let bw2 = self.f32_slice(blk.fc2_w, P_DIM * H_DIM);
            let mut bp = [0.0f32; P_DIM];
            for o in 0..P_DIM {
                bp[o] = dot_f32(&h, &bw2[o * H_DIM..(o + 1) * H_DIM]);
            }
            let bf = self.f32_slice(blk.fsmn_f, P_DIM * LOOKBACK_N);
            let c_slice = &mut caches[(bi + 1) * P_DIM..(bi + 2) * P_DIM];
            Self::apply_fsmn(&mut bp, bf, c_slice);
            for o in 0..P_DIM {
                mem[o] += bp[o];
            }
        }

        let dnn_w = self.f32_slice(self.dnn_w, H_DIM * P_DIM);
        let dnn_b = self.f32_slice(self.dnn_b, H_DIM);
        for o in 0..H_DIM {
            h[o] = (dot_f32(&mem, &dnn_w[o * P_DIM..(o + 1) * P_DIM]) + dnn_b[o]).max(0.0);
        }
        let out_w = self.f32_slice(self.out_w, H_DIM);
        let out_b = self.f32_slice(self.out_b, 1)[0];
        let logit = (dot_f32(&h, out_w) + out_b).clamp(-40.0, 40.0);
        1.0 / (1.0 + (-logit).exp())
    }

    #[inline]
    fn apply_fsmn(p: &mut [f32; P_DIM], filt: &[f32], cache: &mut [[f32; LOOKBACK_N]]) {
        for c in 0..P_DIM {
            let hist = &mut cache[c];
            hist.copy_within(1..LOOKBACK_N, 0);
            hist[LOOKBACK_PAD] = p[c];
            let f_row = &filt[c * LOOKBACK_N..(c + 1) * LOOKBACK_N];
            let mut conv = 0.0f32;
            for k in 0..LOOKBACK_N {
                conv += hist[k] * f_row[k];
            }
            p[c] += conv;
        }
    }
}

pub struct FireRedVadSession {
    model: Arc<FireRedVadModel>,
    rem: Vec<f32>,
    caches: Box<[[f32; LOOKBACK_N]; 8 * P_DIM]>,
    smooth_size: usize,
    win: VecDeque<f32>,
    win_sum: f32,
    pub last_prob: f32,
}

impl FireRedVadSession {
    pub fn new(model: Arc<FireRedVadModel>, smooth_window: usize) -> Self {
        let s = smooth_window.max(1);
        Self {
            model,
            rem: Vec::with_capacity(WIN_SAMPLES * 2),
            caches: Box::new([[0.0f32; LOOKBACK_N]; 8 * P_DIM]),
            smooth_size: s,
            win: VecDeque::with_capacity(s + 1),
            win_sum: 0.0,
            last_prob: 0.0,
        }
    }

    pub fn accept_i16(&mut self, pcm: &[i16], out_probs: &mut Vec<f32>) {
        self.rem.extend(pcm.iter().map(|&s| s as f32));
        let mut pos = 0usize;
        let mut feat = [0.0f32; NUM_BINS];
        while pos + WIN_SAMPLES <= self.rem.len() {
            self.model
                .extract_frame_cmvn(&self.rem[pos..pos + WIN_SAMPLES], &mut feat);
            let raw_p = self.model.step_one_frame(&feat, &mut self.caches);
            let sp = if self.smooth_size <= 1 {
                raw_p
            } else {
                self.win.push_back(raw_p);
                self.win_sum += raw_p;
                if self.win.len() > self.smooth_size {
                    if let Some(old) = self.win.pop_front() {
                        self.win_sum -= old;
                    }
                }
                self.win_sum / (self.win.len() as f32)
            };
            self.last_prob = sp;
            out_probs.push(sp);
            pos += HOP_SAMPLES;
        }
        if pos > 0 {
            self.rem.drain(..pos);
        }
    }
}

pub struct FireRedEndpoint {
    session: FireRedVadSession,
    threshold: f32,
    min_speech_frames: usize,
    min_silence_frames: usize,
    deadline_samples: usize,
    limit_samples: usize,
    samples: usize,
    pub heard: bool,
    in_speech: bool,
    speech_run: usize,
    silence_run: usize,
    pub reason: i32,
}

impl FireRedEndpoint {
    pub fn new(model: Arc<FireRedVadModel>, followup: bool) -> Self {
        Self {
            session: FireRedVadSession::new(model, 5),
            threshold: 0.50,
            min_speech_frames: 18,
            min_silence_frames: 88,
            deadline_samples: (if followup { 8 } else { 10 }) * RATE,
            limit_samples: 60 * RATE,
            samples: 0,
            heard: false,
            in_speech: false,
            speech_run: 0,
            silence_run: 0,
            reason: 0,
        }
    }

    pub fn accept(&mut self, pcm: &[i16]) -> i32 {
        if self.reason != 0 || pcm.is_empty() {
            return self.reason;
        }
        self.samples += pcm.len();
        let mut probs = Vec::with_capacity(pcm.len() / HOP_SAMPLES + 2);
        self.session.accept_i16(pcm, &mut probs);
        for p in probs {
            if p >= self.threshold {
                self.speech_run += 1;
                self.silence_run = 0;
                if !self.in_speech && self.speech_run >= self.min_speech_frames {
                    self.in_speech = true;
                    self.heard = true;
                }
            } else if self.in_speech {
                self.silence_run += 1;
                if self.silence_run >= self.min_silence_frames {
                    self.reason = 1;
                    return self.reason;
                }
            } else {
                self.speech_run = 0;
            }
        }
        if !self.heard && self.samples >= self.deadline_samples {
            self.reason = 2;
        } else if self.samples >= self.limit_samples {
            self.reason = 3;
        }
        self.reason
    }
}

pub struct VadModelHandle(pub Arc<FireRedVadModel>);

#[no_mangle]
pub extern "C" fn aic_vad_load(path_utf8: *const u8, path_len: usize) -> *mut VadModelHandle {
    if path_utf8.is_null() || path_len == 0 {
        return std::ptr::null_mut();
    }
    let res = std::panic::catch_unwind(|| {
        let slice = unsafe { std::slice::from_raw_parts(path_utf8, path_len) };
        let p = std::str::from_utf8(slice).ok()?;
        let m = FireRedVadModel::load(Path::new(p)).ok()?;
        Some(Box::into_raw(Box::new(VadModelHandle(m))))
    });
    res.ok().flatten().unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub extern "C" fn aic_vad_destroy(h: *mut VadModelHandle) {
    if !h.is_null() {
        unsafe { drop(Box::from_raw(h)) };
    }
}

#[no_mangle]
pub extern "C" fn aic_vad_session_create(
    h: *const VadModelHandle,
    smooth_window: usize,
) -> *mut FireRedVadSession {
    if h.is_null() {
        return std::ptr::null_mut();
    }
    let m = unsafe { (*h).0.clone() };
    Box::into_raw(Box::new(FireRedVadSession::new(m, smooth_window)))
}

#[no_mangle]
pub extern "C" fn aic_vad_session_destroy(s: *mut FireRedVadSession) {
    if !s.is_null() {
        unsafe { drop(Box::from_raw(s)) };
    }
}

#[no_mangle]
pub extern "C" fn aic_vad_session_accept(
    s: *mut FireRedVadSession,
    pcm: *const i16,
    n_samples: usize,
    out_max_prob: *mut f32,
    out_last_prob: *mut f32,
) -> isize {
    if s.is_null() || (pcm.is_null() && n_samples > 0) {
        return -1;
    }
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let st = unsafe { &mut *s };
        let slice = if n_samples == 0 {
            &[][..]
        } else {
            unsafe { std::slice::from_raw_parts(pcm, n_samples) }
        };
        let mut probs = Vec::with_capacity(n_samples / HOP_SAMPLES + 2);
        st.accept_i16(slice, &mut probs);
        let max_p = probs.iter().copied().fold(0.0f32, f32::max);
        if !out_max_prob.is_null() {
            unsafe { *out_max_prob = max_p };
        }
        if !out_last_prob.is_null() {
            unsafe { *out_last_prob = st.last_prob };
        }
        probs.len() as isize
    }));
    res.unwrap_or(-1)
}

#[no_mangle]
pub extern "C" fn aic_vad_endpoint_create(
    h: *const VadModelHandle,
    followup: usize,
) -> *mut FireRedEndpoint {
    if h.is_null() {
        return std::ptr::null_mut();
    }
    let m = unsafe { (*h).0.clone() };
    Box::into_raw(Box::new(FireRedEndpoint::new(m, followup != 0)))
}

#[no_mangle]
pub extern "C" fn aic_vad_endpoint_destroy(ep: *mut FireRedEndpoint) {
    if !ep.is_null() {
        unsafe { drop(Box::from_raw(ep)) };
    }
}

#[no_mangle]
pub extern "C" fn aic_vad_endpoint_accept(
    ep: *mut FireRedEndpoint,
    pcm: *const i16,
    n_samples: usize,
    out_heard: *mut u8,
) -> i32 {
    if ep.is_null() || (pcm.is_null() && n_samples > 0) {
        return -1;
    }
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let e = unsafe { &mut *ep };
        let slice = if n_samples == 0 {
            &[][..]
        } else {
            unsafe { std::slice::from_raw_parts(pcm, n_samples) }
        };
        let code = e.accept(slice);
        if !out_heard.is_null() {
            unsafe { *out_heard = u8::from(e.heard) };
        }
        code
    }));
    res.unwrap_or(-1)
}
