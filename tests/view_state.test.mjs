import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getView, resetView, updateView } from "../src/viewState.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("view state defaults to lexicon (repos) and nav focus", () => {
  resetView();
  assert.deepEqual(getView(), { page: "repos", focus: "nav", fromQam: false });
});

test("view state updates page, focus and QAM origin across 5-tab orthogonal IA", () => {
  resetView();
  updateView({ page: "voice", focus: "content", fromQam: true });
  assert.deepEqual(getView(), { page: "voice", focus: "content", fromQam: true });
  updateView({ fromQam: false });
  assert.equal(getView().page, "voice");
  assert.equal(getView().fromQam, false);
});

test("v2.7 orthogonal 4-pillar & 5-tab Lexicon UI invariants", () => {
  assert.equal(fs.existsSync(path.join(rootDir, "src/pages/PreviewPage.tsx")), false);
  assert.equal(fs.existsSync(path.join(rootDir, "src/pages/RuntimePage.tsx")), false);
  assert.equal(fs.existsSync(path.join(rootDir, "src/pages/PhrasesPage.tsx")), false);
  assert.equal(fs.existsSync(path.join(rootDir, "src/qam/QamDetailSheet.tsx")), false);

  const zh = fs.readFileSync(path.join(rootDir, "src/locales/zh-cn.ts"), "utf8");
  const en = fs.readFileSync(path.join(rootDir, "src/locales/en.ts"), "utf8");
  assert.match(zh, /navRepos:\s*"词库"/);
  assert.doesNotMatch(zh, /中文词库/);
  assert.match(en, /navRepos:\s*"Lexicon"/);

  const mgr = fs.readFileSync(path.join(rootDir, "src/pages/ManagerPage.tsx"), "utf8");
  assert.match(mgr, /statusConnecting/);
  assert.match(mgr, /statusDisconnected/);
  assert.match(mgr, /statusRunning/);
  assert.match(mgr, /summarizeActiveModules/);
  assert.doesNotMatch(mgr, /PreviewPage|RuntimePage|PhrasesPage/);
  assert.match(mgr, /<main[\s\S]*?kb-content\$\{isPinnedStudio \? " kb-content-studio" : ""\}/);

  const layoutCss = fs.readFileSync(path.join(rootDir, "src/styles/layout.ts"), "utf8");
  assert.match(mgr, /padding:\s*"0px"/);
  assert.match(layoutCss, /@container kb-page \(max-height: 480px\)[\s\S]*?padding-bottom:\s*0px/);
  assert.match(layoutCss, /\.kb-qam \.kb-list-title[\s\S]*?font-size:\s*11\.5px/);
  assert.match(layoutCss, /\.kb-qam \.kb-list-desc[\s\S]*?font-size:\s*9\.5px/);
  assert.match(layoutCss, /\.kb-qam \.kb-qam-action-row/);

  const qam = fs.readFileSync(path.join(rootDir, "src/qam/QuickPanel.tsx"), "utf8");
  assert.match(qam, /FloatingOskIcon/);
  assert.match(qam, /SpaceCursorIcon/);
  assert.match(qam, /VoiceWaveIcon/);
  assert.match(qam, /SwipeTrailIcon/);
  assert.match(qam, /LexiconSparkIcon/);
  assert.match(qam, /bootstrapCoreEngine/);
  assert.doesNotMatch(qam, /QamDetailSheet|swipeTraceEnable|kb-nav-pills|qamDetails/);
  assert.match(qam, /t\("qamSettingsBtn"\)/);

  const icons = fs.readFileSync(path.join(rootDir, "src/FeatureIcons.tsx"), "utf8");
  assert.match(icons, /kb-ficon is-on/);
  assert.match(icons, /kb-ficon is-off/);

  const swipe = fs.readFileSync(path.join(rootDir, "src/pages/SwipePage.tsx"), "utf8");
  assert.match(swipe, /swipe-ctc-encoder/);
  assert.match(swipe, /swipe-en-lexicon/);
  assert.match(swipe, /setBundleEnabled/);
  assert.doesNotMatch(swipe, /swipeTraceEnable|importLocalBundle|swipeDirect/);

  const lexicon = fs.readFileSync(path.join(rootDir, "src/pages/RepositoriesPage.tsx"), "utf8");
  assert.match(lexicon, /bootstrapCoreEngine/);
  assert.match(lexicon, /saveCustomPhrase/);
  assert.match(lexicon, /removeCustomPhrase/);
  assert.doesNotMatch(lexicon, /swipe-ctc-encoder|importLocalRuntime|runtimeDirect/);
});
