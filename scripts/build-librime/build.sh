#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
OUT_DIR="${REPO_ROOT}/dist-runtime"
LIBRIME_TAG="${LIBRIME_TAG:-1.19.0}"
LIBRIME_COMMIT="${LIBRIME_COMMIT:-aca772d993f3cf6a5f51e1db03e33cfa1b58cd93}"
IMAGE_TAG="keyboard-buddy-librime-builder:${LIBRIME_TAG}"
ARTIFACT_NAME="librime-runtime-linux-x86_64.tar.zst"

CONTAINER_CLI="${CONTAINER_CLI:-podman}"
if ! command -v "${CONTAINER_CLI}" >/dev/null 2>&1; then
  CONTAINER_CLI="docker"
fi

echo "[1/4] Building runtime image (${IMAGE_TAG} @ ${LIBRIME_COMMIT}) via ${CONTAINER_CLI}..."
"${CONTAINER_CLI}" build \
  --build-arg "LIBRIME_TAG=${LIBRIME_TAG}" \
  --build-arg "LIBRIME_COMMIT=${LIBRIME_COMMIT}" \
  -t "${IMAGE_TAG}" \
  -f "${SCRIPT_DIR}/Containerfile" \
  "${SCRIPT_DIR}"

rm -rf "${OUT_DIR}"
mkdir -p "${OUT_DIR}/extracted"

echo "[2/4] Extracting staged runtime tree..."
CID="$("${CONTAINER_CLI}" create "${IMAGE_TAG}")"
trap '"${CONTAINER_CLI}" rm -f "${CID}" >/dev/null 2>&1 || true' EXIT
"${CONTAINER_CLI}" cp "${CID}:/out/runtime/." "${OUT_DIR}/extracted/"

echo "[3/4] Packing deterministic ${ARTIFACT_NAME}..."
RAW_TAR="${OUT_DIR}/librime-runtime-linux-x86_64.tar"
tar -C "${OUT_DIR}/extracted" \
  --sort=name \
  --mtime='@0' \
  --owner=0 --group=0 --numeric-owner \
  -cf "${RAW_TAR}" .
zstd -q -f -T0 --ultra -22 "${RAW_TAR}" -o "${OUT_DIR}/${ARTIFACT_NAME}"
rm -f "${RAW_TAR}"

SHA256="$(sha256sum "${OUT_DIR}/${ARTIFACT_NAME}" | awk '{print $1}')"
SIZE="$(stat -c '%s' "${OUT_DIR}/${ARTIFACT_NAME}")"

echo "[4/4] Validating runtime-info.json parity and updating config/runtime-manifest.json..."
python3 - "${REPO_ROOT}/config/runtime-manifest.json" "${OUT_DIR}/extracted/runtime-info.json" "${LIBRIME_TAG}" "${LIBRIME_COMMIT}" "${ARTIFACT_NAME}" "${SHA256}" "${SIZE}" << 'PYEOF'
import json, sys
manifest_path, info_path, expected_tag, expected_commit, filename, sha256, size = sys.argv[1:8]
with open(info_path, "r", encoding="utf-8") as f:
    rt_info = json.load(f)
actual_ver = rt_info.get("librimeVersion")
actual_commit = (rt_info.get("sourceCommits") or {}).get("rime/librime")
if actual_ver != expected_tag:
    raise SystemExit(f"runtime-info.json librimeVersion {actual_ver!r} != LIBRIME_TAG {expected_tag!r}")
if actual_commit != expected_commit:
    raise SystemExit(f"runtime-info.json rime/librime commit {actual_commit!r} != LIBRIME_COMMIT {expected_commit!r}")
with open(manifest_path, "r", encoding="utf-8") as f:
    data = json.load(f)
data["artifacts"]["linux-x86_64"] = {
    "version": f"librime-{expected_tag}-r1",
    "librimeVersion": expected_tag,
    "filename": filename,
    "sha256": sha256,
    "size": int(size),
    "mergedPlugins": rt_info.get("mergedPlugins", ["lua", "octagram"]),
    "glibcBaseline": rt_info.get("glibcBaseline", "2.39"),
    "license": rt_info.get(
        "license",
        "BSD-3-Clause AND LGPL-3.0-only AND Apache-2.0 AND MIT AND BSL-1.0 AND (BSD-2-Clause OR LGPL-2.1-or-later)",
    ),
    "source": f"https://github.com/rime/librime/tree/{expected_tag}",
    "sourceCommits": rt_info["sourceCommits"],
}
with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
    f.write("\n")
PYEOF

echo "Done: ${OUT_DIR}/${ARTIFACT_NAME}"
echo "  SHA-256: ${SHA256}"
echo "  Bytes:   ${SIZE}"
