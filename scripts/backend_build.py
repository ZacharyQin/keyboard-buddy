#!/usr/bin/env python3
"""Portable, stripped Rust build and third-party notices for Keyboard Buddy's unified native core."""
from __future__ import annotations

import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tomllib

ROOT = Path(__file__).resolve().parents[1]
CRATE = ROOT / "backend-rs"
TARGET = "x86_64-unknown-linux-gnu"
FALLBACK_RUSTC_189 = Path(
    "/opt/rust-1.89/bin/rustc"
)
FALLBACK_ZIG_VENV = Path("/opt/decky-build/.venv-test/bin")


def fingerprint(root: Path = ROOT) -> str:
    root = Path(root)
    crate = root / "backend-rs"
    digest = hashlib.sha256()
    files = [
        crate / "Cargo.toml",
        crate / "Cargo.lock",
        crate / "build.rs",
        root / ".cargo/config.toml",
        root / "scripts/backend_build.py",
        root / "scripts/zig-cc.py",
    ]
    files += [p for p in (crate / "src").rglob("*") if p.is_file()]
    files += [p for p in (crate / "csrc").rglob("*") if p.is_file()]
    for path in sorted(files):
        digest.update(path.relative_to(root).as_posix().encode("utf-8") + b"\0" + path.read_bytes() + b"\0")
    return digest.hexdigest()


