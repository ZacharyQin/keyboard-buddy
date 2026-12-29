import test from "node:test";
import assert from "node:assert/strict";

import { buildOskStyleSheetText } from "../src/appearance/osk-stylesheet.ts";
import {
  KB_IME_EXPANDED_CHANGE_EVENT,
  collapseOskImeExpanded,
  mountOskImeChrome,
} from "../src/appearance/ime-chrome.ts";
import {
  KEY_KB_IME_EXPAND_OFF,
  KEY_KB_IME_EXPAND_ON,
  KEY_KB_LUT_SELECT_BASE,
  OskAppearanceController,
} from "../src/appearance/OskAppearanceController.ts";
import { NativeTouchCapture } from "../src/swipe/touch-capture.ts";
import { DualPadSwipeCapture } from "../src/swipe/dual-pad-capture.ts";
import {
  BUTTON_LPAD_CLICK,
  DEFAULT_LPAD_TOUCH,
  DEFAULT_RPAD_TOUCH,
  VZ_LPAD,
} from "../src/osk-core/fiber-probe.ts";

class MiniStyle {
  #props = new Map();
  setProperty(k, v) {
    this.#props.set(k, String(v));
  }
  getPropertyValue(k) {
    return this.#props.get(k) ?? "";
  }
  removeProperty(k) {
    this.#props.delete(k);
  }
}

class MiniClassList {
  #owner;
  #set = new Set();
  constructor(owner) {
    this.#owner = owner;
  }
  syncFromString(str) {
    this.#set = new Set(String(str || "").split(/\s+/).filter(Boolean));
  }
  contains(cls) {
    return this.#set.has(cls);
  }
  add(...items) {
    for (const i of items) if (i) this.#set.add(i);
    this.#owner._syncClassName(Array.from(this.#set).join(" "));
  }
  remove(...items) {
    for (const i of items) this.#set.delete(i);
    this.#owner._syncClassName(Array.from(this.#set).join(" "));
  }
}

function matchesSingleSelector(el, rawSel) {
  let sel = rawSel.trim();
  if (!sel || !el || el.nodeType !== 1) return false;
  if (sel.startsWith(":scope")) {
    sel = sel.slice(6).trim();
    if (!sel) return true;
  }
  // Handle :not(...) clauses
  const notRe = /:not\(([^)]+)\)/g;
  let m;
  while ((m = notRe.exec(sel)) !== null) {
    if (matchesSingleSelector(el, m[1])) return false;
  }
  sel = sel.replace(notRe, "").trim();
  if (!sel) return true;

  const attrRe = /\[([^\]=~|^$*]+)(?:="([^"]*)")?\]/g;
  while ((m = attrRe.exec(sel)) !== null) {
    const attrName = m[1];
    const attrVal = m[2];
    if (attrVal === undefined) {
      if (!el.hasAttribute(attrName)) return false;
    } else if (el.getAttribute(attrName) !== attrVal) {
      return false;
    }
  }
  sel = sel.replace(attrRe, "");

  const clsRe = /\.([A-Za-z0-9_-]+)/g;
  while ((m = clsRe.exec(sel)) !== null) {
    if (!el.classList.contains(m[1])) return false;
  }
  sel = sel.replace(clsRe, "").trim();

  if (sel && sel !== "*") {
    if (el.tagName.toLowerCase() !== sel.toLowerCase()) return false;
  }
  return true;
}

function matchesCompoundSelector(el, selectorGroup, scopeRoot) {
  const alternatives = selectorGroup.split(",").map((s) => s.trim()).filter(Boolean);
  for (const alt of alternatives) {
    let expr = alt;
    let directFromScope = false;
    if (expr.startsWith(":scope >")) {
      directFromScope = true;
      expr = expr.slice(8).trim();
    } else if (expr.startsWith(":scope")) {
      expr = expr.slice(6).trim();
    }
    const tokens = expr.match(/(?:\[[^\]]*\]|\S)+/g) ?? [];
    if (tokens.length === 1 && tokens[0] !== ">") {
      if (directFromScope && el.parentNode !== scopeRoot) continue;
      if (matchesSingleSelector(el, tokens[0])) return true;
      continue;
    }
    // Right-to-left simple combinator matcher (`A B` and `A > B`)
    let cur = el;
    let idx = tokens.length - 1;
    let ok = true;
    while (idx >= 0) {
      const tok = tokens[idx];
      if (!cur || !matchesSingleSelector(cur, tok)) {
        ok = false;
        break;
      }
      idx -= 1;
      if (idx < 0) break;
      if (tokens[idx] === ">") {
        idx -= 1;
        cur = cur.parentNode;
        if (!cur || cur.nodeType !== 1) {
          ok = false;
          break;
        }
      } else {
        const prevTok = tokens[idx];
        let anc = cur.parentNode;
        while (anc && anc.nodeType === 1 && !matchesSingleSelector(anc, prevTok)) {
          anc = anc.parentNode;
        }
        if (!anc || anc.nodeType !== 1) {
          ok = false;
          break;
        }
        cur = anc;
        idx -= 1;
      }
    }
    if (ok && (!directFromScope || cur.parentNode === scopeRoot)) {
      return true;
    }
  }
  return false;
}

