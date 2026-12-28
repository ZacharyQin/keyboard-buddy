import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { Effect, Layer } from "effect";
import {
  commitCompactSymbolAction,
  COMPACT_SYM_PAGE_ATTR,
  guardImePreeditBeforeSymbol,
  hasActiveImePreedit,
  mountCompactSymbolPanel,
  PAD_BTN_CANCEL,
  PAD_BTN_DIR_DOWN,
  PAD_BTN_DIR_LEFT,
  PAD_BTN_DIR_RIGHT,
  PAD_BTN_DIR_UP,
  PAD_BTN_OK,
  PAD_BTN_SELECT,
  resolveSymbolEditableTarget,
} from "../src/appearance/compact-symbol-panel.ts";
import { buildOskStyleSheetText } from "../src/appearance/osk-stylesheet.ts";
import { bindAppearanceRuntimeApp, getAppearanceRuntimeApp } from "../src/appearance/softTriggerBridge.ts";
import { createKeyboardBuddyApp } from "../src/effect/runtime.ts";
import { KbEvents, KbRpc } from "../src/effect/services.ts";
import {
  applyDomDeltaEdit,
  applyDomDeltaEditDetailed,
  applyDomForwardDeleteDetailed,
} from "../src/osk-core/index.ts";
import { LanInputController } from "../src/lan/LanInputController.ts";
import {
  shouldAllowSimSpaceCursorScrub,
  stepSimulatorCompactSymbolKey,
} from "../src/appearance/sim-symbol-state.ts";
import { unbindAppearanceRuntimeApp } from "../src/appearance/softTriggerBridge.ts";
import { InputCoordinator } from "../src/swipe/InputCoordinator.ts";
import { OskAppearanceController } from "../src/appearance/OskAppearanceController.ts";
import { buildCompactRows, buildCompactSymbolRows, buildFullRows } from "../src/appearance/sim-layouts.ts";
import { buildLayoutPresetPatch, DEFAULT_APPEARANCE_CONFIG } from "../src/appearance/themes.ts";
import { SpaceCursorController } from "../src/cursor/SpaceCursorController.ts";
import { COMPACT_SYM_OPEN_ATTR, isCompactSymbolPanelOpen } from "../src/osk-core/index.ts";
import { DualPadSwipeCapture } from "../src/swipe/dual-pad-capture.ts";
import { NativeTouchCapture } from "../src/swipe/touch-capture.ts";

function createMockDomEnv() {
  const docListeners = new Map();

  function matchesSingleSelector(node, rawSel) {
    const sel = rawSel.trim();
    if (!sel || !node || node.nodeType !== 1) return false;
    if (sel.startsWith(":scope >")) {
      const rest = sel.slice(":scope >".length).trim();
      return matchesSingleSelector(node, rest);
    }
    // Check tag prefix if present
    const tagMatch = sel.match(/^[a-zA-Z0-9_-]+/);
    if (tagMatch && node.tagName !== tagMatch[0].toUpperCase()) {
      return false;
    }
    // Check class selectors (.foo)
    for (const cm of sel.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
      if (!node.classList.contains(cm[1])) return false;
    }
    // Check attribute selectors ([attr], [attr="val"], [attr^="val"])
    for (const am of sel.matchAll(/\[([A-Za-z0-9_:-]+)(?:(\^?=)"([^"]*)")?\]/g)) {
      const [, attrName, op, expected] = am;
      if (!node.hasAttribute(attrName)) return false;
      if (op === "=") {
        if (node.getAttribute(attrName) !== expected) return false;
      } else if (op === "^=") {
        if (!String(node.getAttribute(attrName) || "").startsWith(expected)) return false;
      }
    }
    return true;
  }

  function matchesSelector(node, selectorList) {
    return selectorList.split(",").some((part) => matchesSingleSelector(node, part));
  }

  function makeElement(tagName, docRef, rectOverride) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const styleProps = new Map();
    let customRect = rectOverride || { x: 0, y: 0, left: 0, top: 0, right: 460, bottom: 220, width: 460, height: 220 };
    let textVal = "";

    const styleObj = {
      flex: "",
      width: "",
      display: "",
      transform: "",
      setProperty(k, v) {
        styleProps.set(k, String(v));
      },
      getPropertyValue(k) {
        return styleProps.get(k) || "";
      },
      removeProperty(k) {
        styleProps.delete(k);
        if (k in this) this[k] = "";
      },
      get length() {
        return styleProps.size;
      },
    };

    const el = {
      nodeType: 1,
      tagName: String(tagName).toUpperCase(),
      nodeName: String(tagName).toUpperCase(),
      ownerDocument: docRef,
      parentElement: null,
      parentNode: null,
      children: [],
      isConnected: true,
      offsetWidth: customRect.width,
      offsetHeight: customRect.height,
      style: styleObj,
      get className() {
        return Array.from(classes).join(" ");
      },
      set className(v) {
        classes.clear();
        for (const token of String(v || "").split(/\s+/).filter(Boolean)) {
          classes.add(token);
        }
      },
      classList: {
        add(...tokens) {
          for (const t of tokens) if (t) classes.add(t);
        },
        remove(...tokens) {
          for (const t of tokens) classes.delete(t);
        },
        contains(t) {
          return classes.has(t);
        },
      },
      get childElementCount() {
        return this.children.length;
      },
      get firstChild() {
        return this.children[0] ?? null;
      },
      get firstElementChild() {
        return this.children[0] ?? null;
      },
      get textContent() {
        if (this.children.length === 0) return textVal;
        return textVal + this.children.map((c) => c.textContent || "").join("");
      },
      set textContent(v) {
        this.children = [];
        textVal = String(v ?? "");
      },
      setRect(r) {
        customRect = {
          x: r.left ?? r.x ?? 0,
          y: r.top ?? r.y ?? 0,
          left: r.left ?? r.x ?? 0,
          top: r.top ?? r.y ?? 0,
          right: (r.left ?? r.x ?? 0) + r.width,
          bottom: (r.top ?? r.y ?? 0) + r.height,
          width: r.width,
          height: r.height,
        };
        this.offsetWidth = r.width;
        this.offsetHeight = r.height;
      },
      getBoundingClientRect() {
        return { ...customRect };
      },
      setAttribute(k, v) {
        const sv = String(v);
        attrs.set(k, sv);
        if (k === "id") this.id = sv;
        if (k === "class") this.className = sv;
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
        if (k === "id") this.id = "";
      },
      get attributes() {
        return Array.from(attrs.entries()).map(([name, value]) => ({ name, value }));
      },
      appendChild(child) {
        if (child.parentElement) {
          const idx = child.parentElement.children.indexOf(child);
          if (idx >= 0) child.parentElement.children.splice(idx, 1);
        }
        child.parentElement = this;
        child.parentNode = this;
        child.isConnected = this.isConnected;
        this.children.push(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          child.parentElement = null;
          child.parentNode = null;
          child.isConnected = false;
        }
        return child;
      },
      remove() {
        if (this.parentElement) {
          this.parentElement.removeChild(this);
        }
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement ?? cur.parentNode ?? null;
        }
        return false;
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const trimmed = sel.trim();
        if (trimmed.startsWith(":scope >")) {
          const directSel = trimmed.slice(":scope >".length).trim();
          // Handle nested child combinator like `:scope > .a > .b`
          if (directSel.includes(">")) {
            const [firstPart, secondPart] = directSel.split(">").map((s) => s.trim());
            const out = [];
            for (const ch of this.children) {
              if (matchesSelector(ch, firstPart)) {
                for (const grand of ch.children) {
                  if (matchesSelector(grand, secondPart)) out.push(grand);
                }
              }
            }
            return out;
          }
          return this.children.filter((ch) => matchesSelector(ch, directSel));
        }
        const out = [];
        const walk = (parent) => {
          for (const ch of parent.children) {
            if (matchesSelector(ch, trimmed)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] ?? null;
      },
      addEventListener(type, fn, opts) {
        const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
        const list = listeners.get(type) || [];
        list.push({ fn, capture });
        listeners.set(type, list);
      },
      removeEventListener(type, fn, opts) {
        const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
        const list = listeners.get(type);
        if (!list) return;
        listeners.set(
          type,
          list.filter((item) => !(item.fn === fn && item.capture === capture)),
        );
      },
      _getListeners(type, capture) {
        return (listeners.get(type) || []).filter((item) => item.capture === capture);
      },
    };
    return el;
  }

  const doc = {
    nodeType: 9,
    title: "Steam Big Picture",
    visibilityState: "visible",
    activeElement: null,
    defaultView: null,
    hasFocus: () => true,
    createElement(tag) {
      return makeElement(tag, doc);
    },
    createElementNS(_ns, tag) {
      return makeElement(tag, doc);
    },
    addEventListener(type, fn, opts) {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      const list = docListeners.get(type) || [];
      list.push({ fn, capture });
      docListeners.set(type, list);
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      const list = docListeners.get(type);
      if (!list) return;
      docListeners.set(
        type,
        list.filter((item) => !(item.fn === fn && item.capture === capture)),
      );
    },
    querySelectorAll(sel) {
      return [doc.head, doc.body].flatMap((rootEl) => (rootEl ? rootEl.querySelectorAll(sel) : []));
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] ?? null;
    },
    dispatchBubblingEvent(target, type, init = {}) {
      let stopped = false;
      let immediateStopped = false;
      let defaultPrevented = false;
      const ev = {
        type,
        target,
        currentTarget: null,
        bubbles: true,
        cancelable: true,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          stopped = true;
          immediateStopped = true;
        },
        ...init,
      };

      const chain = [];
      let cur = target;
      while (cur && cur.nodeType === 1) {
        chain.unshift(cur);
        cur = cur.parentElement;
      }

      // Capture phase: doc -> ancestors -> target
      for (const item of (docListeners.get(type) || []).filter((l) => l.capture)) {
        ev.currentTarget = doc;
        item.fn(ev);
        if (immediateStopped) return ev;
      }
      if (!stopped) {
        for (const node of chain) {
          for (const item of node._getListeners(type, true)) {
            ev.currentTarget = node;
            item.fn(ev);
            if (immediateStopped) return ev;
          }
          if (stopped) return ev;
        }
      }

      // Bubble phase: target -> ancestors -> doc
      if (!stopped) {
        for (let i = chain.length - 1; i >= 0; i--) {
          const node = chain[i];
          for (const item of node._getListeners(type, false)) {
            ev.currentTarget = node;
            item.fn(ev);
            if (immediateStopped) return ev;
          }
          if (stopped) return ev;
        }
      }
      if (!stopped) {
        for (const item of (docListeners.get(type) || []).filter((l) => !l.capture)) {
          ev.currentTarget = doc;
          item.fn(ev);
          if (immediateStopped) return ev;
        }
      }
      return ev;
    },
  };

  doc.documentElement = makeElement("html", doc);
  doc.head = makeElement("head", doc);
  doc.body = makeElement("body", doc);
  doc.documentElement.append(doc.head, doc.body);
  doc.defaultView = {
    innerWidth: 854,
    innerHeight: 534,
    document: doc,
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      marginTop: "0px",
      marginBottom: "5px",
      getPropertyValue: () => "1",
    }),
    _winListeners: new Map(),
    addEventListener(type, fn) {
      const list = this._winListeners.get(type) || [];
      list.push(fn);
      this._winListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = this._winListeners.get(type) || [];
      this._winListeners.set(type, list.filter((f) => f !== fn));
    },
    dispatchWindowEvent(type) {
      for (const fn of Array.from(this._winListeners.get(type) || [])) {
        fn({ type });
      }
    },
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
    setInterval: (...args) => setInterval(...args),
    clearInterval: (...args) => clearInterval(...args),
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
  };

  return { doc, makeElement };
}

function buildMockSteamKeyboardDom(env) {
  const { doc } = env;
  const kbRoot = doc.createElement("div");
  kbRoot.setAttribute("id", "virtual keyboard");
  kbRoot.setRect({ left: 0, top: 0, width: 854, height: 534 });

  const panel = doc.createElement("div");
  panel.className = "Panel Keyboard Layout_schinese";
  panel.setAttribute("data-kb-osk-panel", "1");
  panel.setAttribute("data-kb-std-layout", "1");
  panel.setRect({ left: 196, top: 290, width: 462, height: 224 });

  const rowSpecs = [
    ["`", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "Backspace"],
    ["Tab", "q", "w", "e", "r", "t", "y", "u", "i", "o", "p", "[", "]", "\\"],
    ["CapsLock", "a", "s", "d", "f", "g", "h", "j", "k", "l", ";", "'", "Enter"],
    ["Shift", "z", "x", "c", "v", "b", "n", "m", ",", ".", "/", "Shift"],
    ["SwitchKeys_Steam", "SwitchKeys_Layout", " ", "ArrowLeft", "ArrowRight", "VKPaste", "VKClose"],
  ];

  const keyElementsById = new Map();
  const alphaGeomKeys = [];

  rowSpecs.forEach((keys, rIdx) => {
    const rowEl = doc.createElement("div");
    rowEl.className = `KeyboardRow Row_${rIdx} Panel`;
    rowEl.setAttribute("role", "row");
    rowEl.setAttribute("data-kb-row", String(rIdx));
    const rowTop = 295 + rIdx * 42;
    rowEl.setRect({ left: 201, top: rowTop, width: 452, height: 42 });

    keys.forEach((k, cIdx) => {
      const btn = doc.createElement("div");
      btn.setAttribute("role", "button");
      btn.setAttribute("data-key", k);
      btn.setAttribute("data-key-row", String(rIdx));
      btn.setAttribute("data-key-col", String(cIdx));
      const kx = 201 + cIdx * 32;
      btn.setRect({ left: kx, top: rowTop, width: 30, height: 38 });
      const face = doc.createElement("div");
      const sp = doc.createElement("span");
      sp.textContent = k;
      face.appendChild(sp);
      btn.appendChild(face);
      rowEl.appendChild(btn);
      if (!keyElementsById.has(k)) keyElementsById.set(k, btn);
      if (/^[a-z]$/.test(k)) {
        alphaGeomKeys.push({ key: k, x: kx, y: rowTop, width: 30, height: 38 });
      }
    });

    panel.appendChild(rowEl);
  });

  kbRoot.appendChild(panel);
  doc.body.appendChild(kbRoot);

  return {
    kbRoot,
    panel,
    keyElementsById,
    swipeGeometry: {
      keys: alphaGeomKeys,
      medianWidth: 30,
      touchScale: 1,
      rectToViewportScale: 1,
    },
  };
}

