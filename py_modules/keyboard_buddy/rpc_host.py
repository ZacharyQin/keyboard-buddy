"""Shared single-threaded asyncio host runtime & Rust daemon IPC bridge."""
from __future__ import annotations

import asyncio
import errno
import json
import os
from pathlib import Path
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Callable

from .ibus_ipc import (
    async_probe_core_daemon,
    async_send_ibus_command,
    compute_binary_fingerprint,
    is_ibus_socket_file,
    socket_inode_identity,
)
from .ibus_service import async_reconcile_ibus_deployment, desired_ibus_engines, sync_ibus_assets
from .paths import KBPaths, build_target_user_subprocess_env, load_state
from .version import __version__ as PLUGIN_VERSION

_IDEMPOTENT_IPC_READ_ACTIONS = frozenset(
    {
        "ping",
        "diag_share_status",
        "lan_input_status",
        "preview_swipe",
        "reload_state",
        "trigger_status",
    }
)


class ReconcileResult(dict):
    """Dict carrying detailed reconcile diagnostics whose truthiness equals `bool(self.get('ok', False))`."""

    def __bool__(self) -> bool:
        return bool(self.get("ok", False))


def assert_ibus_reconciled(rec: Any, context: str = "IBus") -> None:
    """Propagate reconcile_ibus failures to RPC callers instead of reporting fake success."""
    if rec is False or (isinstance(rec, dict) and rec.get("ok") is False):
        detail = str((rec.get("error") if isinstance(rec, dict) else "") or "").strip() or f"{context} 同步与守护进程重载失败"
        raise RuntimeError(detail)


async def run_ephemeral_worker(fn: Callable[..., Any], *args: Any) -> Any:
    """Run rare blocking archive/network work in a 1-thread pool that immediately exits afterward."""
    from concurrent.futures import ThreadPoolExecutor

    loop = asyncio.get_running_loop()
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix="kb-task") as pool:
        return await loop.run_in_executor(pool, fn, *args)


class _ReEntrantTaskLock:
    def __init__(self, lock: asyncio.Lock, host: HostContext) -> None:
        self._lock = lock
        self._host = host
        self._acquired = False

    async def __aenter__(self) -> None:
        cur = asyncio.current_task()
        if cur is not None and self._host._daemon_lock_owner is cur:
            return
        await self._lock.acquire()
        self._host._daemon_lock_owner = cur
        self._acquired = True

    async def __aexit__(self, _et: Any, _ev: Any, _tb: Any) -> None:
        if self._acquired:
            self._host._daemon_lock_owner = None
            self._lock.release()


