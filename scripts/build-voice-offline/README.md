# Keyboard Buddy Offline Speech Reference & Bundle v2 (`voice-zh-offline-linux-x86_64-v2.tar.zst`)

Standalone reference Rust/C11 crate and provenance specification for Keyboard Buddy's zero-Python 5-stage CPU offline speech workflow.

> **v2 `.ort` Layout Note (Zero-Sherpa Runtime):** Production v2 archives execute `paraformer/model.int8.ort` directly through Microsoft ONNX Runtime `1.28.2` (`libonnxruntime.so`) using zero-dirty-RAM FlatBuffer `mmap`. Legacy `libsherpa-onnx-c-api.so` and `.onnx` files are **not** bundled or required by `KbOfflineVoice::load` or `backend-rs/src/offline_voice`.

## Archive Structure (`bundles/voice-zh-offline/`)

- `PROVENANCE.json` — Machine-verifiable input revision/SHA-256 -> conversion method -> output SHA-256 manifest for all 6 components.
- `THIRD_PARTY_NOTICES.txt` — Complete model-level attribution & license disclosures.
- `licenses/` — Verbatim upstream license texts (`FunASR-MODEL_LICENSE.txt`, `Apache-2.0.txt`, `ONNXRuntime-MIT.txt`, `ONNXRuntime-ThirdPartyNotices.txt`, `Jieba-MIT.txt`, `Pypinyin-MIT.txt`, `Keyboard-Buddy-BSD-3-Clause.txt`).
- `firered_stream_vad.aicv` (`2,272,396` B) — Stage 1 streaming 8-layer DFSMN VAD.
- `paraformer/model.int8.ort` (`238,162,640` B) + `paraformer/tokens.txt` (`75,756` B) — Stage 2 INT8 Paraformer acoustic ASR.
- `libonnxruntime.so` (`21,007,808` B) — Stage 2 ONNX Runtime `1.28.2` CPU shared library.
- `lexicon.aicl` (`5,359,420` B) — Stage 4a Mandarin word & homophone-2 graph lexicon.
- `bert_mlm.aicb` (`119,370,400` B) — Stage 4b 12-layer INT8 Chinese-MacBERT homophone MLM.
- `firered_punc.aicb` (`102,376,852` B) — Stage 5 12-layer INT8 Chinese-LERT punctuation classifier.

## Six-Component Input -> Conversion -> Output Cryptographic Lineage

1. **`firered_stream_vad.aicv`** (`Apache-2.0`)
   - **Upstream Input**: `FireRedTeam/FireRedVAD` (`https://huggingface.co/FireRedTeam/FireRedVAD`, revision `7990aaccc6b7aec1e527743bd30201f2c4a03b8c`): `Stream-VAD/model.pth.tar` (`2,283,513` B, SHA-256 `ec88a8ae8ac5f004cdbd20c1eac4a9e9d12067c3d51ac5b141afa1f921fb59c9`) + `Stream-VAD/cmvn.ark` (`1,311` B, git blob `5b21592ae056b8b11ae23074542a175cdf8160a4`).
   - **Conversion -> Output**: Serialized FP32 DFSMN weights + Kaldi CMVN into 64-byte-aligned `AICV v1` -> `firered_stream_vad.aicv` (`2,272,396` B, SHA-256 `c45405127be9d11bc2f2971c89c27dbe0906f6a15b0fda467f787980010c2e64`).

2. **`paraformer/model.int8.ort` + `paraformer/tokens.txt`** (`LicenseRef-FunASR-Model-1.1 AND Apache-2.0`)
   - **Layer 1 (Base Foundation Model)**: Alibaba Group / Tongyi Speech Lab FunASR `paraformer-zh` (`iic/speech_paraformer-large-vad-punc_asr_nat-zh-cn-16k-common-vocab8404-pytorch`, `https://github.com/modelscope/FunASR`), exported as `csukuangfj/sherpa-onnx-paraformer-zh-2023-03-28` (revision `fe3e2bbfa0a0d3789b653c4b6cf3f87a5dbf2b94`, `model.onnx` SHA-256 `3883fdb54abe1ab077997c8e14cf0532fc2498f8fb5eb118cd53d4ba05e4d169`) under **FunASR Model Open Source License Agreement v1.1** (`licenses/FunASR-MODEL_LICENSE.txt`, Section 2.2 attribution retained).
   - **Layer 2 (Direct Fine-Tuned Checkpoint)**: **ASLP-lab** (Northwestern Polytechnical University) **`ASLP-lab/WSChuan-ASR` (`Paraformer-large-Chuan`)** (`https://huggingface.co/ASLP-lab/WSChuan-ASR/tree/main/Paraformer-large-Chuan`, revision `aaae1ad1b28a0c390d1c6f4912bb75601f53dcc4`, `Paraformer-large-Chuan/model.pt` `2,642,208,221` B, SHA-256 `3cb8f6c514ada6029c3504f6629a4756a583fe801e56a383a095636dc4c3ee77`), fine-tuned on ~10k hours of WenetSpeech-Chuan data under **`Apache-2.0`** (embedded `.ort` metadata: `model_author: ASLP-lab`).
   - **Layer 3 (Sherpa-ONNX INT8 Export)**: `k2-fsa/sherpa-onnx` `sherpa-onnx-paraformer-zh-int8-2025-10-07.tar.bz2` (tarball SHA-256 `a071ee5419e14adb34d7f970ab98105a45e6608018b168f023ca2e4810744abe`; HF mirror `csukuangfj/sherpa-onnx-paraformer-zh-int8-2025-10-07` revision `52f0cdb5bdde9533c62f2a49c9ec073ab8139820`, `model.int8.onnx` `238,429,929` B, SHA-256 `53813ee1d41722cc6370a571c887e6d0b391d25b8312cf714a31af85ea603812`), export scripts `Apache-2.0`.
   - **Layer 4 (`.ort` Pre-Compilation -> Outputs)**: Compiled via ONNX Runtime `1.28.2` `convert_onnx_models_to_ort --optimization_style Fixed` -> `paraformer/model.int8.ort` (`238,162,640` B, SHA-256 `2e09233b30968361000df8c8d0a18fbc0285c73efe8f0549e58895bc64468716`) and verbatim `paraformer/tokens.txt` (`75,756` B, SHA-256 `59aba8873a2ed1e122c25fee421e25f283b63290efbde85c1f01a853d83cb6e6`).

