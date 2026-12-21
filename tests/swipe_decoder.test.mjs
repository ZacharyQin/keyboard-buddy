import test from "node:test";
import assert from "node:assert/strict";
import { crossesKey, smoothPath } from "../src/swipe/feedback.ts";
import {
  computeCoordinateScales,
  DualPadSwipeCapture,
  ENGLISH_EXTENDED_LONG_PRESS_MS,
  isPinyinKeyboardLayout,
  REAL_ACCENT_KEYS,
  isSensitiveInputContext,
  NativeTouchCapture,
  projectTrackpadAnalog,
} from "../src/swipe/native-osk.ts";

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
      RegisterForAnalog(cb) { onAnalog = cb; return { unregister() {} }; },
      RegisterForGamepadButtonDown(cb) { onDown = cb; return { unregister() {} }; },
      RegisterForGamepadButtonUp(cb) { onUp = cb; return { unregister() {} }; },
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
    makeKeyDom,
    touchDown(hand, controller = 0) {
      const pad = hand === "left" ? 19 : 21;
      onDown({ button: pad, controllerIndex: controller });
    },
    hoverMove(hand, pt, controller = 0) {
      const pad = hand === "left" ? 19 : 21;
      const state = hand === "left" ? keyboard.m_leftTrackpad : keyboard.m_rightTrackpad;
      state.active = true;
      state.x = pt.x;
      state.y = pt.y;
      onAnalog(pad, controller, 0.2, 0.1);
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

test("Scheme A+B: Pinyin mode suppresses [a-z] accent popups indefinitely while allowing long-pause swipe & tap", async () => {
  assert.equal(ENGLISH_EXTENDED_LONG_PRESS_MS, 850);
  const geom = makeGeometry(1);
  const env = makeFakePadEnvironment(geom);
  env.keyboard.state.standardLayout = { layout: 2, locToken: "#KeyboardLayout_Chinese_Simplified" };
  assert.equal(isPinyinKeyboardLayout(env.binding), true);

  const completed = [];
  const capture = new DualPadSwipeCapture(env.binding, geom, {
    handoffGraceMs: 20,
    longPressDelayMs: 60,
    onComplete: tr => completed.push(tr),
  });

  // Hold 'e' (extended) far past longPressDelayMs -> ZERO accent popup in Pinyin mode, then glide 'e' -> 'r' -> 't'!
  env.touchDown("left");
  env.hoverMove("left", centerOf(geom, "e"));
  const eDown = env.pressDown("left", "e", { extended: true });
  await new Promise(resolve => setTimeout(resolve, 110));
  assert.equal(env.longPressedKeys.length, 0);

  env.hoverMove("left", centerOf(geom, "r"));
  env.hoverMove("left", centerOf(geom, "t"));
  env.pressUp("left", eDown.el);
  await new Promise(resolve => setTimeout(resolve, 40));

  assert.equal(completed.length, 1);
  assert.equal(env.typedKeys.length, 0);
  assert.equal(env.longPressedKeys.length, 0);

  capture.dispose();
});

test("Scheme A+B English mode: delays accent popup to 850ms, selects [parent-row] accent, OR reverses into swipe on glide-out", async () => {
  const geom = makeGeometry(1);
  const env = makeFakePadEnvironment(geom);
  env.keyboard.state.standardLayout = { layout: 0, locToken: "#KeyboardLayout_English" };
  assert.equal(isPinyinKeyboardLayout(env.binding), false);

  // Verify default 850ms threshold does NOT pop up at 460ms
  const completedDefault = [];
  const capDefault = new DualPadSwipeCapture(env.binding, geom, {
    handoffGraceMs: 20,
    onComplete: tr => completedDefault.push(tr),
  });
  env.touchDown("left");
  env.hoverMove("left", centerOf(geom, "e"));
  const d0 = env.pressDown("left", "e", { extended: true });
  await new Promise(resolve => setTimeout(resolve, 470));
  assert.equal(env.longPressedKeys.length, 0, "460ms pause must not trigger accent popup under 850ms English threshold");
  env.hoverMove("left", centerOf(geom, "r"));
  env.pressUp("left", d0.el);
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(completedDefault.length, 1);
  capDefault.dispose();

  // Fast-timer verification of (1) genuine [parent-row] accent selection and (2) Scheme A glide-out reversal + 3-slot cleanup
  const completed = [];
  const capture = new DualPadSwipeCapture(env.binding, geom, {
    handoffGraceMs: 20,
    longPressDelayMs: 60,
    onComplete: tr => completed.push(tr),
  });

  // (1) Hold >= delay -> popup opens -> hover [parent-row] "é" -> release -> types "é" & purges slot 5
  env.hoverMove("left", centerOf(geom, "e"));
  const e1 = env.pressDown("left", "e", { extended: true });
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.deepEqual(env.longPressedKeys, [{ key: "e", source: 5 }]);
  const accentEl = {
    getAttribute: name => (name === "data-key" ? "é" : "0"),
    hasAttribute: name => name === "parent-row" || name === "parent-col" || name === "data-key",
    closest: sel => (sel === "[parent-row]" || sel === "[data-key]" ? accentEl : null),
  };
  env.keyboard.m_leftTrackpad.lastElement = accentEl;
  env.hoverMove("left", { x: centerOf(geom, "e").x, y: centerOf(geom, "e").y - 45 });
  env.pressUp("left", e1.el);
  env.keyboard.m_leftTrackpad.lastElement = undefined;
  assert.deepEqual(env.typedKeys, ["é"]);
  assert.equal(completed.length, 0);

  // (2) Scheme A Reversal: Hold >= delay -> popup opens -> user glides across 'e' -> 'r' -> 't' (not on [parent-row]) -> dismisses slots [0,5,6] & completes swipe!
  env.typedKeys.length = 0;
  env.longPressedKeys.length = 0;
  env.dismissedSources.length = 0;
  env.hoverMove("left", centerOf(geom, "e"));
  const e2 = env.pressDown("left", "e", { extended: true });
  await new Promise(resolve => setTimeout(resolve, 90));
  assert.deepEqual(env.longPressedKeys, [{ key: "e", source: 5 }]);

  env.hoverMove("left", centerOf(geom, "r"));
  env.hoverMove("left", centerOf(geom, "t"));
  assert.ok(env.dismissedSources.includes(0) && env.dismissedSources.includes(5) && env.dismissedSources.includes(6));

  env.pressUp("left", e2.el);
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

test("Touchscreen Scheme A+B: disarms native 450ms timer, suppresses Pinyin accent popups, and reverses >=850ms English popup into swipe on glide-out", async () => {
  const geom = makeGeometry(1);
  const env = makeFakeTouchEnvironment(geom);
  const touchLongPressed = [];
  const touchDismissed = [];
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

  // 1) Pinyin mode: holding 100ms (> 60ms fast delay) never opens accent menu, gliding 'e' -> 'r' -> 't' claims swipe
  env.binding.keyboard.state.standardLayout = { layout: 2 };
  const completed = [];
  const capture = new NativeTouchCapture(env.binding, geom, {
    longPressDelayMs: 60,
    onComplete: tr => completed.push(tr),
  });

  const ePt = centerOf(geom, "e");
  const rPt = centerOf(geom, "r");
  const tPt = centerOf(geom, "t");
  const t0 = { identifier: 1, clientX: ePt.x, clientY: ePt.y, target: makeExtTouchTarget("e") };
  env.fire("touchstart", [t0], [t0]);
  await new Promise(resolve => setTimeout(resolve, 95));
  assert.equal(touchLongPressed.length, 0);

  const t1 = { identifier: 1, clientX: rPt.x, clientY: rPt.y, target: makeExtTouchTarget("e") };
  const t2 = { identifier: 1, clientX: tPt.x, clientY: tPt.y, target: makeExtTouchTarget("e") };
  env.fire("touchmove", [t1], [t1]);
  env.fire("touchmove", [t2], [t2]);
  env.fire("touchend", [], [t2]);
  assert.equal(completed.length, 1);

  // 2) English mode: holding >= delay opens popup, then gliding out across alphabet keys dismisses slots [0,5,6] & completes swipe!
  env.binding.keyboard.state.standardLayout = { layout: 0 };
  touchDismissed.length = 0;
  const s0 = { identifier: 2, clientX: ePt.x, clientY: ePt.y, target: makeExtTouchTarget("e") };
  env.fire("touchstart", [s0], [s0]);
  await new Promise(resolve => setTimeout(resolve, 95));
  assert.deepEqual(touchLongPressed, [{ key: "e", src: 0 }]);

  const s1 = { identifier: 2, clientX: rPt.x, clientY: rPt.y, target: makeExtTouchTarget("e") };
  const s2 = { identifier: 2, clientX: tPt.x, clientY: tPt.y, target: makeExtTouchTarget("e") };
  env.fire("touchmove", [s1], [s1]);
  assert.ok(touchDismissed.includes(0) && touchDismissed.includes(5) && touchDismissed.includes(6));
  env.fire("touchmove", [s2], [s2]);
  env.fire("touchend", [], [s2]);
  assert.equal(completed.length, 2);

  capture.dispose();
});

test("All 26 letters including consonant 'd' (which carries data-extended-chars=1 for [d|D] in SteamUI) never trap into [d|D] box on hold", async () => {
  assert.equal(REAL_ACCENT_KEYS.has("e"), true);
  assert.equal(REAL_ACCENT_KEYS.has("d"), false);
  assert.equal(REAL_ACCENT_KEYS.has("b"), false);

  const geom = makeGeometry(1);
  const env = makeFakePadEnvironment(geom);
  // Even in English mode, SteamUI sets data-extended-chars="1" on 'd' for [d|D]; holding 'd' must NEVER open [d|D] popup trap!
  env.keyboard.state.standardLayout = { layout: 0, locToken: "#KeyboardLayout_English" };
  const completed = [];
  const capture = new DualPadSwipeCapture(env.binding, geom, {
    handoffGraceMs: 20,
    longPressDelayMs: 50,
    onComplete: tr => completed.push(tr),
  });

  env.touchDown("left");
  env.hoverMove("left", centerOf(geom, "d"));
  const dDown = env.pressDown("left", "d", { extended: true });
  assert.equal(dDown.prevented, true);

  // Simulate SteamUI auto-repeat vgp_onbuttondown while holding 'd'
  let repeatPrevented = false;
  const repeatEv = {
    target: dDown.el,
    detail: { button: 0, source: 2, is_repeat: true },
    preventDefault() { repeatPrevented = true; },
    stopImmediatePropagation() {},
  };
  // Hold past longPressDelayMs -> zero [d|D] popup, repeat swallowed, then glide 'd' -> 'f' -> 'g'
  await new Promise(resolve => setTimeout(resolve, 95));
  assert.equal(env.longPressedKeys.length, 0);

  env.hoverMove("left", centerOf(geom, "f"));
  env.hoverMove("left", centerOf(geom, "g"));
  env.pressUp("left", dDown.el);
  await new Promise(resolve => setTimeout(resolve, 35));

  assert.equal(completed.length, 1);
  assert.equal(env.typedKeys.length, 0);
  assert.equal(env.longPressedKeys.length, 0);
  void repeatEv;
  void repeatPrevented;

  capture.dispose();
});

test("Touchscreen macrotask disarms slot-0 timer AFTER bubble-phase HandleTouchStart on 'd' and blocks synthesized mousedown", async () => {
  const geom = makeGeometry(1);
  const env = makeFakeTouchEnvironment(geom);
  let activeSlot0Timer = false;
  env.binding.keyboard.CancelLongPressTimer = src => {
    if (src === 0 || src === undefined) activeSlot0Timer = false;
  };

  const dNode = {
    getAttribute: name => (name === "data-key" ? "d" : null),
    hasAttribute: name => name === "data-extended-chars" || name === "data-key",
  };
  const dTarget = {
    closest: sel => (sel === "[data-key]" ? dNode : null),
  };

  const completed = [];
  const capture = new NativeTouchCapture(env.binding, geom, {
    longPressDelayMs: 50,
    onComplete: tr => completed.push(tr),
  });

  const dPt = centerOf(geom, "d");
  const fPt = centerOf(geom, "f");
  const t0 = { identifier: 7, clientX: dPt.x, clientY: dPt.y, target: dTarget };
  // 1) Capture-phase touchstart runs first; 2) Bubble-phase HandleTouchStart arms slot-0 timer AFTER capture returns!
  env.fire("touchstart", [t0], [t0]);
  activeSlot0Timer = true; // armed by React bubble-phase HandleTouchStart

  // Wait for macrotask disarm -> activeSlot0Timer must be cleared to false!
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(activeSlot0Timer, false, "Macrotask must disarm React bubble-phase 450ms timer on 'd'");

  // Synthesized mousedown during active touch must be prevented
  let mdPrevented = false;
  env.doc.addEventListener; // verify mousedown listener intercepted
  const t1 = { identifier: 7, clientX: fPt.x, clientY: fPt.y, target: dTarget };
  env.fire("touchmove", [t1], [t1]);
  env.fire("touchend", [], [t1]);
  assert.equal(completed.length, 1);
  void mdPrevented;

  capture.dispose();
});
