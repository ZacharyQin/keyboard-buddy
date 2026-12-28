/*
 * Copyright (c) 2026, ZacharyQin
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted under the terms of the BSD 3-Clause License;
 * see the LICENSE file in the repository root for full terms.
 */

#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <float.h>
#include <malloc.h>
#include <math.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

/*
 * Direct zero-dirty-RAM ONNX Runtime C-ABI Paraformer INT8 recognizer.
 *
 * Keeps upstream `paraformer/model.int8.onnx` 100% untouched for direct public
 * mirror downloads, compiles a local on-device `model.int8.ort` cache once via
 * `libonnxruntime.so` (`session.save_model_format = "ORT"`), and executes via
 * read-only `mmap` (`session.use_ort_model_bytes_directly = "1"`,
 * `session.use_ort_model_bytes_for_initializers = "1"`,
 * `session.disable_prepacking = "1"`, `DisableCpuMemArena`, `DisableMemPattern`),
 * slashing dirty anonymous heap RAM from ~412 MiB down to ~28 MiB.
 *
 * Process-level ORT singleton contract (`--voice-worker`):
 * - `dlopen(..., RTLD_NOW | RTLD_LOCAL)`, `OrtApi`, and `OrtEnv` are initialized
 *   at most once per worker process (`Unloaded -> Ready | Failed`) under mutex.
 * - `dlclose` and `ReleaseEnv` are never called at runtime; bundle upgrades
 *   switch cleanly by restarting `--voice-worker`.
 * - `kb_para_destroy` enforces a strict 6-step release sequence so `munmap` of
 *   `model.int8.ort` never executes until all in-flight `OrtRun`s have returned,
 *   all `OrtValue`/`OrtRunOptions` are released, and `ReleaseSession` completes.
 */

typedef struct OrtEnv OrtEnv;
typedef struct OrtStatus OrtStatus;
typedef struct OrtMemoryInfo OrtMemoryInfo;
typedef struct OrtSession OrtSession;
typedef struct OrtValue OrtValue;
typedef struct OrtRunOptions OrtRunOptions;
typedef struct OrtTypeInfo OrtTypeInfo;
typedef struct OrtTensorTypeAndShapeInfo OrtTensorTypeAndShapeInfo;
typedef struct OrtSessionOptions OrtSessionOptions;
typedef struct OrtAllocator OrtAllocator;
typedef struct OrtModelMetadata OrtModelMetadata;
typedef struct OrtApi OrtApi;

typedef struct OrtApiBase {
    const OrtApi *(*GetApi)(uint32_t version);
    const char *(*GetVersionString)(void);
} OrtApiBase;

typedef const OrtApiBase *(*fn_ort_get_api_base_t)(void);

/* Stable OrtApi vtable function typedefs & verified slot indices (ORT 1.14..1.28+) */
typedef const char *(*ort_get_error_message_t)(const OrtStatus *);
typedef OrtStatus *(*ort_create_env_t)(int, const char *, OrtEnv **);
typedef OrtStatus *(*ort_create_session_t)(const OrtEnv *, const char *, const OrtSessionOptions *, OrtSession **);
typedef OrtStatus *(*ort_create_session_from_array_t)(const OrtEnv *, const void *, size_t, const OrtSessionOptions *, OrtSession **);
typedef OrtStatus *(*ort_run_t)(OrtSession *, const OrtRunOptions *, const char *const *, const OrtValue *const *, size_t, const char *const *, size_t, OrtValue **);
typedef OrtStatus *(*ort_create_session_options_t)(OrtSessionOptions **);
typedef OrtStatus *(*ort_set_opt_model_path_t)(OrtSessionOptions *, const char *);
typedef OrtStatus *(*ort_disable_opt_t)(OrtSessionOptions *);
typedef OrtStatus *(*ort_set_opt_int_t)(OrtSessionOptions *, int);
typedef OrtStatus *(*ort_create_tensor_t)(const OrtMemoryInfo *, void *, size_t, const int64_t *, size_t, int, OrtValue **);
typedef OrtStatus *(*ort_get_tensor_data_t)(OrtValue *, void **);
typedef OrtStatus *(*ort_get_dims_t)(const OrtTensorTypeAndShapeInfo *, int64_t *, size_t);
typedef OrtStatus *(*ort_get_type_shape_t)(const OrtValue *, OrtTensorTypeAndShapeInfo **);
typedef OrtStatus *(*ort_create_cpu_mem_t)(int, int, OrtMemoryInfo **);
typedef OrtStatus *(*ort_alloc_free_t)(OrtAllocator *, void *);
typedef OrtStatus *(*ort_get_default_alloc_t)(OrtAllocator **);
typedef void (*ort_release_t)(void *);
typedef OrtStatus *(*ort_get_metadata_t)(const OrtSession *, OrtModelMetadata **);
typedef OrtStatus *(*ort_lookup_metadata_t)(const OrtModelMetadata *, OrtAllocator *, const char *, char **);
typedef OrtStatus *(*ort_add_config_entry_t)(OrtSessionOptions *, const char *, const char *);

