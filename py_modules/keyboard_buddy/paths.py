"""Unified filesystem layout, user ownership, and state helpers for Keyboard Buddy."""
from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import pwd
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any


DEFAULT_STATE: dict[str, Any] = {
    "schemaVersion": 1,
    "enabled": False,
    "activeRepoId": None,
    "activeSchema": "rime_ice",
    "enabledAddons": [],
    "cdnBaseUrl": "",
    "reloadEpoch": 0,
    "swipeEnabled": False,
    "swipeTouchEnabled": True,
    "swipePadsEnabled": False,
    "swipeTrailEnabled": True,
    "swipeTraceRecordingEnabled": False,
    "enabledBundles": ["swipe-en-lexicon"],
}


@dataclass(frozen=True)
class UserIdentity:
    username: str
    uid: int
    gid: int
    home: Path


def resolve_target_user() -> UserIdentity:
    env_home = os.environ.get("KB_HOME_DIR")
    env_user = os.environ.get("DECKY_USER") or os.environ.get("SUDO_USER")
    if env_user:
        try:
            pw = pwd.getpwnam(env_user)
            home = Path(env_home or os.environ.get("DECKY_USER_HOME") or pw.pw_dir)
            return UserIdentity(pw.pw_name, pw.pw_uid, pw.pw_gid, home)
        except KeyError:
            pass
    pw = pwd.getpwuid(os.getuid())
    home = Path(env_home or pw.pw_dir)
    return UserIdentity(pw.pw_name, pw.pw_uid, pw.pw_gid, home)


@dataclass(frozen=True)
class KBPaths:
    user: UserIdentity
    data_dir: Path
    is_custom_data_dir: bool = False

    @classmethod
    def resolve(cls, data_dir: Path | str | None = None) -> "KBPaths":
        user = resolve_target_user()
        override = data_dir or os.environ.get("KB_DATA_DIR")
        base = Path(override) if override else (user.home / ".local" / "share" / "keyboard-buddy")
        return cls(user=user, data_dir=base, is_custom_data_dir=bool(override))

    @property
    def state_file(self) -> Path:
        return self.data_dir / "state.json"

    @property
    def voice_secret_file(self) -> Path:
        return self.data_dir / "voice-secret.json"

    @property
    def runtime_dir(self) -> Path:
        return self.data_dir / "runtime"

    @property
    def bundles_dir(self) -> Path:
        return self.data_dir / "bundles"

    @property
    def cache_dir(self) -> Path:
        return self.data_dir / "cache"

    @property
    def traces_dir(self) -> Path:
        return self.data_dir / "traces"

    @property
    def wallpapers_dir(self) -> Path:
        return self.data_dir / "wallpapers"

    @property
    def wallpapers_index_file(self) -> Path:
        return self.wallpapers_dir / "wallpapers.json"

    @property
    def swipe_traces_file(self) -> Path:
        return self.traces_dir / "swipe-traces-v1.jsonl"

    @property
    def voice_dev_traces_dir(self) -> Path:
        return self.traces_dir / "voice-dev"

    @property
    def voice_dev_manifest_file(self) -> Path:
        return self.voice_dev_traces_dir / "voice-recordings-v1.jsonl"

    @property
    def pinyin_swipe_cache_file(self) -> Path:
        return self.cache_dir / "pinyin-swipe-lexicon.json"

    @property
    def librime_so(self) -> Path:
        return self.runtime_dir / "lib" / "librime.so"

    @property
    def shared_data_dir(self) -> Path:
        return self.runtime_dir / "share" / "rime-data"

    @property
    def runtime_info_file(self) -> Path:
        return self.runtime_dir / "runtime-info.json"

    @property
    def licenses_dir(self) -> Path:
        return self.runtime_dir / "LICENSES"

    @property
    def rime_user_dir(self) -> Path:
        return self.data_dir / "rime-user"

    @property
    def custom_phrase_file(self) -> Path:
        return self.rime_user_dir / "custom_phrase.txt"

    @property
    def repos_dir(self) -> Path:
        return self.data_dir / "repos"

    @property
    def repos_state_file(self) -> Path:
        return self.data_dir / "repos-installed.json"

    @property
    def ibus_dir(self) -> Path:
        return self.data_dir / "ibus"

    @property
    def ibus_component_dir(self) -> Path:
        return self.ibus_dir / "component"

    @property
    def ibus_component_xml(self) -> Path:
        return self.ibus_component_dir / "keyboard-buddy.xml"

    @property
    def ibus_core_binary(self) -> Path:
        return self.ibus_dir / "keyboard-buddy-core"

    @property
    def ptrie_cache_file(self) -> Path:
        return self.cache_dir / "pinyin-ptrie-v5.bin"

    @property
    def ibus_launcher(self) -> Path:
        return self.ibus_dir / "launcher.py"

    @property
    def ibus_engine(self) -> Path:
        return self.ibus_dir / "engine.py"

    @property
    def systemd_dropin_dir(self) -> Path:
        return self.user.home / ".config" / "systemd" / "user" / "ibus-gamescope.service.d"

    @property
    def systemd_dropin_file(self) -> Path:
        return self.systemd_dropin_dir / "keyboard-buddy.conf"

    @property
    def ibus_registry_cache(self) -> Path:
        return self.user.home / ".cache" / "ibus" / "bus" / "registry"

    @property
    def ibus_socket_dir(self) -> Path:
        override = os.environ.get("KB_RUNTIME_SOCK_DIR")
        if override:
            return Path(override)
        if self.is_custom_data_dir:
            return self.data_dir / "run"
        runtime_dir = Path(f"/run/user/{self.user.uid}")
        if runtime_dir.is_dir():
            return runtime_dir / "keyboard-buddy"
        return self.data_dir / "run"

    @property
    def ibus_socket_file(self) -> Path:
        return self.ibus_socket_dir / "ibus.sock"


