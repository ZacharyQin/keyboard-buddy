import assert from "node:assert/strict";
import test from "node:test";

import { inspectOskDomRows } from "../src/appearance/dom-stamper.ts";
import { OskSafetyFuse } from "../src/osk-core/safety-contract.ts";
import {
  canNavigateExternalWebHost,
  clearRecentFrontendErrorsForTests,
  collectFrontendDiagnosticProbe,
  computeRescueScrollTop,
  detectDeckyVersion,
  executeHonestOtaInstallFlow,
  getRecentFrontendErrors,
  installPluginScopedErrorCollector,
  isPluginScopedErrorEvent,
  openExternalWebHost,
  recordFrontendError,
  resolveActiveShareUrl,
  sliceCodepoints,
  summarizePluginError,
} from "../src/diagnosticsProbe.ts";
import { en } from "../src/locales/en.ts";
import { zhCn } from "../src/locales/zh-cn.ts";
import { kbCoreStyles, kbLayoutUtilityStyles } from "../src/styles/index.ts";

test("H-04 Plugin-scoped error collector enforces strict topmost-frame attribution and emits zero-free-text structured error codes", () => {
  clearRecentFrontendErrorsForTests();

  // 1) Third-party plugin error mentioning keyboard-buddy & VoiceController in Error.stack message line -> REJECTED
  assert.equal(
    isPluginScopedErrorEvent({
      filename: "https://steamloopback.host/plugins/other-plugin/index.js",
      stack:
        "Error: conflict with keyboard-buddy VoiceController InputCoordinator\n" +
        "    at OtherPlugin.init (https://steamloopback.host/plugins/other-plugin/index.js:12:4)",
    }),
    false,
  );

  // 2) Third-party script containing generic class name `VoiceController` or `InputCoordinator` -> REJECTED
  assert.equal(
    isPluginScopedErrorEvent({
      filename: "https://steamloopback.host/library.js",
      stack:
        "TypeError: bad state\n" +
        "    at VoiceController.start (https://steamloopback.host/library.js:99:2)",
    }),
    false,
  );

  // 3) Fault originates in third-party plugin at top frame, even though Keyboard Buddy appears lower in stack -> REJECTED
  assert.equal(
    isPluginScopedErrorEvent({
      filename: "",
      stack:
        "TypeError: hook crashed\n" +
        "    at BadPlugin.patchedDispatch (http://127.0.0.1:1337/plugins/bad-plugin/index.js:5:1)\n" +
        "    at InputCoordinator.run (http://127.0.0.1:1337/plugins/keyboard-buddy/dist/index.js:90:3)",
    }),
    false,
  );

  // 4) Another plugin whose folder name merely contains `keyboard-buddy` substring -> REJECTED
  assert.equal(
    isPluginScopedErrorEvent({
      filename: "http://127.0.0.1:1337/plugins/keyboard-buddy-helper/index.js",
      stack:
        "Error: oops\n    at helper (http://127.0.0.1:1337/plugins/keyboard-buddy-helper/index.js:1:1)",
    }),
    false,
  );

  // 5) Steam Store webview -> REJECTED
  assert.equal(
    isPluginScopedErrorEvent({
      filename: "https://store.steampowered.com/app/12345",
      stack: "TypeError: store script error\n    at https://store.steampowered.com/public/javascript/main.js:1:1",
    }),
    false,
  );
  assert.equal(isPluginScopedErrorEvent({ filename: "", stack: "", message: "Script error." }), false);

  // 6) Genuine Keyboard Buddy bundle error (URL-encoded or kebab-case) -> ACCEPTED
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

  // Cross-plugin error mentioning keyboard-buddy in message MUST NOT be collected
  listeners.get("error")({
    filename: "http://127.0.0.1:1337/plugins/css-loader/index.js",
    message: "keyboard-buddy theme conflict",
    error: {
      name: "Error",
      message: "keyboard-buddy theme conflict",
      stack: "Error: keyboard-buddy theme conflict\n    at /plugins/css-loader/index.js:9:1",
    },
  });
  assert.equal(getRecentFrontendErrors().length, 0);

  // Genuine Keyboard Buddy error containing private free-text user input / phrases / tokens:
  // ONLY structured `[KB_ERR] <Category>:<Code> (<Frame>)` is recorded — ZERO raw message text leaks!
  const privateUserTextError = new Error(
    "Commit failed for user phrase 我的私密银行卡密码是88481234 API Key: sk-secret-xyz " + "🚀".repeat(190),
  );
  privateUserTextError.stack =
    `Error: ${privateUserTextError.message}\n` +
    "    at InputCoordinator.commit (/plugins/keyboard-buddy/index.js:88:3)";
  listeners.get("error")({
    filename: "http://127.0.0.1:1337/plugins/keyboard-buddy/index.js",
    message: privateUserTextError.message,
    error: privateUserTextError,
  });

  const captured = getRecentFrontendErrors();
  assert.equal(captured.length, 1);
  assert.equal(captured[0].source, "window.error");
  assert.equal(captured[0].message, "[KB_ERR] Error:RUNTIME_FAULT (InputCoordinator.commit@88:3)");
  assert.equal(captured[0].message.includes("我的私密"), false);
  assert.equal(captured[0].message.includes("88481234"), false);
  assert.equal(captured[0].message.includes("sk-secret"), false);
  assert.equal(captured[0].message.isWellFormed(), true);

  // Machine error codes classify deterministically without copying free text
  assert.match(
    summarizePluginError("storage.install", new Error("ENOSPC: insufficient disk space for voice")).message,
    /^\[KB_ERR\] Error:ENOSPC/,
  );
  assert.match(
    summarizePluginError("updater.check", new TypeError("Manifest HTTP 502 from mirror")).message,
    /^\[KB_ERR\] TypeError:HTTP_502/,
  );

  // Unhandled rejection from Keyboard Buddy top frame -> captured structurally
  listeners.get("unhandledrejection")({
    reason: {
      name: "TimeoutError",
      message: "Socket timed out while user typed 张三李四",
      stack:
        "TimeoutError: Socket timed out while user typed 张三李四\n" +
        "    at InputCoordinator.decode (/plugins/keyboard-buddy/index.js:55:2)",
    },
  });
  const captured2 = getRecentFrontendErrors();
  assert.equal(captured2.length, 2);
  assert.equal(captured2[1].message, "[KB_ERR] TimeoutError:TIMEOUT (InputCoordinator.decode@55:2)");
  assert.equal(captured2[1].message.includes("张三李四"), false);

  cleanup();
  assert.equal(listeners.size, 0);
  clearRecentFrontendErrorsForTests();
});

