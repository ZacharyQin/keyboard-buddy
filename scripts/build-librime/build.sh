#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
OUT_DIR="${REPO_ROOT}/dist-runtime"
LIBRIME_TAG="${LIBRIME_TAG:-1.19.0}"
LIBRIME_COMMIT="${LIBRIME_COMMIT:-aca772d993f3cf6a5f51e1db03e33cfa1b58cd93}"
BASE_IMAGE_REF="docker.io/library/almalinux:8@sha256:974135fa35c47f8406ae9f81e8479fe0c372bdd64244a48770848466ceb694ce"
IMAGE_TAG="keyboard-buddy-librime-builder:${LIBRIME_TAG}-alma8"
ARTIFACT_NAME="librime-runtime-linux-x86_64.tar.zst"

CONTAINER_CLI="${CONTAINER_CLI:-podman}"
if ! command -v "${CONTAINER_CLI}" >/dev/null 2>&1; then
  CONTAINER_CLI="docker"
fi

BUILD_HTTPS_PROXY="${BUILD_HTTPS_PROXY:-${HTTPS_PROXY:-${https_proxy:-}}}"
EXTRA_BUILD_ARGS=()
if [ -z "${BUILD_HTTPS_PROXY}" ] && python3 -c "import socket; s=socket.create_connection(('127.0.0.1', 8888), 0.5); s.close()" >/dev/null 2>&1; then
  BUILD_HTTPS_PROXY="http://127.0.0.1:8888"
  EXTRA_BUILD_ARGS+=(--network=host)
elif [ -n "${BUILD_HTTPS_PROXY}" ]; then
  EXTRA_BUILD_ARGS+=(--network=host)
fi

echo "[1/6] Building AlmaLinux 8 runtime image (${IMAGE_TAG} @ ${LIBRIME_COMMIT}) via ${CONTAINER_CLI}..."
"${CONTAINER_CLI}" build \
  "${EXTRA_BUILD_ARGS[@]}" \
  --build-arg "BASE_IMAGE_REF=${BASE_IMAGE_REF}" \
  --build-arg "BUILD_HTTPS_PROXY=${BUILD_HTTPS_PROXY}" \
  --build-arg "LIBRIME_TAG=${LIBRIME_TAG}" \
  --build-arg "LIBRIME_COMMIT=${LIBRIME_COMMIT}" \
  -t "${IMAGE_TAG}" \
  -f "${SCRIPT_DIR}/Containerfile" \
  "${SCRIPT_DIR}"

rm -rf "${OUT_DIR}"
mkdir -p "${OUT_DIR}/extracted"

echo "[2/6] Extracting staged runtime tree..."
CID="$("${CONTAINER_CLI}" create "${IMAGE_TAG}")"
trap '"${CONTAINER_CLI}" rm -f "${CID}" >/dev/null 2>&1 || true' EXIT
"${CONTAINER_CLI}" cp "${CID}:/out/runtime/." "${OUT_DIR}/extracted/"

echo "[3/6] Auditing ELF GLIBC symbol versions (asserting max(GLIBC_*) <= 2.28) and DT_NEEDED..."
python3 "${SCRIPT_DIR}/verify_abi.py" "${OUT_DIR}/extracted"

echo "[4/6] Running end-to-end dlopen + RimeInitialize + deploy + RimeSimulateKeySequence smoke test in clean AlmaLinux 8..."
"${CONTAINER_CLI}" run --rm \
  -v "${OUT_DIR}/extracted:/runtime:ro,Z" \
  -v "${SCRIPT_DIR}/smoke_test_almalinux8.py:/smoke_test_almalinux8.py:ro,Z" \
  "${BASE_IMAGE_REF}" \
  /usr/libexec/platform-python /smoke_test_almalinux8.py /runtime

echo "[5/6] Packing deterministic ${ARTIFACT_NAME}..."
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

echo "[6/6] Validating runtime-info.json parity and updating config/runtime-manifest.json..."
python3 - "${REPO_ROOT}/config/runtime-manifest.json" "${OUT_DIR}/extracted/runtime-info.json" "${LIBRIME_TAG}" "${LIBRIME_COMMIT}" "${ARTIFACT_NAME}" "${SHA256}" "${SIZE}" << 'PYEOF'
import json, sys

manifest_path, info_path, expected_tag, expected_commit, filename, sha256, size = sys.argv[1:8]
with open(info_path, "r", encoding="utf-8") as f:
    rt_info = json.load(f)

def ver_tuple(v: str) -> tuple[int, int, int]:
    parts = [int(x) for x in str(v or "").strip().split(".") if x != ""]
    while len(parts) < 3:
        parts.append(0)
    return (parts[0], parts[1], parts[2])

actual_ver = rt_info.get("librimeVersion")
actual_commit = (rt_info.get("sourceCommits") or {}).get("rime/librime")
if actual_ver != expected_tag:
    raise SystemExit(f"runtime-info.json librimeVersion {actual_ver!r} != LIBRIME_TAG {expected_tag!r}")
if actual_commit != expected_commit:
    raise SystemExit(f"runtime-info.json rime/librime commit {actual_commit!r} != LIBRIME_COMMIT {expected_commit!r}")

glibc_baseline = str(rt_info.get("glibcBaseline") or "")
glibc_max_req = str(rt_info.get("glibcMaxRequired") or "")
if not glibc_baseline or ver_tuple(glibc_baseline) > (2, 28, 0):
    raise SystemExit(f"glibcBaseline {glibc_baseline!r} exceeds 2.28 ceiling")
if not glibc_max_req or ver_tuple(glibc_max_req) > (2, 28, 0):
    raise SystemExit(f"glibcMaxRequired {glibc_max_req!r} exceeds 2.28 ceiling")

with open(manifest_path, "r", encoding="utf-8") as f:
    data = json.load(f)
data["artifacts"]["linux-x86_64"] = {
    "version": f"librime-{expected_tag}-r1",
    "librimeVersion": expected_tag,
    "filename": filename,
    "sha256": sha256,
    "size": int(size),
    "mergedPlugins": rt_info.get("mergedPlugins", ["lua", "octagram"]),
    "glibcBaseline": glibc_baseline,
    "glibcMaxRequired": glibc_max_req,
    "buildContainer": rt_info.get("buildContainer", {}),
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
echo "  SHA-256:            ${SHA256}"
echo "  Bytes:              ${SIZE}"