class MiniElement {
  nodeType = 1;
  tagName;
  ownerDocument;
  parentNode = null;
  children = [];
  style = new MiniStyle();
  classList;
  #className = "";
  #attrs = new Map();
  #listeners = new Map();
  scrollLeft = 0;
  scrollTop = 0;
  offsetHeight = 32;
  #text = "";
  rect = { x: 0, y: 0, left: 0, top: 0, right: 600, bottom: 260, width: 600, height: 260 };

  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.classList = new MiniClassList(this);
  }

  get isConnected() {
    let cur = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur === this.ownerDocument || cur === this.ownerDocument?.documentElement || cur === this.ownerDocument?.body;
  }

  get className() {
    return this.#className;
  }
  set className(v) {
    this.#className = String(v || "");
    this.classList.syncFromString(this.#className);
  }
  _syncClassName(v) {
    this.#className = v;
  }

  get id() {
    return this.#attrs.get("id") ?? "";
  }
  set id(v) {
    this.setAttribute("id", String(v));
  }

  get textContent() {
    if (this.children.length === 0) return this.#text;
    return this.#text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    this.children = [];
    this.#text = String(v ?? "");
  }

  get firstElementChild() {
    return this.children[0] ?? null;
  }
  get childElementCount() {
    return this.children.length;
  }

  setAttribute(name, val) {
    const s = String(val);
    this.#attrs.set(name, s);
    if (name === "class") this.className = s;
  }
  getAttribute(name) {
    if (name === "class") return this.#className || null;
    return this.#attrs.has(name) ? this.#attrs.get(name) : null;
  }
  hasAttribute(name) {
    if (name === "class") return Boolean(this.#className);
    return this.#attrs.has(name);
  }
  removeAttribute(name) {
    this.#attrs.delete(name);
    if (name === "class") this.className = "";
  }

  appendChild(child) {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...nodes) {
    for (const n of nodes) this.appendChild(n);
  }
  remove() {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  matches(sel) {
    return matchesCompoundSelector(this, sel, this.parentNode);
  }

  closest(sel) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (matchesCompoundSelector(cur, sel, cur.parentNode)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(sel) {
    const out = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (matchesCompoundSelector(ch, sel, this)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }

  getBoundingClientRect() {
    return this.rect;
  }

  addEventListener(type, fn, opts) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    if (!this.#listeners.has(type)) this.#listeners.set(type, []);
    this.#listeners.get(type).push({ fn, capture });
  }

  removeEventListener(type, fn, opts) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const arr = this.#listeners.get(type);
    if (!arr) return;
    this.#listeners.set(
      type,
      arr.filter((item) => !(item.fn === fn && item.capture === capture)),
    );
  }

  _getListeners(type, capture) {
    return (this.#listeners.get(type) ?? []).filter((l) => l.capture === capture);
  }

  dispatchEvent(ev) {
    if (!ev.target) ev.target = this;
    const path = [];
    let cur = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    if (path[path.length - 1] !== this.ownerDocument && this.ownerDocument) {
      path.push(this.ownerDocument);
    }

    // Capture phase (top -> target)
    for (let i = path.length - 1; i >= 0; i--) {
      if (ev._stopped) break;
      const node = path[i];
      ev.currentTarget = node;
      for (const l of node._getListeners(ev.type, true)) {
        if (ev._stoppedImmediate) break;
        l.fn.call(node, ev);
      }
    }
    // Target + Bubble phase (AT_TARGET always runs non-capture listeners per W3C DOM; ancestors require bubbles !== false)
    const maxBubbleIdx = ev.bubbles === false ? Math.min(1, path.length) : path.length;
    for (let i = 0; i < maxBubbleIdx; i++) {
      if (ev._stopped) break;
      const node = path[i];
      ev.currentTarget = node;
      for (const l of node._getListeners(ev.type, false)) {
        if (ev._stoppedImmediate) break;
        l.fn.call(node, ev);
      }
    }
    return !ev.defaultPrevented;
  }
}

class MiniDocument extends MiniElement {
  defaultView = null;
  head;
  body;
  documentElement;
  constructor() {
    super("#document", null);
    this.nodeType = 9;
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.appendChild(this.documentElement);
    this.documentElement.append(this.head, this.body);
  }
  createElement(tag) {
    return new MiniElement(tag, this);
  }
  createElementNS(_ns, tag) {
    return new MiniElement(tag, this);
  }
  getElementById(id) {
    return this.querySelector(`[id="${id}"]`);
  }
}

function makeSimEvent(type, props = {}) {
  const ev = {
    type,
    bubbles: true,
    defaultPrevented: false,
    _stopped: false,
    _stoppedImmediate: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this._stopped = true;
    },
    stopImmediatePropagation() {
      this._stopped = true;
      this._stoppedImmediate = true;
    },
    ...props,
  };
  return ev;
}

function buildMockOskDom(candidateCount = 30) {
  const doc = new MiniDocument();
  const kbRoot = doc.createElement("div");
  kbRoot.setAttribute("id", "virtual keyboard");
  doc.body.appendChild(kbRoot);

  const panel = doc.createElement("div");
  panel.className = "Panel Keyboard Extended Row_5 Layout_schinese";
  panel.setAttribute("data-kb-osk-panel", "1");
  kbRoot.appendChild(panel);

  const imeRow = doc.createElement("div");
  imeRow.className = "Panel Row_IME";
  panel.appendChild(imeRow);

  const upPager = doc.createElement("div");
  upPager.className = "Key Focusable";
  upPager.setAttribute("role", "button");
  upPager.setAttribute("data-key", "IME_LUT_Up");
  const upSpan = doc.createElement("span");
  upSpan.textContent = "◀";
  upPager.appendChild(upSpan);
  imeRow.appendChild(upPager);

  const cells = [];
  for (let i = 0; i < candidateCount; i++) {
    const cell = doc.createElement("div");
    cell.className = `Key Focusable Col_${i}`;
    cell.setAttribute("role", "button");
    cell.setAttribute("data-key", `IME_LUT_Select_${i}`);
    const pill = doc.createElement("div");
    const label = doc.createElement("span");
    label.textContent = `候选${String(i).padStart(2, "0")}`;
    pill.appendChild(label);
    cell.appendChild(pill);
    imeRow.appendChild(cell);
    cells.push(cell);
  }

  const downPager = doc.createElement("div");
  downPager.className = "Key Focusable";
  downPager.setAttribute("role", "button");
  downPager.setAttribute("data-key", "IME_LUT_Down");
  const downSpan = doc.createElement("span");
  downSpan.textContent = "▶";
  downPager.appendChild(downSpan);
  imeRow.appendChild(downPager);

  // Add standard Row_0 .. Row_4 with [a-z] keys so stampKeyboardStructure recognizes std layout
  const rows = [
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "Backspace"],
    ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
    ["a", "s", "d", "f", "g", "h", "j", "k", "l", "Enter"],
    ["Shift", "z", "x", "c", "v", "b", "n", "m", ",", "."],
    [" ", "VKClose"],
  ];
  const keyEls = new Map();
  rows.forEach((rKeys, rIdx) => {
    const rowEl = doc.createElement("div");
    rowEl.className = `Panel Row_${rIdx}`;
    rKeys.forEach((k, cIdx) => {
      const kEl = doc.createElement("div");
      kEl.className = "Key Focusable";
      kEl.setAttribute("role", "button");
      kEl.setAttribute("data-key", k);
      kEl.rect = {
        x: 20 + cIdx * 50,
        y: 60 + rIdx * 42,
        left: 20 + cIdx * 50,
        top: 60 + rIdx * 42,
        right: 68 + cIdx * 50,
        bottom: 100 + rIdx * 42,
        width: 48,
        height: 40,
      };
      const cap = doc.createElement("div");
      const sp = doc.createElement("span");
      sp.textContent = k;
      cap.appendChild(sp);
      kEl.appendChild(cap);
      rowEl.appendChild(kEl);
      keyEls.set(k, kEl);
    });
    panel.appendChild(rowEl);
  });

  return { doc, kbRoot, panel, imeRow, cells, upPager, downPager, keyEls };
}

test("osk-stylesheet raises trackpad cursor layer above expanded Row_IME and ime-chrome without blocking pointer hits", () => {
  const css = buildOskStyleSheetText();
  const padRuleMatch = css.match(
    /\[data-kb-styled="1"\]\s*\[data-kb-pad-layer="1"\][\s\S]*?\{([\s\S]*?)\}/,
  );
  assert.ok(padRuleMatch, "pad-layer rule must exist");
  assert.match(padRuleMatch[1], /z-index:\s*9\s*!important/);
  assert.match(padRuleMatch[1], /pointer-events:\s*none\s*!important/);

  const expandedRuleMatch = css.match(
    /\[data-kb-styled="1"\]\s*\[data-kb-osk-panel="1"\]\[data-kb-ime-expanded="1"\]\s*\[data-kb-ime-row="1"\]\s*\{([\s\S]*?)\}/,
  );
  assert.ok(expandedRuleMatch, "expanded Row_IME overlay rule must exist");
  assert.match(expandedRuleMatch[1], /z-index:\s*7\s*!important/);
  assert.match(expandedRuleMatch[1], /flex-wrap:\s*wrap\s*!important/);
  assert.match(expandedRuleMatch[1], /overflow-y:\s*auto\s*!important/);
});

test("ime-chrome supports 30-candidate expansion, vertical touch drag scroll without accidental commit, pager retention, and word-cell collapse", async () => {
  const { doc, panel, imeRow, cells, downPager } = buildMockOskDom(30);
  const cleanups = new Map();
  mountOskImeChrome(doc, panel, cleanups);

  const expandBtn = panel.querySelector(".kb-osk-ime-expand-btn");
  assert.ok(expandBtn, "expand button mounted");
  assert.equal(expandBtn.getAttribute("data-kb-visible"), "1");
  assert.equal(cells.length, 30);
  assert.equal(cells[29].getAttribute("data-kb-ime-cell"), "1");
  assert.equal(downPager.getAttribute("data-kb-ime-pager"), "1");

  // 1. Collapsed horizontal drag scrolls scrollLeft and suppresses follow-up tap/click
  let bubbleTouchEnds = 0;
  let bubbleClicks = 0;
  cells[2].addEventListener("touchend", () => {
    bubbleTouchEnds += 1;
  });
  cells[2].addEventListener("click", () => {
    bubbleClicks += 1;
  });

  cells[2].dispatchEvent(
    makeSimEvent("touchstart", { touches: [{ clientX: 200, clientY: 20 }] }),
  );
  cells[2].dispatchEvent(
    makeSimEvent("touchmove", { touches: [{ clientX: 120, clientY: 22 }] }),
  );
  assert.equal(imeRow.scrollLeft, 80);
  const teCollapsed = makeSimEvent("touchend", { touches: [], changedTouches: [{ clientX: 120, clientY: 22 }] });
  cells[2].dispatchEvent(teCollapsed);
  assert.equal(teCollapsed.defaultPrevented, true);
  assert.equal(bubbleTouchEnds, 0);
  const clkCollapsed = makeSimEvent("click");
  cells[2].dispatchEvent(clkCollapsed);
  assert.equal(clkCollapsed.defaultPrevented, true);
  assert.equal(bubbleClicks, 0);

  // 2. Expand multi-row dropdown sheet
  expandBtn.dispatchEvent(makeSimEvent("click"));
  assert.equal(panel.getAttribute("data-kb-ime-expanded"), "1");
  assert.equal(expandBtn.getAttribute("data-kb-expanded"), "1");
  assert.equal(imeRow.scrollLeft, 0);
  assert.equal(imeRow.scrollTop, 0);

  // 3. Vertical touch drag inside expanded multi-row sheet updates scrollTop and blocks accidental candidate selection
  let cell18TouchEnd = 0;
  let cell18Click = 0;
  cells[18].addEventListener("touchend", () => {
    cell18TouchEnd += 1;
  });
  cells[18].addEventListener("click", () => {
    cell18Click += 1;
  });

  cells[18].dispatchEvent(
    makeSimEvent("touchstart", { touches: [{ clientX: 140, clientY: 180 }] }),
  );
  cells[18].dispatchEvent(
    makeSimEvent("touchmove", { touches: [{ clientX: 142, clientY: 85 }] }),
  );
  assert.equal(imeRow.scrollTop, 95);

  const teExpanded = makeSimEvent("touchend", { touches: [], changedTouches: [{ clientX: 142, clientY: 85 }] });
  cells[18].dispatchEvent(teExpanded);
  assert.equal(teExpanded.defaultPrevented, true);
  assert.equal(cell18TouchEnd, 0, "vertical drag touchend must not reach Valve HandleTouchEnd");

  const clkExpanded = makeSimEvent("click");
  cells[18].dispatchEvent(clkExpanded);
  assert.equal(clkExpanded.defaultPrevented, true);
  assert.equal(cell18Click, 0, "vertical drag synthetic click must be suppressed");
  assert.equal(panel.getAttribute("data-kb-ime-expanded"), "1", "sheet stays expanded after scroll");

  // 4. Tapping IME_LUT_Down pager keeps expanded sheet OPEN and resets scrollTop = 0
  downPager.dispatchEvent(makeSimEvent("click"));
  await Promise.resolve();
  assert.equal(panel.getAttribute("data-kb-ime-expanded"), "1", "pager click must keep sheet expanded");
  assert.equal(imeRow.scrollTop, 0, "pager click resets scrollTop for new 30-candidate page");

  // 5. Tapping word candidate cell [data-kb-ime-cell="1"] (slot 24) auto-collapses expanded sheet
  cells[24].dispatchEvent(makeSimEvent("click"));
  assert.equal(cell18Click, 0);
  await Promise.resolve();
  assert.equal(panel.getAttribute("data-kb-ime-expanded"), null);
  assert.equal(expandBtn.getAttribute("data-kb-expanded"), null);

  collapseOskImeExpanded(panel);
  cleanups.get(panel)?.();
});

test("OskAppearanceController wraps kbNode.TypeKeyInternal for slot>=5 and slot>=10 via KEY_KB_LUT_SELECT_BASE, preserves expanded scrollTop across unrelated mutations, and restores cleanly on dispose", () => {
  const { doc, kbRoot, panel, imeRow, cells } = buildMockOskDom(30);

  const imeEvents = [];
  const origCalls = [];
  const origTypeKeyInternal = function (keyObj) {
    origCalls.push(keyObj);
    const s = typeof keyObj?.strKey === "string" ? keyObj.strKey : "";
    if (s.startsWith("IME_LUT_Select_")) {
      const r = Number.parseInt(s.slice(15), 10);
      // Valve's stock SteamUI bug: drops r > 9!
      if (r < 0 || r > 9) return;
      const n = ((r + 1) % 10).toString();
      this.context.process_key_event(n.charCodeAt(0), r + 2, 0);
    }
  };

  const kbNode = {
    m_keyboardDiv: panel,
    context: {
      process_key_event(keyval, keycode, state) {
        imeEvents.push({ keyval, keycode, state });
      },
    },
    TypeKeyInternal: origTypeKeyInternal,
    OnTrackpadHover() {},
    OnTrackpadAnalogInternal() {},
  };
  kbRoot.__reactFiber$mock = { stateNode: kbNode, return: null };

  let activePanelObserverCb = null;
  class MockMutationObserver {
    constructor(cb) {
      this._cb = cb;
    }
    observe(target) {
      if (target === panel) activePanelObserverCb = this._cb;
    }
    disconnect() {}
  }

  const prevWin = globalThis.window;
  const prevMo = globalThis.MutationObserver;
  const steamInstance = {
    BrowserWindow: null,
    MainRunningApp: null,
    VirtualKeyboardManager: { m_bIsShowing: true, SetVirtualKeyboardVisible() {}, SetVirtualKeyboardHidden() {} },
    IsStandaloneKeyboardWindow: () => false,
    IsDesktopOverlayWindow: () => false,
  };
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1", marginTop: "0", marginBottom: "5" }),
    SteamUIStore: {
      WindowStore: { SteamUIWindows: [steamInstance] },
    },
  };
  steamInstance.BrowserWindow = win;
  doc.defaultView = win;
  globalThis.window = win;
  globalThis.MutationObserver = MockMutationObserver;

  const ctrl = new OskAppearanceController();
  try {
    ctrl.setState({
      enabled: true,
      activeSchema: "rime_ice",
      appearance: {
        enabled: true,
        floating: true,
        themeId: "kb-slate-glass",
        widthPct: 75,
        keyHeightPx: 42,
        keyGapPx: 4,
        keyRadiusPx: 8,
        backdropBlurPx: 10,
        bgOpacity: 0.88,
        keyOpacity: 0.9,
        pointerOpacity: 0.85,
        wallpaperId: "",
        wallpaperFit: "cover",
        wallpaperPosY: 50,
        wallpaperScrim: 0.6,
        wallpaperBlurPx: 0,
        compactLayout: false,
        passiveTouchFocus: true,
        dragBarEnabled: false,
        posXNorm: 0.5,
        posYNorm: 0.88,
        trackpadDirectEnabled: true,
        trackpadScaleX: 1.65,
        trackpadScaleY: 1.55,
        trackpadThumbBias: 0.06,
        trackpadTriggerSoftPullPct: 35,
      },
    });

    assert.equal(ctrl.getDiagnosticSnapshot().safetyFuse.tripped, false, JSON.stringify(ctrl.getDiagnosticSnapshot()));
    assert.notEqual(kbNode.TypeKeyInternal, origTypeKeyInternal, "TypeKeyInternal must be wrapped");

    // Slot 2 (0..4): collapses expanded sheet and passes through cleanly
    panel.setAttribute("data-kb-ime-expanded", "1");
    kbNode.TypeKeyInternal({ strKey: "IME_LUT_Select_2" });
    assert.equal(panel.getAttribute("data-kb-ime-expanded"), null);
    assert.equal(imeEvents.length, 1);
    assert.equal(imeEvents[0].keyval, "3".charCodeAt(0));

    // Slot 7 (5..9): bypasses number-key collision via KEY_KB_LUT_SELECT_BASE + 7
    panel.setAttribute("data-kb-ime-expanded", "1");
    kbNode.TypeKeyInternal({ strKey: "IME_LUT_Select_7" });
    assert.equal(panel.getAttribute("data-kb-ime-expanded"), null);
    assert.equal(imeEvents.length, 2);
    assert.equal(imeEvents[1].keyval, KEY_KB_LUT_SELECT_BASE + 7);

    // Slot 23 (>= 10, dropped by Valve's r > 9): delivered via KEY_KB_LUT_SELECT_BASE + 23!
    panel.setAttribute("data-kb-ime-expanded", "1");
    kbNode.TypeKeyInternal({ strKey: "IME_LUT_Select_23" });
    assert.equal(panel.getAttribute("data-kb-ime-expanded"), null);
    assert.equal(imeEvents.length, 3);
    assert.equal(imeEvents[2].keyval, KEY_KB_LUT_SELECT_BASE + 23);
    assert.equal(imeEvents[2].keycode, 0);
    assert.equal(imeEvents[2].state, 0);

    // Pager IME_LUT_Down while expanded resets scrollTop = 0 and keeps expanded sheet open
    panel.setAttribute("data-kb-ime-expanded", "1");
    imeRow.scrollTop = 72;
    kbNode.TypeKeyInternal({ strKey: "IME_LUT_Down" });
    assert.equal(panel.getAttribute("data-kb-ime-expanded"), "1");
    assert.equal(imeRow.scrollTop, 0);

    // MutationObserver: unrelated mutation while expanded preserves scrollTop; candidate text mutation resets scrollTop;
    // clearing Row_IME candidates auto-collapses data-kb-ime-expanded!
    assert.equal(typeof activePanelObserverCb, "function", "panel MutationObserver registered");
    imeRow.scrollTop = 64;
    const dummyNode = doc.createElement("span");
    activePanelObserverCb([{ type: "childList", target: panel, addedNodes: [dummyNode], removedNodes: [] }]);
    assert.equal(imeRow.scrollTop, 64, "initial expanded pass records signature and preserves scrollTop");
    activePanelObserverCb([{ type: "childList", target: panel, addedNodes: [dummyNode], removedNodes: [] }]);
    assert.equal(imeRow.scrollTop, 64, "unrelated mutation while expanded must NOT reset scrollTop");

    cells[0].firstElementChild.firstElementChild.textContent = "新页候选00";
    activePanelObserverCb([{ type: "characterData", target: cells[0], addedNodes: [], removedNodes: [] }]);
    assert.equal(imeRow.scrollTop, 0, "candidate change while expanded resets scrollTop to 0");

    imeRow.children = [];
    activePanelObserverCb([{ type: "childList", target: imeRow, addedNodes: [], removedNodes: [cells[0]] }]);
    assert.equal(panel.getAttribute("data-kb-ime-expanded"), null, "clearing IME candidates auto-collapses expanded sheet");
  } finally {
    ctrl.dispose();
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevMo === undefined) delete globalThis.MutationObserver;
    else globalThis.MutationObserver = prevMo;
  }

  assert.equal(kbNode.TypeKeyInternal, origTypeKeyInternal, "TypeKeyInternal restored on dispose");
});

