import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import esbuild from "esbuild";
import React from "react";

import {
  computeSchemeACandidateWindow,
  SCHEME_A_COLLAPSED_PAGE_SIZE,
  SCHEME_A_EXPANDED_PAGE_SIZE,
  SCHEME_A_MAX_CANDIDATE_POOL,
  stepSchemeACandidatePage,
} from "../src/appearance/sim-symbol-state.ts";
import { DEFAULT_APPEARANCE_CONFIG } from "../src/appearance/themes.ts";
import { kbCoreStyles, kbLayoutUtilityStyles, kbStyles } from "../src/styles/index.ts";
import { PAD_BTN_BUMPER_LEFT, PAD_BTN_BUMPER_RIGHT, PAD_BTN_RSTICK_CLICK } from "../src/voice/context-detector.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function make60Candidates(prefix = "词") {
  return Array.from({ length: 75 }, (_, i) => `${prefix}${String(i).padStart(2, "0")}`);
}

class MiniStyle {
  #map = new Map();
  opacity = "";
  transform = "";
  paddingTop = "3px";
  setProperty(k, v) {
    this.#map.set(k, String(v));
    if (k === "opacity") this.opacity = String(v);
    if (k === "transform") this.transform = String(v);
  }
  getPropertyValue(k) {
    return this.#map.get(k) ?? "";
  }
  removeProperty(k) {
    this.#map.delete(k);
  }
}

function matchesSimpleSelector(el, selRaw) {
  const sel = selRaw.trim();
  if (!sel || !el || el.nodeType !== 1) return false;
  let rest = sel;
  const attrRe = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
  let m;
  while ((m = attrRe.exec(sel)) !== null) {
    const [, k, v] = m;
    if (!el.hasAttribute(k)) return false;
    if (v !== undefined && el.getAttribute(k) !== v) return false;
  }
  rest = rest.replace(attrRe, "");
  const clsRe = /\.([A-Za-z0-9_-]+)/g;
  while ((m = clsRe.exec(rest)) !== null) {
    if (!el.classList.contains(m[1])) return false;
  }
  rest = rest.replace(clsRe, "").trim();
  if (rest && rest !== "*") {
    if (el.tagName.toLowerCase() !== rest.toLowerCase()) return false;
  }
  return true;
}

function matchesSelectorList(el, selectorList) {
  return String(selectorList)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .some((s) => matchesSimpleSelector(el, s));
}

