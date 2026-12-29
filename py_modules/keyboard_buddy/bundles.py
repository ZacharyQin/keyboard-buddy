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
    INSTALL_DISK_MARGIN_BYTES,
    KBPaths,
    MIN_POST_INSTALL_FREE_BYTES,
    _statvfs_available_bytes_strict,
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


_BUNDLE_FS_METADATA_OVERHEAD_BYTES = 1 * 1024 * 1024
_RESERVED_BUNDLE_ROOT_ENTRIES = frozenset({".lease", ".installed.json"})


def _resolve_target_dev(target_path: Path) -> int:
    """Resolve `st_dev` of `target_path` (or its nearest existing non-symlink ancestor)."""
    cur = Path(os.path.abspath(os.fspath(target_path)))
    while not os.path.lexists(cur) and cur != cur.parent:
        cur = cur.parent
    st = os.lstat(cur)
    if _stat.S_ISLNK(st.st_mode):
        raise ValueError(f"Unsafe symlink in bundle path ancestry: {cur}")
    return int(st.st_dev)


def _measure_reclaimable_file_bytes(file_path: Path, target_dev: int) -> int:
    """Conservatively compute bytes actually freed on `target_dev` when `file_path` is unlinked."""
    try:
        st = os.lstat(file_path)
    except OSError:
        return 0
    if _stat.S_ISLNK(st.st_mode) or not _stat.S_ISREG(st.st_mode):
        return 0
    if int(st.st_dev) != int(target_dev):
        return 0
    if int(getattr(st, "st_nlink", 1)) != 1:
        return 0
    logical = max(0, int(st.st_size))
    if hasattr(st, "st_blocks"):
        return min(logical, max(0, int(st.st_blocks) * 512))
    return logical


def _close_fd_quiet(fd: int) -> None:
    if fd >= 0:
        try:
            os.close(fd)
        except OSError:
            pass


def _unlock_and_close_fd_quiet(fd: int, locked: bool) -> None:
    if fd >= 0:
        if locked:
            try:
                fcntl.flock(fd, fcntl.LOCK_UN)
            except OSError:
                pass
        _close_fd_quiet(fd)


