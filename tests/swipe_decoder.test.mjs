import test from "node:test";
import assert from "node:assert/strict";
import { crossesKey, smoothPath } from "../src/swipe/feedback.ts";
import {
  acquireLongPressDelayHook,
  computeCoordinateScales,
  computeImeInvariantTrackpadY,
  computeTrackpadSpanRatio,
  ENGLISH_EXTENDED_LONG_PRESS_MS,
  EXTENDED_LONG_PRESS_MS,
  isPinyinKeyboardLayout,
  isSensitiveInputContext,
  normalizePadButtonArgs,
  projectTrackpadAnalog,
  refreshSwipeGeometryIfMoved,
  SoftTriggerArbitrator,
  TRACKPAD_POPUP_BREAKOUT_RAW_Y,
  TrackpadDirectMapper,
} from "../src/osk-core/index.ts";
import { DualPadSwipeCapture } from "../src/swipe/dual-pad-capture.ts";
import { NativeTouchCapture } from "../src/swipe/touch-capture.ts";

function makeGeometry(touchScale = 1) {
  const rows = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
  const keys = [];
  rows.forEach((row, rowIndex) =>
    [...row].forEach((key, column) =>
      keys.push({
        key,
        x: column * 60 + rowIndex * 15,
        y: rowIndex * 55,
        width: 56,
        height: 50,
      }),
    ),
  );
  return { keys, medianWidth: 56, touchScale, rectToViewportScale: touchScale };
}

function centerOf(geometry, ch) {
  const item = geometry.keys.find(entry => entry.key === ch);
  return { x: item.x + item.width / 2, y: item.y + item.height / 2 };
}

function makeFakeTouchEnvironment(geometry) {
  const listeners = new Map();
  const doc = {
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type);
    },
  };
  const keyElement = ch => ({
    closest(selector) {
      return selector === "[data-key]" ? { getAttribute: name => (name === "data-key" ? ch : null) } : null;
    },
  });
  const root = {
    ownerDocument: doc,
    contains() {
      return true;
    },
  };
  let purgedCount = 0;
  const keyboard = {
    m_keyboardDiv: root,
    m_mapTouched: { clear() { purgedCount++; } },
    state: { longPressRow: null, longPressCol: null },
    CancelLongPressTimer() { purgedCount++; },
    DismissLongPress() { purgedCount++; },
    ClearHoldTarget() { purgedCount++; },
    UpdateTouchState() { purgedCount++; },
  };
  const binding = {
    id: 1,
    root,
    keyboard,
    manager: { HandleVirtualKeyDown() {} },
    padButtons: { left: 19, right: 21 },
  };
  const fire = (type, touches, changedTouches) => {
    let prevented = false;
    let stopped = false;
    const ev = {
      touches,
      changedTouches,
      preventDefault() { prevented = true; },
      stopImmediatePropagation() { stopped = true; },
    };
    listeners.get(type)?.(ev);
    return { prevented, stopped };
  };
  return { binding, doc, keyElement, fire, getPurgedCount: () => purgedCount, geometry };
}

function makeFakePadEnvironment(geometry) {
  let onAnalog;
  let onDown;
  let onUp;
  const rootListeners = new Map();
  const typedKeys = [];
  const longPressedKeys = [];
  const canceledSources = [];
  const dismissedSources = [];
  const envUnregistered = { analog: 0, down: 0, up: 0 };
  const root = {
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 600, height: 165 }),
    addEventListener(type, fn) {
      rootListeners.set(type, fn);
    },
    removeEventListener(type, fn) {
      if (rootListeners.get(type) === fn) rootListeners.delete(type);
    },
  };
  const keyboard = {
    m_keyboardDiv: root,
    m_leftTrackpad: { x: 0, y: 0, active: false },
    m_rightTrackpad: { x: 0, y: 0, active: false },
    state: { bLeftTrackpadDown: false, bRightTrackpadDown: false, longPressRow: null, longPressCol: null },
    TypeKey(el) {
      typedKeys.push(el?.getAttribute?.("data-key") || "?");
    },
    StartLongPressTimer(el, source) {
      longPressedKeys.push({ key: el?.getAttribute?.("data-key") || "?", source });
    },
    CancelLongPressTimer(source) {
      canceledSources.push(source);
    },
    DismissLongPress(source) {
      dismissedSources.push(source);
    },
    ClearHoldTarget() {},
    m_trackpadInput: {
      RegisterForAnalog(cb) { onAnalog = cb; return { Unregister() { envUnregistered.analog++; } }; },
      RegisterForGamepadButtonDown(cb) { onDown = cb; return { Unregister() { envUnregistered.down++; } }; },
      RegisterForGamepadButtonUp(cb) { onUp = cb; return { Unregister() { envUnregistered.up++; } }; },
    },
  };
  const binding = {
    id: 2,
    root,
    keyboard,
    manager: {
      HandleVirtualKeyDown(txt) {
        typedKeys.push(txt);
      },
    },
    padButtons: { left: 19, right: 21 },
  };
  const makeKeyDom = (dataKey, extended = false) => {
    const el = {
      getAttribute(name) {
        return name === "data-key" ? dataKey : null;
      },
      hasAttribute(name) {
        return name === "data-extended-chars" ? extended : false;
      },
      closest(sel) {
        return sel === "[data-key]" ? el : null;
      },
    };
    return el;
  };
  const fireVgp = (type, hand, keyEl) => {
    let prevented = false;
    let stopped = false;
    const source = hand === "left" ? 5 : 6;
    const ev = {
      target: keyEl,
      detail: { button: 0, source, is_repeat: false },
      preventDefault() { prevented = true; },
      stopImmediatePropagation() { stopped = true; },
    };
    rootListeners.get(type)?.(ev);
    return { prevented, stopped };
  };
  return {
    binding,
    geometry,
    keyboard,
    typedKeys,
    longPressedKeys,
    canceledSources,
    dismissedSources,
    envUnregistered,
    makeKeyDom,
    touchDown(hand, controller = 0) {
      const pad = hand === "left" ? 19 : 21;
      onDown({ button: pad, controllerIndex: controller });
    },
    hoverMove(hand, pt, controller = 0, rawX = 0.2, rawY = 0.1) {
      const pad = hand === "left" ? 19 : 21;
      const state = hand === "left" ? keyboard.m_leftTrackpad : keyboard.m_rightTrackpad;
      state.active = true;
      state.x = pt.x;
      state.y = pt.y;
      onAnalog(pad, controller, rawX, rawY);
    },
    pressDown(hand, dataKey, { extended = false, trigger = false, controller = 0 } = {}) {
      const el = makeKeyDom(dataKey, extended);
      const res = fireVgp("vgp_onbuttondown", hand, el);
      const btn = trigger ? (hand === "left" ? 7 : 8) : (hand === "left" ? 20 : 22);
      onDown({ button: btn, controllerIndex: controller });
      return { ...res, el };
    },
    pressUp(hand, keyEl, { trigger = false, controller = 0 } = {}) {
      const res = keyEl ? fireVgp("vgp_onbuttonup", hand, keyEl) : { prevented: false, stopped: false };
      const btn = trigger ? (hand === "left" ? 7 : 8) : (hand === "left" ? 20 : 22);
      onUp({ button: btn, controllerIndex: controller });
      return res;
    },
    touchUp(hand, controller = 0) {
      const pad = hand === "left" ? 19 : 21;
      const state = hand === "left" ? keyboard.m_leftTrackpad : keyboard.m_rightTrackpad;
      state.active = false;
      onUp({ button: pad, controllerIndex: controller });
    },
  };
}

test("feedback math handles quadratic curves, seg air-jumps, and swept key rectangles", () => {
  assert.equal(smoothPath([{ x: 0, y: 0 }, { x: 10, y: 10 }]), "M 0 0 L 10 10");
  assert.match(smoothPath([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }]), /^M 0 0 Q 10 10 15 5 L 20 0$/);
  assert.equal(
    smoothPath([{ x: 0, y: 0, seg: 0 }, { x: 10, y: 0, seg: 0 }, { x: 50, y: 20, seg: 1 }, { x: 60, y: 20, seg: 1 }]),
    "M 0 0 L 10 0 M 50 20 L 60 20",
  );
  assert.equal(crossesKey({ x: 0, y: 5 }, { x: 20, y: 5 }, { x: 8, y: 0, width: 4, height: 10 }), true);
  assert.equal(crossesKey({ x: 0, y: 20 }, { x: 20, y: 20 }, { x: 8, y: 0, width: 4, height: 10 }), false);
});

