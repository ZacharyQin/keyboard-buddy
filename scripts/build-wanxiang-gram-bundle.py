#!/usr/bin/env python3
"""Build a deterministic Wanxiang LTS 3-gram Rime grammar bundle (.tar.zst).

Includes:
- wanxiang-lts-zh-hans.gram (0o644, verified 383,997,996 B & Rime::Grammar/1.0 Darts alignment)
- licenses/CC-BY-4.0.txt (full official Creative Commons Attribution 4.0 International text)
- licenses/Wanxiang-LTS-NOTICE.md (upstream attribution & unmodified binary notice)
- PROVENANCE.json (verified input/output SHA-256, byte counts, and upstream release URLs)

All tar entries use mtime=0, uid=0, gid=0, uname="", gname="" sorted lexicographically by POSIX path,
compressed deterministically with single-stream zstd (-T1).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT / "py_modules") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "py_modules"))

from keyboard_buddy.bundles import (  # noqa: E402
    WANXIANG_GRAM_BUNDLE_ID,
    WANXIANG_GRAM_FILENAME,
    WANXIANG_GRAM_RAW_SHA256,
    WANXIANG_GRAM_RAW_SIZE,
    WANXIANG_GRAM_VERSION,
    is_wanxiang_gram_bundle_ready,
    materialize_wanxiang_gram_licenses,
)
from keyboard_buddy.repos import _is_valid_gram_model_file  # noqa: E402

DEFAULT_OUTPUT_FILENAME = "rime-wanxiang-gram-zh-hans-v1.tar.zst"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(4 * 1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _iter_sorted_paths(source_dir: Path) -> list[Path]:
    entries = list(source_dir.rglob("*"))
    entries.sort(key=lambda p: p.relative_to(source_dir).as_posix())
    return entries


def _deterministic_tar_info(path: Path, relative: Path) -> tarfile.TarInfo:
    info = tarfile.TarInfo(relative.as_posix())
    info.mtime = 0
    info.uid = 0
    info.gid = 0
    info.uname = ""
    info.gname = ""
    info.pax_headers = {}
    if path.is_dir():
        info.type = tarfile.DIRTYPE
        info.mode = 0o755
        info.size = 0
    elif path.is_file():
        info.type = tarfile.REGTYPE
        info.mode = 0o644
        info.size = path.stat().st_size
    else:
        raise ValueError(f"Unsupported tar entry in bundle stage: {relative}")
    return info


def build_wanxiang_gram_bundle(
    input_gram: Path,
    output_archive: Path,
    *,
    zstd_level: int = 19,
    work_tmp_root: Path | None = None,
) -> dict[str, object]:
    gram_src = input_gram.resolve()
    if not gram_src.is_file() or input_gram.is_symlink():
        raise FileNotFoundError(f"Input .gram file not found or is a symlink: {input_gram}")

    gram_size = gram_src.stat().st_size
    if gram_size != WANXIANG_GRAM_RAW_SIZE:
        raise ValueError(
            f"Input .gram byte size mismatch: expected {WANXIANG_GRAM_RAW_SIZE}, got {gram_size}"
        )

    if not _is_valid_gram_model_file(gram_src):
        raise ValueError(
            f"Input .gram failed Rime::Grammar/1.0 44-byte header or Darts 256-unit alignment check: {gram_src}"
        )

    gram_sha = sha256_file(gram_src).lower()
    if gram_sha != WANXIANG_GRAM_RAW_SHA256:
        raise ValueError(
            f"Input .gram SHA-256 mismatch: expected {WANXIANG_GRAM_RAW_SHA256}, got {gram_sha}"
        )

    zstd_bin = shutil.which("zstd")
    if not zstd_bin:
        raise RuntimeError("zstd CLI is required to build .tar.zst bundle archives")

    tmp_base = Path(work_tmp_root or os.environ.get("TMPDIR") or "/var/tmp")
    tmp_base.mkdir(parents=True, exist_ok=True)
    output_archive.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="kb-wanxiang-gram-stage-", dir=str(tmp_base)) as tmp_dir:
        tmp_root = Path(tmp_dir)
        stage_dir = tmp_root / "bundle"
        stage_dir.mkdir(parents=True, exist_ok=True)

        # Link (same FS, preserving input inode permissions) or copy raw .gram into staging directory
        staged_gram = stage_dir / WANXIANG_GRAM_FILENAME
        try:
            os.link(gram_src, staged_gram)
        except OSError:
            shutil.copy2(gram_src, staged_gram)
            os.chmod(staged_gram, 0o644)

        materialize_wanxiang_gram_licenses(stage_dir, plugin_dir=REPO_ROOT)
        if not is_wanxiang_gram_bundle_ready(stage_dir):
            raise RuntimeError("Staged Wanxiang gram bundle failed readiness verification")

        raw_tar = tmp_root / "payload.tar"
        unpacked_bytes = 0
        member_digests: dict[str, dict[str, object]] = {}

        with tarfile.open(raw_tar, mode="w", format=tarfile.USTAR_FORMAT) as tf:
            for item in _iter_sorted_paths(stage_dir):
                if item.is_symlink():
                    raise ValueError(f"Symlink forbidden inside bundle stage: {item}")
                rel = item.relative_to(stage_dir)
                info = _deterministic_tar_info(item, rel)
                if item.is_dir():
                    tf.addfile(info)
                else:
                    unpacked_bytes += info.size
                    member_digests[rel.as_posix()] = {
                        "size": info.size,
                        "sha256": gram_sha if rel.as_posix() == WANXIANG_GRAM_FILENAME else sha256_file(item),
                    }
                    with item.open("rb") as fh:
                        tf.addfile(info, fh)

        tmp_out = output_archive.parent / f".{output_archive.name}.{os.getpid()}.tmp"
        try:
            zstd_flags = [zstd_bin, "-q", "-f", "-T1"]
            if zstd_level >= 20:
                zstd_flags.extend(["--ultra", f"-{zstd_level}"])
            else:
                zstd_flags.append(f"-{zstd_level}")
            zstd_flags.extend([str(raw_tar), "-o", str(tmp_out)])
            subprocess.run(zstd_flags, check=True)
            os.chmod(tmp_out, 0o644)
            os.replace(tmp_out, output_archive)
        finally:
            tmp_out.unlink(missing_ok=True)

    archive_size = output_archive.stat().st_size
    archive_sha = sha256_file(output_archive).lower()
    return {
        "id": WANXIANG_GRAM_BUNDLE_ID,
        "version": WANXIANG_GRAM_VERSION,
        "filename": output_archive.name,
        "size": archive_size,
        "sha256": archive_sha,
        "unpackedSize": unpacked_bytes,
        "members": member_digests,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--input-gram",
        required=True,
        type=Path,
        help="Path to verified upstream wanxiang-lts-zh-hans.gram (383,997,996 B)",
    )
    parser.add_argument(
        "--output",
        required=True,
        type=Path,
        help=f"Destination .tar.zst archive path (e.g. {DEFAULT_OUTPUT_FILENAME})",
    )
    parser.add_argument(
        "--zstd-level",
        type=int,
        default=19,
        help="Deterministic single-thread zstd compression level (default: 19)",
    )
    args = parser.parse_args()
    summary = build_wanxiang_gram_bundle(
        args.input_gram,
        args.output,
        zstd_level=args.zstd_level,
    )
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
