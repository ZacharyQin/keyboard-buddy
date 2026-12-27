"""Offline license catalog and strictly descriptor-bound paginated document reader.

Security & Performance Guarantees:
- Never opens paths resolved prior to security checks: every directory hop from
  the trusted root (`plugin_dir` or `paths.data_dir`) uses `openat(2)` with
  `O_DIRECTORY | O_NOFOLLOW`, and leaf files are opened with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`
  followed by `fstat(fd)` (`S_ISREG` + byte ceiling check), eliminating TOCTOU
  and intermediate parent-directory symlink escapes (e.g. `runtime` -> symlink).
- Separates catalog metadata generation from single-document page slicing,
  caching decoded text by verified `(st_dev, st_ino, st_mtime_ns, st_size)` after
  `O_NOFOLLOW` verification so flipping pages across a 2.2 MB file never re-reads
  unrelated catalog files or re-parses `dist/notices.json`.
"""
from __future__ import annotations

from collections import OrderedDict
import json
import os
from pathlib import Path
import re
import stat
import threading
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .paths import KBPaths

from .version import __version__ as PLUGIN_VERSION

DEFAULT_PAGE_LIMIT = 32768
MAX_PAGE_LIMIT = 131072
EXCERPT_LIMIT = 240
MAX_DOC_BYTES = 16 * 1024 * 1024
DEFAULT_RUNTIME_LICENSE = (
    "BSD-3-Clause AND LGPL-3.0-only AND Apache-2.0 AND MIT AND BSL-1.0 AND (BSD-2-Clause OR LGPL-2.1-or-later)"
)
_REPO_DOC_NAME_RE = re.compile(r"^(?:licen[cs]e|copying|notices?|credits?)(?:[._-]|$)", re.I)
_REPO_NESTED_ALLOWLIST = ("others/docs/Credits.md", "docs/Credits.md", "others/Credits.md")
_REPO_CODE_SUFFIXES = {".lua", ".py", ".js", ".ts", ".so", ".bin", ".ocd2"}
_BUNDLE_TOP_DOCS = ("THIRD_PARTY_NOTICES.txt", "PROVENANCE.json")
_BUNDLE_LIC_SUFFIXES = {".txt", ".md", ".json"}

_O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
_O_DIRECTORY = getattr(os, "O_DIRECTORY", 0)
_O_CLOEXEC = getattr(os, "O_CLOEXEC", 0)
_O_NONBLOCK = getattr(os, "O_NONBLOCK", 0)

_CACHE_LOCK = threading.Lock()
_MAX_CACHED_FILES = 24
_MAX_CACHED_CHARS = 12 * 1024 * 1024
_FILE_TEXT_CACHE: "OrderedDict[tuple[int, int, int, int], str]" = OrderedDict()
_FILE_CACHE_CHARS = 0
_NOTICES_CACHE_KEY: tuple[int, int, int, int] | None = None
_NOTICES_CACHE_VALUE: tuple[list[dict[str, Any]], dict[str, str], dict[str, tuple[str, str]]] | None = None


class UnsafeLicensePathError(ValueError):
    """Raised when a license directory or file violates O_NOFOLLOW / regular-file / size bounds."""


def _validate_rel_parts(rel_parts: tuple[str, ...]) -> None:
    if not rel_parts:
        raise UnsafeLicensePathError("Empty relative license path")
    for part in rel_parts:
        if (
            not isinstance(part, str)
            or not part
            or part in (".", "..")
            or "/" in part
            or "\\" in part
            or "\x00" in part
        ):
            raise UnsafeLicensePathError(f"Invalid path segment: {part!r}")


