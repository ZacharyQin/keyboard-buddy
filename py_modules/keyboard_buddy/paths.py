"""Unified filesystem layout, user ownership, and state helpers for Keyboard Buddy."""
from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import pwd
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any


DEFAULT_STATE: dict[str, Any] = {
    "schemaVersion": 1,
    "enabled": False,
    "activeRepoId": None,
    "activeSchema": "rime_ice",
    "enabledAddons": [],
    "cdnBaseUrl": "",
    "reloadEpoch": 0,
    "swipeEnabled": False,
    "swipeTouchEnabled": True,
    "swipePadsEnabled": False,
    "swipeTrailEnabled": True,
    "swipeTraceRecordingEnabled": False,
    "enabledBundles": ["swipe-en-lexicon"],
    "downloadRegion": "auto",
}


@dataclass(frozen=True)
class UserIdentity:
    username: str
    uid: int
    gid: int
    home: Path


def resolve_target_user() -> UserIdentity:
    env_home = os.environ.get("KB_HOME_DIR")
    env_user = os.environ.get("DECKY_USER") or os.environ.get("SUDO_USER")
    if env_user:
        try:
            pw = pwd.getpwnam(env_user)
            home = Path(env_home or os.environ.get("DECKY_USER_HOME") or pw.pw_dir)
            return UserIdentity(pw.pw_name, pw.pw_uid, pw.pw_gid, home)
        except KeyError:
            pass
    pw = pwd.getpwuid(os.getuid())
    home = Path(env_home or pw.pw_dir)
    return UserIdentity(pw.pw_name, pw.pw_uid, pw.pw_gid, home)


@dataclass(frozen=True)
class KBPaths:
    user: UserIdentity
    data_dir: Path
    is_custom_data_dir: bool = False

    @classmethod
    def resolve(cls, data_dir: Path | str | None = None) -> "KBPaths":
        user = resolve_target_user()
        override = data_dir or os.environ.get("KB_DATA_DIR")
        base = Path(override) if override else (user.home / ".local" / "share" / "keyboard-buddy")
        return cls(user=user, data_dir=base, is_custom_data_dir=bool(override))

    @property
    def state_file(self) -> Path:
        return self.data_dir / "state.json"

    @property
    def voice_secret_file(self) -> Path:
        return self.data_dir / "voice-secret.json"

    @property
    def runtime_dir(self) -> Path:
        return self.data_dir / "runtime"

    @property
    def bundles_dir(self) -> Path:
        return self.data_dir / "bundles"

    @property
    def cache_dir(self) -> Path:
        return self.data_dir / "cache"

    @property
    def traces_dir(self) -> Path:
        return self.data_dir / "traces"

    @property
    def wallpapers_dir(self) -> Path:
        return self.data_dir / "wallpapers"

    @property
    def wallpapers_index_file(self) -> Path:
        return self.wallpapers_dir / "wallpapers.json"

    @property
    def swipe_traces_file(self) -> Path:
        return self.traces_dir / "swipe-traces-v1.jsonl"

    @property
    def voice_dev_traces_dir(self) -> Path:
        return self.traces_dir / "voice-dev"

    @property
    def voice_dev_manifest_file(self) -> Path:
        return self.voice_dev_traces_dir / "voice-recordings-v1.jsonl"

    @property
    def pinyin_swipe_cache_file(self) -> Path:
        return self.cache_dir / "pinyin-swipe-lexicon.json"

    @property
    def librime_so(self) -> Path:
        return self.runtime_dir / "lib" / "librime.so"

    @property
    def shared_data_dir(self) -> Path:
        return self.runtime_dir / "share" / "rime-data"

    @property
    def runtime_info_file(self) -> Path:
        return self.runtime_dir / "runtime-info.json"

    @property
    def licenses_dir(self) -> Path:
        return self.runtime_dir / "LICENSES"

    @property
    def rime_user_dir(self) -> Path:
        return self.data_dir / "rime-user"

    @property
    def custom_phrase_file(self) -> Path:
        return self.rime_user_dir / "custom_phrase.txt"

    @property
    def repos_dir(self) -> Path:
        return self.data_dir / "repos"

    @property
    def repos_state_file(self) -> Path:
        return self.data_dir / "repos-installed.json"

    @property
    def ibus_dir(self) -> Path:
        return self.data_dir / "ibus"

    @property
    def ibus_component_dir(self) -> Path:
        return self.ibus_dir / "component"

    @property
    def ibus_component_xml(self) -> Path:
        return self.ibus_component_dir / "keyboard-buddy.xml"

    @property
    def ibus_core_binary(self) -> Path:
        return self.ibus_dir / "keyboard-buddy-core"

    @property
    def ptrie_cache_file(self) -> Path:
        return self.cache_dir / "pinyin-ptrie-v5.bin"

    @property
    def ibus_launcher(self) -> Path:
        return self.ibus_dir / "launcher.py"

    @property
    def ibus_engine(self) -> Path:
        return self.ibus_dir / "engine.py"

    @property
    def systemd_dropin_dir(self) -> Path:
        return self.user.home / ".config" / "systemd" / "user" / "ibus-gamescope.service.d"

    @property
    def systemd_dropin_file(self) -> Path:
        return self.systemd_dropin_dir / "keyboard-buddy.conf"

    @property
    def ibus_registry_cache(self) -> Path:
        return self.user.home / ".cache" / "ibus" / "bus" / "registry"

    @property
    def ibus_socket_dir(self) -> Path:
        override = os.environ.get("KB_RUNTIME_SOCK_DIR")
        if override:
            return Path(override)
        if self.is_custom_data_dir:
            return self.data_dir / "run"
        runtime_dir = Path(f"/run/user/{self.user.uid}")
        if runtime_dir.is_dir():
            return runtime_dir / "keyboard-buddy"
        return self.data_dir / "run"

    @property
    def ibus_socket_file(self) -> Path:
        return self.ibus_socket_dir / "ibus.sock"


