import {
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberHandle,
  Layer,
  ManagedRuntime,
  Scope,
  SubscriptionRef,
} from "effect";
import type {
  AppearanceConfig,
  ManagerPageId,
  PluginState,
  PreviewResult,
  SwipeDecodeResult,
  LanInputActionEvent,
  LanInputSessionState,
  VoiceStateEvent,
} from "../types.ts";
import { t } from "../i18n.ts";
import { formatKbError, KbRpcError } from "./errors.ts";
import {
  KbEvents,
  KbRpc,
  type KbRpcService,
  type SoftTriggerListener,
  type SoftTriggerSide,
  type LanConfigListener,
  type LanInputActionListener,
  type LanInputStateListener,
  type VoiceStateListener,
} from "./services.ts";

export interface ViewState {
  readonly page: ManagerPageId;
  readonly focus: "nav" | "content";
  readonly fromQam: boolean;
}

export const INITIAL_VIEW_STATE: ViewState = {
  page: "repos",
  focus: "nav",
  fromQam: false,
};

export interface KbStoreSnapshot {
  readonly serverState: PluginState | null;
  readonly effectiveState: PluginState | null;
  readonly pendingAppearancePatch: Partial<AppearanceConfig>;
  readonly busy: boolean;
  readonly loading: boolean;
  readonly error: string;
}

export const INITIAL_KB_STORE: KbStoreSnapshot = {
  serverState: null,
  effectiveState: null,
  pendingAppearancePatch: {},
  busy: false,
  loading: true,
  error: "",
};

export interface KbRuntimeIntervals {
  readonly pollMs: number;
  readonly appearanceDebounceMs: number;
  readonly triggerThresholdDebounceMs: number;
  readonly triggerHeartbeatMs: number;
}

export const DEFAULT_KB_INTERVALS: KbRuntimeIntervals = {
  pollMs: 2500,
  appearanceDebounceMs: 110,
  triggerThresholdDebounceMs: 55,
  triggerHeartbeatMs: 9000,
};

export function mergeEffectiveState(
  serverState: PluginState | null,
  pendingPatch: Partial<AppearanceConfig>,
): PluginState | null {
  if (!serverState) return null;
  const patchKeys = Object.keys(pendingPatch);
  if (patchKeys.length === 0 || !serverState.appearance) return serverState;
  return {
    ...serverState,
    appearance: {
      ...serverState.appearance,
      ...pendingPatch,
    },
  };
}

export interface SimulatorAsyncCallbacks {
  readonly onPinyinResult?: (pinyin: string, result: PreviewResult) => void;
  readonly onSwipeResult?: (result: SwipeDecodeResult) => void;
  readonly onWallpaperDataUrl?: (dataUrl: string) => void;
}

export interface SimulatorAsyncController {
  queryTapPinyin(pinyin: string, onResult: (res: PreviewResult | null) => void): void;
  cancelTapPinyin(): void;
  querySwipePreview(
    language: "en" | "pinyin",
    trace: Record<string, unknown>,
    keys: Array<{ key: string; x: number; y: number; width: number; height: number }>,
    onResult: (res: SwipeDecodeResult | null) => void,
  ): void;
  cancelSwipePreview(): void;
  loadWallpaper(wallpaperId: string | undefined, enabled: boolean, onDataUrl: (url: string) => void): void;
  dispose(): void;
}

export interface KeyboardBuddyApp {
  readonly runtime: ManagedRuntime.ManagedRuntime<KbRpc | KbEvents, never>;
  readonly storeRef: SubscriptionRef.SubscriptionRef<KbStoreSnapshot>;
  readonly viewRef: SubscriptionRef.SubscriptionRef<ViewState>;

  getStore(): KbStoreSnapshot;
  getEffectiveState(): PluginState | null;
  subscribeStore(listener: () => void): () => void;
  subscribeEffectiveState(listener: (state: PluginState | undefined) => void): () => void;
  subscribeLiveAppearancePatch(listener: (patch: Partial<AppearanceConfig>) => void): () => void;

  getView(): ViewState;
  updateView(patch: Partial<ViewState>): ViewState;
  resetView(): ViewState;
  subscribeView(listener: () => void): () => void;

  receiveServerState(next: PluginState): void;
  refreshNow(): Promise<PluginState | null>;
  isActionInFlight(): boolean;
  runAction<A>(action: () => Promise<A> | Effect.Effect<A, KbRpcError, KbRpc>): Promise<A | undefined>;
  runRpc<A>(fn: (rpc: KbRpcService) => Effect.Effect<A, KbRpcError>): Promise<A>;

  patchAppearanceLive(updates: Partial<AppearanceConfig>, flushImmediate?: boolean): void;
  flushAppearanceNow(): Promise<void>;

  setSessionActive(owner: symbol, active: boolean): void;

