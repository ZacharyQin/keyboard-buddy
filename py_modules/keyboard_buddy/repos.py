"""Configurable Rime upstream repository catalog, assembly, and out-of-process deploy."""
from __future__ import annotations

import errno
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
    MIN_POST_INSTALL_FREE_BYTES,
    _get_state_mutation_lock,
    atomic_copy_file_no_follow,
    atomic_write_json,
    compute_install_space_needed,
    atomic_write_text_no_follow,
    cached_tree_bytes,
    create_ssl_context,
    ensure_disk_space,
    ensure_owned_by_target_user,
    ensure_real_directory_chain,
    invalidate_tree_bytes_cache,
    is_orphan_stage_dir_safe_to_clean,
    load_state,
    purge_entry_no_follow,
    register_active_stage_path,
    run_as_target_user,
    save_state,
    unregister_active_stage_path,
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

WANXIANG_GRAM_BUNDLE_ID = "rime-wanxiang-gram"
WANXIANG_GRAM_FILENAME = "wanxiang-lts-zh-hans.gram"
WANXIANG_GRAM_LANGUAGE = "wanxiang-lts-zh-hans"


def is_active_primary_repo_installed(paths: KBPaths, state: dict[str, Any] | None = None) -> bool:
    """Return True when state.activeRepoId refers to a real non-symlink installed directory under paths.repos_dir."""
    st = state if isinstance(state, dict) else load_state(paths)
    active_id = str(st.get("activeRepoId") or "").strip()
    if not active_id or not _REPO_ID_RE.fullmatch(active_id):
        return False
    if paths.data_dir.is_symlink() or paths.repos_dir.is_symlink():
        return False
    rdir = paths.repos_dir / active_id
    return bool(rdir.is_dir() and not rdir.is_symlink())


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
    if paths.data_dir.is_symlink():
        raise ValueError("Unsafe data root: symbolic links are not allowed")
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


def preflight_rime_workspace_safety(paths: KBPaths, check_repos_root: bool = True) -> None:
    """Reject symlinked data_dir, rime_user_dir, build/, custom_phrase.txt, manifest, or repos_dir BEFORE any destructive mutation."""
    import stat as _stat

    if paths.data_dir.is_symlink():
        raise ValueError("Unsafe data_dir: symbolic links are not allowed")
    if check_repos_root and paths.repos_dir.is_symlink():
        raise ValueError("Unsafe repos root: symbolic links are not allowed")
    rdir = paths.rime_user_dir
    if rdir.is_symlink():
        raise ValueError("Unsafe rime-user root: symbolic links are not allowed")
    if rdir.exists():
        st = os.lstat(rdir)
        if _stat.S_ISLNK(st.st_mode) or not _stat.S_ISDIR(st.st_mode):
            raise ValueError("Unsafe rime-user root: expected a real directory")
        for special_name in ("custom_phrase.txt", MANAGED_RIME_MANIFEST_NAME):
            sp = rdir / special_name
            if sp.is_symlink():
                raise ValueError(f"Unsafe symlink inside rime-user: {special_name}")
        mf = rdir / MANAGED_RIME_MANIFEST_NAME
        if mf.exists():
            mst = os.lstat(mf)
            if _stat.S_ISLNK(mst.st_mode):
                raise ValueError("Unsafe managed manifest symlink in rime-user")


def purge_rime_build_dir_safely(paths: KBPaths) -> bool:
    """Safely remove ONLY rime-user/build/ after validating data_dir and rime-user/ are real non-symlink directories."""
    preflight_rime_workspace_safety(paths, check_repos_root=False)
    rdir = paths.rime_user_dir
    if not rdir.exists():
        return False
    ensure_real_directory_chain(paths.data_dir, rdir, create=False)
    build_dir = rdir / "build"
    return purge_entry_no_follow(build_dir, anchor_root=rdir)


def _list_repo_stage_residues(repos_dir: Path, repo_id: str) -> list[Path]:
    """List ONLY safe orphaned `.repo-<id>-*` download staging directories (never `.removing-*` recovery copies or live PIDs)."""
    if not repos_dir.is_dir() or repos_dir.is_symlink():
        return []
    prefix = f".repo-{repo_id}-"
    found: list[Path] = []
    try:
        with os.scandir(repos_dir) as it:
            for ent in it:
                if ent.name.startswith(prefix):
                    cand = Path(ent.path)
                    if is_orphan_stage_dir_safe_to_clean(cand):
                        found.append(cand)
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
    """Read verified v2 SHA-256 manifest `{rel_posix: sha256_hex}` (returns None if missing, corrupted, non-regular, or legacy v1)."""
    import stat as _stat

    if rime_user_dir.is_symlink():
        return None
    mf = rime_user_dir / MANAGED_RIME_MANIFEST_NAME
    try:
        st_m = os.lstat(mf)
    except OSError:
        return None
    if _stat.S_ISLNK(st_m.st_mode) or not _stat.S_ISREG(st_m.st_mode):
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


def _write_managed_rime_manifest(
    paths: KBPaths,
    file_hashes: dict[str, str],
    *,
    require_persisted: bool = False,
) -> None:
    import stat as _stat

    if paths.rime_user_dir.is_symlink():
        raise ValueError("Unsafe rime-user root: symbolic links are not allowed")
    clean = {k: v.lower() for k, v in sorted(file_hashes.items()) if _is_safe_rel_path(k)}
    mf = paths.rime_user_dir / MANAGED_RIME_MANIFEST_NAME
    try:
        st_m = os.lstat(mf)
        if _stat.S_ISLNK(st_m.st_mode):
            raise ValueError("Unsafe managed manifest symlink in rime-user")
        if _stat.S_ISDIR(st_m.st_mode):
            # B1-2: If user or anomaly created a directory named `.kb-managed-files.json`, NEVER delete or overwrite it!
            if require_persisted or bool(clean):
                raise IsADirectoryError("Managed Rime manifest path .kb-managed-files.json is occupied by a directory")
            return
    except FileNotFoundError:
        pass
    serialized = json.dumps({"schemaVersion": 2, "files": clean}, indent=2, ensure_ascii=False) + "\n"
    atomic_write_text_no_follow(
        mf,
        serialized,
        user=paths.user,
        anchor_root=paths.rime_user_dir,
    )


def detect_schema_grammar_language(schema_yaml_text: str, default_schema: str = "") -> str:
    """Extract `grammar/language` stem (e.g. `wanxiang-lts-zh-hans`) from a Rime `.schema.yaml`."""
    if schema_yaml_text:
        in_grammar = False
        for raw_line in schema_yaml_text.splitlines():
            code = raw_line.split("#", 1)[0].rstrip()
            if not code.strip():
                continue
            if re.match(r"^grammar:\s*$", code):
                in_grammar = True
                continue
            if in_grammar:
                if re.match(r"^\S", code):
                    in_grammar = False
                    continue
                m = re.match(r'^\s+language:\s*["\x27]?([A-Za-z0-9_.-]+)["\x27]?\s*$', code)
                if m:
                    return m.group(1).strip()
    if default_schema == "wanxiang":
        return "wanxiang-lts-zh-hans"
    return ""


_OCTAGRAM_FORMAT_MAGIC = b"Rime::Grammar/1.0"
_OCTAGRAM_HEADER_BYTES = 44
_OCTAGRAM_OFFSET_PTR_POS = 40
_OCTAGRAM_DARTS_UNIT_BYTES = 4
_OCTAGRAM_DARTS_BLOCK_UNITS = 256


def _is_valid_gram_model_file(path: Path) -> bool:
    """Return True iff `path` is a non-symlink regular Octagram `Rime::Grammar/1.0` binary with valid Darts 256-unit blocks."""
    import stat as _stat
    import struct

    flags = (
        os.O_RDONLY
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_CLOEXEC", 0)
        | getattr(os, "O_NONBLOCK", 0)
    )
    try:
        fd = os.open(os.fspath(path), flags)
    except OSError:
        return False

    try:
        st = os.fstat(fd)
        if not _stat.S_ISREG(st.st_mode):
            return False
        file_size = int(st.st_size)
        min_valid_bytes = _OCTAGRAM_HEADER_BYTES + (_OCTAGRAM_DARTS_BLOCK_UNITS * _OCTAGRAM_DARTS_UNIT_BYTES)
        if file_size < min_valid_bytes:
            return False

        buf = bytearray()
        while len(buf) < _OCTAGRAM_HEADER_BYTES:
            chunk = os.read(fd, _OCTAGRAM_HEADER_BYTES - len(buf))
            if not chunk:
                return False
            buf.extend(chunk)
    except OSError:
        return False
    finally:
        try:
            os.close(fd)
        except OSError:
            pass

    format_field = bytes(buf[:32])
    nul_pos = format_field.find(b"\x00")
    if nul_pos <= 0 or format_field[:nul_pos] != _OCTAGRAM_FORMAT_MAGIC:
        return False

    _db_checksum, double_array_size, double_array_rel_offset = struct.unpack("<IIi", bytes(buf[32:44]))
    if (
        double_array_size < _OCTAGRAM_DARTS_BLOCK_UNITS
        or (double_array_size % _OCTAGRAM_DARTS_BLOCK_UNITS) != 0
        or double_array_rel_offset <= 0
    ):
        return False
    array_file_offset = _OCTAGRAM_OFFSET_PTR_POS + double_array_rel_offset
    if array_file_offset < _OCTAGRAM_HEADER_BYTES or (array_file_offset % _OCTAGRAM_DARTS_UNIT_BYTES) != 0:
        return False
    array_byte_len = double_array_size * _OCTAGRAM_DARTS_UNIT_BYTES
    if array_file_offset + array_byte_len > file_size:
        return False
    return True


def has_installed_gram_model(
    paths: KBPaths,
    gram_language: str,
    repo_dir: Path | None = None,
) -> bool:
    """Check whether Rime will resolve `<gram_language>.gram` to a valid Octagram binary (`rime-user` shadows `shared_data_dir`)."""
    stem = str(gram_language or "").strip()
    if not stem:
        return False
    gram_name = stem if stem.endswith(".gram") else f"{stem}.gram"
    if paths.rime_user_dir.is_symlink():
        return False
    user_cand = paths.rime_user_dir / gram_name
    if os.path.lexists(user_cand):
        # In librime ResourceResolver, user_data_dir always shadows shared_data_dir when a path entry exists.
        return _is_valid_gram_model_file(user_cand)
    if repo_dir is not None and not repo_dir.is_symlink():
        repo_cand = repo_dir / gram_name
        if _is_valid_gram_model_file(repo_cand):
            return True
    if not paths.shared_data_dir.is_symlink():
        shared_cand = paths.shared_data_dir / gram_name
        if _is_valid_gram_model_file(shared_cand):
            return True
    return False


