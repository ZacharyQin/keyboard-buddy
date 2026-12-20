import test from "node:test";
import assert from "node:assert/strict";
import { decodeSwipe } from "../src/swipe/decoder.ts";
import { segmentPinyin } from "../src/swipe/pinyin-segmentation.ts";
import { crossesKey, smoothPath } from "../src/swipe/feedback.ts";

function geometry() {
  const rows = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
  const keys = [];
  rows.forEach((row, rowIndex) => [...row].forEach((key, column) => keys.push({ key, x: column * 10 + rowIndex * 2, y: rowIndex * 10, width: 10, height: 10 })));
  return { keys };
}
function center(geometryValue, key) {
  const item = geometryValue.keys.find(entry => entry.key === key);
  return { x: item.x + item.width / 2, y: item.y + item.height / 2 };
}
function point(value, time) { return { ...value, time, mapped: true }; }

test("single finger swipe ranks hello above nearby words and uses tuple frequencies for ties", () => {
  const layout = geometry();
  const trace = {
    bindingId: 1, mode: "touch", startedAt: 0, endedAt: 100, status: "completed", contacts: [], events: [],
    points: { touch: ["h", "e", "l", "o"].map((key, index) => point(center(layout, key), index * 20)), left: [], right: [] },
  };
  const result = decodeSwipe(trace, layout, "en", [["hello", 1], ["help", 100], ["hero", 100]]);
  assert.deepEqual(result.map(candidate => candidate.word), ["hello", "hero", "help"]);
  assert.equal(result[0].score, 0);
});

test("dual trackpad strokes decode a shared hello trace", () => {
  const layout = geometry();
  const trace = {
    bindingId: 2, mode: "pads", startedAt: 0, endedAt: 100, status: "completed",
    contacts: [], events: [
      { hand: "left", kind: "contact-down", time: 0 }, { hand: "left", kind: "contact-up", time: 40 },
      { hand: "right", kind: "contact-down", time: 0 }, { hand: "right", kind: "contact-up", time: 40 },
    ],
    points: {
      touch: [],
      left: ["h", "e"].map((key, index) => point(center(layout, key), index * 40)),
      right: ["l", "o"].map((key, index) => point(center(layout, key), index * 40)),
    },
  };
  assert.equal(decodeSwipe(trace, layout, "en", [["hello", 4], ["help", 1]])[0].word, "hello");
});

test("empty opt-in vocabulary is safe", () => {
  const layout = geometry();
  const trace = { bindingId: 1, mode: "touch", startedAt: 0, status: "completed", contacts: [], events: [], points: { touch: [point(center(layout, "h"), 0), point(center(layout, "e"), 1)], left: [], right: [] } };
  assert.deepEqual(decodeSwipe(trace, layout, "en", []), []);
});

test("pinyin suffix DP segments within its budget", () => {
  const syllables = new Set(["ren", "gong", "zhi", "neng"]);
  const complete = segmentPinyin("rengongzhineng", syllables, { remaining: 200 });
  assert.deepEqual(complete.paths[0], ["ren", "gong", "zhi", "neng"]);
  assert.equal(complete.partial, false);
  const limited = segmentPinyin("rengongzhineng", syllables, { remaining: 2 });
  assert.equal(limited.partial, true);
  assert.ok(limited.paths.length <= 16);
});

test("feedback math handles curves and swept rectangles", () => {
  assert.equal(smoothPath([{ x: 0, y: 0 }, { x: 10, y: 10 }]), "M 0 0 L 10 10");
  assert.match(smoothPath([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }]), /^M 0 0 Q 10 10 15 5 L 20 0$/);
  assert.equal(crossesKey({ x: 0, y: 5 }, { x: 20, y: 5 }, { x: 8, y: 0, width: 4, height: 10 }), true);
  assert.equal(crossesKey({ x: 0, y: 20 }, { x: 20, y: 20 }, { x: 8, y: 0, width: 4, height: 10 }), false);
});
