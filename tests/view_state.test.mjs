import test from "node:test";
import assert from "node:assert/strict";
import { getView, resetView, updateView } from "../src/viewState.ts";

test("view state defaults to repositories and nav focus", () => {
  resetView();
  assert.deepEqual(getView(), { page: "repos", focus: "nav", fromQam: false });
});

test("view state updates page, focus and QAM origin", () => {
  resetView();
  updateView({ page: "preview", focus: "content", fromQam: true });
  assert.deepEqual(getView(), { page: "preview", focus: "content", fromQam: true });
  updateView({ fromQam: false });
  assert.equal(getView().page, "preview");
  assert.equal(getView().fromQam, false);
});
