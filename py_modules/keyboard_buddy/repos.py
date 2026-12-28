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
    _get_state_mutation_lock,
    atomic_write_json,
    cached_tree_bytes,
    create_ssl_context,
    ensure_owned_by_target_user,
    invalidate_tree_bytes_cache,
    load_state,
    purge_entry_no_follow,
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
    if not isinstance(repo_id, str) or not _REPO_ID_RE.fullmatch(repo_id) or repo_id in {".", ".."}:
        raise ValueError(f"Invalid repository id: {repo_id!r}")
    catalog = {str(r.get("id") or ""): r for r in load_recommended_repos(plugin_dir)}
    meta = catalog.get(repo_id)
    if meta is None:
        raise ValueError(f"Unknown repository id: {repo_id}")
    return meta


def resolve_safe_repo_path(paths: KBPaths, repo_id: str) -> Path:
    if not isinstance(repo_id, str) or not _REPO_ID_RE.fullmatch(repo_id) or repo_id in {".", ".."}:
        raise ValueError(f"Invalid repository id: {repo_id!r}")
    raw_root = paths.repos_dir
    if raw_root.is_symlink():
        raise ValueError("Unsafe repos root: symbolic links are not allowed")
    root = raw_root.resolve()
    target = root / repo_id
    if target.parent != root:
        raise ValueError(f"Unsafe repository path: {repo_id!r}")
    if not target.is_symlink():
        resolved_target = target.resolve()
        if resolved_target != target and resolved_target.parent != root:
            raise ValueError(f"Unsafe repository path: {repo_id!r}")
    return target


def _list_repo_stage_residues(repos_dir: Path, repo_id: str) -> list[Path]:
    if not repos_dir.is_dir() or repos_dir.is_symlink():
        return []
    prefixes = (f".repo-{repo_id}-", f".removing-{repo_id}-")
    found: list[Path] = []
    try:
        with os.scandir(repos_dir) as it:
            for ent in it:
                if ent.name.startswith(prefixes):
                    found.append(Path(ent.path))
    except OSError:
        pass
    return found


def _is_safe_rel_path(rel: str) -> bool:
    if not rel or rel.startswith("/") or "\\" in rel:
        return False
    parts = rel.split("/")
    if any(not p or p in {".", ".."} for p in parts):
        return False
    top = parts[0]
    if top in _PROTECTED_RIME_TOP or top == MANAGED_RIME_MANIFEST_NAME or top.endswith(".userdb") or top == "build":
        return False
    return True


def _sha256_regular_file(path: Path) -> str | None:
    import hashlib
    import stat as _stat

    try:
        st = os.lstat(path)
    except OSError:
        return None
    if _stat.S_ISLNK(st.st_mode) or not _stat.S_ISREG(st.st_mode):
        return None
    h = hashlib.sha256()
    try:
        with path.open("rb") as fh:
            while True:
                chunk = fh.read(65536)
                if not chunk:
                    break
                h.update(chunk)
    except OSError:
        return None
    return h.hexdigest()


def _sha256_text(content: str) -> str:
    import hashlib

    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def _validate_rime_user_rel_no_symlink(
    rime_user_dir: Path,
    rel_posix: str,
    create_parents: bool = False,
) -> Path:
    """Strictly verify rime_user_dir, every ancestor segment, and target are non-symlinks bounded inside rime_user_dir."""
    if not _is_safe_rel_path(rel_posix):
        raise ValueError(f"Unsafe rime-user relative path: {rel_posix!r}")
    if rime_user_dir.is_symlink():
        raise ValueError("Unsafe rime-user root: symbolic links are not allowed")
    if create_parents:
        rime_user_dir.mkdir(parents=True, exist_ok=True)
    if not rime_user_dir.exists():
        return rime_user_dir / rel_posix

    resolved_root = rime_user_dir.resolve()
    parts = rel_posix.split("/")
    cur = rime_user_dir
    for seg in parts[:-1]:
        cur = cur / seg
        if cur.is_symlink():
            raise ValueError(f"Unsafe symlinked directory inside rime-user: {rel_posix!r}")
        if cur.exists():
            if not cur.is_dir():
                raise ValueError(f"Non-directory ancestor inside rime-user: {rel_posix!r}")
            cur_res = cur.resolve()
            if cur_res != resolved_root and resolved_root not in cur_res.parents:
                raise ValueError(f"Path escapes rime-user boundary: {rel_posix!r}")
        elif create_parents:
            cur.mkdir(parents=False, exist_ok=True)

    target = cur / parts[-1]
    if target.is_symlink():
        raise ValueError(f"Unsafe symlinked file inside rime-user: {rel_posix!r}")
    if target.exists():
        if target.is_dir():
            raise ValueError(f"Expected regular file in rime-user, found directory: {rel_posix!r}")
        tgt_res = target.resolve()
        if resolved_root not in tgt_res.parents:
            raise ValueError(f"Target escapes rime-user boundary: {rel_posix!r}")
    return target


