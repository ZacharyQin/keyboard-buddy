/*
 * Copyright (c) 2026, ZacharyQin
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted under the terms of the BSD 3-Clause License;
 * see the LICENSE file in the repository root for full terms.
 */

/*
 * Keyboard Buddy — Zero-Dependency AVX2/FMA Neural CTC Swipe Encoder & Prefix-Trie Beam Decoder
 *
 * License: BSD-3-Clause (matches Keyboard Buddy project license)
 * Target ABI: Linux x86_64, pure C11, GLIBC_2.2.5-only (zero libm / libstdc++ / PyTorch / ONNX deps).
 */

#include <immintrin.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define KB_ABI_VERSION 1
#define KB_FEAT_DIM 70
#define KB_CONV_DIM 192
#define KB_GRU_HID 128
#define KB_GRU2_IN 256
#define KB_NUM_CLASSES 27
#define KB_BLANK_IDX 26
#define KB_NUM_Blocks 6
#define KB_MAX_RESAMPLED 224
#define KB_MAX_LOOP_PARTS 8
#define KB_NEG_INF (-1.0e18f)

/* Optional embedded FP16 weights symbol range linked via weights_blob.S */
#ifdef KB_EMBED_WEIGHTS
extern const uint8_t kb_embedded_weights_start[];
extern const uint8_t kb_embedded_weights_end[];
#endif

/* ---------------- GLIBC_2.2.5-only fast IEEE-754 math (no -lm) ---------------- */

static inline float kb_fabsf(float x) {
    return __builtin_fabsf(x);
}

static inline float kb_sqrtf(float x) {
    return x <= 0.0f ? 0.0f : __builtin_sqrtf(x);
}

static inline float kb_hypot2f(float dx, float dy) {
    return kb_sqrtf(dx * dx + dy * dy);
}

static inline float kb_clampf(float x, float lo, float hi) {
    return x < lo ? lo : (x > hi ? hi : x);
}

static inline int kb_isfinitef(float x) {
    union { float f; uint32_t u; } v = { x };
    return ((v.u >> 23) & 0xFFu) != 0xFFu;
}

static inline int kb_rintf_to_int(float x) {
    return x >= 0.0f ? (int)(x + 0.5f) : (int)(x - 0.5f);
}

static inline float kb_expf(float x) {
    if (x > 87.0f) x = 87.0f;
    if (x < -87.0f) x = -87.0f;
    float z = x * 1.4426950408889634f;
    int k = z >= 0.0f ? (int)(z + 0.5f) : (int)(z - 0.5f);
    float fk = (float)k;
    float r = x - fk * 0.693145751953125f - fk * 1.428606765330187e-6f;
    float p = 1.0f + r * (1.0f + r * (0.5f + r * (0.16666667f + r * (0.041666668f + r * 0.008333334f))));
    union { uint32_t u; float f; } scale;
    scale.u = (uint32_t)((k + 127) << 23);
    return p * scale.f;
}

static inline float kb_logf(float x) {
    if (x <= 1.0e-37f) return -85.195648f;
    union { float f; uint32_t u; } v = { x };
    int e = (int)((v.u >> 23) & 0xFFu) - 127;
    v.u = (v.u & 0x007FFFFFu) | 0x3F800000u;
    float m = v.f;
    if (m > 1.41421356f) {
        m *= 0.5f;
        e += 1;
    }
    float t = (m - 1.0f) / (m + 1.0f);
    float t2 = t * t;
    float poly = 1.0f + t2 * (0.33333334f + t2 * (0.2f + t2 * (0.14285715f + t2 * 0.11111111f)));
    return (float)e * 0.6931471805599453f + 2.0f * t * poly;
}

static inline float kb_logaddexp(float a, float b) {
    if (a <= -1.0e15f) return b;
    if (b <= -1.0e15f) return a;
    float hi = a > b ? a : b;
    float lo = a > b ? b : a;
    float d = lo - hi;
    if (d < -30.0f) return hi;
    return hi + kb_logf(1.0f + kb_expf(d));
}

static inline __attribute__((unused)) float kb_sigmoid(float x) {
    return 1.0f / (1.0f + kb_expf(-x));
}

static inline float kb_silu(float x) {
    return x / (1.0f + kb_expf(-x));
}

static inline __attribute__((unused)) float kb_tanh(float x) {
    float ax = kb_fabsf(x);
    if (ax > 10.0f) return x >= 0.0f ? 1.0f : -1.0f;
    float e = kb_expf(-2.0f * ax);
    float t = (1.0f - e) / (1.0f + e);
    return x >= 0.0f ? t : -t;
}

static float fp16_to_fp32(uint16_t h) {
    uint32_t sign = (uint32_t)(h & 0x8000u) << 16;
    uint32_t exp = (h >> 10) & 0x1Fu;
    uint32_t mant = h & 0x03FFu;
    uint32_t out_u;
    if (exp == 0) {
        if (mant == 0) {
            out_u = sign;
        } else {
            exp = 1;
            while ((mant & 0x0400u) == 0) {
                mant <<= 1;
                exp--;
            }
            mant &= 0x03FFu;
            out_u = sign | ((exp + (127 - 15)) << 23) | (mant << 13);
        }
    } else if (exp == 31) {
        out_u = sign | 0x7F800000u | (mant << 13);
    } else {
        out_u = sign | ((exp + (127 - 15)) << 23) | (mant << 13);
    }
    union { uint32_t u; float f; } v = { out_u };
    return v.f;
}

/* ---------------- AVX2 / FMA Vector Primitives ---------------- */

static inline float dot_avx2(const float* a, const float* b, int n) {
    __m256 sum0 = _mm256_setzero_ps();
    __m256 sum1 = _mm256_setzero_ps();
    int i = 0;
    for (; i + 16 <= n; i += 16) {
        sum0 = _mm256_fmadd_ps(_mm256_loadu_ps(a + i), _mm256_loadu_ps(b + i), sum0);
        sum1 = _mm256_fmadd_ps(_mm256_loadu_ps(a + i + 8), _mm256_loadu_ps(b + i + 8), sum1);
    }
    for (; i + 8 <= n; i += 8) {
        sum0 = _mm256_fmadd_ps(_mm256_loadu_ps(a + i), _mm256_loadu_ps(b + i), sum0);
    }
    sum0 = _mm256_add_ps(sum0, sum1);
    __m128 lo = _mm256_castps256_ps128(sum0);
    __m128 hi = _mm256_extractf128_ps(sum0, 1);
    __m128 s4 = _mm_add_ps(lo, hi);
    __m128 shuf = _mm_movehdup_ps(s4);
    __m128 s2 = _mm_add_ps(s4, shuf);
    shuf = _mm_movehl_ps(shuf, s2);
    float total = _mm_cvtss_f32(_mm_add_ss(s2, shuf));
    for (; i < n; ++i) {
        total += a[i] * b[i];
    }
    return total;
}

static void layernorm_1d(const float* x, const float* w, const float* b, float* out, int dim) {
    float mean = 0.0f;
    for (int i = 0; i < dim; ++i) mean += x[i];
    mean /= (float)dim;
    float var = 0.0f;
    for (int i = 0; i < dim; ++i) {
        float d = x[i] - mean;
        var += d * d;
    }
    var /= (float)dim;
    float inv_std = 1.0f / kb_sqrtf(var + 1.0e-5f);
    for (int i = 0; i < dim; ++i) {
        out[i] = ((x[i] - mean) * inv_std) * w[i] + b[i];
    }
}

/* ---------------- Model Weight Structure ---------------- */

typedef struct {
    float norm_w[KB_CONV_DIM];
    float norm_b[KB_CONV_DIM];
    /* Transposed at load from PyTorch [out=160, in=160, k=3] -> tap[3][out=160 * in=160] */
    float conv_tap[3][KB_CONV_DIM * KB_CONV_DIM];
    float conv_b[KB_CONV_DIM];
    float pw_w[KB_CONV_DIM * KB_CONV_DIM];
    float pw_b[KB_CONV_DIM];
    int dilation;
} KbConvBlock;

