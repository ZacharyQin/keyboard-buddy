import type { KeyboardBuddyApp } from "../effect/runtime.ts";
import { closeScopeSync, makeCloseableScope, registerScopeFinalizer } from "../effect/services.ts";
import { isCoreLexiconActive, isEnglishSwipeLexiconActive, isSwipeEffectivelyActive } from "../oskState.ts";
import type { PluginState } from "../types";
import { cleanupSharedSwipeFeedback, KeyboardFeedback, type FeedbackKey } from "./feedback.ts";
import {
  areTargetSnapshotsCompatible,
  captureTargetIdentitySnapshot,
  extractSwipeGeometry,
  isCompactSymbolPanelOpen,
  subscribeCompactSymbolPanelState,
  isPinyinKeyboardLayout,
  isSensitiveInputContext,
  refreshSwipeGeometryIfMoved,
  watchKeyboards,
  type InputTrace,
  type KeyboardBinding,
  type NativeWatcher,
  type SwipeGeometry,
} from "../osk-core/index.ts";
import { DualPadSwipeCapture } from "./dual-pad-capture.ts";
import { NativeTouchCapture } from "./touch-capture.ts";

let nextGlobalBindingSessionId = 1;
let nextGlobalSwipeRequestId = 1;
let nextGlobalSwipeEpoch = 1;

function allocateBindingSessionId(bindingId: number): string {
  const id = nextGlobalBindingSessionId++;
  return `b${bindingId}_s${id}`;
}

function allocateSwipeRequestId(sessionKey: string): string {
  const rid = nextGlobalSwipeRequestId++;
  return `${sessionKey}_r${rid}`;
}

function allocateMonotonicEpoch(): number {
  return nextGlobalSwipeEpoch++;
}

interface BindingEntry {
  binding: KeyboardBinding;
  sessionKey: string;
  geometry: SwipeGeometry;
  feedbackKeys: FeedbackKey[];
  scope: ReturnType<typeof makeCloseableScope>;
  swipeEpoch: number;
  inFlightSwipeCount: number;
  swipeQueue: Promise<void>;
  cachedLanguage?: "en" | "pinyin";
  touch?: NativeTouchCapture;
  pads?: DualPadSwipeCapture;
}

let activeCoordinator: InputCoordinator | undefined;
export function registerInputCoordinator(coordinator: InputCoordinator | undefined): void {
  activeCoordinator = coordinator;
}
export function notifySwipeStateChanged(state?: PluginState): void {
  activeCoordinator?.setState(state);
}
export function getSwipeDiagnosticSnapshot(): {
  watcherActive: boolean;
  knownOskBindings: number;
  activeSwipeBindings: number;
} {
  return activeCoordinator
    ? activeCoordinator.getDiagnosticSnapshot()
    : { watcherActive: false, knownOskBindings: 0, activeSwipeBindings: 0 };
}

/**
 * Thin OSK swipe sensor coordinator:
 * - Captures normalized touchscreen / dual-trackpad trajectories without lexicon downloads in JS
 * - Delegates 2-cursor decoding & native LookupTable candidate rendering to Python + IBus
 */
export class InputCoordinator {
  private readonly app?: KeyboardBuddyApp;
  private state?: PluginState;
  private watcher?: NativeWatcher;
  private unsubSymState?: () => void;
  private knownBindings = new Map<number, KeyboardBinding>();
  private bindings = new Map<number, BindingEntry>();
  private generation = 0;
  private disposed = false;

  constructor(app?: KeyboardBuddyApp) {
    this.app = app;
  }

  getDiagnosticSnapshot(): {
    watcherActive: boolean;
    knownOskBindings: number;
    activeSwipeBindings: number;
  } {
    return {
      watcherActive: Boolean(this.watcher),
      knownOskBindings: this.knownBindings.size,
      activeSwipeBindings: this.bindings.size,
    };
  }

  setState(state?: PluginState): void {
    if (this.disposed) return;
    this.state = state;
    if (!isSwipeEffectivelyActive(state)) {
      this.teardown();
      cleanupSharedSwipeFeedback();
      return;
    }
    if (!this.watcher) this.startWatcher();
    this.reconcileCaptures();
  }

