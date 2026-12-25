"""Manage user-space IBus component deployment and ibus-gamescope systemd drop-in."""
from __future__ import annotations

import os

from pathlib import Path
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Sequence

from .paths import KBPaths, async_run_as_target_user, ensure_owned_by_target_user, load_state, run_as_target_user
from .version import __version__


IBUS_UNIT = "ibus-gamescope.service"

_PINYIN_ENGINE_XML = """    <engine>
      <name>pinyin</name>
      <language>zh</language>
      <license>BSD-3-Clause</license>
      <author>ZacharyQin</author>
      <icon></icon>
      <layout>default</layout>
      <longname>Keyboard Buddy (Rime)</longname>
      <description>Rime-powered Chinese Pinyin and Swipe for SteamOS</description>
      <rank>99</rank>
      <symbol>拼</symbol>
    </engine>"""

_ENGLISH_ENGINE_XML = """    <engine>
      <name>xkb:us::eng</name>
      <language>en</language>
      <license>BSD-3-Clause</license>
      <author>ZacharyQin</author>
      <icon>ibus-keyboard</icon>
      <layout>us</layout>
      <longname>English (US)</longname>
      <description>Keyboard Buddy English (US) with Native QuickPath Swipe</description>
      <rank>99</rank>
      <symbol>EN</symbol>
    </engine>"""

_SYNCED_MODULES: tuple[str, ...] = (
    "__init__.py",
    "paths.py",
    "version.py",
    "rime_api.py",
    "ibus_ipc.py",
    "runtime.py",
    "bundles.py",
    "swipe_lexicon.py",
    "swipe_decoder.py",
    "swipe_trace_recorder.py",
)


def desired_ibus_engines(paths: KBPaths, state: dict[str, Any] | None = None) -> tuple[str, ...]:
    """Return the exact IBus engine names that Keyboard Buddy should currently claim."""
    st = state if state is not None else load_state(paths)
    rime_ready = (
        bool(st.get("enabled", False))
        and paths.librime_so.is_file()
        and (paths.rime_user_dir / "build" / "default.yaml").is_file()
    )
    enabled_bundles = {str(item) for item in (st.get("enabledBundles") or []) if isinstance(item, str)}
    en_ready = (
        bool(st.get("swipeEnabled", False))
        and ("swipe-en-lexicon" in enabled_bundles)
        and (paths.bundles_dir / "swipe-en-lexicon" / "en.json").is_file()
    )
    engines: list[str] = []
    if rime_ready:
        engines.append("pinyin")
    if en_ready:
        engines.append("xkb:us::eng")
    return tuple(engines)


def render_engines_xml(engine_names: Sequence[str]) -> str:
    names = tuple(engine_names) if engine_names else ("pinyin",)
    blocks: list[str] = []
    for name in names:
        if name == "pinyin":
            blocks.append(_PINYIN_ENGINE_XML)
        elif name == "xkb:us::eng":
            blocks.append(_ENGLISH_ENGINE_XML)
    if not blocks:
        blocks.append(_PINYIN_ENGINE_XML)
    return "\n".join(blocks)


def render_dropin_content(component_dir: Path) -> str:
    return (
        "[Service]\n"
        f"Environment=IBUS_COMPONENT_PATH={component_dir}:/usr/share/ibus/component\n"
        "ExecStartPre=-/usr/bin/rm -f %h/.cache/ibus/bus/registry %t/keyboard-buddy/ibus.sock\n"
    )


def _copy_file_track_change(src: Path, dst: Path) -> bool:
    if src.resolve() == dst.resolve():
        return False
    src_size = src.stat().st_size
    if dst.is_file() and not dst.is_symlink() and dst.stat().st_size == src_size:
        same = True
        with src.open("rb") as f1, dst.open("rb") as f2:
            while True:
                b1 = f1.read(32768)
                b2 = f2.read(32768)
                if b1 != b2:
                    same = False
                    break
                if not b1:
                    break
        if same:
            return False
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp_dst = dst.parent / f".{dst.name}.tmp.{os.getpid()}"
    try:
        with src.open("rb") as fsrc, tmp_dst.open("wb") as fdst:
            while True:
                chunk = fsrc.read(32768)
                if not chunk:
                    break
                fdst.write(chunk)
        os.replace(tmp_dst, dst)
    finally:
        if tmp_dst.exists():
            tmp_dst.unlink()
    return True