test("M-06 inspectOskDomRows matches real Row_0..Row_4 recognition and H-04 SafetyFuse codepoint truncation preserves UTF-16 pairs", () => {
  function makeChild(classes, attrs = {}) {
    const classSet = new Set(classes);
    const attrMap = new Map(Object.entries(attrs));
    return {
      nodeType: 1,
      classList: { contains: (c) => classSet.has(c) },
      hasAttribute: (k) => attrMap.has(k),
    };
  }

  // Real SteamOS OSK panel structure: injected underlay + Row_IME + Row_0..Row_4
  const fullPanel = {
    children: [
      makeChild(["kb-osk-underlay-stack"], { "data-kb-injected": "underlay" }),
      makeChild(["Row_IME"]),
      makeChild(["Row_0"]),
      makeChild(["Row_1"]),
      makeChild(["Row_2"]),
      makeChild(["Row_3"]),
      makeChild(["Row_4"]),
    ],
  };
  assert.deepEqual(inspectOskDomRows(fullPanel), {
    rowCount: 5,
    standardRowsFound: true,
  });

  // Panel missing Row_1 (e.g. incomplete/custom non-standard container) -> standardRowsFound === false
  const nonStandardPanel = {
    children: [makeChild(["Row_0"]), makeChild(["Row_4"])],
  };
  assert.deepEqual(inspectOskDomRows(nonStandardPanel), {
    rowCount: 2,
    standardRowsFound: false,
  });

  // SafetyFuse reason with emoji at boundary 119..121 MUST NOT leave a broken UTF-16 surrogate
  const fuse = new OskSafetyFuse();
  const emojiReason = "a".repeat(119) + "🧩🚀🔥";
  fuse.trip(emojiReason);
  const safeReason = sliceCodepoints(fuse.reason(), 120);
  assert.equal(Array.from(safeReason).length, 120);
  assert.equal(safeReason.endsWith("🧩"), true);
  assert.equal(safeReason.isWellFormed(), true);

  const fakeHost = {
    DeckyPluginLoader: { version: "v3.1.6-rc1" },
    DeckyBackend: { call: async () => ({}) },
  };
  assert.equal(detectDeckyVersion(fakeHost), "v3.1.6-rc1");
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
      safetyFuse: { tripped: true, reason: Array.from(fuse.reason()).slice(0, 120).join("") },
    }),
  });
  assert.equal(probe.oskRowCount, 5);
  assert.equal(probe.oskStandardRowsFound, true);
  assert.equal(probe.safetyFuse.reason.isWellFormed(), true);
});

