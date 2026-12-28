import { asRecord, discoverDocuments, findKeyboard, findPadButtons, type KeyboardBinding } from "./fiber-probe.ts";

const activeWatcherScans = new Set<() => void>();

export function triggerKeyboardGeometryScan(): void {
  for (const fn of activeWatcherScans) {
    try {
      fn();
    } catch {
      /* isolate watcher scan */
    }
  }
}

export interface NativeWatcher {
  stop(): void;
  scan(): void;
}

export function isTransientKbInjectedNode(node: Node | null | undefined): boolean {
  if (!node || node.nodeType !== 1) return false;
  const el = node as HTMLElement;
  if (
    el.hasAttribute?.("data-kb-injected") ||
    el.hasAttribute?.("data-kb-swipe-trail") ||
    el.hasAttribute?.("data-kb-pad-layer")
  ) {
    return true;
  }
  if (el.tagName === "DIV" && el.childElementCount === 1 && el.firstElementChild?.tagName?.toLowerCase() === "svg") {
    return true;
  }
  return false;
}

/**
 * O(1)-fast filter ensuring Steam Search result churn, Library scrolling, and Notification Toasts
 * outside `[id="virtual keyboard"]` never trigger redundant DOM scans or appearance reconciles.
 */
export function isVirtualKeyboardRelevantMutation(
  m: Pick<MutationRecord, "target" | "addedNodes" | "removedNodes">,
  allowQamHost = false,
): boolean {
  const targetEl = m.target && m.target.nodeType === 1 ? (m.target as HTMLElement) : null;
  if (targetEl && (isTransientKbInjectedNode(targetEl) || Boolean(targetEl.closest?.("[data-kb-injected]")))) {
    return false;
  }
  const insideKeyboard = Boolean(
    targetEl && (targetEl.id === "virtual keyboard" || Boolean(targetEl.closest?.('[id="virtual keyboard"]'))),
  );
  const checkList = (nodes: ArrayLike<Node>): boolean => {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n || n.nodeType !== 1 || isTransientKbInjectedNode(n)) continue;
      if (insideKeyboard) return true;
      const el = n as HTMLElement;
      if (el.id === "virtual keyboard" || Boolean(el.querySelector?.('[id="virtual keyboard"]'))) {
        return true;
      }
      if (allowQamHost && (el.hasAttribute?.("data-kb-qam-host") || Boolean(el.querySelector?.("[data-kb-qam-host]")))) {
        return true;
      }
    }
    return false;
  };
  return checkList(m.addedNodes) || checkList(m.removedNodes);
}

export function watchKeyboards(
  attached: (binding: KeyboardBinding) => void,
  detached: (binding: KeyboardBinding) => void,
  invalidated: (binding: KeyboardBinding, reason: "target" | "geometry") => void,
): NativeWatcher {
  const bindings = new Map<HTMLElement, { binding: KeyboardBinding; cleanup: () => void; checkGeometry: () => void }>();
  const observedDocs = new Map<Document, MutationObserver>();
  let nextId = 1;
  let stopped = false;
  let scanQueued = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const queueScan = () => {
    if (stopped || scanQueued) return;
    scanQueued = true;
    queueMicrotask(() => {
      scanQueued = false;
      scan();
    });
  };

  const observeDocuments = (docs: readonly Document[]) => {
    for (const doc of docs) {
      if (observedDocs.has(doc) || typeof MutationObserver === "undefined") continue;
      const target = doc.body || doc.documentElement;
      if (!target) continue;
      const observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (isVirtualKeyboardRelevantMutation(m, false)) {
            queueScan();
            return;
          }
        }
      });
      observer.observe(target, { childList: true, subtree: true });
      observedDocs.set(doc, observer);
    }
    for (const [doc, observer] of observedDocs) {
      if (!docs.includes(doc)) {
        observer.disconnect();
        observedDocs.delete(doc);
      }
    }
  };

  const scan = () => {
    if (stopped) return;
    const docs = discoverDocuments();
    observeDocuments(docs);
    const roots = new Set(docs.flatMap((owner) => Array.from(owner.querySelectorAll<HTMLElement>('[id="virtual keyboard"]'))));

    for (const root of roots) {
      const old = bindings.get(root);
      if (old && old.binding.keyboard.m_keyboardDiv.isConnected) {
        old.checkGeometry();
        continue;
      }
      if (old) {
        old.cleanup();
        bindings.delete(root);
        detached(old.binding);
      }
      const keyboard = findKeyboard(root);
      const manager = keyboard?.props?.VirtualKeyboardManager;
      if (!keyboard || !manager) continue;

      const hasAlphaKeysNow = () => Boolean(root.querySelector?.('[data-key="a"]') && root.querySelector?.('[data-key="d"]'));
      const measureEffectiveRect = () => {
        const panelEl = keyboard.m_keyboardDiv && keyboard.m_keyboardDiv !== root ? keyboard.m_keyboardDiv : root;
        return typeof panelEl.getBoundingClientRect === "function"
          ? panelEl.getBoundingClientRect()
          : root.getBoundingClientRect();
      };
      let rect = measureEffectiveRect();
      let hasAlpha = rect.width > 0 && rect.height > 0 && hasAlphaKeysNow();
      const binding: KeyboardBinding = {
        id: nextId++,
        root,
        keyboard,
        manager,
        padButtons: findPadButtons(root, keyboard),
      };
      const geometryChanged = () => {
        const next = measureEffectiveRect();
        const nextAlpha = next.width > 0 && next.height > 0 && hasAlphaKeysNow();
        if (
          Math.abs(next.x - rect.x) < 0.25 &&
          Math.abs(next.y - rect.y) < 0.25 &&
          Math.abs(next.width - rect.width) < 0.25 &&
          Math.abs(next.height - rect.height) < 0.25 &&
          nextAlpha === hasAlpha
        ) {
          return;
        }
        rect = next;
        hasAlpha = nextAlpha;
        invalidated(binding, "geometry");
      };
      const view = root.ownerDocument.defaultView;
      const resize = view && typeof view.ResizeObserver === "function" ? new view.ResizeObserver(geometryChanged) : undefined;
      resize?.observe(root);
      if (keyboard.m_keyboardDiv && keyboard.m_keyboardDiv !== root) resize?.observe(keyboard.m_keyboardDiv);
      view?.addEventListener("resize", geometryChanged);
      root.addEventListener?.("transitionend", geometryChanged);
      root.addEventListener?.("animationend", geometryChanged);
      const cleanup = () => {
        resize?.disconnect();
        view?.removeEventListener("resize", geometryChanged);
        root.removeEventListener?.("transitionend", geometryChanged);
        root.removeEventListener?.("animationend", geometryChanged);
      };
      bindings.set(root, { binding, cleanup, checkGeometry: geometryChanged });
      attached(binding);
    }

    for (const [root, entry] of bindings) {
      if (!roots.has(root) || !root.isConnected) {
        entry.cleanup();
        bindings.delete(root);
        detached(entry.binding);
      }
    }
  };

  activeWatcherScans.add(scan);
  scan();
  if (typeof window !== "undefined") timer = window.setInterval(scan, 1500);

  return {
    scan,
    stop() {
      if (stopped) return;
      stopped = true;
      activeWatcherScans.delete(scan);
      if (timer !== undefined) clearInterval(timer);
      for (const observer of observedDocs.values()) observer.disconnect();
      observedDocs.clear();
      for (const entry of bindings.values()) {
        entry.cleanup();
        detached(entry.binding);
      }
      bindings.clear();
    },
  };
}