typedef struct {
    int loaded;
    float in_w[KB_CONV_DIM * KB_FEAT_DIM];
    float in_b[KB_CONV_DIM];
    float in_norm_w[KB_CONV_DIM];
    float in_norm_b[KB_CONV_DIM];

    KbConvBlock blocks[KB_NUM_Blocks];

    float head_norm_w[KB_CONV_DIM];
    float head_norm_b[KB_CONV_DIM];
    float head_w[KB_NUM_CLASSES * KB_CONV_DIM];
    float head_b[KB_NUM_CLASSES];
} KbSwipeModel;

static KbSwipeModel g_model;
static int g_model_state = 0; /* 0=uninit, 1=loading, 2=ready, -1=failed */

typedef struct {
    const uint8_t* cur;
    const uint8_t* end;
} BlobReader;

static int read_u32(BlobReader* r, uint32_t* out) {
    if ((size_t)(r->end - r->cur) < 4u) return -1;
    uint32_t v = (uint32_t)r->cur[0]
               | ((uint32_t)r->cur[1] << 8)
               | ((uint32_t)r->cur[2] << 16)
               | ((uint32_t)r->cur[3] << 24);
    r->cur += 4;
    *out = v;
    return 0;
}

static int read_fp16_tensor(BlobReader* r, float* dst, uint32_t expected_count) {
    uint32_t n = 0;
    if (read_u32(r, &n) != 0 || n != expected_count) return -1;
    size_t bytes = (size_t)n * 2u;
    if ((size_t)(r->end - r->cur) < bytes) return -1;
    for (uint32_t i = 0; i < n; ++i) {
        uint16_t h = (uint16_t)r->cur[2u * i] | ((uint16_t)r->cur[2u * i + 1u] << 8);
        dst[i] = fp16_to_fp32(h);
    }
    r->cur += bytes;
    return 0;
}

static int parse_weights_blob(const uint8_t* data, size_t len, KbSwipeModel* m) {
    if (!data || len < 28u) return -1;
    if (memcmp(data, "KBTN", 4) != 0) return -1;
    BlobReader r = { data + 4, data + len };
    uint32_t ver, fdim, cdim, nblks, ncls, ntensors;
    if (read_u32(&r, &ver) || read_u32(&r, &fdim) || read_u32(&r, &cdim) ||
        read_u32(&r, &nblks) || read_u32(&r, &ncls) || read_u32(&r, &ntensors)) {
        return -1;
    }
    if (ver != 1u || fdim != KB_FEAT_DIM || cdim != KB_CONV_DIM ||
        nblks != KB_NUM_Blocks || ncls != KB_NUM_CLASSES || ntensors != (4u + 6u * KB_NUM_Blocks + 4u)) {
        return -1;
    }

    if (read_fp16_tensor(&r, m->in_w, KB_CONV_DIM * KB_FEAT_DIM) ||
        read_fp16_tensor(&r, m->in_b, KB_CONV_DIM) ||
        read_fp16_tensor(&r, m->in_norm_w, KB_CONV_DIM) ||
        read_fp16_tensor(&r, m->in_norm_b, KB_CONV_DIM)) {
        return -1;
    }

    const int dilations[KB_NUM_Blocks] = { 1, 2, 4, 4, 2, 1 };
    float* tmp_conv = (float*)malloc(sizeof(float) * KB_CONV_DIM * KB_CONV_DIM * 3u);
    if (!tmp_conv) return -1;

    for (int b = 0; b < KB_NUM_Blocks; ++b) {
        KbConvBlock* blk = &m->blocks[b];
        blk->dilation = dilations[b];
        if (read_fp16_tensor(&r, blk->norm_w, KB_CONV_DIM) ||
            read_fp16_tensor(&r, blk->norm_b, KB_CONV_DIM) ||
            read_fp16_tensor(&r, tmp_conv, KB_CONV_DIM * KB_CONV_DIM * 3u) ||
            read_fp16_tensor(&r, blk->conv_b, KB_CONV_DIM) ||
            read_fp16_tensor(&r, blk->pw_w, KB_CONV_DIM * KB_CONV_DIM) ||
            read_fp16_tensor(&r, blk->pw_b, KB_CONV_DIM)) {
            free(tmp_conv);
            return -1;
        }
        for (int o = 0; o < KB_CONV_DIM; ++o) {
            for (int ic = 0; ic < KB_CONV_DIM; ++ic) {
                int src_base = (o * KB_CONV_DIM + ic) * 3;
                int dst_idx = o * KB_CONV_DIM + ic;
                blk->conv_tap[0][dst_idx] = tmp_conv[src_base + 0];
                blk->conv_tap[1][dst_idx] = tmp_conv[src_base + 1];
                blk->conv_tap[2][dst_idx] = tmp_conv[src_base + 2];
            }
        }
    }
    free(tmp_conv);

    if (read_fp16_tensor(&r, m->head_norm_w, KB_CONV_DIM) ||
        read_fp16_tensor(&r, m->head_norm_b, KB_CONV_DIM) ||
        read_fp16_tensor(&r, m->head_w, KB_NUM_CLASSES * KB_CONV_DIM) ||
        read_fp16_tensor(&r, m->head_b, KB_NUM_CLASSES)) {
        return -1;
    }

    m->loaded = 1;
    return 0;
}

static int ensure_model_loaded(void) {
    int st = __atomic_load_n(&g_model_state, __ATOMIC_ACQUIRE);
    if (st == 2) return 0;
    if (st == -1) return -1;
    int expected = 0;
    if (__atomic_compare_exchange_n(&g_model_state, &expected, 1, 0, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE)) {
        int rc = -1;
#ifdef KB_EMBED_WEIGHTS
        size_t sz = (size_t)(kb_embedded_weights_end - kb_embedded_weights_start);
        rc = parse_weights_blob(kb_embedded_weights_start, sz, &g_model);
#endif
        __atomic_store_n(&g_model_state, rc == 0 ? 2 : -1, __ATOMIC_RELEASE);
        return rc;
    }
    while ((st = __atomic_load_n(&g_model_state, __ATOMIC_ACQUIRE)) == 1) {
        _mm_pause();
    }
    return st == 2 ? 0 : -1;
}

int kb_swipe_ctc_load_weights_file(const char* path) {
    if (!path) return -1;
    FILE* f = fopen(path, "rb");
    if (!f) return -1;
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return -1; }
    long sz = ftell(f);
    if (sz <= 28 || fseek(f, 0, SEEK_SET) != 0) { fclose(f); return -1; }
    uint8_t* buf = (uint8_t*)malloc((size_t)sz);
    if (!buf) { fclose(f); return -1; }
    if (fread(buf, 1, (size_t)sz, f) != (size_t)sz) {
        free(buf);
        fclose(f);
        return -1;
    }
    fclose(f);
    int rc = parse_weights_blob(buf, (size_t)sz, &g_model);
    free(buf);
    if (rc == 0) {
        __atomic_store_n(&g_model_state, 2, __ATOMIC_RELEASE);
    }
    return rc;
}

/* ---------------- Spatial-Temporal Resampler & 70-Dim Feature Extractor ---------------- */

static void compute_key_cell_frame(
    const float* key_cxcyrxry,
    float* out_cx0,
    float* out_cy0,
    float* out_ux,
    float* out_uy,
    float* out_kx,
    float* out_ky
) {
    float sum_cx = 0.0f, sum_cy = 0.0f, sum_ux = 0.0f, sum_uy = 0.0f;
    for (int k = 0; k < 26; ++k) {
        sum_cx += key_cxcyrxry[4 * k + 0];
        sum_cy += key_cxcyrxry[4 * k + 1];
        sum_ux += 2.0f * key_cxcyrxry[4 * k + 2];
        sum_uy += 2.0f * key_cxcyrxry[4 * k + 3];
    }
    float cx0 = sum_cx / 26.0f;
    float cy0 = sum_cy / 26.0f;
    float ux = sum_ux / 26.0f;
    float uy = sum_uy / 26.0f;
    if (ux < 1.0e-4f) ux = 1.0e-4f;
    if (uy < 1.0e-4f) uy = 1.0e-4f;
    for (int k = 0; k < 26; ++k) {
        out_kx[k] = (key_cxcyrxry[4 * k + 0] - cx0) / ux;
        out_ky[k] = (key_cxcyrxry[4 * k + 1] - cy0) / uy;
    }
    *out_cx0 = cx0;
    *out_cy0 = cy0;
    *out_ux = ux;
    *out_uy = uy;
}