def _open_verified_base_dir_fd(base_dir: Path) -> int:
    try:
        st = os.lstat(base_dir)
    except OSError as exc:
        raise UnsafeLicensePathError(f"Base directory unavailable: {base_dir}") from exc
    if not stat.S_ISDIR(st.st_mode):
        raise UnsafeLicensePathError(f"Base path is not a real directory (symlink or file rejected): {base_dir}")
    try:
        fd = os.open(base_dir, os.O_RDONLY | _O_DIRECTORY | _O_NOFOLLOW | _O_CLOEXEC)
    except OSError as exc:
        raise UnsafeLicensePathError(f"Cannot open base directory safely: {base_dir}") from exc
    try:
        fst = os.fstat(fd)
        if not stat.S_ISDIR(fst.st_mode) or (fst.st_dev, fst.st_ino) != (st.st_dev, st.st_ino):
            os.close(fd)
            raise UnsafeLicensePathError(f"Base directory race detected: {base_dir}")
    except OSError as exc:
        os.close(fd)
        raise UnsafeLicensePathError(f"Cannot stat base directory fd: {base_dir}") from exc
    return fd


def _open_verified_dir_fd(base_dir: Path, dir_parts: tuple[str, ...]) -> int:
    cur_fd = _open_verified_base_dir_fd(base_dir)
    try:
        if dir_parts:
            _validate_rel_parts(dir_parts)
        for part in dir_parts:
            try:
                next_fd = os.open(
                    part,
                    os.O_RDONLY | _O_DIRECTORY | _O_NOFOLLOW | _O_CLOEXEC,
                    dir_fd=cur_fd,
                )
            except OSError as exc:
                raise UnsafeLicensePathError(f"Unsafe or missing intermediate directory {part!r}") from exc
            os.close(cur_fd)
            cur_fd = next_fd
        return cur_fd
    except Exception:
        os.close(cur_fd)
        raise


def _open_verified_regular_fd(
    base_dir: Path,
    rel_parts: tuple[str, ...],
    max_bytes: int = MAX_DOC_BYTES,
) -> tuple[int, os.stat_result]:
    _validate_rel_parts(rel_parts)
    dir_fd = _open_verified_dir_fd(base_dir, rel_parts[:-1])
    leaf = rel_parts[-1]
    try:
        try:
            # Open with O_NONBLOCK so a writerless FIFO or special device node NEVER blocks
            # an RPC worker thread inside openat(2) before fstat(2) can verify S_ISREG!
            file_fd = os.open(
                leaf,
                os.O_RDONLY | _O_NOFOLLOW | _O_CLOEXEC | _O_NONBLOCK,
                dir_fd=dir_fd,
            )
        except OSError as exc:
            raise UnsafeLicensePathError(f"Unsafe or missing license file {leaf!r}") from exc
    finally:
        os.close(dir_fd)

    try:
        st = os.fstat(file_fd)
    except OSError as exc:
        os.close(file_fd)
        raise UnsafeLicensePathError(f"Failed fstat on {leaf!r}") from exc

    if not stat.S_ISREG(st.st_mode):
        os.close(file_fd)
        raise UnsafeLicensePathError(f"Non-regular file rejected: {leaf!r}")
    if st.st_size < 0 or st.st_size > max_bytes:
        os.close(file_fd)
        raise UnsafeLicensePathError(f"License file {leaf!r} exceeds size ceiling ({st.st_size} > {max_bytes})")
    if _O_NONBLOCK and hasattr(os, "set_blocking"):
        try:
            os.set_blocking(file_fd, True)
        except OSError:
            pass
    return file_fd, st


def _list_regular_filenames_in_dir(base_dir: Path, dir_parts: tuple[str, ...]) -> list[str]:
    try:
        dir_fd = _open_verified_dir_fd(base_dir, dir_parts)
    except UnsafeLicensePathError:
        return []
    names: list[str] = []
    try:
        for name in os.listdir(dir_fd):
            if name in (".", ".."):
                continue
            try:
                st = os.stat(name, dir_fd=dir_fd, follow_symlinks=False)
            except OSError:
                continue
            if stat.S_ISREG(st.st_mode) and 0 <= st.st_size <= MAX_DOC_BYTES:
                names.append(name)
    finally:
        os.close(dir_fd)
    return sorted(names, key=lambda s: s.lower())


