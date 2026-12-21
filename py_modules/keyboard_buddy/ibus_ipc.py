"""Small, local JSON-lines control channel for the Keyboard Buddy IBus engine."""
from __future__ import annotations

import json
import os
from pathlib import Path
import select
import socket
import stat
import threading
from typing import Any, Callable


MAX_MESSAGE_BYTES = 256 * 1024
_BACKLOG = 8
Handler = Callable[[dict[str, Any]], dict[str, Any]]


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
        self._thread: threading.Thread | None = None
        self._stop_event: threading.Event | None = None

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

    def start_threaded(self, handler_fn: Handler) -> threading.Thread:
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
    """Send one command, returning a structured error when the service is unavailable."""
    try:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(body) > MAX_MESSAGE_BYTES:
            return {"ok": False, "error": "IPC request exceeds 256 KiB"}
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
            conn.settimeout(timeout)
            conn.connect(str(socket_path))
            conn.sendall(body + b"\n")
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
                        return {"ok": False, "error": "IPC response exceeds 256 KiB"}
                    value = json.loads(line.decode("utf-8"))
                    if isinstance(value, dict):
                        return value
                    return {"ok": False, "error": "IPC response must be an object"}
            return {"ok": False, "error": "IPC response was incomplete"}
    except OSError as exc:
        return {"ok": False, "transportError": True, "error": str(exc) or exc.__class__.__name__}
    except Exception as exc:
        return {"ok": False, "error": str(exc) or exc.__class__.__name__}


def is_ibus_socket_ready(socket_path: Path | str) -> bool:
    try:
        path = Path(socket_path)
        return path.exists() and stat.S_ISSOCK(path.stat().st_mode)
    except OSError:
        return False