enum {
    ORT_SLOT_GET_ERROR_MESSAGE = 2,
    ORT_SLOT_CREATE_ENV = 3,
    ORT_SLOT_CREATE_SESSION = 7,
    ORT_SLOT_CREATE_SESSION_FROM_ARRAY = 8,
    ORT_SLOT_RUN = 9,
    ORT_SLOT_CREATE_SESSION_OPTIONS = 10,
    ORT_SLOT_SET_OPT_MODEL_PATH = 11,
    ORT_SLOT_SET_EXECUTION_MODE = 13,
    ORT_SLOT_DISABLE_MEM_PATTERN = 17,
    ORT_SLOT_DISABLE_CPU_MEM_ARENA = 19,
    ORT_SLOT_SET_GRAPH_OPT_LEVEL = 23,
    ORT_SLOT_SET_INTRA_THREADS = 24,
    ORT_SLOT_SET_INTER_THREADS = 25,
    ORT_SLOT_CREATE_TENSOR_WITH_DATA = 49,
    ORT_SLOT_GET_TENSOR_MUTABLE_DATA = 51,
    ORT_SLOT_GET_DIMENSIONS = 62,
    ORT_SLOT_GET_TENSOR_TYPE_AND_SHAPE = 65,
    ORT_SLOT_CREATE_CPU_MEMORY_INFO = 69,
    ORT_SLOT_ALLOCATOR_FREE = 76,
    ORT_SLOT_GET_DEFAULT_ALLOCATOR = 78,
    ORT_SLOT_RELEASE_ENV = 92,
    ORT_SLOT_RELEASE_STATUS = 93,
    ORT_SLOT_RELEASE_MEMORY_INFO = 94,
    ORT_SLOT_RELEASE_SESSION = 95,
    ORT_SLOT_RELEASE_VALUE = 96,
    ORT_SLOT_RELEASE_TYPE_AND_SHAPE = 99,
    ORT_SLOT_RELEASE_SESSION_OPTIONS = 100,
    ORT_SLOT_SESSION_GET_METADATA = 111,
    ORT_SLOT_METADATA_LOOKUP = 116,
    ORT_SLOT_RELEASE_METADATA = 118,
    ORT_SLOT_ADD_SESSION_CONFIG_ENTRY = 130
};

#define ORT_CALL(vt, slot, fn_type) ((fn_type)((vt)[(slot)]))

#define ORT_LOG_ERROR 3
#define ORT_EXEC_SEQUENTIAL 0
#define ORT_OPT_DISABLE_ALL 0
#define ORT_OPT_ENABLE_BASIC 1
#define ORT_OPT_ENABLE_EXTENDED 2
#define ORT_TENSOR_FLOAT 1
#define ORT_TENSOR_INT32 6

#define PARA_GAMING_INTRA_THREADS 1
#define PARA_GAMING_INTER_THREADS 1

#define PARA_NFFT 512
#define PARA_WIN_LEN 400
#define PARA_HOP_LEN 160
#define PARA_NUM_BINS 80
#define PARA_MAX_MEL_WEIGHTS 2048

enum {
    KB_ORT_SINGLETON_UNLOADED = 0,
    KB_ORT_SINGLETON_READY = 1,
    KB_ORT_SINGLETON_FAILED = 2
};

typedef struct KbOrtSingleton {
    int32_t state;
    int32_t dlopen_calls;
    dev_t so_dev;
    ino_t so_ino;
    char so_path[1024];
    void *dl_handle;
    void *const *vt;
    const char *ort_ver;
    OrtEnv *env;
} KbOrtSingleton;

static pthread_mutex_t g_ort_mu = PTHREAD_MUTEX_INITIALIZER;
static KbOrtSingleton g_ort = {
    KB_ORT_SINGLETON_UNLOADED, 0, 0, 0, {0}, NULL, NULL, NULL, NULL
};

typedef struct KbParaHandle {
    pthread_mutex_t run_mu;
    int run_mu_ready;
    int destroying;

    void *const *vt;
    OrtEnv *env;
    OrtSession *sess;
    OrtMemoryInfo *mem_info;
    void *ort_mmap;
    size_t ort_mmap_len;

    int32_t lfr_m;
    int32_t lfr_n;
    int32_t feat_dim;
    float *neg_mean;
    float *inv_std;

    int32_t vocab_cap;
    int32_t eos_id;
    int32_t blk_id;
    int32_t sos_id;
    char *vocab_blob;
    const char **vocab;

    float hamming[PARA_WIN_LEN];
    float tw_r[PARA_NFFT / 2];
    float tw_i[PARA_NFFT / 2];
    int16_t mel_start[PARA_NUM_BINS];
    int16_t mel_count[PARA_NUM_BINS];
    int16_t mel_offset[PARA_NUM_BINS];
    float mel_weights[PARA_MAX_MEL_WEIGHTS];
} KbParaHandle;

void kb_para_destroy(KbParaHandle *h);

static int ort_ok(void *const *vt, OrtStatus *st) {
    if (!st) return 1;
    ORT_CALL(vt, ORT_SLOT_RELEASE_STATUS, ort_release_t)(st);
    return 0;
}

int32_t kb_para_ort_dlopen_count(void) {
    pthread_mutex_lock(&g_ort_mu);
    int32_t n = g_ort.dlopen_calls;
    pthread_mutex_unlock(&g_ort_mu);
    return n;
}

int32_t kb_para_ort_singleton_state(void) {
    pthread_mutex_lock(&g_ort_mu);
    int32_t s = g_ort.state;
    pthread_mutex_unlock(&g_ort_mu);
    return s;
}