test("1. 10-column compact symbol panel mounts ?123 trigger, switches ?123 <-> #+= <-> ABC across Touch/Mouse/Trackpad/Gamepad, and covers all required high-frequency symbols", async () => {
  // 1A. Appearance Studio Preview parity: ?123 entry exists in 10-col compact layout and NEVER in 14-col full layout
  const compactZh = buildCompactRows("zh");
  const compactEn = buildCompactRows("en");
  const fullZh = buildFullRows("zh", "Paste");
  assert.equal(compactZh[4][0].id, "CompactSym123");
  assert.equal(compactZh[4][0].label, "?123");
  assert.equal(compactEn[4][0].id, "CompactSym123");
  assert.equal(fullZh.flat().some((k) => k.id === "CompactSym123"), false, "14-col full layout must stay 100% stock");

  // 1B. Exhaustive symbol coverage check across ?123 (page 123) and #+= (page sym2)
  const page123 = buildCompactSymbolRows("123").flat();
  const pageSym2 = buildCompactSymbolRows("sym2").flat();
  const page123Ids = new Set(page123.map((k) => k.id));
  const pageSym2Ids = new Set(pageSym2.map((k) => k.id));
  const combinedIds = new Set([...page123Ids, ...pageSym2Ids]);

  for (const requiredOn123 of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", ":", "/", ".", "-", "_", "@", "?", "!", ",", ";"]) {
    assert.equal(page123Ids.has(requiredOn123), true, `?123 page must directly expose "${requiredOn123}"`);
  }
  for (const requiredOnSym2 of ["~", "`", "#", "$", "%", "^", "&", "*", "(", ")", "+", "=", "[", "]", "{", "}", "\\", "|", "<", ">", "\"", "'"]) {
    assert.equal(pageSym2Ids.has(requiredOnSym2), true, `#+= page must expose "${requiredOnSym2}"`);
  }
  for (const highFreq of [":", "/", "-", ".", "@", "_", "~", "?", "=", "&", "#", "+", "*", "\"", "'", "(", ")", "[", "]", "\\"]) {
    assert.equal(combinedIds.has(highFreq), true, `Must cover CLI/URL/IP symbol "${highFreq}"`);
  }
  for (const fnKey of ["Backspace", "Enter", " ", "CompactSymABC", "Left", "Right", "Paste", "Close"]) {
    assert.equal(page123Ids.has(fnKey) && pageSym2Ids.has(fnKey), true, `Both symbol pages must expose "${fnKey}"`);
  }

  // 1C. Real DOM interaction across Touch, Mouse, Trackpad (vgp source=5/6), and Gamepad D-pad + A + L1/R1 + B
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel } = buildMockSteamKeyboardDom(env);
  const committed = [];
  const vkm = {
    ResetDeadKeyState() {},
    HandleVirtualKeyDown(key, shifted) {
      assert.equal(shifted, false, "literal symbol commits must never apply Shift mutation");
      committed.push(key);
    },
  };

  const sym = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    getCommitContext: () => ({ panel, doc, vkm }),
  });

  const trigger = panel.querySelector('[data-kb-injected="compact-sym-trigger"]');
  const symPanel = panel.querySelector('[data-kb-injected="compact-sym-panel"]');
  assert.ok(trigger, "?123 trigger must mount inside panel");
  assert.ok(symPanel, "symbol panel container must mount inside panel");
  assert.equal(sym.isOpen(), false);
  assert.equal(isCompactSymbolPanelOpen(kbRoot, panel), false);

  // Open via Touch tap on ?123 trigger
  const t0 = { identifier: 1, clientX: 210, clientY: 480, target: trigger };
  doc.dispatchBubblingEvent(trigger, "touchstart", { touches: [t0], changedTouches: [t0] });
  doc.dispatchBubblingEvent(trigger, "touchend", { touches: [], changedTouches: [t0] });
  assert.equal(sym.isOpen(), true);
  assert.equal(sym.getPage(), "123");
  assert.equal(panel.getAttribute(COMPACT_SYM_OPEN_ATTR), "1");
  assert.equal(panel.getAttribute(COMPACT_SYM_PAGE_ATTR), "123");

  // Type ":" and "/" via Touch, "-" via Trackpad click (source=5), "@" via Mouse
  const tapSymByTouch = (symId) => {
    const btn = symPanel.querySelector(`[data-kb-sym-key="${symId}"]`);
    assert.ok(btn, `Expected key ${symId} on page ${sym.getPage()}`);
    const touch = { identifier: 2, clientX: 0, clientY: 0, target: btn };
    doc.dispatchBubblingEvent(btn, "touchstart", { touches: [touch], changedTouches: [touch] });
    doc.dispatchBubblingEvent(btn, "touchend", { touches: [], changedTouches: [touch] });
  };
  tapSymByTouch(":");
  tapSymByTouch("/");

  const dashBtn = symPanel.querySelector('[data-kb-sym-key="-"]');
  doc.dispatchBubblingEvent(dashBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  doc.dispatchBubblingEvent(dashBtn, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });

  // Advance virtual clock guard not needed when using trackpad/gamepad or >=650ms; flip to #+= via Trackpad click on "#+="
  const moreBtn = symPanel.querySelector('[data-kb-sym-key="CompactSymMore"]');
  doc.dispatchBubblingEvent(moreBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 6, is_repeat: false } });
  doc.dispatchBubblingEvent(moreBtn, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 6, is_repeat: false } });
  assert.equal(sym.getPage(), "sym2");
  assert.equal(panel.getAttribute(COMPACT_SYM_PAGE_ATTR), "sym2");

  // Use Gamepad D-pad + A to type from #+= page!
  // First D-pad press wakes focus at (row=1, col=0 -> "+"), press Right twice -> "[" (col=2), press A (OK=1)
  sym.handleGamepadButton(PAD_BTN_DIR_RIGHT, true, false);
  sym.handleGamepadButton(PAD_BTN_DIR_RIGHT, false, false);
  sym.handleGamepadButton(PAD_BTN_DIR_RIGHT, true, false);
  sym.handleGamepadButton(PAD_BTN_DIR_RIGHT, false, false);
  sym.handleGamepadButton(PAD_BTN_DIR_RIGHT, true, false);
  sym.handleGamepadButton(PAD_BTN_DIR_RIGHT, false, false);
  sym.handleGamepadButton(PAD_BTN_OK, true, false);
  sym.handleGamepadButton(PAD_BTN_OK, false, false);

  // Flip back to ?123 via L1 bumper (button=5), then move D-pad Up to Row 0 and press A
  sym.handleGamepadButton(5, true, false);
  assert.equal(sym.getPage(), "123");
  sym.handleGamepadButton(PAD_BTN_DIR_UP, true, false);
  sym.handleGamepadButton(PAD_BTN_DIR_LEFT, true, false);
  sym.handleGamepadButton(PAD_BTN_DIR_DOWN, true, false);

  // Press Gamepad B (CANCEL=2) -> must return cleanly to ABC without closing OSK!
  const consumedCancel = sym.handleGamepadButton(PAD_BTN_CANCEL, true, false);
  assert.equal(consumedCancel, true);
  assert.equal(sym.isOpen(), false);
  assert.equal(isCompactSymbolPanelOpen(kbRoot, panel), false);
  assert.equal(committed.includes("VKClose"), false, "B button in symbol panel must return to ABC, not close OSK");
  assert.deepEqual(committed, [":", "/", "-", "["]);

  // Native SwitchKeys_123 button inside compact panel also upgrades directly to ?123 symbol panel
  const native123 = doc.createElement("div");
  native123.setAttribute("role", "button");
  native123.setAttribute("data-key", "SwitchKeys_123");
  panel.appendChild(native123);
  doc.dispatchBubblingEvent(native123, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 0, is_repeat: false } });
  assert.equal(sym.isOpen(), true);

  sym.dispose();
});

test("2. Touch swipe, Dual-Trackpad swipe, and Spacebar cursor scrub automatically yield while symbol panel is open and resume in 0ms on ABC", async () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel, keyElementsById, swipeGeometry } = buildMockSteamKeyboardDom(env);

  const analogCbs = new Set();
  const analogCb = (...args) => {
    for (const fn of Array.from(analogCbs)) fn(...args);
  };
  const padDownCbs = new Set();
  const padUpCbs = new Set();
  const padDownCb = (...args) => {
    for (const fn of Array.from(padDownCbs)) fn(...args);
  };
  const padUpCb = (...args) => {
    for (const fn of Array.from(padUpCbs)) fn(...args);
  };
  const kbNode = {
    m_keyboardDiv: panel,
    m_leftTrackpad: { active: true, x: 240, y: 345, lastElement: keyElementsById.get("q") },
    m_rightTrackpad: { active: false, x: 0, y: 0, lastElement: undefined },
    m_trackpadInput: {
      RegisterForAnalog(cb) {
        analogCbs.add(cb);
        return { Unregister() { analogCbs.delete(cb); } };
      },
      RegisterForGamepadButtonDown(cb) {
        padDownCbs.add(cb);
        return { Unregister() { padDownCbs.delete(cb); } };
      },
      RegisterForGamepadButtonUp(cb) {
        padUpCbs.add(cb);
        return { Unregister() { padUpCbs.delete(cb); } };
      },
    },
    TypeKey() {},
  };
  const binding = {
    id: 7,
    root: kbRoot,
    keyboard: kbNode,
    manager: { HandleVirtualKeyDown() {} },
    padButtons: { left: 19, right: 21 },
  };

  const touchSwipes = [];
  const padSwipes = [];
  let trailPointsDrawn = 0;
  const makeFeedback = () => ({
    point() {
      trailPointsDrawn += 1;
    },
    release() {},
    finish() {},
  });

  const touchCapture = new NativeTouchCapture(binding, swipeGeometry, {
    feedback: makeFeedback,
    isLayoutActive: () => true,
    syncGeometry: () => swipeGeometry,
    onComplete: (tr) => touchSwipes.push(tr),
  });
  const padCapture = new DualPadSwipeCapture(binding, swipeGeometry, {
    feedback: makeFeedback,
    handoffGraceMs: 0,
    isLayoutActive: () => true,
    syncGeometry: () => swipeGeometry,
    onComplete: (tr) => padSwipes.push(tr),
  });
  const arrowKeysDispatched = [];
  binding.manager.HandleVirtualKeyDown = (k) => {
    arrowKeysDispatched.push(k);
  };
  kbNode.props = { VirtualKeyboardManager: binding.manager };
  kbRoot.__reactFiber$mock = { stateNode: kbNode, return: null };

  const prevDoc2 = globalThis.document;
  const prevWin2 = globalThis.window;
  globalThis.document = doc;
  globalThis.window = doc.defaultView;

  const spaceCursor = new SpaceCursorController();
  spaceCursor.setState({ cursor: { spaceCursorEnabled: true } });
  assert.equal(spaceCursor.attached.size, 1, "SpaceCursorController must genuinely attach to kbRoot via watcher");

  const sym = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    getCommitContext: () => ({ panel, doc, kbNode, vkm: binding.manager }),
  });

  // Baseline on ABC: horizontal slide on Spacebar MUST latch scrub visual & emit ArrowRight!
  const spaceElBase = keyElementsById.get(" ");
  const sb0 = { identifier: 30, clientX: 310, clientY: 480, target: spaceElBase };
  const sb1 = { identifier: 30, clientX: 390, clientY: 480, target: spaceElBase };
  doc.dispatchBubblingEvent(spaceElBase, "touchstart", { touches: [sb0], changedTouches: [sb0] });
  doc.dispatchBubblingEvent(spaceElBase, "touchmove", { touches: [sb1], changedTouches: [sb1] });
  assert.equal(panel.getAttribute("data-kb-cursor-scrub"), "1", "Baseline ABC Spacebar slide must latch cursor scrub");
  assert.ok(arrowKeysDispatched.includes("ArrowRight"), "Baseline ABC Spacebar scrub must dispatch ArrowRight");

  // Opening ?123 MID-SCRUB must immediately abort the active Spacebar scrub in 0ms!
  sym.open("123");
  assert.equal(panel.getAttribute("data-kb-cursor-scrub"), null, "Opening ?123 mid-scrub must immediately abort active scrub");
  const prevArrowCount = arrowKeysDispatched.length;
  const sb2 = { identifier: 30, clientX: 450, clientY: 480, target: spaceElBase };
  doc.dispatchBubblingEvent(spaceElBase, "touchmove", { touches: [sb2], changedTouches: [sb2] });
  doc.dispatchBubblingEvent(spaceElBase, "touchend", { touches: [], changedTouches: [sb2] });
  assert.equal(arrowKeysDispatched.length, prevArrowCount, "Aborted Spacebar scrub must emit 0 extra arrow steps");
  sym.close();
  trailPointsDrawn = 0;

  const simulateFingerGlideQwert = () => {
    const qEl = keyElementsById.get("q");
    const keys = ["q", "w", "e", "r", "t"].map((id) => swipeGeometry.keys.find((k) => k.key === id));
    const startT = { identifier: 11, clientX: keys[0].x + 10, clientY: keys[0].y + 15, target: qEl };
    doc.dispatchBubblingEvent(qEl, "touchstart", { touches: [startT], changedTouches: [startT] });
    for (const k of keys.slice(1)) {
      const mt = { identifier: 11, clientX: k.x + 10, clientY: k.y + 15, target: qEl };
      doc.dispatchBubblingEvent(qEl, "touchmove", { touches: [mt], changedTouches: [mt] });
    }
    const endK = keys[keys.length - 1];
    const endT = { identifier: 11, clientX: endK.x + 10, clientY: endK.y + 15, target: qEl };
    doc.dispatchBubblingEvent(qEl, "touchend", { touches: [], changedTouches: [endT] });
  };

  const simulatePadGlideQwert = () => {
    const keys = ["q", "w", "e", "r", "t"].map((id) => swipeGeometry.keys.find((k) => k.key === id));
    kbNode.m_leftTrackpad.active = true;
    kbNode.m_leftTrackpad.x = keys[0].x + 10;
    kbNode.m_leftTrackpad.y = keys[0].y + 15;
    kbNode.m_leftTrackpad.lastElement = keyElementsById.get("q");
    padDownCb(19, 1, 0, false);
    padDownCb(20, 1, 0, false);
    keys.forEach((k, idx) => {
      kbNode.m_leftTrackpad.x = k.x + 10;
      kbNode.m_leftTrackpad.y = k.y + 15;
      analogCb(19, 0, -0.6 + idx * 0.25, 0.2);
    });
    padUpCb(20, 1, 0);
    padUpCb(19, 1, 0);
  };

  // Phase A: Open ?123 symbol panel -> Touch swipe, Pad swipe, and Spacebar cursor MUST all suspend cleanly!
  sym.open("123");
  assert.equal(isCompactSymbolPanelOpen(kbRoot, panel), true);

  simulateFingerGlideQwert();
  simulatePadGlideQwert();

  const spaceEl = keyElementsById.get(" ");
  const spTouch0 = { identifier: 33, clientX: 320, clientY: 480, target: spaceEl };
  const spTouch1 = { identifier: 33, clientX: 390, clientY: 480, target: spaceEl };
  doc.dispatchBubblingEvent(spaceEl, "touchstart", { touches: [spTouch0], changedTouches: [spTouch0] });
  doc.dispatchBubblingEvent(spaceEl, "touchmove", { touches: [spTouch1], changedTouches: [spTouch1] });
  assert.equal(panel.getAttribute("data-kb-cursor-scrub"), null, "Spacebar cursor scrub must suspend while symbol panel is open");
  doc.dispatchBubblingEvent(spaceEl, "touchend", { touches: [], changedTouches: [spTouch1] });

  assert.equal(touchSwipes.length, 0, "NativeTouchCapture must emit 0 swipes while symbol panel is open");
  assert.equal(padSwipes.length, 0, "DualPadSwipeCapture must emit 0 swipes while symbol panel is open");
  assert.equal(trailPointsDrawn, 0, "Zero swipe trail SVG points may be drawn while symbol panel is open");

  // Phase B: Return to ABC -> Touch swipe & Dual-Trackpad swipe resume immediately on the very next frame!
  sym.close();
  assert.equal(isCompactSymbolPanelOpen(kbRoot, panel), false);

  simulateFingerGlideQwert();
  assert.equal(touchSwipes.length, 1, "NativeTouchCapture must immediately resume after returning to ABC");
  assert.ok(trailPointsDrawn > 0, "Swipe trail feedback must immediately resume on ABC");

  const prevTrail = trailPointsDrawn;
  simulatePadGlideQwert();
  assert.equal(padSwipes.length, 1, "DualPadSwipeCapture must immediately resume after returning to ABC");
  assert.ok(trailPointsDrawn > prevTrail, "Trackpad swipe trail feedback must immediately resume on ABC");

  // Mid-flight cancellation: start an active touch glide AND a 120ms dual-pad handoff glide on ABC, then open ?123 BEFORE completion!
  const midPadSwipes = [];
  const handoffPadCapture = new DualPadSwipeCapture(binding, swipeGeometry, {
    handoffGraceMs: 120,
    isLayoutActive: () => true,
    syncGeometry: () => swipeGeometry,
    onComplete: (tr) => midPadSwipes.push(tr),
  });
  const prevTouchLen = touchSwipes.length;
  const qElMid = keyElementsById.get("q");
  const midKeys = ["q", "w", "e", "r"].map((id) => swipeGeometry.keys.find((k) => k.key === id));
  const mtStart = { identifier: 77, clientX: midKeys[0].x + 10, clientY: midKeys[0].y + 15, target: qElMid };
  doc.dispatchBubblingEvent(qElMid, "touchstart", { touches: [mtStart], changedTouches: [mtStart] });
  for (const mk of midKeys.slice(1)) {
    const mtm = { identifier: 77, clientX: mk.x + 10, clientY: mk.y + 15, target: qElMid };
    doc.dispatchBubblingEvent(qElMid, "touchmove", { touches: [mtm], changedTouches: [mtm] });
  }
  // Also release a pad glide so its 120ms bimanual handoff timer is actively ticking
  simulatePadGlideQwert();
  assert.equal(midPadSwipes.length, 0, "120ms handoff timer must still be pending");

  // Open ?123 mid-flight -> both in-flight touch glide and pending dual-pad handoff MUST cancel immediately!
  sym.open("123");
  const mtEnd = { identifier: 77, clientX: midKeys[3].x + 10, clientY: midKeys[3].y + 15, target: qElMid };
  doc.dispatchBubblingEvent(qElMid, "touchend", { touches: [], changedTouches: [mtEnd] });
  await new Promise((r) => setTimeout(r, 160));
  assert.equal(touchSwipes.length, prevTouchLen, "Opening ?123 mid-touch-glide must cancel active touch swipe");
  assert.equal(midPadSwipes.length, 0, "Opening ?123 during dual-pad handoff grace window must cancel pending pad swipe");
  handoffPadCapture.dispose();
  sym.close();

  // Resume check for SpaceCursorController after returning to ABC
  const sr0 = { identifier: 35, clientX: 310, clientY: 480, target: spaceEl };
  const sr1 = { identifier: 35, clientX: 395, clientY: 480, target: spaceEl };
  doc.dispatchBubblingEvent(spaceEl, "touchstart", { touches: [sr0], changedTouches: [sr0] });
  doc.dispatchBubblingEvent(spaceEl, "touchmove", { touches: [sr1], changedTouches: [sr1] });
  assert.equal(panel.getAttribute("data-kb-cursor-scrub"), "1", "Spacebar scrub must immediately resume on ABC");
  doc.dispatchBubblingEvent(spaceEl, "touchend", { touches: [], changedTouches: [sr1] });

  sym.dispose();
  touchCapture.dispose();
  padCapture.dispose();
  spaceCursor.dispose();
  globalThis.document = prevDoc2;
  globalThis.window = prevWin2;
});

