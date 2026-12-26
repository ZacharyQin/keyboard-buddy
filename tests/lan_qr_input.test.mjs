import test from "node:test";
import assert from "node:assert/strict";
import { Effect, Layer } from "effect";

import { encodeQrMatrix, qrToSvgPath } from "../src/qr/qrCode.ts";
import { LanInputController } from "../src/lan/LanInputController.ts";
import { createKeyboardBuddyApp } from "../src/effect/runtime.ts";
import { KbEvents, KbRpc } from "../src/effect/services.ts";

function makeFakeInput(initialValue = "", selectionStart = initialValue.length) {
  let val = initialValue;
  const events = [];
  let submitted = 0;
  const el = {
    nodeName: "INPUT",
    tagName: "INPUT",
    type: "text",
    disabled: false,
    isConnected: true,
    selectionStart,
    selectionEnd: selectionStart,
    selectionDirection: "none",
    form: {
      requestSubmit() {
        submitted += 1;
      },
    },
    get value() {
      return val;
    },
    set value(next) {
      val = String(next);
    },
    setSelectionRange(s, e, d = "none") {
      this.selectionStart = s;
      this.selectionEnd = e;
      this.selectionDirection = d;
    },
    dispatchEvent(ev) {
      events.push(ev.type);
      return true;
    },
    getSubmittedCount() {
      return submitted;
    },
    getEvents() {
      return events;
    },
  };
  return el;
}

function makeTestApp() {
  const rpcLayer = Layer.succeed(KbRpc, /** @type {any} */ ({ setTriggerWatch: () => Effect.succeed({ ok: true, active: false, thresholdPct: 35, device: null }) }));
  const eventsLayer = Layer.succeed(KbEvents, {
    subscribeSoftTrigger: () => Effect.void,
  });
  return createKeyboardBuddyApp(Layer.mergeAll(rpcLayer, eventsLayer));
}

test("encodeQrMatrix & qrToSvgPath generate deterministic ISO/IEC 18004 SVG paths for LAN companion URLs", () => {
  const url = "http://192.168.31.88:51420/i/9a3f01c8e74b2d19a4f80193c2b7e6d5";
  const m1 = encodeQrMatrix(url);
  const m2 = encodeQrMatrix(url);
  assert.equal(m1.size, m2.size);
  assert.ok(m1.version >= 3 && m1.version <= 6);
  const svg = qrToSvgPath(m1, 2);
  assert.equal(svg.viewBoxSize, m1.size + 4);
  assert.match(svg.d, /^M\d+ \d+h\d+v1h-\d+z/);
  assert.equal(svg.d, qrToSvgPath(m2, 2).d);
});

test("LanInputController streams live character deltas, autocorrect backspaces, clamped caret scrub, delete, and submit on DOM inputs", async () => {
  const app = makeTestApp();
  const input = makeFakeInput("", 0);
  const doc = /** @type {any} */ ({
    activeElement: input,
    hasFocus: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  });

  const ctrl = new LanInputController(app, {
    getDocuments: () => [doc],
    getActiveVkm: () => undefined,
    getSteamInput: () => undefined,
  });

  try {
    // 1. Character-by-character live stream ("你" -> "好" -> "世" -> "界")
    for (const ch of ["你", "好", "世", "界"]) {
      app.emitLanInputActionForTest({ sessionId: 1, kind: "delta", bs: 0, text: ch });
    }
    assert.equal(input.value, "你好世界");
    assert.equal(input.selectionStart, 4);

    // 2. Dedup when already committed via IBus D-Bus (bs === 0 && committedViaIbus === true)
    app.emitLanInputActionForTest({
      sessionId: 1,
      kind: "delta",
      bs: 0,
      text: "重复",
      committedViaIbus: true,
    });
    assert.equal(input.value, "你好世界");

    // 3. Phone autocorrect / delta replacement (bs: 2, text: "朋友" -> "你好朋友")
    app.emitLanInputActionForTest({ sessionId: 1, kind: "delta", bs: 2, text: "朋友" });
    assert.equal(input.value, "你好朋友");

    // 4. Remote cursor scrubbing left 2 chars + clamped boundary overshoot protection
    app.emitLanInputActionForTest({ sessionId: 1, kind: "key", key: "ArrowLeft", count: 2 });
    assert.equal(input.selectionStart, 2);

    // Insert mid-sentence at moved caret!
    app.emitLanInputActionForTest({ sessionId: 1, kind: "delta", bs: 0, text: "新" });
    assert.equal(input.value, "你好新朋友");
    assert.equal(input.selectionStart, 3);

    // Remote Backspace deletes "新" before caret; remote Forward Delete deletes "朋" after caret
    app.emitLanInputActionForTest({ sessionId: 1, kind: "key", key: "Backspace", count: 1 });
    assert.equal(input.value, "你好朋友");
    app.emitLanInputActionForTest({ sessionId: 1, kind: "key", key: "Delete", count: 1 });
    assert.equal(input.value, "你好友");

    // Clamp massive ArrowLeft overshoot at 0 without throwing or escaping
    app.emitLanInputActionForTest({ sessionId: 1, kind: "key", key: "ArrowLeft", count: 16 });
    assert.equal(input.selectionStart, 0);
    app.emitLanInputActionForTest({ sessionId: 1, kind: "key", key: "End", count: 1 });
    assert.equal(input.selectionStart, 3);

    // 5. Remote Enter triggers form submit!
    app.emitLanInputActionForTest({ sessionId: 1, kind: "key", key: "Enter", count: 1 });
    assert.equal(input.getSubmittedCount(), 1);
  } finally {
    ctrl.dispose();
    await app.dispose();
  }
});

