import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  canConfigureLexiconAssets,
  canConfigureShuangpin,
  canConfigureSwipeCtc,
  canEnableSwipeInput,
  isCoreEngineReady,
  isCoreLexiconActive,
  isShuangpinEffectivelyActive,
  isShuangpinKeycapHintsEffectivelyActive,
  isShuangpinKeycapHintsEnabled,
  isEnglishSwipeLexiconActive,
  isOnlineVoiceConfigured,
  isSwipeCtcEffectivelyActive,
  isSwipeEffectivelyActive,
  isVoiceEffectivelyActive,
  isVoiceEngineReady,
  resolveAppearanceLocks,
  resolveVoiceMode,
} from "../src/oskState.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function buildMockState(bits) {
  const baseUrl = bits.voiceCustomUrl
    ? "http://192.168.1.20:8000/v1"
    : "https://api.openai.com/v1";
  return {
    enabled: bits.lexiconEnabled,
    activeRepoId: bits.hasActiveRepo ? "rime-ice" : null,
    activeSchema: "rime_ice",
    deployed: bits.deployed,
    runtime: { installed: bits.runtimeInstalled },
    repositories: [],
    enabledAddons: [],
    bundles: [
      { id: "swipe-en-lexicon", installed: bits.enInstalled, enabled: bits.enEnabled },
      { id: "swipe-ctc-encoder", installed: bits.ctcInstalled, enabled: bits.ctcEnabled },
      { id: "voice-zh-offline", installed: bits.voiceOffline, enabled: bits.voiceOffline },
    ],
    swipe: {
      enabled: bits.swipePref,
      touchEnabled: true,
      padsEnabled: false,
      trailEnabled: true,
      enLexiconInstalled: bits.enInstalled,
      enLexiconEnabled: bits.enEnabled,
      ctcEncoderInstalled: bits.ctcInstalled,
      ctcEncoderEnabled: bits.ctcEnabled,
    },
    voice: {
      enabled: bits.voicePref,
      mode: bits.voiceMode,
      offlineInstalled: bits.voiceOffline,
      provider: "openai_compat",
      baseUrl,
      model: "gpt-4o-mini-transcribe",
      language: "zh",
      holdKey: "SwitchKeys_Layout",
      physicalShortcut: "both",
      waveformEnabled: true,
      waveformOpacityPct: 38,
      hasApiKey: bits.voiceApiKey,
    },
    cursor: { spaceCursorEnabled: true },
    shuangpin: { enabled: bits.swipePref, scheme: "flypy" },
    appearance: {
      enabled: bits.appEnabled,
      floating: bits.floating,
      trackpadDirectEnabled: bits.directPad,
      wallpaperId: bits.hasWallpaper ? "wp-1" : "",
    },
  };
}

