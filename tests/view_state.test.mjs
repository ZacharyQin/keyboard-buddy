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


test("decoupled frontend osk-core/controller & python rpc domain boundaries", () => {
  const listTsFiles = (relDir) =>
    fs.readdirSync(path.join(rootDir, relDir))
      .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
      .map((f) => path.join(rootDir, relDir, f));

  // 1. Legacy tangled & retired Python fallback files must remain removed
  for (const retired of [
    "src/swipe/native-osk.ts",
    "src/swipe/voice-cursor-controller.ts",
    "src/appearance/voice-waveform.ts",
    "py_modules/keyboard_buddy/swipe_decoder.py",
    "py_modules/keyboard_buddy/swipe_lexicon.py",
    "py_modules/keyboard_buddy/swipe_trace_recorder.py",
    "ibus/engine.py",
  ]) {
    assert.equal(fs.existsSync(path.join(rootDir, retired)), false, `${retired} must remain retired`);
  }

  // 2. Shared foundations (src/osk-core, src/effect, src/qr) must have zero upward imports into feature pillars
  for (const file of [...listTsFiles("src/osk-core"), ...listTsFiles("src/effect"), ...listTsFiles("src/qr")]) {
    const src = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(
      src,
      /from\s+["']\.\.\/(?:swipe|voice|cursor|appearance|lan)(?:\/|$|["'])/,
      `Foundation file ${path.relative(rootDir, file)} must not import feature pillar modules`,
    );
  }

  // 3. All 5 runtime pillar controllers must never cross-import sibling feature pillars
  const pillarRules = [
    { dir: "src/swipe", forbidden: ["voice", "cursor", "appearance", "lan"] },
    { dir: "src/voice", forbidden: ["swipe", "cursor", "appearance", "lan"] },
    { dir: "src/cursor", forbidden: ["swipe", "voice", "appearance", "lan"] },
    { dir: "src/lan", forbidden: ["swipe", "voice", "cursor", "appearance"] },
  ];
  for (const { dir, forbidden } of pillarRules) {
    const re = new RegExp(`from\\s+["']\\.\\.\\/(?:${forbidden.join("|")})(?:\\/|$|["'])`);
    for (const file of listTsFiles(dir)) {
      const src = fs.readFileSync(file, "utf8");
      assert.doesNotMatch(src, re, `Pillar file ${path.relative(rootDir, file)} cross-imports sibling pillar`);
    }
  }
  const oskAppearanceCtrl = fs.readFileSync(
    path.join(rootDir, "src/appearance/OskAppearanceController.ts"),
    "utf8",
  );
  assert.doesNotMatch(
    oskAppearanceCtrl,
    /from\s+["']\.\.\/(?:swipe|voice|cursor|lan)(?:\/|$|["'])/,
    "OskAppearanceController.ts must not import swipe, voice, cursor, or lan modules",
  );

  // 4. Cursor domain promotion & QAM QR Companion icon/matrix integration
  const qam = fs.readFileSync(path.join(rootDir, "src/qam/QuickPanel.tsx"), "utf8");
  assert.match(qam, /QrCompanionIcon/);
  assert.match(qam, /encodeQrMatrix/);
  assert.match(qam, /setCursorConfig/);
  assert.match(qam, /state\?\.cursor\?\.spaceCursorEnabled/);

  // 5. Python plugin.py stays a thin facade (< 260 lines) delegating across 6 orthogonal rpc_* domain modules
  const pluginPy = fs.readFileSync(path.join(rootDir, "py_modules/keyboard_buddy/plugin.py"), "utf8");
  const pluginLines = pluginPy.trimEnd().split("\n").length;
  assert.ok(pluginLines < 260, `Expected plugin.py < 260 lines, got ${pluginLines}`);

  const domainModules = [
    "rpc_lexicon.py",
    "rpc_swipe.py",
    "rpc_voice.py",
    "rpc_cursor.py",
    "rpc_appearance.py",
    "rpc_lan.py",
  ];
  for (const modName of domainModules) {
    const modPath = path.join(rootDir, "py_modules/keyboard_buddy", modName);
    assert.equal(fs.existsSync(modPath), true, `Missing ${modName}`);
    const pyText = fs.readFileSync(modPath, "utf8");
    const siblings = domainModules.filter((m) => m !== modName).map((m) => m.replace(".py", ""));
    const pyCrossRe = new RegExp(`(?:from\\s+\\.\\s+import[^\\n]*(?:${siblings.join("|")})|from\\s+\\.(?:${siblings.join("|")})\\s+import)`);
    assert.doesNotMatch(pyText, pyCrossRe, `${modName} must not cross-import sibling rpc_* modules`);
  }
});
