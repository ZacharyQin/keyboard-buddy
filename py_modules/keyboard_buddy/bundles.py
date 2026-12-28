"""Opt-in downloadable bundles and the English swipe lexicon."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import time
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Callable

from contextlib import contextmanager
import errno
import fcntl
import stat as _stat

from .paths import (
    KBPaths,
    MIN_POST_INSTALL_FREE_BYTES,
    atomic_write_json,
    compute_install_space_needed,
    cached_tree_bytes,
    create_ssl_context,
    ensure_disk_space,
    ensure_owned_by_target_user,
    ensure_real_directory_chain,
    invalidate_tree_bytes_cache,
    is_orphan_stage_dir_safe_to_clean,
    load_state,
    purge_entry_no_follow,
    register_active_stage_path,
    save_state,
    unregister_active_stage_path,
)


_SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")
_BUNDLE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


class BundleInUseError(RuntimeError):
    """Raised when a bundle directory is actively held under shared flock (.lease) by a worker process."""


def _format_bundle_in_use_message(bundle_id: str) -> str:
    if bundle_id == "voice-zh-offline":
        return "Bundle voice-zh-offline is currently in use by an active voice session; please retry after transcription finishes"
    return f"Bundle {bundle_id} is currently in use by an active session; please retry after it finishes"


@contextmanager
def _acquire_existing_bundle_exclusive_lease(
    bundle_dir: Path,
    bundle_id: str,
    user: Any = None,
):
    """Acquire non-blocking exclusive flock on `<bundle_dir>/.lease` before overwriting or uninstalling an existing bundle."""
    try:
        st_dir = os.lstat(bundle_dir)
    except FileNotFoundError:
        yield -1
        return
    if _stat.S_ISLNK(st_dir.st_mode) or not _stat.S_ISDIR(st_dir.st_mode):
        yield -1
        return

    dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    dir_fd = os.open(str(bundle_dir), dir_flags)
    lease_fd = -1
    try:
        lease_flags = (
            os.O_RDONLY
            | os.O_CREAT
            | getattr(os, "O_NOFOLLOW", 0)
            | getattr(os, "O_NONBLOCK", 0)
        )
        try:
            lease_fd = os.open(".lease", lease_flags, 0o644, dir_fd=dir_fd)
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise ValueError(f"Unsafe symlinked .lease file in bundle {bundle_id}") from exc
            raise
    finally:
        os.close(dir_fd)

    locked = False
    try:
        st_lease = os.fstat(lease_fd)
        if not _stat.S_ISREG(st_lease.st_mode):
            raise ValueError(f"Unsafe non-regular .lease entry in bundle {bundle_id}")
        if user is not None and os.geteuid() == 0 and getattr(user, "uid", 0) > 0:
            try:
                os.fchown(lease_fd, user.uid, user.gid)
            except OSError:
                pass
        try:
            fcntl.flock(lease_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            locked = True
        except BlockingIOError as exc:
            raise BundleInUseError(_format_bundle_in_use_message(bundle_id)) from exc
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                raise BundleInUseError(_format_bundle_in_use_message(bundle_id)) from exc
            raise
        yield lease_fd
    finally:
        if lease_fd >= 0:
            if locked:
                try:
                    fcntl.flock(lease_fd, fcntl.LOCK_UN)
                except OSError:
                    pass
            try:
                os.close(lease_fd)
            except OSError:
                pass


def load_bundles_manifest(plugin_dir: Path) -> dict[str, Any]:
    """Load the shipped opt-in bundle manifest."""
    manifest_path = Path(plugin_dir) / "config" / "bundles-manifest.json"
    return json.loads(manifest_path.read_text(encoding="utf-8"))


# Keep the singular spelling available for callers which use the manifest's name.
load_bundle_manifest = load_bundles_manifest


def _manifest_bundles(plugin_dir: Path) -> dict[str, dict[str, Any]]:
    manifest = load_bundles_manifest(plugin_dir)
    raw = manifest.get("bundles")
    if not isinstance(raw, dict):
        raise ValueError("bundles manifest has no bundles object")
    result: dict[str, dict[str, Any]] = {}
    for key, value in raw.items():
        if not isinstance(value, dict):
            continue
        bundle_id = str(value.get("id") or key)
        _validate_bundle_id(bundle_id)
        result[bundle_id] = value
    return result


def _validate_bundle_id(bundle_id: str) -> str:
    value = str(bundle_id or "").strip()
    if not _BUNDLE_ID_RE.fullmatch(value) or value in {".", ".."}:
        raise ValueError(f"Invalid bundle id: {bundle_id!r}")
    return value


def _validate_sha256(value: str, label: str, required: bool = True) -> str:
    digest = str(value or "").strip().lower()
    if digest or required:
        if not _SHA256_RE.fullmatch(digest):
            raise ValueError(f"{label} must be a 64-character hexadecimal SHA-256 digest")
    return digest


def _bundle_path(paths: KBPaths, bundle_id: str) -> Path:
    safe_id = _validate_bundle_id(bundle_id)
    raw_root = paths.bundles_dir
    if raw_root.is_symlink():
        raise ValueError("Unsafe bundle root: symbolic links are not allowed")
    root = raw_root.resolve()
    target = root / safe_id
    resolved_target = target.resolve()
    if resolved_target != target and (resolved_target.parent != root or target.is_symlink()):
        # A bundle id may never redirect an operation through a symlink, even
        # when that symlink happens to point at another child of the root.
        raise ValueError(f"Unsafe bundle path: {bundle_id!r}")
    return target


def _bundle_entry(plugin_dir: Path, bundle_id: str) -> dict[str, Any]:
    safe_id = _validate_bundle_id(bundle_id)
    entry = _manifest_bundles(Path(plugin_dir)).get(safe_id)
    if entry is None:
        raise ValueError(f"Unknown bundle: {safe_id}")
    return entry



_VOICE_OFFLINE_REQUIRED_FILES = (
    "libonnxruntime.so",
    "firered_stream_vad.aicv",
    "lexicon.aicl",
    "bert_mlm.aicb",
    "firered_punc.aicb",
)


def is_voice_offline_bundle_ready(bundle_dir: Path) -> bool:
    """Return True when all 5-stage offline voice workflow assets exist without symlinks."""
    if not bundle_dir.is_dir() or bundle_dir.is_symlink():
        return False
    for rel in _VOICE_OFFLINE_REQUIRED_FILES:
        fp = bundle_dir / rel
        if not fp.is_file() or fp.is_symlink():
            return False
    para_dir = bundle_dir / "paraformer"
    if para_dir.is_symlink():
        return False
    model_ok = any(
        fp.is_file() and not fp.is_symlink()
        for fp in (
            para_dir / "model.int8.onnx",
            bundle_dir / "model.int8.onnx",
            para_dir / "model.int8.ort",
            bundle_dir / "model.int8.ort",
        )
    )
    tokens_ok = (
        (para_dir / "tokens.txt").is_file() and not (para_dir / "tokens.txt").is_symlink()
    ) or (
        (bundle_dir / "tokens.txt").is_file() and not (bundle_dir / "tokens.txt").is_symlink()
    )
    return bool(model_ok and tokens_ok)


def _read_receipt(bundle_dir: Path) -> dict[str, Any]:
    receipt_path = bundle_dir / ".installed.json"
    if not receipt_path.is_file():
        return {}
    try:
        raw = json.loads(receipt_path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return {}
    return raw if isinstance(raw, dict) else {}


def _list_bundle_stage_residues(bundles_dir: Path, bundle_id: str) -> list[Path]:
    if not bundles_dir.is_dir() or bundles_dir.is_symlink():
        return []
    prefixes = (f".{bundle_id}.stage-", f".{bundle_id}.old-")
    found: list[Path] = []
    try:
        with os.scandir(bundles_dir) as it:
            for ent in it:
                if ent.name.startswith(prefixes):
                    cand = Path(ent.path)
                    if is_orphan_stage_dir_safe_to_clean(cand):
                        found.append(cand)
    except OSError:
        pass
    return found


def get_bundle_statuses(plugin_dir: Path, paths: KBPaths) -> list[dict[str, Any]]:
    """Return manifest metadata combined with each local installation receipt."""
    entries = _manifest_bundles(Path(plugin_dir))
    state = load_state(paths)
    enabled = {str(item) for item in (state.get("enabledBundles") or []) if isinstance(item, str)}
    statuses: list[dict[str, Any]] = []
    for bundle_id, entry in entries.items():
        bundle_dir = _bundle_path(paths, bundle_id)
        dir_present = bundle_dir.exists() or bundle_dir.is_symlink()
        stage_residues = _list_bundle_stage_residues(paths.bundles_dir, bundle_id)
        receipt = _read_receipt(bundle_dir) if (bundle_dir.is_dir() and not bundle_dir.is_symlink()) else {}
        if bundle_id == "voice-zh-offline":
            installed = is_voice_offline_bundle_ready(bundle_dir)
        else:
            payload_name = "libkb_swipe_ctc.so" if bundle_id == "swipe-ctc-encoder" else "en.json"
            payload_path = bundle_dir / payload_name
            installed = bool(
                bundle_dir.is_dir()
                and not bundle_dir.is_symlink()
                and payload_path.is_file()
                and not payload_path.is_symlink()
            )
        disk_bytes = cached_tree_bytes(bundle_dir) if dir_present else 0
        for sp in stage_residues:
            disk_bytes += cached_tree_bytes(sp)
        has_residue = bool((dir_present and not installed) or bool(stage_residues))
        installed_sha = str(receipt.get("sha256") or "").strip().lower() if installed else ""
        expected_sha = str(entry.get("sha256") or "").strip().lower()
        statuses.append(
            {
                "id": bundle_id,
                "kind": str(entry.get("kind") or ""),
                "name": str(entry.get("name") or bundle_id),
                "description": str(entry.get("description") or ""),
                "license": str(entry.get("license") or ""),
                "source": str(entry.get("source") or ""),
                "installed": installed,
                "hasResidue": has_residue,
                "diskBytes": disk_bytes,
                "unpackedSize": int(entry.get("unpackedSize") or 0),
                "enabled": bundle_id in enabled,
                "version": str(receipt.get("version") or "") if installed else "",
                "installedSha256": installed_sha,
                "expectedVersion": str(entry.get("version") or ""),
                "expectedSha256": expected_sha,
                "expectedSize": int(entry.get("size") or 0),
                "filename": str(entry.get("filename") or ""),
                "wordCount": int(entry.get("wordCount") or 0),
                "needsUpdate": bool(installed and installed_sha and expected_sha and installed_sha != expected_sha),
            }
        )
    return statuses


# Names used by older callers and by the plugin facade.
list_bundle_statuses = get_bundle_statuses
get_bundles_status = get_bundle_statuses


def _validate_archive_contents(staging: Path, bundle_id: str) -> tuple[int, dict[str, Any]]:
    """Validate a bundle's required payload and return its entry count and metadata."""
    safe_id = _validate_bundle_id(bundle_id)
    if safe_id == "swipe-ctc-encoder":
        so_path = staging / "libkb_swipe_ctc.so"
        if not so_path.is_file() or so_path.is_symlink():
            raise ValueError("Invalid swipe-ctc-encoder bundle: missing libkb_swipe_ctc.so")
        head = so_path.read_bytes()[:16]
        if len(head) < 16 or not head.startswith(b"\x7fELF"):
            raise ValueError("Invalid swipe-ctc-encoder bundle: libkb_swipe_ctc.so is not an ELF shared object")
        return 0, {}
    if safe_id == "voice-zh-offline":
        if not is_voice_offline_bundle_ready(staging):
            raise ValueError("Invalid voice-zh-offline bundle: missing required 5-stage offline voice assets")
        for so_name in ("libonnxruntime.so", "libkb_voice_offline.so", "libsherpa-onnx-c-api.so"):
            so_fp = staging / so_name
            if so_name != "libonnxruntime.so" and not so_fp.exists():
                continue
            head = so_fp.read_bytes()[:16]
            if len(head) < 16 or not head.startswith(b"\x7fELF\x02"):
                raise ValueError(f"Invalid voice-zh-offline bundle: {so_name} is not an ELF64 shared object")
        return 295392, {}
    if safe_id != "swipe-en-lexicon":
        raise ValueError(f"Unsupported bundle kind: {safe_id}")
    payload_path = staging / "en.json"
    if not payload_path.is_file() or payload_path.is_symlink():
        raise ValueError("Invalid swipe-en-lexicon bundle: missing en.json")
    try:
        payload = json.loads(payload_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, ValueError) as exc:
        raise ValueError("Invalid swipe-en-lexicon bundle: en.json is not valid JSON") from exc
    if not isinstance(payload, dict) or not isinstance(payload.get("entries"), list):
        raise ValueError("Invalid swipe-en-lexicon bundle: en.json requires an entries list")
    return len(payload["entries"]), payload