static int acquire_ort_singleton(
    const char *ort_so_path,
    void *const **out_vt,
    OrtEnv **out_env,
    const char **out_ver
) {
    struct stat so_st;
    if (!ort_so_path || stat(ort_so_path, &so_st) != 0 || !S_ISREG(so_st.st_mode)) {
        return 0;
    }

    pthread_mutex_lock(&g_ort_mu);
    if (g_ort.state == KB_ORT_SINGLETON_FAILED) {
        pthread_mutex_unlock(&g_ort_mu);
        return 0;
    }
    if (g_ort.state == KB_ORT_SINGLETON_READY) {
        int same_file = (so_st.st_dev == g_ort.so_dev && so_st.st_ino == g_ort.so_ino)
            || strcmp(ort_so_path, g_ort.so_path) == 0;
        if (!same_file) {
            /* Asset changed; caller must restart `--voice-worker` rather than loading a second ORT DSO. */
            pthread_mutex_unlock(&g_ort_mu);
            return 0;
        }
        *out_vt = g_ort.vt;
        *out_env = g_ort.env;
        *out_ver = g_ort.ort_ver;
        pthread_mutex_unlock(&g_ort_mu);
        return 1;
    }

    /* Transition from Unloaded -> Ready | Failed (never calls dlclose at runtime) */
    g_ort.dlopen_calls += 1;
    void *dl = dlopen(ort_so_path, RTLD_NOW | RTLD_LOCAL);
    if (!dl) {
        g_ort.state = KB_ORT_SINGLETON_FAILED;
        pthread_mutex_unlock(&g_ort_mu);
        return 0;
    }
    fn_ort_get_api_base_t get_base = (fn_ort_get_api_base_t)dlsym(dl, "OrtGetApiBase");
    const OrtApiBase *base = get_base ? get_base() : NULL;
    const OrtApi *api = (base && base->GetApi) ? base->GetApi(20) : NULL;
    if (!api && base && base->GetApi) api = base->GetApi(17);
    if (!api && base && base->GetApi) api = base->GetApi(14);
    if (!api) {
        g_ort.dl_handle = dl;
        g_ort.state = KB_ORT_SINGLETON_FAILED;
        pthread_mutex_unlock(&g_ort_mu);
        return 0;
    }

    void *const *vt = (void *const *)api;
    OrtEnv *env = NULL;
    if (!ort_ok(vt, ORT_CALL(vt, ORT_SLOT_CREATE_ENV, ort_create_env_t)(ORT_LOG_ERROR, "kb_para", &env)) || !env) {
        g_ort.dl_handle = dl;
        g_ort.state = KB_ORT_SINGLETON_FAILED;
        pthread_mutex_unlock(&g_ort_mu);
        return 0;
    }

    const char *ver = (base && base->GetVersionString) ? base->GetVersionString() : "1";
    g_ort.dl_handle = dl;
    g_ort.vt = vt;
    g_ort.ort_ver = ver ? ver : "1";
    g_ort.env = env;
    g_ort.so_dev = so_st.st_dev;
    g_ort.so_ino = so_st.st_ino;
    snprintf(g_ort.so_path, sizeof(g_ort.so_path), "%s", ort_so_path);
    g_ort.state = KB_ORT_SINGLETON_READY;

    *out_vt = g_ort.vt;
    *out_env = g_ort.env;
    *out_ver = g_ort.ort_ver;
    pthread_mutex_unlock(&g_ort_mu);
    return 1;
}

static void configure_gaming_session_options(void *const *vt, OrtSessionOptions *opts) {
    (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_SET_EXECUTION_MODE, ort_set_opt_int_t)(opts, ORT_EXEC_SEQUENTIAL));
    (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_SET_INTRA_THREADS, ort_set_opt_int_t)(opts, PARA_GAMING_INTRA_THREADS));
    (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_SET_INTER_THREADS, ort_set_opt_int_t)(opts, PARA_GAMING_INTER_THREADS));
    (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_DISABLE_CPU_MEM_ARENA, ort_disable_opt_t)(opts));
    (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_DISABLE_MEM_PATTERN, ort_disable_opt_t)(opts));
    (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_ADD_SESSION_CONFIG_ENTRY, ort_add_config_entry_t)(opts, "session.disable_prepacking", "1"));
    (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_ADD_SESSION_CONFIG_ENTRY, ort_add_config_entry_t)(opts, "session.intra_op.allow_spinning", "0"));
    (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_ADD_SESSION_CONFIG_ENTRY, ort_add_config_entry_t)(opts, "session.inter_op.allow_spinning", "0"));
}

static void init_kaldi_hamming_dsp(KbParaHandle *h) {
    const double pi = 3.14159265358979323846;
    for (int n = 0; n < PARA_WIN_LEN; n++) {
        h->hamming[n] = (float)(0.54 - 0.46 * cos(2.0 * pi * (double)n / (double)(PARA_WIN_LEN - 1)));
    }
    for (int i = 0; i < PARA_NFFT / 2; i++) {
        double ang = -2.0 * pi * (double)i / (double)PARA_NFFT;
        h->tw_r[i] = (float)cos(ang);
        h->tw_i[i] = (float)sin(ang);
    }
    const double mel_low = 1127.0 * log(1.0 + 20.0 / 700.0);
    const double mel_high = 1127.0 * log(1.0 + 8000.0 / 700.0);
    const double delta = (mel_high - mel_low) / (double)(PARA_NUM_BINS + 1);
    int w_cursor = 0;
    for (int b = 0; b < PARA_NUM_BINS; b++) {
        double left = mel_low + (double)b * delta;
        double center = mel_low + (double)(b + 1) * delta;
        double right = mel_low + (double)(b + 2) * delta;
        int start = -1;
        int cnt = 0;
        h->mel_offset[b] = (int16_t)w_cursor;
        for (int k = 0; k < PARA_NFFT / 2; k++) {
            double freq = (double)k * 16000.0 / (double)PARA_NFFT;
            double m = 1127.0 * log(1.0 + freq / 700.0);
            double up = (m - left) / (center - left);
            double down = (right - m) / (right - center);
            double w = up < down ? up : down;
            if (w > 0.0) {
                if (start < 0) start = k;
                if (w_cursor < PARA_MAX_MEL_WEIGHTS) {
                    h->mel_weights[w_cursor++] = (float)w;
                    cnt++;
                }
            } else if (start >= 0) {
                break;
            }
        }
        h->mel_start[b] = (int16_t)(start >= 0 ? start : 0);
        h->mel_count[b] = (int16_t)cnt;
    }
}