def _walk_regular_relpaths_in_dir(
    base_dir: Path,
    dir_parts: tuple[str, ...],
    max_depth: int = 4,
) -> list[tuple[str, ...]]:
    results: list[tuple[str, ...]] = []

    def _recurse(prefix: tuple[str, ...], depth: int) -> None:
        if depth > max_depth:
            return
        try:
            dir_fd = _open_verified_dir_fd(base_dir, dir_parts + prefix)
        except UnsafeLicensePathError:
            return
        entries: list[tuple[str, int]] = []
        try:
            for name in os.listdir(dir_fd):
                if name in (".", ".."):
                    continue
                try:
                    st = os.stat(name, dir_fd=dir_fd, follow_symlinks=False)
                except OSError:
                    continue
                if stat.S_ISREG(st.st_mode) and 0 <= st.st_size <= MAX_DOC_BYTES:
                    entries.append((name, 0))
                elif stat.S_ISDIR(st.st_mode):
                    entries.append((name, 1))
        finally:
            os.close(dir_fd)

        for name, is_dir in sorted(entries, key=lambda item: item[0].lower()):
            if is_dir:
                _recurse(prefix + (name,), depth + 1)
            else:
                results.append(prefix + (name,))

    _recurse((), 0)
    return results


def _read_verified_utf8_cached(
    base_dir: Path,
    rel_parts: tuple[str, ...],
    max_bytes: int = MAX_DOC_BYTES,
) -> str:
    global _FILE_CACHE_CHARS
    file_fd, st = _open_verified_regular_fd(base_dir, rel_parts, max_bytes=max_bytes)
    ident = (st.st_dev, st.st_ino, st.st_mtime_ns, st.st_size)

    with _CACHE_LOCK:
        cached = _FILE_TEXT_CACHE.get(ident)
        if cached is not None:
            _FILE_TEXT_CACHE.move_to_end(ident)
            os.close(file_fd)
            return cached

    with os.fdopen(file_fd, "rb") as stream:
        raw = stream.read(max_bytes + 1)
    if len(raw) > max_bytes:
        raise UnsafeLicensePathError(f"License file grew past size ceiling ({len(raw)} > {max_bytes})")
    text = raw.decode("utf-8", errors="replace")

    if len(text) <= _MAX_CACHED_CHARS:
        with _CACHE_LOCK:
            old = _FILE_TEXT_CACHE.pop(ident, None)
            if old is not None:
                _FILE_CACHE_CHARS -= len(old)
            while _FILE_TEXT_CACHE and (
                len(_FILE_TEXT_CACHE) >= _MAX_CACHED_FILES
                or _FILE_CACHE_CHARS + len(text) > _MAX_CACHED_CHARS
            ):
                _k, evicted = _FILE_TEXT_CACHE.popitem(last=False)
                _FILE_CACHE_CHARS -= len(evicted)
            _FILE_TEXT_CACHE[ident] = text
            _FILE_CACHE_CHARS += len(text)
    return text


def _extract_dict_yaml_header_from_text(text: str) -> str:
    lines: list[str] = []
    for idx, raw in enumerate(text.splitlines()):
        if idx >= 80:
            break
        s = raw.strip()
        if s.startswith("#"):
            lines.append(s)
            continue
        if s == "---" or s:
            break
    if not any(re.search(r"source:|license:|copyright|spdx", ln, re.I) for ln in lines):
        return ""
    return "\n".join(lines).strip()


