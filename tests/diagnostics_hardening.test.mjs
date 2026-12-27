import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  canNavigateExternalWebHost,
  clearRecentFrontendErrorsForTests,
  openExternalWebHost,
  collectFrontendDiagnosticProbe,
  computeRescueScrollTop,
  detectDeckyVersion,
  executeHonestOtaInstallFlow,
  getRecentFrontendErrors,
  installPluginScopedErrorCollector,
  isPluginScopedErrorEvent,
  recordFrontendError,
  resolveActiveShareUrl,
} from "../src/diagnosticsProbe.ts";
import { en } from "../src/locales/en.ts";
import { zhCn } from "../src/locales/zh-cn.ts";
import { kbCoreStyles, kbLayoutUtilityStyles } from "../src/styles/index.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Plugin-scoped error collector captures only Keyboard Buddy errors and drops 3P plugins & Steam Store webviews", () => {
  clearRecentFrontendErrorsForTests();

  assert.equal(
    isPluginScopedErrorEvent({
      filename: "https://steamloopback.host/plugins/other-plugin/index.js",
      stack: "Error: boom\n    at https://steamloopback.host/plugins/other-plugin/index.js:12:4",
    }),
    false,
  );
  assert.equal(
    isPluginScopedErrorEvent({
      filename: "https://store.steampowered.com/app/12345",
      stack: "TypeError: store script error at https://store.steampowered.com/public/javascript/main.js:1:1",
    }),
    false,
  );
  assert.equal(isPluginScopedErrorEvent({ filename: "", stack: "", message: "Script error." }), false);

  assert.equal(
    isPluginScopedErrorEvent({
      filename: "http://127.0.0.1:1337/plugins/Keyboard%20Buddy/dist/index.js",
      stack: "Error: vkm missing\n    at OskAppearanceController.reconcileAll (index.js:420:11)",
    }),
    true,
  );

  const listeners = new Map();
  const fakeWindow = {
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type);
    },
  };

  const cleanup = installPluginScopedErrorCollector(fakeWindow);
  // 1) Third-party plugin error -> MUST be ignored
  listeners.get("error")({
    filename: "http://127.0.0.1:1337/plugins/css-loader/index.js",
    message: "CSS loader failure",
    error: { message: "CSS loader failure", stack: "at /plugins/css-loader/index.js:9:1" },
  });
  assert.equal(getRecentFrontendErrors().length, 0);

  // 2) Keyboard Buddy plugin error + multi-byte emoji/CJK message -> captured with safe codepoint slice
  const multiByteMsg = "插件异常 " + "🚀".repeat(190);
  listeners.get("error")({
    filename: "http://127.0.0.1:1337/plugins/keyboard-buddy/index.js",
    message: multiByteMsg,
    error: { message: multiByteMsg, stack: "at /plugins/keyboard-buddy/index.js:88:3" },
  });
  const captured = getRecentFrontendErrors();
  assert.equal(captured.length, 1);
  assert.equal(captured[0].source, "window.error");
  // Codepoint-safe truncation never leaves lone UTF-16 surrogates
  assert.equal(captured[0].message.isWellFormed(), true);
  assert.ok(Array.from(captured[0].message).length <= 180);

  // 3) Unhandled rejection from Steam Store -> ignored; from Keyboard Buddy -> captured
  listeners.get("unhandledrejection")({
    reason: { message: "store fetch failed", stack: "at https://store.steampowered.com/ checkout.js:1:1" },
  });
  assert.equal(getRecentFrontendErrors().length, 1);

  listeners.get("unhandledrejection")({
    reason: { message: "rpc timeout", stack: "at InputCoordinator.decode (/plugins/keyboard-buddy/index.js:55:2)" },
  });
  assert.equal(getRecentFrontendErrors().length, 2);

  cleanup();
  assert.equal(listeners.size, 0);
  clearRecentFrontendErrorsForTests();
});

