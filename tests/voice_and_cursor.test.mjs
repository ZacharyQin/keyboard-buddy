import assert from "node:assert/strict";
import test from "node:test";
import { Effect, Layer } from "effect";
import {
  computeAcousticBorderDisplacement,
  normalizeVoiceWaveformColor,
  computeSweepAcousticRipple,
  DEFAULT_VOICE_WAVEFORM_OPACITY_PCT,
  deriveVoiceCosinePalette,
  easeOutQuart,
  evaluateGlimmSweepSample,
  sampleRoundedRectPerimeter,
  VOICE_COMMIT_SWEEP_MS,
  VOICE_STALE_LISTENING_MS,
  VoiceBorderWaveformRenderer,
} from "../src/voice/voice-waveform.ts";
import { VoiceController } from "../src/voice/VoiceController.ts";
import { VOICE_KEY_HOLD_MS } from "../src/voice/context-detector.ts";
import { createKeyboardBuddyApp } from "../src/effect/runtime.ts";
import { KbEvents, KbRpc } from "../src/effect/services.ts";
import {
  applyClampedDomCursorStep,
  SPACE_CURSOR_HOLD_MS,
  SpacebarCursorScrubber,
} from "../src/cursor/SpacebarCursorScrubber.ts";
import {
  detectVoiceInputContext,
  PAD_BTN_BUMPER_LEFT,
  PAD_BTN_BUMPER_RIGHT,
  PAD_BTN_RSTICK_CLICK,
  PhysicalVoiceChordTracker,
  resolveVoiceHoldKeyElement,
} from "../src/voice/context-detector.ts";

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

test("applyClampedDomCursorStep clamps caret strictly within [0, value.length] and swallows boundary overshoots without escaping focus", () => {
  let rangeCalls = 0;
  const mockInput = {
    nodeName: "INPUT",
    type: "text",
    value: "SteamDeck",
    selectionStart: 4,
    selectionEnd: 4,
    selectionDirection: "none",
    setSelectionRange(s, e, d) {
      rangeCalls += 1;
      this.selectionStart = s;
      this.selectionEnd = e;
      this.selectionDirection = d || "none";
    },
  };

  // Move left 2 chars -> lands at 2
  assert.equal(applyClampedDomCursorStep(mockInput, -2, false), "handled");
  assert.equal(mockInput.selectionStart, 2);
  assert.equal(mockInput.selectionEnd, 2);

  // Overshoot left by -20 chars past start -> clamps strictly at 0!
  assert.equal(applyClampedDomCursorStep(mockInput, -20, false), "handled");
  assert.equal(mockInput.selectionStart, 0);
  assert.equal(mockInput.selectionEnd, 0);

  // Further leftward slide while already at 0 -> STILL returns "handled" (swallowed, 0 extra setSelectionRange calls, NEVER falls back to ArrowLeft!)
  const beforeAtZero = rangeCalls;
  assert.equal(applyClampedDomCursorStep(mockInput, -8, false), "handled");
  assert.equal(rangeCalls, beforeAtZero, "at-boundary leftward overshoot must be a silent no-op");
  assert.equal(mockInput.selectionStart, 0);

  // Overshoot right by +50 chars past end (len=9) -> clamps strictly at 9!
  assert.equal(applyClampedDomCursorStep(mockInput, 50, false), "handled");
  assert.equal(mockInput.selectionStart, 9);
  assert.equal(mockInput.selectionEnd, 9);

  // Further rightward slide while already at len=9 -> STILL returns "handled" (never escapes focus!)
  const beforeAtEnd = rangeCalls;
  assert.equal(applyClampedDomCursorStep(mockInput, 12, false), "handled");
  assert.equal(rangeCalls, beforeAtEnd, "at-boundary rightward overshoot must be a silent no-op");

  // ContentEditable fallback uses Selection.modify clamped inside editable host
  const modifyCalls = [];
  const mockEditable = {
    nodeName: "DIV",
    isContentEditable: true,
    ownerDocument: {
      defaultView: {
        getSelection: () => ({
          modify(alter, dir, gran) {
            modifyCalls.push([alter, dir, gran]);
          },
        }),
      },
    },
  };
  assert.equal(applyClampedDomCursorStep(mockEditable, -3, false), "handled");
  assert.equal(modifyCalls.length, 3);
  assert.deepEqual(modifyCalls[0], ["move", "backward", "character"]);
});

test("VoiceBorderWaveformRenderer defaults to subdued 38% opacity and renders low-glare feathered transcribing orbit (peak alpha <= 0.22)", () => {
  let queuedRaf = null;
  const recordedAlphas = [];

  const parseAlpha = (rgbaStr) => {
    const m = String(rgbaStr || "").match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)/);
    return m ? Number(m[1]) : 0;
  };

  const makeCtx = () => {
    const c = {
      _stroke: "",
      clearRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      quadraticCurveTo() {},
      fill() {},
      set strokeStyle(v) {
        this._stroke = v;
      },
      get strokeStyle() {
        return this._stroke;
      },
      stroke() {
        recordedAlphas.push(parseAlpha(this._stroke));
      },
      createLinearGradient() {
        return { addColorStop() {} };
      },
    };
    return c;
  };

  const makeEl = (tag, cls = "") => {
    const children = [];
    const attrs = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      className: cls,
      width: 0,
      height: 0,
      isConnected: true,
      style: { getPropertyValue: () => "#62d9f5" },
      ownerDocument: null,
      get firstChild() {
        return children[0] ?? null;
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => attrs.delete(k),
      appendChild(c) {
        c.parentNode = el;
        children.push(c);
        return c;
      },
      insertBefore(c) {
        c.parentNode = el;
        children.unshift(c);
        return c;
      },
      remove() {},
      closest() {
        return el;
      },
      getBoundingClientRect: () => ({ width: 640, height: 240, left: 0, top: 0, right: 640, bottom: 240 }),
      getContext: () => makeCtx(),
      querySelector(sel) {
        if (sel.includes("kb-osk-voice-border")) return children.find((x) => x.className === "kb-osk-voice-border") ?? null;
        if (sel.includes("kb-osk-voice-pill")) return children.find((x) => x.className === "kb-osk-voice-pill") ?? null;
        if (sel.includes("kb-osk-voice-gap-fallback")) return children.find((x) => x.className === "kb-osk-voice-gap-fallback") ?? null;
        return null;
      },
    };
    return el;
  };

  const mockWin = {
    performance: { now: () => 500 },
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

  const renderer = new VoiceBorderWaveformRenderer();
  assert.equal(renderer.getOpacityPct(), DEFAULT_VOICE_WAVEFORM_OPACITY_PCT);
  assert.equal(DEFAULT_VOICE_WAVEFORM_OPACITY_PCT, 38);

  renderer.attachPanel(panel);
  renderer.onVoiceEvent({ phase: "transcribing", sessionId: 3 }, true);
  const cb = queuedRaf;
  queuedRaf = null;
  cb(620);

  const maxTranscribingAlpha = Math.max(...recordedAlphas);
  assert.ok(
    maxTranscribingAlpha > 0.05 && maxTranscribingAlpha <= 0.22,
    `default 38% transcribing orbit peak alpha must stay subtle (<= 0.22), got ${maxTranscribingAlpha}`,
  );

  // Lowering opacity slider to 20% scales alpha down further
  recordedAlphas.length = 0;
  renderer.setOpacityPct(20);
  const cb2 = queuedRaf;
  queuedRaf = null;
  cb2(700);
  const maxAt20 = Math.max(...recordedAlphas);
  assert.ok(maxAt20 <= 0.12, `20% opacity slider must dim orbit further (<= 0.12), got ${maxAt20}`);

  renderer.dispose();
});

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

