#!/usr/bin/env python3
# SPDX-License-Identifier: BSD-3-Clause
"""Deterministic zero-dependency exporter for Keyboard Buddy Stage-4b `bert_mlm.aicb` (`AICB v1`, kind=1).

Converts an immutable Hugging Face `BertForMaskedLM` checkpoint — either legacy PyTorch
`pytorch_model.bin` (default: `shibing624/macbert4csc-base-chinese` revision `615e6e09ef9a69ec487bc7c641ec3a311e2c11b9`
`model.safetensors`, Apache-2.0, fine-tuned from `hfl/chinese-macbert-base` revision
`a986e004d2a7f2a1c2f5a3edef4e20604a974ed1`) or legacy `pytorch_model.bin` — into the exact 64-byte-aligned zero-copy mmap `AICB v1 (kind=1)`
binary consumed by `scripts/build-voice-offline/src/bert_clean.rs` and
`backend-rs/src/offline_voice/bert_clean.rs`.

Uses pure Python 3 + a C11 IEEE-754 `lrintf` quantization kernel (`cc -O3 -fno-fast-math`)
including strided 2D transpose handling (for TensorFlow->PyTorch converted checkpoints with
`stride == [1, rows]`) so any auditor can reproduce `bert_mlm.aicb` byte-for-byte from the
public SHA-256-verified upstream checkpoint.
"""
from __future__ import annotations

import argparse
import collections
import ctypes
import hashlib
import io
import json
import os
from pathlib import Path
import pickle
import shutil
import struct
import subprocess
import tempfile

EXPECTED_DEFAULT_INPUT_SHA256 = "73df11fd36fb7595aa29fb04182bebe108793357cb577c0bbe35f9ab0a8635e4"
EXPECTED_DEFAULT_INPUT_SIZE = 409_189_104

BERT_VOCAB = 21128
BERT_MAX_POS = 512
BERT_TYPE_VOCAB = 2
BERT_D = 768
BERT_HEADS = 12
BERT_FF = 3072
BERT_LAYERS = 12

C_QUANT_SRC = r"""
#include <math.h>
#include <stddef.h>
#include <stdint.h>

void transpose_f32_2d(
    const float *src,
    size_t rows,
    size_t cols,
    size_t stride0,
    size_t stride1,
    float *dst
) {
    for (size_t r = 0; r < rows; ++r) {
        float *drow = dst + r * cols;
        for (size_t c = 0; c < cols; ++c) {
            drow[c] = src[r * stride0 + c * stride1];
        }
    }
}

void quantize_emb_u8(
    const float *src,
    size_t n,
    uint8_t *dst,
    float *out_scale,
    uint8_t *out_zp
) {
    float min_v = 0.0f;
    float max_v = 0.0f;
    for (size_t i = 0; i < n; ++i) {
        float v = src[i];
        if (v < min_v) min_v = v;
        if (v > max_v) max_v = v;
    }
    float span = max_v - min_v;
    float scale = (span > 1e-12f) ? (span / 255.0f) : 1.0f;
    int zp_i = (int)lrintf(-min_v / scale);
    if (zp_i < 0) zp_i = 0;
    if (zp_i > 255) zp_i = 255;
    uint8_t zp = (uint8_t)zp_i;
    float inv = 1.0f / scale;
    for (size_t i = 0; i < n; ++i) {
        int q = (int)lrintf(src[i] * inv + (float)zp);
        if (q < 0) q = 0;
        if (q > 255) q = 255;
        dst[i] = (uint8_t)q;
    }
    *out_scale = scale;
    *out_zp = zp;
}

void quantize_linear_per_row_i8(
    const float *src,
    size_t rows,
    size_t cols,
    int8_t *dst_w,
    float *dst_scales
) {
    for (size_t r = 0; r < rows; ++r) {
        const float *row = src + r * cols;
        int8_t *qrow = dst_w + r * cols;
        float max_abs = 0.0f;
        for (size_t c = 0; c < cols; ++c) {
            float a = fabsf(row[c]);
            if (a > max_abs) max_abs = a;
        }
        float scale = (max_abs > 1e-12f) ? (max_abs / 127.0f) : 1.0f;
        float inv = 1.0f / scale;
        for (size_t c = 0; c < cols; ++c) {
            int q = (int)lrintf(row[c] * inv);
            if (q < -127) q = -127;
            if (q > 127) q = 127;
            qrow[c] = (int8_t)q;
        }
        dst_scales[r] = scale;
    }
}
"""


