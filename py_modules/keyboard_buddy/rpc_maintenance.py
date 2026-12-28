"""Plugin OTA self-updater, zero-input-content privacy diagnostics, and storage cleanup RPCs."""
from __future__ import annotations

import asyncio
import errno
import json
import os
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .rpc_host import HostContext

from .ibus_ipc import async_send_ibus_command, is_ibus_socket_file
from .paths import build_target_user_subprocess_env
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
    env, priv_kwargs = build_target_user_subprocess_env(paths)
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
        **priv_kwargs,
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


async def prepare_native_install(host: HostContext, start_handoff: bool = True) -> dict[str, Any]:
    async with host.lock():
        staged = await _run_maintenance_cli(host, {"action": "updater_stage_zip"}, timeout_sec=60.0)
        if not staged.get("ok"):
            return staged
        local_zip = str(staged.get("localZipDisplayPath") or "").strip()
        zip_verified = bool(staged.get("zipVerified", True))
        zip_saved = bool(staged.get("zipSaved", bool(local_zip))) and bool(local_zip)
        save_err = str(staged.get("localZipSaveError") or "").strip()
        rel_url = str(staged.get("releaseUrl") or "").strip()
        version = str(staged.get("version") or "").strip()

        if not start_handoff:
            return {
                "ok": True,
                "zipVerified": zip_verified,
                "zipSaved": zip_saved,
                "handoffStarted": False,
                "localZipDisplayPath": local_zip if zip_saved else "",
                "localZipSaveError": save_err,
                "releaseUrl": rel_url,
                "version": version,
                "sha256": str(staged.get("sha256") or ""),
                "size": int(staged.get("size") or 0),
                "source": str(staged.get("source") or ""),
            }

        paths = host.paths()
        handoff = await host.call_core_ipc(
            paths,
            {
                "action": "updater_handoff_start",
                "zipPath": str(staged.get("zipPath") or ""),
                "assetName": str(staged.get("assetName") or ""),
                "sha256": str(staged.get("sha256") or ""),
                "version": version,
                "size": int(staged.get("size") or 0),
                "source": str(staged.get("source") or ""),
                "localZipDisplayPath": local_zip if zip_saved else "",
                "releaseUrl": rel_url,
            },
            4.0,
        )
        handoff["zipVerified"] = zip_verified
        handoff["zipSaved"] = zip_saved
        handoff["handoffStarted"] = bool(handoff.get("ok") and handoff.get("url"))
        handoff["localZipDisplayPath"] = local_zip if zip_saved else ""
        if save_err:
            handoff["localZipSaveError"] = save_err
        if rel_url and not handoff.get("releaseUrl"):
            handoff["releaseUrl"] = rel_url
        if version and not handoff.get("version"):
            handoff["version"] = version
        return handoff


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
    frontend_probe: dict[str, Any] | None = None,
) -> dict[str, Any]:
    clean_errs = [e for e in (frontend_errors or []) if isinstance(e, dict)][:20]
    req: dict[str, Any] = {"action": "diag_export", "frontendErrors": clean_errs}
    if isinstance(frontend_probe, dict):
        req["frontendProbe"] = frontend_probe
    return await _run_maintenance_cli(host, req, timeout_sec=12.0)


async def start_diagnostic_share(
    host: HostContext,
    frontend_errors: list[dict[str, Any]] | None = None,
    locale: str = "zh-cn",
    ttl_seconds: int = 600,
    bind_local_only: bool = False,
    frontend_probe: dict[str, Any] | None = None,
) -> dict[str, Any]:
    paths = host.paths()
    clean_errs = [e for e in (frontend_errors or []) if isinstance(e, dict)][:20]
    try:
        ttl = max(30, min(1800, int(ttl_seconds)))
    except (TypeError, ValueError):
        ttl = 600
    req: dict[str, Any] = {
        "action": "diag_share_start",
        "pluginDir": str(host.plugin_dir),
        "frontendErrors": clean_errs,
        "locale": str(locale or "zh-cn"),
        "ttlSeconds": ttl,
        "bindLocalOnly": bool(bind_local_only),
    }
    if isinstance(frontend_probe, dict):
        req["frontendProbe"] = frontend_probe
    return await host.call_core_ipc(paths, req, 8.0)


async def stop_diagnostic_share(host: HostContext) -> dict[str, Any]:
    paths = host.paths()
    sock = paths.ibus_socket_file
    if not sock.exists():
        return {
            "ok": True,
            "active": False,
            "stopping": False,
            "status": "stopped",
            "url": "",
            "port": 0,
            "fileName": "",
            "remainingSeconds": 0,
        }
    if not is_ibus_socket_file(sock):
        return {
            "ok": False,
            "active": False,
            "stopping": False,
            "status": "unreachable",
            "error": "Core daemon IPC path is not a Unix socket",
            "url": "",
            "port": 0,
            "fileName": "",
            "remainingSeconds": 0,
        }
    res = await async_send_ibus_command(sock, {"action": "diag_share_stop"}, 2.5)
    if res.get("ok") is True:
        stopping = bool(res.get("stopping", False))
        res.setdefault("stopping", stopping)
        res.setdefault("status", "stopping" if stopping else "stopped")
        return res
    return {
        "ok": False,
        "active": bool(res.get("active", False)),
        "stopping": False,
        "status": "timeout" if res.get("timedOut") else "unreachable",
        "transportError": bool(res.get("transportError", False)),
        "error": str(res.get("error") or "Failed to reach core daemon to stop diagnostic share"),
        "url": "",
        "port": 0,
        "fileName": "",
        "remainingSeconds": 0,
    }


async def get_diagnostic_share_status(host: HostContext) -> dict[str, Any]:
    paths = host.paths()
    sock = paths.ibus_socket_file
    if not sock.exists():
        return {
            "ok": True,
            "active": False,
            "stopping": False,
            "status": "stopped",
            "url": "",
            "port": 0,
            "fileName": "",
            "remainingSeconds": 0,
        }
    if not is_ibus_socket_file(sock):
        return {
            "ok": False,
            "active": False,
            "stopping": False,
            "status": "unreachable",
            "error": "Core daemon IPC path is not a Unix socket",
            "url": "",
            "port": 0,
            "fileName": "",
            "remainingSeconds": 0,
        }
    res = await async_send_ibus_command(sock, {"action": "diag_share_status"}, 1.8)
    if res.get("ok") is True:
        return res
    if res.get("errno") == errno.ENOENT and not sock.exists():
        return {
            "ok": True,
            "active": False,
            "starting": False,
            "stopping": False,
            "status": "stopped",
            "url": "",
            "port": 0,
            "fileName": "",
            "remainingSeconds": 0,
        }
    return {
        "ok": False,
        "active": False,
        "starting": False,
        "stopping": False,
        "status": "timeout" if res.get("timedOut") else "unreachable",
        "transportError": bool(res.get("transportError", False)),
        "error": str(res.get("error") or "Failed to query diagnostic share status"),
        "url": "",
        "port": 0,
        "fileName": "",
        "remainingSeconds": 0,
    }


async def get_storage_usage(host: HostContext) -> dict[str, Any]:
    return await _run_maintenance_cli(host, {"action": "storage_usage"}, timeout_sec=8.0)


async def clear_storage_category(host: HostContext, category: str = "allSafe") -> dict[str, Any]:
    async with host.lock():
        return await _run_maintenance_cli(
            host,
            {"action": "storage_clear", "category": str(category or "allSafe")},
            timeout_sec=12.0,
        )