_KNOWN_BUNDLE_UNPACKED_SIZES: dict[str, int] = {
    "voice-zh-offline": 488_626_535,
}


def _estimate_bundle_unpacked_bytes(
    bundle_id: str,
    archive_bytes: int,
    manifest_unpacked: int | None = None,
) -> int:
    if manifest_unpacked is not None and int(manifest_unpacked) > 0:
        return int(manifest_unpacked)
    known = _KNOWN_BUNDLE_UNPACKED_SIZES.get(bundle_id)
    if known is not None:
        return known
    return max(max(0, int(archive_bytes)) * 3, 4 * 1024 * 1024)


def install_bundle_archive(
    archive_path: Path | str,
    paths: KBPaths,
    bundle_id: str = "swipe-en-lexicon",
    expected_sha256: str = "",
    version: str = "",
    unpacked_size: int | None = None,
    *,
    reclaimable_bytes: int = 0,
    min_post_install_free_bytes: int = MIN_POST_INSTALL_FREE_BYTES,
) -> dict[str, Any]:
    """Verify, validate, and atomically install one bundle archive under exclusive .lease flock."""
    import shutil
    import tempfile
    from .cdn_fetch import extract_tar_any, sha256_file

    archive = Path(archive_path)
    if not archive.is_file():
        raise FileNotFoundError(f"Bundle archive not found: {archive}")
    # Keep a runtime-style positional form working for callers that pass the
    # expected digest as the third argument.
    if expected_sha256 == "" and _SHA256_RE.fullmatch(str(bundle_id or "")):
        expected_sha256, bundle_id = str(bundle_id), "swipe-en-lexicon"
    safe_id = _validate_bundle_id(bundle_id)
    expected = _validate_sha256(expected_sha256, "Bundle manifest SHA-256")
    actual = sha256_file(archive)
    if actual.lower() != expected:
        raise ValueError(f"Bundle SHA-256 mismatch: expected {expected}, got {actual}")

    bundle_root = paths.bundles_dir
    arch_size = archive.stat().st_size
    unpacked_est = _estimate_bundle_unpacked_bytes(safe_id, arch_size, unpacked_size)
    reclaim = max(0, int(reclaimable_bytes))
    unpacked_peak = compute_install_space_needed(
        arch_size,
        unpacked_est,
        archive_already_on_disk=True,
        reclaimable_bytes=reclaim,
        min_post_install_free_bytes=min_post_install_free_bytes,
    )
    ensure_disk_space(
        bundle_root,
        unpacked_peak,
        label=f"bundle {safe_id}",
        net_install_bytes=max(0, unpacked_est - reclaim),
        min_post_install_free_bytes=min_post_install_free_bytes,
    )
    bundle_root.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".{safe_id}.stage-.pid{os.getpid()}.", dir=str(bundle_root)))
    register_active_stage_path(staging)
    backup: Path | None = None
    target = _bundle_path(paths, safe_id)
    try:
        extract_tar_any(archive, staging)
        word_count, _payload = _validate_archive_contents(staging, safe_id)
        atomic_write_json(
            staging / ".installed.json",
            {
                "version": version or "custom",
                "sha256": actual,
                "installedAt": int(time.time()),
                "wordCount": word_count,
            },
            paths.user,
        )

        with _acquire_existing_bundle_exclusive_lease(target, safe_id, user=paths.user):
            if target.exists() or target.is_symlink():
                backup = bundle_root / f".{safe_id}.old-{time.time_ns()}"
                target.rename(backup)
            staging.rename(target)
            ensure_owned_by_target_user(target, paths.user)
            if backup and backup.exists():
                shutil.rmtree(backup, ignore_errors=True)
                backup = None
    except Exception:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        if backup and backup.exists() and not target.exists():
            backup.rename(target)
        raise
    finally:
        unregister_active_stage_path(staging)
        if backup and backup.exists():
            shutil.rmtree(backup, ignore_errors=True)

    state = load_state(paths)
    save_state(paths, {"reloadEpoch": int(state.get("reloadEpoch") or 0) + 1})
    return {"sha256": actual, "version": version or "custom", "wordCount": word_count}