test("Voice Studio page enforces WYSIWYG live stage, tabbed dockbar, focus-driven spotlights, and 2-protocol OpenAI/ElevenLabs ASR hierarchy without hardcoded OpenAI-Compat preset", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const voicePageSrc = fs.readFileSync(path.join(rootDir, "src/pages/VoicePage.tsx"), "utf8");
  const managerSrc = fs.readFileSync(path.join(rootDir, "src/pages/ManagerPage.tsx"), "utf8");
  const simSrc = fs.readFileSync(path.join(rootDir, "src/appearance/SimulatedOskPreview.tsx"), "utf8");
  const qamDetailSrc = fs.readFileSync(path.join(rootDir, "src/qam/QuickPanel.tsx"), "utf8");

  // 1. ManagerPage enters pinned Studio mode & auto-collapses rail for both appearance and voice
  assert.match(managerSrc, /isPinnedStudio\s*=\s*page\s*===\s*"appearance"\s*\|\|\s*page\s*===\s*"voice"/);

  // 2. VoicePage uses WYSIWYG Studio frame, SimulatedOskPreview with voiceStudio, and 4-tab FocusGrid dockbar
  assert.match(voicePageSrc, /<Focusable\s+className="kb-wysiwyg-studio"\s+flow-children="column">/);
  assert.match(voicePageSrc, /<SimulatedOskPreview[\s\S]*?voiceStudio=\{/);
  assert.match(voicePageSrc, /<FocusGrid\s+className="kb-studio-dockbar">/);
  assert.match(voicePageSrc, /onGamepadFocus=/);

  // 3. SimulatedOskPreview mounts real VoiceBorderWaveformRenderer underlay slot, hold-key breathing spotlight callout, and clamped Spacebar cursor scrubbing
  assert.match(simSrc, /className="kb-osk-layer-voice"\s+data-kb-voice-slot="1"/);
  assert.match(simSrc, /is-sim-voice-spotlight/);
  assert.match(simSrc, /kb-sim-key-callout/);
  assert.match(simSrc, /applyClampedDomCursorStep/);

  // 3b. Voice stage hides 6-dot positioning anchors & dragbar and computes adaptive keyboard-fitted height;
  //     Service dock uses unified protocol tabs + amber warning badge + dropdown-first speech model menu;
  //     Wave dock separates ToggleRow switch from non-selectable audition bar; Cursor dock uses single ToggleRow without "仿 iOS"
  assert.match(simSrc, /!voiceStudio\s*&&\s*effFloating/);
  assert.match(simSrc, /voiceStageHeightPx/);
  assert.match(voicePageSrc, /kb-voice-service-shell/);
  assert.match(voicePageSrc, /kb-key-status-badge is-warn/);
  assert.match(voicePageSrc, /FaExclamationTriangle/);
  assert.match(voicePageSrc, /listVoiceModels/);
  assert.match(voicePageSrc, /showContextMenu/);
  assert.match(voicePageSrc, /kb-wave-audition-bar/);
  const zhSrc = fs.readFileSync(path.join(rootDir, "src/locales/zh-cn.ts"), "utf8");
  assert.equal(zhSrc.includes("仿 iOS"), false, "zh-cn.ts must not contain '仿 iOS'");

  // 4. Zero hardcoded OpenAI-Compat preset or private IP/model in frontend UI
  for (const [name, src] of [["VoicePage.tsx", voicePageSrc], ["QuickPanel.tsx", qamDetailSrc]]) {
    assert.equal(/gateway_compat/i.test(src), false, `${name} must not hardcode OpenAI-Compat as a separate UI provider`);
    assert.equal(src.includes("100.64.0.42"), false, `${name} must not hardcode private gateway IP`);
    assert.equal(src.includes("acme-speech"), false, `${name} must not hardcode private model ID`);
  }
});

test("Voice Studio Service dock supports dual-scheme Local 5-Stage Offline Workflow and Online ASR Service under < 500 MB model-level license compliance", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const voicePageSrc = fs.readFileSync(path.join(rootDir, "src/pages/VoicePage.tsx"), "utf8");
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "config/bundles-manifest.json"), "utf8"));

  const offlineMeta = manifest.bundles["voice-zh-offline"];
  assert.ok(offlineMeta, "bundles-manifest.json must register voice-zh-offline");
  assert.equal(
    offlineMeta.license,
    "LicenseRef-FunASR-Model-1.1 AND Apache-2.0 AND MIT AND BSD-3-Clause"
  );
  assert.ok(offlineMeta.size > 100_000_000 && offlineMeta.size < 500_000_000, `archive size < 500MB: ${offlineMeta.size}`);
  assert.ok(offlineMeta.unpackedSize > 200_000_000 && offlineMeta.unpackedSize < 500_000_000, `unpacked size < 500MB: ${offlineMeta.unpackedSize}`);
  assert.match(offlineMeta.sha256, /^[0-9a-f]{64}$/);

  // Dual-mode tabs + 5-stage pipeline + one-click install/remove/self-test + online sub-protocol pills
  assert.match(voicePageSrc, /selectVoiceMode\("local"\)/);
  assert.match(voicePageSrc, /selectVoiceMode\("online"\)/);
  assert.match(voicePageSrc, /kb-offline-pipeline/);
  assert.match(voicePageSrc, /installBundle\("voice-zh-offline"\)/);
  assert.match(voicePageSrc, /removeBundle\("voice-zh-offline"\)/);
  assert.match(voicePageSrc, /kb-voice-subproto-bar/);
});


