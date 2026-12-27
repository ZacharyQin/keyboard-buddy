"""Offline license catalog and strictly whitelisted paginated document reader.

Never constructs paths from raw `doc_id` inputs; every readable `doc_id` is
registered in an enumerated whitelist backed by verified in-tree non-symlink
files or built `dist/notices.json` entries.
"""
from __future__ import annotations

import json
from pathlib import Path
import re
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Callable
    from .paths import KBPaths

from .version import __version__ as PLUGIN_VERSION

DEFAULT_PAGE_LIMIT = 32768
MAX_PAGE_LIMIT = 131072
EXCERPT_LIMIT = 240
MAX_DOC_BYTES = 16 * 1024 * 1024
_REPO_DOC_NAME_RE = re.compile(r"^(?:licen[cs]e|copying|notices?|credits?)(?:[._-]|$)", re.I)
_REPO_CODE_SUFFIXES = {".lua", ".py", ".js", ".ts", ".so", ".bin", ".ocd2"}


def _is_safe_file_inside(path: Path, base_resolved: Path, max_bytes: int = MAX_DOC_BYTES) -> bool:
    if path.is_symlink() or not path.is_file():
        return False
    try:
        resolved = path.resolve()
        if resolved == base_resolved or base_resolved not in resolved.parents:
            return False
        sz = resolved.stat().st_size
        return 0 <= sz <= max_bytes
    except OSError:
        return False