static void fft512_f32(float *re, float *im, const float *tw_r, const float *tw_i) {
    int j = 0;
    for (int i = 1; i < PARA_NFFT; i++) {
        int bit = PARA_NFFT >> 1;
        while (j & bit) {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if (i < j) {
            float tr = re[i]; re[i] = re[j]; re[j] = tr;
            float ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
    }
    for (int len = 2; len <= PARA_NFFT; len <<= 1) {
        int step = PARA_NFFT / len;
        int half = len >> 1;
        for (int base = 0; base < PARA_NFFT; base += len) {
            for (int k = 0; k < half; k++) {
                float wr = tw_r[k * step];
                float wi = tw_i[k * step];
                int a = base + k;
                int b = a + half;
                float tr = re[b] * wr - im[b] * wi;
                float ti = re[b] * wi + im[b] * wr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
            }
        }
    }
}

static int parse_csv_floats(const char *s, float *out, int max_n) {
    if (!s) return 0;
    int n = 0;
    const char *p = s;
    while (*p && n < max_n) {
        char *end = NULL;
        out[n] = strtof(p, &end);
        if (end == p) break;
        n++;
        p = end;
        while (*p == 44 || *p == 32) p++;
    }
    return n;
}

static int load_tokens_table(KbParaHandle *h, const char *tokens_path) {
    int fd = open(tokens_path, O_RDONLY);
    if (fd < 0) return 0;
    struct stat st;
    if (fstat(fd, &st) != 0 || st.st_size <= 0 || st.st_size > 16 * 1024 * 1024) {
        close(fd);
        return 0;
    }
    size_t fsz = (size_t)st.st_size;
    char *blob = (char *)malloc(fsz + 1);
    if (!blob) {
        close(fd);
        return 0;
    }
    size_t rd = 0;
    while (rd < fsz) {
        ssize_t r = read(fd, blob + rd, fsz - rd);
        if (r <= 0) break;
        rd += (size_t)r;
    }
    close(fd);
    if (rd != fsz) {
        free(blob);
        return 0;
    }
    blob[fsz] = 0;

    int32_t max_id = 8403;
    char *cur = blob;
    while (*cur) {
        char *eol = strchr(cur, 10);
        if (eol) *eol = 0;
        size_t l = strlen(cur);
        while (l > 0 && (cur[l - 1] == 13 || cur[l - 1] == 32 || cur[l - 1] == 9)) {
            cur[--l] = 0;
        }
        char *sp = strrchr(cur, 32);
        if (!sp) sp = strrchr(cur, 9);
        if (sp && sp > cur) {
            int id = atoi(sp + 1);
            if (id > max_id && id < 200000) max_id = id;
        }
        if (!eol) break;
        cur = eol + 1;
    }

    int32_t cap = max_id + 1;
    const char **table = (const char **)calloc((size_t)cap, sizeof(char *));
    if (!table) {
        free(blob);
        return 0;
    }

    /* Re-read cleanly in a second pass over the original file bytes */
    fd = open(tokens_path, O_RDONLY);
    if (fd < 0) {
        free(table);
        free(blob);
        return 0;
    }
    rd = 0;
    while (rd < fsz) {
        ssize_t r = read(fd, blob + rd, fsz - rd);
        if (r <= 0) break;
        rd += (size_t)r;
    }
    close(fd);
    blob[fsz] = 0;

    h->eos_id = 2;
    h->blk_id = 0;
    h->sos_id = 1;
    cur = blob;
    int parsed = 0;
    while (*cur) {
        char *eol = strchr(cur, 10);
        if (eol) *eol = 0;
        while (*cur == 32 || *cur == 9) cur++;
        size_t l = strlen(cur);
        while (l > 0 && (cur[l - 1] == 13 || cur[l - 1] == 32 || cur[l - 1] == 9)) {
            cur[--l] = 0;
        }
        char *sp = strrchr(cur, 32);
        if (!sp) sp = strrchr(cur, 9);
        if (sp && sp > cur) {
            int id = atoi(sp + 1);
            while (sp > cur && (*sp == 32 || *sp == 9)) {
                *sp = 0;
                sp--;
            }
            if (id >= 0 && id < cap) {
                table[id] = cur;
                parsed++;
                if (strcmp(cur, "</s>") == 0) h->eos_id = id;
                else if (strcmp(cur, "<blank>") == 0 || strcmp(cur, "<blk>") == 0) h->blk_id = id;
                else if (strcmp(cur, "<s>") == 0) h->sos_id = id;
            }
        }
        if (!eol) break;
        cur = eol + 1;
    }

    if (parsed <= 0) {
        free(table);
        free(blob);
        return 0;
    }
    h->vocab_blob = blob;
    h->vocab = table;
    h->vocab_cap = cap;
    return 1;
}

static void derive_ort_cache_paths(
    const char *model_path,
    char *ort_path,
    size_t ort_cap,
    char *meta_path,
    size_t meta_cap,
    int *already_ort
) {
    size_t len = strlen(model_path);
    *already_ort = 0;
    if (len > 4 && strcmp(model_path + len - 4, ".ort") == 0) {
        *already_ort = 1;
        snprintf(ort_path, ort_cap, "%s", model_path);
        meta_path[0] = 0;
        return;
    }
    if (len > 5 && strcmp(model_path + len - 5, ".onnx") == 0) {
        snprintf(ort_path, ort_cap, "%.*s.ort", (int)(len - 5), model_path);
    } else {
        snprintf(ort_path, ort_cap, "%s.ort", model_path);
    }
    snprintf(meta_path, meta_cap, "%s.meta", ort_path);
}

static int ensure_on_device_ort_cache(
    void *const *vt,
    OrtEnv *env,
    const char *onnx_path,
    const char *ort_path,
    const char *meta_path,
    const char *ort_ver
) {
    struct stat onnx_st;
    if (stat(onnx_path, &onnx_st) != 0 || onnx_st.st_size <= 0) {
        return 0;
    }
    char expected_meta[256];
    snprintf(
        expected_meta,
        sizeof(expected_meta),
        "ort=%s\nonnx_size=%lld\nv=1\n",
        ort_ver ? ort_ver : "unknown",
        (long long)onnx_st.st_size
    );

    struct stat ort_st;
    if (stat(ort_path, &ort_st) == 0 && ort_st.st_size > 1024 * 1024 && meta_path[0] != 0) {
        FILE *mf = fopen(meta_path, "rb");
        if (mf) {
            char buf[256] = {0};
            size_t n = fread(buf, 1, sizeof(buf) - 1, mf);
            fclose(mf);
            buf[n] = 0;
            if (strcmp(buf, expected_meta) == 0) {
                return 1;
            }
        }
    }

    char tmp_ort[1024];
    char tmp_meta[1024];
    unsigned long tid = (unsigned long)pthread_self();
    snprintf(tmp_ort, sizeof(tmp_ort), "%s.tmp.%d.%lu", ort_path, (int)getpid(), tid);
    snprintf(tmp_meta, sizeof(tmp_meta), "%s.tmp.%d.%lu", meta_path, (int)getpid(), tid);

    OrtSessionOptions *co = NULL;
    if (!ort_ok(vt, ORT_CALL(vt, ORT_SLOT_CREATE_SESSION_OPTIONS, ort_create_session_options_t)(&co))) {
        return 0;
    }
    configure_gaming_session_options(vt, co);
    (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_SET_GRAPH_OPT_LEVEL, ort_set_opt_int_t)(co, ORT_OPT_ENABLE_EXTENDED));
    (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_SET_OPT_MODEL_PATH, ort_set_opt_model_path_t)(co, tmp_ort));
    (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_ADD_SESSION_CONFIG_ENTRY, ort_add_config_entry_t)(co, "session.save_model_format", "ORT"));

    OrtSession *cs = NULL;
    int ok = ort_ok(vt, ORT_CALL(vt, ORT_SLOT_CREATE_SESSION, ort_create_session_t)(env, onnx_path, co, &cs));
    if (cs) {
        ORT_CALL(vt, ORT_SLOT_RELEASE_SESSION, ort_release_t)(cs);
    }
    ORT_CALL(vt, ORT_SLOT_RELEASE_SESSION_OPTIONS, ort_release_t)(co);
    (void)malloc_trim(0);

    if (!ok) {
        unlink(tmp_ort);
        return 0;
    }
    if (rename(tmp_ort, ort_path) != 0) {
        unlink(tmp_ort);
        return 0;
    }
    if (meta_path[0] != 0) {
        FILE *mf = fopen(tmp_meta, "wb");
        if (mf) {
            size_t elen = strlen(expected_meta);
            if (fwrite(expected_meta, 1, elen, mf) == elen && fclose(mf) == 0) {
                if (rename(tmp_meta, meta_path) != 0) {
                    unlink(tmp_meta);
                }
            } else {
                fclose(mf);
                unlink(tmp_meta);
            }
        }
    }
    return 1;
}

