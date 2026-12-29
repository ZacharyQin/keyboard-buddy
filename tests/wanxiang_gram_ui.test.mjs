import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import esbuild from "esbuild";
import { Effect, Layer } from "effect";
import React from "react";
import ReactDOMServer from "react-dom/server";
import ReactJsxRuntime from "react/jsx-runtime";

import { DEFAULT_APPEARANCE_CONFIG } from "../src/appearance/themes.ts";
import { KbRpcError } from "../src/effect/errors.ts";
import { createKeyboardBuddyApp } from "../src/effect/runtime.ts";
import { KbEvents, KbRpc } from "../src/effect/services.ts";
import { en } from "../src/locales/en.ts";
import { zhCn } from "../src/locales/zh-cn.ts";
import {
  computeAssetUninstallPlan,
  computePrimaryRepoUninstallCascadeKeys,
  isWanxiangGramEffectivelyActive,
  isWanxiangGramInstalled,
  isWanxiangGramTaskMessage,
  WANXIANG_GRAM_BUNDLE_ID,
} from "../src/oskState.ts";
import { kbCoreStyles, kbLayoutUtilityStyles } from "../src/styles/index.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeBaseState(overrides = {}) {
  return {
    enabled: true,
    activeRepoId: "rime-ice",
    activeSchema: "rime_ice",
    enabledAddons: [],
    cdnBaseUrl: "https://cdn.jsdelivr.net/gh/ZacharyQin/keyboard-buddy@runtime",
    mirrorPrefix: "",
    downloadRegion: "auto",
    effectiveDownloadRegion: "global",
    unmanagedWanxiangGram: false,
    deployed: true,
    runtime: {
      installed: true,
      diskBytes: 12582912,
      arch: "linux-x86_64",
      version: "1.19.0",
      librimeVersion: "1.19.0",
      mergedPlugins: ["octagram", "lua"],
      installedSha256: "a".repeat(64),
      expectedVersion: "1.19.0",
      expectedSha256: "a".repeat(64),
      expectedSize: 5242880,
      filename: "librime.tar.zst",
      cdnBaseUrl: "https://example.invalid",
      needsUpdate: false,
    },
    ibus: {
      dropinInstalled: true,
      serviceActive: true,
      launcherReady: true,
    },
    repositories: [
      {
        id: "rime-ice",
        name: "Rime Ice",
        repository: "iDvel/rime-ice",
        url: "https://github.com/iDvel/rime-ice",
        kind: "schema-pack",
        recommended: true,
        license: "GPL-3.0",
        description: "Modern Simplified Chinese Pinyin lexicon",
        estimatedSize: 39845888,
        diskBytes: 39845888,
        installed: true,
        active: true,
        installedAt: 1700000000,
        versionRef: "main",
      },
      {
        id: "sogou-popular-current",
        name: "Sogou Daily Trending",
        repository: "amzxyz/RIME-LMDG",
        url: "https://github.com/amzxyz/RIME-LMDG",
        kind: "dict-addon",
        recommended: true,
        license: "CC-BY-4.0",
        description: "Daily trending vocabulary",
        estimatedSize: 2097152,
        installed: false,
        active: false,
        installedAt: null,
        versionRef: null,
      },
    ],
    phraseCount: 0,
    task: {
      status: "idle",
      phase: "",
      message: "",
      progress: 0,
    },
    bundles: [
      {
        id: "rime-wanxiang-gram",
        kind: "rime-grammar-bundle",
        name: "Wanxiang LTS Chinese Grammar Model",
        description: "3-gram contextual language model",
        license: "CC-BY-4.0",
        source: "https://github.com/amzxyz/RIME-LMDG",
        installed: false,
        hasResidue: false,
        diskBytes: 0,
        unpackedSize: 383997996,
        enabled: false,
        version: "2026.05",
        installedSha256: "",
        expectedVersion: "2026.05",
        expectedSha256: "b".repeat(64),
        expectedSize: 176160768,
        filename: "wanxiang-lts-zh-hans.gram.zst",
        wordCount: 0,
        needsUpdate: false,
      },
    ],
    appearance: {
      ...DEFAULT_APPEARANCE_CONFIG,
      wallpapers: [],
    },
    ...overrides,
  };
}