  private fenceBindingSwipeEpoch(entry: BindingEntry): void {
    entry.swipeEpoch = allocateMonotonicEpoch();
    const minEpoch = entry.swipeEpoch;
    const bindingId = entry.sessionKey;
    if (entry.inFlightSwipeCount > 0 && this.app) {
      const lang = entry.cachedLanguage ?? "en";
      void this.app
        .runRpc(rpc =>
          rpc.swipeDecodeTrace(
            lang,
            {
              phase: "fence",
              bindingId,
              minEpoch,
              points: { touch: [], left: [], right: [] },
            },
            [],
          ),
        )
        .catch(() => {});
    }
  }

  private startWatcher(): void {
    if (!this.unsubSymState) {
      this.unsubSymState = subscribeCompactSymbolPanelState((kbRoot, panel, isOpen) => {
        if (!isOpen) return;
        for (const entry of this.bindings.values()) {
          if (
            entry.binding.root === kbRoot ||
            entry.binding.keyboard?.m_keyboardDiv === panel ||
            entry.binding.root === panel
          ) {
            this.fenceBindingSwipeEpoch(entry);
            entry.touch?.cancelActive("symbol panel open");
            entry.pads?.cancelActive("symbol panel open");
          }
        }
        cleanupSharedSwipeFeedback();
      });
    }
    this.watcher = watchKeyboards(
      binding => this.attach(binding),
      binding => this.detach(binding.id),
      binding => this.invalidate(binding),
    );
  }

  private createBindingEntry(
    binding: KeyboardBinding,
    extracted: NonNullable<ReturnType<typeof extractSwipeGeometry>>,
  ): BindingEntry {
    return {
      binding,
      sessionKey: allocateBindingSessionId(binding.id),
      geometry: extracted.geometry,
      feedbackKeys: extracted.feedbackKeys,
      scope: makeCloseableScope(),
      swipeEpoch: allocateMonotonicEpoch(),
      inFlightSwipeCount: 0,
      swipeQueue: Promise.resolve(),
    };
  }

  private attach(binding: KeyboardBinding): void {
    this.knownBindings.set(binding.id, binding);
    const extracted = extractSwipeGeometry(binding.root);
    if (!extracted) return;
    const entry = this.createBindingEntry(binding, extracted);
    this.bindings.set(binding.id, entry);
    void this.detectLanguage(binding).then(lang => {
      if (lang && this.bindings.get(binding.id) === entry) entry.cachedLanguage = lang;
    });
    this.reconcileCaptures();
  }

  private detach(id: number): void {
    this.knownBindings.delete(id);
    const entry = this.bindings.get(id);
    if (!entry) return;
    this.fenceBindingSwipeEpoch(entry);
    this.disposeEntry(entry);
    this.bindings.delete(id);
  }

  private invalidate(binding: KeyboardBinding): void {
    this.knownBindings.set(binding.id, binding);
    const old = this.bindings.get(binding.id);
    if (!old) {
      this.attach(binding);
      return;
    }
    const extracted = extractSwipeGeometry(binding.root);
    if (!extracted) {
      this.fenceBindingSwipeEpoch(old);
      this.disposeEntry(old);
      this.bindings.delete(binding.id);
      return;
    }
    old.geometry = extracted.geometry;
    old.feedbackKeys = extracted.feedbackKeys;
    old.touch?.setGeometry(extracted.geometry);
    old.pads?.setGeometry(extracted.geometry);
    this.reconcileEntry(old);
  }

  private feedbackFactory(entry: BindingEntry) {
    if (!this.state?.swipe?.trailEnabled) return undefined;
    return () =>
      new KeyboardFeedback(
        entry.binding.root,
        entry.feedbackKeys,
        () => this.state?.swipe?.enabled === true && this.bindings.get(entry.binding.id) === entry,
        entry.geometry.rectToViewportScale,
      );
  }

  private reconcileCaptures(): void {
    for (const binding of this.knownBindings.values()) {
      if (!this.bindings.has(binding.id)) {
        const extracted = extractSwipeGeometry(binding.root);
        if (extracted) {
          const entry = this.createBindingEntry(binding, extracted);
          this.bindings.set(binding.id, entry);
          void this.detectLanguage(binding).then(lang => {
            if (lang && this.bindings.get(binding.id) === entry) entry.cachedLanguage = lang;
          });
        }
      }
    }
    for (const entry of this.bindings.values()) this.reconcileEntry(entry);
  }

