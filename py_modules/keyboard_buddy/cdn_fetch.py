"""Multi-CDN fallback resolver, high-compression tar extractor (.tar.zst/.tar.xz/.tar.gz),
and <=19 MiB static chunked / Range-resumable verified downloader aligned with Power Timeline.

NOTE: Keep heavy stdlib imports (urllib, tarfile, hashlib, shutil, subprocess, ipaddress)
lazy inside functions so Decky forkserver hot-path RPCs (`get_state`) stay zero-overhead!
"""
from __future__ import annotations

import os
from pathlib import Path
import re
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Callable

from .paths import create_ssl_context

JSDELIVR_MAX_SINGLE_FILE_BYTES = 19 * 1024 * 1024  # 19 MiB safe ceiling under jsDelivr 20 MB cap
HARD_MAX_ARCHIVE_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024  # 2 GiB hard ceiling for single archive stream
_SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")

GITHUB_REPO_SLUG = "ZacharyQin/keyboard-buddy"
GITHUB_ASSETS_BRANCH = "assets"
GITHUB_ASSETS_RELEASE_TAG = "assets-v1"

# Ordered mirror chain: free global edge CDNs (jsDelivr / GitHub Pages / GitHub Releases) first,
# Cloudflare R2 strictly last as emergency fallback to minimize R2 egress usage.
DEFAULT_CDN_SOURCES: tuple[tuple[str, str], ...] = (
    ("jsdelivr-fastly", f"https://fastly.jsdelivr.net/gh/{GITHUB_REPO_SLUG}@{GITHUB_ASSETS_BRANCH}"),
    ("jsdelivr-gcore", f"https://gcore.jsdelivr.net/gh/{GITHUB_REPO_SLUG}@{GITHUB_ASSETS_BRANCH}"),
    ("github-pages", "https://zacharyqin.github.io/keyboard-buddy/assets"),
    ("jsdelivr-cdn", f"https://cdn.jsdelivr.net/gh/{GITHUB_REPO_SLUG}@{GITHUB_ASSETS_BRANCH}"),
    ("github-releases", f"https://github.com/{GITHUB_REPO_SLUG}/releases/download/{GITHUB_ASSETS_RELEASE_TAG}"),
    ("github-raw", f"https://raw.githubusercontent.com/{GITHUB_REPO_SLUG}/{GITHUB_ASSETS_BRANCH}"),
    ("cloudflare-r2", "https://update.192168233.xyz/keyboard-buddy/assets"),
)

DEFAULT_PRIMARY_CDN_BASE = DEFAULT_CDN_SOURCES[0][1]
DEFAULT_R2_FALLBACK_BASE = DEFAULT_CDN_SOURCES[-1][1]


class DownloadPausedError(Exception):
    """Raised when an active download is paused by user request while preserving resumable .part state."""


class DownloadCancelledError(Exception):
    """Raised when an active download is cancelled by user request and partial artifacts must be purged."""


class DownloadControlToken:
    """Zero-import cooperative + socket-closing interrupt token for active downloads."""

    def __init__(self, *, resumable: bool = True) -> None:
        self.resumable: bool = bool(resumable)
        self.action: str = ""
        self._active_resps: list[Any] = []

    def register_response(self, resp: Any) -> None:
        self._active_resps.append(resp)
        if self.action:
            self._close_resp_socket(resp)

    def unregister_response(self, resp: Any) -> None:
        try:
            self._active_resps.remove(resp)
        except ValueError:
            pass

    @staticmethod
    def _close_resp_socket(resp: Any) -> None:
        import socket as _socket

        for chain in (("fp", "raw", "_sock"), ("fp", "_sock"), ("_sock",)):
            obj = resp
            try:
                for attr in chain:
                    obj = getattr(obj, attr)
                if obj is not None:
                    try:
                        obj.shutdown(_socket.SHUT_RDWR)
                    except Exception:
                        pass
                    try:
                        obj.close()
                    except Exception:
                        pass
                    break
            except Exception:
                continue
        try:
            resp.close()
        except Exception:
            pass

    def trigger(self, mode: str) -> bool:
        if mode == "pause" and not self.resumable:
            return False
        if self.action == "cancel":
            return True
        if mode not in ("pause", "cancel"):
            return False
        self.action = mode
        for resp in tuple(self._active_resps):
            self._close_resp_socket(resp)
        return True

    def check(self) -> None:
        if self.action == "cancel":
            raise DownloadCancelledError("下载已取消")
        if self.action == "pause":
            raise DownloadPausedError("下载已暂停")


_ACTIVE_DOWNLOAD_CONTROL: DownloadControlToken | None = None


def set_active_download_control(token: DownloadControlToken | None) -> None:
    global _ACTIVE_DOWNLOAD_CONTROL
    _ACTIVE_DOWNLOAD_CONTROL = token


def get_active_download_control() -> DownloadControlToken | None:
    return _ACTIVE_DOWNLOAD_CONTROL


def check_active_download_control() -> None:
    tok = _ACTIVE_DOWNLOAD_CONTROL
    if tok is not None:
        tok.check()


def compute_existing_resume_bytes(cache_dir: Path | None, prefix: str) -> int:
    if cache_dir is None or not cache_dir.is_dir() or cache_dir.is_symlink():
        return 0
    total = 0
    try:
        for entry in cache_dir.iterdir():
            if entry.name.startswith(prefix) and not entry.is_symlink():
                if entry.is_file():
                    total += entry.stat().st_size
                elif entry.is_dir():
                    total += sum(
                        p.stat().st_size for p in entry.rglob("*") if p.is_file() and not p.is_symlink()
                    )
    except OSError:
        pass
    return total


def purge_partial_download_prefixes(roots: tuple[Path, ...], prefixes: tuple[str, ...]) -> None:
    import shutil as _shutil

    for root in roots:
        if not root.is_dir() or root.is_symlink():
            continue
        try:
            for entry in list(root.iterdir()):
                if not any(entry.name.startswith(pfx) for pfx in prefixes):
                    continue
                try:
                    if entry.is_symlink() or entry.is_file():
                        entry.unlink(missing_ok=True)
                    elif entry.is_dir():
                        _shutil.rmtree(entry, ignore_errors=True)
                except OSError:
                    pass
        except OSError:
            pass


