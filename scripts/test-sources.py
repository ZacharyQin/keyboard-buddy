#!/usr/bin/env python3
"""Verify generated runtime/source archives, deterministic hashes, and real @decky/api LGPL-2.1 relinking."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from package_files import API_PREFIX, archive_content_manifest, package  # noqa: E402

ALLOWED_RUNTIME_ELF = {"keyboard-buddy/bin/keyboard-buddy-core"}


def _resolve_node_bin_dir() -> Path:
    node = shutil.which("node")
    if not node:
        raise SystemExit("node (>= 22) is required on PATH to verify LGPL relinking")
    ver = subprocess.check_output([node, "--version"], text=True).strip()
    major = int(ver.lstrip("v").split(".")[0])
    if major < 22:
        raise SystemExit(f"Node 22+ is required for source relink verification, got {ver}")
    return Path(node).resolve().parent


def verify_lgpl_decky_api_relink(source_zip: Path, version: str) -> None:
    """Extract -sources.zip into an isolated temp directory, modify third-party/decky-api/src/index.ts,
    recompile @decky/api via tsc, relink @decky/api into node_modules/@decky/api, run Rollup + package-plugin.py,
    and assert the modified LGPL library code propagates into both rebuilt release ZIPs.
    """
    node_bin_dir = _resolve_node_bin_dir()
    host_nm = (ROOT / "node_modules").resolve()
    if not host_nm.is_dir():
        raise SystemExit("node_modules is required on build host for offline LGPL relink verification")

    with tempfile.TemporaryDirectory(prefix="kb-lgpl-relink-") as tmp:
        checkout = Path(tmp) / "extracted"
        checkout.mkdir(parents=True)
        with zipfile.ZipFile(source_zip) as zf:
            zf.extractall(checkout)

        # Stage prebuilt native core artifacts (Rust core build is orthogonal to JS LGPL relinking)
        bin_dir = checkout / "bin"
        bin_dir.mkdir(parents=True, exist_ok=True)
        for name in ("keyboard-buddy-core", "backend.json", "rust-notices.json"):
            src_bin = ROOT / "bin" / name
            if not src_bin.is_file():
                raise SystemExit(f"Missing {src_bin} — run `pnpm build` before `test-sources.py`")
            shutil.copy2(src_bin, bin_dir / name)
        (bin_dir / "keyboard-buddy-core").chmod(0o755)

        # Wire isolated node_modules where @decky/api points EXCLUSIVELY to extracted third-party/decky-api!
        nm = checkout / "node_modules"
        nm.mkdir()
        for entry in host_nm.iterdir():
            if entry.name == "@decky":
                scoped = nm / "@decky"
                scoped.mkdir()
                for sub in entry.iterdir():
                    if sub.name == "api":
                        continue
                    os.symlink(sub.resolve(), scoped / sub.name)
                os.symlink(checkout / "third-party" / "decky-api", scoped / "api")
            else:
                os.symlink(entry.resolve() if entry.name != ".bin" else entry, nm / entry.name)

        env = os.environ.copy()
        env["PATH"] = f"{nm / '.bin'}{os.pathsep}{node_bin_dir}{os.pathsep}{env.get('PATH', '')}"

        # Inject a verifiable LGPL modification into third-party/decky-api/src/index.ts
        marker = "KB_LGPL_RELINK_MARKER_1_1_3"
        api_index_ts = checkout / "third-party" / "decky-api" / "src" / "index.ts"
        orig_ts = api_index_ts.read_text(encoding="utf-8")
        if "export function callable" in orig_ts:
            patched_ts = orig_ts.replace(
                "export function callable",
                f"(globalThis as any).__kbLgplRelink = {marker!r};\nexport function callable",
                1,
            )
        else:
            patched_ts = f"(globalThis as any).__kbLgplRelink = {marker!r};\n" + orig_ts
        api_index_ts.write_text(patched_ts, encoding="utf-8")

        tsc_bin = nm / ".bin" / "tsc"
        rollup_bin = nm / ".bin" / "rollup"
        subprocess.run(
            [str(tsc_bin), "--project", str(checkout / "third-party/decky-api/tsconfig.json")],
            cwd=checkout,
            env=env,
            check=True,
        )
        rebuilt_api_js = (checkout / "third-party/decky-api/dist/index.js").read_text(encoding="utf-8")
        if marker not in rebuilt_api_js:
            raise SystemExit("tsc did not emit modified third-party/decky-api/dist/index.js")

        # H-A02 verification: Create a real Linux Python venv `.venv-build` (with symlinks such as
        # bin/python3 and lib64 -> lib plus a simulated ziglang binary) exactly as instructed in
        # licenses/REBUILD.txt, then verify Rollup (`license-sources.py`) and `package-plugin.py`
        # neither fail on `.venv-build` symlinks nor leak `.venv-build` into either output ZIP.
        venv_build = checkout / ".venv-build"
        subprocess.run([sys.executable, "-m", "venv", "--without-pip", str(venv_build)], check=True)
        zig_sim_dir = venv_build / "lib" / "ziglang"
        zig_sim_dir.mkdir(parents=True, exist_ok=True)
        (zig_sim_dir / "zig").write_bytes(b"\x7fELF\x02simulated-zig")
        if not (venv_build / "lib64").exists():
            os.symlink("lib", venv_build / "lib64")

        subprocess.run([str(rollup_bin), "-c"], cwd=checkout, env=env, check=True)
        subprocess.run([sys.executable, str(checkout / "scripts/package-plugin.py")], cwd=checkout, env=env, check=True)

        relinked_runtime = checkout / "dist" / f"keyboard-buddy-{version}.zip"
        relinked_sources = checkout / "dist" / f"keyboard-buddy-{version}-sources.zip"
        with zipfile.ZipFile(relinked_runtime) as rzf:
            rt_names = rzf.namelist()
            bundled_js = rzf.read("keyboard-buddy/dist/index.js").decode("utf-8")
            if marker not in bundled_js:
                raise SystemExit("Relinked runtime bundle dist/index.js did not incorporate modified third-party/decky-api")
            if any(n.startswith("keyboard-buddy/third-party/") for n in rt_names):
                raise SystemExit("Relinked runtime ZIP leaked third-party/ sources")
            if any(".venv" in n or "ziglang" in n for n in rt_names):
                raise SystemExit("Relinked runtime ZIP leaked .venv-build contents")
        with zipfile.ZipFile(relinked_sources) as szf:
            src_names = szf.namelist()
            repacked_ts = szf.read("third-party/decky-api/src/index.ts").decode("utf-8")
            if marker not in repacked_ts:
                raise SystemExit("Repackaged -sources.zip did not retain modified third-party/decky-api/src/index.ts")
            if any(".venv" in n or "ziglang" in n for n in src_names):
                raise SystemExit(f"Repackaged -sources.zip leaked .venv-build contents: {[n for n in src_names if '.venv' in n]}")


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
            "keyboard-buddy/plugin.json",
            "keyboard-buddy/package.json",
            "keyboard-buddy/main.py",
            "keyboard-buddy/LICENSE",
            "keyboard-buddy/dist/index.js",
            "keyboard-buddy/dist/notices.json",
            "keyboard-buddy/bin/keyboard-buddy-core",
            "keyboard-buddy/bin/backend.json",
            "keyboard-buddy/licenses/LGPL-2.1.txt",
            "keyboard-buddy/licenses/REBUILD.txt",
            "keyboard-buddy/licenses/CC-BY-4.0.txt",
            "keyboard-buddy/licenses/CC-BY-SA-4.0.txt",
            "keyboard-buddy/licenses/Font-Awesome-5.txt",
            "keyboard-buddy/licenses/React-Icons-MIT.txt",
            "keyboard-buddy/licenses/React-MIT.txt",
        }
        if not required.issubset(names):
            raise SystemExit(f"runtime ZIP missing members: {sorted(required - set(names))}")
        if "keyboard-buddy/licenses/Decky-API-MIT.txt" in names:
            raise SystemExit("runtime ZIP still contains obsolete Decky-API-MIT.txt")
        if "keyboard-buddy/licenses/decky-api-tsconfig.json" in names:
            raise SystemExit("runtime ZIP must not include decky-api-tsconfig.json")
        for entry in archive.infolist():
            path = PurePosixPath(entry.filename)
            if (
                path.is_absolute()
                or ".." in path.parts
                or "\\" in entry.filename
                or stat.S_ISLNK(entry.external_attr >> 16)
            ):
                raise SystemExit(f"unsafe runtime member: {entry.filename}")
            payload = archive.read(entry)
            if entry.filename in ALLOWED_RUNTIME_ELF:
                if not payload.startswith(b"\x7fELF\x02"):
                    raise SystemExit(f"expected ELF64 binary for {entry.filename}")
                if ((entry.external_attr >> 16) & 0o111) == 0:
                    raise SystemExit(f"runtime binary lacks executable permissions: {entry.filename}")
                continue
            if (
                path.suffix in {".so", ".rs"}
                or path.name in {"Cargo.toml"}
                or payload.startswith(b"\x7fELF")
                or re.search(rb"sourceMappingURL\s*=", payload)
            ):
                raise SystemExit(f"forbidden runtime member: {entry.filename}")

    with zipfile.ZipFile(source) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or archive.testzip() is not None:
            raise SystemExit("source ZIP has duplicate or damaged members")
        for entry in archive.infolist():
            path = PurePosixPath(entry.filename)
            if (
                path.is_absolute()
                or ".." in path.parts
                or "\\" in entry.filename
                or stat.S_ISLNK(entry.external_attr >> 16)
            ):
                raise SystemExit(f"unsafe source member: {entry.filename}")
        for forbidden_src in (
            "bin/keyboard-buddy-core",
            "backend-rs/csrc/c-api.h",
            "scripts/build-voice-offline/csrc/c-api.h",
            "licenses/Decky-API-MIT.txt",
        ):
            if forbidden_src in names:
                raise SystemExit(f"source ZIP must not include {forbidden_src}")
        expected = {
            "package.json",
            "plugin.json",
            "main.py",
            "README.md",
            "rust-toolchain.toml",
            "requirements-build.txt",
            ".cargo/config.toml",
            "backend-rs/Cargo.toml",
            "backend-rs/Cargo.lock",
            "backend-rs/build.rs",
            "backend-rs/src/main.rs",
            "backend-rs/csrc/kb_swipe_ctc.c",
            "backend-rs/csrc/kb_ptrie.c",
            "backend-rs/csrc/para_shim.c",
            "scripts/backend_build.py",
            "scripts/zig-cc.py",
            "scripts/package_files.py",
            "scripts/license-sources.py",
            "scripts/license-notices.mjs",
            "licenses/LGPL-2.1.txt",
            "licenses/REBUILD.txt",
            "licenses/decky-api-tsconfig.json",
            API_PREFIX + "package.json",
            API_PREFIX + "LICENSE",
            API_PREFIX + "README.md",
            API_PREFIX + "tsconfig.json",
            API_PREFIX + "src/index.ts",
            API_PREFIX + "src/types.ts",
            API_PREFIX + "dist/index.js",
        }
        if not expected.issubset(names):
            raise SystemExit(f"source ZIP missing members: {sorted(expected - set(names))}")
        api_pkg = json.loads(archive.read(API_PREFIX + "package.json"))
        if api_pkg.get("name") != "@decky/api" or api_pkg.get("version") != "1.1.3" or api_pkg.get("license") != "LGPL-2.1":
            raise SystemExit(f"source ZIP carries unexpected @decky/api metadata: {api_pkg}")

    verify_lgpl_decky_api_relink(source, version)

    before_runtime = archive_content_manifest(runtime)
    before_source = archive_content_manifest(source)
    package(ROOT, runtime)
    after_runtime = archive_content_manifest(runtime)
    after_source = archive_content_manifest(source)
    if before_runtime != after_runtime or before_source != after_source:
        raise SystemExit("archive content hashes are not reproducible")
    print(
        f"test:sources PASSED (including temp-dir LGPL-2.1 @decky/api relink & repackage): "
        f"runtime={hashlib.sha256(runtime.read_bytes()).hexdigest()} "
        f"source={hashlib.sha256(source.read_bytes()).hexdigest()}"
    )


if __name__ == "__main__":
    main()