def _is_same_inode_as_gram_bundle_in_bundles_dir(bundles_dir: Path, cand_fp: Path) -> bool:
    import stat as _stat

    if bundles_dir.is_symlink() or not bundles_dir.is_dir():
        return False
    try:
        st_cand = os.lstat(cand_fp)
    except OSError:
        return False
    if _stat.S_ISLNK(st_cand.st_mode) or not _stat.S_ISREG(st_cand.st_mode) or st_cand.st_ino <= 0:
        return False

    cand_dirs: list[Path] = [bundles_dir / WANXIANG_GRAM_BUNDLE_ID]
    stage_prefixes = (
        f".{WANXIANG_GRAM_BUNDLE_ID}.old-",
        f".{WANXIANG_GRAM_BUNDLE_ID}.stage-",
        f".removing-{WANXIANG_GRAM_BUNDLE_ID}-",
        f".backup-{WANXIANG_GRAM_BUNDLE_ID}-",
    )
    try:
        with os.scandir(bundles_dir) as it:
            for ent in it:
                if ent.name.startswith(stage_prefixes) and not ent.is_symlink() and ent.is_dir(follow_symlinks=False):
                    cand_dirs.append(Path(ent.path))
    except OSError:
        pass

    for bdir in cand_dirs:
        if bdir.is_symlink():
            continue
        b_gram = bdir / WANXIANG_GRAM_FILENAME
        try:
            st_b = os.lstat(b_gram)
        except OSError:
            continue
        if not _stat.S_ISLNK(st_b.st_mode) and _stat.S_ISREG(st_b.st_mode):
            if (st_cand.st_dev, st_cand.st_ino) == (st_b.st_dev, st_b.st_ino):
                return True
    return False


def _is_same_inode_as_installed_gram_bundle(paths: KBPaths, cand_fp: Path) -> bool:
    """Return True iff `cand_fp` is a non-symlink regular file sharing `(st_dev, st_ino)` with the installed (or actively retiring) Wanxiang grammar bundle."""
    if paths.data_dir.is_symlink() or paths.bundles_dir.is_symlink():
        return False
    return _is_same_inode_as_gram_bundle_in_bundles_dir(paths.bundles_dir, cand_fp)


def is_unmanaged_wanxiang_gram_present(paths: KBPaths) -> bool:
    """Return True iff rime-user/wanxiang-lts-zh-hans.gram is a valid non-symlink Octagram file NOT owned by the plugin."""
    if paths.data_dir.is_symlink() or paths.rime_user_dir.is_symlink():
        return False
    gram_fp = paths.rime_user_dir / WANXIANG_GRAM_FILENAME
    if not _is_valid_gram_model_file(gram_fp):
        return False
    if _is_same_inode_as_installed_gram_bundle(paths, gram_fp):
        return False
    recorded = _read_managed_rime_manifest(paths.rime_user_dir)
    if recorded is not None and WANXIANG_GRAM_FILENAME in recorded:
        return False
    return True


def _wanxiang_grammar_patch_lines(base_default_schema: str, *, for_shuangpin: bool) -> list[str]:
    if base_default_schema == "wanxiang":
        if not for_shuangpin:
            return [f"  grammar/language: {WANXIANG_GRAM_LANGUAGE}"]
        return [
            f"  grammar/language: {WANXIANG_GRAM_LANGUAGE}",
            "  grammar/collocation_max_length: 6",
            "  grammar/collocation_min_length: 2",
            "  grammar/collocation_penalty: -14",
            "  grammar/non_collocation_penalty: -6",
            "  grammar/weak_collocation_penalty: -100",
            "  grammar/rear_penalty: -18",
            "  translator/max_homophones: 8",
        ]
    if base_default_schema == "rime_frost":
        return [
            f"  grammar/language: {WANXIANG_GRAM_LANGUAGE}",
            "  grammar/collocation_max_length: 5",
            "  grammar/collocation_min_length: 2",
            "  grammar/collocation_penalty: -14",
            "  grammar/non_collocation_penalty: -4",
            "  translator/contextual_suggestions: true",
            "  translator/max_homophones: 7",
            "  translator/max_homographs: 7",
        ]
    return [
        f"  grammar/language: {WANXIANG_GRAM_LANGUAGE}",
        "  grammar/collocation_max_length: 5",
        "  grammar/collocation_min_length: 2",
        "  grammar/collocation_penalty: -12",
        "  grammar/non_collocation_penalty: -12",
        "  grammar/weak_collocation_penalty: -24",
        "  grammar/rear_penalty: -18",
        "  translator/contextual_suggestions: true",
        "  translator/max_homophones: 7",
        "  translator/max_homographs: 7",
    ]


def render_base_custom_patch(
    base_default_schema: str,
    base_dict: str,
    *,
    disable_grammar: bool = False,
    enable_wanxiang_grammar: bool = False,
) -> str:
    lines = [
        "patch:",
        "  menu/page_size: 5",
        f"  translator/prism: {base_default_schema}",
        f"  translator/dictionary: {base_dict}",
    ]
    if disable_grammar:
        lines.extend([
            '  grammar/language: ""',
            "  translator/contextual_suggestions: false",
            "  translator/max_homophones: 1",
            "  translator/max_homographs: 1",
        ])
    elif enable_wanxiang_grammar:
        lines.extend(_wanxiang_grammar_patch_lines(base_default_schema, for_shuangpin=False))
    return "\n".join(lines) + "\n"


def render_shuangpin_custom_patch(
    sp_key: str,
    sp_sid: str,
    base_dict: str,
    *,
    disable_grammar: bool = False,
    enable_wanxiang_grammar: bool = False,
    base_default_schema: str = "rime_ice",
) -> str:
    from .shuangpin import RIME_ALGEBRA_LINES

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
    if disable_grammar:
        sp_patch.extend([
            '  grammar/language: ""',
            "  translator/contextual_suggestions: false",
            "  translator/max_homophones: 1",
            "  translator/max_homographs: 1",
        ])
    elif enable_wanxiang_grammar:
        sp_patch.extend(_wanxiang_grammar_patch_lines(base_default_schema, for_shuangpin=True))
    return "\n".join(sp_patch) + "\n"


def render_default_custom_yaml(base_default_schema: str, effective_schema_id: str) -> str:
    from .shuangpin import all_workspace_schema_ids

    all_sids = all_workspace_schema_ids(base_default_schema, effective_schema_id)
    schema_list_yaml = "\n".join(f"    - schema: {sid}" for sid in all_sids)
    return f"patch:\n  schema_list:\n{schema_list_yaml}\n  menu/page_size: 5\n"


def _compute_legacy_provenance_hashes(paths: KBPaths) -> dict[str, set[str]]:
    """Compute exact byte-for-byte SHA-256 hashes provably written by Keyboard Buddy in a pre-v2 workspace.

    Strict scoping rules (B1-2 + H04):
    1. Only inspects the primary `activeRepoId` (or, if `activeRepoId` was cleared, recorded installed `schema-pack` repos
       from `repos-installed.json`) for full tree file copies — NEVER arbitrary unrecorded/unactivated directories in `repos/`!
    2. For `dict-addon` repositories, ONLY inspects `enabledAddons` (recorded in `state.json` and `repos-installed.json`),
       and ONLY their top-level `*.dict.yaml` files (matching baseline `assemble_rime_workspace` copy rules)!
    3. Recognizes deterministic plugin-synthesized `.custom.yaml`, fallback Shuangpin `.schema.yaml`, `custom_phrase_double.txt`,
       AND deterministic addon-injected `<base_dict>.dict.yaml` (using any subset/order of active `enabledAddons` or current
       `import_tables` entries matching installed addon stems) so first-time addon uninstall on an upgraded 69442df workspace
       cleanly recognizes and strips the old addon!
    """
    from .shuangpin import (
        SHUANGPIN_RIME_SCHEMA_IDS,
        render_custom_phrase_double_text,
        synthesize_fallback_shuangpin_schema,
    )

    allowed: dict[str, set[str]] = {}

    def _allow(rel: str, digest: str | None) -> None:
        if digest and _is_safe_rel_path(rel):
            allowed.setdefault(rel, set()).add(digest.lower())

    state = load_state(paths)
    installed_map = load_installed_repos(paths)
    active_repo_id = str(state.get("activeRepoId") or "").strip()
    active_schema = str(state.get("activeSchema") or "").strip()
    enabled_addon_ids = [
        str(a)
        for a in (state.get("enabledAddons") or [])
        if isinstance(a, str) and _REPO_ID_RE.fullmatch(str(a))
    ]

    candidate_primary_ids: list[str] = []
    if active_repo_id and _REPO_ID_RE.fullmatch(active_repo_id):
        candidate_primary_ids.append(active_repo_id)
    elif installed_map:
        for rid, meta in installed_map.items():
            if (
                isinstance(rid, str)
                and _REPO_ID_RE.fullmatch(rid)
                and isinstance(meta, dict)
                and meta.get("kind") == "schema-pack"
            ):
                candidate_primary_ids.append(rid)

    schema_candidates: dict[str, str] = {}
    primary_repo_dirs: list[Path] = []

    if paths.repos_dir.is_dir() and not paths.repos_dir.is_symlink():
        # 1. Primary schema-pack files (ONLY from activeRepoId / recorded primary schema-packs)
        for pid in candidate_primary_ids:
            rdir = paths.repos_dir / pid
            if not rdir.is_dir() or rdir.is_symlink():
                continue
            primary_repo_dirs.append(rdir)
            for root_d, dirs, files in os.walk(rdir, followlinks=False):
                dirs[:] = [d for d in dirs if not (Path(root_d) / d).is_symlink()]
                rel_dir = Path(root_d).relative_to(rdir)
                for fn in files:
                    src_fp = Path(root_d) / fn
                    if src_fp.is_symlink() or not src_fp.is_file():
                        continue
                    rel = (rel_dir / fn).as_posix() if str(rel_dir) != "." else fn
                    _allow(rel, _sha256_regular_file(src_fp))
                    if str(rel_dir) == "." and fn.endswith(".schema.yaml"):
                        stem = fn[: -len(".schema.yaml")]
                        try:
                            schema_candidates[stem] = src_fp.read_text(encoding="utf-8", errors="replace")
                        except OSError:
                            schema_candidates[stem] = ""

        # 2. Enabled dict-addon files: ONLY top-level `*.dict.yaml` from `enabledAddons`!
        active_addon_stems: list[str] = []
        for aid in enabled_addon_ids:
            adir = paths.repos_dir / aid
            if not adir.is_dir() or adir.is_symlink():
                continue
            for df in sorted(adir.glob("*.dict.yaml")):
                if df.is_symlink() or not df.is_file():
                    continue
                _allow(df.name, _sha256_regular_file(df))
                stem = df.name[: -len(".dict.yaml")]
                if stem not in active_addon_stems:
                    active_addon_stems.append(stem)
    else:
        active_addon_stems = []

    if not schema_candidates and active_schema:
        for known_base in ("rime_ice", "wanxiang", "rime_frost"):
            if active_schema == known_base or active_schema in SHUANGPIN_RIME_SCHEMA_IDS.values():
                schema_candidates[known_base] = ""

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

        for dis_gram, en_gram in ((False, False), (True, False), (False, True)):
            _allow(
                f"{base_schema}.custom.yaml",
                _sha256_text(
                    render_base_custom_patch(
                        base_schema,
                        bdict,
                        disable_grammar=dis_gram,
                        enable_wanxiang_grammar=en_gram,
                    )
                ),
            )

        for sp_key, sp_sid in SHUANGPIN_RIME_SCHEMA_IDS.items():
            if raw_yaml:
                synth_schema = synthesize_fallback_shuangpin_schema(raw_yaml, base_schema, sp_sid, sp_key)
                _allow(f"{sp_sid}.schema.yaml", _sha256_text(synth_schema))
            for dis_gram, en_gram in ((False, False), (True, False), (False, True)):
                _allow(
                    f"{sp_sid}.custom.yaml",
                    _sha256_text(
                        render_shuangpin_custom_patch(
                            sp_key,
                            sp_sid,
                            bdict,
                            disable_grammar=dis_gram,
                            enable_wanxiang_grammar=en_gram,
                            base_default_schema=base_schema,
                        )
                    ),
                )

        cand_actives = {base_schema, *SHUANGPIN_RIME_SCHEMA_IDS.values()}
        if active_schema:
            cand_actives.add(active_schema)
        for eff_sid in cand_actives:
            _allow("default.custom.yaml", _sha256_text(render_default_custom_yaml(base_schema, eff_sid)))

    for sp_scheme in ("flypy", "zrm", "ms", "sogou"):
        _allow("custom_phrase_double.txt", _sha256_text(render_custom_phrase_double_text(paths, sp_scheme)))

    # 3. Deterministic addon-injected `<base_dict>.dict.yaml` provenance for pre-manifest 69442df workspaces!
    for rdir in primary_repo_dirs:
        for bdict in set(base_dicts_by_schema.values()):
            if active_addon_stems:
                rendered = _render_injected_base_dictionary_text(rdir, bdict, active_addon_stems)
                if rendered is not None:
                    _allow(f"{bdict}.dict.yaml", _sha256_text(rendered))
            # Also check if current rime-user/<bdict>.dict.yaml is byte-for-byte equal to injecting its current
            # non-base import_tables stems onto `rdir/<bdict>.dict.yaml` (handles pre-manifest multi-addon orderings)
            cur_user_bd = paths.rime_user_dir / f"{bdict}.dict.yaml"
            if cur_user_bd.is_file() and not cur_user_bd.is_symlink():
                base_stems = set(_collect_flattened_import_tables(rdir, bdict))
                cur_imports = _parse_dict_yaml_imports(cur_user_bd)
                extra_stems = [s for s in cur_imports if s not in base_stems and s != bdict]
                if extra_stems:
                    rendered_cur = _render_injected_base_dictionary_text(rdir, bdict, extra_stems)
                    if rendered_cur is not None:
                        _allow(f"{bdict}.dict.yaml", _sha256_text(rendered_cur))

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


