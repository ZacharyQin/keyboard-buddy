#!/usr/bin/env python3
"""Package the built Keyboard Buddy plugin and matching sources."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from package_files import main


if __name__ == "__main__":
    main()