test("NativeTouchCapture and DualPadSwipeCapture never hijack touches or trackpad clicks/drags when data-kb-ime-expanded=1", () => {
  const { doc, kbRoot, panel, imeRow, cells, keyEls } = buildMockOskDom(30);
  mountOskImeChrome(doc, panel, new Map());
  const expandBtn = panel.querySelector(".kb-osk-ime-expand-btn");

  const geometry = {
    touchScale: 1,
    rectToViewportScale: 1,
    medianWidth: 48,
    medianHeight: 40,
    bounds: { x: 0, y: 0, width: 600, height: 260 },
    keys: ["w", "e", "r", "t", "y", "a", "s", "d", "f", "g"].map((k, idx) => ({
      key: k,
      x: 20 + (idx % 5) * 50,
      y: 100 + Math.floor(idx / 5) * 42,
      width: 48,
      height: 40,
      centerX: 44 + (idx % 5) * 50,
      centerY: 120 + Math.floor(idx / 5) * 42,
    })),
  };

  let analogCbs = [];
  let downCbs = [];
  let upCbs = [];
  let typedKeys = [];

  const binding = {
    id: "osk-test-1",
    root: kbRoot,
    padButtons: { left: DEFAULT_LPAD_TOUCH, right: DEFAULT_RPAD_TOUCH },
    manager: {
      HandleVirtualKeyDown(k) {
        typedKeys.push(k);
      },
    },
    keyboard: {
      m_keyboardDiv: panel,
      m_leftTrackpad: { active: true, x: 44, y: 120, lastElement: undefined },
      m_rightTrackpad: { active: false, x: 0, y: 0, lastElement: undefined },
      TypeKey(el) {
        typedKeys.push(el?.getAttribute?.("data-key") || "unknown");
      },
      m_trackpadInput: {
        RegisterForAnalog(cb) {
          analogCbs.push(cb);
          return { Unregister() {} };
        },
        RegisterForGamepadButtonDown(cb) {
          downCbs.push(cb);
          return { Unregister() {} };
        },
        RegisterForGamepadButtonUp(cb) {
          upCbs.push(cb);
          return { Unregister() {} };
        },
      },
    },
  };

  const completedTouches = [];
  const completedPads = [];
  const touchCap = new NativeTouchCapture(binding, geometry, {
    onComplete: (tr) => completedTouches.push(tr),
  });
  const padCap = new DualPadSwipeCapture(binding, geometry, {
    handoffGraceMs: 0,
    onComplete: (tr) => completedPads.push(tr),
  });

  try {
    // Expand candidate sheet
    panel.setAttribute("data-kb-ime-expanded", "1");

    // 1. Touching empty scrim gap inside expanded .Row_IME (where domKey === "") directly over 'w' -> 't' coordinates:
    //    MUST NOT start or complete a touch swipe trace!
    imeRow.dispatchEvent(
      makeSimEvent("touchstart", {
        touches: [{ identifier: 1, clientX: 44, clientY: 120, target: imeRow }],
        changedTouches: [{ identifier: 1, clientX: 44, clientY: 120, target: imeRow }],
      }),
    );
    imeRow.dispatchEvent(
      makeSimEvent("touchmove", {
        touches: [{ identifier: 1, clientX: 194, clientY: 120, target: imeRow }],
        changedTouches: [{ identifier: 1, clientX: 194, clientY: 120, target: imeRow }],
      }),
    );
    imeRow.dispatchEvent(
      makeSimEvent("touchend", {
        touches: [],
        changedTouches: [{ identifier: 1, clientX: 194, clientY: 120, target: imeRow }],
      }),
    );
    assert.equal(completedTouches.length, 0, "expanded Row_IME scrim touch must never trigger [a-z] swipe");

    // 2. Pressing & dragging trackpad while data-kb-ime-expanded="1" (even with lastElement = expandBtn or scrim gap):
    //    MUST NOT claim a pad swipe OR emit an underlying [a-z] single-key tap, and vgp_onbuttondown on slot 18 passes through!
    binding.keyboard.m_leftTrackpad.lastElement = expandBtn;
    const vgpDownOnCell18 = makeSimEvent("vgp_onbuttondown", { detail: { source: VZ_LPAD } });
    cells[18].dispatchEvent(vgpDownOnCell18);
    assert.equal(vgpDownOnCell18.defaultPrevented, false, "vgp_onbuttondown on candidate pill must pass straight through");

    for (const cb of analogCbs) cb(DEFAULT_LPAD_TOUCH, 0, -0.5, 0.0);
    for (const cb of downCbs) cb(BUTTON_LPAD_CLICK, VZ_LPAD, 0, false);
    binding.keyboard.m_leftTrackpad.x = 194;
    binding.keyboard.m_leftTrackpad.y = 120;
    for (const cb of analogCbs) cb(DEFAULT_LPAD_TOUCH, 0, 0.4, 0.0);
    for (const cb of upCbs) cb(BUTTON_LPAD_CLICK, VZ_LPAD, 0);

    assert.equal(completedPads.length, 0, "trackpad drag while expanded must never claim [a-z] swipe");
    assert.equal(typedKeys.length, 0, "trackpad release while expanded must never type underlying [a-z] key");

    // 3. Collapse sheet -> normal [a-z] touch swipe works immediately again
    panel.removeAttribute("data-kb-ime-expanded");
    const wEl = keyEls.get("w");
    wEl.dispatchEvent(
      makeSimEvent("touchstart", {
        touches: [{ identifier: 2, clientX: 44, clientY: 120, target: wEl }],
        changedTouches: [{ identifier: 2, clientX: 44, clientY: 120, target: wEl }],
      }),
    );
    wEl.dispatchEvent(
      makeSimEvent("touchmove", {
        touches: [{ identifier: 2, clientX: 194, clientY: 120, target: wEl }],
        changedTouches: [{ identifier: 2, clientX: 194, clientY: 120, target: wEl }],
      }),
    );
    wEl.dispatchEvent(
      makeSimEvent("touchend", {
        touches: [],
        changedTouches: [{ identifier: 2, clientX: 194, clientY: 120, target: wEl }],
      }),
    );
    assert.equal(completedTouches.length, 1, "normal [a-z] touch swipe works once expanded sheet collapses");
  } finally {
    touchCap.dispose();
    padCap.dispose();
  }
});