def clean_subprocess_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    """Strip PyInstaller _MEI pollution when spawned from Decky PluginLoader."""
    env = dict(os.environ)
    for key in ("LD_LIBRARY_PATH", "PYTHONPATH"):
        orig = env.get(f"{key}_ORIG")
        if orig is not None:
            env[key] = orig
        elif key in env:
            parts = [p for p in env[key].split(":") if p and "_MEI" not in p]
            if parts:
                env[key] = ":".join(parts)
            else:
                env.pop(key, None)
    env.pop("PYINSTALLER_RESET_ENVIRONMENT", None)
    if extra:
        env.update(extra)
    return env


def ensure_owned_by_target_user(path: Path, user: UserIdentity) -> None:
    if os.geteuid() != 0 or not path.exists():
        return
    if path.is_symlink():
        os.lchown(path, user.uid, user.gid)
        return
    os.chown(path, user.uid, user.gid)
    if path.is_dir():
        for root, dirs, files in os.walk(path):
            for d in dirs:
                dp = os.path.join(root, d)
                if os.path.islink(dp):
                    os.lchown(dp, user.uid, user.gid)
                else:
                    os.chown(dp, user.uid, user.gid)
            for f in files:
                fp = os.path.join(root, f)
                if os.path.islink(fp):
                    os.lchown(fp, user.uid, user.gid)
                else:
                    os.chown(fp, user.uid, user.gid)


def ensure_real_directory_chain(
    anchor_root: Path,
    target_dir: Path,
    create: bool = False,
) -> Path:
    """Verify anchor_root and every directory component down to target_dir are real non-symlink directories."""
    import stat as _stat

    if anchor_root.is_symlink():
        raise ValueError(f"Unsafe symlinked root directory: {anchor_root}")
    if anchor_root.exists():
        st_a = os.lstat(anchor_root)
        if _stat.S_ISLNK(st_a.st_mode) or not _stat.S_ISDIR(st_a.st_mode):
            raise ValueError(f"Root path is not a real directory: {anchor_root}")
    elif create:
        anchor_root.mkdir(parents=True, exist_ok=True)

    try:
        rel_parts = target_dir.relative_to(anchor_root).parts
    except ValueError:
        if target_dir.is_symlink():
            raise ValueError(f"Unsafe symlinked directory: {target_dir}")
        if target_dir.exists():
            st_t = os.lstat(target_dir)
            if _stat.S_ISLNK(st_t.st_mode) or not _stat.S_ISDIR(st_t.st_mode):
                raise ValueError(f"Target path is not a real directory: {target_dir}")
        elif create:
            target_dir.mkdir(parents=True, exist_ok=True)
        return target_dir

    cur = anchor_root
    resolved_anchor = anchor_root.resolve() if anchor_root.exists() else None
    for seg in rel_parts:
        if seg in ("", ".", ".."):
            raise ValueError(f"Invalid directory segment {seg!r} in {target_dir}")
        cur = cur / seg
        if cur.is_symlink():
            raise ValueError(f"Unsafe symlinked directory component: {cur}")
        if cur.exists():
            st_c = os.lstat(cur)
            if _stat.S_ISLNK(st_c.st_mode) or not _stat.S_ISDIR(st_c.st_mode):
                raise ValueError(f"Non-directory or symlink component: {cur}")
            if resolved_anchor is not None:
                res_c = cur.resolve()
                if res_c != resolved_anchor and resolved_anchor not in res_c.parents:
                    raise ValueError(f"Directory escapes root boundary: {cur}")
        elif create:
            cur.mkdir(parents=False, exist_ok=True)
            if resolved_anchor is None and anchor_root.exists():
                resolved_anchor = anchor_root.resolve()
    return cur