static void trim_hook_substroke(const float* src_xyt, int n, float raw_len, int* out_start, int* out_len) {
    int s = 0;
    int e = n;
    if (n < 5 || raw_len < 1.25f) {
        *out_start = 0;
        *out_len = n;
        return;
    }
    /* 1. Tail J-hook trim */
    float end_x = src_xyt[3 * (e - 1) + 0];
    float end_y = src_xyt[3 * (e - 1) + 1];
    float end_t = src_xyt[3 * (e - 1) + 2];
    int cut_tail = -1;
    float acc_tail = 0.0f;
    int min_k = (e - 5) > 1 ? (e - 5) : 1;
    for (int k = e - 2; k > min_k; --k) {
        acc_tail += kb_hypot2f(src_xyt[3 * (k + 1) + 0] - src_xyt[3 * k + 0],
                               src_xyt[3 * (k + 1) + 1] - src_xyt[3 * k + 1]);
        float dt = end_t - src_xyt[3 * k + 2];
        if (acc_tail > 0.48f || dt > 42.0f) break;
        if (acc_tail < 0.08f) continue;
        int ref = (k - 3) > 0 ? (k - 3) : 0;
        float bx = src_xyt[3 * k + 0] - src_xyt[3 * ref + 0];
        float by = src_xyt[3 * k + 1] - src_xyt[3 * ref + 1];
        float b_len = kb_hypot2f(bx, by);
        float tx = end_x - src_xyt[3 * k + 0];
        float ty = end_y - src_xyt[3 * k + 1];
        float t_len = kb_hypot2f(tx, ty);
        if (b_len >= 0.52f && t_len >= 0.08f) {
            if ((bx * tx + by * ty) / (b_len * t_len) < 0.18f) {
                cut_tail = k + 1;
            }
        }
    }
    if (cut_tail >= 3) {
        e = cut_tail;
    }

    /* 2. Head bounce trim */
    if (e >= 5) {
        float hx0 = src_xyt[0], hy0 = src_xyt[1], ht0 = src_xyt[2];
        int cut_head = -1;
        float acc_head = 0.0f;
        int max_k = 4 < (e - 2) ? 4 : (e - 2);
        for (int k = 1; k < max_k; ++k) {
            acc_head += kb_hypot2f(src_xyt[3 * k + 0] - src_xyt[3 * (k - 1) + 0],
                                   src_xyt[3 * k + 1] - src_xyt[3 * (k - 1) + 1]);
            float dt = src_xyt[3 * k + 2] - ht0;
            if (acc_head > 0.38f || dt > 30.0f) break;
            if (acc_head < 0.08f) continue;
            int ref = (k + 3) < (e - 1) ? (k + 3) : (e - 1);
            float bx = src_xyt[3 * ref + 0] - src_xyt[3 * k + 0];
            float by = src_xyt[3 * ref + 1] - src_xyt[3 * k + 1];
            float b_len = kb_hypot2f(bx, by);
            float hx = src_xyt[3 * k + 0] - hx0;
            float hy = src_xyt[3 * k + 1] - hy0;
            float h_len = kb_hypot2f(hx, hy);
            if (b_len >= 0.55f && h_len >= 0.08f) {
                if ((hx * bx + hy * by) / (h_len * b_len) < 0.15f) {
                    cut_head = k;
                }
            }
        }
        if (cut_head > 0 && (e - cut_head) >= 3) {
            s = cut_head;
        }
    }
    *out_start = s;
    *out_len = e - s;
}