test("detectVoiceInputContext classifies Steam Native Search, Library Filter, URL/IP Literal, BrowserView, GameAPIOSK, Friends Chat, and STEAM+X blind overlay", () => {
  const makeInputEl = (tag, props = {}, attrs = {}) => ({
    nodeType: 1,
    nodeName: tag.toUpperCase(),
    tagName: tag.toUpperCase(),
    ...props,
    hasAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
  });

  const makeBinding = ({ activeEl = null, activeProps = null, activeRef = null, dismissOnEnter = false, pathname = "/library/home", browserInstances = [] } = {}) => {
    const ownerDoc = {
      nodeType: 9,
      activeElement: activeEl,
      body: { textContent: "" },
    };
    const ownerWin = {
      document: ownerDoc,
      location: { pathname, hash: "" },
      BrowserAndBackstackInstances: browserInstances,
    };
    ownerDoc.defaultView = ownerWin;
    if (activeEl) activeEl.ownerDocument = ownerDoc;

    const root = { ownerDocument: ownerDoc };
    return {
      id: 1,
      root,
      keyboard: { m_keyboardDiv: root },
      padButtons: { left: 19, right: 21 },
      manager: {
        m_ownerWindow: ownerWin,
        m_ActiveElementProps: activeProps,
        m_currentVirtualKeyboardRef: activeRef,
        m_bDismissOnEnter: dismissOnEnter,
        GetEnterKeyLabel() {
          return activeProps?.strEnterKeyLabel;
        },
        HandleVirtualKeyDown() {},
      },
    };
  };

  // 1. Native Steam Global Search (<input type="search"> + strEnterKeyLabel="搜索")
  const globalSearchInput = makeInputEl("input", { type: "search", placeholder: "搜索游戏、个人资料" }, { type: "search" });
  assert.equal(
    detectVoiceInputContext(
      makeBinding({
        activeEl: globalSearchInput,
        activeProps: { strEnterKeyLabel: "搜索", m_elInput: globalSearchInput },
        pathname: "/search/all",
      }),
    ),
    "search",
  );

  // 2. Library Collection Filter (<input type="text" placeholder="按名称筛选">)
  const filterInput = makeInputEl("input", { type: "text", placeholder: "按名称筛选" }, { type: "text", placeholder: "按名称筛选" });
  assert.equal(detectVoiceInputContext(makeBinding({ activeEl: filterInput })), "search");

  // 3. Friends Chat (<textarea> and single-line chat message input) -> strictly "prose"
  const chatTextarea = makeInputEl("textarea", { value: "", placeholder: "发送消息…" });
  assert.equal(detectVoiceInputContext(makeBinding({ activeEl: chatTextarea })), "prose");

  const chatContentEditable = makeInputEl("div", { isContentEditable: true }, { contenteditable: "true" });
  assert.equal(detectVoiceInputContext(makeBinding({ activeEl: chatContentEditable })), "prose");

  // 4. URL / IP / Endpoint input -> "literal"
  const urlInput = makeInputEl("input", { type: "url", value: "" }, { type: "url" });
  assert.equal(detectVoiceInputContext(makeBinding({ activeEl: urlInput })), "literal");

  const ipInput = makeInputEl("input", { type: "text", placeholder: "输入局域网 IP 与端口" }, { placeholder: "输入局域网 IP 与端口" });
  assert.equal(detectVoiceInputContext(makeBinding({ activeEl: ipInput })), "literal");

  // 5. Embedded CEF BrowserView: dedicated search URL -> "search", general Store/Profile page -> "browser"
  const bvRef = { ShowVirtualKeyboard() {} };
  assert.equal(
    detectVoiceInputContext(
      makeBinding({
        activeRef: bvRef,
        browserInstances: [{ m_refKeyboard: bvRef, DisplayURL: "https://store.steampowered.com/search/?term=wukong" }],
      }),
    ),
    "search",
  );
  assert.equal(
    detectVoiceInputContext(
      makeBinding({
        activeRef: bvRef,
        // Even if ownerDoc had an old stale textarea, authoritative m_refKeyboard === bvRef wins!
        activeEl: chatTextarea,
        browserInstances: [{ m_refKeyboard: bvRef, DisplayURL: "https://store.steampowered.com/app/2358720/" }],
      }),
    ),
    "browser",
  );

  // 6. GameAPIOSK single-line dialog -> "browser" (or "search" if dialog prompt mentions search)
  const gameSingleInput = makeInputEl("input", { type: "text", value: "" }, { type: "text" });
  const gameBinding = makeBinding({
    activeEl: gameSingleInput,
    dismissOnEnter: true,
    pathname: "/gameapiosk",
  });
  assert.equal(detectVoiceInputContext(gameBinding), "browser");
  gameBinding.manager.m_ownerWindow.document.body.textContent = "搜索背包物品";
  assert.equal(detectVoiceInputContext(gameBinding), "search");

  // 7. STEAM + X raw X11 in-game overlay (no editable DOM, no BrowserView) -> "prose"
  assert.equal(detectVoiceInputContext(makeBinding({})), "prose");
});