class HostContext:
    def __init__(
        self,
        plugin_dir: Path,
        data_dir_override: Path | None = None,
        ensure_daemon_hook: Callable[[KBPaths], Any] | None = None,
        state_getter: Callable[[], Any] | None = None,
    ):
        self.plugin_dir: Path = plugin_dir
        self.data_dir_override: Path | None = data_dir_override
        self._ensure_daemon_hook = ensure_daemon_hook
        self._state_getter = state_getter
        self.task: dict[str, Any] = {
            "status": "idle",
            "phase": "",
            "message": "",
            "progress": 0,
            "targetId": "",
            "actionKind": "",
            "resumable": False,
            "cancellable": False,
        }
        self._active_dl_ctrl: Any = None
        self._active_dl_done: asyncio.Event | None = None
        self._dl_session_meta: dict[str, Any] = {}
        self._bg_lock: asyncio.Lock | None = None
        self._bg_lock_loop: asyncio.AbstractEventLoop | None = None
        self._daemon_lock: asyncio.Lock | None = None
        self._daemon_lock_loop: asyncio.AbstractEventLoop | None = None
        self._daemon_lock_owner: asyncio.Task[Any] | None = None
        self._last_reload_error: str = ""
        self._last_retire_error: str = ""
        self.fallback_trigger: Any = None
        self._daemon_proc: asyncio.subprocess.Process | None = None
        self._event_task: asyncio.Task[None] | None = None
        self._subscriber_ready: asyncio.Event | None = None
        self._subscriber_loop: asyncio.AbstractEventLoop | None = None
        self.stopping: bool = False
        self._deploy_suspended: bool = False
        self._uncommitted_core_deploy: bool = False
        self._last_reconcile_error: str = ""

    def _sub_event(self) -> asyncio.Event:
        loop = asyncio.get_running_loop()
        if self._subscriber_ready is None or self._subscriber_loop is not loop:
            self._subscriber_ready = asyncio.Event()
            self._subscriber_loop = loop
        return self._subscriber_ready

    async def _await_event_subscriber_ready(self) -> None:
        self.ensure_event_subscriber()
        ev = self._sub_event()
        if not ev.is_set():
            try:
                await asyncio.wait_for(ev.wait(), timeout=0.25)
            except Exception:
                pass

    def lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if self._bg_lock is None or self._bg_lock_loop is not loop:
            self._bg_lock = asyncio.Lock()
            self._bg_lock_loop = loop
        return self._bg_lock

    def _daemon_startup_lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if self._daemon_lock is None or self._daemon_lock_loop is not loop:
            self._daemon_lock = asyncio.Lock()
            self._daemon_lock_loop = loop
        return self._daemon_lock

    def _daemon_lifecycle_guard(self) -> _ReEntrantTaskLock:
        return _ReEntrantTaskLock(self._daemon_startup_lock(), self)

    def paths(self) -> KBPaths:
        return KBPaths.resolve(self.data_dir_override)

    def core_binary_path(self) -> Path:
        # H-02: Authoritative baseline is strictly the current plugin bundle's binary;
        # NEVER fall back to `self.paths().ibus_core_binary` when the plugin binary is missing!
        for cand in (
            self.plugin_dir / "bin" / "keyboard-buddy-core",
            self.plugin_dir / "ibus" / "keyboard-buddy-core",
        ):
            if cand.is_file():
                return cand
        return self.plugin_dir / "bin" / "keyboard-buddy-core"

    def expected_core_fingerprint(self) -> str:
        core_bin = self.core_binary_path()
        return compute_binary_fingerprint(core_bin) if core_bin.is_file() else ""

    def set_task(
        self,
        status: str,
        phase: str = "",
        message: str = "",
        progress: int = 0,
        *,
        target_id: str | None = None,
        action_kind: str | None = None,
        resumable: bool | None = None,
        cancellable: bool | None = None,
    ) -> None:
        prev = self.task
        keep_session = status in ("running", "paused")
        eff_target = (
            target_id
            if target_id is not None
            else (str(prev.get("targetId") or "") if keep_session else "")
        )
        eff_kind = (
            action_kind
            if action_kind is not None
            else (str(prev.get("actionKind") or "") if keep_session else "")
        )
        if resumable is not None:
            eff_resumable = bool(resumable)
        elif keep_session and phase in ("downloading", "paused"):
            eff_resumable = bool(prev.get("resumable", False))
        else:
            eff_resumable = False
        if cancellable is not None:
            eff_cancellable = bool(cancellable)
        elif status == "paused" or (status == "running" and phase == "downloading" and self._active_dl_ctrl is not None):
            eff_cancellable = True
        else:
            eff_cancellable = False
        self.task = {
            "status": status,
            "phase": phase,
            "message": message,
            "progress": max(0, min(100, int(progress))),
            "targetId": eff_target,
            "actionKind": eff_kind,
            "resumable": eff_resumable,
            "cancellable": eff_cancellable,
        }

    def start_download_session(
        self,
        target_id: str,
        action_kind: str,
        *,
        resumable: bool,
        extra_meta: dict[str, Any] | None = None,
    ) -> Any:
        from .cdn_fetch import DownloadControlToken, set_active_download_control

        # If a different target was previously paused, purge its partial artifacts so no orphan .part accumulates
        if self.task.get("status") == "paused":
            prev_target = str(self.task.get("targetId") or "")
            prev_kind = str(self.task.get("actionKind") or "")
            if prev_target and (prev_target != target_id or prev_kind != action_kind):
                self._purge_download_target_sync(
                    self.paths(),
                    prev_target,
                    prev_kind,
                    dict(self._dl_session_meta),
                )
                self._dl_session_meta = {}

        merged_meta = dict(self._dl_session_meta) if (
            self.task.get("status") == "paused"
            and self.task.get("targetId") == target_id
            and self.task.get("actionKind") == action_kind
        ) else {}
        if extra_meta:
            for k, v in extra_meta.items():
                if k not in merged_meta or merged_meta[k] is None:
                    merged_meta[k] = v
        merged_meta["targetId"] = target_id
        merged_meta["actionKind"] = action_kind
        self._dl_session_meta = merged_meta

        ctrl = DownloadControlToken(resumable=resumable)
        self._active_dl_ctrl = ctrl
        self._active_dl_done = asyncio.Event()
        set_active_download_control(ctrl)
        self.set_task(
            "running",
            "downloading",
            self.task.get("message") or "",
            int(self.task.get("progress") or 4),
            target_id=target_id,
            action_kind=action_kind,
            resumable=resumable,
            cancellable=True,
        )
        return ctrl

    def enter_deploy_phase(self, message: str, progress: int) -> None:
        from .cdn_fetch import set_active_download_control

        ctrl = self._active_dl_ctrl
        if ctrl is not None:
            ctrl.check()
        self._active_dl_ctrl = None
        set_active_download_control(None)
        if self._active_dl_done is not None:
            self._active_dl_done.set()
        self.set_task("running", "deploying", message, progress, resumable=False, cancellable=False)

    def clear_download_session(self) -> None:
        from .cdn_fetch import set_active_download_control

        self._active_dl_ctrl = None
        set_active_download_control(None)
        if self._active_dl_done is not None:
            self._active_dl_done.set()
        if self.task.get("status") != "paused":
            self._dl_session_meta = {}

    def _purge_download_target_sync(
        self,
        paths: KBPaths,
        target_id: str,
        action_kind: str,
        meta: dict[str, Any],
    ) -> None:
        from .cdn_fetch import purge_partial_download_prefixes
        from .paths import invalidate_tree_bytes_cache, is_orphan_stage_dir_safe_to_clean, load_state, purge_entry_no_follow

        roots = (paths.cache_dir, paths.data_dir)
        prefixes: list[str] = []
        if action_kind in ("bundle", "bundle_update") and target_id:
            prefixes.extend(
                [
                    f".resume-bundle-{target_id}-",
                    f".resume-raw-{target_id}-",
                    f".chunks-bundle-{target_id}-",
                    f".dl-bundle-{target_id}-",
                    f".dl-raw-{target_id}-",
                ]
            )
            if paths.bundles_dir.is_dir() and not paths.bundles_dir.is_symlink():
                for ent in list(paths.bundles_dir.iterdir()):
                    if ent.name.startswith((f".{target_id}.staging-", f".{target_id}.stage-backup-")) and is_orphan_stage_dir_safe_to_clean(ent):
                        purge_entry_no_follow(ent, anchor_root=paths.bundles_dir)
            invalidate_tree_bytes_cache(paths.bundles_dir)
        elif action_kind in ("repo", "repo_update") and target_id:
            prefixes.extend([f".resume-repo-{target_id}", f".repo-stage-{target_id}-"])
            if bool(meta.get("runtimeWasAbsent")) and not str(load_state(paths).get("activeRepoId") or "").strip():
                from .runtime import remove_runtime

                remove_runtime(paths)
        elif action_kind == "runtime":
            prefixes.extend([".resume-runtime-", ".chunks-runtime-", ".dl-runtime-", ".runtime-stage-"])
        elif action_kind == "bootstrap":
            repo_id = str(meta.get("repoId") or "rime-ice")
            prefixes.extend(
                [
                    ".resume-runtime-",
                    ".chunks-runtime-",
                    ".dl-runtime-",
                    ".runtime-stage-",
                    f".resume-repo-{repo_id}",
                    f".repo-stage-{repo_id}-",
                ]
            )
            if bool(meta.get("runtimeWasAbsent")) and not str(load_state(paths).get("activeRepoId") or "").strip():
                from .runtime import remove_runtime

                remove_runtime(paths)

        if prefixes:
            purge_partial_download_prefixes(roots, tuple(prefixes))
        invalidate_tree_bytes_cache(paths.cache_dir)
        invalidate_tree_bytes_cache(paths.data_dir)

    async def handle_download_interrupt(self, exc: BaseException) -> bool:
        from .cdn_fetch import DownloadCancelledError, DownloadPausedError, set_active_download_control

        if isinstance(exc, DownloadPausedError):
            self._active_dl_ctrl = None
            set_active_download_control(None)
            cur_msg = str(self.task.get("message") or "").strip()
            for pfx in ("正在下载 ", "正在下载", "正在安装", "正在更新 ", "正在更新", "正在拉取 "):
                if cur_msg.startswith(pfx):
                    cur_msg = "已暂停 " + cur_msg[len(pfx):].lstrip()
                    break
            else:
                cur_msg = f"已暂停 {cur_msg}".strip() if cur_msg else "下载已暂停"
            if cur_msg.endswith("..."):
                cur_msg = cur_msg[:-3]
            self.set_task(
                "paused",
                "paused",
                cur_msg,
                max(4, int(self.task.get("progress") or 5)),
                resumable=True,
                cancellable=True,
            )
            if self._active_dl_done is not None:
                self._active_dl_done.set()
            return True

        if isinstance(exc, DownloadCancelledError):
            target_id = str(self.task.get("targetId") or self._dl_session_meta.get("targetId") or "")
            action_kind = str(self.task.get("actionKind") or self._dl_session_meta.get("actionKind") or "")
            meta_copy = dict(self._dl_session_meta)
            self._active_dl_ctrl = None
            set_active_download_control(None)
            self._dl_session_meta = {}
            await run_ephemeral_worker(
                self._purge_download_target_sync,
                self.paths(),
                target_id,
                action_kind,
                meta_copy,
            )
            self.set_task("idle", "cancelled", "", 0)
            if self._active_dl_done is not None:
                self._active_dl_done.set()
            return True

        return False

    async def pause_download_task(self) -> None:
        ctrl = self._active_dl_ctrl
        done_ev = self._active_dl_done
        if ctrl is None or not bool(self.task.get("resumable")):
            return
        if ctrl.trigger("pause") and done_ev is not None:
            try:
                await asyncio.wait_for(done_ev.wait(), timeout=5.0)
            except Exception:
                pass

    async def cancel_download_task(self) -> None:
        ctrl = self._active_dl_ctrl
        done_ev = self._active_dl_done
        if ctrl is not None:
            if ctrl.trigger("cancel") and done_ev is not None:
                try:
                    await asyncio.wait_for(done_ev.wait(), timeout=5.0)
                except Exception:
                    pass
            return
        if self.task.get("status") == "paused" and not self.lock().locked():
            async with self.lock():
                await self.clear_paused_download_unlocked()

    async def clear_paused_download_unlocked(self) -> None:
        if self.task.get("status") == "paused":
            target_id = str(self.task.get("targetId") or self._dl_session_meta.get("targetId") or "")
            action_kind = str(self.task.get("actionKind") or self._dl_session_meta.get("actionKind") or "")
            meta_copy = dict(self._dl_session_meta)
            self._dl_session_meta = {}
            await run_ephemeral_worker(
                self._purge_download_target_sync,
                self.paths(),
                target_id,
                action_kind,
                meta_copy,
            )
            self.set_task("idle", "cancelled", "", 0)

    async def _probe_live_socket(self, sock: Path, timeout: float = 0.25) -> bool:
        if not is_ibus_socket_file(sock):
            return False
        writer: asyncio.StreamWriter | None = None
        try:
            _reader, writer = await asyncio.wait_for(asyncio.open_unix_connection(str(sock)), timeout=timeout)
            return True
        except (OSError, asyncio.TimeoutError):
            return False
        finally:
            if writer is not None:
                try:
                    writer.close()
                    await writer.wait_closed()
                except Exception:
                    pass

    async def ensure_core_daemon(self, paths: KBPaths) -> bool:
        if self._deploy_suspended or self.stopping:
            return False
        if self._ensure_daemon_hook is not None:
            return bool(await self._ensure_daemon_hook(paths))
        return await self.ensure_core_daemon_impl(paths)

    @staticmethod
    def _unlink_verified_dead_socket(sock: Path, expected_inode: tuple[int, int] | None) -> bool:
        """Unlink `sock` ONLY if its current inode matches the verified dead socket inode."""
        cur_inode = socket_inode_identity(sock)
        if cur_inode is None:
            return True
        if expected_inode is not None and cur_inode != expected_inode:
            return False
        try:
            sock.unlink()
            return True
        except FileNotFoundError:
            return True
        except OSError:
            return False

    async def _shutdown_verified_mismatch(
        self,
        sock: Path,
        old_inode: tuple[int, int] | None,
        expected_ver: str | None,
        expected_fp: str | None,
    ) -> tuple[bool, dict[str, Any] | None]:
        """H-01: Re-verify `sock` still has `old_inode` immediately before sending `shutdown`."""
        cur_inode = socket_inode_identity(sock)
        if cur_inode is None:
            return True, None
        if old_inode is not None and cur_inode != old_inode:
            reprobe = await async_probe_core_daemon(
                sock,
                timeout=0.45,
                expected_version=expected_ver,
                expected_fingerprint=expected_fp,
            )
            return False, reprobe
        await async_send_ibus_command(sock, {"action": "shutdown"}, 0.8)
        return True, None

    async def _retire_stale_daemon(
        self,
        paths: KBPaths,
        probe: dict[str, Any],
        expected_ver: str | None,
        expected_fp: str | None,
    ) -> str:
        """Retire a positively identified mismatched KB daemon, verifying socket inode before shutdown."""
        self._last_retire_error = ""
        sock = paths.ibus_socket_file
        old_inode = probe.get("socketInode")
        if probe.get("status") == "mismatch" and probe.get("confirmedKbDaemon"):
            sent_shutdown, swapped_probe = await self._shutdown_verified_mismatch(
                sock,
                old_inode,
                expected_ver,
                expected_fp,
            )
            if not sent_shutdown and swapped_probe is not None:
                sw_st = swapped_probe["status"]
                if sw_st == "ready":
                    return "ready"
                if sw_st == "missing":
                    return "retired"
                if sw_st == "invalid_response":
                    return "invalid_response"
                old_inode = swapped_probe.get("socketInode")

        proc = self._daemon_proc
        self._daemon_proc = None
        if proc is not None and proc.returncode is None:
            try:
                proc.terminate()
            except OSError:
                pass
            try:
                await asyncio.wait_for(proc.wait(), timeout=0.8)
            except Exception:
                pass

        if (
            (probe.get("ibusMode") or probe.get("ibusConnected"))
            and self.data_dir_override is None
            and desired_ibus_engines(paths)
        ):
            rec = await async_reconcile_ibus_deployment(self.plugin_dir, paths, True)
            rec_failed = bool(
                rec.get("error")
                or not rec.get("daemonReloaded", False)
                or (rec.get("restartRequested", False) and not rec.get("serviceRestarted", False))
            )
            if rec_failed:
                self._last_retire_error = str(rec.get("error") or "IBus deployment restart failed during daemon retirement")
                return "reconcile_failed"

        for _ in range(25):
            reprobe = await async_probe_core_daemon(
                sock,
                timeout=0.35,
                expected_version=expected_ver,
                expected_fingerprint=expected_fp,
            )
            st = reprobe["status"]
            if st == "ready":
                return "ready"
            if st == "missing":
                return "retired"
            if st == "invalid_response":
                return "invalid_response"
            if st == "dead_socket":
                dead_inode = reprobe.get("socketInode")
                target_inode = old_inode if old_inode is not None else dead_inode
                if self._unlink_verified_dead_socket(sock, target_inode):
                    return "retired"
                recheck = await async_probe_core_daemon(
                    sock,
                    timeout=0.45,
                    expected_version=expected_ver,
                    expected_fingerprint=expected_fp,
                )
                return "ready" if recheck["status"] == "ready" else "still_alive"
            await asyncio.sleep(0.04)

        return "still_alive"

    async def ensure_core_daemon_impl(self, paths: KBPaths) -> bool:
        async with self._daemon_lifecycle_guard():
            sock = paths.ibus_socket_file
            core_bin = self.core_binary_path()
            has_bin = core_bin.is_file() and os.access(core_bin, os.X_OK)
            expected_fp = compute_binary_fingerprint(core_bin) if has_bin else None
            expected_ver = PLUGIN_VERSION if has_bin else None

            probe = await async_probe_core_daemon(
                sock,
                timeout=0.45,
                expected_version=expected_ver,
                expected_fingerprint=expected_fp,
            )
            if probe["status"] == "ready":
                await self._await_event_subscriber_ready()
                return True

            if probe["status"] == "busy_timeout":
                probe = await async_probe_core_daemon(
                    sock,
                    timeout=1.25,
                    expected_version=expected_ver,
                    expected_fingerprint=expected_fp,
                )
                if probe["status"] == "ready":
                    await self._await_event_subscriber_ready()
                    return True
                if probe["status"] == "busy_timeout":
                    return False

            if probe["status"] in ("non_socket", "invalid_response"):
                return False

            if probe["status"] == "mismatch":
                if not has_bin:
                    if probe["alive"]:
                        await self._await_event_subscriber_ready()
                        return True
                    return False
                retire_outcome = await self._retire_stale_daemon(paths, probe, expected_ver, expected_fp)
                if retire_outcome == "ready":
                    await self._await_event_subscriber_ready()
                    return True
                if retire_outcome in ("still_alive", "invalid_response", "reconcile_failed"):
                    return False
                probe = await async_probe_core_daemon(
                    sock,
                    timeout=0.35,
                    expected_version=expected_ver,
                    expected_fingerprint=expected_fp,
                )
                if probe["status"] == "ready":
                    await self._await_event_subscriber_ready()
                    return True
                if probe["status"] in ("busy_timeout", "mismatch", "non_socket", "invalid_response"):
                    return False

            if not has_bin:
                return False

            if self._daemon_proc is not None and self._daemon_proc.returncode is None:
                for _ in range(12):
                    p = await async_probe_core_daemon(
                        sock,
                        timeout=0.35,
                        expected_version=expected_ver,
                        expected_fingerprint=expected_fp,
                    )
                    if p["status"] == "ready":
                        await self._await_event_subscriber_ready()
                        return True
                    if self._daemon_proc.returncode is not None:
                        break
                    await asyncio.sleep(0.025)

            # Re-verify dead socket identity immediately before unlinking any leftover socket file
            if is_ibus_socket_file(sock):
                verify_dead = await async_probe_core_daemon(
                    sock,
                    timeout=0.35,
                    expected_version=expected_ver,
                    expected_fingerprint=expected_fp,
                )
                if verify_dead["status"] == "ready":
                    await self._await_event_subscriber_ready()
                    return True
                if verify_dead["status"] != "dead_socket":
                    return False
                if not self._unlink_verified_dead_socket(sock, verify_dead.get("socketInode")):
                    return False

            env, priv_kwargs = build_target_user_subprocess_env(paths)
            try:
                self._daemon_proc = await asyncio.create_subprocess_exec(
                    str(core_bin),
                    "--daemon",
                    "--data-dir",
                    str(paths.data_dir),
                    env=env,
                    stdin=asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.DEVNULL,
                    stderr=asyncio.subprocess.DEVNULL,
                    **priv_kwargs,
                )
            except OSError:
                return False

            for _ in range(24):
                p = await async_probe_core_daemon(
                    sock,
                    timeout=0.35,
                    expected_version=expected_ver,
                    expected_fingerprint=expected_fp,
                )
                if p["status"] == "ready":
                    await self._await_event_subscriber_ready()
                    return True
                if self._daemon_proc.returncode is not None:
                    break
                await asyncio.sleep(0.025)

            final_p = await async_probe_core_daemon(
                sock,
                timeout=0.45,
                expected_version=expected_ver,
                expected_fingerprint=expected_fp,
            )
            if final_p["status"] == "ready":
                await self._await_event_subscriber_ready()
                return True
            return False

    def ensure_event_subscriber(self) -> None:
        if self.stopping:
            return
        if self._event_task is not None and not self._event_task.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._event_task = loop.create_task(self._event_subscriber_loop())

    async def _event_subscriber_loop(self) -> None:
        while not self.stopping:
            paths = self.paths()
            sock = paths.ibus_socket_file
            if not sock.exists():
                await asyncio.sleep(0.4)
                continue
            writer: asyncio.StreamWriter | None = None
            was_subscribed = False
            try:
                reader, writer = await asyncio.open_unix_connection(str(sock))
                writer.write(b'{"action":"subscribe_events"}\n')
                await writer.drain()
                ack_line = await asyncio.wait_for(reader.readline(), timeout=2.0)
                if not ack_line:
                    await asyncio.sleep(0.3)
                    continue
                self._sub_event().set()
                was_subscribed = True
                while not self.stopping:
                    raw = await reader.readline()
                    if not raw:
                        break
                    try:
                        evt = json.loads(raw.decode("utf-8"))
                    except Exception:
                        continue
                    if evt.get("event") == "soft_trigger":
                        side = str(evt.get("side") or "right")
                        is_down = bool(evt.get("isDown", False))
                        await self.emit_soft_trigger(side, is_down)
                    elif evt.get("event") == "voice_state":
                        await self.emit_voice_state(evt)
                    elif evt.get("event") == "lan_input_state":
                        st_obj = evt.get("state")
                        if isinstance(st_obj, dict):
                            await self.emit_lan_input_state(st_obj)
                    elif evt.get("event") == "lan_input_action":
                        await self.emit_lan_input_action(evt)
                    elif evt.get("event") == "lan_config_updated":
                        await self.emit_lan_config()
            except asyncio.CancelledError:
                break
            except Exception:
                await asyncio.sleep(0.3)
            finally:
                if self._subscriber_ready is not None:
                    self._subscriber_ready.clear()
                if writer is not None:
                    try:
                        writer.close()
                        await writer.wait_closed()
                    except Exception:
                        pass
                if was_subscribed and not self.stopping:
                    await self.emit_soft_trigger("left", False)
                    await self.emit_soft_trigger("right", False)
                    await self.emit_voice_state(
                        {"event": "voice_state", "phase": "idle", "sessionId": 0}
                    )

    async def emit_soft_trigger(self, side: str, is_down: bool) -> None:
        try:
            import decky  # type: ignore[import-not-found]

            await decky.emit("kb_soft_trigger", side, bool(is_down))
        except Exception:
            pass

    async def emit_voice_state(self, payload: dict[str, Any]) -> None:
        try:
            import decky  # type: ignore[import-not-found]

            await decky.emit("kb_voice_state", payload)
        except Exception:
            pass

    async def emit_lan_input_state(self, payload: dict[str, Any]) -> None:
        try:
            import decky  # type: ignore[import-not-found]

            await decky.emit("kb_lan_input_state", payload)
        except Exception:
            pass

    async def emit_lan_input_action(self, payload: dict[str, Any]) -> None:
        try:
            import decky  # type: ignore[import-not-found]

            await decky.emit("kb_lan_input_action", payload)
        except Exception:
            pass

    async def emit_lan_config(self) -> None:
        if self._state_getter is None:
            return
        try:
            st = await self._state_getter()
            import decky  # type: ignore[import-not-found]

            await decky.emit("kb_lan_config", st)
        except Exception:
            pass

    async def notify_core_reload_detail(
        self,
        paths: KBPaths,
        expected_engines: tuple[str, ...] | None = None,
    ) -> dict[str, Any]:
        if not is_ibus_socket_file(paths.ibus_socket_file):
            return {"ok": False, "socketReady": False, "error": "IPC socket missing"}
        st = load_state(paths)
        swipe_on = bool(st.get("swipeEnabled", False))
        reload_timeout = 15.0 if (swipe_on and not paths.ptrie_cache_file.is_file()) else 2.5
        ack = await async_send_ibus_command(paths.ibus_socket_file, {"action": "reload_state"}, reload_timeout)
        if ack.get("ok") is not True:
            return {
                "ok": False,
                "socketReady": True,
                "error": str(ack.get("error") or "reload_state command failed"),
            }
        engines = expected_engines if expected_engines is not None else desired_ibus_engines(paths)
        if "pinyin" in engines:
            if ack.get("rimeReady") is not True:
                return {
                    "ok": False,
                    "socketReady": True,
                    "error": f"Native core daemon failed to initialize librime session (rimeReady={ack.get('rimeReady')!r})",
                }
            exp_schema = str(st.get("activeSchema") or "rime_ice").strip() or "rime_ice"
            got_schema = ack.get("activeSchema")
            if not isinstance(got_schema, str) or not got_schema.strip():
                return {
                    "ok": False,
                    "socketReady": True,
                    "error": f"Native core daemon returned empty/missing activeSchema (expected {exp_schema!r})",
                }
            if got_schema.strip() != exp_schema:
                return {
                    "ok": False,
                    "socketReady": True,
                    "error": f"Native core daemon activeSchema mismatch: expected {exp_schema!r}, got {got_schema!r}",
                }
            if swipe_on and ack.get("mandarinSynced") is not True:
                return {
                    "ok": False,
                    "socketReady": True,
                    "error": f"Native core daemon failed to sync Mandarin swipe lexicon (mandarinSynced={ack.get('mandarinSynced')!r})",
                }
        if "xkb:us::eng" in engines and swipe_on:
            if ack.get("englishSynced") is not True:
                return {
                    "ok": False,
                    "socketReady": True,
                    "error": f"Native core daemon failed to sync English swipe lexicon (englishSynced={ack.get('englishSynced')!r})",
                }
        return {"ok": True, "socketReady": True, "ack": ack}

    async def notify_core_reload(self, paths: KBPaths) -> bool:
        self._last_reload_error = ""
        detail = await self.notify_core_reload_detail(paths)
        ok = bool(detail.get("ok") is True)
        if not ok:
            self._last_reload_error = str(detail.get("error") or "").strip()
        return ok

    async def pause_core_before_rime_deploy(self, paths: KBPaths) -> None:
        """Suspend core daemon launches and ensure any running KB daemon stops cleanly (never shutting down foreign sockets)."""
        self._deploy_suspended = True
        sock = paths.ibus_socket_file

        if is_ibus_socket_file(sock):
            probe = await async_probe_core_daemon(sock, timeout=0.45)
            if probe.get("confirmedKbDaemon"):
                old_inode = probe.get("socketInode")
                cur_inode = socket_inode_identity(sock)
                if cur_inode is not None and (old_inode is None or cur_inode == old_inode):
                    ack = await async_send_ibus_command(sock, {"action": "shutdown"}, 1.5)
                    if not ack.get("ok") and not ack.get("transportError"):
                        raise RuntimeError(f"守护进程拒绝暂停指令：{ack.get('error') or ack}")

        for _ in range(40):
            still_live = await self._probe_live_socket(sock, timeout=0.1)
            proc_now = self._daemon_proc
            proc_done = proc_now is None or proc_now.returncode is not None
            if not still_live and proc_done:
                break
            await asyncio.sleep(0.025)

        proc = self._daemon_proc
        if proc is not None and proc.returncode is None:
            try:
                proc.terminate()
            except OSError:
                pass
            try:
                await asyncio.wait_for(proc.wait(), timeout=0.8)
            except asyncio.TimeoutError:
                try:
                    proc.kill()
                    await asyncio.wait_for(proc.wait(), timeout=0.5)
                except Exception as exc:
                    raise RuntimeError(f"无法终止原生守护进程以安全编译词库：{exc}") from exc

        if self._daemon_proc is not None and self._daemon_proc.returncode is not None:
            self._daemon_proc = None

        if await self._probe_live_socket(sock, timeout=0.15):
            raise RuntimeError("原生守护进程套接字仍在运行，为保护词表一致性已中止部署")

        if is_ibus_socket_file(sock):
            dead_probe = await async_probe_core_daemon(sock, timeout=0.2)
            if dead_probe["status"] == "dead_socket":
                self._unlink_verified_dead_socket(sock, dead_probe.get("socketInode"))

    def release_deploy_suspension(self) -> None:
        self._deploy_suspended = False

    async def reconcile_ibus(self, paths: KBPaths, force_restart: bool = False) -> ReconcileResult:
        self._deploy_suspended = False
        self._last_reconcile_error = ""
        async with self._daemon_lifecycle_guard():
            engines = desired_ibus_engines(paths)
            if self.data_dir_override is not None:
                sync_ibus_assets(self.plugin_dir, paths, engine_names=engines)
                if await self._probe_live_socket(paths.ibus_socket_file, timeout=0.2):
                    detail = await self.notify_core_reload_detail(paths, expected_engines=engines)
                    if not detail.get("ok"):
                        err_msg = str(detail.get("error") or "Core daemon reload failed")
                        self._last_reload_error = err_msg
                        self._last_reconcile_error = err_msg
                        return ReconcileResult(
                            {
                                "ok": False,
                                "daemonReloaded": True,
                                "restartRequested": False,
                                "restartAttempted": False,
                                "serviceRestarted": False,
                                "serviceActive": False,
                                "dropinInstalled": False,
                                "daemonReady": True,
                                "reloaded": False,
                                "error": err_msg,
                            }
                        )
                else:
                    await self.notify_core_reload(paths)
                if _should_purge_mandarin_swipe_cache(paths):
                    await run_ephemeral_worker(purge_compiled_swipe_caches, paths)
                return ReconcileResult(
                    {
                        "ok": True,
                        "daemonReloaded": True,
                        "restartRequested": False,
                        "restartAttempted": False,
                        "serviceRestarted": False,
                        "serviceActive": False,
                        "dropinInstalled": False,
                        "daemonReady": True,
                        "reloaded": True,
                        "error": "",
                    }
                )

            core_bin = self.core_binary_path()
            has_bin = core_bin.is_file() and os.access(core_bin, os.X_OK)
            expected_fp = compute_binary_fingerprint(core_bin) if has_bin else None
            expected_ver = PLUGIN_VERSION if has_bin else None
            dropin_was_present = paths.systemd_dropin_file.is_file()

            probe = await async_probe_core_daemon(
                paths.ibus_socket_file,
                expected_version=expected_ver,
                expected_fingerprint=expected_fp,
            )
            errors: list[str] = []
            if probe["status"] == "invalid_response":
                errors.append("Existing IPC socket returned unverified/non-Keyboard-Buddy response")

            stale_daemon = bool(probe["status"] == "mismatch" and probe.get("confirmedKbDaemon"))
            if stale_daemon:
                sent_sd, swapped = await self._shutdown_verified_mismatch(
                    paths.ibus_socket_file,
                    probe.get("socketInode"),
                    expected_ver,
                    expected_fp,
                )
                if not sent_sd and swapped is not None:
                    probe = swapped
                    stale_daemon = bool(probe["status"] == "mismatch" and probe.get("confirmedKbDaemon"))
                    if probe["status"] == "invalid_response":
                        errors.append("Existing IPC socket returned unverified/non-Keyboard-Buddy response")

            need_restart = (
                force_restart
                or stale_daemon
                or (bool(engines) and probe["status"] not in ("ready", "busy_timeout", "invalid_response"))
            )
            try:
                rec = await async_reconcile_ibus_deployment(self.plugin_dir, paths, need_restart)
            except OSError as exc:
                rec = {
                    "daemonReloaded": False,
                    "restartRequested": need_restart,
                    "restartAttempted": need_restart,
                    "serviceRestarted": False,
                    "serviceActive": False,
                    "dropinInstalled": paths.systemd_dropin_file.is_file(),
                    "error": str(exc),
                }
            daemon_reloaded = bool(rec.get("daemonReloaded", False))
            restart_requested = bool(rec.get("restartRequested", rec.get("restartAttempted", need_restart)))
            service_restarted = bool(rec.get("serviceRestarted", False))
            dropin_installed = bool(rec.get("dropinInstalled", False))
            service_active = bool(rec.get("serviceActive", False))
            engine_restore_attempted = bool(rec.get("engineRestoreAttempted", False))
            engine_restored = bool(rec.get("engineRestored", True))
            rec_err = str(rec.get("error") or "").strip()

            # H-02: When `ibus engine <prev_engine>` was actively restored after service restart,
            # wait briefly for `--ibus` component attachment BEFORE `ensure_core_daemon` spawns any headless `--daemon`!
            ibus_attached_verified = True
            if has_bin and engine_restore_attempted and engine_restored and probe["status"] != "invalid_response":
                ibus_attached_verified = False
                for _ in range(16):
                    p_ibus = await async_probe_core_daemon(
                        paths.ibus_socket_file,
                        timeout=0.35,
                        expected_version=expected_ver,
                        expected_fingerprint=expected_fp,
                    )
                    if (
                        p_ibus["status"] == "ready"
                        and p_ibus.get("ibusMode")
                        and p_ibus.get("ibusConnected")
                    ):
                        ibus_attached_verified = True
                        break
                    await asyncio.sleep(0.04)

            daemon_ok = (
                await self.ensure_core_daemon(paths)
                if (has_bin and probe["status"] != "invalid_response")
                else False
            )
            if (
                has_bin
                and engine_restore_attempted
                and engine_restored
                and not ibus_attached_verified
                and is_ibus_socket_file(paths.ibus_socket_file)
            ):
                post_p = await async_probe_core_daemon(
                    paths.ibus_socket_file,
                    timeout=0.45,
                    expected_version=expected_ver,
                    expected_fingerprint=expected_fp,
                )
                ibus_attached_verified = bool(
                    post_p["status"] == "ready"
                    and post_p.get("ibusMode")
                    and post_p.get("ibusConnected")
                )

            self._last_reload_error = ""
            reloaded = await self.notify_core_reload(paths) if daemon_ok else False
            if _should_purge_mandarin_swipe_cache(paths):
                await run_ephemeral_worker(purge_compiled_swipe_caches, paths)

            if not has_bin:
                errors.append("Native keyboard-buddy-core binary is missing or not executable")
            if rec_err:
                errors.append(rec_err)
            if not daemon_reloaded and "daemon-reload" not in rec_err:
                errors.append("systemctl --user daemon-reload failed")
            if restart_requested and not service_restarted and "restart" not in rec_err:
                errors.append("systemctl --user restart ibus-gamescope.service failed")
            if engine_restore_attempted and not engine_restored and "restore IBus engine" not in rec_err:
                errors.append(f"Failed to restore IBus engine {rec.get('previousEngine') or ''}".strip())
            if engine_restore_attempted and engine_restored and not ibus_attached_verified:
                errors.append("IBus engine restored but live daemon is not attached in --ibus mode")
            if engines and (not dropin_installed or not service_active):
                if "not active" not in rec_err:
                    errors.append("ibus-gamescope.service is not active with Keyboard Buddy drop-in")

            require_daemon = bool(engines) or dropin_was_present or force_restart
            if has_bin and require_daemon and not daemon_ok:
                errors.append("Core daemon live ping handshake failed after reconcile_ibus")
            if daemon_ok and not reloaded:
                rl_detail = f" ({self._last_reload_error})" if self._last_reload_error else ""
                errors.append(f"Core daemon reload_state failed after reconcile_ibus{rl_detail}")

            err = "; ".join(dict.fromkeys(e for e in errors if e))
            self._last_reconcile_error = err
            return ReconcileResult(
                {
                    "ok": len(errors) == 0,
                    "daemonReloaded": daemon_reloaded,
                    "restartRequested": restart_requested,
                    "restartAttempted": restart_requested,
                    "serviceRestarted": service_restarted,
                    "serviceActive": service_active,
                    "dropinInstalled": dropin_installed,
                    "engineRestoreAttempted": engine_restore_attempted,
                    "engineRestored": engine_restored,
                    "ibusAttached": ibus_attached_verified,
                    "daemonReady": daemon_ok,
                    "reloaded": reloaded,
                    "error": err,
                }
            )

    async def require_reconcile_ibus(self, paths: KBPaths, force_restart: bool = False) -> None:
        await check_reconcile_ibus(self, paths, force_restart=force_restart)

    @staticmethod
    def _is_idempotent_read_ipc_payload(payload: dict[str, Any]) -> bool:
        raw_action = payload.get("action")
        action = raw_action if isinstance(raw_action, str) else ""
        if action in _IDEMPOTENT_IPC_READ_ACTIONS:
            return True
        if action == "decode_swipe":
            tr = payload.get("trace")
            if isinstance(tr, dict):
                raw_phase = tr.get("phase")
                return isinstance(raw_phase, str) and raw_phase in ("decode_only", "fence")
            raw_stage = payload.get("stage")
            return isinstance(raw_stage, str) and raw_stage in ("decode_only", "fence")
        if action == "clear_composition":
            return payload.get("snapshot_only") is True
        return False

    @classmethod
    def _is_side_effecting_ipc_payload(cls, payload: dict[str, Any]) -> bool:
        return not cls._is_idempotent_read_ipc_payload(payload)

    @staticmethod
    def _classify_ipc_transport_delivery(res: dict[str, Any]) -> str:
        """Fail-closed transport delivery classifier: defaults to `unknown_after_send` whenever
        pre-connect non-execution is not explicitly and unambiguously established."""
        if res.get("timedOut") or res.get("connected") is True:
            return "unknown_after_send"
        raw = res.get("delivery")
        if raw == "not_executed":
            return "not_executed"
        if raw == "unknown_after_send":
            return "unknown_after_send"
        if (
            res.get("connected") is False
            and res.get("errno") in (errno.ECONNREFUSED, errno.ENOENT)
        ):
            return "not_executed"
        return "unknown_after_send"

    async def call_core_ipc(
        self,
        paths: KBPaths,
        payload: dict[str, Any],
        timeout: float = 2.0,
    ) -> dict[str, Any]:
        if self._deploy_suspended:
            return {"ok": False, "delivery": "not_executed", "error": "Rime workspace deployment in progress"}
        if not await self.ensure_core_daemon(paths):
            return {"ok": False, "delivery": "not_executed", "error": "Native core daemon is not running"}
        res = await async_send_ibus_command(paths.ibus_socket_file, payload, timeout)
        if res.get("transportError"):
            delivery = self._classify_ipc_transport_delivery(res)
            is_idempotent_read = self._is_idempotent_read_ipc_payload(payload)
            daemon_dead = self._daemon_proc is not None and self._daemon_proc.returncode is not None
            if daemon_dead:
                self._daemon_proc = None
            # Only unlink a verified dead socket (ECONNREFUSED) before send — NEVER unlink a busy/live --ibus socket!
            if (daemon_dead or delivery == "not_executed") and is_ibus_socket_file(paths.ibus_socket_file):
                dead_probe = await async_probe_core_daemon(paths.ibus_socket_file, timeout=0.35)
                if dead_probe["status"] == "dead_socket":
                    self._unlink_verified_dead_socket(paths.ibus_socket_file, dead_probe.get("socketInode"))
            # Strict fail-closed retry whitelist: ONLY whitelisted idempotent read-only payloads that
            # definitively failed pre-connect (`delivery == "not_executed"`, `not timedOut`) may respawn & retry!
            if not (is_idempotent_read and delivery == "not_executed" and not res.get("timedOut")):
                return res
            if await self.ensure_core_daemon(paths):
                res = await async_send_ibus_command(paths.ibus_socket_file, payload, timeout)
        return res

    async def unload(self) -> None:
        self.stopping = True
        if self._active_dl_ctrl is not None:
            self._active_dl_ctrl.trigger("pause" if self.task.get("resumable") else "cancel")
        if self._event_task is not None:
            self._event_task.cancel()
            self._event_task = None
        if self.fallback_trigger is not None:
            self.fallback_trigger.close()
            self.fallback_trigger = None
        proc = self._daemon_proc
        self._daemon_proc = None
        if proc is not None and proc.returncode is None:
            paths = self.paths()
            if is_ibus_socket_file(paths.ibus_socket_file):
                await async_send_ibus_command(paths.ibus_socket_file, {"action": "shutdown"}, 0.8)
            try:
                proc.terminate()
            except OSError:
                pass
            try:
                await asyncio.wait_for(proc.wait(), timeout=1.5)
            except Exception:
                pass


