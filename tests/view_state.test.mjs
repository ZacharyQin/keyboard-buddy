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


test("Enhancement dict-addon catalog covers daily trending, Steam Deck tech, local Steam library, web slang, moegirl, and wiktionary", () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(rootDir, "config/recommended-repos.json"), "utf8"));
  const addons = catalog.repositories.filter((r) => r.kind === "dict-addon");
  assert.deepEqual(
    addons.map((a) => a.id),
    [
      "sogou-popular-current",
      "deck-tech-gaming",
      "steam-local-library",
      "zhwiki-web-slang",
      "mw2fcitx-moegirl",
      "zhwiktionary",
    ],
  );
  const iconsSrc = fs.readFileSync(path.join(rootDir, "src/FeatureIcons.tsx"), "utf8");
  for (const id of ["sogou-popular-current", "deck-tech-gaming", "steam-local-library", "zhwiki-web-slang", "zhwiktionary"]) {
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