def is_managed_rime_user_file(paths: KBPaths, rel_posix: str) -> bool:
    """Check whether `rime-user/<rel_posix>` is currently a SHA-256-verified (or bundle-inode-identical) plugin-managed file."""
    with _get_state_mutation_lock():
        rdir = paths.rime_user_dir
        if not rdir.is_dir() or rdir.is_symlink() or not _is_safe_rel_path(rel_posix):
            return False
        try:
            target = _validate_rime_user_rel_no_symlink(rdir, rel_posix, create_parents=False)
        except ValueError:
            return False
        if not target.exists():
            return False
        if rel_posix == WANXIANG_GRAM_FILENAME and _is_same_inode_as_installed_gram_bundle(paths, target):
            return True
        recorded = _read_managed_rime_manifest(rdir)
        legacy_prov = _compute_legacy_provenance_hashes(paths) if recorded is None else None
        return _is_verified_plugin_owned_file(rel_posix, target, recorded, legacy_prov)


def record_managed_rime_user_file(paths: KBPaths, rel_posix: str) -> None:
    """Update `.kb-managed-files.json` with the latest SHA-256 of a verified plugin-written file."""
    with _get_state_mutation_lock():
        rdir = paths.rime_user_dir
        if not rdir.is_dir() or rdir.is_symlink() or not _is_safe_rel_path(rel_posix):
            return
        try:
            target = _validate_rime_user_rel_no_symlink(rdir, rel_posix, create_parents=False)
        except ValueError:
            return
        digest = _sha256_regular_file(target)
        if not digest:
            return
        recorded = _read_managed_rime_manifest(rdir)
        if recorded is None:
            # Upgrade legacy workspace to v2 manifest before single-file update so existing managed files aren't orphaned!
            recorded = snapshot_verified_managed_files(paths)
        recorded[rel_posix] = digest
        _write_managed_rime_manifest(paths, recorded)


def snapshot_verified_managed_files(paths: KBPaths) -> dict[str, str]:
    """Scan rime-user/ against v2 manifest (or pre-v2 exact SHA-256 provenance) and return `{rel_posix: sha256}`."""
    with _get_state_mutation_lock():
        rdir = paths.rime_user_dir
        if not rdir.is_dir() or rdir.is_symlink():
            return {}
        recorded = _read_managed_rime_manifest(rdir)
        if recorded is not None:
            verified: dict[str, str] = {}
            for rel, exp_sha in recorded.items():
                try:
                    target = _validate_rime_user_rel_no_symlink(rdir, rel, create_parents=False)
                except ValueError:
                    continue
                cur_sha = _sha256_regular_file(target)
                if cur_sha and cur_sha == exp_sha:
                    verified[rel] = cur_sha
            if WANXIANG_GRAM_FILENAME not in verified:
                gram_target = rdir / WANXIANG_GRAM_FILENAME
                if _is_same_inode_as_installed_gram_bundle(paths, gram_target):
                    gram_sha = _sha256_regular_file(gram_target)
                    if gram_sha:
                        verified[WANXIANG_GRAM_FILENAME] = gram_sha
            return verified

        legacy_prov = _compute_legacy_provenance_hashes(paths)
        migrated: dict[str, str] = {}
        for rel in sorted(legacy_prov.keys()):
            try:
                target = _validate_rime_user_rel_no_symlink(rdir, rel, create_parents=False)
            except ValueError:
                continue
            cur_sha = _sha256_regular_file(target)
            if cur_sha and cur_sha in legacy_prov.get(rel, set()):
                migrated[rel] = cur_sha
        if WANXIANG_GRAM_FILENAME not in migrated:
            gram_target = rdir / WANXIANG_GRAM_FILENAME
            if _is_same_inode_as_installed_gram_bundle(paths, gram_target):
                gram_sha = _sha256_regular_file(gram_target)
                if gram_sha:
                    migrated[WANXIANG_GRAM_FILENAME] = gram_sha
        return migrated


def ensure_managed_manifest_migrated(paths: KBPaths) -> dict[str, str]:
    """Materialize v2 `.kb-managed-files.json` BEFORE mutating repos/ or enabledAddons on legacy/corrupted workspaces."""
    with _get_state_mutation_lock():
        preflight_rime_workspace_safety(paths, check_repos_root=False)
        rdir = paths.rime_user_dir
        if not rdir.exists():
            return {}
        existing = _read_managed_rime_manifest(rdir)
        if existing is not None:
            if WANXIANG_GRAM_FILENAME not in existing:
                gram_target = rdir / WANXIANG_GRAM_FILENAME
                if _is_same_inode_as_installed_gram_bundle(paths, gram_target):
                    gram_sha = _sha256_regular_file(gram_target)
                    if gram_sha:
                        updated = dict(existing)
                        updated[WANXIANG_GRAM_FILENAME] = gram_sha
                        _write_managed_rime_manifest(paths, updated)
                        return updated
            return existing
        verified = snapshot_verified_managed_files(paths)
        if verified:
            try:
                _write_managed_rime_manifest(paths, verified)
            except IsADirectoryError:
                pass
        return verified


def snapshot_rime_user_tree(src: Path, dst: Path) -> None:
    """Create a transactional snapshot of `src` into `dst`, hardlinking `>= 1 MiB` and `.gram` regular files in O(1)."""
    import shutil
    import stat as _stat

    def _link_large_or_copy(s: str, d: str) -> None:
        try:
            st = os.lstat(s)
            if not _stat.S_ISLNK(st.st_mode) and _stat.S_ISREG(st.st_mode):
                if st.st_size >= 1024 * 1024 or s.endswith(".gram"):
                    os.link(s, d)
                    return
        except OSError:
            pass
        shutil.copy2(s, d)

    if dst.exists() or dst.is_symlink():
        purge_entry_no_follow(dst)
    if src.is_dir() and not src.is_symlink():
        shutil.copytree(src, dst, symlinks=True, copy_function=_link_large_or_copy)


def restore_rime_user_preserving_live_user_files(
    backup_dir: Path,
    rime_user_dir: Path,
    tx_token: str,
    user: Any = None,
) -> None:
    """Restore `rime-user/` from transaction snapshot while preserving live `custom_phrase.txt` and unmanaged user files."""
    import stat as _stat

    with _get_state_mutation_lock():
        if not backup_dir.is_dir() or backup_dir.is_symlink():
            return
        if rime_user_dir.is_symlink():
            raise ValueError("Refusing to restore onto symlinked rime-user root")

        prev_old = rime_user_dir.parent / f".rime-user-failed-{tx_token}"
        moved_current = False
        if rime_user_dir.exists():
            rime_user_dir.rename(prev_old)
            moved_current = True
        try:
            backup_dir.rename(rime_user_dir)
        except BaseException:
            if moved_current and not rime_user_dir.exists():
                try:
                    prev_old.rename(rime_user_dir)
                except OSError:
                    pass
            raise

        if moved_current and prev_old.is_dir() and not prev_old.is_symlink():
            old_managed = _read_managed_rime_manifest(prev_old) or {}
            restored_managed = _read_managed_rime_manifest(rime_user_dir) or {}
            sibling_bundles_dir = rime_user_dir.parent / "bundles"

            live_cp = prev_old / "custom_phrase.txt"
            if live_cp.is_file() and not live_cp.is_symlink():
                atomic_copy_file_no_follow(
                    live_cp,
                    rime_user_dir / "custom_phrase.txt",
                    user=user,
                    anchor_root=rime_user_dir,
                )

            for root_d, dirs, files in os.walk(prev_old, followlinks=False):
                dirs[:] = [
                    d
                    for d in dirs
                    if d != "build"
                    and not d.endswith(".userdb")
                    and not (Path(root_d) / d).is_symlink()
                ]
                rel_dir = Path(root_d).relative_to(prev_old)
                for fn in files:
                    rel_posix = (rel_dir / fn).as_posix() if str(rel_dir) != "." else fn
                    if rel_posix in ("custom_phrase.txt", MANAGED_RIME_MANIFEST_NAME):
                        continue
                    if not _is_safe_rel_path(rel_posix):
                        continue
                    src_fp = Path(root_d) / fn
                    try:
                        st_src = os.lstat(src_fp)
                    except OSError:
                        continue
                    if _stat.S_ISLNK(st_src.st_mode) or not _stat.S_ISREG(st_src.st_mode):
                        continue

                    restored_fp = rime_user_dir / rel_posix
                    try:
                        st_rest = os.lstat(restored_fp)
                        if (
                            not _stat.S_ISLNK(st_rest.st_mode)
                            and _stat.S_ISREG(st_rest.st_mode)
                            and st_src.st_ino > 0
                            and (st_src.st_dev, st_src.st_ino) == (st_rest.st_dev, st_rest.st_ino)
                        ):
                            continue
                    except OSError:
                        pass

                    if rel_posix == WANXIANG_GRAM_FILENAME and _is_same_inode_as_gram_bundle_in_bundles_dir(sibling_bundles_dir, src_fp):
                        continue

                    src_sha = _sha256_regular_file(src_fp)
                    if not src_sha:
                        continue
                    if old_managed.get(rel_posix) == src_sha:
                        continue
                    if restored_managed.get(rel_posix) == src_sha:
                        continue
                    dst_fp = _validate_rime_user_rel_no_symlink(rime_user_dir, rel_posix, create_parents=True)
                    atomic_copy_file_no_follow(
                        src_fp,
                        dst_fp,
                        user=user,
                        anchor_root=rime_user_dir,
                    )

            purge_entry_no_follow(prev_old)

        invalidate_tree_bytes_cache(rime_user_dir)