def clean_subprocess_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    """Strip PyInstaller _MEI pollution when spawned from Decky PluginLoader."""
    env = dict(os.environ)
    for key in ("LD_LIBRARY_PATH", "PYTHONPATH"):
        orig = env.get(f"{key}_ORIG")
        if orig is not None:
            env[key] = orig
        elif key in env:
            parts = [p for p in env[key].split(":") if p and "_MEI" not in p]
            if parts:
                env[key] = ":".join(parts)
            else:
                env.pop(key, None)
    env.pop("PYINSTALLER_RESET_ENVIRONMENT", None)
    if extra:
        env.update(extra)
    return env


def ensure_owned_by_target_user(path: Path, user: UserIdentity) -> None:
    if os.geteuid() != 0 or not path.exists():
        return
    if path.is_symlink():
        os.lchown(path, user.uid, user.gid)
        return
    os.chown(path, user.uid, user.gid)
    if path.is_dir():
        for root, dirs, files in os.walk(path):
            for d in dirs:
                dp = os.path.join(root, d)
                if os.path.islink(dp):
                    os.lchown(dp, user.uid, user.gid)
                else:
                    os.chown(dp, user.uid, user.gid)
            for f in files:
                fp = os.path.join(root, f)
                if os.path.islink(fp):
                    os.lchown(fp, user.uid, user.gid)
                else:
                    os.chown(fp, user.uid, user.gid)


_ATOMIC_SEQ = 0


def atomic_write_json(path: Path, payload: dict[str, Any], user: UserIdentity | None = None, mode: int = 0o644) -> None:
    global _ATOMIC_SEQ
    _ATOMIC_SEQ += 1
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_name = str(path.parent / f".{path.name}.{os.getpid()}.{_ATOMIC_SEQ}.tmp")
    fd = os.open(tmp_name, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2, ensure_ascii=False)
            f.write("\n")
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
    if user is not None:
        ensure_owned_by_target_user(path.parent, user)


