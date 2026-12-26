"""Voice dictation (offline 5-stage & online ASR) RPC handlers."""
from __future__ import annotations

import json
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .paths import KBPaths
    from .rpc_host import HostContext

from .feature_gates import is_voice_engine_ready
from .ibus_ipc import async_send_ibus_command, is_ibus_socket_ready
from .paths import atomic_write_json, load_state, save_state

_VALID_VOICE_MODES = ("local", "online")
_VALID_VOICE_HOLD_KEYS = ("SwitchKeys_Layout", "SwitchKeys_Steam", "off")
_VALID_VOICE_SHORTCUTS = ("both", "l1_r1", "r3", "off")


def _mask_api_key(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    if len(s) <= 6:
        return "••••••"
    return f"{s[:3]}••••{s[-4:]}"


def _read_voice_secret_preview(paths: KBPaths) -> tuple[bool, str]:
    sf = paths.voice_secret_file
    if not sf.is_file() or sf.is_symlink():
        return False, ""
    try:
        obj = json.loads(sf.read_text(encoding="utf-8"))
        key = str(obj.get("apiKey") or "").strip() if isinstance(obj, dict) else ""
        return bool(key), _mask_api_key(key)
    except Exception:
        return False, ""


def _fast_voice_dev_stats(paths: KBPaths) -> tuple[int, int]:
    vdir = paths.voice_dev_traces_dir
    if not vdir.is_dir() or vdir.is_symlink():
        return 0, 0
    count = 0
    total_bytes = 0
    try:
        for ent in vdir.iterdir():
            if ent.is_file() and not ent.is_symlink():
                total_bytes += ent.stat().st_size
                if ent.suffix == ".wav":
                    count += 1
    except OSError:
        return 0, 0
    return count, total_bytes


def normalize_voice_state(paths: KBPaths, state: dict[str, Any]) -> dict[str, Any]:
    raw = state.get("voice")
    v = raw if isinstance(raw, dict) else {}
    raw_provider = str(v.get("provider") or "openai_compat").strip()
    provider = "elevenlabs" if raw_provider == "elevenlabs" else "openai_compat"
    if provider == "elevenlabs":
        def_url, def_model = "https://api.elevenlabs.io/v1", "scribe_v2"
    else:
        def_url, def_model = "https://api.openai.com/v1", "gpt-4o-mini-transcribe"

    base_url = str(v.get("baseUrl") or "").strip() or def_url
    model = str(v.get("model") or "").strip() or def_model
    language = str(v.get("language") or "").strip()[:16]
    hold_key = str(v.get("holdKey") or "SwitchKeys_Layout").strip()
    if hold_key not in _VALID_VOICE_HOLD_KEYS:
        hold_key = "SwitchKeys_Layout"
    shortcut = str(v.get("physicalShortcut") or "both").strip()
    if shortcut not in _VALID_VOICE_SHORTCUTS:
        shortcut = "both"

    try:
        raw_opacity = int(v.get("waveformOpacityPct", 38))
    except (TypeError, ValueError):
        raw_opacity = 38
    waveform_opacity_pct = max(10, min(100, raw_opacity))

    try:
        raw_scale = int(v.get("waveformScalePct", 100))
    except (TypeError, ValueError):
        raw_scale = 100
    waveform_scale_pct = max(40, min(200, raw_scale))

    raw_color = str(v.get("waveformColor") or "theme").strip().lower()
    if raw_color != "theme" and not (len(raw_color) == 7 and raw_color.startswith("#") and all(c in "0123456789abcdef" for c in raw_color[1:])):
        waveform_color = "theme"
    else:
        waveform_color = raw_color

    from .bundles import is_voice_offline_bundle_ready

    has_key, preview = _read_voice_secret_preview(paths)
    rec_count, rec_bytes = _fast_voice_dev_stats(paths)
    offline_installed = is_voice_offline_bundle_ready(paths.bundles_dir / "voice-zh-offline")
    raw_mode = str(v.get("mode") or "").strip()
    if raw_mode in _VALID_VOICE_MODES:
        mode = raw_mode
    elif offline_installed:
        mode = "local"
    elif has_key:
        mode = "online"
    else:
        mode = "local"
    ready = is_voice_engine_ready(mode, offline_installed, has_key, base_url)
    return {
        "enabled": bool(v.get("enabled", True)),
        "ready": ready,
        "mode": mode,
        "offlineInstalled": offline_installed,
        "provider": provider,
        "baseUrl": base_url,
        "model": model,
        "language": language,
        "holdKey": hold_key,
        "physicalShortcut": shortcut,
        "waveformEnabled": bool(v.get("waveformEnabled", True)),
        "waveformOpacityPct": waveform_opacity_pct,
        "waveformScalePct": waveform_scale_pct,
        "waveformColor": waveform_color,
        "hasApiKey": has_key,
        "apiKeyPreview": preview,
        "devRecordingEnabled": bool(v.get("devRecordingEnabled", False)),
        "devRecordingCount": rec_count,
        "devRecordingBytes": rec_bytes,
        "devRecordingDir": str(paths.voice_dev_traces_dir),
    }


async def set_voice_config(host: HostContext, patch: dict[str, Any]) -> None:
    paths = host.paths()
    p = patch if isinstance(patch, dict) else {}
    st = load_state(paths)
    cur = st.get("voice") if isinstance(st.get("voice"), dict) else {}
    merged = dict(cur)

    if "mode" in p and p["mode"] is not None:
        req_mode = str(p["mode"]).strip()
        if req_mode in _VALID_VOICE_MODES:
            merged["mode"] = req_mode

    prev_raw = str(merged.get("provider") or "openai_compat").strip()
    prev_provider = "elevenlabs" if prev_raw == "elevenlabs" else "openai_compat"
    if "provider" in p and p["provider"] is not None:
        req_p = str(p["provider"]).strip()
        if req_p in ("openai_compat", "elevenlabs", "gateway_compat"):
            next_provider = "elevenlabs" if req_p == "elevenlabs" else "openai_compat"
            merged["provider"] = next_provider
            if next_provider != prev_provider:
                if "baseUrl" not in p:
                    merged["baseUrl"] = ""
                if "model" not in p:
                    merged["model"] = ""

    for bool_k in ("enabled", "waveformEnabled", "devRecordingEnabled"):
        if bool_k in p:
            merged[bool_k] = bool(p[bool_k])
    merged.pop("spaceCursorEnabled", None)
    for str_k in ("baseUrl", "model", "language"):
        if str_k in p and p[str_k] is not None:
            merged[str_k] = str(p[str_k]).strip()[:512]
    if "holdKey" in p and str(p["holdKey"]).strip() in _VALID_VOICE_HOLD_KEYS:
        merged["holdKey"] = str(p["holdKey"]).strip()
    if "physicalShortcut" in p and str(p["physicalShortcut"]).strip() in _VALID_VOICE_SHORTCUTS:
        merged["physicalShortcut"] = str(p["physicalShortcut"]).strip()
    if "waveformOpacityPct" in p and p["waveformOpacityPct"] is not None:
        try:
            merged["waveformOpacityPct"] = max(10, min(100, int(p["waveformOpacityPct"])))
        except (TypeError, ValueError):
            pass
    if "waveformScalePct" in p and p["waveformScalePct"] is not None:
        try:
            merged["waveformScalePct"] = max(40, min(200, int(p["waveformScalePct"])))
        except (TypeError, ValueError):
            pass
    if "waveformColor" in p and p["waveformColor"] is not None:
        rc = str(p["waveformColor"]).strip().lower()
        if rc == "theme" or (len(rc) == 7 and rc.startswith("#") and all(c in "0123456789abcdef" for c in rc[1:])):
            merged["waveformColor"] = rc

    if "apiKey" in p and p["apiKey"] is not None:
        raw_key = str(p["apiKey"]).strip()
        atomic_write_json(paths.voice_secret_file, {"apiKey": raw_key}, paths.user, mode=0o600)

    if "enabled" in p and bool(p["enabled"]) and set(p.keys()) == {"enabled"}:
        cand = normalize_voice_state(paths, {**st, "voice": merged})
        if not cand.get("ready"):
            raise ValueError("请先下载本地离线语音包或配置在线识别服务")

    updates: dict[str, Any] = {"voice": merged}
    if "spaceCursorEnabled" in p:
        cur_c = st.get("cursor") if isinstance(st.get("cursor"), dict) else {}
        updates["cursor"] = {**cur_c, "spaceCursorEnabled": bool(p["spaceCursorEnabled"])}
    save_state(paths, updates)
    await host.notify_core_reload(paths)


async def test_voice_connection(host: HostContext, override: dict[str, Any] | None = None) -> dict[str, Any]:
    paths = host.paths()
    cmd: dict[str, Any] = {"action": "voice_test"}
    if isinstance(override, dict) and override:
        cmd["override"] = override
    res = await host.call_core_ipc(paths, cmd, 15.0)
    if not res.get("ok") and "status" not in res:
        return {"ok": False, "status": 0, "latencyMs": 0, "message": str(res.get("error") or "Native core daemon is not running"), "models": []}
    return res


async def list_voice_models(host: HostContext, override: dict[str, Any] | None = None) -> dict[str, Any]:
    paths = host.paths()
    cmd: dict[str, Any] = {"action": "voice_models"}
    if isinstance(override, dict) and override:
        cmd["override"] = override
    res = await host.call_core_ipc(paths, cmd, 9.0)
    if not res.get("ok") and "status" not in res:
        return {"ok": False, "status": 0, "latencyMs": 0, "message": str(res.get("error") or "Native core daemon is not running"), "models": []}
    return res


async def voice_start(
    host: HostContext,
    source: str = "osk",
    sensitive: bool = False,
    input_context: str = "prose",
) -> dict[str, Any]:
    paths = host.paths()
    if bool(sensitive):
        return {"ok": False, "error": "Voice dictation disabled in sensitive fields"}
    ctx = str(input_context or "prose").strip().lower()
    if ctx not in ("prose", "search", "literal", "browser"):
        ctx = "prose"
    return await host.call_core_ipc(
        paths,
        {
            "action": "voice_start",
            "source": str(source or "osk"),
            "sensitive": bool(sensitive),
            "inputContext": ctx,
        },
        2.0,
    )


async def voice_stop(host: HostContext) -> dict[str, Any]:
    paths = host.paths()
    if is_ibus_socket_ready(paths.ibus_socket_file):
        return await host.call_core_ipc(paths, {"action": "voice_stop"}, 2.0)
    return {"ok": False, "error": "Native core daemon is not running"}


async def clear_voice_recordings(host: HostContext) -> None:
    import shutil

    paths = host.paths()
    cleared_via_ipc = False
    if is_ibus_socket_ready(paths.ibus_socket_file):
        res = await async_send_ibus_command(paths.ibus_socket_file, {"action": "clear_voice_traces"}, 1.5)
        cleared_via_ipc = bool(res.get("ok"))
    if not cleared_via_ipc:
        vdir = paths.voice_dev_traces_dir
        if vdir.is_dir() and not vdir.is_symlink():
            shutil.rmtree(vdir, ignore_errors=True)


async def voice_cancel(host: HostContext) -> dict[str, Any]:
    paths = host.paths()
    if is_ibus_socket_ready(paths.ibus_socket_file):
        return await async_send_ibus_command(paths.ibus_socket_file, {"action": "voice_cancel"}, 1.5)
    return {"ok": True, "canceled": False}
