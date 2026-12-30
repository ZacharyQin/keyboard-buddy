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
  assert.match(zh, /navRepos:\s*"输入引擎"/);
  assert.doesNotMatch(zh, /中文词库/);
  assert.match(en, /navRepos:\s*"Input Engine"/);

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
  assert.match(qam, /RimeRuntimeChipIcon/);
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
    "rpc_maintenance.py",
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


test("Swipe Input toggle is strictly locked OFF in QAM and Settings until either Rime Lexicon or English Swipe Lexicon is enabled", async () => {
  const { canEnableSwipeInput, isSwipeEffectivelyActive } = await import("../src/oskState.ts");

  const baseState = {
    enabled: false,
    activeRepoId: null,
    deployed: false,
    runtime: { installed: false },
    bundles: [],
    swipe: {
      enabled: true,
      touchEnabled: true,
      padsEnabled: false,
      trailEnabled: true,
      enLexiconInstalled: false,
      enLexiconEnabled: false,
    },
  };

  // 1. Neither lexicon installed/enabled -> locked even if swipe.enabled was true in state.json
  assert.equal(canEnableSwipeInput(baseState), false);
  assert.equal(isSwipeEffectivelyActive(baseState), false);

  // 2. Installed on disk, but BOTH switches are OFF -> still locked!
  const installedButOff = {
    ...baseState,
    enabled: false,
    activeRepoId: "rime-ice",
    deployed: true,
    runtime: { installed: true },
    swipe: { ...baseState.swipe, enLexiconInstalled: true, enLexiconEnabled: false },
  };
  assert.equal(canEnableSwipeInput(installedButOff), false);
  assert.equal(isSwipeEffectivelyActive(installedButOff), false);

  // 3. Turning ON Chinese Lexicon switch unlocks Swipe Input
  const rimeOn = { ...installedButOff, enabled: true };
  assert.equal(canEnableSwipeInput(rimeOn), true);
  assert.equal(isSwipeEffectivelyActive(rimeOn), true);

  // 4. Turning ON standalone English Swipe Lexicon (with Chinese Lexicon OFF) also unlocks Swipe Input
  const enOnlyOn = {
    ...installedButOff,
    enabled: false,
    swipe: { ...installedButOff.swipe, enLexiconEnabled: true },
  };
  assert.equal(canEnableSwipeInput(enOnlyOn), true);
  assert.equal(isSwipeEffectivelyActive(enOnlyOn), true);

  // 5. Verify both QAM (QuickPanel.tsx) and Settings (SwipePage.tsx) gate the Swipe toggle on swipeUnlockable
  const qam = fs.readFileSync(path.join(rootDir, "src/qam/QuickPanel.tsx"), "utf8");
  const swipePage = fs.readFileSync(path.join(rootDir, "src/pages/SwipePage.tsx"), "utf8");
  assert.match(qam, /disabled=\{!swipeUnlockable \|\| taskRunning\}/);
  assert.match(swipePage, /disabled=\{!state \|\| !swipeUnlockable \|\| taskRunning\}/);
});


test("Lexicon, Swipe, and Voice pages render unified dual-state SVG icons across uninstalled download tiles, schemas, addons, and switches", () => {
  const swipeSrc = fs.readFileSync(path.join(rootDir, "src/pages/SwipePage.tsx"), "utf8");
  const reposSrc = fs.readFileSync(path.join(rootDir, "src/pages/RepositoriesPage.tsx"), "utf8");
  const voiceSrc = fs.readFileSync(path.join(rootDir, "src/pages/VoicePage.tsx"), "utf8");
  const iconsSrc = fs.readFileSync(path.join(rootDir, "src/FeatureIcons.tsx"), "utf8");

  // 1. SwipePage uses dual-state TrailGlowIcon (zero static FaMagic) and shows NeuralEncoderIcon & EnglishLexiconIcon in both uninstalled & installed states
  assert.doesNotMatch(swipeSrc, /FaMagic/);
  assert.match(swipeSrc, /TrailGlowIcon/);
  assert.equal((swipeSrc.match(/<NeuralEncoderIcon\b/g) || []).length, 2, "NeuralEncoderIcon must appear in both uninstalled and installed cards");
  assert.equal((swipeSrc.match(/<EnglishLexiconIcon\b/g) || []).length, 2, "EnglishLexiconIcon must appear in both uninstalled and installed cards");

  // 2. RepositoriesPage renders dedicated icons for bootstrap, all 3 Rime schemas (rime-ice / rime-wanxiang / rime-frost), Moegirl addon, custom phrases, and maintenance tiles
  assert.match(reposSrc, /RimeCoreBootstrapIcon/);
  assert.match(reposSrc, /RimeSchemaIcon/);
  assert.equal((reposSrc.match(/<MoegirlAddonIcon\b/g) || []).length, 2, "MoegirlAddonIcon must appear in both uninstalled and installed addon cards");
  assert.equal((reposSrc.match(/<WanxiangGramIcon\b/g) || []).length, 2, "WanxiangGramIcon must appear in both uninstalled and installed grammar model cards");
  assert.match(reposSrc, /CustomPhraseIcon/);
  assert.match(reposSrc, /RimeWorkspaceIcon/);
  assert.match(reposSrc, /RimeRuntimeChipIcon/);
  assert.match(iconsSrc, /repoId === "rime-ice"/);
  assert.match(iconsSrc, /repoId === "rime-wanxiang"/);
  assert.match(iconsSrc, /repoId === "rime-frost"/);

  // 3. VoicePage renders OfflineVoiceEngineIcon & OfflineStageGlyph on the local offline workflow card and 5-stage pipeline
  assert.match(voiceSrc, /OfflineVoiceEngineIcon/);
  assert.match(voiceSrc, /OfflineStageGlyph/);
});