test("LanInputController falls back to SteamClient.Input Gamescope control bytes & HID usage keys when OSK is closed in 3D games", async () => {
  const app = makeTestApp();
  const sentWire = [];
  const hidEvents = [];

  const ctrl = new LanInputController(app, {
    getDocuments: () => [],
    getActiveVkm: () => undefined,
    getSteamInput: () => ({
      ControllerKeyboardSendText: (s) => sentWire.push(s),
      ControllerKeyboardSetKeyState: (k, down) => hidEvents.push([k, down]),
    }),
  });

  try {
    app.emitLanInputActionForTest({ sessionId: 2, kind: "delta", bs: 1, text: "gg" });
    app.emitLanInputActionForTest({ sessionId: 2, kind: "key", key: "ArrowLeft", count: 2 });
    app.emitLanInputActionForTest({ sessionId: 2, kind: "key", key: "Delete", count: 1 });
    app.emitLanInputActionForTest({ sessionId: 2, kind: "key", key: "Enter", count: 1 });

    assert.deepEqual(sentWire, ["\x02", "gg", "\x03", "\x03", "\x01"]);
    assert.deepEqual(hidEvents, [
      [76, true],
      [76, false],
    ]);
  } finally {
    ctrl.dispose();
    await app.dispose();
  }
});