def _measure_stage_allocated_bytes(root: Path) -> int:
    """Measure real block-aligned disk consumption of a staged bundle tree (never following symlinks)."""
    try:
        st_root = os.lstat(root)
    except OSError:
        return 0
    if _stat.S_ISLNK(st_root.st_mode) or not _stat.S_ISDIR(st_root.st_mode):
        return 0

    total = max(4096, int(getattr(st_root, "st_blocks", 0)) * 512)
    stack = [root]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for ent in it:
                    try:
                        st = ent.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    mode = st.st_mode
                    if _stat.S_ISLNK(mode):
                        total += max(int(st.st_size), int(getattr(st, "st_blocks", 0)) * 512)
                    elif _stat.S_ISDIR(mode):
                        total += max(4096, int(getattr(st, "st_blocks", 0)) * 512)
                        stack.append(Path(ent.path))
                    elif _stat.S_ISREG(mode):
                        logical = max(0, int(st.st_size))
                        block_aligned = ((logical + 4095) // 4096) * 4096 if logical > 0 else 0
                        blocks_bytes = max(0, int(getattr(st, "st_blocks", 0)) * 512)
                        total += max(logical, block_aligned, blocks_bytes)
        except OSError:
            continue
    return total


def _ensure_tree_removable_no_follow(target: Path, parent_dir: Path, bundle_id: str) -> None:
    """Verify parent_dir and every non-symlink directory inside target have W_OK|X_OK so backup rmtree can succeed."""
    try:
        st_parent = os.lstat(parent_dir)
    except OSError as exc:
        raise PermissionError(
            errno.EACCES,
            f"Cannot verify parent directory permissions for bundle {bundle_id} ({parent_dir}): {exc}",
        ) from exc
    if (
        _stat.S_ISLNK(st_parent.st_mode)
        or not _stat.S_ISDIR(st_parent.st_mode)
        or (st_parent.st_mode & 0o222) == 0
        or (st_parent.st_mode & 0o111) == 0
        or not os.access(parent_dir, os.W_OK | os.X_OK)
    ):
        raise PermissionError(
            errno.EACCES,
            f"Bundle root directory is not writable/searchable for replacing {bundle_id}: {parent_dir}",
        )

    if not os.path.lexists(target):
        return
    try:
        st_root = os.lstat(target)
    except FileNotFoundError:
        return
    if _stat.S_ISLNK(st_root.st_mode) or not _stat.S_ISDIR(st_root.st_mode):
        return

    stack = [target]
    while stack:
        cur_dir = stack.pop()
        try:
            st_cur = os.lstat(cur_dir)
        except OSError as exc:
            raise PermissionError(
                errno.EACCES,
                f"Cannot inspect existing bundle directory for reclamation ({cur_dir}): {exc}",
            ) from exc
        if _stat.S_ISLNK(st_cur.st_mode) or not _stat.S_ISDIR(st_cur.st_mode):
            continue
        if (
            (st_cur.st_mode & 0o222) == 0
            or (st_cur.st_mode & 0o111) == 0
            or not os.access(cur_dir, os.W_OK | os.X_OK)
        ):
            raise PermissionError(
                errno.EACCES,
                f"Existing bundle directory contains non-removable read-only directory ({cur_dir}); "
                f"cannot guarantee post-install free disk space floor for {bundle_id}",
            )
        try:
            with os.scandir(cur_dir) as it:
                for ent in it:
                    if ent.is_symlink():
                        continue
                    if ent.is_dir(follow_symlinks=False):
                        stack.append(Path(ent.path))
        except OSError as exc:
            raise PermissionError(
                errno.EACCES,
                f"Cannot traverse existing bundle directory for reclamation ({cur_dir}): {exc}",
            ) from exc


def _measure_reclaimable_tree_bytes(root: Path, target_dev: int | None = None) -> int:
    """Conservatively measure disk bytes freed on `target_dev` when `root` is removed, deduplicating hardlinks."""
    try:
        st_root = os.lstat(root)
    except OSError:
        return 0
    if _stat.S_ISLNK(st_root.st_mode) or not _stat.S_ISDIR(st_root.st_mode):
        return 0

    eff_dev = int(st_root.st_dev) if target_dev is None else int(target_dev)
    if int(st_root.st_dev) != eff_dev:
        return 0

    # Map (st_dev, st_ino) -> (seen_links_in_tree, st_nlink, alloc_bytes)
    inode_table: dict[tuple[int, int], tuple[int, int, int]] = {}
    stack = [root]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for ent in it:
                    try:
                        st = ent.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    mode = st.st_mode
                    if _stat.S_ISLNK(mode):
                        continue
                    if int(st.st_dev) != eff_dev:
                        continue
                    if _stat.S_ISDIR(mode):
                        stack.append(Path(ent.path))
                    elif _stat.S_ISREG(mode):
                        logical = max(0, int(st.st_size))
                        if hasattr(st, "st_blocks"):
                            alloc_bytes = min(logical, max(0, int(st.st_blocks) * 512))
                        else:
                            alloc_bytes = logical
                        nlink = max(1, int(getattr(st, "st_nlink", 1)))
                        key = (int(st.st_dev), int(st.st_ino))
                        prev = inode_table.get(key)
                        if prev is None:
                            inode_table[key] = (1, nlink, alloc_bytes)
                        else:
                            inode_table[key] = (prev[0] + 1, nlink, alloc_bytes)
        except OSError:
            continue

    total = 0
    for seen_links, nlink, alloc_bytes in inode_table.values():
        if seen_links == nlink:
            total += alloc_bytes
    return total


@contextmanager
def _acquire_bundle_publish_lock(paths: KBPaths, bundle_id: str):
    """Serialize all cross-process install/replace/remove writers per bundle (including first-time publish)."""
    safe_id = _validate_bundle_id(bundle_id)
    if paths.data_dir.is_symlink():
        raise ValueError("Unsafe data root: symbolic links are not allowed")
    if paths.bundles_dir.is_symlink():
        raise ValueError("Unsafe bundles root: symbolic links are not allowed")
    ensure_real_directory_chain(paths.data_dir, paths.data_dir, create=True)

    dir_flags = (
        os.O_RDONLY
        | getattr(os, "O_DIRECTORY", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_CLOEXEC", 0)
    )
    lock_flags = (
        os.O_RDONLY
        | os.O_CREAT
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_CLOEXEC", 0)
        | getattr(os, "O_NONBLOCK", 0)
    )
    lock_name = f".bundle-{safe_id}.publish.lock"

    data_dir_fd = -1
    lock_fd = -1
    locked = False
    for _attempt in range(8):
        data_dir_fd = os.open(str(paths.data_dir), dir_flags)
        try:
            st_data_fd = os.fstat(data_dir_fd)
            st_data_path = os.lstat(paths.data_dir)
            if not _stat.S_ISDIR(st_data_path.st_mode) or (
                st_data_fd.st_dev,
                st_data_fd.st_ino,
            ) != (st_data_path.st_dev, st_data_path.st_ino):
                _close_fd_quiet(data_dir_fd)
                data_dir_fd = -1
                continue

            try:
                lock_fd = os.open(lock_name, lock_flags, 0o644, dir_fd=data_dir_fd)
            except OSError as exc:
                if exc.errno == errno.ELOOP:
                    raise ValueError(f"Unsafe symlinked publish lock for bundle {safe_id}") from exc
                raise

            st_lock_fd = os.fstat(lock_fd)
            if not _stat.S_ISREG(st_lock_fd.st_mode):
                raise ValueError(f"Unsafe non-regular publish lock for bundle {safe_id}")
            if paths.user is not None and os.geteuid() == 0 and getattr(paths.user, "uid", 0) > 0:
                try:
                    os.fchown(lock_fd, paths.user.uid, paths.user.gid)
                except OSError:
                    pass

            fcntl.flock(lock_fd, fcntl.LOCK_EX)
            locked = True

            try:
                st_lock_now = os.stat(lock_name, dir_fd=data_dir_fd, follow_symlinks=False)
                st_data_now = os.lstat(paths.data_dir)
            except FileNotFoundError:
                st_lock_now = None
                st_data_now = None

            if (
                st_lock_now is None
                or st_data_now is None
                or not _stat.S_ISREG(st_lock_now.st_mode)
                or (st_lock_now.st_dev, st_lock_now.st_ino) != (st_lock_fd.st_dev, st_lock_fd.st_ino)
                or (st_data_now.st_dev, st_data_now.st_ino) != (st_data_fd.st_dev, st_data_fd.st_ino)
            ):
                _unlock_and_close_fd_quiet(lock_fd, locked)
                lock_fd = -1
                locked = False
                _close_fd_quiet(data_dir_fd)
                data_dir_fd = -1
                continue

            break
        except Exception:
            _unlock_and_close_fd_quiet(lock_fd, locked)
            lock_fd = -1
            locked = False
            _close_fd_quiet(data_dir_fd)
            data_dir_fd = -1
            raise
    else:
        raise BundleInUseError(_format_bundle_in_use_message(safe_id))

    try:
        yield lock_fd
    finally:
        _unlock_and_close_fd_quiet(lock_fd, locked)
        _close_fd_quiet(data_dir_fd)


@contextmanager
def _prepare_and_lock_stage_lease(staging_dir: Path, bundle_id: str, user: Any = None):
    """Exclusively create a fresh regular `.lease` inode (`O_CREAT | O_EXCL | O_NOFOLLOW`) inside `staging_dir` and hold `LOCK_EX`."""
    dir_flags = (
        os.O_RDONLY
        | getattr(os, "O_DIRECTORY", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_CLOEXEC", 0)
    )
    lease_flags = (
        os.O_RDWR
        | os.O_CREAT
        | os.O_EXCL
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_CLOEXEC", 0)
        | getattr(os, "O_NONBLOCK", 0)
    )
    stage_dir_fd = os.open(str(staging_dir), dir_flags)
    lease_fd = -1
    locked = False
    try:
        try:
            lease_fd = os.open(".lease", lease_flags, 0o644, dir_fd=stage_dir_fd)
        except FileExistsError as exc:
            raise ValueError(
                f"Invalid bundle archive: reserved .lease entry pre-existed in staged bundle {bundle_id}"
            ) from exc
        except OSError as exc:
            if exc.errno in (errno.ELOOP, errno.EEXIST):
                raise ValueError(
                    f"Invalid bundle archive: reserved or symlinked .lease entry in staged bundle {bundle_id}"
                ) from exc
            raise
        st_lease = os.fstat(lease_fd)
        if not _stat.S_ISREG(st_lease.st_mode) or int(getattr(st_lease, "st_nlink", 1)) != 1 or int(st_lease.st_size) != 0:
            raise ValueError(f"Unsafe non-exclusive .lease entry in staged bundle {bundle_id}")
        if user is not None and os.geteuid() == 0 and getattr(user, "uid", 0) > 0:
            try:
                os.fchown(lease_fd, user.uid, user.gid)
            except OSError:
                pass
        fcntl.flock(lease_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        locked = True
        yield lease_fd
    finally:
        _unlock_and_close_fd_quiet(lease_fd, locked)
        _close_fd_quiet(stage_dir_fd)


@contextmanager
def _acquire_existing_bundle_exclusive_lease(
    bundle_dir: Path,
    bundle_id: str,
    user: Any = None,
    *,
    _before_flock_hook: Callable[[], None] | None = None,
):
    """Acquire non-blocking exclusive flock on live `<bundle_dir>/.lease` with post-lock `(st_dev, st_ino)` verification."""
    parent_dir = bundle_dir.parent
    entry_name = bundle_dir.name
    dir_flags = (
        os.O_RDONLY
        | getattr(os, "O_DIRECTORY", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_CLOEXEC", 0)
    )
    lease_flags = (
        os.O_RDONLY
        | os.O_CREAT
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_CLOEXEC", 0)
        | getattr(os, "O_NONBLOCK", 0)
    )

    parent_fd = -1
    dir_fd = -1
    lease_fd = -1
    locked = False

    for _attempt in range(8):
        try:
            st_parent_path = os.lstat(parent_dir)
        except FileNotFoundError:
            yield -1
            return
        if _stat.S_ISLNK(st_parent_path.st_mode):
            raise ValueError("Unsafe bundles root: symbolic links are not allowed")
        if not _stat.S_ISDIR(st_parent_path.st_mode):
            yield -1
            return

        try:
            parent_fd = os.open(str(parent_dir), dir_flags)
        except FileNotFoundError:
            yield -1
            return

        try:
            st_parent_fd = os.fstat(parent_fd)
            if (st_parent_fd.st_dev, st_parent_fd.st_ino) != (st_parent_path.st_dev, st_parent_path.st_ino):
                _close_fd_quiet(parent_fd)
                parent_fd = -1
                continue

            try:
                st_entry = os.stat(entry_name, dir_fd=parent_fd, follow_symlinks=False)
            except FileNotFoundError:
                _close_fd_quiet(parent_fd)
                parent_fd = -1
                yield -1
                return

            if _stat.S_ISLNK(st_entry.st_mode) or not _stat.S_ISDIR(st_entry.st_mode):
                _close_fd_quiet(parent_fd)
                parent_fd = -1
                yield -1
                return

            try:
                dir_fd = os.open(entry_name, dir_flags, dir_fd=parent_fd)
            except FileNotFoundError:
                _close_fd_quiet(parent_fd)
                parent_fd = -1
                continue

            st_dir_fd = os.fstat(dir_fd)

            try:
                lease_fd = os.open(".lease", lease_flags, 0o644, dir_fd=dir_fd)
            except OSError as exc:
                if exc.errno == errno.ELOOP:
                    raise ValueError(f"Unsafe symlinked .lease file in bundle {bundle_id}") from exc
                raise

            st_lease_fd = os.fstat(lease_fd)
            if not _stat.S_ISREG(st_lease_fd.st_mode):
                raise ValueError(f"Unsafe non-regular .lease entry in bundle {bundle_id}")
            if user is not None and os.geteuid() == 0 and getattr(user, "uid", 0) > 0:
                try:
                    os.fchown(lease_fd, user.uid, user.gid)
                except OSError:
                    pass

            if _before_flock_hook is not None:
                _before_flock_hook()

            try:
                fcntl.flock(lease_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                locked = True
            except BlockingIOError as exc:
                raise BundleInUseError(_format_bundle_in_use_message(bundle_id)) from exc
            except OSError as exc:
                if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                    raise BundleInUseError(_format_bundle_in_use_message(bundle_id)) from exc
                raise

            # Post-lock identity re-verification: confirm parent_dir, target_dir, and target_dir/.lease
            # at the live filesystem path STILL refer to the exact (st_dev, st_ino) fds we hold locked.
            try:
                st_parent_now = os.lstat(parent_dir)
                st_dir_now = os.stat(entry_name, dir_fd=parent_fd, follow_symlinks=False)
                st_lease_in_dir = os.stat(".lease", dir_fd=dir_fd, follow_symlinks=False)
                st_lease_path_now = os.lstat(bundle_dir / ".lease")
            except FileNotFoundError:
                st_parent_now = None
                st_dir_now = None
                st_lease_in_dir = None
                st_lease_path_now = None

            if (
                st_parent_now is None
                or st_dir_now is None
                or st_lease_in_dir is None
                or st_lease_path_now is None
                or not _stat.S_ISDIR(st_dir_now.st_mode)
                or not _stat.S_ISREG(st_lease_in_dir.st_mode)
                or not _stat.S_ISREG(st_lease_path_now.st_mode)
                or (st_parent_now.st_dev, st_parent_now.st_ino) != (st_parent_fd.st_dev, st_parent_fd.st_ino)
                or (st_dir_now.st_dev, st_dir_now.st_ino) != (st_dir_fd.st_dev, st_dir_fd.st_ino)
                or (st_lease_in_dir.st_dev, st_lease_in_dir.st_ino) != (st_lease_fd.st_dev, st_lease_fd.st_ino)
                or (st_lease_path_now.st_dev, st_lease_path_now.st_ino) != (st_lease_fd.st_dev, st_lease_fd.st_ino)
            ):
                _unlock_and_close_fd_quiet(lease_fd, locked)
                lease_fd = -1
                locked = False
                _close_fd_quiet(dir_fd)
                dir_fd = -1
                _close_fd_quiet(parent_fd)
                parent_fd = -1
                continue

            break
        except Exception:
            _unlock_and_close_fd_quiet(lease_fd, locked)
            lease_fd = -1
            locked = False
            _close_fd_quiet(dir_fd)
            dir_fd = -1
            _close_fd_quiet(parent_fd)
            parent_fd = -1
            raise
    else:
        raise BundleInUseError(_format_bundle_in_use_message(bundle_id))

    try:
        yield lease_fd
    finally:
        _unlock_and_close_fd_quiet(lease_fd, locked)
        _close_fd_quiet(dir_fd)
        _close_fd_quiet(parent_fd)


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
    """Verify, validate, and atomically install one bundle archive under publish lock + verified .lease flock."""
    import shutil
    import tempfile
    from .cdn_fetch import extract_tar_any, inspect_tar_archive_summary, sha256_file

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

    arch_size = archive.stat().st_size
    actual_archive_unpacked = inspect_tar_archive_summary(
        archive,
        forbidden_root_entries=_RESERVED_BUNDLE_ROOT_ENTRIES,
    )
    manifest_unpacked = _estimate_bundle_unpacked_bytes(safe_id, arch_size, unpacked_size)
    effective_unpacked = max(manifest_unpacked, actual_archive_unpacked) + _BUNDLE_FS_METADATA_OVERHEAD_BYTES

    with _acquire_bundle_publish_lock(paths, safe_id):
        bundle_root = paths.bundles_dir
        target_dev = _resolve_target_dev(bundle_root)
        target = _bundle_path(paths, safe_id)
        with _acquire_existing_bundle_exclusive_lease(target, safe_id, user=paths.user):
            old_target_reclaim = _measure_reclaimable_tree_bytes(target, target_dev=target_dev)
            verified_archive_reclaim = min(
                max(0, int(reclaimable_bytes)),
                _measure_reclaimable_file_bytes(archive, target_dev),
            )
            reclaim_after_publish = verified_archive_reclaim + old_target_reclaim

            # Gate 2 (pre-unpack): archive + old_target + new .stage coexist at peak,
            # while reclaim_after_publish only credits post-publish >= 1 GiB free floor.
            unpacked_peak = compute_install_space_needed(
                arch_size,
                effective_unpacked,
                archive_already_on_disk=True,
                reclaimable_bytes=reclaim_after_publish,
                min_post_install_free_bytes=min_post_install_free_bytes,
            )
            avail_before_stage = ensure_disk_space(
                bundle_root,
                unpacked_peak,
                label=f"bundle {safe_id}",
                net_install_bytes=effective_unpacked,
                reclaimable_bytes=reclaim_after_publish,
                min_post_install_free_bytes=min_post_install_free_bytes,
            )

            ensure_real_directory_chain(paths.data_dir, bundle_root, create=True)
            staging = Path(tempfile.mkdtemp(prefix=f".{safe_id}.stage-.pid{os.getpid()}.", dir=str(bundle_root)))
            register_active_stage_path(staging)
            backup: Path | None = None
            try:
                extract_tar_any(archive, staging)
                for reserved_name in _RESERVED_BUNDLE_ROOT_ENTRIES:
                    if os.path.lexists(staging / reserved_name):
                        raise ValueError(
                            f"Invalid bundle archive for {safe_id}: reserved installer file {reserved_name!r} is forbidden"
                        )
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
                st_receipt = os.lstat(staging / ".installed.json")
                if not _stat.S_ISREG(st_receipt.st_mode) or int(getattr(st_receipt, "st_nlink", 1)) != 1:
                    raise ValueError(f"Unsafe non-exclusive .installed.json receipt in staged bundle {safe_id}")

                with _prepare_and_lock_stage_lease(staging, safe_id, user=paths.user):
                    # Gate 3 (post-stage, pre-replace): enforce BOTH >= 256 MiB live peak headroom
                    # AND >= 1 GiB post-install free floor against live statvfs & block-aligned .stage footprint.
                    actual_stage_bytes = _measure_stage_allocated_bytes(staging)
                    avail_now = ensure_disk_space(
                        bundle_root,
                        INSTALL_DISK_MARGIN_BYTES,
                        label=f"bundle {safe_id}",
                        net_install_bytes=0,
                        reclaimable_bytes=reclaim_after_publish,
                        min_post_install_free_bytes=min_post_install_free_bytes,
                    )
                    ensure_disk_space(
                        bundle_root,
                        actual_stage_bytes + INSTALL_DISK_MARGIN_BYTES,
                        label=f"bundle {safe_id}",
                        available_override=avail_before_stage,
                        net_install_bytes=actual_stage_bytes,
                        reclaimable_bytes=reclaim_after_publish,
                        min_post_install_free_bytes=min_post_install_free_bytes,
                    )

                    eff_floor = max(0, int(min_post_install_free_bytes))
                    if (target.exists() or target.is_symlink()) and avail_now < eff_floor:
                        _ensure_tree_removable_no_follow(target, bundle_root, safe_id)

                    if target.exists() or target.is_symlink():
                        backup = bundle_root / f".{safe_id}.old-{time.time_ns()}"
                        target.rename(backup)
                    staging.rename(target)
                    ensure_owned_by_target_user(target, paths.user)
                    if backup and backup.exists():
                        backup_cleanup_err: OSError | None = None
                        try:
                            shutil.rmtree(backup)
                            backup = None
                        except OSError as exc:
                            backup_cleanup_err = exc
                        if backup_cleanup_err is not None:
                            import sys

                            print(
                                f"[keyboard-buddy] warning: failed to remove old bundle backup {backup}: {backup_cleanup_err}",
                                file=sys.stderr,
                                flush=True,
                            )
                            avail_after = _statvfs_available_bytes_strict(
                                bundle_root,
                                label=f"post-install bundle {safe_id}",
                            )
                            if avail_after < eff_floor:
                                raise OSError(
                                    errno.ENOSPC,
                                    f"旧版本包目录回收失败（{backup}: {backup_cleanup_err}），导致安装后剩余磁盘空间低于安全下限 "
                                    f"({avail_after / (1024.0 * 1024.0):.1f} MiB < {eff_floor / (1024.0 * 1024.0):.0f} MiB) / "
                                    f"Failed to reclaim previous bundle backup ({backup}: {backup_cleanup_err}), "
                                    f"leaving post-install free space below floor",
                                ) from backup_cleanup_err
                invalidate_tree_bytes_cache(bundle_root)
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
    manifest_unpacked = _estimate_bundle_unpacked_bytes(bundle_id, expected_size, raw_unpacked)
    pre_dl_unpacked_est = manifest_unpacked + _BUNDLE_FS_METADATA_OVERHEAD_BYTES
    already_cached = is_verified_cache_reusable(
        paths.cache_dir,
        filename,
        expected,
        str(custom_url or "").strip(),
    )
    data_dev = _resolve_target_dev(paths.data_dir)
    target_dev = _resolve_target_dev(paths.bundles_dir)
    existing_target = _bundle_path(paths, bundle_id)
    with _acquire_existing_bundle_exclusive_lease(existing_target, bundle_id, user=paths.user):
        old_target_reclaim = _measure_reclaimable_tree_bytes(existing_target, target_dev=target_dev)
    if data_dev == target_dev:
        peak_needed = compute_install_space_needed(
            expected_size,
            pre_dl_unpacked_est,
            archive_already_on_disk=already_cached,
            reclaimable_bytes=old_target_reclaim,
        )
        avail_before_download = ensure_disk_space(
            paths.data_dir,
            peak_needed,
            label=f"bundle {bundle_id}",
            net_install_bytes=pre_dl_unpacked_est,
            reclaimable_bytes=old_target_reclaim,
        )
    else:
        dl_peak_needed = (0 if already_cached else max(0, int(expected_size))) + INSTALL_DISK_MARGIN_BYTES
        avail_before_download = ensure_disk_space(
            paths.data_dir,
            dl_peak_needed,
            label=f"download bundle {bundle_id}",
            net_install_bytes=0,
            reclaimable_bytes=0,
            min_post_install_free_bytes=0,
        )
        target_peak_needed = compute_install_space_needed(
            0,
            pre_dl_unpacked_est,
            archive_already_on_disk=True,
            reclaimable_bytes=old_target_reclaim,
        )
        ensure_disk_space(
            paths.bundles_dir,
            target_peak_needed,
            label=f"bundle {bundle_id}",
            net_install_bytes=pre_dl_unpacked_est,
            reclaimable_bytes=old_target_reclaim,
        )
    max_download_bytes = max(0, avail_before_download - INSTALL_DISK_MARGIN_BYTES)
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
        max_download_bytes=max_download_bytes,
        on_progress=on_progress,
    )
    is_cached = paths.cache_dir in dl_path.parents
    reclaim_dl_bytes = (
        0
        if is_cached
        else _measure_reclaimable_file_bytes(dl_path, _resolve_target_dev(paths.bundles_dir))
    )
    try:
        return install_bundle_archive(
            dl_path,
            paths,
            bundle_id,
            expected_sha256=expected,
            version=str(entry.get("version") or "custom"),
            unpacked_size=manifest_unpacked,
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
    """Remove the bundle directory (under publish lock + verified .lease flock) and any orphaned staging directories."""
    safe_id = _validate_bundle_id(bundle_id)
    if paths.bundles_dir.is_symlink():
        raise ValueError("Unsafe bundles root: symbolic links are not allowed")
    removed_any = False
    with _acquire_bundle_publish_lock(paths, safe_id):
        target = _bundle_path(paths, safe_id)
        root = paths.bundles_dir.resolve()
        if target == root or target.parent != root:
            raise ValueError(f"Unsafe bundle path: {bundle_id!r}")
        with _acquire_existing_bundle_exclusive_lease(target, safe_id, user=paths.user):
            try:
                st_target = os.lstat(target)
            except FileNotFoundError:
                st_target = None
            if st_target is not None:
                if _stat.S_ISDIR(st_target.st_mode) and not _stat.S_ISLNK(st_target.st_mode):
                    retiring = paths.bundles_dir / f".{safe_id}.old-{time.time_ns()}"
                    target.rename(retiring)
                    purge_entry_no_follow(retiring, anchor_root=paths.bundles_dir)
                    removed_any = True
                else:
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
