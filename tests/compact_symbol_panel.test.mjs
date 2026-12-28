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
import { applyDomDeltaEdit } from "../src/osk-core/index.ts";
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

  // Channel 4: Gamescope SteamClient.Input fallback when IBus engine is inactive
  const gamescopeSent = [];
  const r4Lit = await commitCompactSymbolAction("literal", "~", {
    panel,
    doc,
    commitViaIbus: async () => ({ ok: false, error: "No IBus engine" }),
    getSteamInput: () => ({
      ControllerKeyboardSendText: (wire) => gamescopeSent.push(wire),
    }),
  });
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

  // Preedit guard standalone check
  assert.equal(await guardImePreeditBeforeSymbol({ panel, kbNode }), true);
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

  // 5C. [M12 + H11 + K3] Static & stylesheet parity checks for SimulatedOskPreview & osk-stylesheet
  const simSrc = fs.readFileSync(new URL("../src/appearance/SimulatedOskPreview.tsx", import.meta.url), "utf8");
  assert.match(simSrc, /const effCompact = Boolean\(effFloating && effCfg\.compactLayout\);/);
  assert.doesNotMatch(
    simSrc.slice(simSrc.indexOf('if (k === "CompactSym123")'), simSrc.indexOf('if (k === "CompactSymMore")')),
    /commitCandidate|appendCommittedWord|clearActiveIme/,
    "SimulatedOskPreview CompactSym123 open must be 100% non-destructive to active preedit",
  );
  const css = buildOskStyleSheetText();
  assert.match(css, /\[data-kb-ime-expanded="1"\] \[data-kb-ime-row="1"\][\s\S]*?z-index:\s*7\s*!important/);

  sym.dispose();
});

test("6. [Astra B5 + K15 + H14] Serial async preedit queue, session-generation abort, tri-state IBus no-double-commit, honest Enter/Paste/Close & strict DOM editable boundaries", async () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel } = buildMockSteamKeyboardDom(env);

  // 6A. Serial async ordering: slow clearComposition completes strictly BEFORE symbol commit, and subsequent taps serialize in FIFO order
  panel.setAttribute("data-kb-has-ime", "1");
  const events = [];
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
      clearComposition: async () => {
        events.push("clear:start");
        await slowClearPromise;
        panel.removeAttribute("data-kb-has-ime");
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

  releaseSlowClear();
  await sym.flushQueueForTests();
  assert.deepEqual(events, ["clear:start", "clear:done", "vkm::", "vkm:8"]);

  // 6B. Session-generation abort (K15): closing symbol panel while async preedit/IBus RPC is in flight cancels late commit!
  panel.setAttribute("data-kb-has-ime", "1");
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
  // User closes panel BEFORE slowClear2 finishes!
  sym2.close();
  releaseCanceledClear();
  await sym2.flushQueueForTests();
  assert.equal(events.includes("vkm:@"), false, "Closing symbol panel must abort in-flight async commit");

  // Also verify input target switch mid-await aborts late DOM fallback write onto the new input!
  const inputA = { nodeType: 1, nodeName: "INPUT", tagName: "INPUT", type: "text", disabled: false, readOnly: false, isConnected: true, value: "A", selectionStart: 1, selectionEnd: 1, ownerDocument: doc, setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; }, dispatchEvent() { return true; } };
  const inputB = { nodeType: 1, nodeName: "INPUT", tagName: "INPUT", type: "text", disabled: false, readOnly: false, isConnected: true, value: "B", selectionStart: 1, selectionEnd: 1, ownerDocument: doc, setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; }, dispatchEvent() { return true; } };
  doc.activeElement = inputA;
  panel.setAttribute("data-kb-has-ime", "1");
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
  symTarget.dispose();
  panel.removeAttribute("data-kb-has-ime");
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
  let ibusClearOnCanceledSwipe = 0;
  const rpcLayer = Layer.succeed(KbRpc, {
    swipeDecodeTrace: () =>
      Effect.promise(async () => {
        await new Promise((resolve) => {
          releaseInFlightSwipeRpc = resolve;
        });
        return { ok: true, via: "ipc", language: "en", committed: false, word: "staleword", candidates: ["staleword"] };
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

    // Now resolve the slow swipe RPC -> "staleword" MUST NOT be committed, and ibusClearComposition MUST wipe any server-staged preedit!
    releaseInFlightSwipeRpc();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(committed.includes("staleword"), false, "In-flight swipe finishing after ?123 opened must NEVER commit");
    assert.equal(ibusClearOnCanceledSwipe, 1, "Canceled in-flight swipe must clear any server-staged composition");
  } finally {
    releaseInFlightSwipeRpc?.();
    coordinator.dispose();
    ctrl.dispose();
    await testApp.dispose();
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});