test("3. Rime preedit guard & 4-tier literal commit fallback (VKM HandleVirtualKeyDown -> DOM editable -> IBus commit_text -> Gamescope SteamClient.Input)", async () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { panel } = buildMockSteamKeyboardDom(env);

  // Mount active .Row_IME simulating uncommitted Chinese Pinyin composition ("fuwu" -> "服务")
  const imeRow = doc.createElement("div");
  imeRow.className = "KeyboardRow Row_IME";
  const auxSlot = doc.createElement("div");
  auxSlot.setAttribute("data-kb-ime-aux", "1");
  auxSlot.textContent = "fu wu";
  const cand0 = doc.createElement("div");
  cand0.setAttribute("data-key", "IME_LUT_Select_0");
  cand0.textContent = "服务";
  imeRow.append(auxSlot, cand0);
  panel.appendChild(imeRow);
  panel.setAttribute("data-kb-has-ime", "1");
  panel.setAttribute("data-kb-ime-expanded", "1");

  let contextResetCalls = 0;
  let ibusClearCalls = 0;
  let deadKeyResets = 0;
  const vkmCommitted = [];

  const kbNode = {
    state: { standardLayout: { layout: 2, name: "schinese" } },
    context: {
      reset() {
        contextResetCalls += 1;
      },
    },
  };
  const vkm = {
    ResetDeadKeyState() {
      deadKeyResets += 1;
    },
    HandleVirtualKeyDown(txt, shifted) {
      vkmCommitted.push([txt, shifted]);
    },
  };

  assert.equal(hasActiveImePreedit(panel, kbNode), true);

  // Channel 1: VKM HandleVirtualKeyDown with active Rime preedit -> clears composition & dead-key state first!
  const r1 = await commitCompactSymbolAction("literal", ":", {
    panel,
    doc,
    kbNode,
    vkm,
    clearComposition: () => {
      ibusClearCalls += 1;
      return { ok: true };
    },
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.via, "vkm");
  assert.equal(r1.preeditCleared, true);
  assert.equal(contextResetCalls, 1);
  assert.equal(ibusClearCalls, 1);
  assert.equal(deadKeyResets, 1);
  assert.equal(panel.getAttribute("data-kb-ime-expanded"), null, "expanded candidate sheet must collapse on symbol commit");
  assert.deepEqual(vkmCommitted, [[":", false]]);

  // Simulate IBus clearing live IME candidates after r1 preedit clear
  imeRow.remove();
  panel.removeAttribute("data-kb-has-ime");

  // Channel 2: Focused DOM <input> caret-aware insertion, Backspace, and ArrowLeft/ArrowRight when VKM is unavailable
  const mockInput = {
    nodeType: 1,
    nodeName: "INPUT",
    tagName: "INPUT",
    type: "text",
    disabled: false,
    isConnected: true,
    value: "http://127.0.0.1/api",
    selectionStart: 16,
    selectionEnd: 16,
    ownerDocument: doc,
    setSelectionRange(s, e) {
      this.selectionStart = s;
      this.selectionEnd = e;
    },
    dispatchEvent() {
      return true;
    },
  };
  doc.activeElement = mockInput;

  for (const ch of [":", "8", "0", "8", "9"]) {
    const res = await commitCompactSymbolAction("literal", ch, { panel, doc });
    assert.equal(res.via, "dom");
  }
  assert.equal(mockInput.value, "http://127.0.0.1:8089/api");
  await commitCompactSymbolAction("backspace", undefined, { panel, doc });
  await commitCompactSymbolAction("literal", "0", { panel, doc });
  assert.equal(mockInput.value, "http://127.0.0.1:8080/api");

  await commitCompactSymbolAction("arrow-left", undefined, { panel, doc });
  assert.equal(mockInput.selectionStart, 20);
  await commitCompactSymbolAction("arrow-right", undefined, { panel, doc });
  assert.equal(mockInput.selectionStart, 21);

  // Channel 3: Cross-process BrowserView / Overlay without local DOM <input> or VKM -> falls back to ibusCommitText
  doc.activeElement = null;
  const ibusCommits = [];
  const r3 = await commitCompactSymbolAction("literal", "@", {
    panel,
    doc,
    commitViaIbus: async (txt) => {
      ibusCommits.push(txt);
      return { ok: true };
    },
  });
  assert.equal(r3.ok, true);
  assert.equal(r3.via, "ibus");
  assert.deepEqual(ibusCommits, ["@"]);

  // Channel 4: Gamescope SteamClient.Input fallback ONLY when IBus explicitly proves delivery: "not_executed"
  const gamescopeSent = [];
  const r4Lit = await commitCompactSymbolAction("literal", "~", {
    panel,
    doc,
    commitViaIbus: async () => ({ ok: false, delivery: "not_executed", error: "No IBus engine" }),
    getSteamInput: () => ({
      ControllerKeyboardSendText: (wire) => gamescopeSent.push(wire),
    }),
  });
  const r4MissingDelivery = await commitCompactSymbolAction("literal", "!", {
    panel,
    doc,
    commitViaIbus: async () => ({ ok: false, error: "Unannotated failure" }),
    getSteamInput: () => ({
      ControllerKeyboardSendText: (wire) => gamescopeSent.push(wire),
    }),
  });
  assert.equal(r4MissingDelivery.ok, false);
  assert.equal(r4MissingDelivery.ambiguous, true, "Missing delivery status must fail-closed without SteamClient.Input fallback");
  const r4Bs = await commitCompactSymbolAction("backspace", undefined, {
    panel,
    doc,
    getSteamInput: () => ({
      ControllerKeyboardSendText: (wire) => gamescopeSent.push(wire),
    }),
  });
  assert.equal(r4Lit.via, "steam-input");
  assert.equal(r4Bs.via, "steam-input");
  assert.deepEqual(gamescopeSent, ["~", "\x02"]);

  // Preedit guard standalone check (re-mount live candidate so hasActiveImePreedit is genuinely true)
  panel.appendChild(imeRow);
  assert.equal(
    await guardImePreeditBeforeSymbol({
      panel,
      kbNode: {
        context: {
          reset() {
            contextResetCalls += 1;
            imeRow.remove();
          },
        },
      },
    }),
    true,
  );
  assert.equal(contextResetCalls, 2);
});

test("4. OskAppearanceController 0-residue teardown when disabling compactLayout (14-col fallback), turning off appearance, or calling dispose()", async () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel } = buildMockSteamKeyboardDom(env);

  const vkmCalls = [];
  const mockWinInstance = {
    BrowserWindow: { document: doc },
    IsStandaloneKeyboardWindow: () => false,
    IsDesktopOverlayWindow: () => false,
    VirtualKeyboardManager: {
      m_bIsVirtualKeyboardShowing: { Value: true, Subscribe: () => ({ Unsubscribe() {} }) },
      m_bIsVirtualKeyboardModal: { Value: false, Set() {} },
      k_rgKeyboardLocations: ["center-bottom", "center-top"],
      m_iKeyboardLocation: 0,
      ShowVirtualKeyboard() {},
      HandleVirtualKeyDown(k) {
        vkmCalls.push(k);
      },
    },
  };

  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  globalThis.window = {
    ...doc.defaultView,
    setInterval: (...args) => setInterval(...args),
    clearInterval: (...args) => clearInterval(...args),
    SteamUIStore: {
      WindowStore: {
        SteamUIWindows: [mockWinInstance],
      },
    },
  };
  globalThis.document = doc;

  const ctrl = new OskAppearanceController();
  try {
    // 4A. Activate phone-compact (10-column compactLayout: true)
    ctrl.applyLivePatch({
      ...DEFAULT_APPEARANCE_CONFIG,
      ...buildLayoutPresetPatch("phone-compact"),
    });

    assert.equal(kbRoot.getAttribute("data-kb-compact"), "1");
    const trigger = panel.querySelector('[data-kb-injected="compact-sym-trigger"]');
    const symPanel = panel.querySelector('[data-kb-injected="compact-sym-panel"]');
    assert.ok(trigger, "compactLayout: true must mount compact-sym-trigger");
    assert.ok(symPanel, "compactLayout: true must mount compact-sym-panel");

    // Open ?123 and start holding Backspace
    const tOpen = { identifier: 1, clientX: 210, clientY: 480, target: trigger };
    doc.dispatchBubblingEvent(trigger, "touchstart", { touches: [tOpen], changedTouches: [tOpen] });
    doc.dispatchBubblingEvent(trigger, "touchend", { touches: [], changedTouches: [tOpen] });
    assert.equal(panel.getAttribute(COMPACT_SYM_OPEN_ATTR), "1");

    const bsBtn = symPanel.querySelector('[data-kb-sym-action="backspace"]');
    const tHoldBs = { identifier: 2, clientX: 620, clientY: 300, target: bsBtn };
    doc.dispatchBubblingEvent(bsBtn, "touchstart", { touches: [tHoldBs], changedTouches: [tHoldBs] });
    assert.equal(vkmCalls.filter((k) => k === "Backspace").length, 1);

    // 4B. Switch to 14-column balanced-float (compactLayout: false) mid-hold -> 0 symbol DOM residue & timer canceled!
    ctrl.applyLivePatch({
      ...buildLayoutPresetPatch("balanced-float"),
    });
    assert.equal(kbRoot.getAttribute("data-kb-compact"), null);
    assert.equal(kbRoot.getAttribute(COMPACT_SYM_OPEN_ATTR), null);
    assert.equal(panel.getAttribute(COMPACT_SYM_OPEN_ATTR), null);
    assert.equal(panel.getAttribute(COMPACT_SYM_PAGE_ATTR), null);
    assert.equal(panel.querySelector('[data-kb-injected="compact-sym-trigger"]'), null);
    assert.equal(panel.querySelector('[data-kb-injected="compact-sym-panel"]'), null);

    await new Promise((r) => setTimeout(r, 680));
    assert.equal(
      vkmCalls.filter((k) => k === "Backspace").length,
      1,
      "Teardown mid-Backspace-hold must cancel repeat timer with zero leaked Backspace ticks",
    );

    // 4C. Re-enable phone-compact, open #+=, then switch to native-docked & dispose() -> 100% pure stock DOM
    ctrl.applyLivePatch(buildLayoutPresetPatch("phone-compact"));
    const trigger2 = panel.querySelector('[data-kb-injected="compact-sym-trigger"]');
    assert.ok(trigger2, "Re-enabling phone-compact must cleanly remount trigger");
    doc.dispatchBubblingEvent(trigger2, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
    assert.equal(panel.getAttribute(COMPACT_SYM_OPEN_ATTR), "1");

    ctrl.applyLivePatch(buildLayoutPresetPatch("native-docked"));
    assert.equal(panel.querySelector("[data-kb-injected]"), null, "native-docked must remove 100% of injected nodes");
    assert.equal(kbRoot.getAttribute("data-kb-styled"), null);
    assert.equal(kbRoot.getAttribute("data-kb-compact"), null);
    assert.equal(kbRoot.getAttribute(COMPACT_SYM_OPEN_ATTR), null);

    ctrl.applyLivePatch({ ...buildLayoutPresetPatch("phone-compact"), enabled: true });
    assert.ok(panel.querySelector('[data-kb-injected="compact-sym-trigger"]'));
    ctrl.dispose();
    assert.equal(kbRoot.querySelector("[data-kb-injected]"), null, "dispose() must leave 0 injected nodes");
    assert.equal(kbRoot.getAttribute(COMPACT_SYM_OPEN_ATTR), null);
    assert.equal(panel.getAttribute(COMPACT_SYM_OPEN_ATTR), null);
  } finally {
    ctrl.dispose();
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});


