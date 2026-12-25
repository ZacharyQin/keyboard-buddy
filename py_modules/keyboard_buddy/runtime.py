"""CDN runtime download, SHA-256 verification, local archive import, and status checks."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import time
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Callable

from .paths import KBPaths, atomic_write_json, create_ssl_context, ensure_owned_by_target_user, load_state, save_state


def current_arch_key() -> str:
    machine = os.uname().machine.lower()
    if machine in ("x86_64", "amd64"):
        return "linux-x86_64"
    return f"linux-{machine}"


def load_runtime_manifest(plugin_dir: Path) -> dict[str, Any]:
    manifest_file = plugin_dir / "config" / "runtime-manifest.json"
    return json.loads(manifest_file.read_text(encoding="utf-8"))


def sha256_file(path: Path) -> str:
    import hashlib

    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(256 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def get_runtime_status(plugin_dir: Path, paths: KBPaths) -> dict[str, Any]:
    manifest = load_runtime_manifest(plugin_dir)
    arch = current_arch_key()
    artifact = manifest.get("artifacts", {}).get(arch, {})
    state = load_state(paths)
    cdn_base = (state.get("cdnBaseUrl") or manifest.get("cdnBaseUrl") or "").strip()

    installed = paths.librime_so.is_file()
    info: dict[str, Any] = {}
    if paths.runtime_info_file.is_file():
        try:
            info = json.loads(paths.runtime_info_file.read_text(encoding="utf-8"))
        except Exception:
            info = {}

    receipt_file = paths.runtime_dir / ".installed.json"
    receipt: dict[str, Any] = {}
    if receipt_file.is_file():
        try:
            receipt = json.loads(receipt_file.read_text(encoding="utf-8"))
        except Exception:
            receipt = {}

    expected_sha = str(artifact.get("sha256") or "")
    installed_sha = str(receipt.get("sha256") or "")
    needs_update = bool(
        installed
        and expected_sha
        and installed_sha
        and installed_sha != expected_sha
    )

    return {
        "installed": installed,
        "arch": arch,
        "version": receipt.get("version") or info.get("librimeVersion") or "",
        "librimeVersion": info.get("librimeVersion") or "",
        "mergedPlugins": info.get("mergedPlugins") or [],
        "installedSha256": installed_sha,
        "expectedVersion": artifact.get("version") or "",
        "expectedSha256": expected_sha,
        "expectedSize": int(artifact.get("size") or 0),
        "filename": artifact.get("filename") or "",
        "cdnBaseUrl": cdn_base,
        "needsUpdate": needs_update,
    }


def _safe_extract_tar(tf: Any, dest: Path) -> None:
    import tarfile
    if hasattr(tarfile, "data_filter"):
        tf.extractall(dest, filter="data")
        return
    base = dest.resolve()
    for member in tf.getmembers():
        if member.isdev() or member.ischr() or member.isblk() or member.isfifo():
            raise ValueError(f"Unsupported special tar entry: {member.name}")
        target = (base / member.name).resolve()
        if target != base and base not in target.parents:
            raise ValueError(f"Unsafe tar path traversal: {member.name}")
        if member.issym() or member.islnk():
            link_base = target.parent if member.issym() else base
            link_target = (link_base / member.linkname).resolve()
            if link_target != base and base not in link_target.parents:
                raise ValueError(f"Unsafe tar link target: {member.name} -> {member.linkname}")
    tf.extractall(dest)


def install_runtime_archive(
    archive_path: Path,
    paths: KBPaths,
    expected_sha256: str = "",
    version: str = "",
) -> dict[str, Any]:
    import shutil
    import tarfile
    import tempfile
    if not archive_path.is_file():
        raise FileNotFoundError(f"Runtime archive not found: {archive_path}")

    actual_sha = sha256_file(archive_path)
    if expected_sha256 and actual_sha.lower() != expected_sha256.lower():
        raise ValueError(
            f"Runtime SHA-256 mismatch: expected {expected_sha256}, got {actual_sha}"
        )

    paths.data_dir.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=".runtime-stage-", dir=str(paths.data_dir)))
    backup: Path | None = None
    try:
        with tarfile.open(archive_path, "r:gz") as tf:
            _safe_extract_tar(tf, staging)

        if not (staging / "lib" / "librime.so").exists():
            raise ValueError("Invalid runtime archive: missing lib/librime.so")

        atomic_write_json(
            staging / ".installed.json",
            {
                "version": version or "custom",
                "sha256": actual_sha,
                "installedAt": int(time.time()),
            },
            paths.user,
        )

        if paths.runtime_dir.exists():
            backup = paths.data_dir / f".runtime-old-{int(time.time() * 1000)}"
            paths.runtime_dir.rename(backup)
        staging.rename(paths.runtime_dir)
        ensure_owned_by_target_user(paths.runtime_dir, paths.user)
    except Exception:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        if backup and backup.exists() and not paths.runtime_dir.exists():
            backup.rename(paths.runtime_dir)
        raise
    finally:
        if backup and backup.exists():
            shutil.rmtree(backup, ignore_errors=True)

    state = load_state(paths)
    save_state(paths, {"reloadEpoch": int(state.get("reloadEpoch") or 0) + 1})
    return {"sha256": actual_sha, "version": version or "custom"}


def download_and_install_runtime(
    plugin_dir: Path,
    paths: KBPaths,
    custom_url: str | None = None,
    on_progress: Callable[[int, int], None] | None = None,
    custom_sha256: str | None = None,
) -> dict[str, Any]:
    import tempfile
    import urllib.request
    requested_custom_url = bool((custom_url or "").strip())
    manifest = load_runtime_manifest(plugin_dir)
    arch = current_arch_key()
    artifact = manifest.get("artifacts", {}).get(arch)
    if not artifact:
        raise ValueError(f"Unsupported architecture: {arch}")

    state = load_state(paths)
    cdn_base = (state.get("cdnBaseUrl") or manifest.get("cdnBaseUrl") or "").strip()
    filename = str(artifact.get("filename") or "librime-runtime-linux-x86_64.tar.gz")
    url = (custom_url or "").strip()
    if not url:
        if not cdn_base:
            raise ValueError("尚未配置 CDN 基础地址（cdnBaseUrl），请先填写 CDN URL 或导入本地离线包")
        url = f"{cdn_base.rstrip('/')}/{filename}"

    if requested_custom_url:
        supplied_sha = (custom_sha256 or "").strip().lower()
        if supplied_sha and not re.fullmatch(r"[0-9a-f]{64}", supplied_sha):
            raise ValueError("custom_sha256 must be a 64-character hexadecimal SHA-256 digest")
        expected_sha = supplied_sha or str(artifact.get("sha256") or "").strip().lower()
    else:
        expected_sha = str(artifact.get("sha256") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", expected_sha):
        raise ValueError("Runtime manifest is missing a valid SHA-256 digest")
    expected_size = int(artifact.get("size") or 0)

    paths.data_dir.mkdir(parents=True, exist_ok=True)
    fd_path = Path(tempfile.mktemp(prefix=".runtime-dl-", suffix=".tar.gz", dir=str(paths.data_dir)))
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "KeyboardBuddy/0.1"})
        with urllib.request.urlopen(req, timeout=60, context=create_ssl_context()) as resp, fd_path.open("wb") as out:
            total = int(resp.headers.get("Content-Length") or expected_size or 0)
            downloaded = 0
            while True:
                chunk = resp.read(128 * 1024)
                if not chunk:
                    break
                out.write(chunk)
                downloaded += len(chunk)
                if on_progress:
                    on_progress(downloaded, total)

        return install_runtime_archive(
            fd_path,
            paths,
            expected_sha256=expected_sha,
            version=str(artifact.get("version") or ""),
        )
    finally:
        if fd_path.exists():
            fd_path.unlink()


def remove_runtime(paths: KBPaths) -> None:
    import shutil
    if paths.runtime_dir.exists():
        shutil.rmtree(paths.runtime_dir)