def _chown_fd_or_path_before_replace(fd: int, tmp_path: str, user: UserIdentity | None) -> None:
    if user is None or os.geteuid() != 0 or user.uid <= 0:
        return
    try:
        os.fchown(fd, user.uid, user.gid)
    except (AttributeError, OSError):
        try:
            os.lchown(tmp_path, user.uid, user.gid)
        except OSError:
            pass


def atomic_write_bytes_no_follow(
    path: Path,
    payload: bytes,
    user: UserIdentity | None = None,
    mode: int = 0o644,
    anchor_root: Path | None = None,
) -> None:
    """Exclusive O_CREAT|O_EXCL|O_NOFOLLOW atomic writer with pre-replace ownership & fsync."""
    import stat as _stat

    parent = path.parent
    root_chk = anchor_root if anchor_root is not None else parent
    ensure_real_directory_chain(root_chk, parent, create=True)
    if user is not None and os.geteuid() == 0 and user.uid > 0:
        try:
            os.chown(parent, user.uid, user.gid)
        except OSError:
            pass

    try:
        st_dst = os.lstat(path)
        if _stat.S_ISLNK(st_dst.st_mode):
            raise ValueError(f"Refusing to overwrite symlinked file: {path}")
        if _stat.S_ISDIR(st_dst.st_mode):
            raise ValueError(f"Refusing to overwrite directory with file: {path}")
    except FileNotFoundError:
        pass

    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    created_tmp: str | None = None
    fd = -1
    for _ in range(16):
        rnd = os.urandom(8).hex()
        cand = str(parent / f".{path.name}.{os.getpid()}.{rnd}.tmp")
        try:
            fd = os.open(cand, flags, mode)
            created_tmp = cand
            break
        except FileExistsError:
            continue
    if created_tmp is None or fd < 0:
        raise RuntimeError(f"Failed to allocate exclusive temporary file for {path}")

    replaced = False
    try:
        try:
            os.fchmod(fd, mode)
        except (AttributeError, OSError):
            os.chmod(created_tmp, mode)
        _chown_fd_or_path_before_replace(fd, created_tmp, user)
        with os.fdopen(fd, "wb") as fh:
            fd = -1
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        # Re-verify destination was not swapped into a symlink right before os.replace
        try:
            st_pre = os.lstat(path)
            if _stat.S_ISLNK(st_pre.st_mode) or _stat.S_ISDIR(st_pre.st_mode):
                raise ValueError(f"Unsafe target detected before atomic replace: {path}")
        except FileNotFoundError:
            pass
        os.replace(created_tmp, path)
        replaced = True
        invalidate_tree_bytes_cache(parent)
    finally:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass
        if not replaced and created_tmp is not None:
            try:
                st_tmp = os.lstat(created_tmp)
                if _stat.S_ISREG(st_tmp.st_mode):
                    os.unlink(created_tmp)
            except OSError:
                pass


def atomic_write_text_no_follow(
    path: Path,
    content: str,
    user: UserIdentity | None = None,
    mode: int = 0o644,
    anchor_root: Path | None = None,
    skip_if_unchanged: bool = False,
) -> bool:
    """Atomically write UTF-8 text via exclusive non-symlink temp file. Returns True if written."""
    import stat as _stat

    raw = content.encode("utf-8")
    if skip_if_unchanged:
        try:
            st_cur = os.lstat(path)
            if _stat.S_ISLNK(st_cur.st_mode):
                raise ValueError(f"Refusing to access symlinked file: {path}")
            if _stat.S_ISREG(st_cur.st_mode) and st_cur.st_size == len(raw):
                if path.read_bytes() == raw:
                    return False
        except FileNotFoundError:
            pass
    atomic_write_bytes_no_follow(path, raw, user=user, mode=mode, anchor_root=anchor_root)
    return True