def import_local_bundle(
    plugin_dir: Path,
    paths: KBPaths,
    bundle_id: str,
    archive_path: Path | str,
) -> dict[str, Any]:
    """Import a local archive after checking against the shipped manifest."""
    entry = _bundle_entry(Path(plugin_dir), bundle_id)
    expected = _validate_sha256(str(entry.get("sha256") or ""), "Bundle manifest SHA-256")
    raw_unpacked = int(entry.get("unpackedSize") or 0) or None
    return install_bundle_archive(
        archive_path,
        paths,
        bundle_id,
        expected_sha256=expected,
        version=str(entry.get("version") or "local"),
        unpacked_size=raw_unpacked,
    )


def download_and_install_bundle(
    plugin_dir: Path,
    paths: KBPaths,
    bundle_id: str,
    custom_url: str = "",
    custom_sha256: str = "",
    on_progress: Callable[[int, int], None] | None = None,
) -> dict[str, Any]:
    """Download a manifest bundle across the built-in multi-CDN chain (supporting <=19 MiB chunks & .tar.zst) and install it."""
    from .cdn_fetch import fetch_verified_asset, is_verified_cache_reusable

    entry = _bundle_entry(Path(plugin_dir), bundle_id)
    requested_custom_url = bool(str(custom_url or "").strip())
    supplied_sha = str(custom_sha256 or "").strip().lower()
    if requested_custom_url:
        if supplied_sha and not _SHA256_RE.fullmatch(supplied_sha):
            raise ValueError("custom_sha256 must be a 64-character hexadecimal SHA-256 digest")
        expected = supplied_sha or _validate_sha256(str(entry.get("sha256") or ""), "Bundle manifest SHA-256")
    else:
        expected = _validate_sha256(str(entry.get("sha256") or ""), "Bundle manifest SHA-256")

    state = load_state(paths)
    manifest = load_bundles_manifest(Path(plugin_dir))
    filename = str(entry.get("filename") or "")
    expected_size = int(entry.get("size") or 0)
    chunks = entry.get("chunks") if isinstance(entry.get("chunks"), list) else None

    raw_unpacked = int(entry.get("unpackedSize") or 0) or None
    unpacked_est = _estimate_bundle_unpacked_bytes(bundle_id, expected_size, raw_unpacked)
    already_cached = is_verified_cache_reusable(
        paths.cache_dir,
        filename,
        expected,
        str(custom_url or "").strip(),
    )
    existing_target = _bundle_path(paths, bundle_id)
    with _acquire_existing_bundle_exclusive_lease(existing_target, bundle_id, user=paths.user):
        pass
    peak_needed = compute_install_space_needed(
        expected_size,
        unpacked_est,
        archive_already_on_disk=already_cached,
    )
    ensure_disk_space(
        paths.data_dir,
        peak_needed,
        label=f"bundle {bundle_id}",
        net_install_bytes=unpacked_est,
    )
    dl_path = fetch_verified_asset(
        asset_id=f"bundle-{bundle_id}",
        filename=filename,
        expected_sha256=expected,
        expected_size=expected_size,
        work_dir=paths.data_dir,
        cache_dir=paths.cache_dir,
        chunks=chunks,
        custom_url=str(custom_url or "").strip(),
        user_cdn_base=str(state.get("cdnBaseUrl") or "").strip(),
        manifest_cdn_base=str(manifest.get("cdnBaseUrl") or "").strip(),
        direct_url=str(entry.get("downloadUrl") or "").strip(),
        direct_urls=entry.get("urls") if isinstance(entry.get("urls"), list) else None,
        skip_default_cdn=bool(entry.get("skipDefaultCdn", False)),
        mirror_prefix=str(state.get("mirrorPrefix") or "").strip(),
        r2_fallback_base=str(manifest.get("r2FallbackBaseUrl") or "").strip(),
        on_progress=on_progress,
    )
    is_cached = paths.cache_dir in dl_path.parents
    reclaim_dl_bytes = 0 if is_cached else (dl_path.stat().st_size if dl_path.is_file() else 0)
    try:
        return install_bundle_archive(
            dl_path,
            paths,
            bundle_id,
            expected_sha256=expected,
            version=str(entry.get("version") or "custom"),
            unpacked_size=unpacked_est,
            reclaimable_bytes=reclaim_dl_bytes,
        )
    finally:
        if not is_cached and dl_path.exists():
            dl_path.unlink(missing_ok=True)