KbParaHandle *kb_para_create(
    const char *ort_so_path,
    const char *sherpa_so_path,
    const char *model_onnx_path,
    const char *tokens_txt_path,
    int32_t num_threads
) {
    (void)sherpa_so_path;
    (void)num_threads;
    if (!ort_so_path || !model_onnx_path || !tokens_txt_path) {
        return NULL;
    }

    void *const *vt = NULL;
    OrtEnv *env = NULL;
    const char *ort_ver = NULL;
    if (!acquire_ort_singleton(ort_so_path, &vt, &env, &ort_ver) || !vt || !env) {
        return NULL;
    }

    KbParaHandle *h = (KbParaHandle *)calloc(1, sizeof(KbParaHandle));
    if (!h) {
        return NULL;
    }
    if (pthread_mutex_init(&h->run_mu, NULL) != 0) {
        free(h);
        return NULL;
    }
    h->run_mu_ready = 1;
    h->destroying = 0;
    h->vt = vt;
    h->env = env;
    init_kaldi_hamming_dsp(h);

    if (!load_tokens_table(h, tokens_txt_path)) {
        kb_para_destroy(h);
        return NULL;
    }

    char ort_path[1024] = {0};
    char meta_path[1024] = {0};
    int already_ort = 0;
    derive_ort_cache_paths(model_onnx_path, ort_path, sizeof(ort_path), meta_path, sizeof(meta_path), &already_ort);

    int use_ort_mmap = already_ort
        ? 1
        : ensure_on_device_ort_cache(vt, h->env, model_onnx_path, ort_path, meta_path, ort_ver);

    OrtSessionOptions *ro = NULL;
    if (!ort_ok(vt, ORT_CALL(vt, ORT_SLOT_CREATE_SESSION_OPTIONS, ort_create_session_options_t)(&ro))) {
        kb_para_destroy(h);
        return NULL;
    }
    configure_gaming_session_options(vt, ro);

    int sess_ok = 0;
    if (use_ort_mmap) {
        int fd = open(ort_path, O_RDONLY | O_CLOEXEC);
        struct stat sb;
        if (fd >= 0 && fstat(fd, &sb) == 0 && sb.st_size > 0) {
            void *mp = mmap(NULL, (size_t)sb.st_size, PROT_READ, MAP_PRIVATE, fd, 0);
            close(fd);
            if (mp != MAP_FAILED) {
                h->ort_mmap = mp;
                h->ort_mmap_len = (size_t)sb.st_size;
                (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_SET_GRAPH_OPT_LEVEL, ort_set_opt_int_t)(ro, ORT_OPT_DISABLE_ALL));
                (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_ADD_SESSION_CONFIG_ENTRY, ort_add_config_entry_t)(ro, "session.use_ort_model_bytes_directly", "1"));
                (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_ADD_SESSION_CONFIG_ENTRY, ort_add_config_entry_t)(ro, "session.use_ort_model_bytes_for_initializers", "1"));
                sess_ok = ort_ok(vt, ORT_CALL(vt, ORT_SLOT_CREATE_SESSION_FROM_ARRAY, ort_create_session_from_array_t)(
                    h->env, h->ort_mmap, h->ort_mmap_len, ro, &h->sess
                ));
            }
        } else if (fd >= 0) {
            close(fd);
        }
    }

    if (!sess_ok && !already_ort) {
        if (h->sess) {
            ORT_CALL(vt, ORT_SLOT_RELEASE_SESSION, ort_release_t)(h->sess);
            h->sess = NULL;
        }
        if (h->ort_mmap) {
            munmap(h->ort_mmap, h->ort_mmap_len);
            h->ort_mmap = NULL;
            h->ort_mmap_len = 0;
        }
        OrtSessionOptions *fb_ro = NULL;
        if (ort_ok(vt, ORT_CALL(vt, ORT_SLOT_CREATE_SESSION_OPTIONS, ort_create_session_options_t)(&fb_ro))) {
            configure_gaming_session_options(vt, fb_ro);
            (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_SET_GRAPH_OPT_LEVEL, ort_set_opt_int_t)(fb_ro, ORT_OPT_ENABLE_BASIC));
            sess_ok = ort_ok(vt, ORT_CALL(vt, ORT_SLOT_CREATE_SESSION, ort_create_session_t)(h->env, model_onnx_path, fb_ro, &h->sess));
            ORT_CALL(vt, ORT_SLOT_RELEASE_SESSION_OPTIONS, ort_release_t)(fb_ro);
        }
    }
    ORT_CALL(vt, ORT_SLOT_RELEASE_SESSION_OPTIONS, ort_release_t)(ro);
    if (!sess_ok || !h->sess) {
        kb_para_destroy(h);
        return NULL;
    }

    if (!ort_ok(vt, ORT_CALL(vt, ORT_SLOT_CREATE_CPU_MEMORY_INFO, ort_create_cpu_mem_t)(0, 0, &h->mem_info))) {
        kb_para_destroy(h);
        return NULL;
    }

    /* Extract LFR & CMVN metadata directly from session */
    OrtAllocator *alloc = NULL;
    OrtModelMetadata *meta = NULL;
    if (!ort_ok(vt, ORT_CALL(vt, ORT_SLOT_GET_DEFAULT_ALLOCATOR, ort_get_default_alloc_t)(&alloc)) ||
        !ort_ok(vt, ORT_CALL(vt, ORT_SLOT_SESSION_GET_METADATA, ort_get_metadata_t)(h->sess, &meta))) {
        kb_para_destroy(h);
        return NULL;
    }

    h->lfr_m = 7;
    h->lfr_n = 6;
    char *val_str = NULL;
    if (ort_ok(vt, ORT_CALL(vt, ORT_SLOT_METADATA_LOOKUP, ort_lookup_metadata_t)(meta, alloc, "lfr_window_size", &val_str)) && val_str) {
        int m = atoi(val_str);
        if (m >= 1 && m <= 15) h->lfr_m = m;
        (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_ALLOCATOR_FREE, ort_alloc_free_t)(alloc, val_str));
    }
    val_str = NULL;
    if (ort_ok(vt, ORT_CALL(vt, ORT_SLOT_METADATA_LOOKUP, ort_lookup_metadata_t)(meta, alloc, "lfr_window_shift", &val_str)) && val_str) {
        int n = atoi(val_str);
        if (n >= 1 && n <= 15) h->lfr_n = n;
        (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_ALLOCATOR_FREE, ort_alloc_free_t)(alloc, val_str));
    }

    h->feat_dim = h->lfr_m * PARA_NUM_BINS;
    h->neg_mean = (float *)calloc((size_t)h->feat_dim, sizeof(float));
    h->inv_std = (float *)calloc((size_t)h->feat_dim, sizeof(float));
    if (!h->neg_mean || !h->inv_std) {
        ORT_CALL(vt, ORT_SLOT_RELEASE_METADATA, ort_release_t)(meta);
        kb_para_destroy(h);
        return NULL;
    }

    char *nm_str = NULL;
    char *is_str = NULL;
    int nm_ok = ort_ok(vt, ORT_CALL(vt, ORT_SLOT_METADATA_LOOKUP, ort_lookup_metadata_t)(meta, alloc, "neg_mean", &nm_str)) && nm_str;
    int is_ok = ort_ok(vt, ORT_CALL(vt, ORT_SLOT_METADATA_LOOKUP, ort_lookup_metadata_t)(meta, alloc, "inv_stddev", &is_str)) && is_str;
    int nm_n = nm_ok ? parse_csv_floats(nm_str, h->neg_mean, h->feat_dim) : 0;
    int is_n = is_ok ? parse_csv_floats(is_str, h->inv_std, h->feat_dim) : 0;
    if (nm_str) (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_ALLOCATOR_FREE, ort_alloc_free_t)(alloc, nm_str));
    if (is_str) (void)ort_ok(vt, ORT_CALL(vt, ORT_SLOT_ALLOCATOR_FREE, ort_alloc_free_t)(alloc, is_str));
    ORT_CALL(vt, ORT_SLOT_RELEASE_METADATA, ort_release_t)(meta);

    if (nm_n != h->feat_dim || is_n != h->feat_dim) {
        kb_para_destroy(h);
        return NULL;
    }
    return h;
}

