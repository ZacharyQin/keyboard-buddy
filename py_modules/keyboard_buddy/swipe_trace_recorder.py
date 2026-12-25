"""Opt-in local JSONL swipe trajectory & ground-truth label recorder for Scheme D fine-tuning."""
from __future__ import annotations

import json
import math
import os
from pathlib import Path
import threading
import time
from typing import Any, Sequence

from .paths import KBPaths, ensure_owned_by_target_user, load_state


SCHEMA_VERSION = 1
MAX_TRACE_RECORDS = 5000
MAX_TRACE_BYTES = 20 * 1024 * 1024
_TAIL_SCAN_BYTES = 65536

_RECORD_LOCK = threading.Lock()
_SEQ = 0


def _count_file_records(trace_file: Path) -> tuple[int, int]:
    if not trace_file.is_file() or trace_file.is_symlink():
        return 0, 0
    try:
        size_bytes = trace_file.stat().st_size
        count = 0
        with trace_file.open("rb") as fh:
            for line in fh:
                if line.strip():
                    count += 1
        return count, size_bytes
    except OSError:
        return 0, 0


def get_trace_recording_stats(paths: KBPaths) -> dict[str, Any]:
    count, size_bytes = _count_file_records(paths.swipe_traces_file)
    return {
        "count": count,
        "maxCount": MAX_TRACE_RECORDS,
        "capReached": (count >= MAX_TRACE_RECORDS) or (size_bytes >= MAX_TRACE_BYTES),
        "bytes": size_bytes,
        "filePath": str(paths.swipe_traces_file),
    }


def clear_recorded_traces(paths: KBPaths) -> None:
    with _RECORD_LOCK:
        try:
            paths.swipe_traces_file.unlink(missing_ok=True)
        except OSError:
            pass


def _extract_canvas_bbox(keys: Sequence[dict[str, Any]]) -> tuple[list[float], float, float] | None:
    xs0: list[float] = []
    ys0: list[float] = []
    xs1: list[float] = []
    ys1: list[float] = []
    for item in keys:
        if not isinstance(item, dict):
            continue
        k = str(item.get("key") or "").strip().lower()
        if len(k) != 1 or not ("a" <= k <= "z"):
            continue
        try:
            x = float(item["x"])
            y = float(item["y"])
            w = float(item["width"])
            h = float(item["height"])
        except (KeyError, TypeError, ValueError):
            continue
        if math.isfinite(x) and math.isfinite(y) and w > 0 and h > 0:
            xs0.append(x)
            ys0.append(y)
            xs1.append(x + w)
            ys1.append(y + h)
    if not xs0:
        return None
    x0 = min(xs0)
    y0 = min(ys0)
    return [round(x0, 2), round(y0, 2)], round(max(xs1) - x0, 2), round(max(ys1) - y0, 2)


def _normalize_trace_points(
    trace: dict[str, Any],
    source: str,
    key_unit: float,
) -> list[dict[str, Any]]:
    points_map = trace.get("points")
    if not isinstance(points_map, dict):
        return []

    hands = ("touch",) if source == "touch" else ("left", "right")
    grouped: dict[tuple[str, int], list[tuple[float, float, float, str, int]]] = {}
    for hand in hands:
        raw_list = points_map.get(hand)
        if not isinstance(raw_list, list):
            continue
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            try:
                px = float(item["x"])
                py = float(item["y"])
                pt = float(item.get("t", item.get("time", 0.0)))
                h_seg = int(item.get("seg", 0))
            except (KeyError, TypeError, ValueError):
                continue
            if not (math.isfinite(px) and math.isfinite(py) and math.isfinite(pt)):
                continue
            grouped.setdefault((hand, h_seg), []).append((pt, px, py, hand, h_seg))

    if not grouped:
        return []

    ordered_groups = sorted(grouped.items(), key=lambda kv: (kv[1][0][0], 0 if kv[0][0] != "right" else 1, kv[0][1]))
    seg_lookup = {group_key: idx for idx, (group_key, _pts) in enumerate(ordered_groups)}

    flat: list[tuple[float, int, float, float, str, int]] = []
    for group_key, pts in ordered_groups:
        g_seg = seg_lookup[group_key]
        for pt, px, py, hand, h_seg in pts:
            flat.append((pt, g_seg, px, py, hand, h_seg))

    flat.sort(key=lambda row: (row[0], row[1]))
    t0 = flat[0][0]
    unit = max(1e-3, key_unit)
    return [
        {
            "x": round(px / unit, 4),
            "y": round(py / unit, 4),
            "t": int(round(max(0.0, pt - t0))),
            "seg": g_seg,
            "hand": hand,
            "hand_seg": h_seg,
        }
        for pt, g_seg, px, py, hand, h_seg in flat
    ]


