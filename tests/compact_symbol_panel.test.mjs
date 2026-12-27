import assert from "node:assert/strict";
import test from "node:test";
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
} from "../src/appearance/compact-symbol-panel.ts";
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
    addEventListener() {},
    removeEventListener() {},
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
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

test("2. Touch swipe, Dual-Trackpad swipe, and Spacebar cursor scrub automatically yield while symbol panel is open and resume in 0ms on ABC", () => {
  const env = createMockDomEnv();
  const { doc } = env;
  const { kbRoot, panel, keyElementsById, swipeGeometry } = buildMockSteamKeyboardDom(env);

  let analogCb;
  let padDownCb;
  let padUpCb;
  const kbNode = {
    m_keyboardDiv: panel,
    m_leftTrackpad: { active: true, x: 240, y: 345, lastElement: keyElementsById.get("q") },
    m_rightTrackpad: { active: false, x: 0, y: 0, lastElement: undefined },
    m_trackpadInput: {
      RegisterForAnalog(cb) {
        analogCb = cb;
        return { Unregister() {} };
      },
      RegisterForGamepadButtonDown(cb) {
        padDownCb = cb;
        return { Unregister() {} };
      },
      RegisterForGamepadButtonUp(cb) {
        padUpCb = cb;
        return { Unregister() {} };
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
  const spaceCursor = new SpaceCursorController();
  spaceCursor.setState({ cursor: { spaceCursorEnabled: true } });

  const sym = mountCompactSymbolPanel({
    doc,
    kbRoot,
    panel,
    getCommitContext: () => ({ panel, doc, kbNode, vkm: binding.manager }),
  });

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

  sym.dispose();
  touchCapture.dispose();
  padCapture.dispose();
  spaceCursor.dispose();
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
  assert.equal(guardImePreeditBeforeSymbol({ panel, kbNode }), true);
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

    await new Promise((r) => setTimeout(r, 470));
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
