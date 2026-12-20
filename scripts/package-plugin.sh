#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
export PATH="${HOME}/.local/bin:${PATH}"

cd "${REPO_ROOT}"
VERSION="$(python3 -c 'import json; print(json.load(open("package.json"))["version"])')"
OUT_ZIP="${REPO_ROOT}/keyboard-buddy-${VERSION}.zip"

pnpm typecheck
pnpm build

STAGE="$(mktemp -d)"
trap 'rm -rf "${STAGE}"' EXIT
DEST="${STAGE}/keyboard-buddy"
mkdir -p "${DEST}"

cp -r main.py plugin.json package.json README.md CHANGELOG.md config dist ibus py_modules "${DEST}/"
find "${DEST}" -name "__pycache__" -o -name "*.pyc" | xargs -r rm -rf

# Guardrail: plugin release ZIP must NEVER bundle native .so binaries
if find "${DEST}" -name "*.so" -o -name "*.so.*" | grep -q .; then
  echo "ERROR: Native .so binary detected in plugin package!" >&2
  exit 1
fi

rm -f "${OUT_ZIP}"
(cd "${STAGE}" && python3 -m zipfile -c "${OUT_ZIP}" keyboard-buddy)
ls -lh "${OUT_ZIP}"