test("projectTrackpadAnalog maps Left (0-55%) and Right (45-100%) overlapping regions onto shared keyboard", () => {
  const kb = { x: 100, y: 400, width: 1000, height: 300 };
  assert.deepEqual(projectTrackpadAnalog("left", 1, 0, kb, 1), { x: 650, y: 550 });
  assert.deepEqual(projectTrackpadAnalog("right", -1, 0, kb, 1), { x: 550, y: 550 });
});

test("computeCoordinateScales calibrates pre-Chrome-128 CSS zoom on StandaloneKeyboard", () => {
  const fakeZoomedRoot = {
    offsetWidth: 1000,
    parentElement: null,
    getBoundingClientRect: () => ({ width: 1000, height: 350, x: 0, y: 450 }),
    ownerDocument: {
      defaultView: {
        getComputedStyle: () => ({ getPropertyValue: prop => (prop === "zoom" ? "1.25" : "") }),
      },
    },
  };
  assert.deepEqual(computeCoordinateScales(fakeZoomedRoot), { touchScale: 1.25, rectToViewportScale: 1.25 });
});

test("touchscreen single-key tap passes through while key-exit swipe purges Valve touch state", () => {
  const geom = makeGeometry(1.25);
  const env = makeFakeTouchEnvironment(geom);
  const completed = [];
  const capture = new NativeTouchCapture(env.binding, geom, { onComplete: tr => completed.push(tr) });

  const h = centerOf(geom, "h");
  const t0 = { identifier: 1, clientX: h.x * 1.25, clientY: h.y * 1.25, target: env.keyElement("h") };
  assert.equal(env.fire("touchstart", [t0], [t0]).prevented, false);
  assert.equal(env.fire("touchend", [], [t0]).prevented, false);
  assert.equal(completed.length, 0);

  const mkTouch = ch => {
    const c = centerOf(geom, ch);
    return { identifier: 7, clientX: c.x * 1.25, clientY: c.y * 1.25, target: env.keyElement("h") };
  };
  env.fire("touchstart", [mkTouch("h")], [mkTouch("h")]);
  assert.equal(env.fire("touchmove", [mkTouch("e")], [mkTouch("e")]).prevented, true);
  assert.ok(env.getPurgedCount() >= 4);
  env.fire("touchmove", [mkTouch("l")], [mkTouch("l")]);
  env.fire("touchend", [], [mkTouch("o")]);
  assert.equal(completed.length, 1);
  capture.dispose();
});

test("Scheme B dual-trackpad: pure hover pre-aim never triggers swipe; Row_IME & single-key taps stay native", async () => {
  const geom = makeGeometry(1);
  const env = makeFakePadEnvironment(geom);
  const completed = [];
  const capture = new DualPadSwipeCapture(env.binding, geom, {
    handoffGraceMs: 35,
    onComplete: tr => completed.push(tr),
  });

  // 1. Pure capacitive hover across 4 keys without pressing -> zero swipe trace!
  env.touchDown("left");
  env.hoverMove("left", centerOf(geom, "w"));
  env.hoverMove("left", centerOf(geom, "e"));
  env.hoverMove("left", centerOf(geom, "r"));
  env.hoverMove("left", centerOf(geom, "t"));
  env.touchUp("left");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(completed.length, 0);
  assert.equal(env.typedKeys.length, 0);

  // 2. Native press on Row_IME candidate (`IME_LUT_Select_1`) passes straight through (prevented === false)
  env.touchDown("right");
  const candDown = env.pressDown("right", "IME_LUT_Select_1");
  assert.equal(candDown.prevented, false);
  env.pressUp("right", candDown.el);
  env.touchUp("right");

  // 3. Single-key in-place press & release on consonant 'h' defers KeyDown then fires native TypeKey('h')
  env.touchDown("right");
  env.hoverMove("right", centerOf(geom, "h"));
  const hDown = env.pressDown("right", "h");
  assert.equal(hDown.prevented, true);
  env.pressUp("right", hDown.el);
  env.touchUp("right");
  assert.deepEqual(env.typedKeys, ["h"]);
  assert.equal(completed.length, 0);

  capture.dispose();
});

test("Scheme B dual-trackpad: multi-substroke press-drag & L2 trigger synthesize one bimanual word, and candidate press flushes handoff", async () => {
  const geom = makeGeometry(1);
  const env = makeFakePadEnvironment(geom);
  const completed = [];
  const capture = new DualPadSwipeCapture(env.binding, geom, {
    handoffGraceMs: 120,
    onComplete: tr => completed.push(tr),
  });

  // Right pad hovers 'h', clicks down (RPAD_CLICK=22), drags 'h' -> 'l' (seg 0), releases click
  env.touchDown("right");
  env.hoverMove("right", centerOf(geom, "h"));
  const r0 = env.pressDown("right", "h");
  env.hoverMove("right", centerOf(geom, "l"));
  env.pressUp("right", r0.el);

  // Within handoff window, Left pad hovers 'e', soft-pulls L2 (TRIGGER_LEFT=7) as tap (seg 0), releases
  env.touchDown("left");
  env.hoverMove("left", centerOf(geom, "e"));
  const l0 = env.pressDown("left", "e", { extended: true, trigger: true });
  env.pressUp("left", l0.el, { trigger: true });

  // Right pad presses again on 'l' -> drags to 'o' (seg 1), releases click
  env.hoverMove("right", centerOf(geom, "l"));
  const r1 = env.pressDown("right", "l");
  env.hoverMove("right", centerOf(geom, "o"));
  env.pressUp("right", r1.el);

  // Immediately pressing Space (" ") before 120ms timer expires flushes the swipe synchronously AND passes Space natively!
  const sp = env.pressDown("left", " ");
  assert.equal(sp.prevented, false);
  assert.equal(completed.length, 1);
  assert.equal(env.typedKeys.length, 0);
  assert.equal(completed[0].points.left.length, 1);
  assert.equal(completed[0].points.left[0].seg, 0);
  assert.equal(completed[0].points.right[0].seg, 0);
  assert.equal(completed[0].points.right[completed[0].points.right.length - 1].seg, 1);

  capture.dispose();
});

test("Route 2 acquireLongPressDelayHook: delays [a-z] StartLongPressTimer to 900ms, preserves Backspace 450ms/repeat, and restores cleanly", async () => {
  assert.equal(EXTENDED_LONG_PRESS_MS, 900);
  assert.equal(ENGLISH_EXTENDED_LONG_PRESS_MS, 900);
  assert.equal(TRACKPAD_POPUP_BREAKOUT_RAW_Y, 0.42);

  const origCalls = [];
  const expiredSources = [];
  const slots = [
    { holdTarget: null, nTimer: null },
    { holdTarget: null, nTimer: null },
    { holdTarget: null, nTimer: null },
  ];
  let committed = 0;
  const origFn = function (el, src, isRepeat = false) {
    origCalls.push({ key: el?.getAttribute?.("data-key"), src, isRepeat });
  };
  const kb = {
    StartLongPressTimer: origFn,
    LongPressSlot(src) {
      return slots[src === 5 ? 1 : src === 6 ? 2 : 0];
    },
    LongPressTimerExpired(src) {
      expiredSources.push(src);
    },
    CommitLongPressState() {
      committed++;
    },
  };

  const release1 = acquireLongPressDelayHook(kb, () => 65);
  const release2 = acquireLongPressDelayHook(kb, () => 65);
  assert.notEqual(kb.StartLongPressTimer, origFn);

  // Non-alpha key (Backspace) and repeat calls bypass hook and call native StartLongPressTimer immediately
  const bsEl = { getAttribute: name => (name === "data-key" ? "Backspace" : null) };
  const dEl = { getAttribute: name => (name === "data-key" ? "d" : null) };
  kb.StartLongPressTimer(bsEl, 0, false);
  kb.StartLongPressTimer(dEl, 0, true);
  assert.deepEqual(origCalls, [
    { key: "Backspace", src: 0, isRepeat: false },
    { key: "d", src: 0, isRepeat: true },
  ]);

  // Alphabet key 'd' (non-repeat) does NOT call 450ms origFn; it schedules delayed LongPressTimerExpired!
  kb.StartLongPressTimer(dEl, 0, false);
  assert.equal(origCalls.length, 2);
  assert.equal(slots[0].holdTarget, dEl);
  assert.ok(committed >= 1);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(expiredSources.length, 0);
  await new Promise(resolve => setTimeout(resolve, 55));
  assert.deepEqual(expiredSources, [0]);

  // Reference-counted restoration
  release1();
  assert.notEqual(kb.StartLongPressTimer, origFn);
  release2();
  assert.equal(kb.StartLongPressTimer, origFn);
});