def _load_parsed_notices_cached(
    plugin_dir: Path,
) -> tuple[list[dict[str, Any]], dict[str, str], dict[str, tuple[str, str]]]:
    global _NOTICES_CACHE_KEY, _NOTICES_CACHE_VALUE
    default_archive = {
        "name": f"keyboard-buddy-{PLUGIN_VERSION}-sources.zip",
        "url": f"https://github.com/ZacharyQin/keyboard-buddy/raw/sources/keyboard-buddy-{PLUGIN_VERSION}-sources.zip",
    }
    try:
        file_fd, st = _open_verified_regular_fd(plugin_dir, ("dist", "notices.json"))
    except UnsafeLicensePathError:
        file_fd = -1
        st = None

    if file_fd >= 0 and st is not None:
        ident = (st.st_dev, st.st_ino, st.st_mtime_ns, st.st_size)
        with _CACHE_LOCK:
            if _NOTICES_CACHE_KEY == ident and _NOTICES_CACHE_VALUE is not None:
                os.close(file_fd)
                return _NOTICES_CACHE_VALUE
        try:
            with os.fdopen(file_fd, "rb") as stream:
                raw_bytes = stream.read(MAX_DOC_BYTES + 1)
            if len(raw_bytes) <= MAX_DOC_BYTES:
                raw_notices = json.loads(raw_bytes.decode("utf-8"))
                source_archive = dict(default_archive)
                sa = raw_notices.get("sourceArchive")
                if isinstance(sa, dict) and sa.get("name") and sa.get("url"):
                    source_archive = {"name": str(sa["name"]), "url": str(sa["url"])}
                plugin_notices: list[dict[str, Any]] = []
                doc_map: dict[str, tuple[str, str]] = {}
                seen_entry_ids: dict[str, int] = {}
                for entry in raw_notices.get("entries", []):
                    base_id = str(entry.get("id") or entry.get("name") or "").strip()
                    if not base_id:
                        continue
                    dup_idx = seen_entry_ids.get(base_id, 0) + 1
                    seen_entry_ids[base_id] = dup_idx
                    entry_id = base_id if dup_idx == 1 else f"{base_id}#{dup_idx}"
                    entry_name = str(entry.get("name") or entry_id)
                    entry_lic = str(entry.get("license") or "")
                    raw_docs = entry.get("documents") or []
                    sub_docs: list[dict[str, Any]] = []
                    combined_parts: list[str] = []
                    for idx, d in enumerate(raw_docs):
                        if not isinstance(d, dict):
                            continue
                        d_title = str(d.get("title") or f"DOCUMENT-{idx + 1}")
                        d_text = str(d.get("text") or "").strip()
                        if not d_text:
                            continue
                        sub_id = f"notice:{entry_id}:{idx}"
                        doc_map[sub_id] = (f"{entry_name} — {d_title}", d_text)
                        sub_docs.append(
                            {
                                "docId": sub_id,
                                "title": d_title,
                                "totalChars": len(d_text),
                            }
                        )
                        combined_parts.append(f"[{d_title}]\n{d_text}")
                    combined = "\n\n".join(combined_parts)
                    main_doc_id = f"notice:{entry_id}"
                    doc_map[main_doc_id] = (f"{entry_name} ({entry_lic})", combined)
                    plugin_notices.append(
                        {
                            "id": entry_id,
                            "docId": main_doc_id,
                            "name": entry_name,
                            "version": str(entry.get("version") or ""),
                            "group": str(entry.get("group") or "bundled"),
                            "host": bool(entry.get("host", False)),
                            "license": entry_lic,
                            "source": str(entry.get("source") or ""),
                            "attribution": str(entry.get("attribution") or ""),
                            "excerpt": combined[:EXCERPT_LIMIT],
                            "totalChars": len(combined),
                            "documents": sub_docs,
                        }
                    )
                if plugin_notices:
                    result = (plugin_notices, source_archive, doc_map)
                    with _CACHE_LOCK:
                        _NOTICES_CACHE_KEY = ident
                        _NOTICES_CACHE_VALUE = result
                    return result
        except Exception:
            pass

    # Fallback when dist/notices.json has not been built yet
    plugin_notices = []
    doc_map = {}
    try:
        lic_text = _read_verified_utf8_cached(plugin_dir, ("LICENSE",)).strip()
        doc_id = "notice:project"
        doc_map[doc_id] = ("Keyboard Buddy (BSD-3-Clause)", lic_text)
        plugin_notices.append(
            {
                "id": "project",
                "docId": doc_id,
                "name": "Keyboard Buddy",
                "version": PLUGIN_VERSION,
                "group": "project",
                "host": False,
                "license": "BSD-3-Clause",
                "source": "https://github.com/ZacharyQin/keyboard-buddy",
                "attribution": "Copyright (c) 2026, ZacharyQin",
                "excerpt": lic_text[:EXCERPT_LIMIT],
                "totalChars": len(lic_text),
                "documents": [{"docId": doc_id, "title": "LICENSE", "totalChars": len(lic_text)}],
            }
        )
    except UnsafeLicensePathError:
        pass
    return plugin_notices, default_archive, doc_map