def _sync_ibus_assets_with_diff(
    plugin_dir: Path,
    paths: KBPaths,
    version: str = __version__,
    engine_names: Sequence[str] | None = None,
) -> tuple[str, bool]:
    paths.ibus_component_dir.mkdir(parents=True, exist_ok=True)
    pkg_dst = paths.ibus_dir / "py_modules" / "keyboard_buddy"
    pkg_dst.mkdir(parents=True, exist_ok=True)

    changed = False
    core_bin_src = plugin_dir / "bin" / "keyboard-buddy-core"
    if not core_bin_src.is_file():
        core_bin_src = plugin_dir / "ibus" / "keyboard-buddy-core"
    exec_target = paths.ibus_launcher
    if core_bin_src.is_file():
        if _copy_file_track_change(core_bin_src, paths.ibus_core_binary):
            changed = True
        paths.ibus_core_binary.chmod(0o755)
        exec_target = paths.ibus_core_binary

    if _copy_file_track_change(plugin_dir / "ibus" / "launcher.py", paths.ibus_launcher):
        changed = True
    paths.ibus_launcher.chmod(0o755)
    if (plugin_dir / "ibus" / "engine.py").is_file():
        if _copy_file_track_change(plugin_dir / "ibus" / "engine.py", paths.ibus_engine):
            changed = True
        paths.ibus_engine.chmod(0o755)

    pkg_src = plugin_dir / "py_modules" / "keyboard_buddy"
    for mod in _SYNCED_MODULES:
        src_file = pkg_src / mod
        dst_file = pkg_dst / mod
        if src_file.is_file() and _copy_file_track_change(src_file, dst_file):
            changed = True

    active_names = tuple(engine_names) if engine_names is not None else desired_ibus_engines(paths)
    tpl = (plugin_dir / "ibus" / "component.xml.in").read_text(encoding="utf-8")
    rendered = (
        tpl.replace("@LAUNCHER_PATH@", str(exec_target))
        .replace("@VERSION@", version)
        .replace("@ENGINES_XML@", render_engines_xml(active_names))
    )
    old_xml = paths.ibus_component_xml.read_text(encoding="utf-8") if paths.ibus_component_xml.is_file() else ""
    if old_xml != rendered:
        changed = True
    paths.ibus_component_xml.write_text(rendered, encoding="utf-8")
    ensure_owned_by_target_user(paths.data_dir, paths.user)
    return rendered, changed


def sync_ibus_assets(
    plugin_dir: Path,
    paths: KBPaths,
    version: str = __version__,
    engine_names: Sequence[str] | None = None,
) -> str:
    """Copy launcher, engine, and thin support package into ~/.local/share/keyboard-buddy/ibus."""
    rendered, _changed = _sync_ibus_assets_with_diff(plugin_dir, paths, version=version, engine_names=engine_names)
    return rendered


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
    return reload_and_maybe_restart(paths, restart_service=True)


def reconcile_ibus_deployment(
    plugin_dir: Path,
    paths: KBPaths,
    force_restart: bool = False,
) -> dict[str, Any]:
    """Ensure keyboard-buddy.xml and ibus-gamescope drop-in match current Rime + Swipe state."""
    engines = desired_ibus_engines(paths)
    _new_xml, assets_changed = _sync_ibus_assets_with_diff(plugin_dir, paths, engine_names=engines)
    dropin_present = paths.systemd_dropin_file.is_file()

    if engines:
        should_restart = force_restart or assets_changed or (not dropin_present)
        return install_dropin(paths, restart_service=should_restart)
    if dropin_present:
        return remove_dropin(paths, restart_service=True)
    return {
        "daemonReloaded": True,
        "serviceRestarted": False,
        "dropinInstalled": False,
        "error": "",
    }