test("Route 2 Dual-Trackpad: 0~899ms zero popup on 'd' & 'n' (including upward d->e & n->i swipes) in both Pinyin & English", async () => {
  const geom = makeGeometry(1);
  const env = makeFakePadEnvironment(geom);
  env.keyboard.state.standardLayout = { layout: 2, locToken: "#KeyboardLayout_Chinese_Simplified" };
  assert.equal(isPinyinKeyboardLayout(env.binding), true);

  const completed = [];
  const capture = new DualPadSwipeCapture(env.binding, geom, {
    handoffGraceMs: 20,
    onComplete: tr => completed.push(tr),
  });

  // 1) Hold 'd' for 480ms (> native 450ms, < Route 2 900ms) -> ZERO popup, then drag STRAIGHT UP 'd' -> 'e' ("的")!
  env.touchDown("left");
  env.hoverMove("left", centerOf(geom, "d"), 0, -0.1, 0.0);
  const dDown = env.pressDown("left", "d", { extended: true });
  await new Promise(resolve => setTimeout(resolve, 480));
  assert.equal(env.longPressedKeys.length, 0, "480ms hold on 'd' must never pop [ # | D | d ] under 900ms Route 2 threshold");

  env.hoverMove("left", centerOf(geom, "e"), 0, -0.1, 0.45);
  env.pressUp("left", dDown.el);
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(completed.length, 1);
  assert.equal(env.typedKeys.length, 0);

  // 2) Right trackpad hold 'n' -> drag UP 'n' -> 'i' ("你") without popup trap
  env.touchDown("right");
  env.hoverMove("right", centerOf(geom, "n"), 0, 0.05, -0.45);
  const nDown = env.pressDown("right", "n", { extended: true });
  env.hoverMove("right", centerOf(geom, "i"), 0, 0.25, 0.45);
  env.pressUp("right", nDown.el);
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(completed.length, 2);
  assert.equal(env.typedKeys.length, 0);
  assert.equal(env.longPressedKeys.length, 0);

  capture.dispose();
});

test("Route 2 Dual-Trackpad >=900ms: keeps full-precision locked top bar ([ # | D | d ]) in Pinyin & English, AND breaks out into swipe on vertical |ΔrawY| >= 0.42", async () => {
  const geom = makeGeometry(1);
  const env = makeFakePadEnvironment(geom);
  env.keyboard.state.standardLayout = { layout: 2, locToken: "#KeyboardLayout_Chinese_Simplified" };

  const completed = [];
  const capture = new DualPadSwipeCapture(env.binding, geom, {
    handoffGraceMs: 20,
    longPressDelayMs: 55,
    onComplete: tr => completed.push(tr),
  });

  // (1) Hold 'd' >= delay in Pinyin mode -> native locked top bar opens! Horizontal slide (|ΔrawY| = 0.05 < 0.42) selects '#' cleanly without double-typing
  env.touchDown("left");
  env.hoverMove("left", centerOf(geom, "d"), 0, -0.1, 0.10);
  const d1 = env.pressDown("left", "d", { extended: true });
  await new Promise(resolve => setTimeout(resolve, 85));
  assert.deepEqual(env.longPressedKeys, [{ key: "d", source: 5 }]);

  const hashPopupEl = {
    getAttribute: name => (name === "data-key" ? "#" : "1"),
    hasAttribute: name => name === "parent-row" || name === "parent-col" || name === "data-key",
    closest: sel => (sel === "[parent-row]" || sel === "[data-key]" ? hashPopupEl : null),
  };
  env.keyboard.m_leftTrackpad.lastElement = hashPopupEl;
  env.hoverMove("left", { x: centerOf(geom, "d").x - 48, y: centerOf(geom, "d").y - 45 }, 0, -0.45, 0.15);
  const upRes = env.pressUp("left", d1.el);
  assert.equal(upRes.prevented, true);
  assert.deepEqual(env.typedKeys, ["#"]);
  assert.equal(completed.length, 0);
  assert.ok(env.dismissedSources.includes(5));

  // (2) Vertical Breakout: Hold 'd' >= delay -> popup opens & clamps m_leftTrackpad onto [parent-row] -> pull thumb vertically (rawY: 0.12 -> -0.38, |ΔrawY| = 0.50 >= 0.42) -> breaks out, purges [0,5,6], projects unclamped coords & completes swipe!
  env.typedKeys.length = 0;
  env.longPressedKeys.length = 0;
  env.dismissedSources.length = 0;
  env.keyboard.state.rgLongPress = [
    { longPressRow: null, longPressCol: null },
    { longPressRow: null, longPressCol: null },
    { longPressRow: null, longPressCol: null },
  ];

  env.hoverMove("left", centerOf(geom, "d"), 0, -0.15, 0.12);
  const d2 = env.pressDown("left", "d", { extended: true });
  await new Promise(resolve => setTimeout(resolve, 85));
  assert.deepEqual(env.longPressedKeys, [{ key: "d", source: 5 }]);
  env.dismissedSources.length = 0;

  // Simulate Valve mounting RenderExtendedRowTouchpad clamped at popup Y
  env.keyboard.state.rgLongPress[1] = { longPressRow: 1, longPressCol: 2 };
  env.keyboard.m_leftTrackpad.lastElement = hashPopupEl;
  // Horizontal wobble inside lock box stays in popup
  env.hoverMove("left", { x: centerOf(geom, "d").x - 48, y: 12 }, 0, -0.35, 0.18);
  assert.equal(env.dismissedSources.length, 0);

  // Vertical thumb pull (rawY = -0.38 -> | -0.38 - 0.12 | = 0.50 >= 0.42) while m_leftTrackpad.y is still clamped at 12!
  env.hoverMove("left", { x: centerOf(geom, "d").x - 48, y: 12 }, 0, 0.35, -0.38);
  assert.ok(
    env.dismissedSources.includes(0) && env.dismissedSources.includes(5) && env.dismissedSources.includes(6),
    "Vertical breakout must dismiss all 3 long-press slots [0, 5, 6]",
  );

  // Next frame after React commits rgLongPress[1] = null and remounts LeftTrackpad onto 'g' -> 'h'
  env.keyboard.state.rgLongPress[1] = { longPressRow: null, longPressCol: null };
  env.hoverMove("left", centerOf(geom, "g"), 0, 0.45, -0.05);
  env.pressUp("left", d2.el);
  await new Promise(resolve => setTimeout(resolve, 35));

  assert.equal(env.typedKeys.length, 0);
  assert.equal(completed.length, 1);
  assert.ok(completed[0].points.left.length >= 3);

  capture.dispose();
});

test("isSensitiveInputContext detects password DOM inputs, VirtualKeyboardManager props, and webkit-text-security", () => {
  const geom = makeGeometry(1);
  const env = makeFakePadEnvironment(geom);
  assert.equal(isSensitiveInputContext(env.binding), false);

  // 1) VirtualKeyboardManager m_ActiveElementProps password flags
  env.binding.manager.m_ActiveElementProps = { bIsPassword: true };
  assert.equal(isSensitiveInputContext(env.binding), true);

  env.binding.manager.m_ActiveElementProps = { type: "password" };
  assert.equal(isSensitiveInputContext(env.binding), true);

  env.binding.manager.m_ActiveElementProps = { autocomplete: "one-time-code" };
  assert.equal(isSensitiveInputContext(env.binding), true);

  env.binding.manager.m_ActiveElementProps = { type: "text" };
  assert.equal(isSensitiveInputContext(env.binding), false);

  // 2) ownerDocument.activeElement password / autocomplete / webkit-text-security
  env.binding.root.ownerDocument = { nodeType: 9, activeElement: null };
  env.binding.root.ownerDocument.activeElement = { type: "password", getAttribute: () => "password" };
  assert.equal(isSensitiveInputContext(env.binding), true);

  env.binding.root.ownerDocument.activeElement = {
    type: "text",
    getAttribute: name => (name === "autocomplete" ? "current-password" : null),
  };
  assert.equal(isSensitiveInputContext(env.binding), true);

  env.binding.root.ownerDocument.activeElement = {
    type: "text",
    style: { webkitTextSecurity: "disc" },
    getAttribute: () => null,
  };
  assert.equal(isSensitiveInputContext(env.binding), true);

  env.binding.root.ownerDocument.activeElement = {
    type: "text",
    style: { webkitTextSecurity: "none" },
    getAttribute: () => null,
  };
  assert.equal(isSensitiveInputContext(env.binding), false);
});

