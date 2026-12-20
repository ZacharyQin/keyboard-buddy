"""Manage user-space IBus component deployment and ibus-gamescope systemd drop-in."""
from __future__ import annotations

from pathlib import Path
import shutil
from typing import Any

from .paths import KBPaths, ensure_owned_by_target_user, run_as_target_user
from .version import __version__


IBUS_UNIT = "ibus-gamescope.service"


def render_dropin_content(component_dir: Path) -> str:
    return (
        "[Service]\n"
        f"Environment=IBUS_COMPONENT_PATH={component_dir}:/usr/share/ibus/component\n"
        "ExecStartPre=-/usr/bin/rm -f %h/.cache/ibus/bus/registry\n"
    )


def sync_ibus_assets(plugin_dir: Path, paths: KBPaths, version: str = __version__) -> None:
    """Copy launcher, engine, and thin support package into ~/.local/share/keyboard-buddy/ibus."""
    paths.ibus_component_dir.mkdir(parents=True, exist_ok=True)
    pkg_dst = paths.ibus_dir / "py_modules" / "keyboard_buddy"
    pkg_dst.mkdir(parents=True, exist_ok=True)

    if (plugin_dir / "ibus" / "launcher.py").resolve() != paths.ibus_launcher.resolve(): shutil.copy2(plugin_dir / "ibus" / "launcher.py", paths.ibus_launcher)
    paths.ibus_launcher.chmod(0o755)
    if (plugin_dir / "ibus" / "engine.py").resolve() != paths.ibus_engine.resolve(): shutil.copy2(plugin_dir / "ibus" / "engine.py", paths.ibus_engine)
    paths.ibus_engine.chmod(0o755)

    pkg_src = plugin_dir / "py_modules" / "keyboard_buddy"
    for mod in ("__init__.py", "paths.py", "version.py", "rime_api.py", "ibus_ipc.py"):
        if (pkg_src / mod).resolve() != (pkg_dst / mod).resolve():
            shutil.copy2(pkg_src / mod, pkg_dst / mod)

    tpl = (plugin_dir / "ibus" / "component.xml.in").read_text(encoding="utf-8")
    rendered = (
        tpl.replace("@LAUNCHER_PATH@", str(paths.ibus_launcher))
        .replace("@VERSION@", version)
    )
    paths.ibus_component_xml.write_text(rendered, encoding="utf-8")
    ensure_owned_by_target_user(paths.data_dir, paths.user)


def install_dropin(paths: KBPaths, restart_service: bool = True) -> dict[str, Any]:
    paths.systemd_dropin_dir.mkdir(parents=True, exist_ok=True)
    paths.systemd_dropin_file.write_text(
        render_dropin_content(paths.ibus_component_dir),
        encoding="utf-8",
    )
    ensure_owned_by_target_user(paths.systemd_dropin_dir, paths.user)
    if paths.ibus_registry_cache.exists():
        try:
            paths.ibus_registry_cache.unlink()
        except OSError:
            pass
    return reload_and_maybe_restart(paths, restart_service=restart_service)


def remove_dropin(paths: KBPaths, restart_service: bool = True) -> dict[str, Any]:
    if paths.systemd_dropin_file.exists():
        paths.systemd_dropin_file.unlink()
    if paths.systemd_dropin_dir.is_dir() and not any(paths.systemd_dropin_dir.iterdir()):
        paths.systemd_dropin_dir.rmdir()
    if paths.ibus_registry_cache.exists():
        try:
            paths.ibus_registry_cache.unlink()
        except OSError:
            pass
    return reload_and_maybe_restart(paths, restart_service=restart_service)


def reload_and_maybe_restart(paths: KBPaths, restart_service: bool = True) -> dict[str, Any]:
    dr = run_as_target_user(["systemctl", "--user", "daemon-reload"], paths.user, timeout=15.0)
    restarted = False
    err = ""
    if restart_service:
        rs = run_as_target_user(
            ["systemctl", "--user", "restart", IBUS_UNIT],
            paths.user,
            timeout=20.0,
        )
        restarted = rs.returncode == 0
        if rs.returncode != 0:
            err = (rs.stderr or rs.stdout).strip()
    return {
        "daemonReloaded": dr.returncode == 0,
        "serviceRestarted": restarted,
        "dropinInstalled": paths.systemd_dropin_file.is_file(),
        "error": err,
    }


def query_ibus_status(paths: KBPaths) -> dict[str, Any]:
    dropin = paths.systemd_dropin_file.is_file()
    res = run_as_target_user(
        ["systemctl", "--user", "is-active", IBUS_UNIT],
        paths.user,
        timeout=5.0,
    )
    return {
        "dropinInstalled": dropin,
        "serviceActive": res.stdout.strip() == "active",
        "launcherReady": paths.ibus_launcher.is_file(),
    }