def _read_managed_rime_manifest(rime_user_dir: Path) -> dict[str, str] | None:
    """Read verified v2 SHA-256 manifest `{rel_posix: sha256_hex}` (returns None if missing, corrupted, or legacy v1)."""
    if rime_user_dir.is_symlink():
        return None
    mf = rime_user_dir / MANAGED_RIME_MANIFEST_NAME
    if not mf.is_file() or mf.is_symlink():
        return None
    try:
        obj = json.loads(mf.read_text(encoding="utf-8"))
        if not isinstance(obj, dict) or obj.get("schemaVersion") != 2:
            return None
        files = obj.get("files")
        if not isinstance(files, dict):
            return None
        out: dict[str, str] = {}
        for k, v in files.items():
            if (
                isinstance(k, str)
                and _is_safe_rel_path(k)
                and isinstance(v, str)
                and len(v) == 64
                and all(ch in "0123456789abcdef" for ch in v.lower())
            ):
                out[k] = v.lower()
        return out
    except Exception:
        return None


def _write_managed_rime_manifest(paths: KBPaths, file_hashes: dict[str, str]) -> None:
    if paths.rime_user_dir.is_symlink():
        raise ValueError("Unsafe rime-user root: symbolic links are not allowed")
    clean = {k: v.lower() for k, v in sorted(file_hashes.items()) if _is_safe_rel_path(k)}
    mf = paths.rime_user_dir / MANAGED_RIME_MANIFEST_NAME
    if mf.is_symlink():
        raise ValueError("Unsafe managed manifest symlink in rime-user")
    atomic_write_json(
        mf,
        {"schemaVersion": 2, "files": clean},
        paths.user,
    )