def sha256_file(path: Path) -> str:
    import hashlib

    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            buf = fh.read(256 * 1024)
            if not buf:
                break
            h.update(buf)
    return h.hexdigest()



def resolve_local_sim_cdn_dir(base_dir: Path | None = None) -> Path | None:
    """Locate an isolated local simulated-CDN mirror directory when staged for offline/pre-CDN testing."""
    env_dir = str(os.environ.get("KB_LOCAL_CDN_DIR") or "").strip()
    if env_dir:
        cand = Path(env_dir)
        if cand.is_dir() and not cand.is_symlink():
            return cand
    if base_dir is not None:
        resolved_base = Path(base_dir).resolve()
        is_live_user_data = any(part == ".local" for part in resolved_base.parts)
        if is_live_user_data and str(os.environ.get("KB_ENABLE_LOCAL_SIM_CDN") or "").strip() != "1":
            return None
        sibling = resolved_base.parent / "keyboard-buddy-local-cdn"
        if sibling.is_dir() and not sibling.is_symlink():
            return sibling
    return None


def stream_from_local_sim_cdn(
    src_file: Path,
    dest_file: Path,
    *,
    expected_sha256: str = "",
    progress_offset: int = 0,
    grand_total: int = 0,
    max_download_bytes: int | None = None,
    on_progress: Callable[[int, int], None] | None = None,
) -> str:
    """Stream an isolated local mirror archive with optional realistic bandwidth pacing and inline SHA-256."""
    import errno
    import hashlib
    import json
    import time

    if not src_file.is_file() or src_file.is_symlink():
        raise FileNotFoundError(f"Local simulated CDN file not found: {src_file}")

    cfg_path = src_file.parent / ".sim-cdn.json"
    bw_mib = 0.0
    large_bw_mib = 0.0
    min_dur = 0.0
    if cfg_path.is_file() and not cfg_path.is_symlink():
        try:
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(cfg, dict):
                bw_mib = max(0.0, float(cfg.get("bandwidthMibPerSec") or 0.0))
                large_bw_mib = max(0.0, float(cfg.get("largeBandwidthMibPerSec") or bw_mib))
                min_dur = max(0.0, float(cfg.get("minDurationSec") or 0.0))
        except Exception:
            pass

    file_total = src_file.stat().st_size
    dest_file.parent.mkdir(parents=True, exist_ok=True)
    part_file = dest_file.with_name(f"{dest_file.name}.part")
    if max_download_bytes is not None and file_total > max_download_bytes:
        part_file.unlink(missing_ok=True)
        raise OSError(
            errno.ENOSPC,
            f"Local archive size ({file_total} B) exceeds safe disk download budget ({max_download_bytes} B)",
        )
    report_total = grand_total if grand_total > 0 else file_total
    chunk_sz = max(1, min(256 * 1024, max(1, file_total // 12)))

    eff_bw = large_bw_mib if file_total >= 50 * 1024 * 1024 else bw_mib
    bw_sec = (file_total / (eff_bw * 1024.0 * 1024.0)) if eff_bw > 0 else 0.0
    target_sec = max(min_dur if (eff_bw > 0 or min_dur > 0) else 0.0, bw_sec)

    h = hashlib.sha256()
    downloaded = 0
    t0 = time.monotonic()

    try:
        with src_file.open("rb") as in_fh, part_file.open("wb") as out_fh:
            while True:
                check_active_download_control()
                buf = in_fh.read(chunk_sz)
                if not buf:
                    break
                if max_download_bytes is not None and (downloaded + len(buf)) > max_download_bytes:
                    raise OSError(
                        errno.ENOSPC,
                        f"Streaming download exceeded safe disk budget ({max_download_bytes} B)",
                    )
                out_fh.write(buf)
                h.update(buf)
                downloaded += len(buf)
                if target_sec > 0 and file_total > 0:
                    expected_elapsed = target_sec * (downloaded / file_total)
                    now_elapsed = time.monotonic() - t0
                    if expected_elapsed > now_elapsed:
                        time.sleep(min(0.25, expected_elapsed - now_elapsed))
                if on_progress:
                    eff_total = max(report_total, progress_offset + downloaded) if report_total > 0 else downloaded
                    on_progress(progress_offset + downloaded, eff_total)

        actual = h.hexdigest().lower()
        if expected_sha256 and actual != expected_sha256.lower():
            raise ValueError(f"Local simulated CDN SHA-256 mismatch: expected {expected_sha256}, got {actual}")

        part_file.replace(dest_file)
    except BaseException:
        part_file.unlink(missing_ok=True)
        raise

    return actual


def validate_mirror_prefix(raw: str) -> str:
    """Validate an optional HTTPS GitHub proxy prefix (matching Power Timeline security rules)."""
    import ipaddress
    import urllib.parse

    cleaned = str(raw or "").strip().rstrip("/")
    if not cleaned:
        return ""
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme != "https":
        raise ValueError("代理前缀必须使用 https:// 协议")
    if not parsed.netloc or parsed.username or parsed.password:
        raise ValueError("代理前缀不能包含用户名或密码凭据")
    if parsed.query or parsed.fragment:
        raise ValueError("代理前缀不能包含查询参数或锚点")
    if ":" in parsed.netloc:
        raise ValueError("代理前缀不支持自定义端口或 IPv6 字面量")
    host = (parsed.hostname or "").strip().lower()
    if not host or host == "localhost" or host.endswith(".local"):
        raise ValueError("代理前缀不能指向本地或内网主机")
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_unspecified:
            raise ValueError("代理前缀不能指向内网或保留 IP 地址")
    except ValueError as exc:
        if "代理前缀" in str(exc):
            raise
    return cleaned


VALID_DOWNLOAD_REGIONS: tuple[str, ...] = ("auto", "cn", "global")

_CN_MAINLAND_TIMEZONES: frozenset[str] = frozenset(
    {
        "Asia/Shanghai",
        "Asia/Chongqing",
        "Asia/Chungking",
        "Asia/Harbin",
        "Asia/Urumqi",
        "Asia/Kashgar",
        "PRC",
    }
)


def validate_download_region(raw: str) -> str:
    """Validate user downloadRegion setting ('auto' | 'cn' | 'global', case-insensitive)."""
    if not isinstance(raw, str):
        raise ValueError(f"Invalid download region: {raw!r} (expected one of {VALID_DOWNLOAD_REGIONS})")
    cleaned = raw.strip().lower()
    if cleaned not in VALID_DOWNLOAD_REGIONS:
        raise ValueError(f"Invalid download region: {raw!r} (expected one of {VALID_DOWNLOAD_REGIONS})")
    return cleaned


def _classify_tz_token(raw_tz: str) -> str | None:
    cleaned = raw_tz.strip().lstrip(":")
    if not cleaned:
        return None
    normalized = cleaned.replace("\\", "/")
    if "zoneinfo/" in normalized:
        zone = normalized.split("zoneinfo/", 1)[1].lstrip("/")
    else:
        zone = normalized.lstrip("/")
    for prefix in ("posix/", "right/"):
        if zone.startswith(prefix):
            zone = zone[len(prefix) :]
    if not zone:
        return None
    return "cn" if zone in _CN_MAINLAND_TIMEZONES else "global"


def detect_host_download_region() -> str:
    """Zero-network-I/O host region heuristic based on timezone environment/files."""
    override = os.environ.get("KB_HOST_TIMEZONE_OVERRIDE")
    if override is not None and override.strip():
        return _classify_tz_token(override) or "global"

    tz_env = os.environ.get("TZ")
    if tz_env is not None and tz_env.strip():
        return _classify_tz_token(tz_env) or "global"

    localtime_path = Path("/etc/localtime")
    try:
        if localtime_path.is_symlink():
            link_target = os.readlink(localtime_path)
            hit = _classify_tz_token(link_target)
            if hit is not None:
                return hit
    except OSError:
        pass

    timezone_path = Path("/etc/timezone")
    try:
        if timezone_path.is_file() and not timezone_path.is_symlink():
            for ln in timezone_path.read_text(encoding="utf-8", errors="ignore").splitlines():
                hit = _classify_tz_token(ln)
                if hit is not None:
                    return hit
    except OSError:
        pass

    return "global"


def resolve_effective_download_region(state: dict[str, Any] | None = None) -> str:
    """Resolve effective download region ('cn' | 'global') with zero network overhead."""
    st = state if isinstance(state, dict) else {}
    raw_reg = str(st.get("downloadRegion") or "auto").strip().lower()
    if raw_reg in ("cn", "global"):
        return raw_reg
    if str(st.get("mirrorPrefix") or "").strip():
        return "cn"
    return detect_host_download_region()


def _extract_url_hostname(url: str) -> str:
    s = str(url or "").strip()
    if "://" in s:
        s = s.split("://", 1)[1]
    authority = s.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    if "@" in authority:
        authority = authority.rsplit("@", 1)[1]
    return authority.split(":", 1)[0].strip().lower()


def _classify_url_region_bucket(url: str, r2_base: str = "") -> str:
    """Classify a non-mirror-wrapped URL into 'cn', 'neutral', 'global', or 'r2'."""
    u = url.strip()
    if r2_base and u.startswith(r2_base.rstrip("/")):
        return "r2"
    host = _extract_url_hostname(u)
    if host == "update.192168233.xyz":
        return "r2"
    if (
        host in ("hf-mirror.com", "cnb.cool", "mirror.nju.edu.cn", "gcore.jsdelivr.net")
        or host.endswith(".hf-mirror.com")
        or host.endswith(".cnb.cool")
    ):
        return "cn"
    if host == "fastly.jsdelivr.net":
        return "neutral"
    return "global"


def apply_github_mirror_prefix(url: str, mirror_prefix: str, region: str = "cn") -> list[str]:
    """Return candidate URLs ordering optional user GitHub proxy prefix by region ('cn' vs 'global')."""
    prefix = validate_mirror_prefix(mirror_prefix)
    if prefix and url.startswith(("https://github.com/", "https://codeload.github.com/", "https://raw.githubusercontent.com/")):
        wrapped = f"{prefix}/{url}"
        if str(region or "cn").strip().lower() == "global":
            return [url, wrapped]
        return [wrapped, url]
    return [url]


def build_asset_candidate_urls(
    filename: str,
    *,
    expected_size: int = 0,
    custom_url: str = "",
    user_cdn_base: str = "",
    manifest_cdn_base: str = "",
    direct_url: str = "",
    direct_urls: list[str] | None = None,
    skip_default_cdn: bool = False,
    mirror_prefix: str = "",
    r2_fallback_base: str = "",
    region: str = "global",
) -> list[tuple[str, str]]:
    """Construct region-aware ordered (source_name, url) candidates for one file or chunk."""
    explicit = str(custom_url or "").strip()
    if explicit:
        return [("custom-url", explicit)]

    fname = str(filename or "").lstrip("/")
    url_list = [str(u).strip() for u in (direct_urls or []) if str(u or "").strip()]
    if not fname and not direct_url and not url_list:
        raise ValueError("Asset filename is empty")

    eff_region = "cn" if str(region or "").strip().lower() == "cn" else "global"
    r2_base = (str(r2_fallback_base or "").strip() or DEFAULT_R2_FALLBACK_BASE).rstrip("/")

    candidates: list[tuple[str, str]] = []
    seen: set[str] = set()

    def _add(source: str, url: str) -> None:
        u = url.strip()
        if u and u not in seen:
            seen.add(u)
            candidates.append((source, u))

    # 1. Explicit user-configured CDN base override always comes first
    u_cdn = str(user_cdn_base or "").strip().rstrip("/")
    default_bases = {base.rstrip("/") for _, base in DEFAULT_CDN_SOURCES}
    if u_cdn and u_cdn not in default_bases and fname:
        _add("user-cdn", f"{u_cdn}/{fname}")

    prefix = validate_mirror_prefix(mirror_prefix)

    # Collect direct URLs split into regional buckets
    combined_direct = ([str(direct_url).strip()] if str(direct_url or "").strip() else []) + url_list
    direct_mirror_cands: list[tuple[str, str]] = []
    direct_cn_cands: list[tuple[str, str]] = []
    direct_neutral_cands: list[tuple[str, str]] = []
    direct_global_cands: list[tuple[str, str]] = []
    direct_r2_cands: list[tuple[str, str]] = []

    for d_idx, raw_u in enumerate(combined_direct):
        base_tag = f"direct-{d_idx}" if len(combined_direct) > 1 else "direct-url"
        mirror_tag = f"direct-{d_idx}-mirror" if len(combined_direct) > 1 else "direct-mirror"
        if prefix and raw_u.startswith(("https://github.com/", "https://codeload.github.com/", "https://raw.githubusercontent.com/")):
            direct_mirror_cands.append((mirror_tag, f"{prefix}/{raw_u}"))
        bucket = _classify_url_region_bucket(raw_u, r2_base=r2_base)
        if bucket == "cn":
            direct_cn_cands.append((base_tag, raw_u))
        elif bucket == "neutral":
            direct_neutral_cands.append((base_tag, raw_u))
        elif bucket == "r2":
            direct_r2_cands.append((base_tag, raw_u))
        else:
            direct_global_cands.append((base_tag, raw_u))

    # Collect built-in CDN sources when skip_default_cdn is False
    mirror_default_cands: list[tuple[str, str]] = []
    manifest_cdn_cands: list[tuple[str, str]] = []
    cdn_cn_cands: list[tuple[str, str]] = []
    cdn_neutral_cands: list[tuple[str, str]] = []
    cdn_global_cands: list[tuple[str, str]] = []
    cdn_r2_cands: list[tuple[str, str]] = []

    if fname and not skip_default_cdn:
        if prefix:
            mirror_default_cands.append(
                (
                    "mirror-github-releases",
                    f"{prefix}/https://github.com/{GITHUB_REPO_SLUG}/releases/download/{GITHUB_ASSETS_RELEASE_TAG}/{fname}",
                )
            )
            mirror_default_cands.append(
                (
                    "mirror-github-raw",
                    f"{prefix}/https://raw.githubusercontent.com/{GITHUB_REPO_SLUG}/{GITHUB_ASSETS_BRANCH}/{fname}",
                )
            )
        m_cdn = str(manifest_cdn_base or "").strip().rstrip("/")
        if m_cdn and m_cdn not in default_bases:
            manifest_cdn_cands.append(("manifest-cdn", f"{m_cdn}/{fname}"))

        oversized_for_jsdelivr = expected_size > 20 * 1024 * 1024
        for src_name, base in DEFAULT_CDN_SOURCES:
            if src_name == "cloudflare-r2":
                continue
            if oversized_for_jsdelivr and src_name.startswith("jsdelivr-"):
                continue
            full_u = f"{base.rstrip('/')}/{fname}"
            bucket = _classify_url_region_bucket(full_u, r2_base=r2_base)
            if bucket == "cn":
                cdn_cn_cands.append((src_name, full_u))
            elif bucket == "neutral":
                cdn_neutral_cands.append((src_name, full_u))
            else:
                cdn_global_cands.append((src_name, full_u))

        if r2_base:
            cdn_r2_cands.append(("cloudflare-r2", f"{r2_base}/{fname}"))

    if eff_region == "cn":
        ordered_groups = (
            direct_mirror_cands,
            mirror_default_cands,
            direct_cn_cands,
            direct_neutral_cands,
            manifest_cdn_cands,
            cdn_cn_cands,
            cdn_neutral_cands,
            direct_global_cands,
            cdn_global_cands,
            direct_r2_cands,
            cdn_r2_cands,
        )
    else:
        ordered_groups = (
            direct_global_cands,
            direct_neutral_cands,
            manifest_cdn_cands,
            cdn_neutral_cands,
            cdn_global_cands,
            direct_mirror_cands,
            mirror_default_cands,
            direct_cn_cands,
            cdn_cn_cands,
            direct_r2_cands,
            cdn_r2_cands,
        )

    for grp in ordered_groups:
        for src_name, url in grp:
            _add(src_name, url)

    return candidates


def _check_tar_member_safe(member: Any, base: Path) -> None:
    if member.isdev() or member.ischr() or member.isblk() or member.isfifo():
        raise ValueError(f"Unsupported special tar entry: {member.name}")
    target = (base / member.name).resolve()
    if target != base and base not in target.parents:
        raise ValueError(f"Unsafe tar path traversal: {member.name}")
    if member.issym() or member.islnk():
        link_base = target.parent if member.issym() else base
        link_target = (link_base / member.linkname).resolve()
        if link_target != base and base not in link_target.parents:
            raise ValueError(f"Unsafe tar link target: {member.name} -> {member.linkname}")


def _extract_stream_or_file_tar(tf: Any, dest: Path) -> None:
    import tarfile

    if hasattr(tarfile, "data_filter"):
        tf.extractall(dest, filter="data")
        return
    base = dest.resolve()
    for member in tf:
        _check_tar_member_safe(member, base)
        tf.extract(member, dest)



def _check_tar_member_forbidden_roots(member: Any, forbidden_roots: frozenset[str] | set[str]) -> None:
    raw_name = str(getattr(member, "name", "") or "").replace("\\", "/")
    parts = [seg for seg in raw_name.split("/") if seg and seg != "."]
    if parts and parts[0] in forbidden_roots:
        raise ValueError(
            f"Invalid bundle archive: reserved installer metadata entry {member.name!r} is forbidden"
        )
    if (member.issym() or member.islnk()) and getattr(member, "linkname", ""):
        raw_link = str(member.linkname).replace("\\", "/")
        if member.issym() and len(parts) > 1:
            combined = "/".join(parts[:-1]) + "/" + raw_link
        else:
            combined = raw_link
        norm_segments: list[str] = []
        for seg in combined.split("/"):
            if not seg or seg == ".":
                continue
            if seg == "..":
                if norm_segments:
                    norm_segments.pop()
            else:
                norm_segments.append(seg)
        if norm_segments and norm_segments[0] in forbidden_roots:
            raise ValueError(
                f"Invalid bundle archive: link {member.name!r} -> {member.linkname!r} targets reserved metadata"
            )


def inspect_tar_archive_summary(
    archive_path: Path,
    *,
    forbidden_root_entries: frozenset[str] | set[str] | None = None,
    required_member_basenames: frozenset[str] | set[str] | None = None,
) -> int:
    """Inspect actual uncompressed payload byte sum, reject forbidden root entries, and verify required member basenames."""
    if not archive_path.is_file():
        return 0
    with archive_path.open("rb") as fh:
        magic = fh.read(6)

    required_set = {str(x) for x in (required_member_basenames or ()) if str(x)}
    found_basenames: set[str] = set()

    def _finalize(subtotal: int) -> int:
        if required_set:
            missing = sorted(required_set - found_basenames)
            if missing:
                raise ValueError(
                    f"Archive {archive_path.name} missing required member file(s): {', '.join(missing)}"
                )
        return subtotal

    if magic[:4] == b"PK\x03\x04":
        import stat as _stat
        import zipfile

        subtotal = 0
        with zipfile.ZipFile(archive_path, "r") as zf:
            for zi in zf.infolist():
                ftype = (zi.external_attr >> 16) & 0o170000
                if ftype != 0 and ftype not in (_stat.S_IFREG, _stat.S_IFDIR):
                    raise ValueError(f"Unsupported special or symlink zip entry: {zi.filename}")
                raw_name = str(zi.filename or "").replace("\\", "/")
                if raw_name.startswith("/") or ".." in [seg for seg in raw_name.split("/") if seg]:
                    raise ValueError(f"Unsafe zip path traversal: {zi.filename}")
                parts = [seg for seg in raw_name.split("/") if seg and seg != "."]
                if forbidden_root_entries and parts and parts[0] in forbidden_root_entries:
                    raise ValueError(
                        f"Invalid bundle archive: reserved installer metadata entry {zi.filename!r} is forbidden"
                    )
                if not (zi.is_dir() or ftype == _stat.S_IFDIR):
                    fsize = max(0, int(zi.file_size))
                    subtotal += fsize
                    if required_set and fsize > 0:
                        bname = Path(raw_name).name
                        if bname in required_set:
                            found_basenames.add(bname)
        return _finalize(subtotal)

    import shutil
    import subprocess
    import tarfile

    def _accumulate(tf: Any) -> int:
        subtotal = 0
        for m in tf:
            if forbidden_root_entries:
                _check_tar_member_forbidden_roots(m, forbidden_root_entries)
            if m.isfile():
                fsize = max(0, int(m.size))
                subtotal += fsize
                if required_set and fsize > 0:
                    bname = Path(str(m.name).replace("\\", "/")).name
                    if bname in required_set:
                        found_basenames.add(bname)
        return subtotal

    if magic[:4] == bytes.fromhex("28b52ffd"):
        try:
            from compression import zstd as stdlib_zstd  # type: ignore[import-not-found]
        except ImportError:
            stdlib_zstd = None  # type: ignore[assignment]
        if stdlib_zstd is not None:
            with stdlib_zstd.open(archive_path, "rb") as zfh:
                with tarfile.open(fileobj=zfh, mode="r|") as tf:
                    return _finalize(_accumulate(tf))
        zstd_bin = shutil.which("zstd")
        if not zstd_bin:
            raise RuntimeError("zstd decompression requires Python 3.14+ compression.zstd or zstd CLI")
        proc = subprocess.Popen(
            [zstd_bin, "-dc", "--", str(archive_path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        assert proc.stdout is not None
        try:
            total = 0
            with tarfile.open(fileobj=proc.stdout, mode="r|") as tf:
                total = _accumulate(tf)
            rc = proc.wait(timeout=30)
            if rc != 0:
                stderr_b = proc.stderr.read() if proc.stderr else b""
                raise ValueError(f"zstd header scan failed (rc={rc}): {stderr_b.decode('utf-8', 'ignore').strip()}")
            return _finalize(total)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            if proc.stdout is not None:
                proc.stdout.close()
            if proc.stderr is not None:
                proc.stderr.close()

    with tarfile.open(archive_path, mode="r:*") as tf:
        return _finalize(_accumulate(tf))


def inspect_tar_unpacked_bytes(archive_path: Path) -> int:
    """Inspect actual uncompressed payload byte sum from a .zip/.tar/.tar.gz/.tar.xz/.tar.bz2/.tar.zst archive."""
    return inspect_tar_archive_summary(archive_path)


def extract_tar_any(archive_path: Path, dest: Path) -> None:
    """Extract .zip, .tar.zst, .tar.xz, .tar.bz2, .tar.gz, or .tar safely with minimal terminal CPU overhead."""
    dest.mkdir(parents=True, exist_ok=True)
    with archive_path.open("rb") as fh:
        magic = fh.read(6)

    if magic[:4] == b"PK\x03\x04":
        import shutil
        import stat as _stat
        import zipfile

        base = dest.resolve()
        with zipfile.ZipFile(archive_path, "r") as zf:
            for zi in zf.infolist():
                ftype = (zi.external_attr >> 16) & 0o170000
                if ftype != 0 and ftype not in (_stat.S_IFREG, _stat.S_IFDIR):
                    raise ValueError(f"Unsupported special or symlink zip entry: {zi.filename}")
                raw_name = str(zi.filename or "").replace("\\", "/")
                if raw_name.startswith("/") or ".." in [seg for seg in raw_name.split("/") if seg]:
                    raise ValueError(f"Unsafe zip path traversal: {zi.filename}")
                target = (base / raw_name).resolve()
                if target != base and base not in target.parents:
                    raise ValueError(f"Unsafe zip path traversal: {zi.filename}")
                if zi.is_dir() or ftype == _stat.S_IFDIR:
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    if target == base:
                        raise ValueError(f"Unsafe zip path traversal: {zi.filename}")
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with zf.open(zi, "r") as src_fh, target.open("wb") as dst_fh:
                        shutil.copyfileobj(src_fh, dst_fh, length=262144)
                    os.chmod(target, 0o644)
        return

    import shutil
    import subprocess
    import tarfile

    # Zstandard magic: 0xFD2FB528 (little-endian: 28 b5 2f fd)
    if magic[:4] == bytes.fromhex("28b52ffd"):
        try:
            from compression import zstd as stdlib_zstd  # Python 3.14+ stdlib (SteamOS default)
        except ImportError:
            stdlib_zstd = None  # type: ignore[assignment]

        if stdlib_zstd is not None:
            with stdlib_zstd.open(archive_path, "rb") as zfh:
                with tarfile.open(fileobj=zfh, mode="r|") as tf:
                    _extract_stream_or_file_tar(tf, dest)
            return

        zstd_bin = shutil.which("zstd")
        if not zstd_bin:
            raise RuntimeError("zstd decompression requires Python 3.14+ compression.zstd or zstd CLI")
        proc = subprocess.Popen(
            [zstd_bin, "-dc", "--", str(archive_path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        assert proc.stdout is not None
        try:
            with tarfile.open(fileobj=proc.stdout, mode="r|") as tf:
                _extract_stream_or_file_tar(tf, dest)
            stderr_bytes = proc.stderr.read() if proc.stderr else b""
            rc = proc.wait(timeout=30)
            if rc != 0:
                raise ValueError(f"zstd decompression failed (rc={rc}): {stderr_bytes.decode('utf-8', 'ignore').strip()}")
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            if proc.stdout is not None:
                proc.stdout.close()
            if proc.stderr is not None:
                proc.stderr.close()
        return

    with tarfile.open(archive_path, mode="r:*") as tf:
        _extract_stream_or_file_tar(tf, dest)

def _set_response_read_timeout(resp: Any, read_timeout_sec: float) -> None:
    """Relax underlying socket read timeout after fast connect/TTFB handshake (safe for mock objects)."""
    for chain in (
        ("fp", "raw", "_sock"),
        ("fp", "_sock"),
        ("_sock",),
    ):
        obj = resp
        try:
            for attr in chain:
                obj = getattr(obj, attr)
            if obj is not None and hasattr(obj, "settimeout"):
                obj.settimeout(float(read_timeout_sec))
                return
        except (AttributeError, OSError, ValueError, TypeError):
            continue


def _download_single_with_fallback(
    candidates: list[tuple[str, str]],
    dest_file: Path,
    *,
    expected_sha256: str = "",
    expected_size: int = 0,
    connect_timeout_sec: float = 10.0,
    timeout_sec: int = 60,
    progress_offset: int = 0,
    grand_total: int = 0,
    max_download_bytes: int | None = None,
    on_progress: Callable[[int, int], None] | None = None,
) -> str:
    """Download one file across ordered candidate URLs with HTTP Range .part resume, disk cap, and SHA-256 check."""
    import errno
    import urllib.error
    import urllib.parse
    import urllib.request

    if not candidates:
        raise ValueError("No download candidate URLs available")

    part_file = dest_file.with_name(f"{dest_file.name}.part")
    part_file.parent.mkdir(parents=True, exist_ok=True)
    ctrl = get_active_download_control()
    if ctrl is not None:
        ctrl.check()

    if expected_sha256 and part_file.is_file() and not part_file.is_symlink():
        existing_full = part_file.stat().st_size
        if expected_size > 0 and existing_full == expected_size:
            if sha256_file(part_file).lower() == expected_sha256.lower():
                if on_progress:
                    rep = grand_total if grand_total > 0 else existing_full
                    on_progress(progress_offset + existing_full, max(rep, progress_offset + existing_full))
                part_file.replace(dest_file)
                return "resumed-cache"
            part_file.unlink(missing_ok=True)

    ssl_ctx = create_ssl_context()
    errors: list[str] = []

    for src_name, url in candidates:
        try:
            if ctrl is not None:
                ctrl.check()
            parsed_scheme = urllib.parse.urlsplit(url).scheme.lower()
            existing = part_file.stat().st_size if (part_file.is_file() and parsed_scheme in ("http", "https")) else 0
            if max_download_bytes is not None and existing > max_download_bytes:
                part_file.unlink(missing_ok=True)
                existing = 0
            headers = {"User-Agent": "KeyboardBuddy/0.1"}
            if existing > 0 and (expected_size <= 0 or existing < expected_size):
                headers["Range"] = f"bytes={existing}-"
            else:
                existing = 0

            req = urllib.request.Request(url, headers=headers)
            ctx_kw: dict[str, Any] = {"context": ssl_ctx} if parsed_scheme == "https" else {}
            eff_connect_to = float(connect_timeout_sec) if connect_timeout_sec > 0 else float(timeout_sec)
            with urllib.request.urlopen(req, timeout=eff_connect_to, **ctx_kw) as resp:
                if ctrl is not None:
                    ctrl.register_response(resp)
                try:
                    _set_response_read_timeout(resp, float(timeout_sec))
                    status = getattr(resp, "status", None) or resp.getcode() or 200
                    resuming = existing > 0 and status == 206
                    if not resuming:
                        existing = 0
                    cl_raw = resp.headers.get("Content-Length") if hasattr(resp, "headers") and resp.headers else None
                    content_len = int(cl_raw) if (cl_raw and str(cl_raw).isdigit()) else 0
                    if max_download_bytes is not None and content_len > 0 and (existing + content_len) > max_download_bytes:
                        part_file.unlink(missing_ok=True)
                        raise OSError(
                            errno.ENOSPC,
                            f"下载体积超出可用磁盘安全预算（{src_name} 响应大小 {(existing + content_len) / (1024 * 1024):.1f} MiB > 上限 {max_download_bytes / (1024 * 1024):.1f} MiB） / "
                            f"Download Content-Length ({existing + content_len} B) exceeds safe disk budget ({max_download_bytes} B)",
                        )
                    file_total = (existing + content_len) if content_len > 0 else expected_size
                    report_total = grand_total if grand_total > 0 else file_total

                    mode = "ab" if resuming else "wb"
                    downloaded = existing
                    with part_file.open(mode) as out:
                        if on_progress and downloaded > 0:
                            on_progress(progress_offset + downloaded, report_total)
                        while True:
                            if ctrl is not None:
                                out.flush()
                                ctrl.check()
                            try:
                                buf = resp.read(64 * 1024 if ctrl is not None else 128 * 1024)
                            except BaseException:
                                out.flush()
                                if ctrl is not None:
                                    ctrl.check()
                                raise
                            if ctrl is not None:
                                out.flush()
                                ctrl.check()
                            if not buf:
                                break
                            if max_download_bytes is not None and (downloaded + len(buf)) > max_download_bytes:
                                raise OSError(
                                    errno.ENOSPC,
                                    f"流式下载体积超出可用磁盘安全预算（已接收 {(downloaded + len(buf)) / (1024 * 1024):.1f} MiB > 上限 {max_download_bytes / (1024 * 1024):.1f} MiB） / "
                                    f"Streaming download ({downloaded + len(buf)} B) exceeded safe disk budget ({max_download_bytes} B)",
                                )
                            out.write(buf)
                            downloaded += len(buf)
                            if on_progress:
                                eff_total = max(report_total, progress_offset + downloaded) if report_total > 0 else 0
                                on_progress(progress_offset + downloaded, eff_total)
                        out.flush()
                finally:
                    if ctrl is not None:
                        ctrl.unregister_response(resp)

            if ctrl is not None:
                ctrl.check()

            if expected_sha256:
                actual = sha256_file(part_file).lower()
                if actual != expected_sha256.lower():
                    part_file.unlink(missing_ok=True)
                    raise ValueError(f"SHA-256 mismatch from {src_name}: expected {expected_sha256}, got {actual}")

            part_file.replace(dest_file)
            return src_name
        except DownloadPausedError:
            raise
        except DownloadCancelledError:
            part_file.unlink(missing_ok=True)
            dest_file.unlink(missing_ok=True)
            raise
        except Exception as exc:
            if ctrl is not None and ctrl.action:
                ctrl.check()
            if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
                part_file.unlink(missing_ok=True)
                raise
            if isinstance(exc, urllib.error.HTTPError):
                if 400 <= exc.code < 500:
                    part_file.unlink(missing_ok=True)
                try:
                    exc.close()
                except Exception:
                    pass
            errors.append(f"{src_name}: {exc}")

    part_file.unlink(missing_ok=True)
    if len(candidates) == 1 and any("SHA-256 mismatch" in msg for msg in errors):
        raise ValueError(errors[0])
    raise RuntimeError("所有内置 CDN 与备用下载源均未能完成下载（" + "；".join(errors[:3]) + "）")


def is_verified_cache_reusable(
    cache_dir: Path | None,
    filename: str,
    expected_sha256: str,
    custom_url: str = "",
) -> bool:
    """Return True ONLY when fetch_verified_asset will reuse `cache_dir / filename` without downloading."""
    expected = str(expected_sha256 or "").strip().lower()
    if (
        cache_dir is None
        or bool(str(custom_url or "").strip())
        or not filename
        or not _SHA256_RE.fullmatch(expected)
    ):
        return False
    cached = cache_dir / filename
    if not cached.is_file() or cached.is_symlink():
        return False
    try:
        return sha256_file(cached).lower() == expected
    except OSError:
        return False


def fetch_verified_asset(
    *,
    asset_id: str,
    filename: str,
    expected_sha256: str,
    expected_size: int,
    work_dir: Path,
    cache_dir: Path | None = None,
    chunks: list[dict[str, Any]] | None = None,
    custom_url: str = "",
    user_cdn_base: str = "",
    manifest_cdn_base: str = "",
    direct_url: str = "",
    direct_urls: list[str] | None = None,
    skip_default_cdn: bool = False,
    mirror_prefix: str = "",
    r2_fallback_base: str = "",
    region: str = "global",
    connect_timeout_sec: float = 10.0,
    max_download_bytes: int | None = None,
    on_progress: Callable[[int, int], None] | None = None,
) -> Path:
    """Download an archive (via <=19 MiB chunks or single file) across the multi-CDN chain and verify SHA-256."""
    import errno
    import hashlib
    import shutil
    from .paths import INSTALL_DISK_MARGIN_BYTES, ensure_disk_space

    expected = str(expected_sha256 or "").strip().lower()
    if not _SHA256_RE.fullmatch(expected):
        raise ValueError(f"Invalid expected SHA-256 for {asset_id}")

    work_dir.mkdir(parents=True, exist_ok=True)
    if is_verified_cache_reusable(cache_dir, filename, expected, custom_url):
        assert cache_dir is not None
        cached = cache_dir / filename
        sz = cached.stat().st_size
        if on_progress:
            on_progress(sz, sz)
        return cached

    if max_download_bytes is None:
        avail_now = ensure_disk_space(
            work_dir,
            INSTALL_DISK_MARGIN_BYTES,
            label=f"download {asset_id}",
            min_post_install_free_bytes=0,
        )
        eff_max_dl = min(HARD_MAX_ARCHIVE_DOWNLOAD_BYTES, max(0, avail_now - INSTALL_DISK_MARGIN_BYTES))
    else:
        eff_max_dl = min(HARD_MAX_ARCHIVE_DOWNLOAD_BYTES, max(0, int(max_download_bytes)))

    safe_base_name = Path(filename or "archive.tar").name
    cache_resume_archive = (
        cache_dir / f".resume-{asset_id}-{expected[:16]}-{safe_base_name}"
        if cache_dir is not None
        else None
    )
    cache_resume_part = (
        cache_resume_archive.with_name(f"{cache_resume_archive.name}.part")
        if cache_resume_archive is not None
        else None
    )
    use_cache_resume = cache_resume_archive is not None and (
        get_active_download_control() is not None
        or (cache_resume_part is not None and cache_resume_part.is_file() and not cache_resume_part.is_symlink())
    )
    if use_cache_resume and cache_resume_archive is not None:
        assert cache_dir is not None
        cache_dir.mkdir(parents=True, exist_ok=True)
        dest_archive = cache_resume_archive
    else:
        dest_archive = work_dir / f".dl-{asset_id}-{os.getpid()}-{safe_base_name}"
    dest_part = dest_archive.with_name(f"{dest_archive.name}.part")
    existing_part_bytes = (
        dest_part.stat().st_size
        if (use_cache_resume and dest_part.is_file() and not dest_part.is_symlink())
        else 0
    )
    if existing_part_bytes > 0:
        eff_max_dl = min(HARD_MAX_ARCHIVE_DOWNLOAD_BYTES, eff_max_dl + existing_part_bytes)

    local_sim_cdn = resolve_local_sim_cdn_dir(work_dir) if not str(custom_url or "").strip() else None
    if local_sim_cdn is not None and filename:
        local_single = local_sim_cdn / Path(filename).name
        if local_single.is_file() and not local_single.is_symlink():
            try:
                stream_from_local_sim_cdn(
                    local_single,
                    dest_archive,
                    expected_sha256=expected,
                    grand_total=expected_size,
                    max_download_bytes=eff_max_dl,
                    on_progress=on_progress,
                )
                return dest_archive
            except (ValueError, FileNotFoundError):
                dest_archive.unlink(missing_ok=True)
                dest_part.unlink(missing_ok=True)

    valid_chunks = [c for c in (chunks or []) if isinstance(c, dict) and c.get("filename") and c.get("sha256")]
    if valid_chunks and not str(custom_url or "").strip():
        chunk_root = (cache_dir or work_dir) / f".chunks-{asset_id}-{expected[:12]}"
        chunk_root.mkdir(parents=True, exist_ok=True)
        grand_total = expected_size or sum(int(c.get("size") or 0) for c in valid_chunks)
        completed_bytes = 0
        chunk_paths: list[Path] = []
        try:
            for idx, cmeta in enumerate(valid_chunks):
                cfname = str(cmeta["filename"]).strip()
                csha = str(cmeta["sha256"]).strip().lower()
                csize = int(cmeta.get("size") or 0)
                cpath = chunk_root / f"{idx:04d}-{Path(cfname).name}"
                rem_budget = max(0, eff_max_dl - completed_bytes)
                if cpath.is_file() and sha256_file(cpath).lower() == csha:
                    actual_csize = cpath.stat().st_size
                    if actual_csize > rem_budget:
                        raise OSError(errno.ENOSPC, f"Cached chunk size exceeds remaining disk budget ({rem_budget} B)")
                    completed_bytes += actual_csize
                    if on_progress:
                        on_progress(completed_bytes, max(grand_total, completed_bytes))
                    chunk_paths.append(cpath)
                    continue

                local_chunk = (local_sim_cdn / Path(cfname).name) if local_sim_cdn is not None else None
                used_local_chunk = False
                if local_chunk is not None and local_chunk.is_file() and not local_chunk.is_symlink():
                    try:
                        stream_from_local_sim_cdn(
                            local_chunk,
                            cpath,
                            expected_sha256=csha,
                            progress_offset=completed_bytes,
                            grand_total=grand_total,
                            max_download_bytes=rem_budget,
                            on_progress=on_progress,
                        )
                        used_local_chunk = True
                    except (ValueError, FileNotFoundError):
                        cpath.unlink(missing_ok=True)
                        cpath.with_name(f"{cpath.name}.part").unlink(missing_ok=True)
                if not used_local_chunk:
                    cands = build_asset_candidate_urls(
                        cfname,
                        expected_size=csize or JSDELIVR_MAX_SINGLE_FILE_BYTES,
                        user_cdn_base=user_cdn_base,
                        manifest_cdn_base=manifest_cdn_base,
                        mirror_prefix=mirror_prefix,
                        r2_fallback_base=r2_fallback_base,
                        region=region,
                    )
                    _download_single_with_fallback(
                        cands,
                        cpath,
                        expected_sha256=csha,
                        expected_size=csize,
                        connect_timeout_sec=connect_timeout_sec,
                        timeout_sec=60,
                        progress_offset=completed_bytes,
                        grand_total=grand_total,
                        max_download_bytes=rem_budget,
                        on_progress=on_progress,
                    )
                completed_bytes += cpath.stat().st_size
                chunk_paths.append(cpath)

            assembled_expected_bytes = max(int(expected_size or 0), int(completed_bytes))
            ensure_disk_space(
                dest_archive.parent,
                assembled_expected_bytes + INSTALL_DISK_MARGIN_BYTES,
                label=f"assemble {asset_id}",
                min_post_install_free_bytes=0,
            )

            h_all = hashlib.sha256()
            with dest_archive.open("wb") as out_fh:
                for cp in chunk_paths:
                    with cp.open("rb") as in_fh:
                        while True:
                            buf = in_fh.read(256 * 1024)
                            if not buf:
                                break
                            h_all.update(buf)
                            out_fh.write(buf)
            if h_all.hexdigest().lower() != expected:
                dest_archive.unlink(missing_ok=True)
                raise ValueError(f"Assembled archive SHA-256 mismatch for {asset_id}")
            shutil.rmtree(chunk_root, ignore_errors=True)
            return dest_archive
        except DownloadPausedError:
            dest_archive.unlink(missing_ok=True)
            raise
        except DownloadCancelledError:
            dest_archive.unlink(missing_ok=True)
            shutil.rmtree(chunk_root, ignore_errors=True)
            raise
        except Exception as exc:
            dest_archive.unlink(missing_ok=True)
            if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
                shutil.rmtree(chunk_root, ignore_errors=True)
                raise
            if not filename:
                raise
            shutil.rmtree(chunk_root, ignore_errors=True)
            if chunk_root.exists():
                lingering_bytes = sum(
                    p.stat().st_size for p in chunk_root.rglob("*") if p.is_file() and not p.is_symlink()
                )
                eff_max_dl = max(0, eff_max_dl - lingering_bytes)

    cands = build_asset_candidate_urls(
        filename,
        expected_size=expected_size,
        custom_url=custom_url,
        user_cdn_base=user_cdn_base,
        manifest_cdn_base=manifest_cdn_base,
        direct_url=direct_url,
        direct_urls=direct_urls,
        skip_default_cdn=skip_default_cdn,
        mirror_prefix=mirror_prefix,
        r2_fallback_base=r2_fallback_base,
        region=region,
    )
    try:
        _download_single_with_fallback(
            cands,
            dest_archive,
            expected_sha256=expected,
            expected_size=expected_size,
            connect_timeout_sec=connect_timeout_sec,
            timeout_sec=60,
            max_download_bytes=eff_max_dl,
            on_progress=on_progress,
        )
    except DownloadPausedError:
        dest_archive.unlink(missing_ok=True)
        raise
    except DownloadCancelledError:
        dest_archive.unlink(missing_ok=True)
        dest_part.unlink(missing_ok=True)
        raise
    except Exception:
        dest_archive.unlink(missing_ok=True)
        dest_part.unlink(missing_ok=True)
        raise
    return dest_archive