test("input engine rename, QAM ordering, repo update wiring, and 5-stage offline telemetry UI invariants", () => {
  const zh = fs.readFileSync(new URL("../src/locales/zh-cn.ts", import.meta.url), "utf8");
  const en = fs.readFileSync(new URL("../src/locales/en.ts", import.meta.url), "utf8");
  const qam = fs.readFileSync(new URL("../src/qam/QuickPanel.tsx", import.meta.url), "utf8");
  const reposPage = fs.readFileSync(new URL("../src/pages/RepositoriesPage.tsx", import.meta.url), "utf8");
  const managerPage = fs.readFileSync(new URL("../src/pages/ManagerPage.tsx", import.meta.url), "utf8");
  const voicePage = fs.readFileSync(new URL("../src/pages/VoicePage.tsx", import.meta.url), "utf8");

  // 1. Settings nav renamed to 输入引擎 with microchip icon
  assert.match(zh, /navRepos:\s*"输入引擎"/);
  assert.match(zh, /pageReposTitle:\s*"输入引擎"/);
  assert.match(en, /navRepos:\s*"Input Engine"/);
  assert.match(managerPage, /FaMicrochip/);

  // 2 & 3. QAM order: QR -> Voice -> Rime Engine -> Swipe -> Float -> Cursor, and distinct Rime Engine label
  assert.match(zh, /qamShortLexicon:\s*"Rime 输入引擎"/);
  const idxQr = qam.indexOf('t("qamShortQr")');
  const idxVoice = qam.indexOf('t("qamShortVoice")');
  const idxEngine = qam.indexOf('t("qamShortLexicon")');
  const idxShuangpin = qam.indexOf('t("qamShortShuangpin")');
  const idxSwipe = qam.indexOf('t("qamShortSwipe")');
  const idxFloat = qam.indexOf('t("qamShortFloat")');
  const idxCursor = qam.indexOf('t("qamShortCursor")');
  assert.ok(idxQr > 0 && idxQr < idxVoice, "QR must precede Voice");
  assert.ok(idxVoice < idxEngine, "Voice must precede Rime Engine");
  assert.ok(idxEngine < idxShuangpin, "Rime Engine must precede Shuangpin");
  assert.ok(idxShuangpin < idxSwipe, "Shuangpin must precede Swipe");
  assert.ok(idxSwipe < idxFloat, "Swipe must precede Floating OSK");
  assert.ok(idxFloat < idxCursor, "Floating OSK must precede Space Cursor");

  // 4. RepositoriesPage master switch renamed & updateRepo wired
  assert.match(zh, /repoEnabled:\s*"替换 Rime 输入引擎"/);
  assert.match(reposPage, /updateRepo\(repo\.id\)/);

  // 6 & 7. VoicePage player-friendly CPU/RAM copy, separate self-test row with icon, active stage border & released status
  assert.doesNotMatch(zh, /五级纯本地 CPU 协同流水线/);
  assert.match(zh, /voiceLocalPipelineLabel:.*CPU.*MB/);
  assert.match(zh, /voiceLocalStageReleased:\s*"已释放"/);
  assert.match(voicePage, /kb-offline-selftest-row/);
  assert.match(voicePage, /OfflineSelfTestIcon/);
  assert.match(voicePage, /is-active-stage/);
  assert.match(voicePage, /is-stage-released/);

  // SwipePage top-right omits redundant '英文词库 · 未启用' pill when English lexicon is off
  const swipePage = fs.readFileSync(new URL("../src/pages/SwipePage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(swipePage, /swipeEnglishOffPill/);
});


test("Standalone Shuangpin settings page covers the 4 mainstream schemes & complete 26-key QWERTY mnemonic diagrams", async () => {
  const { SHUANGPIN_SCHEMES, SHUANGPIN_DRILLS, encodeSyllableToShuangpin } = await import("../src/shuangpin.ts");
  assert.ok(SHUANGPIN_DRILLS.length >= 6);
  assert.equal(encodeSyllableToShuangpin("shuang", "flypy").primary, "ul");
  assert.equal(encodeSyllableToShuangpin("shuang", "zrm").primary, "ud");
  assert.equal(encodeSyllableToShuangpin("ang", "flypy").primary, "ah");
  assert.equal(encodeSyllableToShuangpin("ang", "ms").primary, "oh");
  assert.equal(encodeSyllableToShuangpin("jing", "ms").primary, "j;");
  assert.equal(encodeSyllableToShuangpin("jing", "ms").compactAlt, "jy");
  const spPageSrc = fs.readFileSync(path.join(rootDir, "src/pages/ShuangpinPage.tsx"), "utf8");
  assert.match(spPageSrc, /ShuangpinInteractiveStage/);
  const heroPos = spPageSrc.indexOf("kb-sp-hero-section");
  const schemePos = spPageSrc.indexOf("kb-sp-scheme-grid");
  assert.ok(heroPos > 0 && heroPos < schemePos, "Hero Stage must sit above Scheme selector");
  assert.doesNotMatch(spPageSrc, /spSwipeFollowTitle|swipeFollow/, "SwipeFollow card must be removed");
  assert.match(spPageSrc, /kb-sp-toggle-grid/, "Master & keycap mnemonic toggles align in 2-col grid above 4-col scheme row");
  assert.match(spPageSrc, /setShuangpinConfig\(\{\s*keycapHints:\s*next\s*\}\)/);
  assert.doesNotMatch(spPageSrc, /kb-sp-hero-top/, "Hero Stage must not render a redundant title/badge header bar");
  assert.doesNotMatch(spPageSrc, /spBaseLexiconPrefix/, "Hero Stage must not render redundant base lexicon status pills");
  assert.doesNotMatch(spPageSrc, /kb-sp-scheme-desc/, "Scheme selector tiles must stay self-evident without explanatory prose");
  assert.doesNotMatch(spPageSrc, /kb-sp-keymap-foot/, "Stage must not render explanatory footnote rules");
  assert.match(spPageSrc, /previewCandidates\(clean,\s*false,\s*spec\.rimeSchemaId\)/);
  assert.deepEqual(
    SHUANGPIN_SCHEMES.map((s) => s.id),
    ["flypy", "zrm", "ms", "sogou"],
  );
  for (const spec of SHUANGPIN_SCHEMES) {
    const keys = spec.rows.flat().map((c) => c.key).sort().join("");
    assert.equal(keys, "ABCDEFGHIJKLMNOPQRSTUVWXYZ", `Scheme ${spec.id} must cover all 26 keys`);
    const flat = spec.rows.flat();
    assert.equal(flat.find((c) => c.key === "V")?.specialInitial, "zh");
    assert.equal(flat.find((c) => c.key === "I")?.specialInitial, "ch");
    assert.equal(flat.find((c) => c.key === "U")?.specialInitial, "sh");
    assert.equal(Boolean(flat.find((c) => c.key === "O")?.zeroInitialLead), spec.id === "ms" || spec.id === "sogou");
  }
});


test("Enhancement dict-addon catalog covers Steam Deck tech, local Steam library, web slang, moegirl, and wiktionary", () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(rootDir, "config/recommended-repos.json"), "utf8"));
  const addons = catalog.repositories.filter((r) => r.kind === "dict-addon");
  assert.deepEqual(
    addons.map((a) => a.id),
    [
      "deck-tech-gaming",
      "steam-local-library",
      "zhwiki-web-slang",
      "mw2fcitx-moegirl",
      "zhwiktionary",
    ],
  );
  const iconsSrc = fs.readFileSync(path.join(rootDir, "src/FeatureIcons.tsx"), "utf8");
  for (const id of ["deck-tech-gaming", "steam-local-library", "zhwiki-web-slang", "zhwiktionary"]) {
    assert.ok(iconsSrc.includes(`repoId === "${id}"`), `FeatureIcons.tsx must render dedicated glyph for ${id}`);
  }
});


