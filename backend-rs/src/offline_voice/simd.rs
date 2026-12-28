#![allow(unsafe_op_in_unsafe_fn, dead_code)]
//! High-throughput SIMD kernels & zero-dependency scoped multi-core worker pool
//! shared across FireRedVAD and INT8 BERT (Stages 1, 4, 5).
//! - x86_64: AVX2 `vpmaddubsw` (32-way INT8 MAC/instruction via abs+sign) + AVX2 FMA f32
//!   quantization, Cephes GELU, and LayerNorm
//! - aarch64: ARMv8.2 DotProd `sdot` (16-way INT8 MAC/instruction) + NEON FMA f32

use std::cell::Cell;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;

// ---------------------------------------------------------------------------
// 1. Zero-Idle-Thread Scoped Work-Stealing Pool (0 external crates)
// ---------------------------------------------------------------------------

struct PoolControl {
    generation: usize,
    count: usize,
    fn_ptr: Option<fn(usize, usize)>,
    ctx: usize,
    shutdown: bool,
}

struct InnerPool {
    n_helpers: usize,
    atomic_gen: AtomicUsize,
    atomic_shutdown: AtomicBool,
    next_idx: AtomicUsize,
    done_helpers: AtomicUsize,
    ctrl: Mutex<PoolControl>,
    wake_cv: Condvar,
    done_cv: Condvar,
}

impl InnerPool {
    fn helper_loop(&self) {
        // Yield scheduling priority to foreground 3D games on Steam Deck
        unsafe {
            let _ = libc::nice(10);
        }
        let mut seen_gen = 0usize;
        loop {
            let mut spin = 0u32;
            while spin < 16 {
                if self.atomic_shutdown.load(Ordering::Acquire) {
                    return;
                }
                if self.atomic_gen.load(Ordering::Acquire) != seen_gen {
                    break;
                }
                spin += 1;
                std::hint::spin_loop();
            }
            let (cur_gen, count, fn_ptr, ctx) = {
                let mut g = match self.ctrl.lock() {
                    Ok(guard) => guard,
                    Err(p) => p.into_inner(),
                };
                while !g.shutdown && g.generation == seen_gen {
                    g = match self.wake_cv.wait(g) {
                        Ok(guard) => guard,
                        Err(p) => p.into_inner(),
                    };
                }
                if g.shutdown {
                    return;
                }
                (g.generation, g.count, g.fn_ptr, g.ctx)
            };

            seen_gen = cur_gen;
            if let Some(f) = fn_ptr {
                loop {
                    let idx = self.next_idx.fetch_add(1, Ordering::Relaxed);
                    if idx >= count {
                        break;
                    }
                    let _ = catch_unwind(AssertUnwindSafe(|| f(ctx, idx)));
                }
            }

            let finished = self.done_helpers.fetch_add(1, Ordering::AcqRel) + 1;
            if finished == self.n_helpers {
                let _g = match self.ctrl.lock() {
                    Ok(guard) => guard,
                    Err(p) => p.into_inner(),
                };
                self.done_cv.notify_one();
            }
        }
    }
}

thread_local! {
    static ACTIVE_POOL: Cell<*const InnerPool> = const { Cell::new(std::ptr::null()) };
}

pub struct PoolScopeGuard {
    owned: Option<(Arc<InnerPool>, Vec<JoinHandle<()>>)>,
}

impl Drop for PoolScopeGuard {
    fn drop(&mut self) {
        if let Some((inner, handles)) = self.owned.take() {
            ACTIVE_POOL.with(|cell| cell.set(std::ptr::null()));
            {
                let mut g = match inner.ctrl.lock() {
                    Ok(guard) => guard,
                    Err(p) => p.into_inner(),
                };
                g.shutdown = true;
                g.fn_ptr = None;
                inner.atomic_shutdown.store(true, Ordering::Release);
                inner.wake_cv.notify_all();
            }
            for h in handles {
                let _ = h.join();
            }
        }
    }
}

/// Enters a re-entrant scoped worker pool on the current thread (`total_threads` includes caller).
/// All helper threads exit and join deterministically when the outermost guard drops.
pub fn enter_worker_pool(total_threads: usize) -> PoolScopeGuard {
    let already_active = ACTIVE_POOL.with(|cell| !cell.get().is_null());
    let n_helpers = total_threads.clamp(1, 8).saturating_sub(1);
    if already_active || n_helpers == 0 {
        return PoolScopeGuard { owned: None };
    }
    let inner = Arc::new(InnerPool {
        n_helpers,
        atomic_gen: AtomicUsize::new(0),
        atomic_shutdown: AtomicBool::new(false),
        next_idx: AtomicUsize::new(0),
        done_helpers: AtomicUsize::new(0),
        ctrl: Mutex::new(PoolControl {
            generation: 0,
            count: 0,
            fn_ptr: None,
            ctx: 0,
            shutdown: false,
        }),
        wake_cv: Condvar::new(),
        done_cv: Condvar::new(),
    });
    let mut handles = Vec::with_capacity(n_helpers);
    for wi in 0..n_helpers {
        let arc_cl = inner.clone();
        if let Ok(h) = std::thread::Builder::new()
            .name(format!("kb-voice-w{wi}"))
            .stack_size(512 * 1024)
            .spawn(move || arc_cl.helper_loop())
        {
            handles.push(h);
        }
    }
    if handles.len() != n_helpers {
        if let Ok(mut g) = inner.ctrl.lock() {
            g.shutdown = true;
            inner.atomic_shutdown.store(true, Ordering::Release);
            inner.wake_cv.notify_all();
        }
        for h in handles {
            let _ = h.join();
        }
        return PoolScopeGuard { owned: None };
    }
    ACTIVE_POOL.with(|cell| cell.set(Arc::as_ptr(&inner)));
    PoolScopeGuard {
        owned: Some((inner, handles)),
    }
}