  private reconcileEntry(entry: BindingEntry): void {
    const swipe = this.state?.swipe;
    if (!isSwipeEffectivelyActive(this.state) || !swipe) {
      this.disposeEntry(entry);
      return;
    }
    const isPinyinMode = () => isPinyinKeyboardLayout(entry.binding, entry.cachedLanguage);
    const isLayoutActive = () =>
      !isCompactSymbolPanelOpen(entry.binding.root, entry.binding.keyboard?.m_keyboardDiv) &&
      (isPinyinMode() ? isCoreLexiconActive(this.state) : isEnglishSwipeLexiconActive(this.state));
    const syncGeometry = () => this.syncEntryGeometry(entry);
    if (swipe.touchEnabled && !entry.touch) {
      entry.touch = new NativeTouchCapture(entry.binding, entry.geometry, {
        feedback: this.feedbackFactory(entry),
        isPinyinMode,
        isLayoutActive,
        syncGeometry,
        onComplete: trace => void this.complete(entry, trace),
      });
    } else if (!swipe.touchEnabled && entry.touch) {
      entry.touch.dispose();
      entry.touch = undefined;
    }
    if (swipe.padsEnabled && !entry.pads) {
      entry.pads = new DualPadSwipeCapture(entry.binding, entry.geometry, {
        feedback: this.feedbackFactory(entry),
        isPinyinMode,
        isLayoutActive,
        syncGeometry,
        onComplete: trace => void this.complete(entry, trace),
      });
    } else if (!swipe.padsEnabled && entry.pads) {
      entry.pads.dispose();
      entry.pads = undefined;
    }
  }

  private syncEntryGeometry(entry: BindingEntry): SwipeGeometry {
    const refreshed = refreshSwipeGeometryIfMoved(entry.binding.root, entry.geometry, entry.feedbackKeys);
    if (refreshed && refreshed.geometry !== entry.geometry) {
      entry.geometry = refreshed.geometry;
      entry.feedbackKeys = refreshed.feedbackKeys;
      entry.touch?.setGeometry(refreshed.geometry);
      entry.pads?.setGeometry(refreshed.geometry);
    }
    return entry.geometry;
  }

  private disposeEntry(entry: BindingEntry): void {
    const touch = entry.touch;
    const pads = entry.pads;
    entry.touch = undefined;
    entry.pads = undefined;
    if (touch) registerScopeFinalizer(entry.scope, () => touch.dispose());
    if (pads) registerScopeFinalizer(entry.scope, () => pads.dispose());
    closeScopeSync(entry.scope);
    entry.scope = makeCloseableScope();
  }

  private teardown(): void {
    this.generation++;
    for (const entry of this.bindings.values()) {
      this.fenceBindingSwipeEpoch(entry);
    }
    this.unsubSymState?.();
    this.unsubSymState = undefined;
    this.watcher?.stop();
    this.watcher = undefined;
    for (const entry of this.bindings.values()) this.disposeEntry(entry);
    this.bindings.clear();
    this.knownBindings.clear();
  }

  private async detectLanguage(binding: KeyboardBinding): Promise<"en" | "pinyin" | undefined> {
    const context = binding.keyboard.context;
    if (context == null) return "en";
    try {
      const engine = await context.get_engine?.();
      const name = await engine?.get_name?.();
      if (name === "pinyin") return "pinyin";
      if (!name || /^xkb:[a-z0-9_:-]+:eng$/.test(name)) return "en";
      return undefined;
    } catch {
      return undefined;
    }
  }

