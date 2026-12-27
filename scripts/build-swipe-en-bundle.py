#!/usr/bin/env python3
"""Build a reproducible opt-in bundle archive (.tar.zst or .tar.gz)."""
from __future__ import annotations

import argparse
import gzip
import os
from pathlib import Path
import shutil
import stat
import subprocess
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


def _write_deterministic_tar(source: Path, tar_fileobj) -> None:
    with tarfile.open(fileobj=tar_fileobj, mode="w", format=tarfile.PAX_FORMAT) as archive:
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


def build_bundle(source_dir: Path, output: Path) -> None:
    source = source_dir.resolve()
    if not source.is_dir() or source.is_symlink():
        raise ValueError(f"Source directory does not exist: {source_dir}")
    destination = output.resolve()
    if destination == source or source in destination.parents:
        raise ValueError("Output archive must be outside source directory")
    output.parent.mkdir(parents=True, exist_ok=True)

    fd, temporary_name = tempfile.mkstemp(prefix=f".{output.name}.", dir=str(output.parent))
    os.close(fd)
    temporary = Path(temporary_name)
    try:
        if output.name.endswith(".tar.zst"):
            zstd_bin = shutil.which("zstd")
            if not zstd_bin:
                raise RuntimeError("zstd executable is required to build .tar.zst archives")
            with tempfile.NamedTemporaryFile(prefix=".kb-raw-", suffix=".tar", dir=str(output.parent), delete=False) as raw_tf:
                raw_tar_path = Path(raw_tf.name)
                try:
                    _write_deterministic_tar(source, raw_tf)
                    raw_tf.flush()
                    subprocess.run([zstd_bin, "-q", "-f", "-T0", "-19", str(raw_tar_path), "-o", str(temporary)], check=True)
                finally:
                    raw_tar_path.unlink(missing_ok=True)
        else:
            with temporary.open("wb") as raw_output:
                with gzip.GzipFile(fileobj=raw_output, mode="wb", filename="", mtime=0) as compressed:
                    _write_deterministic_tar(source, compressed)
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