test("H-05 Non-root OTA separates zipVerified/zipSaved/handoffStarted/hostAccepted and never fakes manual_zip_staged on save failure", async () => {
  let directInstallCalls = 0;
  const forbiddenInstallDirect = async () => {
    directInstallCalls += 1;
    throw new Error("EACCES: permission denied on /home/deck/homebrew/plugins");
  };

  // Case 1: No native installer + ZIP saved cleanly -> passes startHandoff=false & returns manual_zip_staged
  const prepareArgs = [];
  const resSaved = await executeHonestOtaInstallFlow({
    canDirectInstall: false,
    fallbackReleaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/latest",
    installer: null,
    prepareNative: async (startHandoff) => {
      prepareArgs.push(startHandoff);
      return {
        ok: true,
        zipVerified: true,
        zipSaved: true,
        handoffStarted: false,
        version: "0.2.0",
        sha256: "a".repeat(64),
        size: 102400,
        source: "jsdelivr",
        localZipDisplayPath: "~/Downloads/keyboard-buddy-0.2.0.zip",
        releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
      };
    },
    installDirect: forbiddenInstallDirect,
    refreshStatus: async () => ({ ok: true }),
  });
  assert.equal(directInstallCalls, 0);
  assert.deepEqual(prepareArgs, [false], "Must pass startHandoff=false when host lacks native installer");
  assert.deepEqual(resSaved, {
    kind: "manual_zip_staged",
    version: "0.2.0",
    localZipDisplayPath: "~/Downloads/keyboard-buddy-0.2.0.zip",
    releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
  });

  // Case 2 (H-05 Core Bug): No native installer + ZIP verified, BUT saving to ~/Downloads failed (empty path!)
  // MUST return manual_zip_save_failed, NEVER manual_zip_staged!
  const resSaveFailed = await executeHonestOtaInstallFlow({
    canDirectInstall: false,
    fallbackReleaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/latest",
    installer: null,
    prepareNative: async (startHandoff) => {
      assert.equal(startHandoff, false);
      return {
        ok: true,
        zipVerified: true,
        zipSaved: false,
        handoffStarted: false,
        version: "0.2.0",
        sha256: "a".repeat(64),
        size: 102400,
        source: "jsdelivr",
        localZipDisplayPath: "",
        localZipSaveError: "EACCES: ~/Downloads is read-only",
        releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
      };
    },
    installDirect: forbiddenInstallDirect,
    refreshStatus: async () => ({ ok: true }),
  });
  assert.equal(directInstallCalls, 0);
  assert.deepEqual(resSaveFailed, {
    kind: "manual_zip_save_failed",
    version: "0.2.0",
    error: "EACCES: ~/Downloads is read-only",
    releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
  });

  // Case 3 (H-05): Native installer resolves Promise with `false` or `{ ok: false, error: "..." }`
  // MUST treat as host rejection instead of fake `native_handed_off`!
  const fallbackErrors = [];
  const resNativeReturnedFalse = await executeHonestOtaInstallFlow({
    canDirectInstall: false,
    installer: async () => ({ ok: false, error: "User declined Decky install dialog" }),
    prepareNative: async (startHandoff) => {
      assert.equal(startHandoff, true);
      return {
        ok: true,
        zipVerified: true,
        zipSaved: false,
        handoffStarted: true,
        url: "http://127.0.0.1:41234/kb-update/abc/keyboard-buddy-0.2.0.zip",
        name: "Keyboard Buddy",
        version: "0.2.0",
        sha256: "b".repeat(64),
        size: 102400,
        source: "jsdelivr",
        localZipDisplayPath: "",
        localZipSaveError: "Downloads unavailable",
        releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
      };
    },
    installDirect: forbiddenInstallDirect,
    refreshStatus: async () => ({ ok: true }),
    onError: (src) => fallbackErrors.push(src),
  });
  assert.equal(directInstallCalls, 0);
  assert.deepEqual(fallbackErrors, ["updater.deckyFallback"]);
  assert.equal(resNativeReturnedFalse.kind, "manual_zip_save_failed");
  assert.equal(resNativeReturnedFalse.error, "Downloads unavailable");

  // Case 4: Native installer returns `{ ok: true }` -> accepted -> `native_handed_off`
  const resNativeAccepted = await executeHonestOtaInstallFlow({
    canDirectInstall: false,
    installer: async () => ({ ok: true }),
    prepareNative: async () => ({
      ok: true,
      zipVerified: true,
      zipSaved: true,
      handoffStarted: true,
      url: "http://127.0.0.1:41234/kb-update/abc/keyboard-buddy-0.2.0.zip",
      name: "Keyboard Buddy",
      version: "0.2.0",
      sha256: "c".repeat(64),
      size: 102400,
      source: "jsdelivr",
      localZipDisplayPath: "~/Downloads/keyboard-buddy-0.2.0.zip",
    }),
    installDirect: forbiddenInstallDirect,
    refreshStatus: async () => ({ ok: true, currentVersion: "0.1.0", updateAvailable: true }),
  });
  assert.equal(resNativeAccepted.kind, "native_handed_off");
});