#[inline]
pub fn par_for<F>(count: usize, f: F)
where
    F: Fn(usize) + Sync,
{
    if count <= 1 {
        for i in 0..count {
            f(i);
        }
        return;
    }
    let pool_ptr = ACTIVE_POOL.with(|cell| cell.get());
    if pool_ptr.is_null() {
        for i in 0..count {
            f(i);
        }
        return;
    }
    fn trampoline<F: Fn(usize) + Sync>(ctx: usize, idx: usize) {
        let f_ref = unsafe { &*(ctx as *const F) };
        f_ref(idx);
    }

    let pool = unsafe { &*pool_ptr };
    pool.next_idx.store(0, Ordering::Relaxed);
    pool.done_helpers.store(0, Ordering::Release);
    {
        let mut g = match pool.ctrl.lock() {
            Ok(guard) => guard,
            Err(p) => p.into_inner(),
        };
        g.count = count;
        g.fn_ptr = Some(trampoline::<F>);
        g.ctx = (&f as *const F) as usize;
        let next_gen = g.generation.wrapping_add(1);
        g.generation = next_gen;
        pool.atomic_gen.store(next_gen, Ordering::Release);
        pool.wake_cv.notify_all();
    }

    let mut caller_panic = None;
    loop {
        let idx = pool.next_idx.fetch_add(1, Ordering::Relaxed);
        if idx >= count {
            break;
        }
        if let Err(p) = catch_unwind(AssertUnwindSafe(|| f(idx))) {
            caller_panic = Some(p);
            break;
        }
    }

    let mut spin = 0u32;
    while pool.done_helpers.load(Ordering::Acquire) < pool.n_helpers {
        if spin < 16 {
            spin += 1;
            std::hint::spin_loop();
        } else {
            let mut g = match pool.ctrl.lock() {
                Ok(guard) => guard,
                Err(p) => p.into_inner(),
            };
            while pool.done_helpers.load(Ordering::Acquire) < pool.n_helpers {
                g = match pool.done_cv.wait(g) {
                    Ok(guard) => guard,
                    Err(p) => p.into_inner(),
                };
            }
            break;
        }
    }

    {
        let mut g = match pool.ctrl.lock() {
            Ok(guard) => guard,
            Err(p) => p.into_inner(),
        };
        g.fn_ptr = None;
        g.ctx = 0;
    }

    if let Some(p) = caller_panic {
        std::panic::resume_unwind(p);
    }
}

// ---------------------------------------------------------------------------
// 2. Quantization, Exact GELU & LayerNorm (SIMD + Multi-Core)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct SendMutBytePtr(*mut u8);
unsafe impl Send for SendMutBytePtr {}
unsafe impl Sync for SendMutBytePtr {}

pub struct QuantAct {
    pub data: Vec<i8>,
    pub row_scales: Vec<f32>,
    pub cols: usize,
}

impl QuantAct {
    pub const fn empty() -> Self {
        Self {
            data: Vec::new(),
            row_scales: Vec::new(),
            cols: 0,
        }
    }

    pub fn with_shape(rows: usize, cols: usize) -> Self {
        Self {
            data: vec![0i8; rows * cols],
            row_scales: vec![0.0f32; rows],
            cols,
        }
    }

    #[inline]
    pub fn allocated_bytes(&self) -> usize {
        self.data.capacity() * std::mem::size_of::<i8>()
            + self.row_scales.capacity() * std::mem::size_of::<f32>()
    }
}

pub fn quantize_rows_into(x: &[f32], cols: usize, out: &mut QuantAct) {
    let rows = x.len() / cols;
    out.cols = cols;
    let need_data = rows * cols;
    if need_data > out.data.capacity() {
        out.data.reserve_exact(need_data - out.data.len());
    }
    if out.data.len() != need_data {
        out.data.resize(need_data, 0);
    }
    if rows > out.row_scales.capacity() {
        out.row_scales.reserve_exact(rows - out.row_scales.len());
    }
    if out.row_scales.len() != rows {
        out.row_scales.resize(rows, 0.0);
    }
    if rows >= 16 {
        let d_ptr = SendMutBytePtr(out.data.as_mut_ptr() as *mut u8);
        let s_ptr = SendMutBytePtr(out.row_scales.as_mut_ptr() as *mut u8);
        const CHUNK: usize = 8;
        let n_chunks = rows.div_ceil(CHUNK);
        par_for(n_chunks, |ci| {
            let dp = d_ptr;
            let sp = s_ptr;
            let r0 = ci * CHUNK;
            let r1 = (r0 + CHUNK).min(rows);
            for r in r0..r1 {
                unsafe {
                    let q_slice =
                        std::slice::from_raw_parts_mut((dp.0 as *mut i8).add(r * cols), cols);
                    let sc_ref = &mut *(sp.0 as *mut f32).add(r);
                    quantize_one_row(&x[r * cols..(r + 1) * cols], q_slice, sc_ref);
                }
            }
        });
    } else {
        for r in 0..rows {
            quantize_one_row(
                &x[r * cols..(r + 1) * cols],
                &mut out.data[r * cols..(r + 1) * cols],
                &mut out.row_scales[r],
            );
        }
    }
}

pub fn quantize_rows(x: &[f32], cols: usize) -> QuantAct {
    let rows = x.len() / cols;
    let mut out = QuantAct::with_shape(rows, cols);
    quantize_rows_into(x, cols, &mut out);
    out
}

#[inline]
pub fn quantize_one_row_scalar(src: &[f32], dst: &mut [i8], scale_out: &mut f32) {
    let max_abs = src.iter().fold(0.0f32, |m, &v| m.max(v.abs()));
    let scale = if max_abs > 0.0 { max_abs / 127.0 } else { 1.0 };
    let inv = 1.0 / scale;
    for (q, &v) in dst.iter_mut().zip(src.iter()) {
        *q = (v * inv).round().clamp(-127.0, 127.0) as i8;
    }
    *scale_out = scale;
}

#[inline]
pub fn quantize_one_row(src: &[f32], dst: &mut [i8], scale_out: &mut f32) {
    #[cfg(target_arch = "x86_64")]
    {
        if has_simd_f32() {
            unsafe {
                x86_impl::quantize_one_row_avx2(src, dst, scale_out);
            }
            return;
        }
    }
    quantize_one_row_scalar(src, dst, scale_out);
}