test("VoiceBorderWaveformRenderer tracks live microphone loudness (0 silence -> loud speech) and honors waveformScalePct (40..200%) & custom waveformColor", () => {
  assert.equal(normalizeVoiceWaveformColor(undefined), "theme");
  assert.equal(normalizeVoiceWaveformColor("THEME"), "theme");
  assert.equal(normalizeVoiceWaveformColor("#C2A5FF"), "#c2a5ff");
  assert.equal(normalizeVoiceWaveformColor("not-a-hex"), "theme");

  // 1. Border displacement scales with both voice loudness AND user waveformScalePct (50% vs 180%)
  const bandsMid = [0.45, 0.52, 0.48, 0.40, 0.44, 0.35, 0.28, 0.22];
  const peakSilence = Math.max(
    ...Array.from({ length: 32 }, (_, i) =>
      Math.abs(computeAcousticBorderDisplacement(i / 32, 0.8, 0, [0, 0, 0, 0, 0, 0, 0, 0], 0, 1.0)),
    ),
  );
  const peakMidScale50 = Math.max(
    ...Array.from({ length: 32 }, (_, i) =>
      Math.abs(computeAcousticBorderDisplacement(i / 32, 0.8, 0.55, bandsMid, 0, 0.5)),
    ),
  );
  const peakMidScale180 = Math.max(
    ...Array.from({ length: 32 }, (_, i) =>
      Math.abs(computeAcousticBorderDisplacement(i / 32, 0.8, 0.55, bandsMid, 0, 1.8)),
    ),
  );
  assert.ok(peakSilence < 0.4, `silence border breath must stay calm (<0.4px), got ${peakSilence}`);
  assert.ok(
    peakMidScale180 > peakMidScale50 * 2.5,
    `180% waveform scale must amplify wave displacement vs 50% (${peakMidScale180} vs ${peakMidScale50})`,
  );

  // 2. Renderer inter-key wave height tracks silence vs loud speech and applies custom #c2a5ff violet color
  let queuedRaf = null;
  let lastGapMinY = 9999;
  const borderStrokes = [];

  const makeCtx = (kind) => ({
    _stroke: "",
    clearRect() {},
    beginPath() {
      if (kind === "gap") lastGapMinY = 9999;
    },
    moveTo() {},
    lineTo(_x, y) {
      if (kind === "gap" && y < lastGapMinY) lastGapMinY = y;
    },
    closePath() {},
    quadraticCurveTo(_cx, cy, _mx, my) {
      if (kind === "gap") {
        if (cy < lastGapMinY) lastGapMinY = cy;
        if (my < lastGapMinY) lastGapMinY = my;
      }
    },
    fill() {},
    stroke() {
      if (kind === "border") borderStrokes.push(this._stroke);
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    set strokeStyle(v) {
      this._stroke = v;
    },
    get strokeStyle() {
      return this._stroke;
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
      style: { getPropertyValue: () => "#62d9f5" },
      ownerDocument: null,
      get firstChild() { return children[0] ?? null; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { c.parentNode = el; children.push(c); return c; },
      insertBefore(c, ref) {
        c.parentNode = el;
        const idx = children.indexOf(ref);
        if (idx >= 0) children.splice(idx, 0, c);
        else children.unshift(c);
        return c;
      },
      remove() {},
      closest() { return el; },
      getBoundingClientRect() { return { width: 640, height: 240, left: 0, top: 0, right: 640, bottom: 240 }; },
      getContext() {
        if (el.className.includes("voice-border")) return makeCtx("border");
        return makeCtx("gap");
      },
      querySelector(sel) {
        if (sel.includes("kb-osk-layer-voice")) return children.find((c) => c.className === "kb-osk-layer-voice") ?? null;
        if (sel.includes("kb-osk-voice-border")) return children.find((c) => c.className === "kb-osk-voice-border") ?? null;
        if (sel.includes("kb-osk-voice-pill")) return children.find((c) => c.className === "kb-osk-voice-pill") ?? null;
        if (sel.includes("kb-osk-voice-gap-fallback")) return children.find((c) => c.className === "kb-osk-voice-gap-fallback") ?? null;
        return null;
      },
    };
    return el;
  };

  const mockWin = {
    performance: { now: () => 2000 },
    getComputedStyle: () => ({ borderRadius: "12px" }),
    requestAnimationFrame(cb) { queuedRaf = cb; return 1; },
    cancelAnimationFrame() { queuedRaf = null; },
  };
  const mockDoc = {
    defaultView: mockWin,
    createElement(t) { const e = makeEl(t); e.ownerDocument = mockDoc; return e; },
  };
  const panel = makeEl("div", "kb-osk-panel");
  panel.ownerDocument = mockDoc;

  const renderer = new VoiceBorderWaveformRenderer();
  renderer.setScalePct(150);
  renderer.setColorHex("#c2a5ff"); // 194, 165, 255
  renderer.attachPanel(panel);

  // Silence frame: wave crest stays near bottom of gapCanvas (gh = round(240 * 0.7) = 168)
  renderer.onVoiceEvent({ phase: "listening", sessionId: 1, level: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0] }, true);
  for (let f = 0; f < 4; f++) { const cb = queuedRaf; queuedRaf = null; cb(2000 + f * 16); }
  const silentCrestHeight = 168 - lastGapMinY;

  // Loud speech frame: wave crest surges dramatically upward and strokes in custom violet RGB (194, 165, 255)
  borderStrokes.length = 0;
  renderer.onVoiceEvent(
    { phase: "listening", sessionId: 1, level: 0.9, bands: [0.85, 0.9, 0.88, 0.82, 0.86, 0.74, 0.65, 0.58] },
    true,
  );
  for (let f = 0; f < 5; f++) { const cb = queuedRaf; queuedRaf = null; cb(2100 + f * 16); }
  const loudCrestHeight = 168 - lastGapMinY;

  assert.ok(silentCrestHeight < 20, `silent inter-key wave must rest low (<20px), got ${silentCrestHeight}`);
  assert.ok(
    loudCrestHeight > silentCrestHeight * 4,
    `loud speech must raise inter-key wave >4x above silence (${loudCrestHeight} vs ${silentCrestHeight})`,
  );
  assert.ok(
    borderStrokes.some((s) => String(s).startsWith("rgba(194, 165, 255,")),
    `custom waveformColor #c2a5ff must drive border strokes, got ${borderStrokes[0]}`,
  );
  renderer.dispose();
});


test("Voice Studio stage uses real ASR pipeline when ready and occludes wave & hold ripples strictly behind keycaps", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const simSrc = fs.readFileSync(path.join(rootDir, "src/appearance/SimulatedOskPreview.tsx"), "utf8");
  const bridgeSrc = fs.readFileSync(path.join(rootDir, "src/appearance/useSimulatedTrackpadBridge.ts"), "utf8");
  const vcSrc = fs.readFileSync(path.join(rootDir, "src/voice/VoiceController.ts"), "utf8");
  const layoutSrc = fs.readFileSync(path.join(rootDir, "src/styles/layout.ts"), "utf8");

  // 1. Real voice pipeline wiring on stage when offline/online ASR is ready
  assert.match(simSrc, /const\s+isLiveVoiceReady\s*=\s*Boolean\(voiceStudio\?\.enabled\s*&&\s*voiceStudio\?\.ready\)/);
  assert.match(simSrc, /voiceStart\(source,\s*false,\s*"prose"\)/);
  assert.match(simSrc, /voiceStop\(\)/);
  assert.match(bridgeSrc, /startStageVoice\?\.\("stage_pad"/);
  assert.match(bridgeSrc, /startStageVoice\?\.\("stage_chord"\)/);
  assert.match(vcSrc, /if\s*\(this\.disposed\s*\|\|\s*evt\.stageOnly\)\s*return;/);

  // 2. Stage z-index contract: keycaps (z-index: 2) strictly occlude border wave & voice-key ripple (z-index: 1)
  assert.match(layoutSrc, /\.kb-fullpage\s+\.kb-sim-keycap,\s*\.kb-fullpage\s+\.kb-sim-ime-pill\s*\{[^}]*z-index:\s*2;/);
  assert.match(layoutSrc, /\.kb-fullpage\s+\.kb-sim-osk\s+\.kb-osk-voice-border\s*\{[^}]*z-index:\s*1;/);
  assert.match(layoutSrc, /\.kb-fullpage\s+\.kb-sim-voice-key-ripple\s*\{[^}]*z-index:\s*1;/);
  assert.equal(layoutSrc.includes(".is-sim-voice-spotlight::before"), false);

  // 3. Canvas2D destination-out keycap silhouette punch-out on both gapCanvas and borderCanvas
  let queuedRaf = null;
  const punchedOps = { border: 0, gap: 0 };
  const makeCtx = (kind) => ({
    globalCompositeOperation: "source-over",
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    closePath() {},
    stroke() {},
    fill() {
      if (this.globalCompositeOperation === "destination-out") {
        punchedOps[kind] += 1;
      }
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
  });
  const makeEl = (tag, cls = "", rect = { left: 0, top: 0, right: 600, bottom: 220, width: 600, height: 220 }) => {
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      className: cls,
      width: 0,
      height: 0,
      isConnected: true,
      style: { borderRadius: "8px", getPropertyValue: () => "#62d9f5" },
      ownerDocument: null,
      get firstChild() { return children[0] ?? null; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { children.push(c); return c; },
      insertBefore(c) { children.unshift(c); return c; },
      remove() {},
      closest() { return el; },
      getBoundingClientRect() { return rect; },
      getContext() {
        return el.className.includes("voice-border") ? makeCtx("border") : makeCtx("gap");
      },
      querySelector(sel) {
        if (sel.includes("kb-osk-layer-voice")) return children.find((c) => c.className === "kb-osk-layer-voice") ?? null;
        if (sel.includes("kb-osk-voice-border")) return children.find((c) => c.className === "kb-osk-voice-border") ?? null;
        if (sel.includes("kb-osk-voice-pill")) return children.find((c) => c.className === "kb-osk-voice-pill") ?? null;
        if (sel.includes("kb-osk-voice-gap-fallback")) return children.find((c) => c.className === "kb-osk-voice-gap-fallback") ?? null;
        return null;
      },
      querySelectorAll() {
        return [
          makeEl("div", "kb-sim-keycap", { left: 8, top: 170, right: 64, bottom: 212, width: 56, height: 42 }),
          makeEl("div", "kb-sim-keycap", { left: 70, top: 170, right: 320, bottom: 212, width: 250, height: 42 }),
        ];
      },
    };
    return el;
  };
  const mockWin = {
    performance: { now: () => 3000 },
    getComputedStyle: () => ({ borderRadius: "10px" }),
    requestAnimationFrame(cb) { queuedRaf = cb; return 1; },
    cancelAnimationFrame() { queuedRaf = null; },
  };
  const mockDoc = {
    defaultView: mockWin,
    createElement(t) { const e = makeEl(t); e.ownerDocument = mockDoc; return e; },
  };
  const panel = makeEl("div", "kb-sim-osk");
  panel.ownerDocument = mockDoc;
  const renderer = new VoiceBorderWaveformRenderer();
  renderer.attachPanel(panel);
  renderer.onVoiceEvent({ phase: "listening", sessionId: 2, level: 0.75, bands: [0.6, 0.7, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3] }, true);
  const cb = queuedRaf;
  queuedRaf = null;
  cb(3016);
  assert.equal(punchedOps.border, 1, "borderCanvas must punch out keycap silhouettes via destination-out");
  assert.equal(punchedOps.gap, 1, "gapCanvas must punch out keycap silhouettes via destination-out");
  renderer.dispose();
});


test("VoiceBorderWaveformRenderer migrates rAF across multi-window visibility changes and auto-resets orphaned listening state", () => {
  let winANow = 90000;
  let winBNow = 2000;
  let rafA = null;
  let rafB = null;
  let canceledA = 0;
  let autoResets = 0;

  const makeMockCtx = () => ({
    globalCompositeOperation: "source-over",
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    closePath() {},
    stroke() {},
    fill() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
  });

  const makePanel = (doc, rect = { width: 600, height: 220, left: 0, top: 0, right: 600, bottom: 220 }) => {
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: "DIV",
      className: "kb-osk-panel",
      isConnected: true,
      ownerDocument: doc,
      style: { borderRadius: "10px", getPropertyValue: () => "#62d9f5" },
      get firstChild() { return children[0] ?? null; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { children.push(c); return c; },
      insertBefore(c) { children.unshift(c); return c; },
      remove() {},
      closest() { return el; },
      getBoundingClientRect() { return rect; },
      getContext() { return makeMockCtx(); },
      querySelector(sel) {
        if (sel.includes("kb-osk-voice-border")) return children.find((c) => c.className === "kb-osk-voice-border") ?? null;
        if (sel.includes("kb-osk-voice-pill")) return children.find((c) => c.className === "kb-osk-voice-pill") ?? null;
        if (sel.includes("kb-osk-voice-gap-fallback")) return children.find((c) => c.className === "kb-osk-voice-gap-fallback") ?? null;
        return null;
      },
      querySelectorAll() { return []; },
    };
    return el;
  };

  const docA = { visibilityState: "visible", defaultView: null, createElement: null };
  const winA = {
    performance: { now: () => winANow },
    getComputedStyle: () => ({ borderRadius: "10px" }),
    requestAnimationFrame(cb) { rafA = cb; return 11; },
    cancelAnimationFrame() { canceledA += 1; rafA = null; },
  };
  docA.defaultView = winA;
  docA.createElement = () => makePanel(docA);

  const docB = { visibilityState: "visible", defaultView: null, createElement: null };
  const winB = {
    performance: { now: () => winBNow },
    getComputedStyle: () => ({ borderRadius: "10px" }),
    requestAnimationFrame(cb) { rafB = cb; return 22; },
    cancelAnimationFrame() { rafB = null; },
  };
  docB.defaultView = winB;
  docB.createElement = () => makePanel(docB);

  const panelA = makePanel(docA);
  const panelB = makePanel(docB);
  const renderer = new VoiceBorderWaveformRenderer(() => {
    autoResets += 1;
  });

  // 1. Attach panelA on winA and enter listening; then hide docA and attach panelB on winB (different performance.now origin!)
  renderer.attachPanel(panelA);
  renderer.onVoiceEvent({ phase: "listening", sessionId: 1, level: 0.4 }, true);
  assert.ok(typeof rafA === "function");

  docA.visibilityState = "hidden";
  renderer.attachPanel(panelB);
  assert.ok(canceledA >= 1, "stalled hidden window rAF must be canceled when migrating to visible window");
  assert.ok(typeof rafB === "function", "rAF loop must migrate to visible window winB");

  // 2. Committed sweep expires cleanly on winB despite winA=90000 vs winB=2000 clock rebase
  renderer.onVoiceEvent({ phase: "committed", sessionId: 1, text: "测试" }, true);
  assert.equal(panelB.getAttribute("data-kb-voice-active"), "1");
  winBNow += VOICE_COMMIT_SWEEP_MS + 20;
  const sweepTick = rafB;
  rafB = null;
  sweepTick(winBNow);
  assert.equal(renderer.getPhase(), "idle");
  assert.equal(panelB.getAttribute("data-kb-voice-active"), null);

  // 3. Stale orphaned listening state (> VOICE_STALE_LISTENING_MS without backend frames) auto-resets and fires onAutoReset
  renderer.onVoiceEvent({ phase: "listening", sessionId: 2, level: 0.2 }, true);
  assert.equal(panelB.getAttribute("data-kb-voice-active"), "1");
  winBNow += VOICE_STALE_LISTENING_MS + 50;
  const staleTick = rafB;
  rafB = null;
  staleTick(winBNow);
  assert.equal(renderer.getPhase(), "idle");
  assert.equal(panelB.getAttribute("data-kb-voice-active"), null);
  assert.equal(autoResets, 1, "stale listening watchdog must notify VoiceController via onAutoReset");

  renderer.dispose();
});

test("VoiceController releases Gamepad A (button=1) PTT cleanly, ignores D-pad on voice key, recovers when voiceStop returns stopping:false, and cancels on OSK collapse", async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rpcCalls = [];
  let nextStopResponse = { ok: true, sessionId: 1, stopping: true };

  const rpcLayer = Layer.succeed(KbRpc, {
    getState: () => Effect.die("unused"),
    setTriggerWatch: () => Effect.succeed({ ok: true, active: false, thresholdPct: 35, device: null }),
    voiceStart: (source, _dev, ctx) =>
      Effect.sync(() => {
        rpcCalls.push({ op: "start", source, ctx });
        return { ok: true, sessionId: 1 };
      }),
    voiceStop: () =>
      Effect.sync(() => {
        rpcCalls.push({ op: "stop" });
        return nextStopResponse;
      }),
    voiceCancel: () =>
      Effect.sync(() => {
        rpcCalls.push({ op: "cancel" });
        return { ok: true };
      }),
  });
  const eventsLayer = Layer.succeed(KbEvents, {
    subscribeSoftTrigger: () => Effect.void,
    subscribeVoiceState: () => Effect.void,
  });
  const app = createKeyboardBuddyApp(Layer.mergeAll(rpcLayer, eventsLayer));

  // Minimal DOM + EventTarget harness for VoiceController.attachBinding
  const makeTarget = () => {
    const map = new Map();
    return {
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        map.get(type)?.delete(fn);
      },
      dispatch(ev) {
        for (const fn of Array.from(map.get(ev.type) ?? [])) {
          fn(ev);
          if (ev._immediateStopped) break;
        }
      },
    };
  };

  let panelRect = { width: 376, height: 180, left: 0, top: 0, right: 376, bottom: 180 };
  let vkmShowing = true;
  const vkmListeners = new Set();

  const docTarget = makeTarget();
  const panelTarget = makeTarget();
  let fakeClockOffsetMs = 0;
  let computedVisibility = "visible";
  let computedDisplay = "block";
  let lastRafCb = null;
  const mutationCallbacks = new Set();
  class MockMutationObserver {
    constructor(cb) {
      this._cb = cb;
    }
    observe() {
      mutationCallbacks.add(this._cb);
    }
    disconnect() {
      mutationCallbacks.delete(this._cb);
    }
  }
  const mockWin = {
    MutationObserver: MockMutationObserver,
    performance: { now: () => Date.now() + fakeClockOffsetMs },
    getComputedStyle: () => ({
      borderRadius: "10px",
      visibility: computedVisibility,
      display: computedDisplay,
      opacity: "1",
    }),
    requestAnimationFrame: (cb) => {
      lastRafCb = cb;
      return 1;
    },
    cancelAnimationFrame: () => {},
  };

  const makeSimpleEl = (tag, cls = "") => {
    const attrs = new Map();
    return {
      tagName: tag.toUpperCase(),
      className: cls,
      width: 0,
      height: 0,
      textContent: "",
      style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "#62d9f5" },
      ownerDocument: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      remove() {},
      getContext() {
        return {
          globalCompositeOperation: "source-over",
          clearRect() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          quadraticCurveTo() {},
          closePath() {},
          stroke() {},
          fill() {},
          createLinearGradient: () => ({ addColorStop() {} }),
        };
      },
    };
  };

  const doc = {
    visibilityState: "visible",
    defaultView: mockWin,
    head: { appendChild() {} },
    documentElement: { appendChild() {} },
    querySelector: () => null,
    createElement(tag) {
      const e = makeSimpleEl(tag);
      e.ownerDocument = doc;
      return e;
    },
    addEventListener: docTarget.addEventListener,
    removeEventListener: docTarget.removeEventListener,
  };

  const voiceKeyEl = {
    getAttribute(k) { return k === "data-key" ? "SwitchKeys_Layout" : null; },
    setAttribute() {},
    removeAttribute() {},
    closest(sel) { return sel === "[data-key]" ? voiceKeyEl : null; },
  };

  const panelAttrs = new Map();
  const panelChildren = [];
  const panel = {
    isConnected: true,
    ownerDocument: doc,
    style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "#62d9f5" },
    get firstChild() { return panelChildren[0] ?? null; },
    contains(node) { return node === voiceKeyEl || node === panel; },
    setAttribute(k, v) { panelAttrs.set(k, String(v)); },
    getAttribute(k) { return panelAttrs.get(k) ?? null; },
    removeAttribute(k) { panelAttrs.delete(k); },
    appendChild(c) { panelChildren.push(c); return c; },
    insertBefore(c) { panelChildren.unshift(c); return c; },
    closest() { return panel; },
    getBoundingClientRect() { return panelRect; },
    querySelector(sel) {
      if (sel === '[data-key="SwitchKeys_Layout"]') return voiceKeyEl;
      if (sel.includes("kb-osk-voice-border")) return panelChildren.find((c) => c.className === "kb-osk-voice-border") ?? null;
      if (sel.includes("kb-osk-voice-pill")) return panelChildren.find((c) => c.className === "kb-osk-voice-pill") ?? null;
      if (sel.includes("kb-osk-voice-gap-fallback")) return panelChildren.find((c) => c.className === "kb-osk-voice-gap-fallback") ?? null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-kb-voice-key="1"]') return [voiceKeyEl];
      return [];
    },
    addEventListener: panelTarget.addEventListener,
    removeEventListener: panelTarget.removeEventListener,
  };

  const binding = {
    id: 77,
    root: panel,
    keyboard: { m_keyboardDiv: panel },
    padButtons: { left: 19, right: 21 },
    manager: {
      m_ownerWindow: mockWin,
      m_bIsVirtualKeyboardShowing: {
        get Value() { return vkmShowing; },
        Subscribe(fn) {
          vkmListeners.add(fn);
          return () => vkmListeners.delete(fn);
        },
      },
      HandleVirtualKeyDown() {},
    },
  };

  const vc = new VoiceController(app);
  vc.setState({
    voice: {
      enabled: true,
      mode: "local",
      offlineInstalled: true,
      waveformEnabled: true,
      holdKey: "SwitchKeys_Layout",
      physicalShortcut: "both",
    },
    bundles: [{ id: "voice-zh-offline", installed: true, enabled: true }],
  });
  // Directly attach our test binding
  vc.attachBinding(binding);

  const makeVgpEvent = (type, button, source = 1, target = voiceKeyEl) => ({
    type,
    target,
    detail: { button, source },
    defaultPrevented: false,
    _immediateStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this._immediateStopped = true; },
  });

  // 1. D-pad Down (button = 10) on focused voice key MUST NOT be swallowed or start PTT
  const dpadEv = makeVgpEvent("vgp_onbuttondown", 10, 1);
  panelTarget.dispatch(dpadEv);
  assert.equal(dpadEv.defaultPrevented, false, "D-pad navigation on voice key must pass through");

  // 2. Gamepad A (button = 1, source = 1) hold >= VOICE_KEY_HOLD_MS starts PTT, and releasing A stops PTT + recovers if stopping:false
  nextStopResponse = { ok: true, sessionId: 0, stopping: false };
  const aDown = makeVgpEvent("vgp_onbuttondown", 1, 1);
  panelTarget.dispatch(aDown);
  assert.equal(aDown.defaultPrevented, true);
  await sleep(VOICE_KEY_HOLD_MS + 35);
  assert.equal(rpcCalls.filter((c) => c.op === "start").length, 1);
  assert.equal(panel.getAttribute("data-kb-voice-active"), "1", "optimistic ● REC must activate on hold");

  // Release Gamepad A (even if focus target moved off voiceKeyEl onto doc!)
  const aUp = makeVgpEvent("vgp_onbuttonup", 1, 1, panel);
  docTarget.dispatch(aUp);
  await sleep(20);
  assert.equal(rpcCalls.filter((c) => c.op === "stop").length, 1, "releasing A button must call voiceStop()");
  assert.equal(
    panel.getAttribute("data-kb-voice-active"),
    null,
    "when voiceStop returns stopping:false, orphaned ● REC waveform must clear immediately",
  );

  // 3. Subsequent Gamepad A hold works immediately (padVoiceHand & pttHeld were unlocked) and OSK collapse cancels PTT
  nextStopResponse = { ok: true, sessionId: 2, stopping: true };
  panelTarget.dispatch(makeVgpEvent("vgp_onbuttondown", 1, 1));
  await sleep(VOICE_KEY_HOLD_MS + 35);
  assert.equal(rpcCalls.filter((c) => c.op === "start").length, 2, "second hold must not be blocked by stale padVoiceHand");
  assert.equal(panel.getAttribute("data-kb-voice-active"), "1");

  // Simulate SteamOS hiding/collapsing the OSK mid-hold without DOM unmount
  vkmShowing = false;
  panelRect = { width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 };
  for (const fn of vkmListeners) fn();
  await sleep(20);
  assert.equal(rpcCalls.filter((c) => c.op === "cancel").length, 1, "OSK hide mid-hold must cancel PTT");
  assert.equal(panel.getAttribute("data-kb-voice-active"), null, "OSK hide must clear stuck data-kb-voice-active");

  // 4. [B07] PTT released into transcribing phase (pttHeld === false, inFlightTranscribing === true) -> OSK hide MUST send voiceCancel!
  let injectedVirtualText = [];
  binding.manager.HandleVirtualKeyDown = (txt) => {
    injectedVirtualText.push(txt);
  };
  vkmShowing = true;
  panelRect = { width: 640, height: 260, left: 100, top: 240, right: 740, bottom: 500 };
  for (const fn of vkmListeners) fn();
  await sleep(10);

  nextStopResponse = { ok: true, sessionId: 3, stopping: true };
  panelTarget.dispatch(makeVgpEvent("vgp_onbuttondown", 1, 1));
  await sleep(VOICE_KEY_HOLD_MS + 35);
  assert.equal(rpcCalls.filter((c) => c.op === "start").length, 3);

  // User releases PTT normally -> voiceStop enters in-flight transcribing phase (pttHeld === false)
  docTarget.dispatch(makeVgpEvent("vgp_onbuttonup", 1, 1, panel));
  await sleep(20);
  assert.equal(rpcCalls.filter((c) => c.op === "stop").length, 2, "releasing PTT enters transcribing");
  app.emitVoiceStateForTest?.({ phase: "transcribing", sessionId: 3, durationMs: 420 });
  await sleep(10);
  assert.equal(rpcCalls.filter((c) => c.op === "cancel").length, 1, "no cancel yet while OSK remains visible");

  // Now OSK hides/collapses while transcribing is still in flight -> MUST unconditionally fire voiceCancel!
  vkmShowing = false;
  panelRect = { width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 };
  for (const fn of vkmListeners) fn();
  await sleep(20);
  assert.equal(
    rpcCalls.filter((c) => c.op === "cancel").length,
    2,
    "OSK hide during post-release transcribing phase MUST send voiceCancel RPC",
  );
  assert.equal(panel.getAttribute("data-kb-voice-active"), null);

  // Even if a stale committed frame arrived while panel is hidden, HandleVirtualKeyDown must never fire!
  app.emitVoiceStateForTest?.({
    phase: "committed",
    sessionId: 3,
    text: "隐藏后残影",
    committedViaIbus: false,
  });
  await sleep(10);
  assert.deepEqual(injectedVirtualText, [], "hidden OSK must never inject committed text via HandleVirtualKeyDown");

  // 5. [B07 Round-2] Waveform 35s `onAutoReset` safety timeout while active MUST emit `voiceCancel` RPC!
  vkmShowing = true;
  computedVisibility = "visible";
  computedDisplay = "block";
  panelRect = { width: 640, height: 260, left: 100, top: 240, right: 740, bottom: 500 };
  for (const fn of vkmListeners) fn();
  await sleep(10);

  nextStopResponse = { ok: true, sessionId: 4, stopping: true };
  panelTarget.dispatch(makeVgpEvent("vgp_onbuttondown", 1, 1));
  await sleep(VOICE_KEY_HOLD_MS + 35);
  assert.equal(rpcCalls.filter((c) => c.op === "start").length, 4);
  docTarget.dispatch(makeVgpEvent("vgp_onbuttonup", 1, 1, panel));
  await sleep(20);
  assert.equal(rpcCalls.filter((c) => c.op === "stop").length, 3);
  app.emitVoiceStateForTest?.({ phase: "transcribing", sessionId: 4, durationMs: 450 });
  await sleep(10);
  const cancelsBeforeAutoReset = rpcCalls.filter((c) => c.op === "cancel").length;
  // Advance fake performance.now() by 36,000ms (>= VOICE_STALE_TRANSCRIBING_MS = 35,000ms) and tick waveform rAF
  fakeClockOffsetMs += 36_000;
  assert.equal(typeof lastRafCb, "function", "waveform rAF loop must be scheduled during transcribing");
  lastRafCb(mockWin.performance.now());
  await sleep(20);
  assert.equal(
    rpcCalls.filter((c) => c.op === "cancel").length,
    cancelsBeforeAutoReset + 1,
    "B07: 35s waveform onAutoReset during active transcribing MUST emit voiceCancel RPC to keep backend synchronized",
  );

  // 6. [B07 Round-2] CSS `visibility: hidden` (even when VKM showing=true & bounding rect is non-zero!) MUST trigger `voiceCancel`!
  nextStopResponse = { ok: true, sessionId: 5, stopping: true };
  panelTarget.dispatch(makeVgpEvent("vgp_onbuttondown", 1, 1));
  await sleep(VOICE_KEY_HOLD_MS + 35);
  assert.equal(rpcCalls.filter((c) => c.op === "start").length, 5);
  docTarget.dispatch(makeVgpEvent("vgp_onbuttonup", 1, 1, panel));
  await sleep(20);
  app.emitVoiceStateForTest?.({ phase: "transcribing", sessionId: 5, durationMs: 500 });
  await sleep(10);
  const cancelsBeforeCssHide = rpcCalls.filter((c) => c.op === "cancel").length;

  // Panel keeps non-zero bounding rect & vkmShowing === true, but CSS computed/inline visibility becomes "hidden"
  computedVisibility = "hidden";
  panel.style.visibility = "hidden";
  for (const cb of mutationCallbacks) cb([]);
  await sleep(20);
  assert.equal(
    rpcCalls.filter((c) => c.op === "cancel").length,
    cancelsBeforeCssHide + 1,
    "B07: CSS visibility:hidden panel hide during active voice session MUST fire voiceCancel RPC",
  );

  // Stale committed frame while visibility:hidden must ALSO be blocked from HandleVirtualKeyDown
  app.emitVoiceStateForTest?.({
    phase: "committed",
    sessionId: 5,
    text: "CSS隐藏后绝不上屏",
    committedViaIbus: false,
  });
  await sleep(10);
  assert.deepEqual(injectedVirtualText, [], "CSS visibility:hidden panel must block HandleVirtualKeyDown");

  // 7. [Astra Final A.5] Gamepad hold STILL held (`padVoiceLatched === true`, `pttHeld === true`) when waveform
  //    `onAutoReset` fires MUST send `voiceCancel` RPC EXACTLY ONCE (not twice via `resetHolds(false)` + `handleWaveformAutoReset`)!
  computedVisibility = "visible";
  panel.style.visibility = "visible";
  for (const cb of mutationCallbacks) cb([]);
  await sleep(10);

  const startsBeforeHoldTimeout = rpcCalls.filter((c) => c.op === "start").length;
  panelTarget.dispatch(makeVgpEvent("vgp_onbuttondown", 1, 1));
  await sleep(VOICE_KEY_HOLD_MS + 35);
  assert.equal(rpcCalls.filter((c) => c.op === "start").length, startsBeforeHoldTimeout + 1);
  const cancelsBeforeHoldAutoReset = rpcCalls.filter((c) => c.op === "cancel").length;
  const stopsBeforeHoldAutoReset = rpcCalls.filter((c) => c.op === "stop").length;

  // Advance clock past VOICE_STALE_LISTENING_MS (3,500ms) while gamepad button 1 is STILL held down!
  fakeClockOffsetMs += 4_500;
  assert.equal(typeof lastRafCb, "function", "waveform rAF loop must be active while listening");
  lastRafCb(mockWin.performance.now());
  await sleep(25);
  assert.equal(
    rpcCalls.filter((c) => c.op === "cancel").length,
    cancelsBeforeHoldAutoReset + 1,
    "A.5: waveform onAutoReset during active gamepad hold MUST emit exactly 1 voiceCancel RPC (zero duplicates!)",
  );

  // Releasing gamepad button 1 after auto-reset must be a clean no-op (0 extra stop or cancel RPCs)
  docTarget.dispatch(makeVgpEvent("vgp_onbuttonup", 1, 1, panel));
  await sleep(20);
  assert.equal(rpcCalls.filter((c) => c.op === "cancel").length, cancelsBeforeHoldAutoReset + 1);
  assert.equal(rpcCalls.filter((c) => c.op === "stop").length, stopsBeforeHoldAutoReset);

  vc.dispose();
  await app.dispose();
});
