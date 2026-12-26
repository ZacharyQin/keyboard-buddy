"""Ephemeral LAN Phone QR Companion real-time input session RPC handlers."""
from __future__ import annotations

TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .rpc_host import HostContext

from .ibus_ipc import async_send_ibus_command, is_ibus_socket_ready


def _inactive_lan_status() -> dict[str, Any]:
    return {
        "ok": True,
        "active": False,
        "sessionId": 0,
        "url": "",
        "lanIp": "",
        "port": 0,
        "locale": "zh-cn",
        "peerConnected": False,
        "ttlSeconds": 600,
        "remainingSeconds": 0,
        "opsCount": 0,
    }


async def lan_input_start(
    host: HostContext,
    ttl_seconds: int = 600,
    locale: str = "zh-cn",
    bind_local_only: bool = False,
) -> dict[str, Any]:
    paths = host.paths()
    try:
        ttl = max(15, min(3600, int(ttl_seconds)))
    except (TypeError, ValueError):
        ttl = 600
    res = await host.call_core_ipc(
        paths,
        {
            "action": "lan_input_start",
            "ttlSeconds": ttl,
            "locale": str(locale or "zh-cn"),
            "bindLocalOnly": bool(bind_local_only),
        },
        3.0,
    )
    if not res.get("ok"):
        return {
            **_inactive_lan_status(),
            "ok": False,
            "error": str(res.get("error") or "Native core daemon is not running"),
        }
    return res


async def lan_input_stop(host: HostContext) -> dict[str, Any]:
    paths = host.paths()
    if is_ibus_socket_ready(paths.ibus_socket_file):
        res = await async_send_ibus_command(paths.ibus_socket_file, {"action": "lan_input_stop"}, 1.5)
        if res.get("ok"):
            return res
    return _inactive_lan_status()


async def lan_input_status(host: HostContext) -> dict[str, Any]:
    paths = host.paths()
    if is_ibus_socket_ready(paths.ibus_socket_file):
        res = await async_send_ibus_command(paths.ibus_socket_file, {"action": "lan_input_status"}, 1.5)
        if res.get("ok"):
            return res
    return _inactive_lan_status()
