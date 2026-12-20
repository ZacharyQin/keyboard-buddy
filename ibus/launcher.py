#!/usr/bin/env python3
"""Fail-safe IBus launcher for Keyboard Buddy.

Falls back to native /usr/lib/ibus/ibus-engine-pinyin via execv whenever:
- Keyboard Buddy is disabled or uninstalled
- librime.so runtime is missing
- Rime user workspace has not been deployed yet
- Engine experienced a recent startup crash loop
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import time

NATIVE_ENGINE = "/usr/lib/ibus/ibus-engine-pinyin"
CRASH_WINDOW_SEC = 15.0
MAX_CRASHES = 3


def fallback_to_native() -> "None":
    target = os.environ.get("KB_NATIVE_ENGINE", NATIVE_ENGINE)
    os.execv(target, [target, *sys.argv[1:]])


def resolve_data_dir() -> Path:
    override = os.environ.get("KB_DATA_DIR")
    if override:
        return Path(override)
    return Path.home() / ".local" / "share" / "keyboard-buddy"


def crash_file_path() -> Path:
    return Path(f"/tmp/keyboard-buddy-ibus-crashes-{os.getuid()}.json")


def check_crash_guard() -> list[float]:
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
        fallback_to_native()
    return recent


def record_crash(recent: list[float]) -> None:
    recent.append(time.time())
    try:
        crash_file_path().write_text(json.dumps(recent[-MAX_CRASHES:]), encoding="utf-8")
    except Exception:
        pass


def is_ready(data_dir: Path) -> bool:
    state_file = data_dir / "state.json"
    if not state_file.is_file():
        return False
    try:
        state = json.loads(state_file.read_text(encoding="utf-8"))
    except Exception:
        return False
    if not isinstance(state, dict) or not state.get("enabled", False):
        return False
    if not (data_dir / "runtime" / "lib" / "librime.so").is_file():
        return False
    if not (data_dir / "rime-user" / "build" / "default.yaml").is_file():
        return False
    return True


def main() -> None:
    data_dir = resolve_data_dir()
    if not is_ready(data_dir):
        fallback_to_native()

    recent = check_crash_guard()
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
            fallback_to_native()
        raise


if __name__ == "__main__":
    main()