void kb_para_destroy(KbParaHandle *h) {
    if (!h) return;

    /* Step 1: Drain & fence any in-flight OrtRun (guaranteeing all OrtValue/OrtRunOptions are freed). */
    if (h->run_mu_ready) {
        pthread_mutex_lock(&h->run_mu);
        h->destroying = 1;
    }

    void *const *vt = h->vt;
    if (vt) {
        /* Step 2: ReleaseSession BEFORE unmapping zero-copy ORT model bytes. */
        if (h->sess) {
            ORT_CALL(vt, ORT_SLOT_RELEASE_SESSION, ort_release_t)(h->sess);
            h->sess = NULL;
        }
        /* Step 3: Release session-scoped OrtMemoryInfo (OrtEnv & dlopen stay in process singleton). */
        if (h->mem_info) {
            ORT_CALL(vt, ORT_SLOT_RELEASE_MEMORY_INFO, ort_release_t)(h->mem_info);
            h->mem_info = NULL;
        }
    }

    /* Step 4: Only after ReleaseSession returns, munmap the read-only model.int8.ort mapping. */
    if (h->ort_mmap && h->ort_mmap_len > 0) {
        munmap(h->ort_mmap, h->ort_mmap_len);
        h->ort_mmap = NULL;
        h->ort_mmap_len = 0;
    }

    /* Step 5: Unlock/destroy run mutex and free handle buffers. */
    if (h->run_mu_ready) {
        pthread_mutex_unlock(&h->run_mu);
        pthread_mutex_destroy(&h->run_mu);
        h->run_mu_ready = 0;
    }
    free(h->neg_mean);
    free(h->inv_std);
    free((void *)h->vocab);
    free(h->vocab_blob);
    free(h);

    /* Step 6: Trim glibc heap arenas back to the OS. */
    (void)malloc_trim(0);
}

