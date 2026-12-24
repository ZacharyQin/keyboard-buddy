"""Keyboard appearance, floating layout, iPhone-compact mode, original theme schema, and wallpaper store."""
from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import time
from typing import Any

from .paths import KBPaths, ensure_owned_by_target_user, load_state, save_state


VALID_ANCHORS: tuple[str, ...] = (
    "center-bottom",
    "center-top",
    "lower-left",
    "lower-right",
    "upper-left",
    "upper-right",
    "custom",
)

VALID_LAYOUT_PRESETS: tuple[str, ...] = (
    "native-docked",
    "phone-compact",
    "balanced-float",
    "custom",
)

VALID_THEMES: tuple[str, ...] = (
    "native-compat",
    "kb-slate-glass",
    "custom",
)

VALID_WALLPAPER_FITS: tuple[str, ...] = ("cover", "contain")

MAX_WALLPAPER_BYTES = 12 * 1024 * 1024
MAX_STORED_WALLPAPERS = 12
_WALLPAPER_ID_RE = re.compile(r"^wp-[0-9a-f]{12}\.(png|jpg|webp|gif)$")
_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

DEFAULT_APPEARANCE: dict[str, Any] = {
    "enabled": True,
    "floating": False,
    "layoutPreset": "native-docked",
    "compactLayout": False,
    "passiveTouchFocus": True,
    "widthPct": 100,
    "keyHeightPx": 44,
    "scale": 1.0,
    "anchor": "center-bottom",
    "customX": 0.50,
    "customY": 0.96,
    "dragBarEnabled": True,
    "themeId": "native-compat",
    "customAccentColor": "#62d9f5",
    "customBackplateColor": "#181d26",
    "customKeyColor": "#232a36",
    "bgOpacity": 1.0,
    "keyOpacity": 1.0,
    "pointerOpacity": 0.90,
    "backdropBlurPx": 0,
    "keyRadiusPx": 0,
    "keyGapPx": 3,
    "wallpaperId": "",
    "wallpaperScrim": 0.45,
    "wallpaperBlurPx": 2,
    "wallpaperFit": "cover",
    "wallpaperPosY": 50,
    "trackpadDirectEnabled": True,
    "trackpadScaleX": 1.65,
    "trackpadScaleY": 1.55,
    "trackpadThumbBias": 0.06,
    "trackpadTriggerSoftPullPct": 35,
}


def _clamp_float(val: Any, lo: float, hi: float, default: float, digits: int = 3) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    if num != num:
        return default
    num = max(lo, min(hi, num))
    return round(num, digits)


def _clamp_int(val: Any, lo: int, hi: int, default: int) -> int:
    try:
        fval = float(val)
        if fval != fval:
            return default
        num = int(round(fval))
    except (TypeError, ValueError, OverflowError):
        return default
    return max(lo, min(hi, num))


def _clean_hex(val: Any, default: str) -> str:
    raw = str(val or "").strip()
    if _HEX_COLOR_RE.fullmatch(raw):
        return raw.lower()
    return default


