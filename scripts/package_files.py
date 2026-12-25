#!/usr/bin/env python3
"""Build deterministic Keyboard Buddy runtime and matching-source archives."""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import tempfile
import zipfile


VERSION_RE = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")
ZIP_TIME = (2020, 1, 1, 0, 0, 0)
RUNTIME_FILES = (
    "plugin.json",
    "package.json",
    "main.py",
    "LICENSE",
    "dist/index.js",
    "dist/notices.json",
    "bin/keyboard-buddy-core",
    "bin/backend.json",
)
ALLOWED_ELF_MEMBERS = frozenset({"bin/keyboard-buddy-core"})
EXECUTABLE_RUNTIME_MEMBERS = frozenset({"bin/keyboard-buddy-core", "ibus/launcher.py"})
RUNTIME_TREES = ("config", "ibus", "py_modules", "licenses")
FORBIDDEN_SHARED_OBJECT = re.compile(r"\.so(?:\.|$)")


def read_rules(root: Path) -> tuple[list[str], list[str]]:
    global_rules: list[str] = []
    runtime_rules: list[str] = []
    active = global_rules
    ignore = root / ".packageignore"
    if ignore.is_file():
        for raw in ignore.read_text(encoding="utf-8").splitlines():
            rule = raw.strip()
            if not rule or rule.startswith("#"):
                continue
            if rule == "[runtime]":
                active = runtime_rules
                continue
            active.append(rule.lstrip("/"))
    return global_rules, runtime_rules


def matches_rule(name: str, rule: str) -> bool:
    normalized = name.replace("\\", "/").strip("/")
    candidates = [rule]
    if rule.startswith("**/"):
        candidates.append(rule[3:])
    for cand in candidates:
        if fnmatch.fnmatchcase(normalized, cand) or PurePosixPath(normalized).match(cand):
            return True
        if cand.endswith("/**"):
            stem = cand[:-3].rstrip("/")
            if normalized == stem or normalized.startswith(stem + "/") or f"/{stem}/" in f"/{normalized}/":
                return True
        if cand.endswith("/"):
            stem = cand.rstrip("/")
            if normalized == stem or normalized.startswith(stem + "/"):
                return True
    return False


def excluded(name: str, rules: list[str]) -> bool:
    return any(matches_rule(name, rule) for rule in rules)


def safe_relative(path: Path, root: Path) -> str:
    if path.is_symlink():
        raise ValueError(f"symlink is not allowed in archive input: {path}")
    resolved = path.resolve()
    if not resolved.is_relative_to(root.resolve()):
        raise ValueError(f"archive input escapes project root: {path}")
    return path.relative_to(root).as_posix()


def required(root: Path, name: str, rules: list[str]) -> Path:
    if excluded(name, rules):
        raise ValueError(f"required archive input is excluded: {name}")
    path = root / name
    if not path.is_file():
        raise FileNotFoundError(f"missing archive input: {name}")
    safe_relative(path, root)
    return path


def _walk_non_excluded(root: Path, base: Path, rules: list[str]) -> list[Path]:
    if not base.exists() and not base.is_symlink():
        return []
    if base.is_symlink():
        rel_base = base.relative_to(root).as_posix()
        if not excluded(rel_base, rules):
            raise ValueError(f"symlink is not allowed in archive tree: {base}")
        return []
    result: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(base, topdown=True, followlinks=False):
        cur = Path(dirpath)
        kept_dirs: list[str] = []
        for d in sorted(dirnames):
            dp = cur / d
            rel = dp.relative_to(root).as_posix()
            if excluded(rel, rules) or excluded(rel + "/", rules):
                continue
            if dp.is_symlink():
                raise ValueError(f"symlink is not allowed in archive tree: {dp}")
            kept_dirs.append(d)
        dirnames[:] = kept_dirs
        for f in sorted(filenames):
            fp = cur / f
            rel = fp.relative_to(root).as_posix()
            if excluded(rel, rules):
                continue
            safe_relative(fp, root)
            if fp.is_file():
                result.append(fp)
    return result


def tree_files(root: Path, directory: str, rules: list[str]) -> list[Path]:
    return _walk_non_excluded(root, root / directory, rules)


def source_files(root: Path, global_rules: list[str]) -> list[Path]:
    return _walk_non_excluded(root, root, global_rules + ["dist/**", "bin/**"])


def validate_metadata(root: Path) -> tuple[str, dict]:
    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    plugin = json.loads((root / "plugin.json").read_text(encoding="utf-8"))
    version_text = (root / "py_modules" / "keyboard_buddy" / "version.py").read_text(encoding="utf-8")
    match = re.search(r"__version__\s*=\s*[\"']([^\"']+)[\"']", version_text)
    version = str(package.get("version", ""))
    if package.get("name") != "keyboard-buddy" or not VERSION_RE.fullmatch(version):
        raise ValueError("package.json has invalid Keyboard Buddy identity/version")
    if plugin.get("version") != version:
        raise ValueError(f"plugin.json version {plugin.get('version')!r} does not match {version}")
    if not match or match.group(1) != version:
        raise ValueError("version.py does not match package.json version")
    return version, package


