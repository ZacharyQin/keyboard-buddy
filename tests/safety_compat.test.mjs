import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  getInstalledWrapperDepth,
  installSafeCallbackInterceptor,
  isSteamVkmShowing,
  OskSafetyFuse,
  probePassiveFocusContract,
  probeTrackpadPipelineContract,
} from "../src/osk-core/safety-contract.ts";
import { SoftTriggerArbitrator } from "../src/osk-core/index.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walkFiles(dir, extRegex) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name !== "__pycache__" && ent.name !== "node_modules" && ent.name !== "target") {
        out.push(...walkFiles(full, extRegex));
      }
    } else if (extRegex.test(ent.name)) {
      out.push(full);
    }
  }
  return out;
}

test("Gate 1 [Host Non-Bricking Static Audit]: zero Steam/OS system file writes, zero root flags, read-only hidraw, and zero raw .Dispatch monkey-patches", () => {
  const pluginJson = JSON.parse(fs.readFileSync(path.join(rootDir, "plugin.json"), "utf8"));
  assert.deepEqual(pluginJson.flags, [], "plugin.json flags must stay [] (never request root privileges)");

  const codeFiles = [
    ...walkFiles(path.join(rootDir, "src"), /\.(ts|tsx)$/),
    ...walkFiles(path.join(rootDir, "py_modules"), /\.py$/),
    ...walkFiles(path.join(rootDir, "ibus"), /\.py$/),
    ...walkFiles(path.join(rootDir, "backend-rs/src"), /\.rs$/),
    ...walkFiles(path.join(rootDir, "backend-rs/csrc"), /\.c$/),
    path.join(rootDir, "main.py"),
  ];

  const forbiddenHostMutationPatterns = [
    { re: /basicui_neptune\.vdf|controller_base/i, reason: "must never touch Steam controller_base VDF files" },
    { re: /\/local\/share\/Steam\/steamui\//, reason: "must never patch or write Steam steamui bundle files on disk" },
    { re: /HIDIOCSFEATURE|HIDIOCGFEATURE/, reason: "must never send HID feature reports that alter controller lizard-mode/calibration" },
    { re: /IsShowingVirtualKeyboard\?\.\(|IsVirtualKeyboardModal\?\.\(|KeyboardLocation\?\.\(/, reason: "SteamUI VKM getters are booleans/strings, not methods — calling getter?.() throws TypeError when false!" },
  ];

  for (const absPath of codeFiles) {
    const rel = path.relative(rootDir, absPath).replace(/\\/g, "/");
    const raw = fs.readFileSync(absPath, "utf8");
    const noDoc = rel.endsWith(".py") ? raw.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, "") : raw;
    const stripped = noDoc
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "")
      .replace(/#.*$/gm, "");

    for (const { re, reason } of forbiddenHostMutationPatterns) {
      assert.equal(re.test(stripped), false, `${rel} violated host safety rule (${reason})`);
    }

    if (rel.endsWith(".py") && (stripped.includes("/dev/hidraw") || stripped.includes("class/hidraw"))) {
      assert.equal(
        stripped.includes("os.O_RDONLY"),
        true,
        `${rel} touches hidraw without explicit os.O_RDONLY`,
      );
      assert.equal(
        /open\s*\([^)]*hidraw[^)]*["'][wa+]/.test(stripped),
        false,
        `${rel} must never open hardware /dev/hidraw nodes with write flags`,
      );
    }

    
    if (rel.endsWith(".rs") && (stripped.includes("/dev/hidraw") || stripped.includes("class/hidraw"))) {
      assert.equal(
        stripped.includes("O_RDONLY"),
        true,
        `${rel} touches hidraw without explicit O_RDONLY`,
      );
      assert.equal(
        /O_WRONLY|O_RDWR/.test(stripped),
        false,
        `${rel} must never open hardware /dev/hidraw nodes with write flags`,
      );
    }

    if (rel.startsWith("src/") && rel !== "src/osk-core/safety-contract.ts") {
      assert.equal(
        /\.Dispatch\s*=(?!=)/.test(stripped),
        false,
        `${rel} must use installSafeCallbackInterceptor instead of raw .Dispatch = assignment`,
      );
    }
  }

  const oskCtrl = fs.readFileSync(path.join(rootDir, "src/appearance/OskAppearanceController.ts"), "utf8");
  const probeIdx = oskCtrl.indexOf("probePassiveFocusContract(");
  const disableNavIdx = oskCtrl.indexOf("navTree.SetIsEnabled?.(false)");
  assert.ok(probeIdx > 0 && disableNavIdx > probeIdx, "NavTree.SetIsEnabled(false) must be gated behind probePassiveFocusContract");
});

test("Gate 2 [Exhaustive 2^6 SteamOS API Breakage Model Check]: KeyboardAlwaysOperable holds across all 64 partial-API breakage subsets", () => {
  for (let mask = 0; mask < 64; mask++) {
    const hasDiv = Boolean(mask & 1);
    const hasHandleClick = Boolean(mask & 2);
    const hasTypeKey = Boolean(mask & 4);
    const hasBtnDown = Boolean(mask & 8);
    const hasBtnUp = Boolean(mask & 16);
    const hasNavSetEnabled = Boolean(mask & 32);

    let navEnabled = true;
    const navTree = hasNavSetEnabled
      ? {
          SetIsEnabled(v) {
            navEnabled = Boolean(v);
          },
        }
      : {};

    const kbNode = {
      m_keyboardDiv: hasDiv ? { nodeType: 1 } : null,
      HandleTrackpadClick: hasHandleClick ? () => {} : undefined,
      TypeKey: hasTypeKey ? () => {} : undefined,
      m_trackpadInput: {
        RegisterForGamepadButtonDown: hasBtnDown ? () => ({ Unregister() {} }) : undefined,
        RegisterForGamepadButtonUp: hasBtnUp ? () => ({ Unregister() {} }) : undefined,
      },
    };

    const fuse = new OskSafetyFuse();
    const probe = probePassiveFocusContract(kbNode, navTree);
    const effectivePassive = Boolean(probe.ok && !fuse.isTripped());

    let bridgeActive = false;
    if (effectivePassive) {
      navTree.SetIsEnabled(false);
      bridgeActive = true;
    } else {
      navTree.SetIsEnabled?.(true);
    }

    const navDisabled = !navEnabled;
    const operable = !navDisabled || (bridgeActive && !fuse.isTripped());
    assert.equal(
      operable,
      true,
      `KeyboardAlwaysOperable violated for API mask ${mask.toString(2).padStart(6, "0")}: navDisabled=${navDisabled}, bridgeActive=${bridgeActive}`,
    );

    if (!hasDiv || !hasHandleClick || !hasTypeKey || !hasBtnDown || !hasBtnUp || !hasNavSetEnabled) {
      assert.equal(navDisabled, false, `NavTree must stay enabled under partial API breakage mask=${mask}`);
    } else {
      assert.equal(bridgeActive, true, "Full intact contract must allow passive bridge activation");
    }
  }
});

test("Gate 3 [Cross-Plugin Coexistence & Single-Layer Idempotence]: repeated reconciles stay depth<=1 and out-of-order unload never amputates 3P plugins", () => {
  const events = [];
  const nativeDispatch = function (tag) {
    events.push(`native:${tag}`);
    return `ok:${tag}`;
  };
  const cbList = { Dispatch: nativeDispatch };

  let handle;
  for (let i = 0; i < 5; i++) {
    handle = installSafeCallbackInterceptor(cbList, (orig, args) => {
      events.push(`kb:${args[0]}`);
      return orig.apply(cbList, args);
    });
    assert.equal(getInstalledWrapperDepth(cbList), 1, "wrapper depth must never exceed 1");
  }

  cbList.Dispatch("a");
  assert.deepEqual(events, ["kb:a", "native:a"]);
  events.length = 0;

  const prevTop = cbList.Dispatch;
  const thirdPartyWrapper = function (...args) {
    events.push(`3p:${args[0]}`);
    return prevTop.apply(this, args);
  };
  cbList.Dispatch = thirdPartyWrapper;

  cbList.Dispatch("b");
  assert.deepEqual(events, ["3p:b", "kb:b", "native:b"]);
  events.length = 0;

  handle.uninstall();
  assert.equal(cbList.Dispatch, thirdPartyWrapper, "CrossPluginChainIntact: 3P plugin wrapper must not be clobbered");
  assert.equal(handle.isBypassedUnderExternal(), true);

  cbList.Dispatch("c");
  assert.deepEqual(events, ["3p:c", "native:c"], "KB must become pure 0-overhead pass-through while 3P keeps working");
  events.length = 0;

  const handle2 = installSafeCallbackInterceptor(cbList, (orig, args) => {
    events.push(`kb2:${args[0]}`);
    return orig.apply(cbList, args);
  });
  assert.equal(getInstalledWrapperDepth(cbList), 1);
  cbList.Dispatch("d");
  assert.deepEqual(events, ["3p:d", "kb2:d", "native:d"]);
  events.length = 0;

  cbList.Dispatch = prevTop;
  handle2.uninstall();
  assert.equal(cbList.Dispatch, nativeDispatch, "CleanStockRestoreWhenClosed: pure native reference must be restored");
  assert.equal(getInstalledWrapperDepth(cbList), 0);
});

test("Gate 4 [Runtime Fault Fuse & Mid-Hold Disconnect]: unexpected SteamUI error trips fuse & restores NavTree in 0ms; mid-hold detach releases trigger", () => {
  let navEnabled = false;
  let bridgeActive = true;
  const fuse = new OskSafetyFuse();
  fuse.onTrip(() => {
    bridgeActive = false;
    navEnabled = true;
  });

  const res = fuse.guard(
    "forwardPadClick",
    () => {
      throw new TypeError("liveKbNode.StartBackspaceTimer is not a function in SteamOS 3.9");
    },
    () => "fallback-stock",
  );

  assert.equal(res, "fallback-stock");
  assert.equal(fuse.isTripped(), true);
  assert.equal(bridgeActive, false);
  assert.equal(navEnabled, true, "Runtime fault fuse must synchronously re-enable stock NavTree");

  const transitions = [];
  const makeList = (tag) => ({
    Dispatch(btn) {
      transitions.push(`${tag}:${btn}`);
    },
  });
  const tpInput = {
    m_AnalogCallbacks: { Dispatch() {} },
    m_ButtonDownCallbacks: makeList("down"),
    m_ButtonUpCallbacks: makeList("up"),
    RegisterForAnalog() {
      return { Unregister() {} };
    },
  };
  assert.equal(probeTrackpadPipelineContract({ m_trackpadInput: tpInput }).ok, true);

  const arb = new SoftTriggerArbitrator(tpInput, {
    isEnabled: () => true,
    isPadTouched: () => true,
  });
  arb.handleSoftTrigger("right", true);
  assert.deepEqual(transitions, ["down:8"]);

  arb.detach();
  assert.deepEqual(transitions, ["down:8", "up:8"], "TriggerNeverStuck: detaching mid-hold must emit clean ButtonUp(8)");

  // 3. Getter vs Method Drift Resilience: isSteamVkmShowing safely handles boolean getters (false/true) AND methods AND throwing getters!
  assert.equal(isSteamVkmShowing({ IsShowingVirtualKeyboard: false }), false);
  assert.equal(isSteamVkmShowing({ IsShowingVirtualKeyboard: true }), true);
  assert.equal(isSteamVkmShowing({ IsShowingVirtualKeyboard: () => true }), true);
  // Real SteamOS 3.6+ CSubscribableValue<boolean> object when keyboard is closed MUST evaluate to false (never truthy object!)
  assert.equal(
    isSteamVkmShowing({
      m_bIsVirtualKeyboardShowing: { m_callbacks: { m_vecCallbacks: [{}] }, m_currentValue: false, get Value() { return false; } },
      IsShowingVirtualKeyboard: { m_callbacks: { m_vecCallbacks: [{}] }, m_currentValue: false, get Value() { return false; } },
    }),
    false,
  );
  assert.equal(
    isSteamVkmShowing({
      IsShowingVirtualKeyboard: { m_callbacks: { m_vecCallbacks: [{}] }, m_currentValue: false },
    }),
    false,
  );
  assert.equal(
    isSteamVkmShowing({
      m_bIsVirtualKeyboardShowing: { m_callbacks: { m_vecCallbacks: [{}] }, m_currentValue: true, get Value() { return true; } },
    }),
    true,
  );
  assert.equal(
    isSteamVkmShowing({
      get IsShowingVirtualKeyboard() {
        throw new Error("broken getter");
      },
    }),
    false,
  );
});

test("Gate 5 [TLA+ Formal Spec Parity]: tests/formal/OskSafetyHardened.tla & .cfg check all 5 mandatory safety invariants", () => {
  const tla = fs.readFileSync(path.join(rootDir, "tests/formal/OskSafetyHardened.tla"), "utf8");
  const cfg = fs.readFileSync(path.join(rootDir, "tests/formal/OskSafetyHardened.cfg"), "utf8");
  const requiredInvariants = [
    "KeyboardAlwaysOperable",
    "CrossPluginChainIntact",
    "SingleLayerIdempotence",
    "TriggerNeverStuck",
    "CleanStockRestoreWhenClosed",
  ];
  for (const inv of requiredInvariants) {
    assert.ok(tla.includes(`${inv} ==`), `OskSafetyHardened.tla must define invariant ${inv}`);
    assert.ok(cfg.includes(`INVARIANT ${inv}`), `OskSafetyHardened.cfg must verify INVARIANT ${inv}`);
  }

  const layoutTla = fs.readFileSync(path.join(rootDir, "tests/formal/OskViewportLayout.tla"), "utf8");
  const layoutCfg = fs.readFileSync(path.join(rootDir, "tests/formal/OskViewportLayout.cfg"), "utf8");
  const requiredLayoutInvariants = [
    "FloatingNeverLiftsPage",
    "DockedFullWidthAlwaysLiftsActiveSurface",
    "QamNeverHiddenInUnderlay",
    "FloatingOverQamAlwaysUncoveredAndClickable",
    "NoResidualApertureOrBlockingWhenInactive",
    "ModeHotSwitchBoundsConsistent",
  ];
  for (const inv of requiredLayoutInvariants) {
    assert.ok(layoutTla.includes(`${inv} ==`), `OskViewportLayout.tla must define invariant ${inv}`);
    assert.ok(layoutCfg.includes(`INVARIANT ${inv}`), `OskViewportLayout.cfg must verify INVARIANT ${inv}`);
  }
});

test("Gate 6 [Rust Native Core Fail-Safe Crash-Guard]: keyboard-buddy-core --ibus immediately execv-fallbacks to stock engine when disabled or crash-looping", async () => {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const coreBin = path.join(rootDir, "bin/keyboard-buddy-core");
  assert.equal(fs.existsSync(coreBin), true, "bin/keyboard-buddy-core must be built");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kb-gate6-"));
  try {
    // Case A: Disabled / fresh unconfigured data dir -> must execv KB_NATIVE_ENGINE (/bin/echo) cleanly with 0 error!
    const outDisabled = execFileSync(coreBin, ["--ibus"], {
      env: {
        ...process.env,
        KB_DATA_DIR: tmpDir,
        KB_NATIVE_ENGINE: "/bin/echo",
        KB_CRASH_FILE: path.join(tmpDir, "crashes.json"),
      },
      encoding: "utf8",
      timeout: 3000,
    });
    assert.equal(outDisabled.trim(), "--ibus", "Disabled state must execv straight into stock native IBus engine");

    // Case B: Enabled state, but >=3 crashes recorded within 15s window -> must trip crash-guard and execv stock engine!
    fs.mkdirSync(path.join(tmpDir, "runtime/lib"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "rime-user/build"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "runtime/lib/librime.so"), "stub");
    fs.writeFileSync(path.join(tmpDir, "rime-user/build/default.yaml"), "schema_list: []\n");
    fs.writeFileSync(path.join(tmpDir, "state.json"), JSON.stringify({ enabled: true }));
    const nowSec = Date.now() / 1000;
    fs.writeFileSync(path.join(tmpDir, "crashes.json"), JSON.stringify([nowSec - 2, nowSec - 1, nowSec - 0.5]));

    const outCrashed = execFileSync(coreBin, ["--ibus"], {
      env: {
        ...process.env,
        KB_DATA_DIR: tmpDir,
        KB_NATIVE_ENGINE: "/bin/echo",
        KB_CRASH_FILE: path.join(tmpDir, "crashes.json"),
      },
      encoding: "utf8",
      timeout: 3000,
    });
    assert.equal(outCrashed.trim(), "--ibus", "Crash-loop state must trip 3-strike fuse and execv stock native IBus engine");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