export function isPinyinKeyboardLayout(
  binding: KeyboardBinding,
  fallbackLanguage?: "en" | "pinyin",
): boolean {
  const std = asRecord(binding.keyboard.state?.standardLayout);
  if (std) {
    const layoutId = std.layout;
    if (layoutId === 2 || layoutId === 3) return true;
    const token = String(std.locToken ?? std.name ?? "");
    if (/pinyin|chinese_simplified|chinese_traditional/i.test(token)) return true;
    if (typeof layoutId === "number" && layoutId !== 2 && layoutId !== 3) return false;
  }
  return fallbackLanguage === "pinyin";
}

export const COMPACT_SYM_OPEN_ATTR = "data-kb-sym-open";

export function isCompactSymbolPanelOpen(rootOrPanel: unknown, secondaryPanel?: unknown): boolean {
  for (const candidate of [rootOrPanel, secondaryPanel]) {
    const el = asRecord(candidate);
    if (!el) continue;
    if (typeof el.getAttribute === "function" && el.getAttribute(COMPACT_SYM_OPEN_ATTR) === "1") {
      return true;
    }
    if (typeof el.closest === "function") {
      const anc = asRecord(el.closest(`[${COMPACT_SYM_OPEN_ATTR}="1"]`));
      if (anc && typeof anc.getAttribute === "function" && anc.getAttribute(COMPACT_SYM_OPEN_ATTR) === "1") {
        return true;
      }
    }
    if (typeof el.querySelector === "function") {
      const found = asRecord(el.querySelector(`[${COMPACT_SYM_OPEN_ATTR}="1"]`));
      if (found && typeof found.getAttribute === "function" && found.getAttribute(COMPACT_SYM_OPEN_ATTR) === "1") {
        return true;
      }
    }
  }
  return false;
}

export type CompactSymbolPanelStateListener = (
  kbRoot: HTMLElement,
  panel: HTMLElement,
  isOpen: boolean,
) => void;

const compactSymStateListeners = new Set<CompactSymbolPanelStateListener>();

export function subscribeCompactSymbolPanelState(
  listener: CompactSymbolPanelStateListener,
): () => void {
  compactSymStateListeners.add(listener);
  return () => {
    compactSymStateListeners.delete(listener);
  };
}

export function notifyCompactSymbolPanelState(
  kbRoot: HTMLElement,
  panel: HTMLElement,
  isOpen: boolean,
): void {
  for (const fn of Array.from(compactSymStateListeners)) {
    try {
      fn(kbRoot, panel, isOpen);
    } catch {
      /* isolate subscriber */
    }
  }
}
