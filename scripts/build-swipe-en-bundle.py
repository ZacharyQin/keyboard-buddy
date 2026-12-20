#!/usr/bin/env python3
"""Build a reproducible opt-in English swipe bundle archive."""
from __future__ import annotations

import argparse
import gzip
import os
from pathlib import Path
import stat
import tarfile
import tempfile


FIXED_MTIME = 1577836800


def _iter_paths(source_dir: Path) -> list[Path]:
    paths = [path for path in source_dir.rglob("*")]
    paths.sort(key=lambda path: path.relative_to(source_dir).as_posix())
    return paths


def _tar_info(path: Path, relative: Path) -> tarfile.TarInfo:
    name = relative.as_posix()
    info = tarfile.TarInfo(name)
    info.mtime = FIXED_MTIME
    info.uid = 0
    info.gid = 0
    info.uname = ""
    info.gname = ""
    info.pax_headers = {}
    mode = path.stat().st_mode
    if path.is_dir():
        info.type = tarfile.DIRTYPE
        info.mode = 0o755
        info.size = 0
    elif path.is_file():
        info.type = tarfile.REGTYPE
        info.mode = 0o755 if mode & stat.S_IXUSR else 0o644
        info.size = path.stat().st_size
    else:
        raise ValueError(f"Unsupported bundle source entry: {relative}")
    return info


def build_bundle(source_dir: Path, output: Path) -> None:
    source = source_dir.resolve()
    if not source.is_dir() or source.is_symlink():
        raise ValueError(f"Source directory does not exist: {source_dir}")
    destination = output.resolve()
    if destination == source or source in destination.parents:
        raise ValueError("Output archive must be outside source directory")
    output.parent.mkdir(parents=True, exist_ok=True)

    # Build through a temporary sibling and replace only after the archive closes.
    fd, temporary_name = tempfile.mkstemp(prefix=f".{output.name}.", dir=str(output.parent))
    os.close(fd)
    temporary = Path(temporary_name)
    try:
        with temporary.open("wb") as raw_output:
            with gzip.GzipFile(fileobj=raw_output, mode="wb", filename="", mtime=0) as compressed:
                with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as archive:
                    for path in _iter_paths(source):
                        relative = path.relative_to(source)
                        if path.is_symlink():
                            raise ValueError(f"Symlinks are not allowed in bundle source: {relative}")
                        info = _tar_info(path, relative)
                        if path.is_dir():
                            archive.addfile(info)
                        else:
                            with path.open("rb") as payload:
                                archive.addfile(info, payload)
        os.replace(temporary, output)
    finally:
        if temporary.exists():
            temporary.unlink()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    build_bundle(args.source_dir, args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