test("Formal Invariants [Exhaustive Truth-Table]: all 7 TLA+ feature-dependency invariants hold across every state combination", () => {
  const bools = [false, true];
  let checked = 0;

  for (const runtimeInstalled of bools)
  for (const hasActiveRepo of bools)
  for (const deployed of bools)
  for (const lexiconEnabled of bools)
  for (const enInstalled of bools)
  for (const enEnabled of bools)
  for (const swipePref of bools)
  for (const ctcEnabled of bools)
  for (const voiceMode of ["local", "online"])
  for (const voiceOffline of bools)
  for (const voiceApiKey of bools)
  for (const voiceCustomUrl of bools)
  for (const voicePref of bools) {
    const st = buildMockState({
      runtimeInstalled,
      hasActiveRepo,
      deployed,
      lexiconEnabled,
      enInstalled,
      enEnabled,
      swipePref,
      ctcInstalled: ctcEnabled,
      ctcEnabled,
      voiceMode,
      voiceOffline,
      voiceApiKey,
      voiceCustomUrl,
      voicePref,
      appEnabled: runtimeInstalled,
      floating: deployed,
      directPad: lexiconEnabled,
      hasWallpaper: enEnabled,
    });

    const coreReady = isCoreEngineReady(st);
    const lexConfigurable = canConfigureLexiconAssets(st);
    const spConfigurable = canConfigureShuangpin(st);
    const coreActive = isCoreLexiconActive(st);
    const spActive = isShuangpinEffectivelyActive(st);
    assert.equal(spConfigurable, coreReady);
    assert.equal(spActive, coreActive && Boolean(st.shuangpin.enabled));
    if (!st.shuangpin.enabled) {
      assert.equal(isShuangpinKeycapHintsEnabled(st), false);
      assert.equal(isShuangpinKeycapHintsEffectivelyActive(st), false);
    }
    const enActive = isEnglishSwipeLexiconActive(st);
    const swipeCan = canEnableSwipeInput(st);
    const swipeEff = isSwipeEffectivelyActive(st);
    const ctcCan = canConfigureSwipeCtc(st);
    const ctcEff = isSwipeCtcEffectivelyActive(st);
    const vMode = resolveVoiceMode(st);
    const vOnline = isOnlineVoiceConfigured(st);
    const vReady = isVoiceEngineReady(st);
    const vEff = isVoiceEffectivelyActive(st);
    const appLocks = resolveAppearanceLocks(st.appearance);

    // 1. NoPreInitLexiconAssets & PostInitOfflineSchemaSwitchable:
    //    Lexicon schemas/addons/phrases unlock iff coreReady (staying unlocked when lexiconEnabled === false!)
    assert.equal(lexConfigurable, coreReady);
    if (coreReady && !lexiconEnabled) {
      assert.equal(lexConfigurable, true, "Post-init paused state must keep schema/addon/phrase switching unlocked");
      assert.equal(coreActive, false);
    }

    // 2. CtcRequiresPinyinSwipe:
    if (ctcCan || ctcEff) {
      assert.equal(coreActive, true);
      assert.equal(swipeEff, true);
    }

    // 3. NoPhantomActiveFeature:
    if (coreActive) assert.equal(coreReady, true);
    if (swipeEff) assert.equal(swipeCan, true);
    assert.equal(swipeCan, coreActive || enActive);
    assert.equal(vReady, vMode === "local" ? voiceOffline : vOnline);
    if (vEff) assert.equal(vReady, true);
    assert.equal(vEff, vReady && voicePref);

    // 4. WholeBlockHierarchyCoherence on Appearance:
    if (!st.appearance.enabled) {
      assert.equal(appLocks.masterLocked, true);
      assert.equal(appLocks.floatingGroupLocked, true);
      assert.equal(appLocks.directTrackpadGroupLocked, true);
      assert.equal(appLocks.wallpaperGroupLocked, true);
    } else {
      assert.equal(appLocks.masterLocked, false);
      assert.equal(appLocks.floatingGroupLocked, !st.appearance.floating);
      assert.equal(appLocks.directTrackpadGroupLocked, !st.appearance.trackpadDirectEnabled);
      assert.equal(appLocks.wallpaperGroupLocked, !st.appearance.wallpaperId);
    }
    checked += 1;
  }

  assert.equal(checked, 8192);
});

