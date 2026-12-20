import { getSwipeLexicon, swipeInjectPinyin } from "../backend";
import type { PluginState, SwipeLexiconPayload } from "../types";
// @ts-expect-error Node test runner resolves explicit TypeScript modules.
import { decodeSwipe, releaseDecoderCaches, type InputTrace, type SwipeGeometry, type VocabularyWord } from "./decoder.ts";
// @ts-expect-error Node test runner resolves explicit TypeScript modules.
import { EnglishNativeBar } from "./english-bar.ts";
// @ts-expect-error Node test runner resolves explicit TypeScript modules.
import { KeyboardFeedback, type FeedbackKey } from "./feedback.ts";
import { DualPadSwipeCapture, extractSwipeGeometry, NativeTouchCapture, watchKeyboards, type KeyboardBinding, type NativeWatcher } from "./native-osk";

interface BindingEntry {
  binding: KeyboardBinding;
  geometry: SwipeGeometry;
  feedbackKeys: FeedbackKey[];
  touch?: NativeTouchCapture;
  pads?: DualPadSwipeCapture;
  bar?: EnglishNativeBar;
}

let activeCoordinator: InputCoordinator | undefined;
export function registerInputCoordinator(coordinator: InputCoordinator | undefined): void { activeCoordinator = coordinator; }
export function notifySwipeStateChanged(state?: PluginState): void { activeCoordinator?.setState(state); }

function entries(payload: SwipeLexiconPayload | undefined): VocabularyWord[] {
  return payload?.ready && Array.isArray(payload.entries) ? payload.entries.filter(item => Array.isArray(item) && typeof item[0] === "string" && Number.isFinite(item[1])).map(item => [item[0], item[1]] as [string, number]) : [];
}

/** Owns the one swipe service for the plugin. It is inactive until the state master toggle is on. */
export class InputCoordinator {
  private state?: PluginState;
  private watcher?: NativeWatcher;
  private bindings = new Map<number, BindingEntry>();
  private pinyin?: SwipeLexiconPayload;
  private english?: SwipeLexiconPayload;
  private pinyinIdentity = "";
  private generation = 0;
  private disposed = false;

  setState(state?: PluginState): void {
    if (this.disposed) return;
    const previous = this.state;
    this.state = state;
    const swipe = state?.swipe;
    const pinyinChanged = previous?.activeRepoId !== state?.activeRepoId || previous?.swipe?.pinyinSpellingsCount !== swipe?.pinyinSpellingsCount;
    if (pinyinChanged) this.pinyin = undefined;
    if (!swipe?.enLexiconInstalled || !swipe.enLexiconEnabled) this.english = undefined;
    if (!swipe?.enabled) { this.teardown(); return; }
    if (!this.watcher) this.startWatcher();
    this.reconcileCaptures();
    if (pinyinChanged) this.pinyinIdentity = "";
  }

  private startWatcher(): void {
    this.watcher = watchKeyboards(
      binding => this.attach(binding),
      binding => this.detach(binding.id),
      (binding) => this.invalidate(binding.id),
    );
  }

  private attach(binding: KeyboardBinding): void {
    const extracted = extractSwipeGeometry(binding.root);
    if (!extracted) return;
    this.bindings.set(binding.id, { binding, geometry: extracted.geometry, feedbackKeys: extracted.feedbackKeys });
    this.reconcileCaptures();
  }

  private detach(id: number): void { const entry = this.bindings.get(id); if (!entry) return; this.disposeEntry(entry); this.bindings.delete(id); }
  private invalidate(id: number): void {
    const old = this.bindings.get(id); if (!old) return;
    const extracted = extractSwipeGeometry(old.binding.root);
    if (!extracted) { this.detach(id); return; }
    this.disposeEntry(old); old.geometry = extracted.geometry; old.feedbackKeys = extracted.feedbackKeys; this.reconcileEntry(old);
  }

  private feedbackFactory(entry: BindingEntry) {
    if (!this.state?.swipe?.trailEnabled) return undefined;
    return () => new KeyboardFeedback(entry.binding.root, entry.feedbackKeys, () => this.state?.swipe?.enabled === true && this.bindings.get(entry.binding.id) === entry);
  }

