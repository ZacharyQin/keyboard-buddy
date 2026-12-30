import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@decky/api" || specifier === "@decky/ui") {
      return { shortCircuit: true, url: `data:text/javascript,export const callable = () => async () => ({}); export const addEventListener = () => () => {}; export const removeEventListener = () => {}; export const toaster = { toast() {} };` };
    }
    if (
      specifier.startsWith(".") &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".tsx") &&
      !specifier.endsWith(".js") &&
      !specifier.endsWith(".mjs")
    ) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        return nextResolve(`${specifier}.tsx`, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const { OskAppearanceController } = await import("../src/appearance/OskAppearanceController.ts");
import { inspectOskDomRows } from "../src/appearance/dom-stamper.ts";
import {
  OskSafetyFuse,
  validateStructuredSafetyFuseReason,
} from "../src/osk-core/safety-contract.ts";
import {
  canNavigateExternalWebHost,
  clearRecentFrontendErrorsForTests,
  collectFrontendDiagnosticProbe,
  computeAdaptiveRescueLiftPad,
  computeRescueScrollTop,
  detectDeckyVersion,
  executeHonestOtaInstallFlow,
  getRecentFrontendErrors,
  installPluginScopedErrorCollector,
  isPluginScopedErrorEvent,
  isTrustedKeyboardBuddyScriptUrl,
  openExternalWebHost,
  resolveActiveShareUrl,
  sliceCodepoints,
  summarizePluginError,
} from "../src/diagnosticsProbe.ts";
import { en } from "../src/locales/en.ts";
import { zhCn } from "../src/locales/zh-cn.ts";
import { kbCoreStyles, kbLayoutUtilityStyles } from "../src/styles/index.ts";

test("B-04 & H-04 Plugin-scoped error collector enforces URL origin+bundle pathname and finite code/symbol whitelists", () => {
  clearRecentFrontendErrorsForTests();

  // B-04 URL validation: external host or query-string spoofing MUST be rejected!
  assert.equal(
    isTrustedKeyboardBuddyScriptUrl("https://evil.example.com/plugins/keyboard-buddy/dist/index.js:10:2"),
    false,
  );
  assert.equal(
    isTrustedKeyboardBuddyScriptUrl(
      "http://127.0.0.1:1337/plugins/other-plugin/index.js?ref=/plugins/keyboard-buddy/dist/index.js:10:2",
    ),
    false,
  );
  assert.equal(
    isTrustedKeyboardBuddyScriptUrl("http://127.0.0.1:1337/plugins/keyboard-buddy/untrusted-helper.js:10:2"),
    false,
  );
  assert.equal(
    isTrustedKeyboardBuddyScriptUrl("http://127.0.0.1:1337/plugins/keyboard-buddy/dist/index.js:10:2"),
    true,
  );
  assert.equal(
    isTrustedKeyboardBuddyScriptUrl("https://steamloopback.host/plugins/Keyboard%20Buddy/index.js:44:9"),
    true,
  );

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

  // 2) Third-party script containing generic class name `VoiceController` -> REJECTED
  assert.equal(
    isPluginScopedErrorEvent({
      filename: "https://steamloopback.host/library.js",
      stack:
        "TypeError: bad state\n" +
        "    at VoiceController.start (https://steamloopback.host/library.js:99:2)",
    }),
    false,
  );

  // 3) Fault originates in third-party plugin at top frame, even though Keyboard Buddy appears lower -> REJECTED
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

  // 5) Query-string spoofing on another plugin's script -> REJECTED
  assert.equal(
    isPluginScopedErrorEvent({
      filename: "http://127.0.0.1:1337/plugins/css-loader/index.js?target=/plugins/keyboard-buddy/index.js",
      stack:
        "Error: query spoof\n    at run (http://127.0.0.1:1337/plugins/css-loader/index.js?target=/plugins/keyboard-buddy/index.js:1:1)",
    }),
    false,
  );

  // 6) Genuine Keyboard Buddy bundle error -> ACCEPTED
  assert.equal(
    isPluginScopedErrorEvent({
      filename: "http://127.0.0.1:1337/plugins/Keyboard%20Buddy/dist/index.js",
      stack: "Error: vkm missing\n    at OskAppearanceController.reconcileAll (index.js:420:11)",
    }),
    true,
  );

  // B-04: Arbitrary custom `err.code` and arbitrary unwhitelisted function names MUST NOT pass through!
  const customCodeErr = Object.assign(new Error("user phrase 机密语音短语"), {
    code: "E_SECRET_TOKEN_9988",
    stack:
      "Error: user phrase 机密语音短语\n" +
      "    at SecretInternalHelper_1234 (http://127.0.0.1:1337/plugins/keyboard-buddy/index.js:77:9)",
  });
  const customSum = summarizePluginError("voice.transcribe", customCodeErr);
  assert.equal(customSum.source, "voice.transcribe");
  assert.equal(customSum.message, "[KB_ERR] Error:RUNTIME_FAULT (bundle@77:9)");
  assert.equal(customSum.message.includes("E_SECRET_TOKEN"), false);
  assert.equal(customSum.message.includes("SecretInternalHelper"), false);
  assert.equal(customSum.message.includes("机密语音短语"), false);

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

  assert.match(
    summarizePluginError("storage.install", new Error("ENOSPC: insufficient disk space for voice")).message,
    /^\[KB_ERR\] Error:ENOSPC/,
  );
  assert.match(
    summarizePluginError("updater.check", new TypeError("Manifest HTTP 502 from mirror")).message,
    /^\[KB_ERR\] TypeError:HTTP_502/,
  );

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

  cleanup();
  assert.equal(listeners.size, 0);
  clearRecentFrontendErrorsForTests();
});

test("B-04 & M-06 OskSafetyFuse.guard and real OskAppearanceController.reconcileAll never export raw err.message into safetyFuse.reason", () => {
  function makeChild(classes, attrs = {}) {
    const classSet = new Set(classes);
    const attrMap = new Map(Object.entries(attrs));
    return {
      nodeType: 1,
      classList: { contains: (c) => classSet.has(c) },
      hasAttribute: (k) => attrMap.has(k),
    };
  }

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

  const nonStandardPanel = {
    children: [makeChild(["Row_0"]), makeChild(["Row_4"])],
  };
  assert.deepEqual(inspectOskDomRows(nonStandardPanel), {
    rowCount: 2,
    standardRowsFound: false,
  });

  // 1) Real OskSafetyFuse.guard() catching an exception carrying user phrase + API key
  const fuse = new OskSafetyFuse();
  fuse.guard("forwardPadClick", () => {
    throw new TypeError("私人语音转写内容：我的密码是9527 sk-LIVE-SECRET-KEY");
  });
  assert.equal(fuse.isTripped(), true);
  // Local-only reason stays available in memory, while diagnosticReason() is strictly finite enum!
  assert.ok(fuse.reason().includes("forwardPadClick"));
  assert.equal(fuse.diagnosticReason(), "[KB_FUSE] forwardPadClick:TypeError:RUNTIME_FAULT");
  assert.equal(fuse.diagnosticReason().includes("私人语音"), false);
  assert.equal(fuse.diagnosticReason().includes("sk-LIVE"), false);

  // 2) Real OskAppearanceController.reconcileAll() throwing an exception carrying private user text!
  const ctrl = new OskAppearanceController();
  ctrl.discoverSteamWindows = () => {
    throw new RangeError("SteamUI crash while committing 绝密个人住址与短语内容");
  };
  ctrl.reconcileAll();
  const snap = ctrl.getDiagnosticSnapshot();
  assert.equal(snap.safetyFuse.tripped, true);
  assert.equal(snap.safetyFuse.reason, "[KB_FUSE] reconcileAll:RangeError:RUNTIME_FAULT");
  assert.equal(JSON.stringify(snap).includes("绝密个人住址"), false);

  // 3) Even if a caller feeds raw free text into collectFrontendDiagnosticProbe, validateStructuredSafetyFuseReason blocks it!
  const fakeHost = {
    DeckyPluginLoader: { version: "v3.1.6-rc1" },
    DeckyBackend: { call: async () => ({}) },
  };
  assert.equal(detectDeckyVersion(fakeHost), "v3.1.6-rc1");
  const probe = collectFrontendDiagnosticProbe({
    hostGlobal: fakeHost,
    getAppearanceSnapshot: () => ({
      ...snap,
      safetyFuse: { tripped: true, reason: "reconcileAll: 恶意自由文本尝试绕过" },
    }),
  });
  assert.equal(probe.safetyFuse.tripped, true);
  assert.equal(probe.safetyFuse.reason, "[KB_FUSE] guard:PluginError:RUNTIME_FAULT");
  assert.equal(validateStructuredSafetyFuseReason(false, "[KB_FUSE] reconcileAll:Error:RUNTIME_FAULT"), "");
  assert.equal(sliceCodepoints("a".repeat(119) + "🧩🚀🔥", 120).endsWith("🧩"), true);
  ctrl.dispose();
});

test("H-05 OTA full host-rejection matrix (canDirectInstall=true/false x false/{ok:false}/{success:false}/reject) guarantees 0 direct installs", async () => {
  const sampleHandoff = {
    ok: true,
    zipVerified: true,
    zipSaved: true,
    handoffStarted: true,
    url: "http://127.0.0.1:41234/kb-update/abc/keyboard-buddy-0.2.0.zip",
    name: "Keyboard Buddy",
    version: "0.2.0",
    sha256: "b".repeat(64),
    size: 102400,
    source: "jsdelivr",
    localZipDisplayPath: "~/Downloads/keyboard-buddy-0.2.0.zip",
    releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
  };

  const rejectionInstallers = [
    async () => false,
    async () => ({ ok: false, error: "User declined Decky install dialog" }),
    async () => ({ success: false, error: "Signature policy rejected by host" }),
    async () => {
      throw new Error("User cancelled native install prompt");
    },
  ];

  // Matrix: 2 (canDirectInstall=true/false) x 4 rejection modes = 8 combinations -> ALL must yield 0 installDirect calls!
  for (const canDirectInstall of [true, false]) {
    for (const rejectingInstaller of rejectionInstallers) {
      let directInstallCalls = 0;
      const errSources = [];
      const outcome = await executeHonestOtaInstallFlow({
        canDirectInstall,
        fallbackReleaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/latest",
        installer: rejectingInstaller,
        prepareNative: async (startHandoff) => {
          assert.equal(startHandoff, true);
          return sampleHandoff;
        },
        installDirect: async () => {
          directInstallCalls += 1;
          return { ok: true };
        },
        refreshStatus: async () => ({ ok: true }),
        onError: (src) => errSources.push(src),
      });
      assert.equal(
        directInstallCalls,
        0,
        `installDirect MUST NEVER be called when host/user rejects native install (canDirectInstall=${canDirectInstall})`,
      );
      assert.equal(outcome.kind, "host_rejected");
      assert.equal(outcome.releaseUrl, "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0");
      assert.deepEqual(errSources, ["updater.hostRejected"]);
    }
  }

  // When BOTH loopback handoff AND local ZIP save fail (with verified ZIP), preserve both errors AND Release URL!
  let directCallsOnDualFail = 0;
  const dualFail = await executeHonestOtaInstallFlow({
    canDirectInstall: false,
    fallbackReleaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/latest",
    installer: async () => ({ ok: true }),
    prepareNative: async () => ({
      ok: false,
      zipVerified: true,
      zipSaved: false,
      handoffStarted: false,
      version: "0.2.0",
      sha256: "d".repeat(64),
      size: 102400,
      source: "jsdelivr",
      localZipDisplayPath: "",
      localZipSaveError: "EACCES: ~/Downloads is read-only",
      error: "Core daemon IPC unreachable for loopback handoff",
      releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
    }),
    installDirect: async () => {
      directCallsOnDualFail += 1;
      return { ok: true };
    },
    refreshStatus: async () => ({ ok: true }),
  });
  assert.equal(directCallsOnDualFail, 0);
  assert.equal(dualFail.kind, "manual_zip_save_failed");
  assert.ok(dualFail.error.includes("EACCES: ~/Downloads is read-only"));
  assert.ok(dualFail.error.includes("Core daemon IPC unreachable"));
  assert.equal(dualFail.releaseUrl, "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0");

  // Direct install IS still used when host lacks native installer (`installer === null`) AND `canDirectInstall === true`
  let directCallsAllowed = 0;
  const directOk = await executeHonestOtaInstallFlow({
    canDirectInstall: true,
    installer: null,
    prepareNative: async () => {
      throw new Error("prepareNative must not run when installer is null and canDirectInstall is true");
    },
    installDirect: async () => {
      directCallsAllowed += 1;
      return { ok: true, currentVersion: "0.1.0", installedVersion: "0.2.0", restartRequired: true };
    },
    refreshStatus: async () => ({ ok: true }),
  });
  assert.equal(directCallsAllowed, 1);
  assert.equal(directOk.kind, "direct_installed");
});

test("Multi-NIC candidate URL switching, calibrated boolean API key privacy copy, rescue scroll math, and 52,162-byte core CSS invariant", () => {
  assert.equal(kbCoreStyles.length, 52162);
  assert.match(kbLayoutUtilityStyles, /\.kb-fullpage\s+\.kb-content\.kb-rescue-kb-lift/);
  assert.match(kbLayoutUtilityStyles, /padding-bottom:\s*var\(--kb-rescue-lift-pad,\s*0px\)\s*!important/);
  assert.doesNotMatch(kbLayoutUtilityStyles, /:has\(\[data-kb-mirror-rescue="1"\]\)/);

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

  // Calibrated privacy disclosure states local boolean API key verification without exporting key contents
  assert.ok(en.diagPrivacyHint.includes("appearance & layout state"));
  assert.ok(en.diagPrivacyHint.includes("storage usage metrics"));
  assert.ok(en.diagPrivacyHint.includes("boolean readiness"));
  assert.ok(en.diagPrivacyHint.includes("without ever exporting key contents"));
  assert.ok(zhCn.diagPrivacyHint.includes("外观与布局状态"));
  assert.ok(zhCn.diagPrivacyHint.includes("存储占用指标"));
  assert.ok(zhCn.diagPrivacyHint.includes("布尔就绪状态"));
  assert.ok(zhCn.diagPrivacyHint.includes("绝不导出密钥内容"));
  assert.equal(zhCn.diagPrivacyHint.includes("绝不包含"), false);

  const opened = [];
  const fakeNav = { NavigateToExternalWeb: (u) => opened.push(u) };
  assert.equal(canNavigateExternalWebHost(fakeNav), true);
  assert.equal(openExternalWebHost("https://github.com/ZacharyQin/keyboard-buddy/issues", fakeNav), true);
  assert.equal(computeRescueScrollTop(120, 410, 80, 18), 432);
  // Extra lift when tall card pushes focused <input> bottom below visible keyboard limit
  assert.equal(computeRescueScrollTop(0, 500, 48, 18, 760, 260, 16), 516);
  // Adaptive rescue padding: 0px when unfocused, 0px when natural content below already covers targetTop, exact bounded px when focused at bottom
  assert.equal(computeAdaptiveRescueLiftPad(516, 820, 620, false), 0);
  assert.equal(computeAdaptiveRescueLiftPad(180, 1400, 620, true), 0);
  assert.equal(computeAdaptiveRescueLiftPad(516, 820, 620, true), 332);
  assert.equal(computeAdaptiveRescueLiftPad(900, 820, 620, true), 340);
});