def archive_member_name(path: Path, root: Path, runtime: bool) -> str:
    relative = path.relative_to(root).as_posix()
    return f"keyboard-buddy/{relative}" if runtime else relative


def zip_bytes(paths: list[Path], root: Path, runtime: bool) -> bytes:
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        members: set[str] = set()
        for path in sorted(paths, key=lambda item: archive_member_name(item, root, runtime)):
            name = archive_member_name(path, root, runtime)
            if name in members or ".." in PurePosixPath(name).parts or PurePosixPath(name).is_absolute():
                raise ValueError(f"unsafe or duplicate archive member: {name}")
            members.add(name)
            payload = path.read_bytes()
            info = zipfile.ZipInfo(name, ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            rel_posix = path.relative_to(root).as_posix()
            mode_bits = 0o100755 if (runtime and rel_posix in EXECUTABLE_RUNTIME_MEMBERS) else 0o100644
            info.external_attr = mode_bits << 16
            archive.writestr(info, payload)
    return content.getvalue()


def validate_runtime_payload(paths: list[Path], root: Path) -> None:
    for path in paths:
        name = path.relative_to(root).as_posix()
        if name == "Cargo.toml" or name.endswith("/Cargo.toml") or name.endswith(".rs"):
            raise ValueError(f"runtime archive input contains forbidden Rust member: {name}")
        if FORBIDDEN_SHARED_OBJECT.search(name) or name.endswith(".rs"):
            raise ValueError(f"runtime archive input contains forbidden shared object: {name}")
        data = path.read_bytes()
        if name in ALLOWED_ELF_MEMBERS:
            if not data.startswith(b"\x7fELF\x02"):
                raise ValueError(f"expected ELF64 binary for {name}")
        elif data.startswith(b"\x7fELF"):
            raise ValueError(f"runtime archive input contains ELF payload: {name}")
        if re.search(rb"sourceMappingURL\s*=", data):
            raise ValueError(f"runtime archive input contains sourceMappingURL: {name}")


def write_atomic(path: Path, payload: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def package(root: Path, output: Path | None = None, ref: str = "") -> tuple[Path, Path]:
    version, _package = validate_metadata(root)
    if ref.startswith("refs/tags/") and ref != f"refs/tags/v{version}":
        raise ValueError(f"{ref} does not match package.json version v{version}")
    global_rules, runtime_rules = read_rules(root)
    paths: list[Path] = [required(root, name, global_rules + runtime_rules) for name in RUNTIME_FILES]
    for directory in RUNTIME_TREES:
        paths.extend(tree_files(root, directory, global_rules + runtime_rules))
    # The runtime allow-list is explicit. It is intentionally independent of Git tracking.
    names = {path.relative_to(root).as_posix() for path in paths}
    allowed = set(RUNTIME_FILES) | {name for name in names if any(name == d or name.startswith(d + "/") for d in RUNTIME_TREES)}
    unexpected = sorted(names - allowed)
    if unexpected:
        raise ValueError(f"runtime archive contains non-whitelisted input: {unexpected}")
    validate_runtime_payload(paths, root)
    runtime_bytes = zip_bytes(paths, root, runtime=True)
    source_bytes = zip_bytes(source_files(root, global_rules), root, runtime=False)
    out = output or root / "dist" / f"keyboard-buddy-{version}.zip"
    source = out.parent / f"keyboard-buddy-{version}-sources.zip"
    if out.resolve() == source.resolve():
        raise ValueError("runtime and source artifact paths must differ")
    write_atomic(out, runtime_bytes)
    write_atomic(source, source_bytes)
    return out, source


def archive_content_manifest(path: Path) -> dict[str, str]:
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or archive.testzip() is not None:
            raise ValueError("archive contains duplicate or damaged members")
        result: dict[str, str] = {}
        for entry in archive.infolist():
            name = PurePosixPath(entry.filename)
            if (name.is_absolute() or ".." in name.parts or "\\" in entry.filename
                    or stat.S_ISLNK(entry.external_attr >> 16)):
                raise ValueError(f"unsafe archive member: {entry.filename}")
            result[entry.filename] = hashlib.sha256(archive.read(entry)).hexdigest()
        return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="Runtime ZIP output path")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    ref = os.environ.get("BUILD_REF") or os.environ.get("GITHUB_REF", "")
    output, source = package(root, args.output, ref)
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as stream:
            stream.write(f"package_path={output.resolve()}\nsource_path={source.resolve()}\n")
    for path in (output, source):
        print(f"{path} ({path.stat().st_size:,} bytes, sha256={hashlib.sha256(path.read_bytes()).hexdigest()})")


if __name__ == "__main__":
    main()