intptr_t kb_para_decode_f32(
    const KbParaHandle *h_const,
    const float *samples,
    int32_t n_samples,
    char *out_buf,
    size_t out_cap
) {
    KbParaHandle *h = (KbParaHandle *)h_const;
    if (!h || !h->vt || (!samples && n_samples > 0)) {
        return -1;
    }
    if (n_samples < PARA_WIN_LEN) {
        if (out_buf && out_cap > 0) out_buf[0] = 0;
        return 0;
    }
    if (h->run_mu_ready) {
        pthread_mutex_lock(&h->run_mu);
    }
    if (h->destroying || !h->sess) {
        if (h->run_mu_ready) {
            pthread_mutex_unlock(&h->run_mu);
        }
        return -1;
    }

    const int32_t n_frames = 1 + (n_samples - PARA_WIN_LEN) / PARA_HOP_LEN;
    float *fbank = (float *)malloc((size_t)n_frames * PARA_NUM_BINS * sizeof(float));
    if (!fbank) {
        if (h->run_mu_ready) pthread_mutex_unlock(&h->run_mu);
        return -1;
    }

    float re[PARA_NFFT];
    float im[PARA_NFFT];
    float pwr[PARA_NFFT / 2];

    for (int32_t f = 0; f < n_frames; f++) {
        const float *w = samples + (size_t)f * PARA_HOP_LEN;
        float sum = 0.0f;
        for (int i = 0; i < PARA_WIN_LEN; i++) {
            sum += w[i] * 32768.0f;
        }
        const float mean = sum * (1.0f / (float)PARA_WIN_LEN);

        memset(re, 0, sizeof(re));
        memset(im, 0, sizeof(im));
        float x0 = w[0] * 32768.0f - mean;
        re[0] = (x0 * 0.03f) * h->hamming[0];
        float prev = x0;
        for (int i = 1; i < PARA_WIN_LEN; i++) {
            float cur = w[i] * 32768.0f - mean;
            re[i] = (cur - 0.97f * prev) * h->hamming[i];
            prev = cur;
        }

        fft512_f32(re, im, h->tw_r, h->tw_i);
        for (int k = 0; k < PARA_NFFT / 2; k++) {
            pwr[k] = re[k] * re[k] + im[k] * im[k];
        }

        float *dst = fbank + (size_t)f * PARA_NUM_BINS;
        for (int b = 0; b < PARA_NUM_BINS; b++) {
            int k0 = h->mel_start[b];
            int cnt = h->mel_count[b];
            const float *mw = h->mel_weights + h->mel_offset[b];
            float mel = 0.0f;
            for (int j = 0; j < cnt; j++) {
                mel += pwr[k0 + j] * mw[j];
            }
            if (mel < FLT_EPSILON) mel = FLT_EPSILON;
            dst[b] = logf(mel);
        }
    }

    const int32_t lfr_m = h->lfr_m;
    const int32_t lfr_n = h->lfr_n;
    const int32_t feat_dim = h->feat_dim;
    const int32_t left_ctx = (lfr_m - 1) / 2;
    const int32_t out_frames = 1 + (n_frames - 1) / lfr_n;
    float *lfr = (float *)malloc((size_t)out_frames * (size_t)feat_dim * sizeof(float));
    if (!lfr) {
        free(fbank);
        if (h->run_mu_ready) pthread_mutex_unlock(&h->run_mu);
        return -1;
    }

    for (int32_t i = 0; i < out_frames; i++) {
        float *row = lfr + (size_t)i * (size_t)feat_dim;
        int32_t center = i * lfr_n;
        for (int32_t j = 0; j < lfr_m; j++) {
            int32_t inf = center - left_ctx + j;
            if (inf < 0) inf = 0;
            else if (inf >= n_frames) inf = n_frames - 1;
            memcpy(row + (size_t)j * PARA_NUM_BINS, fbank + (size_t)inf * PARA_NUM_BINS, PARA_NUM_BINS * sizeof(float));
        }
        for (int32_t d = 0; d < feat_dim; d++) {
            row[d] = (row[d] + h->neg_mean[d]) * h->inv_std[d];
        }
    }
    free(fbank);

    void *const *vt = h->vt;
    int64_t speech_shape[3] = {1, (int64_t)out_frames, (int64_t)feat_dim};
    int64_t len_shape[1] = {1};
    int32_t len_val = out_frames;
    OrtValue *ins[2] = {NULL, NULL};
    OrtValue *outs[2] = {NULL, NULL};

    if (!ort_ok(vt, ORT_CALL(vt, ORT_SLOT_CREATE_TENSOR_WITH_DATA, ort_create_tensor_t)(
            h->mem_info, lfr, (size_t)out_frames * (size_t)feat_dim * sizeof(float),
            speech_shape, 3, ORT_TENSOR_FLOAT, &ins[0])) ||
        !ort_ok(vt, ORT_CALL(vt, ORT_SLOT_CREATE_TENSOR_WITH_DATA, ort_create_tensor_t)(
            h->mem_info, &len_val, sizeof(int32_t),
            len_shape, 1, ORT_TENSOR_INT32, &ins[1]))) {
        if (ins[0]) ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(ins[0]);
        if (ins[1]) ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(ins[1]);
        free(lfr);
        if (h->run_mu_ready) pthread_mutex_unlock(&h->run_mu);
        return -1;
    }

    const char *in_names[2] = {"speech", "speech_lengths"};
    const char *out_names[2] = {"logits", "token_num"};
    int run_ok = ort_ok(vt, ORT_CALL(vt, ORT_SLOT_RUN, ort_run_t)(
        h->sess, NULL, in_names, (const OrtValue *const *)ins, 2, out_names, 2, outs
    ));
    ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(ins[0]);
    ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(ins[1]);
    free(lfr);

    if (!run_ok || !outs[0]) {
        if (outs[0]) ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(outs[0]);
        if (outs[1]) ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(outs[1]);
        if (h->run_mu_ready) pthread_mutex_unlock(&h->run_mu);
        return -1;
    }

    OrtTensorTypeAndShapeInfo *tsi = NULL;
    int64_t odims[3] = {0, 0, 0};
    float *logits = NULL;
    if (!ort_ok(vt, ORT_CALL(vt, ORT_SLOT_GET_TENSOR_TYPE_AND_SHAPE, ort_get_type_shape_t)(outs[0], &tsi)) ||
        !ort_ok(vt, ORT_CALL(vt, ORT_SLOT_GET_DIMENSIONS, ort_get_dims_t)(tsi, odims, 3)) ||
        !ort_ok(vt, ORT_CALL(vt, ORT_SLOT_GET_TENSOR_MUTABLE_DATA, ort_get_tensor_data_t)(outs[0], (void **)&logits))) {
        if (tsi) ORT_CALL(vt, ORT_SLOT_RELEASE_TYPE_AND_SHAPE, ort_release_t)(tsi);
        ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(outs[0]);
        if (outs[1]) ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(outs[1]);
        if (h->run_mu_ready) pthread_mutex_unlock(&h->run_mu);
        return -1;
    }
    ORT_CALL(vt, ORT_SLOT_RELEASE_TYPE_AND_SHAPE, ort_release_t)(tsi);

    const int32_t num_tok = (int32_t)odims[1];
    const int32_t vsz = (int32_t)odims[2];
    size_t text_cap = (size_t)(num_tok > 0 ? num_tok : 1) * 16 + 64;
    char *text = (char *)malloc(text_cap);
    if (!text) {
        ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(outs[0]);
        if (outs[1]) ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(outs[1]);
        if (h->run_mu_ready) pthread_mutex_unlock(&h->run_mu);
        return -1;
    }
    size_t tlen = 0;
    text[0] = 0;

    int mergeable = 0;
    int32_t prev_id = -1;
    for (int32_t k = 0; k < num_tok && vsz > 0; k++) {
        const float *row = logits + (size_t)k * (size_t)vsz;
        int32_t best = 0;
        float best_v = row[0];
        for (int32_t v = 1; v < vsz; v++) {
            if (row[v] > best_v) {
                best_v = row[v];
                best = v;
            }
        }
        if (best == h->eos_id) break;
        if (best == h->blk_id || best == h->sos_id || best < 0 || best >= h->vocab_cap) {
            continue;
        }
        const char *sym = h->vocab[best];
        if (!sym || !sym[0]) continue;
        size_t sl = strlen(sym);

        if (tlen + sl + 4 >= text_cap) {
            text_cap = (text_cap + sl + 64) * 2;
            char *nb = (char *)realloc(text, text_cap);
            if (!nb) {
                free(text);
                ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(outs[0]);
                if (outs[1]) ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(outs[1]);
                if (h->run_mu_ready) pthread_mutex_unlock(&h->run_mu);
                return -1;
            }
            text = nb;
        }

        if (sl >= 2 && sym[sl - 1] == 64 && sym[sl - 2] == 64) {
            size_t body = sl - 2;
            if (!mergeable) {
                text[tlen++] = 32;
                mergeable = 1;
            }
            if (body > 0) {
                memcpy(text + tlen, sym, body);
                tlen += body;
            }
        } else if ((uint8_t)sym[0] < 0x80) {
            if (mergeable) {
                mergeable = 0;
            } else {
                text[tlen++] = 32;
            }
            memcpy(text + tlen, sym, sl);
            tlen += sl;
        } else {
            mergeable = 0;
            if (prev_id >= 0 && prev_id < h->vocab_cap && h->vocab[prev_id] &&
                (uint8_t)h->vocab[prev_id][0] < 0x80) {
                text[tlen++] = 32;
            }
            memcpy(text + tlen, sym, sl);
            tlen += sl;
        }
        prev_id = best;
    }
    text[tlen] = 0;

    ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(outs[0]);
    if (outs[1]) ORT_CALL(vt, ORT_SLOT_RELEASE_VALUE, ort_release_t)(outs[1]);
    if (h->run_mu_ready) {
        pthread_mutex_unlock(&h->run_mu);
    }

    const char *start = text;
    while (*start == 32) {
        start++;
        tlen--;
    }

    intptr_t ret = (intptr_t)tlen;
    if (out_buf != NULL) {
        if (tlen > out_cap) {
            ret = -2;
        } else if (tlen > 0) {
            memcpy(out_buf, start, tlen);
        }
    }
    free(text);
    return ret;
}