3. **`libonnxruntime.so`** (`MIT`)
   - **Upstream Input**: `microsoft/onnxruntime` `v1.28.2` official release `onnxruntime-linux-x64-1.28.2.tgz` (`9,128,991` B, SHA-256 `d7209b8751b27b862b0c76332c2e20e203396edb5dab700ecf4bb485cf147415`), member `lib/libonnxruntime.so.1.28.2` (`24,277,040` B, SHA-256 `088f24b1fc56714d3efaaeb3ac2ee486a5d7b50ccfbb3dd26fd1a612534a05fb`).
   - **Conversion -> Output**: `strip --strip-unneeded` -> `libonnxruntime.so` (`21,007,808` B, SHA-256 `6307e009e28ba7903fcaf9e536ee13a66ee48ebf4a63363da3f24798a2f59d78`).

4. **`lexicon.aicl`** (`MIT AND BSD-3-Clause AND Apache-2.0`)
   - **Upstream Inputs**: `fxsjy/jieba` `v0.42.1` (commit `1e20c89b66f56c9301b0feed211733ffaa1bd72a`, `jieba/dict.txt` `5,071,852` B, SHA-256 `7197c3211ddd98962b036cdf40324d1ea2bfaa12bd028e68faa70111a88e12a8`, `MIT`), build-time `mozillazg/python-pinyin` `v0.56.0` (commit `b8b5ccac2da6ff32828e087db2d35ebbe9f7cbe5`, `pypinyin-0.56.0.tar.gz` SHA-256 `777702eddb51da64b32872c21690df48cbfbdacc1f0bb574881f589628e79a67`, `MIT`), `hfl/chinese-macbert-base` `vocab.txt` (`109,540` B, blob `ca4f9781030019ab9b253c6dcb8c7878b6dc87a5`, `Apache-2.0`), and Keyboard Buddy `deck_tech_gaming` terms (`BSD-3-Clause`).
   - **Conversion -> Output**: Compiled into `AICL v1` mmap binary -> `lexicon.aicl` (`5,359,420` B, SHA-256 `736239daa4a60a37cacdac48c978a3e1730347509a349a2578b825f06733973b`).

5. **`bert_mlm.aicb`** (`Apache-2.0`)
   - **Base Pretrained Model**: `hfl/chinese-macbert-base` (`https://huggingface.co/hfl/chinese-macbert-base`, revision `a986e004d2a7f2a1c2f5a3edef4e20604a974ed1`, `pytorch_model.bin` `411,582,858` B, SHA-256 `db0506d985574b80c33eec1cf13bd4c130585568753175871095ca13dbad9e23`, `Apache-2.0`).
   - **Adopted Fine-Tuned Checkpoint (Direct Exporter Input)**: `shibing624/macbert4csc-base-chinese` (Xu Ming / `pycorrector`, `https://huggingface.co/shibing624/macbert4csc-base-chinese`, `https://github.com/shibing624/pycorrector`, revision `615e6e09ef9a69ec487bc7c641ec3a311e2c11b9`, `model.safetensors` `409,189,104` B, SHA-256 `73df11fd36fb7595aa29fb04182bebe108793357cb577c0bbe35f9ab0a8635e4`, `vocab.txt` `109,540` B, git blob `ca4f9781030019ab9b253c6dcb8c7878b6dc87a5`, `Apache-2.0`).
   - **Deterministic Conversion -> Output**: Exported byte-for-byte via `scripts/build-voice-offline/export_bert_mlm_aicb.py` (`python3 scripts/build-voice-offline/export_bert_mlm_aicb.py --input model.safetensors --output bert_mlm.aicb --expected-input-sha256 73df11fd36fb7595aa29fb04182bebe108793357cb577c0bbe35f9ab0a8635e4`) into 64-byte-aligned `AICB v1 (kind=1)` -> `bert_mlm.aicb` (`119,370,400` B, SHA-256 `e50f0c4ee5842f3b17317a396817b1fa5f1c217aff68c9358163327febc7bfd9`).

6. **`firered_punc.aicb`** (`Apache-2.0`)
   - **Base Backbone & Fine-Tuned Checkpoint**: `FireRedTeam/FireRedPunc` (`https://huggingface.co/FireRedTeam/FireRedPunc`, revision `e448fd967f44182a1c323cc30f5d89f2400c28da`, `chinese-lert-base/pytorch_model.bin` SHA-256 `b4ef03ee5a6ea58f973a2fe8fce42ba5d1cb006e5646c5cb32d421e9934c242d`, fine-tuned `model.pth.tar` `406,788,602` B, SHA-256 `9a69e465132c79f639ba5a057cf06c90b2d7e36e4bbea56225ece260dcd0b0d4`, `Apache-2.0`).
   - **Conversion -> Output**: Per-row symmetric INT8 quantization into 64-byte-aligned `AICB v1 (kind=2)` -> `firered_punc.aicb` (`102,376,852` B, SHA-256 `99fc16869109e315c4dd528cf588e97ed8532ec9f12620aff93b30ce937c32a7`).
