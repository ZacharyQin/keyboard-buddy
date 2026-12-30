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

    # Prune retired pre-Rust Python fallback artifacts if upgrading from an earlier build
    stale_engine = paths.ibus_dir / "engine.py"
    if stale_engine.is_file() and not stale_engine.is_symlink():
        stale_engine.unlink(missing_ok=True)
    stale_pkg = paths.ibus_dir / "py_modules"
    if stale_pkg.is_dir() and not stale_pkg.is_symlink():
        import shutil as _shutil
        _shutil.rmtree(stale_pkg, ignore_errors=True)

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
        "restartRequested": False,
        "restartAttempted": False,
        "serviceRestarted": False,
        "serviceActive": False,
        "dropinInstalled": False,
        "error": "",
    }


def reload_and_maybe_restart(paths: KBPaths, restart_service: bool = True) -> dict[str, Any]:
    dropin_installed = paths.systemd_dropin_file.is_file()
    prev_engine = ""
    if restart_service and dropin_installed:
        cur = run_as_target_user(["ibus", "engine"], paths.user, timeout=2.5)
        if cur.returncode == 0:
            cand = cur.stdout.strip()
            if cand in desired_ibus_engines(paths):
                prev_engine = cand

    dr = run_as_target_user(["systemctl", "--user", "daemon-reload"], paths.user, timeout=15.0)
    daemon_reloaded = dr.returncode == 0
    errors: list[str] = []
    if not daemon_reloaded:
        dr_msg = (dr.stderr or dr.stdout or f"exit {dr.returncode}").strip()
        errors.append(f"systemctl --user daemon-reload failed: {dr_msg}")

    restarted = False
    engine_restore_attempted = False
    engine_restored = True
    if restart_service:
        rs = run_as_target_user(
            ["systemctl", "--user", "restart", IBUS_UNIT],
            paths.user,
            timeout=20.0,
        )
        restarted = rs.returncode == 0
        if not restarted:
            rs_msg = (rs.stderr or rs.stdout or f"exit {rs.returncode}").strip()
            errors.append(f"systemctl --user restart {IBUS_UNIT} failed: {rs_msg}")
        elif prev_engine:
            engine_restore_attempted = True
            engine_restored = False
            last_eng_err = ""
            import time as _time
            _retry_waits = (0.12, 0.15, 0.20, 0.25, 0.25, 0.30, 0.30, 0.35, 0.35, 0.40, 0.40, 0.45)
            for attempt in range(len(_retry_waits) + 1):
                eng_res = run_as_target_user(["ibus", "engine", prev_engine], paths.user, timeout=3.0)
                if eng_res.returncode == 0:
                    chk = run_as_target_user(["ibus", "engine"], paths.user, timeout=2.5)
                    if chk.returncode != 0 or chk.stdout.strip() == prev_engine:
                        engine_restored = True
                        break
                    last_eng_err = f"active engine remained {chk.stdout.strip()!r}"
                else:
                    last_eng_err = (eng_res.stderr or eng_res.stdout or f"exit {eng_res.returncode}").strip()
                if attempt < len(_retry_waits):
                    _time.sleep(_retry_waits[attempt])
            if not engine_restored:
                errors.append(f"Failed to restore IBus engine {prev_engine}: {last_eng_err}")

    service_active = False
    if dropin_installed:
        act = run_as_target_user(["systemctl", "--user", "is-active", IBUS_UNIT], paths.user, timeout=5.0)
        service_active = act.returncode == 0 and act.stdout.strip() == "active"
        if not service_active and not errors:
            st_txt = (act.stdout or act.stderr or "inactive").strip()
            errors.append(f"{IBUS_UNIT} is not active ({st_txt})")

    return {
        "daemonReloaded": daemon_reloaded,
        "restartRequested": bool(restart_service),
        "restartAttempted": bool(restart_service),
        "serviceRestarted": restarted,
        "serviceActive": service_active,
        "dropinInstalled": dropin_installed,
        "previousEngine": prev_engine,
        "engineRestoreAttempted": engine_restore_attempted,
        "engineRestored": engine_restored,
        "error": "; ".join(errors),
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
        "serviceActive": res.returncode == 0 and res.stdout.strip() == "active",
        "launcherReady": paths.ibus_core_binary.is_file() or paths.ibus_launcher.is_file(),
    }


