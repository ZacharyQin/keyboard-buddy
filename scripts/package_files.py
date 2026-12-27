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
API_PREFIX = "third-party/decky-api/"
DECKY_API_VERSION = "1.1.3"
CODE_EXTENSIONS = {".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".css"}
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
    if not normalized:
        return False
    parts = normalized.split("/")
    candidates = [rule]
    if rule.startswith("**/"):
        candidates.append(rule[3:])
    for cand in candidates:
        if fnmatch.fnmatchcase(normalized, cand) or PurePosixPath(normalized).match(cand):
            return True
        if cand.endswith("/**"):
            stem = cand[:-3].rstrip("/")
            if "/" not in stem:
                if any(fnmatch.fnmatchcase(part, stem) for part in parts):
                    return True
            else:
                if fnmatch.fnmatchcase(normalized, stem) or fnmatch.fnmatchcase(normalized, stem + "/*"):
                    return True
                stem_parts = stem.split("/")
                if len(parts) >= len(stem_parts):
                    for idx in range(len(parts) - len(stem_parts) + 1):
                        if all(
                            fnmatch.fnmatchcase(parts[idx + off], stem_parts[off])
                            for off in range(len(stem_parts))
                        ):
                            return True
        if cand.endswith("/"):
            stem = cand.rstrip("/")
            if fnmatch.fnmatchcase(normalized, stem) or fnmatch.fnmatchcase(normalized, stem + "/*"):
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
    return _walk_non_excluded(root, root, global_rules + ["dist/**", "bin/**", "third-party/**"])


def resolve_decky_api_dir(root: Path, explicit_api: Path | None = None) -> Path:
    candidates: list[Path] = []
    if explicit_api is not None:
        candidates.append(explicit_api)
    candidates.append(root / "node_modules" / "@decky" / "api")
    candidates.append(root / "third-party" / "decky-api")
    for cand in candidates:
        if cand.exists():
            api = cand.resolve()
            pkg_file = api / "package.json"
            if pkg_file.is_file():
                pkg = json.loads(pkg_file.read_text(encoding="utf-8"))
                if pkg.get("name") != "@decky/api" or pkg.get("version") != DECKY_API_VERSION:
                    raise ValueError(
                        f"Expected @decky/api@{DECKY_API_VERSION}, got {pkg.get('name')}@{pkg.get('version')}"
                    )
                if not str(pkg.get("license") or "").startswith("LGPL"):
                    raise ValueError(f"Unexpected @decky/api license: {pkg.get('license')!r}")
                return api
    raise FileNotFoundError(
        "Missing @decky/api@1.1.3 LGPL-2.1 source directory (checked node_modules/@decky/api and third-party/decky-api)"
    )


def api_source_entries(root: Path, api_dir: Path, global_rules: list[str]) -> list[tuple[str, Path]]:
    api = api_dir.resolve()
    candidates: list[Path] = [api / name for name in ("package.json", "LICENSE", "README.md")]
    for sub in ("src", "dist"):
        sub_dir = api / sub
        if sub_dir.is_dir():
            for p in sorted(sub_dir.rglob("*")):
                if p.is_file() and p.suffix in CODE_EXTENSIONS:
                    candidates.append(p)
    entries: list[tuple[str, Path]] = []
    for path in sorted(set(candidates)):
        if path.is_symlink() or not path.resolve().is_relative_to(api) or not path.is_file():
            raise ValueError(f"Invalid Decky API source input: {path}")
        rel = path.relative_to(api).as_posix()
        arc_name = API_PREFIX + rel
        if excluded(arc_name, global_rules):
            continue
        entries.append((arc_name, path))

    tsconfig_src = (
        api / "tsconfig.json"
        if (api / "tsconfig.json").is_file() and not (api / "tsconfig.json").is_symlink()
        else required(root, "licenses/decky-api-tsconfig.json", global_rules)
    )
    entries.append((API_PREFIX + "tsconfig.json", tsconfig_src))

    names = {arc_name for arc_name, _ in entries}
    required_api = {
        API_PREFIX + name
        for name in ("package.json", "LICENSE", "README.md", "tsconfig.json", "src/index.ts", "dist/index.js")
    }
    if not required_api.issubset(names):
        raise ValueError(f"Missing required @decky/api LGPL rebuild inputs: {sorted(required_api - names)}")
    return entries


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


def zip_entries_bytes(entries: list[tuple[str, Path]], executable_names: frozenset[str] = frozenset()) -> bytes:
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        members: set[str] = set()
        for name, path in sorted(entries, key=lambda item: item[0]):
            if name in members or ".." in PurePosixPath(name).parts or PurePosixPath(name).is_absolute():
                raise ValueError(f"unsafe or duplicate archive member: {name}")
            members.add(name)
            payload = path.read_bytes()
            info = zipfile.ZipInfo(name, ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            mode_bits = 0o100755 if name in executable_names else 0o100644
            info.external_attr = mode_bits << 16
            archive.writestr(info, payload)
    return content.getvalue()


def zip_bytes(paths: list[Path], root: Path, runtime: bool) -> bytes:
    entries = [(archive_member_name(path, root, runtime), path) for path in paths]
    exec_names = frozenset(f"keyboard-buddy/{m}" for m in EXECUTABLE_RUNTIME_MEMBERS) if runtime else frozenset()
    return zip_entries_bytes(entries, exec_names)


def build_source_zip_bytes(root: Path, explicit_api: Path | None = None) -> bytes:
    global_rules, _runtime_rules = read_rules(root)
    own_entries = [(p.relative_to(root).as_posix(), p) for p in source_files(root, global_rules)]
    api_dir = resolve_decky_api_dir(root, explicit_api)
    api_entries = api_source_entries(root, api_dir, global_rules)
    return zip_entries_bytes(own_entries + api_entries)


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
    source_bytes = build_source_zip_bytes(root)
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
