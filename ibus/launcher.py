#!/usr/bin/env python3
"""Fail-safe IBus launcher for Keyboard Buddy (Rime Pinyin + English QuickPath).

Falls back to native /usr/lib/ibus/ibus-engine-pinyin (or ibus-engine-simple when
running in English-only swipe mode) via execv whenever:
- Neither Rime enhancement nor Opt-in English swipe is enabled and ready
- Engine experienced a recent startup crash loop
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import time

NATIVE_PINYIN_ENGINE = "/usr/lib/ibus/ibus-engine-pinyin"
NATIVE_SIMPLE_ENGINE = "/usr/lib/ibus/ibus-engine-simple"
CRASH_WINDOW_SEC = 15.0
MAX_CRASHES = 3


def fallback_to_native(prefer_simple: bool = False) -> "None":
    override = os.environ.get("KB_NATIVE_ENGINE")
    if override:
        target = override
    elif prefer_simple and Path(NATIVE_SIMPLE_ENGINE).is_file():
        target = NATIVE_SIMPLE_ENGINE
    else:
        target = NATIVE_PINYIN_ENGINE
    os.execv(target, [target, *sys.argv[1:]])


def resolve_data_dir() -> Path:
    override = os.environ.get("KB_DATA_DIR")
    if override:
        return Path(override)
    return Path.home() / ".local" / "share" / "keyboard-buddy"


def crash_file_path() -> Path:
    return Path(f"/tmp/keyboard-buddy-ibus-crashes-{os.getuid()}.json")


def check_crash_guard(prefer_simple: bool = False) -> list[float]:
    cf = crash_file_path()
    now = time.time()
    recent: list[float] = []
    if cf.is_file():
        try:
            raw = json.loads(cf.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                recent = [float(t) for t in raw if now - float(t) < CRASH_WINDOW_SEC]
        except Exception:
            recent = []
    if len(recent) >= MAX_CRASHES:
        fallback_to_native(prefer_simple=prefer_simple)
    return recent


def record_crash(recent: list[float]) -> None:
    recent.append(time.time())
    try:
        crash_file_path().write_text(json.dumps(recent[-MAX_CRASHES:]), encoding="utf-8")
    except Exception:
        pass


def check_modes(data_dir: Path) -> tuple[bool, bool]:
    state_file = data_dir / "state.json"
    if not state_file.is_file():
        return False, False
    try:
        state = json.loads(state_file.read_text(encoding="utf-8"))
    except Exception:
        return False, False
    if not isinstance(state, dict):
        return False, False

    rime_ready = (
        bool(state.get("enabled", False))
        and (data_dir / "runtime" / "lib" / "librime.so").is_file()
        and (data_dir / "rime-user" / "build" / "default.yaml").is_file()
    )
    bundles = {str(x) for x in (state.get("enabledBundles") or []) if isinstance(x, str)}
    en_ready = (
        bool(state.get("swipeEnabled", False))
        and ("swipe-en-lexicon" in bundles)
        and (data_dir / "bundles" / "swipe-en-lexicon" / "en.json").is_file()
    )
    return rime_ready, en_ready


def is_ready(data_dir: Path) -> bool:
    rime_ready, en_ready = check_modes(data_dir)
    return rime_ready or en_ready


def main() -> None:
    here_bin = Path(__file__).resolve().parent / "keyboard-buddy-core"
    if here_bin.is_file() and os.access(here_bin, os.X_OK):
        os.execv(str(here_bin), [str(here_bin), *sys.argv[1:]])
    data_dir = resolve_data_dir()
    rime_ready, en_ready = check_modes(data_dir)
    prefer_simple = en_ready and not rime_ready
    if not (rime_ready or en_ready):
        fallback_to_native(prefer_simple=prefer_simple)

    recent = check_crash_guard(prefer_simple=prefer_simple)
    started_at = time.monotonic()

    here = Path(__file__).resolve().parent
    if str(here) not in sys.path:
        sys.path.insert(0, str(here))
    repo_root = here.parent
    if (repo_root / "py_modules").is_dir() and str(repo_root / "py_modules") not in sys.path:
        sys.path.insert(0, str(repo_root / "py_modules"))

    try:
        import engine  # type: ignore

        engine.run_ibus_engine(data_dir=data_dir, ibus_mode=("--ibus" in sys.argv))
    except Exception:
        if time.monotonic() - started_at < 5.0:
            record_crash(recent)
            fallback_to_native(prefer_simple=prefer_simple)
        raise


if __name__ == "__main__":
    main()