int kb_swipe_ctc_resample(
    const float* raw_pts_xyt_seg,
    int n_raw,
    const float* key_cxcyrxry,
    int n_keys,
    float* out_frames_xyt_seg,
    int max_out,
    int* out_is_tap,
    float* out_path_len
) {
    if (!raw_pts_xyt_seg || n_raw <= 0 || !key_cxcyrxry || n_keys != 26 || !out_frames_xyt_seg || max_out < 8) {
        return -1;
    }
    float cx0, cy0, ux, uy, kx[26], ky[26];
    compute_key_cell_frame(key_cxcyrxry, &cx0, &cy0, &ux, &uy, kx, ky);

    float* clean_xyt = (float*)malloc(sizeof(float) * (size_t)n_raw * 3u);
    int* grp_starts = (int*)malloc(sizeof(int) * (size_t)(n_raw + 1));
    int* grp_lens = (int*)malloc(sizeof(int) * (size_t)n_raw);
    if (!clean_xyt || !grp_starts || !grp_lens) {
        free(clean_xyt); free(grp_starts); free(grp_lens);
        return -1;
    }

    int n_clean = 0;
    int n_grps = 0;
    int cur_seg = 0;
    int has_seg = 0;
    float last_t = 0.0f;

    for (int i = 0; i < n_raw; ++i) {
        float rx = raw_pts_xyt_seg[4 * i + 0];
        float ry = raw_pts_xyt_seg[4 * i + 1];
        float rt = raw_pts_xyt_seg[4 * i + 2];
        float rs = raw_pts_xyt_seg[4 * i + 3];
        if (!kb_isfinitef(rx) || !kb_isfinitef(ry) || !kb_isfinitef(rt) || !kb_isfinitef(rs)) continue;
        float x = (rx - cx0) / ux;
        float y = (ry - cy0) / uy;
        if (!has_seg) {
            last_t = rt;
        } else if (rt < last_t) {
            rt = last_t;
        } else {
            last_t = rt;
        }
        int s = kb_rintf_to_int(rs);
        if (!has_seg || s != cur_seg) {
            has_seg = 1;
            cur_seg = s;
            grp_starts[n_grps] = n_clean;
            grp_lens[n_grps] = 1;
            n_grps++;
            clean_xyt[3 * n_clean + 0] = x;
            clean_xyt[3 * n_clean + 1] = y;
            clean_xyt[3 * n_clean + 2] = rt;
            n_clean++;
        } else {
            float px = clean_xyt[3 * (n_clean - 1) + 0];
            float py = clean_xyt[3 * (n_clean - 1) + 1];
            float pt = clean_xyt[3 * (n_clean - 1) + 2];
            float d2 = (x - px) * (x - px) + (y - py) * (y - py);
            if (d2 < 1.0e-6f && kb_fabsf(rt - pt) < 0.5f) continue;
            clean_xyt[3 * n_clean + 0] = x;
            clean_xyt[3 * n_clean + 1] = y;
            clean_xyt[3 * n_clean + 2] = rt;
            n_clean++;
            grp_lens[n_grps - 1]++;
        }
    }

    if (n_grps == 0) {
        free(clean_xyt); free(grp_starts); free(grp_lens);
        return 0;
    }

    int* trim_s = (int*)malloc(sizeof(int) * (size_t)n_grps);
    int* trim_l = (int*)malloc(sizeof(int) * (size_t)n_grps);
    int* grp_tap = (int*)malloc(sizeof(int) * (size_t)n_grps);
    if (!trim_s || !trim_l || !grp_tap) {
        free(clean_xyt); free(grp_starts); free(grp_lens);
        free(trim_s); free(trim_l); free(grp_tap);
        return -1;
    }

    float total_non_tap_len = 0.0f;
    float total_raw_len = 0.0f;
    int all_taps = 1;

    for (int g = 0; g < n_grps; ++g) {
        const float* gp = clean_xyt + 3 * grp_starts[g];
        int gl = grp_lens[g];
        if (gl == 1) {
            trim_s[g] = grp_starts[g];
            trim_l[g] = 1;
            grp_tap[g] = 1;
            continue;
        }
        float raw_len = 0.0f;
        for (int i = 1; i < gl; ++i) {
            raw_len += kb_hypot2f(gp[3 * i + 0] - gp[3 * (i - 1) + 0], gp[3 * i + 1] - gp[3 * (i - 1) + 1]);
        }
        total_raw_len += raw_len;
        float net_disp = kb_hypot2f(gp[3 * (gl - 1) + 0] - gp[0], gp[3 * (gl - 1) + 1] - gp[1]);
        if (raw_len < 0.42f && net_disp < 0.36f) {
            trim_s[g] = grp_starts[g];
            trim_l[g] = gl;
            grp_tap[g] = 1;
        } else {
            all_taps = 0;
            grp_tap[g] = 0;
            int ts = 0, tl = gl;
            trim_hook_substroke(gp, gl, raw_len, &ts, &tl);
            const float* tp = gp + 3 * ts;
            float t_len = 0.0f;
            for (int i = 1; i < tl; ++i) {
                t_len += kb_hypot2f(tp[3 * i + 0] - tp[3 * (i - 1) + 0], tp[3 * i + 1] - tp[3 * (i - 1) + 1]);
            }
            if (t_len <= 1.0e-6f) {
                ts = 0; tl = gl; t_len = raw_len;
            }
            trim_s[g] = grp_starts[g] + ts;
            trim_l[g] = tl;
            total_non_tap_len += t_len;
        }
    }

    if (out_is_tap) *out_is_tap = (n_grps == 1 && all_taps) ? 1 : 0;
    if (out_path_len) *out_path_len = total_raw_len;

    float ds = 0.30f;
    if (n_grps == 1 && !grp_tap[0] && (total_non_tap_len / ds) < 12.0f) {
        ds = total_non_tap_len / 12.0f;
        if (ds < 0.03f) ds = 0.03f;
    } else if ((total_non_tap_len / ds) > 184.0f) {
        ds = total_non_tap_len / 184.0f;
    }

    int cap_tmp = 1024;
    float* tmp_out = (float*)malloc(sizeof(float) * (size_t)cap_tmp * 4u);
    if (!tmp_out) {
        free(clean_xyt); free(grp_starts); free(grp_lens);
        free(trim_s); free(trim_l); free(grp_tap);
        return -1;
    }
    int n_out = 0;

    #define PUSH_FRAME(fx, fy, ft, fseg) do { \
        if (n_out >= cap_tmp) { \
            cap_tmp *= 2; \
            float* nb = (float*)realloc(tmp_out, sizeof(float) * (size_t)cap_tmp * 4u); \
            if (!nb) { free(tmp_out); free(clean_xyt); free(grp_starts); free(grp_lens); free(trim_s); free(trim_l); free(grp_tap); return -1; } \
            tmp_out = nb; \
        } \
        tmp_out[4 * n_out + 0] = cx0 + (fx) * ux; \
        tmp_out[4 * n_out + 1] = cy0 + (fy) * uy; \
        tmp_out[4 * n_out + 2] = (ft); \
        tmp_out[4 * n_out + 3] = (float)(fseg); \
        n_out++; \
    } while (0)

    for (int g = 0; g < n_grps; ++g) {
        const float* gp = clean_xyt + 3 * trim_s[g];
        int gl = trim_l[g];
        if (grp_tap[g]) {
            float mx = 0.0f, my = 0.0f;
            for (int i = 0; i < gl; ++i) { mx += gp[3 * i + 0]; my += gp[3 * i + 1]; }
            mx /= (float)gl; my /= (float)gl;
            float t0 = gp[2], t1 = gp[3 * (gl - 1) + 2];
            PUSH_FRAME(mx, my, t0, g);
            PUSH_FRAME(mx, my, 0.5f * (t0 + t1), g);
            PUSH_FRAME(mx, my, t1, g);
            continue;
        }
        int sub_first_idx = n_out;
        float last_ex = gp[0], last_ey = gp[1], last_et = gp[2];
        PUSH_FRAME(last_ex, last_ey, last_et, g);
        float carry = 0.0f;
        for (int i = 1; i < gl; ++i) {
            float ax = gp[3 * (i - 1) + 0], ay = gp[3 * (i - 1) + 1], at = gp[3 * (i - 1) + 2];
            float bx = gp[3 * i + 0], by = gp[3 * i + 1], bt = gp[3 * i + 2];
            float seg_d = kb_hypot2f(bx - ax, by - ay);
            if (seg_d <= 1.0e-6f) {
                if ((bt - last_et) >= 75.0f) {
                    float mt = 0.5f * (last_et + bt);
                    PUSH_FRAME(bx, by, mt, g);
                    last_ex = bx; last_ey = by; last_et = mt;
                }
                continue;
            }
            float pos = ds - carry;
            while (pos <= seg_d) {
                float r = pos / seg_d;
                float ex = ax + r * (bx - ax);
                float ey = ay + r * (by - ay);
                float et = at + r * (bt - at);
                if ((et - last_et) >= 95.0f) {
                    float mt = 0.5f * (last_et + et);
                    PUSH_FRAME(0.5f * (last_ex + ex), 0.5f * (last_ey + ey), mt, g);
                }
                PUSH_FRAME(ex, ey, et, g);
                last_ex = ex; last_ey = ey; last_et = et;
                pos += ds;
            }
            carry = seg_d - (pos - ds);
        }
        float end_x = gp[3 * (gl - 1) + 0], end_y = gp[3 * (gl - 1) + 1], end_t = gp[3 * (gl - 1) + 2];
        if (kb_hypot2f(end_x - last_ex, end_y - last_ey) > 0.05f * ds || (n_out - sub_first_idx) == 1) {
            PUSH_FRAME(end_x, end_y, end_t, g);
        }
    }
    #undef PUSH_FRAME

    int limit = max_out < KB_MAX_RESAMPLED ? max_out : KB_MAX_RESAMPLED;
    int final_n = n_out;
    if (n_out <= limit) {
        memcpy(out_frames_xyt_seg, tmp_out, sizeof(float) * (size_t)n_out * 4u);
    } else {
        final_n = limit;
        for (int i = 0; i < limit; ++i) {
            float fidx = (float)i * (float)(n_out - 1) / (float)(limit - 1);
            int src_i = kb_rintf_to_int(fidx);
            if (src_i < 0) src_i = 0;
            if (src_i >= n_out) src_i = n_out - 1;
            memcpy(out_frames_xyt_seg + 4 * i, tmp_out + 4 * src_i, sizeof(float) * 4u);
        }
    }

    free(tmp_out);
    free(clean_xyt); free(grp_starts); free(grp_lens);
    free(trim_s); free(trim_l); free(grp_tap);
    return final_n;
}

