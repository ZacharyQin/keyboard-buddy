import type { KeyboardBuddyApp } from "../effect/runtime.ts";
import {
  applyClampedDomCursorStep,
  applyDomDeltaEdit,
  applyDomDeltaEditDetailed,
  applyDomForwardDeleteDetailed,
  asRecord,
  discoverDocuments,
  isEditableTextTarget,
} from "../osk-core/index.ts";
import type { LanInputActionEvent } from "../types.ts";

// SteamClient.Input.ControllerKeyboardSendText control byte protocol (verified on SteamOS VirtualKeyboardManager)
const GAMESCOPE_CTRL_BYTES: Record<string, string> = {
  Enter: "\x01",
  Backspace: "\x02",
  ArrowLeft: "\x03",
  ArrowRight: "\x04",
  ArrowUp: "\x05",
  ArrowDown: "\x06",
  Tab: "\t",
};

// USB HID Keyboard Usage IDs for ControllerKeyboardSetKeyState (Home=74, DeleteForward=76, End=77)
const HID_USAGE_KEYS: Record<string, number> = {
  Home: 74,
  Delete: 76,
  End: 77,
};

export interface LanExecutionEnv {
  getDocuments?: () => Document[];
  getActiveVkm?: () => Record<string, any> | undefined;
  getSteamInput?: () => {
    ControllerKeyboardSendText?: (text: string) => void;
    ControllerKeyboardSetKeyState?: (hidKey: number, down: boolean) => void;
  } | undefined;
}

function defaultGetActiveVkm(): Record<string, any> | undefined {
  try {
    const g = globalThis as Record<string, any>;
    const store = g.SteamUIStore;
    const activeWin = store?.ActiveWindowInstance ?? store?.WindowStore?.SteamUIWindows?.[0];
    if (activeWin?.VirtualKeyboardManager) return activeWin.VirtualKeyboardManager;
    const map = store?.m_mapWindowInstances;
    if (map && typeof map.values === "function") {
      for (const w of map.values()) {
        if (w?.VirtualKeyboardManager) return w.VirtualKeyboardManager;
      }
    }
  } catch {
    /* resilient outside SteamUI */
  }
  return undefined;
}

function defaultGetSteamInput() {
  try {
    const g = globalThis as Record<string, any>;
    return g.SteamClient?.Input;
  } catch {
    return undefined;
  }
}

export class LanInputController {
  private readonly app: KeyboardBuddyApp;
  private readonly env: Required<LanExecutionEnv>;
  private unsubActions?: () => void;
  private unsubConfig?: () => void;
  private lastEditable: unknown;
  private docListeners = new Map<Document, (ev: Event) => void>();
  private docScanTimer?: ReturnType<typeof setInterval>;
  private disposed = false;

  constructor(app: KeyboardBuddyApp, env: LanExecutionEnv = {}) {
    this.app = app;
    this.env = {
      getDocuments: env.getDocuments ?? discoverDocuments,
      getActiveVkm: env.getActiveVkm ?? defaultGetActiveVkm,
      getSteamInput: env.getSteamInput ?? defaultGetSteamInput,
    };
    this.attachFocusTrackers();
    this.unsubActions = this.app.subscribeLanInputAction((evt) => this.executeAction(evt));
    this.unsubConfig = this.app.subscribeLanConfig((st) => this.app.ingestServerState(st));
  }

  private attachFocusTrackers(): void {
    const syncDocs = () => {
      if (this.disposed) return;
      for (const doc of this.env.getDocuments()) {
        if (this.docListeners.has(doc)) continue;
        const onFocusIn = (ev: Event) => {
          const t = ev.target;
          if (isEditableTextTarget(t)) {
            this.lastEditable = t;
          }
        };
        try {
          doc.addEventListener("focusin", onFocusIn, true);
          this.docListeners.set(doc, onFocusIn);
        } catch {
          /* ignore cross-origin or detached docs */
        }
      }
    };
    syncDocs();
    this.docScanTimer = setInterval(syncDocs, 3000);
  }