def _compile_c_quantizer() -> tuple[ctypes.CDLL, tempfile.TemporaryDirectory[str]]:
    cc = shutil.which("cc") or shutil.which("gcc") or shutil.which("clang")
    if not cc:
        raise RuntimeError("A C compiler (cc/gcc/clang) is required for deterministic IEEE-754 lrintf quantization")
    tdir = tempfile.TemporaryDirectory(prefix="kb-aicb-quant-")
    c_file = Path(tdir.name) / "quant.c"
    so_file = Path(tdir.name) / "libquant.so"
    c_file.write_text(C_QUANT_SRC, encoding="utf-8")
    subprocess.run(
        [cc, "-O3", "-fno-fast-math", "-shared", "-fPIC", str(c_file), "-o", str(so_file), "-lm"],
        check=True,
    )
    lib = ctypes.CDLL(str(so_file))
    lib.transpose_f32_2d.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.c_size_t,
        ctypes.c_size_t,
        ctypes.c_size_t,
        ctypes.c_void_p,
    ]
    lib.quantize_emb_u8.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_float),
        ctypes.POINTER(ctypes.c_uint8),
    ]
    lib.quantize_linear_per_row_i8.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.c_size_t,
        ctypes.c_void_p,
        ctypes.c_void_p,
    ]
    return lib, tdir


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(8 * 1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


class _ClassTag:
    def __init__(self, module: str, name: str) -> None:
        self.qualname = f"{module}.{name}"

    def __call__(self, *args: object) -> tuple[str, str, tuple[object, ...]]:
        return ("CALL", self.qualname, args)


class _LegacyTorchUnpickler(pickle.Unpickler):
    def persistent_load(self, pid: object) -> tuple[str, object]:
        return ("PERSIST", pid)

    def find_class(self, module: str, name: str) -> object:
        if module == "collections" and name == "OrderedDict":
            return collections.OrderedDict
        return _ClassTag(module, name)


class CheckpointTensorReader:
    """Zero-dependency reader for both legacy PyTorch `pytorch_model.bin` and `.safetensors`."""

    def __init__(self, path: Path, c_lib: ctypes.CDLL) -> None:
        self.raw = path.read_bytes()
        self.c_lib = c_lib
        # name -> (dtype, shape, stride_or_none, byte_start, byte_end)
        self.tensors: dict[str, tuple[str, list[int], list[int] | None, int, int]] = {}
        if len(self.raw) >= 16 and self.raw[:2] == b"\x80\x02":
            self.format = "pytorch-legacy-pickle-1001"
            self._parse_legacy_pytorch_bin()
        else:
            self.format = "safetensors"
            self._parse_safetensors()

    def _parse_safetensors(self) -> None:
        if len(self.raw) < 8:
            raise ValueError("Invalid safetensors file (too small)")
        hdr_len = struct.unpack("<Q", self.raw[:8])[0]
        data_base = 8 + hdr_len
        header: dict[str, dict[str, object]] = json.loads(self.raw[8:data_base].decode("utf-8"))
        for k, meta in header.items():
            if k == "__metadata__" or not isinstance(meta, dict):
                continue
            dtype = str(meta.get("dtype"))
            shape = [int(x) for x in meta.get("shape", [])]  # type: ignore[union-attr]
            s_off, e_off = meta["data_offsets"]  # type: ignore[misc]
            self.tensors[k] = (dtype, shape, None, data_base + int(s_off), data_base + int(e_off))

    def _parse_legacy_pytorch_bin(self) -> None:
        buf = io.BytesIO(self.raw)
        magic = pickle.load(buf)
        proto = pickle.load(buf)
        _sys_info = pickle.load(buf)
        if magic != 0x1950A86A20F9469CFC6C or proto != 1001:
            raise ValueError(f"Unsupported legacy PyTorch pickle header: magic={magic!r} proto={proto!r}")
        state_dict = _LegacyTorchUnpickler(buf).load()
        storage_keys = pickle.load(buf)
        key_dtype: dict[object, str] = {}
        tensor_specs: list[tuple[str, object, int, list[int], list[int]]] = []
        for tname, val in state_dict.items():
            args = val[2]
            pid = args[0][1]
            storage_cls = pid[1].qualname
            s_key = pid[2]
            storage_offset = int(args[1])
            shape = [int(x) for x in args[2]]
            stride = [int(x) for x in args[3]]
            if "FloatStorage" in storage_cls:
                dt = "F32"
            elif "LongStorage" in storage_cls:
                dt = "I64"
            else:
                raise ValueError(f"Unsupported PyTorch storage class {storage_cls!r} for {tname!r}")
            key_dtype[s_key] = dt
            tensor_specs.append((str(tname), s_key, storage_offset, shape, stride))

        storage_spans: dict[object, tuple[str, int, int]] = {}
        pos = buf.tell()
        for sk in storage_keys:
            dt = key_dtype[sk]
            elem_bytes = 8 if dt == "I64" else 4
            n_elems = struct.unpack_from("<q", self.raw, pos)[0]
            pos += 8
            byte_len = n_elems * elem_bytes
            storage_spans[sk] = (dt, pos, pos + byte_len)
            pos += byte_len
        if pos != len(self.raw):
            raise ValueError(f"PyTorch storage stream end {pos} != file length {len(self.raw)}")

        for tname, sk, storage_offset, shape, stride in tensor_specs:
            dt, s_start, s_end = storage_spans[sk]
            elem_bytes = 8 if dt == "I64" else 4
            max_index = 0
            for dim, st_v in zip(shape, stride):
                if dim > 0:
                    max_index += (dim - 1) * st_v
            req_elems = (max_index + 1) if all(d > 0 for d in shape) else 0
            t_start = s_start + storage_offset * elem_bytes
            t_end = t_start + req_elems * elem_bytes
            if t_end > s_end:
                raise ValueError(f"Tensor {tname!r} span [{t_start}, {t_end}) exceeds storage end {s_end}")
            self.tensors[tname] = (dt, shape, stride, t_start, t_end)

    def has(self, name: str) -> bool:
        return name in self.tensors

    def get_f32_bytes(self, name: str, expected_shape: list[int]) -> bytes:
        hit = self.tensors.get(name)
        if hit is None:
            raise KeyError(f"Missing required tensor {name!r} in checkpoint")
        dtype, shape, stride, s_off, e_off = hit
        if dtype != "F32":
            raise ValueError(f"Tensor {name!r} must have dtype F32, got {dtype!r}")
        if shape != expected_shape:
            raise ValueError(f"Tensor {name!r} shape mismatch: expected {expected_shape}, got {shape}")
        raw_slice = self.raw[s_off:e_off]
        if stride is None:
            return raw_slice
        if len(shape) == 1:
            if stride != [1]:
                raise ValueError(f"Unsupported 1D stride {stride} on {name!r}")
            return raw_slice
        if len(shape) == 2:
            rows, cols = shape
            if stride == [cols, 1]:
                return raw_slice
            src_buf = (ctypes.c_char * len(raw_slice)).from_buffer_copy(raw_slice)
            dst_buf = (ctypes.c_float * (rows * cols))()
            self.c_lib.transpose_f32_2d(
                ctypes.cast(src_buf, ctypes.c_void_p),
                rows,
                cols,
                stride[0],
                stride[1],
                ctypes.cast(dst_buf, ctypes.c_void_p),
            )
            return bytes(dst_buf)
        raise ValueError(f"Unsupported tensor rank {len(shape)} on {name!r}")


def export_bert_mlm_aicb(
    input_checkpoint: Path,
    output_aicb: Path,
    expected_input_sha256: str | None = None,
) -> dict[str, object]:
    actual_in_size = input_checkpoint.stat().st_size
    actual_in_sha = sha256_file(input_checkpoint)
    if expected_input_sha256 and actual_in_sha.lower() != expected_input_sha256.lower():
        raise ValueError(
            f"Input checkpoint SHA-256 mismatch: expected {expected_input_sha256}, got {actual_in_sha}"
        )

    lib, _tmp_guard = _compile_c_quantizer()
    st = CheckpointTensorReader(input_checkpoint, lib)

    def quant_emb(f32_bytes: bytes, n_elems: int) -> tuple[bytes, float, int]:
        src_buf = (ctypes.c_char * len(f32_bytes)).from_buffer_copy(f32_bytes)
        dst_buf = (ctypes.c_uint8 * n_elems)()
        sc = ctypes.c_float(0.0)
        zp = ctypes.c_uint8(0)
        lib.quantize_emb_u8(
            ctypes.cast(src_buf, ctypes.c_void_p),
            n_elems,
            ctypes.cast(dst_buf, ctypes.c_void_p),
            ctypes.byref(sc),
            ctypes.byref(zp),
        )
        return bytes(dst_buf), float(sc.value), int(zp.value)

    def quant_lin(w_f32: bytes, rows: int, cols: int) -> tuple[bytes, bytes]:
        src_buf = (ctypes.c_char * len(w_f32)).from_buffer_copy(w_f32)
        dst_w = (ctypes.c_int8 * (rows * cols))()
        dst_s = (ctypes.c_float * rows)()
        lib.quantize_linear_per_row_i8(
            ctypes.cast(src_buf, ctypes.c_void_p),
            rows,
            cols,
            ctypes.cast(dst_w, ctypes.c_void_p),
            ctypes.cast(dst_s, ctypes.c_void_p),
        )
        return bytes(dst_w), bytes(dst_s)

    w_emb_f32 = st.get_f32_bytes("bert.embeddings.word_embeddings.weight", [BERT_VOCAB, BERT_D])
    p_emb_f32 = st.get_f32_bytes("bert.embeddings.position_embeddings.weight", [BERT_MAX_POS, BERT_D])
    t_emb_f32 = st.get_f32_bytes("bert.embeddings.token_type_embeddings.weight", [BERT_TYPE_VOCAB, BERT_D])

    w_emb_u8, w_emb_s, w_emb_z = quant_emb(w_emb_f32, BERT_VOCAB * BERT_D)
    p_emb_u8, p_emb_s, p_emb_z = quant_emb(p_emb_f32, BERT_MAX_POS * BERT_D)
    t_emb_u8, t_emb_s, t_emb_z = quant_emb(t_emb_f32, BERT_TYPE_VOCAB * BERT_D)

    emb_ln_w = st.get_f32_bytes("bert.embeddings.LayerNorm.weight", [BERT_D])
    emb_ln_b = st.get_f32_bytes("bert.embeddings.LayerNorm.bias", [BERT_D])

    out = bytearray()

    def write_aligned(blob: bytes) -> int:
        rem = len(out) % 64
        if rem:
            out.extend(b"\x00" * (64 - rem))
        off = len(out)
        out.extend(blob)
        return off

    def write_qlin(w_f32: bytes, b_f32: bytes, rows: int, cols: int) -> None:
        qw, qs = quant_lin(w_f32, rows, cols)
        write_aligned(qw)
        write_aligned(qs)
        write_aligned(b_f32)

    header = bytearray(64)
    header[:8] = b"AICB\x01\x00\x00\x00"
    struct.pack_into(
        "<9I3f3B",
        header,
        8,
        1,  # kind = 1 (MLM)
        BERT_VOCAB,
        BERT_MAX_POS,
        BERT_TYPE_VOCAB,
        BERT_D,
        BERT_HEADS,
        BERT_FF,
        BERT_LAYERS,
        BERT_VOCAB,
        w_emb_s,
        p_emb_s,
        t_emb_s,
        w_emb_z,
        p_emb_z,
        t_emb_z,
    )
    out.extend(header)

    write_aligned(w_emb_u8)
    write_aligned(p_emb_u8)
    write_aligned(t_emb_u8)
    emb_ln_w_off = write_aligned(emb_ln_w)
    write_aligned(emb_ln_b)

    for lyr in range(BERT_LAYERS):
        pfx = f"bert.encoder.layer.{lyr}"
        write_qlin(
            st.get_f32_bytes(f"{pfx}.attention.self.query.weight", [BERT_D, BERT_D]),
            st.get_f32_bytes(f"{pfx}.attention.self.query.bias", [BERT_D]),
            BERT_D,
            BERT_D,
        )
        write_qlin(
            st.get_f32_bytes(f"{pfx}.attention.self.key.weight", [BERT_D, BERT_D]),
            st.get_f32_bytes(f"{pfx}.attention.self.key.bias", [BERT_D]),
            BERT_D,
            BERT_D,
        )
        write_qlin(
            st.get_f32_bytes(f"{pfx}.attention.self.value.weight", [BERT_D, BERT_D]),
            st.get_f32_bytes(f"{pfx}.attention.self.value.bias", [BERT_D]),
            BERT_D,
            BERT_D,
        )
        write_qlin(
            st.get_f32_bytes(f"{pfx}.attention.output.dense.weight", [BERT_D, BERT_D]),
            st.get_f32_bytes(f"{pfx}.attention.output.dense.bias", [BERT_D]),
            BERT_D,
            BERT_D,
        )
        write_qlin(
            st.get_f32_bytes(f"{pfx}.intermediate.dense.weight", [BERT_FF, BERT_D]),
            st.get_f32_bytes(f"{pfx}.intermediate.dense.bias", [BERT_FF]),
            BERT_FF,
            BERT_D,
        )
        write_qlin(
            st.get_f32_bytes(f"{pfx}.output.dense.weight", [BERT_D, BERT_FF]),
            st.get_f32_bytes(f"{pfx}.output.dense.bias", [BERT_D]),
            BERT_D,
            BERT_FF,
        )
        write_aligned(st.get_f32_bytes(f"{pfx}.attention.output.LayerNorm.weight", [BERT_D]))
        write_aligned(st.get_f32_bytes(f"{pfx}.attention.output.LayerNorm.bias", [BERT_D]))
        write_aligned(st.get_f32_bytes(f"{pfx}.output.LayerNorm.weight", [BERT_D]))
        write_aligned(st.get_f32_bytes(f"{pfx}.output.LayerNorm.bias", [BERT_D]))

    write_qlin(
        st.get_f32_bytes("cls.predictions.transform.dense.weight", [BERT_D, BERT_D]),
        st.get_f32_bytes("cls.predictions.transform.dense.bias", [BERT_D]),
        BERT_D,
        BERT_D,
    )
    write_aligned(st.get_f32_bytes("cls.predictions.transform.LayerNorm.weight", [BERT_D]))
    write_aligned(st.get_f32_bytes("cls.predictions.transform.LayerNorm.bias", [BERT_D]))

    dec_w_f32 = (
        st.get_f32_bytes("cls.predictions.decoder.weight", [BERT_VOCAB, BERT_D])
        if st.has("cls.predictions.decoder.weight")
        else w_emb_f32
    )
    dec_b_f32 = (
        st.get_f32_bytes("cls.predictions.decoder.bias", [BERT_VOCAB])
        if st.has("cls.predictions.decoder.bias")
        else st.get_f32_bytes("cls.predictions.bias", [BERT_VOCAB])
    )
    write_qlin(dec_w_f32, dec_b_f32, BERT_VOCAB, BERT_D)

    output_aicb.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = output_aicb.with_suffix(".aicb.tmp")
    tmp_out.write_bytes(out)
    os.replace(tmp_out, output_aicb)

    out_sha = hashlib.sha256(out).hexdigest()
    ln_sample = [round(v, 7) for v in struct.unpack("<4f", emb_ln_w[:16])]
    return {
        "inputPath": str(input_checkpoint),
        "inputFormat": st.format,
        "inputSize": actual_in_size,
        "inputSha256": actual_in_sha,
        "outputPath": str(output_aicb),
        "outputSize": len(out),
        "outputSha256": out_sha,
        "embLayerNormWeightOffset": emb_ln_w_off,
        "embLayerNormWeightSample": ln_sample,
        "tiedDecoderWeights": not st.has("cls.predictions.decoder.weight"),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Deterministically export BertForMaskedLM checkpoint to AICB v1 (kind=1)")
    parser.add_argument("--input", required=True, type=Path, help="Path to input pytorch_model.bin or model.safetensors")
    parser.add_argument("--output", required=True, type=Path, help="Path to output bert_mlm.aicb")
    parser.add_argument(
        "--expected-input-sha256",
        default=EXPECTED_DEFAULT_INPUT_SHA256,
        help="Expected 64-hex SHA-256 of input checkpoint (pass '' to skip check)",
    )
    args = parser.parse_args()
    summary = export_bert_mlm_aicb(
        args.input,
        args.output,
        expected_input_sha256=args.expected_input_sha256.strip() or None,
    )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
