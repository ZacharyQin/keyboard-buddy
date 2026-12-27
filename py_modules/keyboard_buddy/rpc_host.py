"""Shared single-threaded asyncio host runtime & Rust daemon IPC bridge."""
from __future__ import annotations

import asyncio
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
)
from .ibus_service import async_reconcile_ibus_deployment, desired_ibus_engines, sync_ibus_assets
from .paths import KBPaths, build_target_user_subprocess_env
from .version import __version__ as PLUGIN_VERSION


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

    async def _retire_stale_daemon(self, paths: KBPaths, probe: dict[str, Any]) -> None:
        sock = paths.ibus_socket_file
        if probe.get("alive"):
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
        for _ in range(10):
            if not is_ibus_socket_file(sock):
                break
            reprobe = await async_probe_core_daemon(
                sock,
                expected_version=PLUGIN_VERSION,
                expected_fingerprint=self.expected_core_fingerprint() or None,
            )
            if not reprobe["alive"] or reprobe["inSync"]:
                break
            await asyncio.sleep(0.03)
        reprobe_final = await async_probe_core_daemon(
            sock,
            expected_version=PLUGIN_VERSION,
            expected_fingerprint=self.expected_core_fingerprint() or None,
        )
        if not reprobe_final["alive"] and reprobe_final["socketExists"]:
            try:
                sock.unlink(missing_ok=True)
            except OSError:
                pass

    async def ensure_core_daemon_impl(self, paths: KBPaths) -> bool:
        sock = paths.ibus_socket_file
        core_bin = self.core_binary_path()
        has_bin = core_bin.is_file() and os.access(core_bin, os.X_OK)
        expected_fp = compute_binary_fingerprint(core_bin) if has_bin else None
        expected_ver = PLUGIN_VERSION if has_bin else None

        probe = await async_probe_core_daemon(
            sock,
            expected_version=expected_ver,
            expected_fingerprint=expected_fp,
        )
        if probe["alive"] and probe["inSync"]:
            await self._await_event_subscriber_ready()
            return True

        if probe["alive"] and not probe["inSync"]:
            if not has_bin:
                # Synthetic socket mock without local native binary
                await self._await_event_subscriber_ready()
                return True
            await self._retire_stale_daemon(paths, probe)
            after_retire = await async_probe_core_daemon(
                sock,
                expected_version=expected_ver,
                expected_fingerprint=expected_fp,
            )
            if after_retire["alive"] and after_retire["inSync"]:
                await self._await_event_subscriber_ready()
                return True

        if not has_bin:
            return False

        if self._daemon_proc is not None and self._daemon_proc.returncode is None:
            for _ in range(12):
                p = await async_probe_core_daemon(
                    sock,
                    expected_version=expected_ver,
                    expected_fingerprint=expected_fp,
                )
                if p["alive"] and p["inSync"]:
                    await self._await_event_subscriber_ready()
                    return True
                await asyncio.sleep(0.025)

        if is_ibus_socket_file(sock):
            try:
                sock.unlink(missing_ok=True)
            except OSError:
                pass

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
                expected_version=expected_ver,
                expected_fingerprint=expected_fp,
            )
            if p["alive"] and p["inSync"]:
                await self._await_event_subscriber_ready()
                return True
            if self._daemon_proc.returncode is not None:
                break
            await asyncio.sleep(0.025)

        final_p = await async_probe_core_daemon(
            sock,
            expected_version=expected_ver,
            expected_fingerprint=expected_fp,
        )
        if final_p["alive"] and final_p["inSync"]:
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
            return bool(res.get("ok"))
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
                "serviceRestarted": False,
                "dropinInstalled": False,
                "daemonReady": True,
                "reloaded": True,
                "error": "",
            }

        expected_fp = self.expected_core_fingerprint() or None
        probe = await async_probe_core_daemon(
            paths.ibus_socket_file,
            expected_version=PLUGIN_VERSION if expected_fp else None,
            expected_fingerprint=expected_fp,
        )
        stale_daemon = bool(probe["alive"] and not probe["inSync"])
        if stale_daemon:
            await async_send_ibus_command(paths.ibus_socket_file, {"action": "shutdown"}, 0.8)

        need_restart = (
            force_restart
            or stale_daemon
            or (bool(engines) and (not probe["alive"] or not probe["inSync"]))
        )
        rec = await async_reconcile_ibus_deployment(self.plugin_dir, paths, need_restart)
        daemon_ok = await self.ensure_core_daemon(paths)
        reloaded = await self.notify_core_reload(paths) if daemon_ok else False
        err = str(rec.get("error") or "")
        if not err and not daemon_ok and self.core_binary_path().is_file():
            err = "Core daemon live ping handshake failed after reconcile_ibus"
        return {
            "ok": bool(not err and (daemon_ok or not self.core_binary_path().is_file())),
            "daemonReloaded": bool(rec.get("daemonReloaded", True)),
            "serviceRestarted": bool(rec.get("serviceRestarted", False)),
            "dropinInstalled": bool(rec.get("dropinInstalled", False)),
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
        if res.get("transportError"):
            try:
                paths.ibus_socket_file.unlink(missing_ok=True)
            except OSError:
                pass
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