def _compute_legacy_provenance_hashes(paths: KBPaths) -> dict[str, set[str]]:
    """Compute exact byte-for-byte SHA-256 hashes provably generated by Keyboard Buddy or installed repos.

    Used ONLY when upgrading from a pre-v2 workspace (or missing/corrupted manifest). Any file whose SHA-256
    cannot be matched byte-for-byte to an installed repo file or deterministic plugin template is NEVER touched!
    """
    from .shuangpin import (
        RIME_ALGEBRA_LINES,
        SHUANGPIN_RIME_SCHEMA_IDS,
        _collect_upstream_demo_phrase_pairs,
        _segment_full_pinyin,
        all_workspace_schema_ids,
        syllable_to_shuangpin,
        synthesize_fallback_shuangpin_schema,
    )

    allowed: dict[str, set[str]] = {}

    def _allow(rel: str, digest: str | None) -> None:
        if digest and _is_safe_rel_path(rel):
            allowed.setdefault(rel, set()).add(digest.lower())

    schema_candidates: dict[str, str] = {}
    repo_root_dicts: list[tuple[Path, str]] = []

    if paths.repos_dir.is_dir() and not paths.repos_dir.is_symlink():
        try:
            for rdir in paths.repos_dir.iterdir():
                if not rdir.is_dir() or rdir.is_symlink() or rdir.name.startswith("."):
                    continue
                for root_d, dirs, files in os.walk(rdir, followlinks=False):
                    dirs[:] = [d for d in dirs if not (Path(root_d) / d).is_symlink()]
                    rel_dir = Path(root_d).relative_to(rdir)
                    for fn in files:
                        src_fp = Path(root_d) / fn
                        if src_fp.is_symlink():
                            continue
                        rel = (rel_dir / fn).as_posix() if str(rel_dir) != "." else fn
                        digest = _sha256_regular_file(src_fp)
                        _allow(rel, digest)
                        if str(rel_dir) == "." and fn.endswith(".dict.yaml"):
                            _allow(fn, digest)
                            stem = fn[: -len(".dict.yaml")]
                            repo_root_dicts.append((rdir, stem))
                        if str(rel_dir) == "." and fn.endswith(".schema.yaml"):
                            stem = fn[: -len(".schema.yaml")]
                            try:
                                schema_candidates[stem] = src_fp.read_text(encoding="utf-8", errors="replace")
                            except OSError:
                                schema_candidates[stem] = ""
        except OSError:
            pass

    state = load_state(paths)
    active_schema = str(state.get("activeSchema") or "").strip()
    if not schema_candidates:
        for fallback_base in ("rime_ice", "wanxiang", "rime_frost"):
            schema_candidates[fallback_base] = ""

    base_dicts_by_schema: dict[str, str] = {}
    for base_schema, raw_yaml in schema_candidates.items():
        bdict = base_schema
        if raw_yaml:
            in_tr = False
            for line in raw_yaml.splitlines():
                if re.match(r"^translator:\s*$", line):
                    in_tr = True
                    continue
                if in_tr:
                    if re.match(r"^\S", line):
                        in_tr = False
                        continue
                    m = re.match(r"^\s+dictionary:\s*([A-Za-z0-9_.-]+)", line)
                    if m:
                        bdict = m.group(1)
                        break
        base_dicts_by_schema[base_schema] = bdict

        base_patch = "\n".join([
            "patch:",
            "  menu/page_size: 5",
            f"  translator/prism: {base_schema}",
            f"  translator/dictionary: {bdict}",
        ]) + "\n"
        _allow(f"{base_schema}.custom.yaml", _sha256_text(base_patch))

        for sp_key, sp_sid in SHUANGPIN_RIME_SCHEMA_IDS.items():
            if raw_yaml:
                synth_schema = synthesize_fallback_shuangpin_schema(raw_yaml, base_schema, sp_sid, sp_key)
                _allow(f"{sp_sid}.schema.yaml", _sha256_text(synth_schema))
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
                f"  translator/dictionary: {bdict}",
                f'  speller/alphabet: "{alphabet}"',
                '  speller/initials: "zyxwvutsrqponmlkjihgfedcbaZYXWVUTSRQPONMLKJIHGFEDCBA"',
                "  speller/algebra:",
                *(f"    - {rule}" for rule in alg_lines),
            ]
            _allow(f"{sp_sid}.custom.yaml", _sha256_text("\n".join(sp_patch) + "\n"))

        cand_actives = {base_schema, *SHUANGPIN_RIME_SCHEMA_IDS.values()}
        if active_schema:
            cand_actives.add(active_schema)
        for eff_sid in cand_actives:
            all_sids = all_workspace_schema_ids(base_schema, eff_sid)
            schema_list_yaml = "\n".join(f"    - schema: {sid}" for sid in all_sids)
            def_yaml = f"patch:\n  schema_list:\n{schema_list_yaml}\n  menu/page_size: 5\n"
            _allow("default.custom.yaml", _sha256_text(def_yaml))

    double_hdr = CUSTOM_PHRASE_HEADER.replace("custom_phrase.txt", "custom_phrase_double.txt")
    _allow("custom_phrase_double.txt", _sha256_text(double_hdr))
    if paths.custom_phrase_file.is_file() and not paths.custom_phrase_file.is_symlink():
        upstream_demos = _collect_upstream_demo_phrase_pairs(paths)
        try:
            src_lines = paths.custom_phrase_file.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            src_lines = []
        for sp_scheme in ("flypy", "zrm", "ms", "sogou"):
            out_lines = [double_hdr.rstrip("\n")]
            seen_pairs: set[tuple[str, str]] = set()
            in_fm = False
            for raw in src_lines:
                stripped = raw.strip()
                if stripped == "---" and len(out_lines) <= 1:
                    in_fm = True
                    continue
                if in_fm:
                    if stripped == "...":
                        in_fm = False
                    continue
                if not stripped or stripped.startswith("#"):
                    continue
                parts = raw.split("\t")
                if len(parts) < 2:
                    continue
                word, code = parts[0].strip(), parts[1].strip().lower()
                weight = parts[2].strip() if len(parts) >= 3 and parts[2].strip() else ""
                if not word or not code or (word, code) in upstream_demos:
                    continue
                syls = _segment_full_pinyin(code)
                if syls:
                    sp_codes = [syllable_to_shuangpin(sy, sp_scheme, False) for sy in syls]
                    if all(sp_codes):
                        proj = "".join(c for c in sp_codes if c)
                        if proj and (word, proj) not in seen_pairs:
                            seen_pairs.add((word, proj))
                            out_lines.append(f"{word}\t{proj}\t{weight}".rstrip("\t"))
                elif (word, code) not in seen_pairs:
                    seen_pairs.add((word, code))
                    out_lines.append(f"{word}\t{code}\t{weight}".rstrip("\t"))
            _allow("custom_phrase_double.txt", _sha256_text("\n".join(out_lines) + "\n"))

    enabled_addon_ids = [str(a) for a in (state.get("enabledAddons") or []) if isinstance(a, str)]
    active_addon_stems: list[str] = []
    for aid in enabled_addon_ids:
        adir = paths.repos_dir / aid
        if adir.is_dir() and not adir.is_symlink():
            for df in sorted(adir.glob("*.dict.yaml")):
                if not df.is_symlink():
                    active_addon_stems.append(df.name[: -len(".dict.yaml")])
    if active_addon_stems:
        for rdir, stem in repo_root_dicts:
            if stem in set(base_dicts_by_schema.values()):
                rendered = _render_injected_base_dictionary_text(rdir, stem, active_addon_stems)
                if rendered is not None:
                    _allow(f"{stem}.dict.yaml", _sha256_text(rendered))

    return allowed