test("Wanxiang LTS grammar model oskState truth-table: install/effective status, residue 0-byte safety, unmanaged detection, and Rime core cascade propagation", () => {
  assert.equal(WANXIANG_GRAM_BUNDLE_ID, "rime-wanxiang-gram");
  assert.equal(kbCoreStyles.length, 52162, "kbCoreStyles must remain strictly 52,162 bytes with 0-byte drift");
  assert.equal(
    isWanxiangGramTaskMessage("正在下载 万象拼音（Rime Wanxiang） (12.0 / 38.0 MiB)..."),
    false,
    "Primary Rime Wanxiang schema download must NOT match grammar model task predicate",
  );
  assert.equal(isWanxiangGramTaskMessage("正在下载万象 LTS 中文语法模型..."), true);
  assert.equal(isWanxiangGramTaskMessage("Downloading wanxiang-lts-zh-hans.gram..."), true);

  // 1. Uninstalled default state
  const uninstalled = makeBaseState();
  assert.equal(isWanxiangGramInstalled(uninstalled), false);
  assert.equal(isWanxiangGramEffectivelyActive(uninstalled), false);
  const uninstalledPlan = computeAssetUninstallPlan(uninstalled, "rime-wanxiang-gram");
  assert.deepEqual(uninstalledPlan, {
    assetId: "rime-wanxiang-gram",
    installed: false,
    hasResidue: false,
    effectivelyActive: false,
    displayBytes: 0,
    cascadeKeys: ["storageAssetGramCascadeIdle"],
  });

  // 2. Installed + enabled + active Rime engine -> effectivelyActive=true, rebuild cascade
  const installedEnabled = makeBaseState({
    bundles: [
      {
        ...uninstalled.bundles[0],
        installed: true,
        enabled: true,
        diskBytes: 383997996,
      },
    ],
  });
  assert.equal(isWanxiangGramInstalled(installedEnabled), true);
  assert.equal(isWanxiangGramEffectivelyActive(installedEnabled), true);
  const activePlan = computeAssetUninstallPlan(installedEnabled, "rime-wanxiang-gram");
  assert.deepEqual(activePlan, {
    assetId: "rime-wanxiang-gram",
    installed: true,
    hasResidue: false,
    effectivelyActive: true,
    displayBytes: 383997996,
    cascadeKeys: ["storageAssetGramCascadeRebuild"],
  });

  // Fallback unpacked size when diskBytes & unpackedSize are omitted
  const fallbackSizePlan = computeAssetUninstallPlan(
    makeBaseState({
      bundles: [{ id: "rime-wanxiang-gram", installed: true, enabled: true }],
    }),
    "rime-wanxiang-gram",
  );
  assert.equal(fallbackSizePlan.displayBytes, 384020000);

  // 3. Installed + enabled, but master Rime switch temporarily OFF (deployed=true, activeRepoId="rime-ice")
  // -> effectivelyActive=false, but uninstall still needs workspace rebuild cascade!
  const masterOffPlan = computeAssetUninstallPlan(
    { ...installedEnabled, enabled: false },
    "rime-wanxiang-gram",
  );
  assert.equal(isWanxiangGramEffectivelyActive({ ...installedEnabled, enabled: false }), false);
  assert.equal(masterOffPlan.effectivelyActive, false);
  assert.deepEqual(masterOffPlan.cascadeKeys, ["storageAssetGramCascadeRebuild"]);

  // 4. Installed + disabled -> effectivelyActive=false, idle cascade (even if unmanagedWanxiangGram is true on rime-wanxiang)
  const installedDisabled = makeBaseState({
    activeRepoId: "rime-wanxiang",
    unmanagedWanxiangGram: true,
    bundles: [
      {
        ...uninstalled.bundles[0],
        installed: true,
        enabled: false,
        diskBytes: 383997996,
      },
    ],
  });
  assert.equal(isWanxiangGramInstalled(installedDisabled), true);
  assert.equal(
    isWanxiangGramEffectivelyActive(installedDisabled),
    false,
    "When managed bundle is installed and explicitly disabled, effective activity must be false",
  );
  const idlePlan = computeAssetUninstallPlan(installedDisabled, "rime-wanxiang-gram");
  assert.equal(idlePlan.effectivelyActive, false);
  assert.deepEqual(idlePlan.cascadeKeys, ["storageAssetGramCascadeIdle"]);

  // 5. 0-byte incomplete residue directory MUST report displayBytes === 0 (never 366.2 MiB unpacked fallback!)
  const zeroResidue = makeBaseState({
    bundles: [
      {
        ...uninstalled.bundles[0],
        installed: false,
        hasResidue: true,
        diskBytes: 0,
        unpackedSize: 383997996,
      },
    ],
  });
  const zeroResiduePlan = computeAssetUninstallPlan(zeroResidue, "rime-wanxiang-gram");
  assert.equal(zeroResiduePlan.installed, false);
  assert.equal(zeroResiduePlan.hasResidue, true);
  assert.equal(zeroResiduePlan.effectivelyActive, false);
  assert.equal(zeroResiduePlan.displayBytes, 0);
  assert.deepEqual(zeroResiduePlan.cascadeKeys, ["storageAssetGramCascadeIdle"]);

  // Non-zero partial download residue reports actual diskBytes
  const partialResiduePlan = computeAssetUninstallPlan(
    makeBaseState({
      bundles: [
        {
          ...uninstalled.bundles[0],
          installed: false,
          hasResidue: true,
          diskBytes: 8388608,
        },
      ],
    }),
    "rime-wanxiang-gram",
  );
  assert.equal(partialResiduePlan.hasResidue, true);
  assert.equal(partialResiduePlan.displayBytes, 8388608);

  // 6. Unmanaged wanxiang-lts-zh-hans.gram in rime-user/: active ONLY when bundle is NOT installed, core lexicon active, and activeRepoId === "rime-wanxiang"
  const unmanagedOnWanxiang = makeBaseState({
    activeRepoId: "rime-wanxiang",
    unmanagedWanxiangGram: true,
  });
  assert.equal(isWanxiangGramInstalled(unmanagedOnWanxiang), false);
  assert.equal(isWanxiangGramEffectivelyActive(unmanagedOnWanxiang), true);
  const unmanagedPlan = computeAssetUninstallPlan(unmanagedOnWanxiang, "rime-wanxiang-gram");
  assert.equal(unmanagedPlan.installed, false);
  assert.equal(unmanagedPlan.hasResidue, false);
  assert.equal(unmanagedPlan.effectivelyActive, false);
  assert.equal(unmanagedPlan.displayBytes, 0);

  const unmanagedOnIce = makeBaseState({
    activeRepoId: "rime-ice",
    unmanagedWanxiangGram: true,
  });
  assert.equal(isWanxiangGramEffectivelyActive(unmanagedOnIce), false);

  const unmanagedEngineOff = makeBaseState({
    enabled: false,
    activeRepoId: "rime-wanxiang",
    unmanagedWanxiangGram: true,
  });
  assert.equal(isWanxiangGramEffectivelyActive(unmanagedEngineOff), false);

  // 7. Cascade propagation to rime-core, rime-runtime-only, and computePrimaryRepoUninstallCascadeKeys
  assert.ok(
    computeAssetUninstallPlan(installedEnabled, "rime-core").cascadeKeys.includes("storageAssetRimeCoreCascadeGramOff"),
    "rime-core uninstall must include storageAssetRimeCoreCascadeGramOff when grammar bundle is enabled",
  );
  assert.ok(
    computeAssetUninstallPlan(installedEnabled, "rime-runtime-only").cascadeKeys.includes("storageAssetRimeCoreCascadeGramOff"),
    "rime-runtime-only uninstall must include storageAssetRimeCoreCascadeGramOff when grammar bundle is enabled",
  );
  assert.ok(
    computePrimaryRepoUninstallCascadeKeys(installedEnabled).includes("storageAssetRimeCoreCascadeGramOff"),
    "primary repo uninstall must include storageAssetRimeCoreCascadeGramOff when grammar bundle is enabled",
  );

  for (const nonEnabledState of [uninstalled, installedDisabled, zeroResidue]) {
    assert.equal(
      computeAssetUninstallPlan(nonEnabledState, "rime-core").cascadeKeys.includes("storageAssetRimeCoreCascadeGramOff"),
      false,
    );
    assert.equal(
      computeAssetUninstallPlan(nonEnabledState, "rime-runtime-only").cascadeKeys.includes("storageAssetRimeCoreCascadeGramOff"),
      false,
    );
    assert.equal(
      computePrimaryRepoUninstallCascadeKeys(nonEnabledState).includes("storageAssetRimeCoreCascadeGramOff"),
      false,
    );
  }
});