test("5. [Astra B4 + K5 + M12 + K3] Non-destructive ?123 browsing preserves Rime preedit, idle Chinese layout fires 0 spurious resets, and Simulator/IME sheet stay 1:1 synchronized", async () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel } = buildMockSteamKeyboardDom(env);

  let contextResetCalls = 0;
  let ibusClearCalls = 0;
  const vkmCommitted = [];

  const kbNode = {
    state: {
      standardLayout: { layout: 2, name: "schinese", locToken: "#KeyboardLayout_Chinese_Simplified_Pinyin" },
      toggleStates: { Shift: 4, CapsLock: 2, Control: 1, Alt: 0, AltGr: 0 },
    },
    setState(updater) {
      this.state = typeof updater === "function" ? updater(this.state) : { ...this.state, ...updater };
    },
    context: {
      reset() {
        contextResetCalls += 1;
      },
    },
  };
  const vkm = {
    ResetDeadKeyState() {},
    HandleVirtualKeyDown(k, shifted) {
      vkmCommitted.push([k, shifted]);
    },
  };

  // 5A. [K5] Idle Chinese keyboard (Layout_schinese + layout=2 + kbNode.context present, or KeyboardImeUnavailable banner)
  // MUST return hasActiveImePreedit === false and fire ZERO context.reset / clearComposition calls!
  const unavailRow = doc.createElement("div");
  unavailRow.className = "KeyboardRow Row_IME KeyboardImeUnavailable";
  const unavailSp = doc.createElement("span");
  unavailSp.textContent = "IME Not available";
  unavailRow.appendChild(unavailSp);
  panel.appendChild(unavailRow);

  assert.equal(hasActiveImePreedit(panel, kbNode), false, "Idle Chinese layout must NEVER report active preedit");

  const sym = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    getCommitContext: () => ({
      panel,
      doc,
      kbNode,
      vkm,
      clearComposition: () => {
        ibusClearCalls += 1;
        return { ok: true, delivery: "committed" };
      },
    }),
  });

  sym.open("123");
  // Opening ?123 from Shift=4 (Held) / Control=1 (OneShot) clears transient Shift/Control while preserving CapsLock=2!
  assert.equal(kbNode.state.toggleStates.Shift, 0, "Transient Shift must clear when entering symbol panel");
  assert.equal(kbNode.state.toggleStates.Control, 0, "Transient Control must clear when entering symbol panel");
  assert.equal(kbNode.state.toggleStates.CapsLock, 2, "CapsLock must be preserved across symbol panel");

  const symPanel = panel.querySelector('[data-kb-injected="compact-sym-panel"]');
  const colonBtn = symPanel.querySelector('[data-kb-sym-key=":"]');
  doc.dispatchBubblingEvent(colonBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  doc.dispatchBubblingEvent(colonBtn, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  assert.equal(contextResetCalls, 0, "Idle Chinese layout symbol commit must fire 0 context.reset()");
  assert.equal(ibusClearCalls, 0, "Idle Chinese layout symbol commit must fire 0 ibusClearComposition()");
  assert.deepEqual(vkmCommitted, [[":", false]]);
  sym.close();
  unavailRow.remove();

  // 5B. [B4 + K3] Active Pinyin preedit ("ni" -> "你"): opening ?123, flipping ?123 <-> #+=, and returning via B/ABC
  // without typing any symbol MUST preserve preedit & candidates untouched while syncing expanded chevron!
  const imeChrome = doc.createElement("div");
  imeChrome.className = "kb-osk-ime-chrome";
  const expandBtn = doc.createElement("div");
  expandBtn.className = "kb-osk-ime-expand-btn";
  expandBtn.setAttribute("data-kb-visible", "1");
  expandBtn.setAttribute("data-kb-expanded", "1");
  imeChrome.appendChild(expandBtn);
  panel.appendChild(imeChrome);

  const imeRow = doc.createElement("div");
  imeRow.className = "KeyboardRow Row_IME";
  const cand = doc.createElement("div");
  cand.setAttribute("data-key", "IME_LUT_Select_0");
  cand.textContent = "你";
  imeRow.appendChild(cand);
  panel.appendChild(imeRow);
  panel.setAttribute("data-kb-has-ime", "1");
  panel.setAttribute("data-kb-ime-expanded", "1");

  assert.equal(hasActiveImePreedit(panel, kbNode), true);

  sym.open("123", true);
  assert.equal(panel.getAttribute("data-kb-ime-expanded"), null, "Expanded sheet collapses on open");
  assert.equal(expandBtn.getAttribute("data-kb-expanded"), null, "Expand chevron [data-kb-expanded] syncs in lockstep");
  sym.setPage("sym2");
  sym.setPage("123");
  sym.handleGamepadButton(PAD_BTN_CANCEL, true, false);
  sym.handleGamepadButton(PAD_BTN_CANCEL, false, false);

  assert.equal(sym.isOpen(), false);
  assert.equal(contextResetCalls, 0, "Browsing ?123 <-> #+= -> B without typing must NEVER clear active Pinyin preedit");
  assert.equal(ibusClearCalls, 0, "Browsing ?123 <-> #+= -> B without typing must NEVER call ibusClearComposition");

  // Now open ?123 again and ACTUALLY commit "/" -> preedit MUST clear cleanly before "/" commits!
  sym.open("123");
  const slashBtn = symPanel.querySelector('[data-kb-sym-key="/"]');
  doc.dispatchBubblingEvent(slashBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  doc.dispatchBubblingEvent(slashBtn, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  await sym.flushQueueForTests();
  assert.equal(contextResetCalls, 1, "Actual symbol commit with active preedit must reset context once");
  assert.equal(ibusClearCalls, 1, "Actual symbol commit with active preedit must await ibusClearComposition once");
  assert.deepEqual(vkmCommitted, [[":", false], ["/", false]]);

  // 5C. [M12 + K3] Behavioral Simulator Symbol State Machine & Stylesheet Z-Index Verification (zero source-regex!)
  const rows123 = buildCompactSymbolRows("123", "Paste");
  const rowsSym2 = buildCompactSymbolRows("sym2", "Paste");
  let simState = {
    simSymPage: null,
    typedText: "http://127.0.0.1/api",
    selectionStart: 16,
    selectionEnd: 16,
    tapPinyin: "ni",
    stagedWord: "",
    simPreedit: "ni",
    simCands: ["\u4f60", "\u62df"],
    imeExpanded: true,
    shifted: true,
    swipeEpoch: 3,
  };
  // Open ?123 -> flip #+= -> return ABC without typing: preedit "ni" & candidates stay 100% intact, swipeEpoch fenced!
  const sOpen = stepSimulatorCompactSymbolKey(simState, "CompactSym123", rows123);
  assert.equal(sOpen.handled, true);
  assert.equal(sOpen.canceledSwipePreview, true);
  assert.equal(sOpen.next.swipeEpoch, 4);
  assert.equal(sOpen.next.tapPinyin, "ni");
  assert.deepEqual(sOpen.next.simCands, ["\u4f60", "\u62df"]);
  const sMore = stepSimulatorCompactSymbolKey(sOpen.next, "CompactSymMore", rows123);
  assert.equal(sMore.next.simSymPage, "sym2");
  assert.equal(sMore.next.tapPinyin, "ni");
  const sBack = stepSimulatorCompactSymbolKey(sMore.next, "CompactSymABC", rowsSym2);
  assert.equal(sBack.next.simSymPage, null);
  assert.equal(sBack.next.tapPinyin, "ni");

  // Re-open ?123 and insert ":8080" at mid-string caret (offset 16, before "/api") -> clears preedit first & inserts at caret!
  let curSim = stepSimulatorCompactSymbolKey(sBack.next, "CompactSym123", rows123).next;
  for (const ch of [":", "8", "0", "9", "0"]) {
    const step = stepSimulatorCompactSymbolKey(curSim, ch, rows123);
    curSim = step.next;
  }
  assert.equal(curSim.tapPinyin, "");
  assert.equal(curSim.simCands.length, 0);
  assert.equal(curSim.typedText, "http://127.0.0.1:8090/api");
  assert.equal(curSim.selectionStart, 21);

  // Mid-string Left + Backspace + "8" edits ":8090" -> ":8080" at caret instead of deleting "/api" at tail!
  curSim = stepSimulatorCompactSymbolKey(curSim, "Left", rows123).next;
  assert.equal(curSim.selectionStart, 20);
  curSim = stepSimulatorCompactSymbolKey(curSim, "Backspace", rows123).next;
  assert.equal(curSim.typedText, "http://127.0.0.1:800/api");
  curSim = stepSimulatorCompactSymbolKey(curSim, "8", rows123).next;
  assert.equal(curSim.typedText, "http://127.0.0.1:8080/api");

  // Paste & Close on symbol page with active preedit BOTH clear uncommitted preedit without committing it!
  const withPreedit = { ...curSim, tapPinyin: "hao", simPreedit: "hao", simCands: ["\u597d"] };
  const afterPaste = stepSimulatorCompactSymbolKey(withPreedit, "Paste", rows123, { clipboardText: "?k=1" });
  assert.equal(afterPaste.canceledTapPinyin, true);
  assert.equal(afterPaste.next.tapPinyin, "");
  assert.equal(afterPaste.next.typedText, "http://127.0.0.1:808?k=10/api");
  const afterClose = stepSimulatorCompactSymbolKey(withPreedit, "Close", rows123);
  assert.equal(afterClose.canceledTapPinyin, true);
  assert.equal(afterClose.canceledSwipePreview, true);
  assert.equal(afterClose.next.simSymPage, null);
  assert.equal(afterClose.next.tapPinyin, "");
  assert.equal(afterClose.next.typedText, withPreedit.typedText, "Close must never auto-commit uncommitted preedit");

  // Spacebar cursor scrub is blocked on symbol pages and allowed only on ABC page
  assert.equal(shouldAllowSimSpaceCursorScrub("123", " ", true), false);
  assert.equal(shouldAllowSimSpaceCursorScrub("sym2", " ", true), false);
  assert.equal(shouldAllowSimSpaceCursorScrub(null, " ", true), true);

  const css = buildOskStyleSheetText();
  assert.match(css, /\[data-kb-ime-expanded="1"\] \[data-kb-ime-row="1"\][\s\S]*?z-index:\s*7\s*!important/);

  sym.dispose();
});

test("6. [Astra B5 + K15 + H14] Serial async preedit queue, session-generation abort, tri-state IBus no-double-commit, honest Enter/Paste/Close & strict DOM editable boundaries", async () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel } = buildMockSteamKeyboardDom(env);

  // 6A. Serial async ordering: slow clearComposition completes strictly BEFORE symbol commit, and subsequent taps serialize in FIFO order
  const liveLip = doc.createElement("div");
  liveLip.className = "kb-osk-ime-preedit-lip";
  liveLip.textContent = "ni hao";
  panel.appendChild(liveLip);

  const events = [];
  const seenExpectedTokens = [];
  let releaseSlowClear;
  const slowClearPromise = new Promise((resolve) => {
    releaseSlowClear = resolve;
  });

  const vkm = {
    ResetDeadKeyState() {},
    HandleVirtualKeyDown(k) {
      events.push(`vkm:${k}`);
    },
  };

  const sym = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    getCommitContext: () => ({
      panel,
      doc,
      vkm,
      clearComposition: async (expectedToken) => {
        seenExpectedTokens.push(expectedToken);
        events.push("clear:start");
        await slowClearPromise;
        liveLip.textContent = "";
        events.push("clear:done");
        return { ok: true, delivery: "committed" };
      },
    }),
  });

  sym.open("123");
  const symPanel = panel.querySelector('[data-kb-injected="compact-sym-panel"]');
  const tapViaPad = (id) => {
    const b = symPanel.querySelector(`[data-kb-sym-key="${id}"]`);
    doc.dispatchBubblingEvent(b, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
    doc.dispatchBubblingEvent(b, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  };
  tapViaPad(":");
  tapViaPad("8");
  await Promise.resolve();
  assert.deepEqual(events, ["clear:start"], "Neither ':' nor '8' may overtake in-flight clearComposition");
  assert.deepEqual(seenExpectedTokens, ["ni hao"], "clearComposition must forward snapshot expectedToken");

  releaseSlowClear();
  await sym.flushQueueForTests();
  assert.deepEqual(events, ["clear:start", "clear:done", "vkm::", "vkm:8"]);

  // 6B. Session-generation abort (K15): closing symbol panel while async preedit/IBus RPC is in flight cancels late commit!
  liveLip.textContent = "zhong";
  let releaseCanceledClear;
  const slowClear2 = new Promise((resolve) => {
    releaseCanceledClear = resolve;
  });
  const sym2 = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    getCommitContext: () => ({
      panel,
      doc,
      vkm,
      clearComposition: async () => {
        await slowClear2;
        liveLip.textContent = "";
        return { ok: true, delivery: "committed" };
      },
    }),
  });
  sym2.open("123");
  const sp2 = panel.querySelector('[data-kb-injected="compact-sym-panel"]');
  const atBtn = sp2.querySelector('[data-kb-sym-key="@"]');
  doc.dispatchBubblingEvent(atBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  doc.dispatchBubblingEvent(atBtn, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });

  await Promise.resolve();
  sym2.close();
  releaseCanceledClear();
  await sym2.flushQueueForTests();
  assert.equal(events.includes("vkm:@"), false, "Closing symbol panel must abort in-flight async commit");

  // Input target switch mid-await (A -> B, A -> null, null -> A) aborts late DOM fallback write!
  const inputA = { nodeType: 1, nodeName: "INPUT", tagName: "INPUT", type: "text", disabled: false, readOnly: false, isConnected: true, value: "A", selectionStart: 1, selectionEnd: 1, ownerDocument: doc, setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; }, dispatchEvent() { return true; } };
  const inputB = { nodeType: 1, nodeName: "INPUT", tagName: "INPUT", type: "text", disabled: false, readOnly: false, isConnected: true, value: "B", selectionStart: 1, selectionEnd: 1, ownerDocument: doc, setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; }, dispatchEvent() { return true; } };
  doc.activeElement = inputA;
  liveLip.textContent = "shi";
  let releaseTargetSwitchClear;
  const slowClearTarget = new Promise((resolve) => { releaseTargetSwitchClear = resolve; });
  const symTarget = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    getCommitContext: () => ({
      panel,
      doc,
      clearComposition: async () => {
        await slowClearTarget;
        liveLip.textContent = "";
        return { ok: true, delivery: "committed" };
      },
    }),
  });
  symTarget.open("123");
  const spT = panel.querySelector('[data-kb-injected="compact-sym-panel"]');
  const qmBtn = spT.querySelector('[data-kb-sym-key="?"]');
  doc.dispatchBubblingEvent(qmBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  doc.dispatchBubblingEvent(qmBtn, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  await Promise.resolve();
  doc.activeElement = inputB;
  releaseTargetSwitchClear();
  await symTarget.flushQueueForTests();
  assert.equal(inputA.value, "A");
  assert.equal(inputB.value, "B", "Target switch mid-await must abort stale queued write onto new input");
  doc.activeElement = null;
  liveLip.remove();
  symTarget.dispose();
  sym.dispose();
  sym2.dispose();

  // 6C. Tri-state IBus outcome: unknown_after_send or rejected RPC MUST NEVER double-commit via SteamClient.Input!
  const gamescopeOut = [];
  const resUnknown = await commitCompactSymbolAction("literal", "#", {
    panel,
    doc,
    commitViaIbus: async () => ({ ok: false, delivery: "unknown_after_send", error: "Timed out reading reply" }),
    getSteamInput: () => ({
      ControllerKeyboardSendText: (t) => gamescopeOut.push(t),
    }),
  });
  assert.equal(resUnknown.ok, false);
  assert.equal(resUnknown.ambiguous, true);
  assert.equal(gamescopeOut.length, 0, "unknown_after_send must NEVER fall through to SteamClient.Input");

  const resThrown = await commitCompactSymbolAction("literal", "$", {
    panel,
    doc,
    commitViaIbus: async () => {
      throw new Error("Decky bridge timeout");
    },
    getSteamInput: () => ({
      ControllerKeyboardSendText: (t) => gamescopeOut.push(t),
    }),
  });
  assert.equal(resThrown.ok, false);
  assert.equal(resThrown.ambiguous, true);
  assert.equal(gamescopeOut.length, 0, "Rejected IBus RPC must NEVER double-send via SteamClient.Input");

  const resNotExec = await commitCompactSymbolAction("literal", "%", {
    panel,
    doc,
    commitViaIbus: async () => ({ ok: false, delivery: "not_executed", error: "Socket missing" }),
    getSteamInput: () => ({
      ControllerKeyboardSendText: (t) => gamescopeOut.push(t),
    }),
  });
  assert.equal(resNotExec.ok, true);
  assert.equal(resNotExec.via, "steam-input");
  assert.deepEqual(gamescopeOut, ["%"]);

  // 6D. [H14] Strict DOM editable boundaries: unfocused doc, readOnly input, and execCommand===false must NOT claim handled!
  const unfocusedDoc = {
    nodeType: 9,
    hasFocus: () => false,
    activeElement: {
      nodeType: 1,
      nodeName: "INPUT",
      tagName: "INPUT",
      type: "text",
      disabled: false,
      readOnly: false,
      isConnected: true,
      value: "untouched",
    },
  };
  assert.equal(resolveSymbolEditableTarget(undefined, unfocusedDoc, undefined), undefined, "Unfocused background doc must be rejected");

  const readOnlyInput = {
    nodeType: 1,
    nodeName: "INPUT",
    tagName: "INPUT",
    type: "text",
    disabled: false,
    readOnly: true,
    isConnected: true,
    value: "locked",
  };
  doc.activeElement = readOnlyInput;
  assert.equal(resolveSymbolEditableTarget(undefined, doc, panel), undefined, "readOnly input must be rejected");
  assert.equal(applyDomDeltaEdit(readOnlyInput, 0, "x"), "unhandled", "applyDomDeltaEdit must reject readOnly input");
  assert.equal(readOnlyInput.value, "locked");

  const failingCe = {
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    isContentEditable: true,
    isConnected: true,
    ownerDocument: {
      execCommand: () => false,
    },
  };
  assert.equal(applyDomDeltaEdit(failingCe, 0, ":"), "unhandled", "execCommand returning false must report unhandled");

  // Honest single-line <input> Enter & missing-VKM Paste/Close
  const plainSingleInput = {
    nodeType: 1,
    nodeName: "INPUT",
    tagName: "INPUT",
    type: "text",
    disabled: false,
    readOnly: false,
    isConnected: true,
    value: "abc",
    ownerDocument: doc,
    dispatchEvent() {
      return true; // not preventDefaulted
    },
  };
  doc.activeElement = plainSingleInput;
  const enterUnhandled = await commitCompactSymbolAction("enter", undefined, { panel, doc });
  assert.equal(enterUnhandled.ok, false, "Unconsumed synthetic Enter on single-line <input> without SteamClient.Input must not claim ok:true");
  const pasteNoVkm = await commitCompactSymbolAction("paste", undefined, { panel, doc });
  const closeNoVkm = await commitCompactSymbolAction("dismiss", undefined, { panel, doc });
  assert.equal(pasteNoVkm.ok, false);
  assert.equal(closeNoVkm.ok, false);
  doc.activeElement = null;

  // [K15] OskAppearanceController.dispose() pairs unbindAppearanceRuntimeApp cleanly
  const dummyApp = { teardownSoftTrigger: async () => {} };
  const ctrl = new OskAppearanceController(dummyApp);
  assert.equal(getAppearanceRuntimeApp(), dummyApp);
  ctrl.dispose();
  assert.equal(getAppearanceRuntimeApp(), undefined, "dispose() must release activeAppearanceApp reference");
  bindAppearanceRuntimeApp(undefined);
});