def detect_image_magic(head: bytes) -> tuple[str, str] | None:
    """Return (ext, mime) from true image header bytes, rejecting disguised files."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png", "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg", "image/jpeg"
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp", "image/webp"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "gif", "image/gif"
    return None


def _load_wallpaper_index(paths: KBPaths) -> list[dict[str, Any]]:
    idx_file = paths.wallpapers_index_file
    items: list[dict[str, Any]] = []
    if idx_file.is_file() and not idx_file.is_symlink():
        try:
            raw = json.loads(idx_file.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                items = [x for x in raw if isinstance(x, dict)]
        except Exception:
            items = []
    valid: list[dict[str, Any]] = []
    seen: set[str] = set()
    for entry in items:
        wid = str(entry.get("id") or "").strip()
        if not _WALLPAPER_ID_RE.fullmatch(wid) or wid in seen:
            continue
        fp = paths.wallpapers_dir / wid
        if not fp.is_file() or fp.is_symlink():
            continue
        seen.add(wid)
        valid.append(
            {
                "id": wid,
                "name": str(entry.get("name") or wid)[:80],
                "mime": str(entry.get("mime") or "image/png"),
                "sizeBytes": int(fp.stat().st_size),
                "addedAt": int(entry.get("addedAt") or 0),
            }
        )
    if paths.wallpapers_dir.is_dir() and not paths.wallpapers_dir.is_symlink():
        for fp in sorted(paths.wallpapers_dir.iterdir()):
            if not fp.is_file() or fp.is_symlink():
                continue
            if not _WALLPAPER_ID_RE.fullmatch(fp.name) or fp.name in seen:
                continue
            info = detect_image_magic(fp.read_bytes()[:16])
            if info is None:
                continue
            seen.add(fp.name)
            valid.append(
                {
                    "id": fp.name,
                    "name": fp.name,
                    "mime": info[1],
                    "sizeBytes": int(fp.stat().st_size),
                    "addedAt": int(fp.stat().st_mtime),
                }
            )
    valid.sort(key=lambda item: (item.get("addedAt") or 0, item["id"]), reverse=True)
    return valid


def _save_wallpaper_index(paths: KBPaths, items: list[dict[str, Any]]) -> None:
    paths.wallpapers_dir.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".wallpapers.", dir=str(paths.wallpapers_dir))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(items, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
        os.chmod(tmp_name, 0o644)
        os.replace(tmp_name, paths.wallpapers_index_file)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
    ensure_owned_by_target_user(paths.wallpapers_dir, paths.user)


def list_wallpapers(paths: KBPaths) -> list[dict[str, Any]]:
    return _load_wallpaper_index(paths)


def normalize_appearance_config(
    raw: dict[str, Any] | None,
    valid_wallpaper_ids: set[str] | None = None,
) -> dict[str, Any]:
    src = raw if isinstance(raw, dict) else {}
    anchor = str(src.get("anchor") or DEFAULT_APPEARANCE["anchor"]).strip()
    if anchor not in VALID_ANCHORS:
        anchor = DEFAULT_APPEARANCE["anchor"]
    preset = str(src.get("layoutPreset") or "").strip()
    floating = bool(src.get("floating", DEFAULT_APPEARANCE["floating"]))
    if preset not in VALID_LAYOUT_PRESETS:
        preset = "phone-compact" if (floating and src.get("compactLayout")) else ("balanced-float" if floating else "native-docked")
    theme_id = str(src.get("themeId") or DEFAULT_APPEARANCE["themeId"]).strip()
    if theme_id not in VALID_THEMES:
        theme_id = DEFAULT_APPEARANCE["themeId"]
    wp_fit = str(src.get("wallpaperFit") or DEFAULT_APPEARANCE["wallpaperFit"]).strip()
    if wp_fit not in VALID_WALLPAPER_FITS:
        wp_fit = DEFAULT_APPEARANCE["wallpaperFit"]
    wp_id = str(src.get("wallpaperId") or "").strip()
    if wp_id and not _WALLPAPER_ID_RE.fullmatch(wp_id):
        wp_id = ""
    if wp_id and valid_wallpaper_ids is not None and wp_id not in valid_wallpaper_ids:
        wp_id = ""

    # Legacy compatibility: if only `scale` was patched without `widthPct`, map scale -> widthPct
    raw_width_pct = src.get("widthPct")
    if raw_width_pct is None and "scale" in src:
        raw_width_pct = round(float(src.get("scale") or 0.85) * 100)

    return {
        "enabled": bool(src.get("enabled", DEFAULT_APPEARANCE["enabled"])),
        "floating": floating,
        "layoutPreset": preset,
        "compactLayout": bool(src.get("compactLayout", DEFAULT_APPEARANCE["compactLayout"])),
        "passiveTouchFocus": bool(src.get("passiveTouchFocus", DEFAULT_APPEARANCE["passiveTouchFocus"])),
        "widthPct": _clamp_int(raw_width_pct, 44, 100, DEFAULT_APPEARANCE["widthPct"]),
        "keyHeightPx": _clamp_int(src.get("keyHeightPx"), 30, 54, DEFAULT_APPEARANCE["keyHeightPx"]),
        "scale": _clamp_float(src.get("scale"), 0.44, 1.15, DEFAULT_APPEARANCE["scale"], 2),
        "anchor": anchor,
        "customX": _clamp_float(src.get("customX"), 0.0, 1.0, DEFAULT_APPEARANCE["customX"], 4),
        "customY": _clamp_float(src.get("customY"), 0.0, 1.0, DEFAULT_APPEARANCE["customY"], 4),
        "dragBarEnabled": bool(src.get("dragBarEnabled", DEFAULT_APPEARANCE["dragBarEnabled"])),
        "themeId": theme_id,
        "customAccentColor": _clean_hex(src.get("customAccentColor"), DEFAULT_APPEARANCE["customAccentColor"]),
        "customBackplateColor": _clean_hex(src.get("customBackplateColor"), DEFAULT_APPEARANCE["customBackplateColor"]),
        "customKeyColor": _clean_hex(src.get("customKeyColor"), DEFAULT_APPEARANCE["customKeyColor"]),
        "bgOpacity": _clamp_float(src.get("bgOpacity"), 0.05, 1.0, DEFAULT_APPEARANCE["bgOpacity"], 2),
        "keyOpacity": _clamp_float(src.get("keyOpacity"), 0.15, 1.0, DEFAULT_APPEARANCE["keyOpacity"], 2),
        "pointerOpacity": _clamp_float(src.get("pointerOpacity"), 0.0, 1.0, DEFAULT_APPEARANCE["pointerOpacity"], 2),
        "backdropBlurPx": _clamp_int(src.get("backdropBlurPx"), 0, 28, DEFAULT_APPEARANCE["backdropBlurPx"]),
        "keyRadiusPx": _clamp_int(src.get("keyRadiusPx"), 0, 22, DEFAULT_APPEARANCE["keyRadiusPx"]),
        "keyGapPx": _clamp_int(src.get("keyGapPx"), 0, 10, DEFAULT_APPEARANCE["keyGapPx"]),
        "wallpaperId": wp_id,
        "wallpaperScrim": _clamp_float(src.get("wallpaperScrim"), 0.0, 0.90, DEFAULT_APPEARANCE["wallpaperScrim"], 2),
        "wallpaperBlurPx": _clamp_int(src.get("wallpaperBlurPx"), 0, 20, DEFAULT_APPEARANCE["wallpaperBlurPx"]),
        "wallpaperFit": wp_fit,
        "wallpaperPosY": _clamp_int(src.get("wallpaperPosY"), 0, 100, DEFAULT_APPEARANCE["wallpaperPosY"]),
        "trackpadDirectEnabled": bool(src.get("trackpadDirectEnabled", DEFAULT_APPEARANCE["trackpadDirectEnabled"])),
        "trackpadScaleX": _clamp_float(src.get("trackpadScaleX"), 1.00, 2.40, DEFAULT_APPEARANCE["trackpadScaleX"], 2),
        "trackpadScaleY": _clamp_float(src.get("trackpadScaleY"), 1.00, 2.20, DEFAULT_APPEARANCE["trackpadScaleY"], 2),
        "trackpadThumbBias": _clamp_float(src.get("trackpadThumbBias"), -0.18, 0.18, DEFAULT_APPEARANCE["trackpadThumbBias"], 2),
        "trackpadTriggerSoftPullPct": _clamp_int(src.get("trackpadTriggerSoftPullPct"), 15, 95, DEFAULT_APPEARANCE["trackpadTriggerSoftPullPct"]),
    }


def get_appearance_state(paths: KBPaths, state: dict[str, Any] | None = None) -> dict[str, Any]:
    st = state if isinstance(state, dict) else load_state(paths)
    wallpapers = list_wallpapers(paths)
    valid_ids = {item["id"] for item in wallpapers}
    cfg = normalize_appearance_config(st.get("appearance"), valid_ids)
    return {
        **cfg,
        "wallpapers": wallpapers,
    }


def update_appearance_config(paths: KBPaths, patch: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(patch, dict):
        raise ValueError("appearance patch must be an object")
    st = load_state(paths)
    wallpapers = list_wallpapers(paths)
    valid_ids = {item["id"] for item in wallpapers}
    merged = dict(normalize_appearance_config(st.get("appearance"), valid_ids))
    merged.update(patch)
    cleaned = normalize_appearance_config(merged, valid_ids)
    save_state(paths, {"appearance": cleaned})
    return {**cleaned, "wallpapers": wallpapers}


def import_wallpaper(paths: KBPaths, source_path: str | Path) -> dict[str, Any]:
    raw_path = str(source_path or "").strip()
    if not raw_path:
        raise ValueError("未指定背景图片路径")
    src = Path(raw_path)
    if src.is_symlink() or not src.is_file():
        raise ValueError("背景图片文件不存在或不是普通文件")
    size = src.stat().st_size
    if size <= 16:
        raise ValueError("背景图片文件为空或已损坏")
    if size > MAX_WALLPAPER_BYTES:
        raise ValueError("背景图片不能超过 12 MiB")

    payload = src.read_bytes()
    magic = detect_image_magic(payload[:16])
    if magic is None:
        raise ValueError("仅支持 PNG、JPEG、WebP 或 GIF 图片格式")
    ext, mime = magic
    digest = hashlib.sha256(payload).hexdigest()[:12]
    wid = f"wp-{digest}.{ext}"

    paths.wallpapers_dir.mkdir(parents=True, exist_ok=True)
    dst = paths.wallpapers_dir / wid
    if dst.is_symlink():
        raise ValueError("目标壁纸路径异常")
    fd, tmp_name = tempfile.mkstemp(prefix=f".{wid}.", dir=str(paths.wallpapers_dir))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, 0o644)
        os.replace(tmp_name, dst)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)

    now_sec = int(time.time())
    existing = [item for item in _load_wallpaper_index(paths) if item["id"] != wid]
    entry = {
        "id": wid,
        "name": src.name[:80],
        "mime": mime,
        "sizeBytes": len(payload),
        "addedAt": now_sec,
    }
    updated = [entry, *existing]
    while len(updated) > MAX_STORED_WALLPAPERS:
        evicted = updated.pop()
        try:
            (paths.wallpapers_dir / evicted["id"]).unlink(missing_ok=True)
        except OSError:
            pass
    _save_wallpaper_index(paths, updated)
    ensure_owned_by_target_user(paths.wallpapers_dir, paths.user)
    return update_appearance_config(paths, {"wallpaperId": wid})


def remove_wallpaper(paths: KBPaths, wallpaper_id: str) -> dict[str, Any]:
    wid = str(wallpaper_id or "").strip()
    if not _WALLPAPER_ID_RE.fullmatch(wid):
        raise ValueError("无效的背景图片 ID")
    target = paths.wallpapers_dir / wid
    if target.is_file() and not target.is_symlink():
        target.unlink(missing_ok=True)
    remaining = [item for item in _load_wallpaper_index(paths) if item["id"] != wid]
    if paths.wallpapers_dir.is_dir():
        _save_wallpaper_index(paths, remaining)
    st = load_state(paths)
    cur = normalize_appearance_config(st.get("appearance"), {x["id"] for x in remaining})
    save_state(paths, {"appearance": cur})
    return {**cur, "wallpapers": remaining}


def read_wallpaper_data(paths: KBPaths, wallpaper_id: str) -> dict[str, Any]:
    wid = str(wallpaper_id or "").strip()
    if not _WALLPAPER_ID_RE.fullmatch(wid):
        return {"ok": False, "error": "Invalid wallpaper ID"}
    fp = paths.wallpapers_dir / wid
    if not fp.is_file() or fp.is_symlink():
        return {"ok": False, "error": "Wallpaper file not found"}
    data = fp.read_bytes()
    magic = detect_image_magic(data[:16])
    if magic is None:
        return {"ok": False, "error": "Invalid wallpaper format"}
    return {
        "ok": True,
        "id": wid,
        "mime": magic[1],
        "base64": base64.b64encode(data).decode("ascii"),
    }