  private reconcileCaptures(): void { for (const entry of this.bindings.values()) this.reconcileEntry(entry); }
  private reconcileEntry(entry: BindingEntry): void {
    const swipe = this.state?.swipe;
    if (!swipe?.enabled) { this.disposeEntry(entry); return; }
    if (swipe.touchEnabled && !entry.touch) {
      entry.touch = new NativeTouchCapture(entry.binding, entry.geometry, { feedback: this.feedbackFactory(entry), onComplete: trace => void this.complete(entry, trace) });
    } else if (!swipe.touchEnabled && entry.touch) { entry.touch.dispose(); entry.touch = undefined; }
    if (swipe.padsEnabled && !entry.pads) {
      entry.pads = new DualPadSwipeCapture(entry.binding, { feedback: this.feedbackFactory(entry), onComplete: trace => void this.complete(entry, trace) });
    } else if (!swipe.padsEnabled && entry.pads) { entry.pads.dispose(); entry.pads = undefined; }
  }

  private disposeEntry(entry: BindingEntry): void { entry.touch?.dispose(); entry.touch = undefined; entry.pads?.dispose(); entry.pads = undefined; if (entry.bar) { void entry.bar.dispose().catch(() => undefined); entry.bar = undefined; } }
  private teardown(): void { this.generation++; this.watcher?.stop(); this.watcher = undefined; for (const entry of this.bindings.values()) this.disposeEntry(entry); this.bindings.clear(); this.pinyin = undefined; this.english = undefined; releaseDecoderCaches(); }

  private async loadPinyin(): Promise<VocabularyWord[]> {
    const state = this.state; if (!state?.swipe?.pinyinLexiconReady) return [];
    const identity = `${state.activeRepoId || ""}:${state.swipe.pinyinSpellingsCount}`;
    if (!this.pinyin || this.pinyinIdentity !== identity) { this.pinyinIdentity = identity; this.pinyin = await getSwipeLexicon("pinyin"); }
    return entries(this.pinyin);
  }
  private async loadEnglish(): Promise<VocabularyWord[]> {
    const swipe = this.state?.swipe; if (!swipe?.enLexiconInstalled || !swipe.enLexiconEnabled) { this.english = undefined; return []; }
    if (!this.english) this.english = await getSwipeLexicon("en");
    return entries(this.english);
  }
  private async language(binding: KeyboardBinding): Promise<"en" | "pinyin" | undefined> {
    const context = binding.keyboard.context;
    if (context == null) return "en";
    try { const engine = await context.get_engine?.(); const name = await engine?.get_name?.(); return name === "pinyin" ? "pinyin" : name && /^xkb:[a-z0-9_:-]+:eng$/.test(name) ? "en" : undefined; } catch { return undefined; }
  }

  async complete(entry: BindingEntry, trace: InputTrace): Promise<void> {
    const state = this.state; const generation = this.generation;
    if (!state?.swipe?.enabled || trace.status !== "completed" || this.bindings.get(entry.binding.id) !== entry) return;
    try {
      const language = await this.language(entry.binding); if (generation !== this.generation || !language) return;
      if (language === "pinyin") {
        if (!state.enabled) return;
        const words = await this.loadPinyin(); if (!words.length) return;
        if (generation !== this.generation || this.state !== state || !this.state?.swipe?.enabled) return;
        const candidates = decodeSwipe(trace, entry.geometry, "pinyin", words); const best = candidates[0]?.word; if (!best) return;
        const result = await swipeInjectPinyin(best);
        if (generation !== this.generation || this.state !== state || !this.state?.swipe?.enabled) return;
        if (!result.ok && entry.binding.keyboard.context?.process_key_event) for (const character of best) await entry.binding.keyboard.context.process_key_event(character.charCodeAt(0), 0, 0);
        return;
      }
      const words = await this.loadEnglish(); if (!words.length) return;
      if (generation !== this.generation || this.state !== state || !this.state?.swipe?.enabled || !this.state.swipe.enLexiconInstalled || !this.state.swipe.enLexiconEnabled) return;
      const candidates = decodeSwipe(trace, entry.geometry, "en", words).map(candidate => candidate.word).filter((word, index, all) => all.indexOf(word) === index).slice(0, 5);
      if (!candidates.length) return;
      entry.bar?.suspend(); if (!entry.bar) {
        const keyboard = entry.binding.keyboard as unknown as ConstructorParameters<typeof EnglishNativeBar>[0];
        entry.bar = new EnglishNativeBar(keyboard, () => this.state?.swipe?.enabled === true, word => entry.binding.manager.HandleVirtualKeyDown(word, false), () => undefined);
      }
      await entry.bar.show(candidates);
    } catch { /* native input must remain usable when a gesture is stale */ }
  }

  dispose(): void { if (this.disposed) return; this.disposed = true; this.teardown(); if (activeCoordinator === this) activeCoordinator = undefined; }
}