  private resolveTargetEditable(vkm: Record<string, any> | undefined): unknown {
    const vkmInput = asRecord(vkm?.m_ActiveElementProps)?.m_elInput;
    if (isEditableTextTarget(vkmInput) && asRecord(vkmInput)?.isConnected !== false) {
      return vkmInput;
    }

    const docs = this.env.getDocuments();
    // 1. Prefer focused document's activeElement
    for (const d of docs) {
      try {
        if (typeof d.hasFocus === "function" && d.hasFocus() && isEditableTextTarget(d.activeElement)) {
          return d.activeElement;
        }
      } catch {
        /* ignore */
      }
    }
    // 2. Any connected document's activeElement
    for (const d of docs) {
      try {
        if (isEditableTextTarget(d.activeElement)) {
          return d.activeElement;
        }
      } catch {
        /* ignore */
      }
    }
    // 3. Last focused editable if still connected in DOM
    if (isEditableTextTarget(this.lastEditable) && asRecord(this.lastEditable)?.isConnected !== false) {
      return this.lastEditable;
    }
    return undefined;
  }

  private sendGamescopeKeyOrText(vkm: Record<string, any> | undefined, token: string): boolean {
    if (vkm && typeof vkm.HandleVirtualKeyDown === "function") {
      try {
        vkm.HandleVirtualKeyDown(token, false);
        return true;
      } catch {
        /* fall through to SteamClient.Input */
      }
    }
    const input = this.env.getSteamInput();
    const hid = HID_USAGE_KEYS[token];
    if (hid !== undefined && typeof input?.ControllerKeyboardSetKeyState === "function") {
      try {
        input.ControllerKeyboardSetKeyState(hid, true);
        input.ControllerKeyboardSetKeyState(hid, false);
        return true;
      } catch {
        /* fall through */
      }
    }
    if (typeof input?.ControllerKeyboardSendText === "function") {
      const wire = GAMESCOPE_CTRL_BYTES[token] ?? token;
      try {
        input.ControllerKeyboardSendText(wire);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  executeAction(evt: LanInputActionEvent): void {
    if (this.disposed) return;
    const vkm = this.env.getActiveVkm();
    const hasCustomVkmHandler = Boolean(
      vkm?.m_currentVirtualKeyboardRef &&
        (typeof vkm?.m_fnVROnTextEnteredOverride === "function" ||
          typeof asRecord(vkm?.m_ActiveElementProps)?.onTextEntered === "function"),
    );
    const editable = this.resolveTargetEditable(vkm);

    if (evt.kind === "delta") {
      const bs = Math.max(0, Math.min(512, Math.trunc(evt.bs ?? 0)));
      const text = typeof evt.text === "string" ? evt.text : "";
      if (bs === 0 && evt.committedViaIbus) {
        return;
      }
      if (bs === 0 && text.length === 0) return;

      // BrowserView / custom React VKM handler without direct DOM <input>
      if (hasCustomVkmHandler && !editable) {
        for (let i = 0; i < bs; i++) {
          this.sendGamescopeKeyOrText(vkm, "Backspace");
        }
        if (text.length > 0) {
          this.sendGamescopeKeyOrText(vkm, text);
        }
        return;
      }

      let remainingBs = bs;
      let shouldInsertText = text.length > 0;
      if (editable) {
        const res = applyDomDeltaEditDetailed(editable, bs, text);
        if (res.status === "handled" || res.status === "unknown" || res.status === "target_changed") {
          return;
        }
        remainingBs = Math.max(0, bs - res.backspacesApplied);
        if (res.textInserted) {
          shouldInsertText = false;
        }
      }

      for (let i = 0; i < remainingBs; i++) {
        this.sendGamescopeKeyOrText(vkm, "Backspace");
      }
      if (shouldInsertText && text.length > 0) {
        this.sendGamescopeKeyOrText(vkm, text);
      }
      return;
    }

    if (evt.kind === "key") {
      const key = String(evt.key || "");
      let count = Math.max(1, Math.min(32, Math.trunc(evt.count ?? 1)));
      if (!key) return;

      if (hasCustomVkmHandler && !editable) {
        if (key === "Delete") {
          for (let i = 0; i < count; i++) {
            const input = this.env.getSteamInput();
            if (typeof input?.ControllerKeyboardSetKeyState === "function") {
              input.ControllerKeyboardSetKeyState(HID_USAGE_KEYS.Delete, true);
              input.ControllerKeyboardSetKeyState(HID_USAGE_KEYS.Delete, false);
            } else {
              this.sendGamescopeKeyOrText(vkm, "ArrowRight");
              this.sendGamescopeKeyOrText(vkm, "Backspace");
            }
          }
          return;
        }
        for (let i = 0; i < count; i++) {
          this.sendGamescopeKeyOrText(vkm, key);
        }
        return;
      }

      if (editable) {
        const rec = asRecord(editable)!;
        const tag = String(rec.nodeName ?? rec.tagName ?? "").toUpperCase();
        if (key === "ArrowLeft" || key === "ArrowRight") {
          const signed = key === "ArrowLeft" ? -count : count;
          if (applyClampedDomCursorStep(editable, signed, false) === "handled") return;
        } else if (key === "Home" || key === "End") {
          if ((tag === "INPUT" || tag === "TEXTAREA") && typeof rec.setSelectionRange === "function") {
            const len = typeof rec.value === "string" ? rec.value.length : 0;
            const pos = key === "Home" ? 0 : len;
            rec.setSelectionRange(pos, pos, "none");
            return;
          }
        } else if (key === "Backspace") {
          const res = applyDomDeltaEditDetailed(editable, count, "");
          if (res.status === "handled" || res.status === "unknown" || res.status === "target_changed") return;
          count = Math.max(0, count - res.backspacesApplied);
          if (count === 0) return;
        } else if (key === "Delete") {
          const res = applyDomForwardDeleteDetailed(editable, count);
          if (res.status === "handled" || res.status === "unknown" || res.status === "target_changed") return;
          count = Math.max(0, count - res.deletedCount);
          if (count === 0) return;
        } else if (key === "Enter") {
          if (vkm?.m_currentVirtualKeyboardRef && asRecord(vkm?.m_ActiveElementProps)?.onEnterKeyPress) {
            this.sendGamescopeKeyOrText(vkm, "Enter");
            return;
          }
          if (tag === "TEXTAREA") {
            applyDomDeltaEdit(editable, 0, "\n");
            return;
          }
          try {
            const win = asRecord(asRecord(rec.ownerDocument)?.defaultView);
            const KeyEv = (win?.KeyboardEvent ?? globalThis.KeyboardEvent) as
              | (new (type: string, init?: Record<string, unknown>) => Event)
              | undefined;
            if (KeyEv && typeof rec.dispatchEvent === "function") {
              rec.dispatchEvent(
                new KeyEv("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }),
              );
              rec.dispatchEvent(
                new KeyEv("keyup", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }),
              );
            }
            const form = asRecord(rec.form);
            if (form && typeof form.requestSubmit === "function") {
              form.requestSubmit();
            }
            return;
          } catch {
            /* fall through */
          }
        }
      }

      // Gamescope / 3D Game / XWayland native fallback
      const input = this.env.getSteamInput();
      if (HID_USAGE_KEYS[key] !== undefined && typeof input?.ControllerKeyboardSetKeyState === "function") {
        for (let i = 0; i < count; i++) {
          input.ControllerKeyboardSetKeyState(HID_USAGE_KEYS[key], true);
          input.ControllerKeyboardSetKeyState(HID_USAGE_KEYS[key], false);
        }
        return;
      }
      if (key === "Delete") {
        for (let i = 0; i < count; i++) {
          this.sendGamescopeKeyOrText(vkm, "ArrowRight");
          this.sendGamescopeKeyOrText(vkm, "Backspace");
        }
        return;
      }
      for (let i = 0; i < count; i++) {
        this.sendGamescopeKeyOrText(vkm, key);
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.docScanTimer !== undefined) {
      clearInterval(this.docScanTimer);
      this.docScanTimer = undefined;
    }
    this.unsubActions?.();
    this.unsubActions = undefined;
    this.unsubConfig?.();
    this.unsubConfig = undefined;
    for (const [doc, fn] of this.docListeners.entries()) {
      try {
        doc.removeEventListener("focusin", fn, true);
      } catch {
        /* ignore */
      }
    }
    this.docListeners.clear();
  }
}