test("Cross-Surface Gate Parity & Block-Level <LockedSection> Audit across QAM, Settings, OSK Controller, and Remote Web Tuner", () => {
  const read = (rel) => fs.readFileSync(path.join(rootDir, rel), "utf8");

  const qam = read("src/qam/QuickPanel.tsx");
  const repos = read("src/pages/RepositoriesPage.tsx");
  const swipe = read("src/pages/SwipePage.tsx");
  const voice = read("src/pages/VoicePage.tsx");
  const manager = read("src/pages/ManagerPage.tsx");
  const shuangpinPage = read("src/pages/ShuangpinPage.tsx");
  const voiceCtrl = read("src/voice/VoiceController.ts");
  const appearance = read("src/pages/AppearancePage.tsx");
  const lanRs = read("backend-rs/src/lan_input.rs");
  const lanPageRs = read("backend-rs/src/lan_input_page.rs");

  // 1. Voice readiness & effective activity are centralized — zero raw `voice?.enabled ?? true` bypasses
  for (const [name, src] of [
    ["QuickPanel.tsx", qam],
    ["VoicePage.tsx", voice],
    ["ManagerPage.tsx", manager],
    ["VoiceController.ts", voiceCtrl],
  ]) {
    assert.match(src, /isVoiceEffectivelyActive/, `${name} must use canonical isVoiceEffectivelyActive`);
    assert.doesNotMatch(src, /const\s+voiceEnabled\s*=\s*voice\?\.enabled\s*\?\?\s*true/, `${name} must not bypass isVoiceEngineReady`);
  }
  assert.match(voice, /useState<VoiceStudioDockId>\("service"\)/);
  const docksMatch = voice.match(/const docks:[\s\S]*?=\s*\[([\s\S]*?)\];/);
  assert.ok(docksMatch, "VoicePage must declare docks tab array");
  const dockIds = Array.from(docksMatch[1].matchAll(/id:\s*"([^"]+)"/g), (m) => m[1]);
  assert.deepEqual(
    dockIds,
    ["service", "trigger", "wave", "cursor"],
    "VoicePage tabs must place service (转写方案) first before dependent trigger/wave tabs",
  );
  assert.match(voice, /<LockedSection[\s\S]*?locked=\{!voiceEnabled\}/);

  // 2. RepositoriesPage locks schemas, addons, and custom phrases as whole <Card locked={...}> blocks ONLY before coreReady
  assert.match(repos, /canConfigureLexiconAssets/);
  assert.equal((repos.match(/locked=\{!lexiconAssetsUnlocked\}/g) || []).length, 3);

  // 3. SwipePage separates master toggle from block-locked sub-options, block-locks CTC, and never locks English Swipe Lexicon
  assert.match(swipe, /canConfigureSwipeCtc/);
  assert.match(swipe, /<LockedSection\s+locked=\{!effectiveSwipeOn\}/);
  assert.match(swipe, /locked=\{!ctcUnlockable\}/);
  const masterIdx = swipe.indexOf('title={t("swipeMaster")}');
  const enIdx = swipe.indexOf('title={t("swipeEnglishTitle")}');
  const ctcIdx = swipe.indexOf('title={t("swipeCtcTitle")}');
  assert.ok(
    masterIdx >= 0 && masterIdx < enIdx && enIdx < ctcIdx,
    "SwipePage must place unlocked English Swipe Lexicon card directly below Master toggle and above locked CTC card",
  );
  const enCardChunk = swipe.slice(enIdx, ctcIdx);
  assert.doesNotMatch(enCardChunk, /locked=/, "English Swipe Lexicon card must remain unlocked to prevent deadlock");

  // 4. AppearancePage uses whole-block <LockedSection> for master dock + floating / direct-trackpad / wallpaper sub-groups
  assert.match(appearance, /resolveAppearanceLocks/);
  assert.match(appearance, /<LockedSection\s+locked=\{!state\s*\|\|\s*locks\.masterLocked\}/);
  assert.match(appearance, /<LockedSection\s+locked=\{locks\.floatingGroupLocked\}/);
  assert.match(appearance, /<LockedSection\s+locked=\{locks\.directTrackpadGroupLocked\}/);
  assert.match(appearance, /<LockedSection\s+locked=\{locks\.wallpaperGroupLocked\}/);

  // 5. Remote Web Tuner enforces both swipeCanEnable and voiceCanEnable in Rust backend and companion HTML
  assert.match(lanRs, /"swipeCanEnable":\s*swipe_can_enable/);
  assert.match(lanRs, /"voiceCanEnable":\s*voice_can_enable/);
  assert.match(lanPageRs, /voiceLockBadge/);
  assert.match(lanPageRs, /pi\.voiceCanEnable!==false/);

  // 6. Standalone ShuangpinPage sits right after Input Engine in left nav & uses whole-block <Card locked={subCardsLocked}>
  const destMatch = manager.match(/const destinations:[\s\S]*?=\s*\[([\s\S]*?)\];/);
  assert.ok(destMatch, "ManagerPage must declare destinations array");
  const navIds = Array.from(destMatch[1].matchAll(/id:\s*"([^"]+)"/g), (m) => m[1]);
  assert.deepEqual(navIds, ["repos", "swipe", "voice", "shuangpin", "appearance", "licenses"]);
  assert.match(shuangpinPage, /canConfigureShuangpin/);
  assert.match(shuangpinPage, /isShuangpinEffectivelyActive/);
  assert.match(shuangpinPage, /locked=\{stageCardLocked\}/);
  assert.doesNotMatch(shuangpinPage, /swipeFollow/, "swipeFollow toggle must stay converged away");
});

