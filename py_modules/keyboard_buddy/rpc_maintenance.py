"""Plugin OTA self-updater, zero-input-content privacy diagnostics, and storage cleanup RPCs."""
from __future__ import annotations

import asyncio
import json
import os
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .rpc_host import HostContext

from .ibus_ipc import async_send_ibus_command, is_ibus_socket_ready
from .paths import clean_subprocess_env
from .version import __version__ as PLUGIN_VERSION


async def _run_maintenance_cli(
    host: HostContext,
    payload: dict[str, Any],
    timeout_sec: float = 25.0,
) -> dict[str, Any]:
    paths = host.paths()
    core_bin = host.core_binary_path()
    if not core_bin.is_file() or not os.access(core_bin, os.X_OK):
        return {"ok": False, "error": "Native keyboard-buddy-core binary is not built yet"}
    env = clean_subprocess_env(
        {
            "KB_DATA_DIR": str(paths.data_dir),
            "KB_HOME_DIR": str(paths.user.home),
            "HOME": str(paths.user.home),
        }
    )
    proc = await asyncio.create_subprocess_exec(
        str(core_bin),
        "--maintenance",
        "--data-dir",
        str(paths.data_dir),
        "--plugin-dir",
        str(host.plugin_dir),
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=env,
    )
    req_bytes = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(req_bytes), timeout=timeout_sec)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        return {"ok": False, "error": "Maintenance operation timed out"}
    text = stdout_b.decode("utf-8", errors="replace").strip()
    if text:
        last_line = text.splitlines()[-1]
        try:
            parsed = json.loads(last_line)
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            pass
    err_txt = stderr_b.decode("utf-8", errors="replace").strip()
    return {"ok": False, "error": err_txt or f"Maintenance CLI exited with {proc.returncode}"}


async def get_update_status(host: HostContext) -> dict[str, Any]:
    res = await _run_maintenance_cli(host, {"action": "updater_status"}, timeout_sec=5.0)
    if "currentVersion" not in res:
        res["currentVersion"] = PLUGIN_VERSION
    return res


async def check_for_updates(host: HostContext, force: bool = True) -> dict[str, Any]:
    async with host.lock():
        return await _run_maintenance_cli(
            host,
            {"action": "updater_check", "force": bool(force)},
            timeout_sec=30.0,
        )


async def prepare_native_install(host: HostContext) -> dict[str, Any]:
    async with host.lock():
        staged = await _run_maintenance_cli(host, {"action": "updater_stage_zip"}, timeout_sec=60.0)
        if not staged.get("ok"):
            return staged
        paths = host.paths()
        return await host.call_core_ipc(
            paths,
            {
                "action": "updater_handoff_start",
                "zipPath": str(staged.get("zipPath") or ""),
                "assetName": str(staged.get("assetName") or ""),
                "sha256": str(staged.get("sha256") or ""),
                "version": str(staged.get("version") or ""),
                "size": int(staged.get("size") or 0),
                "source": str(staged.get("source") or ""),
            },
            4.0,
        )


async def install_update(host: HostContext) -> dict[str, Any]:
    async with host.lock():
        return await _run_maintenance_cli(host, {"action": "updater_install_direct"}, timeout_sec=65.0)


async def restart_plugin_loader(host: HostContext) -> dict[str, Any]:
    st = await get_update_status(host)
    if not st.get("restartRequired"):
        return {"ok": False, "error": "No pending installed update requires restart"}

    async def _delayed_restart() -> None:
        await asyncio.sleep(0.35)
        try:
            proc = await asyncio.create_subprocess_exec(
                "systemctl",
                "restart",
                "plugin_loader.service",
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            await asyncio.wait_for(proc.wait(), timeout=10.0)
        except Exception:
            pass

    asyncio.create_task(_delayed_restart())
    return {"ok": True, "restarting": True}


async def export_diagnostics(
    host: HostContext,
    frontend_errors: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    clean_errs = [e for e in (frontend_errors or []) if isinstance(e, dict)][:20]
    return await _run_maintenance_cli(
        host,
        {"action": "diag_export", "frontendErrors": clean_errs},
        timeout_sec=10.0,
    )


async def start_diagnostic_share(
    host: HostContext,
    frontend_errors: list[dict[str, Any]] | None = None,
    locale: str = "zh-cn",
    ttl_seconds: int = 600,
    bind_local_only: bool = False,
) -> dict[str, Any]:
    paths = host.paths()
    clean_errs = [e for e in (frontend_errors or []) if isinstance(e, dict)][:20]
    try:
        ttl = max(30, min(1800, int(ttl_seconds)))
    except (TypeError, ValueError):
        ttl = 600
    return await host.call_core_ipc(
        paths,
        {
            "action": "diag_share_start",
            "pluginDir": str(host.plugin_dir),
            "frontendErrors": clean_errs,
            "locale": str(locale or "zh-cn"),
            "ttlSeconds": ttl,
            "bindLocalOnly": bool(bind_local_only),
        },
        4.0,
    )


async def stop_diagnostic_share(host: HostContext) -> dict[str, Any]:
    paths = host.paths()
    if is_ibus_socket_ready(paths.ibus_socket_file):
        res = await async_send_ibus_command(paths.ibus_socket_file, {"action": "diag_share_stop"}, 1.5)
        if res.get("ok"):
            return res
    return {"ok": True, "active": False, "url": "", "port": 0, "fileName": "", "remainingSeconds": 0}


async def get_diagnostic_share_status(host: HostContext) -> dict[str, Any]:
    paths = host.paths()
    if is_ibus_socket_ready(paths.ibus_socket_file):
        res = await async_send_ibus_command(paths.ibus_socket_file, {"action": "diag_share_status"}, 1.5)
        if res.get("ok"):
            return res
    return {"ok": True, "active": False, "url": "", "port": 0, "fileName": "", "remainingSeconds": 0}


async def get_storage_usage(host: HostContext) -> dict[str, Any]:
    return await _run_maintenance_cli(host, {"action": "storage_usage"}, timeout_sec=8.0)


async def clear_storage_category(host: HostContext, category: str = "allSafe") -> dict[str, Any]:
    async with host.lock():
        return await _run_maintenance_cli(
            host,
            {"action": "storage_clear", "category": str(category or "allSafe")},
            timeout_sec=12.0,
        )