  complete(entry: BindingEntry, trace: InputTrace): Promise<void> {
    const state = this.state;
    const generation = this.generation;
    const swipeEpoch = entry.swipeEpoch;
    const bindingId = entry.sessionKey;
    const requestId = allocateSwipeRequestId(bindingId);
    const panelEl = entry.binding.keyboard?.m_keyboardDiv;
    const isSymOpenNow = () => isCompactSymbolPanelOpen(entry.binding.root, panelEl);
    const initialTarget = captureTargetIdentitySnapshot(entry.binding, panelEl);

    if (
      !state?.swipe?.enabled ||
      trace.status !== "completed" ||
      this.bindings.get(entry.binding.id) !== entry ||
      isSymOpenNow()
    ) {
      return Promise.resolve();
    }

    const run = async (): Promise<void> => {
      const isStillValid = () =>
        !this.disposed &&
        generation === this.generation &&
        swipeEpoch === entry.swipeEpoch &&
        this.bindings.get(entry.binding.id) === entry &&
        Boolean(this.state?.swipe?.enabled) &&
        !isSymOpenNow() &&
        areTargetSnapshotsCompatible(
          initialTarget,
          captureTargetIdentitySnapshot(entry.binding, entry.binding.keyboard?.m_keyboardDiv),
        );

      if (!isStillValid()) return;

      entry.inFlightSwipeCount += 1;
      try {
        const language = await this.detectLanguage(entry.binding);
        if (!language || !isStillValid()) return;
        entry.cachedLanguage = language;
        const liveState = this.state;
        if (!liveState?.swipe?.enabled) return;
        if (language === "pinyin" && !liveState.enabled) return;
        if (language === "en" && (!liveState.swipe.enLexiconInstalled || !liveState.swipe.enLexiconEnabled)) return;

        const basePoints = {
          touch: trace.points.touch.map(p => ({ x: Number(p.x.toFixed(2)), y: Number(p.y.toFixed(2)), t: Math.round(p.time), seg: p.seg ?? 0 })),
          left: trace.points.left.map(p => ({ x: Number(p.x.toFixed(2)), y: Number(p.y.toFixed(2)), t: Math.round(p.time), seg: p.seg ?? 0 })),
          right: trace.points.right.map(p => ({ x: Number(p.x.toFixed(2)), y: Number(p.y.toFixed(2)), t: Math.round(p.time), seg: p.seg ?? 0 })),
        };
        const sensitive = isSensitiveInputContext(entry.binding);
        this.syncEntryGeometry(entry);
        if (!this.app) return;
        const geometryKeys = entry.geometry.keys;

        // Phase 1: Pure side-effect-free decode_only bound to unique requestId!
        const decoded = await this.app.runRpc(rpc =>
          rpc.swipeDecodeTrace(
            language,
            {
              phase: "decode_only",
              requestId,
              bindingId,
              epoch: swipeEpoch,
              mode: trace.mode,
              sensitive,
              points: basePoints,
            },
            geometryKeys,
          ),
        );
        if (!isStillValid() || !decoded?.ok || decoded.stale) {
          return;
        }

        // Only allow flushing an existing uncommitted composition when the session is verified STILL valid right before apply!
        // If there was NO prior composition (hadPriorComposition !== true), pass allowPriorCommit: false so even a concurrent
        // cancellation during apply can NEVER irreversibly CommitText any composition!
        const allowPriorCommit = decoded.hadPriorComposition === true && isStillValid();
        if (decoded.hadPriorComposition === true && !allowPriorCommit) {
          return;
        }

        // Phase 2: Fenced, requestId-matched, engineId+compositionSeq-bound apply!
        const result = await this.app.runRpc(rpc =>
          rpc.swipeDecodeTrace(
            language,
            {
              phase: "apply",
              requestId,
              bindingId,
              epoch: swipeEpoch,
              ...(typeof decoded.engineId === "number" ? { expectedEngineId: decoded.engineId } : {}),
              ...(typeof decoded.compositionSeq === "number" ? { expectedCompositionSeq: decoded.compositionSeq } : {}),
              allowPriorCommit,
              mode: trace.mode,
              sensitive,
              points: basePoints,
            },
            geometryKeys,
          ),
        );

        if (!isStillValid()) {
          if (
            result?.ok &&
            !result.stale &&
            (result.applied || result.staged) &&
            typeof result.swipeToken === "number" &&
            result.swipeToken > 0
          ) {
            const ownedToken = result.swipeToken;
            void this.app
              .runRpc(rpc =>
                rpc.swipeDecodeTrace(
                  language,
                  {
                    phase: "rollback_swipe",
                    requestId,
                    bindingId,
                    epoch: swipeEpoch,
                    swipeToken: ownedToken,
                    points: { touch: [], left: [], right: [] },
                  },
                  [],
                ),
              )
              .catch(() => {});
          }
          return;
        }
        if (!result?.ok || result.stale) return;

        // Fallback only when IBus xkb:us::eng engine has not attached yet
        if (language === "en" && !result.committed && !result.staged && !result.applied && result.word) {
          entry.binding.manager.HandleVirtualKeyDown(result.word, false);
        }
      } catch {
        /* keep native keyboard responsive even if backend RPC is transiently unavailable */
      } finally {
        entry.inFlightSwipeCount = Math.max(0, entry.inFlightSwipeCount - 1);
      }
    };

    // Serialize swipes per binding in strict user gesture FIFO order so Swipe A and Swipe B never race!
    const nextTask = entry.swipeQueue.then(run, run);
    entry.swipeQueue = nextTask.catch(() => {});
    return nextTask;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.teardown();
    if (activeCoordinator === this) activeCoordinator = undefined;
  }
}