def clean_managed_rime_user_entries(paths: KBPaths, remove_manifest: bool = False) -> dict[str, str]:
    """Remove ONLY build/ and SHA-256-verified (or bundle-inode-identical) plugin-managed files in rime-user/.

    - Strictly preserves all user-authored or user-modified files.
    - B1-2: Only unlinks `.kb-managed-files.json` if `lstat` confirms `S_ISREG` (NEVER `rmtree` on a same-named directory!).
    """
    import stat as _stat

    with _get_state_mutation_lock():
        preflight_rime_workspace_safety(paths, check_repos_root=False)
        rdir = paths.rime_user_dir
        if not rdir.exists():
            return {}
        ensure_real_directory_chain(paths.data_dir, rdir, create=False)

        build_dir = rdir / "build"
        if build_dir.exists() or build_dir.is_symlink():
            purge_entry_no_follow(build_dir, anchor_root=rdir)

        recorded = _read_managed_rime_manifest(rdir)
        legacy_prov = _compute_legacy_provenance_hashes(paths) if recorded is None else None
        cand_set = set(recorded.keys()) if recorded is not None else set(legacy_prov.keys() if legacy_prov else [])
        if _is_same_inode_as_installed_gram_bundle(paths, rdir / WANXIANG_GRAM_FILENAME):
            cand_set.add(WANXIANG_GRAM_FILENAME)
        candidate_rels = sorted(cand_set)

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
            is_owned = _is_verified_plugin_owned_file(rel, target, recorded, legacy_prov) or (
                rel == WANXIANG_GRAM_FILENAME and _is_same_inode_as_installed_gram_bundle(paths, target)
            )
            if not is_owned:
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
            try:
                mst = os.lstat(mf)
                # B1-2: ONLY unlink if it is a regular file (`S_ISREG`), NEVER recursively delete a directory!
                if _stat.S_ISREG(mst.st_mode):
                    mf.unlink(missing_ok=True)
            except FileNotFoundError:
                pass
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
                "installedAtNs": inst.get("installedAtNs") if inst else None,
                "installSeq": inst.get("installSeq") if inst else None,
                "contentSha256": inst.get("contentSha256") if inst else None,
                "versionRef": inst.get("versionRef") if inst else None,
            }
        )
    return result


_FATAL_LOCAL_IO_ERRNOS = (errno.ENOSPC, errno.EROFS, errno.EACCES, errno.EPERM, errno.EIO)


def _is_fatal_local_write_oserror(
    exc: OSError,
    *,
    after_network_download: bool = False,
    local_roots: tuple[Path, ...] = (),
) -> bool:
    if exc.errno not in _FATAL_LOCAL_IO_ERRNOS:
        return False
    if exc.errno in (errno.ENOSPC, errno.EROFS):
        return True
    if after_network_download or bool(getattr(exc, "_kb_local_io", False)):
        return True
    if exc.filename:
        fn_str = str(exc.filename)
        for root_p in local_roots:
            r_str = str(root_p)
            if fn_str == r_str or fn_str.startswith(r_str + os.sep):
                return True
    return False


def is_repo_download_resumable(meta: dict[str, Any], *, prefer_upstream: bool = False) -> bool:
    """Return True only when the repository's primary HTTP asset supports HTTP 206 Range resumption."""
    if str(meta.get("builtinSource") or "").strip() or str(meta.get("generator") or "").strip():
        return False
    if str(meta.get("kind") or "") == "dict-addon":
        return True
    if prefer_upstream:
        return False
    return bool(
        str(meta.get("upstreamReleaseArchiveUrl") or "").strip()
        or bool(meta.get("cnUpstreamIsRelease", False))
        or str(meta.get("cdnArchive") or "").strip()
    )


def _extract_http_validator(headers: Any, *, allow_content_length: bool = True) -> str:
    """Extract a deterministic remote asset validator ('etag:...' or 'lm:...|cl:...') from HTTP headers."""
    if headers is None or not hasattr(headers, "get"):
        return ""
    etag = str(headers.get("ETag") or "").strip()
    if etag and not etag.startswith(("W/", "w/")):
        return f"etag:{etag}"
    last_mod = str(headers.get("Last-Modified") or "").strip()
    cl_raw = str(headers.get("Content-Length") or "").strip() if allow_content_length else ""
    if last_mod and cl_raw.isdigit() and int(cl_raw) > 0:
        return f"lm:{last_mod}|cl:{cl_raw}"
    if last_mod:
        return f"lm:{last_mod}"
    return ""


def _probe_remote_validator_unchanged(
    url: str,
    saved_validator: str,
    timeout_sec: float = 4.5,
) -> bool:
    """Perform a 0-byte HTTP HEAD pre-check; return True only when upstream returns 200 with identical validator."""
    if not saved_validator or not url.startswith(("http://", "https://")):
        return False
    import urllib.error
    import urllib.request
    from .cdn_fetch import (
        DownloadCancelledError,
        DownloadPausedError,
        get_active_download_control,
    )

    ctrl = get_active_download_control()
    if ctrl is not None:
        ctrl.check()

    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "KeyboardBuddy/0.1"})
    try:
        with urllib.request.urlopen(req, timeout=max(1.5, float(timeout_sec)), context=create_ssl_context()) as resp:
            if ctrl is not None:
                ctrl.register_response(resp)
            try:
                status = getattr(resp, "status", None) or (resp.getcode() if hasattr(resp, "getcode") else None) or 200
                if int(status) != 200:
                    return False
                remote_val = _extract_http_validator(getattr(resp, "headers", None), allow_content_length=True)
                return bool(remote_val and remote_val == saved_validator)
            finally:
                if ctrl is not None:
                    ctrl.unregister_response(resp)
    except (DownloadPausedError, DownloadCancelledError):
        raise
    except urllib.error.HTTPError as http_exc:
        try:
            http_exc.close()
        except Exception:
            pass
        return False
    except Exception:
        if ctrl is not None and ctrl.action:
            ctrl.check()
        return False


def _download_file(
    url: str,
    dest: Path,
    on_progress: Callable[[int, int], None] | None = None,
    estimated_size: int = 0,
    connect_timeout_sec: float = 10.0,
    read_timeout_sec: int = 60,
    resume_part_path: Path | None = None,
) -> str:
    import shutil as _shutil
    import urllib.error
    import urllib.request
    from .cdn_fetch import (
        DownloadCancelledError,
        DownloadPausedError,
        get_active_download_control,
        _set_response_read_timeout,
        get_active_download_control,
    )

    ctrl = get_active_download_control()
    if ctrl is not None:
        ctrl.check()

    write_target = resume_part_path if resume_part_path is not None else dest
    meta_file = write_target.with_name(f"{write_target.name}.meta") if resume_part_path is not None else None
    write_target.parent.mkdir(parents=True, exist_ok=True)

    existing = 0
    saved_validator = ""
    if resume_part_path is not None and write_target.is_file() and not write_target.is_symlink():
        existing = write_target.stat().st_size
        if meta_file is not None and meta_file.is_file():
            try:
                m_obj = json.loads(meta_file.read_text(encoding="utf-8"))
                if isinstance(m_obj, dict) and str(m_obj.get("url") or "") == url:
                    saved_validator = str(m_obj.get("validator") or "").strip()
                elif isinstance(m_obj, dict) and str(m_obj.get("url") or "") != url:
                    existing = 0
            except Exception:
                existing = 0

    headers: dict[str, str] = {"User-Agent": "KeyboardBuddy/0.1"}
    if existing > 0:
        headers["Range"] = f"bytes={existing}-"
        if saved_validator:
            headers["If-Range"] = saved_validator

    req = urllib.request.Request(url, headers=headers)
    try:
        resp_cm = urllib.request.urlopen(req, timeout=connect_timeout_sec, context=create_ssl_context())
    except urllib.error.HTTPError as http_exc:
        if http_exc.code == 416 and resume_part_path is not None:
            try:
                http_exc.close()
            except Exception:
                pass
            write_target.unlink(missing_ok=True)
            if meta_file is not None:
                meta_file.unlink(missing_ok=True)
            existing = 0
            req = urllib.request.Request(url, headers={"User-Agent": "KeyboardBuddy/0.1"})
            resp_cm = urllib.request.urlopen(req, timeout=connect_timeout_sec, context=create_ssl_context())
        else:
            raise

    response_validator = ""
    with resp_cm as resp:
        if ctrl is not None:
            ctrl.register_response(resp)
        try:
            _set_response_read_timeout(resp, float(read_timeout_sec))
            status = getattr(resp, "status", None) or (resp.getcode() if hasattr(resp, "getcode") else None) or 200
            resuming = existing > 0 and status == 206
            response_validator = _extract_http_validator(
                getattr(resp, "headers", None),
                allow_content_length=(int(status) == 200 and not resuming),
            )
            if not resuming:
                existing = 0
            if meta_file is not None:
                etag = (resp.headers.get("ETag") if hasattr(resp, "headers") and resp.headers else "") or ""
                last_mod = (resp.headers.get("Last-Modified") if hasattr(resp, "headers") and resp.headers else "") or ""
                validator = str(etag if (etag and not str(etag).startswith("W/")) else last_mod).strip()
                try:
                    meta_file.write_text(
                        json.dumps({"url": url, "validator": validator}, ensure_ascii=False),
                        encoding="utf-8",
                    )
                except OSError:
                    pass
            cl_raw = resp.headers.get("Content-Length") if hasattr(resp, "headers") and resp.headers else None
            content_len = int(cl_raw) if (cl_raw and str(cl_raw).isdigit()) else 0
            total = (existing + content_len) if content_len > 0 else max(0, int(estimated_size or 0))
            done = existing
            mode = "ab" if resuming else "wb"
            try:
                out_fh = write_target.open(mode)
            except OSError as exc:
                setattr(exc, "_kb_local_io", True)
                raise
            with out_fh as out:
                if on_progress and done > 0:
                    on_progress(done, max(total, done) if total > 0 else 0)
                while True:
                    if ctrl is not None:
                        out.flush()
                        ctrl.check()
                    try:
                        chunk = resp.read(64 * 1024)
                    except BaseException:
                        out.flush()
                        if ctrl is not None:
                            ctrl.check()
                        raise
                    if ctrl is not None:
                        out.flush()
                        ctrl.check()
                    if not chunk:
                        break
                    try:
                        out.write(chunk)
                    except OSError as exc:
                        setattr(exc, "_kb_local_io", True)
                        raise
                    done += len(chunk)
                    if on_progress:
                        eff_total = max(total, done) if total > 0 else 0
                        on_progress(done, eff_total)
                try:
                    out.flush()
                except OSError as exc:
                    setattr(exc, "_kb_local_io", True)
                    raise
        except DownloadPausedError:
            raise
        except DownloadCancelledError:
            write_target.unlink(missing_ok=True)
            if meta_file is not None:
                meta_file.unlink(missing_ok=True)
            if dest != write_target:
                dest.unlink(missing_ok=True)
            raise
        finally:
            if ctrl is not None:
                ctrl.unregister_response(resp)

    if ctrl is not None:
        ctrl.check()

    if resume_part_path is not None and write_target != dest:
        try:
            dest.parent.mkdir(parents=True, exist_ok=True)
            try:
                write_target.replace(dest)
            except OSError:
                _shutil.move(str(write_target), str(dest))
        except OSError as exc:
            setattr(exc, "_kb_local_io", True)
            raise
        if meta_file is not None:
            meta_file.unlink(missing_ok=True)
    return response_validator


