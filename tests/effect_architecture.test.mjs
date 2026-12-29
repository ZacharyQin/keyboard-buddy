import assert from "node:assert/strict";
import test from "node:test";
import { Deferred, Effect, Exit, Layer, Scope } from "effect";
import { DEFAULT_APPEARANCE_CONFIG } from "../src/appearance/themes.ts";
import { KbRpcError } from "../src/effect/errors.ts";
import { createKeyboardBuddyApp } from "../src/effect/runtime.ts";
import {
  acquireScopedCallbackInterceptor,
  acquireScopedNavTreePassiveSuspension,
  closeScopeSync,
  KbEvents,
  KbRpc,
  makeCloseableScope,
  registerScopeFinalizer,
} from "../src/effect/services.ts";
import {
  kbBentoStyles,
  kbCoreStyles,
  kbLayoutUtilityStyles,
  kbPrimitiveStyles,
  kbShellStyles,
  kbSimOskStyles,
  kbStudioStyles,
  kbStyles,
  kbTokenStyles,
} from "../src/styles/index.ts";
import { OskSafetyFuse } from "../src/osk-core/safety-contract.ts";

function makeMockPluginState(overrides = {}) {
  return {
    enabled: true,
    deployed: true,
    activeRepoId: "rime-ice",
    activeSchema: "rime_ice",
    cdnBaseUrl: "https://example.invalid",
    repositories: [],
    bundles: [],
    enabledBundles: ["swipe-en-lexicon"],
    runtime: {
      installed: true,
      librimeVersion: "1.19.0",
      installedSha256: "",
      expectedSha256: "",
      needsUpdate: false,
    },
    ibus: {
      dropinInstalled: true,
      serviceActive: true,
      launcherReady: true,
    },
    task: {
      status: "idle",
      progress: 0,
      message: "",
    },
    swipe: {
      enabled: true,
      touchEnabled: true,
      padsEnabled: true,
      trailEnabled: true,
      enLexiconInstalled: true,
      enLexiconEnabled: true,
      traceRecordingEnabled: false,
      traceCount: 0,
      traceMaxCount: 5000,
    },
    appearance: {
      ...DEFAULT_APPEARANCE_CONFIG,
      wallpapers: [],
      ...(overrides.appearance || {}),
    },
    ...overrides,
  };
}