def _lazy_decoder_geom():
    from .swipe_decoder import KeyLayout, canonicalize_trace_and_keys
    return KeyLayout, canonicalize_trace_and_keys


def record_swipe_trace(
    paths: KBPaths,
    *,
    language: str,
    trace: dict[str, Any],
    keys: Sequence[dict[str, Any]],
    candidates: Sequence[str],
    decoded_pinyin: str = "",
    decoded_paths: Sequence[str] = (),
    ibus_sensitive: bool = False,
    accepted_word: str | None = None,
    accepted_skeleton: str | None = None,
    accepted_slot: int | None = None,
    accept_via: str | None = None,
    max_records: int = MAX_TRACE_RECORDS,
    max_bytes: int = MAX_TRACE_BYTES,
) -> str | None:
    global _SEQ
    if not isinstance(trace, dict) or not isinstance(keys, Sequence):
        return None
    if bool(trace.get("sensitive", False)) or bool(ibus_sensitive):
        return None
    st = load_state(paths)
    if not bool(st.get("swipeTraceRecordingEnabled", False)):
        return None

    bbox = _extract_canvas_bbox(keys)
    KeyLayout, canonicalize_trace_and_keys = _lazy_decoder_geom()
    canon_trace, canon_keys, canon_meta = canonicalize_trace_and_keys(trace, keys)
    layout = KeyLayout.from_payload(canon_keys)
    if layout is None or bbox is None:
        return None

    source = "touch" if str(canon_trace.get("mode") or "").strip().lower() == "touch" else "dual_trackpad"
    norm_points = _normalize_trace_points(canon_trace, source, layout.key_unit)
    if not norm_points:
        return None

    canvas_origin, canvas_width, canvas_height = bbox
    key_cxcyrxry = [
        [
            round(layout.centers[idx][0], 4),
            round(layout.centers[idx][1], 4),
            round(layout.radii[idx][0], 4),
            round(layout.radii[idx][1], 4),
        ]
        for idx in range(26)
    ]
    engine_lang = "zh" if str(language).strip().lower() in ("pinyin", "zh") else "en"
    now_ms = int(time.time() * 1000)

    with _RECORD_LOCK:
        trace_file = paths.swipe_traces_file
        if trace_file.is_symlink():
            return None
        count, size_bytes = _count_file_records(trace_file)
        if count >= max_records or size_bytes >= max_bytes:
            return None

        _SEQ = (_SEQ + 1) % 10000
        trace_id = f"tr_{now_ms}_{_SEQ:04d}"
        record = {
            "schema_version": SCHEMA_VERSION,
            "trace_id": trace_id,
            "timestamp_ms": now_ms,
            "source": source,
            "engine_lang": engine_lang,
            "canvas_origin": canvas_origin,
            "canvas_width": canvas_width,
            "canvas_height": canvas_height,
            "key_unit": round(layout.key_unit, 4),
            "live_scale_xy": [round(canon_meta["scaleX"], 4), round(canon_meta["scaleY"], 4)] if canon_meta else [1.0, 1.0],
            "key_cxcyrxry": key_cxcyrxry,
            "points": norm_points,
            "candidates": [str(c) for c in list(candidates)[:15]],
            "decoded_pinyin": str(decoded_pinyin or ""),
            "decoded_paths": [str(p) for p in list(decoded_paths)[:8]],
            "accepted_word": accepted_word,
            "accepted_skeleton": accepted_skeleton,
            "accepted_slot": accepted_slot,
            "accept_via": accept_via,
            "rejected": False,
        }
        line_bytes = (json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        if size_bytes + len(line_bytes) > max_bytes:
            return None

        try:
            paths.traces_dir.mkdir(parents=True, exist_ok=True)
            os.chmod(paths.traces_dir, 0o700)
            fd = os.open(str(trace_file), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            try:
                os.write(fd, line_bytes)
            finally:
                os.close(fd)
            os.chmod(trace_file, 0o600)
            ensure_owned_by_target_user(paths.traces_dir, paths.user)
            return trace_id
        except OSError:
            return None


def _patch_record_line(
    raw_line: bytes,
    trace_id: str,
    *,
    accepted_word: str | None,
    accepted_skeleton: str | None,
    accepted_slot: int | None,
    accept_via: str | None,
    rejected: bool | None,
) -> bytes | None:
    stripped = raw_line.strip()
    if not stripped or trace_id.encode("utf-8") not in stripped:
        return None
    try:
        obj = json.loads(stripped.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(obj, dict) or obj.get("trace_id") != trace_id:
        return None
    if accepted_word is not None:
        obj["accepted_word"] = accepted_word
    if accepted_skeleton is not None:
        obj["accepted_skeleton"] = accepted_skeleton
    if accepted_slot is not None:
        obj["accepted_slot"] = int(accepted_slot)
    if accept_via is not None:
        obj["accept_via"] = accept_via
    if rejected is not None:
        obj["rejected"] = bool(rejected)
    return (json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


def update_trace_outcome(
    paths: KBPaths,
    trace_id: str | None,
    *,
    accepted_word: str | None = None,
    accepted_skeleton: str | None = None,
    accepted_slot: int | None = None,
    accept_via: str | None = None,
    rejected: bool | None = None,
) -> bool:
    if not trace_id:
        return False
    with _RECORD_LOCK:
        trace_file = paths.swipe_traces_file
        if not trace_file.is_file() or trace_file.is_symlink():
            return False
        try:
            file_size = trace_file.stat().st_size
            if file_size <= 0:
                return False

            # Fast path: scan last 64 KiB aligned to newline boundary and rewrite tail in place
            with trace_file.open("r+b") as fh:
                offset = max(0, file_size - _TAIL_SCAN_BYTES)
                fh.seek(offset)
                tail = fh.read()
                if offset > 0:
                    nl = tail.find(b"\n")
                    if nl >= 0:
                        offset += nl + 1
                        tail = tail[nl + 1 :]
                    else:
                        offset = 0
                        fh.seek(0)
                        tail = fh.read()

                lines = tail.splitlines(keepends=True)
                for idx in range(len(lines) - 1, -1, -1):
                    patched = _patch_record_line(
                        lines[idx],
                        trace_id,
                        accepted_word=accepted_word,
                        accepted_skeleton=accepted_skeleton,
                        accepted_slot=accepted_slot,
                        accept_via=accept_via,
                        rejected=rejected,
                    )
                    if patched is not None:
                        lines[idx] = patched
                        new_tail = b"".join(lines)
                        fh.seek(offset)
                        fh.write(new_tail)
                        fh.truncate(offset + len(new_tail))
                        fh.flush()
                        os.chmod(trace_file, 0o600)
                        return True

            if file_size <= _TAIL_SCAN_BYTES:
                return False

            # Fallback: full atomic rewrite when trace_id lies older than 64 KiB tail
            all_lines = trace_file.read_bytes().splitlines(keepends=True)
            matched = False
            for idx in range(len(all_lines) - 1, -1, -1):
                patched = _patch_record_line(
                    all_lines[idx],
                    trace_id,
                    accepted_word=accepted_word,
                    accepted_skeleton=accepted_skeleton,
                    accepted_slot=accepted_slot,
                    accept_via=accept_via,
                    rejected=rejected,
                )
                if patched is not None:
                    all_lines[idx] = patched
                    matched = True
                    break
            if not matched:
                return False

            import tempfile

            fd, tmp_name = tempfile.mkstemp(prefix=".swipe-traces.", dir=str(paths.traces_dir))
            try:
                with os.fdopen(fd, "wb") as tmp_fh:
                    tmp_fh.write(b"".join(all_lines))
                    tmp_fh.flush()
                    os.fsync(tmp_fh.fileno())
                os.chmod(tmp_name, 0o600)
                os.replace(tmp_name, trace_file)
            finally:
                if os.path.exists(tmp_name):
                    os.unlink(tmp_name)
            ensure_owned_by_target_user(paths.traces_dir, paths.user)
            return True
        except OSError:
            return False