test("computeCornerResizeStep locks opposite corner and round-trips through computeFloatingPlacement with 0px jump", async () => {
  const { computeCornerResizeStep, estimateOskKeysBodyHeight } = await import("../src/osk-core/resize-math.ts");
  const { computeFloatingPlacement } = await import("../src/appearance/themes.ts");

  const vw = 854;
  const vh = 534;
  const startWidthPct = 54;
  const startKeyH = 42;
  const startBodyH = estimateOskKeysBodyHeight(startKeyH, 4, true, 5);
  const startPlaced = computeFloatingPlacement({
    viewportWidth: vw,
    viewportHeight: vh,
    panelHeight: startBodyH,
    widthPct: startWidthPct,
    anchor: "custom",
    customX: 0.4,
    customY: 0.45,
  });

  // 1. Pulling bottom-right (br) right +120px and down +30px locks top-left (left, bodyTop)
  const br = computeCornerResizeStep({
    corner: "br",
    viewportWidth: vw,
    viewportHeight: vh,
    startLeft: startPlaced.left,
    startBodyTop: startPlaced.top,
    startWidth: startPlaced.targetWidth,
    startWidthPct,
    startKeyHeightPx: startKeyH,
    dx: 120,
    dy: 30,
    keyGapPx: 4,
    compactLayout: true,
  });
  assert.equal(br.left, startPlaced.left);
  assert.equal(br.bodyTop, startPlaced.top);
  assert.ok(br.widthPct > startWidthPct);
  assert.ok(br.keyHeightPx > startKeyH);

  const brPlaced = computeFloatingPlacement({
    viewportWidth: vw,
    viewportHeight: vh,
    panelHeight: br.keysBodyHeight,
    widthPct: br.widthPct,
    anchor: br.anchor,
    customX: br.customX,
    customY: br.customY,
  });
  assert.equal(brPlaced.left, br.left);
  assert.equal(brPlaced.top, br.bodyTop);

  // 2. Pulling bottom-left (bl) left -95px and up -25px locks top-right (right = left + targetWidth, bodyTop)
  const startRight = startPlaced.left + startPlaced.targetWidth;
  const bl = computeCornerResizeStep({
    corner: "bl",
    viewportWidth: vw,
    viewportHeight: vh,
    startLeft: startPlaced.left,
    startBodyTop: startPlaced.top,
    startWidth: startPlaced.targetWidth,
    startWidthPct,
    startKeyHeightPx: startKeyH,
    dx: -95,
    dy: -25,
    keyGapPx: 4,
    compactLayout: true,
  });
  assert.ok(Math.abs(bl.left + bl.targetWidth - startRight) <= 4);
  assert.equal(bl.bodyTop, startPlaced.top);
  assert.ok(bl.widthPct > startWidthPct);
  assert.ok(bl.keyHeightPx < startKeyH);

  const blPlaced = computeFloatingPlacement({
    viewportWidth: vw,
    viewportHeight: vh,
    panelHeight: bl.keysBodyHeight,
    widthPct: bl.widthPct,
    anchor: bl.anchor,
    customX: bl.customX,
    customY: bl.customY,
  });
  assert.equal(blPlaced.left, bl.left);
  assert.equal(blPlaced.top, bl.bodyTop);
});

test("ingestServerState broadcasts remote LAN Keyboard Tuner updates immediately to effectiveState subscribers", async () => {
  const app = makeTestApp();
  const observedWidths = [];
  const unsub = app.subscribeEffectiveState((st) => {
    if (st?.appearance?.widthPct) observedWidths.push(st.appearance.widthPct);
  });
  try {
    app.ingestServerState({
      enabled: true,
      deployed: true,
      phraseCount: 0,
      cdnBaseUrl: "",
      mirrorPrefix: "",
      enabledAddons: [],
      repositories: [],
      bundles: [],
      runtime: { installed: true, cdnBaseUrl: "" },
      ibus: { dropinInstalled: true, serviceActive: true, launcherReady: true },
      task: { status: "idle", phase: "", message: "", progress: 0 },
      swipe: { enabled: true, touchEnabled: true, padsEnabled: false, trailEnabled: true, enLexiconInstalled: false, enLexiconEnabled: true, traceRecordingEnabled: false, recordedTracesCount: 0, recordedTracesBytes: 0 },
      voice: { enabled: true, mode: "local", offlineInstalled: false, provider: "openai_compat", baseUrl: "", model: "", language: "zh", prompt: "", holdKey: "SwitchKeys_Layout", physicalShortcut: "both", waveformEnabled: true, waveformOpacityPct: 38, hasApiKey: false, apiKeyMasked: "", devRecordingEnabled: false, devRecordingsCount: 0, devRecordingsBytes: 0 },
      cursor: { spaceCursorEnabled: true },
      appearance: {
        enabled: true,
        floating: true,
        layoutPreset: "custom",
        compactLayout: true,
        passiveTouchFocus: true,
        widthPct: 64,
        keyHeightPx: 41,
        scale: 0.64,
        anchor: "custom",
        customX: 0.5,
        customY: 0.85,
        dragBarEnabled: true,
        themeId: "kb-slate-glass",
        customAccentColor: "#62d9f5",
        customBackplateColor: "#181d26",
        customKeyColor: "#232a36",
        bgOpacity: 0.9,
        keyOpacity: 0.92,
        pointerOpacity: 0.9,
        backdropBlurPx: 12,
        keyRadiusPx: 9,
        keyGapPx: 4,
        wallpaperId: "",
        wallpaperScrim: 0.45,
        wallpaperBlurPx: 2,
        wallpaperFit: "cover",
        wallpaperPosY: 50,
        trackpadDirectEnabled: true,
        trackpadScaleX: 1.65,
        trackpadScaleY: 1.55,
        trackpadThumbBias: 0.06,
        trackpadTriggerSoftPullPct: 35,
        wallpapers: [],
      },
    });
    assert.deepEqual(observedWidths, [64]);
  } finally {
    unsub();
    await app.dispose();
  }
});