test("collectFrontendDiagnosticProbe reports whitelisted SteamUI/OSK/SafetyFuse/Trigger stats without leaking page content", () => {
  const fakeHost = {
    DeckyPluginLoader: { version: "v3.1.6-rc1" },
    DeckyBackend: { call: async () => ({}) },
  };
  assert.equal(detectDeckyVersion(fakeHost), "v3.1.6-rc1");
  assert.equal(detectDeckyVersion({}), "unknown");

  const probe = collectFrontendDiagnosticProbe({
    hostGlobal: fakeHost,
    getAppearanceSnapshot: () => ({
      steamUiWindowCount: 2,
      vkmReachable: true,
      vkmShowing: true,
      oskDomPresent: true,
      oskStandardRowsFound: true,
      oskRowCount: 5,
      passiveFocusContract: { tested: true, ok: true, missing: [] },
      trackpadPipelineContract: { tested: true, ok: false, missing: ["m_AnalogCallbacks.Dispatch"] },
      safetyFuse: { tripped: true, reason: "reconcile guard tripped" },
    }),
    getSwipeSnapshot: () => ({
      watcherActive: true,
      knownOskBindings: 1,
      activeSwipeBindings: 1,
    }),
    getSoftTriggerStats: () => ({
      listenerCount: 2,
      activeLeaseCount: 1,
    }),
  });

  assert.deepEqual(probe, {
    deckyVersion: "v3.1.6-rc1",
    steamUiWindowCount: 2,
    vkmReachable: true,
    vkmShowing: true,
    oskDomPresent: true,
    oskStandardRowsFound: true,
    oskRowCount: 5,
    passiveFocusContract: { tested: true, ok: true, missing: [] },
    trackpadPipelineContract: { tested: true, ok: false, missing: ["m_AnalogCallbacks.Dispatch"] },
    safetyFuse: { tripped: true, reason: "reconcile guard tripped" },
    softTriggerListeners: 2,
    softTriggerActiveLeases: 1,
    activeSwipeBindings: 1,
    knownOskBindings: 1,
    nativeInstallerAvailable: true,
  });
});

test("H04 Non-root OTA executeHonestOtaInstallFlow NEVER falls into EACCES direct install when canDirectInstall is false", async () => {
  let directInstallCalls = 0;
  const forbiddenInstallDirect = async () => {
    directInstallCalls += 1;
    throw new Error("EACCES: permission denied on /home/deck/homebrew/plugins");
  };

  // Case 1: Host lacks DeckyBackend.call AND canDirectInstall === false -> stages verified ZIP & shows manual guide
  const resNoNative = await executeHonestOtaInstallFlow({
    canDirectInstall: false,
    fallbackReleaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/latest",
    installer: null,
    prepareNative: async () => ({
      ok: true,
      url: "http://127.0.0.1:41234/kb-update/abc/keyboard-buddy-0.2.0.zip",
      name: "Keyboard Buddy",
      version: "0.2.0",
      sha256: "a".repeat(64),
      size: 102400,
      source: "jsdelivr",
      ttlSeconds: 180,
      localZipDisplayPath: "~/Downloads/keyboard-buddy-0.2.0.zip",
      releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
    }),
    installDirect: forbiddenInstallDirect,
    refreshStatus: async () => ({ ok: true }),
  });
  assert.equal(directInstallCalls, 0, "Must NEVER call installDirect when canDirectInstall === false");
  assert.deepEqual(resNoNative, {
    kind: "manual_zip_staged",
    version: "0.2.0",
    localZipDisplayPath: "~/Downloads/keyboard-buddy-0.2.0.zip",
    releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
  });

  // Case 2: DeckyBackend.call exists but rejects -> still NEVER calls installDirect when canDirectInstall === false!
  const errors = [];
  const resNativeThrows = await executeHonestOtaInstallFlow({
    canDirectInstall: false,
    installer: async () => {
      throw new Error("utilities/install_plugin unsupported");
    },
    prepareNative: async () => ({
      ok: true,
      url: "http://127.0.0.1:41234/kb-update/abc/keyboard-buddy-0.2.0.zip",
      name: "Keyboard Buddy",
      version: "0.2.0",
      sha256: "b".repeat(64),
      size: 102400,
      source: "jsdelivr",
      ttlSeconds: 180,
      localZipDisplayPath: "~/Downloads/keyboard-buddy-0.2.0.zip",
      releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
    }),
    installDirect: forbiddenInstallDirect,
    refreshStatus: async () => ({ ok: true }),
    onError: (src) => errors.push(src),
  });
  assert.equal(directInstallCalls, 0);
  assert.deepEqual(errors, ["updater.deckyFallback"]);
  assert.equal(resNativeThrows.kind, "manual_zip_staged");

  // Case 3: DeckyBackend.call succeeds -> hands off verified package to Decky native installer
  const installerCalls = [];
  const resNativeOk = await executeHonestOtaInstallFlow({
    canDirectInstall: false,
    installer: async (...args) => {
      installerCalls.push(args);
    },
    prepareNative: async () => ({
      ok: true,
      url: "http://127.0.0.1:41234/kb-update/abc/keyboard-buddy-0.2.0.zip",
      name: "Keyboard Buddy",
      version: "0.2.0",
      sha256: "c".repeat(64),
      size: 102400,
      source: "jsdelivr",
      ttlSeconds: 180,
    }),
    installDirect: forbiddenInstallDirect,
    refreshStatus: async () => ({ ok: true, currentVersion: "0.1.0", updateAvailable: true }),
  });
  assert.equal(directInstallCalls, 0);
  assert.equal(installerCalls.length, 1);
  assert.equal(installerCalls[0][0], "utilities/install_plugin");
  assert.equal(resNativeOk.kind, "native_handed_off");

  // Case 4: User-writable dev plugin directory (canDirectInstall === true) without native installer -> allowed direct install
  let writableDirectCalls = 0;
  const resWritableDirect = await executeHonestOtaInstallFlow({
    canDirectInstall: true,
    installer: null,
    prepareNative: async () => ({ ok: false, url: "", name: "", version: "", sha256: "", size: 0, source: "", ttlSeconds: 0 }),
    installDirect: async () => {
      writableDirectCalls += 1;
      return { ok: true, currentVersion: "0.1.0", installedVersion: "0.2.0", restartRequired: true };
    },
    refreshStatus: async () => ({ ok: true }),
  });
  assert.equal(writableDirectCalls, 1);
  assert.equal(resWritableDirect.kind, "direct_installed");
});

