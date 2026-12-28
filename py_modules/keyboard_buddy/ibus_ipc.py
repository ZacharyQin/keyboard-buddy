"""Small, local JSON-lines control channel for the Keyboard Buddy IBus engine."""
from __future__ import annotations

import errno
import json
import os
from pathlib import Path
import socket
import stat
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Callable
    Handler = Callable[[dict[str, Any]], dict[str, Any]]


PROTOCOL_VERSION = 2
MAX_MESSAGE_BYTES = 256 * 1024
_BACKLOG = 8
_BINARY_FP_CACHE: dict[tuple[int, int, int, int], str] = {}


def compute_binary_fingerprint(binary_path: Path | str) -> str:
    """Compute `<size>:<crc32_hex8>` matching Rust `current_binary_identity()` without importing `hashlib`."""
    import zlib

    try:
        p = Path(binary_path)
        st = p.stat()
        if not stat.S_ISREG(st.st_mode):
            return ""
        cache_key = (int(st.st_dev), int(st.st_ino), int(st.st_mtime_ns), int(st.st_size))
        cached = _BINARY_FP_CACHE.get(cache_key)
        if cached is not None:
            return cached
        crc = 0
        with p.open("rb") as fh:
            while True:
                chunk = fh.read(256 * 1024)
                if not chunk:
                    break
                crc = zlib.crc32(chunk, crc)
        fp = f"{st.st_size}:{crc & 0xFFFFFFFF:08x}"
        if len(_BINARY_FP_CACHE) >= 8:
            _BINARY_FP_CACHE.clear()
        _BINARY_FP_CACHE[cache_key] = fp
        return fp
    except OSError:
        return ""