def _is_runtime_installed_safely(paths: KBPaths) -> bool:
    try:
        lib_fd = _open_verified_dir_fd(paths.data_dir, ("runtime", "lib"))
    except UnsafeLicensePathError:
        return False
    try:
        try:
            st = os.stat("librime.so", dir_fd=lib_fd, follow_symlinks=True)
            return stat.S_ISREG(st.st_mode)
        except OSError:
            return False
    finally:
        os.close(lib_fd)


def _resolve_runtime_version_display(paths: KBPaths, rt_art: dict[str, Any], rt_installed: bool) -> str:
    expected_ver = str(rt_art.get("version") or "librime-1.19.0-r1")
    expected_librime = str(rt_art.get("librimeVersion") or "1.19.0")
    expected_sha = str(rt_art.get("sha256") or "").strip().lower()
    expected_commits = rt_art.get("sourceCommits") if isinstance(rt_art.get("sourceCommits"), dict) else {}
    if not rt_installed:
        return expected_ver

    receipt_sha = ""
    try:
        rec_raw = _read_verified_utf8_cached(paths.data_dir, ("runtime", ".installed.json"), max_bytes=65536)
        rec = json.loads(rec_raw)
        if isinstance(rec, dict):
            receipt_sha = str(rec.get("sha256") or "").strip().lower()
    except Exception:
        receipt_sha = ""

    rt_info: dict[str, Any] = {}
    try:
        info_raw = _read_verified_utf8_cached(paths.data_dir, ("runtime", "runtime-info.json"), max_bytes=262144)
        parsed_info = json.loads(info_raw)
        if isinstance(parsed_info, dict):
            rt_info = parsed_info
    except Exception:
        return f"installed:custom (expected:{expected_ver})"

    inst_ver = str(rt_info.get("librimeVersion") or "").strip()
    if not inst_ver:
        return f"installed:unknown (expected:{expected_ver})"
    if inst_ver != expected_librime:
        return f"installed:librime-{inst_ver} (expected:{expected_ver})"

    # 1. Verify installation receipt SHA-256 first (distinguishes baseline 0ddcb03 4d9d5422... and repackaged archives)
    if not receipt_sha:
        return f"installed:librime-{inst_ver}@unverified (expected:{expected_ver})"
    if expected_sha and receipt_sha != expected_sha:
        return f"installed:librime-{inst_ver}@sha256:{receipt_sha[:8]} (expected:{expected_ver})"

    # 2. Verify ALL expected sourceCommits (rime/librime + lua + octagram + rime-prelude + rime-essay)
    inst_commits = rt_info.get("sourceCommits") if isinstance(rt_info.get("sourceCommits"), dict) else {}
    if expected_commits:
        if not inst_commits:
            return f"installed:librime-{inst_ver}@no-commits (expected:{expected_ver})"
        for repo_key, exp_c in expected_commits.items():
            exp_c_str = str(exp_c or "").strip().lower()
            act_c_str = str(inst_commits.get(repo_key) or "").strip().lower()
            if not act_c_str:
                return f"installed:librime-{inst_ver}@missing-{repo_key.split('/')[-1]} (expected:{expected_ver})"
            if exp_c_str and act_c_str != exp_c_str:
                return f"installed:librime-{inst_ver}@{repo_key.split('/')[-1]}:{act_c_str[:8]} (expected:{expected_ver})"

    return expected_ver