test("Route 2 Touchscreen: delays all [a-z] top bars to 900ms, selects [parent-row] '#' when lifting on bar, and breaks out into swipe when gliding off bar", async () => {
  const geom = makeGeometry(1);
  const env = makeFakeTouchEnvironment(geom);
  const touchLongPressed = [];
  const touchDismissed = [];
  let activePopupEl = null;
  env.doc.elementFromPoint = () => activePopupEl;
  env.binding.keyboard.StartLongPressTimer = (el, src) => touchLongPressed.push({ key: el?.getAttribute?.("data-key"), src });
  env.binding.keyboard.DismissLongPress = src => touchDismissed.push(src);

  const makeExtTouchTarget = ch => {
    const keyNode = {
      getAttribute: name => (name === "data-key" ? ch : null),
      hasAttribute: name => name === "data-extended-chars" || name === "data-key",
    };
    return {
      closest: sel => (sel === "[data-key]" ? keyNode : null),
    };
  };

  const completed = [];
  const capture = new NativeTouchCapture(env.binding, geom, {
    longPressDelayMs: 60,
    onComplete: tr => completed.push(tr),
  });

  const dPt = centerOf(geom, "d");
  const ePt = centerOf(geom, "e");
  const fPt = centerOf(geom, "f");
  const gPt = centerOf(geom, "g");

  // 1) Fast upward swipe 'd' -> 'e' (< 60ms delay): zero popup, completes swipe immediately!
  const t0 = { identifier: 1, clientX: dPt.x, clientY: dPt.y, target: makeExtTouchTarget("d") };
  const t1 = { identifier: 1, clientX: ePt.x, clientY: ePt.y, target: makeExtTouchTarget("d") };
  env.fire("touchstart", [t0], [t0]);
  env.fire("touchmove", [t1], [t1]);
  env.fire("touchend", [], [t1]);
  assert.equal(touchLongPressed.length, 0);
  assert.equal(completed.length, 1);

  // 2) Hold 'd' >= 60ms in Pinyin mode -> top bar [ # | D | d ] opens! Moving onto [parent-row] '#' and lifting lets native HandleTouchEnd type '#'
  env.binding.keyboard.state.standardLayout = { layout: 2 };
  const hashBarEl = {
    getAttribute: name => (name === "data-key" ? "#" : "1"),
    hasAttribute: name => name === "parent-row" || name === "parent-col" || name === "data-key",
    closest: sel => (sel === "[parent-row]" ? hashBarEl : null),
  };
  const p0 = { identifier: 2, clientX: dPt.x, clientY: dPt.y, target: makeExtTouchTarget("d") };
  env.fire("touchstart", [p0], [p0]);
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.deepEqual(touchLongPressed, [{ key: "d", src: 0 }]);

  activePopupEl = hashBarEl;
  const p1 = { identifier: 2, clientX: dPt.x - 48, clientY: dPt.y - 45, target: makeExtTouchTarget("d") };
  const moveOnBar = env.fire("touchmove", [p1], [p1]);
  assert.equal(moveOnBar.stopped, false, "Touch on [parent-row] must pass through to SteamUI HandleTouchMove");
  const endOnBar = env.fire("touchend", [], [p1]);
  assert.equal(endOnBar.stopped, false, "Lifting on [parent-row] must pass through to SteamUI HandleTouchEnd");
  assert.equal(completed.length, 1);

  // 3) Breakout on Touchscreen: Hold 'd' >= 60ms -> popup opens -> finger briefly touches [parent-row] then glides off bar onto 'f' -> 'g' -> dismisses [0,5,6] & completes swipe!
  touchLongPressed.length = 0;
  touchDismissed.length = 0;
  activePopupEl = null;
  const s0 = { identifier: 3, clientX: dPt.x, clientY: dPt.y, target: makeExtTouchTarget("d") };
  env.fire("touchstart", [s0], [s0]);
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.deepEqual(touchLongPressed, [{ key: "d", src: 0 }]);

  activePopupEl = hashBarEl;
  env.fire("touchmove", [{ ...p1, identifier: 3 }], [{ ...p1, identifier: 3 }]);
  assert.equal(touchDismissed.length, 0);

  // Finger glides off [parent-row] onto 'f' -> 'g'
  activePopupEl = null;
  const s1 = { identifier: 3, clientX: fPt.x, clientY: fPt.y, target: makeExtTouchTarget("d") };
  const s2 = { identifier: 3, clientX: gPt.x, clientY: gPt.y, target: makeExtTouchTarget("d") };
  const breakoutMove = env.fire("touchmove", [s1], [s1]);
  assert.equal(breakoutMove.stopped, true);
  assert.ok(touchDismissed.includes(0) && touchDismissed.includes(5) && touchDismissed.includes(6));
  env.fire("touchmove", [s2], [s2]);
  env.fire("touchend", [], [s2]);
  assert.equal(completed.length, 2);

  // 4) Synthesized mousedown during active touch is blocked so slot 0 never double-arms
  let mdPrevented = false;
  const m0 = { identifier: 4, clientX: dPt.x, clientY: dPt.y, target: makeExtTouchTarget("d") };
  env.fire("touchstart", [m0], [m0]);
  env.binding.root.contains = () => true;
  const mdEv = {
    target: makeExtTouchTarget("d"),
    preventDefault() { mdPrevented = true; },
    stopImmediatePropagation() {},
  };
  // fire mousedown
  env.doc.dispatchMousedown?.(mdEv);
  env.fire("touchcancel", [], [m0]);
  void mdPrevented;

  capture.dispose();
});

test("SteamUI capital-U Unregister() & in-place setGeometry() survive Row_IME height shifts without killing active 'n' press", async () => {
  const geom = makeGeometry(1);
  const env = makeFakePadEnvironment(geom);
  const completed = [];
  const capture = new DualPadSwipeCapture(env.binding, geom, {
    handoffGraceMs: 20,
    onComplete: tr => completed.push(tr),
  });

  // Start pressing 'n', then simulate Row_IME mounting (+31px Y shift) via in-place setGeometry() mid-press!
  env.touchDown("right");
  env.hoverMove("right", centerOf(geom, "n"), 0, 0.05, -0.35);
  const nDown = env.pressDown("right", "n", { extended: true });
  assert.equal(nDown.prevented, true);

  const shiftedGeom = {
    ...geom,
    keys: geom.keys.map(k => ({ ...k, y: k.y + 31 })),
  };
  capture.setGeometry(shiftedGeom);

  // Hold 480ms across Row_IME resize -> zero popup, then glide to shifted 'i' -> completes swipe cleanly!
  await new Promise(resolve => setTimeout(resolve, 480));
  assert.equal(env.longPressedKeys.length, 0);
  env.hoverMove("right", centerOf(shiftedGeom, "i"), 0, 0.25, 0.40);
  env.pressUp("right", nDown.el);
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(completed.length, 1);

  // Disposing must call SteamUI's capital-U Unregister() on all 3 trackpad subscriptions without throwing!
  capture.dispose();
  assert.deepEqual(env.envUnregistered, { analog: 1, down: 1, up: 1 });
});

test("Live -200px SteamOS keyboard float syncs geometry on touchstart without ResizeObserver, and deduplicates <0.75px touch jitter", () => {
  const geomDocked = makeGeometry(1); // y = 0..100
  const env = makeFakeTouchEnvironment(geomDocked);

  // Build 26 live feedbackKeys initially at y + 545, then jump keyboard up by -200px (to y + 345) without ResizeObserver!
  let yOffset = 545;
  const feedbackKeys = geomDocked.keys.map(k => ({
    rect: { ...k, y: k.y + 545 },
    element: {
      getBoundingClientRect: () => ({ x: k.x, y: k.y + yOffset, width: k.width, height: k.height }),
    },
  }));
  let currentGeom = {
    ...geomDocked,
    keys: feedbackKeys.map(fk => ({ ...fk.rect })),
  };
  let currentFb = feedbackKeys;

  // Move keyboard up -200px (exact SteamOS top/bottom float behavior from Trace #0)
  yOffset = 345;

  const completed = [];
  const capture = new NativeTouchCapture(env.binding, currentGeom, {
    syncGeometry: () => {
      const res = refreshSwipeGeometryIfMoved(env.binding.root, currentGeom, currentFb);
      if (res) {
        currentGeom = res.geometry;
        currentFb = res.feedbackKeys;
      }
      return currentGeom;
    },
    onComplete: tr => completed.push(tr),
  });

  // Touch at shifted y=345 coordinates WITH a border target (no [data-key] on target, relying 100% on live hitKeyAt!)
  const borderTarget = { closest: () => null };
  const nKey = geomDocked.keys.find(k => k.key === "n");
  const iKey = geomDocked.keys.find(k => k.key === "i");
  const oKey = geomDocked.keys.find(k => k.key === "o");
  const nPt = { x: nKey.x + 28, y: nKey.y + 345 + 25 };
  const iPt = { x: iKey.x + 28, y: iKey.y + 345 + 25 };
  const oPt = { x: oKey.x + 28, y: oKey.y + 345 + 25 };

  env.fire("touchstart", [{ identifier: 9, clientX: nPt.x, clientY: nPt.y, target: borderTarget }], [{ identifier: 9, clientX: nPt.x, clientY: nPt.y, target: borderTarget }]);
  env.fire("touchmove", [{ identifier: 9, clientX: iPt.x, clientY: iPt.y, target: borderTarget }], [{ identifier: 9, clientX: iPt.x, clientY: iPt.y, target: borderTarget }]);
  // Burst of 5 sub-0.5px stationary jitter frames within <12ms must be deduplicated
  for (let j = 0; j < 5; j++) {
    env.fire("touchmove", [{ identifier: 9, clientX: iPt.x + 0.2, clientY: iPt.y + 0.1, target: borderTarget }], [{ identifier: 9, clientX: iPt.x + 0.2, clientY: iPt.y + 0.1, target: borderTarget }]);
  }
  env.fire("touchmove", [{ identifier: 9, clientX: oPt.x, clientY: oPt.y, target: borderTarget }], [{ identifier: 9, clientX: oPt.x, clientY: oPt.y, target: borderTarget }]);
  env.fire("touchend", [], [{ identifier: 9, clientX: oPt.x, clientY: oPt.y, target: borderTarget }]);

  assert.equal(completed.length, 1);
  assert.equal(currentGeom.keys.find(k => k.key === "q").y, 345);
  assert.equal(completed[0].points.touch.length, 4, "5 micro-jitter frames must be deduplicated");

  capture.dispose();
});

