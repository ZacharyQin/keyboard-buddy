import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getView, resetView, updateView } from "../src/viewState.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("view state defaults to input engine (repos) and nav focus", () => {
  resetView();
  assert.deepEqual(getView(), { page: "repos", focus: "nav", fromQam: false });
});

test("view state updates page, focus and QAM origin across 6-tab streamlined IA", () => {
  resetView();
  updateView({ page: "voice", focus: "content", fromQam: true });
  assert.deepEqual(getView(), { page: "voice", focus: "content", fromQam: true });
  updateView({ fromQam: false });
  assert.equal(getView().page, "voice");
  assert.equal(getView().fromQam, false);
});

test("v2.6 minimal-friction UI invariants: tri-state header, 6 tabs, zero manual URL/SHA/trace/preview clutter", () => {
  assert.equal(fs.existsSync(path.join(rootDir, "src/pages/PreviewPage.tsx")), false);
  assert.equal(fs.existsSync(path.join(rootDir, "src/pages/RuntimePage.tsx")), false);
  assert.equal(fs.existsSync(path.join(rootDir, "src/qam/QamDetailSheet.tsx")), false);

  const mgr = fs.readFileSync(path.join(rootDir, "src/pages/ManagerPage.tsx"), "utf8");
  assert.match(mgr, /statusConnecting/);
  assert.match(mgr, /statusDisconnected/);
  assert.match(mgr, /statusReconnect/);
  assert.doesNotMatch(mgr, /PreviewPage|RuntimePage/);
  assert.match(mgr, /<main[\s\S]*?kb-content\$\{isPinnedStudio \? " kb-content-studio" : ""\}/);
  const layoutCss = fs.readFileSync(path.join(rootDir, "src/styles/layout.ts"), "utf8");
  assert.match(mgr, /padding:\s*"0px"/);
  assert.match(layoutCss, /@container kb-page \(max-height: 480px\)[\s\S]*?padding-bottom:\s*0px/);
  assert.match(layoutCss, /\.kb-qam \.kb-list-title[\s\S]*?font-size:\s*11\.5px/);
  assert.match(layoutCss, /\.kb-qam \.kb-list-desc[\s\S]*?font-size:\s*9\.5px/);

  const qam = fs.readFileSync(path.join(rootDir, "src/qam/QuickPanel.tsx"), "utf8");
  assert.match(qam, /bootstrapCoreEngine/);
  assert.doesNotMatch(qam, /QamDetailSheet|swipeTraceEnable/);
  assert.match(qam, /state && coreReady &&[\s\S]*?title=\{t\("qamDetails"\)\}/);
  assert.match(qam, /t\("qamSettingsBtn"\)/);
  assert.doesNotMatch(qam, /kb-nav-pills/);

  const swipe = fs.readFileSync(path.join(rootDir, "src/pages/SwipePage.tsx"), "utf8");
  assert.match(swipe, /setBundleEnabled/);
  assert.doesNotMatch(swipe, /swipeTraceEnable|importLocalBundle|swipeDirect/);

  const engine = fs.readFileSync(path.join(rootDir, "src/pages/RepositoriesPage.tsx"), "utf8");
  assert.match(engine, /bootstrapCoreEngine/);
  assert.doesNotMatch(engine, /importLocalRuntime|runtimeDirect/);
});
