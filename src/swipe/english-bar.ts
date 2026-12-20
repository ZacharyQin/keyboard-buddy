import { cloneElement, createElement, isValidElement, type Context, type ReactElement, type ReactNode } from "react";

type Listener = (...args: unknown[]) => unknown;
type Tree = ReactElement<{ children?: ReactNode; bHasTrackpadHover?: boolean; rgLayoutTouchCount?: unknown }>;
type Key = { strKey: string };
type Handle = { unregister(): Promise<void> };

export class CandidateFacade {
  private listeners = new Map<string, Set<Listener>>();
  private closed = false;
  private revision = 0;
  private words: readonly string[] = [];
  private ready = false;
  private tail: Promise<void> = Promise.resolve();
  get hasLookupSubscriber(): boolean { return !this.closed && !!this.listeners.get("update-lookup-table")?.size; }
  async connect(name: string, callback: Listener): Promise<Handle> {
    if (this.closed) throw new Error("candidate facade closed");
    let set = this.listeners.get(name); if (!set) this.listeners.set(name, set = new Set()); set.add(callback);
    let registered = true;
    return { unregister: async () => { if (!registered) return; registered = false; set!.delete(callback); if (!set!.size) this.listeners.delete(name); } };
  }
  private emit(name: string, ...args: unknown[]): Promise<void> {
    const job = this.tail.then(async () => { if (!this.closed) await Promise.all([...this.listeners.get(name) || []].map(listener => listener(...args))); });
    this.tail = job.catch(() => undefined); return job;
  }
  async show(words: readonly string[], assertCurrent: () => void): Promise<number> {
    if (this.closed || !words.length || words.length > 5 || new Set(words).size !== words.length || words.some(word => !/^[a-z]+$/.test(word))) throw new Error("invalid candidate snapshot");
    assertCurrent(); this.revision++; this.ready = false; this.words = [...words];
    const entries = this.words;
    const table = { get_number_of_candidates: async () => entries.length, get_candidate: async (index: number) => entries[index], get_cursor_pos: async () => 0, get_page_size: async () => 5, is_cursor_visible: async () => false };
    if (!this.listeners.get("update-lookup-table")?.size) throw new Error("candidate subscriber unavailable");
    await this.emit("update-lookup-table", table, true); assertCurrent(); return this.revision;
  }
  markReady(revision: number, displayed: readonly string[], assertCurrent: () => void): void {
    if (this.closed || revision !== this.revision || displayed.length !== this.words.length || displayed.some((word, index) => word !== this.words[index])) throw new Error("candidate display mismatch");
    assertCurrent(); this.ready = true;
  }
  take(revision: number, index: number, displayed: readonly string[], assertCurrent: () => void): string {
    if (this.closed || !this.ready || revision !== this.revision || !Number.isInteger(index) || index < 0 || index >= this.words.length || displayed.length !== this.words.length || displayed.some((word, i) => word !== this.words[i])) throw new Error("candidate selection expired");
    this.ready = false; const word = this.words[index]; this.revision++; assertCurrent(); return word;
  }
  suspend(): void { this.revision++; this.ready = false; }
  async hide(): Promise<void> { this.revision++; this.ready = false; this.words = []; if (!this.closed) await this.emit("hide-lookup-table"); }
  dispose(): void { this.revision++; this.ready = false; this.words = []; this.closed = true; this.listeners.clear(); }
}

type CandidateKeyboard = {
  constructor: { contextType?: unknown };
  m_keyboardDiv: HTMLElement | null;
  RenderStandardKeyboard(...args: unknown[]): Tree;
  TypeKeyInternal(key: Key): void;
  forceUpdate(callback?: () => void): void;
};
const OWNER = Symbol.for("keyboard-buddy.kb-swipe.candidate-owner.v1");

