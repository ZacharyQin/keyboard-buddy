"""Decky Loader backend entrypoint for Keyboard Buddy."""
import gc
from pathlib import Path
import sys

_PY_MODULES = Path(__file__).resolve().parent / "py_modules"
if str(_PY_MODULES) not in sys.path:
    sys.path.insert(0, str(_PY_MODULES))

from keyboard_buddy.plugin import Plugin

# Keep forkserver-inherited Gen-2 objects untouched on shared Copy-on-Write pages:
# never run gc.collect()/gc.freeze() in the forked child (which rewrites PyGC_Head links
# across every inherited page); instead raise thresholds so Gen-2 sweeps stay quiescent.
gc.set_threshold(50000, 100, 100)

__all__ = ["Plugin"]