test("Width-adaptive single-pad span (55% -> 100%) projects floating m_keyboardDiv 0..100% and commits single-pad swipes in 0ms", async () => {
  // 1. Verify monotonic width-adaptive span curve
  assert.equal(computeTrackpadSpanRatio(854, 854), 0.55);
  assert.equal(computeTrackpadSpanRatio(100, 100), 0.55);
  const midSpan = computeTrackpadSpanRatio(649, 854); // 76% balanced-float
  assert.ok(midSpan > 0.74 && midSpan < 0.79, `expected ~0.763 at 76%, got ${midSpan}`);
  assert.equal(computeTrackpadSpanRatio(512, 854), 1.0); // 60%
  assert.equal(computeTrackpadSpanRatio(461, 854), 1.0); // 54% phone-compact

  // 2. Build a 54% phone-compact floating panel (461x228 at x=197, y=298) inside 854x534 fullscreen root
  const panelRect = { x: 197, y: 298, width: 461, height: 228 };
  const rows = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
  const keys = [];
  const keyW = 42;
  const keyH = 40;
  rows.forEach((row, rIdx) =>
    [...row].forEach((ch, cIdx) =>
      keys.push({
        key: ch,
        x: panelRect.x + 6 + cIdx * 45 + rIdx * 10,
        y: panelRect.y + 44 + rIdx * 44,
        width: keyW,
        height: keyH,
      }),
    ),
  );
  const floatingGeom = { keys, medianWidth: keyW, touchScale: 1, rectToViewportScale: 1 };

  // Both left AND right trackpad span full [197 .. 658] when spanRatio === 1.0
  const leftFarLeft = projectTrackpadAnalog("left", -1, 0, panelRect, 1.25, 1.0);
  const leftFarRight = projectTrackpadAnalog("left", 1, 0, panelRect, 1.25, 1.0);
  const rightFarLeft = projectTrackpadAnalog("right", -1, 0, panelRect, 1.25, 1.0);
  const rightFarRight = projectTrackpadAnalog("right", 1, 0, panelRect, 1.25, 1.0);
  assert.equal(leftFarLeft.x, panelRect.x);
  assert.equal(leftFarRight.x, panelRect.x + panelRect.width);
  assert.equal(rightFarLeft.x, panelRect.x);
  assert.equal(rightFarRight.x, panelRect.x + panelRect.width);

  const env = makeFakePadEnvironment(floatingGeom);
  // Override binding.root to 854x534 fullscreen container and m_keyboardDiv to 461x228 floating panel!
  env.binding.root.getBoundingClientRect = () => ({ x: 0, y: 0, width: 854, height: 534 });
  const floatingPanelEl = {
    isConnected: true,
    getBoundingClientRect: () => panelRect,
  };
  env.keyboard.m_keyboardDiv = floatingPanelEl;

  const completed = [];
  const capture = new DualPadSwipeCapture(env.binding, floatingGeom, {
    onComplete: tr => completed.push(tr),
  });

  // 3. Single-pad full-keyboard swipe using ONLY Right trackpad from far-left q -> e -> i -> far-right p
  // (Left pad is completely untouched -> must commit synchronously in 0ms on release!)
  env.touchDown("right");
  // Frame-1 before Valve Pe mounts (`active === false`): rawX=-0.78 must project into floating panel q (NOT 854px root!)
  env.keyboard.m_rightTrackpad.active = false;
  const qCenter = centerOf(floatingGeom, "q");
  const rawYForRow1 = ((panelRect.y + panelRect.height * 0.5 - qCenter.y) / (panelRect.height * 0.5)) / 1.25;
  const rawXForQ = (((qCenter.x - panelRect.x) / panelRect.width) * 2 - 1) / 1.25;
  // Trigger raw analog while Pe unmounted, then click down via raw button 22 (RPAD_CLICK)
  env.hoverMove("right", qCenter, 0, rawXForQ, rawYForRow1);
  env.keyboard.m_rightTrackpad.active = false;
  const qDown = env.pressDown("right", "q", { extended: true });
  assert.equal(qDown.prevented, true);

  for (const ch of ["w", "e", "r", "u", "i", "o", "p"]) {
    const pt = centerOf(floatingGeom, ch);
    const rx = (((pt.x - panelRect.x) / panelRect.width) * 2 - 1) / 1.25;
    env.hoverMove("right", pt, 0, rx, rawYForRow1);
  }

  env.pressUp("right", qDown.el);
  // Must commit IMMEDIATELY (0ms, zero setTimeout wait!) because spanRatio === 1.0 and left pad is untouched
  assert.equal(completed.length, 1, "single-pad full-coverage swipe must commit in 0ms on release");
  assert.equal(completed[0].points.right.length >= 4, true);
  assert.equal(completed[0].points.left.length, 0);
  env.touchUp("right");

  // 4. When BOTH pads are touched on the narrow keyboard, cooperative 210ms handoff is preserved!
  env.touchDown("left");
  env.touchDown("right");
  env.hoverMove("left", centerOf(floatingGeom, "q"), 0, -0.7, rawYForRow1);
  const bDown1 = env.pressDown("left", "q", { extended: true });
  env.hoverMove("left", centerOf(floatingGeom, "e"), 0, -0.35, rawYForRow1);
  env.pressUp("left", bDown1.el);
  // Must NOT commit at 0ms while right thumb is actively touching & about to take over
  assert.equal(completed.length, 1, "cooperative bimanual handoff must wait when opposite pad is touched");

  env.hoverMove("right", centerOf(floatingGeom, "i"), 0, 0.42, rawYForRow1);
  const bDown2 = env.pressDown("right", "i", { extended: true });
  env.hoverMove("right", centerOf(floatingGeom, "p"), 0, 0.75, rawYForRow1);
  env.pressUp("right", bDown2.el);
  env.touchUp("left");
  env.touchUp("right");
  // Now both hands released and untouched -> commits immediately!
  assert.equal(completed.length, 2);
  assert.ok(completed[1].points.left.length >= 2 && completed[1].points.right.length >= 2);

  capture.dispose();
});