export class EnglishNativeBar {
  private readonly facade = new CandidateFacade();
  private readonly keyboard: CandidateKeyboard;
  private readonly assertCurrent: () => void;
  private readonly select: (word: string) => void;
  private readonly fail: (error: unknown) => void;
  private readonly ownerMarker: object;
  private readonly renderOriginal: CandidateKeyboard["RenderStandardKeyboard"];
  private readonly keyOriginal: CandidateKeyboard["TypeKeyInternal"];
  private readonly renderOwn: PropertyDescriptor | undefined;
  private readonly keyOwn: PropertyDescriptor | undefined;
  private readonly renderPatched: CandidateKeyboard["RenderStandardKeyboard"];
  private readonly keyPatched: CandidateKeyboard["TypeKeyInternal"];
  private alive = true;
  private matched = false;
  private revision: number | undefined;
  private operation = 0;
  private disposal?: Promise<void>;
  constructor(keyboard: CandidateKeyboard, assertCurrent: () => void, select: (word: string) => void, fail: (error: unknown) => void = () => {}) {
    this.keyboard = keyboard; this.assertCurrent = assertCurrent; this.select = select; this.fail = fail;
    const context = keyboard.constructor.contextType;
    if (!context || typeof context !== "object" || !("Provider" in context) || typeof keyboard.forceUpdate !== "function" || typeof keyboard.RenderStandardKeyboard !== "function" || typeof keyboard.TypeKeyInternal !== "function") throw new Error("native candidate component shape unsupported");
    const provider = (context as Context<unknown>).Provider;
    this.renderOriginal = keyboard.RenderStandardKeyboard; this.keyOriginal = keyboard.TypeKeyInternal;
    this.renderOwn = Object.getOwnPropertyDescriptor(keyboard, "RenderStandardKeyboard"); this.keyOwn = Object.getOwnPropertyDescriptor(keyboard, "TypeKeyInternal");
    this.ownerMarker = Object.freeze({ protocolVersion: 1, owner: "kb-swipe" });
    this.renderPatched = (...args) => {
      const tree = this.renderOriginal.apply(keyboard, args);
      if (!this.alive || !isValidElement(tree) || !Array.isArray(tree.props.children)) return tree;
      let count = 0;
      const children = tree.props.children.map((child: ReactNode) => {
        if (!isValidElement<Tree["props"]>(child) || !("bHasTrackpadHover" in child.props) || !("rgLayoutTouchCount" in child.props)) return child;
        count++; return createElement(provider, { value: this.facade, key: child.key ?? "kb-swipe-candidate-context" }, child);
      });
      this.matched = count === 1; return this.matched ? cloneElement(tree, undefined, children) : tree;
    };
    this.keyPatched = key => {
      if (!this.alive) { if (!/^IME_LUT_/.test(key.strKey)) this.keyOriginal.call(keyboard, key); return; }
      const match = /^IME_LUT_Select_(\d+)$/.exec(key.strKey);
      if (match) {
        try { if (this.revision === undefined) return; const word = this.facade.take(this.revision, Number(match[1]), this.displayed(), this.assertCurrent); this.invalidate(); this.select(word); }
        catch (error) { this.invalidate(); this.fail(error); }
        return;
      }
      this.invalidate(); if (!/^IME_LUT_/.test(key.strKey)) this.keyOriginal.call(keyboard, key);
    };
    const existing = Object.getOwnPropertyDescriptor(keyboard, OWNER)?.value;
    if (existing) throw new Error("candidate owner already present");
    Object.defineProperty(keyboard, OWNER, { configurable: true, value: this.ownerMarker });
    try { keyboard.RenderStandardKeyboard = this.renderPatched; keyboard.TypeKeyInternal = this.keyPatched; keyboard.forceUpdate(); }
    catch (error) { this.restore(); this.facade.dispose(); Reflect.deleteProperty(keyboard, OWNER); throw error; }
  }
  private displayed(): string[] { return Array.from(this.keyboard.m_keyboardDiv?.querySelectorAll("[data-key^=IME_LUT_Select_]") || [], node => node.textContent?.trim() || ""); }
  private invalidate(): void { this.operation++; this.revision = undefined; void this.facade.hide().catch(error => this.fail(error)); }
  suspend(): void { this.operation++; this.revision = undefined; this.facade.suspend(); }
  async show(words: readonly string[]): Promise<void> {
    if (!this.alive || !words.length) throw new Error("native candidate adapter closed");
    const operation = ++this.operation, deadline = performance.now() + 3000;
    const current = () => { if (!this.alive || operation !== this.operation) throw new Error("native candidate operation expired"); this.assertCurrent(); };
    try {
      while (!this.matched || !this.facade.hasLookupSubscriber) { current(); if (performance.now() >= deadline) throw new Error("native candidate subtree not ready"); await new Promise(resolve => setTimeout(resolve, 20)); }
      const revision = await this.facade.show(words, current);
      for (;;) { current(); const displayed = this.displayed(); if (displayed.length === words.length && displayed.every((word, index) => word === words[index])) { this.facade.markReady(revision, displayed, current); this.revision = revision; return; } if (performance.now() >= deadline) throw new Error("native candidate display not confirmed"); await new Promise(resolve => setTimeout(resolve, 20)); }
    } catch (error) { if (this.alive && operation === this.operation) this.invalidate(); throw error; }
  }
  private restore(): void {
    if (this.keyboard.RenderStandardKeyboard === this.renderPatched) { if (this.renderOwn) Object.defineProperty(this.keyboard, "RenderStandardKeyboard", this.renderOwn); else Reflect.deleteProperty(this.keyboard, "RenderStandardKeyboard"); }
    if (this.keyboard.TypeKeyInternal === this.keyPatched) { if (this.keyOwn) Object.defineProperty(this.keyboard, "TypeKeyInternal", this.keyOwn); else Reflect.deleteProperty(this.keyboard, "TypeKeyInternal"); }
  }
  dispose(): Promise<void> { return this.disposal ||= this.teardown(); }
  private async teardown(): Promise<void> { this.alive = false; this.operation++; this.revision = undefined; try { await this.facade.hide(); } catch (error) { this.fail(error); } this.facade.dispose(); this.restore(); if (Object.getOwnPropertyDescriptor(this.keyboard, OWNER)?.value === this.ownerMarker) Reflect.deleteProperty(this.keyboard, OWNER); }
}
