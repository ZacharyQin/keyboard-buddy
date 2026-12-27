# Keyboard Buddy Offline Voice Workflow (`voice-zh-offline` v2)

Reference standalone Rust/C11 workflow crate and asset layout specification for the optional `voice-zh-offline` (`voice-zh-offline-linux-x86_64-v2.tar.zst`) capability bundle.

In production, the 5-stage native execution engine is compiled directly into `bin/keyboard-buddy-core` (`backend-rs/src/offline_voice/` + `backend-rs/csrc/para_shim.c`) and loads the on-demand `voice-zh-offline` v2 asset bundle from `bundles/voice-zh-offline/` via `dlopen` (`libonnxruntime.so`) and read-only zero-dirty-RAM `mmap` (`.ort`, `.aicv`, `.aicl`, `.aicb`). No `libsherpa-onnx-c-api.so` or raw `.onnx` file is shipped in the v2 bundle.

## Bundle Contents & Upstream Component Licenses (`voice-zh-offline-linux-x86_64-v2.tar.zst`)

1. **`firered_stream_vad.aicv` (Stage 1 — Streaming Speech-Activity Trimmer)**
   - Upstream: [`FireRedTeam/FireRedVAD`](https://huggingface.co/FireRedTeam/FireRedVAD) (`Stream-VAD`, revision `7990aaccc6b7aec1e527743bd30201f2c4a03b8c`), converted to zero-copy float32 `AICV` mmap weights + Kaldi CMVN stats.
   - License: `Apache-2.0` (`licenses/Apache-2.0.txt`).
2. **`paraformer/model.int8.ort` & `paraformer/tokens.txt` (Stage 2 — Zero-Copy ORT Acoustic Recognizer)**
   - Upstream model weights: Alibaba Group / Tongyi Speech Lab FunASR **`paraformer-zh`** (`iic/speech_paraformer-large-vad-punc_asr_nat-zh-cn-16k-common-vocab8404-pytorch`, [`modelscope/FunASR`](https://github.com/modelscope/FunASR)), INT8 ONNX export distributed via [`k2-fsa/sherpa-onnx`](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-paraformer-zh-int8-2025-10-07.tar.bz2) (`sha256:a071ee5419e14adb34d7f970ab98105a45e6608018b168f023ca2e4810744abe`), pre-compiled into ONNX Runtime 1.28.2 `.ort` FlatBuffer format for read-only `mmap` execution (`session.use_ort_model_bytes_directly = "1"`).
   - License: **FunASR Model Open Source License Agreement v1.1** (`licenses/FunASR-MODEL_LICENSE.txt`, Copyright (C) 2023 Alibaba Group — source/author attribution and `FunASR` / `paraformer-zh` model naming retained per Section 2.2); `sherpa-onnx` export scripts under `Apache-2.0` (`licenses/Apache-2.0.txt`).
3. **`libonnxruntime.so` (Stage 2 — ONNX Runtime C-ABI Shared Library)**
   - Upstream: [`microsoft/onnxruntime`](https://github.com/microsoft/onnxruntime/tree/v1.28.2) **v1.28.2** (Linux `x86_64` CPU).
   - License: `MIT` (`licenses/ONNXRuntime-MIT.txt`) + official `ThirdPartyNotices.txt` (`licenses/ONNXRuntime-ThirdPartyNotices.txt`).
4. **English Letter-Spell & Phonetic Restorer (Stage 3 — `backend-rs/src/offline_voice/en_spell.rs`)**
   - First-party Keyboard Buddy code compiled into `keyboard-buddy-core` (`BSD-3-Clause`).
5. **`lexicon.aicl` & `bert_mlm.aicb` (Stage 4 — Homophone & Word-Segmentation Disambiguator)**
   - `lexicon.aicl`: Zero-copy mmap word/homophone graph compiled from [`fxsjy/jieba`](https://github.com/fxsjy/jieba) (`dict.txt`, `MIT`, `licenses/Jieba-MIT.txt`), build-time syllable mapping via [`mozillazg/python-pinyin`](https://github.com/mozillazg/python-pinyin) (`MIT`, `licenses/Pypinyin-MIT.txt`), and Keyboard Buddy Steam/Tech terms (`BSD-3-Clause`, `licenses/Keyboard-Buddy-BSD-3-Clause.txt`).
   - `bert_mlm.aicb`: 12-layer per-row INT8 `AICB` Masked-LM checkpoint (`aic-bert-2026`) fine-tuned from [`hfl/chinese-macbert-base`](https://huggingface.co/hfl/chinese-macbert-base) (revision `a986e004d2a7f2a1c2f5a3edef4e20604a974ed1`, Harbin Institute of Technology & iFLYTEK Research; CSC fine-tune lineage with [`shibing624/macbert4csc-base-chinese`](https://huggingface.co/shibing624/macbert4csc-base-chinese) revision `615e6e09ef`), `Apache-2.0` (`licenses/Apache-2.0.txt`).
6. **`firered_punc.aicb` (Stage 5 — Lazy-mmap Punctuation Restorer)**
   - Upstream: [`FireRedTeam/FireRedPunc`](https://huggingface.co/FireRedTeam/FireRedPunc) (revision `e448fd967f44182a1c323cc30f5d89f2400c28da`, part of [`FireRedTeam/FireRedASR2S`](https://github.com/FireRedTeam/FireRedASR2S), backbone `hfl/chinese-lert-base` revision `d579de41695f52b4451ebe0e087a3cfa2b374e7e`), quantized to 12-layer per-row INT8 `AICB` format.
   - License: `Apache-2.0` (`licenses/Apache-2.0.txt`).

## Standalone Harness Build (Out-of-Tree)

Always compile with `CARGO_TARGET_DIR` outside the repository tree so `source_files` packaging remains binary-free:

```bash
CARGO_TARGET_DIR=/tmp/kb-voice-offline-target cargo build --manifest-path scripts/build-voice-offline/Cargo.toml --release --target x86_64-unknown-linux-gnu
```