def build_licenses_catalog(plugin_dir: Path, paths: KBPaths) -> dict[str, Any]:
    from .bundles import get_bundle_statuses, load_bundles_manifest
    from .repos import load_recommended_repos
    from .runtime import load_runtime_manifest

    plugin_notices, source_archive, _notice_map = _load_parsed_notices_cached(plugin_dir)

    optional_assets: list[dict[str, Any]] = []
    try:
        rt_manifest = load_runtime_manifest(plugin_dir)
        rt_art = (rt_manifest.get("artifacts") or {}).get("linux-x86_64") or {}
    except Exception:
        rt_art = {}
    rt_installed = _is_runtime_installed_safely(paths)
    optional_assets.append(
        {
            "id": "librime-runtime",
            "kind": "native-runtime",
            "name": "librime Native Runtime (librime + lua + octagram + opencc + marisa + boost)",
            "version": _resolve_runtime_version_display(paths, rt_art, rt_installed),
            "license": str(rt_art.get("license") or DEFAULT_RUNTIME_LICENSE),
            "source": str(rt_art.get("source") or "https://github.com/rime/librime"),
            "installed": rt_installed,
        }
    )

    bundle_manifest_ids: list[str] = []
    try:
        b_statuses = {b["id"]: b for b in get_bundle_statuses(plugin_dir, paths)}
        b_raw = load_bundles_manifest(plugin_dir).get("bundles") or {}
        for bid, bentry in b_raw.items():
            if not isinstance(bentry, dict):
                continue
            bundle_manifest_ids.append(str(bid))
            bst = b_statuses.get(str(bid)) or {}
            optional_assets.append(
                {
                    "id": str(bid),
                    "kind": str(bentry.get("kind") or "bundle"),
                    "name": str(bentry.get("name") or bid),
                    "version": str(bst.get("version") or bentry.get("version") or ""),
                    "license": str(bentry.get("license") or ""),
                    "source": str(bentry.get("source") or ""),
                    "installed": bool(bst.get("installed", False)),
                }
            )
    except Exception:
        pass

    # Repositories Catalog + Installed repos/<id>/LICENSE & Credits.md Documents
    repos = load_recommended_repos(plugin_dir)
    repo_items: list[dict[str, Any]] = []
    for r in repos:
        rid = str(r["id"])
        r_docs: list[dict[str, Any]] = []
        r_installed = False
        try:
            dir_fd = _open_verified_dir_fd(paths.data_dir, ("repos", rid))
            os.close(dir_fd)
            r_installed = True
        except UnsafeLicensePathError:
            r_installed = False

        if r_installed:
            cand_rel_tuples: list[tuple[str, ...]] = []
            for fname in _list_regular_filenames_in_dir(paths.data_dir, ("repos", rid)):
                suffix = Path(fname).suffix.lower()
                if suffix not in _REPO_CODE_SUFFIXES and _REPO_DOC_NAME_RE.match(fname):
                    cand_rel_tuples.append((fname,))
            for nested_posix in _REPO_NESTED_ALLOWLIST:
                n_parts = tuple(nested_posix.split("/"))
                if n_parts not in cand_rel_tuples:
                    try:
                        fd, _st = _open_verified_regular_fd(paths.data_dir, ("repos", rid) + n_parts)
                        os.close(fd)
                        cand_rel_tuples.append(n_parts)
                    except UnsafeLicensePathError:
                        pass

            for rel_parts in cand_rel_tuples:
                try:
                    text = _read_verified_utf8_cached(paths.data_dir, ("repos", rid) + rel_parts)
                except UnsafeLicensePathError:
                    continue
                rel_posix = "/".join(rel_parts)
                r_docs.append(
                    {
                        "docId": f"repo:{rid}:{rel_posix}",
                        "name": rel_posix,
                        "excerpt": text[:EXCERPT_LIMIT],
                        "totalChars": len(text),
                    }
                )

            if not r_docs:
                for fname in _list_regular_filenames_in_dir(paths.data_dir, ("repos", rid)):
                    if not fname.endswith(".dict.yaml"):
                        continue
                    try:
                        yml_text = _read_verified_utf8_cached(
                            paths.data_dir,
                            ("repos", rid, fname),
                            max_bytes=MAX_DOC_BYTES,
                        )
                    except UnsafeLicensePathError:
                        continue
                    hdr = _extract_dict_yaml_header_from_text(yml_text)
                    if hdr:
                        r_docs.append(
                            {
                                "docId": f"repo:{rid}:{fname}:header",
                                "name": f"{fname} (header)",
                                "excerpt": hdr[:EXCERPT_LIMIT],
                                "totalChars": len(hdr),
                            }
                        )
                        break

        repo_items.append(
            {
                "id": rid,
                "name": str(r["name"]),
                "kind": str(r.get("kind") or ""),
                "license": str(r["license"]),
                "url": str(r["url"]),
                "installed": r_installed,
                "documents": r_docs,
            }
        )

    # Installed Runtime LICENSES/ & Installed Optional Bundle License Files
    runtime_files: list[dict[str, Any]] = []
    for fname in _list_regular_filenames_in_dir(paths.data_dir, ("runtime", "LICENSES")):
        try:
            text = _read_verified_utf8_cached(paths.data_dir, ("runtime", "LICENSES", fname))
        except UnsafeLicensePathError:
            continue
        runtime_files.append(
            {
                "docId": f"runtime:{fname}",
                "name": fname,
                "assetId": "librime-runtime",
                "excerpt": text[:EXCERPT_LIMIT],
                "totalChars": len(text),
            }
        )

    for bid in sorted(bundle_manifest_ids):
        for top_name in _BUNDLE_TOP_DOCS:
            try:
                text = _read_verified_utf8_cached(paths.data_dir, ("bundles", bid, top_name))
            except UnsafeLicensePathError:
                continue
            runtime_files.append(
                {
                    "docId": f"bundle:{bid}:{top_name}",
                    "name": f"{bid}/{top_name}",
                    "assetId": bid,
                    "excerpt": text[:EXCERPT_LIMIT],
                    "totalChars": len(text),
                }
            )
        for rel_parts in _walk_regular_relpaths_in_dir(paths.data_dir, ("bundles", bid, "licenses")):
            if Path(rel_parts[-1]).suffix.lower() not in _BUNDLE_LIC_SUFFIXES:
                continue
            try:
                text = _read_verified_utf8_cached(paths.data_dir, ("bundles", bid, "licenses") + rel_parts)
            except UnsafeLicensePathError:
                continue
            rel_lic = "/".join(rel_parts)
            runtime_files.append(
                {
                    "docId": f"bundle:{bid}:licenses/{rel_lic}",
                    "name": f"{bid}/{rel_lic}",
                    "assetId": bid,
                    "excerpt": text[:EXCERPT_LIMIT],
                    "totalChars": len(text),
                }
            )

    return {
        "pluginNotices": plugin_notices,
        "optionalAssets": optional_assets,
        "sourceArchive": source_archive,
        "repositories": repo_items,
        "runtimeFiles": runtime_files,
    }