test("Effect KbRpc setDownloadRegion contract & full React 19 SSR + interactive closed-loop verification across RepositoriesPage, StorageUsagePanel, and LicensesPage", async () => {
  // 1. Verify Effect KbRpc service contract for setDownloadRegion
  const seenRegions = [];
  const notImpl = (m) => () => Effect.fail(new KbRpcError({ method: m, message: `${m} not mocked` }));
  const testLayer = Layer.mergeAll(
    Layer.succeed(KbRpc, {
      getState: () => Effect.succeed(makeBaseState()),
      setEnabled: notImpl("setEnabled"),
      setCdnBaseUrl: notImpl("setCdnBaseUrl"),
      setDownloadRegion: (region) =>
        Effect.sync(() => {
          seenRegions.push(region);
          return makeBaseState({
            downloadRegion: region,
            effectiveDownloadRegion: region === "cn" ? "cn" : "global",
          });
        }),
      installRuntime: notImpl("installRuntime"),
      importLocalRuntime: notImpl("importLocalRuntime"),
      removeRuntimeBundle: notImpl("removeRuntimeBundle"),
      installAndActivateRepo: notImpl("installAndActivateRepo"),
      activateRepo: notImpl("activateRepo"),
      uninstallRepo: notImpl("uninstallRepo"),
      redeployRime: notImpl("redeployRime"),
      getCustomPhrases: notImpl("getCustomPhrases"),
      saveCustomPhrase: notImpl("saveCustomPhrase"),
      removeCustomPhrase: notImpl("removeCustomPhrase"),
      previewCandidates: notImpl("previewCandidates"),
      getLicenses: notImpl("getLicenses"),
      setSwipeConfig: notImpl("setSwipeConfig"),
      setSwipeTraceRecording: notImpl("setSwipeTraceRecording"),
      clearSwipeTraces: notImpl("clearSwipeTraces"),
      installBundle: notImpl("installBundle"),
      importLocalBundle: notImpl("importLocalBundle"),
      removeBundle: notImpl("removeBundle"),
      swipeDecodeTrace: notImpl("swipeDecodeTrace"),
      previewSwipeDecode: notImpl("previewSwipeDecode"),
      swipeInjectPinyin: notImpl("swipeInjectPinyin"),
      ibusCommitText: notImpl("ibusCommitText"),
      ibusClearComposition: notImpl("ibusClearComposition"),
      setAppearanceConfig: notImpl("setAppearanceConfig"),
      importKeyboardWallpaper: notImpl("importKeyboardWallpaper"),
      removeKeyboardWallpaper: notImpl("removeKeyboardWallpaper"),
      getKeyboardWallpaperData: notImpl("getKeyboardWallpaperData"),
      setTriggerWatch: () => Effect.succeed({ ok: true, active: false, thresholdPct: 35, device: null }),
    }),
    Layer.succeed(KbEvents, {
      subscribeSoftTrigger: () => Effect.void,
    }),
  );
  const app = createKeyboardBuddyApp(testLayer);
  try {
    const updated = await app.runRpc((rpc) => rpc.setDownloadRegion("cn"));
    assert.deepEqual(seenRegions, ["cn"]);
    assert.equal(updated.downloadRegion, "cn");
    assert.equal(updated.effectiveDownloadRegion, "cn");
  } finally {
    await app.dispose();
  }

  // 2. Bundle production UI components with esbuild for React 19 SSR + stateful action & modal parity tests
  const harnessEntry = `
    export { WanxiangGramIcon } from "./src/FeatureIcons.tsx";
    export { RepositoriesPage } from "./src/pages/RepositoriesPage.tsx";
    export { SwipePage } from "./src/pages/SwipePage.tsx";
    export { StorageUsagePanel, dispatchStorageUninstall } from "./src/pages/MaintenancePanels.tsx";
    export { LicensesPage } from "./src/pages/LicensesPage.tsx";
    export { setLocale } from "./src/i18n.ts";
  `;
  const built = await esbuild.build({
    stdin: {
      contents: harnessEntry,
      resolveDir: rootDir,
      sourcefile: "wanxiang-gram-harness.tsx",
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    external: ["react", "react-dom", "@decky/ui", "@decky/api", "react-icons/*"],
  });

  // 2A. Real React 19 SSR (`ReactDOMServer.renderToStaticMarkup`) across EN & ZH-CN
  const ssrModule = { exports: {} };
  const ssrDeckyUi = new Proxy(
    {
      NavEntryPositionPreferences: { MAINTAIN_X: 1, MAINTAIN_Y: 2, FIRST: 0 },
      GamepadButton: { BUMPER_LEFT: 1, BUMPER_RIGHT: 2, DIR_LEFT: 3, DIR_RIGHT: 4, DIR_UP: 5, DIR_DOWN: 6 },
      showModal: () => ({ Close: () => {} }),
      findSP: () => null,
      findModuleExport: () => null,
      TextField: (props) => React.createElement("input", { value: props?.value || "", readOnly: true }),
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return function SsrDeckyStub(props) {
          return React.createElement(
            "div",
            { "data-decky": String(prop), className: props?.className },
            props?.children,
          );
        };
      },
    },
  );
  const ssrCtx = {
    module: ssrModule,
    exports: ssrModule.exports,
    require: (id) => {
      if (id === "react") return React;
      if (id === "react/jsx-runtime") return ReactJsxRuntime;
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
        return new Proxy({}, { get: (_t, p) => () => React.createElement("svg", { "data-icon": String(p) }) });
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
    window: {
      location: { search: "?language=schinese" },
      navigator: { language: "zh-CN", languages: ["zh-CN"] },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
    },
    document: {
      documentElement: { lang: "zh-CN" },
      head: { appendChild: () => {} },
      body: { appendChild: () => {} },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, setAttribute: () => {}, remove: () => {} }),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    navigator: { language: "zh-CN", languages: ["zh-CN"] },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  };
  ssrCtx.globalThis = ssrCtx;
  ssrCtx.self = ssrCtx.window;
  vm.createContext(ssrCtx);
  vm.runInContext(built.outputFiles[0].text, ssrCtx);

  ssrModule.exports.setLocale("zh-cn");

  // Dual-state WanxiangGramIcon SSR
  const iconOnHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(ssrModule.exports.WanxiangGramIcon, { active: true }),
  );
  const iconOffHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(ssrModule.exports.WanxiangGramIcon, { active: false }),
  );
  assert.match(iconOnHtml, /class="kb-ficon is-on"/);
  assert.match(iconOffHtml, /class="kb-ficon is-off"/);

  // RepositoriesPage uninstalled SSR (CN mirror + residue + unmanaged badge + top placement before dict-addon)
  const reposUninstalledHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(ssrModule.exports.RepositoriesPage, {
      state: makeBaseState({
        effectiveDownloadRegion: "cn",
        unmanagedWanxiangGram: true,
        bundles: [
          {
            ...makeBaseState().bundles[0],
            installed: false,
            hasResidue: true,
            diskBytes: 0,
          },
        ],
      }),
      runAction: async () => {},
    }),
  );
  assert.match(reposUninstalledHtml, new RegExp(zhCn.gramModelTitle));
  assert.match(reposUninstalledHtml, new RegExp(zhCn.gramMirrorBadgeCn));
  assert.match(reposUninstalledHtml, /CC-BY-4\.0/);
  assert.match(reposUninstalledHtml, new RegExp(zhCn.gramUnmanagedDetectedBadge));
  assert.match(reposUninstalledHtml, new RegExp(zhCn.storageCleanResidueBtn));
  assert.ok(
    reposUninstalledHtml.indexOf(zhCn.gramModelTitle) < reposUninstalledHtml.indexOf("Sogou Daily Trending"),
    "Wanxiang LTS grammar model card must appear at the top of Optional Enhancements above dict-addon items",
  );

  // [P1-01] Primary schema "正在下载 万象拼音（Rime Wanxiang） (12.0 / 38.0 MiB)..." MUST NOT light up grammar model progress bar!
  const reposPrimaryWanxiangDownloadingHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(ssrModule.exports.RepositoriesPage, {
      state: makeBaseState({
        repositories: [
          ...makeBaseState().repositories,
          {
            id: "rime-wanxiang",
            name: "万象拼音（Rime Wanxiang）",
            repository: "amzxyz/rime_wanxiang",
            url: "https://github.com/amzxyz/rime_wanxiang",
            kind: "schema-pack",
            recommended: true,
            license: "CC-BY-4.0",
            description: "Wanxiang Pinyin primary schema",
            estimatedSize: 39845888,
            installed: false,
            active: false,
            installedAt: null,
            versionRef: null,
          },
        ],
        task: {
          status: "running",
          phase: "download",
          message: "正在下载 万象拼音（Rime Wanxiang） (12.0 / 38.0 MiB)...",
          progress: 32,
        },
      }),
      runAction: async () => {},
    }),
  );
  const enhancementsIdxA = reposPrimaryWanxiangDownloadingHtml.indexOf(zhCn.engineEnhancementsTitle);
  assert.ok(enhancementsIdxA > 0);
  const enhancementsHtmlA = reposPrimaryWanxiangDownloadingHtml.slice(enhancementsIdxA);
  assert.doesNotMatch(
    enhancementsHtmlA,
    /class="kb-progress"/,
    "Downloading primary schema 万象拼音（Rime Wanxiang） must NEVER light up progress bar inside Optional Enhancements",
  );

  // [P1-01] Grammar model download "正在下载万象 LTS 中文语法模型..." MUST light up grammar model progress bar!
  const reposGramDownloadingHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(ssrModule.exports.RepositoriesPage, {
      state: makeBaseState({
        task: {
          status: "running",
          phase: "download",
          message: "正在下载万象 LTS 中文语法模型...",
          progress: 45,
        },
      }),
      runAction: async () => {},
    }),
  );
  const enhancementsIdxB = reposGramDownloadingHtml.indexOf(zhCn.engineEnhancementsTitle);
  const enhancementsHtmlB = reposGramDownloadingHtml.slice(enhancementsIdxB);
  assert.match(
    enhancementsHtmlB,
    /class="kb-progress"[\s\S]*?width:45%[\s\S]*?正在下载万象 LTS 中文语法模型/,
    "Grammar model task message must render live progress bar inside Wanxiang grammar card",
  );

  // RepositoriesPage installed & enabled SSR (Global direct + highlight + 366.2 MB)
  const reposInstalledHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(ssrModule.exports.RepositoriesPage, {
      state: makeBaseState({
        bundles: [
          {
            ...makeBaseState().bundles[0],
            installed: true,
            enabled: true,
            diskBytes: 383997996,
          },
        ],
      }),
      runAction: async () => {},
    }),
  );
  assert.match(reposInstalledHtml, /kb-bento-tile highlight/);
  assert.match(reposInstalledHtml, /366\.2 MB/);
  assert.match(reposInstalledHtml, /已对当前全拼与双拼方案启用 3-gram 整句上下文增强/);

  // [P2-01] Master switch OFF (state.enabled === false) + gramBundle.installed & enabled -> renders gramInstalledStandbyDesc!
  const reposStandbyHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(ssrModule.exports.RepositoriesPage, {
      state: makeBaseState({
        enabled: false,
        bundles: [
          {
            ...makeBaseState().bundles[0],
            installed: true,
            enabled: true,
            diskBytes: 383997996,
          },
        ],
      }),
      runAction: async () => {},
    }),
  );
  assert.match(
    reposStandbyHtml,
    /已开启语法增强偏好（本地占用 366\.2 MB），开启上方词库总开关后即自动生效。/,
    "When master switch is OFF, installed+enabled grammar card must render standby copy instead of claiming active",
  );
  assert.doesNotMatch(reposStandbyHtml, /已对当前全拼与双拼方案启用 3-gram 整句上下文增强/);

  // [Addon Tile Bare Toggle Parity] CSS box-reset & focus routing in layout.ts + SSR parity across RepositoriesPage & SwipePage
  assert.match(
    kbLayoutUtilityStyles,
    /\.kb-qam\s+\.kb-toggle-row\.kb-toggle-bare,\s*\.kb-fullpage\s+\.kb-toggle-row\.kb-toggle-bare,[\s\S]*?padding:\s*0;\s*margin:\s*0;\s*border:\s*0;\s*border-radius:\s*0;\s*background:\s*transparent;\s*box-shadow:\s*none;/,
    "layout.ts must strip padding, margin, border, border-radius, background, and box-shadow on .kb-toggle-bare",
  );
  assert.match(
    kbLayoutUtilityStyles,
    /\.kb-fullpage\s+\.kb-toggle-row\.kb-toggle-bare:is\(:hover,\s*\.gpfocus,\s*\.gpfocuswithin,\s*:focus-visible\)\s+\.kb-mini-toggle[\s\S]*?border-color:\s*rgba\(123,\s*220,\s*197,\s*0\.92\)/,
    "layout.ts must route hover/gamepad focus ring to .kb-mini-toggle on bare ToggleRow",
  );
  assert.match(
    kbLayoutUtilityStyles,
    /\.kb-fullpage\s+\.kb-toggle-row\.kb-toggle-bare:is\(:hover,\s*\.gpfocus,\s*\.gpfocuswithin,\s*:focus-visible\)\s+\.kb-list-title[\s\S]*?color:\s*#fff/,
    "layout.ts must lift .kb-list-title on bare ToggleRow focus/hover",
  );

  const reposBothAddonsInstalledHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(ssrModule.exports.RepositoriesPage, {
      state: makeBaseState({
        enabledAddons: ["sogou-popular-current"],
        repositories: makeBaseState().repositories.map((r) =>
          r.id === "sogou-popular-current"
            ? { ...r, installed: true, active: true, diskBytes: 2097152 }
            : r,
        ),
        bundles: [
          {
            ...makeBaseState().bundles[0],
            installed: true,
            enabled: true,
            diskBytes: 383997996,
          },
        ],
      }),
      runAction: async () => {},
    }),
  );
  const bareMatchesRepos = reposBothAddonsInstalledHtml.match(/class="kb-toggle-row kb-toggle-bare"/g) || [];
  assert.equal(
    bareMatchesRepos.length,
    2,
    "Installed Wanxiang grammar model and installed dict-addon must both render bare ToggleRow (kb-toggle-bare)",
  );
  const nonBareMatchesRepos = reposBothAddonsInstalledHtml.match(/class="kb-toggle-row"/g) || [];
  assert.equal(
    nonBareMatchesRepos.length,
    1,
    "Top master engine ToggleRow outside .kb-bento-tile must keep standalone kb-toggle-row box style",
  );
  const enhSectionHtml = reposBothAddonsInstalledHtml.slice(
    reposBothAddonsInstalledHtml.indexOf(zhCn.engineEnhancementsTitle),
  );
  assert.match(
    enhSectionHtml,
    /Sogou Daily Trending[\s\S]*?class="kb-preset-badge"[\s\S]*?2\.00 MB[\s\S]*?CC-BY-4\.0[\s\S]*?class="kb-list-desc" style="margin-top:3px"/,
    "Installed dict-addon must preserve recommended, size, and license badges plus marginTop:3 kb-list-desc parity",
  );

  // When master Rime switch is OFF, installed+active addon & grammar tiles keep kb-mini-toggle on, while iconActive turns kb-tile-icon is-off
  const reposMasterOffAddonsHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(ssrModule.exports.RepositoriesPage, {
      state: makeBaseState({
        enabled: false,
        enabledAddons: ["sogou-popular-current"],
        repositories: makeBaseState().repositories.map((r) =>
          r.id === "sogou-popular-current"
            ? { ...r, installed: true, active: true, diskBytes: 2097152 }
            : r,
        ),
        bundles: [
          {
            ...makeBaseState().bundles[0],
            installed: true,
            enabled: true,
            diskBytes: 383997996,
          },
        ],
      }),
      runAction: async () => {},
    }),
  );
  const enhOffSectionHtml = reposMasterOffAddonsHtml.slice(
    reposMasterOffAddonsHtml.indexOf(zhCn.engineEnhancementsTitle),
  );
  assert.equal(
    (enhOffSectionHtml.match(/kb-tile-icon is-off/g) || []).length,
    2,
    "Both bare enhancement tiles must dim kb-tile-icon to is-off when master engine switch is off",
  );

  // SwipePage SSR: standalone switches stay boxed, while installed swipe-en-lexicon & swipe-ctc-encoder inside .kb-bento-tile use kb-toggle-bare + badges
  const swipeInstalledHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(ssrModule.exports.SwipePage, {
      state: makeBaseState({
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
        bundles: [
          {
            id: "swipe-en-lexicon",
            kind: "swipe-lexicon-bundle",
            name: "English Swipe Lexicon",
            description: "",
            license: "CC-BY-SA-4.0",
            source: "",
            installed: true,
            diskBytes: 244736,
            enabled: true,
            version: "1",
            installedSha256: "",
            expectedVersion: "1",
            expectedSha256: "",
            expectedSize: 78401,
            filename: "",
            wordCount: 10003,
            needsUpdate: false,
          },
          {
            id: "swipe-ctc-encoder",
            kind: "swipe-encoder-bundle",
            name: "TCN-CTC Encoder",
            description: "",
            license: "BSD-3-Clause AND MIT",
            source: "",
            installed: true,
            diskBytes: 4210688,
            enabled: true,
            version: "1",
            installedSha256: "",
            expectedVersion: "1",
            expectedSha256: "",
            expectedSize: 1735153,
            filename: "",
            wordCount: 0,
            needsUpdate: false,
          },
        ],
      }),
      runAction: async () => {},
    }),
  );
  assert.equal(
    (swipeInstalledHtml.match(/class="kb-toggle-row kb-toggle-bare"/g) || []).length,
    2,
    "Installed swipe-en-lexicon and swipe-ctc-encoder bento tiles must render kb-toggle-bare",
  );
  assert.equal(
    (swipeInstalledHtml.match(/class="kb-toggle-row"/g) || []).length,
    4,
    "SwipePage master + 3 sub-feature switches outside .kb-bento-tile must keep standalone kb-toggle-row box style",
  );
  assert.match(swipeInstalledHtml, /239 KB[\s\S]*?CC-BY-SA-4\.0/);
  assert.match(swipeInstalledHtml, /4\.02 MB[\s\S]*?BSD-3-Clause AND MIT/);

  // 2B. Stateful interactive VM harness verifying RPC dispatch, modal 1:1 parity, storage category & refresh, and 3-way mirror switcher
  const rpcCalls = [];
  const openedModals = [];
  let currentHooks = [];
  let hookCursor = 0;
  let isRendering = false;
  let needsRerender = false;
  let rawRerenderFn = () => {};
  const rerenderFn = () => {
    if (isRendering) {
      needsRerender = true;
      return;
    }
    do {
      needsRerender = false;
      isRendering = true;
      try {
        rawRerenderFn();
      } finally {
        isRendering = false;
      }
    } while (needsRerender);
  };
  let storageUsagePayload = {
    ok: true,
    totalBytes: 885207443,
    reclaimableBytes: 0,
    compiledSwipeCacheBytes: 0,
    categories: [
      { id: "offlineVoice", bytes: 488626535, files: 7, percent: 55.2, cleanable: false },
      { id: "rimeGrammar", bytes: 383997996, files: 2, percent: 43.4, cleanable: false },
      { id: "rimeData", bytes: 12582912, files: 18, percent: 1.4, cleanable: false },
    ],
  };
  let getStorageUsageImpl = async () => storageUsagePayload;
  let updateRepoImpl = async () => makeBaseState({ task: { status: "idle", phase: "done", message: "", progress: 100 } });

  function h(type, props, ...children) {
    const normalizedProps = { ...(props || {}) };
    delete normalizedProps.key;
    const flatChildren =
      children.length === 0 ? normalizedProps.children : children.length === 1 ? children[0] : children;
    return { type, props: { ...normalizedProps, children: flatChildren } };
  }

  function depsChanged(prev, next) {
    if (!Array.isArray(prev) || !Array.isArray(next) || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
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
        currentHooks[idx] = typeof next === "function" ? next(currentHooks[idx]) : next;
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
    useEffect(fn, deps) {
      const idx = hookCursor++;
      const prev = currentHooks[idx];
      if (!prev || deps === undefined || depsChanged(prev.deps, deps)) {
        if (typeof prev?.cleanup === "function") prev.cleanup();
        const slot = { deps: deps ? [...deps] : undefined, cleanup: undefined };
        currentHooks[idx] = slot;
        slot.cleanup = fn();
      }
    },
    useLayoutEffect() {},
    useMemo(fn) {
      return fn();
    },
    useCallback(fn) {
      return fn;
    },
    useContext() {
      return false;
    },
    createContext(def) {
      return { Provider: ({ children }) => children, Consumer: "Consumer", _currentValue: def };
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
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
      GamepadButton: { BUMPER_LEFT: 1, BUMPER_RIGHT: 2, DIR_LEFT: 3, DIR_RIGHT: 4, DIR_UP: 5, DIR_DOWN: 6 },
      showModal: (el) => {
        openedModals.push(el);
        return { Close: () => {} };
      },
      findSP: () => null,
      findModuleExport: () => null,
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return function DeckyStub(props) {
          return h(String(prop), props);
        };
      },
    },
  );

  const mockDeckyApi = {
    callable: (method) => async (...args) => {
      rpcCalls.push({ method, args });
      if (method === "get_custom_phrases") return [];
      if (method === "get_storage_usage") return getStorageUsageImpl();
      if (method === "update_repo") return updateRepoImpl(...args);
      if (method === "get_update_status") {
        return {
          ok: true,
          currentVersion: "0.1.0",
          updateAvailable: false,
          restartRequired: false,
          installedVersion: null,
          highestSeenVersion: "0.1.0",
          lastCheckedAt: 0,
          lastSource: null,
          lastError: null,
          mirrorPrefix: "",
          latest: null,
        };
      }
      if (method === "get_diagnostic_share_status") {
        return { ok: true, active: false, url: "", port: 0, fileName: "", remainingSeconds: 0 };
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
    window: {
      location: { search: "?language=english" },
      navigator: { language: "en-US", languages: ["en-US"] },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
    },
    document: {
      documentElement: { lang: "en" },
      head: { appendChild: () => {} },
      body: { appendChild: () => {} },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, setAttribute: () => {}, remove: () => {} }),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    navigator: { language: "en-US", languages: ["en-US"] },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  };
  ctx.globalThis = ctx;
  ctx.self = ctx.window;
  vm.createContext(ctx);
  vm.runInContext(built.outputFiles[0].text, ctx);

  const { RepositoriesPage, StorageUsagePanel, LicensesPage, dispatchStorageUninstall, setLocale } = cjsModule.exports;
  setLocale("en");

  // Direct dispatchStorageUninstall routing check
  rpcCalls.length = 0;
  await dispatchStorageUninstall({ kind: "asset", assetId: "rime-wanxiang-gram" });
  assert.deepEqual(rpcCalls, [{ method: "remove_bundle", args: ["rime-wanxiang-gram"] }]);

  // RepositoriesPage: click Download & Enable -> install_bundle("rime-wanxiang-gram")
  currentHooks = [];
  rpcCalls.length = 0;
  let tree = null;
  let activeState = makeBaseState({ effectiveDownloadRegion: "global" });
  rawRerenderFn = () => {
    hookCursor = 0;
    tree = expandTree(
      h(RepositoriesPage, {
        state: activeState,
        runAction: async (fn) => {
          await fn();
        },
      }),
    );
  };
  rerenderFn();
  assert.match(collectText(tree), new RegExp(en.gramMirrorBadgeGlobal));
  const downloadBtns = collectNodes(
    tree,
    (n) => typeof n.props?.onClick === "function" && collectText(n).includes(en.assetDownloadPlainBtn),
  );
  // First Download & Enable button in Optional Enhancements belongs to Wanxiang LTS Chinese Grammar Model!
  downloadBtns[0].props.onClick();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(
    rpcCalls.some((c) => c.method === "install_bundle" && c.args[0] === "rime-wanxiang-gram"),
    "Clicking Download & Enable on Wanxiang card must call install_bundle(rime-wanxiang-gram)",
  );

  // RepositoriesPage installed state: toggle -> set_bundle_enabled, delete -> opens confirm modal
  activeState = makeBaseState({
    bundles: [
      {
        id: "voice-zh-offline",
        kind: "voice-offline-bundle",
        name: "Offline Speech",
        description: "",
        license: "Apache-2.0",
        source: "",
        installed: true,
        diskBytes: 488626535,
        enabled: true,
        version: "1",
        installedSha256: "",
        expectedVersion: "1",
        expectedSha256: "",
        expectedSize: 1,
        filename: "",
        wordCount: 0,
        needsUpdate: false,
      },
      {
        ...makeBaseState().bundles[0],
        installed: true,
        enabled: true,
        diskBytes: 383997996,
      },
    ],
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
  });
  currentHooks = [];
  rpcCalls.length = 0;
  openedModals.length = 0;
  rerenderFn();

  const gramToggle = collectNodes(
    tree,
    (n) => n.props?.["aria-label"] === en.gramModelTitle && typeof n.props?.onClick === "function",
  )[0];
  assert.ok(gramToggle, "Must render interactive ToggleRow for installed Wanxiang grammar model");
  gramToggle.props.onClick();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(
    rpcCalls.some(
      (c) => c.method === "set_bundle_enabled" && c.args[0] === "rime-wanxiang-gram" && c.args[1] === false,
    ),
    "Toggling installed Wanxiang card must invoke set_bundle_enabled(rime-wanxiang-gram, false)",
  );

  const reposDeleteBtn = collectNodes(
    tree,
    (n) =>
      typeof n.props?.onClick === "function" &&
      n.props?.["aria-label"] === `${en.assetDeleteBtn} ${en.gramModelTitle}`,
  )[0];
  assert.ok(reposDeleteBtn, "Must render Delete button on installed Wanxiang grammar card");
  reposDeleteBtn.props.onClick();
  assert.equal(openedModals.length, 1);
  const reposModalProps = openedModals[0].props;
  // Also confirm RepositoriesPage modal onConfirm() dispatches remove_bundle("rime-wanxiang-gram")!
  rpcCalls.length = 0;
  reposModalProps.onConfirm();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(
    rpcCalls.some((c) => c.method === "remove_bundle" && c.args[0] === "rime-wanxiang-gram"),
    "Confirming RepositoriesPage delete modal must invoke remove_bundle(rime-wanxiang-gram)",
  );

  // RepositoriesPage addon Update button instant feedback: phase="up_to_date" -> "Up to date"/"已是最新" (kb-btn-active), phase="done" -> "Updated"/"已更新" (kb-btn-active)
  const savedActiveStateForStorage = activeState;
  activeState = makeBaseState({
    enabledAddons: ["sogou-popular-current"],
    repositories: makeBaseState().repositories.map((r) =>
      r.id === "sogou-popular-current"
        ? { ...r, installed: true, active: true, diskBytes: 2097152 }
        : r,
    ),
  });
  currentHooks = [];
  rpcCalls.length = 0;
  setLocale("en");
  rerenderFn();

  const findAddonUpdateBtn = (expectedLabel) =>
    collectNodes(
      tree,
      (n) =>
        typeof n.props?.onClick === "function" &&
        typeof n.props?.className === "string" &&
        n.props.className.includes("kb-btn") &&
        collectText(n).includes(expectedLabel),
    );

  // EN: task.phase === "up_to_date" -> Up to date (kb-btn-active)
  const addonUpdateBtnsInitial = findAddonUpdateBtn(en.repoUpdateShortBtn);
  assert.equal(
    addonUpdateBtnsInitial.length,
    2,
    "Both primary schema and installed addon must initially render Update ghost buttons",
  );
  updateRepoImpl = async () => ({
    ...activeState,
    task: { status: "idle", phase: "up_to_date", message: "Up to date", progress: 100 },
  });
  addonUpdateBtnsInitial[1].props.onClick();
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(
    rpcCalls.some((c) => c.method === "update_repo" && c.args[0] === "sogou-popular-current"),
    "Clicking addon Update button must invoke update_repo(sogou-popular-current)",
  );
  const upToDateBtnEn = findAddonUpdateBtn(en.updaterUpToDate)[0];
  assert.ok(upToDateBtnEn, "Addon Update button must immediately render Up to date when task.phase === up_to_date");
  assert.match(upToDateBtnEn.props.className, /\bkb-btn-active\b/);

  // ZH-CN: verify same feedback state renders "已是最新"
  setLocale("zh-cn");
  rerenderFn();
  const upToDateBtnZh = findAddonUpdateBtn(zhCn.updaterUpToDate)[0];
  assert.ok(upToDateBtnZh, "Addon Update button must render 已是最新 in zh-cn when task.phase === up_to_date");
  assert.match(upToDateBtnZh.props.className, /\bkb-btn-active\b/);

  // ZH-CN -> click Update again when task.phase === "done" -> "已更新" & EN "Updated" (kb-btn-active)
  rpcCalls.length = 0;
  updateRepoImpl = async () => ({
    ...activeState,
    task: { status: "idle", phase: "done", message: "更新完成", progress: 100 },
  });
  upToDateBtnZh.props.onClick();
  await new Promise((r) => setTimeout(r, 15));
  const updatedBtnZh = findAddonUpdateBtn(zhCn.repoUpdatedShortBtn)[0];
  assert.ok(updatedBtnZh, "Addon Update button must render 已更新 in zh-cn when task.phase === done");
  assert.match(updatedBtnZh.props.className, /\bkb-btn-active\b/);

  setLocale("en");
  rerenderFn();
  const updatedBtnEn = findAddonUpdateBtn(en.repoUpdatedShortBtn)[0];
  assert.ok(updatedBtnEn, "Addon Update button must render Updated in en when task.phase === done");
  assert.match(updatedBtnEn.props.className, /\bkb-btn-active\b/);

  // Trigger unmount cleanup to verify zero dangling feedback timers & restore activeState
  for (const slot of currentHooks) {
    if (typeof slot?.cleanup === "function") slot.cleanup();
  }
  activeState = savedActiveStateForStorage;

  // StorageUsagePanel: renders rimeGrammar category (#f59e0b), orders item right after voice-zh-offline,
  // auto-refreshes when gramBundle changes, and opens IDENTICAL confirmation modal contract!
  currentHooks = [];
  rpcCalls.length = 0;
  openedModals.length = 0;
  let storageTree = null;
  let storageState = activeState;
  rawRerenderFn = () => {
    hookCursor = 0;
    storageTree = expandTree(
      h(StorageUsagePanel, {
        state: storageState,
        actionBusy: false,
        runAction: async (fn) => {
          await fn();
        },
      }),
    );
  };
  rerenderFn();
  await new Promise((r) => setTimeout(r, 15));
  rerenderFn();

  const storageText = collectText(storageTree);
  assert.match(storageText, new RegExp(en.storageCatRimeGrammar));
  assert.match(storageText, /366\.2 MiB/);
  const amberDot = collectNodes(storageTree, (n) => n.props?.style?.background === "#f59e0b");
  assert.ok(amberDot.length >= 2, "Must render #f59e0b amber segment in storage bar and category tile");

  // Verify ordering: voice-zh-offline precedes rime-wanxiang-gram
  assert.ok(
    storageText.indexOf(en.storageAssetVoiceTitle) < storageText.indexOf(en.storageAssetGramTitle),
    "asset:rime-wanxiang-gram must follow asset:voice-zh-offline in StorageUsagePanel",
  );

  // Verify useEffect refresh dependency triggers get_storage_usage when gramBundle.enabled flips
  const getUsageCountBefore = rpcCalls.filter((c) => c.method === "get_storage_usage").length;
  storageState = {
    ...storageState,
    bundles: storageState.bundles.map((b) => (b.id === "rime-wanxiang-gram" ? { ...b, enabled: false } : b)),
  };
  rerenderFn();
  await new Promise((r) => setTimeout(r, 15));
  const getUsageCountAfter = rpcCalls.filter((c) => c.method === "get_storage_usage").length;
  assert.ok(
    getUsageCountAfter > getUsageCountBefore,
    "Flipping gramBundle.enabled must trigger immediate get_storage_usage refresh",
  );

  // Switch back to enabled=true and open StorageUsagePanel uninstall modal -> assert 100% modal parity with RepositoriesPage!
  storageState = activeState;
  rerenderFn();
  const storageDeleteBtn = collectNodes(
    storageTree,
    (n) =>
      typeof n.props?.onClick === "function" &&
      String(n.props?.["aria-label"] || "").includes(en.storageAssetGramTitle),
  )[0];
  assert.ok(storageDeleteBtn, "Must render Uninstall button for Wanxiang grammar model in StorageUsagePanel");
  storageDeleteBtn.props.onClick();
  assert.equal(openedModals.length, 1);
  const storageModalProps = openedModals[0].props;

  // [P2-02] Assert ALL 5 modal properties (title, description, cascadeItems, okText, cancelText) match 100% 1:1!
  assert.equal(reposModalProps.title, en.storageAssetGramRemoveTitle);
  assert.equal(storageModalProps.title, reposModalProps.title, "Delete modal title must match 1:1 across pages");
  assert.equal(
    storageModalProps.description,
    reposModalProps.description,
    "Delete modal description must match 1:1 across pages",
  );
  assert.deepEqual(
    [...storageModalProps.cascadeItems],
    [...reposModalProps.cascadeItems],
    "Delete modal cascadeItems must share the exact computeAssetUninstallPlan contract across pages",
  );
  assert.deepEqual([...storageModalProps.cascadeItems], [en.storageAssetGramCascadeRebuild]);
  assert.equal(reposModalProps.okText, en.storageUninstallBtn);
  assert.equal(storageModalProps.okText, reposModalProps.okText, "Delete modal okText must match 1:1 across pages");
  assert.equal(
    storageModalProps.cancelText,
    reposModalProps.cancelText,
    "Delete modal cancelText must match 1:1 across pages",
  );

  // Confirm uninstall from StorageUsagePanel modal -> invokes remove_bundle("rime-wanxiang-gram")
  rpcCalls.length = 0;
  storageModalProps.onConfirm();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(
    rpcCalls.some((c) => c.method === "remove_bundle" && c.args[0] === "rime-wanxiang-gram"),
    "Confirming StorageUsagePanel modal must invoke remove_bundle(rime-wanxiang-gram)",
  );

  // [P2-02] Out-of-order get_storage_usage race protection (refreshSeqRef):
  // Slow pre-uninstall request (#1, 366.2 MiB) resolves AFTER fast post-uninstall request (#2, 0 B) -> MUST NOT overwrite 0 B!
  let resolveSlowPreDeleteUsage;
  const slowPreDeletePromise = new Promise((resolve) => {
    resolveSlowPreDeleteUsage = resolve;
  });
  let usageCallSeq = 0;
  getStorageUsageImpl = () => {
    usageCallSeq += 1;
    if (usageCallSeq === 1) {
      return slowPreDeletePromise;
    }
    return Promise.resolve({
      ok: true,
      totalBytes: 501209447,
      reclaimableBytes: 0,
      compiledSwipeCacheBytes: 0,
      categories: [
        { id: "offlineVoice", bytes: 488626535, files: 7, percent: 97.5, cleanable: false },
        { id: "rimeGrammar", bytes: 0, files: 0, percent: 0.0, cleanable: false },
        { id: "rimeData", bytes: 12582912, files: 18, percent: 2.5, cleanable: false },
      ],
    });
  };
  // Trigger Request #1 (slow, pre-uninstall) by flipping enabled
  storageState = {
    ...activeState,
    bundles: activeState.bundles.map((b) => (b.id === "rime-wanxiang-gram" ? { ...b, enabled: false } : b)),
  };
  rerenderFn();
  assert.equal(usageCallSeq, 1);

  // Immediately trigger Request #2 (fast, post-uninstall: installed=false)
  storageState = {
    ...activeState,
    bundles: activeState.bundles.map((b) =>
      b.id === "rime-wanxiang-gram" ? { ...b, installed: false, enabled: false, diskBytes: 0 } : b,
    ),
  };
  rerenderFn();
  assert.equal(usageCallSeq, 2);
  await new Promise((r) => setTimeout(r, 15));
  assert.doesNotMatch(collectText(storageTree), /366\.2 MiB/, "Fast post-uninstall refresh must zero out rimeGrammar");

  // Now resolve the stale pre-uninstall Request #1 carrying 383,997,996 B (366.2 MiB) -> MUST be dropped!
  resolveSlowPreDeleteUsage(storageUsagePayload);
  await new Promise((r) => setTimeout(r, 20));
  assert.doesNotMatch(
    collectText(storageTree),
    /366\.2 MiB/,
    "Stale pre-uninstall get_storage_usage response must be ignored by refreshSeqRef guard",
  );
  getStorageUsageImpl = async () => storageUsagePayload;

  // LicensesPage: 3-way Download Source Region SegmentedSwitch & effective region StatusPill
  currentHooks = [];
  rpcCalls.length = 0;
  let licTree = null;
  let licState = makeBaseState({
    downloadRegion: "auto",
    effectiveDownloadRegion: "cn",
  });
  rawRerenderFn = () => {
    hookCursor = 0;
    licTree = expandTree(
      h(LicensesPage, {
        state: licState,
        actionBusy: false,
        runAction: async (fn) => {
          await fn();
        },
      }),
    );
  };
  rerenderFn();

  // Expand Download Proxy Rescue card
  const rescueToggleBtn = collectNodes(
    licTree,
    (n) => typeof n.props?.onClick === "function" && collectText(n).includes(en.mirrorRescueToggle),
  )[0];
  assert.ok(rescueToggleBtn, "Must render Download Proxy Rescue toggle button");
  rescueToggleBtn.props.onClick();

  const licTextCn = collectText(licTree);
  assert.match(licTextCn, new RegExp(en.mirrorRegionLabel));
  assert.match(licTextCn, new RegExp(en.mirrorRegionEffectiveCn));
  assert.match(licTextCn, /cnb\.cool/);
  assert.match(licTextCn, /hf-mirror\.com/);

  const cnSegBtn = collectNodes(
    licTree,
    (n) => typeof n.props?.onClick === "function" && collectText(n) === en.mirrorRegionCn,
  )[0];
  const globalSegBtn = collectNodes(
    licTree,
    (n) => typeof n.props?.onClick === "function" && collectText(n) === en.mirrorRegionGlobal,
  )[0];
  assert.ok(cnSegBtn && globalSegBtn, "Must render 3-way SegmentedSwitch options (Auto / CN / Global)");

  cnSegBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(
    rpcCalls.some((c) => c.method === "set_download_region" && c.args[0] === "cn"),
    "Selecting China Mainland Mirror must invoke set_download_region(cn)",
  );

  licState = makeBaseState({
    downloadRegion: "cn",
    effectiveDownloadRegion: "global",
  });
  rerenderFn();
  assert.match(collectText(licTree), new RegExp(en.mirrorRegionEffectiveGlobal));

  const globalSegBtn2 = collectNodes(
    licTree,
    (n) => typeof n.props?.onClick === "function" && collectText(n) === en.mirrorRegionGlobal,
  )[0];
  globalSegBtn2.props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(
    rpcCalls.some((c) => c.method === "set_download_region" && c.args[0] === "global"),
    "Selecting Global Direct must invoke set_download_region(global)",
  );

  licState = makeBaseState({
    downloadRegion: "global",
    effectiveDownloadRegion: "global",
  });
  rerenderFn();

  const autoSegBtn = collectNodes(
    licTree,
    (n) => typeof n.props?.onClick === "function" && collectText(n) === en.mirrorRegionAuto,
  )[0];
  autoSegBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(
    rpcCalls.some((c) => c.method === "set_download_region" && c.args[0] === "auto"),
    "Selecting Auto Detect must invoke set_download_region(auto)",
  );
});