def atomic_copy_file_no_follow(
    src: Path,
    dst: Path,
    user: UserIdentity | None = None,
    anchor_root: Path | None = None,
) -> None:
    """Stream-copy a regular non-symlink source file to dst via exclusive O_CREAT|O_EXCL|O_NOFOLLOW temp file."""
    import shutil
    import stat as _stat

    src_flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
    try:
        src_fd = os.open(os.fspath(src), src_flags)
    except OSError as exc:
        raise ValueError(f"Refusing to copy unreadable or symlinked source file: {src}") from exc
    try:
        st_src = os.fstat(src_fd)
        if not _stat.S_ISREG(st_src.st_mode):
            raise ValueError(f"Refusing to copy non-regular source file: {src}")
        mode = _stat.S_IMODE(st_src.st_mode) or 0o644

        parent = dst.parent
        root_chk = anchor_root if anchor_root is not None else parent
        ensure_real_directory_chain(root_chk, parent, create=True)
        if user is not None and os.geteuid() == 0 and user.uid > 0:
            try:
                os.chown(parent, user.uid, user.gid)
            except OSError:
                pass

        try:
            st_dst = os.lstat(dst)
            if _stat.S_ISLNK(st_dst.st_mode):
                raise ValueError(f"Refusing to overwrite symlinked file: {dst}")
            if _stat.S_ISDIR(st_dst.st_mode):
                raise ValueError(f"Refusing to overwrite directory with file: {dst}")
        except FileNotFoundError:
            pass

        dst_flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
        created_tmp: str | None = None
        dst_fd = -1
        for _ in range(16):
            rnd = os.urandom(8).hex()
            cand = str(parent / f".{dst.name}.{os.getpid()}.{rnd}.tmp")
            try:
                dst_fd = os.open(cand, dst_flags, mode)
                created_tmp = cand
                break
            except FileExistsError:
                continue
        if created_tmp is None or dst_fd < 0:
            raise RuntimeError(f"Failed to allocate exclusive temporary file for {dst}")

        replaced = False
        try:
            try:
                os.fchmod(dst_fd, mode)
            except (AttributeError, OSError):
                os.chmod(created_tmp, mode)
            _chown_fd_or_path_before_replace(dst_fd, created_tmp, user)
            with os.fdopen(src_fd, "rb") as in_fh:
                src_fd = -1
                with os.fdopen(dst_fd, "wb") as out_fh:
                    dst_fd = -1
                    shutil.copyfileobj(in_fh, out_fh, length=1024 * 1024)
                    out_fh.flush()
                    os.fsync(out_fh.fileno())
            try:
                st_pre = os.lstat(dst)
                if _stat.S_ISLNK(st_pre.st_mode) or _stat.S_ISDIR(st_pre.st_mode):
                    raise ValueError(f"Unsafe target detected before atomic replace: {dst}")
            except FileNotFoundError:
                pass
            os.replace(created_tmp, dst)
            replaced = True
            invalidate_tree_bytes_cache(parent)
        finally:
            if dst_fd >= 0:
                try:
                    os.close(dst_fd)
                except OSError:
                    pass
            if not replaced and created_tmp is not None:
                try:
                    st_tmp = os.lstat(created_tmp)
                    if _stat.S_ISREG(st_tmp.st_mode):
                        os.unlink(created_tmp)
                except OSError:
                    pass
    finally:
        if src_fd >= 0:
            try:
                os.close(src_fd)
            except OSError:
                pass


def atomic_write_json(path: Path, payload: dict[str, Any] | list[Any], user: UserIdentity | None = None, mode: int = 0o644) -> None:
    serialized = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    atomic_write_bytes_no_follow(path, serialized.encode("utf-8"), user=user, mode=mode)


