import test from "node:test";
import assert from "node:assert/strict";
import { crossesKey, smoothPath } from "../src/swipe/feedback.ts";
import {
  computeCoordinateScales,
  DualPadSwipeCapture,
  NativeTouchCapture,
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
    padButtons: { left: 38, right: 40 },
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
  const keyboard = {
    m_keyboardDiv: {},
    m_leftTrackpad: { x: 0, y: 0, active: false },
    m_rightTrackpad: { x: 0, y: 0, active: false },
    state: { bLeftTrackpadDown: false, bRightTrackpadDown: false },
    m_trackpadInput: {
      RegisterForAnalog(cb) { onAnalog = cb; return { unregister() {} }; },
      RegisterForGamepadButtonDown(cb) { onDown = cb; return { unregister() {} }; },
      RegisterForGamepadButtonUp(cb) { onUp = cb; return { unregister() {} }; },
    },
  };
  const binding = {
    id: 2,
    root: {},
    keyboard,
    manager: { HandleVirtualKeyDown() {} },
    padButtons: { left: 38, right: 40 },
  };
  return {
    binding,
    geometry,
    touchDown(hand, controller = 0) {
      const pad = hand === "left" ? 38 : 40;
      const state = hand === "left" ? keyboard.m_leftTrackpad : keyboard.m_rightTrackpad;
      state.active = true;
      onDown({ button: pad, controllerIndex: controller });
    },
    move(hand, pt, controller = 0) {
      const pad = hand === "left" ? 38 : 40;
      const state = hand === "left" ? keyboard.m_leftTrackpad : keyboard.m_rightTrackpad;
      state.active = true;
      state.x = pt.x;
      state.y = pt.y;
      onAnalog(pad, controller, 0, 0);
    },
    touchUp(hand, controller = 0) {
      const pad = hand === "left" ? 38 : 40;
      const state = hand === "left" ? keyboard.m_leftTrackpad : keyboard.m_rightTrackpad;
      state.active = false;
      onUp({ button: pad, controllerIndex: controller });
    },
    pressButton(button, controller = 0) {
      onDown({ button, controllerIndex: controller });
      onUp({ button, controllerIndex: controller });
    },
  };
}

test("feedback math handles quadratic curves and swept key rectangles", () => {
  assert.equal(smoothPath([{ x: 0, y: 0 }, { x: 10, y: 10 }]), "M 0 0 L 10 10");
  assert.match(smoothPath([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }]), /^M 0 0 Q 10 10 15 5 L 20 0$/);
  assert.equal(crossesKey({ x: 0, y: 5 }, { x: 20, y: 5 }, { x: 8, y: 0, width: 4, height: 10 }), true);
  assert.equal(crossesKey({ x: 0, y: 20 }, { x: 20, y: 20 }, { x: 8, y: 0, width: 4, height: 10 }), false);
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

test("touchscreen single-key tap and multi-touch chord pass straight through without claiming", () => {
  const geom = makeGeometry(1.25);
  const env = makeFakeTouchEnvironment(geom);
  const completed = [];
  const capture = new NativeTouchCapture(env.binding, geom, { onComplete: tr => completed.push(tr) });

  const h = centerOf(geom, "h");
  const t0 = { identifier: 1, clientX: h.x * 1.25, clientY: h.y * 1.25, target: env.keyElement("h") };
  assert.equal(env.fire("touchstart", [t0], [t0]).prevented, false);
  const t1 = { identifier: 1, clientX: (h.x + 5) * 1.25, clientY: h.y * 1.25, target: env.keyElement("h") };
  assert.equal(env.fire("touchmove", [t1], [t1]).prevented, false);
  assert.equal(env.fire("touchend", [], [t1]).prevented, false);
  assert.equal(completed.length, 0);
  assert.equal(env.getPurgedCount(), 0);
  capture.dispose();
});

test("touchscreen key-exit swipe claims gesture, purges Valve touch state, and unscales CSS zoom", () => {
  const geom = makeGeometry(1.25);
  const env = makeFakeTouchEnvironment(geom);
  const completed = [];
  const capture = new NativeTouchCapture(env.binding, geom, { onComplete: tr => completed.push(tr) });

  const mkTouch = ch => {
    const c = centerOf(geom, ch);
    return { identifier: 7, clientX: c.x * 1.25, clientY: c.y * 1.25, target: env.keyElement("h") };
  };
  env.fire("touchstart", [mkTouch("h")], [mkTouch("h")]);
  const moveRes = env.fire("touchmove", [mkTouch("e")], [mkTouch("e")]);
  assert.equal(moveRes.prevented, true);
  assert.equal(moveRes.stopped, true);
  assert.ok(env.getPurgedCount() >= 4);
  env.fire("touchmove", [mkTouch("l")], [mkTouch("l")]);
  const endRes = env.fire("touchend", [], [mkTouch("o")]);
  assert.equal(endRes.prevented, true);
  assert.equal(completed.length, 1);
  // First point unscaled back to unzoomed key center of 'h'
  assert.equal(Math.round(completed[0].points.touch[0].x), Math.round(centerOf(geom, "h").x));
  capture.dispose();
});

test("dual-trackpad click suppresses swipe while click-free bimanual glide + handoff completes", async () => {
  const geom = makeGeometry(1);
  const env = makeFakePadEnvironment(geom);
  const completed = [];
  const capture = new DualPadSwipeCapture(env.binding, geom, {
    handoffGraceMs: 30,
    onComplete: tr => completed.push(tr),
  });

  // 1. Point-and-click single-key session (move left pad across keys, click LPAD_CLICKED=37, lift) -> suppressed!
  env.touchDown("left");
  env.move("left", centerOf(geom, "a"));
  env.move("left", centerOf(geom, "f"));
  env.pressButton(37);
  env.touchUp("left");
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(completed.length, 0);

  // 2. Click-free alternating + overlapping bimanual swipe ("hello": R h -> lift -> 10ms gap -> L e -> R l -> o)
  env.touchDown("right");
  env.move("right", centerOf(geom, "h"));
  env.touchUp("right");
  await new Promise(resolve => setTimeout(resolve, 10));
  env.touchDown("left");
  env.move("left", centerOf(geom, "e"));
  // Capacitive stick touch (42) must NOT abort swipe
  env.pressButton(42);
  env.touchDown("right");
  env.move("right", centerOf(geom, "l"));
  env.move("right", centerOf(geom, "o"));
  env.touchUp("left");
  env.touchUp("right");
  await new Promise(resolve => setTimeout(resolve, 50));

  assert.equal(completed.length, 1);
  assert.equal(completed[0].mode, "pads");
  assert.ok(completed[0].points.left.length >= 1);
  assert.ok(completed[0].points.right.length >= 2);
  capture.dispose();
});
