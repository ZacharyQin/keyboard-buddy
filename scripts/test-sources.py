#!/usr/bin/env python3
"""Verify generated runtime/source archives and deterministic content hashes."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from package_files import archive_content_manifest, package  # noqa: E402


def main() -> None:
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    runtime = ROOT / "dist" / f"keyboard-buddy-{version}.zip"
    source = ROOT / "dist" / f"keyboard-buddy-{version}-sources.zip"
    if not runtime.is_file() or not source.is_file():
        raise SystemExit("run pnpm package before pnpm test:sources")

    with zipfile.ZipFile(runtime) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or archive.testzip() is not None:
            raise SystemExit("runtime ZIP has duplicate or damaged members")
        required = {
            "keyboard-buddy/plugin.json", "keyboard-buddy/package.json", "keyboard-buddy/main.py",
            "keyboard-buddy/LICENSE", "keyboard-buddy/dist/index.js", "keyboard-buddy/dist/notices.json",
        }
        if not required.issubset(names):
            raise SystemExit(f"runtime ZIP missing members: {sorted(required - set(names))}")
        for entry in archive.infolist():
            path = PurePosixPath(entry.filename)
            if (path.is_absolute() or ".." in path.parts or "\\" in entry.filename
                    or stat.S_ISLNK(entry.external_attr >> 16)):
                raise SystemExit(f"unsafe runtime member: {entry.filename}")
            payload = archive.read(entry)
            if (path.suffix in {".so", ".rs"} or path.name in {"Cargo.toml"}
                    or payload.startswith(b"\x7fELF") or re.search(rb"sourceMappingURL\s*=", payload)):
                raise SystemExit(f"forbidden runtime member: {entry.filename}")

    with zipfile.ZipFile(source) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or archive.testzip() is not None:
            raise SystemExit("source ZIP has duplicate or damaged members")
        for entry in archive.infolist():
            path = PurePosixPath(entry.filename)
            if (path.is_absolute() or ".." in path.parts or "\\" in entry.filename
                    or stat.S_ISLNK(entry.external_attr >> 16)):
                raise SystemExit(f"unsafe source member: {entry.filename}")
        expected = {"package.json", "plugin.json", "main.py", "README.md", "scripts/package_files.py"}
        if not expected.issubset(names):
            raise SystemExit(f"source ZIP missing members: {sorted(expected - set(names))}")

    before_runtime = archive_content_manifest(runtime)
    before_source = archive_content_manifest(source)
    package(ROOT, runtime)
    after_runtime = archive_content_manifest(runtime)
    after_source = archive_content_manifest(source)
    if before_runtime != after_runtime or before_source != after_source:
        raise SystemExit("archive content hashes are not reproducible")
    print(f"test:sources PASSED: runtime={hashlib.sha256(runtime.read_bytes()).hexdigest()} source={hashlib.sha256(source.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()