def _resolve_single_document(plugin_dir: Path, paths: KBPaths, clean_id: str) -> tuple[str, str]:
    from .bundles import load_bundles_manifest
    from .repos import load_recommended_repos

    if clean_id.startswith("notice:"):
        _notices, _archive, notice_map = _load_parsed_notices_cached(plugin_dir)
        hit = notice_map.get(clean_id)
        if hit is None:
            raise ValueError(f"Unknown plugin license document id: {clean_id!r}")
        return hit

    if clean_id.startswith("runtime:"):
        fname = clean_id[len("runtime:") :]
        _validate_rel_parts((fname,))
        text = _read_verified_utf8_cached(paths.data_dir, ("runtime", "LICENSES", fname))
        return f"librime-runtime/{fname}", text

    if clean_id.startswith("bundle:"):
        rest = clean_id[len("bundle:") :]
        if ":" not in rest:
            raise ValueError(f"Invalid bundle document id: {clean_id!r}")
        bid, rel_doc = rest.split(":", 1)
        b_raw = load_bundles_manifest(plugin_dir).get("bundles") or {}
        if bid not in b_raw:
            raise ValueError(f"Unknown bundle id in doc_id: {bid!r}")
        if rel_doc in _BUNDLE_TOP_DOCS:
            text = _read_verified_utf8_cached(paths.data_dir, ("bundles", bid, rel_doc))
            return f"{bid}/{rel_doc}", text
        if rel_doc.startswith("licenses/"):
            sub_rel = rel_doc[len("licenses/") :]
            sub_parts = tuple(sub_rel.split("/"))
            _validate_rel_parts(sub_parts)
            if len(sub_parts) > 5 or Path(sub_parts[-1]).suffix.lower() not in _BUNDLE_LIC_SUFFIXES:
                raise ValueError(f"Disallowed bundle license file: {clean_id!r}")
            text = _read_verified_utf8_cached(paths.data_dir, ("bundles", bid, "licenses") + sub_parts)
            return f"{bid}/licenses/{sub_rel}", text
        raise ValueError(f"Unauthorized bundle document path: {clean_id!r}")

    if clean_id.startswith("repo:"):
        rest = clean_id[len("repo:") :]
        if ":" not in rest:
            raise ValueError(f"Invalid repository document id: {clean_id!r}")
        rid, rel_doc = rest.split(":", 1)
        repos_by_id = {str(r["id"]): r for r in load_recommended_repos(plugin_dir)}
        repo_meta = repos_by_id.get(rid)
        if repo_meta is None:
            raise ValueError(f"Unknown repository id in doc_id: {rid!r}")

        if rel_doc.endswith(":header"):
            yml_name = rel_doc[: -len(":header")]
            _validate_rel_parts((yml_name,))
            if not yml_name.endswith(".dict.yaml"):
                raise ValueError(f"Disallowed dictionary header target: {clean_id!r}")
            yml_text = _read_verified_utf8_cached(paths.data_dir, ("repos", rid, yml_name))
            hdr = _extract_dict_yaml_header_from_text(yml_text)
            if not hdr:
                raise ValueError(f"No attribution header found in {yml_name!r}")
            return f"{repo_meta['name']} — {yml_name}", hdr

        if rel_doc in _REPO_NESTED_ALLOWLIST:
            rel_parts = tuple(rel_doc.split("/"))
        else:
            _validate_rel_parts((rel_doc,))
            if Path(rel_doc).suffix.lower() in _REPO_CODE_SUFFIXES or not _REPO_DOC_NAME_RE.match(rel_doc):
                raise ValueError(f"Unauthorized repository document name: {clean_id!r}")
            rel_parts = (rel_doc,)

        text = _read_verified_utf8_cached(paths.data_dir, ("repos", rid) + rel_parts)
        return f"{repo_meta['name']} — {rel_doc}", text

    raise ValueError(f"Unknown or unauthorized license document id: {clean_id!r}")


