import test from "node:test";
import assert from "node:assert/strict";
import { computeCandidateWindow, formatBytes, isValidSha256, runtimeNeedsUpdate } from "../src/oskState.ts";

test("candidate windows expose five-candidate pages and bounded cursor", () => {
  const candidates = Array.from({ length: 12 }, (_, index) => `c${index + 1}`);
  assert.deepEqual(computeCandidateWindow(candidates.slice(0, 5), 0, false, 0), { entries: ["c1", "c2", "c3", "c4", "c5"], cursorPos: 0 });
  assert.deepEqual(computeCandidateWindow(candidates.slice(5, 10), 1, false, 2), { entries: ["", "", "", "", "", "c6", "c7", "c8", "c9", "c10"], cursorPos: 7 });
  assert.deepEqual(computeCandidateWindow(["c11", "c12"], 2, true, 99), { entries: ["", "", "", "", "", "", "", "", "", "", "c11", "c12"], cursorPos: 11 });
  assert.deepEqual(computeCandidateWindow(["c1"], -4, false, -4), { entries: ["c1", "", "", "", ""], cursorPos: 0 });
});

test("sha256 validation and byte formatting", () => {
  assert.equal(isValidSha256("a".repeat(64)), true);
  assert.equal(isValidSha256("a".repeat(63)), false);
  assert.equal(isValidSha256("z".repeat(64)), false);
  assert.equal(formatBytes(0), "未知");
  assert.equal(formatBytes(1024), "0.00 MiB");
  assert.equal(formatBytes(1024 * 1024), "1.00 MiB");
});

test("runtime update decision considers install state, manifest flag and hashes", () => {
  assert.equal(runtimeNeedsUpdate(false, "", "a"), true);
  assert.equal(runtimeNeedsUpdate(true, "a", "a"), false);
  assert.equal(runtimeNeedsUpdate(true, "a", "b"), true);
  assert.equal(runtimeNeedsUpdate({ installed: true, needsUpdate: false, version: "1", expectedVersion: "1" }), false);
  assert.equal(runtimeNeedsUpdate({ installed: true, needsUpdate: true }), true);
});