#[inline]
pub fn erf_f32(x: f32) -> f32 {
    // Abramowitz & Stegun 7.1.26 (max error < 1.5e-7)
    let sign = if x < 0.0 { -1.0f32 } else { 1.0f32 };
    let a = x.abs();
    let t = 1.0 / (1.0 + 0.3275911 * a);
    let poly = t
        * (0.254829592
            + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    let y = 1.0 - poly * (-a * a).exp();
    sign * y
}

#[inline]
pub fn exact_gelu(x: f32) -> f32 {
    0.5 * x * (1.0 + erf_f32(x * std::f32::consts::FRAC_1_SQRT_2))
}

#[inline]
fn gelu_chunk_inplace(slice: &mut [f32]) {
    #[cfg(target_arch = "x86_64")]
    {
        if has_simd_f32() {
            unsafe {
                x86_impl::gelu_inplace_avx2(slice);
            }
            return;
        }
    }
    for v in slice {
        *v = exact_gelu(*v);
    }
}

pub fn gelu_inplace(x: &mut [f32]) {
    const CHUNK: usize = 4096;
    if x.len() >= CHUNK * 2 {
        let base = SendMutBytePtr(x.as_mut_ptr() as *mut u8);
        let len = x.len();
        let n_chunks = len.div_ceil(CHUNK);
        par_for(n_chunks, |ci| {
            let bp = base;
            let s = ci * CHUNK;
            let e = (s + CHUNK).min(len);
            let sub = unsafe { std::slice::from_raw_parts_mut((bp.0 as *mut f32).add(s), e - s) };
            gelu_chunk_inplace(sub);
        });
    } else {
        gelu_chunk_inplace(x);
    }
}

#[inline]
pub fn layer_norm_row_scalar(row: &mut [f32], gamma: &[f32], beta: &[f32]) {
    let n = row.len();
    let mean = row.iter().sum::<f32>() / (n as f32);
    let var = row
        .iter()
        .map(|&v| {
            let d = v - mean;
            d * d
        })
        .sum::<f32>()
        / (n as f32);
    let inv = 1.0 / (var + 1e-12).sqrt();
    for i in 0..n {
        row[i] = (row[i] - mean) * inv * gamma[i] + beta[i];
    }
}

#[inline]
pub fn layer_norm_one(row: &mut [f32], gamma: &[f32], beta: &[f32]) {
    #[cfg(target_arch = "x86_64")]
    {
        if has_simd_f32() {
            unsafe {
                x86_impl::layer_norm_one_avx2(row, gamma, beta);
            }
            return;
        }
    }
    layer_norm_row_scalar(row, gamma, beta);
}

pub fn layer_norm_inplace(x: &mut [f32], cols: usize, gamma: &[f32], beta: &[f32]) {
    let rows = x.len() / cols;
    if rows >= 24 {
        let base = SendMutBytePtr(x.as_mut_ptr() as *mut u8);
        const CHUNK: usize = 8;
        let n_chunks = rows.div_ceil(CHUNK);
        par_for(n_chunks, |ci| {
            let bp = base;
            let r0 = ci * CHUNK;
            let r1 = (r0 + CHUNK).min(rows);
            for r in r0..r1 {
                let row = unsafe {
                    std::slice::from_raw_parts_mut((bp.0 as *mut f32).add(r * cols), cols)
                };
                layer_norm_one(row, gamma, beta);
            }
        });
    } else {
        for row in x.chunks_exact_mut(cols) {
            layer_norm_one(row, gamma, beta);
        }
    }
}

// ---------------------------------------------------------------------------
// 3. Dot-Product & INT8 GEMM Kernels
// ---------------------------------------------------------------------------

#[inline]
pub fn has_simd_i8() -> bool {
    static FLAG: OnceLock<bool> = OnceLock::new();
    *FLAG.get_or_init(|| {
        #[cfg(all(target_arch = "aarch64", target_os = "macos"))]
        {
            return true;
        }
        #[cfg(all(target_arch = "aarch64", not(target_os = "macos")))]
        {
            return std::arch::is_aarch64_feature_detected!("dotprod");
        }
        #[cfg(target_arch = "x86_64")]
        {
            return std::arch::is_x86_feature_detected!("avx2");
        }
        #[allow(unreachable_code)]
        false
    })
}

#[cfg(target_arch = "x86_64")]
#[inline]
fn has_simd_f32() -> bool {
    static FLAG: OnceLock<bool> = OnceLock::new();
    *FLAG.get_or_init(|| {
        std::arch::is_x86_feature_detected!("avx2") && std::arch::is_x86_feature_detected!("fma")
    })
}

/// Computes `dst[i] += scale * src[i]` using AVX2 FMA when available.
#[inline]
pub fn axpy_f32(dst: &mut [f32], scale: f32, src: &[f32]) {
    debug_assert_eq!(dst.len(), src.len());
    #[cfg(target_arch = "x86_64")]
    {
        if has_simd_f32() {
            unsafe {
                x86_impl::axpy_f32_avx2(dst, scale, src);
            }
            return;
        }
    }
    for (d, &s) in dst.iter_mut().zip(src.iter()) {
        *d += scale * s;
    }
}

/// Computes `scores[i] = exp(scores[i] - max_s)` and normalizes `scores` in-place so `sum == 1.0`.
#[inline]
pub fn softmax_norm_f32(scores: &mut [f32], max_s: f32) {
    #[cfg(target_arch = "x86_64")]
    {
        if has_simd_f32() {
            unsafe {
                x86_impl::softmax_norm_avx2(scores, max_s);
            }
            return;
        }
    }
    let mut sum = 0.0f32;
    for sc in scores.iter_mut() {
        *sc = (*sc - max_s).exp();
        sum += *sc;
    }
    let inv = 1.0 / sum;
    for sc in scores.iter_mut() {
        *sc *= inv;
    }
}

#[inline]
pub fn dot_f32(a: &[f32], b: &[f32]) -> f32 {
    debug_assert_eq!(a.len(), b.len());
    #[cfg(target_arch = "aarch64")]
    unsafe {
        return neon_impl::dot_f32_neon(a, b);
    }
    #[cfg(target_arch = "x86_64")]
    {
        if has_simd_f32() {
            unsafe {
                return x86_impl::dot_f32_avx2(a, b);
            }
        }
    }
    #[allow(unreachable_code)]
    a.iter().zip(b.iter()).map(|(&x, &y)| x * y).sum()
}

#[inline]
pub fn dot_i8_1x1(x: &[i8], w: &[i8]) -> i32 {
    debug_assert_eq!(x.len(), w.len());
    let k = x.len();
    #[cfg(target_arch = "x86_64")]
    {
        if k % 32 == 0 && has_simd_i8() {
            return unsafe { x86_impl::dot_i8_1x1_avx2(x.as_ptr(), w.as_ptr(), k) };
        }
    }
    #[cfg(target_arch = "aarch64")]
    {
        if k % 16 == 0 && has_simd_i8() {
            return unsafe { neon_impl::dot_i8_1x1_sdot(x.as_ptr(), w.as_ptr(), k) };
        }
    }
    x.iter().zip(w.iter()).map(|(&a, &b)| (a as i32) * (b as i32)).sum()
}

#[inline]
pub fn dot_i8_2x4(
    x_rows: [*const i8; 2],
    w_rows: [*const i8; 4],
    k: usize,
    simd: bool,
) -> [[i32; 4]; 2] {
    #[cfg(target_arch = "aarch64")]
    {
        if k % 16 == 0 {
            if simd {
                return unsafe { neon_impl::dot_i8_2x4_sdot(x_rows, w_rows, k) };
            }
            return unsafe { neon_impl::dot_i8_2x4_neon(x_rows, w_rows, k) };
        }
    }
    #[cfg(target_arch = "x86_64")]
    {
        if k % 32 == 0 && simd {
            return unsafe { x86_impl::dot_i8_2x4_avx2(x_rows, w_rows, k) };
        }
    }
    let _ = simd;
    let mut acc = [[0i32; 4]; 2];
    for r in 0..2 {
        for c in 0..4 {
            let mut sum = 0i32;
            for idx in 0..k {
                unsafe {
                    sum += (*x_rows[r].add(idx) as i32) * (*w_rows[c].add(idx) as i32);
                }
            }
            acc[r][c] = sum;
        }
    }
    acc
}

#[cfg(target_arch = "aarch64")]
mod neon_impl {
    use std::arch::aarch64::*;

    #[inline]
    pub unsafe fn dot_f32_neon(a: &[f32], b: &[f32]) -> f32 {
        let n = a.len();
        let mut i = 0usize;
        let mut acc0 = vdupq_n_f32(0.0);
        let mut acc1 = vdupq_n_f32(0.0);
        let ap = a.as_ptr();
        let bp = b.as_ptr();
        while i + 8 <= n {
            acc0 = vfmaq_f32(acc0, vld1q_f32(ap.add(i)), vld1q_f32(bp.add(i)));
            acc1 = vfmaq_f32(acc1, vld1q_f32(ap.add(i + 4)), vld1q_f32(bp.add(i + 4)));
            i += 8;
        }
        let mut sum = vaddvq_f32(vaddq_f32(acc0, acc1));
        while i < n {
            sum += *ap.add(i) * *bp.add(i);
            i += 1;
        }
        sum
    }

    #[target_feature(enable = "neon,dotprod")]
    pub unsafe fn dot_i8_1x1_sdot(xp: *const i8, wp: *const i8, k: usize) -> i32 {
        let mut acc = vdupq_n_s32(0);
        let mut off = 0usize;
        while off < k {
            let x0 = vld1q_s8(xp.add(off));
            let w0 = vld1q_s8(wp.add(off));
            std::arch::asm!(
                "sdot {acc:v}.4s, {x0:v}.16b, {w0:v}.16b",
                acc = inout(vreg) acc,
                x0 = in(vreg) x0,
                w0 = in(vreg) w0,
                options(pure, nomem, nostack),
            );
            off += 16;
        }
        vaddvq_s32(acc)
    }

    #[target_feature(enable = "neon,dotprod")]
    pub unsafe fn dot_i8_2x4_sdot(
        xp: [*const i8; 2],
        wp: [*const i8; 4],
        k: usize,
    ) -> [[i32; 4]; 2] {
        let mut a00 = vdupq_n_s32(0);
        let mut a01 = vdupq_n_s32(0);
        let mut a02 = vdupq_n_s32(0);
        let mut a03 = vdupq_n_s32(0);
        let mut a10 = vdupq_n_s32(0);
        let mut a11 = vdupq_n_s32(0);
        let mut a12 = vdupq_n_s32(0);
        let mut a13 = vdupq_n_s32(0);
        let mut off = 0usize;
        while off < k {
            let x0 = vld1q_s8(xp[0].add(off));
            let x1 = vld1q_s8(xp[1].add(off));
            let w0 = vld1q_s8(wp[0].add(off));
            let w1 = vld1q_s8(wp[1].add(off));
            let w2 = vld1q_s8(wp[2].add(off));
            let w3 = vld1q_s8(wp[3].add(off));
            std::arch::asm!(
                "sdot {a00:v}.4s, {x0:v}.16b, {w0:v}.16b",
                "sdot {a01:v}.4s, {x0:v}.16b, {w1:v}.16b",
                "sdot {a02:v}.4s, {x0:v}.16b, {w2:v}.16b",
                "sdot {a03:v}.4s, {x0:v}.16b, {w3:v}.16b",
                "sdot {a10:v}.4s, {x1:v}.16b, {w0:v}.16b",
                "sdot {a11:v}.4s, {x1:v}.16b, {w1:v}.16b",
                "sdot {a12:v}.4s, {x1:v}.16b, {w2:v}.16b",
                "sdot {a13:v}.4s, {x1:v}.16b, {w3:v}.16b",
                a00 = inout(vreg) a00,
                a01 = inout(vreg) a01,
                a02 = inout(vreg) a02,
                a03 = inout(vreg) a03,
                a10 = inout(vreg) a10,
                a11 = inout(vreg) a11,
                a12 = inout(vreg) a12,
                a13 = inout(vreg) a13,
                x0 = in(vreg) x0,
                x1 = in(vreg) x1,
                w0 = in(vreg) w0,
                w1 = in(vreg) w1,
                w2 = in(vreg) w2,
                w3 = in(vreg) w3,
                options(pure, nomem, nostack),
            );
            off += 16;
        }
        [
            [
                vaddvq_s32(a00),
                vaddvq_s32(a01),
                vaddvq_s32(a02),
                vaddvq_s32(a03),
            ],
            [
                vaddvq_s32(a10),
                vaddvq_s32(a11),
                vaddvq_s32(a12),
                vaddvq_s32(a13),
            ],
        ]
    }

    #[inline]
    pub unsafe fn dot_i8_2x4_neon(
        xp: [*const i8; 2],
        wp: [*const i8; 4],
        k: usize,
    ) -> [[i32; 4]; 2] {
        let mut acc = [[vdupq_n_s32(0); 4]; 2];
        let mut off = 0usize;
        while off < k {
            let xs = [vld1q_s8(xp[0].add(off)), vld1q_s8(xp[1].add(off))];
            let ws = [
                vld1q_s8(wp[0].add(off)),
                vld1q_s8(wp[1].add(off)),
                vld1q_s8(wp[2].add(off)),
                vld1q_s8(wp[3].add(off)),
            ];
            for r in 0..2 {
                let x_lo = vget_low_s8(xs[r]);
                let x_hi = vget_high_s8(xs[r]);
                for c in 0..4 {
                    let prod = vmull_s8(x_lo, vget_low_s8(ws[c]));
                    let prod = vmlal_s8(prod, x_hi, vget_high_s8(ws[c]));
                    acc[r][c] = vpadalq_s16(acc[r][c], prod);
                }
            }
            off += 16;
        }
        [
            [
                vaddvq_s32(acc[0][0]),
                vaddvq_s32(acc[0][1]),
                vaddvq_s32(acc[0][2]),
                vaddvq_s32(acc[0][3]),
            ],
            [
                vaddvq_s32(acc[1][0]),
                vaddvq_s32(acc[1][1]),
                vaddvq_s32(acc[1][2]),
                vaddvq_s32(acc[1][3]),
            ],
        ]
    }
}

#[cfg(target_arch = "x86_64")]
mod x86_impl {
    use std::arch::x86_64::*;

    #[inline]
    #[target_feature(enable = "avx2")]
    unsafe fn hsum256_ps(v: __m256) -> f32 {
        let lo = _mm256_castps256_ps128(v);
        let hi = _mm256_extractf128_ps(v, 1);
        let s128 = _mm_add_ps(lo, hi);
        let shuf = _mm_movehdup_ps(s128);
        let sums = _mm_add_ps(s128, shuf);
        let shuf2 = _mm_movehl_ps(shuf, sums);
        _mm_cvtss_f32(_mm_add_ss(sums, shuf2))
    }

    #[inline]
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn axpy_f32_avx2(dst: &mut [f32], scale: f32, src: &[f32]) {
        let n = dst.len();
        let dp = dst.as_mut_ptr();
        let sp = src.as_ptr();
        let sv = _mm256_set1_ps(scale);
        let mut i = 0usize;
        while i + 16 <= n {
            let d0 = _mm256_loadu_ps(dp.add(i));
            let d1 = _mm256_loadu_ps(dp.add(i + 8));
            _mm256_storeu_ps(dp.add(i), _mm256_fmadd_ps(sv, _mm256_loadu_ps(sp.add(i)), d0));
            _mm256_storeu_ps(dp.add(i + 8), _mm256_fmadd_ps(sv, _mm256_loadu_ps(sp.add(i + 8)), d1));
            i += 16;
        }
        while i + 8 <= n {
            let d0 = _mm256_loadu_ps(dp.add(i));
            _mm256_storeu_ps(dp.add(i), _mm256_fmadd_ps(sv, _mm256_loadu_ps(sp.add(i)), d0));
            i += 8;
        }
        while i < n {
            *dp.add(i) += scale * (*sp.add(i));
            i += 1;
        }
    }

    #[inline]
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn softmax_norm_avx2(scores: &mut [f32], max_s: f32) {
        let n = scores.len();
        let p = scores.as_mut_ptr();
        let max_v = _mm256_set1_ps(max_s);
        let exp_lo = _mm256_set1_ps(-87.33654475f32);
        let half = _mm256_set1_ps(0.5f32);
        let one = _mm256_set1_ps(1.0f32);
        let log2e = _mm256_set1_ps(std::f32::consts::LOG2_E);
        let ln2_hi = _mm256_set1_ps(0.693359375f32);
        let ln2_lo = _mm256_set1_ps(-2.12194440e-4f32);
        let ep0 = _mm256_set1_ps(1.9875691500e-4f32);
        let ep1 = _mm256_set1_ps(1.3981999507e-3f32);
        let ep2 = _mm256_set1_ps(8.3334519073e-3f32);
        let ep3 = _mm256_set1_ps(4.1665795894e-2f32);
        let ep4 = _mm256_set1_ps(1.6666665459e-1f32);
        let ep5 = _mm256_set1_ps(5.0000001201e-1f32);
        let bias127 = _mm256_set1_epi32(0x7f);

        let mut vsum = _mm256_setzero_ps();
        let mut i = 0usize;
        while i + 8 <= n {
            let u = _mm256_max_ps(_mm256_sub_ps(_mm256_loadu_ps(p.add(i)), max_v), exp_lo);
            let fx = _mm256_floor_ps(_mm256_fmadd_ps(u, log2e, half));
            let r = _mm256_fnmadd_ps(fx, ln2_lo, _mm256_fnmadd_ps(fx, ln2_hi, u));
            let r2 = _mm256_mul_ps(r, r);
            let mut ep = _mm256_fmadd_ps(ep0, r, ep1);
            ep = _mm256_fmadd_ps(ep, r, ep2);
            ep = _mm256_fmadd_ps(ep, r, ep3);
            ep = _mm256_fmadd_ps(ep, r, ep4);
            ep = _mm256_fmadd_ps(ep, r, ep5);
            let y_exp = _mm256_add_ps(_mm256_fmadd_ps(ep, r2, r), one);
            let pow2n = _mm256_castsi256_ps(_mm256_slli_epi32(
                _mm256_add_epi32(_mm256_cvtps_epi32(fx), bias127),
                23,
            ));
            let e = _mm256_mul_ps(y_exp, pow2n);
            _mm256_storeu_ps(p.add(i), e);
            vsum = _mm256_add_ps(vsum, e);
            i += 8;
        }
        let mut sum = hsum256_ps(vsum);
        while i < n {
            let e = (*p.add(i) - max_s).exp();
            *p.add(i) = e;
            sum += e;
            i += 1;
        }
        let inv = 1.0 / sum;
        let inv_v = _mm256_set1_ps(inv);
        let mut j = 0usize;
        while j + 8 <= n {
            _mm256_storeu_ps(p.add(j), _mm256_mul_ps(_mm256_loadu_ps(p.add(j)), inv_v));
            j += 8;
        }
        while j < n {
            *p.add(j) *= inv;
            j += 1;
        }
    }

    #[inline]
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn dot_f32_avx2(a: &[f32], b: &[f32]) -> f32 {
        let n = a.len();
        let mut i = 0usize;
        let mut acc0 = _mm256_setzero_ps();
        let mut acc1 = _mm256_setzero_ps();
        let ap = a.as_ptr();
        let bp = b.as_ptr();
        while i + 16 <= n {
            acc0 = _mm256_fmadd_ps(_mm256_loadu_ps(ap.add(i)), _mm256_loadu_ps(bp.add(i)), acc0);
            acc1 = _mm256_fmadd_ps(
                _mm256_loadu_ps(ap.add(i + 8)),
                _mm256_loadu_ps(bp.add(i + 8)),
                acc1,
            );
            i += 16;
        }
        if i + 8 <= n {
            acc0 = _mm256_fmadd_ps(_mm256_loadu_ps(ap.add(i)), _mm256_loadu_ps(bp.add(i)), acc0);
            i += 8;
        }
        let mut total = hsum256_ps(_mm256_add_ps(acc0, acc1));
        while i < n {
            total += *ap.add(i) * *bp.add(i);
            i += 1;
        }
        total
    }

    #[inline]
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn quantize_one_row_avx2(src: &[f32], dst: &mut [i8], scale_out: &mut f32) {
        debug_assert_eq!(src.len(), dst.len());
        let n = src.len();
        let sp = src.as_ptr();
        let dp = dst.as_mut_ptr();
        let sign_mask = _mm256_set1_ps(-0.0f32);
        let mut m0 = _mm256_setzero_ps();
        let mut m1 = _mm256_setzero_ps();
        let mut i = 0usize;
        while i + 16 <= n {
            let v0 = _mm256_andnot_ps(sign_mask, _mm256_loadu_ps(sp.add(i)));
            let v1 = _mm256_andnot_ps(sign_mask, _mm256_loadu_ps(sp.add(i + 8)));
            m0 = _mm256_max_ps(m0, v0);
            m1 = _mm256_max_ps(m1, v1);
            i += 16;
        }
        let mv = _mm256_max_ps(m0, m1);
        let lo = _mm256_castps256_ps128(mv);
        let hi = _mm256_extractf128_ps(mv, 1);
        let m128 = _mm_max_ps(lo, hi);
        let m128 = _mm_max_ps(m128, _mm_movehl_ps(m128, m128));
        let m128 = _mm_max_ss(m128, _mm_movehdup_ps(m128));
        let mut max_abs = _mm_cvtss_f32(m128);
        while i < n {
            max_abs = max_abs.max((*sp.add(i)).abs());
            i += 1;
        }

        let scale = if max_abs > 0.0 { max_abs / 127.0 } else { 1.0 };
        *scale_out = scale;
        let inv = 1.0 / scale;
        let inv_v = _mm256_set1_ps(inv);
        let min_v = _mm256_set1_ps(-127.0);
        let max_v = _mm256_set1_ps(127.0);
        let half_v = _mm256_set1_ps(0.5);
        let one_v = _mm256_set1_ps(1.0);
        let perm = _mm256_setr_epi32(0, 4, 1, 5, 2, 6, 3, 7);

        let round_ties_away = |v: __m256| -> __m256i {
            let y = _mm256_mul_ps(v, inv_v);
            let sgn = _mm256_and_ps(y, sign_mask);
            let ay = _mm256_andnot_ps(sign_mask, y);
            let tr = _mm256_round_ps(ay, _MM_FROUND_TO_ZERO | _MM_FROUND_NO_EXC);
            let inc = _mm256_and_ps(_mm256_cmp_ps(_mm256_sub_ps(ay, tr), half_v, _CMP_GE_OQ), one_v);
            let rnd = _mm256_or_ps(_mm256_add_ps(tr, inc), sgn);
            _mm256_cvtps_epi32(_mm256_min_ps(_mm256_max_ps(rnd, min_v), max_v))
        };

        let mut j = 0usize;
        while j + 32 <= n {
            let i0 = round_ties_away(_mm256_loadu_ps(sp.add(j)));
            let i1 = round_ties_away(_mm256_loadu_ps(sp.add(j + 8)));
            let i2 = round_ties_away(_mm256_loadu_ps(sp.add(j + 16)));
            let i3 = round_ties_away(_mm256_loadu_ps(sp.add(j + 24)));
            let s01 = _mm256_packs_epi32(i0, i1);
            let s23 = _mm256_packs_epi32(i2, i3);
            let b = _mm256_permutevar8x32_epi32(_mm256_packs_epi16(s01, s23), perm);
            _mm256_storeu_si256(dp.add(j) as *mut __m256i, b);
            j += 32;
        }
        while j < n {
            *dp.add(j) = ((*sp.add(j)) * inv).round().clamp(-127.0, 127.0) as i8;
            j += 1;
        }
    }

    #[inline]
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn gelu_inplace_avx2(slice: &mut [f32]) {
        let n = slice.len();
        let p = slice.as_mut_ptr();
        let sign_mask = _mm256_set1_ps(-0.0f32);
        let one = _mm256_set1_ps(1.0f32);
        let half = _mm256_set1_ps(0.5f32);
        let inv_sqrt2 = _mm256_set1_ps(std::f32::consts::FRAC_1_SQRT_2);

        let erf_p = _mm256_set1_ps(0.3275911f32);
        let c1 = _mm256_set1_ps(0.254829592f32);
        let c2 = _mm256_set1_ps(-0.284496736f32);
        let c3 = _mm256_set1_ps(1.421413741f32);
        let c4 = _mm256_set1_ps(-1.453152027f32);
        let c5 = _mm256_set1_ps(1.061405429f32);

        let exp_lo = _mm256_set1_ps(-87.33654475f32);
        let log2e = _mm256_set1_ps(std::f32::consts::LOG2_E);
        let ln2_hi = _mm256_set1_ps(0.693359375f32);
        let ln2_lo = _mm256_set1_ps(-2.12194440e-4f32);
        let ep0 = _mm256_set1_ps(1.9875691500e-4f32);
        let ep1 = _mm256_set1_ps(1.3981999507e-3f32);
        let ep2 = _mm256_set1_ps(8.3334519073e-3f32);
        let ep3 = _mm256_set1_ps(4.1665795894e-2f32);
        let ep4 = _mm256_set1_ps(1.6666665459e-1f32);
        let ep5 = _mm256_set1_ps(5.0000001201e-1f32);
        let bias127 = _mm256_set1_epi32(0x7f);

        let mut i = 0usize;
        while i + 8 <= n {
            let x = _mm256_loadu_ps(p.add(i));
            let z = _mm256_mul_ps(x, inv_sqrt2);
            let sign = _mm256_or_ps(_mm256_and_ps(z, sign_mask), one);
            let a = _mm256_andnot_ps(sign_mask, z);

            let t = _mm256_div_ps(one, _mm256_fmadd_ps(erf_p, a, one));
            let mut poly = _mm256_fmadd_ps(c5, t, c4);
            poly = _mm256_fmadd_ps(poly, t, c3);
            poly = _mm256_fmadd_ps(poly, t, c2);
            poly = _mm256_fmadd_ps(poly, t, c1);
            poly = _mm256_mul_ps(poly, t);

            let u = _mm256_max_ps(_mm256_sub_ps(_mm256_setzero_ps(), _mm256_mul_ps(a, a)), exp_lo);
            let fx = _mm256_floor_ps(_mm256_fmadd_ps(u, log2e, half));
            let r = _mm256_fnmadd_ps(fx, ln2_lo, _mm256_fnmadd_ps(fx, ln2_hi, u));
            let r2 = _mm256_mul_ps(r, r);
            let mut ep = _mm256_fmadd_ps(ep0, r, ep1);
            ep = _mm256_fmadd_ps(ep, r, ep2);
            ep = _mm256_fmadd_ps(ep, r, ep3);
            ep = _mm256_fmadd_ps(ep, r, ep4);
            ep = _mm256_fmadd_ps(ep, r, ep5);
            let y_exp = _mm256_add_ps(_mm256_fmadd_ps(ep, r2, r), one);
            let pow2n = _mm256_castsi256_ps(_mm256_slli_epi32(
                _mm256_add_epi32(_mm256_cvtps_epi32(fx), bias127),
                23,
            ));
            let exp_u = _mm256_mul_ps(y_exp, pow2n);

            let erf_z = _mm256_mul_ps(sign, _mm256_fnmadd_ps(poly, exp_u, one));
            let out = _mm256_mul_ps(_mm256_mul_ps(half, x), _mm256_add_ps(one, erf_z));
            _mm256_storeu_ps(p.add(i), out);
            i += 8;
        }
        while i < n {
            *p.add(i) = super::exact_gelu(*p.add(i));
            i += 1;
        }
    }

    #[inline]
    #[target_feature(enable = "avx2,fma")]
    pub unsafe fn layer_norm_one_avx2(row: &mut [f32], gamma: &[f32], beta: &[f32]) {
        let n = row.len();
        debug_assert_eq!(gamma.len(), n);
        debug_assert_eq!(beta.len(), n);
        let rp = row.as_mut_ptr();
        let gp = gamma.as_ptr();
        let bp = beta.as_ptr();

        let mut s0 = _mm256_setzero_ps();
        let mut s1 = _mm256_setzero_ps();
        let mut i = 0usize;
        while i + 16 <= n {
            s0 = _mm256_add_ps(s0, _mm256_loadu_ps(rp.add(i)));
            s1 = _mm256_add_ps(s1, _mm256_loadu_ps(rp.add(i + 8)));
            i += 16;
        }
        let mut sum = hsum256_ps(_mm256_add_ps(s0, s1));
        while i < n {
            sum += *rp.add(i);
            i += 1;
        }
        let mean = sum / (n as f32);
        let mean_v = _mm256_set1_ps(mean);

        let mut v0 = _mm256_setzero_ps();
        let mut v1 = _mm256_setzero_ps();
        let mut j = 0usize;
        while j + 16 <= n {
            let d0 = _mm256_sub_ps(_mm256_loadu_ps(rp.add(j)), mean_v);
            let d1 = _mm256_sub_ps(_mm256_loadu_ps(rp.add(j + 8)), mean_v);
            v0 = _mm256_fmadd_ps(d0, d0, v0);
            v1 = _mm256_fmadd_ps(d1, d1, v1);
            j += 16;
        }
        let mut vsum = hsum256_ps(_mm256_add_ps(v0, v1));
        while j < n {
            let d = *rp.add(j) - mean;
            vsum += d * d;
            j += 1;
        }
        let inv = 1.0 / ((vsum / (n as f32)) + 1e-12).sqrt();
        let inv_v = _mm256_set1_ps(inv);

        let mut k = 0usize;
        while k + 8 <= n {
            let x = _mm256_sub_ps(_mm256_loadu_ps(rp.add(k)), mean_v);
            let g = _mm256_mul_ps(_mm256_loadu_ps(gp.add(k)), inv_v);
            let b = _mm256_loadu_ps(bp.add(k));
            _mm256_storeu_ps(rp.add(k), _mm256_fmadd_ps(x, g, b));
            k += 8;
        }
        while k < n {
            *rp.add(k) = (*rp.add(k) - mean) * inv * (*gp.add(k)) + (*bp.add(k));
            k += 1;
        }
    }

    #[inline]
    unsafe fn hsum256_epi32(v: __m256i) -> i32 {
        let lo = _mm256_castsi256_si128(v);
        let hi = _mm256_extracti128_si256(v, 1);
        let s = _mm_add_epi32(lo, hi);
        let s = _mm_add_epi32(s, _mm_shuffle_epi32(s, 0b01_00_11_10));
        let s = _mm_add_epi32(s, _mm_shuffle_epi32(s, 0b10_11_00_01));
        _mm_cvtsi128_si32(s)
    }

    #[inline]
    #[target_feature(enable = "avx2")]
    pub unsafe fn dot_i8_1x1_avx2(xp: *const i8, wp: *const i8, k: usize) -> i32 {
        let ones16 = _mm256_set1_epi16(1);
        let neg127 = _mm256_set1_epi8(-127);
        let mut acc = _mm256_setzero_si256();
        let mut off = 0usize;
        while off < k {
            let x = _mm256_loadu_si256(xp.add(off) as *const __m256i);
            let w = _mm256_max_epi8(_mm256_loadu_si256(wp.add(off) as *const __m256i), neg127);
            let ax = _mm256_abs_epi8(x);
            let sw = _mm256_sign_epi8(w, x);
            acc = _mm256_add_epi32(acc, _mm256_madd_epi16(_mm256_maddubs_epi16(ax, sw), ones16));
            off += 32;
        }
        hsum256_epi32(acc)
    }

    /// 32-way INT8 MAC per `vpmaddubsw`:
    /// `x` is in `[-127, 127]` (`ax in [0, 127]`), `w` clamped to `[-127, 127]` (`sw in [-127, 127]`),
    /// so adjacent pair sum `<= 127*127 + 127*127 = 32258 < 32767` (zero i16 saturation).
    #[inline]
    #[target_feature(enable = "avx2")]
    pub unsafe fn dot_i8_2x4_avx2(
        xp: [*const i8; 2],
        wp: [*const i8; 4],
        k: usize,
    ) -> [[i32; 4]; 2] {
        let ones16 = _mm256_set1_epi16(1);
        let neg127 = _mm256_set1_epi8(-127);
        let mut a00 = _mm256_setzero_si256();
        let mut a01 = _mm256_setzero_si256();
        let mut a02 = _mm256_setzero_si256();
        let mut a03 = _mm256_setzero_si256();
        let mut a10 = _mm256_setzero_si256();
        let mut a11 = _mm256_setzero_si256();
        let mut a12 = _mm256_setzero_si256();
        let mut a13 = _mm256_setzero_si256();

        let mut off = 0usize;
        while off < k {
            let x0 = _mm256_loadu_si256(xp[0].add(off) as *const __m256i);
            let x1 = _mm256_loadu_si256(xp[1].add(off) as *const __m256i);
            let ax0 = _mm256_abs_epi8(x0);
            let ax1 = _mm256_abs_epi8(x1);

            let w0 = _mm256_max_epi8(_mm256_loadu_si256(wp[0].add(off) as *const __m256i), neg127);
            let w1 = _mm256_max_epi8(_mm256_loadu_si256(wp[1].add(off) as *const __m256i), neg127);
            let w2 = _mm256_max_epi8(_mm256_loadu_si256(wp[2].add(off) as *const __m256i), neg127);
            let w3 = _mm256_max_epi8(_mm256_loadu_si256(wp[3].add(off) as *const __m256i), neg127);

            a00 = _mm256_add_epi32(
                a00,
                _mm256_madd_epi16(_mm256_maddubs_epi16(ax0, _mm256_sign_epi8(w0, x0)), ones16),
            );
            a01 = _mm256_add_epi32(
                a01,
                _mm256_madd_epi16(_mm256_maddubs_epi16(ax0, _mm256_sign_epi8(w1, x0)), ones16),
            );
            a02 = _mm256_add_epi32(
                a02,
                _mm256_madd_epi16(_mm256_maddubs_epi16(ax0, _mm256_sign_epi8(w2, x0)), ones16),
            );
            a03 = _mm256_add_epi32(
                a03,
                _mm256_madd_epi16(_mm256_maddubs_epi16(ax0, _mm256_sign_epi8(w3, x0)), ones16),
            );

            a10 = _mm256_add_epi32(
                a10,
                _mm256_madd_epi16(_mm256_maddubs_epi16(ax1, _mm256_sign_epi8(w0, x1)), ones16),
            );
            a11 = _mm256_add_epi32(
                a11,
                _mm256_madd_epi16(_mm256_maddubs_epi16(ax1, _mm256_sign_epi8(w1, x1)), ones16),
            );
            a12 = _mm256_add_epi32(
                a12,
                _mm256_madd_epi16(_mm256_maddubs_epi16(ax1, _mm256_sign_epi8(w2, x1)), ones16),
            );
            a13 = _mm256_add_epi32(
                a13,
                _mm256_madd_epi16(_mm256_maddubs_epi16(ax1, _mm256_sign_epi8(w3, x1)), ones16),
            );

            off += 32;
        }
        [
            [
                hsum256_epi32(a00),
                hsum256_epi32(a01),
                hsum256_epi32(a02),
                hsum256_epi32(a03),
            ],
            [
                hsum256_epi32(a10),
                hsum256_epi32(a11),
                hsum256_epi32(a12),
                hsum256_epi32(a13),
            ],
        ]
    }
}

#[derive(Clone, Copy)]
struct SendMutPtr(*mut f32);
unsafe impl Send for SendMutPtr {}
unsafe impl Sync for SendMutPtr {}

pub fn qgemm(x: &QuantAct, w: &[i8], out_n: usize, w_scale: f32, bias: Option<&[f32]>) -> Vec<f32> {
    let mut out = vec![0.0f32; x.row_scales.len() * out_n];
    qgemm_inner_into(x, w, out_n, ScaleKind::Scalar(w_scale), bias, &mut out);
    out
}

pub fn qgemm_per_row(
    x: &QuantAct,
    w: &[i8],
    out_n: usize,
    row_scales: &[f32],
    bias: Option<&[f32]>,
) -> Vec<f32> {
    let mut out = vec![0.0f32; x.row_scales.len() * out_n];
    qgemm_inner_into(x, w, out_n, ScaleKind::PerRow(row_scales), bias, &mut out);
    out
}

pub fn qgemm_per_row_into(
    x: &QuantAct,
    w: &[i8],
    out_n: usize,
    row_scales: &[f32],
    bias: Option<&[f32]>,
    out: &mut Vec<f32>,
) {
    let need = x.row_scales.len() * out_n;
    if need > out.capacity() {
        out.reserve_exact(need - out.len());
    }
    if out.len() != need {
        out.resize(need, 0.0);
    }
    qgemm_inner_into(x, w, out_n, ScaleKind::PerRow(row_scales), bias, out);
}

#[derive(Clone, Copy)]
enum ScaleKind<'a> {
    Scalar(f32),
    PerRow(&'a [f32]),
}

impl<'a> ScaleKind<'a> {
    #[inline]
    fn at(self, col: usize) -> f32 {
        match self {
            ScaleKind::Scalar(s) => s,
            ScaleKind::PerRow(arr) => arr[col],
        }
    }
}

fn qgemm_inner_into(
    x: &QuantAct,
    w: &[i8],
    out_n: usize,
    w_scale: ScaleKind<'_>,
    bias: Option<&[f32]>,
    out: &mut [f32],
) {
    let k = x.cols;
    let rows_t = x.row_scales.len();
    debug_assert_eq!(w.len(), out_n * k);
    debug_assert_eq!(out.len(), rows_t * out_n);
    if rows_t == 0 || out_n == 0 {
        return;
    }
    let simd = has_simd_i8();
    let base_ptr = SendMutPtr(out.as_mut_ptr());
    const COL_TILE: usize = 32;
    const ROW_BLK: usize = 32;
    let num_col_tiles = out_n.div_ceil(COL_TILE);
    let num_row_blks = rows_t.div_ceil(ROW_BLK);
    let total_jobs = num_col_tiles * num_row_blks;

    let run_job = |job_idx: usize| {
        let ptr = base_ptr;
        let col_tile = job_idx / num_row_blks;
        let row_blk = job_idx % num_row_blks;
        let c_start = col_tile * COL_TILE;
        let c_end = (c_start + COL_TILE).min(out_n);
        let r_start = row_blk * ROW_BLK;
        let r_end = (r_start + ROW_BLK).min(rows_t);

        let mut col = c_start;
        while col < c_end {
            let wr = (c_end - col).min(4);
            let wp: [*const i8; 4] =
                std::array::from_fn(|b| w[(col + b.min(wr - 1)) * k..].as_ptr());
            let ws: [f32; 4] = std::array::from_fn(|b| w_scale.at(col + b.min(wr - 1)));
            let mut row = r_start;
            while row < r_end {
                let xr = (r_end - row).min(2);
                let xp = [
                    x.data[row * k..].as_ptr(),
                    x.data[(row + xr - 1) * k..].as_ptr(),
                ];
                let sums = dot_i8_2x4(xp, wp, k, simd);
                for r in 0..xr {
                    let xs = x.row_scales[row + r];
                    for c in 0..wr {
                        let mut val = (sums[r][c] as f32) * xs * ws[c];
                        if let Some(b) = bias {
                            val += b[col + c];
                        }
                        unsafe {
                            *ptr.0.add((row + r) * out_n + col + c) = val;
                        }
                    }
                }
                row += xr;
            }
            col += wr;
        }
    };

    if total_jobs >= 2 && rows_t * out_n >= 2048 {
        par_for(total_jobs, run_job);
    } else {
        for j in 0..total_jobs {
            run_job(j);
        }
    }
}