test("7. [Astra B6 + K9 + M11 + M14] Cross-boundary Backspace release (mouse/trackpad outside panel), single repeat source, multi-touch rejection, and slide-out cancel", async () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel } = buildMockSteamKeyboardDom(env);

  const vkmCalls = [];
  const vkm = {
    ResetDeadKeyState() {},
    HandleVirtualKeyDown(k) {
      vkmCalls.push(k);
    },
  };

  const sym = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    getCommitContext: () => ({ panel, doc, vkm }),
  });
  sym.open("123");
  const symPanel = panel.querySelector('[data-kb-injected="compact-sym-panel"]');
  symPanel.setRect({ left: 196, top: 290, width: 462, height: 224 });
  const bsBtn = symPanel.querySelector('[data-kb-sym-action="backspace"]');
  bsBtn.setRect({ left: 590, top: 294, width: 64, height: 38 });
  const colonBtn = symPanel.querySelector('[data-kb-sym-key=":"]');
  colonBtn.setRect({ left: 200, top: 336, width: 42, height: 40 });
  const slashBtn = symPanel.querySelector('[data-kb-sym-key="/"]');
  slashBtn.setRect({ left: 246, top: 336, width: 42, height: 40 });

  // 7A. Mouse holds Backspace, drags OUTSIDE panel, and releases mouseup on document.body -> 0 runaway repeats across 680ms!
  vkmCalls.length = 0;
  doc.dispatchBubblingEvent(bsBtn, "mousedown", { button: 0, clientX: 610, clientY: 310 });
  assert.equal(vkmCalls.length, 1);
  doc.dispatchBubblingEvent(doc.body, "mousemove", { button: 0, buttons: 1, clientX: 40, clientY: 40 });
  doc.dispatchBubblingEvent(doc.body, "mouseup", { button: 0, clientX: 40, clientY: 40 });
  await new Promise((r) => setTimeout(r, 680));
  assert.equal(vkmCalls.length, 1, "Mouse release outside panel must halt Backspace repeat completely");

  // 7B. Trackpad holds Backspace (source=5, button=1), native is_repeat:true fires (must NOT double-fire!),
  // then cursor moves outside panel and vgp_onbuttonup fires on document.body -> 0 runaway repeats across 680ms!
  vkmCalls.length = 0;
  doc.dispatchBubblingEvent(bsBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  assert.equal(vkmCalls.length, 1);
  // Native VGP repeat burst must be ignored so our single timer owns the cadence
  doc.dispatchBubblingEvent(bsBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: true } });
  doc.dispatchBubblingEvent(bsBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: true } });
  assert.equal(vkmCalls.length, 1, "Native VGP is_repeat must not double-fire Backspace");
  // Release outside panel on doc.body
  doc.dispatchBubblingEvent(doc.body, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  await new Promise((r) => setTimeout(r, 680));
  assert.equal(vkmCalls.length, 1, "Trackpad buttonup outside panel must halt Backspace repeat completely");

  // Window blur while holding Backspace also halts repeat timer cleanly
  vkmCalls.length = 0;
  doc.dispatchBubblingEvent(bsBtn, "mousedown", { button: 0, clientX: 610, clientY: 310 });
  assert.equal(vkmCalls.length, 1);
  doc.defaultView.dispatchWindowEvent("blur");
  await new Promise((r) => setTimeout(r, 680));
  assert.equal(vkmCalls.length, 1, "Window blur mid-Backspace-hold must halt repeat timer");

  // 7C. Multi-touch exclusivity (K9): 2nd finger while 1st finger holds ':' must NOT hijack active touch or commit '/'
  vkmCalls.length = 0;
  const f1Down = { identifier: 101, clientX: 215, clientY: 350, target: colonBtn };
  const f2Down = { identifier: 202, clientX: 260, clientY: 350, target: slashBtn };
  doc.dispatchBubblingEvent(colonBtn, "touchstart", { touches: [f1Down], changedTouches: [f1Down] });
  doc.dispatchBubblingEvent(slashBtn, "touchstart", { touches: [f1Down, f2Down], changedTouches: [f2Down] });
  doc.dispatchBubblingEvent(slashBtn, "touchend", { touches: [f1Down], changedTouches: [f2Down] });
  assert.deepEqual(vkmCalls, [], "Second finger must be ignored while first finger owns press");
  doc.dispatchBubblingEvent(colonBtn, "touchend", { touches: [], changedTouches: [f1Down] });
  assert.deepEqual(vkmCalls, [":"]);

  // 7D. Finger slide-out cancel (K9): press ':', slide outside symbol panel bounds, release outside -> 0 commits!
  vkmCalls.length = 0;
  const s0 = { identifier: 303, clientX: 215, clientY: 350, target: colonBtn };
  const sOut = { identifier: 303, clientX: 30, clientY: 120, target: colonBtn };
  doc.dispatchBubblingEvent(colonBtn, "touchstart", { touches: [s0], changedTouches: [s0] });
  assert.equal(colonBtn.getAttribute("data-kb-sym-pressed"), "1");
  doc.dispatchBubblingEvent(colonBtn, "touchmove", { touches: [sOut], changedTouches: [sOut] });
  assert.equal(colonBtn.getAttribute("data-kb-sym-pressed"), null, "Sliding outside panel must clear pressed highlight");
  doc.dispatchBubblingEvent(doc.body, "touchend", { touches: [], changedTouches: [sOut] });
  assert.deepEqual(vkmCalls, [], "Releasing finger outside symbol panel must cancel tap with 0 commits");

  sym.dispose();
});