def install_bundle(
    plugin_dir: Path,
    paths: KBPaths,
    bundle_id: str,
    custom_url: str = "",
    custom_sha256: str = "",
    on_progress: Callable[[int, int], None] | None = None,
) -> dict[str, Any]:
    """Compatibility alias for the download-and-install operation."""
    return download_and_install_bundle(plugin_dir, paths, bundle_id, custom_url, custom_sha256, on_progress)


def remove_bundle(paths: KBPaths, bundle_id: str) -> None:
    """Remove the bundle directory (if not leased under shared flock) and any orphaned staging directories."""
    safe_id = _validate_bundle_id(bundle_id)
    target = _bundle_path(paths, safe_id)
    root = paths.bundles_dir.resolve()
    if target == root or target.parent != root:
        raise ValueError(f"Unsafe bundle path: {bundle_id!r}")
    if paths.bundles_dir.is_symlink():
        raise ValueError("Unsafe bundles root: symbolic links are not allowed")
    with _acquire_existing_bundle_exclusive_lease(target, safe_id, user=paths.user):
        removed_any = purge_entry_no_follow(target, anchor_root=paths.bundles_dir)
    for sp in _list_bundle_stage_residues(paths.bundles_dir, safe_id):
        if sp.parent.resolve() == root and is_orphan_stage_dir_safe_to_clean(sp):
            removed_any = purge_entry_no_follow(sp, anchor_root=paths.bundles_dir) or removed_any
    invalidate_tree_bytes_cache(paths.bundles_dir)
    if removed_any:
        state = load_state(paths)
        save_state(paths, {"reloadEpoch": int(state.get("reloadEpoch") or 0) + 1})