class IbusControlServer:
    """A non-blocking Unix stream socket serving one JSON request per connection."""

    def __init__(self, socket_path: Path | str):
        self.socket_path = Path(socket_path)
        self.socket_path.parent.mkdir(parents=True, exist_ok=True)
        os.chmod(self.socket_path.parent, 0o700)
        try:
            if self.socket_path.is_socket() or self.socket_path.exists():
                self.socket_path.unlink()
        except FileNotFoundError:
            pass

        self._socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self._socket.setblocking(False)
        try:
            self._socket.bind(str(self.socket_path))
            os.chmod(self.socket_path, 0o600)
            self._socket.listen(_BACKLOG)
        except Exception:
            self._socket.close()
            try:
                self.socket_path.unlink()
            except FileNotFoundError:
                pass
            raise
        self._thread: Any = None
        self._stop_event: Any = None

    def fileno(self) -> int:
        return self._socket.fileno()

    @staticmethod
    def _read_request(conn: socket.socket) -> bytes:
        data = bytearray()
        while len(data) <= MAX_MESSAGE_BYTES:
            chunk = conn.recv(min(4096, MAX_MESSAGE_BYTES + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
            newline = data.find(b"\n")
            if newline >= 0:
                if newline > MAX_MESSAGE_BYTES:
                    raise ValueError("IPC request exceeds 256 KiB")
                return bytes(data[:newline])
            if len(data) > MAX_MESSAGE_BYTES:
                raise ValueError("IPC request exceeds 256 KiB")
        if len(data) > MAX_MESSAGE_BYTES:
            raise ValueError("IPC request exceeds 256 KiB")
        return bytes(data)

    @staticmethod
    def _response(payload: dict[str, Any]) -> bytes:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(body) > MAX_MESSAGE_BYTES:
            return b'{"ok":false,"error":"IPC response exceeds 256 KiB"}\n'
        return body + b"\n"

    def accept_and_handle_once(self, handler_fn: Handler) -> bool:
        """Handle one pending client and return whether the listener remains usable."""
        try:
            conn, _ = self._socket.accept()
        except BlockingIOError:
            return True
        except OSError:
            return False
        try:
            conn.settimeout(4.5)
            try:
                raw = self._read_request(conn)
                if not raw:
                    raise ValueError("empty IPC request")
                request = json.loads(raw.decode("utf-8"))
                if not isinstance(request, dict):
                    raise ValueError("IPC request must be an object")
                result = handler_fn(request)
                if not isinstance(result, dict):
                    result = {"ok": False, "error": "IPC handler returned a non-object"}
            except Exception as exc:
                result = {"ok": False, "error": str(exc) or exc.__class__.__name__}
            try:
                conn.sendall(self._response(result))
            except OSError:
                pass
        finally:
            conn.close()
        return True

    def start_threaded(self, handler_fn: Handler) -> Any:
        import select
        import threading
        if self._thread and self._thread.is_alive():
            return self._thread
        stop_event = threading.Event()
        self._stop_event = stop_event

        def serve() -> None:
            while not stop_event.is_set() and self.fileno() >= 0:
                try:
                    readable, _, _ = select.select([self._socket], [], [], 0.1)
                except (OSError, ValueError):
                    break
                if readable:
                    self.accept_and_handle_once(handler_fn)

        self._thread = threading.Thread(target=serve, name="keyboard-buddy-ibus-ipc", daemon=True)
        self._thread.start()
        return self._thread

    def stop(self) -> None:
        import threading
        if self._stop_event is not None:
            self._stop_event.set()
        self.close()
        if self._thread and self._thread is not threading.current_thread():
            self._thread.join(timeout=1.0)
        self._thread = None

    def close(self) -> None:
        sock = self._socket
        if sock.fileno() >= 0:
            sock.close()
        try:
            self.socket_path.unlink()
        except FileNotFoundError:
            pass
        except OSError:
            pass


def send_ibus_command(socket_path: Path | str, payload: dict[str, Any], timeout: float = 4.5) -> dict[str, Any]:
    """Send one command, returning structured transport diagnostics and pre/post-send delivery classification."""
    phase = "connect"
    connected = False
    request_sent = False
    try:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(body) > MAX_MESSAGE_BYTES:
            return {"ok": False, "delivery": "not_executed", "error": "IPC request exceeds 256 KiB"}
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
            conn.settimeout(timeout)
            conn.connect(str(socket_path))
            connected = True
            phase = "write"
            request_sent = True
            conn.sendall(body + b"\n")
            phase = "read"
            response = bytearray()
            while len(response) <= MAX_MESSAGE_BYTES:
                chunk = conn.recv(min(4096, MAX_MESSAGE_BYTES + 1 - len(response)))
                if not chunk:
                    break
                response.extend(chunk)
                newline = response.find(b"\n")
                if newline >= 0:
                    line = bytes(response[:newline])
                    if len(line) > MAX_MESSAGE_BYTES:
                        return {"ok": False, "delivery": "unknown_after_send", "error": "IPC response exceeds 256 KiB"}
                    value = json.loads(line.decode("utf-8"))
                    if isinstance(value, dict):
                        return value
                    return {"ok": False, "delivery": "unknown_after_send", "error": "IPC response must be an object"}
            return {
                "ok": False,
                "transportError": True,
                "timedOut": False,
                "connected": True,
                "phase": "read",
                "eof": True,
                "errno": None,
                "delivery": "unknown_after_send",
                "error": "IPC response was incomplete",
            }
    except OSError as exc:
        return {
            "ok": False,
            "transportError": True,
            "timedOut": isinstance(exc, (TimeoutError, socket.timeout)),
            "connected": connected,
            "phase": phase,
            "errno": getattr(exc, "errno", None),
            "delivery": "unknown_after_send" if request_sent else "not_executed",
            "error": str(exc) or exc.__class__.__name__,
        }
    except Exception as exc:
        return {
            "ok": False,
            "delivery": "unknown_after_send" if request_sent else "not_executed",
            "error": str(exc) or exc.__class__.__name__,
        }


def socket_inode_identity(socket_path: Path | str) -> tuple[int, int] | None:
    try:
        st = Path(socket_path).lstat()
        if stat.S_ISSOCK(st.st_mode):
            return (int(st.st_dev), int(st.st_ino))
        return None
    except OSError:
        return None


def is_ibus_socket_file(socket_path: Path | str) -> bool:
    return socket_inode_identity(socket_path) is not None


def is_ibus_socket_ready(
    socket_path: Path | str,
    *,
    timeout: float = 0.35,
    expected_version: str | None = None,
    expected_fingerprint: str | None = None,
    expected_protocol: int | None = None,
) -> bool:
    """Perform a live `{"action": "ping"}` handshake (not merely `S_ISSOCK`!) and optionally verify version/build."""
    if not is_ibus_socket_file(socket_path):
        return False
    reply = send_ibus_command(socket_path, {"action": "ping"}, timeout=timeout)
    if reply.get("ok") is not True:
        return False
    if expected_version is not None or expected_fingerprint is not None or expected_protocol is not None:
        backend_tag = str(reply.get("backend") or "")
        ver_str = str(reply.get("version") or "")
        if backend_tag not in ("rust", "python") and not (
            ver_str and ("ibusMode" in reply or "protocolVersion" in reply or "buildFingerprint" in reply)
        ):
            return False
    if expected_version is not None and str(reply.get("version") or "") != expected_version:
        return False
    proto_req = expected_protocol if expected_protocol is not None else (PROTOCOL_VERSION if expected_fingerprint is not None else None)
    if proto_req is not None:
        raw_proto = reply.get("protocolVersion")
        proto = int(raw_proto) if isinstance(raw_proto, int) else 0
        if proto != proto_req:
            return False
    if expected_fingerprint is not None:
        fp = str(reply.get("buildFingerprint") or "")
        if not expected_fingerprint or not fp or fp != expected_fingerprint:
            return False
    return True


async def async_send_ibus_command(
    socket_path: Path | str,
    payload: dict[str, Any],
    timeout: float = 4.5,
) -> dict[str, Any]:
    """Pure single-threaded asyncio Unix domain socket RPC (zero ThreadPoolExecutor)."""
    import asyncio

    writer: asyncio.StreamWriter | None = None
    phase = "connect"
    connected = False
    request_sent = False
    try:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(body) > MAX_MESSAGE_BYTES:
            return {"ok": False, "delivery": "not_executed", "error": "IPC request exceeds 256 KiB"}
        reader, writer = await asyncio.wait_for(
            asyncio.open_unix_connection(str(socket_path), limit=MAX_MESSAGE_BYTES + 64),
            timeout=timeout,
        )
        connected = True
        phase = "write"
        request_sent = True
        writer.write(body + b"\n")
        await asyncio.wait_for(writer.drain(), timeout=timeout)
        phase = "read"
        line = await asyncio.wait_for(reader.readline(), timeout=timeout)
        if not line:
            return {
                "ok": False,
                "transportError": True,
                "timedOut": False,
                "connected": True,
                "phase": "read",
                "eof": True,
                "errno": None,
                "delivery": "unknown_after_send",
                "error": "IPC response was incomplete",
            }
        if len(line) > MAX_MESSAGE_BYTES + 1:
            return {"ok": False, "delivery": "unknown_after_send", "error": "IPC response exceeds 256 KiB"}
        value = json.loads(line.decode("utf-8"))
        if isinstance(value, dict):
            return value
        return {"ok": False, "delivery": "unknown_after_send", "error": "IPC response must be an object"}
    except (OSError, asyncio.TimeoutError) as exc:
        return {
            "ok": False,
            "transportError": True,
            "timedOut": isinstance(exc, (TimeoutError, socket.timeout, asyncio.TimeoutError)),
            "connected": connected,
            "phase": phase,
            "errno": getattr(exc, "errno", None),
            "delivery": "unknown_after_send" if request_sent else "not_executed",
            "error": str(exc) or exc.__class__.__name__,
        }
    except Exception as exc:
        return {
            "ok": False,
            "delivery": "unknown_after_send" if request_sent else "not_executed",
            "error": str(exc) or exc.__class__.__name__,
        }
    finally:
        if writer is not None:
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:
                pass


async def async_probe_core_daemon(
    socket_path: Path | str,
    *,
    timeout: float = 0.45,
    expected_version: str | None = None,
    expected_fingerprint: str | None = None,
    expected_protocol: int | None = None,
) -> dict[str, Any]:
    """Non-blocking asyncio `ping` handshake distinguishing ready, mismatch, busy_timeout, dead_socket, and missing."""
    path_obj = Path(socket_path)
    inode = socket_inode_identity(path_obj)
    if inode is None:
        raw_exists = False
        try:
            path_obj.lstat()
            raw_exists = True
        except OSError:
            raw_exists = False
        return {
            "status": "non_socket" if raw_exists else "missing",
            "socketExists": raw_exists,
            "socketInode": None,
            "alive": False,
            "busyTimeout": False,
            "inSync": False,
            "ibusMode": False,
            "ibusConnected": False,
            "version": "",
            "protocolVersion": 0,
            "buildFingerprint": "",
            "binarySize": 0,
            "ping": {},
        }

    reply = await async_send_ibus_command(path_obj, {"action": "ping"}, timeout=timeout)
    ver = str(reply.get("version") or "")
    fp = str(reply.get("buildFingerprint") or "")
    backend_tag = str(reply.get("backend") or "")
    raw_proto = reply.get("protocolVersion")
    proto = int(raw_proto) if isinstance(raw_proto, int) else 0
    # H-01: Positively confirm the peer is a Keyboard Buddy daemon (never classify {"ok": false}
    # or an arbitrary foreign JSON responder as "mismatch" eligible for `shutdown`!).
    has_kb_signature = bool(
        reply.get("ok") is True
        and (
            backend_tag in ("rust", "python")
            or (bool(ver) and ("ibusMode" in reply or "protocolVersion" in reply or "buildFingerprint" in reply))
        )
    )
    alive = has_kb_signature

    if has_kb_signature:
        ver_ok = (expected_version is None) or (ver == expected_version)
        proto_req = (
            expected_protocol
            if expected_protocol is not None
            else (PROTOCOL_VERSION if expected_fingerprint is not None else None)
        )
        proto_ok = (proto_req is None) or (proto == proto_req)
        fp_ok = (expected_fingerprint is None) or (
            bool(expected_fingerprint) and bool(fp) and (fp == expected_fingerprint)
        )
        in_sync = bool(ver_ok and proto_ok and fp_ok)
        status = "ready" if in_sync else "mismatch"
        busy_timeout = False
    else:
        in_sync = False
        err_no = reply.get("errno")
        if err_no == errno.ENOENT:
            status = "missing"
            busy_timeout = False
        elif err_no == errno.ECONNREFUSED:
            status = "dead_socket"
            busy_timeout = False
        elif reply.get("timedOut") or reply.get("transportError"):
            status = "busy_timeout"
            busy_timeout = True
        else:
            status = "invalid_response"
            busy_timeout = False

    return {
        "status": status,
        "socketExists": status != "missing",
        "socketInode": inode if status != "missing" else None,
        "alive": alive,
        "confirmedKbDaemon": has_kb_signature,
        "busyTimeout": busy_timeout,
        "inSync": in_sync,
        "ibusMode": bool(reply.get("ibusMode", False)),
        "ibusConnected": bool(reply.get("ibusConnected", False)),
        "version": ver,
        "protocolVersion": proto,
        "buildFingerprint": fp,
        "binarySize": int(reply.get("binarySize") or 0),
        "ping": reply,
    }
