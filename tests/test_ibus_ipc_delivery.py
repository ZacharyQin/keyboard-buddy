from __future__ import annotations

import asyncio
import json
from pathlib import Path
import socket
import sys
import tempfile
import threading
import unittest
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
PY_ROOT = ROOT / "py_modules"
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from keyboard_buddy.ibus_ipc import async_send_ibus_command, send_ibus_command
from keyboard_buddy.rpc_swipe import _classify_ibus_delivery, ibus_clear_composition, ibus_commit_text, swipe_decode_trace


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
                c1, _ = srv.accept()
                _ = c1.recv(1024)
                c1.close()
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

    def test_fail_closed_delivery_classification_and_swipe_staged_fields(self) -> None:
        # Unannotated or unrecognized failure dicts MUST fail-closed to unknown_after_send!
        self.assertEqual(_classify_ibus_delivery({"ok": False, "error": "Unexpected daemon error"}, False), "unknown_after_send")
        self.assertEqual(_classify_ibus_delivery({"ok": False, "delivery": "bogus_status"}, False), "unknown_after_send")
        self.assertEqual(_classify_ibus_delivery({"ok": False, "delivery": "not_executed"}, False), "not_executed")
        self.assertEqual(_classify_ibus_delivery({"ok": True}, True), "committed")

        with tempfile.TemporaryDirectory() as tmp:
            sock_path = Path(tmp) / "reply.sock"
            srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            srv.bind(str(sock_path))
            srv.listen(5)

            received_reqs = []

            def serve_replies() -> None:
                # 1. Explicit pre-commit rejection with delivery="not_executed"
                c1, _ = srv.accept()
                received_reqs.append(json.loads(c1.recv(2048).decode("utf-8")))
                c1.sendall(
                    json.dumps({"ok": False, "delivery": "not_executed", "error": "No active engine"}).encode("utf-8")
                    + b"\n"
                )
                c1.close()

                # 2. Unannotated daemon error WITHOUT delivery -> must classify as unknown_after_send!
                c2, _ = srv.accept()
                received_reqs.append(json.loads(c2.recv(2048).decode("utf-8")))
                c2.sendall(json.dumps({"ok": False, "error": "Mid-dbus failure"}).encode("utf-8") + b"\n")
                c2.close()

                # 3. Successful commit
                c3, _ = srv.accept()
                received_reqs.append(json.loads(c3.recv(2048).decode("utf-8")))
                c3.sendall(json.dumps({"ok": True, "delivery": "committed"}).encode("utf-8") + b"\n")
                c3.close()

                # 4. clear_composition forwarding expected_token
                c4, _ = srv.accept()
                received_reqs.append(json.loads(c4.recv(2048).decode("utf-8")))
                c4.sendall(json.dumps({"ok": True, "skippedSuperseded": True}).encode("utf-8") + b"\n")
                c4.close()

                # 5. swipe_decode_trace preserving staged, applied, swipeToken
                c5, _ = srv.accept()
                received_reqs.append(json.loads(c5.recv(2048).decode("utf-8")))
                c5.sendall(
                    json.dumps(
                        {
                            "ok": True,
                            "language": "en",
                            "word": "steam",
                            "candidates": ["steam"],
                            "committed": True,
                            "staged": True,
                            "applied": True,
                            "swipeToken": 42,
                        }
                    ).encode("utf-8")
                    + b"\n"
                )
                c5.close()
                srv.close()

            th = threading.Thread(target=serve_replies, daemon=True)
            th.start()

            async def _fake_call_core_ipc(paths, payload):
                return await async_send_ibus_command(paths.ibus_socket_file, payload)

            fake_host = SimpleNamespace(
                paths=lambda: SimpleNamespace(ibus_socket_file=sock_path),
                call_core_ipc=_fake_call_core_ipc,
            )
            r_reject = asyncio.run(ibus_commit_text(fake_host, "@"))
            self.assertFalse(r_reject["ok"])
            self.assertEqual(r_reject["delivery"], "not_executed")

            r_unannotated = asyncio.run(ibus_commit_text(fake_host, "@"))
            self.assertFalse(r_unannotated["ok"])
            self.assertEqual(r_unannotated["delivery"], "unknown_after_send")

            r_ok = asyncio.run(ibus_commit_text(fake_host, "@"))
            self.assertTrue(r_ok["ok"])
            self.assertEqual(r_ok["delivery"], "committed")

            r_clear = asyncio.run(ibus_clear_composition(fake_host, "fu wu"))
            self.assertTrue(r_clear["ok"])
            self.assertTrue(r_clear["skippedSuperseded"])
            self.assertEqual(received_reqs[3].get("expected_token"), "fu wu")

            r_swipe = asyncio.run(
                swipe_decode_trace(fake_host, "en", {"phase": "apply", "points": {}}, [])
            )
            self.assertTrue(r_swipe["ok"])
            self.assertTrue(r_swipe["committed"])
            self.assertTrue(r_swipe["staged"])
            self.assertTrue(r_swipe["applied"])
            self.assertEqual(r_swipe["swipeToken"], 42)
            th.join(timeout=1.0)


if __name__ == "__main__":
    unittest.main()