def _is_verified_plugin_owned_file(
    rel_posix: str,
    target: Path,
    recorded_manifest: dict[str, str] | None,
    legacy_provenance: dict[str, set[str]] | None,
) -> bool:
    """True ONLY when target is a non-symlink regular file whose SHA-256 matches recorded manifest or exact legacy provenance."""
    cur_sha = _sha256_regular_file(target)
    if cur_sha is None:
        return False
    if recorded_manifest is not None:
        exp_sha = recorded_manifest.get(rel_posix)
        return bool(exp_sha and cur_sha == exp_sha)
    if legacy_provenance is not None:
        return cur_sha in legacy_provenance.get(rel_posix, set())
    return False


def clean_managed_rime_user_entries(paths: KBPaths, remove_manifest: bool = False) -> dict[str, str]:
    """Remove ONLY build/ and SHA-256-verified plugin-managed files in rime-user/.

    User-authored files and user-modified files (whose SHA-256 no longer matches the manifest) are strictly preserved!
    """
    with _get_state_mutation_lock():
        rdir = paths.rime_user_dir
        if not rdir.exists() or rdir.is_symlink() or not rdir.is_dir():
            return {}

        build_dir = rdir / "build"
        if build_dir.exists() or build_dir.is_symlink():
            purge_entry_no_follow(build_dir)

        recorded = _read_managed_rime_manifest(rdir)
        legacy_prov = _compute_legacy_provenance_hashes(paths) if recorded is None else None
        candidate_rels = sorted(recorded.keys()) if recorded is not None else sorted(legacy_prov.keys() if legacy_prov else [])

        touched_dirs: set[Path] = set()
        resolved_root = rdir.resolve()

        for rel in candidate_rels:
            if not _is_safe_rel_path(rel):
                continue
            try:
                target = _validate_rime_user_rel_no_symlink(rdir, rel, create_parents=False)
            except ValueError:
                continue
            if not target.exists():
                continue
            if not _is_verified_plugin_owned_file(rel, target, recorded, legacy_prov):
                continue
            target.unlink(missing_ok=True)
            cur_p = target.parent
            while cur_p != rdir:
                try:
                    if cur_p.is_symlink() or resolved_root not in cur_p.resolve().parents:
                        break
                except OSError:
                    break
                touched_dirs.add(cur_p)
                cur_p = cur_p.parent

        for dpath in sorted(touched_dirs, key=lambda p: len(p.parts), reverse=True):
            if dpath.is_dir() and not dpath.is_symlink():
                try:
                    if not any(dpath.iterdir()):
                        dpath.rmdir()
                except OSError:
                    pass

        invalidate_tree_bytes_cache(rdir)
        if remove_manifest:
            mf = rdir / MANAGED_RIME_MANIFEST_NAME
            if mf.exists() or mf.is_symlink():
                purge_entry_no_follow(mf)
        return {}


def save_installed_repos(paths: KBPaths, mapping: dict[str, dict[str, Any]]) -> None:
    atomic_write_json(paths.repos_state_file, mapping, paths.user)


