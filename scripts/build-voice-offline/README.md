# Keyboard Buddy Offline Voice Workflow (`voice-zh-offline`)

Builds `libkb_voice_offline.so`, the unified zero-Python native pipeline for the optional `voice-zh-offline` capability bundle:

1. **FireRedVAD (`firered_stream_vad.aicv`)** — `Apache-2.0` DFSMN streaming speech-activity trimmer.
2. **Paraformer-zh INT8 (`paraformer/model.int8.onnx` + `libsherpa-onnx-c-api.so` + `libonnxruntime.so`)** — `Apache-2.0` / `MIT` 16 kHz Chinese-English acoustic recognizer loaded dynamically via `dlopen`.
3. **English Letter-Spell & Phonetic Restorer (`src/en_spell.rs`)** — `< 1 MB` deterministic single-letter collapse (`s d k -> SDK`, `i p v 六 -> IPv6`) and weighted phonetic edit-distance matcher (`s i m d a c k -> Steam Deck`, `r a s t -> Rust`).
4. **MIT Lexicon + INT8 BERT Masked-LM (`lexicon.aicl` + `bert_mlm.aicb`)** — `MIT` (`jieba` + tech/Steam terms) + `Apache-2.0` 2-pass OOV & 2-char homophone disambiguator.
5. **FireRedPunc INT8 (`firered_punc.aicb`)** — `Apache-2.0` lazy `mmap` punctuation restorer.

## Out-of-Tree Build

Always compile with `CARGO_TARGET_DIR` outside the repository tree so `source_files` packaging remains binary-free:

```bash
CARGO_TARGET_DIR=/tmp/kb-voice-offline-target cargo build --release --target x86_64-unknown-linux-gnu
```