test("Settings page rename, default-collapsed licenses, installed asset uninstall plans, and self-contained portal modal styles", async () => {
  const { computeAssetUninstallPlan } = await import("../src/oskState.ts");
  const { kbCoreStyles, kbLayoutUtilityStyles, kbStyles } = await import("../src/styles/index.ts");

  // 1. Core stylesheet remains strictly 52,162 bytes without 1px drift
  assert.equal(kbCoreStyles.length, 52162);

  // 2. Nav & page title renamed to Settings / 设置 with FaCog icon
  const zh = fs.readFileSync(path.join(rootDir, "src/locales/zh-cn.ts"), "utf8");
  const en = fs.readFileSync(path.join(rootDir, "src/locales/en.ts"), "utf8");
  const mgr = fs.readFileSync(path.join(rootDir, "src/pages/ManagerPage.tsx"), "utf8");
  assert.match(zh, /navLicenses:\s*"设置"/);
  assert.match(zh, /pageLicensesTitle:\s*"设置"/);
  assert.match(en, /navLicenses:\s*"Settings"/);
  assert.match(en, /pageLicensesTitle:\s*"Settings"/);
  assert.match(mgr, /\{\s*id:\s*"licenses",\s*label:\s*"navLicenses",\s*icon:\s*FaCog\s*\}/);
  assert.doesNotMatch(mgr, /FaFileAlt/);

  // 3. Open-source license cards default-collapsed behind showLicenses = false toggle on Settings page
  const licPage = fs.readFileSync(path.join(rootDir, "src/pages/LicensesPage.tsx"), "utf8");
  assert.match(licPage, /const\s*\[showLicenses,\s*setShowLicenses\]\s*=\s*useState\(false\)/);
  assert.match(licPage, /licensesSectionToggleShow/);
  assert.match(licPage, /licensesSectionToggleHide/);
  assert.match(licPage, /\{showLicenses\s*&&\s*\(/);
  assert.match(licPage, /<StorageUsagePanel\s+state=\{state\}\s+actionBusy=\{actionBusy\}\s+runAction=\{runAction\}\s*\/>/);

  // 4. KbConfirmDialog mounts self-contained <KeyboardBuddyStyles />, modalClassName="kb-modal-pos", max-height scroll body, single-shot accept lock, and neutralizes Steam GenericConfirmDialog & CSS-Loader Glance double-frame
  const compSrc = fs.readFileSync(path.join(rootDir, "src/components.tsx"), "utf8");
  assert.match(compSrc, /modalClassName="kb-modal-pos"/);
  assert.match(compSrc, /<KeyboardBuddyStyles\s*\/>/);
  assert.match(compSrc, /kb-modal-scroll-body/);
  assert.match(compSrc, /kb-modal-cascade-box/);
  assert.match(compSrc, /closedRef\.current/);
  assert.match(compSrc, /confirmCascadeHeader/);
  assert.match(kbLayoutUtilityStyles, /\.kb-modal-pos\s+\.DialogContent\._DialogLayout\.kb-modal-shell/);
  assert.match(kbLayoutUtilityStyles, /\.DialogContent\._DialogLayout\.GenericConfirmDialog\.kb-modal-shell/);
  assert.match(kbLayoutUtilityStyles, /max-height:\s*min\(86vh,\s*470px\)\s*!important/);
  assert.match(kbLayoutUtilityStyles, /\.kb-modal-shell\s+\.kb-modal-scroll-body[\s\S]*?overflow-y:\s*auto/);
  assert.match(kbLayoutUtilityStyles, /clip-path:\s*none\s*!important/);
  assert.match(kbStyles, /\.kb-modal-shell\s+\.kb-modal-actions\s+\.kb-compact-button\.kb-btn-danger/);

  // 5. StorageUsagePanel maps ALL UninstallableAssetId targets (including rime-runtime-only, repo, wallpaper) and requires confirmDestructive for cache/traces
  const maintSrc = fs.readFileSync(path.join(rootDir, "src/pages/MaintenancePanels.tsx"), "utf8");
  assert.match(maintSrc, /computeAssetUninstallPlan/);
  assert.match(maintSrc, /case "rime-core":[\s\S]*?removeRimeCoreAssets\(\)/);
  assert.match(maintSrc, /case "rime-runtime-only":[\s\S]*?removeRuntimeBundle\(\)/);
  assert.match(maintSrc, /case "rime-wanxiang-gram":[\s\S]*?removeBundle\(target\.assetId\)/);
  assert.match(maintSrc, /rimeGrammar:\s*"#f59e0b"/);
  assert.match(maintSrc, /uninstallRepo\(target\.repoId\)/);
  assert.match(maintSrc, /removeKeyboardWallpaper\(target\.wallpaperId\)/);
  assert.match(maintSrc, /storageConfirmTracesTitle/);
  assert.match(maintSrc, /storageConfirmAllSafeTitle/);

  // 6. Pure cascade plan truth-table verification across all heavy assets, residue, diskBytes, and online-mode highlight
  const baseState = {
    enabled: true,
    activeRepoId: "rime-ice",
    activeSchema: "rime_ice",
    deployed: true,
    runtime: { installed: true, diskBytes: 12582912, librimeVersion: "1.19.0" },
    repositories: [{ id: "rime-ice", kind: "schema-pack", installed: true, diskBytes: 39845888, active: true }],
    bundles: [
      { id: "voice-zh-offline", installed: true, diskBytes: 488626535, enabled: true },
      { id: "swipe-ctc-encoder", installed: true, diskBytes: 4210688, enabled: true },
      { id: "swipe-en-lexicon", installed: true, diskBytes: 244736, expectedSize: 78401, enabled: true },
    ],
    swipe: {
      enabled: true,
      touchEnabled: true,
      padsEnabled: true,
      trailEnabled: true,
      enLexiconInstalled: true,
      enLexiconEnabled: true,
      ctcEncoderInstalled: true,
      ctcEncoderEnabled: true,
    },
    voice: {
      enabled: true,
      mode: "local",
      offlineInstalled: true,
      provider: "openai_compat",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini-transcribe",
      language: "zh",
      holdKey: "SwitchKeys_Layout",
      physicalShortcut: "both",
      waveformEnabled: true,
      hasApiKey: false,
      apiKeyPreview: "",
    },
    shuangpin: { enabled: true, scheme: "flypy", keycapHints: true },
  };

  // 6a. Offline voice pack: local mode + no API key -> effectivelyActive=true, warns Voice Input will pause
  const voiceLocalNoKey = computeAssetUninstallPlan(baseState, "voice-zh-offline");
  assert.equal(voiceLocalNoKey.installed, true);
  assert.equal(voiceLocalNoKey.effectivelyActive, true);
  assert.deepEqual(voiceLocalNoKey.cascadeKeys, ["storageAssetVoiceCascadePause"]);

  // 6b. Offline voice pack: online mode active -> effectivelyActive MUST be false (offline pack not active!) & keeps online service active
  const voiceOnline = computeAssetUninstallPlan(
    { ...baseState, voice: { ...baseState.voice, mode: "online", hasApiKey: true } },
    "voice-zh-offline",
  );
  assert.equal(voiceOnline.effectivelyActive, false, "Offline voice card must NOT highlight as active while online mode is selected");
  assert.deepEqual(voiceOnline.cascadeKeys, ["storageAssetVoiceCascadeKeepOnline"]);

  // 6c. English swipe lexicon uses actual unpacked diskBytes (244,736 B ~239 KiB) instead of 78,401 B compressed archive size
  const enWithRime = computeAssetUninstallPlan(baseState, "swipe-en-lexicon");
  assert.equal(enWithRime.installed, true);
  assert.equal(enWithRime.displayBytes, 244736);
  assert.deepEqual(enWithRime.cascadeKeys, ["storageAssetEnSwipeCascadeKeepZh"]);

  // 6d. English swipe lexicon residue detection when interrupted download left partial dir
  const enResidue = computeAssetUninstallPlan(
    {
      ...baseState,
      bundles: baseState.bundles.map((b) =>
        b.id === "swipe-en-lexicon" ? { ...b, installed: false, hasResidue: true, diskBytes: 12288 } : b,
      ),
      swipe: { ...baseState.swipe, enLexiconInstalled: false, enLexiconEnabled: false },
    },
    "swipe-en-lexicon",
  );
  assert.equal(enResidue.installed, false);
  assert.equal(enResidue.hasResidue, true);

  // 6e. Rime core + repos when CTC encoder AND English swipe are active -> keeps EN IBus engine registered (no false full-drop-in fallback claim!)
  const rimeWithCtcAndEn = computeAssetUninstallPlan(baseState, "rime-core");
  assert.equal(rimeWithCtcAndEn.installed, true);
  assert.deepEqual(rimeWithCtcAndEn.cascadeKeys, [
    "storageAssetRimeCoreCascadeBase",
    "storageAssetRimeCoreCascadeCtcOff",
    "storageAssetRimeCoreCascadeKeepEnSwipe",
    "storageAssetRimeCoreRemoveIbusKeepEn",
  ]);

  // 6f. Rime core when English swipe lexicon is enabled on disk, but swipe master switch is OFF -> accurate EnSwipeReady + full IBus fallback
  const rimeEnInstalledButSwipeOff = computeAssetUninstallPlan(
    {
      ...baseState,
      bundles: baseState.bundles.map((b) => (b.id === "swipe-ctc-encoder" ? { ...b, enabled: false } : b)),
      swipe: { ...baseState.swipe, enabled: false, ctcEncoderEnabled: false },
    },
    "rime-core",
  );
  assert.deepEqual(rimeEnInstalledButSwipeOff.cascadeKeys, [
    "storageAssetRimeCoreCascadeBase",
    "storageAssetRimeCoreCascadeEnSwipeReady",
    "storageAssetRimeCoreRemoveIbusFullFallback",
  ]);

  // 6g. Rime core when English swipe lexicon is NOT enabled -> turns off Swipe Input & removes user-space IBus drop-in
  const rimeWithoutCtcOrEn = computeAssetUninstallPlan(
    {
      ...baseState,
      bundles: baseState.bundles.map((b) =>
        b.id === "swipe-en-lexicon" || b.id === "swipe-ctc-encoder" ? { ...b, enabled: false } : b,
      ),
      swipe: { ...baseState.swipe, enLexiconEnabled: false, ctcEncoderEnabled: false },
    },
    "rime-core",
  );
  assert.deepEqual(rimeWithoutCtcOrEn.cascadeKeys, [
    "storageAssetRimeCoreCascadeBase",
    "storageAssetRimeCoreCascadeSwipeOff",
    "storageAssetRimeCoreRemoveIbusFullFallback",
  ]);

  // 7. RepositoriesPage allows deleting the primary schema even when paused or active, and passes cascadeItems
  const reposSrc = fs.readFileSync(path.join(rootDir, "src/pages/RepositoriesPage.tsx"), "utf8");
  assert.match(reposSrc, /repoAddonUninstallCascadeFmt/);
  assert.match(reposSrc, /storageRepoPrimaryRemoveTitleFmt/);
});


test("Primary schema uninstall uses dedicated cascade copy, empty 0-byte residue never reports full unpacked MB, and KbConfirmDialog + StorageUsagePanel execute real React 19 render/confirm/cancel/gamepad/production-kbApp-busy flows", async () => {
  const { computeAssetUninstallPlan, computePrimaryRepoUninstallCascadeKeys } = await import("../src/oskState.ts");
  const { kbLayoutUtilityStyles } = await import("../src/styles/index.ts");
  const { en } = await import("../src/locales/en.ts");
  const { zhCn } = await import("../src/locales/zh-cn.ts");

  // 1. [M08] Empty 0-byte residue directory MUST report displayBytes === 0 (never 488 MB or 4.2 MB unpacked fallback!)
  const zeroResidueState = {
    enabled: false,
    activeRepoId: null,
    deployed: false,
    runtime: { installed: false, hasResidue: true, diskBytes: 0 },
    repositories: [{ id: "rime-ice", kind: "schema-pack", installed: false, hasResidue: true, diskBytes: 0, estimatedSize: 20000000 }],
    bundles: [
      { id: "voice-zh-offline", installed: false, hasResidue: true, diskBytes: 0, unpackedSize: 488626535 },
      { id: "rime-wanxiang-gram", installed: false, hasResidue: true, diskBytes: 0, unpackedSize: 384020000 },
      { id: "swipe-ctc-encoder", installed: false, hasResidue: true, diskBytes: 0, unpackedSize: 4210688, expectedSize: 1500000 },
      { id: "swipe-en-lexicon", installed: false, hasResidue: true, diskBytes: 0, unpackedSize: 244736 },
    ],
  };
  for (const id of ["voice-zh-offline", "rime-wanxiang-gram", "swipe-ctc-encoder", "swipe-en-lexicon", "rime-runtime-only", "rime-core"]) {
    const plan = computeAssetUninstallPlan(zeroResidueState, id);
    assert.equal(plan.installed, false);
    assert.equal(plan.hasResidue, true);
    assert.equal(plan.displayBytes, 0, `${id} with 0-byte residue must report displayBytes === 0`);
  }

  // 2. [M09] Active primary schema uninstall uses dedicated storageRepoPrimaryCascadeBase, unselected primary & offline addon have dedicated copy
  const primaryKeys = computePrimaryRepoUninstallCascadeKeys({
    enabled: true,
    activeRepoId: "rime-ice",
    deployed: true,
    runtime: { installed: true },
    bundles: [{ id: "swipe-ctc-encoder", installed: true, enabled: true }],
    swipe: { enabled: true, ctcEncoderInstalled: true, ctcEncoderEnabled: true, enLexiconInstalled: false, enLexiconEnabled: false },
  });
  assert.deepEqual(primaryKeys, [
    "storageRepoPrimaryCascadeBase",
    "storageAssetRimeCoreCascadeCtcOff",
    "storageAssetRimeCoreCascadeSwipeOff",
    "storageAssetRimeCoreRemoveIbusFullFallback",
  ]);
  assert.doesNotMatch(en.storageRepoPrimaryCascadeBase, /resets schema to Full Pinyin/);
  assert.doesNotMatch(zhCn.storageRepoPrimaryCascadeBase, /自动归位全拼/);
  assert.match(en.repoAddonUninstallOfflineCascadeFmt, /runtime is reinstalled/i);
  assert.match(zhCn.repoAddonUninstallOfflineCascadeFmt, /重装运行时/);

  // 3. [M05 Layout Contract] Flex column modal card with flex:1 min-height:0 overflow-y:auto scroll body and flex-shrink:0 pinned action footer inside max-height: min(86vh, 470px)
  assert.match(kbLayoutUtilityStyles, /\.kb-modal-shell\s+\.kb-modal-card[\s\S]*?max-height:\s*min\(86vh,\s*470px\)\s*!important[\s\S]*?display:\s*flex\s*!important[\s\S]*?flex-direction:\s*column\s*!important/);
  assert.match(kbLayoutUtilityStyles, /\.kb-modal-shell\s+\.kb-modal-scroll-body[\s\S]*?flex:\s*1\s+1\s+auto[\s\S]*?min-height:\s*0px[\s\S]*?overflow-y:\s*auto/);
  assert.match(kbLayoutUtilityStyles, /\.kb-modal-shell\s+\.kb-modal-actions[\s\S]*?flex-shrink:\s*0/);

  // 4. [T6 + T7] Bundle & execute real React 19 SSR markup (`react-dom/server` `renderToStaticMarkup` for long-copy Portal HTML/CSS verification)
  //    PLUS stateful interaction execution wired to PRODUCTION `kbApp.runAction` (NO synthetic `isActionBusy` prop!)
  const ReactReal = await import("react");
  const ReactJsxRuntime = await import("react/jsx-runtime");
  const ReactDOMServer = await import("react-dom/server");
  const esbuild = await import("esbuild");
  const vm = await import("node:vm");

  const harnessEntry = `
    export { KbConfirmDialog, confirmDestructive } from "./src/components.tsx";
    export { StorageUsagePanel } from "./src/pages/MaintenancePanels.tsx";
    export { RepositoriesPage } from "./src/pages/RepositoriesPage.tsx";
    export { kbApp } from "./src/effect/live.ts";
  `;
  const built = await esbuild.build({
    stdin: {
      contents: harnessEntry,
      resolveDir: rootDir,
      sourcefile: "modal-harness-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    external: ["react", "react-dom", "@decky/ui", "@decky/api", "react-icons/*"],
  });

  // First: render KbConfirmDialog with 12 long cascade items through REAL React 19 `ReactDOMServer.renderToStaticMarkup`!
  const ssrModule = { exports: {} };
  const ssrDeckyUi = new Proxy(
    {
      NavEntryPositionPreferences: { MAINTAIN_X: 1, MAINTAIN_Y: 2, FIRST: 0 },
      showModal: () => ({ Close: () => {} }),
      findSP: () => null,
      findModuleExport: () => null,
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return function RealDeckyStub(props) {
          return ReactReal.createElement("div", { "data-decky-comp": String(prop), className: props?.className }, props?.children);
        };
      },
    },
  );
  const ssrCtx = {
    module: ssrModule,
    exports: ssrModule.exports,
    require: (id) => {
      if (id === "react") return ReactReal.default ?? ReactReal;
      if (id === "react/jsx-runtime") return ReactJsxRuntime.default ?? ReactJsxRuntime;
      if (id === "react-dom") return { createPortal: (n) => n };
      if (id === "@decky/ui") return ssrDeckyUi;
      if (id === "@decky/api") {
        return {
          callable: () => async () => ({ ok: true }),
          addEventListener: () => () => {},
          removeEventListener: () => {},
          openFilePicker: async () => ({ path: "" }),
          toaster: { toast: () => {} },
        };
      }
      if (id.startsWith("react-icons/")) {
        return new Proxy({}, { get: (_t, p) => () => ReactReal.createElement("svg", { "data-icon": String(p) }) });
      }
      throw new Error(`Unexpected require: ${id}`);
    },
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    queueMicrotask,
    Promise,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    window: { location: { search: "?language=english" }, navigator: { language: "en-US", languages: ["en-US"] }, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, addEventListener: () => {}, removeEventListener: () => {}, setInterval: () => 1, clearInterval: () => {} },
    document: { documentElement: { lang: "en" }, head: { appendChild: () => {} }, body: { appendChild: () => {} }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ style: {}, setAttribute: () => {}, remove: () => {} }), addEventListener: () => {}, removeEventListener: () => {} },
    navigator: { language: "en-US", languages: ["en-US"] },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  };
  ssrCtx.globalThis = ssrCtx;
  ssrCtx.self = ssrCtx.window;
  vm.createContext(ssrCtx);
  vm.runInContext(built.outputFiles[0].text, ssrCtx);

  const longCascades = Array.from({ length: 12 }, (_, idx) => `Cascade impact line #${idx + 1} with detailed explanation`);
  const realHtml = ReactDOMServer.renderToStaticMarkup(
    ReactReal.createElement(ssrModule.exports.KbConfirmDialog, {
      title: "Uninstall Rime Core Runtime & All Lexicons?",
      description: "Long destructive confirmation description verifying scroll body and action footer coexistence.",
      cascadeItems: longCascades,
      okText: "Uninstall",
      cancelText: "Cancel",
      onConfirm: () => {},
    }),
  );
  assert.match(realHtml, /<style data-keyboard-buddy-styles="1">/, "Real React 19 Portal SSR must embed self-contained <KeyboardBuddyStyles />");
  assert.match(realHtml, /class="kb-modal-scroll-body"[\s\S]*Cascade impact line #12[\s\S]*class="kb-modal-actions"/, "Long cascade list must stay inside .kb-modal-scroll-body above .kb-modal-actions footer");
  assert.match(realHtml, />Cancel<[\s\S]*>Uninstall</, "Both Cancel and Uninstall buttons must render in footer even with 12 cascade rows");

  // Second: Interactive component & production `kbApp` concurrency verification (fixing T6 & T7!)
  const rpcCalls = [];
  const openedModals = [];
  let currentHooks = [];
  let hookCursor = 0;
  let rerenderFn = () => {};

  function h(type, props, ...children) {
    const normalizedProps = { ...(props || {}) };
    delete normalizedProps.key;
    const flatChildren = children.length === 0 ? normalizedProps.children : children.length === 1 ? children[0] : children;
    return { type, props: { ...normalizedProps, children: flatChildren } };
  }

  const mockReact = {
    createElement: h,
    Fragment: Symbol.for("react.fragment"),
    useState(init) {
      const idx = hookCursor++;
      if (!(idx in currentHooks)) {
        currentHooks[idx] = typeof init === "function" ? init() : init;
      }
      const setState = (next) => {
        const val = typeof next === "function" ? next(currentHooks[idx]) : next;
        currentHooks[idx] = val;
        rerenderFn();
      };
      return [currentHooks[idx], setState];
    },
    useRef(init) {
      const idx = hookCursor++;
      if (!(idx in currentHooks)) {
        currentHooks[idx] = { current: init };
      }
      return currentHooks[idx];
    },
    useEffect(fn) {
      const idx = hookCursor++;
      if (!currentHooks[idx]) {
        currentHooks[idx] = true;
        fn();
      }
    },
    useLayoutEffect() {},
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
    useContext() { return null; },
    createContext(def) { return { Provider: "Provider", Consumer: "Consumer", _currentValue: def }; },
    useSyncExternalStore(_sub, getSnap) { return getSnap(); },
    memo: (c) => c,
    forwardRef: (c) => c,
  };

  function expandTree(node) {
    if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") return node;
    if (Array.isArray(node)) return node.map(expandTree);
    if (typeof node.type === "function") return expandTree(node.type(node.props || {}));
    const ch = node.props?.children;
    return { ...node, props: { ...(node.props || {}), children: ch !== undefined ? expandTree(ch) : undefined } };
  }

  function collectNodes(node, pred, acc = []) {
    if (!node || typeof node !== "object") return acc;
    if (Array.isArray(node)) {
      for (const item of node) collectNodes(item, pred, acc);
      return acc;
    }
    if (pred(node)) acc.push(node);
    if (node.props?.children !== undefined) collectNodes(node.props.children, pred, acc);
    return acc;
  }

  function collectText(node) {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(collectText).join("");
    return collectText(node.props?.children);
  }

  const mockDeckyUi = new Proxy(
    {
      NavEntryPositionPreferences: { MAINTAIN_X: 1, MAINTAIN_Y: 2, FIRST: 0 },
      showModal: (el) => {
        const entry = { element: null, closed: false };
        const closeFn = () => { entry.closed = true; };
        entry.element = { ...el, props: { ...(el.props || {}), closeModal: closeFn } };
        openedModals.push(entry);
        return { Close: closeFn };
      },
      findSP: () => null,
      findModuleExport: () => null,
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return function DeckyStub(props) { return h(String(prop), props); };
      },
    },
  );

  // Note: downloadCache = 2048 B, devTraces = 0 B -> tests M06 (`allSafe` modal MUST still explicitly list BOTH cache/ and traces/!)
  const mockDeckyApi = {
    callable: (method) => async (...args) => {
      rpcCalls.push({ method, args });
      if (method === "get_storage_usage") {
        return {
          ok: true,
          totalBytes: 512000000,
          reclaimableBytes: 2048,
          compiledSwipeCacheBytes: 1024,
          categories: [
            { id: "offlineVoice", bytes: 488626535, files: 7, percent: 95.4, cleanable: false },
            { id: "rimeGrammar", bytes: 0, files: 0, percent: 0.0, cleanable: false },
            { id: "downloadCache", bytes: 2048, files: 1, percent: 0.1, cleanable: true },
            { id: "devTraces", bytes: 0, files: 0, percent: 0.0, cleanable: false },
          ],
        };
      }
      return { ok: true };
    },
    addEventListener: () => () => {},
    removeEventListener: () => {},
    openFilePicker: async () => ({ path: "" }),
    toaster: { toast: () => {} },
  };

  const cjsModule = { exports: {} };
  const ctx = {
    module: cjsModule,
    exports: cjsModule.exports,
    require: (id) => {
      if (id === "react" || id === "react/jsx-runtime") {
        const jsxFn = (type, props) => h(type, props);
        return { ...mockReact, jsx: jsxFn, jsxs: jsxFn, default: mockReact };
      }
      if (id === "react-dom") return { createPortal: (n) => n };
      if (id === "@decky/ui") return mockDeckyUi;
      if (id === "@decky/api") return mockDeckyApi;
      if (id.startsWith("react-icons/")) return new Proxy({}, { get: (_t, p) => (props) => h(String(p), props) });
      throw new Error(`Unexpected require: ${id}`);
    },
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    queueMicrotask,
    Promise,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    window: { location: { search: "?language=english" }, navigator: { language: "en-US", languages: ["en-US"] }, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, addEventListener: () => {}, removeEventListener: () => {}, setInterval: () => 1, clearInterval: () => {} },
    document: { documentElement: { lang: "en" }, head: { appendChild: () => {} }, body: { appendChild: () => {} }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ style: {}, setAttribute: () => {}, remove: () => {} }), addEventListener: () => {}, removeEventListener: () => {} },
    navigator: { language: "en-US", languages: ["en-US"] },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  };
  ctx.globalThis = ctx;
  ctx.self = ctx.window;
  vm.createContext(ctx);
  vm.runInContext(built.outputFiles[0].text, ctx);

  const { KbConfirmDialog, StorageUsagePanel, kbApp } = cjsModule.exports;

  // --- Test A (T6 FIXED): Multi-event Gamepad A (`onOKButton` + `onActivate`) + Touch (`onClick`) idempotence AND SAME-INSTANCE Cancel -> Confirm lock! ---
  currentHooks = [];
  let confirmCount = 0;
  let closeCount = 0;
  const renderModal = () => {
    hookCursor = 0;
    return expandTree(
      h(KbConfirmDialog, {
        title: "Uninstall Pack?",
        description: "Deletes files.",
        cascadeItems: ["Turns off Voice", ""],
        okText: "Uninstall",
        cancelText: "Cancel",
        onConfirm: () => { confirmCount += 1; },
        closeModal: () => { closeCount += 1; },
      }),
    );
  };
  const modalTree1 = renderModal();
  const okBtn1 = collectNodes(modalTree1, (n) => typeof n.props?.onClick === "function").find((b) =>
    collectText(b).includes("Uninstall"),
  );
  assert.ok(okBtn1 && typeof okBtn1.props.onOKButton === "function" && typeof okBtn1.props.onActivate === "function");
  // Fire Gamepad OKButton + SteamUI Activate + Touch Click back-to-back on the SAME button instance!
  okBtn1.props.onOKButton();
  okBtn1.props.onActivate();
  okBtn1.props.onClick();
  assert.equal(confirmCount, 1, "Gamepad onOKButton + onActivate + touch onClick must fire onConfirm strictly ONCE");
  assert.equal(closeCount, 1, "closeModal must fire strictly ONCE");

  // Cancel scenario (T6 FIXED): extract BOTH `cancelBtn2` and `okBtn2` from `modalTreeCancel` (SAME modal instance!)
  currentHooks = [];
  confirmCount = 0;
  closeCount = 0;
  const modalTreeCancel = renderModal();
  const modalBtnsCancel = collectNodes(modalTreeCancel, (n) => typeof n.props?.onClick === "function");
  const cancelBtn2 = modalBtnsCancel.find((b) => collectText(b).includes("Cancel"));
  const okBtn2 = modalBtnsCancel.find((b) => collectText(b).includes("Uninstall"));
  assert.notEqual(okBtn2, okBtn1, "Must test the new modal instance's own confirm button, never a stale prior button!");
  cancelBtn2.props.onClick();
  okBtn2.props.onOKButton();
  okBtn2.props.onClick();
  assert.equal(confirmCount, 0, "Clicking Confirm on the SAME modal instance after Cancel must never execute onConfirm");
  assert.equal(closeCount, 1, "closeModal must only fire once across Cancel + subsequent Confirm press");

  // ModalRoot Gamepad B (`onCancel`) also sets closedRef and prevents late confirm!
  currentHooks = [];
  confirmCount = 0;
  closeCount = 0;
  const modalTreeGamepadB = renderModal();
  const modalRootNode = collectNodes(modalTreeGamepadB, (n) => n.type === "ModalRoot")[0];
  const okBtn3 = collectNodes(modalTreeGamepadB, (n) => typeof n.props?.onClick === "function").find((b) =>
    collectText(b).includes("Uninstall"),
  );
  modalRootNode.props.onCancel();
  okBtn3.props.onOKButton();
  assert.equal(confirmCount, 0, "Gamepad B (ModalRoot.onCancel) must lock closedRef against concurrent A press");
  assert.equal(closeCount, 1);

  // --- Test B (T7 & M06 FIXED): StorageUsagePanel wired to REAL production `kbApp.runAction` (zero fake `isActionBusy` prop!) ---
  currentHooks = [];
  rpcCalls.length = 0;
  openedModals.length = 0;

  const panelState = {
    enabled: true,
    deployed: true,
    activeRepoId: "rime-ice",
    repositories: [
      { id: "rime-ice", name: "Rime Ice", description: "Main", kind: "schema-pack", installed: true, active: true, diskBytes: 20971520 },
    ],
    runtime: { installed: true, diskBytes: 12582912, librimeVersion: "1.19" },
    bundles: [
      { id: "voice-zh-offline", installed: true, diskBytes: 488626535, enabled: true },
      { id: "swipe-en-lexicon", installed: false, hasResidue: true, diskBytes: 0, unpackedSize: 244736, enabled: false },
    ],
    voice: { enabled: true, mode: "local", offlineInstalled: true, hasApiKey: false, baseUrl: "https://api.openai.com/v1" },
    swipe: { enabled: false, enLexiconInstalled: false, enLexiconEnabled: false, ctcEncoderInstalled: false, ctcEncoderEnabled: false },
    appearance: { enabled: true, wallpapers: [], wallpaperId: "" },
    task: { status: "idle", progress: 0, message: "" },
  };

  let latestPanelTree = null;
  rerenderFn = () => {
    hookCursor = 0;
    latestPanelTree = expandTree(
      h(StorageUsagePanel, {
        state: panelState,
        actionBusy: false,
        runAction: async (fn) => {
          await kbApp.runAction(fn);
        },
      }),
    );
  };
  rerenderFn();
  await new Promise((r) => setTimeout(r, 20));
  rerenderFn();

  // Verify empty-state cleanup button visibility: downloadCache (2048 B) is enabled, while devTraces (0 B) stays visible in disabled '(Empty)' state!
  const cleanCacheBtn = collectNodes(latestPanelTree, (n) => typeof n.props?.onClick === "function" && collectText(n).trim() === "Clear Download Cache")[0];
  assert.ok(cleanCacheBtn, "Non-empty downloadCache must render enabled clickable Clear Download Cache button");
  const emptyTracesBtn = collectNodes(latestPanelTree, (n) => n.props?.["aria-disabled"] === "true" && collectText(n).trim() === "Clear Debug Traces (Empty)")[0];
  assert.ok(emptyTracesBtn && typeof emptyTracesBtn.props?.onClick === "undefined", "0 B devTraces must render explicit disabled Clear Debug Traces (Empty) button");

  // Verify M06: clicking "Free Cleanable" opens `allSafe` dialog that lists BOTH cache/ AND traces/ even when devTraces was 0 B!
  const freeAllBtn = collectNodes(latestPanelTree, (n) => typeof n.props?.onClick === "function").find((b) =>
    collectText(b).includes("Free Cleanable"),
  );
  assert.ok(freeAllBtn, "Must render Free Cleanable button");
  freeAllBtn.props.onClick();
  assert.equal(openedModals.length, 1);
  const savedHooks0 = currentHooks;
  currentHooks = [];
  hookCursor = 0;
  const allSafeModalText = collectText(expandTree(openedModals[0].element));
  currentHooks = savedHooks0;
  assert.match(allSafeModalText, /non-active cache\/ files/i, "allSafe modal must list cache/ cleanup scope");
  assert.match(allSafeModalText, /under traces\//i, "allSafe modal must ALWAYS list traces/ cleanup scope even if snapshot was 0 B");

  // Click "Uninstall Local Offline Voice Pack" -> opens modal
  const voiceDeleteBtn = collectNodes(latestPanelTree, (n) => typeof n.props?.onClick === "function").find((b) =>
    String(b.props?.["aria-label"] || b.props?.ariaLabel || "").includes("Local Offline Voice Pack"),
  );
  voiceDeleteBtn.props.onClick();
  assert.equal(openedModals.length, 2);

  // Start a REAL in-flight action on production `kbApp.runAction(...)` while the confirmation modal is open!
  let releaseBgAction;
  const bgPromise = kbApp.runAction(
    () =>
      new Promise((resolve) => {
        releaseBgAction = resolve;
      }),
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(kbApp.isActionInFlight(), true, "Production kbApp must report in-flight busy state");

  const savedHooks1 = currentHooks;
  currentHooks = [];
  hookCursor = 0;
  const openVoiceModal1 = expandTree(openedModals[1].element);
  currentHooks = savedHooks1;
  const modalConfirm1 = collectNodes(openVoiceModal1, (n) => typeof n.props?.onClick === "function").find((b) =>
    collectText(b).includes("Uninstall"),
  );
  modalConfirm1.props.onOKButton();
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(
    rpcCalls.some((c) => c.method === "remove_bundle"),
    false,
    "Production kbApp.isActionInFlight() guard must block uninstall RPC when another action started while modal was open",
  );
  assert.match(
    collectText(latestPanelTree),
    /Another installation or uninstallation task is currently running/,
    "StorageUsagePanel must render visible busy error banner using real production kbApp busy detection",
  );

  // Finish background action, reopen modal, and confirm via Gamepad `onOKButton()` -> dispatches `remove_bundle('voice-zh-offline')`!
  releaseBgAction();
  await bgPromise;
  assert.equal(kbApp.isActionInFlight(), false);

  rerenderFn();
  const voiceDeleteBtn2 = collectNodes(latestPanelTree, (n) => typeof n.props?.onClick === "function").find((b) =>
    String(b.props?.["aria-label"] || b.props?.ariaLabel || "").includes("Local Offline Voice Pack"),
  );
  voiceDeleteBtn2.props.onClick();
  assert.equal(openedModals.length, 3);
  currentHooks = [];
  hookCursor = 0;
  const openVoiceModal2 = expandTree(openedModals[2].element);
  currentHooks = savedHooks1;
  const modalConfirm2 = collectNodes(openVoiceModal2, (n) => typeof n.props?.onClick === "function").find((b) =>
    collectText(b).includes("Uninstall"),
  );
  modalConfirm2.props.onOKButton();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(
    rpcCalls.some((c) => c.method === "remove_bundle" && c.args[0] === "voice-zh-offline"),
    "Gamepad A confirm when idle must invoke remove_bundle('voice-zh-offline')",
  );

  await kbApp.resetForTests();
});

test("ManagerPage left navigation places Shuangpin immediately after Voice Input (repos -> swipe -> voice -> shuangpin -> appearance -> licenses)", () => {
  const mgr = fs.readFileSync(path.join(rootDir, "src/pages/ManagerPage.tsx"), "utf8");

  const destMatch = mgr.match(/const destinations:[\s\S]*?=\s*\[([\s\S]*?)\];/);
  assert.ok(destMatch, "ManagerPage.tsx must define destinations array");

  const entries = Array.from(
    destMatch[1].matchAll(/\{\s*id:\s*"([^"]+)",\s*label:\s*"([^"]+)",\s*icon:\s*([A-Za-z0-9_]+)\s*\}/g),
    (m) => ({ id: m[1], label: m[2], icon: m[3] }),
  );

  assert.deepEqual(
    entries.map((e) => e.id),
    ["repos", "swipe", "voice", "shuangpin", "appearance", "licenses"],
    "Left rail destination IDs must follow repos -> swipe -> voice -> shuangpin -> appearance -> licenses",
  );
  assert.deepEqual(
    entries.map((e) => e.label),
    ["navRepos", "navSwipe", "navVoice", "navShuangpin", "navAppearance", "navLicenses"],
    "Left rail destination labels must place navShuangpin immediately after navVoice",
  );

  const voiceIdx = entries.findIndex((e) => e.label === "navVoice");
  const shuangpinIdx = entries.findIndex((e) => e.label === "navShuangpin");
  const appearanceIdx = entries.findIndex((e) => e.label === "navAppearance");
  assert.ok(voiceIdx >= 0, "navVoice must exist in destinations");
  assert.equal(shuangpinIdx, voiceIdx + 1, "navShuangpin must sit immediately after navVoice");
  assert.ok(shuangpinIdx < appearanceIdx, "navShuangpin must precede navAppearance");

  const titleMatch = mgr.match(/const pageTitle:[\s\S]*?=\s*\{([\s\S]*?)\};/);
  assert.ok(titleMatch, "ManagerPage.tsx must define pageTitle record");
  const titleKeys = Array.from(titleMatch[1].matchAll(/^\s*([a-z]+):\s*"page[A-Za-z]+Title"/gm), (m) => m[1]);
  assert.deepEqual(titleKeys, ["repos", "swipe", "voice", "shuangpin", "appearance", "licenses"]);

  const contentMatch = mgr.match(/function pageContent\([\s\S]*?\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(contentMatch, "ManagerPage.tsx must define pageContent function");
  const contentOrder = Array.from(contentMatch[1].matchAll(/page === "([^"]+)"/g), (m) => m[1]);
  assert.deepEqual(contentOrder, ["repos", "swipe", "voice", "shuangpin", "appearance"]);
});