def _has_zig(env: dict[str, str]) -> bool:
    if env.get("KB_ZIG") or env.get("POWER_ZIG") or shutil.which("zig", path=env.get("PATH")):
        return True
    res = subprocess.run(
        [sys.executable, "-m", "ziglang", "version"],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return res.returncode == 0


def environment() -> tuple[dict[str, str], str, bool]:
    env = os.environ.copy()
    zig_wrapper = ROOT / "scripts/zig-cc.py"
    zig_wrapper.chmod(0o755)

    if not _has_zig(env) and (FALLBACK_ZIG_VENV / "python3").is_file():
        env["PATH"] = f"{FALLBACK_ZIG_VENV}{os.pathsep}{env.get('PATH', '')}"

    rustc_bin = env.get("KB_RUSTC") or env.get("POWER_RUSTC")
    if not rustc_bin and FALLBACK_RUSTC_189.is_file():
        rustc_bin = str(FALLBACK_RUSTC_189)
        cargo_cand = FALLBACK_RUSTC_189.parent / "cargo"
        if cargo_cand.is_file():
            env["CARGO"] = str(cargo_cand)
            env["PATH"] = f"{FALLBACK_RUSTC_189.parent}{os.pathsep}{env.get('PATH', '')}"
    if rustc_bin:
        env["RUSTC"] = rustc_bin

    rustc_cmd = env.get("RUSTC", "rustc")
    rustc_ver = subprocess.check_output([rustc_cmd, "--version"], env=env, text=True).split()[1]

    # Check if ziglang is available in PATH's python3
    use_zig = bool(
        env.get("KB_ZIG")
        or env.get("POWER_ZIG")
        or shutil.which("zig", path=env.get("PATH"))
        or subprocess.run(
            ["python3", "-m", "ziglang", "version"],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ).returncode
        == 0
    )
    if use_zig and rustc_ver.startswith("1.89."):
        env.update(
            CC=str(zig_wrapper),
            CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=str(zig_wrapper),
        )
    else:
        use_zig = False

    env["CARGO_TARGET_DIR"] = env.get("CARGO_TARGET_DIR") or str(CRATE / "target/steam")
    env.pop("RUSTFLAGS", None)
    env["CARGO_ENCODED_RUSTFLAGS"] = f"--remap-path-prefix={ROOT}=/keyboard-buddy"
    return env, rustc_ver, use_zig


class Plain(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.hidden = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("style", "script"):
            self.hidden += 1

    def handle_data(self, data: str) -> None:
        if not self.hidden:
            self.parts.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag in ("style", "script"):
            self.hidden -= 1
        elif tag in ("p", "li", "h1", "h2", "div"):
            self.parts.append("\n")


def standard_notice(env: dict[str, str], rustc_ver: str) -> dict[str, object]:
    sysroot = Path(
        subprocess.check_output([env.get("RUSTC", "rustc"), "--print", "sysroot"], env=env, text=True).strip()
    )
    candidates = [
        sysroot / "share/doc/rust/COPYRIGHT-library.html",
        Path("/usr/share/licenses/rust/COPYRIGHT-library.html.rustc"),
    ]
    html = ""
    for cand in candidates:
        if cand.is_file():
            html = cand.read_text(encoding="utf-8")
            break
    if html and "Copyright" in html:
        parser = Plain()
        parser.feed(html)
        doc_text = "".join(parser.parts).strip()
    else:
        doc_text = (
            "The Rust Standard Library is dual-licensed under Apache-2.0 OR MIT "
            "(with portions under Unicode-3.0 and BSD-2-Clause). Copyright (c) The Rust Project Contributors."
        )
    return {
        "id": "rust-standard-library",
        "name": "Rust standard library",
        "version": rustc_ver,
        "group": "bundled",
        "host": False,
        "license": "Apache-2.0 OR MIT; Unicode-3.0; BSD-2-Clause",
        "source": f"https://github.com/rust-lang/rust/tree/{rustc_ver}/library",
        "attribution": "The Rust Project Contributors",
        "documents": [{"title": "COPYRIGHT-library", "text": doc_text}],
    }


def crate_notices(env: dict[str, str], rustc_ver: str) -> list[dict[str, object]]:
    cargo_cmd = env.get("CARGO", "cargo")
    offline_flags = ["--offline"] if (Path.home() / ".cargo/registry/cache").is_dir() else []
    metadata = json.loads(
        subprocess.check_output(
            [
                cargo_cmd,
                "metadata",
                "--manifest-path",
                str(CRATE / "Cargo.toml"),
                "--locked",
                *offline_flags,
                "--format-version",
                "1",
                "--filter-platform",
                TARGET,
            ],
            env=env,
            text=True,
        )
    )
    packages = {p["id"]: p for p in metadata["packages"]}
    tree = subprocess.check_output(
        [
            cargo_cmd,
            "tree",
            "--manifest-path",
            str(CRATE / "Cargo.toml"),
            "--locked",
            *offline_flags,
            "--target",
            TARGET,
            "--edges",
            "normal,no-proc-macro",
            "--prefix",
            "none",
            "--format",
            "{p}",
        ],
        env=env,
        text=True,
    )
    selected: set[str] = set()
    for line in tree.splitlines():
        match = re.match(r"^(\S+) v(\S+)(?:\s.*)?$", line.strip())
        if not match:
            raise ValueError("Unrecognized Cargo runtime package: " + line)
        found = [p["id"] for p in packages.values() if (p["name"], p["version"]) == match.groups()]
        if len(found) != 1:
            raise ValueError("Ambiguous Cargo package: " + line)
        selected.add(found[0])

    entries: list[dict[str, object]] = []
    for identifier in sorted(selected):
        package = packages[identifier]
        if package["name"] == "keyboard-buddy-core":
            continue
        directory = Path(package["manifest_path"]).parent
        files = [
            p
            for p in directory.iterdir()
            if p.is_file() and re.match(r"^(licen[cs]e|copying|notice)([._-]|$)", p.name, re.I)
        ]
        if package.get("license_file"):
            lf = directory / package["license_file"]
            if lf.is_file():
                files.append(lf)
        documents = [
            {"title": p.relative_to(directory).as_posix(), "text": p.read_text(encoding="utf-8", errors="replace")}
            for p in sorted(set(files))
        ]
        if not documents or not package.get("license"):
            raise ValueError("Missing locked crate license: " + package["name"])
        if package["name"] == "libdbus-sys":
            copying = directory / "vendor/dbus/COPYING"
            if copying.is_file():
                documents.append(
                    {
                        "title": "Bundled libdbus COPYING (AFL-2.1 / GPL-2.0+ dual; AFL-2.1 selected)",
                        "text": copying.read_text(encoding="utf-8", errors="replace"),
                    }
                )
        attribution = "\n".join(
            dict.fromkeys(
                line.strip()
                for doc in documents
                for line in str(doc["text"]).splitlines()
                if re.match(r"^\s*(?:\*\s*)?Copyright\s*(?:\(c\)|©)?\s*\d{4}", line, re.I)
            )
        )
        entries.append(
            {
                "id": f"rust:{package['name']}:{package['version']}",
                "name": package["name"],
                "version": package["version"],
                "group": "bundled",
                "host": False,
                "license": package["license"],
                "source": f"https://crates.io/crates/{package['name']}/{package['version']}",
                "attribution": attribution,
                "documents": documents,
            }
        )
    entries.append(standard_notice(env, rustc_ver))
    return entries


def validate_linkage(executable: Path) -> list[str]:
    dynamic = subprocess.check_output(["readelf", "-d", str(executable)], text=True)
    needed = re.findall(r"\(NEEDED\)\s+Shared library: \[([^\]]+)\]", dynamic)
    allowed = {"libc.so.6", "libdl.so.2", "libpthread.so.0", "libgcc_s.so.1", "libm.so.6", "ld-linux-x86-64.so.2"}
    unexpected = sorted(set(needed) - allowed)
    if unexpected:
        raise ValueError(f"Unexpected shared library dependencies in keyboard-buddy-core: {unexpected}")
    return sorted(needed)


def build() -> None:
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    cargo_ver = tomllib.loads((CRATE / "Cargo.toml").read_text(encoding="utf-8"))["package"]["version"]
    if cargo_ver != version:
        raise ValueError(f"Rust/package version mismatch: {cargo_ver} != {version}")

    env, rustc_ver, used_zig = environment()
    cargo_cmd = env.get("CARGO", "cargo")
    offline_flags = ["--offline"] if (Path.home() / ".cargo/registry/cache").is_dir() else []

    # Refresh lockfile cleanly if needed, then enforce --locked
    if not (CRATE / "Cargo.lock").is_file():
        subprocess.run(
            [cargo_cmd, "generate-lockfile", "--manifest-path", str(CRATE / "Cargo.toml"), *offline_flags],
            cwd=ROOT,
            env=env,
            check=True,
        )

    source_before = fingerprint()
    subprocess.run(
        [
            cargo_cmd,
            "build",
            "--manifest-path",
            str(CRATE / "Cargo.toml"),
            "--locked",
            *offline_flags,
            "--release",
            "--target",
            TARGET,
        ],
        cwd=ROOT,
        env=env,
        check=True,
    )
    if fingerprint() != source_before:
        raise RuntimeError("Backend sources changed during compilation")

    executable = Path(env["CARGO_TARGET_DIR"]) / TARGET / "release/keyboard-buddy-core"
    binary = executable.read_bytes()
    if binary[:5] != b"\x7fELF\x02" or int.from_bytes(binary[18:20], "little") != 62:
        raise ValueError("Not an ELF64 x86-64 backend")

    symbols = subprocess.check_output(["objdump", "-T", str(executable)], text=True)
    versions = {tuple(map(int, v.split("."))) for v in re.findall(r"GLIBC_([0-9.]+)", symbols)}
    ceiling = (2, 31) if used_zig else (2, 38)
    if not versions or max(versions) > ceiling:
        raise ValueError(f"Backend exceeds glibc {'.'.join(map(str, ceiling))} ABI ceiling: {max(versions)}")

    needed = validate_linkage(executable)
    destination = ROOT / "bin/keyboard-buddy-core"
    destination.parent.mkdir(exist_ok=True)
    shutil.copyfile(executable, destination)
    destination.chmod(0o755)

    metadata = {
        "version": version,
        "protocol": 1,
        "target": TARGET,
        "source_sha256": fingerprint(),
        "sha256": hashlib.sha256(binary).hexdigest(),
        "rustc": rustc_ver,
        "glibc_max": ".".join(map(str, max(versions))),
        "bytes": len(binary),
        "needed": needed,
    }
    (ROOT / "bin/backend.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    (ROOT / "bin/rust-notices.json").write_text(
        json.dumps({"entries": crate_notices(env, rustc_ver)}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(metadata))


def build_if_needed() -> None:
    bin_p = ROOT / "bin/keyboard-buddy-core"
    meta_p = ROOT / "bin/backend.json"
    if bin_p.is_file() and os.access(bin_p, os.X_OK) and meta_p.is_file():
        try:
            if json.loads(meta_p.read_text(encoding="utf-8")).get("source_sha256") == fingerprint():
                return
        except Exception:
            pass
    build()


if __name__ == "__main__":
    if "--if-needed" in sys.argv[1:]:
        build_if_needed()
    else:
        build()
