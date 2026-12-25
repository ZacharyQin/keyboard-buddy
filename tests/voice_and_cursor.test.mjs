import assert from "node:assert/strict";
import test from "node:test";
import { Effect, Layer } from "effect";
import {
  computeAcousticBorderDisplacement,
  computeSweepAcousticRipple,
  deriveVoiceCosinePalette,
  easeOutQuart,
  evaluateGlimmSweepSample,
  sampleRoundedRectPerimeter,
  VOICE_COMMIT_SWEEP_MS,
  VoiceBorderWaveformRenderer,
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

test("Glimm cosine-palette upward inter-key wave sweep propagates bottom-to-top with convex center arch and theme adaptation", () => {
  assert.equal(easeOutQuart(0), 0);
  assert.equal(easeOutQuart(1), 1);
  assert.ok(Math.abs(easeOutQuart(0.5) - 0.9375) < 1e-6);

  const cyanPal = deriveVoiceCosinePalette([98, 217, 245]); // #62d9f5 Slate Glass
  const amberPal = deriveVoiceCosinePalette([255, 159, 67]); // warm custom theme

  // Wavefront rises monotonically from bottom (v ~ 1) toward top (v ~ 0)
  const early = evaluateGlimmSweepSample(0.5, 0.92, 0.05, cyanPal);
  const mid = evaluateGlimmSweepSample(0.5, 0.35, 0.22, cyanPal);
  const late = evaluateGlimmSweepSample(0.5, 0.04, 0.46, cyanPal);
  assert.ok(early.yFront > mid.yFront && mid.yFront > late.yFront, "wavefront must travel upward (decreasing v)");

  // Zero-jitter arch baseline leads center upward by ~0.075, while default jitter adds multi-harmonic spatial & temporal ripples
  const centerNoJitter = evaluateGlimmSweepSample(0.5, 0.5, 0.2, cyanPal, 14, 0, undefined, 0).yFront;
  const edgeNoJitter = evaluateGlimmSweepSample(0.0, 0.5, 0.2, cyanPal, 14, 0, undefined, 0).yFront;
  assert.ok(Math.abs((edgeNoJitter - centerNoJitter) - 0.075) < 1e-3, `arch lead should be ~0.075, got ${edgeNoJitter - centerNoJitter}`);

  const ripplesAcrossCols = Array.from({ length: 16 }, (_, i) =>
    computeSweepAcousticRipple((i + 1) / 17, 0.25, 0.35),
  );
  const minR = Math.min(...ripplesAcrossCols);
  const maxR = Math.max(...ripplesAcrossCols);
  assert.ok(maxR - minR > 0.05, `wavefront must undulate across key columns instead of flat line (span=${maxR - minR})`);
  const centerFront = evaluateGlimmSweepSample(0.5, 0.5, 0.2, cyanPal).yFront;

  // Theme hue lock: cyan crest emphasizes blue/green over red; amber crest emphasizes red/green over blue
  const cyanCrest = evaluateGlimmSweepSample(0.5, centerFront, 0.2, cyanPal);
  const amberCrest = evaluateGlimmSweepSample(0.5, centerFront, 0.2, amberPal);
  assert.ok(cyanCrest.intensity > 0.95);
  assert.ok(cyanCrest.rgb[2] > cyanCrest.rgb[0], `cyan crest should favor blue (${cyanCrest.rgb})`);
  assert.ok(amberCrest.rgb[0] > amberCrest.rgb[2], `amber crest should favor red (${amberCrest.rgb})`);

  // End of sweep fades cleanly to zero intensity so no pop occurs on teardown
  const doneSample = evaluateGlimmSweepSample(0.5, 0.1, 1.0, cyanPal);
  assert.equal(doneSample.intensity, 0);
});

test("VoiceBorderWaveformRenderer drives 480ms inter-key stencil & border sweep on committed event and tears down cleanly", () => {
  let nowMs = 1000;
  let queuedRaf = null;
  let borderDraws = 0;
  let gapDraws = 0;

  const makeMockCtx = (kind) => ({
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    stroke() {
      if (kind === "border") borderDraws += 1;
      if (kind === "gap") gapDraws += 1;
    },
    quadraticCurveTo() {},
    fill() {
      if (kind === "gap") gapDraws += 1;
    },
    fillRect() {
      if (kind === "gap") gapDraws += 1;
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData() {},
    drawImage() {
      if (kind === "gap") gapDraws += 1;
    },
  });

  const makeEl = (tag, cls = "") => {
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      className: cls,
      width: 0,
      height: 0,
      isConnected: true,
      textContent: "",
      style: {
        getPropertyValue(k) {
          return k === "--kb-voice-wave-color" ? "#62d9f5" : "";
        },
      },
      ownerDocument: null,
      get firstChild() {
        return children[0] ?? null;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(c) {
        c.parentNode = el;
        children.push(c);
        return c;
      },
      insertBefore(c, ref) {
        c.parentNode = el;
        const idx = children.indexOf(ref);
        if (idx >= 0) children.splice(idx, 0, c);
        else children.unshift(c);
        return c;
      },
      remove() {
        if (!el.parentNode) return;
        const arr = el.parentNode._children;
        const idx = arr.indexOf(el);
        if (idx >= 0) arr.splice(idx, 1);
      },
      closest() {
        return el;
      },
      getBoundingClientRect() {
        return { width: 640, height: 240, left: 0, top: 0, right: 640, bottom: 240 };
      },
      getContext() {
        if (el.className.includes("voice-border")) return makeMockCtx("border");
        if (el.className.includes("layer-voice") || el.className.includes("voice-gap")) return makeMockCtx("gap");
        return makeMockCtx("offscreen");
      },
      querySelector(sel) {
        if (sel.includes("kb-osk-layer-voice")) {
          return children.find((c) => c.className === "kb-osk-layer-voice") ?? null;
        }
        if (sel.includes("kb-osk-voice-border")) {
          return children.find((c) => c.className === "kb-osk-voice-border") ?? null;
        }
        if (sel.includes("kb-osk-voice-pill")) {
          return children.find((c) => c.className === "kb-osk-voice-pill") ?? null;
        }
        if (sel.includes("kb-osk-voice-gap-fallback")) {
          return children.find((c) => c.className === "kb-osk-voice-gap-fallback") ?? null;
        }
        return null;
      },
      _children: children,
    };
    return el;
  };

  const mockWin = {
    performance: { now: () => nowMs },
    getComputedStyle: () => ({ borderRadius: "14px" }),
    requestAnimationFrame(cb) {
      queuedRaf = cb;
      return 1;
    },
    cancelAnimationFrame() {
      queuedRaf = null;
    },
  };
  const mockDoc = {
    defaultView: mockWin,
    createElement(tag) {
      const e = makeEl(tag);
      e.ownerDocument = mockDoc;
      return e;
    },
  };

  const panel = makeEl("div", "kb-osk-panel");
  panel.ownerDocument = mockDoc;
  const voiceSlot = makeEl("canvas", "kb-osk-layer-voice");
  voiceSlot.ownerDocument = mockDoc;
  voiceSlot.setAttribute("data-kb-voice-slot", "1");
  panel.appendChild(voiceSlot);

  const renderer = new VoiceBorderWaveformRenderer();
  renderer.attachPanel(panel);
  renderer.onVoiceEvent({ phase: "committed", sessionId: 9, text: "你好" }, true);

  assert.equal(panel.getAttribute("data-kb-voice-active"), "1");
  assert.equal(panel.getAttribute("data-kb-voice-sweep"), "1");
  assert.ok(typeof queuedRaf === "function", "rAF loop must start for committed upward sweep");

  // Mid-sweep frame at +220ms (< 480ms): renders both outer border wavefront and inter-key light-guide stencil
  nowMs = 1220;
  const cb1 = queuedRaf;
  queuedRaf = null;
  cb1(nowMs);
  assert.ok(borderDraws > 10, `expected outer border wavefront segments, got ${borderDraws}`);
  assert.ok(gapDraws >= 5, `expected layered undulating inter-key wave strokes, got ${gapDraws}`);
  assert.equal(panel.getAttribute("data-kb-voice-sweep"), "1");

  // Completion frame at +490ms (>= VOICE_COMMIT_SWEEP_MS): cleanly stops rAF and clears sweep attributes
  nowMs = 1000 + VOICE_COMMIT_SWEEP_MS + 10;
  const cb2 = queuedRaf;
  queuedRaf = null;
  cb2(nowMs);
  assert.equal(panel.getAttribute("data-kb-voice-active"), null);
  assert.equal(panel.getAttribute("data-kb-voice-sweep"), null);
  assert.equal(queuedRaf, null, "rAF loop must halt at 0% idle overhead after 480ms sweep");

  renderer.dispose();
});