class MiniDomElement {
  nodeType = 1;
  tagName;
  ownerDocument;
  parentNode = null;
  children = [];
  style = new MiniStyle();
  #attrs = new Map();
  #classes = new Set();
  #listeners = new Map();
  scrollLeft = 0;
  scrollTop = 0;
  clientWidth = 780;
  value = "";
  selectionStart = 0;
  selectionEnd = 0;
  rect = { x: 20, y: 40, left: 20, top: 40, right: 760, bottom: 290, width: 740, height: 250 };

  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName || "div").toUpperCase();
    this.ownerDocument = ownerDocument;
    this.classList = {
      contains: (c) => this.#classes.has(c),
      add: (...cs) => cs.forEach((c) => c && this.#classes.add(c)),
      remove: (...cs) => cs.forEach((c) => this.#classes.delete(c)),
    };
  }

  get isConnected() {
    let cur = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur === this.ownerDocument || cur === this.ownerDocument?.body;
  }

  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }

  get className() {
    return Array.from(this.#classes).join(" ");
  }

  set className(v) {
    this.#classes = new Set(String(v || "").split(/\s+/).filter(Boolean));
  }

  setAttribute(k, v) {
    const sv = String(v);
    if (k === "class") {
      this.className = sv;
      return;
    }
    this.#attrs.set(k, sv);
  }

  getAttribute(k) {
    if (k === "class") return this.className || null;
    return this.#attrs.has(k) ? this.#attrs.get(k) : null;
  }

  hasAttribute(k) {
    if (k === "class") return this.#classes.size > 0;
    return this.#attrs.has(k);
  }

  removeAttribute(k) {
    if (k === "class") {
      this.#classes.clear();
      return;
    }
    this.#attrs.delete(k);
  }

  appendChild(ch) {
    if (!ch) return ch;
    if (ch.parentNode) {
      const i = ch.parentNode.children.indexOf(ch);
      if (i >= 0) ch.parentNode.children.splice(i, 1);
    }
    ch.parentNode = this;
    this.children.push(ch);
    return ch;
  }

  remove() {
    if (this.parentNode) {
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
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

  closest(sel) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (matchesSelectorList(cur, sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const ch of n.children) {
        if (ch.nodeType === 1) {
          if (matchesSelectorList(ch, sel)) out.push(ch);
          walk(ch);
        }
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

  setPointerCapture() {}
  releasePointerCapture() {}
  scrollIntoView() {}
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = null;
  }
  setSelectionRange(s, e) {
    this.selectionStart = s;
    this.selectionEnd = e;
  }
  getContext() {
    return {
      clearRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      closePath() {},
      stroke() {},
      fill() {},
      save() {},
      restore() {},
      scale() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
    };
  }

  addEventListener(type, fn, opts) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    if (!this.#listeners.has(type)) this.#listeners.set(type, []);
    this.#listeners.get(type).push({ fn, capture });
  }

  removeEventListener(type, fn, opts) {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.#listeners.get(type);
    if (!list) return;
    this.#listeners.set(
      type,
      list.filter((item) => !(item.fn === fn && item.capture === capture)),
    );
  }

  _listeners(type, capture) {
    return (this.#listeners.get(type) ?? []).filter((item) => item.capture === capture);
  }

  dispatchEvent(ev) {
    if (!ev.target) ev.target = this;
    const path = [];
    let cur = this;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    if (this.ownerDocument && path[path.length - 1] !== this.ownerDocument) {
      path.push(this.ownerDocument);
    }
    for (let i = path.length - 1; i >= 0; i -= 1) {
      if (ev._stopped) break;
      const node = path[i];
      ev.currentTarget = node;
      for (const l of node._listeners(ev.type, true)) {
        if (ev._stoppedImmediate) break;
        l.fn.call(node, ev);
      }
    }
    if (ev.bubbles !== false) {
      for (let i = 0; i < path.length; i += 1) {
        if (ev._stopped) break;
        const node = path[i];
        ev.currentTarget = node;
        for (const l of node._listeners(ev.type, false)) {
          if (ev._stoppedImmediate) break;
          l.fn.call(node, ev);
        }
      }
    }
    return !ev.defaultPrevented;
  }
}

class MiniDomDocument extends MiniDomElement {
  defaultView = null;
  visibilityState = "visible";
  activeElement = null;
  head;
  body;
  documentElement;
  elementsFromPointImpl = null;

  constructor() {
    super("#document", null);
    this.nodeType = 9;
    this.ownerDocument = this;
    this.documentElement = new MiniDomElement("html", this);
    this.head = new MiniDomElement("head", this);
    this.body = new MiniDomElement("body", this);
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag) {
    return new MiniDomElement(tag, this);
  }

  createElementNS(_ns, tag) {
    return new MiniDomElement(tag, this);
  }

  elementsFromPoint(x, y) {
    if (typeof this.elementsFromPointImpl === "function") {
      return this.elementsFromPointImpl(x, y);
    }
    return [];
  }
}

function makeDomEvent(type, extra = {}) {
  return {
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
    ...extra,
  };
}

function makeShuangpinPluginState(overrides = {}) {
  return {
    enabled: true,
    activeRepoId: "rime-ice",
    activeSchema: "rime_ice",
    enabledAddons: [],
    deployed: true,
    runtime: {
      installed: true,
      diskBytes: 12582912,
      arch: "linux-x86_64",
      version: "1.19.0",
      librimeVersion: "1.19.0",
      mergedPlugins: [],
      installedSha256: "a".repeat(64),
      expectedVersion: "1.19.0",
      expectedSha256: "a".repeat(64),
      expectedSize: 100,
      filename: "librime.tar.zst",
      cdnBaseUrl: "https://example.invalid",
      needsUpdate: false,
    },
    ibus: { dropinInstalled: true, serviceActive: true, launcherReady: true },
    repositories: [
      {
        id: "rime-ice",
        name: "Rime Ice",
        repository: "iDvel/rime-ice",
        url: "https://github.com/iDvel/rime-ice",
        kind: "schema-pack",
        recommended: true,
        license: "GPL-3.0",
        description: "",
        estimatedSize: 1000,
        installed: true,
        active: true,
        installedAt: 1,
        versionRef: "main",
      },
    ],
    shuangpin: {
      enabled: true,
      scheme: "flypy",
      keycapHints: true,
    },
    phraseCount: 0,
    task: { status: "idle", phase: "", message: "", progress: 0 },
    appearance: { ...DEFAULT_APPEARANCE_CONFIG, wallpapers: [] },
    ...overrides,
  };
}

async function createInteractiveHarness({ vkmShowingRef = { current: false }, rpcHandlers = {} } = {}) {
  const entry = `
    export { SimulatedOskPreview } from "./src/appearance/SimulatedOskPreview.tsx";
    export { ShuangpinPage } from "./src/pages/ShuangpinPage.tsx";
    export { setLocale } from "./src/i18n.ts";
  `;
  const built = await esbuild.build({
    stdin: {
      contents: entry,
      resolveDir: rootDir,
      sourcefile: "stages-ime-paging-harness.tsx",
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    external: ["react", "react-dom", "@decky/ui", "@decky/api", "react-icons/*"],
  });

  const doc = new MiniDomDocument();
  let analogCb = null;
  let padDownCb = null;
  let padUpCb = null;

  class MockGamepadInputSource {
    EnableAnalogInputMessages() {}
    RegisterForAnalog(cb) {
      analogCb = cb;
      return { Unregister() { if (analogCb === cb) analogCb = null; } };
    }
    RegisterForGamepadButtonDown(cb) {
      padDownCb = cb;
      return { Unregister() { if (padDownCb === cb) padDownCb = null; } };
    }
    RegisterForGamepadButtonUp(cb) {
      padUpCb = cb;
      return { Unregister() { if (padUpCb === cb) padUpCb = null; } };
    }
    Destroy() {}
  }

  const win = {
    innerWidth: 854,
    innerHeight: 534,
    location: { search: "?language=schinese" },
    navigator: { language: "zh-CN", languages: ["zh-CN"] },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: doc,
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: () => ({
      borderRadius: "8px",
      display: "block",
      visibility: "visible",
      opacity: "1",
      getPropertyValue: () => "#62d9f5",
    }),
    requestAnimationFrame: (fn) => setTimeout(() => fn(performance.now()), 16),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    SteamClient: {
      Input: {
        SetKeyboardActionset() {},
      },
    },
    SteamUIStore: {
      m_GamepadNavigationManager: {
        m_rgGamepadInputSources: [new MockGamepadInputSource()],
      },
      m_WindowStore: {
        SteamUIWindows: [
          {
            VirtualKeyboardManager: {
              get m_bIsShowing() {
                return vkmShowingRef.current;
              },
              m_bIsVirtualKeyboardShowing: {
                get Value() {
                  return vkmShowingRef.current;
                },
                Subscribe: () => ({ Unsubscribe() {} }),
              },
            },
          },
        ],
      },
    },
  };
  doc.defaultView = win;

  let currentHooks = [];
  let hookCursor = 0;
  let pendingEffects = [];
  let pendingLayoutEffects = [];
  let isRendering = false;
  let needsRerender = false;
  let renderRootFn = () => null;
  let latestTree = null;

  function depsChanged(prev, next) {
    if (!Array.isArray(prev) || !Array.isArray(next) || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  function h(type, props, ...children) {
    const norm = { ...(props || {}) };
    delete norm.key;
    const flatChildren =
      children.length === 0 ? norm.children : children.length === 1 ? children[0] : children;
    return { type, props: { ...norm, children: flatChildren } };
  }

  const mockReact = {
    createElement: h,
    Fragment: Symbol.for("react.fragment"),
    useState(init) {
      const idx = hookCursor++;
      if (!(idx in currentHooks)) {
        currentHooks[idx] = typeof init === "function" ? init() : init;
      }
      const setState = (next) => {
        const prev = currentHooks[idx];
        const val = typeof next === "function" ? next(prev) : next;
        if (!Object.is(prev, val)) {
          currentHooks[idx] = val;
          rerender();
        }
      };
      return [currentHooks[idx], setState];
    },
    useRef(init) {
      const idx = hookCursor++;
      if (!(idx in currentHooks)) {
        currentHooks[idx] = { current: init };
      }
      return currentHooks[idx];
    },
    useEffect(fn, deps) {
      const idx = hookCursor++;
      pendingEffects.push({ idx, fn, deps });
    },
    useLayoutEffect(fn, deps) {
      const idx = hookCursor++;
      pendingLayoutEffects.push({ idx, fn, deps });
    },
    useMemo(fn, deps) {
      const idx = hookCursor++;
      const prev = currentHooks[idx];
      if (!prev || !deps || depsChanged(prev.deps, deps)) {
        const value = fn();
        currentHooks[idx] = { value, deps: deps ? [...deps] : undefined };
        return value;
      }
      return prev.value;
    },
    useCallback(fn, deps) {
      return mockReact.useMemo(() => fn, deps);
    },
    useContext(ctx) {
      return ctx?._currentValue ?? false;
    },
    createContext(def) {
      const ctx = {
        _currentValue: def,
        Provider({ value, children }) {
          const prev = ctx._currentValue;
          ctx._currentValue = value;
          const expanded = expandNode(children, doc.body);
          ctx._currentValue = prev;
          return expanded;
        },
      };
      return ctx;
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
    memo: (c) => c,
    forwardRef: (c) => c,
  };

  const mockJsxRuntime = {
    Fragment: mockReact.Fragment,
    jsx(type, props) {
      return h(type, props);
    },
    jsxs(type, props) {
      return h(type, props);
    },
  };

  const refDomCache = new WeakMap();

  function assignDomGeometry(dom, props) {
    const cls = String(props?.className || "");
    if (cls.includes("kb-sim-stage")) {
      dom.rect = { x: 0, y: 48, left: 0, top: 48, right: 780, bottom: 320, width: 780, height: 272 };
    } else if (cls.includes("kb-sim-osk")) {
      dom.rect = { x: 40, y: 80, left: 40, top: 80, right: 740, bottom: 310, width: 700, height: 230 };
    } else if (cls.includes("kb-sim-ime-row") && cls.includes("is-expanded")) {
      dom.rect = { x: 40, y: 94, left: 40, top: 94, right: 740, bottom: 306, width: 700, height: 212 };
    } else if (cls.includes("kb-sim-ime-row")) {
      dom.rect = { x: 40, y: 82, left: 40, top: 82, right: 710, bottom: 110, width: 670, height: 28 };
    } else if (props?.["data-sim-ime-expand"]) {
      dom.rect = { x: 712, y: 82, left: 712, top: 82, right: 738, bottom: 110, width: 26, height: 28 };
    } else if (props?.["data-sim-ime-pager"] === "prev") {
      dom.rect = { x: 640, y: 84, left: 640, top: 84, right: 664, bottom: 108, width: 24, height: 24 };
    } else if (props?.["data-sim-ime-pager"] === "next") {
      dom.rect = { x: 668, y: 84, left: 668, top: 84, right: 692, bottom: 108, width: 24, height: 24 };
    } else if (props?.["data-sim-cand-idx"] !== undefined) {
      const slot = Number(props["data-sim-cand-idx"]) % 5;
      dom.rect = {
        x: 45 + slot * 90,
        y: 84,
        left: 45 + slot * 90,
        top: 84,
        right: 125 + slot * 90,
        bottom: 108,
        width: 80,
        height: 24,
      };
    } else if (props?.["data-sim-key"] || props?.["data-sp-key"]) {
      const k = String(props["data-sim-key"] || props["data-sp-key"]);
      let slotIdx = 0;
      if (k.length === 1 && k >= "a" && k <= "z") {
        slotIdx = k.charCodeAt(0) - 97;
      } else {
        let hash = 0;
        for (let i = 0; i < k.length; i += 1) hash = (hash * 33 + k.charCodeAt(i)) % 97;
        slotIdx = 30 + hash;
      }
      const col = slotIdx % 12;
      const row = Math.floor(slotIdx / 12);
      dom.rect = {
        x: 44 + col * 52,
        y: 118 + row * 38,
        left: 44 + col * 52,
        top: 118 + row * 38,
        right: 90 + col * 52,
        bottom: 152 + row * 38,
        width: 46,
        height: 34,
      };
    } else if (cls.includes("kb-sp-keymap-stage")) {
      dom.rect = { x: 20, y: 60, left: 20, top: 60, right: 780, bottom: 300, width: 760, height: 240 };
    } else if (cls.includes("kb-sp-keymap-rows")) {
      dom.rect = { x: 24, y: 140, left: 24, top: 140, right: 776, bottom: 280, width: 752, height: 140 };
    }
  }

  function syncDomAttrs(dom, props) {
    if (props?.className !== undefined) dom.className = props.className || "";
    for (const [k, v] of Object.entries(props || {})) {
      if (k.startsWith("data-") || k.startsWith("aria-") || k === "role") {
        if (v === undefined || v === null || v === false) dom.removeAttribute(k);
        else dom.setAttribute(k, String(v));
      }
    }
    if (dom.tagName === "INPUT" && typeof props?.value === "string") {
      dom.value = props.value;
    }
    assignDomGeometry(dom, props);
  }

  function expandNode(node, parentDom) {
    if (node === null || node === undefined || typeof node === "boolean") return null;
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) {
      return node.map((n) => expandNode(n, parentDom)).filter((n) => n !== null);
    }
    if (typeof node === "object" && node.type) {
      if (node.type === mockReact.Fragment) {
        return expandNode(node.props?.children, parentDom);
      }
      if (typeof node.type === "function") {
        return expandNode(node.type(node.props || {}), parentDom);
      }
      if (typeof node.type === "string") {
        let dom = null;
        if (node.props?.ref && typeof node.props.ref === "object") {
          dom = refDomCache.get(node.props.ref);
          if (!dom) {
            dom = doc.createElement(node.type);
            refDomCache.set(node.props.ref, dom);
          }
          node.props.ref.current = dom;
        } else {
          dom = doc.createElement(node.type);
        }
        dom.children = [];
        syncDomAttrs(dom, node.props);
        if (parentDom) parentDom.appendChild(dom);
        const kids = expandNode(node.props?.children, dom);
        return { tag: node.type, props: node.props || {}, dom, children: kids };
      }
    }
    return null;
  }

  function runEffectQueue(queue) {
    for (const item of queue) {
      const prev = currentHooks[item.idx];
      if (!prev || item.deps === undefined || depsChanged(prev.deps, item.deps)) {
        if (typeof prev?.cleanup === "function") prev.cleanup();
        const slot = { deps: item.deps ? [...item.deps] : undefined, cleanup: undefined };
        currentHooks[item.idx] = slot;
        slot.cleanup = item.fn();
      }
    }
  }

  function rerender() {
    if (isRendering) {
      needsRerender = true;
      return latestTree;
    }
    do {
      needsRerender = false;
      isRendering = true;
      hookCursor = 0;
      pendingEffects = [];
      pendingLayoutEffects = [];
      doc.body.children = [];
      try {
        latestTree = expandNode(renderRootFn(), doc.body);
      } finally {
        isRendering = false;
      }
      runEffectQueue(pendingLayoutEffects);
      runEffectQueue(pendingEffects);
    } while (needsRerender);
    return latestTree;
  }

  const deckyUi = new Proxy(
    {
      NavEntryPositionPreferences: { MAINTAIN_X: 1, MAINTAIN_Y: 2, FIRST: 0 },
      Focusable: (props) => h("div", props, props?.children),
      TextField: (props) => h("input", { value: props?.value ?? "", onChange: props?.onChange }),
      showModal: () => ({ Close: () => {} }),
      findSP: () => null,
      findModuleExport: () => null,
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return (props) => h("div", props, props?.children);
      },
    },
  );

  const rpcCalls = [];
  const deckyApi = {
    callable: (name) => async (...args) => {
      rpcCalls.push({ name, args });
      if (typeof rpcHandlers[name] === "function") {
        return await rpcHandlers[name](...args);
      }
      if (name === "set_trigger_watch") return { ok: true, active: false, thresholdPct: 35, device: null };
      if (name === "get_keyboard_wallpaper_data") return { ok: false };
      if (name === "voice_start") return { ok: true, sessionId: 1 };
      if (name === "voice_stop") return { ok: true, stopping: true };
      if (name === "voice_cancel") return { ok: true };
      return { ok: true };
    },
    addEventListener: () => () => {},
    removeEventListener: () => {},
    openFilePicker: async () => ({ path: "" }),
    toaster: { toast: () => {} },
  };

  const mod = { exports: {} };
  const ctx = {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id === "react") return mockReact;
      if (id === "react/jsx-runtime") return mockJsxRuntime;
      if (id === "react-dom") return { createPortal: (n) => n };
      if (id === "@decky/ui") return deckyUi;
      if (id === "@decky/api") return deckyApi;
      if (id.startsWith("react-icons/")) {
        return new Proxy({}, { get: (_t, p) => () => h("svg", { "data-icon": String(p) }) });
      }
      throw new Error(`Unexpected require: ${id}`);
    },
    console,
    performance,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    queueMicrotask,
    Promise,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    window: win,
    document: doc,
    navigator: win.navigator,
    localStorage: win.localStorage,
  };
  ctx.globalThis = ctx;
  ctx.self = win;
  vm.createContext(ctx);
  vm.runInContext(built.outputFiles[0].text, ctx);

  function findAllNodes(node, pred, acc = []) {
    if (!node) return acc;
    if (Array.isArray(node)) {
      for (const item of node) findAllNodes(item, pred, acc);
      return acc;
    }
    if (typeof node === "object" && node.tag) {
      if (pred(node)) acc.push(node);
      findAllNodes(node.children, pred, acc);
    }
    return acc;
  }

  function findFirstNode(node, pred) {
    return findAllNodes(node, pred)[0] ?? null;
  }

  function textOf(node) {
    if (node === null || node === undefined || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textOf).join("");
    if (typeof node === "object" && node.tag) return textOf(node.children);
    return "";
  }

  function unmount() {
    for (let i = currentHooks.length - 1; i >= 0; i -= 1) {
      const slot = currentHooks[i];
      if (slot && typeof slot.cleanup === "function") {
        try {
          slot.cleanup();
        } catch {
          /* ignore teardown errors */
        }
      }
    }
    currentHooks = [];
  }

  return {
    exports: mod.exports,
    doc,
    win,
    rpcCalls,
    mount(fn) {
      renderRootFn = fn;
      return rerender();
    },
    rerender,
    getTree: () => latestTree,
    findAll: (pred) => findAllNodes(latestTree, pred),
    findFirst: (pred) => findFirstNode(latestTree, pred),
    textOf,
    firePadButton(isDown, button, sourceType = 0, controllerIndex = 0, bRepeat = false) {
      if (isDown) padDownCb?.(button, sourceType, controllerIndex, bRepeat);
      else padUpCb?.(button, sourceType, controllerIndex);
    },
    firePadAnalog(pad, x, y) {
      analogCb?.(pad, 0, x, y);
    },
    flushAsync: () => new Promise((r) => setTimeout(r, 15)),
    unmount,
  };
}

test("1. Scheme A dual-tier 5/30 candidate windowing math: offset clamping, expand/collapse anchoring, Col_0 primary commit, and 60-word pool constants", () => {
  assert.equal(SCHEME_A_COLLAPSED_PAGE_SIZE, 5);
  assert.equal(SCHEME_A_EXPANDED_PAGE_SIZE, 30);
  assert.equal(SCHEME_A_MAX_CANDIDATE_POOL, 60);

  const emptyWin = computeSchemeACandidateWindow([], 10, false);
  assert.deepEqual(emptyWin, {
    pageSize: 5,
    clampedOffset: 0,
    visibleCandidates: [],
    canPagePrev: false,
    canPageNext: false,
    leadingCandidate: "",
  });
  assert.deepEqual(stepSchemeACandidatePage([], 0, false, 1), { moved: false, nextOffset: 0 });
  assert.deepEqual(stepSchemeACandidatePage([], 0, false, -1), { moved: false, nextOffset: 0 });

  const pool45 = Array.from({ length: 45 }, (_, i) => `字${i}`);

  const w0 = computeSchemeACandidateWindow(pool45, 0, false);
  assert.equal(w0.visibleCandidates.length, 5);
  assert.deepEqual(w0.visibleCandidates, ["字0", "字1", "字2", "字3", "字4"]);
  assert.equal(w0.leadingCandidate, "字0");
  assert.equal(w0.canPagePrev, false);
  assert.equal(w0.canPageNext, true);
  assert.deepEqual(stepSchemeACandidatePage(pool45, 0, false, -1), { moved: false, nextOffset: 0 });

  const s1 = stepSchemeACandidatePage(pool45, 0, false, 1);
  assert.deepEqual(s1, { moved: true, nextOffset: 5 });

  const wCollapsedP2 = computeSchemeACandidateWindow(pool45, s1.nextOffset, false);
  assert.deepEqual(wCollapsedP2.visibleCandidates, ["字5", "字6", "字7", "字8", "字9"]);
  assert.equal(wCollapsedP2.leadingCandidate, "字5");
  assert.equal(wCollapsedP2.canPagePrev, true);
  assert.equal(wCollapsedP2.canPageNext, true);

  const wExpandedAnchored = computeSchemeACandidateWindow(pool45, s1.nextOffset, true);
  assert.equal(wExpandedAnchored.pageSize, 30);
  assert.equal(wExpandedAnchored.clampedOffset, 5);
  assert.equal(wExpandedAnchored.visibleCandidates.length, 30);
  assert.equal(wExpandedAnchored.visibleCandidates[0], "字5");
  assert.equal(wExpandedAnchored.visibleCandidates[29], "字34");
  assert.equal(wExpandedAnchored.leadingCandidate, "字5");
  assert.equal(wExpandedAnchored.canPagePrev, true);
  assert.equal(wExpandedAnchored.canPageNext, true);

  const wReCollapsed = computeSchemeACandidateWindow(pool45, wExpandedAnchored.clampedOffset, false);
  assert.deepEqual(wReCollapsed.visibleCandidates, ["字5", "字6", "字7", "字8", "字9"]);

  const sExpNext = stepSchemeACandidatePage(pool45, 5, true, 1);
  assert.deepEqual(sExpNext, { moved: true, nextOffset: 35 });
  const wExpLast = computeSchemeACandidateWindow(pool45, sExpNext.nextOffset, true);
  assert.equal(wExpLast.visibleCandidates.length, 10);
  assert.equal(wExpLast.visibleCandidates[0], "字35");
  assert.equal(wExpLast.visibleCandidates[9], "字44");
  assert.equal(wExpLast.canPagePrev, true);
  assert.equal(wExpLast.canPageNext, false);
  assert.deepEqual(stepSchemeACandidatePage(pool45, 35, true, 1), { moved: false, nextOffset: 35 });

  const sExpPrev1 = stepSchemeACandidatePage(pool45, 35, true, -1);
  assert.deepEqual(sExpPrev1, { moved: true, nextOffset: 5 });
  const sExpPrev2 = stepSchemeACandidatePage(pool45, sExpPrev1.nextOffset, true, -1);
  assert.deepEqual(sExpPrev2, { moved: true, nextOffset: 0 });
});

test("2. Stage 1 (AppearancePage SimulatedOskPreview): 60-cand pool, 5/30 paging, L1/R1 & </> pagers, page-2 Space/Y/1..5/swipe primary commit, trackpad pager/cell clicks, and vertical drag scroll", async () => {
  const pool = make60Candidates("候选");
  const swipePool = make60Candidates("滑词");
  const harness = await createInteractiveHarness({
    rpcHandlers: {
      preview_candidates: async (pinyin) => ({
        ok: true,
        input: pinyin,
        preedit: pinyin,
        candidates: pool,
      }),
      preview_swipe_decode: async () => ({
        ok: true,
        pinyin: "shi'jie",
        word: swipePool[0],
        candidates: swipePool,
      }),
    },
  });

  try {
    harness.exports.setLocale("zh-cn");
    harness.mount(() =>
      React.createElement(harness.exports.SimulatedOskPreview, {
        cfg: DEFAULT_APPEARANCE_CONFIG,
        trailEnabled: false,
        onLivePatch: () => {},
      }),
    );

    const oskNode = harness.findFirst((n) => String(n.props.className || "").includes("kb-sim-osk"));
    assert.ok(oskNode?.dom?.__kbSimTrackpad, "SimulatedOskPreview must attach __kbSimTrackpad bridge");

    const tapSimKey = (keyId) => {
      const stage = harness.findFirst((n) => String(n.props.className || "").includes("kb-sim-osk"));
      const keyWrap = harness.findFirst((n) => n.props["data-sim-key"] === keyId);
      const cx = keyWrap ? keyWrap.dom.rect.left + 10 : 100;
      const cy = keyWrap ? keyWrap.dom.rect.top + 10 : 150;
      stage.props.onPointerDown(makeDomEvent("pointerdown", { pointerId: 1, clientX: cx, clientY: cy, target: keyWrap?.dom }));
      stage.props.onPointerUp(makeDomEvent("pointerup", { pointerId: 1, clientX: cx, clientY: cy, target: keyWrap?.dom }));
    };

    tapSimKey("s");
    await harness.flushAsync();
    harness.rerender();

    const getCandNodes = () => harness.findAll((n) => n.props["data-sim-cand-idx"] !== undefined);
    const getPagerNode = (dir) => harness.findFirst((n) => n.props["data-sim-ime-pager"] === dir);
    const getHudInputVal = () => harness.findFirst((n) => n.tag === "input")?.props?.value ?? "";

    assert.equal(getCandNodes().length, 5, "Collapsed ribbon must display 5 candidates");
    assert.deepEqual(getCandNodes().map((n) => harness.textOf(n)), ["候选00", "候选01", "候选02", "候选03", "候选04"]);
    assert.equal(getPagerNode("prev"), null, "Page 1 must not show < prev pager");
    assert.ok(getPagerNode("next"), "Page 1 with 60 candidates must show > next pager");

    // Gamepad R1 (PAD_BTN_BUMPER_RIGHT=6) on AppearancePage -> immediately pages on button down to [候选05..候选09]!
    harness.firePadButton(true, PAD_BTN_BUMPER_RIGHT);
    harness.firePadButton(false, PAD_BTN_BUMPER_RIGHT);
    harness.rerender();

    assert.deepEqual(getCandNodes().map((n) => harness.textOf(n)), ["候选05", "候选06", "候选07", "候选08", "候选09"]);
    assert.deepEqual(getCandNodes().map((n) => n.props["data-sim-cand-idx"]), [5, 6, 7, 8, 9]);
    assert.ok(getPagerNode("prev"), "Page 2 must show < prev pager");
    assert.ok(getPagerNode("next"), "Page 2 must show > next pager");

    // Expand chevron from page 2 -> preserves offset #5 and shows 30 candidates [候选05..候选34]!
    const expandBtn = harness.findFirst((n) => n.props["data-sim-ime-expand"] === "1");
    assert.ok(expandBtn, "Expand chevron button must be rendered");
    expandBtn.props.onClick(makeDomEvent("click"));
    harness.rerender();

    assert.equal(getCandNodes().length, 30, "Expanded sheet must show 30 candidates");
    assert.equal(harness.textOf(getCandNodes()[0]), "候选05");
    assert.equal(harness.textOf(getCandNodes()[29]), "候选34");

    // Vertical drag scroll inside expanded .kb-sim-ime-row updates scrollTop and suppresses accidental candidate click!
    const imeRow = harness.findFirst((n) => String(n.props.className || "").includes("kb-sim-ime-row"));
    assert.ok(String(imeRow.props.className).includes("is-expanded"));
    imeRow.props.onPointerDown(makeDomEvent("pointerdown", { pointerId: 7, clientX: 120, clientY: 180 }));
    imeRow.props.onPointerMove(makeDomEvent("pointermove", { pointerId: 7, clientX: 121, clientY: 115 }));
    assert.equal(imeRow.dom.scrollTop, 65, "Vertical drag in expanded sheet must scroll scrollTop");
    const suppressedClick = makeDomEvent("click");
    imeRow.props.onClickCapture(suppressedClick);
    assert.equal(suppressedClick.defaultPrevented, true, "Click immediately following vertical drag must be suppressed");
    getCandNodes()[10].props.onClick(makeDomEvent("click"));
    assert.equal(getHudInputVal(), "", "Suppressed drag-release click must not commit candidate");
    imeRow.props.onPointerUp(makeDomEvent("pointerup", { pointerId: 7, clientX: 121, clientY: 115 }));
    await harness.flushAsync();

    // Click > next pager inside expanded sheet -> advances +30 to [候选35..候选59] (25 items from 60-word pool) & resets scrollTop=0!
    getPagerNode("next").props.onClick(makeDomEvent("click"));
    harness.rerender();
    assert.equal(imeRow.dom.scrollTop, 0, "Paging next in expanded sheet must reset scrollTop = 0");
    assert.equal(getCandNodes().length, 25, "60-candidate pool at offset 35 must render remaining 25 candidates [35..59]");
    assert.equal(harness.textOf(getCandNodes()[0]), "候选35");
    assert.equal(harness.textOf(getCandNodes()[24]), "候选59");
    assert.equal(getPagerNode("next"), null, "Last expanded page must hide > next pager");
    assert.ok(getPagerNode("prev"), "Last expanded page must show < prev pager");

    // Gamepad L1 while expanded -> steps back -30 to [候选05..候选34]; collapse chevron -> returns to [候选05..候选09]!
    harness.firePadButton(true, PAD_BTN_BUMPER_LEFT);
    harness.firePadButton(false, PAD_BTN_BUMPER_LEFT);
    harness.rerender();
    assert.equal(harness.textOf(getCandNodes()[0]), "候选05");

    const collapseBtn = harness.findFirst((n) => n.props["data-sim-ime-expand"] === "1");
    collapseBtn.props.onClick(makeDomEvent("click"));
    harness.rerender();
    assert.deepEqual(getCandNodes().map((n) => harness.textOf(n)), ["候选05", "候选06", "候选07", "候选08", "候选09"]);

    // Spacebar on page 2 MUST commit leadingSimCand ("候选05"), NOT simCands[0] ("候选00")!
    tapSimKey(" ");
    harness.rerender();
    assert.equal(getHudInputVal(), "候选05");
    assert.equal(getCandNodes().length, 0, "Committing resets active IME ribbon");

    // Page-local 1..5 selection: type 'h' -> R1 twice to [候选10..候选14] -> tap '3' -> commits "候选12"!
    tapSimKey("h");
    await harness.flushAsync();
    harness.rerender();
    harness.firePadButton(true, PAD_BTN_BUMPER_RIGHT);
    harness.firePadButton(false, PAD_BTN_BUMPER_RIGHT);
    harness.firePadButton(true, PAD_BTN_BUMPER_RIGHT);
    harness.firePadButton(false, PAD_BTN_BUMPER_RIGHT);
    harness.rerender();
    assert.deepEqual(getCandNodes().map((n) => harness.textOf(n)), ["候选10", "候选11", "候选12", "候选13", "候选14"]);
    tapSimKey("3");
    harness.rerender();
    assert.equal(getHudInputVal(), "候选05候选12");

    // Trackpad press on [data-sim-ime-pager="next"] and [data-sim-cand-idx="8"] + Gamepad Y commit on swipe result!
    tapSimKey("n");
    await harness.flushAsync();
    harness.rerender();
    const nextPagerDom = getPagerNode("next").dom;
    harness.doc.elementsFromPointImpl = () => (nextPagerDom.isConnected ? [nextPagerDom] : []);
    harness.firePadAnalog(21, 0.7, 0.9);
    harness.firePadButton(true, 22);
    harness.firePadButton(false, 22);
    harness.rerender();
    assert.equal(harness.textOf(getCandNodes()[0]), "候选05", "Trackpad click on [data-sim-ime-pager=next] must advance page");

    const cand8Dom = getCandNodes()[3].dom;
    harness.doc.elementsFromPointImpl = () => (cand8Dom.isConnected ? [cand8Dom] : []);
    harness.firePadAnalog(21, 0.2, 0.9);
    harness.firePadButton(true, 22);
    harness.firePadButton(false, 22);
    harness.rerender();
    assert.equal(getHudInputVal(), "候选05候选12候选08", "Trackpad click on page-2 slot 3 must commit global index 8 (候选08)");
    harness.doc.elementsFromPointImpl = null;

    // Swipe decode -> R1 to page 2 [滑词05..滑词09] -> Gamepad Y (btn=4) commits 滑词05 (NOT 滑词00)!
    const stageOsk = harness.findFirst((n) => String(n.props.className || "").includes("kb-sim-osk"));
    const sKey = harness.findFirst((n) => n.props["data-sim-key"] === "s").dom;
    const jKey = harness.findFirst((n) => n.props["data-sim-key"] === "j").dom;
    stageOsk.props.onPointerDown(makeDomEvent("pointerdown", { pointerId: 9, clientX: sKey.rect.left + 10, clientY: sKey.rect.top + 10, target: sKey }));
    stageOsk.props.onPointerMove(makeDomEvent("pointermove", { pointerId: 9, clientX: sKey.rect.left + 60, clientY: sKey.rect.top + 12, target: sKey }));
    stageOsk.props.onPointerMove(makeDomEvent("pointermove", { pointerId: 9, clientX: jKey.rect.left + 12, clientY: jKey.rect.top + 12, target: jKey }));
    stageOsk.props.onPointerUp(makeDomEvent("pointerup", { pointerId: 9, clientX: jKey.rect.left + 12, clientY: jKey.rect.top + 12, target: jKey }));
    await harness.flushAsync();
    harness.rerender();
    assert.equal(harness.textOf(getCandNodes()[0]), "滑词00");

    harness.firePadButton(true, PAD_BTN_BUMPER_RIGHT);
    harness.firePadButton(false, PAD_BTN_BUMPER_RIGHT);
    harness.rerender();
    assert.equal(harness.textOf(getCandNodes()[0]), "滑词05");
    harness.firePadButton(true, 4);
    harness.firePadButton(false, 4);
    harness.rerender();
    assert.equal(getHudInputVal(), "候选05候选12候选08滑词05");
  } finally {
    harness.unmount();
  }
});

test("3. Stage 2 (VoicePage SimulatedOskPreview): single-tap L1/R1 candidate paging coexists cleanly with simultaneous L1+R1 voice hold chord", async () => {
  const pool = make60Candidates("语音词");
  const harness = await createInteractiveHarness({
    rpcHandlers: {
      preview_candidates: async (pinyin) => ({
        ok: true,
        input: pinyin,
        preedit: pinyin,
        candidates: pool,
      }),
    },
  });

  try {
    let shortcut = "l1_r1";
    const renderVoiceStage = () =>
      React.createElement(harness.exports.SimulatedOskPreview, {
        cfg: DEFAULT_APPEARANCE_CONFIG,
        trailEnabled: false,
        onLivePatch: () => {},
        voiceStudio: {
          enabled: true,
          ready: true,
          waveformEnabled: true,
          waveformOpacityPct: 38,
          holdKey: "SwitchKeys_Layout",
          physicalShortcut: shortcut,
          spaceCursorEnabled: true,
          spotlight: "none",
          demoMode: "idle",
          demoNonce: 0,
        },
      });

    harness.mount(renderVoiceStage);

    const stage = harness.findFirst((n) => String(n.props.className || "").includes("kb-sim-osk"));
    const yKey = harness.findFirst((n) => n.props["data-sim-key"] === "y").dom;
    stage.props.onPointerDown(makeDomEvent("pointerdown", { pointerId: 1, clientX: yKey.rect.left + 8, clientY: yKey.rect.top + 8, target: yKey }));
    stage.props.onPointerUp(makeDomEvent("pointerup", { pointerId: 1, clientX: yKey.rect.left + 8, clientY: yKey.rect.top + 8, target: yKey }));
    await harness.flushAsync();
    harness.rerender();

    const getCandTexts = () =>
      harness.findAll((n) => n.props["data-sim-cand-idx"] !== undefined).map((n) => harness.textOf(n));
    const countVoiceRpc = (name) => harness.rpcCalls.filter((c) => c.name === name).length;

    assert.deepEqual(getCandTexts(), ["语音词00", "语音词01", "语音词02", "语音词03", "语音词04"]);

    // 1. Single-tap R1 alone when shortcut === "l1_r1": waits until release to rule out chord, then pages to [05..09] with 0 voice_start!
    harness.firePadButton(true, PAD_BTN_BUMPER_RIGHT);
    harness.rerender();
    assert.equal(getCandTexts()[0], "语音词00", "Must wait until release when l1_r1 chord mode is active");
    assert.equal(countVoiceRpc("voice_start"), 0);

    harness.firePadButton(false, PAD_BTN_BUMPER_RIGHT);
    harness.rerender();
    assert.deepEqual(getCandTexts(), ["语音词05", "语音词06", "语音词07", "语音词08", "语音词09"]);
    assert.equal(countVoiceRpc("voice_start"), 0);

    // 2. Simultaneous L1 + R1 chord while candidates are showing: starts voice_start("stage_chord"), stops on release, and NEVER pages candidates!
    harness.firePadButton(true, PAD_BTN_BUMPER_LEFT);
    harness.firePadButton(true, PAD_BTN_BUMPER_RIGHT);
    await harness.flushAsync();
    assert.equal(countVoiceRpc("voice_start"), 1, "Simultaneous L1+R1 must fire voice_start");
    harness.firePadButton(false, PAD_BTN_BUMPER_LEFT);
    harness.firePadButton(false, PAD_BTN_BUMPER_RIGHT);
    await harness.flushAsync();
    harness.rerender();
    assert.equal(countVoiceRpc("voice_stop"), 1, "Releasing L1+R1 chord must fire voice_stop");
    assert.deepEqual(
      getCandTexts(),
      ["语音词05", "语音词06", "语音词07", "语音词08", "语音词09"],
      "Releasing L1+R1 voice chord must NEVER accidentally page candidates",
    );

    // 3. Single-tap L1 alone -> pages back to [00..04]!
    harness.firePadButton(true, PAD_BTN_BUMPER_LEFT);
    harness.firePadButton(false, PAD_BTN_BUMPER_LEFT);
    harness.rerender();
    assert.deepEqual(getCandTexts(), ["语音词00", "语音词01", "语音词02", "语音词03", "语音词04"]);
    assert.equal(countVoiceRpc("voice_start"), 1);

    // 4. Switch VoicePage physicalShortcut to "r3": R1 pages immediately on button down, while R3 still triggers voice!
    shortcut = "r3";
    harness.rerender();
    harness.firePadButton(true, PAD_BTN_BUMPER_RIGHT);
    harness.rerender();
    assert.equal(getCandTexts()[0], "语音词05", "When shortcut is r3, R1 must page immediately on button down");
    harness.firePadButton(false, PAD_BTN_BUMPER_RIGHT);

    harness.firePadButton(true, PAD_BTN_RSTICK_CLICK);
    await harness.flushAsync();
    assert.equal(countVoiceRpc("voice_start"), 2, "R3 shortcut continues to start voice");
    harness.firePadButton(false, PAD_BTN_RSTICK_CLICK);
  } finally {
    harness.unmount();
  }
});

test("4. Stage 3 (ShuangpinPage ShuangpinInteractiveStage): 60-cand pool, 5/30 sheet, L1/R1 vgp_onbuttondown paging, </> pagers, Space/1..5 page-local commit, vertical scroll, and CSS/CJK gates", async () => {
  assert.equal(kbCoreStyles.length, 52162, "kbCoreStyles must remain strictly 52,162 bytes");
  assert.ok(kbStyles.startsWith(kbCoreStyles));
  assert.match(kbLayoutUtilityStyles, /\.kb-sp-cand-pager/);
  assert.match(kbLayoutUtilityStyles, /\.kb-sp-cand-expand-btn/);
  assert.match(kbLayoutUtilityStyles, /\.kb-sp-cand-expanded-sheet/);
  assert.match(kbLayoutUtilityStyles, /\.kb-sp-cand-expanded-grid/);

  const spSrc = fs.readFileSync(path.join(rootDir, "src/pages/ShuangpinPage.tsx"), "utf8");
  const strippedSp = spSrc
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.replace(/\/\/.*$/, ""))
    .join("\n");
  assert.equal(/[\u4e00-\u9fff]/.test(strippedSp), false, "ShuangpinPage.tsx must contain ZERO hardcoded CJK literals");

  const vkmShowingRef = { current: false };
  const spPool = make60Candidates("双拼");
  const harness = await createInteractiveHarness({
    vkmShowingRef,
    rpcHandlers: {
      preview_candidates: async (code, _trad, schemaId) => ({
        ok: true,
        input: code,
        preedit: `${code}(${schemaId})`,
        candidates: spPool,
      }),
    },
  });

  try {
    harness.exports.setLocale("zh-cn");
    harness.mount(() =>
      React.createElement(harness.exports.ShuangpinPage, {
        state: makeShuangpinPluginState(),
        runAction: async () => {},
      }),
    );

    const getStage = () => harness.findFirst((n) => String(n.props.className || "").includes("kb-sp-keymap-stage"));
    const getCandChips = () => harness.findAll((n) => n.props["data-sp-cand-idx"] !== undefined);
    const getPager = (dir) => harness.findFirst((n) => n.props["data-sp-cand-pager"] === dir);
    const getExpandBtn = () => harness.findFirst((n) => n.props["data-sp-cand-expand"] === "1");
    const getExpandedSheet = () =>
      harness.findFirst((n) => String(n.props.className || "").includes("kb-sp-cand-expanded-sheet"));
    const getCommittedText = () => {
      const n = harness.findFirst((x) => x.props.className === "kb-sp-committed");
      return n ? harness.textOf(n) : "";
    };

    // When 0 candidates exist, L1/R1 vgp_onbuttondown must NOT be intercepted
    const idleR1 = makeDomEvent("vgp_onbuttondown", { detail: { button: PAD_BTN_BUMPER_RIGHT, is_repeat: false } });
    getStage().dom.dispatchEvent(idleR1);
    assert.equal(idleR1.defaultPrevented, false, "L1/R1 must pass through to SteamUI when no candidates are active");

    // Type 2 keys 'u' + 'i' -> fetches 60 candidates, collapsed 5-word ribbon [双拼00..双拼04]
    const stageKeyDown = (key) => {
      getStage().props.onKeyDown(makeDomEvent("keydown", { key }));
    };
    stageKeyDown("u");
    stageKeyDown("i");
    await harness.flushAsync();
    harness.rerender();

    assert.equal(getCandChips().length, 5, "Collapsed Shuangpin ribbon must render 5 candidates");
    assert.deepEqual(
      getCandChips().map((n) => harness.textOf(n)),
      ["1双拼00", "2双拼01", "3双拼02", "4双拼03", "5双拼04"],
    );
    assert.equal(getPager("prev"), null);
    assert.ok(getPager("next"));
    assert.ok(getExpandBtn(), "Expand chevron must mount when candidates.length > 5");
    assert.equal(getExpandedSheet(), null);

    // Gamepad R1 via vgp_onbuttondown -> intercepts event (preventDefault + stopPropagation) and pages to [双拼05..双拼09]!
    const r1Ev = makeDomEvent("vgp_onbuttondown", { detail: { button: PAD_BTN_BUMPER_RIGHT, is_repeat: false } });
    getStage().dom.dispatchEvent(r1Ev);
    harness.rerender();
    assert.equal(r1Ev.defaultPrevented, true, "R1 paging must preventDefault so SteamUI tabs do not switch");
    assert.equal(r1Ev._stopped, true);
    assert.deepEqual(
      getCandChips().map((n) => harness.textOf(n)),
      ["1双拼05", "2双拼06", "3双拼07", "4双拼08", "5双拼09"],
    );
    assert.ok(String(getCandChips()[0].props.className).includes("is-top"));
    assert.ok(getPager("prev"));
    assert.ok(getPager("next"));

    // If real SteamOS OSK opens, L1/R1 yields cleanly
    vkmShowingRef.current = true;
    const yieldedR1 = makeDomEvent("vgp_onbuttondown", { detail: { button: PAD_BTN_BUMPER_RIGHT, is_repeat: false } });
    getStage().dom.dispatchEvent(yieldedR1);
    assert.equal(yieldedR1.defaultPrevented, false);
    vkmShowingRef.current = false;

    // Expand chevron from page 2 -> preserves offset #5 and opens 30-word .kb-sp-cand-expanded-sheet [双拼05..双拼34]!
    getExpandBtn().props.onClick(makeDomEvent("click"));
    harness.rerender();
    const sheet = getExpandedSheet();
    assert.ok(sheet, "Expanded 30-word overlay sheet must render inside .kb-sp-keymap-rows");
    assert.equal(getCandChips().length, 30);
    assert.equal(harness.textOf(getCandChips()[0]), "1双拼05");
    assert.equal(harness.textOf(getCandChips()[29]), "双拼34");

    // Vertical drag scroll on .kb-sp-cand-expanded-sheet updates scrollTop and suppresses accidental click
    sheet.props.onPointerDown(makeDomEvent("pointerdown", { pointerId: 3, clientY: 200 }));
    sheet.props.onPointerMove(makeDomEvent("pointermove", { pointerId: 3, clientY: 140 }));
    assert.equal(sheet.dom.scrollTop, 60);
    const dragClick = makeDomEvent("click");
    sheet.props.onClickCapture(dragClick);
    assert.equal(dragClick.defaultPrevented, true);
    sheet.props.onPointerUp(makeDomEvent("pointerup", { pointerId: 3, clientY: 140 }));
    await harness.flushAsync();

    // Click > pager inside expanded sheet -> pages +30 to [双拼35..双拼59] (25 items), keeps sheet open, resets scrollTop=0!
    getPager("next").props.onClick(makeDomEvent("click"));
    harness.rerender();
    assert.ok(getExpandedSheet(), "Expanded sheet stays open after paging");
    assert.equal(getExpandedSheet().dom.scrollTop, 0);
    assert.equal(getCandChips().length, 25);
    assert.equal(harness.textOf(getCandChips()[0]), "1双拼35");
    assert.equal(harness.textOf(getCandChips()[24]), "双拼59");

    // Gamepad L1 via vgp_onbuttondown while expanded -> pages -30 back to [双拼05..双拼34]
    const l1Ev = makeDomEvent("vgp_onbuttondown", { detail: { button: PAD_BTN_BUMPER_LEFT, is_repeat: false } });
    getStage().dom.dispatchEvent(l1Ev);
    harness.rerender();
    assert.equal(harness.textOf(getCandChips()[0]), "1双拼05");

    // Collapse chevron -> returns to collapsed [双拼05..双拼09]; Spacebar commits visibleCandidates[0] ("双拼05")!
    getExpandBtn().props.onClick(makeDomEvent("click"));
    harness.rerender();
    assert.equal(getExpandedSheet(), null);
    assert.equal(getCandChips().length, 5);
    stageKeyDown(" ");
    harness.rerender();
    assert.equal(getCommittedText(), "双拼05");
    assert.equal(getCandChips().length, 0);

    // Keyboard '=' / '-' and '1..5' page-local selection + auto-collapse on expanded chip click
    stageKeyDown("w");
    stageKeyDown("o");
    await harness.flushAsync();
    harness.rerender();
    stageKeyDown("=");
    stageKeyDown("=");
    harness.rerender();
    assert.equal(harness.textOf(getCandChips()[0]), "1双拼10");
    stageKeyDown("-");
    harness.rerender();
    assert.equal(harness.textOf(getCandChips()[0]), "1双拼05");
    stageKeyDown("4");
    harness.rerender();
    assert.equal(getCommittedText(), "双拼05双拼08");

    // Re-type, expand sheet, and click slot 22 -> commits 双拼22 and auto-collapses expanded sheet!
    stageKeyDown("n");
    stageKeyDown("i");
    await harness.flushAsync();
    harness.rerender();
    getExpandBtn().props.onActivate();
    harness.rerender();
    assert.ok(getExpandedSheet());
    getCandChips()[22].props.onClick(makeDomEvent("click"));
    harness.rerender();
    assert.equal(getExpandedSheet(), null, "Clicking candidate inside expanded sheet must auto-collapse sheet");
    assert.equal(getCommittedText(), "双拼05双拼08双拼22");
  } finally {
    harness.unmount();
  }
});
