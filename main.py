"""Decky Loader backend entrypoint for Keyboard Buddy."""
from pathlib import Path
import sys

_PY_MODULES = Path(__file__).resolve().parent / "py_modules"
if str(_PY_MODULES) not in sys.path:
    sys.path.insert(0, str(_PY_MODULES))

from keyboard_buddy.plugin import Plugin

__all__ = ["Plugin"]
