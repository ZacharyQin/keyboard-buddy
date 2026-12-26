#!/usr/bin/env python3
"""Pack or recompress Keyboard Buddy opt-in assets into high-compression .tar.zst archives
and automatically split >19 MiB archives into <=19 MiB jsDelivr-compatible shards (.partNN).
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

DEFAULT_CHUNK_BYTES = 19 * 1024 * 1024


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            buf = fh.read(256 * 1024)
            if not buf:
                break
            h.update(buf)
    return h.hexdigest()


def pack_high_compression_zst(
    src: Path,
    out_dir: Path,
    stem_name: str,
    level: int = 22,
    chunk_bytes: int = DEFAULT_CHUNK_BYTES,
) -> dict:
    zstd_bin = shutil.which("zstd")
    if not zstd_bin:
        raise SystemExit("zstd binary is required on the build host")

    out_dir.mkdir(parents=True, exist_ok=True)
    out_zst = out_dir / f"{stem_name}.tar.zst"

    with tempfile.TemporaryDirectory(prefix="kb-pack-zst-") as tmp:
        raw_tar = Path(tmp) / "payload.tar"
        if src.is_dir():
            subprocess.run(
                ["tar", "--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner", "-cf", str(raw_tar), "-C", str(src), "."],
                check=True,
            )
        elif src.name.endswith((".tar.gz", ".tgz")):
            with gzip.open(src, "rb") as gfh, raw_tar.open("wb") as tfh:
                shutil.copyfileobj(gfh, tfh, length=1024 * 1024)
        elif src.name.endswith(".tar"):
            shutil.copy2(src, raw_tar)
        else:
            raise SystemExit(f"Unsupported input source: {src}")

        zstd_cmd = [zstd_bin, "-f", "-T0"]
        if level >= 20:
            zstd_cmd.extend(["--ultra", f"-{level}"])
        else:
            zstd_cmd.append(f"-{level}")
        zstd_cmd.extend([str(raw_tar), "-o", str(out_zst)])
        subprocess.run(zstd_cmd, check=True)

    total_size = out_zst.stat().st_size
    total_sha = sha256_file(out_zst)
    chunks: list[dict] = []

    if total_size > chunk_bytes:
        with out_zst.open("rb") as fh:
            idx = 0
            while True:
                buf = fh.read(chunk_bytes)
                if not buf:
                    break
                part_name = f"{out_zst.name}.part{idx:02d}"
                part_path = out_dir / part_name
                part_path.write_bytes(buf)
                chunks.append(
                    {
                        "filename": part_name,
                        "size": len(buf),
                        "sha256": hashlib.sha256(buf).hexdigest(),
                    }
                )
                idx += 1

    return {
        "filename": out_zst.name,
        "size": total_size,
        "sha256": total_sha,
        "chunks": chunks,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--out-dir", required=True, type=Path)
    parser.add_argument("--stem", required=True)
    parser.add_argument("--level", type=int, default=22)
    parser.add_argument("--chunk-mib", type=int, default=19)
    args = parser.parse_args()
    meta = pack_high_compression_zst(args.input, args.out_dir, args.stem, level=args.level, chunk_bytes=args.chunk_mib * 1024 * 1024)
    print(json.dumps(meta, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
