"""Shared single-threaded asyncio host runtime & Rust daemon IPC bridge."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Callable

from .ibus_ipc import async_send_ibus_command, is_ibus_socket_ready
from .ibus_service import async_reconcile_ibus_deployment, desired_ibus_engines, sync_ibus_assets
from .paths import KBPaths, clean_subprocess_env, load_state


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
        self._deploy_suspended: bool = False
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

    def set_task(self, status: str, phase: str = "", message: str = "", progress: int = 0) -> None:
        self.task = {
            "status": status,
            "phase": phase,
            "message": message,
            "progress": max(0, min(100, int(progress))),
        }

    async def _probe_live_socket(self, sock: Path, timeout: float = 0.25) -> bool:
        if not is_ibus_socket_ready(sock):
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

    async def ensure_core_daemon_impl(self, paths: KBPaths) -> bool:
        if self._deploy_suspended or self.stopping:
            return False
        sock = paths.ibus_socket_file
        if await self._probe_live_socket(sock):
            await self._await_event_subscriber_ready()
            return True
        if is_ibus_socket_ready(sock):
            try:
                sock.unlink(missing_ok=True)
            except OSError:
                pass
        core_bin = self.core_binary_path()
        if not core_bin.is_file() or not os.access(core_bin, os.X_OK):
            return False
        if self._daemon_proc is not None and self._daemon_proc.returncode is None:
            for _ in range(10):
                if is_ibus_socket_ready(sock):
                    await self._await_event_subscriber_ready()
                    return True
                await asyncio.sleep(0.025)
            ok = is_ibus_socket_ready(sock)
            if ok:
                await self._await_event_subscriber_ready()
            return ok

        extra_env: dict[str, str] = {
            "KB_DATA_DIR": str(paths.data_dir),
            "KB_IBUS_SOCKET": str(sock),
            "HOME": str(paths.user.home),
        }
        run_dir = Path(f"/run/user/{paths.user.uid}")
        if run_dir.is_dir():
            extra_env.setdefault("XDG_RUNTIME_DIR", str(run_dir))
            extra_env.setdefault("PIPEWIRE_RUNTIME_DIR", str(run_dir))
            if (run_dir / "pulse").is_dir():
                extra_env.setdefault("PULSE_RUNTIME_PATH", str(run_dir / "pulse"))
        env = clean_subprocess_env(extra_env)
        priv_kwargs: dict[str, Any] = {}
        if os.geteuid() == 0 and paths.user.uid > 0:
            priv_kwargs["user"] = paths.user.uid
            priv_kwargs["group"] = paths.user.gid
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

        for _ in range(18):
            if is_ibus_socket_ready(sock):
                await self._await_event_subscriber_ready()
                return True
            if self._daemon_proc.returncode is not None:
                break
            await asyncio.sleep(0.025)
        ok = is_ibus_socket_ready(sock)
        if ok:
            await self._await_event_subscriber_ready()
        return ok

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
        if not is_ibus_socket_ready(paths.ibus_socket_file):
            return {"ok": False, "socketReady": False, "error": "Native core daemon IPC socket is not ready"}
        ack = await async_send_ibus_command(paths.ibus_socket_file, {"action": "reload_state"}, 1.5)
        if not ack.get("ok"):
            return {
                "ok": False,
                "socketReady": True,
                "error": str(ack.get("error") or "reload_state command failed"),
            }
        engines = expected_engines if expected_engines is not None else desired_ibus_engines(paths)
        st = load_state(paths)
        swipe_on = bool(st.get("swipeEnabled", False))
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
        detail = await self.notify_core_reload_detail(paths)
        return bool(detail.get("ok"))

    async def pause_core_before_rime_deploy(self, paths: KBPaths) -> None:
        """Suspend core daemon launches and ensure any running daemon stops cleanly before workspace mutation."""
        self._deploy_suspended = True
        sock = paths.ibus_socket_file
        proc = self._daemon_proc

        live_before = await self._probe_live_socket(sock, timeout=0.25)
        if live_before:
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

        if is_ibus_socket_ready(sock):
            try:
                sock.unlink(missing_ok=True)
            except OSError:
                pass

    def release_deploy_suspension(self) -> None:
        self._deploy_suspended = False

    async def reconcile_ibus(self, paths: KBPaths, force_restart: bool = False) -> bool:
        self._deploy_suspended = False
        self._last_reconcile_error = ""
        engines = desired_ibus_engines(paths)
        if self.data_dir_override is not None:
            sync_ibus_assets(self.plugin_dir, paths, engine_names=engines)
            if await self._probe_live_socket(paths.ibus_socket_file, timeout=0.2):
                detail = await self.notify_core_reload_detail(paths, expected_engines=engines)
                if not detail.get("ok"):
                    self._last_reconcile_error = str(detail.get("error") or "Core daemon reload failed")
                    return False
            else:
                # Notify any non-socket state reloads / cleanly remove stale socket file
                await self.notify_core_reload(paths)
            return True

        need_restart = force_restart or (bool(engines) and not await self._probe_live_socket(paths.ibus_socket_file, timeout=0.2))
        deploy_res = await async_reconcile_ibus_deployment(self.plugin_dir, paths, need_restart)
        if isinstance(deploy_res, dict):
            deploy_err = str(deploy_res.get("error") or "").strip()
            if deploy_err:
                self._last_reconcile_error = f"IBus service reconcile failed: {deploy_err}"
                return False
            if deploy_res.get("daemonReloaded") is False:
                self._last_reconcile_error = "systemd --user daemon-reload failed"
                return False
            restart_attempted = bool(deploy_res.get("restartAttempted", need_restart))
            if restart_attempted and deploy_res.get("serviceRestarted") is False:
                self._last_reconcile_error = "ibus-gamescope.service failed to restart"
                return False

        daemon_ready = await self.ensure_core_daemon(paths)
        if not daemon_ready:
            if not engines and not await self._probe_live_socket(paths.ibus_socket_file, timeout=0.15):
                return True
            self._last_reconcile_error = "Native core daemon failed to become ready"
            return False

        detail = await self.notify_core_reload_detail(paths, expected_engines=engines)
        if not detail.get("ok"):
            self._last_reconcile_error = str(detail.get("error") or "Native core daemon reload_state failed")
            return False
        return True

    async def require_reconcile_ibus(self, paths: KBPaths, force_restart: bool = False) -> None:
        await check_reconcile_ibus(self, paths, force_restart=force_restart)

    async def call_core_ipc(
        self,
        paths: KBPaths,
        payload: dict[str, Any],
        timeout: float = 2.0,
    ) -> dict[str, Any]:
        if self._deploy_suspended:
            return {"ok": False, "error": "Rime workspace deployment in progress"}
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
            if is_ibus_socket_ready(paths.ibus_socket_file):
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
