# Swipe Neural CTC Encoder & C11 Full-Dictionary P-Trie Bundle (`swipe-ctc-encoder`)

Builds the opt-in Scheme D zero-dependency Linux `x86_64` shared library
(`libkb_swipe_ctc.so`) and deterministic bundle archive
(`swipe-ctc-encoder-linux-x86_64-v1.tar.zst`).

## Training Data & License

- Dataset: [`futo-org/swipe.futo.org`](https://huggingface.co/datasets/futo-org/swipe.futo.org) (**MIT License**).
- No third-party pretrained model weights are used; `SwipeCtcTcnNet` (6-block
  dilated residual TCN, 908,955 FP16 parameters) is trained from scratch via
  `train_ctc.py`.

## Native C11 Shared Library (`kb_swipe_ctc.c` + `kb_ptrie.c`)

- Pure C11 + AVX2/FMA (`-std=c11 -O3 -mavx2 -mfma -fno-math-errno`), zero
  PyTorch/ONNXRuntime/C++/libm runtime dependencies (`GLIBC_2.14` maximum
  symbol version, compatible with SteamOS `glibc <= 2.43`).
- Exports:
  - v1 frame posterior & resampler ABI (`kb_swipe_ctc_version`,
    `kb_swipe_ctc_resample`, `kb_swipe_ctc_score_stream`);
  - Generic Prefix-Trie beam decoder for English (`kb_swipe_ctc_trie_create`,
    `kb_swipe_ctc_decode_trie`);
  - Full-dictionary Syllable-Factorized Mandarin Phrase Trie (`kb_ptrie.c`:
    `kb_swipe_ctc_ptrie_create`, `kb_swipe_ctc_ptrie_has_phrase`,
    `kb_swipe_ctc_decode_ptrie`), indexing 100% of 2..6-syllable entries across
    active Rime dictionaries (`base`, `ext`, `others`, `tencent`,
    `custom_phrase.txt`) in CSR memory with binary disk caching (`KBPT`),
    dense 413x413 syllable bigrams and
    P-Trie-constrained collinear/nasal-coda, medial-glide elision, top-row U-I-O metathesis, and 1-key QWERTY neighbor elastic edit arcs, paired with wide-screen handheld multi-key undershoot/shrinkage training and dual-pass radial centroid expansion.
- Distributed only as an opt-in downloadable/importable bundle; never included
  in the zero-binary Decky plugin runtime ZIP.
