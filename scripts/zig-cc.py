#!/usr/bin/env python3
"""C compiler/linker targeting SteamOS-compatible x86-64 glibc 2.31."""
import os
import shutil
import sys
from pathlib import Path

zig = os.environ.get("KB_ZIG") or os.environ.get("POWER_ZIG") or shutil.which("zig")
if zig:
    command = [str(Path(zig).resolve()), "cc"]
else:
    command = [sys.executable, "-m", "ziglang", "cc"]

arguments = []
skip = False
for argument in sys.argv[1:]:
    if skip:
        skip = False
        continue
    if argument in ("-target", "--target"):
        skip = True
        continue
    if argument.startswith("--target=") or argument.startswith("-target="):
        continue
    arguments.append(argument)

os.execvpe(command[0], [*command, "-target", "x86_64-linux-gnu.2.31", *arguments], os.environ)