test("8. [Astra H11 + H12 + H13 + K10 + K11 + K13 + H15] Docked non-activation, hidden-OSK trigger focus cleanup, paired B-up consumption, passiveTouchFocus pure-gamepad loop, and in-flight swipe RPC cancellation", async () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel, keyElementsById, swipeGeometry } = buildMockSteamKeyboardDom(env);

  const committed = [];
  const padDownCbs = new Set();
  const padUpCbs = new Set();
  const padDownCb = (...args) => {
    for (const fn of Array.from(padDownCbs)) fn(...args);
  };
  const padUpCb = (...args) => {
    for (const fn of Array.from(padUpCbs)) fn(...args);
  };
  let navEnabled = true;

  const vkm = {
    m_bIsVirtualKeyboardShowing: { Value: true, Subscribe: () => ({ Unsubscribe() {} }) },
    m_bIsVirtualKeyboardModal: { Value: false, Set() {} },
    k_rgKeyboardLocations: ["center-bottom", "center-top"],
    m_iKeyboardLocation: 0,
    ShowVirtualKeyboard() {},
    ResetDeadKeyState() {},
    HandleVirtualKeyDown(k) {
      committed.push(k);
    },
  };

  const kbNode = {
    m_keyboardDiv: panel,
    props: { VirtualKeyboardManager: vkm },
    state: {
      standardLayout: { layout: 0, name: "qwerty" },
      toggleStates: { Shift: 0, CapsLock: 0, Control: 0, Alt: 0, AltGr: 0 },
    },
    m_leftTrackpad: { active: false, x: 0, y: 0, lastElement: undefined },
    m_rightTrackpad: { active: false, x: 0, y: 0, lastElement: undefined },
    m_keyboardNavRef: {
      current: {
        NavTree: () => ({
          BIsEnabled: () => navEnabled,
          BIsActive: () => false,
          SetIsEnabled: (v) => {
            navEnabled = Boolean(v);
          },
        }),
      },
    },
    HandleTrackpadClick() {},
    TypeKey() {},
    m_trackpadInput: {
      RegisterForAnalog: () => ({ Unregister() {} }),
      RegisterForGamepadButtonDown(cb) {
        padDownCbs.add(cb);
        return { Unregister() { padDownCbs.delete(cb); } };
      },
      RegisterForGamepadButtonUp(cb) {
        padUpCbs.add(cb);
        return { Unregister() { padUpCbs.delete(cb); } };
      },
    },
  };
  kbRoot.__reactFiber$mock = { stateNode: kbNode, return: null };

  // 8A. [H12 + K13] Hidden-OSK trigger focus cleanup & non-OK trackpad source filter
  const standaloneSym = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    getCommitContext: () => ({ panel, doc, vkm, kbNode }),
  });

  // Focus ?123 trigger via D-pad Left from SwitchKeys_Steam while panel is closed
  const emojiKey = keyElementsById.get("SwitchKeys_Steam");
  doc.dispatchBubblingEvent(emojiKey, "vgp_onbuttondown", { detail: { button: PAD_BTN_DIR_LEFT, source: 0, is_repeat: false } });
  doc.dispatchBubblingEvent(emojiKey, "vgp_onbuttonup", { detail: { button: PAD_BTN_DIR_LEFT, source: 0, is_repeat: false } });
  assert.equal(standaloneSym.isTriggerFocused(), true);
  assert.equal(standaloneSym.isOpen(), false);

  // Hide keyboard while triggerFocused===true and openState===false -> MUST clear triggerFocused so background keys are never eaten!
  standaloneSym.syncHostState(false, true);
  assert.equal(standaloneSym.isTriggerFocused(), false, "Hiding OSK must clear triggerFocused even when openState was false");
  const bgOkEv = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 0, is_repeat: false } });
  assert.equal(bgOkEv.defaultPrevented, false, "Hidden OSK must never intercept background gamepad buttons");

  // Restore visible host state & verify K13: source=5 with button=PAD_BTN_CANCEL (2) must NOT trigger key
  standaloneSym.syncHostState(true, true);
  standaloneSym.open("123");
  const sp = panel.querySelector('[data-kb-injected="compact-sym-panel"]');
  const atKey = sp.querySelector('[data-kb-sym-key="@"]');
  doc.dispatchBubblingEvent(atKey, "vgp_onbuttondown", { detail: { button: PAD_BTN_CANCEL, source: 5, is_repeat: false } });
  assert.deepEqual(committed, [], "Trackpad source=5 with non-OK button must not execute symbol key");

  // [H13 / K11] Paired B down + B up edge consumption when exiting symbol panel!
  const bDownEv = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttondown", { detail: { button: PAD_BTN_CANCEL, source: 0, is_repeat: false } });
  assert.equal(bDownEv.defaultPrevented, true, "B down must be consumed to close symbol panel");
  assert.equal(standaloneSym.isOpen(), false);
  const bUpEv = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttonup", { detail: { button: PAD_BTN_CANCEL, source: 0, is_repeat: false } });
  assert.equal(bUpEv.defaultPrevented, true, "Paired B up MUST also be consumed after closing symbol panel so it never leaks to SteamUI");
  // Next independent B press on ABC passes through untouched
  const nextBDown = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttondown", { detail: { button: PAD_BTN_CANCEL, source: 0, is_repeat: false } });
  assert.equal(nextBDown.defaultPrevented, false);
  standaloneSym.dispose();

  // 8B. [H11 + H13/K10] OskAppearanceController docked non-activation & passiveTouchFocus:true pure-gamepad SELECT -> D-pad -> A -> B loop
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const mockWinInstance = {
    BrowserWindow: { document: doc },
    IsStandaloneKeyboardWindow: () => false,
    IsDesktopOverlayWindow: () => false,
    VirtualKeyboardManager: vkm,
  };
  globalThis.window = {
    ...doc.defaultView,
    setInterval: (...args) => setInterval(...args),
    clearInterval: (...args) => clearInterval(...args),
    SteamUIStore: { WindowStore: { SteamUIWindows: [mockWinInstance] } },
  };
  globalThis.document = doc;

  let releaseInFlightSwipeRpc;
  const swipePhasesSeen = [];
  let ibusClearOnCanceledSwipe = 0;
  const rpcLayer = Layer.succeed(KbRpc, {
    swipeDecodeTrace: (_lang, trace) =>
      Effect.promise(async () => {
        const phase = String(trace?.phase || "apply");
        swipePhasesSeen.push(phase);
        if (phase === "fence" || phase === "rollback_swipe") {
          return { ok: true, via: "ipc", language: "en", committed: false, staged: false, applied: false, rolledBack: phase === "rollback_swipe", fenced: phase === "fence", candidates: [] };
        }
        await new Promise((resolve) => {
          releaseInFlightSwipeRpc = resolve;
        });
        return { ok: true, via: "ipc", language: "en", committed: false, staged: false, applied: false, word: "staleword", candidates: ["staleword"] };
      }),
    ibusClearComposition: () =>
      Effect.sync(() => {
        ibusClearOnCanceledSwipe += 1;
        return { ok: true, delivery: "committed" };
      }),
    setTriggerWatch: (active, thresholdPct = 35) =>
      Effect.succeed({ ok: true, active, thresholdPct, device: null }),
  });
  const eventsLayer = Layer.succeed(KbEvents, {
    subscribeSoftTrigger: () => Effect.void,
  });
  const testApp = createKeyboardBuddyApp(Layer.mergeAll(rpcLayer, eventsLayer));

  const ctrl = new OskAppearanceController(testApp);
  const coordinator = new InputCoordinator(testApp);
  try {
    // [H11] Docked mode with compactLayout: true (floating: false) MUST NOT enable compact layout or mount symbol panel!
    ctrl.applyLivePatch({
      ...DEFAULT_APPEARANCE_CONFIG,
      enabled: true,
      floating: false,
      compactLayout: true,
      themeId: "frosted-dark",
    });
    assert.equal(kbRoot.getAttribute("data-kb-compact"), null, "Docked mode (floating: false) must never enable compactHere");
    assert.equal(panel.querySelector('[data-kb-injected="compact-sym-trigger"]'), null);

    // Enable phone-compact (floating: true, compactLayout: true, passiveTouchFocus: true)
    ctrl.applyLivePatch(buildLayoutPresetPatch("phone-compact"));
    assert.equal(kbRoot.getAttribute("data-kb-compact"), "1");
    assert.equal(kbRoot.getAttribute("data-kb-no-focus"), "1");
    assert.equal(navEnabled, false, "passiveTouchFocus must suspend keyboard NavTree");
    assert.ok(padDownCbs.size > 0 && padUpCbs.size > 0, "passiveTouchFocus must bind raw gamepad callbacks");

    // In passiveTouchFocus mode on ABC, pure gamepad presses PAD_BTN_SELECT (13) down+up to enter ?123 with D-pad focus!
    committed.length = 0;
    padDownCb(PAD_BTN_SELECT, 1, 0, false);
    padUpCb(PAD_BTN_SELECT, 1, 0);
    assert.equal(panel.getAttribute(COMPACT_SYM_OPEN_ATTR), "1", "PAD_BTN_SELECT must open ?123 in passiveTouchFocus mode");

    // Move D-pad Right (from ':' col 0 -> '/' col 1) and press A (OK=1) down+up
    padDownCb(PAD_BTN_DIR_RIGHT, 1, 0, false);
    padUpCb(PAD_BTN_DIR_RIGHT, 1, 0);
    padDownCb(PAD_BTN_OK, 1, 0, false);
    padUpCb(PAD_BTN_OK, 1, 0);
    assert.deepEqual(committed, ["/"]);

    // Press B (CANCEL=2) down+up -> closes ?123 back to ABC cleanly
    padDownCb(PAD_BTN_CANCEL, 1, 0, false);
    padUpCb(PAD_BTN_CANCEL, 1, 0);
    assert.equal(panel.getAttribute(COMPACT_SYM_OPEN_ATTR), null);

    // [H15] Start InputCoordinator, fire an in-flight swipeDecodeTrace on ABC, then open ?123 BEFORE RPC returns -> stale word MUST be discarded!
    coordinator.setState({
      enabled: true,
      deployed: true,
      runtime: { installed: true },
      ibus: { serviceActive: true },
      swipe: {
        enabled: true,
        touchEnabled: true,
        padsEnabled: true,
        trailEnabled: false,
        enLexiconInstalled: true,
        enLexiconEnabled: true,
      },
    });
    const qEl = keyElementsById.get("q");
    const glideKeys = ["q", "w", "e", "r", "t"].map((id) => swipeGeometry.keys.find((k) => k.key === id));
    const gt0 = { identifier: 88, clientX: glideKeys[0].x + 10, clientY: glideKeys[0].y + 15, target: qEl };
    doc.dispatchBubblingEvent(qEl, "touchstart", { touches: [gt0], changedTouches: [gt0] });
    for (const gk of glideKeys.slice(1)) {
      const gtm = { identifier: 88, clientX: gk.x + 10, clientY: gk.y + 15, target: qEl };
      doc.dispatchBubblingEvent(qEl, "touchmove", { touches: [gtm], changedTouches: [gtm] });
    }
    const gte = { identifier: 88, clientX: glideKeys[4].x + 10, clientY: glideKeys[4].y + 15, target: qEl };
    doc.dispatchBubblingEvent(qEl, "touchend", { touches: [], changedTouches: [gte] });

    // Wait a tick so swipeDecodeTrace RPC is in flight
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(typeof releaseInFlightSwipeRpc, "function", "swipeDecodeTrace RPC must be in flight");

    // Open ?123 while swipeDecodeTrace is in flight!
    padDownCb(PAD_BTN_SELECT, 1, 0, false);
    padUpCb(PAD_BTN_SELECT, 1, 0);
    assert.equal(panel.getAttribute(COMPACT_SYM_OPEN_ATTR), "1");

    // Opening ?123 sent an immediate per-binding epoch fence, and Phase 1 was pure decode_only (0 engine side-effects & 0 blind ibusClearComposition!)
    releaseInFlightSwipeRpc();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(committed.includes("staleword"), false, "In-flight swipe finishing after ?123 opened must NEVER commit");
    assert.equal(swipePhasesSeen.includes("decode_only"), true, "Phase 1 must run side-effect-free decode_only");
    assert.equal(swipePhasesSeen.includes("fence"), true, "Opening ?123 mid-flight must send per-binding fence");
    assert.equal(swipePhasesSeen.includes("apply"), false, "Canceled Phase 1 decode_only must NEVER advance to apply");
    assert.equal(ibusClearOnCanceledSwipe, 0, "Canceled decode_only must NEVER fire blind global ibusClearComposition");
  } finally {
    releaseInFlightSwipeRpc?.();
    coordinator.dispose();
    ctrl.dispose();
    await testApp.dispose();
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test("9. [Astra P0-1 + P1-4] Phase-2 in-flight English/Pinyin swipe rollback_swipe, per-binding epoch isolation (kb-A vs kb-B), and SimulatorController cancelSwipePreview", async () => {
  // 9A. Phase 1 decode_only succeeds, then ?123 opens while Phase 2 apply (committed:true, staged:true, swipeToken:77) is in flight!
  //     InputCoordinator MUST dispatch rollback_swipe(swipeToken:77) and NEVER blind global ibusClearComposition()!
  //     Meanwhile, a second keyboard binding kb-B must NOT be fenced or canceled when kb-A opens ?123!
  const envA = createMockDomEnv();
  const envB = createMockDomEnv();
  const kbA = buildMockSteamKeyboardDom(envA);
  const kbB = buildMockSteamKeyboardDom(envB);

  const makeAttachableBindingRoot = (env, built, vkmCommitted) => {
    const kbNode = {
      m_keyboardDiv: built.panel,
      props: {
        VirtualKeyboardManager: {
          HandleVirtualKeyDown(k) {
            vkmCommitted.push(k);
          },
        },
      },
      state: { standardLayout: { layout: 0, name: "qwerty" } },
      context: null,
    };
    built.kbRoot.__reactFiber$test = {
      tag: 1,
      stateNode: kbNode,
      memoizedProps: kbNode.props,
      child: null,
      sibling: null,
      return: null,
    };
    return kbNode;
  };

  const committedA = [];
  const committedB = [];
  makeAttachableBindingRoot(envA, kbA, committedA);
  makeAttachableBindingRoot(envB, kbB, committedB);

  let releaseApplyA;
  const applyASeen = new Promise((resolve) => {
    // resolved when kb-A enters Phase 2 apply
    makeAttachableBindingRoot._onApplyA = resolve;
  });
  const rpcCalls = [];
  let blindClearCount = 0;

  const rpcLayer = Layer.succeed(KbRpc, {
    swipeDecodeTrace: (lang, trace) =>
      Effect.promise(async () => {
        const phase = String(trace?.phase || "apply");
        const bid = String(trace?.bindingId || "");
        rpcCalls.push({ lang, phase, bid, epoch: trace?.epoch, minEpoch: trace?.minEpoch, swipeToken: trace?.swipeToken });
        if (phase === "decode_only") {
          return {
            ok: true,
            via: "ipc",
            language: "en",
            committed: false,
            staged: false,
            applied: false,
            word: bid === "1" ? "alpha" : "bravo",
            candidates: [bid === "1" ? "alpha" : "bravo"],
          };
        }
        if (phase === "apply") {
          if (trace?.wordHint !== "fastB" && rpcCalls.filter((c) => c.phase === "apply").length === 1) {
            makeAttachableBindingRoot._onApplyA?.();
            await new Promise((r) => {
              releaseApplyA = r;
            });
            return {
              ok: true,
              via: "ipc",
              language: "en",
              committed: true,
              staged: true,
              applied: true,
              swipeToken: 77,
              word: "alpha",
              candidates: ["alpha"],
            };
          }
          return {
            ok: true,
            via: "ipc",
            language: "en",
            committed: true,
            staged: true,
            applied: true,
            swipeToken: 88,
            word: "bravo",
            candidates: ["bravo"],
          };
        }
        if (phase === "rollback_swipe") {
          return {
            ok: true,
            via: "ipc",
            language: "en",
            committed: false,
            staged: false,
            applied: false,
            rolledBack: true,
            candidates: [],
          };
        }
        return { ok: true, via: "ipc", language: "en", committed: false, fenced: true, candidates: [] };
      }),
    ibusClearComposition: () =>
      Effect.sync(() => {
        blindClearCount += 1;
        return { ok: true, delivery: "committed" };
      }),
    previewSwipeDecode: (_lang, _trace) =>
      Effect.promise(async () => {
        await new Promise((r) => setTimeout(r, 80));
        return { ok: true, via: "preview", language: "pinyin", committed: false, word: "\u8fdf\u5230\u8bcd", candidates: ["\u8fdf\u5230\u8bcd"], pinyin: "chi'dao" };
      }),
    setTriggerWatch: (active, thresholdPct = 35) =>
      Effect.succeed({ ok: true, active, thresholdPct, device: null }),
  });
  const testApp = createKeyboardBuddyApp(
    Layer.mergeAll(
      rpcLayer,
      Layer.succeed(KbEvents, {
        subscribeSoftTrigger: () => Effect.void,
      }),
    ),
  );

  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  globalThis.document = envA.doc;
  globalThis.window = {
    ...envA.doc.defaultView,
    setInterval: (...args) => setInterval(...args),
    clearInterval: (...args) => clearInterval(...args),
    SteamUIStore: {
      WindowStore: {
        SteamUIWindows: [{ BrowserWindow: { document: envA.doc } }, { BrowserWindow: { document: envB.doc } }],
      },
    },
  };

  const coordinator = new InputCoordinator(testApp);
  const symA = mountCompactSymbolPanel({
    doc: envA.doc,
    kbRoot: kbA.kbRoot,
    panel: kbA.panel,
    getCommitContext: () => ({ panel: kbA.panel, doc: envA.doc }),
  });
  const symB = mountCompactSymbolPanel({
    doc: envB.doc,
    kbRoot: kbB.kbRoot,
    panel: kbB.panel,
    getCommitContext: () => ({ panel: kbB.panel, doc: envB.doc }),
  });

  try {
    coordinator.setState({
      enabled: true,
      deployed: true,
      runtime: { installed: true },
      ibus: { serviceActive: true },
      swipe: {
        enabled: true,
        touchEnabled: true,
        padsEnabled: false,
        trailEnabled: false,
        enLexiconInstalled: true,
        enLexiconEnabled: true,
      },
    });

    const fireGlide = (env, built, touchId) => {
      const qEl = built.keyElementsById.get("q");
      const g = ["q", "w", "e", "r", "t"].map((id) => built.swipeGeometry.keys.find((k) => k.key === id));
      const t0 = { identifier: touchId, clientX: g[0].x + 8, clientY: g[0].y + 12, target: qEl };
      env.doc.dispatchBubblingEvent(qEl, "touchstart", { touches: [t0], changedTouches: [t0] });
      for (const k of g.slice(1)) {
        const tm = { identifier: touchId, clientX: k.x + 8, clientY: k.y + 12, target: qEl };
        env.doc.dispatchBubblingEvent(qEl, "touchmove", { touches: [tm], changedTouches: [tm] });
      }
      const te = { identifier: touchId, clientX: g[4].x + 8, clientY: g[4].y + 12, target: qEl };
      env.doc.dispatchBubblingEvent(qEl, "touchend", { touches: [], changedTouches: [te] });
    };

    fireGlide(envA, kbA, 11);
    await applyASeen;

    // Open ?123 ONLY on kbA while kbA's Phase 2 apply is in flight!
    symA.open("123");
    // Meanwhile fire a full swipe on sibling keyboard kbB -> kbB MUST succeed unaffected!
    fireGlide(envB, kbB, 22);

    releaseApplyA();
    await new Promise((r) => setTimeout(r, 35));

    const rollbackCalls = rpcCalls.filter((c) => c.phase === "rollback_swipe");
    assert.equal(rollbackCalls.length, 1, "English swipe with committed:true, staged:true must trigger token-scoped rollback_swipe");
    assert.equal(rollbackCalls[0].swipeToken, 77);
    assert.equal(blindClearCount, 0, "Must NEVER call blind global ibusClearComposition on late swipe response");

    // Verify kbB's swipe decoded and applied cleanly despite kbA opening ?123!
    const bidA = rollbackCalls[0].bid;
    const kbBApplies = rpcCalls.filter((c) => c.phase === "apply" && c.bid !== bidA);
    assert.equal(kbBApplies.length, 1, "Sibling keyboard kb-B swipe must NOT be fenced by kb-A symbol panel open");

    // 9B. SimulatorController.cancelSwipePreview() interrupts in-flight FiberHandle so late preview callback never fires!
    const simCtrl = testApp.createSimulatorController();
    let lateSimSwipeDelivered = false;
    simCtrl.querySwipePreview("pinyin", { mode: "touch", points: {} }, [], () => {
      lateSimSwipeDelivered = true;
    });
    simCtrl.cancelSwipePreview();
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(lateSimSwipeDelivered, false, "cancelSwipePreview() must interrupt in-flight FiberHandle preview");
    simCtrl.dispose();
  } finally {
    releaseApplyA?.();
    symA.dispose();
    symB.dispose();
    coordinator.dispose();
    await testApp.dispose();
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test("10. [Astra P0-2] Preedit clear failure fail-closed guard, VKM throw non-duplication, and owner-scoped softTriggerBridge safety", async () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { panel } = buildMockSteamKeyboardDom(env);

  const lip = doc.createElement("div");
  lip.className = "kb-osk-ime-preedit-lip";
  lip.textContent = "wei";
  panel.appendChild(lip);

  // 10A. When clearComposition fails (ok:false or throws), commitCompactSymbolAction MUST block unsafe symbol dispatch!
  let vkmCalls = 0;
  let domInputVal = "hello";
  const mockInput = {
    nodeType: 1,
    nodeName: "INPUT",
    tagName: "INPUT",
    type: "text",
    disabled: false,
    readOnly: false,
    isConnected: true,
    get value() { return domInputVal; },
    set value(v) { domInputVal = v; },
    selectionStart: 5,
    selectionEnd: 5,
    ownerDocument: doc,
    setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; },
    dispatchEvent() { return true; },
  };
  doc.activeElement = mockInput;

  const failClearRes = await commitCompactSymbolAction("literal", ":", {
    panel,
    doc,
    vkm: {
      HandleVirtualKeyDown() {
        vkmCalls += 1;
      },
    },
    clearComposition: async () => ({ ok: false, delivery: "unknown_after_send", error: "IBus hung" }),
  });
  assert.equal(failClearRes.ok, false);
  assert.equal(failClearRes.clearFailed, true);
  assert.equal(failClearRes.ambiguous, true);
  assert.equal(vkmCalls, 0, "Failed preedit clear must block VKM symbol injection into active IME");
  assert.equal(domInputVal, "hello", "Failed preedit clear must block DOM symbol injection");

  // Missing both clearComposition AND working context.reset while preedit remains active -> also fails closed!
  const missingBothRes = await commitCompactSymbolAction("literal", "/", {
    panel,
    doc,
  });
  assert.equal(missingBothRes.ok, false);
  assert.equal(missingBothRes.clearFailed, true);
  assert.equal(domInputVal, "hello");

  // 10B. When VKM HandleVirtualKeyDown throws mid-call (after clean preedit), it is called ONCE and NEVER duplicated via DOM/IBus/SteamInput!
  lip.textContent = "";
  let throwingVkmEntryCount = 0;
  let ibusFallbackCount = 0;
  let steamInputCount = 0;
  const vkmThrowRes = await commitCompactSymbolAction("literal", "@", {
    panel,
    doc,
    vkm: {
      HandleVirtualKeyDown() {
        throwingVkmEntryCount += 1;
        throw new Error("Post-mutation SteamUI exception");
      },
    },
    commitViaIbus: async () => {
      ibusFallbackCount += 1;
      return { ok: true, delivery: "committed" };
    },
    getSteamInput: () => ({
      ControllerKeyboardSendText() {
        steamInputCount += 1;
      },
    }),
  });
  assert.equal(throwingVkmEntryCount, 1, "Throwing VKM must NEVER be invoked twice");
  assert.equal(vkmThrowRes.ok, false);
  assert.equal(vkmThrowRes.ambiguous, true);
  assert.equal(domInputVal, "hello", "Throwing VKM must not fall through to DOM duplicate write");
  assert.equal(ibusFallbackCount, 0, "Throwing VKM must not fall through to IBus duplicate write");
  assert.equal(steamInputCount, 0, "Throwing VKM must not fall through to SteamClient.Input duplicate write");

  // 10C. [M3] Multi-instance OskAppearanceController lifecycle: disposing old controllerA NEVER tears down or unbinds newer controllerB's app!
  let teardownCountA = 0;
  let teardownCountB = 0;
  const appA = { teardownSoftTrigger: async () => { teardownCountA += 1; } };
  const appB = { teardownSoftTrigger: async () => { teardownCountB += 1; } };
  const ctrlA = new OskAppearanceController(appA);
  const ctrlB = new OskAppearanceController(appB);
  assert.equal(getAppearanceRuntimeApp(), appB);
  ctrlA.dispose();
  assert.equal(getAppearanceRuntimeApp(), appB, "Disposing older controllerA must preserve newer controllerB's app binding");
  assert.equal(teardownCountB, 0, "Disposing older controllerA must NOT tear down controllerB's soft-trigger service");
  assert.equal(teardownCountA, 1);
  ctrlB.dispose();
  assert.equal(getAppearanceRuntimeApp(), undefined);
  assert.equal(teardownCountB, 1);
  unbindAppearanceRuntimeApp();
});

test("11. [Astra P0-3 + M2] Positive multi-cycle Backspace repeat (>=3 repeats), pure mouseup-only freeze, press-bound target switching (including Shadow DOM A->B & queued slow async cancel)", async () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel } = buildMockSteamKeyboardDom(env);

  const makeMockInput = (initial) => ({
    nodeType: 1,
    nodeName: "INPUT",
    tagName: "INPUT",
    type: "text",
    disabled: false,
    readOnly: false,
    isConnected: true,
    value: initial,
    selectionStart: initial.length,
    selectionEnd: initial.length,
    ownerDocument: doc,
    setSelectionRange(s, e) {
      this.selectionStart = s;
      this.selectionEnd = e;
    },
    dispatchEvent() {
      return true;
    },
  });

  // 11A. [M2] Positive multi-cycle Backspace repeat assertion + pure mouseup WITHOUT prior mousemove freezes count immediately!
  const inputRepeat = makeMockInput("abcdefghij");
  doc.activeElement = inputRepeat;
  const sym = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    getCommitContext: () => ({ panel, doc }),
  });
  sym.open("123");
  const symPanel = panel.querySelector('[data-kb-injected="compact-sym-panel"]');
  symPanel.setRect({ left: 196, top: 290, width: 462, height: 224 });
  const bsBtn = symPanel.querySelector('[data-kb-sym-action="backspace"]');
  bsBtn.setRect({ left: 590, top: 294, width: 64, height: 38 });

  doc.dispatchBubblingEvent(bsBtn, "mousedown", { button: 0, clientX: 610, clientY: 310 });
  assert.equal(inputRepeat.value, "abcdefghi", "Initial mousedown deletes 1 character immediately");

  await new Promise((r) => setTimeout(r, 680));
  const deletedBeforeRelease = 10 - inputRepeat.value.length;
  assert.ok(
    deletedBeforeRelease >= 3,
    `Holding Backspace >=650ms MUST positively fire >=3 deletions (got ${deletedBeforeRelease})`,
  );

  // Release via pure mouseup on doc.body WITHOUT any prior mousemove!
  doc.dispatchBubblingEvent(doc.body, "mouseup", { button: 0, clientX: 610, clientY: 310 });
  const valueAtRelease = inputRepeat.value;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(
    inputRepeat.value,
    valueAtRelease,
    "Pure mouseup without mousemove must freeze Backspace repeat count immediately",
  );

  // 11B. [P0-3] Press-bound target protection across Shadow DOM inner activeElement switch (Host stays identical, inner inputA -> inner inputB)!
  const shadowInnerA = makeMockInput("shadowAAA");
  const shadowInnerB = makeMockInput("shadowBBB");
  const shadowHost = {
    nodeType: 1,
    nodeName: "CUSTOM-SEARCH-BOX",
    tagName: "CUSTOM-SEARCH-BOX",
    isConnected: true,
    ownerDocument: doc,
    shadowRoot: {
      activeElement: shadowInnerA,
    },
  };
  doc.activeElement = shadowHost;

  doc.dispatchBubblingEvent(bsBtn, "mousedown", { button: 0, clientX: 610, clientY: 310 });
  assert.equal(shadowInnerA.value, "shadowAA");

  // Switch inner Shadow DOM focus to shadowInnerB mid-hold while outer doc.activeElement === shadowHost is unchanged!
  shadowHost.shadowRoot.activeElement = shadowInnerB;
  await new Promise((r) => setTimeout(r, 560));
  doc.dispatchBubblingEvent(doc.body, "mouseup", { button: 0, clientX: 610, clientY: 310 });
  assert.equal(
    shadowInnerB.value,
    "shadowBBB",
    "Switching Shadow DOM inner activeElement mid-Backspace-hold must NEVER delete from the new input!",
  );

  // 11C. [P0-3] Releasing Backspace cancels an already-queued repeat task sitting behind a slow async operation!
  doc.activeElement = null;
  let releaseSlowIbus;
  const ibusCommits = [];
  const symSlow = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    getCommitContext: () => ({
      panel,
      doc,
      resolveEditable: () => undefined,
      commitViaIbus: async (txt) => {
        if (txt === ":") {
          await new Promise((r) => {
            releaseSlowIbus = r;
          });
        }
        ibusCommits.push(txt);
        return { ok: true, delivery: "committed" };
      },
      getSteamInput: () => ({
        ControllerKeyboardSendText(w) {
          ibusCommits.push(`gs:${w.charCodeAt(0)}`);
        },
      }),
    }),
  });
  symSlow.open("123");
  const spSlow = panel.querySelector('[data-kb-injected="compact-sym-panel"]');
  const colonSlow = spSlow.querySelector('[data-kb-sym-key=":"]');

  // Enqueue a slow ':' commit so asyncQueueDepth > 0
  doc.dispatchBubblingEvent(colonSlow, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  doc.dispatchBubblingEvent(colonSlow, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  await new Promise((r) => setTimeout(r, 15));

  // Hold Backspace via Gamepad X (button=3) for 520ms (1 initial press + >=1 repeat tick queued behind slow ':'), then release X BEFORE ':' finishes!
  symSlow.handleGamepadButton(3, true, false);
  await new Promise((r) => setTimeout(r, 520));
  symSlow.handleGamepadButton(3, false, false);

  // Unblock slow ':' -> initial press Backspace runs once, while every repeat tick bound to released pressId is skipped!
  releaseSlowIbus?.();
  await symSlow.flushQueueForTests();
  const gsBsCount = ibusCommits.filter((x) => x === "gs:2").length;
  assert.equal(gsBsCount, 1, "Releasing Backspace must cancel already-queued repeat ticks behind slow async tasks");

  symSlow.dispose();
  sym.dispose();
});