static void extract_features_70(
    const float* pts_xyt_seg,
    int T,
    const float* key_cxcyrxry,
    float* feats_out /* [T * 70] */
) {
    float cx0, cy0, ux, uy, kx[26], ky[26];
    compute_key_cell_frame(key_cxcyrxry, &cx0, &cy0, &ux, &uy, kx, ky);

    float* X = (float*)malloc(sizeof(float) * (size_t)T * 3u);
    int* SEG = (int*)malloc(sizeof(int) * (size_t)T);
    float* Y = X + T;
    float* TM = X + 2 * T;

    for (int t = 0; t < T; ++t) {
        X[t] = (pts_xyt_seg[4 * t + 0] - cx0) / ux;
        Y[t] = (pts_xyt_seg[4 * t + 1] - cy0) / uy;
        TM[t] = pts_xyt_seg[4 * t + 2];
        SEG[t] = kb_rintf_to_int(pts_xyt_seg[4 * t + 3]);
    }

    float spd_sum = 0.0f;
    for (int t = 0; t < T; ++t) {
        float* row = feats_out + t * KB_FEAT_DIM;
        float xt = X[t], yt = Y[t];
        float min1 = 1.0e9f, min2 = 1.0e9f;
        for (int k = 0; k < 26; ++k) {
            float dx = xt - kx[k];
            float dy = yt - ky[k];
            float d2 = dx * dx + dy * dy;
            if (d2 < min1) { min2 = min1; min1 = d2; }
            else if (d2 < min2) { min2 = d2; }
            row[k] = kb_expf(-1.60f * d2);
            row[26 + k] = 1.0f / (1.0f + 0.50f * d2);
        }
        int has_p = (t > 0) && (SEG[t] == SEG[t - 1]);
        int has_n = (t + 1 < T) && (SEG[t + 1] == SEG[t]);

        float dx_p = has_p ? kb_clampf(xt - X[t - 1], -3.0f, 3.0f) : 0.0f;
        float dy_p = has_p ? kb_clampf(yt - Y[t - 1], -3.0f, 3.0f) : 0.0f;
        float dt_p = has_p ? kb_clampf((TM[t] - TM[t - 1]) / 25.0f, 0.04f, 8.0f) : 0.0f;

        float dx_n = has_n ? kb_clampf(X[t + 1] - xt, -3.0f, 3.0f) : 0.0f;
        float dy_n = has_n ? kb_clampf(Y[t + 1] - yt, -3.0f, 3.0f) : 0.0f;
        float dt_n = has_n ? kb_clampf((TM[t + 1] - TM[t]) / 25.0f, 0.04f, 8.0f) : 0.0f;

        float vx = 0.0f, vy = 0.0f;
        if (has_p && has_n) {
            float den = dt_p + dt_n;
            vx = kb_clampf((dx_p + dx_n) / den, -4.0f, 4.0f);
            vy = kb_clampf((dy_p + dy_n) / den, -4.0f, 4.0f);
        } else if (has_n) {
            vx = kb_clampf(dx_n / dt_n, -4.0f, 4.0f);
            vy = kb_clampf(dy_n / dt_n, -4.0f, 4.0f);
        } else if (has_p) {
            vx = kb_clampf(dx_p / dt_p, -4.0f, 4.0f);
            vy = kb_clampf(dy_p / dt_p, -4.0f, 4.0f);
        }
        float spd = kb_hypot2f(vx, vy);
        spd_sum += spd;

        float lp = kb_hypot2f(dx_p, dy_p);
        float ln = kb_hypot2f(dx_n, dy_n);
        float cos_t = 1.0f, sin_t = 0.0f;
        if (has_p && has_n && lp > 1.0e-4f && ln > 1.0e-4f) {
            float prod = lp * ln;
            cos_t = kb_clampf((dx_p * dx_n + dy_p * dy_n) / prod, -1.0f, 1.0f);
            sin_t = kb_clampf((dx_p * dy_n - dy_p * dx_n) / prod, -1.0f, 1.0f);
        }

        row[52] = kb_clampf(min1, 0.0f, 4.0f);
        row[53] = kb_clampf(min2 - min1, 0.0f, 4.0f);
        row[54] = dx_p;
        row[55] = dy_p;
        row[56] = dx_n;
        row[57] = dy_n;
        row[58] = vx;
        row[59] = vy;
        row[60] = spd;
        row[61] = 0.0f; /* filled in second pass once mean_spd is known */
        row[62] = cos_t;
        row[63] = sin_t;
        row[64] = kb_clampf(dx_n - dx_p, -3.0f, 3.0f);
        row[65] = kb_clampf(dy_n - dy_p, -3.0f, 3.0f);
        row[66] = dt_p;
        row[67] = dt_n;
        row[68] = has_p ? 0.0f : 1.0f;
        row[69] = has_n ? 0.0f : 1.0f;
    }

    float mean_spd = spd_sum / (float)(T > 0 ? T : 1);
    float denom = mean_spd + 0.15f;
    for (int t = 0; t < T; ++t) {
        float* row = feats_out + t * KB_FEAT_DIM;
        row[61] = kb_clampf(row[60] / denom, 0.0f, 4.0f);
    }

    free(X);
    free(SEG);
}

/* ---------------- Neural Forward Pass (SwipeCtcTcnNet) ---------------- */


int kb_swipe_ctc_is_model_loaded(void) {
    if (ensure_model_loaded() == 0 && g_model.loaded) return 1;
    return g_model.loaded ? 1 : 0;
}

int kb_swipe_ctc_load_weights_mem(const uint8_t* data, size_t len) {
    if (!data || len <= 28u) return -1;
    int rc = parse_weights_blob(data, len, &g_model);
    if (rc == 0) {
        __atomic_store_n(&g_model_state, 2, __ATOMIC_RELEASE);
    }
    return rc;
}

int kb_swipe_ctc_score_kinematic(
    const float* pts_xyt_seg,
    int n_pts,
    const float* key_cxcyrxry,
    int n_keys,
    float* out_log_probs_27
) {
    if (!pts_xyt_seg || n_pts <= 0 || !key_cxcyrxry || n_keys != 26 || !out_log_probs_27) {
        return -1;
    }
    float cx0, cy0, ux, uy, kx[26], ky[26];
    compute_key_cell_frame(key_cxcyrxry, &cx0, &cy0, &ux, &uy, kx, ky);

    for (int t = 0; t < n_pts; ++t) {
        float xt = (pts_xyt_seg[4 * t + 0] - cx0) / ux;
        float yt = (pts_xyt_seg[4 * t + 1] - cy0) / uy;
        int seg_t = kb_rintf_to_int(pts_xyt_seg[4 * t + 3]);
        int has_p = (t > 0) && (kb_rintf_to_int(pts_xyt_seg[4 * (t - 1) + 3]) == seg_t);
        int has_n = (t + 1 < n_pts) && (kb_rintf_to_int(pts_xyt_seg[4 * (t + 1) + 3]) == seg_t);

        float weight = 1.0f;
        if (!has_p || !has_n) {
            weight = 1.45f; /* sub-stroke anchor boost */
        } else {
            float px = (pts_xyt_seg[4 * (t - 1) + 0] - cx0) / ux;
            float py = (pts_xyt_seg[4 * (t - 1) + 1] - cy0) / uy;
            float nx = (pts_xyt_seg[4 * (t + 1) + 0] - cx0) / ux;
            float ny = (pts_xyt_seg[4 * (t + 1) + 1] - cy0) / uy;
            float dx1 = xt - px, dy1 = yt - py;
            float dx2 = nx - xt, dy2 = ny - yt;
            float l1 = kb_hypot2f(dx1, dy1), l2 = kb_hypot2f(dx2, dy2);
            if (l1 > 1.0e-4f && l2 > 1.0e-4f) {
                float cos_a = kb_clampf((dx1 * dx2 + dy1 * dy2) / (l1 * l2), -1.0f, 1.0f);
                weight = 0.65f + 0.70f * (0.5f * (1.0f - cos_a));
            }
        }

        float logits[KB_NUM_CLASSES];
        float max_l = -1.0e30f;
        float min_d2 = 1.0e9f;
        for (int k = 0; k < 26; ++k) {
            float dx = (xt - kx[k]) / 0.62f;
            float dy = (yt - ky[k]) / 0.52f;
            float d2 = dx * dx + dy * dy;
            if (d2 < min_d2) min_d2 = d2;
            float lg = -0.85f * d2 * weight;
            logits[k] = lg;
            if (lg > max_l) max_l = lg;
        }
        /* Blank dominates smoothly during fast transit between keys */
        float blank_lg = (!has_p || !has_n) ? (-1.35f) : (-0.55f + 0.35f * kb_clampf(min_d2 - 0.35f, -1.0f, 2.5f));
        logits[KB_BLANK_IDX] = blank_lg;
        if (blank_lg > max_l) max_l = blank_lg;

        float sum_exp = 0.0f;
        for (int c = 0; c < KB_NUM_CLASSES; ++c) {
            sum_exp += kb_expf(logits[c] - max_l);
        }
        float log_z = max_l + kb_logf(sum_exp);
        float* out_row = out_log_probs_27 + t * KB_NUM_CLASSES;
        for (int c = 0; c < KB_NUM_CLASSES; ++c) {
            out_row[c] = logits[c] - log_z;
        }
    }
    return 0;
}

int kb_swipe_ctc_version(void) {
    return KB_ABI_VERSION;
}

