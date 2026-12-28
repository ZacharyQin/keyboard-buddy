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
MIN_STDLIB_COPYRIGHT_CHARS = 100_000
COPYRIGHT_LINE_RE = re.compile(
    r"^\s*(?:(?:\*|//|#)\s*)?Copyright\s+(?:(?:\([cC]\)|©)\s*(?:\d{4}\b[^\n]*|[A-Z][\w .,&'<>@-]+)|\d{4}\b[^\n]*)"
)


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


def _resolve_rustc(env: dict[str, str]) -> str:
    explicit = env.get("KB_RUSTC") or env.get("POWER_RUSTC") or env.get("RUSTC")
    if explicit:
        return explicit
    default_rustc = shutil.which("rustc", path=env.get("PATH"))
    if default_rustc:
        try:
            ver = subprocess.check_output([default_rustc, "--version"], env=env, text=True).split()[1]
            if ver == "1.89.0":
                return default_rustc
        except Exception:
            pass
    rustup = shutil.which("rustup", path=env.get("PATH"))
    if rustup:
        try:
            candidate = subprocess.check_output(
                [rustup, "which", "--toolchain", "1.89.0", "rustc"],
                env=env,
                text=True,
                stderr=subprocess.DEVNULL,
            ).strip()
            if candidate:
                return candidate
        except Exception:
            pass
    return default_rustc or "rustc"


