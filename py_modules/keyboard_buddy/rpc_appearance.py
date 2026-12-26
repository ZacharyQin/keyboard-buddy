"""Appearance & keyboard wallpaper RPC handlers (zero Rime/Swipe/Voice coupling)."""
from __future__ import annotations

TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .rpc_host import HostContext

from .ibus_ipc import async_send_ibus_command
from .rpc_host import run_ephemeral_worker


async def set_appearance_config(host: HostContext, patch: dict[str, Any]) -> None:
    from .appearance import update_appearance_config

    paths = host.paths()
    update_appearance_config(paths, patch if isinstance(patch, dict) else {})
    await host.notify_core_reload(paths)


async def import_keyboard_wallpaper(host: HostContext, source_path: str) -> None:
    from .appearance import import_wallpaper

    paths = host.paths()
    await run_ephemeral_worker(import_wallpaper, paths, source_path)


async def remove_keyboard_wallpaper(host: HostContext, wallpaper_id: str) -> None:
    from .appearance import remove_wallpaper

    paths = host.paths()
    remove_wallpaper(paths, wallpaper_id)


async def get_keyboard_wallpaper_data(host: HostContext, wallpaper_id: str) -> dict[str, Any]:
    from .appearance import read_wallpaper_data

    return read_wallpaper_data(host.paths(), wallpaper_id)


async def set_trigger_watch(host: HostContext, active: bool, threshold_pct: int | None = None) -> dict[str, Any]:
    paths = host.paths()
    eff_pct = threshold_pct
    if eff_pct is None:
        from .appearance import get_appearance_state

        app = get_appearance_state(paths)
        eff_pct = int(app.get("trackpadTriggerSoftPullPct", 35))
    if await host.ensure_core_daemon(paths):
        res = await async_send_ibus_command(
            paths.ibus_socket_file,
            {"action": "set_trigger_watch", "active": bool(active), "thresholdPct": int(eff_pct)},
            1.5,
        )
        if res.get("ok"):
            return {
                "ok": True,
                "active": bool(res.get("active", False)),
                "thresholdPct": int(res.get("thresholdPct", eff_pct)),
                "device": res.get("device"),
            }
    if host.fallback_trigger is None:
        from .trigger_monitor import NeptuneTriggerMonitor

        host.fallback_trigger = NeptuneTriggerMonitor(host.emit_soft_trigger)
    return host.fallback_trigger.set_watch(bool(active), eff_pct)