const TOP_LEVEL_CSS_GROUP_AT_RULE_RE = /^@(?:media|container|keyframes|supports)\b/;
const CONDITIONAL_CSS_GROUP_AT_RULE_RE = /^@(?:media|container|supports)\b/;

function extractCssTemplatesFromTsModule(rel, raw) {
  const templates = [];
  const errors = [];
  let line = 1;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "\n") {
      line += 1;
      continue;
    }
    if (ch === "/" && raw[i + 1] === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      if (i < raw.length && raw[i] === "\n") line += 1;
      continue;
    }
    if (ch === "/" && raw[i + 1] === "*") {
      const commentLine = line;
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) {
        if (raw[i] === "\n") line += 1;
        i += 1;
      }
      if (i >= raw.length) {
        errors.push(`Unclosed block comment in ${rel}:${commentLine}`);
        break;
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < raw.length && raw[i] !== quote) {
        if (raw[i] === "\\") {
          i += 1;
          if (i < raw.length && raw[i] === "\n") line += 1;
        } else if (raw[i] === "\n") {
          line += 1;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "`") {
      const startLine = line;
      let content = "";
      let closed = false;
      i += 1;
      while (i < raw.length) {
        if (raw[i] === "`") {
          closed = true;
          break;
        }
        if (raw[i] === "$" && raw[i + 1] === "{") {
          errors.push(`Disallowed template interpolation \${...} in ${rel}:${line}`);
        }
        if (raw[i] === "\\") {
          content += raw[i];
          i += 1;
          if (i < raw.length) {
            if (raw[i] === "\n") line += 1;
            content += raw[i];
          }
        } else {
          if (raw[i] === "\n") line += 1;
          content += raw[i];
        }
        i += 1;
      }
      if (!closed) {
        errors.push(`Unclosed CSS template literal in ${rel}:${startLine}`);
      } else {
        templates.push({ content, startLine });
      }
    }
  }
  if (templates.length === 0) {
    errors.push(`No CSS template literal found in ${rel}`);
  }
  return { templates, errors };
}

