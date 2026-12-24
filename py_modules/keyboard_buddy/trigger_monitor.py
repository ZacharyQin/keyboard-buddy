"""Event-driven Steam Deck Neptune (0x28de:0x1205) analog L2/R2 soft-pull trigger monitor.

Valve's official Big Picture / SteamOS controller configuration (`basicui_neptune.vdf`) binds
`left_trigger` and `right_trigger` in the `Keyboard` and `Default` action sets exclusively to
`edge -> Full_Press` (~92-100% full mechanical pull), leaving `Soft_Press` unbound.

This module reads the built-in Neptune HID input report (`0x01 0x00 0x09 0x40`, 64 bytes;
`drivers/hid/hid-steam.c`: offset 44..45 u16 = L2, offset 46..47 u16 = R2, range 0..32767)
strictly read-only and non-blocking via `asyncio` `loop.add_reader` ONLY while an on-screen
keyboard consumer holds an active lease, emitting binary Schmitt-trigger edges over `decky.emit`.
"""
from __future__ import annotations

import asyncio
import glob
import os
from pathlib import Path
import select
import struct
import time
from typing import Awaitable, Callable

NEPTUNE_TRIGGER_MAX = 32767
NEPTUNE_REPORT_LEN = 64
DEFAULT_SOFT_PULL_PCT = 35
SOFT_PULL_DISABLED_AT_PCT = 92
SCHMITT_HYSTERESIS_PCT = 12


def clamp_soft_pull_pct(val: object, default: int = DEFAULT_SOFT_PULL_PCT) -> int:
    try:
        num = int(round(float(val)))  # type: ignore[arg-type]
    except (TypeError, ValueError, OverflowError):
        return default
    return max(15, min(95, num))


def parse_neptune_triggers(packet: bytes | memoryview) -> tuple[int, int] | None:
    """Extract (left_u16, right_u16) in [0, 32767] from a 64-byte Steam Deck 0x09 HID report."""
    if len(packet) < 48:
        return None
    if packet[0] != 0x01 or packet[2] != 0x09 or packet[3] != 0x40:
        return None
    left_raw, right_raw = struct.unpack_from("<HH", packet, 44)
    left = 0 if left_raw > 49151 else min(NEPTUNE_TRIGGER_MAX, left_raw)
    right = 0 if right_raw > 49151 else min(NEPTUNE_TRIGGER_MAX, right_raw)
    return left, right


class TriggerSchmittState:
    """Hysteretic analog trigger threshold detector preventing boundary bounce."""

    def __init__(self, threshold_pct: int = DEFAULT_SOFT_PULL_PCT) -> None:
        self.left_down: bool = False
        self.right_down: bool = False
        self._threshold_pct: int = DEFAULT_SOFT_PULL_PCT
        self.enabled: bool = True
        self.on_units: int = 11468
        self.off_units: int = 7536
        self.set_threshold_pct(threshold_pct)

    @property
    def threshold_pct(self) -> int:
        return self._threshold_pct

    def set_threshold_pct(self, pct: object) -> list[tuple[str, bool]]:
        clamped = clamp_soft_pull_pct(pct, DEFAULT_SOFT_PULL_PCT)
        self._threshold_pct = clamped
        self.enabled = clamped < SOFT_PULL_DISABLED_AT_PCT
        self.on_units = int(round(NEPTUNE_TRIGGER_MAX * (clamped / 100.0)))
        off_pct = max(8, clamped - SCHMITT_HYSTERESIS_PCT)
        self.off_units = int(round(NEPTUNE_TRIGGER_MAX * (off_pct / 100.0)))
        if not self.enabled:
            return self.reset()
        return []

    def reset(self) -> list[tuple[str, bool]]:
        transitions: list[tuple[str, bool]] = []
        if self.left_down:
            self.left_down = False
            transitions.append(("left", False))
        if self.right_down:
            self.right_down = False
            transitions.append(("right", False))
        return transitions

    def update(self, left_units: int, right_units: int) -> list[tuple[str, bool]]:
        if not self.enabled:
            return self.reset()
        transitions: list[tuple[str, bool]] = []
        if not self.left_down and left_units >= self.on_units:
            self.left_down = True
            transitions.append(("left", True))
        elif self.left_down and left_units <= self.off_units:
            self.left_down = False
            transitions.append(("left", False))

        if not self.right_down and right_units >= self.on_units:
            self.right_down = True
            transitions.append(("right", True))
        elif self.right_down and right_units <= self.off_units:
            self.right_down = False
            transitions.append(("right", False))
        return transitions


def discover_neptune_hidraw() -> str | None:
    """Locate the built-in Steam Deck Neptune vendor HID report device (e.g. /dev/hidraw2)."""
    candidates: list[tuple[int, str]] = []
    for sys_dir in sorted(glob.glob("/sys/class/hidraw/hidraw*")):
        uevent_path = Path(sys_dir) / "device" / "uevent"
        if not uevent_path.is_file():
            continue
        try:
            uev = uevent_path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        upper = uev.upper()
        if "000028DE" not in upper or "00001205" not in upper:
            continue
        dev_path = f"/dev/{Path(sys_dir).name}"
        if not os.path.exists(dev_path) or not os.access(dev_path, os.R_OK):
            continue
        score = 0
        if "G0103" in upper:
            score += 4
        if "/INPUT2" in upper:
            score += 2
        candidates.append((score, dev_path))

    if not candidates:
        return None
    candidates.sort(key=lambda item: (-item[0], item[1]))

    # Fast non-blocking probe on top candidates to confirm 0x01..0x09 0x40 report stream
    for score, dev_path in candidates:
        if score >= 4:
            return dev_path
        fd = -1
        try:
            fd = os.open(dev_path, os.O_RDONLY | os.O_NONBLOCK)
            rlist, _, _ = select.select([fd], [], [], 0.02)
            if rlist:
                buf = os.read(fd, 64)
                if parse_neptune_triggers(buf) is not None:
                    return dev_path
        except OSError:
            pass
        finally:
            if fd >= 0:
                try:
                    os.close(fd)
                except OSError:
                    pass
    return candidates[0][1]