test("LanInputController handles Rime / handwriting inline preedit replacement (tentative ASCII letters replaced atomically by selected Chinese phrase)", async () => {
  const app = makeTestApp();
  const sentWire = [];
  const ctrl = new LanInputController(app, {
    getDocuments: () => [],
    getActiveVkm: () => undefined,
    getSteamInput: () => ({
      ControllerKeyboardSendText: (s) => sentWire.push(s),
    }),
  });
  try {
    // 1. Inline preedit / handwriting streams tentative letters 'n', 'i', 'h', 'a', 'o'
    for (const ch of ["n", "i", "h", "a", "o"]) {
      app.emitLanInputActionForTest({ sessionId: 9, kind: "delta", bs: 0, text: ch, committedViaIbus: false });
    }
    // 2. User picks candidate "你好": browser diffs "nihao" -> "你好" => { bs: 5, text: "你好" }
    app.emitLanInputActionForTest({ sessionId: 9, kind: "delta", bs: 5, text: "你好", committedViaIbus: false });
    assert.deepEqual(sentWire, ["n", "i", "h", "a", "o", "\x02", "\x02", "\x02", "\x02", "\x02", "你好"]);
  } finally {
    ctrl.dispose();
    await app.dispose();
  }
});


test("Corner resize keeps transform:none during drag, resize button is transparent at rest, and 320ms dragbar hold is removed", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { buildOskStyleSheetText } = await import("../src/appearance/osk-stylesheet.ts");
  const { kbLayoutUtilityStyles } = await import("../src/styles/layout.ts");

  const oskCss = buildOskStyleSheetText();
  // 1. Corner resize must NOT lose transform: none !important when data-kb-dragging="1" (only position-drag uses transform)
  assert.ok(
    oskCss.includes('[data-kb-floating="1"]:not([data-kb-pos-dragging="1"]) [data-kb-osk-panel="1"]'),
    "OSK stylesheet must keep transform: none !important during corner resize (gated on data-kb-pos-dragging, not data-kb-dragging)",
  );
  assert.ok(!oskCss.includes('[data-kb-floating="1"]:not([data-kb-dragging="1"]) [data-kb-osk-panel="1"]'));

  // 2. Resize button at rest has transparent background & border on both Real OSK and Appearance Studio Stage
  const realBtnBlock = oskCss.split(".kb-osk-resize-btn {")[1]?.split("}")[0] || "";
  assert.ok(realBtnBlock.includes("background: transparent;"), "Real OSK resize button must be transparent at rest");
  assert.ok(realBtnBlock.includes("border: 1px solid transparent;"), "Real OSK resize button border must be transparent at rest");

  const simBtnBlock = kbLayoutUtilityStyles.split(".kb-sim-resize-btn {")[1]?.split("}")[0] || "";
  assert.ok(simBtnBlock.includes("background: transparent;"), "Simulated OSK resize button must be transparent at rest");
  assert.ok(simBtnBlock.includes("border: 1px solid transparent;"), "Simulated OSK resize button border must be transparent at rest");

  // 3. 320ms dragbar hold-to-resize timer is removed across Real OSK, Simulated Stage, and LAN 16:10 Stage
  const rootDir = process.cwd();
  const ctrlSrc = fs.readFileSync(path.join(rootDir, "src/appearance/OskAppearanceController.ts"), "utf8");
  const simSrc = fs.readFileSync(path.join(rootDir, "src/appearance/SimulatedOskPreview.tsx"), "utf8");
  const lanPageSrc = fs.readFileSync(path.join(rootDir, "backend-rs/src/lan_input_page.rs"), "utf8");
  assert.ok(!ctrlSrc.includes("holdUnlockTimer"), "holdUnlockTimer must be removed from OskAppearanceController");
  assert.ok(!simSrc.includes("simHoldTimerRef"), "simHoldTimerRef must be removed from SimulatedOskPreview");
  assert.ok(!lanPageSrc.includes("sDrag.hold"), "sDrag.hold must be removed from lan_input_page.rs");
});