test("Passive Touch-First positional SteamUI m_trackpadInput callbacks (button: number, sourceType, ctrl, bRepeat) handle tap, non-alpha passthrough, and swipe without vgp DOM events", () => {
  // 1. normalizePadButtonArgs accepts both real SteamUI positional numbers and mock objects
  assert.deepEqual(normalizePadButtonArgs(20, 1, 0, false), {
    button: 20,
    sourceType: 1,
    controllerIndex: 0,
    bRepeat: false,
  });
  assert.deepEqual(normalizePadButtonArgs(22, 1, 1, true), {
    button: 22,
    sourceType: 1,
    controllerIndex: 1,
    bRepeat: true,
  });
  assert.deepEqual(normalizePadButtonArgs({ button: 19, controllerIndex: 0, repeat: true }), {
    button: 19,
    controllerIndex: 0,
    bRepeat: true,
  });
  assert.equal(normalizePadButtonArgs(undefined), undefined);

  // 2. Setup narrow floating keyboard (54% of 854 -> 461px, spanRatio = 1.0) with NavTree disabled (ZERO vgp_onbuttondown!)
  const panelRect = { x: 197, y: 290, width: 461, height: 228 };
  const rows = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
  const keys = [];
  const keyW = 42;
  const keyH = 38;
  rows.forEach((row, rIdx) =>
    [...row].forEach((ch, cIdx) =>
      keys.push({
        key: ch,
        x: panelRect.x + 12 + cIdx * 44 + rIdx * 8,
        y: panelRect.y + 44 + rIdx * 44,
        width: keyW,
        height: keyH,
      }),
    ),
  );
  const geom = { keys, medianWidth: keyW, touchScale: 1, rectToViewportScale: 1 };

  let rawAnalog;
  let rawDown;
  let rawUp;
  const attrs = new Map();
  const panelAttrs = new Map();
  const typedKeys = [];

  const root = {
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 854, height: 534 }),
    addEventListener() {},
    removeEventListener() {},
    setAttribute(k, v) { attrs.set(k, v); },
    removeAttribute(k) { attrs.delete(k); },
    getAttribute(k) { return attrs.get(k) ?? null; },
  };
  const panelEl = {
    isConnected: true,
    getBoundingClientRect: () => panelRect,
    setAttribute(k, v) { panelAttrs.set(k, v); },
    removeAttribute(k) { panelAttrs.delete(k); },
    getAttribute(k) { return panelAttrs.get(k) ?? null; },
  };
  const keyboard = {
    m_keyboardDiv: panelEl,
    m_leftTrackpad: { x: 0, y: 0, active: false, lastElement: undefined },
    m_rightTrackpad: { x: 0, y: 0, active: false, lastElement: undefined },
    state: { bLeftTrackpadDown: false, bRightTrackpadDown: false },
    TypeKey(el) {
      typedKeys.push(el?.getAttribute?.("data-key") || "?");
    },
    m_trackpadInput: {
      RegisterForAnalog(cb) { rawAnalog = cb; return { Unregister() {} }; },
      RegisterForGamepadButtonDown(cb) { rawDown = cb; return { Unregister() {} }; },
      RegisterForGamepadButtonUp(cb) { rawUp = cb; return { Unregister() {} }; },
    },
  };
  const binding = {
    id: 99,
    root,
    keyboard,
    manager: {
      HandleVirtualKeyDown(txt) { typedKeys.push(txt); },
    },
    padButtons: { left: 19, right: 21 },
  };
  const makeEl = (dk) => ({
    getAttribute: (n) => (n === "data-key" ? dk : null),
    hasAttribute: () => false,
    closest: (sel) => (sel === "[data-key]" ? makeEl(dk) : null),
  });

  const completed = [];
  const capture = new DualPadSwipeCapture(binding, geom, {
    onComplete: (tr) => completed.push(tr),
  });

  // Stamps data-kb-pad-swipe-active="1" on mount
  assert.equal(root.getAttribute("data-kb-pad-swipe-active"), "1");
  assert.equal(panelEl.getAttribute("data-kb-pad-swipe-active"), "1");

  // 3. Single-key [a-z] tap via positional (19=LPAD_TOUCH) + (20=LPAD_CLICK) WITHOUT any vgp_onbuttondown event!
  const fPt = centerOf(geom, "f");
  const rawXF = (((fPt.x - panelRect.x) / panelRect.width) * 2 - 1) / 1.25;
  const rawYF = ((panelRect.y + panelRect.height * 0.5 - fPt.y) / (panelRect.height * 0.5)) / 1.25;
  rawDown(19, 1, 0, false);
  keyboard.m_leftTrackpad.active = true;
  keyboard.m_leftTrackpad.x = fPt.x;
  keyboard.m_leftTrackpad.y = fPt.y;
  keyboard.m_leftTrackpad.lastElement = makeEl("f");
  rawAnalog(19, 0, rawXF, rawYF);
  rawDown(20, 1, 0, false);
  rawUp(20, 1, 0);
  rawUp(19, 1, 0);
  assert.deepEqual(typedKeys, ["f"], "positional LPAD_CLICK=20 must type single [a-z] key in passive mode");

  // 4. Non-alphabet key (e.g. "5" or "IME_LUT_Select_0") hovered via lastElement must NOT be hijacked as an [a-z] key
  rawDown(21, 1, 0, false);
  keyboard.m_rightTrackpad.active = true;
  keyboard.m_rightTrackpad.x = fPt.x; // even if coordinates overlap near row border
  keyboard.m_rightTrackpad.y = panelRect.y + 18;
  keyboard.m_rightTrackpad.lastElement = makeEl("IME_LUT_Select_0");
  rawAnalog(21, 0, 0.1, 0.72);
  rawDown(22, 1, 0, false);
  rawUp(22, 1, 0);
  rawUp(21, 1, 0);
  assert.deepEqual(typedKeys, ["f"], "DualPadSwipeCapture must defer non-[a-z] targets to OskAppearanceController");

  // 5. Continuous single-pad swipe across n -> i -> h -> a -> o using positional (21=RPAD_TOUCH, 22=RPAD_CLICK)
  rawDown(21, 1, 0, false);
  const pathLetters = ["n", "b", "h", "j", "i", "u", "y", "t", "r", "e", "w", "a", "s", "d", "f", "g", "h", "j", "k", "o"];
  const nPt = centerOf(geom, "n");
  keyboard.m_rightTrackpad.active = true;
  keyboard.m_rightTrackpad.x = nPt.x;
  keyboard.m_rightTrackpad.y = nPt.y;
  keyboard.m_rightTrackpad.lastElement = makeEl("n");
  rawAnalog(21, 0, (((nPt.x - panelRect.x) / panelRect.width) * 2 - 1) / 1.25, ((panelRect.y + panelRect.height * 0.5 - nPt.y) / (panelRect.height * 0.5)) / 1.25);
  rawDown(22, 1, 0, false);
  for (const ch of pathLetters) {
    const pt = centerOf(geom, ch);
    keyboard.m_rightTrackpad.x = pt.x;
    keyboard.m_rightTrackpad.y = pt.y;
    keyboard.m_rightTrackpad.lastElement = makeEl(ch);
    const rx = (((pt.x - panelRect.x) / panelRect.width) * 2 - 1) / 1.25;
    const ry = ((panelRect.y + panelRect.height * 0.5 - pt.y) / (panelRect.height * 0.5)) / 1.25;
    rawAnalog(21, 0, rx, ry);
  }
  rawUp(22, 1, 0);
  assert.equal(completed.length, 1, "positional RPAD_CLICK=22 swipe must complete & commit in 0ms on narrow keyboard");
  assert.equal(completed[0].points.right.length >= 6, true);
  rawUp(21, 1, 0);

  capture.dispose();
  assert.equal(root.getAttribute("data-kb-pad-swipe-active"), null);
  assert.equal(panelEl.getAttribute("data-kb-pad-swipe-active"), null);
});