class NeptuneTriggerMonitor:
    """Demand-leased asyncio FD reader for 0-thread, 0-idle-CPU L2/R2 soft-pull detection."""

    def __init__(self, emit_cb: Callable[[str, bool], Awaitable[None]]) -> None:
        self._emit_cb = emit_cb
        self.schmitt = TriggerSchmittState(DEFAULT_SOFT_PULL_PCT)
        self._fd: int | None = None
        self._dev_path: str | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._lease_until: float = 0.0
        self._lease_timer: asyncio.TimerHandle | None = None
        self._want_watch: bool = False

    @property
    def is_open(self) -> bool:
        return self._fd is not None

    @property
    def device_path(self) -> str | None:
        return self._dev_path

    def _schedule_emissions(self, transitions: list[tuple[str, bool]]) -> None:
        if not transitions:
            return
        loop = self._loop
        if loop is None or loop.is_closed():
            try:
                loop = asyncio.get_running_loop()
            except RuntimeError:
                return
        for side, is_down in transitions:
            loop.create_task(self._safe_emit(side, is_down))

    async def _safe_emit(self, side: str, is_down: bool) -> None:
        try:
            await self._emit_cb(side, is_down)
        except Exception:
            pass

    def _detach_fd(self) -> None:
        fd = self._fd
        self._fd = None
        if fd is not None:
            if self._loop is not None and not self._loop.is_closed():
                try:
                    self._loop.remove_reader(fd)
                except Exception:
                    pass
            try:
                os.close(fd)
            except OSError:
                pass

    def _ensure_open_state(self) -> None:
        should_open = self._want_watch and self.schmitt.enabled and time.monotonic() < self._lease_until
        if not should_open:
            if self._fd is not None:
                self._detach_fd()
            self._schedule_emissions(self.schmitt.reset())
            return

        if self._fd is not None:
            return

        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        dev = discover_neptune_hidraw()
        if not dev:
            self._dev_path = None
            return
        try:
            fd = os.open(dev, os.O_RDONLY | os.O_NONBLOCK)
        except OSError:
            self._dev_path = None
            return
        self._fd = fd
        self._dev_path = dev
        self._loop = loop
        try:
            loop.add_reader(fd, self._on_readable)
        except Exception:
            self._detach_fd()

    def _on_lease_check(self) -> None:
        self._lease_timer = None
        now = time.monotonic()
        if not self._want_watch or now >= self._lease_until:
            self._want_watch = False
            self._ensure_open_state()
            return
        if self._loop is not None and not self._loop.is_closed():
            self._lease_timer = self._loop.call_later(max(1.0, self._lease_until - now + 0.1), self._on_lease_check)

    def set_threshold_pct(self, pct: object) -> None:
        transitions = self.schmitt.set_threshold_pct(pct)
        self._schedule_emissions(transitions)
        self._ensure_open_state()

    def set_watch(self, active: bool, threshold_pct: object | None = None, lease_sec: float = 18.0) -> dict[str, object]:
        try:
            self._loop = asyncio.get_running_loop()
        except RuntimeError:
            pass
        if threshold_pct is not None:
            transitions = self.schmitt.set_threshold_pct(threshold_pct)
            self._schedule_emissions(transitions)

        self._want_watch = bool(active)
        if self._lease_timer is not None:
            self._lease_timer.cancel()
            self._lease_timer = None

        if self._want_watch:
            self._lease_until = time.monotonic() + max(2.0, float(lease_sec))
            if self._loop is not None and not self._loop.is_closed():
                self._lease_timer = self._loop.call_later(max(2.0, float(lease_sec)) + 0.1, self._on_lease_check)
        else:
            self._lease_until = 0.0

        self._ensure_open_state()
        return {
            "ok": True,
            "active": self.is_open,
            "thresholdPct": self.schmitt.threshold_pct,
            "device": self._dev_path,
        }

    def _on_readable(self) -> None:
        fd = self._fd
        if fd is None:
            return
        transitions: list[tuple[str, bool]] = []
        while True:
            try:
                buf = os.read(fd, 4096)
            except BlockingIOError:
                break
            except OSError:
                self._dev_path = None
                self._detach_fd()
                transitions.extend(self.schmitt.reset())
                break
            if not buf:
                break
            n = len(buf)
            off = 0
            while off + NEPTUNE_REPORT_LEN <= n:
                parsed = parse_neptune_triggers(memoryview(buf)[off : off + NEPTUNE_REPORT_LEN])
                if parsed is not None:
                    transitions.extend(self.schmitt.update(parsed[0], parsed[1]))
                off += NEPTUNE_REPORT_LEN
            if off == 0 and n >= 48:
                parsed = parse_neptune_triggers(buf)
                if parsed is not None:
                    transitions.extend(self.schmitt.update(parsed[0], parsed[1]))

        if transitions:
            self._schedule_emissions(transitions)

    def close(self) -> None:
        self._want_watch = False
        self._lease_until = 0.0
        if self._lease_timer is not None:
            self._lease_timer.cancel()
            self._lease_timer = None
        self._detach_fd()
        self._schedule_emissions(self.schmitt.reset())