test("Multi-NIC candidate URL switching (hiding URL while stopping), calibrated privacy copy, and 52,162-byte core CSS invariant", () => {
  assert.equal(kbCoreStyles.length, 52162);
  assert.match(kbLayoutUtilityStyles, /\.kb-fullpage\s+\.kb-content\.kb-rescue-kb-lift/);
  assert.match(kbLayoutUtilityStyles, /padding-bottom:\s*340px\s*!important/);

  const share = {
    ok: true,
    active: true,
    stopping: false,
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
  assert.equal(resolveActiveShareUrl({ ...share, stopping: true }, "100.64.0.99"), "");
  assert.equal(resolveActiveShareUrl({ ...share, active: false }, "100.64.0.99"), "");

  // Calibrated privacy disclosure includes appearance/storage metrics and avoids false "绝不包含" over-claims
  assert.ok(en.diagPrivacyHint.includes("appearance & layout state"));
  assert.ok(en.diagPrivacyHint.includes("storage usage metrics"));
  assert.ok(en.diagPrivacyHint.includes("redacted plugin error summaries"));
  assert.ok(zhCn.diagPrivacyHint.includes("外观与布局状态"));
  assert.ok(zhCn.diagPrivacyHint.includes("存储占用指标"));
  assert.ok(zhCn.diagPrivacyHint.includes("脱敏后的插件异常摘要"));
  assert.equal(zhCn.diagPrivacyHint.includes("绝不包含"), false);

  const opened = [];
  const fakeNav = { NavigateToExternalWeb: (u) => opened.push(u) };
  assert.equal(canNavigateExternalWebHost(fakeNav), true);
  assert.equal(openExternalWebHost("https://github.com/ZacharyQin/keyboard-buddy/issues", fakeNav), true);
  assert.equal(computeRescueScrollTop(120, 410, 80, 18), 432);
});
