from __future__ import annotations

import asyncio
import json
from pathlib import Path
import socket
import tempfile
import threading
import unittest

from types import SimpleNamespace
from py_modules.keyboard_buddy.ibus_ipc import async_send_ibus_command, send_ibus_command
from py_modules.keyboard_buddy.rpc_swipe import ibus_commit_text


class TestIbusIpcDeliveryClassification(unittest.TestCase):
    def test_missing_socket_reports_not_executed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "missing.sock"
            sync_res = send_ibus_command(missing, {"action": "commit_text", "text": ":"})
            self.assertFalse(sync_res["ok"])
            self.assertEqual(sync_res["delivery"], "not_executed")

            async_res = asyncio.run(async_send_ibus_command(missing, {"action": "commit_text", "text": ":"}))
            self.assertFalse(async_res["ok"])
            self.assertEqual(async_res["delivery"], "not_executed")

    def test_post_send_timeout_or_eof_reports_unknown_after_send(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            sock_path = Path(tmp) / "hang.sock"
            srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            srv.bind(str(sock_path))
            srv.listen(2)

            def serve_eof_and_hang() -> None:
                # 1st connection: read request bytes then close immediately without reply (EOF after send)
                c1, _ = srv.accept()
                _ = c1.recv(1024)
                c1.close()
                # 2nd connection: read request bytes then sleep past client timeout
                c2, _ = srv.accept()
                _ = c2.recv(1024)
                import time
                time.sleep(0.25)
                c2.close()
                srv.close()

            th = threading.Thread(target=serve_eof_and_hang, daemon=True)
            th.start()

            eof_res = send_ibus_command(sock_path, {"action": "commit_text", "text": "/"}, timeout=0.5)
            self.assertFalse(eof_res["ok"])
            self.assertEqual(eof_res["delivery"], "unknown_after_send")

            timeout_res = asyncio.run(
                async_send_ibus_command(sock_path, {"action": "commit_text", "text": "/"}, timeout=0.08)
            )
            self.assertFalse(timeout_res["ok"])
            self.assertEqual(timeout_res["delivery"], "unknown_after_send")
            th.join(timeout=1.0)

    def test_explicit_server_reply_classifies_committed_vs_not_executed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            sock_path = Path(tmp) / "reply.sock"
            srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            srv.bind(str(sock_path))
            srv.listen(2)

            def serve_replies() -> None:
                c1, _ = srv.accept()
                _ = c1.recv(1024)
                c1.sendall(json.dumps({"ok": False, "error": "No active engine"}).encode("utf-8") + b"\n")
                c1.close()

                c2, _ = srv.accept()
                _ = c2.recv(1024)
                c2.sendall(json.dumps({"ok": True}).encode("utf-8") + b"\n")
                c2.close()
                srv.close()

            th = threading.Thread(target=serve_replies, daemon=True)
            th.start()

            fake_host = SimpleNamespace(paths=lambda: SimpleNamespace(ibus_socket_file=sock_path))
            r_reject = asyncio.run(ibus_commit_text(fake_host, "@"))
            self.assertFalse(r_reject["ok"])
            self.assertEqual(r_reject["delivery"], "not_executed")

            r_ok = asyncio.run(ibus_commit_text(fake_host, "@"))
            self.assertTrue(r_ok["ok"])
            self.assertEqual(r_ok["delivery"], "committed")
            th.join(timeout=1.0)


if __name__ == "__main__":
    unittest.main()