def load_state(paths: KBPaths) -> dict[str, Any]:
    state = dict(DEFAULT_STATE)
    state["enabledBundles"] = list(DEFAULT_STATE["enabledBundles"])
    if paths.state_file.is_file():
        try:
            raw = json.loads(paths.state_file.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                state.update(raw)
        except Exception:
            pass
    return state


def save_state(paths: KBPaths, updates: dict[str, Any]) -> dict[str, Any]:
    state = load_state(paths)
    state.update(updates)
    atomic_write_json(paths.state_file, state, paths.user)
    return state


_SESSION_ENV_KEYS = (
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "PIPEWIRE_RUNTIME_DIR",
    "PULSE_RUNTIME_PATH",
)


def _is_owned_real_dir(path: Path, expected_uid: int) -> bool:
    import stat as _stat

    try:
        st = path.lstat()
    except OSError:
        return False
    return bool(_stat.S_ISDIR(st.st_mode) and int(st.st_uid) == int(expected_uid))


def _resolve_user_session_env(user: UserIdentity) -> tuple[dict[str, str], bool]:
    run_dir = Path(f"/run/user/{user.uid}")
    session_env: dict[str, str] = {}
    if _is_owned_real_dir(run_dir, user.uid):
        session_env["XDG_RUNTIME_DIR"] = str(run_dir)
        session_env["PIPEWIRE_RUNTIME_DIR"] = str(run_dir)
        session_env["DBUS_SESSION_BUS_ADDRESS"] = f"unix:path={run_dir}/bus"
        pulse_dir = run_dir / "pulse"
        if _is_owned_real_dir(pulse_dir, user.uid):
            session_env["PULSE_RUNTIME_PATH"] = str(pulse_dir)
        session_env["KB_USER_SESSION_AVAILABLE"] = "1"
        return session_env, True

    if os.geteuid() == user.uid:
        inh_xdg = str(os.environ.get("XDG_RUNTIME_DIR") or "").strip()
        if inh_xdg and _is_owned_real_dir(Path(inh_xdg), user.uid):
            session_env["XDG_RUNTIME_DIR"] = inh_xdg
            session_env["PIPEWIRE_RUNTIME_DIR"] = inh_xdg
            inh_dbus = str(os.environ.get("DBUS_SESSION_BUS_ADDRESS") or "").strip()
            if inh_dbus and (f"/run/user/" not in inh_dbus or f"/run/user/{user.uid}/" in inh_dbus):
                session_env["DBUS_SESSION_BUS_ADDRESS"] = inh_dbus
            elif (Path(inh_xdg) / "bus").exists():
                session_env["DBUS_SESSION_BUS_ADDRESS"] = f"unix:path={inh_xdg}/bus"
            pulse_dir = Path(inh_xdg) / "pulse"
            if _is_owned_real_dir(pulse_dir, user.uid):
                session_env["PULSE_RUNTIME_PATH"] = str(pulse_dir)
            session_env["KB_USER_SESSION_AVAILABLE"] = "1"
            return session_env, True

    session_env["KB_USER_SESSION_AVAILABLE"] = "0"
    return session_env, False


def _prepare_target_user_cmd(
    cmd: list[str],
    user: UserIdentity,
    extra_env: dict[str, str] | None = None,
) -> tuple[list[str], dict[str, str]]:
    session_env, session_ok = _resolve_user_session_env(user)
    user_env = {
        "HOME": str(user.home),
        "USER": user.username,
        "LOGNAME": user.username,
        **session_env,
    }
    if extra_env:
        user_env.update(extra_env)
    env = clean_subprocess_env()
    if not session_ok:
        for k in _SESSION_ENV_KEYS:
            env.pop(k, None)
    env.update(user_env)
    if os.geteuid() == 0 and user.uid != 0:
        unset_args: list[str] = []
        if not session_ok:
            for k in _SESSION_ENV_KEYS:
                if k not in user_env:
                    unset_args.extend(["-u", k])
        env_args = [f"{k}={v}" for k, v in user_env.items()]
        full_cmd = ["runuser", "-u", user.username, "--", "env", *unset_args, *env_args, *cmd]
    else:
        full_cmd = cmd
    return full_cmd, env


async def async_run_as_target_user(
    cmd: list[str],
    user: UserIdentity,
    extra_env: dict[str, str] | None = None,
    timeout: float = 20.0,
) -> tuple[int, str, str]:
    import asyncio

    full_cmd, env = _prepare_target_user_cmd(cmd, user, extra_env)
    proc = await asyncio.create_subprocess_exec(
        *full_cmd,
        env=env,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        out_b, err_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except OSError:
            pass
        await proc.wait()
        return -1, "", "Command timed out"
    return (
        int(proc.returncode or 0),
        out_b.decode("utf-8", errors="replace"),
        err_b.decode("utf-8", errors="replace"),
    )


def run_as_target_user(
    cmd: list[str],
    user: UserIdentity,
    extra_env: dict[str, str] | None = None,
    timeout: float = 120.0,
) -> Any:
    import subprocess

    full_cmd, env = _prepare_target_user_cmd(cmd, user, extra_env)
    return subprocess.run(
        full_cmd,
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


def create_ssl_context() -> Any:
    """Load SteamOS / Linux system CA bundle explicitly inside PyInstaller PluginLoader."""
    import ssl
    for cafile in (
        os.environ.get("SSL_CERT_FILE"),
        "/etc/ssl/certs/ca-certificates.crt",
        "/etc/ca-certificates/extracted/tls-ca-bundle.pem",
        "/etc/pki/tls/certs/ca-bundle.crt",
    ):
        if cafile and os.path.isfile(cafile):
            return ssl.create_default_context(cafile=cafile)
    return ssl.create_default_context()


def build_target_user_subprocess_env(
    paths: KBPaths,
    extra: dict[str, str] | None = None,
) -> tuple[dict[str, str], dict[str, Any]]:
    """Build session-aligned environment & conditional user/group kwargs (only when euid == 0)."""
    session_env, session_ok = _resolve_user_session_env(paths.user)
    user_env: dict[str, str] = {
        "KB_DATA_DIR": str(paths.data_dir),
        "KB_HOME_DIR": str(paths.user.home),
        "KB_IBUS_SOCKET": str(paths.ibus_socket_file),
        "HOME": str(paths.user.home),
        "USER": paths.user.username,
        "LOGNAME": paths.user.username,
        **session_env,
    }
    if extra:
        user_env.update(extra)
    env = clean_subprocess_env()
    if not session_ok:
        for k in _SESSION_ENV_KEYS:
            env.pop(k, None)
    env.update(user_env)
    priv_kwargs: dict[str, Any] = {}
    if os.geteuid() == 0 and paths.user.uid > 0:
        priv_kwargs["user"] = paths.user.uid
        priv_kwargs["group"] = paths.user.gid
    return env, priv_kwargs


INSTALL_DISK_MARGIN_BYTES = 32 * 1024 * 1024


def compute_install_space_needed(
    archive_bytes: int,
    unpacked_bytes: int,
    *,
    archive_already_on_disk: bool = False,
    margin_bytes: int = INSTALL_DISK_MARGIN_BYTES,
) -> int:
    """Unified peak disk space budget shared between pre-download and pre-extraction gates."""
    arch = max(0, int(archive_bytes))
    unpacked = max(0, int(unpacked_bytes))
    margin = max(0, int(margin_bytes))
    return (0 if archive_already_on_disk else arch) + unpacked + margin


def get_available_disk_bytes(target_path: Path | str) -> int | None:
    """Query unprivileged free bytes via `os.statvfs`, walking up parents if `target_path` does not exist yet."""
    cur = Path(target_path)
    while not cur.exists() and cur != cur.parent:
        cur = cur.parent
    if not cur.exists():
        cur = Path(".")
    try:
        st = os.statvfs(cur)
        unit = int(st.f_frsize or st.f_bsize or 4096)
        return int(st.f_bavail) * unit
    except OSError:
        return None


def ensure_disk_space(
    target_path: Path | str,
    required_bytes: int,
    label: str = "install",
    *,
    available_override: int | None = None,
) -> int:
    """Pre-check peak archive + extraction free disk space before downloading or unpacking."""
    import errno

    avail = available_override if available_override is not None else get_available_disk_bytes(target_path)
    req = max(0, int(required_bytes))
    if avail is not None and avail < req:
        req_mib = req / (1024.0 * 1024.0)
        avail_mib = avail / (1024.0 * 1024.0)
        raise OSError(
            errno.ENOSPC,
            f"磁盘可用空间不足（{label} 峰值需要约 {req_mib:.1f} MiB，当前仅剩 {avail_mib:.1f} MiB），请先清理缓存后重试 / "
            f"Insufficient disk space for {label}: requires {req_mib:.1f} MiB peak free space, only {avail_mib:.1f} MiB available",
        )
    return int(avail) if avail is not None else (1 << 60)
