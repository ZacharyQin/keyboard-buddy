//! High-throughput SIMD kernels shared across XNET ASR, FireRedVAD, and INT8 BERT.
//! - x86_64: AVX2 `vpmaddubsw` (32-way INT8 MAC/instruction via abs+sign) + AVX2 FMA f32
//! - aarch64: ARMv8.2 DotProd `sdot` (16-way INT8 MAC/instruction) + NEON FMA f32

use rayon::prelude::*;
use std::sync::OnceLock;

pub struct QuantAct {
    pub data: Vec<i8>,
    pub row_scales: Vec<f32>,
    pub cols: usize,
}

pub fn quantize_rows(x: &[f32], cols: usize) -> QuantAct {
    let rows = x.len() / cols;
    let mut data = vec![0i8; rows * cols];
    let mut row_scales = vec![0.0f32; rows];
    if rows >= 8 {
        data.par_chunks_mut(cols)
            .zip(row_scales.par_iter_mut())
            .zip(x.par_chunks(cols))
            .for_each(|((q_row, sc_slot), src_row)| {
                quantize_one_row(src_row, q_row, sc_slot);
            });
    } else {
        for r in 0..rows {
            quantize_one_row(
                &x[r * cols..(r + 1) * cols],
                &mut data[r * cols..(r + 1) * cols],
                &mut row_scales[r],
            );
        }
    }
    QuantAct {
        data,
        row_scales,
        cols,
    }
}

#[inline]
pub fn quantize_one_row(src: &[f32], dst: &mut [i8], scale_out: &mut f32) {
    let max_abs = src.iter().fold(0.0f32, |m, &v| m.max(v.abs()));
    let scale = if max_abs > 0.0 { max_abs / 127.0 } else { 1.0 };
    let inv = 1.0 / scale;
    for (q, &v) in dst.iter_mut().zip(src.iter()) {
        *q = (v * inv).round().clamp(-127.0, 127.0) as i8;
    }
    *scale_out = scale;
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
        let sum256 = _mm256_add_ps(acc0, acc1);
        let lo = _mm256_castps256_ps128(sum256);
        let hi = _mm256_extractf128_ps(sum256, 1);
        let s128 = _mm_add_ps(lo, hi);
        let shuf = _mm_movehdup_ps(s128);
        let sums = _mm_add_ps(s128, shuf);
        let shuf2 = _mm_movehl_ps(shuf, sums);
        let mut total = _mm_cvtss_f32(_mm_add_ss(sums, shuf2));
        while i < n {
            total += *ap.add(i) * *bp.add(i);
            i += 1;
        }
        total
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
    qgemm_inner(x, w, out_n, ScaleKind::Scalar(w_scale), bias)
}

pub fn qgemm_per_row(
    x: &QuantAct,
    w: &[i8],
    out_n: usize,
    row_scales: &[f32],
    bias: Option<&[f32]>,
) -> Vec<f32> {
    qgemm_inner(x, w, out_n, ScaleKind::PerRow(row_scales), bias)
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

fn qgemm_inner(
    x: &QuantAct,
    w: &[i8],
    out_n: usize,
    w_scale: ScaleKind<'_>,
    bias: Option<&[f32]>,
) -> Vec<f32> {
    let k = x.cols;
    let rows_t = x.row_scales.len();
    debug_assert_eq!(w.len(), out_n * k);
    let mut out = vec![0.0f32; rows_t * out_n];
    if rows_t == 0 || out_n == 0 {
        return out;
    }
    let simd = has_simd_i8();
    let base_ptr = SendMutPtr(out.as_mut_ptr());
    const COL_TILE: usize = 64;
    const ROW_BLK: usize = 16;
    let num_tiles = out_n.div_ceil(COL_TILE);

    let run_tile = |tile_idx: usize| {
        let ptr = base_ptr;
        let c_start = tile_idx * COL_TILE;
        let c_end = (c_start + COL_TILE).min(out_n);
        let mut r_base = 0usize;
        while r_base < rows_t {
            let r_end = (r_base + ROW_BLK).min(rows_t);
            let mut col = c_start;
            while col < c_end {
                let wr = (c_end - col).min(4);
                let wp: [*const i8; 4] =
                    std::array::from_fn(|b| w[(col + b.min(wr - 1)) * k..].as_ptr());
                let ws: [f32; 4] = std::array::from_fn(|b| w_scale.at(col + b.min(wr - 1)));
                let mut row = r_base;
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
            r_base += ROW_BLK;
        }
    };

    if num_tiles >= 2 && rows_t * out_n >= 2048 {
        (0..num_tiles).into_par_iter().for_each(run_tile);
    } else {
        for t in 0..num_tiles {
            run_tile(t);
        }
    }
    out
}