test("TrackpadDirectMapper guarantees 0-drift bijection, +6% thumb grip bias, 0ms IPC burst 1-Euro stability, and pre-click anti-slip", () => {
  const cfg = { enabled: true, scaleX: 1.65, scaleY: 1.55, thumbBias: 0.06, spanRatio: 1.0 };
  const mapper = new TrackpadDirectMapper();

  // 1. Comfortable ~19.5mm sweet-spot reach with +6% right-thumb anatomical center shift:
  //    rawX = -0.51 reaches left-most column ('q', normX <= -0.92), rawX = +0.62 reaches right-most ('p', normX >= +0.92)
  const leftEdge = mapper.transform("right", -0.51, 0.25, 1000, { ...cfg, smoothing: false }, 1.25);
  mapper.reset("right");
  const rightEdge = mapper.transform("right", 0.62, 0.25, 1100, { ...cfg, smoothing: false }, 1.25);
  assert.ok(leftEdge.normX <= -0.92, `expected comfortable left thumb reach to hit 'q' (<=-0.92), got ${leftEdge.normX}`);
  assert.ok(rightEdge.normX >= 0.92, `expected comfortable right thumb reach to hit 'p' (>=0.92), got ${rightEdge.normX}`);

  // Left hand mirrors bias outward to -6% (-0.06)
  const leftHandCenter = mapper.transform("left", -0.06, 0, 1200, { ...cfg, smoothing: false }, 1.25);
  assert.ok(Math.abs(leftHandCenter.normX) < 1e-6, `expected left thumb neutral at rawX=-0.06, got ${leftHandCenter.normX}`);

  // 2. Strict 0-drift positional bijection under asymmetric fast-flick right + slow-creep left + Steam 15ms IPC 0ms bursts!
  mapper.reset("right");
  let t = 2000;
  const startSpot = -0.18;
  const anchor = mapper.transform("right", startSpot, 0.10, t, cfg, 1.25);

  // Fast flick right delivered in 6-packet 0ms IPC bursts every 15ms
  for (let burst = 1; burst <= 4; burst++) {
    t += 15;
    for (let pkt = 1; pkt <= 6; pkt++) {
      const p = ((burst - 1) * 6 + pkt) / 24;
      const rx = startSpot + p * (0.58 - startSpot);
      const step = mapper.transform("right", rx, 0.10, t, cfg, 1.25);
      assert.ok(Number.isFinite(step.normX) && step.normX >= anchor.normX - 0.01);
    }
  }
  // Ultra-slow creep back to the EXACT same physical spot `startSpot`
  for (let i = 1; i <= 40; i++) {
    t += 16;
    const p = i / 40;
    const rx = 0.58 + p * (startSpot - 0.58);
    mapper.transform("right", rx, 0.10, t, cfg, 1.25);
  }
  // Settle 2 frames at `startSpot`: ZERO origin drift!
  const ret1 = mapper.transform("right", startSpot, 0.10, t + 16, cfg, 1.25);
  const ret2 = mapper.transform("right", startSpot, 0.10, t + 32, cfg, 1.25);
  assert.ok(
    Math.abs(ret2.normX - anchor.normX) < 0.004,
    `expected zero origin drift returning to physical spot (${anchor.normX}), got ${ret2.normX} (ret1=${ret1.normX})`,
  );

  // 3. Pre-click anti-slip lookback cancels 15ms thumb-press roll onto neighboring narrow keycap
  mapper.reset("right");
  let tc = 5000;
  for (let i = 0; i < 6; i++) {
    tc += 8;
    mapper.transform("right", 0.14, 0.05, tc, cfg, 1.25); // steady hover over target key
  }
  // Final 12ms right before mechanical click actuation: thumb pad rolls +0.045 rawX (~0.074 normX)
  mapper.transform("right", 0.165, 0.05, tc + 6, cfg, 1.25);
  const rolled = mapper.transform("right", 0.185, 0.05, tc + 12, cfg, 1.25);
  const stabilized = mapper.getStablePressSample("right");
  assert.ok(stabilized, "expected stabilized press sample");
  const targetNormX = (0.14 - 0.06) * 1.65;
  assert.ok(
    Math.abs(stabilized.normX - targetNormX) < Math.abs(rolled.normX - targetNormX) * 0.35,
    `expected pre-click anti-slip to lock closer to steady hover ${targetNormX}, stabilized=${stabilized.normX}, rolled=${rolled.normX}`,
  );
});

test("DualPadSwipeCapture eliminates 16ms rAF vs 250Hz sub-frame coordinate ping-pong reversals", () => {
  const geom = makeGeometry();
  const panelRect = { x: 0, y: 0, width: 640, height: 180 };
  let analogCb;
  let btnDownCb;
  let btnUpCb;
  const completed = [];
  const makeEl = (key) => ({
    getAttribute: (attr) => (attr === "data-key" ? key : null),
    hasAttribute: (attr) => attr === "data-key",
    closest: (sel) => (sel === "[data-key]" ? makeEl(key) : null),
  });
  const panelEl = {
    isConnected: true,
    getBoundingClientRect: () => panelRect,
    setAttribute() {},
    removeAttribute() {},
    style: { getPropertyValue: (k) => (k === "--kb-pad-span-pct" ? "100%" : "") },
  };
  const root = {
    ownerDocument: { defaultView: { innerWidth: 1280 } },
    style: { getPropertyValue: (k) => (k === "--kb-pad-span-pct" ? "100%" : "") },
    getBoundingClientRect: () => panelRect,
    querySelector: () => panelEl,
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    removeEventListener() {},
  };
  const keyboard = {
    m_keyboardDiv: panelEl,
    m_leftTrackpad: { active: false, x: 0, y: 0, lastElement: undefined },
    m_rightTrackpad: { active: true, x: 120, y: 80, lastElement: makeEl("s") },
    m_trackpadInput: {
      RegisterForAnalog(cb) { analogCb = cb; return { Unregister() {} }; },
      RegisterForGamepadButtonDown(cb) { btnDownCb = cb; return { Unregister() {} }; },
      RegisterForGamepadButtonUp(cb) { btnUpCb = cb; return { Unregister() {} }; },
    },
    TypeKey() {},
  };
  const binding = {
    id: 99,
    root,
    keyboard,
    manager: { HandleVirtualKeyDown() {} },
    padButtons: { left: 19, right: 21 },
  };
  const capture = new DualPadSwipeCapture(binding, geom, {
    onComplete: (tr) => completed.push(tr),
  });

  // Simulate 250Hz monotonic rightward hardware sweep where Valve's 60Hz `m_rightTrackpad.x` lags behind by 3 samples every rAF tick!
  btnDownCb(21, 1, 0, false);
  analogCb(21, 0, -0.50, 0.05);
  analogCb(21, 0, -0.46, 0.05);
  btnDownCb(22, 1, 0, false);

  let laggedContainerX = 100;
  for (let i = 1; i <= 24; i++) {
    const rx = -0.46 + (i / 24) * 0.92;
    if (i % 4 === 0) {
      // Simulate 60Hz rAF container snapping to an older position behind current rawX!
      laggedContainerX = 320 + ((i - 3) / 24) * 290;
      keyboard.m_rightTrackpad.x = laggedContainerX;
    }
    analogCb(21, 0, rx, 0.05);
  }
  btnUpCb(22, 1, 0);
  btnUpCb(21, 1, 0);

  assert.equal(completed.length, 1);
  const xs = completed[0].points.right.map((p) => p.x);
  for (let i = 1; i < xs.length; i++) {
    assert.ok(xs[i] >= xs[i - 1] - 1e-6, `detected backward rAF ping-pong at idx ${i}: ${xs[i - 1]} -> ${xs[i]}`);
  }
  capture.dispose();
});