  subscribeSoftTrigger(listener: SoftTriggerListener): () => void;
  setSoftTriggerLease(leaseId: string, active: boolean, thresholdPct?: number): void;
  syncSoftTriggerThreshold(thresholdPct: number): void;
  emitSoftTriggerForTest(side: SoftTriggerSide, isDown: boolean): void;
  getSoftTriggerDiagStats(): { readonly listenerCount: number; readonly activeLeaseCount: number };
  teardownSoftTrigger(): Promise<void>;
  subscribeVoiceState(listener: VoiceStateListener): () => void;
  emitVoiceStateForTest(event: VoiceStateEvent): void;
  subscribeLanInputState(listener: LanInputStateListener): () => void;
  subscribeLanInputAction(listener: LanInputActionListener): () => void;
  emitLanInputActionForTest(event: LanInputActionEvent): void;
  subscribeLanConfig(listener: LanConfigListener): () => void;
  ingestServerState(nextState: PluginState): void;

  createSimulatorController(): SimulatorAsyncController;
  resetForTests(): Promise<void>;
  dispose(): Promise<void>;
}

function clampThreshold(pct: number): number {
  return Math.max(15, Math.min(95, Math.round(pct)));
}

export function createKeyboardBuddyApp(
  layer: Layer.Layer<KbRpc | KbEvents>,
  intervals: KbRuntimeIntervals = DEFAULT_KB_INTERVALS,
): KeyboardBuddyApp {
  const runtime = ManagedRuntime.make(layer);
  const storeRef = runtime.runSync(SubscriptionRef.make<KbStoreSnapshot>(INITIAL_KB_STORE));
  const viewRef = runtime.runSync(SubscriptionRef.make<ViewState>(INITIAL_VIEW_STATE));
  const appScope = Scope.makeUnsafe();
  const appearanceDebounceHandle = runtime.runSync(FiberHandle.make().pipe(Scope.provide(appScope)));
  const triggerThresholdHandle = runtime.runSync(FiberHandle.make().pipe(Scope.provide(appScope)));

  const storeListeners = new Set<() => void>();
  const stateSideEffectListeners = new Set<(state: PluginState | undefined) => void>();
  const livePatchListeners = new Set<(patch: Partial<AppearanceConfig>) => void>();
  const viewListeners = new Set<() => void>();
  const softTriggerListeners = new Set<SoftTriggerListener>();
  const voiceStateListeners = new Set<VoiceStateListener>();
  let voiceEventScope: Scope.Closeable | null = null;
  const lanStateListeners = new Set<LanInputStateListener>();
  let lanStateScope: Scope.Closeable | null = null;
  const lanActionListeners = new Set<LanInputActionListener>();
  let lanActionScope: Scope.Closeable | null = null;
  const lanConfigListeners = new Set<LanConfigListener>();
  let lanConfigScope: Scope.Closeable | null = null;

  const activeSessionOwners = new Set<symbol>();
  const activeTriggerLeases = new Set<string>();

  let sessionPollFiber: Fiber.Fiber<void, never> | null = null;
  let triggerHeartbeatScope: Scope.Closeable | null = null;
  let triggerEventScope: Scope.Closeable | null = null;

  let currentThresholdPct = 35;
  let triggerSyncInFlight = false;
  let triggerNeedsSync = false;
  let triggerLastAck: { active: boolean; thresholdPct: number } | null = null;
  let triggerDrainPromise: Promise<void> = Promise.resolve();

  const MAX_CONSECUTIVE_RPC_FAILURES = 3;
  let consecutiveRpcFailures = 0;
  let rpcCircuitOpen = false;

  let actionInFlight = false;
  let mutationEpoch = 0;
  let hasStickyActionError = false;
  let refreshInFlightPromise: Promise<PluginState | null> | null = null;
  let appearanceFlushPromise: Promise<void> = Promise.resolve();
  let pendingPatchVersion = 0;
  let keyVersions = new Map<string, number>();
  let disposed = false;

  const notifyStore = () => {
    storeListeners.forEach((fn) => fn());
  };

  const notifyEffectiveState = (state: PluginState | null) => {
    for (const fn of Array.from(stateSideEffectListeners)) {
      try {
        fn(state ?? undefined);
      } catch {
        /* isolate OSK/swipe subscriber */
      }
    }
  };

  const updateStore = (
    updater: (prev: KbStoreSnapshot) => KbStoreSnapshot,
    broadcastState = false,
  ): KbStoreSnapshot => {
    const prev = SubscriptionRef.getUnsafe(storeRef);
    const next = updater(prev);
    if (next === prev) return prev;
    runtime.runSync(SubscriptionRef.set(storeRef, next));
    notifyStore();
    if (broadcastState && next.effectiveState !== prev.effectiveState) {
      notifyEffectiveState(next.effectiveState);
    }
    return next;
  };

  const applyFetchedState = (next: PluginState, preserveStickyActionError = false) => {
    if (disposed) return;
    consecutiveRpcFailures = 0;
    rpcCircuitOpen = false;
    if (!preserveStickyActionError) {
      hasStickyActionError = false;
    }
    updateStore(
      (prev) => ({
        ...prev,
        serverState: next,
        effectiveState: mergeEffectiveState(next, prev.pendingAppearancePatch),
        loading: false,
        error: preserveStickyActionError && hasStickyActionError ? prev.error : "",
      }),
      true,
    );
  };

  const receiveServerState = (next: PluginState) => {
    mutationEpoch += 1;
    applyFetchedState(next, false);
  };

  const makePullStateEffect = (preserveStickyActionError = false) =>
    Effect.suspend(() => {
      const epochAtStart = mutationEpoch;
      return Effect.gen(function* () {
        const rpc = yield* KbRpc;
        const next = yield* rpc.getState();
        if (mutationEpoch !== epochAtStart) {
          // A newer mutation / authoritative action result committed while get_state was in flight: drop stale snapshot!
          return SubscriptionRef.getUnsafe(storeRef).serverState;
        }
        applyFetchedState(next, preserveStickyActionError);
        return next;
      }).pipe(
        Effect.catch((err: KbRpcError) =>
          Effect.sync(() => {
            if (mutationEpoch !== epochAtStart) {
              // Late error from a pre-mutation poll MUST NOT increment failure counter, trip circuit breaker, or overwrite post-mutation state!
              return SubscriptionRef.getUnsafe(storeRef).serverState;
            }
            consecutiveRpcFailures += 1;
            if (consecutiveRpcFailures >= MAX_CONSECUTIVE_RPC_FAILURES) {
              rpcCircuitOpen = true;
            }
            updateStore(
              (prev) => ({
                ...prev,
                serverState: rpcCircuitOpen ? null : prev.serverState,
                effectiveState: rpcCircuitOpen ? null : prev.effectiveState,
                loading: false,
                error:
                  preserveStickyActionError && hasStickyActionError && prev.error
                    ? prev.error
                    : formatKbError(err),
              }),
              rpcCircuitOpen,
            );
            return null;
          }),
        ),
      );
    });

  const autoPollStateEffect = Effect.suspend(() =>
    rpcCircuitOpen ? Effect.succeed<PluginState | null>(null) : makePullStateEffect(true),
  );

  const refreshNow = (preserveError = false): Promise<PluginState | null> => {
    if (disposed) return Promise.resolve(null);
    if (refreshInFlightPromise && !preserveError) return refreshInFlightPromise;
    // Manual reconnect probe: allow single probe; if still broken, 1 failure re-trips circuit immediately.
    if (rpcCircuitOpen) {
      rpcCircuitOpen = false;
      consecutiveRpcFailures = MAX_CONSECUTIVE_RPC_FAILURES - 1;
    }
    const p = runtime.runPromise(makePullStateEffect(preserveError)).finally(() => {
      if (refreshInFlightPromise === p) {
        refreshInFlightPromise = null;
      }
    });
    refreshInFlightPromise = p;
    return p;
  };

  // Debounced + version-tracked optimistic appearance persistence pipeline:
  // Only keys whose version has NOT been superseded by a newer slider scrub while the RPC was in flight
  // are cleared on completion — eliminating slider snap-back during concurrent 2.5s polls or rapid scrubs!
  const performAppearanceFlushEffect = Effect.gen(function* () {
    const snap = SubscriptionRef.getUnsafe(storeRef).pendingAppearancePatch;
    const entries = Object.entries(snap);
    if (entries.length === 0) return;

    // Bump mutationEpoch so any get_state poll launched before this appearance write is invalidated!
    mutationEpoch += 1;
    const epochAtFlushStart = mutationEpoch;
    const sentVersions = new Map<string, number>();
    for (const [k] of entries) {
      sentVersions.set(k, keyVersions.get(k) ?? 0);
    }

    const rpc = yield* KbRpc;
    const savedState = yield* rpc
      .setAppearanceConfig(snap)
      .pipe(Effect.catch(() => Effect.succeed<PluginState | null>(null)));

    if (savedState) {
      mutationEpoch += 1;
    }

    updateStore((prev) => {
      const remaining: Record<string, unknown> = {};
      const committedKeys: string[] = [];
      for (const [k] of entries) {
        const curVer = keyVersions.get(k) ?? 0;
        const flushedVer = sentVersions.get(k) ?? 0;
        if (curVer <= flushedVer) {
          committedKeys.push(k);
        }
      }
      for (const [k, v] of Object.entries(prev.pendingAppearancePatch)) {
        const curVer = keyVersions.get(k) ?? 0;
        const flushedVer = sentVersions.get(k);
        if (flushedVer === undefined || curVer > flushedVer) {
          remaining[k] = v;
        }
      }
      const nextPatch = remaining as Partial<AppearanceConfig>;
      let baseServer = prev.serverState;
      if (savedState) {
        if (!prev.serverState) {
          // Only adopt initial full snapshot if circuit breaker is NOT open and no intervening mutation invalidated it
          if (!rpcCircuitOpen && mutationEpoch === epochAtFlushStart + 1) {
            baseServer = savedState;
          }
        } else if (savedState.appearance && prev.serverState.appearance) {
          // Strictly merge ONLY the exact appearance keys flushed in this call (preserving live wallpapers & other domains!)
          const savedApp = savedState.appearance;
          const liveApp = prev.serverState.appearance;
          const mergedApp: Record<string, unknown> = { ...liveApp };
          for (const k of committedKeys) {
            if (k === "wallpaperId") {
              const candWp = savedApp.wallpaperId;
              const valid = !candWp || liveApp.wallpapers.some((w) => w.id === candWp);
              if (valid) mergedApp.wallpaperId = candWp;
            } else if (k in savedApp) {
              mergedApp[k] = (savedApp as unknown as Record<string, unknown>)[k];
            }
          }
          baseServer = {
            ...prev.serverState,
            reloadEpoch: Math.max(prev.serverState.reloadEpoch ?? 0, savedState.reloadEpoch ?? 0),
            appearance: mergedApp as unknown as typeof liveApp,
          };
        }
      }
      return {
        ...prev,
        serverState: baseServer,
        pendingAppearancePatch: nextPatch,
        effectiveState: mergeEffectiveState(baseServer, nextPatch),
      };
    }, true);
  });

  const enqueueAppearanceFlush = (): Promise<void> => {
    const nextFlush = appearanceFlushPromise.then(() =>
      runtime.runPromise(performAppearanceFlushEffect),
    );
    appearanceFlushPromise = nextFlush.catch(() => undefined);
    return appearanceFlushPromise;
  };

  const flushAppearanceNow = (): Promise<void> => {
    runtime.runSync(FiberHandle.clear(appearanceDebounceHandle));
    return enqueueAppearanceFlush();
  };

  const patchAppearanceLive = (updates: Partial<AppearanceConfig>, flushImmediate = false): void => {
    if (disposed) return;
    pendingPatchVersion += 1;
    for (const k of Object.keys(updates)) {
      keyVersions.set(k, pendingPatchVersion);
    }

    for (const fn of Array.from(livePatchListeners)) {
      try {
        fn(updates);
      } catch {
        /* isolate live OSK subscriber */
      }
    }

    updateStore((prev) => {
      const mergedPatch = { ...prev.pendingAppearancePatch, ...updates };
      return {
        ...prev,
        pendingAppearancePatch: mergedPatch,
        effectiveState: mergeEffectiveState(prev.serverState, mergedPatch),
      };
    }, false);

    if (flushImmediate) {
      void flushAppearanceNow();
      return;
    }

    runtime.runSync(
      FiberHandle.run(
        appearanceDebounceHandle,
        Effect.sleep(Duration.millis(intervals.appearanceDebounceMs)).pipe(
          Effect.andThen(Effect.promise(() => enqueueAppearanceFlush())),
        ),
      ),
    );
  };

  const runAction = async <A>(
    action: () => Promise<A> | Effect.Effect<A, KbRpcError, KbRpc>,
  ): Promise<A | undefined> => {
    if (disposed) return undefined;
    const curSnap = SubscriptionRef.getUnsafe(storeRef);
    if (actionInFlight || curSnap.busy || curSnap.serverState?.task?.status === "running") {
      hasStickyActionError = true;
      updateStore((prev) => ({ ...prev, error: t("storageBusyActionError") }));
      return undefined;
    }
    actionInFlight = true;
    hasStickyActionError = false;
    mutationEpoch += 1;
    updateStore((prev) => ({ ...prev, busy: true, error: "" }));
    const fastPollMs = Math.max(80, Math.min(350, intervals.pollMs));
    const progressTimer = setInterval(() => {
      if (!disposed && actionInFlight && !rpcCircuitOpen && !refreshInFlightPromise) {
        void runtime.runPromise(autoPollStateEffect);
      }
    }, fastPollMs);
    try {
      const candidate = action();
      const result = Effect.isEffect(candidate)
        ? await runtime.runPromise(candidate as Effect.Effect<A, KbRpcError, KbRpc>)
        : await candidate;
      mutationEpoch += 1;
      if (result && typeof result === "object" && "repositories" in (result as Record<string, unknown>) && "runtime" in (result as Record<string, unknown>)) {
        receiveServerState(result as unknown as PluginState);
      } else {
        refreshInFlightPromise = null;
        await refreshNow(false);
      }
      return result;
    } catch (err) {
      mutationEpoch += 1;
      hasStickyActionError = true;
      const errMsg = formatKbError(err);
      updateStore((prev) => ({ ...prev, error: errMsg }));
      refreshInFlightPromise = null;
      await refreshNow(true);
      updateStore((prev) => (prev.error ? prev : { ...prev, error: errMsg }));
      return undefined;
    } finally {
      clearInterval(progressTimer);
      actionInFlight = false;
      if (!disposed) {
        updateStore((prev) => ({ ...prev, busy: false }));
      }
    }
  };

  // Session-refcounted polling fiber (runs ONLY while QAM or ManagerPage is open, halts on 3-strike RPC circuit open)
  const sessionPollingEffect = Effect.scoped(
    Effect.gen(function* () {
      yield* autoPollStateEffect;
      const dynamicDelay = Effect.suspend(() => {
        if (rpcCircuitOpen) {
          return Effect.sleep(Duration.millis(intervals.pollMs));
        }
        const snap = SubscriptionRef.getUnsafe(storeRef);
        const activeTask = actionInFlight || snap.busy || snap.serverState?.task?.status === "running";
        const baseMs = activeTask ? Math.max(80, Math.min(350, intervals.pollMs)) : intervals.pollMs;
        const backoffFactor = consecutiveRpcFailures > 0 ? Math.min(8, 2 ** consecutiveRpcFailures) : 1;
        return Effect.sleep(Duration.millis(baseMs * backoffFactor));
      });
      const loop = dynamicDelay.pipe(
        Effect.andThen(autoPollStateEffect),
        Effect.forever,
      );
      yield* Effect.forkScoped(loop);
      return yield* Effect.never;
    }),
  );

  const reconcileSessionPolling = () => {
    const shouldPoll = !disposed && activeSessionOwners.size > 0;
    const isPolling = sessionPollFiber !== null;
    if (shouldPoll === isPolling) return;
    if (shouldPoll) {
      sessionPollFiber = runtime.runFork(sessionPollingEffect);
    } else if (sessionPollFiber) {
      const f = sessionPollFiber;
      sessionPollFiber = null;
      void runtime.runPromise(Fiber.interrupt(f));
    }
  };

  const setSessionActive = (owner: symbol, active: boolean) => {
    if (disposed && active) return;
    const wasEmpty = activeSessionOwners.size === 0;
    if (active) {
      activeSessionOwners.add(owner);
      if (wasEmpty && rpcCircuitOpen) {
        rpcCircuitOpen = false;
        consecutiveRpcFailures = MAX_CONSECUTIVE_RPC_FAILURES - 1;
      }
    } else {
      activeSessionOwners.delete(owner);
    }
    reconcileSessionPolling();
  };

  // Soft-trigger event binding + serialized state-converging RPC + 9s watchdog heartbeat fiber
  const dispatchSoftTrigger = (side: SoftTriggerSide, isDown: boolean) => {
    for (const fn of Array.from(softTriggerListeners)) {
      try {
        fn(side, isDown);
      } catch {
        /* isolate subscriber */
      }
    }
  };

  const ensureTriggerEventScope = () => {
    if (disposed || triggerEventScope !== null) return;
    const scope = Scope.makeUnsafe();
    triggerEventScope = scope;
    runtime.runSync(
      Effect.gen(function* () {
        const events = yield* KbEvents;
        yield* events.subscribeSoftTrigger(dispatchSoftTrigger);
      }).pipe(Scope.provide(scope)),
    );
  };

  const releaseTriggerEventScopeIfIdle = () => {
    if (triggerEventScope && softTriggerListeners.size === 0 && activeTriggerLeases.size === 0) {
      const s = triggerEventScope;
      triggerEventScope = null;
      runtime.runSync(Scope.close(s, Exit.void));
    }
  };

  const scheduleTriggerWatchSync = (forcePush = false) => {
    if (rpcCircuitOpen) return;
    if (forcePush) triggerLastAck = null;
    triggerNeedsSync = true;
    if (triggerSyncInFlight) return;
    triggerSyncInFlight = true;
    triggerDrainPromise = runtime.runPromise(
      Effect.gen(function* () {
        const rpc = yield* KbRpc;
        while (triggerNeedsSync) {
          triggerNeedsSync = false;
          const wantActive = !disposed && activeTriggerLeases.size > 0 && currentThresholdPct < 92;
          const wantThreshold = currentThresholdPct;
          if (
            triggerLastAck &&
            triggerLastAck.active === wantActive &&
            (!wantActive || triggerLastAck.thresholdPct === wantThreshold)
          ) {
            continue;
          }
          const res = yield* rpc
            .setTriggerWatch(wantActive, wantThreshold)
            .pipe(
              Effect.catch(() =>
                Effect.sync(() => {
                  consecutiveRpcFailures += 1;
                  if (consecutiveRpcFailures >= MAX_CONSECUTIVE_RPC_FAILURES) {
                    rpcCircuitOpen = true;
                  }
                  return null;
                }),
              ),
            );
          if (res && res.ok) {
            consecutiveRpcFailures = 0;
            rpcCircuitOpen = false;
            triggerLastAck = { active: wantActive, thresholdPct: wantThreshold };
          } else {
            triggerLastAck = null;
            if (rpcCircuitOpen) break;
          }
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            triggerSyncInFlight = false;
            if (triggerNeedsSync) scheduleTriggerWatchSync();
          }),
        ),
      ),
    );
  };

  const reconcileTriggerHeartbeatScope = () => {
    const wantHeartbeat = !disposed && activeTriggerLeases.size > 0;
    const hasHeartbeat = triggerHeartbeatScope !== null;
    if (wantHeartbeat === hasHeartbeat) return;
    if (wantHeartbeat) {
      const scope = Scope.makeUnsafe();
      triggerHeartbeatScope = scope;
      runtime.runFork(
        Effect.sleep(Duration.millis(intervals.triggerHeartbeatMs)).pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (activeTriggerLeases.size > 0) {
                scheduleTriggerWatchSync(true);
              }
            }),
          ),
          Effect.forever,
          Effect.forkScoped,
          Scope.provide(scope),
        ),
      );
    } else if (triggerHeartbeatScope) {
      const s = triggerHeartbeatScope;
      triggerHeartbeatScope = null;
      runtime.runSync(Scope.close(s, Exit.void));
    }
  };


  const dispatchVoiceState = (evt: VoiceStateEvent) => {
    for (const fn of Array.from(voiceStateListeners)) {
      try {
        fn(evt);
      } catch {
        /* isolate voice subscriber */
      }
    }
  };

  const subscribeVoiceState = (listener: VoiceStateListener): (() => void) => {
    voiceStateListeners.add(listener);
    if (!disposed && voiceEventScope === null) {
      const scope = Scope.makeUnsafe();
      voiceEventScope = scope;
      runtime.runSync(
        Effect.gen(function* () {
          const events = yield* KbEvents;
          if (events.subscribeVoiceState) {
            yield* events.subscribeVoiceState(dispatchVoiceState);
          }
        }).pipe(Scope.provide(scope)),
      );
    }
    return () => {
      voiceStateListeners.delete(listener);
      if (voiceEventScope && voiceStateListeners.size === 0) {
        const s = voiceEventScope;
        voiceEventScope = null;
        runtime.runSync(Scope.close(s, Exit.void));
      }
    };
  };

  const dispatchLanState = (st: LanInputSessionState) => {
    for (const fn of Array.from(lanStateListeners)) {
      try {
        fn(st);
      } catch {
        /* isolate subscriber */
      }
    }
  };

  const subscribeLanInputState = (listener: LanInputStateListener): (() => void) => {
    lanStateListeners.add(listener);
    if (!disposed && lanStateScope === null) {
      const scope = Scope.makeUnsafe();
      lanStateScope = scope;
      runtime.runSync(
        Effect.gen(function* () {
          const events = yield* KbEvents;
          if (events.subscribeLanInputState) {
            yield* events.subscribeLanInputState(dispatchLanState);
          }
        }).pipe(Scope.provide(scope)),
      );
    }
    return () => {
      lanStateListeners.delete(listener);
      if (lanStateScope && lanStateListeners.size === 0) {
        const s = lanStateScope;
        lanStateScope = null;
        runtime.runSync(Scope.close(s, Exit.void));
      }
    };
  };

  const dispatchLanAction = (evt: LanInputActionEvent) => {
    for (const fn of Array.from(lanActionListeners)) {
      try {
        fn(evt);
      } catch {
        /* isolate subscriber */
      }
    }
  };

  const subscribeLanInputAction = (listener: LanInputActionListener): (() => void) => {
    lanActionListeners.add(listener);
    if (!disposed && lanActionScope === null) {
      const scope = Scope.makeUnsafe();
      lanActionScope = scope;
      runtime.runSync(
        Effect.gen(function* () {
          const events = yield* KbEvents;
          if (events.subscribeLanInputAction) {
            yield* events.subscribeLanInputAction(dispatchLanAction);
          }
        }).pipe(Scope.provide(scope)),
      );
    }
    return () => {
      lanActionListeners.delete(listener);
      if (lanActionScope && lanActionListeners.size === 0) {
        const s = lanActionScope;
        lanActionScope = null;
        runtime.runSync(Scope.close(s, Exit.void));
      }
    };
  };

  const ingestServerState = (nextState: PluginState): void => {
    if (disposed || !nextState) return;
    const prevSnap = SubscriptionRef.getUnsafe(storeRef);
    const prevServer = prevSnap.serverState;
    if (
      prevServer &&
      typeof prevServer.reloadEpoch === "number" &&
      typeof nextState.reloadEpoch === "number" &&
      nextState.reloadEpoch < prevServer.reloadEpoch
    ) {
      // Stale LAN config snapshot generated before a newer mutation committed: drop!
      return;
    }
    mutationEpoch += 1;
    updateStore(
      (prev) => {
        if (!prev.serverState) {
          return {
            ...prev,
            serverState: nextState,
            effectiveState: mergeEffectiveState(nextState, prev.pendingAppearancePatch),
            loading: false,
            error: hasStickyActionError ? prev.error : "",
          };
        }
        const cur = prev.serverState;
        const nextApp = nextState.appearance && cur.appearance
          ? {
              ...cur.appearance,
              ...nextState.appearance,
              wallpapers: cur.appearance.wallpapers,
              wallpaperId:
                !nextState.appearance.wallpaperId ||
                cur.appearance.wallpapers.some((w) => w.id === nextState.appearance!.wallpaperId)
                  ? nextState.appearance.wallpaperId
                  : cur.appearance.wallpaperId,
            }
          : cur.appearance;
        const nextSwipe = nextState.swipe && cur.swipe
          ? { ...cur.swipe, enabled: nextState.swipe.enabled }
          : cur.swipe;
        const nextVoice = nextState.voice && cur.voice
          ? { ...cur.voice, enabled: nextState.voice.enabled }
          : cur.voice;
        const nextCursor = nextState.cursor ?? cur.cursor;
        const mergedServer: PluginState = {
          ...cur,
          reloadEpoch: Math.max(cur.reloadEpoch ?? 0, nextState.reloadEpoch ?? 0),
          appearance: nextApp,
          swipe: nextSwipe,
          voice: nextVoice,
          cursor: nextCursor,
        };
        return {
          ...prev,
          serverState: mergedServer,
          effectiveState: mergeEffectiveState(mergedServer, prev.pendingAppearancePatch),
          loading: false,
          error: hasStickyActionError ? prev.error : "",
        };
      },
      true,
    );
  };

  const dispatchLanConfig = (st: PluginState) => {
    for (const fn of Array.from(lanConfigListeners)) {
      try {
        fn(st);
      } catch {
        /* isolate subscriber */
      }
    }
  };

  const subscribeLanConfig = (listener: LanConfigListener): (() => void) => {
    lanConfigListeners.add(listener);
    if (!disposed && lanConfigScope === null) {
      const scope = Scope.makeUnsafe();
      lanConfigScope = scope;
      runtime.runSync(
        Effect.gen(function* () {
          const events = yield* KbEvents;
          if (events.subscribeLanConfig) {
            yield* events.subscribeLanConfig(dispatchLanConfig);
          }
        }).pipe(Scope.provide(scope)),
      );
    }
    return () => {
      lanConfigListeners.delete(listener);
      if (lanConfigScope && lanConfigListeners.size === 0) {
        const s = lanConfigScope;
        lanConfigScope = null;
        runtime.runSync(Scope.close(s, Exit.void));
      }
    };
  };

  const subscribeSoftTrigger = (listener: SoftTriggerListener): (() => void) => {
    softTriggerListeners.add(listener);
    ensureTriggerEventScope();
    return () => {
      softTriggerListeners.delete(listener);
      releaseTriggerEventScopeIfIdle();
    };
  };

  const setSoftTriggerLease = (leaseId: string, active: boolean, thresholdPct?: number): void => {
    if (disposed && active) return;
    if (typeof thresholdPct === "number" && Number.isFinite(thresholdPct)) {
      currentThresholdPct = clampThreshold(thresholdPct);
    }
    const hadAny = activeTriggerLeases.size > 0;
    const hadThis = activeTriggerLeases.has(leaseId);
    if (active) {
      activeTriggerLeases.add(leaseId);
      ensureTriggerEventScope();
    } else {
      activeTriggerLeases.delete(leaseId);
    }
    const hasAny = activeTriggerLeases.size > 0;
    reconcileTriggerHeartbeatScope();
    if (hadAny !== hasAny || (active && !hadThis)) {
      scheduleTriggerWatchSync(true);
    }
    if (!hasAny) {
      if (hadAny) {
        dispatchSoftTrigger("left", false);
        dispatchSoftTrigger("right", false);
      }
      releaseTriggerEventScopeIfIdle();
    }
  };

  const syncSoftTriggerThreshold = (thresholdPct: number): void => {
    if (disposed || !Number.isFinite(thresholdPct)) return;
    const next = clampThreshold(thresholdPct);
    if (next === currentThresholdPct) return;
    currentThresholdPct = next;
    runtime.runSync(
      FiberHandle.run(
        triggerThresholdHandle,
        Effect.sleep(Duration.millis(intervals.triggerThresholdDebounceMs)).pipe(
          Effect.andThen(Effect.sync(() => scheduleTriggerWatchSync(true))),
        ),
      ),
    );
  };

  const teardownSoftTrigger = async (): Promise<void> => {
    activeTriggerLeases.clear();
    runtime.runSync(FiberHandle.clear(triggerThresholdHandle));
    reconcileTriggerHeartbeatScope();
    softTriggerListeners.clear();
    releaseTriggerEventScopeIfIdle();
    scheduleTriggerWatchSync(true);
    await triggerDrainPromise;
  };

  // Cancellable FiberHandle-backed Simulator Controller (replaces ++pinyinReqRef / ++swipeReqRef / let cancelled)
  const createSimulatorController = (): SimulatorAsyncController => {
    const simScope = Scope.makeUnsafe();
    const pinyinHandle = runtime.runSync(FiberHandle.make().pipe(Scope.provide(simScope)));
    const swipeHandle = runtime.runSync(FiberHandle.make().pipe(Scope.provide(simScope)));
    const wallpaperHandle = runtime.runSync(FiberHandle.make().pipe(Scope.provide(simScope)));
    let controllerDisposed = false;

    return {
      queryTapPinyin(pinyin, onResult) {
        if (controllerDisposed) return;
        if (!pinyin) {
          runtime.runSync(FiberHandle.clear(pinyinHandle));
          onResult(null);
          return;
        }
        runtime.runSync(
          FiberHandle.run(
            pinyinHandle,
            Effect.gen(function* () {
              const rpc = yield* KbRpc;
              const res = yield* rpc
                .previewCandidates(pinyin, false)
                .pipe(Effect.catch(() => Effect.succeed<PreviewResult | null>(null)));
              if (!controllerDisposed) onResult(res);
            }),
          ),
        );
      },
      cancelTapPinyin() {
        runtime.runSync(FiberHandle.clear(pinyinHandle));
      },
      querySwipePreview(language, trace, keys, onResult) {
        if (controllerDisposed) return;
        runtime.runSync(
          FiberHandle.run(
            swipeHandle,
            Effect.gen(function* () {
              const rpc = yield* KbRpc;
              const res = yield* rpc
                .previewSwipeDecode(language, trace, keys)
                .pipe(Effect.catch(() => Effect.succeed<SwipeDecodeResult | null>(null)));
              if (!controllerDisposed) onResult(res);
            }),
          ),
        );
      },
      cancelSwipePreview() {
        if (controllerDisposed) return;
        runtime.runSync(FiberHandle.clear(swipeHandle));
      },
      loadWallpaper(wallpaperId, enabled, onDataUrl) {
        if (controllerDisposed) return;
        if (!enabled || !wallpaperId) {
          runtime.runSync(FiberHandle.clear(wallpaperHandle));
          onDataUrl("");
          return;
        }
        runtime.runSync(
          FiberHandle.run(
            wallpaperHandle,
            Effect.gen(function* () {
              const rpc = yield* KbRpc;
              const res = yield* rpc
                .getKeyboardWallpaperData(wallpaperId)
                .pipe(Effect.catch(() => Effect.succeed(null)));
              if (!controllerDisposed) {
                if (res?.ok && res.base64 && res.mime) {
                  onDataUrl(`data:${res.mime};base64,${res.base64}`);
                } else {
                  onDataUrl("");
                }
              }
            }),
          ),
        );
      },
      dispose() {
        if (controllerDisposed) return;
        controllerDisposed = true;
        runtime.runSync(Scope.close(simScope, Exit.void));
      },
    };
  };

  return {
    runtime,
    storeRef,
    viewRef,
    getStore: () => SubscriptionRef.getUnsafe(storeRef),
    getEffectiveState: () => SubscriptionRef.getUnsafe(storeRef).effectiveState,
    subscribeStore(listener) {
      storeListeners.add(listener);
      return () => {
        storeListeners.delete(listener);
      };
    },
    subscribeEffectiveState(listener) {
      stateSideEffectListeners.add(listener);
      const cur = SubscriptionRef.getUnsafe(storeRef).effectiveState;
      if (cur) {
        try {
          listener(cur);
        } catch {
          /* ignore initial listener error */
        }
      }
      return () => {
        stateSideEffectListeners.delete(listener);
      };
    },
    subscribeLiveAppearancePatch(listener) {
      livePatchListeners.add(listener);
      return () => {
        livePatchListeners.delete(listener);
      };
    },
    getView: () => SubscriptionRef.getUnsafe(viewRef),
    updateView(patch) {
      const prev = SubscriptionRef.getUnsafe(viewRef);
      const next: ViewState = { ...prev, ...patch };
      if (next.page === prev.page && next.focus === prev.focus && next.fromQam === prev.fromQam) {
        return prev;
      }
      runtime.runSync(SubscriptionRef.set(viewRef, next));
      viewListeners.forEach((fn) => fn());
      return next;
    },
    resetView() {
      runtime.runSync(SubscriptionRef.set(viewRef, INITIAL_VIEW_STATE));
      viewListeners.forEach((fn) => fn());
      return INITIAL_VIEW_STATE;
    },
    subscribeView(listener) {
      viewListeners.add(listener);
      return () => {
        viewListeners.delete(listener);
      };
    },
    receiveServerState,
    refreshNow,
    isActionInFlight: () => actionInFlight || SubscriptionRef.getUnsafe(storeRef).busy,
    runAction,
    runRpc(fn) {
      return runtime.runPromise(
        Effect.gen(function* () {
          const rpc = yield* KbRpc;
          return yield* fn(rpc);
        }),
      );
    },
    patchAppearanceLive,
    flushAppearanceNow,
    setSessionActive,
    subscribeSoftTrigger,
    setSoftTriggerLease,
    syncSoftTriggerThreshold,
    emitSoftTriggerForTest: dispatchSoftTrigger,
    getSoftTriggerDiagStats() {
      return {
        listenerCount: softTriggerListeners.size,
        activeLeaseCount: activeTriggerLeases.size,
      };
    },
    teardownSoftTrigger,
    subscribeVoiceState,
    emitVoiceStateForTest: dispatchVoiceState,
    subscribeLanInputState,
    subscribeLanInputAction,
    emitLanInputActionForTest: dispatchLanAction,
    subscribeLanConfig,
    ingestServerState,
    createSimulatorController,
    async resetForTests() {
      activeSessionOwners.clear();
      reconcileSessionPolling();
      await teardownSoftTrigger();
      runtime.runSync(FiberHandle.clear(appearanceDebounceHandle));
      consecutiveRpcFailures = 0;
      rpcCircuitOpen = false;
      hasStickyActionError = false;
      mutationEpoch = 0;
      pendingPatchVersion = 0;
      keyVersions = new Map();
      triggerLastAck = null;
      runtime.runSync(SubscriptionRef.set(storeRef, INITIAL_KB_STORE));
      runtime.runSync(SubscriptionRef.set(viewRef, INITIAL_VIEW_STATE));
      notifyStore();
      viewListeners.forEach((fn) => fn());
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      activeSessionOwners.clear();
      reconcileSessionPolling();
      await flushAppearanceNow();
      await teardownSoftTrigger();
      storeListeners.clear();
      stateSideEffectListeners.clear();
      livePatchListeners.clear();
      viewListeners.clear();
      runtime.runSync(Scope.close(appScope, Exit.void));
      await runtime.dispose();
    },
  };
}