test("Multi-NIC candidate URL switching, Mirror Rescue OSK runway lift, and 52,162-byte core CSS invariant", () => {
  assert.equal(kbCoreStyles.length, 52162);
  assert.match(kbLayoutUtilityStyles, /\.kb-fullpage\s+\.kb-content\.kb-rescue-kb-lift/);
  assert.match(kbLayoutUtilityStyles, /padding-bottom:\s*340px\s*!important/);

  const share = {
    ok: true,
    active: true,
    lanIp: "192.168.1.42",
    url: "http://192.168.1.42:39111/kb-diag/tok123",
    port: 39111,
    fileName: "keyboard-buddy-diag-1.json",
    remainingSeconds: 590,
    candidates: [
      {
        iface: "wlan0",
        ip: "192.168.1.42",
        score: 103,
        kind: "wifi",
        url: "http://192.168.1.42:39111/kb-diag/tok123",
      },
      {
        iface: "tailscale0",
        ip: "100.64.0.99",
        score: 20,
        kind: "vpn",
        url: "http://100.64.0.99:39111/kb-diag/tok123",
      },
    ],
  };
  assert.equal(resolveActiveShareUrl(share, null), "http://192.168.1.42:39111/kb-diag/tok123");
  assert.equal(resolveActiveShareUrl(share, "100.64.0.99"), "http://100.64.0.99:39111/kb-diag/tok123");
  assert.equal(resolveActiveShareUrl({ ...share, active: false }, "100.64.0.99"), "");

  // External web navigation & plain-text fallback
  const opened = [];
  const fakeNav = { NavigateToExternalWeb: (u) => opened.push(u) };
  assert.equal(canNavigateExternalWebHost(fakeNav), true);
  assert.equal(canNavigateExternalWebHost({}), false);
  assert.equal(openExternalWebHost("https://github.com/ZacharyQin/keyboard-buddy/issues", fakeNav), true);
  assert.deepEqual(opened, ["https://github.com/ZacharyQin/keyboard-buddy/issues"]);
  assert.equal(openExternalWebHost("javascript:alert(1)", fakeNav), false);
  assert.equal(openExternalWebHost("https://github.com/ZacharyQin/keyboard-buddy/issues", {}), false);

  // Mirror Rescue lift target calculation
  assert.equal(computeRescueScrollTop(120, 410, 80, 18), 432);
  assert.equal(computeRescueScrollTop(0, 10, 80, 18), 0);

  // Verify privacy copy update & new storage categories exist in both locales
  assert.ok(en.diagPrivacyHint.includes("redacted plugin error summaries"));
  assert.ok(zhCn.diagPrivacyHint.includes("脱敏后的插件异常摘要"));
  assert.ok(en.storageCatIbus && zhCn.storageCatIbus);
  assert.ok(en.storageCatWallpapers && zhCn.storageCatWallpapers);

  // Verify DiagnosticsPanel unmount stop & locale refresh + LicensesPage rescue runway hooks
  const maintSrc = fs.readFileSync(path.join(rootDir, "src/pages/MaintenancePanels.tsx"), "utf8");
  const licSrc = fs.readFileSync(path.join(rootDir, "src/pages/LicensesPage.tsx"), "utf8");
  const navSrc = fs.readFileSync(path.join(rootDir, "src/navigation.ts"), "utf8");
  const probeSrc = fs.readFileSync(path.join(rootDir, "src/diagnosticsProbe.ts"), "utf8");

  assert.match(maintSrc, /if\s*\(shareActiveRef\.current\)\s*\{[\s\S]*?stopDiagnosticShare\(\)/);
  assert.match(maintSrc, /if\s*\(!stopped\.ok\)\s*\{[\s\S]*?diagStopFailedFmt/);
  assert.match(licSrc, /data-kb-mirror-rescue="1"/);
  assert.match(licSrc, /visualViewport\?\.addEventListener\("resize"/);
  assert.match(navSrc, /openExternalWebHost/);
  assert.match(probeSrc, /NavigateToExternalWeb/);
});