function makeTestLayer(handlers = {}) {
  let activeEventListeners = 0;
  const listeners = new Set();

  const notImpl = (method) => () => Effect.fail(new KbRpcError({ method, message: `${method} not mocked` }));

  const rpcLayer = Layer.succeed(KbRpc, {
    getState: handlers.getState ?? (() => Effect.succeed(makeMockPluginState())),
    setEnabled: handlers.setEnabled ?? notImpl("setEnabled"),
    setCdnBaseUrl: notImpl("setCdnBaseUrl"),
    setDownloadRegion:
      handlers.setDownloadRegion ??
      ((region) =>
        Effect.succeed(
          makeMockPluginState({
            downloadRegion: region,
            effectiveDownloadRegion: region === "cn" ? "cn" : "global",
          }),
        )),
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
    previewCandidates: handlers.previewCandidates ?? notImpl("previewCandidates"),
    getLicenses: notImpl("getLicenses"),
    setSwipeConfig: notImpl("setSwipeConfig"),
    setSwipeTraceRecording: notImpl("setSwipeTraceRecording"),
    clearSwipeTraces: notImpl("clearSwipeTraces"),
    installBundle: notImpl("installBundle"),
    importLocalBundle: notImpl("importLocalBundle"),
    removeBundle: notImpl("removeBundle"),
    swipeDecodeTrace: handlers.swipeDecodeTrace ?? notImpl("swipeDecodeTrace"),
    previewSwipeDecode: handlers.previewSwipeDecode ?? notImpl("previewSwipeDecode"),
    swipeInjectPinyin: notImpl("swipeInjectPinyin"),
    ibusCommitText: notImpl("ibusCommitText"),
    ibusClearComposition: notImpl("ibusClearComposition"),
    setAppearanceConfig: handlers.setAppearanceConfig ?? ((patch) => Effect.succeed(makeMockPluginState({ appearance: { ...DEFAULT_APPEARANCE_CONFIG, wallpapers: [], ...patch } }))),
    importKeyboardWallpaper: notImpl("importKeyboardWallpaper"),
    removeKeyboardWallpaper: notImpl("removeKeyboardWallpaper"),
    getKeyboardWallpaperData: handlers.getKeyboardWallpaperData ?? notImpl("getKeyboardWallpaperData"),
    setTriggerWatch: handlers.setTriggerWatch ?? ((active, thresholdPct = 35) => Effect.succeed({ ok: true, active, thresholdPct, device: "/dev/hidraw0" })),
  });

  const eventsLayer = Layer.succeed(KbEvents, {
    subscribeSoftTrigger: (cb) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          activeEventListeners += 1;
          listeners.add(cb);
          return cb;
        }),
        (registered) =>
          Effect.sync(() => {
            listeners.delete(registered);
            activeEventListeners -= 1;
          }),
      ).pipe(Effect.asVoid),
  });

  return {
    layer: Layer.mergeAll(rpcLayer, eventsLayer),
    getActiveEventListeners: () => activeEventListeners,
    pushSoftTrigger: (side, isDown) => {
      for (const fn of listeners) fn(side, isDown);
    },
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("Modular CSS split preserves exact 52,162-byte core stylesheet and pixel-locked layout utilities", () => {
  assert.equal(kbCoreStyles.length, 52162, "kbCoreStyles must preserve exact 52,162-byte cascade without 1px drift");
  assert.equal(
    kbCoreStyles,
    [kbTokenStyles, kbPrimitiveStyles, kbShellStyles, kbBentoStyles, kbSimOskStyles, kbStudioStyles].join(""),
  );
  assert.ok(kbStyles.startsWith(kbCoreStyles));
  assert.ok(kbStyles.endsWith(kbLayoutUtilityStyles));
  assert.equal(/rem/.test(kbLayoutUtilityStyles), false, "Layout utilities must use pixel-locked units, never rem");
});

test("Effect PluginStateStore overlays optimistic slider scrubs without poll snap-back and coalesces debounced flushes", async () => {
  const savedPatches = [];
  let serverWidthPct = 54;

  const { layer } = makeTestLayer({
    getState: () =>
      Effect.sync(() =>
        makeMockPluginState({
          appearance: { ...DEFAULT_APPEARANCE_CONFIG, widthPct: serverWidthPct, wallpapers: [] },
        }),
      ),
    setAppearanceConfig: (patch) =>
      Effect.promise(async () => {
        await sleep(25);
        savedPatches.push(patch);
        if (typeof patch.widthPct === "number") serverWidthPct = patch.widthPct;
        return makeMockPluginState({
          appearance: { ...DEFAULT_APPEARANCE_CONFIG, widthPct: serverWidthPct, wallpapers: [] },
        });
      }),
  });

  const app = createKeyboardBuddyApp(layer, {
    pollMs: 40,
    appearanceDebounceMs: 30,
    triggerThresholdDebounceMs: 15,
    triggerHeartbeatMs: 500,
  });

  try {
    await app.refreshNow();
    assert.equal(app.getEffectiveState()?.appearance.widthPct, 54);

    // Rapid slider scrubs: 54 -> 60 -> 66 -> 72
    app.patchAppearanceLive({ widthPct: 60 });
    app.patchAppearanceLive({ widthPct: 66 });
    app.patchAppearanceLive({ widthPct: 72 });
    assert.equal(app.getEffectiveState()?.appearance.widthPct, 72);

    // Stale background server poll arrives BEFORE debounced setAppearanceConfig finishes: must NOT snap back to 54!
    app.receiveServerState(
      makeMockPluginState({
        appearance: { ...DEFAULT_APPEARANCE_CONFIG, widthPct: 54, wallpapers: [] },
      }),
    );
    assert.equal(app.getEffectiveState()?.appearance.widthPct, 72, "Optimistic overlay must prevent poll snap-back");

    // Wait for 30ms FiberHandle debounce + 25ms RPC completion
    await sleep(90);
    assert.equal(savedPatches.length, 1, "FiberHandle must coalesce rapid scrubs into 1 RPC");
    assert.equal(savedPatches[0].widthPct, 72);
    assert.equal(app.getEffectiveState()?.appearance.widthPct, 72);
    assert.deepEqual(app.getStore().pendingAppearancePatch, {});
  } finally {
    await app.dispose();
  }
});

test("Effect session-refcounted polling runs only while QAM or ManagerPage is mounted", async () => {
  let getStateCalls = 0;
  const { layer } = makeTestLayer({
    getState: () =>
      Effect.sync(() => {
        getStateCalls += 1;
        return makeMockPluginState();
      }),
  });

  const app = createKeyboardBuddyApp(layer, {
    pollMs: 25,
    appearanceDebounceMs: 30,
    triggerThresholdDebounceMs: 15,
    triggerHeartbeatMs: 500,
  });

  try {
    await sleep(40);
    assert.equal(getStateCalls, 0, "Zero background polling when no UI session is mounted");

    const qamOwner = Symbol("qam");
    const managerOwner = Symbol("manager");
    app.setSessionActive(qamOwner, true);
    app.setSessionActive(managerOwner, true);
    await sleep(65);
    const activeCalls = getStateCalls;
    assert.ok(activeCalls >= 2, `Expected >=2 polls while active, got ${activeCalls}`);

    app.setSessionActive(qamOwner, false);
    // Still active because managerOwner is mounted
    await sleep(35);
    assert.ok(getStateCalls > activeCalls);

    app.setSessionActive(managerOwner, false);
    const stoppedAt = getStateCalls;
    await sleep(65);
    assert.equal(getStateCalls, stoppedAt, "Polling Fiber must interrupt immediately when last UI session closes");
  } finally {
    await app.dispose();
  }
});

test("Effect SoftTriggerService manages scoped event binding, threshold debounce, and clean release", async () => {
  const watchCalls = [];
  const { layer, getActiveEventListeners, pushSoftTrigger } = makeTestLayer({
    setTriggerWatch: (active, thresholdPct = 35) =>
      Effect.sync(() => {
        watchCalls.push({ active, thresholdPct });
        return { ok: true, active, thresholdPct, device: "/dev/hidraw0" };
      }),
  });

  const app = createKeyboardBuddyApp(layer, {
    pollMs: 1000,
    appearanceDebounceMs: 30,
    triggerThresholdDebounceMs: 20,
    triggerHeartbeatMs: 500,
  });

  try {
    const received = [];
    const unsub = app.subscribeSoftTrigger((side, isDown) => received.push([side, isDown]));
    assert.equal(getActiveEventListeners(), 1);

    app.setSoftTriggerLease("osk-live", true, 35);
    await sleep(15);
    assert.deepEqual(watchCalls.at(-1), { active: true, thresholdPct: 35 });

    pushSoftTrigger("left", true);
    assert.deepEqual(received, [["left", true]]);

    // Rapid threshold scrub coalesced by FiberHandle
    app.syncSoftTriggerThreshold(40);
    app.syncSoftTriggerThreshold(45);
    app.syncSoftTriggerThreshold(50);
    await sleep(45);
    assert.deepEqual(watchCalls.at(-1), { active: true, thresholdPct: 50 });

    // Releasing lease sends active=false, and unsubscribing closes event Scope
    app.setSoftTriggerLease("osk-live", false);
    unsub();
    await sleep(15);
    assert.deepEqual(watchCalls.at(-1), { active: false, thresholdPct: 50 });
    assert.equal(getActiveEventListeners(), 0, "Event Scope must deterministically unbind listener when idle");
  } finally {
    await app.dispose();
  }
});

test("Effect SimulatorController FiberHandle cancels stale slow Pinyin RPCs automatically", async () => {
  const slowGate = Effect.runSync(Deferred.make());
  const { layer } = makeTestLayer({
    previewCandidates: (pinyin) =>
      pinyin === "s"
        ? Deferred.await(slowGate).pipe(Effect.as({ ok: true, input: "s", preedit: "s", candidates: ["stale"] }))
        : Effect.succeed({ ok: true, input: pinyin, preedit: "sh", candidates: ["手", "是"] }),
  });

  const app = createKeyboardBuddyApp(layer);
  const sim = app.createSimulatorController();
  try {
    const seen = [];
    sim.queryTapPinyin("s", (res) => seen.push(res?.candidates?.[0] || "empty"));
    // Immediately type 'h' -> FiberHandle interrupts the in-flight "s" fiber!
    sim.queryTapPinyin("sh", (res) => seen.push(res?.candidates?.[0] || "empty"));
    await sleep(20);
    Effect.runSync(Deferred.succeed(slowGate, undefined));
    await sleep(20);
    assert.deepEqual(seen, ["手"], "Interrupted stale 's' fiber must never overwrite 'sh'");
  } finally {
    sim.dispose();
    await app.dispose();
  }
});

test("Effect ScopedSafety hooks restore NavTree and callback interceptors in strict LIFO order", () => {
  const order = [];
  let navEnabled = true;
  const navTree = {
    SetIsEnabled(v) {
      navEnabled = Boolean(v);
      order.push(`nav:${navEnabled}`);
    },
  };
  const kbNode = {
    m_keyboardDiv: { nodeType: 1 },
    HandleTrackpadClick: () => {},
    TypeKey: () => {},
    m_trackpadInput: {
      RegisterForGamepadButtonDown: () => ({ Unregister() {} }),
      RegisterForGamepadButtonUp: () => ({ Unregister() {} }),
    },
  };
  const cbList = {
    Dispatch(...args) {
      return args[0];
    },
  };

  const scope = makeCloseableScope();
  const fuse = new OskSafetyFuse();

  registerScopeFinalizer(scope, () => order.push("first-acquired-last-released"));
  const suspended = Effect.runSync(acquireScopedNavTreePassiveSuspension(kbNode, navTree, fuse).pipe(Scope.provide(scope)));
  assert.equal(suspended, true);
  assert.equal(navEnabled, false);

  Effect.runSync(
    acquireScopedCallbackInterceptor(cbList, (args, next) => next(...args)).pipe(Scope.provide(scope)),
  );
  registerScopeFinalizer(scope, () => order.push("last-acquired-first-released"));

  closeScopeSync(scope);
  assert.equal(navEnabled, true, "NavTree must be re-enabled on Scope close");
  assert.deepEqual(order, [
    "nav:false",
    "last-acquired-first-released",
    "nav:true",
    "first-acquired-last-released",
  ]);
});


test("Zero background RPC polling in OskAppearanceController & 3-strike RPC circuit breaker prevents Decky log-storm freeze", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");

  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const oskSrc = fs.readFileSync(path.join(rootDir, "src/appearance/OskAppearanceController.ts"), "utf8");
  assert.doesNotMatch(
    oskSrc,
    /refreshNow\s*\(|getState\s*\(/,
    "OskAppearanceController must never poll get_state in the background",
  );

  let backendAlive = false;
  let getStateCalls = 0;

  const { layer } = makeTestLayer({
    getState: () =>
      Effect.suspend(() => {
        getStateCalls += 1;
        if (!backendAlive) {
          return Effect.fail(new KbRpcError({ method: "get_state", message: "ConnectionResetError" }));
        }
        return Effect.succeed(makeMockPluginState());
      }),
  });

  const app = createKeyboardBuddyApp(layer, {
    pollMs: 25,
    appearanceDebounceMs: 20,
    triggerThresholdDebounceMs: 20,
    triggerHeartbeatMs: 60,
  });

  try {
    const owner = Symbol("broken-backend-session");
    app.setSessionActive(owner, true);

    // Wait long enough for >10 polls; exponential backoff (0 + 50 + 100 = 150ms) + 3-strike breaker halts strictly at 3!
    await new Promise((r) => setTimeout(r, 420));
    assert.equal(getStateCalls, 3, "Polling must halt strictly after 3 consecutive get_state failures");
    assert.equal(app.getStore().effectiveState, null);
    assert.match(app.getStore().error, /ConnectionResetError/);

    // Manual Reconnect button while still dead sends ONLY 1 probe and immediately re-opens circuit
    await app.refreshNow();
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(getStateCalls, 4, "Manual reconnect while still dead must fire only 1 probe and stay halted");

    // Once backend recovers, manual Reconnect succeeds and normal state restores
    backendAlive = true;
    const recovered = await app.refreshNow();
    assert.ok(recovered?.runtime.installed, "Manual reconnect must recover state once backend is alive");
    assert.equal(app.getStore().error, "");

    app.setSessionActive(owner, false);
  } finally {
    await app.dispose();
  }
});


test("Stale background get_state poll never overwrites newer uninstall mutation and failed runAction preserves error banner", async () => {
  const slowPollGate = Effect.runSync(Deferred.make());
  let pollCallIdx = 0;

  const { layer } = makeTestLayer({
    getState: () =>
      Effect.suspend(() => {
        pollCallIdx += 1;
        if (pollCallIdx === 1) {
          return Effect.succeed(makeMockPluginState({ enabled: true }));
        }
        if (pollCallIdx === 2) {
          // Slow background poll captured BEFORE uninstall committed: resolves stale enabled=true AFTER uninstall!
          return Deferred.await(slowPollGate).pipe(
            Effect.as(makeMockPluginState({ enabled: true })),
          );
        }
        return Effect.succeed(makeMockPluginState({ enabled: false, activeRepoId: null, deployed: false }));
      }),
  });

  const app = createKeyboardBuddyApp(layer, {
    pollMs: 5000,
    appearanceDebounceMs: 30,
    triggerThresholdDebounceMs: 20,
    triggerHeartbeatMs: 5000,
  });

  try {
    // 1. Initial state: enabled === true
    await app.refreshNow();
    assert.equal(app.getEffectiveState()?.enabled, true);

    // 2. Start slow background refresh (pollCallIdx = 2, stuck on slowPollGate)
    const stalePollPromise = app.refreshNow();
    await sleep(10);

    // 3. Uninstall action completes and commits authoritative enabled=false state
    await app.runAction(async () =>
      makeMockPluginState({ enabled: false, activeRepoId: null, deployed: false }),
    );
    assert.equal(app.getEffectiveState()?.enabled, false);

    // 4. Release stale poll -> mutationEpoch guard MUST drop the stale enabled=true snapshot!
    Effect.runSync(Deferred.succeed(slowPollGate, undefined));
    await stalePollPromise;
    assert.equal(
      app.getEffectiveState()?.enabled,
      false,
      "Stale in-flight get_state poll must never overwrite a newer committed uninstall state",
    );

    // 5. Failed runAction must preserve its error message even after post-error state refresh succeeds
    const res = await app.runAction(async () => {
      throw new Error("Rime redeploy failed: disk full");
    });
    assert.equal(res, undefined);
    assert.match(
      app.getStore().error,
      /Rime redeploy failed: disk full/,
      "Post-error refreshNow(true) must NOT wipe out the action error banner",
    );
  } finally {
    await app.dispose();
  }
});


test("Late pre-mutation get_state failure drops cleanly without tripping circuit breaker, and out-of-order setAppearanceConfig merges only appearance fields", async () => {
  const lateErrorGate = Effect.runSync(Deferred.make());
  const appearanceFlushGate = Effect.runSync(Deferred.make());
  let pollIdx = 0;

  const { layer } = makeTestLayer({
    getState: () =>
      Effect.suspend(() => {
        pollIdx += 1;
        if (pollIdx === 1) {
          return Effect.succeed(
            makeMockPluginState({
              enabled: true,
              activeRepoId: "rime-ice",
              deployed: true,
            }),
          );
        }
        if (pollIdx === 2) {
          // Pre-mutation poll that fails AFTER an uninstall mutation already committed!
          return Deferred.await(lateErrorGate).pipe(
            Effect.andThen(Effect.fail(new KbRpcError({ method: "get_state", message: "StaleSocketTimeout" }))),
          );
        }
        return Effect.succeed(
          makeMockPluginState({
            enabled: false,
            activeRepoId: null,
            deployed: false,
          }),
        );
      }),
    setAppearanceConfig: (patch) =>
      // Server captured old pre-uninstall state (enabled: true, activeRepoId: "rime-ice") when saving appearance,
      // and responds AFTER Rime uninstall already committed enabled: false!
      Deferred.await(appearanceFlushGate).pipe(
        Effect.as(
          makeMockPluginState({
            enabled: true,
            activeRepoId: "rime-ice",
            deployed: true,
            appearance: {
              ...DEFAULT_APPEARANCE_CONFIG,
              wallpapers: [{ id: "wp-deleted", name: "Deleted", sizeBytes: 1024 }],
              wallpaperId: "wp-deleted",
              ...patch,
            },
          }),
        ),
      ),
  });

  const app = createKeyboardBuddyApp(layer, {
    pollMs: 5000,
    appearanceDebounceMs: 10,
    triggerThresholdDebounceMs: 20,
    triggerHeartbeatMs: 5000,
  });

  try {
    await app.refreshNow();
    assert.equal(app.getEffectiveState()?.enabled, true);

    // 1. Kick off pre-mutation poll (pollIdx=2) and debounced appearance save (themeId -> kb-slate-glass)
    const staleFailingPoll = app.refreshNow();
    app.patchAppearanceLive({ themeId: "kb-slate-glass", bgOpacity: 0.72 }, true);
    await new Promise((r) => setTimeout(r, 15));

    // 2. While both are in-flight, user completes Rime + wallpaper uninstall via runAction!
    await app.runAction(async () =>
      makeMockPluginState({
        enabled: false,
        activeRepoId: null,
        deployed: false,
        appearance: {
          ...DEFAULT_APPEARANCE_CONFIG,
          wallpapers: [],
          wallpaperId: "",
        },
      }),
    );
    assert.equal(app.getEffectiveState()?.enabled, false);
    assert.equal(app.getStore().error, "");

    // 3. Late failing pre-mutation poll rejects -> MUST NOT pollute store.error or increment consecutiveRpcFailures!
    Effect.runSync(Deferred.succeed(lateErrorGate, undefined));
    await staleFailingPoll;
    assert.equal(app.getStore().error, "", "Late pre-mutation poll error must be dropped by mutationEpoch guard");
    assert.equal(app.getEffectiveState()?.enabled, false);

    // 4. Out-of-order setAppearanceConfig resolves with stale enabled=true & deleted wallpaper ->
    //    MUST merge ONLY appearance fields (preserving enabled=false, activeRepoId=null, and live empty wallpapers)!
    Effect.runSync(Deferred.succeed(appearanceFlushGate, undefined));
    await new Promise((r) => setTimeout(r, 20));
    const finalState = app.getEffectiveState();
    assert.equal(finalState?.enabled, false, "Out-of-order appearance flush must NEVER resurrect uninstalled Rime enabled=true");
    assert.equal(finalState?.activeRepoId, null, "Out-of-order appearance flush must NEVER resurrect uninstalled activeRepoId");
    assert.equal(finalState?.appearance.themeId, "kb-slate-glass", "Appearance themeId update itself is preserved");
    assert.equal(finalState?.appearance.bgOpacity, 0.72);
    assert.deepEqual(finalState?.appearance.wallpapers, [], "Deleted wallpapers must not be resurrected by stale appearance response");
    assert.equal(finalState?.appearance.wallpaperId, "", "Deleted wallpaperId must not be resurrected");
  } finally {
    await app.dispose();
  }
});


test("Global runAction busy rejection sets visible banner, stale LAN ingestServerState drops/merges safely without wiping pending scrubs or sticky errors, and appearance save invalidates pre-save polls", async () => {
  const inFlightActionGate = Effect.runSync(Deferred.make());
  const preSavePollGate = Effect.runSync(Deferred.make());
  let pollSeq = 0;

  const { layer } = makeTestLayer({
    getState: () =>
      Effect.suspend(() => {
        pollSeq += 1;
        if (pollSeq === 1) {
          return Effect.succeed(
            makeMockPluginState({
              reloadEpoch: 5,
              enabled: true,
              activeRepoId: "rime-ice",
              deployed: true,
              appearance: {
                ...DEFAULT_APPEARANCE_CONFIG,
                themeId: "native-compat",
                bgOpacity: 1.0,
                keyOpacity: 1.0,
                wallpapers: [],
              },
            }),
          );
        }
        if (pollSeq === 2) {
          // Slow poll started BEFORE appearance save: carries old themeId="native-compat"
          return Deferred.await(preSavePollGate).pipe(
            Effect.as(
              makeMockPluginState({
                reloadEpoch: 5,
                enabled: true,
                appearance: {
                  ...DEFAULT_APPEARANCE_CONFIG,
                  themeId: "native-compat",
                  bgOpacity: 1.0,
                  wallpapers: [],
                },
              }),
            ),
          );
        }
        return Effect.succeed(
          makeMockPluginState({
            reloadEpoch: 8,
            enabled: false,
            activeRepoId: null,
            deployed: false,
            appearance: {
              ...DEFAULT_APPEARANCE_CONFIG,
              themeId: "kb-slate-glass",
              bgOpacity: 0.65,
              wallpapers: [],
            },
          }),
        );
      }),
    setAppearanceConfig: (patch) =>
      Effect.succeed(
        makeMockPluginState({
          reloadEpoch: 6,
          // Stale non-appearance fields in server response MUST NOT overwrite uninstalled state or other keys!
          enabled: true,
          activeRepoId: "rime-ice",
          appearance: {
            ...DEFAULT_APPEARANCE_CONFIG,
            keyOpacity: 0.25, // unrelated key that wasn't in `patch`
            wallpapers: [],
            ...patch,
          },
        }),
      ),
  });

  const app = createKeyboardBuddyApp(layer, {
    pollMs: 5000,
    appearanceDebounceMs: 10,
    triggerThresholdDebounceMs: 20,
    triggerHeartbeatMs: 5000,
  });

  try {
    await app.refreshNow();
    assert.equal(app.getEffectiveState()?.appearance.themeId, "native-compat");

    // 1) Start pre-save poll (pollSeq=2), then save appearance (themeId -> kb-slate-glass, bgOpacity -> 0.65)
    const slowPoll = app.refreshNow();
    await new Promise((r) => setTimeout(r, 10));
    app.patchAppearanceLive({ themeId: "kb-slate-glass", bgOpacity: 0.65 }, true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(app.getEffectiveState()?.appearance.themeId, "kb-slate-glass");
    // Un-patched keyOpacity must stay 1.0, NOT overwritten by unrelated 0.25 in full savedState!
    assert.equal(app.getEffectiveState()?.appearance.keyOpacity, 1.0);

    // Release slow pre-save poll -> MUST be invalidated by appearance save epoch bump!
    Effect.runSync(Deferred.succeed(preSavePollGate, undefined));
    await slowPoll;
    assert.equal(
      app.getEffectiveState()?.appearance.themeId,
      "kb-slate-glass",
      "Appearance flush must invalidate earlier in-flight get_state poll",
    );

    // 2) Cross-page busy rejection inside runAction: while Action 1 is running, Action 2 (e.g. RepositoriesPage / VoicePage modal confirm)
    //    is rejected AND sets visible `storageBusyActionError` in store.error!
    let secondActionExecuted = false;
    const firstAction = app.runAction(async () => {
      await Effect.runPromise(Deferred.await(inFlightActionGate));
      return makeMockPluginState({
        reloadEpoch: 8,
        enabled: false,
        activeRepoId: null,
        deployed: false,
        appearance: {
          ...DEFAULT_APPEARANCE_CONFIG,
          themeId: "kb-slate-glass",
          bgOpacity: 0.65,
          wallpapers: [],
        },
      });
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(app.isActionInFlight(), true);

    const rejectedRes = await app.runAction(async () => {
      secondActionExecuted = true;
    });
    assert.equal(rejectedRes, undefined);
    assert.equal(secondActionExecuted, false, "Concurrent action must not execute while busy");
    assert.ok(app.getStore().error.length > 0, "Global runAction busy guard must surface visible busy error message");

    Effect.runSync(Deferred.succeed(inFlightActionGate, undefined));
    await firstAction;
    assert.equal(app.getEffectiveState()?.enabled, false);
    assert.equal(app.getEffectiveState()?.reloadEpoch, 8);

    // 3) Stale LAN config snapshot (reloadEpoch: 4 < live reloadEpoch: 8) MUST be dropped without resurrecting enabled=true!
    app.patchAppearanceLive({ widthPct: 72 }, false); // pending un-flushed slider scrub
    app.ingestServerState(
      makeMockPluginState({
        reloadEpoch: 4,
        enabled: true,
        activeRepoId: "rime-ice",
        appearance: { ...DEFAULT_APPEARANCE_CONFIG, floating: true, wallpapers: [] },
      }),
    );
    assert.equal(app.getEffectiveState()?.enabled, false, "Stale LAN snapshot with older reloadEpoch must be dropped");
    assert.equal(app.getEffectiveState()?.appearance.widthPct, 72, "Pending appearance scrub must remain intact");

    // 4) Newer LAN config snapshot (reloadEpoch: 9 >= 8) merges ONLY LAN-owned fields (appearance/swipe/voice/cursor),
    //    NEVER resurrecting uninstalled lexicon `enabled: true` or `activeRepoId`, and preserving pending slider patch!
    app.ingestServerState(
      makeMockPluginState({
        reloadEpoch: 9,
        enabled: true, // even if stale payload had enabled=true, LAN channel cannot mutate lexicon domain!
        activeRepoId: "rime-ice",
        appearance: { ...DEFAULT_APPEARANCE_CONFIG, floating: true, themeId: "kb-slate-glass", wallpapers: [] },
      }),
    );
    assert.equal(app.getEffectiveState()?.enabled, false, "LAN config event must never overwrite lexicon uninstall state");
    assert.equal(app.getEffectiveState()?.activeRepoId, null);
    assert.equal(app.getEffectiveState()?.appearance.floating, true, "LAN appearance update applied");
    assert.equal(app.getEffectiveState()?.appearance.widthPct, 72, "Un-flushed local appearance patch preserved across LAN event");
  } finally {
    await app.dispose();
  }
});