int kb_swipe_ctc_score_stream(
    const float* pts_xyt_seg,
    int n_pts,
    const float* key_cxcyrxry,
    int n_keys,
    float* out_log_probs_27
) {
    if (!pts_xyt_seg || n_pts <= 0 || !key_cxcyrxry || n_keys != 26 || !out_log_probs_27) {
        return -1;
    }
    if (ensure_model_loaded() != 0 || !g_model.loaded) {
        return -2;
    }

    const int T = n_pts;
    float* feats = (float*)malloc(sizeof(float) * (size_t)T * KB_FEAT_DIM);
    float* cur = (float*)malloc(sizeof(float) * (size_t)T * KB_CONV_DIM);
    float* normed = (float*)malloc(sizeof(float) * (size_t)T * KB_CONV_DIM);
    if (!feats || !cur || !normed) {
        free(feats); free(cur); free(normed);
        return -3;
    }

    extract_features_70(pts_xyt_seg, T, key_cxcyrxry, feats);

    /* 1. Input Linear(70 -> 192) + LayerNorm + SiLU */
    float tmp[KB_CONV_DIM];
    for (int t = 0; t < T; ++t) {
        const float* ft = feats + t * KB_FEAT_DIM;
        for (int o = 0; o < KB_CONV_DIM; ++o) {
            tmp[o] = dot_avx2(g_model.in_w + o * KB_FEAT_DIM, ft, KB_FEAT_DIM) + g_model.in_b[o];
        }
        float* ct = cur + t * KB_CONV_DIM;
        layernorm_1d(tmp, g_model.in_norm_w, g_model.in_norm_b, ct, KB_CONV_DIM);
        for (int o = 0; o < KB_CONV_DIM; ++o) {
            ct[o] = kb_silu(ct[o]);
        }
    }

    /* 2. 6 Residual Dilated Conv1D(k=3, d=[1,2,4,4,2,1]) + Pointwise Linear Blocks */
    float conv_act[KB_CONV_DIM];
    for (int b = 0; b < KB_NUM_Blocks; ++b) {
        const KbConvBlock* blk = &g_model.blocks[b];
        const int d = blk->dilation;
        for (int t = 0; t < T; ++t) {
            layernorm_1d(cur + t * KB_CONV_DIM, blk->norm_w, blk->norm_b, normed + t * KB_CONV_DIM, KB_CONV_DIM);
        }
        for (int t = 0; t < T; ++t) {
            const float* xm = (t - d >= 0) ? (normed + (t - d) * KB_CONV_DIM) : NULL;
            const float* x0 = normed + t * KB_CONV_DIM;
            const float* xp = (t + d < T) ? (normed + (t + d) * KB_CONV_DIM) : NULL;
            for (int o = 0; o < KB_CONV_DIM; ++o) {
                float acc = blk->conv_b[o] + dot_avx2(blk->conv_tap[1] + o * KB_CONV_DIM, x0, KB_CONV_DIM);
                if (xm) acc += dot_avx2(blk->conv_tap[0] + o * KB_CONV_DIM, xm, KB_CONV_DIM);
                if (xp) acc += dot_avx2(blk->conv_tap[2] + o * KB_CONV_DIM, xp, KB_CONV_DIM);
                conv_act[o] = kb_silu(acc);
            }
            float* ct = cur + t * KB_CONV_DIM;
            for (int o = 0; o < KB_CONV_DIM; ++o) {
                ct[o] += dot_avx2(blk->pw_w + o * KB_CONV_DIM, conv_act, KB_CONV_DIM) + blk->pw_b[o];
            }
        }
    }

    /* 3. Head LayerNorm(192) + Linear(192 -> 27) + log_softmax */
    float hnorm[KB_CONV_DIM];
    float logits[KB_NUM_CLASSES];
    for (int t = 0; t < T; ++t) {
        layernorm_1d(cur + t * KB_CONV_DIM, g_model.head_norm_w, g_model.head_norm_b, hnorm, KB_CONV_DIM);
        float max_l = -1.0e30f;
        for (int c = 0; c < KB_NUM_CLASSES; ++c) {
            float v = (dot_avx2(g_model.head_w + c * KB_CONV_DIM, hnorm, KB_CONV_DIM) + g_model.head_b[c]) * (1.0f / 1.35f);
            if (c == KB_BLANK_IDX) v -= 0.55f;
            logits[c] = v;
            if (v > max_l) max_l = v;
        }
        float sum_exp = 0.0f;
        for (int c = 0; c < KB_NUM_CLASSES; ++c) {
            sum_exp += kb_expf(logits[c] - max_l);
        }
        float log_z = max_l + kb_logf(sum_exp);
        float* out_row = out_log_probs_27 + t * KB_NUM_CLASSES;
        const float* ft_row = feats + t * KB_FEAT_DIM;
        for (int c = 0; c < KB_NUM_CLASSES; ++c) {
            float lp = logits[c] - log_z;
            if (c < 26) {
                /* ft_row[c] == exp(-1.60 * d2_c); when d2_c < 0.80 (ft_row[c] > 0.278),
                   preserve a physical keycap transit floor so collinear keys in real phrases remain recoverable */
                float g = ft_row[c];
                if (g > 0.353f) {
                    float d2_est = -0.625f * kb_logf(g);
                    float pfloor = -2.95f - 2.60f * d2_est;
                    if (lp < pfloor) lp = pfloor;
                }
            }
            out_row[c] = lp;
        }
    }

    free(feats); free(cur); free(normed);
    return 0;
}

/* ---------------- Fast C11 Frame-Synchronous CTC Prefix-Trie + Bigram Decoder ---------------- */

typedef struct {
    int n_nodes;
    int32_t* children;       /* [n_nodes * 26], -1 if none */
    float* min_sub_prior;    /* [n_nodes] */
    int32_t* comp_offsets;   /* [n_nodes + 1] */

    int n_comps;
    int32_t* comp_str_off;   /* [n_comps + 1] */
    char* comp_str_pool;
    float* comp_prior;       /* [n_comps] */
    int32_t* comp_first_syl; /* [n_comps] */
    int32_t* comp_last_syl;  /* [n_comps] */
    int32_t* comp_n_syl;     /* [n_comps] */
    uint8_t* comp_can_loop;  /* [n_comps] */
    uint8_t* comp_last_char; /* [n_comps] 0..25 */

    int n_syls;
    float* bigram_1syl;      /* [n_syls * n_syls] precomputed transition cost for next_n_syl == 1 */
    float* bigram_2syl;      /* [n_syls * n_syls] precomputed transition cost for next_n_syl >= 2 */
} KbCtcTrie;

void kb_swipe_ctc_trie_destroy(void* ptr) {
    if (!ptr) return;
    KbCtcTrie* tr = (KbCtcTrie*)ptr;
    free(tr->children);
    free(tr->min_sub_prior);
    free(tr->comp_offsets);
    free(tr->comp_str_off);
    free(tr->comp_str_pool);
    free(tr->comp_prior);
    free(tr->comp_first_syl);
    free(tr->comp_last_syl);
    free(tr->comp_n_syl);
    free(tr->comp_can_loop);
    free(tr->comp_last_char);
    free(tr->bigram_1syl);
    free(tr->bigram_2syl);
    free(tr);
}

void* kb_swipe_ctc_trie_create(
    int n_nodes,
    const int32_t* children_26,
    const float* min_sub_prior,
    const int32_t* comp_offsets,
    int n_comps,
    const int32_t* comp_str_offsets,
    int str_pool_len,
    const char* comp_str_pool,
    const float* comp_prior,
    const int32_t* comp_first_syl,
    const int32_t* comp_last_syl,
    const int32_t* comp_n_syl,
    const uint8_t* comp_can_loop,
    int n_syls,
    const float* bigram_1syl,
    const float* bigram_2syl
) {
    if (n_nodes <= 0 || n_comps <= 0 || str_pool_len <= 0) return NULL;
    KbCtcTrie* tr = (KbCtcTrie*)calloc(1, sizeof(KbCtcTrie));
    if (!tr) return NULL;
    tr->n_nodes = n_nodes;
    tr->n_comps = n_comps;
    tr->n_syls = n_syls;

    tr->children = (int32_t*)malloc(sizeof(int32_t) * (size_t)n_nodes * 26u);
    tr->min_sub_prior = (float*)malloc(sizeof(float) * (size_t)n_nodes);
    tr->comp_offsets = (int32_t*)malloc(sizeof(int32_t) * (size_t)(n_nodes + 1));
    tr->comp_str_off = (int32_t*)malloc(sizeof(int32_t) * (size_t)(n_comps + 1));
    tr->comp_str_pool = (char*)malloc((size_t)str_pool_len + 1u);
    tr->comp_prior = (float*)malloc(sizeof(float) * (size_t)n_comps);
    tr->comp_first_syl = (int32_t*)malloc(sizeof(int32_t) * (size_t)n_comps);
    tr->comp_last_syl = (int32_t*)malloc(sizeof(int32_t) * (size_t)n_comps);
    tr->comp_n_syl = (int32_t*)malloc(sizeof(int32_t) * (size_t)n_comps);
    tr->comp_can_loop = (uint8_t*)malloc((size_t)n_comps);
    tr->comp_last_char = (uint8_t*)malloc((size_t)n_comps);

    if (n_syls > 0 && bigram_1syl && bigram_2syl) {
        size_t bsz = sizeof(float) * (size_t)n_syls * (size_t)n_syls;
        tr->bigram_1syl = (float*)malloc(bsz);
        tr->bigram_2syl = (float*)malloc(bsz);
        if (!tr->bigram_1syl || !tr->bigram_2syl) { kb_swipe_ctc_trie_destroy(tr); return NULL; }
        memcpy(tr->bigram_1syl, bigram_1syl, bsz);
        memcpy(tr->bigram_2syl, bigram_2syl, bsz);
    }

    if (!tr->children || !tr->min_sub_prior || !tr->comp_offsets || !tr->comp_str_off ||
        !tr->comp_str_pool || !tr->comp_prior || !tr->comp_first_syl || !tr->comp_last_syl ||
        !tr->comp_n_syl || !tr->comp_can_loop || !tr->comp_last_char) {
        kb_swipe_ctc_trie_destroy(tr);
        return NULL;
    }

    memcpy(tr->children, children_26, sizeof(int32_t) * (size_t)n_nodes * 26u);
    memcpy(tr->min_sub_prior, min_sub_prior, sizeof(float) * (size_t)n_nodes);
    memcpy(tr->comp_offsets, comp_offsets, sizeof(int32_t) * (size_t)(n_nodes + 1));
    memcpy(tr->comp_str_off, comp_str_offsets, sizeof(int32_t) * (size_t)(n_comps + 1));
    memcpy(tr->comp_str_pool, comp_str_pool, (size_t)str_pool_len);
    tr->comp_str_pool[str_pool_len] = '\0';
    memcpy(tr->comp_prior, comp_prior, sizeof(float) * (size_t)n_comps);
    memcpy(tr->comp_first_syl, comp_first_syl, sizeof(int32_t) * (size_t)n_comps);
    memcpy(tr->comp_last_syl, comp_last_syl, sizeof(int32_t) * (size_t)n_comps);
    memcpy(tr->comp_n_syl, comp_n_syl, sizeof(int32_t) * (size_t)n_comps);
    memcpy(tr->comp_can_loop, comp_can_loop, (size_t)n_comps);

    for (int c = 0; c < n_comps; ++c) {
        int s = tr->comp_str_off[c];
        int e = tr->comp_str_off[c + 1];
        uint8_t lc = 0;
        for (int p = e - 1; p >= s; --p) {
            char ch = tr->comp_str_pool[p];
            if (ch >= 'a' && ch <= 'z') {
                lc = (uint8_t)(ch - 'a');
                break;
            }
        }
        tr->comp_last_char[c] = lc;
    }
    return tr;
}