def load_state(paths: KBPaths) -> dict[str, Any]:
    state = dict(DEFAULT_STATE)
    state["enabledBundles"] = list(DEFAULT_STATE["enabledBundles"])
    if paths.state_file.is_file() and not paths.state_file.is_symlink():
        try:
            raw = json.loads(paths.state_file.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                state.update(raw)
        except Exception:
            pass
    return state


_STATE_MUTATION_LOCK: Any = None
_TREE_SIZE_CACHE: dict[str, tuple[tuple[int, int, int, int], int]] = {}
_ACTIVE_STAGE_PATHS: set[str] = set()


def register_active_stage_path(stage_path: Path) -> None:
    _ACTIVE_STAGE_PATHS.add(str(stage_path))


def unregister_active_stage_path(stage_path: Path) -> None:
    _ACTIVE_STAGE_PATHS.discard(str(stage_path))


def is_orphan_stage_dir_safe_to_clean(stage_path: Path, min_stale_age_sec: float = 0.0) -> bool:
    """Verify a staging directory is NOT owned by an active in-process transaction or a live external PID."""
    import re
    import time

    s_str = str(stage_path)
    if s_str in _ACTIVE_STAGE_PATHS:
        return False
    name = stage_path.name
    # Never auto-purge `.removing-*` or `.rime-user-tx-*` recovery backups via generic residue sweeps!
    if name.startswith((".removing-", ".rime-user-tx-", ".rime-user-failed-")):
        return False
    m_pid = re.search(r"\.pid(\d+)\.", name)
    if m_pid:
        pid = int(m_pid.group(1))
        if pid == os.getpid():
            return False
        if pid > 1:
            try:
                os.kill(pid, 0)
                return False
            except ProcessLookupError:
                pass
            except PermissionError:
                return False
    if min_stale_age_sec > 0:
        try:
            age = time.time() - os.lstat(stage_path).st_mtime
            if age < min_stale_age_sec:
                return False
        except OSError:
            return False
    return True


def _get_state_mutation_lock() -> Any:
    global _STATE_MUTATION_LOCK
    if _STATE_MUTATION_LOCK is None:
        import threading

        _STATE_MUTATION_LOCK = threading.RLock()
    return _STATE_MUTATION_LOCK


class _CrossProcessStateLock:
    def __init__(self, paths: KBPaths) -> None:
        self._paths = paths
        self._rlock = _get_state_mutation_lock()
        self._fd: int = -1

    def __enter__(self) -> None:
        import fcntl
        import stat as _stat

        self._rlock.acquire()
        try:
            if not self._paths.data_dir.is_symlink():
                self._paths.data_dir.mkdir(parents=True, exist_ok=True)
                lock_fp = self._paths.data_dir / ".state.lock"
                try:
                    st = os.lstat(lock_fp)
                    if _stat.S_ISLNK(st.st_mode):
                        raise ValueError("Refusing to open symlinked .state.lock")
                except FileNotFoundError:
                    pass
                flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
                self._fd = os.open(str(lock_fp), flags, 0o644)
                fcntl.flock(self._fd, fcntl.LOCK_EX)
        except Exception:
            if self._fd >= 0:
                try:
                    os.close(self._fd)
                except OSError:
                    pass
                self._fd = -1
            self._rlock.release()
            raise

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        import fcntl

        try:
            if self._fd >= 0:
                try:
                    fcntl.flock(self._fd, fcntl.LOCK_UN)
                finally:
                    os.close(self._fd)
                    self._fd = -1
        finally:
            self._rlock.release()


def save_state(paths: KBPaths, updates: dict[str, Any]) -> dict[str, Any]:
    with _CrossProcessStateLock(paths):
        state = load_state(paths)
        state.update(updates)
        atomic_write_json(paths.state_file, state, paths.user)
        return state


def update_state_atomic(paths: KBPaths, mutator: Any) -> dict[str, Any]:
    with _CrossProcessStateLock(paths):
        state = load_state(paths)
        updates = mutator(dict(state))
        if isinstance(updates, dict) and updates:
            state.update(updates)
            atomic_write_json(paths.state_file, state, paths.user)
        return state


def replace_state_fields_atomic(
    paths: KBPaths,
    present_fields: dict[str, Any],
    absent_keys: tuple[str, ...] | list[str] = (),
    bump_reload_epoch: bool = False,
) -> dict[str, Any]:
    """Atomically restore/update specific domain keys under cross-process flock while preserving concurrent domains & monotonic reloadEpoch."""
    with _CrossProcessStateLock(paths):
        state = load_state(paths)
        prev_epoch = int(state.get("reloadEpoch") or 0)
        for k in absent_keys:
            if k != "reloadEpoch":
                state.pop(k, None)
        for k, v in present_fields.items():
            if k == "reloadEpoch":
                state["reloadEpoch"] = max(prev_epoch, int(v or 0))
            else:
                state[k] = v
        if bump_reload_epoch:
            state["reloadEpoch"] = max(prev_epoch, int(state.get("reloadEpoch") or 0)) + 1
        atomic_write_json(paths.state_file, state, paths.user)
        return state


def invalidate_tree_bytes_cache(prefix: Path | None = None) -> None:
    if prefix is None:
        _TREE_SIZE_CACHE.clear()
        return
    p_str = str(prefix)
    for k in [
        key
        for key in list(_TREE_SIZE_CACHE.keys())
        if key == p_str or key.startswith(p_str + os.sep) or p_str.startswith(key + os.sep)
    ]:
        _TREE_SIZE_CACHE.pop(k, None)


def cached_tree_bytes(path: Path) -> int:
    """Stat-guarded directory size helper checking root + immediate/nested directory mtimes & top-level files."""
    key = str(path)
    try:
        st = os.lstat(path)
    except OSError:
        _TREE_SIZE_CACHE.pop(key, None)
        return 0
    import stat as _stat

    if _stat.S_ISLNK(st.st_mode):
        _TREE_SIZE_CACHE.pop(key, None)
        return 0
    if _stat.S_ISREG(st.st_mode):
        return int(st.st_size)
    if not _stat.S_ISDIR(st.st_mode):
        return 0

    max_mtime_ns = int(st.st_mtime_ns)
    top_count = 0
    try:
        with os.scandir(path) as it:
            for ent in it:
                top_count += 1
                try:
                    est = ent.stat(follow_symlinks=False)
                    if int(est.st_mtime_ns) > max_mtime_ns:
                        max_mtime_ns = int(est.st_mtime_ns)
                    if _stat.S_ISDIR(est.st_mode):
                        with os.scandir(ent.path) as sub_it:
                            for sub_ent in sub_it:
                                top_count += 1
                                sst = sub_ent.stat(follow_symlinks=False)
                                if int(sst.st_mtime_ns) > max_mtime_ns:
                                    max_mtime_ns = int(sst.st_mtime_ns)
                except OSError:
                    continue
    except OSError:
        pass

    receipt_ns = 0
    for marker in (".installed.json", ".kb-managed-files.json"):
        try:
            mst = os.lstat(path / marker)
            if _stat.S_ISREG(mst.st_mode):
                receipt_ns = max(receipt_ns, int(mst.st_mtime_ns))
        except OSError:
            pass

    stamp = (int(st.st_ino), max_mtime_ns, top_count, receipt_ns)
    hit = _TREE_SIZE_CACHE.get(key)
    if hit is not None and hit[0] == stamp:
        return hit[1]

    total = 0
    stack = [path]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for ent in it:
                    try:
                        if ent.is_symlink():
                            continue
                        if ent.is_file(follow_symlinks=False):
                            total += int(ent.stat(follow_symlinks=False).st_size)
                        elif ent.is_dir(follow_symlinks=False):
                            stack.append(Path(ent.path))
                    except OSError:
                        continue
        except OSError:
            continue
    _TREE_SIZE_CACHE[key] = (stamp, total)
    return total


def purge_entry_no_follow(target: Path, anchor_root: Path | None = None) -> bool:
    """Safely remove a file, symlink (including broken symlink), or directory after verifying ancestor chain has ZERO symlinks."""
    import shutil
    import stat as _stat

    if anchor_root is not None:
        if target == anchor_root:
            if anchor_root.is_symlink():
                anchor_root.unlink(missing_ok=True)
                invalidate_tree_bytes_cache(anchor_root)
                return True
        else:
            ensure_real_directory_chain(anchor_root, target.parent, create=False)
    elif target.parent.is_symlink():
        raise ValueError(f"Refusing to delete inside symlinked parent directory: {target.parent}")

    try:
        st = os.lstat(target)
    except FileNotFoundError:
        return False
    invalidate_tree_bytes_cache(target)
    if _stat.S_ISLNK(st.st_mode) or not _stat.S_ISDIR(st.st_mode):
        target.unlink(missing_ok=True)
    else:
        shutil.rmtree(target)
    return True


_SESSION_ENV_KEYS = (
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "PIPEWIRE_RUNTIME_DIR",
    "PULSE_RUNTIME_PATH",
)


def _is_owned_real_dir(path: Path, expected_uid: int) -> bool:
    import stat as _stat

    try:
        st = path.lstat()
    except OSError:
        return False
    return bool(_stat.S_ISDIR(st.st_mode) and int(st.st_uid) == int(expected_uid))


def _resolve_user_session_env(user: UserIdentity) -> tuple[dict[str, str], bool]:
    run_dir = Path(f"/run/user/{user.uid}")
    session_env: dict[str, str] = {}
    if _is_owned_real_dir(run_dir, user.uid):
        session_env["XDG_RUNTIME_DIR"] = str(run_dir)
        session_env["PIPEWIRE_RUNTIME_DIR"] = str(run_dir)
        session_env["DBUS_SESSION_BUS_ADDRESS"] = f"unix:path={run_dir}/bus"
        pulse_dir = run_dir / "pulse"
        if _is_owned_real_dir(pulse_dir, user.uid):
            session_env["PULSE_RUNTIME_PATH"] = str(pulse_dir)
        session_env["KB_USER_SESSION_AVAILABLE"] = "1"
        return session_env, True

    if os.geteuid() == user.uid:
        inh_xdg = str(os.environ.get("XDG_RUNTIME_DIR") or "").strip()
        if inh_xdg and _is_owned_real_dir(Path(inh_xdg), user.uid):
            session_env["XDG_RUNTIME_DIR"] = inh_xdg
            session_env["PIPEWIRE_RUNTIME_DIR"] = inh_xdg
            inh_dbus = str(os.environ.get("DBUS_SESSION_BUS_ADDRESS") or "").strip()
            if inh_dbus and (f"/run/user/" not in inh_dbus or f"/run/user/{user.uid}/" in inh_dbus):
                session_env["DBUS_SESSION_BUS_ADDRESS"] = inh_dbus
            elif (Path(inh_xdg) / "bus").exists():
                session_env["DBUS_SESSION_BUS_ADDRESS"] = f"unix:path={inh_xdg}/bus"
            pulse_dir = Path(inh_xdg) / "pulse"
            if _is_owned_real_dir(pulse_dir, user.uid):
                session_env["PULSE_RUNTIME_PATH"] = str(pulse_dir)
            session_env["KB_USER_SESSION_AVAILABLE"] = "1"
            return session_env, True

    session_env["KB_USER_SESSION_AVAILABLE"] = "0"
    return session_env, False


def _prepare_target_user_cmd(
    cmd: list[str],
    user: UserIdentity,
    extra_env: dict[str, str] | None = None,
) -> tuple[list[str], dict[str, str]]:
    session_env, session_ok = _resolve_user_session_env(user)
    user_env = {
        "HOME": str(user.home),
        "USER": user.username,
        "LOGNAME": user.username,
        **session_env,
    }
    if extra_env:
        user_env.update(extra_env)
    env = clean_subprocess_env()
    for k in _SESSION_ENV_KEYS:
        env.pop(k, None)
    env.update(user_env)
    if os.geteuid() == 0 and user.uid != 0:
        unset_args: list[str] = []
        for k in _SESSION_ENV_KEYS:
            if k not in user_env:
                unset_args.extend(["-u", k])
        env_args = [f"{k}={v}" for k, v in user_env.items()]
        full_cmd = ["runuser", "-u", user.username, "--", "env", *unset_args, *env_args, *cmd]
    else:
        full_cmd = cmd
    return full_cmd, env


async def async_run_as_target_user(
    cmd: list[str],
    user: UserIdentity,
    extra_env: dict[str, str] | None = None,
    timeout: float = 20.0,
) -> tuple[int, str, str]:
    import asyncio

    full_cmd, env = _prepare_target_user_cmd(cmd, user, extra_env)
    proc = await asyncio.create_subprocess_exec(
        *full_cmd,
        env=env,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        out_b, err_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except OSError:
            pass
        await proc.wait()
        return -1, "", "Command timed out"
    return (
        int(proc.returncode or 0),
        out_b.decode("utf-8", errors="replace"),
        err_b.decode("utf-8", errors="replace"),
    )


def run_as_target_user(
    cmd: list[str],
    user: UserIdentity,
    extra_env: dict[str, str] | None = None,
    timeout: float = 120.0,
) -> Any:
    import subprocess

    full_cmd, env = _prepare_target_user_cmd(cmd, user, extra_env)
    return subprocess.run(
        full_cmd,
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


def create_ssl_context() -> Any:
    """Load SteamOS / Linux system CA bundle explicitly inside PyInstaller PluginLoader."""
    import ssl
    for cafile in (
        os.environ.get("SSL_CERT_FILE"),
        "/etc/ssl/certs/ca-certificates.crt",
        "/etc/ca-certificates/extracted/tls-ca-bundle.pem",
        "/etc/pki/tls/certs/ca-bundle.crt",
    ):
        if cafile and os.path.isfile(cafile):
            return ssl.create_default_context(cafile=cafile)
    return ssl.create_default_context()


def build_target_user_subprocess_env(
    paths: KBPaths,
    extra: dict[str, str] | None = None,
) -> tuple[dict[str, str], dict[str, Any]]:
    """Build session-aligned environment & conditional user/group kwargs (only when euid == 0)."""
    session_env, session_ok = _resolve_user_session_env(paths.user)
    user_env: dict[str, str] = {
        "KB_DATA_DIR": str(paths.data_dir),
        "KB_HOME_DIR": str(paths.user.home),
        "KB_IBUS_SOCKET": str(paths.ibus_socket_file),
        "HOME": str(paths.user.home),
        "USER": paths.user.username,
        "LOGNAME": paths.user.username,
        **session_env,
    }
    if extra:
        user_env.update(extra)
    env = clean_subprocess_env()
    for k in _SESSION_ENV_KEYS:
        env.pop(k, None)
    env.update(user_env)
    priv_kwargs: dict[str, Any] = {}
    if os.geteuid() == 0 and paths.user.uid > 0:
        priv_kwargs["user"] = paths.user.uid
        priv_kwargs["group"] = paths.user.gid
    return env, priv_kwargs


INSTALL_DISK_MARGIN_BYTES = 256 * 1024 * 1024
MIN_POST_INSTALL_FREE_BYTES = 1024 * 1024 * 1024


def compute_install_space_needed(
    archive_bytes: int,
    unpacked_bytes: int,
    *,
    archive_already_on_disk: bool = False,
    margin_bytes: int = INSTALL_DISK_MARGIN_BYTES,
    min_post_install_free_bytes: int = MIN_POST_INSTALL_FREE_BYTES,
    reclaimable_bytes: int = 0,
) -> int:
    """Unified peak & post-install disk space budget shared between pre-download and pre-extraction gates."""
    arch = max(0, int(archive_bytes))
    unpacked = max(0, int(unpacked_bytes))
    margin = max(0, int(margin_bytes))
    floor = max(0, int(min_post_install_free_bytes))
    reclaim = max(0, int(reclaimable_bytes))
    peak_needed = (0 if archive_already_on_disk else arch) + unpacked + margin
    post_install_needed = max(0, unpacked + floor - reclaim)
    return max(peak_needed, post_install_needed)


def _resolve_statvfs_probe_path(target_path: Path | str) -> Path:
    cur = Path(os.path.abspath(os.fspath(target_path)))
    while not cur.exists() and cur != cur.parent:
        cur = cur.parent
    return cur


def _statvfs_available_bytes_strict(target_path: Path | str, label: str = "install") -> int:
    import errno

    cur = _resolve_statvfs_probe_path(target_path)
    try:
        st = os.statvfs(cur)
    except OSError as exc:
        err_no = exc.errno if getattr(exc, "errno", None) else errno.EIO
        raise OSError(
            err_no,
            f"无法核验目标分区可用磁盘空间（{label}: {cur}）：{exc} / "
            f"Failed to verify available disk space for {label} ({cur}): {exc}",
        ) from exc
    unit = int(getattr(st, "f_frsize", 0) or getattr(st, "f_bsize", 0) or 0)
    bavail = int(getattr(st, "f_bavail", -1))
    if unit <= 0 or bavail < 0:
        raise OSError(
            errno.EIO,
            f"目标分区返回无效的 statvfs 空间参数（{label}: {cur}, f_bavail={bavail}, unit={unit}） / "
            f"Invalid statvfs disk space metrics for {label} ({cur}): f_bavail={bavail}, unit={unit}",
        )
    return bavail * unit


def get_available_disk_bytes(target_path: Path | str, *, strict: bool = False) -> int | None:
    """Query unprivileged free bytes via `os.statvfs`, walking up parents if `target_path` does not exist yet."""
    if strict:
        return _statvfs_available_bytes_strict(target_path)
    try:
        return _statvfs_available_bytes_strict(target_path)
    except OSError:
        return None


def ensure_disk_space(
    target_path: Path | str,
    required_bytes: int,
    label: str = "install",
    *,
    available_override: int | None = None,
    net_install_bytes: int = 0,
    reclaimable_bytes: int = 0,
    min_post_install_free_bytes: int = MIN_POST_INSTALL_FREE_BYTES,
) -> int:
    """Fail-closed pre-check for peak archive + extraction headroom AND >= 1 GiB post-install free disk space floor."""
    import errno

    if available_override is not None:
        avail = int(available_override)
        if avail < 0:
            raise OSError(errno.EIO, f"Invalid negative available_override for {label}: {avail}")
    else:
        avail = _statvfs_available_bytes_strict(target_path, label=label)

    peak_req = max(0, int(required_bytes))
    floor_req = max(0, int(min_post_install_free_bytes))
    reclaim = max(0, int(reclaimable_bytes))
    post_install_req = max(0, int(net_install_bytes) + floor_req - reclaim)
    req = max(peak_req, post_install_req)
    if avail < req:
        req_mib = req / (1024.0 * 1024.0)
        avail_mib = avail / (1024.0 * 1024.0)
        floor_mib = floor_req / (1024.0 * 1024.0)
        post_note_zh = f"，且安装完成后需保留至少 {floor_mib:.0f} MiB 剩余空间" if floor_req > 0 else ""
        post_note_en = f" (including >= {floor_mib:.0f} MiB post-install free floor)" if floor_req > 0 else ""
        raise OSError(
            errno.ENOSPC,
            f"磁盘可用空间不足（{label} 需要约 {req_mib:.1f} MiB 可用空间{post_note_zh}，当前仅剩 {avail_mib:.1f} MiB），请先清理空间后重试 / "
            f"Insufficient disk space for {label}: requires {req_mib:.1f} MiB free space{post_note_en}, only {avail_mib:.1f} MiB available",
        )
    return avail
