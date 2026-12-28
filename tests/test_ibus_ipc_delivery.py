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
        """[P1-1 & P1-02] Real HostContext.call_core_ipc MUST NOT resend on read timeout (`unknown_after_send`),
        MUST NOT unlink ibus.sock while the daemon is still alive, and ONLY retries whitelisted idempotent read-only
        payloads when pre-connect `not_executed` (`ECONNREFUSED`/`ENOENT`, `not timedOut`) is confirmed!"""
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "data"
            data_dir.mkdir(parents=True, exist_ok=True)

            respawn_ready = threading.Event()
            received: list[dict] = []
            respawn_srv_box: list[socket.socket] = []

            async def _ensure_ok(paths_arg) -> bool:
                if respawn_ready.is_set() and not respawn_srv_box:
                    sp = paths_arg.ibus_socket_file
                    sp.unlink(missing_ok=True)
                    rs = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                    rs.bind(str(sp))
                    rs.listen(4)
                    respawn_srv_box.append(rs)

                    def _serve_restarted() -> None:
                        conn, _ = rs.accept()
                        received.append(json.loads(conn.recv(4096).decode("utf-8")))
                        conn.sendall(
                            json.dumps({"ok": True, "word": "safe", "candidates": ["safe"], "applied": False}).encode(
                                "utf-8"
                            )
                            + b"\n"
                        )
                        conn.close()
                        rs.close()

                    threading.Thread(target=_serve_restarted, daemon=True).start()
                return True

            host = HostContext(plugin_dir=ROOT, data_dir_override=data_dir, ensure_daemon_hook=_ensure_ok)
            paths = host.paths()
            sock_path = paths.ibus_socket_file
            sock_path.parent.mkdir(parents=True, exist_ok=True)

            srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            srv.bind(str(sock_path))
            srv.listen(8)

            def _handle_delayed_close(conn: socket.socket) -> None:
                time.sleep(0.22)
                conn.close()

            def serve_live_daemon() -> None:
                # 1st connection: decode_swipe(phase="apply") hangs past client timeout (0.08s)
                c1, _ = srv.accept()
                received.append(json.loads(c1.recv(4096).decode("utf-8")))
                threading.Thread(target=_handle_delayed_close, args=(c1,), daemon=True).start()

                # 2nd connection: commit_text hangs past client timeout (0.08s)
                c2, _ = srv.accept()
                received.append(json.loads(c2.recv(4096).decode("utf-8")))
                threading.Thread(target=_handle_delayed_close, args=(c2,), daemon=True).start()

                # 3rd connection: even read-only decode_swipe(phase="decode_only") timing out after send
                # MUST NOT hammer a live hung socket with retries or unlink ibus.sock!
                c3, _ = srv.accept()
                received.append(json.loads(c3.recv(4096).decode("utf-8")))
                threading.Thread(target=_handle_delayed_close, args=(c3,), daemon=True).start()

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

            # C1. Read-only decode_swipe(phase="decode_only") timing out post-connect -> NO retry against hung daemon!
            readonly_payload = {
                "action": "decode_swipe",
                "language": "en",
                "keys": [],
                "trace": {"phase": "decode_only", "requestId": "req-ro", "points": {}},
            }
            res_ro_to = asyncio.run(host.call_core_ipc(paths, readonly_payload, timeout=0.08))
            self.assertFalse(res_ro_to["ok"])
            self.assertEqual(res_ro_to["delivery"], "unknown_after_send")
            self.assertTrue(sock_path.exists())
            self.assertEqual(len(received), 3)
            th.join(timeout=1.5)

            # C2. Daemon exits leaving dead socket (pre-connect ECONNREFUSED -> delivery="not_executed", timedOut=False):
            #     whitelisted read-only decode_swipe(phase="decode_only") cleans dead socket, respawns, and succeeds!
            srv.close()
            respawn_ready.set()
            res_ro_ok = asyncio.run(host.call_core_ipc(paths, readonly_payload, timeout=0.5))
            self.assertTrue(res_ro_ok["ok"])
            self.assertEqual(res_ro_ok["word"], "safe")
            self.assertEqual(len(received), 4)

    def test_p1_02_fail_closed_retry_whitelist_blocks_writes_unknown_actions_and_missing_delivery(self) -> None:
        """[P1-02] Verify that:
        1) Side-effecting write commands (`voice_start`, `voice_stop`, `commit_text`, `decode_swipe(apply)`)
           NEVER auto-retry in `call_core_ipc` even when pre-connect `delivery == 'not_executed'`!
        2) Unknown/unlisted actions NEVER auto-retry even when `delivery == 'not_executed'`!
        3) Transport errors missing `delivery` and `connected` metadata default fail-closed to
           `'unknown_after_send'` and NEVER auto-retry even for whitelisted read-only actions!
        4) Whitelisted `clear_composition(snapshot_only=True)` and `decode_swipe(phase='fence')` DO retry
           on confirmed pre-connect `delivery == 'not_executed'` (non-timeout)."""
        from unittest.mock import AsyncMock, patch

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "data"
            data_dir.mkdir(parents=True, exist_ok=True)
            ensure_calls = 0

            async def _track_ensure(_paths) -> bool:
                nonlocal ensure_calls
                ensure_calls += 1
                return True

            host = HostContext(plugin_dir=ROOT, data_dir_override=data_dir, ensure_daemon_hook=_track_ensure)
            paths = host.paths()

            # Direct unit check on fail-closed classifier
            self.assertEqual(
                host._classify_ipc_transport_delivery({"ok": False, "transportError": True}),
                "unknown_after_send",
            )
            self.assertEqual(
                host._classify_ipc_transport_delivery(
                    {"ok": False, "transportError": True, "connected": None, "errno": 111}
                ),
                "unknown_after_send",
            )
            self.assertEqual(
                host._classify_ipc_transport_delivery(
                    {"ok": False, "transportError": True, "delivery": "not_executed", "timedOut": True}
                ),
                "unknown_after_send",
            )
            self.assertEqual(
                host._classify_ipc_transport_delivery(
                    {"ok": False, "transportError": True, "delivery": "not_executed", "timedOut": False}
                ),
                "not_executed",
            )

            # 1) Write operations & 2) Unknown action failing pre-connect (`not_executed`) -> ZERO retries!
            non_retryable_payloads = [
                {"action": "voice_start", "source": "osk"},
                {"action": "voice_stop"},
                {"action": "commit_text", "text": ";"},
                {"action": "clear_composition", "expected_token": "ni"},
                {"action": "clear_composition", "snapshot_only": "false"},
                {"action": "clear_composition", "snapshot_only": 1},
                {"action": "status "},
                {"action": "ping "},
                {"action": "lan_input_status "},
                {"action": "decode_swipe", "language": "en", "trace": {"phase": "apply"}},
                {"action": "decode_swipe", "language": "en", "trace": {"phase": "decode_only "}},
                {"action": "decode_swipe", "language": "en", "trace": {"phase": "apply"}, "stage": "decode_only"},
                {"action": "diag_share_start", "locale": "zh-cn"},
                {"action": "unknown_unlisted_action", "foo": 1},
            ]
            for bad_payload in non_retryable_payloads:
                ensure_calls = 0
                send_mock = AsyncMock(
                    return_value={
                        "ok": False,
                        "transportError": True,
                        "timedOut": False,
                        "connected": False,
                        "errno": 111,
                        "delivery": "not_executed",
                        "error": "Connection refused",
                    }
                )
                with patch("keyboard_buddy.rpc_host.async_send_ibus_command", new=send_mock):
                    res = asyncio.run(host.call_core_ipc(paths, bad_payload, timeout=0.3))
                self.assertFalse(res["ok"])
                self.assertEqual(
                    send_mock.await_count,
                    1,
                    f"Side-effecting or unknown payload {bad_payload['action']} MUST NOT auto-retry on not_executed!",
                )
                self.assertEqual(
                    ensure_calls,
                    1,
                    f"Payload {bad_payload['action']} MUST NOT invoke a second ensure_core_daemon respawn!",
                )

            # 3) Missing `delivery` and `connected` fields on a whitelisted read-only `ping` -> fail-closed, ZERO retries!
            ensure_calls = 0
            ambiguous_mock = AsyncMock(
                return_value={"ok": False, "transportError": True, "error": "ambiguous transport failure"}
            )
            with patch("keyboard_buddy.rpc_host.async_send_ibus_command", new=ambiguous_mock):
                amb_res = asyncio.run(host.call_core_ipc(paths, {"action": "ping"}, timeout=0.3))
            self.assertFalse(amb_res["ok"])
            self.assertEqual(ambiguous_mock.await_count, 1, "Missing delivery/connected MUST fail-closed with 0 retries!")
            self.assertEqual(ensure_calls, 1)

            # 4) Whitelisted idempotent reads (`clear_composition(snapshot_only=True)`, `decode_swipe(fence)`)
            #    with confirmed pre-connect `not_executed` & `timedOut=False` -> respawn + single retry succeeds!
            for ro_payload in (
                {"action": "clear_composition", "snapshot_only": True},
                {"action": "decode_swipe", "language": "pinyin", "trace": {"phase": "fence"}},
                {"action": "lan_input_status"},
            ):
                ensure_calls = 0
                ro_mock = AsyncMock(
                    side_effect=[
                        {
                            "ok": False,
                            "transportError": True,
                            "timedOut": False,
                            "connected": False,
                            "errno": 2,
                            "delivery": "not_executed",
                            "error": "No such file",
                        },
                        {"ok": True, "restarted": True},
                    ]
                )
                with patch("keyboard_buddy.rpc_host.async_send_ibus_command", new=ro_mock):
                    ro_res = asyncio.run(host.call_core_ipc(paths, ro_payload, timeout=0.3))
                self.assertTrue(ro_res["ok"])
                self.assertEqual(ro_mock.await_count, 2)
                self.assertEqual(ensure_calls, 2)


if __name__ == "__main__":
    unittest.main()