function analyzeCssBracesAndNesting(rel, css, startLine = 1) {
  const errors = [];
  const blocks = [];
  let line = startLine;
  let depth = 0;
  let minDepth = 0;
  const stack = [];
  let headerBuf = "";

  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === "\n") {
      line += 1;
      headerBuf += " ";
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      const commentLine = line;
      let closed = false;
      i += 2;
      while (i < css.length) {
        if (css[i] === "*" && css[i + 1] === "/") {
          closed = true;
          i += 1;
          break;
        }
        if (css[i] === "\n") line += 1;
        i += 1;
      }
      if (!closed) {
        errors.push(`Unclosed CSS comment in ${rel}:${commentLine}`);
        break;
      }
      headerBuf += " ";
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const quoteLine = line;
      let closed = false;
      i += 1;
      while (i < css.length) {
        if (css[i] === quote) {
          closed = true;
          break;
        }
        if (css[i] === "\\") {
          i += 1;
          if (i < css.length && css[i] === "\n") line += 1;
        } else if (css[i] === "\n") {
          line += 1;
          break;
        }
        i += 1;
      }
      if (!closed) {
        errors.push(`Unclosed CSS string literal in ${rel}:${quoteLine}`);
      }
      headerBuf += `${quote}${quote}`;
      continue;
    }
    if (ch === "{") {
      const header = headerBuf.trim().replace(/\s+/g, " ");
      headerBuf = "";
      depth += 1;
      if (depth >= 2) {
        const topAncestor = stack[0];
        const parent = stack[stack.length - 1];
        const topAllowed = Boolean(topAncestor && TOP_LEVEL_CSS_GROUP_AT_RULE_RE.test(topAncestor.header));
        const parentIsConditional = Boolean(parent && CONDITIONAL_CSS_GROUP_AT_RULE_RE.test(parent.header));
        const parentIsKeyframes = Boolean(parent && /^@keyframes\b/.test(parent.header));
        const parentAllowed = parentIsConditional || (parentIsKeyframes && !header.startsWith("@"));
        if (!topAllowed || !parentAllowed) {
          const parentDesc = parent ? `"${parent.header.slice(0, 80)}" (line ${parent.line})` : "<none>";
          errors.push(
            `Unexpected nested CSS block in ${rel}:${line} at depth ${depth} ("${header.slice(0, 80)}") inside ${parentDesc}`,
          );
        }
      }
      const entry = { header, line, depth, closedLine: null };
      stack.push(entry);
      blocks.push(entry);
      continue;
    }
    if (ch === "}") {
      headerBuf = "";
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      if (depth < 0) {
        errors.push(`Unmatched closing "}" in ${rel}:${line} (negative CSS brace depth)`);
        depth = 0;
      } else {
        const popped = stack.pop();
        if (popped) popped.closedLine = line;
      }
      continue;
    }
    if (ch === ";") {
      headerBuf = "";
      continue;
    }
    headerBuf += ch;
  }

  if (depth !== 0) {
    const unclosed = stack[stack.length - 1];
    const unclosedDesc = unclosed ? ` (unclosed "${unclosed.header.slice(0, 80)}" at line ${unclosed.line})` : "";
    errors.push(`Unbalanced CSS braces in ${rel}: final depth ${depth} !== 0${unclosedDesc}`);
  }

  return { errors, finalDepth: depth, minDepth, blocks };
}