def _compute_repo_dir_sha256(repo_dir: Path) -> str:
    import hashlib

    h = hashlib.sha256()
    if not repo_dir.is_dir() or repo_dir.is_symlink():
        return ""
    found_any = False
    for p in sorted(repo_dir.rglob("*")):
        if p.is_symlink() or not p.is_file():
            continue
        found_any = True
        rel = p.relative_to(repo_dir).as_posix()
        h.update(rel.encode("utf-8") + b"\x00")
        with p.open("rb") as fh:
            while chunk := fh.read(262144):
                h.update(chunk)
        h.update(b"\x00")
    return h.hexdigest() if found_any else ""


def is_repo_workspace_synced(
    paths: KBPaths,
    meta: dict[str, Any],
    repo_id: str,
    st_now: dict[str, Any],
) -> bool:
    import stat as _stat

    if bool(st_now.get("rimeNeedsRedeploy")):
        return False
    if not paths.rime_user_dir.is_dir() or paths.rime_user_dir.is_symlink():
        return False
    build_default = paths.rime_user_dir / "build" / "default.yaml"
    if build_default.is_symlink() or not build_default.is_file():
        return False
    repo_dir = paths.repos_dir / repo_id
    if not repo_dir.is_dir() or repo_dir.is_symlink():
        return False
    kind = str(meta.get("kind") or "").strip()
    if kind == "dict-addon":
        dict_files = [p for p in sorted(repo_dir.glob("*.dict.yaml")) if p.is_file() and not p.is_symlink()]
        if not dict_files:
            return False
        for p in dict_files:
            ws_p = paths.rime_user_dir / p.name
            try:
                st_src = os.lstat(p)
                st_ws = os.lstat(ws_p)
            except OSError:
                return False
            if _stat.S_ISLNK(st_ws.st_mode) or not _stat.S_ISREG(st_ws.st_mode):
                return False
            if st_src.st_size != st_ws.st_size:
                return False
            src_sha = _sha256_regular_file(p)
            ws_sha = _sha256_regular_file(ws_p)
            if not src_sha or src_sha != ws_sha:
                return False
        return True
    if kind == "schema-pack":
        default_schema = str(meta.get("defaultSchema") or "").strip()
        if not default_schema:
            return False
        ws_schema = paths.rime_user_dir / f"{default_schema}.schema.yaml"
        build_schema = paths.rime_user_dir / "build" / f"{default_schema}.schema.yaml"
        manifest_fp = paths.rime_user_dir / MANAGED_RIME_MANIFEST_NAME
        return (
            not ws_schema.is_symlink()
            and ws_schema.is_file()
            and not build_schema.is_symlink()
            and build_schema.is_file()
            and not manifest_fp.is_symlink()
            and manifest_fp.is_file()
        )
    return False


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
        build_asset_candidate_urls,
        extract_tar_any,
        inspect_tar_archive_summary,
        resolve_effective_download_region,
        DownloadCancelledError,
        DownloadPausedError,
        get_active_download_control,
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
    effective_region = resolve_effective_download_region(state)

    default_schema = str(meta.get("defaultSchema") or "").strip()
    req_schema_basenames = frozenset({f"{default_schema}.schema.yaml"}) if (meta["kind"] != "dict-addon" and default_schema) else None
    scanned_unpacked_sz: int | None = None

    local_arch_ready = bool(local_archive and local_archive.is_file())
    repo_margin = (16 * 1024 * 1024) if meta["kind"] == "dict-addon" else (32 * 1024 * 1024)
    repo_unpacked_est = int(meta.get("unpackedSize") or 0) or (
        max(estimated_size, 4 * 1024 * 1024)
        if meta["kind"] == "dict-addon"
        else max(estimated_size * 2, 16 * 1024 * 1024)
    )
    if local_arch_ready and local_archive is not None and meta["kind"] != "dict-addon":
        scanned_unpacked_sz = inspect_tar_archive_summary(local_archive)
        if scanned_unpacked_sz <= 0:
            raise ValueError("Local repository archive is empty or invalid")
        repo_unpacked_est = max(repo_unpacked_est, scanned_unpacked_sz)
    peak_repo_bytes = compute_install_space_needed(
        local_archive.stat().st_size if local_arch_ready and local_archive is not None else estimated_size,
        repo_unpacked_est,
        archive_already_on_disk=local_arch_ready,
        margin_bytes=repo_margin,
    )
    ensure_disk_space(paths.repos_dir, peak_repo_bytes, label=f"repository {repo_id}")
    paths.repos_dir.mkdir(parents=True, exist_ok=True)
    target_dir = paths.repos_dir / repo_id
    stage_dir = Path(tempfile.mkdtemp(prefix=f".repo-{repo_id}-.pid{os.getpid()}.", dir=str(paths.repos_dir)))
    register_active_stage_path(stage_dir)

    version_ref = "HEAD"
    fetched_url = ""
    fetched_validator = ""
    pre_installed_map = load_installed_repos(paths)
    pre_raw_entry = pre_installed_map.get(repo_id)
    pre_entry = pre_raw_entry if isinstance(pre_raw_entry, dict) else {}
    raw_saved_vals = pre_entry.get("sourceValidators")
    saved_validators: dict[str, str] = (
        {
            str(k): str(v).strip()
            for k, v in raw_saved_vals.items()
            if isinstance(k, str) and isinstance(v, str) and str(v).strip()
        }
        if isinstance(raw_saved_vals, dict)
        else {}
    )
    pre_disk_sha = (
        _compute_repo_dir_sha256(target_dir)
        if (
            prefer_upstream
            and saved_validators
            and not (local_archive and local_archive.is_file())
            and target_dir.is_dir()
            and not target_dir.is_symlink()
        )
        else ""
    )
    can_head_precheck = bool(
        pre_disk_sha
        and str(pre_entry.get("contentSha256") or "").strip() == pre_disk_sha
    )

    cand_resume_part = paths.cache_dir / f".resume-repo-{repo_id}.part"
    repo_resumable = (
        is_repo_download_resumable(meta, prefer_upstream=prefer_upstream)
        and not (local_archive and local_archive.is_file())
        and (get_active_download_control() is not None or cand_resume_part.is_file())
    )
    repo_resume_part = cand_resume_part if repo_resumable else None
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

            actual_source_url = ""
            if local_archive and local_archive.is_file():
                normalize_addon_dict_yaml(
                    local_archive,
                    final_yaml,
                    final_stem,
                    source_url=f"local:{local_archive.name}",
                    license_id=str(meta.get("license") or "").strip(),
                    prefer_existing_attribution=True,
                )
                version_ref = "local"
                actual_source_url = f"local:{local_archive.name}"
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
                        actual_source_url = str(direct_asset_url or fallback_asset_url or meta.get("url") or "").strip()
                        downloaded_addon = True
                        break
                # Third-party license compliance: NEVER fetch dict-addon from our own public CDN/R2.
                # Prefer direct upstream raw/releases URL (with optional user GitHub mirror prefix).
                if not downloaded_addon and direct_asset_url:
                    for cand_url in apply_github_mirror_prefix(direct_asset_url, mirror_prefix, region=effective_region):
                        if can_head_precheck and (sv := saved_validators.get(cand_url)):
                            if _probe_remote_validator_unchanged(cand_url, sv):
                                shutil.rmtree(stage_dir, ignore_errors=True)
                                return {**pre_entry, "unchanged": True, "prechecked": True}
                        try:
                            fetched_validator = str(_download_file(cand_url, raw_tmp, on_progress=on_progress, estimated_size=estimated_size, resume_part_path=repo_resume_part) or "").strip()
                            fetched_url = cand_url
                            version_ref = "latest"
                            actual_source_url = direct_asset_url
                            downloaded_addon = True
                            break
                        except (DownloadPausedError, DownloadCancelledError):
                            raise
                        except Exception:
                            raw_tmp.unlink(missing_ok=True)
                if not downloaded_addon:
                    api_err: Exception | None = None
                    try:
                        api_url = f"https://api.github.com/repos/{slug}/releases/latest"
                        req = urllib.request.Request(api_url, headers={"User-Agent": "KeyboardBuddy/0.1"})
                        rel = json.loads(urllib.request.urlopen(req, timeout=20, context=create_ssl_context()).read().decode("utf-8"))
                        api_tag = str(rel.get("tag_name") or "latest")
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
                        dl_url = str(dict_asset["browser_download_url"]).strip()
                        for cand_url in apply_github_mirror_prefix(dl_url, mirror_prefix, region=effective_region):
                            if can_head_precheck and (sv := saved_validators.get(cand_url)):
                                if _probe_remote_validator_unchanged(cand_url, sv):
                                    shutil.rmtree(stage_dir, ignore_errors=True)
                                    return {**pre_entry, "unchanged": True, "prechecked": True}
                            try:
                                fetched_validator = str(_download_file(cand_url, raw_tmp, on_progress=on_progress, estimated_size=estimated_size, resume_part_path=repo_resume_part) or "").strip()
                                fetched_url = cand_url
                                version_ref = api_tag
                                actual_source_url = dl_url
                                downloaded_addon = True
                                api_err = None
                                break
                            except (DownloadPausedError, DownloadCancelledError):
                                raise
                            except Exception as exc:
                                api_err = exc
                                raw_tmp.unlink(missing_ok=True)
                    except (DownloadPausedError, DownloadCancelledError):
                        raise
                    except Exception as exc:
                        api_err = exc

                    if not downloaded_addon and fallback_asset_url:
                        for cand_url in apply_github_mirror_prefix(fallback_asset_url, mirror_prefix, region=effective_region):
                            if can_head_precheck and (sv := saved_validators.get(cand_url)):
                                if _probe_remote_validator_unchanged(cand_url, sv):
                                    shutil.rmtree(stage_dir, ignore_errors=True)
                                    return {**pre_entry, "unchanged": True, "prechecked": True}
                            try:
                                fetched_validator = str(_download_file(cand_url, raw_tmp, on_progress=on_progress, estimated_size=estimated_size, resume_part_path=repo_resume_part) or "").strip()
                                fetched_url = cand_url
                                version_ref = "0.3.1"
                                actual_source_url = fallback_asset_url
                                downloaded_addon = True
                                break
                            except (DownloadPausedError, DownloadCancelledError):
                                raise
                            except Exception as exc:
                                api_err = exc
                                raw_tmp.unlink(missing_ok=True)

                    if not downloaded_addon:
                        raise RuntimeError(f"无法下载扩展词库 {slug}: {api_err}")

                actual_raw_sz = raw_tmp.stat().st_size if raw_tmp.is_file() else 0
                ensure_disk_space(
                    paths.repos_dir,
                    compute_install_space_needed(
                        actual_raw_sz,
                        max(repo_unpacked_est, actual_raw_sz),
                        archive_already_on_disk=True,
                        margin_bytes=repo_margin,
                    ),
                    label=f"repository {repo_id}",
                )
                parsed_ver, _kept = normalize_addon_dict_yaml(
                    raw_tmp,
                    final_yaml,
                    final_stem,
                    source_url=actual_source_url or str(meta.get("url") or "").strip(),
                    license_id=str(meta.get("license") or "").strip(),
                    prefer_existing_attribution=(version_ref == "local-sim-cdn"),
                )
                raw_tmp.unlink(missing_ok=True)
                if version_ref == "latest" and parsed_ver and parsed_ver != "1.0":
                    version_ref = parsed_ver
        else:
            tmp_tar = stage_dir / "_archive.tar"
            archive_src: Path = tmp_tar
            cdn_archive = str(meta.get("cdnArchive") or "").strip()
            local_schema_file: Path | None = None
            if not prefer_upstream and local_sim_cdn is not None:
                for sim_cand in dict.fromkeys(
                    Path(x).name
                    for x in (
                        cdn_archive,
                        f"{repo_id}-snapshot.tar.zst",
                        f"{repo_id}.zip",
                        f"{repo_id}.tar.zst",
                    )
                    if str(x or "").strip()
                ):
                    cand_fp = local_sim_cdn / sim_cand
                    if cand_fp.is_file() and not cand_fp.is_symlink():
                        local_schema_file = cand_fp
                        break
            if local_archive and local_archive.is_file():
                # H-06: Extract directly from local_archive without duplicating archive bytes via shutil.copy2!
                archive_src = local_archive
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
                cdn_non_r2: list[tuple[str, str]] = []
                cdn_r2_tail: list[tuple[str, str]] = []
                if not prefer_upstream and cdn_archive:
                    for src_name, u in build_asset_candidate_urls(
                        cdn_archive,
                        expected_size=estimated_size,
                        user_cdn_base=str(state.get("cdnBaseUrl") or "").strip(),
                        mirror_prefix=mirror_prefix,
                        region=effective_region,
                    ):
                        if src_name == "cloudflare-r2":
                            cdn_r2_tail.append((f"cdn:{src_name}", u))
                        else:
                            cdn_non_r2.append((f"cdn:{src_name}", u))

                default_branch = str(meta.get("defaultBranch") or "").strip()
                cn_upstream_url = str(meta.get("cnUpstreamArchiveUrl") or "").strip()
                cn_is_release = bool(meta.get("cnUpstreamIsRelease", False))
                rel_archive_url = str(meta.get("upstreamReleaseArchiveUrl") or "").strip()
                if default_branch:
                    branch_order = (default_branch, *(b for b in ("main", "master") if b != default_branch))
                else:
                    branch_order = ("wanxiang", "main", "master") if slug == "amzxyz/rime-wanxiang" else ("main", "master")

                raw_codeload_cands: list[tuple[str, str]] = [
                    (branch, f"https://codeload.github.com/{slug}/tar.gz/refs/heads/{branch}")
                    for branch in branch_order
                ]
                codeload_cands: list[tuple[str, str]] = []
                for branch, raw_codeload in raw_codeload_cands:
                    for u in apply_github_mirror_prefix(raw_codeload, mirror_prefix, region=effective_region):
                        codeload_cands.append((branch, u))

                rel_cands: list[tuple[str, str]] = (
                    [
                        ("release-latest", u)
                        for u in apply_github_mirror_prefix(rel_archive_url, mirror_prefix, region=effective_region)
                    ]
                    if rel_archive_url
                    else []
                )
                cn_label = "cn-release-latest" if cn_is_release else "cnb-upstream"
                cn_cands: list[tuple[str, str]] = [(cn_label, cn_upstream_url)] if cn_upstream_url else []

                if not prefer_upstream:
                    if effective_region == "cn":
                        raw_upstream_cands = [*cn_cands, *rel_cands, *codeload_cands]
                    else:
                        raw_upstream_cands = [*rel_cands, *codeload_cands, *cn_cands]
                elif cn_is_release:
                    if effective_region == "cn":
                        if mirror_prefix:
                            mirror_codeload_cands = [
                                (branch, f"{mirror_prefix}/{raw_u}")
                                for branch, raw_u in raw_codeload_cands
                            ]
                            primary_mirror = mirror_codeload_cands[:1] if default_branch else mirror_codeload_cands
                            secondary_mirror = mirror_codeload_cands[1:] if default_branch else []
                            raw_upstream_cands = [
                                *primary_mirror,
                                *cn_cands,
                                *raw_codeload_cands,
                                *secondary_mirror,
                            ]
                        else:
                            primary_raw = raw_codeload_cands[:1] if default_branch else raw_codeload_cands
                            secondary_raw = raw_codeload_cands[1:] if default_branch else []
                            raw_upstream_cands = [
                                *primary_raw,
                                *cn_cands,
                                *secondary_raw,
                            ]
                    else:
                        raw_upstream_cands = [*codeload_cands, *rel_cands, *cn_cands]
                else:
                    if effective_region == "cn":
                        raw_upstream_cands = [*cn_cands, *codeload_cands]
                    else:
                        raw_upstream_cands = [*codeload_cands, *cn_cands]

                upstream_cands: list[tuple[str, str]] = []
                seen_upstream_urls: set[str] = set()
                for lbl, u in raw_upstream_cands:
                    u_clean = str(u or "").strip()
                    if u_clean and u_clean not in seen_upstream_urls:
                        seen_upstream_urls.add(u_clean)
                        upstream_cands.append((lbl, u_clean))

                if prefer_upstream:
                    cand_urls = list(upstream_cands)
                else:
                    cand_urls = []
                    seen_all_urls: set[str] = set()
                    for lbl, u in (*cdn_non_r2, *upstream_cands, *cdn_r2_tail):
                        u_clean = str(u or "").strip()
                        if u_clean and u_clean not in seen_all_urls:
                            seen_all_urls.add(u_clean)
                            cand_urls.append((lbl, u_clean))

                local_io_roots = (stage_dir, paths.repos_dir, paths.data_dir)
                last_exc: Exception | None = None
                total_cands = len(cand_urls)
                for cand_idx, (ref_label, url) in enumerate(cand_urls):
                    dl_completed = False
                    eff_connect_to = 5.0 if (prefer_upstream and cand_idx < total_cands - 1) else 10.0
                    if can_head_precheck and (sv := saved_validators.get(url)):
                        if _probe_remote_validator_unchanged(url, sv, timeout_sec=min(4.5, eff_connect_to)):
                            shutil.rmtree(stage_dir, ignore_errors=True)
                            return {**pre_entry, "unchanged": True, "prechecked": True}
                    try:
                        cand_val = str(
                            _download_file(
                                url,
                                tmp_tar,
                                on_progress=on_progress,
                                estimated_size=estimated_size,
                                connect_timeout_sec=eff_connect_to,
                                resume_part_path=repo_resume_part,
                            )
                            or ""
                        ).strip()
                        dl_completed = True
                        if not tmp_tar.is_file() or tmp_tar.stat().st_size <= 1024:
                            raise ValueError("Downloaded repository archive is missing or too small")
                        cand_unpacked = inspect_tar_archive_summary(
                            tmp_tar,
                            required_member_basenames=req_schema_basenames,
                        )
                        if cand_unpacked <= 0:
                            raise ValueError("Downloaded repository archive is empty or invalid")
                        scanned_unpacked_sz = cand_unpacked
                        version_ref = ref_label
                        fetched_url = url
                        fetched_validator = cand_val
                        downloaded = True
                        break
                    except (DownloadPausedError, DownloadCancelledError):
                        raise
                    except OSError as exc:
                        tmp_tar.unlink(missing_ok=True)
                        if _is_fatal_local_write_oserror(
                            exc,
                            after_network_download=dl_completed,
                            local_roots=local_io_roots,
                        ):
                            raise
                        last_exc = exc
                    except Exception as exc:
                        last_exc = exc
                        tmp_tar.unlink(missing_ok=True)
                if not downloaded:
                    raise RuntimeError(f"无法下载词库方案 {slug}: {last_exc}")

            actual_tar_sz = archive_src.stat().st_size if archive_src.is_file() else 0
            actual_unpacked_sz = (
                scanned_unpacked_sz
                if scanned_unpacked_sz is not None
                else inspect_tar_archive_summary(archive_src)
            )
            if actual_unpacked_sz <= 0:
                raise ValueError("Repository archive is empty or invalid")
            ensure_disk_space(
                paths.repos_dir,
                compute_install_space_needed(
                    actual_tar_sz,
                    max(repo_unpacked_est, actual_unpacked_sz, actual_tar_sz * 2),
                    archive_already_on_disk=True,
                    margin_bytes=repo_margin,
                ),
                label=f"repository {repo_id}",
            )
            extract_root = stage_dir / "extracted"
            extract_root.mkdir()
            extract_tar_any(archive_src, extract_root)
            if archive_src == tmp_tar:
                tmp_tar.unlink(missing_ok=True)

            children = [p for p in extract_root.iterdir()]
            src_tree = children[0] if len(children) == 1 and children[0].is_dir() else extract_root
            for item in src_tree.iterdir():
                if item.name.startswith((".git", ".cnb")):
                    continue
                shutil.move(str(item), str(stage_dir / item.name))
            shutil.rmtree(extract_root, ignore_errors=True)
            if repo_id == "rime-ice" and not any(
                (stage_dir / rel).exists()
                for rel in ("others/docs/Credits.md", "docs/Credits.md", "others/Credits.md", "Credits.md")
            ):
                credits_dst = stage_dir / "others" / "docs" / "Credits.md"
                credits_dst.parent.mkdir(parents=True, exist_ok=True)
                credits_dst.write_text(
                    """# Rime Ice (雾凇拼音) Upstream Multi-Source Credits

Upstream full credits document (omitted from trimmed release `full.zip` archives):
https://github.com/iDvel/rime-ice/blob/main/others/docs/Credits.md

## Upstream Component & Lexicon Attributions (`iDvel/rime-ice`)

- **Rime Ice Schema & Curated Dictionaries**: `iDvel/rime-ice` (`GPL-3.0-only`, https://github.com/iDvel/rime-ice)
- **Unihan Character Database**: Unicode, Inc. (`Unicode-3.0`, https://www.unicode.org/license.txt)
- **Simplified Rime Essay (`rime-essay-simp`)**: Rime Project (`LGPL-3.0`, https://github.com/rime/rime-essay-simp)
- **THUOCL (Tsinghua Open Chinese Lexicon)**: THUNLP (`MIT`, https://github.com/thunlp/THUOCL)
- **Tencent AI Lab Chinese Word Vectors**: Tencent AI Lab / @Huandeep (`https://github.com/iDvel/rime-ice/issues/24`)
- **melt_eng & `lua/melt.lua`**: @tumuyan / `rime-melt` (`Apache-2.0`, https://github.com/tumuyan/rime-melt)
- **Component Radical Pinyin (`radical_pinyin`)**: @mirtlecn / `rime-radical-pinyin` (`GPL-3.0`, https://github.com/mirtlecn/rime-radical-pinyin)
- **Numeric / RMB Capitalizer (`lua/number.lua`)**: @98wubi (`LGPL-3.0`, https://github.com/yanhuacuo/98wubi)
""",
                    encoding="utf-8",
                )

        staged_sha = _compute_repo_dir_sha256(stage_dir)
        existing_disk_sha = (
            _compute_repo_dir_sha256(target_dir)
            if (target_dir.is_dir() and not target_dir.is_symlink())
            else ""
        )
        installed = load_installed_repos(paths)
        raw_prev = installed.get(repo_id)
        prev_entry = raw_prev if isinstance(raw_prev, dict) else {}
        prev_seq = int(prev_entry.get("installSeq") or 0)
        cur_vals_raw = prev_entry.get("sourceValidators")
        merged_validators: dict[str, str] = (
            {
                str(k): str(v).strip()
                for k, v in cur_vals_raw.items()
                if isinstance(k, str) and isinstance(v, str) and str(v).strip()
            }
            if isinstance(cur_vals_raw, dict)
            else {}
        )
        if fetched_url and fetched_validator:
            merged_validators.pop(fetched_url, None)
            merged_validators[fetched_url] = fetched_validator
            while len(merged_validators) > 8:
                merged_validators.pop(next(iter(merged_validators)))

        if bool(staged_sha) and existing_disk_sha == staged_sha:
            shutil.rmtree(stage_dir, ignore_errors=True)
            if (
                prev_entry.get("contentSha256") == staged_sha
                and prev_entry.get("versionRef") == version_ref
                and prev_entry.get("kind") == meta["kind"]
                and prev_seq > 0
                and int(prev_entry.get("installedAt") or 0) > 0
                and int(prev_entry.get("installedAtNs") or 0) > 0
                and (not merged_validators or prev_entry.get("sourceValidators") == merged_validators)
            ):
                return {**installed[repo_id], "unchanged": True}
            now_ns = time.time_ns()
            prev_at = int(prev_entry.get("installedAt") or 0)
            prev_at_ns = int(prev_entry.get("installedAtNs") or 0)
            entry_unchanged: dict[str, Any] = {
                **prev_entry,
                "installedAt": prev_at if prev_at > 0 else int(now_ns // 1_000_000_000),
                "installedAtNs": (
                    prev_at_ns
                    if prev_at_ns > 0
                    else (prev_at * 1_000_000_000 if prev_at > 0 else now_ns)
                ),
                "installSeq": prev_seq if prev_seq > 0 else 1,
                "contentSha256": staged_sha,
                "versionRef": version_ref,
                "kind": meta["kind"],
            }
            if merged_validators:
                entry_unchanged["sourceValidators"] = merged_validators
            installed[repo_id] = entry_unchanged
            save_installed_repos(paths, installed)
            return {**installed[repo_id], "unchanged": True}

        backup_old: Path | None = None
        if target_dir.exists() or target_dir.is_symlink():
            backup_old = paths.repos_dir / f".old-{repo_id}-.pid{os.getpid()}.{time.time_ns()}"
            register_active_stage_path(backup_old)
            try:
                target_dir.rename(backup_old)
            except Exception:
                unregister_active_stage_path(backup_old)
                raise
        try:
            stage_dir.rename(target_dir)
        except Exception:
            if backup_old is not None and (backup_old.exists() or backup_old.is_symlink()):
                try:
                    if not target_dir.exists() and not target_dir.is_symlink():
                        backup_old.rename(target_dir)
                finally:
                    unregister_active_stage_path(backup_old)
            elif backup_old is not None:
                unregister_active_stage_path(backup_old)
            raise
        if backup_old is not None:
            try:
                if backup_old.is_symlink() or backup_old.is_file():
                    backup_old.unlink(missing_ok=True)
                elif backup_old.exists():
                    shutil.rmtree(backup_old, ignore_errors=True)
            finally:
                unregister_active_stage_path(backup_old)
        invalidate_tree_bytes_cache(paths.repos_dir)
        ensure_owned_by_target_user(paths.repos_dir, paths.user)
    except Exception:
        if stage_dir.exists():
            shutil.rmtree(stage_dir, ignore_errors=True)
        raise
    finally:
        unregister_active_stage_path(stage_dir)

    now_ns = time.time_ns()
    fresh_validators: dict[str, str] = {}
    if fetched_url and fetched_validator:
        fresh_validators[fetched_url] = fetched_validator
    new_entry: dict[str, Any] = {
        "installedAt": int(now_ns // 1_000_000_000),
        "installedAtNs": now_ns,
        "installSeq": prev_seq + 1,
        "contentSha256": staged_sha,
        "versionRef": version_ref,
        "kind": meta["kind"],
    }
    if fresh_validators:
        new_entry["sourceValidators"] = fresh_validators
    installed[repo_id] = new_entry
    save_installed_repos(paths, installed)
    return {**installed[repo_id], "unchanged": False}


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
    user: Any = None,
) -> bool:
    """Mount enabled `dict-addon` tables directly into `<base_dict>.dict.yaml` using exclusive non-symlink atomic write."""
    if not addon_dict_names:
        return False
    rel_name = f"{base_dict}.dict.yaml"
    base_file = _validate_rime_user_rel_no_symlink(rime_user_dir, rel_name, create_parents=True)
    if allow_write_fn is not None and not allow_write_fn(rel_name, base_file):
        return False
    rendered = _render_injected_base_dictionary_text(rime_user_dir, base_dict, addon_dict_names)
    if rendered is None:
        return False
    atomic_write_text_no_follow(base_file, rendered, user=user, anchor_root=rime_user_dir)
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


def verify_addon_stems_absent_from_workspace(
    plugin_dir: Path,
    paths: KBPaths,
    forbidden_stems: list[str],
) -> None:
    """H04 post-assembly verification: ensure removed addon `.dict.yaml` and base `import_tables` references are truly gone!"""
    if not forbidden_stems:
        return
    rdir = paths.rime_user_dir
    if not rdir.is_dir() or rdir.is_symlink():
        return
    for stem in forbidden_stems:
        dict_fp = rdir / f"{stem}.dict.yaml"
        if dict_fp.exists() or dict_fp.is_symlink():
            raise RuntimeError(
                f"无法移除扩展词表 {stem}.dict.yaml（检测到用户自定义或手工修改冲突，已中止卸载以保护数据）"
            )
    st = load_state(paths)
    active_repo_id = str(st.get("activeRepoId") or "").strip()
    catalog = {str(r.get("id") or ""): r for r in load_recommended_repos(plugin_dir)}
    base_default_schema = str((catalog.get(active_repo_id) or {}).get("defaultSchema") or "rime_ice")
    base_schema_fp = rdir / f"{base_default_schema}.schema.yaml"
    base_dict = detect_base_dictionary(base_schema_fp, base_default_schema)
    base_dict_fp = rdir / f"{base_dict}.dict.yaml"
    if base_dict_fp.is_file() and not base_dict_fp.is_symlink():
        cur_imports = set(_parse_dict_yaml_imports(base_dict_fp))
        lingering = [s for s in forbidden_stems if s in cur_imports]
        if lingering:
            raise RuntimeError(
                f"主词典 {base_dict}.dict.yaml 含有用户自定义修改且仍引用 {lingering!r}，无法安全剥离扩展词典"
            )


def assemble_rime_workspace(
    plugin_dir: Path,
    paths: KBPaths,
    target_repo_id: str | None = None,
) -> str:
    """Populate rime-user from active schema-pack + enabled dict-addons with exclusive O_NOFOLLOW writes & strict user-file protection."""
    with _get_state_mutation_lock():
        preflight_rime_workspace_safety(paths, check_repos_root=True)

        state = load_state(paths)
        catalog = {r["id"]: r for r in load_recommended_repos(plugin_dir)}
        override_repo = (target_repo_id or "").strip()
        active_repo_id = override_repo or state.get("activeRepoId")
        if not active_repo_id or active_repo_id not in catalog:
            raise ValueError("尚未选择启用的主 Rime 方案仓库")

        repo_dir = resolve_safe_repo_path(paths, str(active_repo_id))
        if not repo_dir.is_dir() or repo_dir.is_symlink():
            raise FileNotFoundError(f"方案仓库未安装：{active_repo_id}")

        from .shuangpin import (
            SHUANGPIN_RIME_SCHEMA_IDS,
            normalize_shuangpin_state,
            resolve_effective_rime_schema,
            sync_custom_phrase_double,
            synthesize_fallback_shuangpin_schema,
        )

        base_default_schema = str(catalog[active_repo_id].get("defaultSchema") or "rime_ice")
        sp_state = normalize_shuangpin_state(state)
        schema_id = resolve_effective_rime_schema(base_default_schema, state)
        if not override_repo and state.get("activeSchema") != schema_id:
            save_state(paths, {"activeSchema": schema_id})
        ensure_real_directory_chain(paths.data_dir, paths.rime_user_dir, create=True)
        ensure_disk_space(paths.rime_user_dir, 32 * 1024 * 1024, label="Rime workspace deploy", min_post_install_free_bytes=0)

        had_user_custom_phrase = paths.custom_phrase_file.is_file()

        import stat as _stat

        clean_managed_rime_user_entries(paths, remove_manifest=False)
        managed_hashes: dict[str, str] = {}
        newly_created_inodes: dict[str, tuple[int, int]] = {}

        def _can_write_managed(rel_posix: str, dst_fp: Path) -> bool:
            if dst_fp.is_symlink():
                raise ValueError(f"Unsafe symlink target in rime-user: {rel_posix!r}")
            if dst_fp.exists() and rel_posix not in managed_hashes:
                if rel_posix == WANXIANG_GRAM_FILENAME and _is_same_inode_as_installed_gram_bundle(paths, dst_fp):
                    return True
                return False
            return True

        def _record_newly_created_inode(rel_posix: str, dst_fp: Path, existed_before: bool) -> None:
            if not existed_before or rel_posix in newly_created_inodes:
                st_new = os.lstat(dst_fp)
                if not _stat.S_ISLNK(st_new.st_mode) and _stat.S_ISREG(st_new.st_mode):
                    newly_created_inodes[rel_posix] = (int(st_new.st_dev), int(st_new.st_ino))

        def _write_managed_text(rel_posix: str, content: str) -> bool:
            dst_fp = _validate_rime_user_rel_no_symlink(paths.rime_user_dir, rel_posix, create_parents=True)
            if not _can_write_managed(rel_posix, dst_fp):
                return False
            existed_before = os.path.lexists(dst_fp)
            atomic_write_text_no_follow(
                dst_fp,
                content,
                user=paths.user,
                anchor_root=paths.rime_user_dir,
                skip_if_unchanged=True,
            )
            _record_newly_created_inode(rel_posix, dst_fp, existed_before)
            digest = _sha256_regular_file(dst_fp)
            if not digest:
                raise OSError("Failed to hash staged managed Rime file")
            managed_hashes[rel_posix] = digest
            return True

        def _copy_managed_file(src_fp: Path, rel_posix: str) -> bool:
            dst_fp = _validate_rime_user_rel_no_symlink(paths.rime_user_dir, rel_posix, create_parents=True)
            if not _can_write_managed(rel_posix, dst_fp):
                return False
            existed_before = os.path.lexists(dst_fp)
            atomic_copy_file_no_follow(
                src_fp,
                dst_fp,
                user=paths.user,
                anchor_root=paths.rime_user_dir,
            )
            _record_newly_created_inode(rel_posix, dst_fp, existed_before)
            digest = _sha256_regular_file(dst_fp)
            if not digest:
                raise OSError("Failed to hash staged managed Rime file")
            managed_hashes[rel_posix] = digest
            return True

        def _link_or_copy_managed_file(src_fp: Path, rel_posix: str) -> bool:
            st_src = os.lstat(src_fp)
            if _stat.S_ISLNK(st_src.st_mode) or not _stat.S_ISREG(st_src.st_mode):
                raise ValueError(f"Refusing to mount non-regular or symlinked file into rime-user: {src_fp}")
            dst_fp = _validate_rime_user_rel_no_symlink(paths.rime_user_dir, rel_posix, create_parents=True)
            if not _can_write_managed(rel_posix, dst_fp):
                return False
            existed_before = os.path.lexists(dst_fp)

            linked = False
            tmp_fp = dst_fp.parent / f".{dst_fp.name}.{os.getpid()}.{os.urandom(8).hex()}.lnk"
            try:
                os.link(src_fp, tmp_fp)
                try:
                    st_pre = os.lstat(dst_fp)
                    if _stat.S_ISLNK(st_pre.st_mode) or _stat.S_ISDIR(st_pre.st_mode):
                        raise ValueError(f"Unsafe target detected before hardlink replace: {dst_fp}")
                except FileNotFoundError:
                    pass
                os.replace(tmp_fp, dst_fp)
                _record_newly_created_inode(rel_posix, dst_fp, existed_before)
                linked = True
            except OSError as exc:
                tmp_fp.unlink(missing_ok=True)
                if exc.errno != errno.EXDEV:
                    raise
            finally:
                if tmp_fp.exists():
                    tmp_fp.unlink(missing_ok=True)

            if not linked:
                ensure_disk_space(
                    paths.rime_user_dir,
                    int(st_src.st_size) + 32 * 1024 * 1024,
                    label="Rime grammar cross-device copy",
                    net_install_bytes=int(st_src.st_size),
                    min_post_install_free_bytes=MIN_POST_INSTALL_FREE_BYTES,
                )
                atomic_copy_file_no_follow(
                    src_fp,
                    dst_fp,
                    user=paths.user,
                    anchor_root=paths.rime_user_dir,
                )
                _record_newly_created_inode(rel_posix, dst_fp, existed_before)
            digest = _sha256_regular_file(dst_fp)
            if not digest:
                raise OSError("Failed to hash staged managed Rime file")
            managed_hashes[rel_posix] = digest
            return True

        manifest_committed = False
        try:
            for root_d, dirs, files in os.walk(repo_dir, followlinks=False):
                dirs[:] = [d for d in dirs if not (Path(root_d) / d).is_symlink()]
                rel_dir = Path(root_d).relative_to(repo_dir)
                for fn in files:
                    rel_posix = (rel_dir / fn).as_posix() if str(rel_dir) != "." else fn
                    if rel_posix == "custom_phrase.txt":
                        # Ignore upstream demo custom_phrase.txt so fresh installs start cleanly with 0 personal phrases.
                        continue
                    if not _is_safe_rel_path(rel_posix):
                        continue
                    src_fp = Path(root_d) / fn
                    if src_fp.is_symlink() or not src_fp.is_file():
                        continue
                    if fn.endswith(".gram") and not _is_valid_gram_model_file(src_fp):
                        continue
                    _copy_managed_file(src_fp, rel_posix)

            if not had_user_custom_phrase and not paths.custom_phrase_file.exists():
                atomic_write_text_no_follow(
                    paths.custom_phrase_file,
                    CUSTOM_PHRASE_HEADER,
                    user=paths.user,
                    anchor_root=paths.rime_user_dir,
                )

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

            cpd_fp = paths.rime_user_dir / "custom_phrase_double.txt"
            cpd_existed_before = os.path.lexists(cpd_fp)
            if sync_custom_phrase_double(
                paths,
                sp_state["scheme"],
                allow_unmanaged_check=_can_write_managed,
                update_manifest=False,
            ):
                _record_newly_created_inode("custom_phrase_double.txt", cpd_fp, cpd_existed_before)
                cp_double_sha = _sha256_regular_file(cpd_fp)
                if not cp_double_sha:
                    raise OSError("Failed to hash staged managed Rime file")
                managed_hashes["custom_phrase_double.txt"] = cp_double_sha

            base_dict = detect_base_dictionary(base_schema_file, base_default_schema)
            if addon_dict_names:
                base_dict_rel = f"{base_dict}.dict.yaml"
                bd_fp = paths.rime_user_dir / base_dict_rel
                bd_existed_before = os.path.lexists(bd_fp)
                if inject_addons_into_base_dictionary(
                    paths.rime_user_dir,
                    base_dict,
                    addon_dict_names,
                    allow_write_fn=_can_write_managed,
                    user=paths.user,
                ):
                    _record_newly_created_inode(base_dict_rel, bd_fp, bd_existed_before)
                    bd_sha = _sha256_regular_file(bd_fp)
                    if not bd_sha:
                        raise OSError("Failed to hash staged managed Rime file")
                    managed_hashes[base_dict_rel] = bd_sha

            from .bundles import is_wanxiang_gram_bundle_ready

            enabled_bundles = {str(x) for x in (state.get("enabledBundles") or []) if isinstance(x, str)}
            gram_bundle_dir = paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID
            gram_bundle_installed = is_wanxiang_gram_bundle_ready(gram_bundle_dir)
            gram_bundle_enabled = (WANXIANG_GRAM_BUNDLE_ID in enabled_bundles) and gram_bundle_installed

            if gram_bundle_enabled:
                _link_or_copy_managed_file(gram_bundle_dir / WANXIANG_GRAM_FILENAME, WANXIANG_GRAM_FILENAME)
                if has_installed_gram_model(paths, WANXIANG_GRAM_LANGUAGE, repo_dir=repo_dir):
                    enable_wanxiang_grammar = True
                    disable_grammar = False
                else:
                    enable_wanxiang_grammar = False
                    disable_grammar = True
            elif gram_bundle_installed:
                enable_wanxiang_grammar = False
                disable_grammar = True
            else:
                enable_wanxiang_grammar = False
                gram_lang = detect_schema_grammar_language(base_schema_raw, base_default_schema)
                disable_grammar = bool(
                    gram_lang and not has_installed_gram_model(paths, gram_lang, repo_dir=repo_dir)
                )

            _write_managed_text(
                f"{base_default_schema}.custom.yaml",
                render_base_custom_patch(
                    base_default_schema,
                    base_dict,
                    disable_grammar=disable_grammar,
                    enable_wanxiang_grammar=enable_wanxiang_grammar,
                ),
            )

            for sp_key, sp_sid in SHUANGPIN_RIME_SCHEMA_IDS.items():
                _write_managed_text(
                    f"{sp_sid}.custom.yaml",
                    render_shuangpin_custom_patch(
                        sp_key,
                        sp_sid,
                        base_dict,
                        disable_grammar=disable_grammar,
                        enable_wanxiang_grammar=enable_wanxiang_grammar,
                        base_default_schema=base_default_schema,
                    ),
                )

            _write_managed_text(
                "default.custom.yaml",
                render_default_custom_yaml(base_default_schema, schema_id),
            )
            _write_managed_rime_manifest(paths, managed_hashes, require_persisted=True)
            manifest_committed = True
        except BaseException:
            if not manifest_committed and newly_created_inodes:
                touched_cleanup_dirs: set[Path] = set()
                resolved_rdir = paths.rime_user_dir.resolve()
                for rel_clean, expected_inode in sorted(newly_created_inodes.items()):
                    try:
                        fp_clean = _validate_rime_user_rel_no_symlink(paths.rime_user_dir, rel_clean, create_parents=False)
                    except ValueError:
                        continue
                    try:
                        st_cur = os.lstat(fp_clean)
                        if (
                            not _stat.S_ISLNK(st_cur.st_mode)
                            and _stat.S_ISREG(st_cur.st_mode)
                            and (int(st_cur.st_dev), int(st_cur.st_ino)) == expected_inode
                        ):
                            fp_clean.unlink(missing_ok=True)
                    except OSError:
                        pass
                    cur_d = fp_clean.parent
                    while cur_d != paths.rime_user_dir:
                        try:
                            if cur_d.is_symlink() or resolved_rdir not in cur_d.resolve().parents:
                                break
                        except OSError:
                            break
                        touched_cleanup_dirs.add(cur_d)
                        cur_d = cur_d.parent
                for dpath in sorted(touched_cleanup_dirs, key=lambda p: len(p.parts), reverse=True):
                    if dpath.is_dir() and not dpath.is_symlink():
                        try:
                            if not any(dpath.iterdir()):
                                dpath.rmdir()
                        except OSError:
                            pass
                invalidate_tree_bytes_cache(paths.rime_user_dir)
            raise
        invalidate_tree_bytes_cache(paths.rime_user_dir)
        ensure_owned_by_target_user(paths.rime_user_dir, paths.user)
        return schema_id


def run_rime_deploy_subprocess(
    plugin_dir: Path,
    paths: KBPaths,
    timeout: float = 180.0,
    expected_schema_override: str | None = None,
) -> None:
    import shutil
    if not paths.librime_so.is_file():
        raise RuntimeError("librime.so 运行时未安装，无法执行 Rime 部署编译")

    st_pre = load_state(paths)
    expected_schema = (
        (expected_schema_override or "").strip()
        or str(st_pre.get("activeSchema") or "rime_ice").strip()
        or "rime_ice"
    )

    code = "\n".join([
        "import sys",
        "from pathlib import Path",
        f"sys.path.insert(0, {str(plugin_dir / 'py_modules')!r})",
        "from keyboard_buddy.rime_api import RimeLibrary",
        f"shared = Path({str(paths.shared_data_dir)!r})",
        f"user_d = Path({str(paths.rime_user_dir)!r})",
        f"lib = RimeLibrary(Path({str(paths.librime_so)!r}))",
        "ok = lib.deploy(shared, user_d)",
        "if not ok:",
        "    raise SystemExit(2)",
        f"exp = {expected_schema!r}",
        "lib.initialize(shared, user_d, app_name='rime.keyboard-buddy-verify')",
        "try:",
        "    sid = lib.create_session(exp)",
        "    sel = lib.select_schema(sid, exp)",
        "    cur = lib.current_schema(sid)",
        "    lib.destroy_session(sid)",
        "finally:",
        "    lib.finalize()",
        "if not sel or cur != exp:",
        "    sys.stderr.write(f'Schema verification failed after deploy: expected {exp!r}, got {cur!r}')",
        "    raise SystemExit(3)",
    ])
    py_bin = shutil.which("python3") or "/usr/bin/python3"
    res = run_as_target_user([py_bin, "-c", code], paths.user, timeout=timeout)
    if res.returncode != 0:
        detail = (res.stderr or res.stdout or f"exit {res.returncode}").strip()
        raise RuntimeError(f"Rime 部署失败：{detail[-400:]}")
    invalidate_tree_bytes_cache(paths.rime_user_dir)
    ensure_owned_by_target_user(paths.rime_user_dir, paths.user)
    from .paths import update_state_atomic

    update_state_atomic(
        paths,
        lambda cur: {"reloadEpoch": int(cur.get("reloadEpoch") or 0) + 1, "rimeNeedsRedeploy": False},
    )


def remove_repo(plugin_dir: Path, paths: KBPaths, repo_id: str, allow_active_schema: bool = False) -> None:
    meta = validate_repo_id(plugin_dir, repo_id)
    safe_id = str(meta["id"])
    target = resolve_safe_repo_path(paths, safe_id)

    state = load_state(paths)
    if not allow_active_schema and state.get("activeRepoId") == safe_id and state.get("enabled"):
        raise ValueError("当前方案正在启用中，请先切换其他方案或关闭增强后再卸载")

    if paths.repos_dir.exists() or paths.repos_dir.is_symlink():
        if paths.repos_dir.is_symlink():
            raise ValueError("Unsafe repos root: symbolic links are not allowed")
        purge_entry_no_follow(target, anchor_root=paths.repos_dir)
        root = paths.repos_dir.resolve()
        for sp in _list_repo_stage_residues(paths.repos_dir, safe_id):
            if sp.parent.resolve() == root and is_orphan_stage_dir_safe_to_clean(sp):
                purge_entry_no_follow(sp, anchor_root=paths.repos_dir)
    invalidate_tree_bytes_cache(paths.repos_dir)

    installed = load_installed_repos(paths)
    if safe_id in installed:
        installed.pop(safe_id, None)
        save_installed_repos(paths, installed)
