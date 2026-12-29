"""Regression guard for Plan A Thin Python Host memory & single-thread invariants."""
from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]


class TestThinPythonHost(unittest.TestCase):
    def test_startup_and_hot_rpcs_stay_single_threaded_without_heavy_imports(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            probe = r"""
import asyncio, gc, json, os, sys

repo = os.environ["KB_REPO_ROOT"]
tmp = os.environ["KB_TMP_DIR"]
sys.path.insert(0, repo)

for k in ("DECKY_PLUGIN_SETTINGS_DIR", "DECKY_PLUGIN_RUNTIME_DIR", "DECKY_PLUGIN_LOG_DIR", "DECKY_USER_HOME"):
    os.environ[k] = tmp
os.environ["DECKY_USER"] = os.environ.get("USER", "deck")

frozen_before = gc.get_freeze_count() if hasattr(gc, "freeze") else 0
import main

FORBIDDEN = [
    "keyboard_buddy.rime_api",
    "urllib.request",
    "http",
    "http.client",
    "email",
    "tarfile",
    "zipfile",
    "lzma",
    "bz2",
    "hashlib",
    "shutil",
    "tempfile",
    "platform",
    "ctypes",
]

def proc_threads() -> int:
    status_path = Path_status = "/proc/self/status"
    if os.path.exists(status_path):
        with open(status_path, encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("Threads:"):
                    return int(line.split(":", 1)[1].strip())
    import threading
    return threading.active_count()

leaked_import = [m for m in FORBIDDEN if m in sys.modules]
threads_import = proc_threads()
frozen_delta = (gc.get_freeze_count() - frozen_before) if hasattr(gc, "freeze") else 0
thresholds = gc.get_threshold()

async def exercise_hot_path():
    p = main.Plugin()
    async def _noop(*a, **kw):
        return False
    p._ensure_core_daemon = _noop
    st = await p.get_state()
    await p.set_appearance_config({"theme": "kb-slate-glass"})
    await p.set_swipe_config({"enabled": True})
    await p.get_custom_phrases()
    cst = await p.set_cursor_config({"spaceCursorEnabled": False})
    assert cst["cursor"]["spaceCursorEnabled"] is False
    assert "spaceCursorEnabled" not in cst["voice"]
    vst = await p.set_voice_config({'provider': 'openai_compat', 'baseUrl': 'https://asr.example.com/v1', 'model': 'whisper-large-v3', 'apiKey': 'sk-custom-secret-9876'})
    assert vst['voice']['hasApiKey'] is True
    assert vst['voice']['waveformOpacityPct'] == 38
    vst2 = await p.set_voice_config({'waveformOpacityPct': 25})
    assert vst2['voice']['waveformOpacityPct'] == 25
    vst3 = await p.set_voice_config({'waveformOpacityPct': 2})
    assert vst3['voice']['waveformOpacityPct'] == 10
    assert vst['voice']['provider'] == 'openai_compat'
    assert vst['voice']['baseUrl'] == 'https://asr.example.com/v1'
    assert vst['voice']['apiKeyPreview'] == 'sk-••••9876'
    assert '9876' in vst['voice']['apiKeyPreview'] and 'secret' not in json.dumps(vst)
    return vst

st = asyncio.run(exercise_hot_path())
leaked_after = [m for m in FORBIDDEN if m in sys.modules]
threads_after = proc_threads()

print(json.dumps({
    "leakedImport": leaked_import,
    "leakedAfter": leaked_after,
    "threadsImport": threads_import,
    "threadsAfter": threads_after,
    "frozenDelta": frozen_delta,
    "thresholds": list(thresholds),
    "hasSwipeState": "swipe" in st and "appearance" in st,
}))
"""
            env = dict(os.environ)
            env["KB_REPO_ROOT"] = str(REPO_ROOT)
            env["KB_TMP_DIR"] = tmp
            res = subprocess.run(
                [sys.executable, "-c", probe],
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            payload = __import__("json").loads(res.stdout.strip().splitlines()[-1])
            self.assertEqual(payload["leakedImport"], [])
            self.assertEqual(payload["leakedAfter"], [])
            self.assertEqual(payload["threadsImport"], 1)
            self.assertEqual(payload["threadsAfter"], 1)
            self.assertEqual(payload["frozenDelta"], 0)
            self.assertEqual(payload["thresholds"], [50000, 100, 100])
            self.assertTrue(payload["hasSwipeState"])



    def test_event_subscriber_disconnect_emits_idle_voice_state(self) -> None:
        import asyncio
        import json

        if str(REPO_ROOT / "py_modules") not in sys.path:
            sys.path.insert(0, str(REPO_ROOT / "py_modules"))
        from keyboard_buddy.rpc_host import HostContext

        async def scenario() -> list[dict]:
            with tempfile.TemporaryDirectory() as tmp:
                host = HostContext(plugin_dir=REPO_ROOT, data_dir_override=Path(tmp))
                sock_file = host.paths().ibus_socket_file
                sock_file.parent.mkdir(parents=True, exist_ok=True)
                voice_events: list[dict] = []
                got_idle = asyncio.Event()

                async def tracked_emit(payload: dict) -> None:
                    voice_events.append(dict(payload))
                    if payload.get("phase") == "idle":
                        host.stopping = True
                        got_idle.set()

                host.emit_voice_state = tracked_emit  # type: ignore[method-assign]

                async def handle_client(
                    reader: asyncio.StreamReader, writer: asyncio.StreamWriter
                ) -> None:
                    line = await reader.readline()
                    req = json.loads(line.decode("utf-8"))
                    assert req.get("action") == "subscribe_events"
                    writer.write(b'{"ok":true}\n')
                    writer.write(
                        b'{"event":"voice_state","phase":"listening","sessionId":7,"level":0.4}\n'
                    )
                    await writer.drain()
                    await asyncio.sleep(0.03)
                    writer.close()
                    await writer.wait_closed()

                server = await asyncio.start_unix_server(handle_client, path=str(sock_file))
                try:
                    task = asyncio.create_task(host._event_subscriber_loop())
                    await asyncio.wait_for(got_idle.wait(), timeout=2.0)
                    await asyncio.wait_for(task, timeout=2.0)
                finally:
                    server.close()
                    await server.wait_closed()
                return voice_events

        events = asyncio.run(scenario())
        self.assertGreaterEqual(len(events), 2)
        self.assertEqual(events[0]["phase"], "listening")
        self.assertEqual(events[-1], {"event": "voice_state", "phase": "idle", "sessionId": 0})


if __name__ == "__main__":
    unittest.main()
