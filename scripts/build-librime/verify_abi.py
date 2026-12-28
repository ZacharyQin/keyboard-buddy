#!/usr/bin/env python3
"""Recursive ELF GLIBC symbol version & DT_NEEDED audit for librime-runtime."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import sys

MAX_ALLOWED_GLIBC = (2, 28)

SYSTEM_ALLOW = frozenset({
    "linux-vdso.so.1",
    "ld-linux-x86-64.so.2",
    "libc.so.6",
    "libm.so.6",
    "libpthread.so.0",
    "libdl.so.2",
    "librt.so.1",
    "libresolv.so.2",
    "libgcc_s.so.1",
    "libstdc++.so.6",
})

GLIBC_VER_RE = re.compile(r"\bGLIBC_(\d+(?:\.\d+)+)\b")
NEEDED_RE = re.compile(r"\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]")


def parse_ver_tuple(ver_str: str) -> tuple[int, ...]:
    return tuple(int(part) for part in ver_str.strip().split("."))


def compare_glibc_le_228(ver_str: str) -> bool:
    parts = parse_ver_tuple(ver_str)
    lhs = (parts + (0, 0, 0))[:3]
    rhs = (MAX_ALLOWED_GLIBC + (0, 0, 0))[:3]
    return lhs <= rhs


def audit_runtime_tree(extracted_dir: Path) -> dict[str, object]:
    lib_dir = extracted_dir / "lib"
    if not lib_dir.is_dir():
        raise RuntimeError(f"Missing runtime lib directory: {lib_dir}")

    present_entries = set(os.listdir(lib_dir))
    real_so_files = sorted(
        p for p in lib_dir.iterdir()
        if p.is_file() and not p.is_symlink() and (".so" in p.name)
    )
    if not real_so_files:
        raise RuntimeError(f"No ELF shared objects found under {lib_dir}")

    all_glibc_versions: set[str] = set()
    per_file: dict[str, dict[str, object]] = {}

    for so_path in real_so_files:
        head = so_path.read_bytes()[:4]
        if head != b"\x7fELF":
            raise RuntimeError(f"{so_path.name} is not a valid ELF binary")

        readelf_v = subprocess.check_output(
            ["readelf", "--version-info", str(so_path)],
            text=True,
        )
        objdump_t = subprocess.check_output(
            ["objdump", "-T", str(so_path)],
            text=True,
        )
        readelf_d = subprocess.check_output(
            ["readelf", "-d", str(so_path)],
            text=True,
        )

        file_glibc = set(GLIBC_VER_RE.findall(readelf_v)) | set(GLIBC_VER_RE.findall(objdump_t))
        violations = sorted(
            (v for v in file_glibc if not compare_glibc_le_228(v)),
            key=parse_ver_tuple,
        )
        if violations:
            raise RuntimeError(
                f"ABI violation in {so_path.name}: requires GLIBC versions > 2.28: {violations}"
            )

        needed = NEEDED_RE.findall(readelf_d)
        unresolved_private = [
            soname for soname in needed
            if soname not in SYSTEM_ALLOW and soname not in present_entries
        ]
        if unresolved_private:
            raise RuntimeError(
                f"Unresolved non-system DT_NEEDED in {so_path.name}: {unresolved_private}"
            )

        all_glibc_versions |= file_glibc
        file_max = (
            max(file_glibc, key=parse_ver_tuple)
            if file_glibc
            else "0.0"
        )
        per_file[so_path.name] = {
            "needed": needed,
            "glibcMax": file_max,
            "glibcVersions": sorted(file_glibc, key=parse_ver_tuple),
        }

    if not all_glibc_versions:
        raise RuntimeError("Failed to extract any GLIBC_* symbol versions from runtime .so files")

    overall_max = max(all_glibc_versions, key=parse_ver_tuple)
    if not compare_glibc_le_228(overall_max):
        raise RuntimeError(f"Overall max GLIBC_{overall_max} exceeds 2.28 baseline")

    rt_info_path = extracted_dir / "runtime-info.json"
    if rt_info_path.is_file():
        rt_info = json.loads(rt_info_path.read_text(encoding="utf-8"))
        rec_base = str(rt_info.get("glibcBaseline") or "")
        rec_max = str(rt_info.get("glibcMaxRequired") or "")
        if not rec_base or not compare_glibc_le_228(rec_base):
            raise RuntimeError(f"runtime-info.json glibcBaseline invalid or > 2.28: {rec_base!r}")
        if rec_max != overall_max:
            raise RuntimeError(
                f"runtime-info.json glibcMaxRequired {rec_max!r} != measured {overall_max!r}"
            )

    prov_path = extracted_dir / "PROVENANCE.json"
    if not prov_path.is_file():
        raise RuntimeError(f"Missing PROVENANCE.json in {extracted_dir}")

    return {
        "ok": True,
        "glibcMaxRequired": overall_max,
        "maxAllowedGlibc": "2.28",
        "files": per_file,
    }


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(f"Usage: {sys.argv[0]} <extracted-runtime-dir>")
    summary = audit_runtime_tree(Path(sys.argv[1]).resolve())
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