test("CSS brace balance & accidental CSS nesting static gate across src/styles/*.ts and top-level .kb-toggle-bare layout rules", () => {
  const stylesDir = path.join(rootDir, "src/styles");
  const styleFiles = fs
    .readdirSync(stylesDir)
    .filter((file) => file.endsWith(".ts") && file !== "index.ts")
    .sort();

  assert.deepEqual(styleFiles, [
    "bento.ts",
    "layout.ts",
    "primitives.ts",
    "shell.ts",
    "sim-osk.ts",
    "studio.ts",
    "tokens.ts",
  ]);

  let layoutBlocks = [];
  for (const file of styleFiles) {
    const rel = `src/styles/${file}`;
    const raw = fs.readFileSync(path.join(stylesDir, file), "utf8");
    const { templates, errors: extractErrors } = extractCssTemplatesFromTsModule(rel, raw);
    assert.deepEqual(extractErrors, [], `${rel} must extract CSS template literal cleanly`);
    for (const tpl of templates) {
      const report = analyzeCssBracesAndNesting(rel, tpl.content, tpl.startLine);
      assert.ok(report.minDepth >= 0, `${rel} brace depth must never go negative`);
      assert.equal(report.finalDepth, 0, `${rel} final brace depth must equal 0`);
      assert.deepEqual(report.errors, [], `${rel} must have zero unbalanced braces or accidental CSS nesting`);
      if (file === "layout.ts") {
        layoutBlocks = report.blocks;
      }
    }
  }

  // Verify .kb-lic-error-box closes cleanly at depth 1 and all subsequent rules are strictly top-level (depth === 1)
  const topLevelHeaders = layoutBlocks.filter((b) => b.depth === 1 && b.closedLine !== null).map((b) => b.header);
  assert.ok(
    topLevelHeaders.includes(".kb-lic-error-box"),
    ".kb-lic-error-box must be a closed top-level rule in src/styles/layout.ts",
  );
  assert.ok(
    topLevelHeaders.some((h) => h.includes(".kb-fullpage .kb-content.kb-rescue-kb-lift")),
    ".kb-rescue-kb-lift must be a top-level rule (depth === 1), not nested inside .kb-lic-error-box",
  );
  assert.ok(
    topLevelHeaders.includes(".kb-diag-nic-strip"),
    ".kb-diag-nic-strip must be a top-level rule (depth === 1), not nested inside .kb-lic-error-box",
  );
  const topLevelToggleBareRules = topLevelHeaders.filter((h) => h.includes(".kb-toggle-row.kb-toggle-bare"));
  assert.equal(
    topLevelToggleBareRules.length,
    4,
    "All 4 .kb-toggle-row.kb-toggle-bare rule blocks must be closed top-level rules (depth === 1)",
  );

  // Positive analyzer fixture: valid @media, @container, @keyframes, @supports + braces inside comments & quoted strings
  const validFixture = analyzeCssBracesAndNesting(
    "fixture-valid.css",
    `
      /* Unbalanced braces inside comments { { { must be ignored */
      .kb-card[data-probe="{not-a-block}"]::before {
        content: "} /* still string */ {";
      }
      @media (prefers-reduced-motion: reduce) {
        .kb-card { animation: none; }
      }
      @container kb-page (max-width: 560px) {
        .kb-grid { grid-template-columns: 1fr; }
      }
      @supports (selector(:has(*))) {
        @media (min-width: 320px) {
          .kb-has { padding: 0; }
        }
      }
      @keyframes kbPulse {
        0% { opacity: 0.4; }
        100% { opacity: 1; }
      }
    `,
  );
  assert.deepEqual(validFixture.errors, []);
  assert.equal(validFixture.finalDepth, 0);

  // Negative fixture 1: missing "}" on ordinary selector silently swallowing subsequent rules as CSS Nesting
  const unclosedSelectorFixture = analyzeCssBracesAndNesting(
    "fixture-unclosed.css",
    `
      .kb-lic-error-box {
        line-height: 15px;
      .kb-qam .kb-toggle-row.kb-toggle-bare {
        padding: 0;
      }
    `,
  );
  assert.equal(unclosedSelectorFixture.finalDepth, 1);
  assert.ok(
    unclosedSelectorFixture.errors.some((e) => e.includes("Unexpected nested CSS block") && e.includes(".kb-lic-error-box")),
    "Must flag ordinary selector swallowing subsequent rule at depth >= 2",
  );
  assert.ok(
    unclosedSelectorFixture.errors.some((e) => e.includes("final depth 1 !== 0")),
    "Must flag non-zero final brace depth at EOF",
  );

  // Negative fixture 2: missing "}" inside @media child rule causing depth 3 nesting under non-at-rule selector
  const unclosedInsideMediaFixture = analyzeCssBracesAndNesting(
    "fixture-media-unclosed.css",
    `
      @media (max-width: 600px) {
        .kb-a {
          color: #fff;
        .kb-b {
          padding: 0;
        }
      }
    `,
  );
  assert.ok(
    unclosedInsideMediaFixture.errors.some((e) => e.includes("depth 3") && e.includes(".kb-a")),
    "Must flag missing closing brace on a selector inside @media/@container/@supports",
  );

  // Negative fixture 3: stray closing "}" dropping depth below zero
  const negativeDepthFixture = analyzeCssBracesAndNesting(
    "fixture-negative.css",
    `
      .kb-ok { padding: 0; }
      }
      .kb-after { margin: 0; }
    `,
  );
  assert.equal(negativeDepthFixture.minDepth, -1);
  assert.ok(
    negativeDepthFixture.errors.some((e) => e.includes("negative CSS brace depth")),
    "Must flag unmatched closing brace dropping depth below 0",
  );
});
