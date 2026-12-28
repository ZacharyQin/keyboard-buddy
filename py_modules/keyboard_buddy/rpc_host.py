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
from .paths import KBPaths, build_target_user_subprocess_env
from .version import __version__ as PLUGIN_VERSION

_IDEMPOTENT_IPC_READ_ACTIONS = frozenset(
    {
        "ping",
        "diag_share_status",
        "lan_input_status",
        "reload_state",
        "trigger_status",
    }
)


def assert_ibus_reconciled(rec: Any, context: str = "IBus") -> None:
    """Propagate reconcile_ibus failures to RPC callers instead of reporting fake success."""
    if isinstance(rec, dict) and rec.get("ok") is False:
        detail = str(rec.get("error") or "").strip() or f"{context} 同步与守护进程重载失败"
        raise RuntimeError(detail)


async def run_ephemeral_worker(fn: Callable[..., Any], *args: Any) -> Any:
    """Run rare blocking archive/network work in a 1-thread pool that immediately exits afterward."""
    from concurrent.futures import ThreadPoolExecutor

    loop = asyncio.get_running_loop()
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix="kb-task") as pool:
        return await loop.run_in_executor(pool, fn, *args)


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
        }
        self._bg_lock: asyncio.Lock | None = None
        self._bg_lock_loop: asyncio.AbstractEventLoop | None = None
        self._daemon_lock: asyncio.Lock | None = None
        self._daemon_lock_loop: asyncio.AbstractEventLoop | None = None
        self.fallback_trigger: Any = None
        self._daemon_proc: asyncio.subprocess.Process | None = None
        self._event_task: asyncio.Task[None] | None = None
        self._subscriber_ready: asyncio.Event | None = None
        self._subscriber_loop: asyncio.AbstractEventLoop | None = None
        self.stopping: bool = False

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

    def paths(self) -> KBPaths:
        return KBPaths.resolve(self.data_dir_override)

    def core_binary_path(self) -> Path:
        for cand in (
            self.plugin_dir / "bin" / "keyboard-buddy-core",
            self.plugin_dir / "ibus" / "keyboard-buddy-core",
            self.paths().ibus_core_binary,
        ):
            if cand.is_file():
                return cand
        return self.plugin_dir / "bin" / "keyboard-buddy-core"

    def expected_core_fingerprint(self) -> str:
        core_bin = self.core_binary_path()
        return compute_binary_fingerprint(core_bin) if core_bin.is_file() else ""

    def set_task(self, status: str, phase: str = "", message: str = "", progress: int = 0) -> None:
        self.task = {
            "status": status,
            "phase": phase,
            "message": message,
            "progress": max(0, min(100, int(progress))),
        }

    async def ensure_core_daemon(self, paths: KBPaths) -> bool:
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

    async def _retire_stale_daemon(
        self,
        paths: KBPaths,
        probe: dict[str, Any],
        expected_ver: str | None,
        expected_fp: str | None,
    ) -> str:
        """Retire a positively identified mismatched daemon, confirming old process exit & socket inode identity."""
        sock = paths.ibus_socket_file
        old_inode = probe.get("socketInode")
        if probe.get("status") == "mismatch":
            await async_send_ibus_command(sock, {"action": "shutdown"}, 0.8)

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
            await async_reconcile_ibus_deployment(self.plugin_dir, paths, True)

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
            if st == "dead_socket":
                dead_inode = reprobe.get("socketInode")
                target_inode = old_inode if old_inode is not None else dead_inode
                if self._unlink_verified_dead_socket(sock, target_inode):
                    return "retired"
                # Another process replaced the socket inode between probe and unlink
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
        async with self._daemon_startup_lock():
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
                # Live daemon (potentially `--ibus` under ibus-gamescope) is temporarily busy.
                # Retry one longer ping, and NEVER unlink `ibus.sock` or spawn a split-brain second daemon!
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

            if probe["status"] == "mismatch":
                if not has_bin:
                    # Synthetic socket mock without local native binary
                    if probe["alive"]:
                        await self._await_event_subscriber_ready()
                        return True
                    return False
                retire_outcome = await self._retire_stale_daemon(paths, probe, expected_ver, expected_fp)
                if retire_outcome == "ready":
                    await self._await_event_subscriber_ready()
                    return True
                if retire_outcome == "still_alive":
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
                if probe["status"] in ("busy_timeout", "mismatch", "non_socket"):
                    return False

            if probe["status"] == "non_socket":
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

    async def notify_core_reload(self, paths: KBPaths) -> bool:
        if is_ibus_socket_file(paths.ibus_socket_file):
            res = await async_send_ibus_command(paths.ibus_socket_file, {"action": "reload_state"}, 1.5)
            return bool(res.get("ok") is True)
        return False

    async def pause_core_before_rime_deploy(self, paths: KBPaths) -> None:
        if is_ibus_socket_file(paths.ibus_socket_file):
            await async_send_ibus_command(paths.ibus_socket_file, {"action": "shutdown"}, 1.5)
            await asyncio.sleep(0.05)

    async def reconcile_ibus(self, paths: KBPaths, force_restart: bool = False) -> dict[str, Any]:
        engines = desired_ibus_engines(paths)
        if self.data_dir_override is not None:
            sync_ibus_assets(self.plugin_dir, paths, engine_names=engines)
            return {
                "ok": True,
                "daemonReloaded": True,
                "restartRequested": False,
                "serviceRestarted": False,
                "serviceActive": False,
                "dropinInstalled": False,
                "daemonReady": True,
                "reloaded": True,
                "error": "",
            }

        core_bin = self.core_binary_path()
        has_bin = core_bin.is_file() and os.access(core_bin, os.X_OK)
        expected_fp = compute_binary_fingerprint(core_bin) if has_bin else None
        dropin_was_present = paths.systemd_dropin_file.is_file()

        probe = await async_probe_core_daemon(
            paths.ibus_socket_file,
            expected_version=PLUGIN_VERSION if has_bin else None,
            expected_fingerprint=expected_fp,
        )
        stale_daemon = probe["status"] == "mismatch"
        if stale_daemon:
            await async_send_ibus_command(paths.ibus_socket_file, {"action": "shutdown"}, 0.8)

        need_restart = (
            force_restart
            or stale_daemon
            or (bool(engines) and probe["status"] not in ("ready", "busy_timeout"))
        )
        try:
            rec = await async_reconcile_ibus_deployment(self.plugin_dir, paths, need_restart)
        except OSError as exc:
            rec = {
                "daemonReloaded": False,
                "restartRequested": need_restart,
                "serviceRestarted": False,
                "serviceActive": False,
                "dropinInstalled": paths.systemd_dropin_file.is_file(),
                "error": str(exc),
            }
        daemon_reloaded = bool(rec.get("daemonReloaded", False))
        restart_requested = bool(rec.get("restartRequested", need_restart))
        service_restarted = bool(rec.get("serviceRestarted", False))
        dropin_installed = bool(rec.get("dropinInstalled", False))
        service_active = bool(rec.get("serviceActive", False))
        rec_err = str(rec.get("error") or "").strip()

        daemon_ok = await self.ensure_core_daemon(paths) if has_bin else False
        reloaded = await self.notify_core_reload(paths) if daemon_ok else False

        errors: list[str] = []
        if not has_bin:
            errors.append("Native keyboard-buddy-core binary is missing or not executable")
        if rec_err:
            errors.append(rec_err)
        if not daemon_reloaded and "daemon-reload" not in rec_err:
            errors.append("systemctl --user daemon-reload failed")
        if restart_requested and not service_restarted and "restart" not in rec_err:
            errors.append("systemctl --user restart ibus-gamescope.service failed")
        if engines and (not dropin_installed or not service_active):
            if "not active" not in rec_err:
                errors.append("ibus-gamescope.service is not active with Keyboard Buddy drop-in")

        require_daemon = bool(engines) or dropin_was_present or force_restart
        if has_bin and require_daemon and not daemon_ok:
            errors.append("Core daemon live ping handshake failed after reconcile_ibus")
        if daemon_ok and not reloaded:
            errors.append("Core daemon reload_state failed after reconcile_ibus")

        err = "; ".join(dict.fromkeys(e for e in errors if e))
        return {
            "ok": len(errors) == 0,
            "daemonReloaded": daemon_reloaded,
            "restartRequested": restart_requested,
            "serviceRestarted": service_restarted,
            "serviceActive": service_active,
            "dropinInstalled": dropin_installed,
            "daemonReady": daemon_ok,
            "reloaded": reloaded,
            "error": err,
        }

    async def call_core_ipc(
        self,
        paths: KBPaths,
        payload: dict[str, Any],
        timeout: float = 2.0,
    ) -> dict[str, Any]:
        if not await self.ensure_core_daemon(paths):
            return {"ok": False, "error": "Native core daemon is not running"}
        res = await async_send_ibus_command(paths.ibus_socket_file, payload, timeout)
        action = str(payload.get("action") or "")
        if (
            res.get("transportError")
            and not res.get("timedOut")
            and not res.get("connected")
            and res.get("errno") in (errno.ECONNREFUSED, errno.ENOENT)
            and action in _IDEMPOTENT_IPC_READ_ACTIONS
        ):
            if self._daemon_proc is not None and self._daemon_proc.returncode is not None:
                self._daemon_proc = None
            if await self.ensure_core_daemon(paths):
                res = await async_send_ibus_command(paths.ibus_socket_file, payload, timeout)
        return res

    async def unload(self) -> None:
        self.stopping = True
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