static inline float trie_trans_cost(const KbCtcTrie* tr, int prev_syl, int next_syl, int next_n_syl) {
    if (prev_syl < 0 || next_syl < 0 || tr->n_syls <= 0) return 0.0f;
    size_t idx = (size_t)prev_syl * (size_t)tr->n_syls + (size_t)next_syl;
    return (next_n_syl >= 2) ? tr->bigram_2syl[idx] : tr->bigram_1syl[idx];
}

typedef struct {
    int32_t node;
    uint8_t n_parts;
    uint8_t n_syls;
    int8_t last_char;
    uint8_t used;
    int32_t prev_syl;
    int32_t parts[KB_MAX_LOOP_PARTS];
    float pb;
    float pnb;
    float pc;
    float sort_score;
} BeamState;

static inline uint64_t hash_beam_key(int32_t node, uint8_t n_parts, const int32_t* parts) {
    uint64_t h = 1469598103934665603ULL;
    h ^= (uint64_t)(uint32_t)node;
    h *= 1099511628211ULL;
    h ^= (uint64_t)n_parts;
    h *= 1099511628211ULL;
    for (uint8_t i = 0; i < n_parts; ++i) {
        h ^= (uint64_t)(uint32_t)parts[i];
        h *= 1099511628211ULL;
    }
    return h;
}

typedef struct {
    BeamState* slots;
    int cap;   /* power of 2 */
    int count;
    int* active_idx;
} BeamTable;

static int beam_table_init(BeamTable* bt, int cap_pow2) {
    bt->cap = cap_pow2;
    bt->count = 0;
    bt->slots = (BeamState*)calloc((size_t)cap_pow2, sizeof(BeamState));
    bt->active_idx = (int*)malloc(sizeof(int) * (size_t)cap_pow2);
    if (!bt->slots || !bt->active_idx) {
        free(bt->slots); free(bt->active_idx);
        return -1;
    }
    return 0;
}

static void beam_table_clear(BeamTable* bt) {
    for (int i = 0; i < bt->count; ++i) {
        bt->slots[bt->active_idx[i]].used = 0;
    }
    bt->count = 0;
}

static void beam_table_free(BeamTable* bt) {
    free(bt->slots);
    free(bt->active_idx);
}

static void beam_table_upsert(
    BeamTable* bt,
    int32_t node,
    uint8_t n_parts,
    const int32_t* parts,
    float add_pb,
    float add_pnb,
    float pc,
    int8_t last_char,
    int32_t prev_syl,
    uint8_t n_syls
) {
    if (bt->count * 2 >= bt->cap) return;
    uint64_t h = hash_beam_key(node, n_parts, parts);
    int mask = bt->cap - 1;
    int pos = (int)(h & (uint64_t)mask);
    while (bt->slots[pos].used) {
        BeamState* s = &bt->slots[pos];
        if (s->node == node && s->n_parts == n_parts &&
            (n_parts == 0 || memcmp(s->parts, parts, sizeof(int32_t) * n_parts) == 0)) {
            s->pb = kb_logaddexp(s->pb, add_pb);
            s->pnb = kb_logaddexp(s->pnb, add_pnb);
            if (pc < s->pc) {
                s->pc = pc;
                s->prev_syl = prev_syl;
                s->n_syls = n_syls;
            }
            return;
        }
        pos = (pos + 1) & mask;
    }
    BeamState* dst = &bt->slots[pos];
    dst->used = 1;
    dst->node = node;
    dst->n_parts = n_parts;
    dst->n_syls = n_syls;
    dst->last_char = last_char;
    dst->prev_syl = prev_syl;
    if (n_parts > 0) {
        memcpy(dst->parts, parts, sizeof(int32_t) * n_parts);
    }
    dst->pb = add_pb;
    dst->pnb = add_pnb;
    dst->pc = pc;
    bt->active_idx[bt->count++] = pos;
}

static void sort_beam_indices(BeamState* slots, int* idx_arr, int n) {
    /* Fast Shellsort on indices (n <= ~2500, executes in microseconds with zero qsort global state) */
    static const int gaps[] = { 701, 301, 132, 57, 23, 10, 4, 1 };
    for (int gi = 0; gi < 8; ++gi) {
        int gap = gaps[gi];
        for (int i = gap; i < n; ++i) {
            int tmp = idx_arr[i];
            float sc = slots[tmp].sort_score;
            int j = i;
            while (j >= gap && slots[idx_arr[j - gap]].sort_score > sc) {
                idx_arr[j] = idx_arr[j - gap];
                j -= gap;
            }
            idx_arr[j] = tmp;
        }
    }
}

typedef struct {
    char text[128];
    float total;
    float spatial;
    float prior;
} HarvestItem;