test("12. [Astra P1-1 + P1-2 + P1-3 + P1-5 + P1-6 + M1] Hidden-OSK MutationObserver non-wake, mixed raw+DOM B leases, trackpad L/R isolation, zero-move out-of-bounds touchend, contenteditable partial non-replay, and expanded IME sheet gamepad routing", async () => {
  // 12A. [P1-5] contenteditable selection containment & partial multi-step failure non-replay in LanInputController!
  const ceDoc = {
    activeElement: null,
    execCalls: [],
    defaultView: {
      getSelection: () => null,
    },
    execCommand(cmd, _ui, arg) {
      this.execCalls.push([cmd, arg]);
      // Succeed on first 2 backspaces, fail on 3rd!
      if (cmd === "delete" && this.execCalls.filter((c) => c[0] === "delete").length === 3) {
        return false;
      }
      return true;
    },
  };
  const ceTarget = {
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    isContentEditable: true,
    isConnected: true,
    ownerDocument: ceDoc,
    contains(n) {
      return n === this || n === ceTextNode;
    },
  };
  const ceTextNode = { parentNode: ceTarget };
  const otherNode = { parentNode: null };

  // Selection pointing to another element -> rejected BEFORE calling execCommand!
  ceDoc.activeElement = ceTarget;
  ceDoc.defaultView.getSelection = () => ({
    rangeCount: 1,
    getRangeAt: () => ({ startContainer: otherNode, endContainer: otherNode }),
  });
  const wrongSelRes = applyDomDeltaEditDetailed(ceTarget, 1, "x");
  assert.equal(wrongSelRes.status, "unhandled");
  assert.equal(ceDoc.execCalls.length, 0, "execCommand must NOT fire when Selection range is outside contenteditable target");

  // Selection inside ceTarget, bs=3 + text="Z" where 3rd delete fails -> status="partial", backspacesApplied=2!
  // LanInputController MUST only send 1 remaining Backspace + "Z" to fallback (NEVER replaying the 2 already-applied deletions!)
  ceDoc.defaultView.getSelection = () => ({
    rangeCount: 1,
    getRangeAt: () => ({ startContainer: ceTextNode, endContainer: ceTextNode }),
  });
  const fallbackSent = [];
  const mockLanApp = {
    subscribeLanInputAction: () => () => {},
    subscribeLanConfig: () => () => {},
    ingestServerState: () => {},
    runRpc: async () => ({ ok: true }),
  };
  const lanCtrl = new LanInputController(mockLanApp, {
    getDocuments: () => [ceDoc],
    getActiveVkm: () => ({ m_ActiveElementProps: { m_elInput: ceTarget } }),
    getSteamInput: () => ({
      ControllerKeyboardSendText(wire) {
        fallbackSent.push(wire === String.fromCharCode(2) ? "BS_CTRL" : wire);
      },
    }),
  });
  try {
    lanCtrl.executeAction({ kind: "delta", bs: 3, text: "Z" });
    assert.deepEqual(
      fallbackSent,
      ["BS_CTRL", "Z"],
      "LanInputController must send ONLY the 1 unapplied Backspace + uninserted text on partial contenteditable edit!",
    );
    let fwdCalls = 0;
    ceDoc.execCommand = (cmd) => {
      if (cmd === "forwardDelete") {
        fwdCalls += 1;
        return fwdCalls < 2;
      }
      return false;
    };
    const fwdRes = applyDomForwardDeleteDetailed(ceTarget, 3);
    assert.equal(fwdRes.status, "partial");
    assert.equal(fwdRes.deletedCount, 1);
  } finally {
    lanCtrl.dispose();
  }

  // 12B. [M1] Stale data-kb-has-ime="1" or pager-only Row_IME text without live candidates/preedit MUST return false!
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel } = buildMockSteamKeyboardDom(env);
  panel.setAttribute("data-kb-has-ime", "1");
  const pagerOnlyIme = doc.createElement("div");
  pagerOnlyIme.className = "KeyboardRow Row_IME";
  const pagerBtn = doc.createElement("div");
  pagerBtn.setAttribute("data-key", "IME_LUT_Down");
  pagerBtn.textContent = "1/3";
  const emptyCand = doc.createElement("div");
  emptyCand.setAttribute("data-key", "IME_LUT_Select_0");
  emptyCand.setAttribute("data-kb-ime-empty", "1");
  emptyCand.textContent = "";
  pagerOnlyIme.append(pagerBtn, emptyCand);
  panel.appendChild(pagerOnlyIme);
  assert.equal(
    hasActiveImePreedit(panel, undefined),
    false,
    "Stale data-kb-has-ime='1' + pager text without live candidates or preedit must NOT trigger false preedit",
  );
  pagerOnlyIme.remove();
  panel.removeAttribute("data-kb-has-ime");

  // 12C. [P1-2] Mixed raw + DOM B down/up in BOTH orders (raw-first & DOM-first), trackpad ?123/#+=/ABC lease consumption,
  //      Left/Right trackpad Backspace non-interference, and source=5 non-OK rejection!
  const vkmLog = [];
  let hostVisible = true;
  const kbNode = {
    TypeKey(el) {
      vkmLog.push(`typeKey:${el.getAttribute("data-key")}`);
    },
    TypeKeyInternal(obj) {
      vkmLog.push(`internal:${obj.strKey}`);
    },
  };
  const sym = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    isHostLiveVisible: () => hostVisible,
    getCommitContext: () => ({
      panel,
      doc,
      kbNode,
      vkm: {
        ResetDeadKeyState() {},
        HandleVirtualKeyDown(k) {
          vkmLog.push(`vkm:${k}`);
        },
      },
    }),
  });

  // Order 1: raw B down closes panel -> subsequent DOM B down for same physical press MUST be swallowed! -> raw B up + DOM B up both consumed!
  sym.open("123", true);
  assert.equal(sym.handleGamepadButton(PAD_BTN_CANCEL, true, false), true);
  assert.equal(sym.isOpen(), false);
  const domBDownAfterRaw = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttondown", {
    detail: { button: PAD_BTN_CANCEL, source: 0, is_repeat: false },
  });
  assert.equal(domBDownAfterRaw.defaultPrevented, true, "Paired DOM B down after raw B down closed panel must be swallowed");
  assert.equal(sym.handleGamepadButton(PAD_BTN_CANCEL, false, false), true);
  const domBUpAfterRaw = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttonup", {
    detail: { button: PAD_BTN_CANCEL, source: 0, is_repeat: false },
  });
  assert.equal(domBUpAfterRaw.defaultPrevented, true, "Paired DOM B up must also be consumed cleanly");

  // Order 2: DOM B down closes panel -> subsequent raw B down + DOM B up + raw B up all consumed!
  sym.open("123", true);
  const domBDownFirst = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttondown", {
    detail: { button: PAD_BTN_CANCEL, source: 0, is_repeat: false },
  });
  assert.equal(domBDownFirst.defaultPrevented, true);
  assert.equal(sym.isOpen(), false);
  assert.equal(sym.handleGamepadButton(PAD_BTN_CANCEL, true, false), true, "Paired raw B down after DOM B down must be swallowed");
  const domBUpFirst = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttonup", {
    detail: { button: PAD_BTN_CANCEL, source: 0, is_repeat: false },
  });
  assert.equal(domBUpFirst.defaultPrevented, true);
  assert.equal(sym.handleGamepadButton(PAD_BTN_CANCEL, false, false), true);

  // Trackpad (source=5) clicking trigger -> #+= -> ABC consumes every paired vgp_onbuttonup even after page swap / close!
  const triggerEl = panel.querySelector('[data-kb-injected="compact-sym-trigger"]');
  doc.dispatchBubblingEvent(triggerEl, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  assert.equal(sym.isOpen(), true);
  const trigUp = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  assert.equal(trigUp.defaultPrevented, true, "Trackpad click-open on ?123 must consume paired buttonup after trigger hides");

  const symPanel = panel.querySelector('[data-kb-injected="compact-sym-panel"]');
  const moreBtn = symPanel.querySelector('[data-kb-sym-action="page-sym2"]');
  doc.dispatchBubblingEvent(moreBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  assert.equal(sym.getPage(), "sym2");
  const moreUp = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  assert.equal(moreUp.defaultPrevented, true, "Trackpad page-flip to #+= must consume paired buttonup after DOM re-render");

  const abcBtn = symPanel.querySelector('[data-kb-sym-action="close-abc"]');
  doc.dispatchBubblingEvent(abcBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  assert.equal(sym.isOpen(), false);
  const abcUp = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  assert.equal(abcUp.defaultPrevented, true, "Trackpad click on ABC must consume paired buttonup after panel closes");

  // Trackpad source=5 sending PAD_BTN_DIR_LEFT on Row_4 col_0 MUST NOT focus trigger pill!
  const steamKey = panel.querySelector('[data-key="SwitchKeys_Steam"]');
  doc.dispatchBubblingEvent(steamKey, "vgp_onbuttondown", { detail: { button: PAD_BTN_DIR_LEFT, source: 5, is_repeat: false } });
  assert.equal(sym.isTriggerFocused(), false, "Trackpad source=5 DIR_LEFT must never trigger D-pad pill focus");

  // Left trackpad (source=5) holds Backspace while Right trackpad (source=6) releases button=1 AND source=5 releases non-OK button=2 ->
  // Left trackpad Backspace hold MUST NOT be killed!
  sym.open("123");
  vkmLog.length = 0;
  const bsBtn = symPanel.querySelector('[data-kb-sym-action="backspace"]');
  doc.dispatchBubblingEvent(bsBtn, "vgp_onbuttondown", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  assert.equal(vkmLog.length, 1);
  doc.dispatchBubblingEvent(doc.body, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 6, is_repeat: false } });
  const nonOkUp = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttonup", { detail: { button: PAD_BTN_CANCEL, source: 5, is_repeat: false } });
  assert.equal(nonOkUp.defaultPrevented, false, "Non-OK source=5 up must not be swallowed");
  await new Promise((r) => setTimeout(r, 560));
  doc.dispatchBubblingEvent(doc.body, "vgp_onbuttonup", { detail: { button: PAD_BTN_OK, source: 5, is_repeat: false } });
  assert.ok(vkmLog.length >= 2, "Right trackpad release or non-OK release must NOT kill Left trackpad Backspace repeat");

  // 12D. [P1-3] Zero-touchmove out-of-bounds touchend & 3px micro-slip across key gap!
  symPanel.setRect({ left: 196, top: 290, width: 462, height: 224 });
  const colonBtn = symPanel.querySelector('[data-kb-sym-key=":"]');
  const slashBtn = symPanel.querySelector('[data-kb-sym-key="/"]');
  colonBtn.setRect({ left: 200, top: 336, width: 42, height: 40 });
  slashBtn.setRect({ left: 243, top: 336, width: 42, height: 40 });

  vkmLog.length = 0;
  const tStartIn = { identifier: 501, clientX: 215, clientY: 350, target: colonBtn };
  const tEndOutNoMove = { identifier: 501, clientX: 50, clientY: 80, target: colonBtn };
  doc.dispatchBubblingEvent(colonBtn, "touchstart", { touches: [tStartIn], changedTouches: [tStartIn] });
  // NO touchmove event at all — touchend arrives directly outside panel bounds!
  doc.dispatchBubblingEvent(colonBtn, "touchend", { touches: [], changedTouches: [tEndOutNoMove] });
  assert.deepEqual(vkmLog, [], "Out-of-bounds touchend without prior touchmove must NOT commit ':'");

  // 3px slip (<4px) across adjacent key boundary from ':' right edge (x=241) onto '/' left edge (x=244)
  const tEdgeStart = { identifier: 502, clientX: 241, clientY: 350, target: colonBtn };
  const tEdgeEnd = { identifier: 502, clientX: 244, clientY: 350, target: colonBtn };
  doc.dispatchBubblingEvent(colonBtn, "touchstart", { touches: [tEdgeStart], changedTouches: [tEdgeStart] });
  doc.dispatchBubblingEvent(colonBtn, "touchend", { touches: [], changedTouches: [tEdgeEnd] });
  assert.deepEqual(vkmLog, ["vkm:/"], "3px slip onto adjacent key must resolve actual key under final touchend point");

  // 12E. [P1-6] Re-expanding .Row_IME while ?123 is open routes Gamepad D-pad/A/B to candidate sheet and NEVER types occluded symbols!
  vkmLog.length = 0;
  const expImeRow = doc.createElement("div");
  expImeRow.className = "KeyboardRow Row_IME";
  const c0 = doc.createElement("div");
  c0.setAttribute("data-key", "IME_LUT_Select_0");
  c0.textContent = "\u4f60";
  const c1 = doc.createElement("div");
  c1.setAttribute("data-key", "IME_LUT_Select_1");
  c1.textContent = "\u60a8";
  expImeRow.append(c0, c1);
  panel.appendChild(expImeRow);
  panel.setAttribute("data-kb-ime-expanded", "1");

  // Press D-pad Right + A (OK=1) while expanded sheet covers symbol grid -> selects candidate 1 ("IME_LUT_Select_1") and collapses sheet, 0 symbol VKM commits!
  sym.handleGamepadButton(PAD_BTN_DIR_RIGHT, true, false);
  sym.handleGamepadButton(PAD_BTN_DIR_RIGHT, false, false);
  sym.handleGamepadButton(PAD_BTN_OK, true, false);
  sym.handleGamepadButton(PAD_BTN_OK, false, false);
  assert.deepEqual(vkmLog, ["typeKey:IME_LUT_Select_1"], "Gamepad A on expanded IME sheet must select candidate, not occluded symbol");
  assert.equal(panel.getAttribute("data-kb-ime-expanded"), null);
  assert.equal(sym.isOpen(), true, "Selecting candidate collapses expanded sheet while keeping ?123 open");

  // Re-expand and press B -> collapses expanded sheet first without closing ?123!
  panel.setAttribute("data-kb-ime-expanded", "1");
  sym.handleGamepadButton(PAD_BTN_CANCEL, true, false);
  sym.handleGamepadButton(PAD_BTN_CANCEL, false, false);
  assert.equal(panel.getAttribute("data-kb-ime-expanded"), null);
  assert.equal(sym.isOpen(), true);
  expImeRow.remove();

  // 12F. [P1-1] Hidden keyboard (hostVisible = false) rejects SELECT wake even if external caller failed to syncHostState(false)!
  sym.close();
  hostVisible = false;
  const hiddenWake = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttondown", {
    detail: { button: PAD_BTN_SELECT, source: 0, is_repeat: false },
  });
  assert.equal(hiddenWake.defaultPrevented, false, "Hidden keyboard must NEVER intercept SELECT button");
  assert.equal(sym.isOpen(), false);

  sym.dispose();
});

