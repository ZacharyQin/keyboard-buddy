import test from "node:test";
import assert from "node:assert/strict";
import { crossesKey, smoothPath } from "../src/swipe/feedback.ts";
import {
  computeCoordinateScales,
  DualPadSwipeCapture,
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
  const root = {
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 600, height: 165 }),
  };
  const keyboard = {
    m_keyboardDiv: root,
    m_leftTrackpad: { x: 0, y: 0, active: false },
    m_rightTrackpad: { x: 0, y: 0, active: false },
    state: { bLeftTrackpadDown: false, bRightTrackpadDown: false },
    m_trackpadInput: {
      RegisterForAnalog(cb) { onAnalog = cb; return { unregister() {} }; },
      RegisterForGamepadButtonDown(cb) { onDown = cb; return { unregister() {} }; },
      RegisterForGamepadButtonUp(cb) { onUp = cb; return { unregister() {} }; },
    },
  };
  // Use real SteamUI v.pR enum values: LPAD_TOUCH=19, LPAD_CLICK=20, RPAD_TOUCH=21, RPAD_CLICK=22, LSTICK_TOUCH=17
  const binding = {
    id: 2,
    root,
    keyboard,
    manager: { HandleVirtualKeyDown() {} },
    padButtons: { left: 19, right: 21 },
  };
  return {
    binding,
    geometry,
    keyboard,
    touchDown(hand, controller = 0) {
      const pad = hand === "left" ? 19 : 21;
      onDown({ button: pad, controllerIndex: controller });
    },
    move(hand, pt, controller = 0) {
      const pad = hand === "left" ? 19 : 21;
      const state = hand === "left" ? keyboard.m_leftTrackpad : keyboard.m_rightTrackpad;
      state.active = true;
      state.x = pt.x;
      state.y = pt.y;
      onAnalog(pad, controller, 0.2, 0.1);
    },
    rawFrame1BeforePeMount(hand, rawX, rawY, controller = 0) {
      const pad = hand === "left" ? 19 : 21;
      const state = hand === "left" ? keyboard.m_leftTrackpad : keyboard.m_rightTrackpad;
      state.active = false;
      onAnalog(pad, controller, rawX, rawY);
    },
    touchUp(hand, controller = 0) {
      const pad = hand === "left" ? 19 : 21;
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
  // Left pad full right edge (+1) reaches 55% (x = 650); Right pad full left edge (-1) reaches 45% (x = 550)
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

test("dual-trackpad click aborts while multi-substroke cross-pad ping-pong synthesizes one word trace", async () => {
  const geom = makeGeometry(1);
  const env = makeFakePadEnvironment(geom);
  const completed = [];
  const capture = new DualPadSwipeCapture(env.binding, geom, {
    handoffGraceMs: 35,
    onComplete: tr => completed.push(tr),
  });

  // 1. Point-and-click single-key session (LPAD_CLICK = 20) -> suppressed!
  env.touchDown("left");
  env.move("left", centerOf(geom, "a"));
  env.move("left", centerOf(geom, "f"));
  env.pressButton(20);
  env.touchUp("left");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(completed.length, 0);

  // 2. Multi-substroke single-word ping-pong ("hello": R seg0 'h' -> lift -> Frame-1 L seg0 'e' -> lift -> R seg1 'l'->'o')
  env.touchDown("right");
  env.move("right", centerOf(geom, "h"));
  env.touchUp("right");
  await new Promise(resolve => setTimeout(resolve, 12));

  // Quick 1-frame tap on Left pad BEFORE Valve's Pe mounts m_leftTrackpad.active + capacitive LSTICK_TOUCH=17 ignored
  env.touchDown("left");
  env.rawFrame1BeforePeMount("left", -0.25, 0.7);
  env.pressButton(17);
  env.touchUp("left");
  await new Promise(resolve => setTimeout(resolve, 12));

  // Right pad re-lands for seg 1 ('l' -> 'o')
  env.touchDown("right");
  env.move("right", centerOf(geom, "l"));
  env.move("right", centerOf(geom, "o"));
  env.touchUp("right");
  await new Promise(resolve => setTimeout(resolve, 55));

  assert.equal(completed.length, 1);
  assert.equal(completed[0].points.left.length, 1);
  assert.equal(completed[0].points.left[0].seg, 0);
  assert.equal(completed[0].points.right[0].seg, 0);
  assert.equal(completed[0].points.right[completed[0].points.right.length - 1].seg, 1);
  capture.dispose();
});