def reload_and_maybe_restart(paths: KBPaths, restart_service: bool = True) -> dict[str, Any]:
    prev_engine = ""
    if restart_service and paths.systemd_dropin_file.is_file():
        cur = run_as_target_user(["ibus", "engine"], paths.user, timeout=2.5)
        if cur.returncode == 0:
            cand = cur.stdout.strip()
            if cand in desired_ibus_engines(paths):
                prev_engine = cand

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
        elif prev_engine:
            run_as_target_user(["ibus", "engine", prev_engine], paths.user, timeout=3.0)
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
        "launcherReady": paths.ibus_core_binary.is_file() or paths.ibus_launcher.is_file(),
    }


async def async_reload_and_maybe_restart(paths: KBPaths, restart_service: bool = True) -> dict[str, Any]:
    prev_engine = ""
    if restart_service and paths.systemd_dropin_file.is_file():
        rc_cur, out_cur, _ = await async_run_as_target_user(["ibus", "engine"], paths.user, timeout=2.5)
        if rc_cur == 0:
            cand = out_cur.strip()
            if cand in desired_ibus_engines(paths):
                prev_engine = cand

    rc_dr, _, _ = await async_run_as_target_user(["systemctl", "--user", "daemon-reload"], paths.user, timeout=15.0)
    restarted = False
    err = ""
    if restart_service:
        rc_rs, out_rs, err_rs = await async_run_as_target_user(
            ["systemctl", "--user", "restart", IBUS_UNIT],
            paths.user,
            timeout=20.0,
        )
        restarted = rc_rs == 0
        if rc_rs != 0:
            err = (err_rs or out_rs).strip()
        elif prev_engine:
            await async_run_as_target_user(["ibus", "engine", prev_engine], paths.user, timeout=3.0)
    return {
        "daemonReloaded": rc_dr == 0,
        "serviceRestarted": restarted,
        "dropinInstalled": paths.systemd_dropin_file.is_file(),
        "error": err,
    }


async def async_reconcile_ibus_deployment(
    plugin_dir: Path,
    paths: KBPaths,
    force_restart: bool = False,
) -> dict[str, Any]:
    engines = desired_ibus_engines(paths)
    _new_xml, assets_changed = _sync_ibus_assets_with_diff(plugin_dir, paths, engine_names=engines)
    dropin_present = paths.systemd_dropin_file.is_file()

    if engines:
        expected_dropin = render_dropin_content(paths.ibus_component_dir)
        old_dropin = paths.systemd_dropin_file.read_text(encoding="utf-8") if dropin_present else ""
        dropin_changed = old_dropin != expected_dropin
        if dropin_changed:
            paths.systemd_dropin_dir.mkdir(parents=True, exist_ok=True)
            paths.systemd_dropin_file.write_text(expected_dropin, encoding="utf-8")
            ensure_owned_by_target_user(paths.systemd_dropin_dir, paths.user)
            if paths.ibus_registry_cache.exists():
                try:
                    paths.ibus_registry_cache.unlink()
                except OSError:
                    pass
        should_restart = force_restart or assets_changed or dropin_changed or (not dropin_present)
        if not should_restart:
            return {
                "daemonReloaded": True,
                "serviceRestarted": False,
                "dropinInstalled": True,
                "error": "",
            }
        return await async_reload_and_maybe_restart(paths, restart_service=True)

    if dropin_present:
        paths.systemd_dropin_file.unlink()
        if paths.systemd_dropin_dir.is_dir() and not any(paths.systemd_dropin_dir.iterdir()):
            paths.systemd_dropin_dir.rmdir()
        if paths.ibus_registry_cache.exists():
            try:
                paths.ibus_registry_cache.unlink()
            except OSError:
                pass
        return await async_reload_and_maybe_restart(paths, restart_service=True)

    return {
        "daemonReloaded": True,
        "serviceRestarted": False,
        "dropinInstalled": False,
        "error": "",
    }


async def async_query_ibus_status(paths: KBPaths) -> dict[str, Any]:
    dropin = paths.systemd_dropin_file.is_file()
    rc, out, _ = await async_run_as_target_user(
        ["systemctl", "--user", "is-active", IBUS_UNIT],
        paths.user,
        timeout=5.0,
    )
    return {
        "dropinInstalled": dropin,
        "serviceActive": rc == 0 and out.strip() == "active",
        "launcherReady": paths.ibus_core_binary.is_file() or paths.ibus_launcher.is_file(),
    }
