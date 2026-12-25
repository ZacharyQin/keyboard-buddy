import assert from "node:assert/strict";
import test from "node:test";
import { Effect, Layer } from "effect";
import {
  computeAcousticBorderDisplacement,
  sampleRoundedRectPerimeter,
} from "../src/appearance/voice-waveform.ts";
import { createKeyboardBuddyApp } from "../src/effect/runtime.ts";
import { KbEvents, KbRpc } from "../src/effect/services.ts";
import {
  PAD_BTN_BUMPER_LEFT,
  PAD_BTN_BUMPER_RIGHT,
  PAD_BTN_RSTICK_CLICK,
  PhysicalVoiceChordTracker,
  resolveVoiceHoldKeyElement,
  SPACE_CURSOR_HOLD_MS,
  SpacebarCursorScrubber,
} from "../src/swipe/voice-cursor-controller.ts";

test("SpacebarCursorScrubber preserves quick Spacebar tap and latches full-surface cursor scrubbing on hold or horizontal slide", () => {
  const scrub = new SpacebarCursorScrubber();

  // 1. Quick tap (< 230ms, < 12px travel) -> types native space
  scrub.begin(300, 420, 100, false);
  assert.deepEqual(scrub.move(304, 421, 160), { newlyLatched: false, steps: 0 });
  assert.equal(scrub.isLatched(), false);
  assert.deepEqual(scrub.end(), { shouldTypeNativeSpace: true });

  // 2. Hold >= 230ms -> latches trackpad mode, glides across full keyboard coordinates (even y=120 row 1!), never types space on lift
  scrub.begin(300, 420, 1000, false);
  assert.equal(scrub.latchByTimer(1000 + SPACE_CURSOR_HOLD_MS), true);
  assert.equal(scrub.isLatched(), true);
  // Slow precision glide (+15px over 200ms = 75 px/s -> 14px/step -> +1 ArrowRight)
  const slowRight = scrub.move(315, 120, 1450);
  assert.equal(slowRight.steps, 1);
  // Fast sweep (-66px over 60ms = 1100 px/s -> 6.5px/step -> -10 ArrowLeft)
  const fastLeft = scrub.move(249, 95, 1510);
  assert.ok(fastLeft.steps <= -9, `expected fast multi-char left sweep, got ${fastLeft.steps}`);
  assert.deepEqual(scrub.end(), { shouldTypeNativeSpace: false });

  // 3. Immediate horizontal drag (>= 12px) when no IME candidates exist -> instant latch + 1st step
  scrub.begin(400, 420, 2000, false);
  const early = scrub.move(416, 422, 2045);
  assert.equal(early.newlyLatched, true);
  assert.equal(early.steps, 1);
  assert.deepEqual(scrub.end(), { shouldTypeNativeSpace: false });

  // 4. When IME candidate ribbon is open, early horizontal jitter < 230ms does NOT hijack Space commit
  scrub.begin(400, 420, 3000, true);
  const imeGuarded = scrub.move(418, 420, 3060);
  assert.equal(imeGuarded.newlyLatched, false);
  assert.equal(imeGuarded.steps, 0);
  assert.deepEqual(scrub.end(), { shouldTypeNativeSpace: true });
});

test("PhysicalVoiceChordTracker supports R3 hold and L1+R1 dual-bumper chord without solo-bumper misfire", () => {
  const tracker = new PhysicalVoiceChordTracker();

  // Solo L1 tap + release (used for IME candidate paging) never triggers voice PTT
  assert.equal(tracker.onButton(PAD_BTN_BUMPER_LEFT, true, "both"), "ignore");
  assert.equal(tracker.onButton(PAD_BTN_BUMPER_LEFT, false, "both"), "ignore");
  assert.equal(tracker.isActive(), false);

  // L1 + R1 pressed together -> starts PTT; releasing either bumper stops PTT
  assert.equal(tracker.onButton(PAD_BTN_BUMPER_LEFT, true, "both"), "ignore");
  assert.equal(tracker.onButton(PAD_BTN_BUMPER_RIGHT, true, "both"), "start");
  assert.equal(tracker.isActive(), true);
  assert.equal(tracker.onButton(PAD_BTN_BUMPER_LEFT, false, "both"), "stop");
  assert.equal(tracker.isActive(), false);
  assert.equal(tracker.onButton(PAD_BTN_BUMPER_RIGHT, false, "both"), "ignore");

  // R3 hold -> immediate start & stop on release
  assert.equal(tracker.onButton(PAD_BTN_RSTICK_CLICK, true, "both"), "start");
  assert.equal(tracker.isActive(), true);
  assert.equal(tracker.onButton(PAD_BTN_RSTICK_CLICK, false, "both"), "stop");
  assert.equal(tracker.isActive(), false);
});