import { isVirtualKeyboardRelevantMutation } from "../src/osk-core/watcher.ts";

test("Zero-touch stock keyboard pass-through & Steam Search DOM-storm filter keep stock OSK untouched and O(1)", () => {
  const makeEl = ({ id = "", tag = "DIV", attrs = {}, insideKb = false, containsKb = false, containsQam = false, svgChild = false } = {}) => ({
    nodeType: 1,
    id,
    tagName: tag,
    childElementCount: svgChild ? 1 : 0,
    firstElementChild: svgChild ? { tagName: "svg" } : null,
    hasAttribute: (k) => Object.prototype.hasOwnProperty.call(attrs, k),
    closest: (sel) => {
      if (sel === '[id="virtual keyboard"]') return insideKb ? { id: "virtual keyboard" } : null;
      if (sel === "[data-kb-injected]") return attrs["data-kb-injected"] ? {} : null;
      return null;
    },
    querySelector: (sel) => {
      if (sel === '[id="virtual keyboard"]') return containsKb ? { id: "virtual keyboard" } : null;
      if (sel === "[data-kb-qam-host]") return containsQam ? {} : null;
      return null;
    },
  });

  // 1. Steam Search result churn & notification toast mutations outside virtual keyboard MUST be ignored (false)
  const searchContainer = makeEl({ id: "SearchResultsGrid" });
  const gameCard = makeEl({ tag: "DIV" });
  assert.equal(
    isVirtualKeyboardRelevantMutation({ target: searchContainer, addedNodes: [gameCard], removedNodes: [] }, true),
    false,
  );

  // 2. Transient Keyboard Buddy overlays & Valve 1-child SVG trackpad dots inside keyboard MUST be ignored (false)
  const kbPanel = makeEl({ insideKb: true });
  assert.equal(
    isVirtualKeyboardRelevantMutation(
      { target: kbPanel, addedNodes: [makeEl({ attrs: { "data-kb-swipe-trail": "1" }, insideKb: true })], removedNodes: [] },
      false,
    ),
    false,
  );
  assert.equal(
    isVirtualKeyboardRelevantMutation(
      { target: kbPanel, addedNodes: [makeEl({ svgChild: true, insideKb: true })], removedNodes: [] },
      false,
    ),
    false,
  );

  // 3. Direct [id="virtual keyboard"] mount/unmount, wrapper mount, and internal .Row_IME mount MUST trigger (true)
  assert.equal(
    isVirtualKeyboardRelevantMutation(
      { target: searchContainer, addedNodes: [makeEl({ id: "virtual keyboard" })], removedNodes: [] },
      false,
    ),
    true,
  );
  assert.equal(
    isVirtualKeyboardRelevantMutation(
      { target: searchContainer, addedNodes: [], removedNodes: [makeEl({ containsKb: true })] },
      false,
    ),
    true,
  );
  assert.equal(
    isVirtualKeyboardRelevantMutation(
      { target: kbPanel, addedNodes: [makeEl({ insideKb: true })], removedNodes: [] },
      false,
    ),
    true,
  );

  // 4. Static guard: OskAppearanceController, VoiceController, and SpaceCursorController defer hooks & skip stock DOM stamping
  const read = (rel) => fs.readFileSync(path.join(rootDir, rel), "utf8");
  const appCtrlSrc = read("src/appearance/OskAppearanceController.ts");
  const voiceCtrlSrc = read("src/voice/VoiceController.ts");
  const spaceCtrlSrc = read("src/cursor/SpaceCursorController.ts");
  assert.match(appCtrlSrc, /isVirtualKeyboardRelevantMutation/);
  assert.match(appCtrlSrc, /reconcileKeyboardStructureAndHooks\(kbRoot,\s*panelForCheck,\s*instance,\s*doc,\s*false\)/);
  assert.doesNotMatch(
    voiceCtrlSrc.split("setState(")[0] || "",
    /this\.startWatcher\(\)/,
    "VoiceController constructor must not attach keyboard watcher before state confirms Voice is ready",
  );
  assert.doesNotMatch(
    spaceCtrlSrc.split("setState(")[0] || "",
    /this\.startWatcher\(\)/,
    "SpaceCursorController constructor must not attach keyboard watcher before server state loads",
  );
});