def list_catalog_with_status(plugin_dir: Path, paths: KBPaths) -> list[dict[str, Any]]:
    catalog = load_recommended_repos(plugin_dir)
    installed = load_installed_repos(paths)
    state = load_state(paths)
    active_repo = state.get("activeRepoId")
    enabled_addons = set(state.get("enabledAddons") or [])
    repos_dir_ok = paths.repos_dir.is_dir() and not paths.repos_dir.is_symlink()

    result: list[dict[str, Any]] = []
    for entry in catalog:
        rid = entry["id"]
        inst = installed.get(rid)
        rpath = paths.repos_dir / rid
        dir_present = (rpath.is_dir() and not rpath.is_symlink()) if repos_dir_ok else False
        stage_residues = _list_repo_stage_residues(paths.repos_dir, rid) if repos_dir_ok else []
        has_files = False
        if dir_present:
            try:
                has_files = any(True for _ in rpath.iterdir())
            except OSError:
                has_files = False
        is_inst = bool(dir_present and inst and has_files)
        has_residue = bool(
            ((rpath.exists() or rpath.is_symlink()) and not is_inst)
            or (inst and not is_inst)
            or bool(stage_residues)
        )
        disk_bytes = cached_tree_bytes(rpath) if dir_present else 0
        for sp in stage_residues:
            disk_bytes += cached_tree_bytes(sp)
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


def _render_injected_base_dictionary_text(
    source_root: Path,
    base_dict: str,
    addon_dict_names: list[str],
) -> str | None:
    if not addon_dict_names:
        return None
    base_file = source_root / f"{base_dict}.dict.yaml"
    all_imports = _collect_flattened_import_tables(source_root, base_dict)
    for addon in addon_dict_names:
        if addon != base_dict and addon not in all_imports:
            all_imports.append(addon)

    imports_block = "import_tables:\n" + "\n".join(f"  - {t}" for t in all_imports)
    if not base_file.is_file() or base_file.is_symlink():
        return (
            f'---\nname: {base_dict}\nversion: "1.0"\nsort: by_weight\nuse_preset_vocabulary: false\n{imports_block}\n...\n'
        )

    raw_text = base_file.read_text(encoding="utf-8", errors="replace")
    lines = raw_text.splitlines()
    end_idx = next((i for i, ln in enumerate(lines[:250]) if ln.strip() == "..."), -1)
    if end_idx == -1:
        return f'---\nname: {base_dict}\nversion: "1.0"\n{imports_block}\n...\n' + raw_text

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

    return "\n".join([*cleaned_header, *body_lines]) + "\n"


def inject_addons_into_base_dictionary(
    rime_user_dir: Path,
    base_dict: str,
    addon_dict_names: list[str],
    allow_write_fn: Callable[[str, Path], bool] | None = None,
) -> bool:
    """Mount enabled `dict-addon` tables directly into `<base_dict>.dict.yaml` with flattened transitive imports."""
    if not addon_dict_names:
        return False
    rel_name = f"{base_dict}.dict.yaml"
    base_file = _validate_rime_user_rel_no_symlink(rime_user_dir, rel_name, create_parents=True)
    if allow_write_fn is not None and not allow_write_fn(rel_name, base_file):
        return False
    rendered = _render_injected_base_dictionary_text(rime_user_dir, base_dict, addon_dict_names)
    if rendered is None:
        return False
    tmp_fp = base_file.parent / f".{base_file.name}.{os.getpid()}.tmp"
    try:
        tmp_fp.write_text(rendered, encoding="utf-8")
        os.replace(tmp_fp, base_file)
    finally:
        if tmp_fp.exists():
            tmp_fp.unlink(missing_ok=True)
    return True