def load_english_swipe_lexicon(paths: KBPaths) -> tuple[str, list[list[Any]]]:
    """Load the installed English lexicon without retaining malformed entries."""
    bundle_dir = _bundle_path(paths, "swipe-en-lexicon")
    payload_path = bundle_dir / "en.json"
    if not payload_path.is_file() or payload_path.is_symlink():
        return "", []
    try:
        payload = json.loads(payload_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, ValueError):
        return "", []
    entries = payload.get("entries") if isinstance(payload, dict) else None
    if not isinstance(entries, list):
        return "", []
    receipt = _read_receipt(bundle_dir)
    version = str(receipt.get("version") or payload.get("version") or "") if isinstance(payload, dict) else ""
    clean: list[list[Any]] = []
    for row in entries:
        if not isinstance(row, list) or len(row) < 2:
            continue
        try:
            clean.append([str(row[0]), int(row[1])])
        except (TypeError, ValueError, OverflowError):
            continue
    return version, clean


def list_installed_bundle_licenses(paths: KBPaths) -> list[dict[str, str]]:
    """Return text license files from installed bundles for the license screen."""
    root = paths.bundles_dir
    if not root.is_dir() or root.is_symlink():
        return []
    result: list[dict[str, str]] = []
    for bundle_dir in sorted(root.iterdir(), key=lambda path: path.name):
        if not bundle_dir.is_dir() or bundle_dir.is_symlink():
            continue
        top_notice = bundle_dir / "THIRD_PARTY_NOTICES.txt"
        if top_notice.is_file() and not top_notice.is_symlink():
            try:
                result.append(
                    {
                        "name": f"{bundle_dir.name}/THIRD_PARTY_NOTICES.txt",
                        "excerpt": top_notice.read_text(encoding="utf-8", errors="replace")[:2400],
                    }
                )
            except OSError:
                pass
        licenses_dir = bundle_dir / "licenses"
        if not licenses_dir.is_dir() or licenses_dir.is_symlink():
            continue
        base = licenses_dir.resolve()
        for path in sorted(licenses_dir.rglob("*"), key=lambda item: item.as_posix()):
            if not path.is_file() or path.is_symlink() or path.suffix.lower() not in {".txt", ".md"}:
                continue
            try:
                resolved = path.resolve()
                if resolved != base and base not in resolved.parents:
                    continue
                rel = path.relative_to(licenses_dir).as_posix()
                result.append(
                    {
                        "name": f"{bundle_dir.name}/{rel}",
                        "excerpt": path.read_text(encoding="utf-8", errors="replace")[:2400],
                    }
                )
            except (OSError, ValueError):
                continue
    return result


__all__ = [
    "BundleInUseError",
    "download_and_install_bundle",
    "get_bundle_statuses",
    "import_local_bundle",
    "install_bundle",
    "install_bundle_archive",
    "is_voice_offline_bundle_ready",
    "list_bundle_statuses",
    "list_installed_bundle_licenses",
    "load_bundles_manifest",
    "load_bundle_manifest",
    "load_english_swipe_lexicon",
    "remove_bundle",
]