test("resolveVoiceHoldKeyElement prefers SwitchKeys_Layout and falls back to SwitchKeys_Steam on single-layout OSK", () => {
  const globeBtn = { id: "globe" };
  const emojiBtn = { id: "emoji" };
  const multiPanel = {
    querySelector(sel) {
      if (sel === '[data-key="SwitchKeys_Layout"]') return globeBtn;
      if (sel === '[data-key="SwitchKeys_Steam"]') return emojiBtn;
      return null;
    },
  };
  const singleLayoutPanel = {
    querySelector(sel) {
      if (sel === '[data-key="SwitchKeys_Steam"]') return emojiBtn;
      return null;
    },
  };

  assert.equal(resolveVoiceHoldKeyElement(multiPanel, "SwitchKeys_Layout"), globeBtn);
  assert.equal(resolveVoiceHoldKeyElement(singleLayoutPanel, "SwitchKeys_Layout"), emojiBtn);
  assert.equal(resolveVoiceHoldKeyElement(multiPanel, "off"), undefined);
});

test("Acoustic border perimeter sampler and 8-band speech wave displacement form smooth closed loop", () => {
  const pts = sampleRoundedRectPerimeter(640, 240, 14, 8, 120);
  assert.equal(pts.length, 120);
  for (const pt of pts) {
    assert.ok(pt.x >= 7.5 && pt.x <= 632.5, `x in bounds: ${pt.x}`);
    assert.ok(pt.y >= 7.5 && pt.y <= 232.5, `y in bounds: ${pt.y}`);
    const normLen = Math.hypot(pt.nx, pt.ny);
    assert.ok(Math.abs(normLen - 1) < 1e-3, `unit normal: ${normLen}`);
  }

  const quietPeak = Math.max(
    ...pts.map((pt) => Math.abs(computeAcousticBorderDisplacement(pt.u, 1.2, 0.0, [0, 0, 0, 0, 0, 0, 0, 0], 0))),
  );
  const loudPeak = Math.max(
    ...pts.map((pt) =>
      Math.abs(computeAcousticBorderDisplacement(pt.u, 1.2, 0.92, [0.8, 0.9, 0.85, 0.7, 0.75, 0.6, 0.5, 0.4], 0)),
    ),
  );
  assert.ok(loudPeak > quietPeak + 3.0, `active speech must amplify border wave peak (loud=${loudPeak}, quiet=${quietPeak})`);
});

test("Effect KbEvents subscribeVoiceState manages scoped subscription lifecycle cleanly", async () => {
  let activeVoiceSubs = 0;
  const dummyRpc = Layer.succeed(KbRpc, {
    getState: () => Effect.die("unused"),
    setTriggerWatch: () => Effect.succeed({ ok: true, active: false, thresholdPct: 35, device: null }),
  });
  const eventsLayer = Layer.succeed(KbEvents, {
    subscribeSoftTrigger: () => Effect.void,
    subscribeVoiceState: () =>
      Effect.acquireRelease(
        Effect.sync(() => {
          activeVoiceSubs += 1;
        }),
        () =>
          Effect.sync(() => {
            activeVoiceSubs -= 1;
          }),
      ),
  });

  const app = createKeyboardBuddyApp(Layer.mergeAll(dummyRpc, eventsLayer));
  const received = [];
  const unsub = app.subscribeVoiceState((ev) => received.push(ev));
  assert.equal(activeVoiceSubs, 1);

  app.emitVoiceStateForTest({ phase: "listening", sessionId: 7, level: 0.64 });
  assert.equal(received.length, 1);
  assert.equal(received[0].level, 0.64);

  unsub();
  assert.equal(activeVoiceSubs, 0);
  await app.dispose();
});