async def check_reconcile_ibus(host: Any, paths: KBPaths, force_restart: bool = False) -> None:
    res = await host.reconcile_ibus(paths, force_restart=force_restart)
    if res is False or (isinstance(res, dict) and res.get("ok") is False):
        err = (
            (res.get("error") if isinstance(res, dict) else None)
            or getattr(host, "_last_reconcile_error", "")
            or "IBus / 原生守护进程状态同步失败"
        )
        raise RuntimeError(str(err))


def host_start_download_session(
    host: Any,
    target_id: str,
    action_kind: str,
    *,
    resumable: bool,
    extra_meta: dict[str, Any] | None = None,
) -> Any:
    fn = getattr(host, "start_download_session", None)
    if callable(fn):
        return fn(target_id, action_kind, resumable=resumable, extra_meta=extra_meta)
    return None


def host_enter_deploy_phase(host: Any, message: str, progress: int) -> None:
    fn = getattr(host, "enter_deploy_phase", None)
    if callable(fn):
        fn(message, progress)
    else:
        host.set_task("running", "deploying", message, progress)


def host_clear_download_session(host: Any) -> None:
    fn = getattr(host, "clear_download_session", None)
    if callable(fn):
        fn()


async def host_handle_download_interrupt(host: Any, exc: BaseException) -> bool:
    fn = getattr(host, "handle_download_interrupt", None)
    if callable(fn):
        return bool(await fn(exc))
    return False