test("Scheme A Real OSK dual-tier bridge: expand button sends 0x0100F901, candidate IME_LUT_Select_14 sends 0x0100F80E BEFORE collapsing without clobbering ps=30, re-click collapse sends 0x0100F900, and OSK hide notifies 0x0100F900", async () => {
  const { doc, kbRoot, panel, cells } = buildMockOskDom(30);

  const imeEvents = [];
  const expandedChangeLog = [];
  panel.addEventListener(KB_IME_EXPANDED_CHANGE_EVENT, (ev) => {
    expandedChangeLog.push(Boolean(ev?.detail?.expanded));
  });

  const origTypeKeyInternal = function (keyObj) {
    const s = typeof keyObj?.strKey === "string" ? keyObj.strKey : "";
    if (s.startsWith("IME_LUT_Select_")) {
      const r = Number.parseInt(s.slice(15), 10);
      if (r < 0 || r > 9) return;
      const n = ((r + 1) % 10).toString();
      this.context.process_key_event(n.charCodeAt(0), r + 2, 0);
    }
  };

  const kbNode = {
    m_keyboardDiv: panel,
    context: {
      process_key_event(keyval, keycode, state) {
        imeEvents.push({ keyval, keycode, state, domExpandedAtCall: panel.getAttribute("data-kb-ime-expanded") });
      },
    },
    TypeKeyInternal: origTypeKeyInternal,
    OnTrackpadHover() {},
    OnTrackpadAnalogInternal() {},
  };
  kbRoot.__reactFiber$mock = { stateNode: kbNode, return: null };

  // Wire candidate cell click bubble handler just like SteamUI's Key button -> kbNode.TypeKeyInternal
  cells[14].addEventListener("click", () => {
    kbNode.TypeKeyInternal({ strKey: "IME_LUT_Select_14" });
  });

  class MockMutationObserver {
    observe() {}
    disconnect() {}
  }

  const prevWin = globalThis.window;
  const prevMo = globalThis.MutationObserver;
  const steamInstance = {
    BrowserWindow: null,
    MainRunningApp: null,
    VirtualKeyboardManager: {
      m_bIsShowing: true,
      SetVirtualKeyboardVisible() {},
      SetVirtualKeyboardHidden() {},
    },
    IsStandaloneKeyboardWindow: () => false,
    IsDesktopOverlayWindow: () => false,
  };
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1", marginTop: "0", marginBottom: "5" }),
    SteamUIStore: {
      WindowStore: { SteamUIWindows: [steamInstance] },
    },
  };
  steamInstance.BrowserWindow = win;
  doc.defaultView = win;
  globalThis.window = win;
  globalThis.MutationObserver = MockMutationObserver;

  const ctrl = new OskAppearanceController();
  try {
    ctrl.setState({
      enabled: true,
      activeSchema: "rime_ice",
      appearance: {
        enabled: true,
        floating: true,
        themeId: "kb-slate-glass",
        widthPct: 75,
        keyHeightPx: 42,
        keyGapPx: 4,
        keyRadiusPx: 8,
        backdropBlurPx: 10,
        bgOpacity: 0.88,
        keyOpacity: 0.9,
        pointerOpacity: 0.85,
        wallpaperId: "",
        wallpaperFit: "cover",
        wallpaperPosY: 50,
        wallpaperScrim: 0.6,
        wallpaperBlurPx: 0,
        compactLayout: false,
        passiveTouchFocus: true,
        dragBarEnabled: false,
        posXNorm: 0.5,
        posYNorm: 0.88,
        trackpadDirectEnabled: true,
        trackpadScaleX: 1.65,
        trackpadScaleY: 1.55,
        trackpadThumbBias: 0.06,
        trackpadTriggerSoftPullPct: 35,
      },
    });

    const expandBtn = panel.querySelector(".kb-osk-ime-expand-btn");
    assert.ok(expandBtn, "expand button mounted");

    // 1. Clicking .kb-osk-ime-expand-btn sends KEY_KB_IME_EXPAND_ON (0x0100F901)
    let fakeClock = 1000;
    const origPerfNow = performance.now;
    performance.now = () => fakeClock;
    try {
      expandBtn.dispatchEvent(makeSimEvent("click"));
      assert.equal(panel.getAttribute("data-kb-ime-expanded"), "1");
      assert.equal(imeEvents.length, 1);
      assert.equal(imeEvents[0].keyval, KEY_KB_IME_EXPAND_ON);
      assert.deepEqual(expandedChangeLog, [true]);

      // 2. Clicking candidate IME_LUT_Select_14 sends 0x0100F80E BEFORE collapsing UI (NEVER sending 0x0100F900 before selection!)
      cells[14].dispatchEvent(makeSimEvent("click"));
      await Promise.resolve();
      assert.equal(panel.getAttribute("data-kb-ime-expanded"), null);
      assert.equal(expandBtn.getAttribute("data-kb-expanded"), null);
      assert.equal(imeEvents.length, 2, "must emit ONLY selection 0x0100F80E without premature/duplicate 0x0100F900");
      assert.equal(imeEvents[1].keyval, KEY_KB_LUT_SELECT_BASE + 14);
      assert.equal(imeEvents[1].domExpandedAtCall, "1", "selection fires BEFORE DOM collapses");

      // 3. Re-expanding and clicking .kb-osk-ime-expand-btn again to collapse sends KEY_KB_IME_EXPAND_OFF (0x0100F900)
      fakeClock += 200;
      expandBtn.dispatchEvent(makeSimEvent("click"));
      assert.equal(panel.getAttribute("data-kb-ime-expanded"), "1");
      assert.equal(imeEvents.length, 3);
      assert.equal(imeEvents[2].keyval, KEY_KB_IME_EXPAND_ON);

      fakeClock += 200;
      expandBtn.dispatchEvent(makeSimEvent("click"));
      assert.equal(panel.getAttribute("data-kb-ime-expanded"), null);
      assert.equal(imeEvents.length, 4);
      assert.equal(imeEvents[3].keyval, KEY_KB_IME_EXPAND_OFF);

      // 4. Hiding real OSK while expanded collapses DOM and notifies backend with KEY_KB_IME_EXPAND_OFF (0x0100F900)
      fakeClock += 200;
      expandBtn.dispatchEvent(makeSimEvent("click"));
      assert.equal(panel.getAttribute("data-kb-ime-expanded"), "1");
      assert.equal(imeEvents.length, 5);
      assert.equal(imeEvents[4].keyval, KEY_KB_IME_EXPAND_ON);

      steamInstance.VirtualKeyboardManager.m_bIsShowing = false;
      ctrl.reconcileAll();
      assert.equal(panel.getAttribute("data-kb-ime-expanded"), null);
      assert.equal(imeEvents.length, 6);
      assert.equal(imeEvents[5].keyval, KEY_KB_IME_EXPAND_OFF);
    } finally {
      performance.now = origPerfNow;
    }
  } finally {
    ctrl.dispose();
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevMo === undefined) delete globalThis.MutationObserver;
    else globalThis.MutationObserver = prevMo;
  }
});