test("13. [Astra P1-1] OskAppearanceController MutationObserver on hidden keyboard (VKM showing=false) never re-enables SELECT interception", () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel } = buildMockSteamKeyboardDom(env);

  const mutationCallbacks = [];
  class MockMutationObserver {
    constructor(cb) {
      this._cb = cb;
      mutationCallbacks.push(cb);
    }
    observe() {}
    disconnect() {}
  }

  let vkmShowing = true;
  const vkm = {
    m_bIsVirtualKeyboardShowing: { Value: true, Subscribe: () => ({ Unsubscribe() {} }) },
    m_bIsVirtualKeyboardModal: { Value: false, Set() {} },
    HandleVirtualKeyDown() {},
  };
  const kbNode = {
    m_keyboardDiv: panel,
    props: { VirtualKeyboardManager: vkm },
    state: { standardLayout: { layout: 0, name: "qwerty" } },
  };
  kbRoot.__reactFiber$hiddenTest = {
    tag: 1,
    stateNode: kbNode,
    memoizedProps: kbNode.props,
    child: null,
    sibling: null,
    return: null,
  };

  doc.defaultView.MutationObserver = MockMutationObserver;
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevMO = globalThis.MutationObserver;
  globalThis.MutationObserver = MockMutationObserver;
  globalThis.window = {
    ...doc.defaultView,
    MutationObserver: MockMutationObserver,
    setInterval: (...args) => setInterval(...args),
    clearInterval: (...args) => clearInterval(...args),
    SteamUIStore: {
      WindowStore: {
        SteamUIWindows: [
          {
            m_Window: doc.defaultView,
            IsStandaloneKeyboardWindow: () => false,
            IsDesktopOverlayWindow: () => false,
            VirtualKeyboardManager: vkm,
          },
        ],
      },
    },
  };
  globalThis.document = doc;

  const ctrl = new OskAppearanceController();
  try {
    ctrl.applyLivePatch(buildLayoutPresetPatch("phone-compact"));
    assert.ok(mutationCallbacks.length > 0, "Panel MutationObserver must be registered");

    // Hide the keyboard (VKM showing = false) and reconcile once
    vkmShowing = false;
    vkm.m_bIsVirtualKeyboardShowing.Value = false;
    ctrl.applyLivePatch(buildLayoutPresetPatch("phone-compact"));

    // Simulate a late DOM mutation inside the hidden keyboard panel (e.g. SteamUI layout / class update while hidden)
    const dummyAdded = doc.createElement("div");
    for (const cb of mutationCallbacks) {
      cb([{ type: "childList", target: panel, addedNodes: [dummyAdded], removedNodes: [] }]);
    }

    // Press PAD_BTN_SELECT on background SteamUI while keyboard is hidden -> MUST NOT be intercepted or open ?123!
    const selEv = doc.dispatchBubblingEvent(doc.body, "vgp_onbuttondown", {
      detail: { button: PAD_BTN_SELECT, source: 0, is_repeat: false },
    });
    assert.equal(selEv.defaultPrevented, false, "Hidden keyboard after DOM mutation must NOT intercept SELECT");
    assert.equal(panel.getAttribute(COMPACT_SYM_OPEN_ATTR), null);
    assert.equal(vkmShowing, false);
  } finally {
    ctrl.dispose();
    globalThis.MutationObserver = prevMO;
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});