def host_set_uncommitted_core_deploy(host: Any, active: bool) -> None:
    if hasattr(host, "_uncommitted_core_deploy"):
        setattr(host, "_uncommitted_core_deploy", bool(active))


def _should_purge_mandarin_swipe_cache(paths: KBPaths) -> bool:
    from .feature_gates import is_core_lexicon_active, is_swipe_effectively_active

    st_cur = load_state(paths)
    return not (is_core_lexicon_active(paths, st_cur) and is_swipe_effectively_active(paths, st_cur))


def purge_compiled_swipe_caches(paths: KBPaths) -> None:
    """Delete compiled swipe caches (pinyin-ptrie-*.bin, rime-embedded-en-*.json) when swipe input is disabled."""
    from .paths import invalidate_tree_bytes_cache, purge_entry_no_follow

    cdir = paths.cache_dir
    if not cdir.is_dir() or cdir.is_symlink():
        return
    removed_any = False
    try:
        entries = list(cdir.iterdir())
    except OSError:
        return
    for entry in entries:
        nm = entry.name
        if (
            (nm.startswith("pinyin-ptrie-") and nm.endswith(".bin"))
            or (nm.startswith("rime-embedded-en-") and nm.endswith(".json"))
            or (nm.startswith("pinyin-swipe-skeletons-") and nm.endswith(".json"))
            or nm == "pinyin-swipe-lexicon.json"
        ):
            if purge_entry_no_follow(entry, anchor_root=cdir):
                removed_any = True
    if removed_any:
        invalidate_tree_bytes_cache(cdir)
        invalidate_tree_bytes_cache(paths.data_dir)