def _ensure_zig(env: dict[str, str]) -> None:
    if env.get("KB_ZIG") or env.get("POWER_ZIG") or shutil.which("zig", path=env.get("PATH")):
        return
    for local_venv in (ROOT / ".venv-build/bin", ROOT / ".venv-test/bin"):
        py = local_venv / "python3"
        if py.is_file():
            chk = subprocess.run(
                [str(py), "-m", "ziglang", "version"],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            if chk.returncode == 0:
                env["PATH"] = f"{local_venv}{os.pathsep}{env.get('PATH', '')}"
                return
    for py_cmd in (sys.executable, "python3"):
        chk = subprocess.run(
            [py_cmd, "-m", "ziglang", "version"],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if chk.returncode == 0:
            return
    raise RuntimeError(
        "Portable release builds require Zig 0.14.1 (install `pip install -r requirements-build.txt` or set KB_ZIG)"
    )


def environment() -> tuple[dict[str, str], str, Path]:
    env = os.environ.copy()
    zig_wrapper = ROOT / "scripts/zig-cc.py"
    zig_wrapper.chmod(0o755)

    rustc_bin = _resolve_rustc(env)
    env["RUSTC"] = rustc_bin
    rustc_path = Path(rustc_bin)
    if rustc_path.is_absolute():
        cargo_sibling = rustc_path.parent / "cargo"
        if cargo_sibling.is_file() and not env.get("CARGO"):
            env["CARGO"] = str(cargo_sibling)
        env["PATH"] = f"{rustc_path.parent}{os.pathsep}{env.get('PATH', '')}"

    rustc_ver = subprocess.check_output([rustc_bin, "--version"], env=env, text=True).split()[1]
    if rustc_ver != "1.89.0":
        raise RuntimeError(
            f"Portable release builds require Rust 1.89.0, got {rustc_ver} (set KB_RUSTC or install Rust 1.89.0)"
        )

    _ensure_zig(env)
    env.update(
        CC=str(zig_wrapper),
        CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=str(zig_wrapper),
    )

    target_dir = Path(env.get("CARGO_TARGET_DIR") or str(CRATE / "target/steam"))
    env["CARGO_TARGET_DIR"] = str(target_dir)
    env.pop("RUSTFLAGS", None)
    env["CARGO_ENCODED_RUSTFLAGS"] = f"--remap-path-prefix={ROOT}=/keyboard-buddy"
    return env, rustc_ver, target_dir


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
    path = sysroot / "share/doc/rust/COPYRIGHT-library.html"
    if not path.is_file():
        raise RuntimeError(f"Missing version-matched Rust standard library copyright document at {path}")
    html = path.read_text(encoding="utf-8")
    if "Copyright notices for The Rust Standard Library" not in html:
        raise ValueError("Invalid Rust standard library copyright document header")
    parser = Plain()
    parser.feed(html)
    doc_text = "".join(parser.parts).strip()
    if len(doc_text) < MIN_STDLIB_COPYRIGHT_CHARS:
        raise ValueError(
            f"Rust standard library copyright text is unexpectedly truncated ({len(doc_text)} chars < {MIN_STDLIB_COPYRIGHT_CHARS})"
        )
    docs: list[dict[str, str]] = [{"title": "COPYRIGHT-library", "text": doc_text}]
    for extra_lic in ("Unicode-3.0.txt", "BSD-2-Clause.txt"):
        extra_path = sysroot / "share/doc/rust/licenses" / extra_lic
        if not extra_path.is_file():
            raise RuntimeError(f"Missing Rust standard library companion license text at {extra_path}")
        extra_txt = extra_path.read_text(encoding="utf-8").strip()
        if len(extra_txt) < 800:
            raise ValueError(f"Truncated Rust standard library companion license text: {extra_path}")
        docs.append({"title": extra_lic, "text": extra_txt})
    return {
        "id": "rust-standard-library",
        "name": "Rust standard library",
        "version": rustc_ver,
        "group": "bundled",
        "host": False,
        "license": "(Apache-2.0 OR MIT) AND Unicode-3.0 AND BSD-2-Clause",
        "source": f"https://github.com/rust-lang/rust/tree/{rustc_ver}/library",
        "attribution": "The Rust Project Contributors",
        "documents": docs,
    }


def extract_copyright_lines(documents: list[dict[str, str]]) -> str:
    found: list[str] = []
    for doc in documents:
        for raw_line in str(doc["text"]).splitlines():
            line = raw_line.strip()
            if "[" in line and "]" in line and any(tok in line.lower() for tok in ("[year]", "[yyyy]", "[fullname]", "[name of")):
                continue
            if COPYRIGHT_LINE_RE.match(raw_line):
                cleaned = re.sub(r"^(?:\*|//|#)\s*", "", line).strip()
                if cleaned:
                    found.append(cleaned)
    return "\n".join(dict.fromkeys(found))


def _resolve_cargo_offline_flags(cargo_cmd: str, env: dict[str, str]) -> list[str]:
    mode = str(env.get("KB_CARGO_OFFLINE") or "").strip().lower()
    if mode in ("1", "true", "yes"):
        return ["--offline"]
    if mode in ("0", "false", "no"):
        return []
    cargo_home = Path(env.get("CARGO_HOME") or (Path.home() / ".cargo"))
    if not (cargo_home / "registry/cache").is_dir():
        return []
    probe = subprocess.run(
        [
            cargo_cmd,
            "metadata",
            "--manifest-path",
            str(CRATE / "Cargo.toml"),
            "--locked",
            "--offline",
            "--format-version",
            "1",
            "--filter-platform",
            TARGET,
        ],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return ["--offline"] if probe.returncode == 0 else []


def crate_notices(env: dict[str, str], rustc_ver: str) -> list[dict[str, object]]:
    cargo_cmd = env.get("CARGO", "cargo")
    offline_flags = _resolve_cargo_offline_flags(cargo_cmd, env)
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
            if p.is_file()
            and re.match(r"^(?:licen[cs]e|copying|notices?|(?:third[_-]party[_-])?notices?)([._-]|$)", p.name, re.I)
        ]
        if package.get("license_file"):
            lf = directory / package["license_file"]
            if lf.is_file():
                files.append(lf)
        documents = [
            {"title": p.relative_to(directory).as_posix(), "text": p.read_text(encoding="utf-8", errors="strict")}
            for p in sorted(set(files))
        ]
        raw_license = str(package.get("license") or "").strip()
        if not documents or not raw_license:
            raise ValueError("Missing locked crate license: " + package["name"])

        crate_license = raw_license.replace("/", " OR ")
        primary_docs = list(documents)

        if package["name"] == "libdbus-sys":
            copying = directory / "vendor/dbus/COPYING"
            dbus_src_dir = directory / "vendor/dbus/dbus"
            if not copying.is_file() or not dbus_src_dir.is_dir():
                raise ValueError("libdbus-sys vendored libdbus COPYING or source directory is missing")
            documents.append(
                {
                    "title": "Bundled libdbus COPYING (AFL-2.1 selected)",
                    "text": copying.read_text(encoding="utf-8", errors="strict"),
                }
            )
            retained_headers: list[str] = []
            for p in sorted(dbus_src_dir.glob("*")):
                if p.suffix not in (".c", ".h") or not p.is_file():
                    continue
                content = p.read_text(encoding="utf-8", errors="strict")
                blocks = [m.group(0) for m in re.finditer(r"/\*[\s\S]*?\*/", content[:4096]) if "Copyright" in m.group(0)]
                if blocks:
                    retained_headers.append(f"{p.name}\n" + "\n".join(blocks))
            if not retained_headers:
                raise ValueError("Failed to extract retained C source copyright headers from vendored libdbus")
            documents.append(
                {
                    "title": "Bundled libdbus retained source notices",
                    "text": "\n\n".join(retained_headers),
                }
            )
            crate_license = "Apache-2.0 OR MIT AND AFL-2.1"

        known_crate_attributions = {
            "serde_json": "Erick Tryzelaar, David Tolnay, and Serde Contributors",
        }
        attribution = extract_copyright_lines(documents if package["name"] == "libdbus-sys" else primary_docs)
        if not attribution:
            authors = [str(a).strip() for a in (package.get("authors") or []) if str(a).strip()]
            attribution = ", ".join(authors)
        if not attribution:
            attribution = known_crate_attributions.get(package["name"], "")
        if not attribution:
            raise ValueError("Missing copyright or author attribution for locked crate: " + package["name"])

        entries.append(
            {
                "id": f"rust:{package['name']}:{package['version']}",
                "name": package["name"],
                "version": package["version"],
                "group": "bundled",
                "host": False,
                "license": crate_license,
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

    env, rustc_ver, target_dir = environment()
    cargo_cmd = env.get("CARGO", "cargo")
    offline_flags = _resolve_cargo_offline_flags(cargo_cmd, env)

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

    executable = target_dir / TARGET / "release/keyboard-buddy-core"
    binary = executable.read_bytes()
    if binary[:5] != b"\x7fELF\x02" or int.from_bytes(binary[18:20], "little") != 62:
        raise ValueError("Not an ELF64 x86-64 backend")

    symbols = subprocess.check_output(["objdump", "-T", str(executable)], text=True)
    versions = {tuple(map(int, v.split("."))) for v in re.findall(r"GLIBC_([0-9.]+)", symbols)}
    if not versions or max(versions) > (2, 31):
        raise ValueError(f"Backend exceeds glibc 2.31 ABI ceiling: {max(versions) if versions else 'none'}")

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
