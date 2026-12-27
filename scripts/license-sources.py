#!/usr/bin/env python3
"""Emit deterministic matching application and @decky/api LGPL-2.1 source archive as a Rollup build asset."""
from __future__ import annotations

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from package_files import build_source_zip_bytes


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    explicit_api = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else None
    sys.stdout.buffer.write(build_source_zip_bytes(root, explicit_api))


if __name__ == "__main__":
    main()
