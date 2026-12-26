"""Spacebar cursor scrubbing configuration RPC handlers (top-level `cursor` state domain)."""
from __future__ import annotations

TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .rpc_host import HostContext

from .paths import load_state, save_state


def normalize_cursor_state(state: dict[str, Any]) -> dict[str, Any]:
    raw_cursor = state.get("cursor")
    if isinstance(raw_cursor, dict) and "spaceCursorEnabled" in raw_cursor:
        enabled = bool(raw_cursor.get("spaceCursorEnabled", True))
    else:
        # Seamless fallback migration from legacy voice.spaceCursorEnabled
        raw_voice = state.get("voice")
        if isinstance(raw_voice, dict) and "spaceCursorEnabled" in raw_voice:
            enabled = bool(raw_voice.get("spaceCursorEnabled", True))
        else:
            enabled = True
    return {
        "spaceCursorEnabled": enabled,
    }


async def set_cursor_config(host: HostContext, patch: dict[str, Any]) -> None:
    paths = host.paths()
    p = patch if isinstance(patch, dict) else {}
    st = load_state(paths)
    cur = normalize_cursor_state(st)
    if "spaceCursorEnabled" in p:
        cur["spaceCursorEnabled"] = bool(p["spaceCursorEnabled"])

    updates: dict[str, Any] = {"cursor": cur}
    raw_voice = st.get("voice")
    if isinstance(raw_voice, dict) and "spaceCursorEnabled" in raw_voice:
        cleaned_voice = dict(raw_voice)
        cleaned_voice.pop("spaceCursorEnabled", None)
        updates["voice"] = cleaned_voice
    save_state(paths, updates)
