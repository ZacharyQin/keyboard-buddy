#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
OUT_DIR="${REPO_ROOT}/dist-runtime"
LIBRIME_TAG="${LIBRIME_TAG:-1.19.0}"
IMAGE_TAG="keyboard-buddy-librime-builder:${LIBRIME_TAG}"
ARTIFACT_NAME="librime-runtime-linux-x86_64.tar.zst"

CONTAINER_CLI="${CONTAINER_CLI:-podman}"
if ! command -v "${CONTAINER_CLI}" >/dev/null 2>&1; then
  CONTAINER_CLI="docker"
fi

echo "[1/4] Building runtime image (${IMAGE_TAG}) via ${CONTAINER_CLI}..."
"${CONTAINER_CLI}" build \
  --build-arg "LIBRIME_TAG=${LIBRIME_TAG}" \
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

echo "[4/4] Updating config/runtime-manifest.json..."
python3 - "${REPO_ROOT}/config/runtime-manifest.json" "${LIBRIME_TAG}" "${ARTIFACT_NAME}" "${SHA256}" "${SIZE}" << 'PYEOF'
import json, sys
manifest_path, version, filename, sha256, size = sys.argv[1:6]
with open(manifest_path, "r", encoding="utf-8") as f:
    data = json.load(f)
data["artifacts"]["linux-x86_64"] = {
    "version": f"librime-{version}-r1",
    "librimeVersion": version,
    "filename": filename,
    "sha256": sha256,
    "size": int(size),
    "mergedPlugins": ["lua", "octagram"],
    "glibcBaseline": "2.39",
}
with open(manifest_path, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
    f.write("\n")
PYEOF

echo "Done: ${OUT_DIR}/${ARTIFACT_NAME}"
echo "  SHA-256: ${SHA256}"
echo "  Bytes:   ${SIZE}"
