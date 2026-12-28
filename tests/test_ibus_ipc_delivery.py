from __future__ import annotations

import asyncio
import json
from pathlib import Path
import socket
import sys
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
PY_ROOT = ROOT / "py_modules"
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from keyboard_buddy.ibus_ipc import async_send_ibus_command, send_ibus_command
from keyboard_buddy.rpc_host import HostContext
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
            srv.listen(6)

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

                # 4. clear_composition forwarding structured (expected_engine_id, expected_composition_seq, snapshot_only)
                c4, _ = srv.accept()
                received_reqs.append(json.loads(c4.recv(2048).decode("utf-8")))
                c4.sendall(
                    json.dumps(
                        {
                            "ok": True,
                            "skippedSuperseded": True,
                            "engineId": 7,
                            "compositionSeq": 19,
                        }
                    ).encode("utf-8")
                    + b"\n"
                )
                c4.close()

                # 5. swipe_decode_trace preserving staged, applied, swipeToken, engineId, compositionSeq, hadPriorComposition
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
                            "engineId": 3,
                            "compositionSeq": 11,
                            "hadPriorComposition": True,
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

            r_clear = asyncio.run(
                ibus_clear_composition(
                    fake_host,
                    {"expectedEngineId": 7, "expectedCompositionSeq": 19, "expectedToken": "fu wu"},
                )
            )
            self.assertTrue(r_clear["ok"])
            self.assertTrue(r_clear["skippedSuperseded"])
            self.assertEqual(received_reqs[3].get("expected_engine_id"), 7)
            self.assertEqual(received_reqs[3].get("expected_composition_seq"), 19)
            self.assertEqual(received_reqs[3].get("expected_token"), "fu wu")

            r_swipe = asyncio.run(
                swipe_decode_trace(fake_host, "en", {"phase": "apply", "points": {}}, [])
            )
            self.assertTrue(r_swipe["ok"])
            self.assertTrue(r_swipe["committed"])
            self.assertTrue(r_swipe["staged"])
            self.assertTrue(r_swipe["applied"])
            self.assertEqual(r_swipe["swipeToken"], 42)
            self.assertEqual(r_swipe["engineId"], 3)
            self.assertEqual(r_swipe["compositionSeq"], 11)
            self.assertTrue(r_swipe["hadPriorComposition"])
            th.join(timeout=1.0)

    def test_real_host_context_never_resends_side_effecting_unknown_after_send_nor_unlinks_live_socket(self) -> None:
        """[P1-1] Real HostContext.call_core_ipc MUST NOT resend side-effecting IPCs on read timeout
        and MUST NOT unlink ibus.sock while the daemon is still alive!"""
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "data"
            data_dir.mkdir(parents=True, exist_ok=True)

            async def _ensure_ok(_paths) -> bool:
                return True

            host = HostContext(plugin_dir=ROOT, data_dir_override=data_dir, ensure_daemon_hook=_ensure_ok)
            paths = host.paths()
            sock_path = paths.ibus_socket_file
            sock_path.parent.mkdir(parents=True, exist_ok=True)

            srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            srv.bind(str(sock_path))
            srv.listen(8)

            received: list[dict] = []

            def _handle_delayed_close(conn: socket.socket) -> None:
                time.sleep(0.22)
                conn.close()

            def serve_live_daemon() -> None:
                # 1st connection: decode_swipe(phase="apply") hangs past client timeout (0.08s), simulating slow Rime/DBus
                c1, _ = srv.accept()
                received.append(json.loads(c1.recv(4096).decode("utf-8")))
                threading.Thread(target=_handle_delayed_close, args=(c1,), daemon=True).start()

                # 2nd connection: commit_text hangs past client timeout (0.08s)
                c2, _ = srv.accept()
                received.append(json.loads(c2.recv(4096).decode("utf-8")))
                threading.Thread(target=_handle_delayed_close, args=(c2,), daemon=True).start()

                # 3rd connection: read-only decode_swipe(phase="decode_only") hangs once, then succeeds on safe retry!
                c3, _ = srv.accept()
                received.append(json.loads(c3.recv(4096).decode("utf-8")))
                threading.Thread(target=_handle_delayed_close, args=(c3,), daemon=True).start()

                c4, _ = srv.accept()
                received.append(json.loads(c4.recv(4096).decode("utf-8")))
                c4.sendall(
                    json.dumps({"ok": True, "word": "safe", "candidates": ["safe"], "applied": False}).encode("utf-8")
                    + b"\n"
                )
                c4.close()
                srv.close()

            th = threading.Thread(target=serve_live_daemon, daemon=True)
            th.start()

            # A. Side-effecting decode_swipe(phase="apply") -> sent ONCE, never retried, ibus.sock stays intact!
            apply_payload = {
                "action": "decode_swipe",
                "language": "en",
                "keys": [],
                "trace": {"phase": "apply", "requestId": "req-once", "points": {}},
            }
            res_apply = asyncio.run(host.call_core_ipc(paths, apply_payload, timeout=0.08))
            self.assertFalse(res_apply["ok"])
            self.assertEqual(res_apply["delivery"], "unknown_after_send")
            self.assertTrue(sock_path.exists(), "Live daemon ibus.sock MUST NOT be unlinked on read timeout!")
            self.assertEqual(len(received), 1, "decode_swipe(apply) MUST NOT be resent after unknown_after_send!")

            # B. Side-effecting commit_text -> sent ONCE, never retried, ibus.sock stays intact!
            commit_payload = {"action": "commit_text", "text": ":"}
            res_commit = asyncio.run(host.call_core_ipc(paths, commit_payload, timeout=0.08))
            self.assertFalse(res_commit["ok"])
            self.assertEqual(res_commit["delivery"], "unknown_after_send")
            self.assertTrue(sock_path.exists(), "Live daemon ibus.sock MUST NOT be unlinked on commit_text timeout!")
            self.assertEqual(len(received), 2, "commit_text MUST NOT be resent after unknown_after_send!")

            # C. Read-only decode_swipe(phase="decode_only") -> safe to retry and succeeds on retry, ibus.sock intact!
            readonly_payload = {
                "action": "decode_swipe",
                "language": "en",
                "keys": [],
                "trace": {"phase": "decode_only", "requestId": "req-ro", "points": {}},
            }
            res_ro = asyncio.run(host.call_core_ipc(paths, readonly_payload, timeout=0.08))
            self.assertTrue(res_ro["ok"])
            self.assertEqual(res_ro["word"], "safe")
            self.assertTrue(sock_path.exists())
            self.assertEqual(len(received), 4)

            th.join(timeout=1.5)


if __name__ == "__main__":
    unittest.main()