def _read_utf8_file(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def _extract_dict_yaml_header_notice(yaml_path: Path) -> str:
    lines: list[str] = []
    try:
        with yaml_path.open("r", encoding="utf-8", errors="replace") as fh:
            for _ in range(80):
                raw = fh.readline()
                if not raw:
                    break
                s = raw.strip()
                if s.startswith("#"):
                    lines.append(s)
                    continue
                if s == "---":
                    break
                if s:
                    break
    except OSError:
        return ""
    if not any(re.search(r"source:|license:|copyright|spdx", ln, re.I) for ln in lines):
        return ""
    return "\n".join(lines).strip()


def _build_catalog_and_registry(
    plugin_dir: Path,
    paths: KBPaths,
) -> tuple[dict[str, Any], dict[str, tuple[str, Callable[[], str]]]]:
    from .bundles import get_bundle_statuses, load_bundles_manifest
    from .repos import load_recommended_repos
    from .runtime import load_runtime_manifest

    registry: dict[str, tuple[str, Callable[[], str]]] = {}

    # 1. Plugin, Frontend, Host, Built-in Data & Native Rust Notices (dist/notices.json)
    plugin_notices: list[dict[str, Any]] = []
    source_archive: dict[str, str] = {
        "name": f"keyboard-buddy-{PLUGIN_VERSION}-sources.zip",
        "url": f"https://github.com/ZacharyQin/keyboard-buddy/raw/sources/keyboard-buddy-{PLUGIN_VERSION}-sources.zip",
    }
    notices_path = plugin_dir / "dist" / "notices.json"
    if notices_path.is_file() and not notices_path.is_symlink():
        try:
            raw_notices = json.loads(notices_path.read_text(encoding="utf-8"))
            sa = raw_notices.get("sourceArchive")
            if isinstance(sa, dict) and sa.get("name") and sa.get("url"):
                source_archive = {"name": str(sa["name"]), "url": str(sa["url"])}
            for entry in raw_notices.get("entries", []):
                entry_id = str(entry.get("id") or entry.get("name") or "").strip()
                if not entry_id:
                    continue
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
                    registry[sub_id] = (f"{entry_name} — {d_title}", (lambda t=d_text: t))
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
                registry[main_doc_id] = (f"{entry_name} ({entry_lic})", (lambda t=combined: t))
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
        except Exception:
            plugin_notices = []

    if not plugin_notices:
        lic = plugin_dir / "LICENSE"
        if lic.is_file() and not lic.is_symlink():
            lic_text = _read_utf8_file(lic).strip()
            doc_id = "notice:project"
            registry[doc_id] = ("Keyboard Buddy (BSD-3-Clause)", (lambda t=lic_text: t))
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

    # 2. Static & Installed Metadata for On-Demand Runtime and Optional Bundles
    optional_assets: list[dict[str, Any]] = []
    try:
        rt_manifest = load_runtime_manifest(plugin_dir)
        rt_art = (rt_manifest.get("artifacts") or {}).get("linux-x86_64") or {}
    except Exception:
        rt_art = {}
    rt_installed = bool(paths.librime_so.is_file())
    optional_assets.append(
        {
            "id": "librime-runtime",
            "kind": "native-runtime",
            "name": "librime Native Runtime (librime + lua + octagram + opencc + boost)",
            "version": str(rt_art.get("version") or "librime-1.19.0-r1"),
            "license": "BSD-3-Clause AND LGPL-3.0-only AND Apache-2.0 AND MIT AND BSL-1.0",
            "source": "https://github.com/rime/librime",
            "installed": rt_installed,
        }
    )

    bundle_manifest_ids: list[str] = []
    try:
        b_statuses = {b["id"]: b for b in get_bundle_statuses(plugin_dir, paths)}
        b_raw = (load_bundles_manifest(plugin_dir).get("bundles") or {})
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

    # 3. Repositories Catalog + Installed repos/<id>/LICENSE & Credits.md Documents
    repos = load_recommended_repos(plugin_dir)
    repo_items: list[dict[str, Any]] = []
    repos_root_ok = paths.repos_dir.is_dir() and not paths.repos_dir.is_symlink()
    repos_root_resolved = paths.repos_dir.resolve() if repos_root_ok else None

    for r in repos:
        rid = str(r["id"])
        r_docs: list[dict[str, Any]] = []
        r_installed = False
        if repos_root_resolved is not None:
            rdir = paths.repos_dir / rid
            if rdir.is_dir() and not rdir.is_symlink():
                rdir_res = rdir.resolve()
                if rdir_res.parent == repos_root_resolved:
                    r_installed = True
                    cand_rel_paths: list[str] = []
                    for child in sorted(rdir_res.iterdir(), key=lambda p: p.name.lower()):
                        if (
                            child.is_file()
                            and not child.is_symlink()
                            and child.suffix.lower() not in _REPO_CODE_SUFFIXES
                            and _REPO_DOC_NAME_RE.match(child.name)
                        ):
                            cand_rel_paths.append(child.name)
                    for nested_rel in ("others/docs/Credits.md", "docs/Credits.md", "others/Credits.md"):
                        if nested_rel not in cand_rel_paths and (rdir_res / nested_rel).is_file():
                            cand_rel_paths.append(nested_rel)

                    for rel_posix in cand_rel_paths:
                        fp = rdir_res / rel_posix
                        if not _is_safe_file_inside(fp, rdir_res):
                            continue
                        text = _read_utf8_file(fp)
                        doc_id = f"repo:{rid}:{rel_posix}"
                        registry[doc_id] = (f"{r['name']} — {rel_posix}", (lambda p=fp: _read_utf8_file(p)))
                        r_docs.append(
                            {
                                "docId": doc_id,
                                "name": rel_posix,
                                "excerpt": text[:EXCERPT_LIMIT],
                                "totalChars": len(text),
                            }
                        )

                    if not r_docs:
                        for yml in sorted(rdir_res.glob("*.dict.yaml")):
                            if not _is_safe_file_inside(yml, rdir_res):
                                continue
                            hdr = _extract_dict_yaml_header_notice(yml)
                            if hdr:
                                doc_id = f"repo:{rid}:{yml.name}:header"
                                registry[doc_id] = (
                                    f"{r['name']} — {yml.name}",
                                    (lambda p=yml: _extract_dict_yaml_header_notice(p)),
                                )
                                r_docs.append(
                                    {
                                        "docId": doc_id,
                                        "name": f"{yml.name} (header)",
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

    # 4. Installed Runtime LICENSES/ & Installed Optional Bundle License Files
    runtime_files: list[dict[str, Any]] = []
    if paths.licenses_dir.is_dir() and not paths.licenses_dir.is_symlink():
        lic_base = paths.licenses_dir.resolve()
        for fp in sorted(paths.licenses_dir.iterdir(), key=lambda p: p.name.lower()):
            if not _is_safe_file_inside(fp, lic_base):
                continue
            text = _read_utf8_file(fp)
            doc_id = f"runtime:{fp.name}"
            registry[doc_id] = (f"librime-runtime/{fp.name}", (lambda p=fp: _read_utf8_file(p)))
            runtime_files.append(
                {
                    "docId": doc_id,
                    "name": fp.name,
                    "assetId": "librime-runtime",
                    "excerpt": text[:EXCERPT_LIMIT],
                    "totalChars": len(text),
                }
            )

    if paths.bundles_dir.is_dir() and not paths.bundles_dir.is_symlink():
        bundles_base = paths.bundles_dir.resolve()
        for bid in sorted(bundle_manifest_ids):
            bdir = paths.bundles_dir / bid
            if not bdir.is_dir() or bdir.is_symlink():
                continue
            bdir_res = bdir.resolve()
            if bdir_res.parent != bundles_base:
                continue
            top_notice = bdir_res / "THIRD_PARTY_NOTICES.txt"
            if _is_safe_file_inside(top_notice, bdir_res):
                text = _read_utf8_file(top_notice)
                doc_id = f"bundle:{bid}:THIRD_PARTY_NOTICES.txt"
                registry[doc_id] = (
                    f"{bid}/THIRD_PARTY_NOTICES.txt",
                    (lambda p=top_notice: _read_utf8_file(p)),
                )
                runtime_files.append(
                    {
                        "docId": doc_id,
                        "name": f"{bid}/THIRD_PARTY_NOTICES.txt",
                        "assetId": bid,
                        "excerpt": text[:EXCERPT_LIMIT],
                        "totalChars": len(text),
                    }
                )
            blic_dir = bdir_res / "licenses"
            if blic_dir.is_dir() and not blic_dir.is_symlink():
                blic_res = blic_dir.resolve()
                if blic_res.parent == bdir_res:
                    for fp in sorted(blic_res.rglob("*"), key=lambda p: p.as_posix().lower()):
                        if fp.suffix.lower() not in {".txt", ".md"} or not _is_safe_file_inside(fp, blic_res):
                            continue
                        rel_lic = fp.relative_to(blic_res).as_posix()
                        text = _read_utf8_file(fp)
                        doc_id = f"bundle:{bid}:licenses/{rel_lic}"
                        registry[doc_id] = (
                            f"{bid}/licenses/{rel_lic}",
                            (lambda p=fp: _read_utf8_file(p)),
                        )
                        runtime_files.append(
                            {
                                "docId": doc_id,
                                "name": f"{bid}/{rel_lic}",
                                "assetId": bid,
                                "excerpt": text[:EXCERPT_LIMIT],
                                "totalChars": len(text),
                            }
                        )

    catalog = {
        "pluginNotices": plugin_notices,
        "optionalAssets": optional_assets,
        "sourceArchive": source_archive,
        "repositories": repo_items,
        "runtimeFiles": runtime_files,
    }
    return catalog, registry


def build_licenses_catalog(plugin_dir: Path, paths: KBPaths) -> dict[str, Any]:
    catalog, _registry = _build_catalog_and_registry(plugin_dir, paths)
    return catalog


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

    _catalog, registry = _build_catalog_and_registry(plugin_dir, paths)
    entry = registry.get(clean_id)
    if entry is None:
        raise ValueError(f"Unknown or unauthorized license document id: {clean_id!r}")

    title, loader = entry
    full_text = loader()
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