int kb_swipe_ctc_decode_trie(
    const void* trie_ptr,
    const float* log_probs_27, /* [T * 27] */
    int T,
    int loop_syllables,
    int beam_width,
    int max_syllables,
    float acoustic_scale,
    float prior_scale,
    int top_k,
    char* out_texts_buf,       /* [top_k * 128] NUL-terminated strings */
    float* out_costs_3         /* [top_k * 3] (total, spatial, prior) */
) {
    if (!trie_ptr || !log_probs_27 || T <= 0 || beam_width <= 0 || top_k <= 0 || !out_texts_buf || !out_costs_3) {
        return -1;
    }
    const KbCtcTrie* tr = (const KbCtcTrie*)trie_ptr;
    if (beam_width > 256) beam_width = 256;
    if (max_syllables > 12) max_syllables = 12;

    BeamTable nxt;
    if (beam_table_init(&nxt, 16384) != 0) return -2;

    BeamState* cur_beam = (BeamState*)malloc(sizeof(BeamState) * (size_t)beam_width);
    if (!cur_beam) { beam_table_free(&nxt); return -2; }

    int cur_n = 1;
    memset(&cur_beam[0], 0, sizeof(BeamState));
    cur_beam[0].node = 0;
    cur_beam[0].n_parts = 0;
    cur_beam[0].n_syls = 0;
    cur_beam[0].last_char = -1;
    cur_beam[0].prev_syl = -1;
    cur_beam[0].pb = 0.0f;
    cur_beam[0].pnb = KB_NEG_INF;
    cur_beam[0].pc = 0.0f;

    for (int t = 0; t < T; ++t) {
        const float* lp = log_probs_27 + t * KB_NUM_CLASSES;
        const float lp_blank = lp[KB_BLANK_IDX];
        beam_table_clear(&nxt);

        for (int bi = 0; bi < cur_n; ++bi) {
            const BeamState* s = &cur_beam[bi];
            float ptot = kb_logaddexp(s->pb, s->pnb);

            /* 1. Blank transition -> stay */
            beam_table_upsert(&nxt, s->node, s->n_parts, s->parts,
                              ptot + lp_blank, KB_NEG_INF, s->pc, s->last_char, s->prev_syl, s->n_syls);

            /* 2. Repeat last_char without advancing -> stay */
            if (s->last_char >= 0 && s->pnb > -1.0e15f) {
                beam_table_upsert(&nxt, s->node, s->n_parts, s->parts,
                                  KB_NEG_INF, s->pnb + lp[(int)s->last_char], s->pc, s->last_char, s->prev_syl, s->n_syls);
            }

            /* 3. Advance into Trie children */
            const int32_t* ch_row = tr->children + (size_t)s->node * 26u;
            for (int c = 0; c < 26; ++c) {
                if (lp[c] < -8.5f && t > 0) continue;
                int32_t v = ch_row[c];
                if (v < 0) continue;
                float src = (c == (int)s->last_char) ? s->pb : ptot;
                if (src <= -1.0e15f) continue;
                float ext_pnb = src + lp[c];

                beam_table_upsert(&nxt, v, s->n_parts, s->parts,
                                  KB_NEG_INF, ext_pnb, s->pc, (int8_t)c, s->prev_syl, s->n_syls);

                if (loop_syllables && s->n_parts < KB_MAX_LOOP_PARTS) {
                    int cs = tr->comp_offsets[v];
                    int ce = tr->comp_offsets[v + 1];
                    for (int ci = cs; ci < ce; ++ci) {
                        if (!tr->comp_can_loop[ci]) continue;
                        int c_ns = tr->comp_n_syl[ci];
                        if ((int)s->n_syls + c_ns > max_syllables) continue;
                        float trans = trie_trans_cost(tr, s->prev_syl, tr->comp_first_syl[ci], c_ns);
                        float npc = s->pc + tr->comp_prior[ci] + trans;
                        int32_t new_parts[KB_MAX_LOOP_PARTS];
                        if (s->n_parts > 0) memcpy(new_parts, s->parts, sizeof(int32_t) * s->n_parts);
                        new_parts[s->n_parts] = ci;
                        beam_table_upsert(&nxt, 0, (uint8_t)(s->n_parts + 1u), new_parts,
                                          KB_NEG_INF, ext_pnb, npc, (int8_t)tr->comp_last_char[ci],
                                          tr->comp_last_syl[ci], (uint8_t)(s->n_syls + c_ns));
                    }
                }
            }
        }

        int n_cand = nxt.count;
        for (int i = 0; i < n_cand; ++i) {
            BeamState* st = &nxt.slots[nxt.active_idx[i]];
            float ac_nll = -kb_logaddexp(st->pb, st->pnb);
            float lookahead = (st->node > 0) ? tr->min_sub_prior[st->node] : 0.0f;
            st->sort_score = acoustic_scale * ac_nll + prior_scale * (st->pc + lookahead);
        }
        if (n_cand > beam_width) {
            sort_beam_indices(nxt.slots, nxt.active_idx, n_cand);
            cur_n = beam_width;
        } else {
            cur_n = n_cand;
        }
        for (int i = 0; i < cur_n; ++i) {
            cur_beam[i] = nxt.slots[nxt.active_idx[i]];
        }
    }

    /* Harvest complete candidates at end of frame T - 1 */
    int max_harv = cur_n * 4 + 16;
    HarvestItem* harv = (HarvestItem*)malloc(sizeof(HarvestItem) * (size_t)max_harv);
    int n_harv = 0;

    #define FORMAT_PARTS_AND_UPSERT(parts_arr, np, tail_comp, sp_cost, pr_cost) do { \
        char buf[128]; \
        int pos_b = 0; \
        for (int pi = 0; pi < (np); ++pi) { \
            int cid = (parts_arr)[pi]; \
            int ss = tr->comp_str_off[cid], ee = tr->comp_str_off[cid + 1]; \
            int sl = ee - ss; \
            if (pi > 0 && pos_b + 1 < 127) buf[pos_b++] = '\''; \
            if (pos_b + sl >= 127) sl = 127 - pos_b; \
            if (sl > 0) { memcpy(buf + pos_b, tr->comp_str_pool + ss, (size_t)sl); pos_b += sl; } \
        } \
        if ((tail_comp) >= 0) { \
            int cid = (tail_comp); \
            int ss = tr->comp_str_off[cid], ee = tr->comp_str_off[cid + 1]; \
            int sl = ee - ss; \
            if ((np) > 0 && pos_b + 1 < 127) buf[pos_b++] = '\''; \
            if (pos_b + sl >= 127) sl = 127 - pos_b; \
            if (sl > 0) { memcpy(buf + pos_b, tr->comp_str_pool + ss, (size_t)sl); pos_b += sl; } \
        } \
        buf[pos_b] = '\0'; \
        if (pos_b > 0) { \
            float tot_c = (sp_cost) + (pr_cost); \
            int found = -1; \
            for (int hi = 0; hi < n_harv; ++hi) { \
                if (strcmp(harv[hi].text, buf) == 0) { found = hi; break; } \
            } \
            if (found >= 0) { \
                if (tot_c < harv[found].total) { \
                    harv[found].total = tot_c; harv[found].spatial = (sp_cost); harv[found].prior = (pr_cost); \
                } \
            } else if (n_harv < max_harv) { \
                memcpy(harv[n_harv].text, buf, (size_t)pos_b + 1u); \
                harv[n_harv].total = tot_c; harv[n_harv].spatial = (sp_cost); harv[n_harv].prior = (pr_cost); \
                n_harv++; \
            } \
        } \
    } while (0)

    for (int bi = 0; bi < cur_n; ++bi) {
        const BeamState* s = &cur_beam[bi];
        float sp = acoustic_scale * (-kb_logaddexp(s->pb, s->pnb));
        if (loop_syllables && s->node == 0 && s->n_parts > 0) {
            float pr = prior_scale * s->pc;
            FORMAT_PARTS_AND_UPSERT(s->parts, (int)s->n_parts, -1, sp, pr);
            continue;
        }
        int cs = tr->comp_offsets[s->node];
        int ce = tr->comp_offsets[s->node + 1];
        for (int ci = cs; ci < ce; ++ci) {
            int c_ns = tr->comp_n_syl[ci];
            if (loop_syllables && ((int)s->n_syls + c_ns > max_syllables)) continue;
            float trans = loop_syllables ? trie_trans_cost(tr, s->prev_syl, tr->comp_first_syl[ci], c_ns) : 0.0f;
            float pr = prior_scale * (s->pc + tr->comp_prior[ci] + trans);
            int np = loop_syllables ? (int)s->n_parts : 0;
            FORMAT_PARTS_AND_UPSERT(s->parts, np, ci, sp, pr);
        }
    }
    #undef FORMAT_PARTS_AND_UPSERT

    /* Insertion sort harvested candidates by (total, text) */
    for (int i = 1; i < n_harv; ++i) {
        HarvestItem key = harv[i];
        int j = i - 1;
        while (j >= 0 && (harv[j].total > key.total ||
               (harv[j].total == key.total && strcmp(harv[j].text, key.text) > 0))) {
            harv[j + 1] = harv[j];
            j--;
        }
        harv[j + 1] = key;
    }

    int out_n = n_harv < top_k ? n_harv : top_k;
    for (int i = 0; i < out_n; ++i) {
        memcpy(out_texts_buf + i * 128, harv[i].text, 128);
        out_costs_3[3 * i + 0] = harv[i].total;
        out_costs_3[3 * i + 1] = harv[i].spatial;
        out_costs_3[3 * i + 2] = harv[i].prior;
    }

    free(harv);
    free(cur_beam);
    beam_table_free(&nxt);
    return out_n;
}