async def async_reload_and_maybe_restart(paths: KBPaths, restart_service: bool = True) -> dict[str, Any]:
    dropin_installed = paths.systemd_dropin_file.is_file()
    prev_engine = ""
    if restart_service and dropin_installed:
        rc_cur, out_cur, _ = await async_run_as_target_user(["ibus", "engine"], paths.user, timeout=2.5)
        if rc_cur == 0:
            cand = out_cur.strip()
            if cand in desired_ibus_engines(paths):
                prev_engine = cand

    rc_dr, out_dr, err_dr = await async_run_as_target_user(
        ["systemctl", "--user", "daemon-reload"],
        paths.user,
        timeout=15.0,
    )
    daemon_reloaded = rc_dr == 0
    errors: list[str] = []
    if not daemon_reloaded:
        dr_msg = (err_dr or out_dr or f"exit {rc_dr}").strip()
        errors.append(f"systemctl --user daemon-reload failed: {dr_msg}")

    restarted = False
    engine_restore_attempted = False
    engine_restored = True
    if restart_service:
        rc_rs, out_rs, err_rs = await async_run_as_target_user(
            ["systemctl", "--user", "restart", IBUS_UNIT],
            paths.user,
            timeout=20.0,
        )
        restarted = rc_rs == 0
        if not restarted:
            rs_msg = (err_rs or out_rs or f"exit {rc_rs}").strip()
            errors.append(f"systemctl --user restart {IBUS_UNIT} failed: {rs_msg}")
        elif prev_engine:
            engine_restore_attempted = True
            engine_restored = False
            last_eng_err = ""
            import asyncio as _asyncio
            _retry_waits = (0.12, 0.15, 0.20, 0.25, 0.25, 0.30, 0.30, 0.35, 0.35, 0.40, 0.40, 0.45)
            for attempt in range(len(_retry_waits) + 1):
                rc_eng, out_eng, err_eng = await async_run_as_target_user(
                    ["ibus", "engine", prev_engine],
                    paths.user,
                    timeout=3.0,
                )
                if rc_eng == 0:
                    rc_chk, out_chk, _ = await async_run_as_target_user(["ibus", "engine"], paths.user, timeout=2.5)
                    if rc_chk != 0 or out_chk.strip() == prev_engine:
                        engine_restored = True
                        break
                    last_eng_err = f"active engine remained {out_chk.strip()!r}"
                else:
                    last_eng_err = (err_eng or out_eng or f"exit {rc_eng}").strip()
                if attempt < len(_retry_waits):
                    await _asyncio.sleep(_retry_waits[attempt])
            if not engine_restored:
                errors.append(f"Failed to restore IBus engine {prev_engine}: {last_eng_err}")

    service_active = False
    if dropin_installed:
        rc_act, out_act, err_act = await async_run_as_target_user(
            ["systemctl", "--user", "is-active", IBUS_UNIT],
            paths.user,
            timeout=5.0,
        )
        service_active = rc_act == 0 and out_act.strip() == "active"
        if not service_active and not errors:
            st_txt = (out_act or err_act or "inactive").strip()
            errors.append(f"{IBUS_UNIT} is not active ({st_txt})")

    return {
        "daemonReloaded": daemon_reloaded,
        "restartRequested": bool(restart_service),
        "restartAttempted": bool(restart_service),
        "serviceRestarted": restarted,
        "serviceActive": service_active,
        "dropinInstalled": dropin_installed,
        "previousEngine": prev_engine,
        "engineRestoreAttempted": engine_restore_attempted,
        "engineRestored": engine_restored,
        "error": "; ".join(errors),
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
            st = await async_query_ibus_status(paths)
            svc_active = bool(st.get("serviceActive", False))
            if not svc_active:
                return await async_reload_and_maybe_restart(paths, restart_service=True)
            return {
                "daemonReloaded": True,
                "restartRequested": False,
                "restartAttempted": False,
                "serviceRestarted": False,
                "serviceActive": True,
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
        "restartRequested": False,
        "restartAttempted": False,
        "serviceRestarted": False,
        "serviceActive": False,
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
