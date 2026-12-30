"""Multi-CDN runtime download, SHA-256 verification, high-compression archive install, and status checks."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import time
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Callable

from .cdn_fetch import (
    DEFAULT_PRIMARY_CDN_BASE,
    extract_tar_any,
    fetch_verified_asset,
    resolve_effective_download_region,
    is_verified_cache_reusable,
    sha256_file,
)
from .paths import KBPaths, atomic_write_json, compute_install_space_needed, ensure_disk_space, ensure_owned_by_target_user, load_state, save_state
from .paths import KBPaths, atomic_write_json, cached_tree_bytes, ensure_owned_by_target_user, ensure_real_directory_chain, invalidate_tree_bytes_cache, is_orphan_stage_dir_safe_to_clean, load_state, purge_entry_no_follow, register_active_stage_path, save_state, unregister_active_stage_path


def current_arch_key() -> str:
    machine = os.uname().machine.lower()
    if machine in ("x86_64", "amd64"):
        return "linux-x86_64"
    return f"linux-{machine}"


def load_runtime_manifest(plugin_dir: Path) -> dict[str, Any]:
    manifest_file = plugin_dir / "config" / "runtime-manifest.json"
    return json.loads(manifest_file.read_text(encoding="utf-8"))


def _list_runtime_stage_residues(data_dir: Path) -> list[Path]:
    if not data_dir.is_dir() or data_dir.is_symlink():
        return []
    found: list[Path] = []
    try:
        with os.scandir(data_dir) as it:
            for ent in it:
                if ent.name.startswith((".runtime-stage-", ".runtime-old-")):
                    cand = Path(ent.path)
                    if is_orphan_stage_dir_safe_to_clean(cand):
                        found.append(cand)
    except OSError:
        pass
    return found


def get_runtime_status(plugin_dir: Path, paths: KBPaths) -> dict[str, Any]:
    manifest = load_runtime_manifest(plugin_dir)
    arch = current_arch_key()
    artifact = manifest.get("artifacts", {}).get(arch, {})
    state = load_state(paths)
    cdn_base = (state.get("cdnBaseUrl") or manifest.get("cdnBaseUrl") or DEFAULT_PRIMARY_CDN_BASE).strip()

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

    rt_present = paths.runtime_dir.exists() or paths.runtime_dir.is_symlink()
    stage_residues = _list_runtime_stage_residues(paths.data_dir)
    disk_bytes = cached_tree_bytes(paths.runtime_dir) if rt_present else 0
    for sp in stage_residues:
        disk_bytes += cached_tree_bytes(sp)

    return {
        "installed": installed,
        "hasResidue": bool((rt_present and not installed) or bool(stage_residues)),
        "diskBytes": disk_bytes,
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
    unpacked_size: int | None = None,
) -> dict[str, Any]:
    import shutil
    import tempfile
    if not archive_path.is_file():
        raise FileNotFoundError(f"Runtime archive not found: {archive_path}")

    actual_sha = sha256_file(archive_path)
    if expected_sha256 and actual_sha.lower() != expected_sha256.lower():
        raise ValueError(
            f"Runtime SHA-256 mismatch: expected {expected_sha256}, got {actual_sha}"
        )

    arch_size = archive_path.stat().st_size
    unpacked_est = int(unpacked_size) if (unpacked_size is not None and int(unpacked_size) > 0) else max(arch_size * 3, 16 * 1024 * 1024)
    ensure_disk_space(
        paths.data_dir,
        compute_install_space_needed(arch_size, unpacked_est, archive_already_on_disk=True),
        label="librime runtime",
    )
    paths.data_dir.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".runtime-stage-.pid{os.getpid()}.", dir=str(paths.data_dir)))
    register_active_stage_path(staging)
    backup: Path | None = None
    try:
        extract_tar_any(archive_path, staging)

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
        unregister_active_stage_path(staging)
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
    requested_custom_url = bool((custom_url or "").strip())
    manifest = load_runtime_manifest(plugin_dir)
    arch = current_arch_key()
    artifact = manifest.get("artifacts", {}).get(arch)
    if not artifact:
        raise ValueError(f"Unsupported architecture: {arch}")

    if requested_custom_url:
        supplied_sha = (custom_sha256 or "").strip().lower()
        if supplied_sha and not re.fullmatch(r"[0-9a-f]{64}", supplied_sha):
            raise ValueError("custom_sha256 must be a 64-character hexadecimal SHA-256 digest")
        expected_sha = supplied_sha or str(artifact.get("sha256") or "").strip().lower()
    else:
        expected_sha = str(artifact.get("sha256") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", expected_sha):
        raise ValueError("Runtime manifest is missing a valid SHA-256 digest")

    state = load_state(paths)
    filename = str(artifact.get("filename") or "librime-runtime-linux-x86_64.tar.gz")
    expected_size = 0 if requested_custom_url else int(artifact.get("size") or 0)
    chunks = artifact.get("chunks") if isinstance(artifact.get("chunks"), list) else None

    unpacked_est = int(artifact.get("unpackedSize") or 0) or max(expected_size * 3, 16 * 1024 * 1024)
    already_cached = is_verified_cache_reusable(
        paths.cache_dir,
        filename,
        expected_sha,
        (custom_url or "").strip(),
    )
    ensure_disk_space(
        paths.data_dir,
        compute_install_space_needed(expected_size, unpacked_est, archive_already_on_disk=already_cached),
        label="librime runtime",
    )
    dl_path = fetch_verified_asset(
        asset_id=f"runtime-{arch}",
        filename=filename,
        expected_sha256=expected_sha,
        expected_size=expected_size,
        work_dir=paths.data_dir,
        cache_dir=paths.cache_dir,
        chunks=chunks,
        custom_url=(custom_url or "").strip(),
        user_cdn_base=str(state.get("cdnBaseUrl") or "").strip(),
        manifest_cdn_base=str(manifest.get("cdnBaseUrl") or "").strip(),
        direct_url=str(artifact.get("downloadUrl") or "").strip(),
        mirror_prefix=str(state.get("mirrorPrefix") or "").strip(),
        r2_fallback_base=str(manifest.get("r2FallbackBaseUrl") or "").strip(),
        region=resolve_effective_download_region(state),
        on_progress=on_progress,
    )
    is_cached = (paths.cache_dir in dl_path.parents) and not dl_path.name.startswith(".resume-")
    try:
        return install_runtime_archive(
            dl_path,
            paths,
            expected_sha256=expected_sha,
            version=str(artifact.get("version") or ""),
            unpacked_size=unpacked_est,
        )
    finally:
        if not is_cached and dl_path.exists():
            dl_path.unlink(missing_ok=True)


def remove_runtime(paths: KBPaths) -> None:
    if paths.data_dir.is_symlink():
        raise ValueError("Unsafe data_dir: symbolic links are not allowed")
    purge_entry_no_follow(paths.runtime_dir, anchor_root=paths.data_dir)
    for sp in _list_runtime_stage_residues(paths.data_dir):
        if is_orphan_stage_dir_safe_to_clean(sp):
            purge_entry_no_follow(sp, anchor_root=paths.data_dir)
    invalidate_tree_bytes_cache(paths.data_dir)


def remove_rime_core_and_repos(paths: KBPaths) -> None:
    """Uninstall librime runtime, installed Rime repositories, and verified plugin-managed rime-user files while preserving all user files."""
    from .repos import clean_managed_rime_user_entries, preflight_rime_workspace_safety

    preflight_rime_workspace_safety(paths, check_repos_root=True)
    # CRITICAL ORDER: clean rime-user BEFORE deleting repos/ so pre-manifest legacy workspaces
    # can still verify exact byte-for-byte SHA-256 provenance against repos/ files!
    clean_managed_rime_user_entries(paths, remove_manifest=True)

    remove_runtime(paths)
    purge_entry_no_follow(paths.repos_dir, anchor_root=paths.data_dir)
    purge_entry_no_follow(paths.repos_state_file, anchor_root=paths.data_dir)
    invalidate_tree_bytes_cache(paths.data_dir)

    if paths.cache_dir.is_dir() and not paths.cache_dir.is_symlink():
        for entry in list(paths.cache_dir.iterdir()):
            name = entry.name
            if (
                (name.startswith("pinyin-ptrie-") and name.endswith(".bin"))
                or (name.startswith("rime-embedded-en-") and name.endswith(".json"))
                or (name.startswith("pinyin-swipe-skeletons-") and name.endswith(".json"))
                or name == "pinyin-swipe-lexicon.json"
            ):
                purge_entry_no_follow(entry, anchor_root=paths.cache_dir)