def read_whitelisted_license_document(
    plugin_dir: Path,
    paths: KBPaths,
    doc_id: str,
    offset: int = 0,
    limit: int = DEFAULT_PAGE_LIMIT,
) -> dict[str, Any]:
    if not isinstance(doc_id, str):
        raise ValueError("doc_id must be a string")
    clean_id = doc_id.strip()
    if (
        not clean_id
        or "\x00" in clean_id
        or "\\" in clean_id
        or clean_id.startswith("/")
        or ".." in clean_id.split("/")
        or ".." in clean_id.split(":")
    ):
        raise ValueError(f"Invalid license document id: {doc_id!r}")
    if isinstance(offset, bool) or not isinstance(offset, int) or offset < 0:
        raise ValueError(f"offset must be a non-negative integer, got {offset!r}")
    if isinstance(limit, bool) or not isinstance(limit, int) or limit <= 0:
        raise ValueError(f"limit must be a positive integer, got {limit!r}")
    eff_limit = min(int(limit), MAX_PAGE_LIMIT)

    title, full_text = _resolve_single_document(plugin_dir, paths, clean_id)
    total_chars = len(full_text)
    chunk = full_text[offset : offset + eff_limit] if offset < total_chars else ""
    next_offset = min(total_chars, offset + len(chunk))
    return {
        "docId": clean_id,
        "title": title,
        "content": chunk,
        "offset": offset,
        "limit": eff_limit,
        "nextOffset": next_offset,
        "totalChars": total_chars,
        "hasMore": next_offset < total_chars,
    }