def detect_base_dictionary(schema_yaml_path: Path, default_name: str) -> str:
    if not schema_yaml_path.is_file() or schema_yaml_path.is_symlink():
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
    """Populate rime-user from active schema-pack + enabled dict-addons while strictly guarding symlinks and preserving unmanaged user files."""
    import shutil

    with _get_state_mutation_lock():
        if paths.rime_user_dir.is_symlink():
            raise ValueError("Unsafe rime-user root: symbolic links are not allowed")
        if paths.repos_dir.is_symlink():
            raise ValueError("Unsafe repos root: symbolic links are not allowed")

        state = load_state(paths)
        catalog = {r["id"]: r for r in load_recommended_repos(plugin_dir)}
        active_repo_id = state.get("activeRepoId")
        if not active_repo_id or active_repo_id not in catalog:
            raise ValueError("尚未选择启用的主 Rime 方案仓库")

        repo_dir = resolve_safe_repo_path(paths, str(active_repo_id))
        if not repo_dir.is_dir() or repo_dir.is_symlink():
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
        if paths.custom_phrase_file.is_symlink():
            raise ValueError("Unsafe custom_phrase.txt: symbolic links are not allowed")

        preserved_phrase = None
        if paths.custom_phrase_file.is_file():
            preserved_phrase = paths.custom_phrase_file.read_text(encoding="utf-8")

        clean_managed_rime_user_entries(paths, remove_manifest=False)
        managed_hashes: dict[str, str] = {}

        def _can_write_managed(rel_posix: str, dst_fp: Path) -> bool:
            if dst_fp.is_symlink():
                raise ValueError(f"Unsafe symlink target in rime-user: {rel_posix!r}")
            if dst_fp.exists() and rel_posix not in managed_hashes:
                return False
            return True

        def _write_managed_text(rel_posix: str, content: str) -> bool:
            dst_fp = _validate_rime_user_rel_no_symlink(paths.rime_user_dir, rel_posix, create_parents=True)
            if not _can_write_managed(rel_posix, dst_fp):
                return False
            tmp_fp = dst_fp.parent / f".{dst_fp.name}.{os.getpid()}.tmp"
            try:
                tmp_fp.write_text(content, encoding="utf-8")
                os.replace(tmp_fp, dst_fp)
            finally:
                if tmp_fp.exists():
                    tmp_fp.unlink(missing_ok=True)
            digest = _sha256_regular_file(dst_fp)
            if digest:
                managed_hashes[rel_posix] = digest
            return True

        def _copy_managed_file(src_fp: Path, rel_posix: str) -> bool:
            dst_fp = _validate_rime_user_rel_no_symlink(paths.rime_user_dir, rel_posix, create_parents=True)
            if not _can_write_managed(rel_posix, dst_fp):
                return False
            tmp_fp = dst_fp.parent / f".{dst_fp.name}.{os.getpid()}.tmp"
            try:
                shutil.copy2(src_fp, tmp_fp, follow_symlinks=False)
                os.replace(tmp_fp, dst_fp)
            finally:
                if tmp_fp.exists():
                    tmp_fp.unlink(missing_ok=True)
            digest = _sha256_regular_file(dst_fp)
            if digest:
                managed_hashes[rel_posix] = digest
            return True

        for root_d, dirs, files in os.walk(repo_dir, followlinks=False):
            dirs[:] = [d for d in dirs if not (Path(root_d) / d).is_symlink()]
            rel_dir = Path(root_d).relative_to(repo_dir)
            for fn in files:
                rel_posix = (rel_dir / fn).as_posix() if str(rel_dir) != "." else fn
                if rel_posix == "custom_phrase.txt":
                    if preserved_phrase is None and not paths.custom_phrase_file.exists():
                        src_cp = Path(root_d) / fn
                        if not src_cp.is_symlink() and src_cp.is_file():
                            shutil.copy2(src_cp, paths.custom_phrase_file, follow_symlinks=False)
                    continue
                if not _is_safe_rel_path(rel_posix):
                    continue
                src_fp = Path(root_d) / fn
                if src_fp.is_symlink() or not src_fp.is_file():
                    continue
                _copy_managed_file(src_fp, rel_posix)

        if preserved_phrase is not None:
            paths.custom_phrase_file.write_text(preserved_phrase, encoding="utf-8")
        elif not paths.custom_phrase_file.is_file():
            paths.custom_phrase_file.write_text(CUSTOM_PHRASE_HEADER, encoding="utf-8")

        addon_dict_names: list[str] = []
        for addon_id in state.get("enabledAddons") or []:
            if not isinstance(addon_id, str) or not _REPO_ID_RE.fullmatch(addon_id):
                continue
            addon_dir = resolve_safe_repo_path(paths, addon_id)
            if not addon_dir.is_dir() or addon_dir.is_symlink():
                continue
            for dict_file in sorted(addon_dir.glob("*.dict.yaml")):
                if dict_file.is_symlink() or not dict_file.is_file():
                    continue
                _copy_managed_file(dict_file, dict_file.name)
                dict_stem = dict_file.name[: -len(".dict.yaml")]
                addon_dict_names.append(dict_stem)

        base_schema_rel = f"{base_default_schema}.schema.yaml"
        base_schema_file = _validate_rime_user_rel_no_symlink(paths.rime_user_dir, base_schema_rel, create_parents=False)
        base_schema_raw = (
            base_schema_file.read_text(encoding="utf-8", errors="replace")
            if base_schema_file.is_file()
            else ""
        )
        for sp_key, sp_sid in SHUANGPIN_RIME_SCHEMA_IDS.items():
            sp_rel = f"{sp_sid}.schema.yaml"
            sp_schema_file = _validate_rime_user_rel_no_symlink(paths.rime_user_dir, sp_rel, create_parents=False)
            if not sp_schema_file.exists() and base_schema_raw:
                _write_managed_text(
                    sp_rel,
                    synthesize_fallback_shuangpin_schema(
                        base_schema_raw,
                        base_default_schema,
                        sp_sid,
                        sp_key,
                    ),
                )

        if sync_custom_phrase_double(paths, sp_state["scheme"], allow_unmanaged_check=_can_write_managed):
            cp_double_sha = _sha256_regular_file(paths.rime_user_dir / "custom_phrase_double.txt")
            if cp_double_sha:
                managed_hashes["custom_phrase_double.txt"] = cp_double_sha

        base_dict = detect_base_dictionary(base_schema_file, base_default_schema)
        if addon_dict_names:
            base_dict_rel = f"{base_dict}.dict.yaml"
            if inject_addons_into_base_dictionary(
                paths.rime_user_dir,
                base_dict,
                addon_dict_names,
                allow_write_fn=_can_write_managed,
            ):
                bd_sha = _sha256_regular_file(paths.rime_user_dir / base_dict_rel)
                if bd_sha:
                    managed_hashes[base_dict_rel] = bd_sha

        base_patch_lines = [
            "patch:",
            "  menu/page_size: 5",
            f"  translator/prism: {base_default_schema}",
            f"  translator/dictionary: {base_dict}",
        ]
        _write_managed_text(f"{base_default_schema}.custom.yaml", "\n".join(base_patch_lines) + "\n")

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
                f'  speller/alphabet: "{alphabet}"',
                '  speller/initials: "zyxwvutsrqponmlkjihgfedcbaZYXWVUTSRQPONMLKJIHGFEDCBA"',
                "  speller/algebra:",
                *(f"    - {rule}" for rule in alg_lines),
            ]
            _write_managed_text(f"{sp_sid}.custom.yaml", "\n".join(sp_patch) + "\n")

        all_sids = all_workspace_schema_ids(base_default_schema, schema_id)
        schema_list_yaml = "\n".join(f"    - schema: {sid}" for sid in all_sids)
        _write_managed_text(
            "default.custom.yaml",
            f"patch:\n  schema_list:\n{schema_list_yaml}\n  menu/page_size: 5\n",
        )
        _write_managed_rime_manifest(paths, managed_hashes)
        invalidate_tree_bytes_cache(paths.rime_user_dir)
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
    invalidate_tree_bytes_cache(paths.rime_user_dir)
    ensure_owned_by_target_user(paths.rime_user_dir, paths.user)
    st = load_state(paths)
    save_state(paths, {"reloadEpoch": int(st.get("reloadEpoch") or 0) + 1, "rimeNeedsRedeploy": False})


def remove_repo(plugin_dir: Path, paths: KBPaths, repo_id: str, allow_active_schema: bool = False) -> None:
    meta = validate_repo_id(plugin_dir, repo_id)
    safe_id = str(meta["id"])
    target = resolve_safe_repo_path(paths, safe_id)

    state = load_state(paths)
    if not allow_active_schema and state.get("activeRepoId") == safe_id and state.get("enabled"):
        raise ValueError("当前方案正在启用中，请先切换其他方案或关闭增强后再卸载")

    purge_entry_no_follow(target)
    if not paths.repos_dir.is_symlink() and paths.repos_dir.is_dir():
        root = paths.repos_dir.resolve()
        for sp in _list_repo_stage_residues(paths.repos_dir, safe_id):
            if sp.parent.resolve() == root:
                purge_entry_no_follow(sp)
    invalidate_tree_bytes_cache(paths.repos_dir)

    installed = load_installed_repos(paths)
    if safe_id in installed:
        installed.pop(safe_id, None)
        save_installed_repos(paths, installed)