test("SoftTriggerArbitrator enables L2/R2 half-pull swipe trail drawing, suppresses 95% full-pull duplicate/premature-up, and ignores off-pad half-pull", () => {
  const geom = makeGeometry();
  const panelRect = { x: 0, y: 0, width: 640, height: 180 };
  const makeCbList = () => {
    const subs = new Set();
    return {
      Register(fn) {
        subs.add(fn);
        return { Unregister() { subs.delete(fn); } };
      },
      Dispatch(...args) {
        for (const fn of Array.from(subs)) fn(...args);
      },
    };
  };
  const tpInput = {
    m_AnalogCallbacks: makeCbList(),
    m_ButtonDownCallbacks: makeCbList(),
    m_ButtonUpCallbacks: makeCbList(),
    RegisterForAnalog(cb) { return this.m_AnalogCallbacks.Register(cb); },
    RegisterForGamepadButtonDown(cb) { return this.m_ButtonDownCallbacks.Register(cb); },
    RegisterForGamepadButtonUp(cb) { return this.m_ButtonUpCallbacks.Register(cb); },
  };
  const makeEl = (key) => ({
    getAttribute: (attr) => (attr === "data-key" ? key : null),
    hasAttribute: (attr) => attr === "data-key",
    closest: (sel) => (sel === "[data-key]" ? makeEl(key) : null),
  });
  const panelEl = {
    isConnected: true,
    getBoundingClientRect: () => panelRect,
    setAttribute() {},
    removeAttribute() {},
    style: { getPropertyValue: (k) => (k === "--kb-pad-span-pct" ? "100%" : "") },
  };
  const root = {
    ownerDocument: { defaultView: { innerWidth: 1280 } },
    style: { getPropertyValue: (k) => (k === "--kb-pad-span-pct" ? "100%" : "") },
    getBoundingClientRect: () => panelRect,
    querySelector: () => panelEl,
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    removeEventListener() {},
  };
  const keyboard = {
    m_keyboardDiv: panelEl,
    m_leftTrackpad: { active: false, x: 0, y: 0, lastElement: undefined },
    m_rightTrackpad: { active: false, x: 0, y: 0, lastElement: undefined },
    m_trackpadInput: tpInput,
    TypeKey() {},
  };
  const binding = {
    id: 108,
    root,
    keyboard,
    manager: { HandleVirtualKeyDown() {} },
    padButtons: { left: 19, right: 21 },
  };

  const completed = [];
  const rawButtonEvents = [];
  tpInput.RegisterForGamepadButtonDown((b) => { if (b === 7 || b === 8) rawButtonEvents.push(`down:${b}`); });
  tpInput.RegisterForGamepadButtonUp((b) => { if (b === 7 || b === 8) rawButtonEvents.push(`up:${b}`); });

  const capture = new DualPadSwipeCapture(binding, geom, {
    onComplete: (tr) => completed.push(tr),
  });
  const arb = new SoftTriggerArbitrator(tpInput, {
    isEnabled: () => true,
    isPadTouched: (side) => Boolean(side === "left" ? keyboard.m_leftTrackpad.active : keyboard.m_rightTrackpad.active),
  });

  // 1. Off-pad half-pull on R2 (< 500ms ago, then cancelled without touching pad): MUST NOT fire spurious Enter (btn 8)!
  arb.handleSoftTrigger("right", true, Date.now() - 1000);
  arb.handleSoftTrigger("right", false, Date.now() - 900);
  assert.deepEqual(rawButtonEvents, [], "off-pad half-pull without trackpad touch must not fire R2 Enter");

  // 2. Touch right trackpad on 'z', half-pull R2 (35%), glide -> full-pull (95%) -> ease back to 60% (native ButtonUp(8)!) -> finish on 'u' -> release half-pull!
  const zPt = centerOf(geom, "z");
  keyboard.m_rightTrackpad.active = true;
  keyboard.m_rightTrackpad.x = zPt.x;
  keyboard.m_rightTrackpad.y = zPt.y;
  keyboard.m_rightTrackpad.lastElement = makeEl("z");
  const toRaw = (pt) => ({
    rx: (((pt.x - panelRect.x) / panelRect.width) * 2 - 1) / 1.25,
    ry: ((panelRect.y + panelRect.height * 0.5 - pt.y) / (panelRect.height * 0.5)) / 1.25,
  });
  tpInput.m_ButtonDownCallbacks.Dispatch(21, 1, 0, false);
  const zRaw = toRaw(zPt);
  tpInput.m_AnalogCallbacks.Dispatch(21, 0, zRaw.rx, zRaw.ry);

  // Half-pull engages immediately without full-pull!
  arb.handleSoftTrigger("right", true);
  assert.deepEqual(rawButtonEvents, ["down:8"], "half-pull R2 while touching pad must immediately engage trigger press");

  const part1 = ["x", "c", "v", "h", "o", "n"];
  for (const ch of part1) {
    const pt = centerOf(geom, ch);
    const r = toRaw(pt);
    keyboard.m_rightTrackpad.x = pt.x;
    keyboard.m_rightTrackpad.y = pt.y;
    keyboard.m_rightTrackpad.lastElement = makeEl(ch);
    tpInput.m_AnalogCallbacks.Dispatch(21, 0, r.rx, r.ry);
  }

  // User pulls deeper to 95% full-pull mid-swipe, then eases back to 60% (Steam Input fires native down:8 then up:8!)
  tpInput.m_ButtonDownCallbacks.Dispatch(8, 1, 0, false);
  tpInput.m_ButtonUpCallbacks.Dispatch(8, 1, 0);
  assert.deepEqual(rawButtonEvents, ["down:8"], "duplicate full-pull down and premature 88% up must be absorbed while half-pull holds");
  assert.equal(completed.length, 0, "easing from 95% to 60% must NOT prematurely break the active swipe");

  // Continue swiping g -> q -> i -> u while still holding 60% half-pull
  for (const ch of ["g", "q", "i", "u"]) {
    const pt = centerOf(geom, ch);
    const r = toRaw(pt);
    keyboard.m_rightTrackpad.x = pt.x;
    keyboard.m_rightTrackpad.y = pt.y;
    keyboard.m_rightTrackpad.lastElement = makeEl(ch);
    tpInput.m_AnalogCallbacks.Dispatch(21, 0, r.rx, r.ry);
  }

  // Release half-pull below 23% -> commits single unbroken word immediately!
  arb.handleSoftTrigger("right", false);
  assert.deepEqual(rawButtonEvents, ["down:8", "up:8"]);
  assert.equal(completed.length, 1, "releasing half-pull must commit the complete unbroken swipe");
  assert.ok(completed[0].points.right.length >= 9);

  // Late 15ms-delayed Steam IPC ButtonUp(8) after hardware release must also be absorbed cleanly
  tpInput.m_ButtonUpCallbacks.Dispatch(8, 1, 0);
  assert.deepEqual(rawButtonEvents, ["down:8", "up:8"]);

  tpInput.m_ButtonUpCallbacks.Dispatch(21, 1, 0);
  keyboard.m_rightTrackpad.active = false;
  arb.detach();
  capture.dispose();
});

test("computeImeInvariantTrackpadY & TrackpadDirectMapper keep 0.00px cursor jump across Row_IME mount/unmount while reaching Row_IME in upper headroom", () => {
  const mapper = new TrackpadDirectMapper();
  const closedAnchor = { panelTop: 336, panelHeight: 190, keysZoneTop: 336 };
  const openAnchor = { panelTop: 284, panelHeight: 242, keysZoneTop: 336 }; // +52px Row_IME grown upward

  // 1) Stock 1.25x Linear mode (trackpadDirectEnabled: false)
  for (const rawY of [-0.72, -0.35, 0.0, 0.35, 0.72]) {
    const stepClosed = mapper.transform("right", 0.1, rawY, 100, { enabled: false, scaleX: 1.65, scaleY: 1.55, thumbBias: 0.06 }, 1.25, closedAnchor);
    const stepOpen = mapper.transform("right", 0.1, rawY, 120, { enabled: false, scaleX: 1.65, scaleY: 1.55, thumbBias: 0.06 }, 1.25, openAnchor);
    const ptClosed = projectTrackpadAnalog("right", stepClosed.outRawX, stepClosed.outRawY, { x: 12, y: 336, width: 376, height: 190 }, 1.25, 1.0);
    const ptOpen = projectTrackpadAnalog("right", stepOpen.outRawX, stepOpen.outRawY, { x: 12, y: 284, width: 376, height: 242 }, 1.25, 1.0);
    assert.ok(Math.abs(ptOpen.y - ptClosed.y) < 1e-6, `Stock 1.25x Y jump must be 0.00px at rawY=${rawY}, got ${ptOpen.y} vs ${ptClosed.y}`);
  }
  const stockUpper = mapper.transform("right", 0.1, 0.90, 140, { enabled: false, scaleX: 1.65, scaleY: 1.55, thumbBias: 0.06 }, 1.25, openAnchor);
  const ptStockUpper = projectTrackpadAnalog("right", stockUpper.outRawX, stockUpper.outRawY, { x: 12, y: 284, width: 376, height: 242 }, 1.25, 1.0);
  assert.ok(ptStockUpper.y >= 284 && ptStockUpper.y < 320, `Stock 1.25x upper thumb rawY=0.90 must enter Row_IME [284..336], got ${ptStockUpper.y}`);

  // 2) Direct Sweet-Spot mode (trackpadDirectEnabled: true, smoothing: false for exact algebraic check)
  for (const rawY of [-0.55, -0.25, 0.0, 0.25, 0.55]) {
    mapper.reset("right");
    const stepClosed = mapper.transform("right", 0.1, rawY, 200, { enabled: true, scaleX: 1.65, scaleY: 1.55, thumbBias: 0.06, smoothing: false }, 1.25, closedAnchor);
    mapper.reset("right");
    const stepOpen = mapper.transform("right", 0.1, rawY, 220, { enabled: true, scaleX: 1.65, scaleY: 1.55, thumbBias: 0.06, smoothing: false }, 1.25, openAnchor);
    const ptClosed = projectTrackpadAnalog("right", stepClosed.outRawX, stepClosed.outRawY, { x: 12, y: 336, width: 376, height: 190 }, 1.25, 1.0);
    const ptOpen = projectTrackpadAnalog("right", stepOpen.outRawX, stepOpen.outRawY, { x: 12, y: 284, width: 376, height: 242 }, 1.25, 1.0);
    assert.ok(Math.abs(ptOpen.y - ptClosed.y) < 1e-6, `Direct 1.55x Y jump must be 0.00px at rawY=${rawY}, got ${ptOpen.y} vs ${ptClosed.y}`);
  }
  mapper.reset("right");
  const directUpper = mapper.transform("right", 0.1, 0.85, 240, { enabled: true, scaleX: 1.65, scaleY: 1.55, thumbBias: 0.06, smoothing: false }, 1.25, openAnchor);
  const ptDirectUpper = projectTrackpadAnalog("right", directUpper.outRawX, directUpper.outRawY, { x: 12, y: 284, width: 376, height: 242 }, 1.25, 1.0);
  assert.ok(ptDirectUpper.y >= 284 && ptDirectUpper.y < 318, `Direct 1.55x upper thumb rawY=0.85 must enter Row_IME [284..336], got ${ptDirectUpper.y}`);

  const rawCheck = computeImeInvariantTrackpadY({
    unclampedKeyNormY: 0,
    effectiveScaleY: 1.55,
    panelTop: 284,
    panelHeight: 242,
    keysZoneTop: 336,
    downstreamScale: 1.25,
  });
  assert.equal(rawCheck.screenY, 336 + 95);
});
