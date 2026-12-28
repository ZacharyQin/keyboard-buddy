"""Configurable Rime upstream repository catalog, assembly, and out-of-process deploy."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import sys
import time
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Callable

from .custom_phrase import HEADER as CUSTOM_PHRASE_HEADER
from .paths import (
    KBPaths,
    atomic_write_json,
    create_ssl_context,
    ensure_owned_by_target_user,
    load_state,
    run_as_target_user,
    save_state,
)


def load_recommended_repos(plugin_dir: Path) -> list[dict[str, Any]]:
    cfg = json.loads((plugin_dir / "config" / "recommended-repos.json").read_text(encoding="utf-8"))
    return list(cfg.get("repositories") or [])


def load_installed_repos(paths: KBPaths) -> dict[str, dict[str, Any]]:
    if not paths.repos_state_file.is_file():
        return {}
    try:
        raw = json.loads(paths.repos_state_file.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except Exception:
        return {}


_REPO_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
MANAGED_RIME_MANIFEST_NAME = ".kb-managed-files.json"
_PROTECTED_RIME_TOP = frozenset({"custom_phrase.txt", "installation.yaml", "user.yaml"})


def validate_repo_id(plugin_dir: Path, repo_id: str) -> dict[str, Any]:
    raw = str(repo_id or "").strip()
    if not _REPO_ID_RE.fullmatch(raw) or raw in {".", ".."}:
        raise ValueError(f"Invalid repository id: {repo_id!r}")
    catalog = {str(r.get("id") or ""): r for r in load_recommended_repos(plugin_dir)}
    meta = catalog.get(raw)
    if meta is None:
        raise ValueError(f"Unknown repository id: {raw}")
    return meta


def resolve_safe_repo_path(paths: KBPaths, repo_id: str) -> Path:
    raw = str(repo_id or "").strip()
    if not _REPO_ID_RE.fullmatch(raw) or raw in {".", ".."}:
        raise ValueError(f"Invalid repository id: {repo_id!r}")
    raw_root = paths.repos_dir
    if raw_root.is_symlink():
        raise ValueError("Unsafe repos root: symbolic links are not allowed")
    root = raw_root.resolve()
    target = root / raw
    if target.parent != root:
        raise ValueError(f"Unsafe repository path: {repo_id!r}")
    if not target.is_symlink():
        resolved_target = target.resolve()
        if resolved_target != target and resolved_target.parent != root:
            raise ValueError(f"Unsafe repository path: {repo_id!r}")
    return target


def _measure_tree_bytes(path: Path) -> int:
    if not path.exists() or path.is_symlink():
        return 0
    if path.is_file():
        try:
            return int(path.stat().st_size)
        except OSError:
            return 0
    if not path.is_dir():
        return 0
    total = 0
    try:
        for entry in path.iterdir():
            total += _measure_tree_bytes(entry)
    except OSError:
        pass
    return total


def _is_safe_rel_path(rel: str) -> bool:
    if not rel or rel.startswith("/") or "\\" in rel:
        return False
    parts = rel.split("/")
    if any(not p or p in {".", ".."} for p in parts):
        return False
    top = parts[0]
    if top in _PROTECTED_RIME_TOP or top.endswith(".userdb") or top == "build":
        return False
    return True


def _read_managed_rime_files(rime_user_dir: Path) -> set[str] | None:
    mf = rime_user_dir / MANAGED_RIME_MANIFEST_NAME
    if not mf.is_file() or mf.is_symlink():
        return None
    try:
        obj = json.loads(mf.read_text(encoding="utf-8"))
        files = obj.get("files") if isinstance(obj, dict) else None
        if isinstance(files, list):
            return {str(x) for x in files if isinstance(x, str) and _is_safe_rel_path(str(x))}
    except Exception:
        pass
    return None


def _write_managed_rime_files(paths: KBPaths, rel_files: set[str]) -> None:
    clean = sorted(x for x in rel_files if _is_safe_rel_path(x))
    atomic_write_json(
        paths.rime_user_dir / MANAGED_RIME_MANIFEST_NAME,
        {"schemaVersion": 1, "files": clean},
        paths.user,
    )


def _infer_legacy_managed_rime_files(paths: KBPaths) -> set[str]:
    """Infer exact relative files belonging to installed repos or plugin synthesis when upgrading from a pre-manifest workspace."""
    from .shuangpin import SHUANGPIN_RIME_SCHEMA_IDS

    inferred: set[str] = {
        "default.custom.yaml",
        "custom_phrase_double.txt",
    }
    for sp_sid in SHUANGPIN_RIME_SCHEMA_IDS.values():
        inferred.add(f"{sp_sid}.schema.yaml")
        inferred.add(f"{sp_sid}.custom.yaml")
    if paths.repos_dir.is_dir() and not paths.repos_dir.is_symlink():
        try:
            for rdir in paths.repos_dir.iterdir():
                if not rdir.is_dir() or rdir.is_symlink():
                    continue
                for root_d, _dirs, files in os.walk(rdir):
                    rel_dir = Path(root_d).relative_to(rdir)
                    for fn in files:
                        rel = (rel_dir / fn).as_posix() if str(rel_dir) != "." else fn
                        if _is_safe_rel_path(rel):
                            inferred.add(rel)
                        if str(rel_dir) == "." and fn.endswith(".schema.yaml"):
                            stem = fn[: -len(".schema.yaml")]
                            inferred.add(f"{stem}.custom.yaml")
        except OSError:
            pass
    return inferred


def clean_managed_rime_user_entries(paths: KBPaths, remove_manifest: bool = False) -> None:
    """Remove ONLY build/ and plugin-managed files in rime-user/, preserving all user-authored files & non-empty dirs."""
    import shutil

    rdir = paths.rime_user_dir
    if not rdir.is_dir() or rdir.is_symlink():
        return

    build_dir = rdir / "build"
    if build_dir.exists() or build_dir.is_symlink():
        if build_dir.is_symlink() or not build_dir.is_dir():
            build_dir.unlink(missing_ok=True)
        else:
            shutil.rmtree(build_dir)

    recorded = _read_managed_rime_files(rdir)
    managed_files = recorded if recorded is not None else _infer_legacy_managed_rime_files(paths)
    touched_dirs: set[Path] = set()
    resolved_root = rdir.resolve()

    for rel in sorted(managed_files):
        if not _is_safe_rel_path(rel):
            continue
        target = rdir / rel
        if not target.exists() and not target.is_symlink():
            continue
        try:
            parent_res = target.parent.resolve()
            if parent_res != resolved_root and resolved_root not in parent_res.parents:
                continue
        except OSError:
            continue
        if target.is_symlink() or not target.is_dir():
            target.unlink(missing_ok=True)
            cur_p = target.parent
            while cur_p != rdir and resolved_root in cur_p.resolve().parents:
                touched_dirs.add(cur_p)
                cur_p = cur_p.parent

    for dpath in sorted(touched_dirs, key=lambda p: len(p.parts), reverse=True):
        if dpath.is_dir() and not dpath.is_symlink():
            try:
                if not any(dpath.iterdir()):
                    dpath.rmdir()
            except OSError:
                pass

    if remove_manifest:
        mf = rdir / MANAGED_RIME_MANIFEST_NAME
        if mf.exists() or mf.is_symlink():
            mf.unlink(missing_ok=True)


def save_installed_repos(paths: KBPaths, mapping: dict[str, dict[str, Any]]) -> None:
    atomic_write_json(paths.repos_state_file, mapping, paths.user)


def list_catalog_with_status(plugin_dir: Path, paths: KBPaths) -> list[dict[str, Any]]:
    catalog = load_recommended_repos(plugin_dir)
    installed = load_installed_repos(paths)
    state = load_state(paths)
    active_repo = state.get("activeRepoId")
    enabled_addons = set(state.get("enabledAddons") or [])

    result: list[dict[str, Any]] = []
    for entry in catalog:
        rid = entry["id"]
        inst = installed.get(rid)
        rpath = paths.repos_dir / rid
        dir_present = (rpath.is_dir() and not rpath.is_symlink()) if not paths.repos_dir.is_symlink() else False
        has_files = False
        if dir_present:
            try:
                has_files = any(True for _ in rpath.iterdir())
            except OSError:
                has_files = False
        is_inst = bool(dir_present and inst and has_files)
        has_residue = bool(((rpath.exists() or rpath.is_symlink()) and not is_inst) or (inst and not is_inst))
        disk_bytes = _measure_tree_bytes(rpath) if dir_present else 0
        is_active = (rid == active_repo) if entry["kind"] == "schema-pack" else (rid in enabled_addons)
        result.append(
            {
                **entry,
                "installed": is_inst,
                "hasResidue": has_residue,
                "diskBytes": disk_bytes,
                "active": bool(is_inst and is_active),
                "installedAt": inst.get("installedAt") if inst else None,
                "versionRef": inst.get("versionRef") if inst else None,
            }
        )
    return result


def _download_file(
    url: str,
    dest: Path,
    on_progress: Callable[[int, int], None] | None = None,
    estimated_size: int = 0,
) -> None:
    import urllib.request

    req = urllib.request.Request(url, headers={"User-Agent": "KeyboardBuddy/0.1"})
    with urllib.request.urlopen(req, timeout=90, context=create_ssl_context()) as resp, dest.open("wb") as out:
        cl_raw = resp.headers.get("Content-Length") if hasattr(resp, "headers") and resp.headers else None
        content_len = int(cl_raw) if (cl_raw and str(cl_raw).isdigit()) else 0
        total = content_len if content_len > 0 else max(0, int(estimated_size or 0))
        done = 0
        while True:
            chunk = resp.read(128 * 1024)
            if not chunk:
                break
            out.write(chunk)
            done += len(chunk)
            if on_progress:
                eff_total = max(total, done) if total > 0 else 0
                on_progress(done, eff_total)


def download_repo(
    plugin_dir: Path,
    paths: KBPaths,
    repo_id: str,
    local_archive: Path | None = None,
    on_progress: Callable[[int, int], None] | None = None,
    prefer_upstream: bool = False,
) -> dict[str, Any]:
    import shutil
    import tempfile
    import urllib.error
    import urllib.request
    from .cdn_fetch import (
        DEFAULT_CDN_SOURCES,
        apply_github_mirror_prefix,
        extract_tar_any,
        resolve_local_sim_cdn_dir,
        stream_from_local_sim_cdn,
        validate_mirror_prefix,
    )

    catalog = {r["id"]: r for r in load_recommended_repos(plugin_dir)}
    if repo_id not in catalog:
        raise ValueError(f"Unknown repository id: {repo_id}")
    meta = catalog[repo_id]
    slug = meta["repository"]
    estimated_size = int(meta.get("estimatedSize") or 20_000_000)
    state = load_state(paths)
    try:
        mirror_prefix = validate_mirror_prefix(str(state.get("mirrorPrefix") or ""))
    except ValueError:
        mirror_prefix = ""

    paths.repos_dir.mkdir(parents=True, exist_ok=True)
    target_dir = paths.repos_dir / repo_id
    stage_dir = Path(tempfile.mkdtemp(prefix=f".repo-{repo_id}-", dir=str(paths.repos_dir)))

    version_ref = "HEAD"
    try:
        local_sim_cdn = resolve_local_sim_cdn_dir(paths.data_dir) if not (local_archive and local_archive.is_file()) else None
        if meta["kind"] == "dict-addon":
            from .addon_dicts import (
                build_steam_local_library_addon,
                normalize_addon_dict_yaml,
                stage_builtin_dict_addon,
            )

            target_dict = str(meta.get("targetDictName") or "").strip()
            direct_asset_url = str(meta.get("directAssetUrl") or "").strip()
            fallback_asset_url = str(meta.get("fallbackAssetUrl") or "").strip()
            asset_prefix = str(meta.get("assetPrefix") or "").strip()
            default_url_name = (
                Path(direct_asset_url.split("?")[0]).name if direct_asset_url else ""
            ) or (
                Path(fallback_asset_url.split("?")[0]).name if fallback_asset_url else ""
            ) or f"{repo_id}.dict.yaml"
            default_stem = (
                default_url_name[: -len(".dict.yaml")]
                if default_url_name.endswith(".dict.yaml")
                else repo_id
            )
            final_stem = target_dict or default_stem
            final_yaml = stage_dir / f"{final_stem}.dict.yaml"
            raw_tmp = stage_dir / "_raw_addon.dict.yaml"

            if local_archive and local_archive.is_file():
                normalize_addon_dict_yaml(local_archive, final_yaml, final_stem)
                version_ref = "local"
            elif str(meta.get("generator") or "").strip() == "steam-local-library":
                version_ref = build_steam_local_library_addon(
                    plugin_dir,
                    paths,
                    stage_dir,
                    dict_name=final_stem,
                    on_progress=on_progress,
                )
            elif str(meta.get("builtinSource") or "").strip():
                version_ref = stage_builtin_dict_addon(
                    plugin_dir,
                    meta,
                    stage_dir,
                    on_progress=on_progress,
                )
            else:
                downloaded_addon = False
                for sim_name in dict.fromkeys([default_url_name, f"{final_stem}.dict.yaml", f"{repo_id}.dict.yaml"]):
                    if local_sim_cdn is not None and (local_sim_cdn / sim_name).is_file():
                        stream_from_local_sim_cdn(
                            local_sim_cdn / sim_name,
                            raw_tmp,
                            on_progress=on_progress,
                        )
                        version_ref = "local-sim-cdn"
                        downloaded_addon = True
                        break
                # Third-party license compliance: NEVER fetch dict-addon from our own public CDN/R2.
                # Prefer direct upstream raw/releases URL (with optional user GitHub mirror prefix).
                if not downloaded_addon and direct_asset_url:
                    for cand_url in apply_github_mirror_prefix(direct_asset_url, mirror_prefix):
                        try:
                            _download_file(cand_url, raw_tmp, on_progress=on_progress, estimated_size=estimated_size)
                            version_ref = "latest"
                            downloaded_addon = True
                            break
                        except Exception:
                            raw_tmp.unlink(missing_ok=True)
                if not downloaded_addon:
                    api_err: Exception | None = None
                    try:
                        api_url = f"https://api.github.com/repos/{slug}/releases/latest"
                        req = urllib.request.Request(api_url, headers={"User-Agent": "KeyboardBuddy/0.1"})
                        rel = json.loads(urllib.request.urlopen(req, timeout=20, context=create_ssl_context()).read().decode("utf-8"))
                        version_ref = str(rel.get("tag_name") or "latest")
                        assets = rel.get("assets") or []
                        dict_asset = next(
                            (
                                a
                                for a in assets
                                if str(a.get("name", "")).endswith(".dict.yaml")
                                and (not asset_prefix or str(a.get("name", "")).startswith(asset_prefix))
                            ),
                            None,
                        )
                        if not dict_asset:
                            raise RuntimeError(f"No matching .dict.yaml asset ({asset_prefix or '*'}) in {slug} latest release")
                        dl_url = dict_asset["browser_download_url"]
                        for cand_url in apply_github_mirror_prefix(dl_url, mirror_prefix):
                            try:
                                _download_file(cand_url, raw_tmp, on_progress=on_progress, estimated_size=estimated_size)
                                downloaded_addon = True
                                api_err = None
                                break
                            except Exception as exc:
                                api_err = exc
                                raw_tmp.unlink(missing_ok=True)
                    except Exception as exc:
                        api_err = exc

                    if not downloaded_addon and fallback_asset_url:
                        for cand_url in apply_github_mirror_prefix(fallback_asset_url, mirror_prefix):
                            try:
                                _download_file(cand_url, raw_tmp, on_progress=on_progress, estimated_size=estimated_size)
                                version_ref = "0.3.1"
                                downloaded_addon = True
                                break
                            except Exception as exc:
                                api_err = exc
                                raw_tmp.unlink(missing_ok=True)

                    if not downloaded_addon:
                        raise RuntimeError(f"无法下载扩展词库 {slug}: {api_err}")

                parsed_ver, _kept = normalize_addon_dict_yaml(raw_tmp, final_yaml, final_stem)
                raw_tmp.unlink(missing_ok=True)
                if version_ref == "latest" and parsed_ver and parsed_ver != "1.0":
                    version_ref = parsed_ver
        else:
            tmp_tar = stage_dir / "_archive.tar"
            cdn_archive = str(meta.get("cdnArchive") or "").strip()
            local_schema_file = (
                (local_sim_cdn / Path(cdn_archive).name)
                if (local_sim_cdn is not None and cdn_archive)
                else None
            )
            if local_archive and local_archive.is_file():
                shutil.copy2(local_archive, tmp_tar)
                version_ref = "local"
            elif local_schema_file is not None and local_schema_file.is_file():
                stream_from_local_sim_cdn(
                    local_schema_file,
                    tmp_tar,
                    on_progress=on_progress,
                )
                version_ref = "local-sim-cdn"
            else:
                downloaded = False
                cand_urls: list[tuple[str, str]] = []
                if prefer_upstream:
                    for branch in ("main", "master"):
                        raw_codeload = f"https://codeload.github.com/{slug}/tar.gz/refs/heads/{branch}"
                        for u in apply_github_mirror_prefix(raw_codeload, mirror_prefix):
                            cand_urls.append((branch, u))
                # High-compression verbatim .tar.zst snapshot from free edge CDNs (jsDelivr / GitHub Pages)
                if cdn_archive:
                    for src_name, base in DEFAULT_CDN_SOURCES:
                        if src_name == "cloudflare-r2":
                            continue
                        cand_urls.append((f"cdn:{src_name}", f"{base.rstrip('/')}/{cdn_archive}"))
                # Upstream GitHub codeload (when not already placed first)
                if not prefer_upstream:
                    for branch in ("main", "master"):
                        raw_codeload = f"https://codeload.github.com/{slug}/tar.gz/refs/heads/{branch}"
                        for u in apply_github_mirror_prefix(raw_codeload, mirror_prefix):
                            cand_urls.append((branch, u))
                # Cloudflare R2 verbatim snapshot strictly last as emergency fallback
                if cdn_archive:
                    r2_name, r2_base = DEFAULT_CDN_SOURCES[-1]
                    cand_urls.append((f"cdn:{r2_name}", f"{r2_base.rstrip('/')}/{cdn_archive}"))

                last_exc: Exception | None = None
                for ref_label, url in cand_urls:
                    try:
                        _download_file(url, tmp_tar, on_progress=on_progress, estimated_size=estimated_size)
                        if tmp_tar.is_file() and tmp_tar.stat().st_size > 1024:
                            version_ref = ref_label
                            downloaded = True
                            break
                    except Exception as exc:
                        last_exc = exc
                        tmp_tar.unlink(missing_ok=True)
                if not downloaded:
                    raise RuntimeError(f"无法下载词库方案 {slug}: {last_exc}")

            extract_root = stage_dir / "extracted"
            extract_root.mkdir()
            extract_tar_any(tmp_tar, extract_root)
            tmp_tar.unlink(missing_ok=True)

            children = [p for p in extract_root.iterdir()]
            src_tree = children[0] if len(children) == 1 and children[0].is_dir() else extract_root
            for item in src_tree.iterdir():
                if item.name.startswith(".git"):
                    continue
                shutil.move(str(item), str(stage_dir / item.name))
            shutil.rmtree(extract_root, ignore_errors=True)

        if target_dir.exists():
            shutil.rmtree(target_dir)
        stage_dir.rename(target_dir)
        ensure_owned_by_target_user(paths.repos_dir, paths.user)
    except Exception:
        if stage_dir.exists():
            shutil.rmtree(stage_dir, ignore_errors=True)
        raise

    installed = load_installed_repos(paths)
    installed[repo_id] = {
        "installedAt": int(time.time()),
        "versionRef": version_ref,
        "kind": meta["kind"],
    }
    save_installed_repos(paths, installed)
    return installed[repo_id]


def _parse_dict_yaml_imports(dict_yaml_path: Path) -> list[str]:
    """Extract `import_tables` entries from a Rime `.dict.yaml` frontmatter (ignoring `#` comments)."""
    if not dict_yaml_path.is_file():
        return []
    imports: list[str] = []
    in_header = False
    in_imports = False
    for raw_ln in dict_yaml_path.read_text(encoding="utf-8", errors="replace").splitlines()[:200]:
        s = raw_ln.strip()
        if s == "---":
            in_header = True
            continue
        if s == "...":
            break
        if not in_header and not s:
            continue
        code_part = raw_ln.split("#", 1)[0].rstrip()
        if not code_part.strip():
            continue
        if re.match(r"^import_tables:\s*$", code_part):
            in_imports = True
            continue
        if in_imports:
            m_item = re.match(r"^\s*-\s*([A-Za-z0-9_./-]+)\s*$", code_part)
            if m_item:
                imports.append(m_item.group(1).strip())
                continue
            if re.match(r"^\S", code_part):
                in_imports = False
    return imports


def _collect_flattened_import_tables(
    rime_user_dir: Path,
    root_dict: str,
    seen: set[str] | None = None,
) -> list[str]:
    """Recursively flatten `import_tables` because librime DictCompiler only resolves 1 level of `import_tables`."""
    if seen is None:
        seen = {root_dict}
    else:
        seen.add(root_dict)
    direct = _parse_dict_yaml_imports(rime_user_dir / f"{root_dict}.dict.yaml")
    flattened: list[str] = []
    for tbl in direct:
        if tbl in seen:
            continue
        seen.add(tbl)
        sub_imports = _collect_flattened_import_tables(rime_user_dir, tbl, seen)
        for sub in sub_imports:
            if sub not in flattened:
                flattened.append(sub)
        if tbl not in flattened:
            flattened.append(tbl)
    return flattened


def inject_addons_into_base_dictionary(
    rime_user_dir: Path,
    base_dict: str,
    addon_dict_names: list[str],
) -> None:
    """Mount enabled `dict-addon` tables directly into `<base_dict>.dict.yaml` with flattened transitive imports.

    Why in-place on `<base_dict>.dict.yaml` instead of a wrapper `kb_merged_*.dict.yaml`:
    1. librime `import_tables` is strictly 1-level (non-recursive): wrapping `rime_ice` inside another `.dict.yaml`
       silently drops `rime_ice.dict.yaml`'s own `import_tables` (`cn_dicts/8105`, `base`, `ext`, `tencent`, `others`)!
    2. Keeping `translator/dictionary: <base_dict>` preserves `<base_dict>.userdb` across addon toggles and avoids
       compiling duplicate `.table.bin` files for `reverse_lookup`.
    """
    if not addon_dict_names:
        return
    base_file = rime_user_dir / f"{base_dict}.dict.yaml"
    all_imports = _collect_flattened_import_tables(rime_user_dir, base_dict)
    for addon in addon_dict_names:
        if addon != base_dict and addon not in all_imports:
            all_imports.append(addon)

    imports_block = "import_tables:\n" + "\n".join(f"  - {t}" for t in all_imports)
    if not base_file.is_file():
        base_file.write_text(
            f'---\nname: {base_dict}\nversion: "1.0"\nsort: by_weight\nuse_preset_vocabulary: false\n{imports_block}\n...\n',
            encoding="utf-8",
        )
        return

    raw_text = base_file.read_text(encoding="utf-8", errors="replace")
    lines = raw_text.splitlines()
    end_idx = next((i for i, ln in enumerate(lines[:250]) if ln.strip() == "..."), -1)
    if end_idx == -1:
        base_file.write_text(
            f'---\nname: {base_dict}\nversion: "1.0"\n{imports_block}\n...\n' + raw_text,
            encoding="utf-8",
        )
        return

    header_lines = lines[:end_idx]
    body_lines = lines[end_idx:]

    cleaned_header: list[str] = []
    skipping_imports = False
    inserted = False
    for raw_ln in header_lines:
        code_part = raw_ln.split("#", 1)[0].rstrip()
        if re.match(r"^import_tables:\s*$", code_part):
            skipping_imports = True
            if not inserted:
                cleaned_header.append(imports_block)
                inserted = True
            continue
        if skipping_imports:
            if not code_part.strip():
                continue
            if re.match(r"^\s*-\s*", code_part):
                continue
            skipping_imports = False
        cleaned_header.append(raw_ln)

    if not inserted:
        cleaned_header.append(imports_block)

    base_file.write_text("\n".join([*cleaned_header, *body_lines]) + "\n", encoding="utf-8")


def detect_base_dictionary(schema_yaml_path: Path, default_name: str) -> str:
    if not schema_yaml_path.is_file():
        return default_name
    in_translator = False
    for line in schema_yaml_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        if re.match(r"^translator:\s*$", line):
            in_translator = True
            continue
        if in_translator:
            if re.match(r"^\S", line):
                in_translator = False
                continue
            m = re.match(r"^\s+dictionary:\s*([A-Za-z0-9_.-]+)", line)
            if m:
                return m.group(1)
    return default_name


def assemble_rime_workspace(plugin_dir: Path, paths: KBPaths) -> str:
    """Populate rime-user from active schema-pack + enabled dict-addons while preserving userdb & custom_phrase."""
    import shutil
    state = load_state(paths)
    catalog = {r["id"]: r for r in load_recommended_repos(plugin_dir)}
    active_repo_id = state.get("activeRepoId")
    if not active_repo_id or active_repo_id not in catalog:
        raise ValueError("尚未选择启用的主 Rime 方案仓库")

    repo_dir = paths.repos_dir / active_repo_id
    if not repo_dir.is_dir():
        raise FileNotFoundError(f"方案仓库未安装：{active_repo_id}")

    from .shuangpin import (
        RIME_ALGEBRA_LINES,
        SHUANGPIN_RIME_SCHEMA_IDS,
        all_workspace_schema_ids,
        normalize_shuangpin_state,
        resolve_effective_rime_schema,
        sync_custom_phrase_double,
        synthesize_fallback_shuangpin_schema,
    )

    base_default_schema = str(catalog[active_repo_id].get("defaultSchema") or "rime_ice")
    sp_state = normalize_shuangpin_state(state)
    schema_id = resolve_effective_rime_schema(base_default_schema, state)
    if state.get("activeSchema") != schema_id:
        save_state(paths, {"activeSchema": schema_id})
    paths.rime_user_dir.mkdir(parents=True, exist_ok=True)

    preserved_phrase = None
    if paths.custom_phrase_file.is_file():
        preserved_phrase = paths.custom_phrase_file.read_text(encoding="utf-8")

    clean_managed_rime_user_entries(paths, remove_manifest=False)
    managed_files: set[str] = set()

    for root_d, _dirs, files in os.walk(repo_dir):
        rel_dir = Path(root_d).relative_to(repo_dir)
        for fn in files:
            rel_posix = (rel_dir / fn).as_posix() if str(rel_dir) != "." else fn
            if rel_posix == "custom_phrase.txt" and preserved_phrase is not None:
                continue
            src_fp = Path(root_d) / fn
            if src_fp.is_symlink():
                continue
            dst_fp = paths.rime_user_dir / rel_posix
            dst_fp.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_fp, dst_fp)
            if _is_safe_rel_path(rel_posix):
                managed_files.add(rel_posix)

    if preserved_phrase is not None:
        paths.custom_phrase_file.write_text(preserved_phrase, encoding="utf-8")
    elif not paths.custom_phrase_file.is_file():
        paths.custom_phrase_file.write_text(CUSTOM_PHRASE_HEADER, encoding="utf-8")

    addon_dict_names: list[str] = []
    for addon_id in state.get("enabledAddons") or []:
        addon_dir = paths.repos_dir / addon_id
        if not addon_dir.is_dir():
            continue
        for dict_file in sorted(addon_dir.glob("*.dict.yaml")):
            shutil.copy2(dict_file, paths.rime_user_dir / dict_file.name)
            managed_files.add(dict_file.name)
            dict_stem = dict_file.name[: -len(".dict.yaml")]
            addon_dict_names.append(dict_stem)

    # Pre-stage all 4 mainstream Shuangpin schemas alongside the primary Full-Pinyin schema
    # so switching Full-Pinyin <-> Shuangpin or switching among the 4 schemes uses librime
    # in-memory `select_schema` in < 20 ms with zero redeploy!
    base_schema_file = paths.rime_user_dir / f"{base_default_schema}.schema.yaml"
    base_schema_raw = (
        base_schema_file.read_text(encoding="utf-8", errors="replace")
        if base_schema_file.is_file()
        else ""
    )
    for sp_key, sp_sid in SHUANGPIN_RIME_SCHEMA_IDS.items():
        sp_schema_file = paths.rime_user_dir / f"{sp_sid}.schema.yaml"
        if not sp_schema_file.is_file() and base_schema_raw:
            sp_schema_file.write_text(
                synthesize_fallback_shuangpin_schema(
                    base_schema_raw,
                    base_default_schema,
                    sp_sid,
                    sp_key,
                ),
                encoding="utf-8",
            )
    sync_custom_phrase_double(paths, sp_state["scheme"])

    base_dict = detect_base_dictionary(base_schema_file, base_default_schema)
    if addon_dict_names:
        inject_addons_into_base_dictionary(paths.rime_user_dir, base_dict, addon_dict_names)

    # 1. Primary Full-Pinyin custom patch
    base_patch_lines = [
        "patch:",
        "  menu/page_size: 5",
        f"  translator/prism: {base_default_schema}",
        f"  translator/dictionary: {base_dict}",
    ]
    (paths.rime_user_dir / f"{base_default_schema}.custom.yaml").write_text(
        "\n".join(base_patch_lines) + "\n",
        encoding="utf-8",
    )

    # 2. All 4 Shuangpin custom patches (sharing the exact same base dictionary table, isolating only prism + speller)
    for sp_key, sp_sid in SHUANGPIN_RIME_SCHEMA_IDS.items():
        alg_lines = RIME_ALGEBRA_LINES.get(sp_key) or RIME_ALGEBRA_LINES["flypy"]
        alphabet = (
            "zyxwvutsrqponmlkjihgfedcbaZYXWVUTSRQPONMLKJIHGFEDCBA;`"
            if sp_key in ("ms", "sogou")
            else "zyxwvutsrqponmlkjihgfedcbaZYXWVUTSRQPONMLKJIHGFEDCBA`"
        )
        sp_patch = [
            "patch:",
            "  menu/page_size: 5",
            f"  translator/prism: {sp_sid}",
            f"  translator/dictionary: {base_dict}",
        ]
        sp_patch.append(f'  speller/alphabet: "{alphabet}"')
        sp_patch.append('  speller/initials: "zyxwvutsrqponmlkjihgfedcbaZYXWVUTSRQPONMLKJIHGFEDCBA"')
        sp_patch.append("  speller/algebra:")
        for rule in alg_lines:
            sp_patch.append(f"    - {rule}")
        (paths.rime_user_dir / f"{sp_sid}.custom.yaml").write_text(
            "\n".join(sp_patch) + "\n",
            encoding="utf-8",
        )

    managed_files.add("custom_phrase_double.txt")
    managed_files.add(f"{base_default_schema}.custom.yaml")
    if (paths.rime_user_dir / f"{base_dict}.dict.yaml").is_file():
        managed_files.add(f"{base_dict}.dict.yaml")
    for sp_sid in SHUANGPIN_RIME_SCHEMA_IDS.values():
        if (paths.rime_user_dir / f"{sp_sid}.schema.yaml").is_file():
            managed_files.add(f"{sp_sid}.schema.yaml")
        managed_files.add(f"{sp_sid}.custom.yaml")

    all_sids = all_workspace_schema_ids(base_default_schema, schema_id)
    schema_list_yaml = "\n".join(f"    - schema: {sid}" for sid in all_sids)
    (paths.rime_user_dir / "default.custom.yaml").write_text(
        f"patch:\n  schema_list:\n{schema_list_yaml}\n  menu/page_size: 5\n",
        encoding="utf-8",
    )
    managed_files.add("default.custom.yaml")
    _write_managed_rime_files(paths, managed_files)
    ensure_owned_by_target_user(paths.rime_user_dir, paths.user)
    return schema_id


def run_rime_deploy_subprocess(plugin_dir: Path, paths: KBPaths, timeout: float = 180.0) -> None:
    import shutil
    if not paths.librime_so.is_file():
        raise RuntimeError("librime.so 运行时未安装，无法执行 Rime 部署编译")

    code = (
        "import sys; from pathlib import Path; "
        f"sys.path.insert(0, {str(plugin_dir / 'py_modules')!r}); "
        "from keyboard_buddy.rime_api import RimeLibrary; "
        f"ok = RimeLibrary(Path({str(paths.librime_so)!r})).deploy("
        f"Path({str(paths.shared_data_dir)!r}), Path({str(paths.rime_user_dir)!r})); "
        "raise SystemExit(0 if ok else 2)"
    )
    py_bin = shutil.which("python3") or "/usr/bin/python3"
    res = run_as_target_user([py_bin, "-c", code], paths.user, timeout=timeout)
    if res.returncode != 0:
        detail = (res.stderr or res.stdout or f"exit {res.returncode}").strip()
        raise RuntimeError(f"Rime 部署失败：{detail[-400:]}")
    ensure_owned_by_target_user(paths.rime_user_dir, paths.user)
    st = load_state(paths)
    save_state(paths, {"reloadEpoch": int(st.get("reloadEpoch") or 0) + 1})


def remove_repo(plugin_dir: Path, paths: KBPaths, repo_id: str, allow_active_schema: bool = False) -> None:
    import shutil

    meta = validate_repo_id(plugin_dir, repo_id)
    safe_id = str(meta["id"])
    target = resolve_safe_repo_path(paths, safe_id)

    state = load_state(paths)
    if not allow_active_schema and state.get("activeRepoId") == safe_id and state.get("enabled"):
        raise ValueError("当前方案正在启用中，请先切换其他方案或关闭增强后再卸载")

    if target.exists() or target.is_symlink():
        if target.is_symlink() or not target.is_dir():
            target.unlink(missing_ok=True)
        else:
            shutil.rmtree(target)

    installed = load_installed_repos(paths)
    if safe_id in installed:
        installed.pop(safe_id, None)
        save_installed_repos(paths, installed)

    updates: dict[str, Any] = {}
    if state.get("activeRepoId") == safe_id:
        updates["activeRepoId"] = None
    addons = [a for a in (state.get("enabledAddons") or []) if a != safe_id]
    if addons != (state.get("enabledAddons") or []):
        updates["enabledAddons"] = addons
    if updates:
        save_state(paths, updates)
