#define _GNU_SOURCE
#include "c-api.h"
#include <dlfcn.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef const SherpaOnnxOfflineRecognizer *(*fn_create_rec_t)(const SherpaOnnxOfflineRecognizerConfig *);
typedef void (*fn_destroy_rec_t)(const SherpaOnnxOfflineRecognizer *);
typedef const SherpaOnnxOfflineStream *(*fn_create_stream_t)(const SherpaOnnxOfflineRecognizer *);
typedef void (*fn_destroy_stream_t)(const SherpaOnnxOfflineStream *);
typedef void (*fn_accept_wave_t)(const SherpaOnnxOfflineStream *, int32_t, const float *, int32_t);
typedef void (*fn_decode_stream_t)(const SherpaOnnxOfflineRecognizer *, const SherpaOnnxOfflineStream *);
typedef const SherpaOnnxOfflineRecognizerResult *(*fn_get_result_t)(const SherpaOnnxOfflineStream *);
typedef void (*fn_destroy_result_t)(const SherpaOnnxOfflineRecognizerResult *);

typedef struct KbParaHandle {
    void *ort_dl;
    void *sherpa_dl;
    const SherpaOnnxOfflineRecognizer *rec;
    fn_destroy_rec_t fn_destroy_rec;
    fn_create_stream_t fn_create_stream;
    fn_destroy_stream_t fn_destroy_stream;
    fn_accept_wave_t fn_accept_wave;
    fn_decode_stream_t fn_decode_stream;
    fn_get_result_t fn_get_result;
    fn_destroy_result_t fn_destroy_result;
} KbParaHandle;

KbParaHandle *kb_para_create(
    const char *ort_so_path,
    const char *sherpa_so_path,
    const char *model_onnx_path,
    const char *tokens_txt_path,
    int32_t num_threads
) {
    if (!ort_so_path || !sherpa_so_path || !model_onnx_path || !tokens_txt_path) {
        return NULL;
    }
    void *ort_dl = dlopen(ort_so_path, RTLD_NOW | RTLD_GLOBAL);
    if (!ort_dl) {
        return NULL;
    }
    void *sherpa_dl = dlopen(sherpa_so_path, RTLD_NOW | RTLD_LOCAL);
    if (!sherpa_dl) {
        dlclose(ort_dl);
        return NULL;
    }

    fn_create_rec_t fn_create_rec = (fn_create_rec_t)dlsym(sherpa_dl, "SherpaOnnxCreateOfflineRecognizer");
    fn_destroy_rec_t fn_destroy_rec = (fn_destroy_rec_t)dlsym(sherpa_dl, "SherpaOnnxDestroyOfflineRecognizer");
    fn_create_stream_t fn_create_stream = (fn_create_stream_t)dlsym(sherpa_dl, "SherpaOnnxCreateOfflineStream");
    fn_destroy_stream_t fn_destroy_stream = (fn_destroy_stream_t)dlsym(sherpa_dl, "SherpaOnnxDestroyOfflineStream");
    fn_accept_wave_t fn_accept_wave = (fn_accept_wave_t)dlsym(sherpa_dl, "SherpaOnnxAcceptWaveformOffline");
    fn_decode_stream_t fn_decode_stream = (fn_decode_stream_t)dlsym(sherpa_dl, "SherpaOnnxDecodeOfflineStream");
    fn_get_result_t fn_get_result = (fn_get_result_t)dlsym(sherpa_dl, "SherpaOnnxGetOfflineStreamResult");
    fn_destroy_result_t fn_destroy_result = (fn_destroy_result_t)dlsym(sherpa_dl, "SherpaOnnxDestroyOfflineRecognizerResult");

    if (!fn_create_rec || !fn_destroy_rec || !fn_create_stream || !fn_destroy_stream ||
        !fn_accept_wave || !fn_decode_stream || !fn_get_result || !fn_destroy_result) {
        dlclose(sherpa_dl);
        dlclose(ort_dl);
        return NULL;
    }

    SherpaOnnxOfflineRecognizerConfig cfg;
    memset(&cfg, 0, sizeof(cfg));
    cfg.feat_config.sample_rate = 16000;
    cfg.feat_config.feature_dim = 80;
    cfg.model_config.paraformer.model = model_onnx_path;
    cfg.model_config.tokens = tokens_txt_path;
    cfg.model_config.num_threads = num_threads > 0 ? num_threads : 2;
    cfg.model_config.debug = 0;
    cfg.model_config.provider = "cpu";
    cfg.decoding_method = "greedy_search";

    const SherpaOnnxOfflineRecognizer *rec = fn_create_rec(&cfg);
    if (!rec) {
        dlclose(sherpa_dl);
        dlclose(ort_dl);
        return NULL;
    }

    KbParaHandle *h = (KbParaHandle *)calloc(1, sizeof(KbParaHandle));
    if (!h) {
        fn_destroy_rec(rec);
        dlclose(sherpa_dl);
        dlclose(ort_dl);
        return NULL;
    }
    h->ort_dl = ort_dl;
    h->sherpa_dl = sherpa_dl;
    h->rec = rec;
    h->fn_destroy_rec = fn_destroy_rec;
    h->fn_create_stream = fn_create_stream;
    h->fn_destroy_stream = fn_destroy_stream;
    h->fn_accept_wave = fn_accept_wave;
    h->fn_decode_stream = fn_decode_stream;
    h->fn_get_result = fn_get_result;
    h->fn_destroy_result = fn_destroy_result;
    return h;
}

void kb_para_destroy(KbParaHandle *h) {
    if (!h) return;
    if (h->rec && h->fn_destroy_rec) {
        h->fn_destroy_rec(h->rec);
    }
    free(h);
}

intptr_t kb_para_decode_f32(
    const KbParaHandle *h,
    const float *samples,
    int32_t n_samples,
    char *out_buf,
    size_t out_cap
) {
    if (!h || !h->rec || (!samples && n_samples > 0)) {
        return -1;
    }
    const SherpaOnnxOfflineStream *stream = h->fn_create_stream(h->rec);
    if (!stream) {
        return -1;
    }
    h->fn_accept_wave(stream, 16000, samples, n_samples);
    h->fn_decode_stream(h->rec, stream);
    const SherpaOnnxOfflineRecognizerResult *res = h->fn_get_result(stream);
    if (!res || !res->text) {
        if (res) h->fn_destroy_result(res);
        h->fn_destroy_stream(stream);
        return 0;
    }
    size_t len = strlen(res->text);
    intptr_t ret = (intptr_t)len;
    if (out_buf != NULL) {
        if (len > out_cap) {
            ret = -2;
        } else if (len > 0) {
            memcpy(out_buf, res->text, len);
        }
    }
    h->fn_destroy_result(res);
    h->fn_destroy_stream(stream);
    return ret;
}
