#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
WEIGHTS_BIN="${1:-$ROOT/dist-runtime/kb_swipe_ctc_weights_fp16.bin}"
OUT_DIR="${2:-$ROOT/dist-runtime/swipe-ctc-encoder}"
OUT_SO="$OUT_DIR/libkb_swipe_ctc.so"

if [[ ! -f "$WEIGHTS_BIN" ]]; then
  echo "ERROR: FP16 weight blob not found at $WEIGHTS_BIN" >&2
  exit 1
fi

mkdir -p "$OUT_DIR/licenses"
TMP_DIR="$(mktemp -d -p "$ROOT/dist-runtime" .kb-ctc-build-XXXXXX)"
trap 'rm -rf "$TMP_DIR"' EXIT

cp "$WEIGHTS_BIN" "$TMP_DIR/kb_swipe_ctc_weights_fp16.bin"
cat > "$TMP_DIR/weights_blob.S" << 'ASM'
.section .rodata
.global kb_embedded_weights_start
.global kb_embedded_weights_end
.balign 16
kb_embedded_weights_start:
.incbin "kb_swipe_ctc_weights_fp16.bin"
kb_embedded_weights_end:
.section .note.GNU-stack,"",@progbits
ASM

(
  cd "$TMP_DIR"
  gcc -std=c11 -O3 -mavx2 -mfma -fno-math-errno -fno-trapping-math \
    -Wall -Wextra -Werror -fPIC -shared -Wl,--as-needed \
    -DKB_EMBED_WEIGHTS \
    "$HERE/kb_swipe_ctc.c" "$HERE/kb_ptrie.c" "$TMP_DIR/weights_blob.S" \
    -o "$OUT_SO"
  strip --strip-unneeded "$OUT_SO"
)

# Verify zero GLIBC >= 2.29 / libm / libstdc++ dependencies (SteamOS glibc <= 2.43 safe)
BAD_SYMS="$(objdump -T "$OUT_SO" | grep -E 'GLIBC_2\.(2[5-9]|3[0-9]|4[0-9])' || true)"
if [[ -n "$BAD_SYMS" ]]; then
  echo "ERROR: Disallowed newer GLIBC symbol versions found in $OUT_SO:" >&2
  echo "$BAD_SYMS" >&2
  exit 1
fi

cp "$ROOT/LICENSE" "$OUT_DIR/licenses/Keyboard-Buddy-BSD-3-Clause.txt"
cat > "$OUT_DIR/licenses/FUTO-Swipe-Dataset-MIT.txt" << 'LIC'
Training dataset attribution: futo-org/swipe.futo.org (https://huggingface.co/datasets/futo-org/swipe.futo.org)

MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
LIC

echo "Built $OUT_SO ($(stat -c '%s' "$OUT_SO") bytes, sha256=$(sha256sum "$OUT_SO" | awk '{print $1}'))"

BUNDLE_TAR="$ROOT/dist-runtime/swipe-ctc-encoder-linux-x86_64-v1.tar.gz"
python3 "$ROOT/scripts/build-swipe-en-bundle.py" --source-dir "$OUT_DIR" --output "$BUNDLE_TAR"
echo "Packaged $BUNDLE_TAR ($(stat -c '%s' "$BUNDLE_TAR") bytes, sha256=$(sha256sum "$BUNDLE_TAR" | awk '{print $1}'))"
