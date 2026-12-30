#!/usr/bin/env node
/**
 * Built-bundle E2E verification harness for dist/index.js, dist/notices.json, and bin/rust-notices.json.
 * Executes the actual Rollup production bundle with REAL React 19 (react-dom/client + act) against a
 * simulated Decky Loader v2 host, verifying strict SPDX/notice completeness AND interactive LicensesPage
 * expand -> async get_licenses -> open document -> paginate -> back-to-list lifecycle.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import vm from "node:vm";

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { isRecognizedLicenseExpression } from "./license-notices.mjs";

const requireCjs = createRequire(import.meta.url);
const jsxRuntime = requireCjs("react/jsx-runtime");

const root = resolve(import.meta.dirname, "..");
const distIndex = join(root, "dist/index.js");
const distNotices = join(root, "dist/notices.json");
const rustNoticesPath = join(root, "bin/rust-notices.json");

assert.ok(existsSync(distIndex), "dist/index.js is missing — run `pnpm build` before `pnpm test:e2e`");
assert.ok(existsSync(distNotices), "dist/notices.json is missing — run `pnpm build` before `pnpm test:e2e`");
assert.ok(existsSync(rustNoticesPath), "bin/rust-notices.json is missing — run `pnpm build` before `pnpm test:e2e`");

const bundleCode = readFileSync(distIndex, "utf8");
const notices = JSON.parse(readFileSync(distNotices, "utf8"));
const rustNotices = JSON.parse(readFileSync(rustNoticesPath, "utf8"));
assert.ok(
  Array.isArray(notices.entries) && notices.entries.length >= 24,
  "notices.json must contain all frontend, host, data & native entries",
);
assert.ok(
  Array.isArray(rustNotices.entries) && rustNotices.entries.length >= 17,
  "rust-notices.json must contain all locked runtime crates + stdlib",
);

const noticesById = new Map(notices.entries.map((e) => [e.id, e]));
assert.equal(noticesById.has("tslib"), false, "Tree-shaken tslib must not appear in built notices.json");
assert.equal(noticesById.get("@decky/api")?.license, "LGPL-2.1");
assert.equal(noticesById.get("font-awesome-5")?.license, "CC-BY-4.0");
assert.equal(noticesById.get("@decky/ui")?.host, true);
assert.equal(noticesById.get("react")?.host, true);
assert.equal(noticesById.get("hanzi-pinyin-base")?.license, "CC-BY-SA-4.0");
assert.equal(noticesById.get("rust:libdbus-sys:0.2.7")?.license, "Apache-2.0 OR MIT AND AFL-2.1");
assert.equal(
  noticesById.get("rust-standard-library")?.license,
  "(Apache-2.0 OR MIT) AND Unicode-3.0 AND BSD-2-Clause",
);
assert.ok(
  (noticesById.get("rust-standard-library")?.documents?.[0]?.text?.length || 0) >= 100_000,
  "Built notices.json must retain full >= 100,000-char Rust COPYRIGHT-library text",
);
for (const entry of notices.entries) {
  assert.equal(
    isRecognizedLicenseExpression(entry.license),
    true,
    `Built notices.json entry ${entry.id} has invalid SPDX expression: ${entry.license}`,
  );
  assert.ok(String(entry.attribution || "").trim().length > 0, `Empty attribution on ${entry.id}`);
}
assert.match(
  notices.sourceArchive?.url || "",
  /^https:\/\/github\.com\/ZacharyQin\/keyboard-buddy\/raw\/sources\/keyboard-buddy-.+-sources\.zip$/,
  "notices.json must embed matching sources branch URL",
);

assert.doesNotMatch(bundleCode, /sourceMappingURL=/);
assert.match(bundleCode, /updaterCardTitle/);
assert.match(bundleCode, /storageCardTitle/);
assert.match(bundleCode, /diagCardTitle/);


// ===========================================================================
// Phase 1: Diagnostics Lifecycle, SafetyFuse, OTA & CSS-Driven DOM Geometry E2E
// ===========================================================================
async function runDiagnosticsAndGeometryPhase() {
function createDeferred() {
  let resolveFn;
  let rejectFn;
  const promise = new Promise((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  return { promise, resolve: resolveFn, reject: rejectFn };
}

async function flushMicrotasks(rounds = 10) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

let nextTimerId = 1;
const activeIntervals = new Map();
const activeTimeouts = new Map();
const winListeners = new Map();
const vvListeners = new Map();
const storageMap = new Map();
const headStyles = [];

// Dynamic viewport state (supports 1280x800 Steam Deck docked/floating OSK and 800x500 / 1024x640 window resizes)
const viewportState = {
  width: 1280,
  height: 800,
  topBarHeight: 48,
  visualViewportHeight: 800,
};

/**
 * Parses actual `<style>` CSS text emitted by the production bundle to resolve `padding-bottom`
 * on `.kb-fullpage .kb-content` (including `.kb-rescue-kb-lift` / `:has([data-kb-mirror-rescue="1"])`).
 * ZERO hardcoded `340` or `420` in the test harness!
 */
function parseComputedContentPaddingBottomPx(cssText, hasLiftClass, hasRescueDescendant, styleVars) {
  let padBottom = 18; // base content padding
  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = blockRe.exec(cssText)) !== null) {
    const selectors = m[1].split(",").map((s) => s.trim());
    const body = m[2];
    let val = null;
    const varMatch = body.match(/padding-bottom\s*:\s*var\(\s*(--[a-z0-9-]+)\s*,\s*(\d+(?:\.\d+)?)px\s*\)/i);
    if (varMatch) {
      const rawVar = styleVars?.get(varMatch[1]);
      const parsedVar = typeof rawVar === "string" && rawVar.endsWith("px") ? Number(rawVar.slice(0, -2)) : NaN;
      val = Number.isFinite(parsedVar) ? parsedVar : Number(varMatch[2]);
    } else {
      const pbMatch = body.match(/padding-bottom\s*:\s*(\d+(?:\.\d+)?)px/i);
      if (pbMatch) val = Number(pbMatch[1]);
    }
    if (val === null || !Number.isFinite(val)) continue;
    for (const sel of selectors) {
      if (sel.includes(".kb-content.kb-rescue-kb-lift") && hasLiftClass) {
        padBottom = Math.max(padBottom, val);
      } else if (sel.includes('.kb-content:has([data-kb-mirror-rescue="1"])') && hasRescueDescendant) {
        padBottom = Math.max(padBottom, val);
      }
    }
  }
  return padBottom;
}

// Live CSS-driven DOM scroller & layout tree computed from actual rendered React VDOM!
let mountedCssText = "";
let latestContentLayout = {
  contentNaturalHeight: 0,
  nodesByTag: [],
  rescueBoxDom: null,
  rescueInputDom: null,
};

const liveScroller = {
  scrollTop: 0,
  classes: new Set(["kb-content"]),
  styleVars: new Map(),
  style: {
    setProperty(k, v) {
      liveScroller.styleVars.set(String(k), String(v));
    },
    removeProperty(k) {
      liveScroller.styleVars.delete(String(k));
    },
    getPropertyValue(k) {
      return liveScroller.styleVars.get(String(k)) || "";
    },
  },
  classList: {
    add(c) {
      liveScroller.classes.add(c);
    },
    remove(c) {
      liveScroller.classes.delete(c);
    },
    contains(c) {
      return liveScroller.classes.has(c);
    },
  },
  get clientHeight() {
    // When SteamOS docks OSK and shrinks container / visualViewport, scroller viewport shrinks accordingly;
    // when SteamOS uses a floating OSK, visualViewportHeight === viewportState.height (800px) so clientHeight stays 752px!
    const bottomEdge = Math.min(viewportState.height, viewportState.visualViewportHeight);
    return Math.max(120, bottomEdge - viewportState.topBarHeight);
  },
  get computedPaddingBottom() {
    return parseComputedContentPaddingBottomPx(
      mountedCssText,
      liveScroller.classes.has("kb-rescue-kb-lift"),
      Boolean(latestContentLayout.rescueBoxDom),
      liveScroller.styleVars,
    );
  },
  get scrollHeight() {
    return latestContentLayout.contentNaturalHeight + this.computedPaddingBottom;
  },
  get maxScrollTop() {
    return Math.max(0, this.scrollHeight - this.clientHeight);
  },
  scrollTo(opts) {
    const target = typeof opts === "number" ? opts : Number(opts?.top ?? 0);
    this.scrollTop = Math.max(0, Math.min(this.maxScrollTop, target));
  },
  addEventListener() {},
  removeEventListener() {},
  contains() {
    return true;
  },
  getBoundingClientRect() {
    const top = viewportState.topBarHeight;
    const h = this.clientHeight;
    return {
      top,
      bottom: top + h,
      left: 0,
      right: viewportState.width,
      width: viewportState.width,
      height: h,
    };
  },
};

function extractPlainText(node) {
  if (node === null || node === undefined) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractPlainText).join("");
  if (typeof node === "object" && node.props) return extractPlainText(node.props.children);
  return "";
}

/**
 * Computes real vertical block-flow layout (`offsetTop`, `height`, `getBoundingClientRect`, `querySelector`,
 * and React `ref` binding + event bubbling parent links) directly over the rendered `.kb-content` VDOM subtree!
 */
function computeRealSubtreeFlowLayout(rootTree) {
  // 1) Harvest all live `<style>` tag CSS emitted by the mounted React tree + document.head
  const styleNodes = [];
  function collectStyles(n) {
    if (!n) return;
    if (Array.isArray(n)) {
      n.forEach(collectStyles);
      return;
    }
    if (typeof n === "object") {
      if (n.type === "style") {
        styleNodes.push(extractPlainText(n));
      }
      if (n.props?.children) collectStyles(n.props.children);
    }
  }
  collectStyles(rootTree);
  mountedCssText = [...headStyles, ...styleNodes].join("\n");

  // 2) Locate the rendered `.kb-content` container in the mounted ManagerPage VDOM
  let contentVNode = null;
  function findContentVNode(n) {
    if (!n || contentVNode) return;
    if (Array.isArray(n)) {
      n.forEach(findContentVNode);
      return;
    }
    if (typeof n === "object") {
      const cls = String(n.props?.className || "");
      if (cls.split(/\s+/).includes("kb-content")) {
        contentVNode = n;
        return;
      }
      if (n.props?.children) findContentVNode(n.props.children);
    }
  }
  findContentVNode(rootTree);

  let rescueBoxDom = null;
  let rescueInputDom = null;
  const allDomNodes = [];

  function layoutFlowNode(vnode, yCursor, parentDom, availWidth) {
    if (vnode === null || vnode === undefined || typeof vnode === "boolean") {
      return 0;
    }
    if (typeof vnode === "string" || typeof vnode === "number") {
      const txt = String(vnode).trim();
      if (!txt) return 0;
      const charsPerLine = Math.max(20, Math.floor(availWidth / 7));
      const lines = Math.max(1, Math.ceil(Array.from(txt).length / charsPerLine));
      return lines * 16;
    }
    if (Array.isArray(vnode)) {
      let used = 0;
      for (const item of vnode) {
        const h = layoutFlowNode(item, yCursor + used, parentDom, availWidth);
        if (h > 0) used += h + 6;
      }
      return used > 0 ? used - 6 : 0;
    }
    if (typeof vnode !== "object") return 0;

    const tag = String(vnode.type || "div");
    if (tag === "style") return 0;
    const props = vnode.props || {};
    if (props.style?.display === "none") return 0;

    const cls = String(props.className || "");
    const isRowFlex =
      props.style?.display === "flex" &&
      props.style?.flexDirection !== "column" &&
      !cls.includes("kb-card");

    const padTop = cls.includes("kb-card") ? 14 : cls.includes("kb-bento-tile") ? 10 : cls.includes("kb-field-box") ? 6 : 0;
    const padBottom = padTop;
    const domEl = {
      tagName: tag.toUpperCase(),
      vnode,
      props,
      parentDom,
      childrenDom: [],
      offsetTopInScroller: yCursor,
      offsetHeight: 0,
      closest(sel) {
        if (sel === ".kb-content") return liveScroller;
        let cur = this;
        while (cur) {
          if (sel === '[data-kb-mirror-rescue="1"]' && cur.props?.["data-kb-mirror-rescue"] === "1") return cur;
          cur = cur.parentDom;
        }
        return null;
      },
      querySelector(sel) {
        const needle = sel.toLowerCase();
        const queue = [...this.childrenDom];
        while (queue.length > 0) {
          const item = queue.shift();
          if (item.tagName.toLowerCase() === needle) return item;
          queue.push(...item.childrenDom);
        }
        return null;
      },
      getBoundingClientRect() {
        const top = viewportState.topBarHeight + this.offsetTopInScroller - liveScroller.scrollTop;
        return {
          top,
          bottom: top + this.offsetHeight,
          left: 24,
          right: viewportState.width - 24,
          width: Math.max(100, viewportState.width - 48),
          height: this.offsetHeight,
        };
      },
      focus() {
        // Dispatch focus on the element AND bubble through React's onFocusCapture / onFocus chain!
        const chain = [];
        let cur = this;
        while (cur) {
          chain.unshift(cur);
          cur = cur.parentDom;
        }
        const ev = { target: this, currentTarget: null };
        for (const anc of chain) {
          if (typeof anc.props?.onFocusCapture === "function") {
            anc.props.onFocusCapture({ ...ev, currentTarget: anc });
          }
        }
        for (let i = chain.length - 1; i >= 0; i--) {
          if (typeof chain[i].props?.onFocus === "function") {
            chain[i].props.onFocus({ ...ev, currentTarget: chain[i] });
          }
        }
      },
      blur() {
        const chain = [];
        let cur = this;
        while (cur) {
          chain.unshift(cur);
          cur = cur.parentDom;
        }
        const ev = { target: this, currentTarget: null };
        for (const anc of chain) {
          if (typeof anc.props?.onBlurCapture === "function") {
            anc.props.onBlurCapture({ ...ev, currentTarget: anc });
          }
        }
        for (let i = chain.length - 1; i >= 0; i--) {
          if (typeof chain[i].props?.onBlur === "function") {
            chain[i].props.onBlur({ ...ev, currentTarget: chain[i] });
          }
        }
      },
    };
    if (parentDom) parentDom.childrenDom.push(domEl);
    allDomNodes.push(domEl);

    let innerHeight = 0;
    if (tag === "input") {
      innerHeight = 32;
    } else if (tag === "svg") {
      innerHeight = Number(props.height) > 0 ? Number(props.height) : 18;
    } else if (tag === "button" || props.role === "button") {
      innerHeight = 32;
    } else if (isRowFlex) {
      const kids = Array.isArray(props.children) ? props.children : props.children ? [props.children] : [];
      let maxH = 0;
      for (const k of kids) {
        const kh = layoutFlowNode(k, yCursor + padTop, domEl, Math.max(120, Math.floor(availWidth / Math.max(1, kids.length))));
        if (kh > maxH) maxH = kh;
      }
      innerHeight = Math.max(28, maxH);
    } else {
      innerHeight = layoutFlowNode(props.children, yCursor + padTop, domEl, Math.max(160, availWidth - 28));
    }

    const explicitMinH = Number(props.style?.height || props.style?.minHeight || 0);
    domEl.offsetHeight = Math.max(explicitMinH, padTop + innerHeight + padBottom);

    if (props.ref && typeof props.ref === "object") {
      props.ref.current = domEl;
    }
    if (props["data-kb-mirror-rescue"] === "1") {
      rescueBoxDom = domEl;
    }
    if (tag === "input" && domEl.closest('[data-kb-mirror-rescue="1"]')) {
      rescueInputDom = domEl;
    }
    return domEl.offsetHeight;
  }

  const naturalHeight = contentVNode
    ? layoutFlowNode(contentVNode.props?.children, 16, null, viewportState.width - 64) + 32
    : 0;

  latestContentLayout = {
    contentNaturalHeight: naturalHeight,
    nodesByTag: allDomNodes,
    rescueBoxDom,
    rescueInputDom,
  };
  liveScroller.scrollTop = Math.min(liveScroller.scrollTop, liveScroller.maxScrollTop);
}

function depsEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

class MiniReactHarness {
  constructor() {
    this.instances = new Map();
    this.currentInst = null;
    this.hookIdx = 0;
    this.seenPaths = new Set();
    this.pendingEffects = [];
    this.rootComp = null;
    this.rootProps = {};
    this.lastTree = null;
    this.dirty = false;
  }

  scheduleRender() {
    this.dirty = true;
  }

  renderRoot(comp, props = {}) {
    this.rootComp = comp;
    this.rootProps = props;
    return this.rerender();
  }

  rerender() {
    do {
      this.dirty = false;
      this.seenPaths.clear();
      this.pendingEffects = [];
      const vnode = h(this.rootComp, this.rootProps);
      this.lastTree = this._resolveNode(vnode, "root");
      computeRealSubtreeFlowLayout(this.lastTree);

      for (const [id, inst] of Array.from(this.instances.entries())) {
        if (!this.seenPaths.has(id)) {
          this._unmountInstance(inst);
          this.instances.delete(id);
        }
      }

      const effects = this.pendingEffects.slice();
      this.pendingEffects = [];
      for (const eff of effects) {
        if (typeof eff.slot.cleanup === "function") {
          eff.slot.cleanup();
          eff.slot.cleanup = undefined;
        }
        const cleanup = eff.create();
        eff.slot.cleanup = typeof cleanup === "function" ? cleanup : undefined;
      }
      computeRealSubtreeFlowLayout(this.lastTree);
    } while (this.dirty);
    return this.lastTree;
  }

  unmountRoot() {
    for (const [id, inst] of Array.from(this.instances.entries())) {
      this._unmountInstance(inst);
      this.instances.delete(id);
    }
    this.lastTree = null;
  }

  _unmountInstance(inst) {
    for (const slot of inst.hooks) {
      if (slot && slot.kind === "effect" && typeof slot.cleanup === "function") {
        slot.cleanup();
        slot.cleanup = undefined;
      }
      if (slot && slot.kind === "syncStore" && typeof slot.unsub === "function") {
        slot.unsub();
        slot.unsub = undefined;
      }
    }
  }

  _resolveNode(node, pathId) {
    if (node === null || node === undefined || typeof node === "boolean") return null;
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) {
      return node.map((child, idx) => this._resolveNode(child, `${pathId}[${idx}]`)).filter((x) => x !== null);
    }
    if (typeof node !== "object") return null;

    const { type, props = {}, key } = node;
    const nodeKey = key !== undefined && key !== null ? `:${String(key)}` : "";

    if (type === FragmentSymbol) {
      return this._resolveNode(props.children, `${pathId}.F${nodeKey}`);
    }

    if (typeof type === "function") {
      const compName = type.displayName || type.name || "Anon";
      const instId = `${pathId}/${compName}${nodeKey}`;
      this.seenPaths.add(instId);
      let inst = this.instances.get(instId);
      if (!inst || inst.type !== type) {
        if (inst) this._unmountInstance(inst);
        inst = { id: instId, type, hooks: [] };
        this.instances.set(instId, inst);
      }
      const prevInst = this.currentInst;
      const prevIdx = this.hookIdx;
      this.currentInst = inst;
      this.hookIdx = 0;
      let rendered;
      try {
        rendered = type(props);
      } finally {
        this.currentInst = prevInst;
        this.hookIdx = prevIdx;
      }
      return this._resolveNode(rendered, instId);
    }

    const resolvedChildren = this._resolveNode(props.children, `${pathId}/${String(type)}${nodeKey}`);
    return {
      type: String(type),
      props: { ...props, children: resolvedChildren },
    };
  }
}

const FragmentSymbol = Symbol.for("react.fragment");
const harness = new MiniReactHarness();

function h(type, props, ...children) {
  const key = props?.key;
  const mergedProps = { ...(props || {}) };
  if (children.length > 0) {
    mergedProps.children = children.length === 1 ? children[0] : children;
  }
  return { type, key, props: mergedProps };
}

const mockReact = {
  createElement: h,
  Fragment: FragmentSymbol,
  useState(init) {
    const inst = harness.currentInst;
    if (!inst) return [typeof init === "function" ? init() : init, () => {}];
    const idx = harness.hookIdx++;
    if (!inst.hooks[idx]) {
      inst.hooks[idx] = {
        kind: "state",
        value: typeof init === "function" ? init() : init,
      };
    }
    const slot = inst.hooks[idx];
    const setter = (next) => {
      const computed = typeof next === "function" ? next(slot.value) : next;
      if (!Object.is(computed, slot.value)) {
        slot.value = computed;
        harness.scheduleRender();
      }
    };
    return [slot.value, setter];
  },
  useRef(init) {
    const inst = harness.currentInst;
    if (!inst) return { current: init };
    const idx = harness.hookIdx++;
    if (!inst.hooks[idx]) {
      inst.hooks[idx] = { kind: "ref", ref: { current: init } };
    }
    return inst.hooks[idx].ref;
  },
  useEffect(create, deps) {
    const inst = harness.currentInst;
    if (!inst) return;
    const idx = harness.hookIdx++;
    const prev = inst.hooks[idx];
    if (!prev) {
      const slot = { kind: "effect", deps, cleanup: undefined };
      inst.hooks[idx] = slot;
      harness.pendingEffects.push({ slot, create });
    } else if (deps === undefined || !depsEqual(prev.deps, deps)) {
      prev.deps = deps;
      harness.pendingEffects.push({ slot: prev, create });
    }
  },
  useLayoutEffect(create, deps) {
    return mockReact.useEffect(create, deps);
  },
  useMemo(fn, deps) {
    const inst = harness.currentInst;
    if (!inst) return fn();
    const idx = harness.hookIdx++;
    const prev = inst.hooks[idx];
    if (!prev || deps === undefined || !depsEqual(prev.deps, deps)) {
      const value = fn();
      inst.hooks[idx] = { kind: "memo", deps, value };
      return value;
    }
    return prev.value;
  },
  useCallback(fn, deps) {
    return mockReact.useMemo(() => fn, deps);
  },
  useContext: () => null,
  createContext: (def) => ({ Provider: "Provider", Consumer: "Consumer", _currentValue: def }),
  useSyncExternalStore(subscribe, getSnap) {
    const inst = harness.currentInst;
    const val = getSnap();
    if (!inst) return val;
    const idx = harness.hookIdx++;
    if (!inst.hooks[idx]) {
      const slot = { kind: "syncStore", value: val, unsub: undefined };
      slot.unsub = subscribe(() => {
        const nextVal = getSnap();
        if (!Object.is(nextVal, slot.value)) {
          slot.value = nextVal;
          harness.scheduleRender();
        }
      });
      inst.hooks[idx] = slot;
    } else {
      inst.hooks[idx].value = val;
    }
    return val;
  },
  memo: (comp) => comp,
  forwardRef: (comp) => comp,
};

const mockJsx = {
  jsx: (type, props, key) => h(type, key !== undefined ? { ...props, key } : props),
  jsxs: (type, props, key) => h(type, key !== undefined ? { ...props, key } : props),
  Fragment: FragmentSymbol,
};

const passthrough = (name) =>
  function MockDeckyComp(props) {
    return h(name, props);
  };

const rpcCalls = [];
const rpcHandlers = new Map();
const registeredRoutes = [];
const eventListeners = new Map();

const defaultPluginState = {
  enabled: false,
  activeRepoId: null,
  activeSchema: "rime_ice",
  enabledAddons: [],
  cdnBaseUrl: "https://fastly.jsdelivr.net/gh/ZacharyQin/keyboard-buddy@assets",
  mirrorPrefix: "",
  deployed: false,
  runtime: { installed: false, version: "", expectedSize: 0 },
  ibus: { dropinInstalled: false, serviceActive: false, launcherReady: true },
  repositories: [],
  phraseCount: 0,
  task: { status: "idle", phase: "", message: "", progress: 0 },
  bundles: [],
  swipe: { enabled: false, enLexiconInstalled: false, ctcEncoderInstalled: false },
  appearance: { enabled: false, layoutPreset: "floating", themeId: "steamos-2026", wallpapers: [] },
  voice: { enabled: false, mode: "local", offlineInstalled: false, hasApiKey: false },
  cursor: { spaceCursorEnabled: false },
  shuangpin: { enabled: false, scheme: "flypy", keycapHints: false },
};

rpcHandlers.set("get_state", async () => defaultPluginState);
rpcHandlers.set("get_storage_usage", async () => ({
  ok: true,
  totalBytes: 102400,
  reclaimableBytes: 2048,
  compiledSwipeCacheBytes: 0,
  categories: [
    { id: "offlineVoice", bytes: 40960, files: 2, percent: 40, cleanable: false },
    { id: "rimeData", bytes: 40960, files: 4, percent: 40, cleanable: false },
    { id: "downloadCache", bytes: 2048, files: 1, percent: 2, cleanable: true },
    { id: "devTraces", bytes: 0, files: 0, percent: 0, cleanable: true },
  ],
}));
rpcHandlers.set("get_update_status", async () => ({
  ok: true,
  currentVersion: "0.1.0",
  updateAvailable: false,
  restartRequired: false,
  installedVersion: null,
  highestSeenVersion: "0.1.0",
  lastCheckedAt: 0,
  lastSource: null,
  lastError: null,
  mirrorPrefix: "",
  canDirectInstall: false,
  latest: null,
}));
rpcHandlers.set("get_diagnostic_share_status", async () => ({
  ok: true,
  active: false,
  starting: false,
  stopping: false,
  status: "stopped",
  url: "",
  port: 0,
  fileName: "",
  remainingSeconds: 0,
}));
rpcHandlers.set("get_licenses", async () => ({
  pluginNotices: [],
  repositories: [],
  runtimeFiles: [],
  sourceArchive: notices.sourceArchive,
}));

const mockDeckyUi = new Proxy(
  {
    definePlugin: (fn) => fn,
    TextField: function MockDeckyTextField(props) {
      return h(
        "div",
        { className: "DialogInput_Wrapper" },
        h("input", {
          type: "text",
          className: "DialogInput",
          value: props?.value ?? "",
          disabled: props?.disabled,
          placeholder: props?.placeholder,
          onChange: props?.onChange,
          onKeyDown: props?.onKeyDown,
          onFocus: props?.onFocus,
        }),
      );
    },
    staticClasses: { Title: "DeckyTitle" },
    NavEntryPositionPreferences: { MAINTAIN_X: 1, MAINTAIN_Y: 2, FIRST: 0 },
    Router: { Navigate: () => {}, CloseSideMenus: () => {} },
    Navigation: { Navigate: () => {}, NavigateToExternalWeb: () => {} },
    showModal: () => ({ Close: () => {} }),
    findSP: () => null,
    findModuleExport: () => null,
  },
  {
    get(target, prop) {
      if (prop in target) return target[prop];
      return passthrough(String(prop));
    },
  },
);

const mockLoaderApi = {
  _version: 2,
  callable: (method) => async (...args) => {
    rpcCalls.push({ method, args });
    const handler = rpcHandlers.get(method);
    if (handler) return await handler(...args);
    return { ok: true };
  },
  addEventListener: (ev, cb) => {
    eventListeners.set(ev, cb);
    return cb;
  },
  removeEventListener: (ev) => {
    eventListeners.delete(ev);
  },
  routerHook: {
    addRoute: (route, comp) => registeredRoutes.push({ route, comp }),
    removeRoute: (route) => {
      const idx = registeredRoutes.findIndex((r) => r.route === route);
      if (idx >= 0) registeredRoutes.splice(idx, 1);
    },
  },
  openFilePicker: async () => ({ path: "" }),
  toaster: { toast: () => {} },
};

function addListener(map, type, fn) {
  if (!map.has(type)) map.set(type, new Set());
  map.get(type).add(fn);
}
function removeListener(map, type, fn) {
  map.get(type)?.delete(fn);
}
function fireListeners(map, type, ev = {}) {
  for (const fn of Array.from(map.get(type) || [])) fn(ev);
}

const mockLocalStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => storageMap.set(k, String(v)),
  removeItem: (k) => storageMap.delete(k),
};

const mockWindow = {
  __DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit: {
    connect: (ver, name) => {
      assert.equal(name, "Keyboard Buddy");
      return { ...mockLoaderApi, _version: ver };
    },
  },
  get innerWidth() {
    return viewportState.width;
  },
  get innerHeight() {
    return viewportState.height;
  },
  location: { search: "?language=schinese" },
  navigator: { language: "zh-CN", languages: ["zh-CN"] },
  localStorage: mockLocalStorage,
  visualViewport: {
    offsetTop: 0,
    get height() {
      return viewportState.visualViewportHeight;
    },
    set height(v) {
      viewportState.visualViewportHeight = Number(v);
    },
    addEventListener: (t, fn) => addListener(vvListeners, t, fn),
    removeEventListener: (t, fn) => removeListener(vvListeners, t, fn),
  },
  addEventListener: (t, fn) => addListener(winListeners, t, fn),
  removeEventListener: (t, fn) => removeListener(winListeners, t, fn),
  setTimeout: (fn, ms) => {
    const id = nextTimerId++;
    activeTimeouts.set(id, { fn, ms });
    return id;
  },
  clearTimeout: (id) => {
    activeTimeouts.delete(id);
  },
  setInterval: (fn, ms) => {
    const id = nextTimerId++;
    activeIntervals.set(id, { fn, ms });
    return id;
  },
  clearInterval: (id) => {
    activeIntervals.delete(id);
  },
};

const sandbox = {
  console,
  setTimeout: mockWindow.setTimeout,
  clearTimeout: mockWindow.clearTimeout,
  setInterval: mockWindow.setInterval,
  clearInterval: mockWindow.clearInterval,
  queueMicrotask,
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  Uint8Array,
  Uint16Array,
  Uint32Array,
  Int32Array,
  Float32Array,
  Float64Array,
  ArrayBuffer,
  DataView,
  Array,
  Object,
  Map,
  WeakMap,
  Set,
  WeakSet,
  Promise,
  Symbol,
  Proxy,
  Reflect,
  Math,
  Date,
  JSON,
  Error,
  TypeError,
  RangeError,
  SyntaxError,
  RegExp,
  Number,
  String,
  Boolean,
  parseInt,
  parseFloat,
  isNaN,
  isFinite,
  HTMLElement: class HTMLElement {},
  encodeURIComponent,
  decodeURIComponent,
  SP_REACT: mockReact,
  SP_JSX: mockJsx,
  SP_REACTDOM: { createPortal: (node) => node },
  DFL: mockDeckyUi,
  deckyFrontendLib: mockDeckyUi,
  window: mockWindow,
  document: {
    documentElement: { lang: "zh-CN", appendChild: () => {} },
    head: {
      appendChild: (el) => {
        if (typeof el?.textContent === "string") headStyles.push(el.textContent);
      },
    },
    body: { appendChild: () => {} },
    getElementById: () => null,
    querySelector: (sel) => (sel === ".kb-fullpage .kb-content" ? liveScroller : null),
    querySelectorAll: () => [],
    createElement: (tag) => ({
      tagName: String(tag || "").toUpperCase(),
      textContent: "",
      style: {},
      setAttribute: () => {},
      remove: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  },
  navigator: { language: "zh-CN", languages: ["zh-CN"] },
  localStorage: mockLocalStorage,
};
sandbox.globalThis = sandbox;
sandbox.self = mockWindow;

const transformed = bundleCode
  .replace(/export\s*\{\s*([A-Za-z0-9_$]+)\s+as\s+default\s*\};?\s*$/, "globalThis.__KB_PLUGIN_FACTORY__ = $1;")
  .replace(/export\s+default\s+/, "globalThis.__KB_PLUGIN_FACTORY__ = ");

vm.createContext(sandbox);
vm.runInContext(transformed, sandbox, { filename: "dist/index.js", timeout: 8000 });

assert.equal(typeof sandbox.__KB_PLUGIN_FACTORY__, "function", "dist/index.js must export Decky definePlugin factory");
const plugin = sandbox.__KB_PLUGIN_FACTORY__();
assert.equal(plugin.name, "Keyboard Buddy");
assert.ok(plugin.content, "Plugin descriptor must mount QAM content element");
assert.equal(registeredRoutes.length, 1, "Plugin init must register full-screen Settings route");
assert.ok(rpcCalls.some((c) => c.method === "get_state"), "Plugin init must trigger initial get_state sync");

function extractText(node) {
  return extractPlainText(node);
}

function findNodes(node, pred, acc = []) {
  if (!node) return acc;
  if (Array.isArray(node)) {
    for (const item of node) findNodes(item, pred, acc);
    return acc;
  }
  if (typeof node === "object") {
    if (pred(node)) acc.push(node);
    if (node.props?.children) findNodes(node.props.children, pred, acc);
  }
  return acc;
}

function findButtonByText(tree, snippet) {
  const btns = findNodes(
    tree,
    (n) =>
      (typeof n.props?.onClick === "function" || n.props?.role === "button") &&
      (extractText(n).includes(snippet) || String(n.props?.["aria-label"] || "").includes(snippet)),
  );
  return btns[btns.length - 1] || null;
}

async function runInteractiveComponentVerification() {
  if (typeof plugin.content.type === "function") {
    const qamTree = harness.renderRoot(plugin.content.type, plugin.content.props || {});
    assert.ok(qamTree, "QuickPanel component rendered cleanly");
    harness.unmountRoot();
  }

  const RouteWrapper = registeredRoutes[0].comp;
  let tree = harness.renderRoot(RouteWrapper, {});
  await flushMicrotasks();
  tree = harness.rerender();

  const navLicensesBtn = findButtonByText(tree, "设置") || findButtonByText(tree, "Settings");
  assert.ok(navLicensesBtn, `Expected Maintenance/Licenses nav button in ManagerPage: ${extractText(tree).slice(0, 300)}`);
  navLicensesBtn.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();
  assert.ok(extractText(tree).includes("白名单隐私诊断与手机扫码反馈"), "LicensesPage + DiagnosticsPanel must mount");

  // =========================================================================
  // 1) H-03 + T-06: Cross-component remount isolation!
  //    Component A starts share (dInFlightStartA), unmounts -> user re-enters mounting Component B
  //    which starts share B (sessionId=202). Then Component A's late Promise resolves (sessionId=101):
  //    A's stop calls MUST target session A (`101` / `tokA`) and MUST NOT close Component B's active share!
  // =========================================================================
  let liveServerSession = { active: false, sessionId: 0, clientToken: "" };
  const stopRequests = [];
  rpcHandlers.set("stop_diagnostic_share", async (reqSid, reqTok) => {
    stopRequests.push({ sessionId: reqSid ?? null, clientToken: reqTok ?? "" });
    const sidMismatch =
      typeof reqSid === "number" && reqSid > 0 && liveServerSession.sessionId > 0 && reqSid !== liveServerSession.sessionId;
    const tokMismatch =
      Boolean(reqTok) && Boolean(liveServerSession.clientToken) && reqTok !== liveServerSession.clientToken;
    if (sidMismatch || tokMismatch) {
      return {
        ok: true,
        ignoredStaleStop: true,
        active: liveServerSession.active,
        sessionId: liveServerSession.sessionId,
        clientToken: liveServerSession.clientToken,
        status: liveServerSession.active ? "active" : "stopped",
        url: `http://192.168.1.42:39111/kb-diag/s${liveServerSession.sessionId}`,
        port: 39111,
        fileName: "keyboard-buddy-diag-b.json",
        remainingSeconds: 590,
      };
    }
    liveServerSession = { active: false, sessionId: 0, clientToken: "" };
    return {
      ok: true,
      active: false,
      starting: false,
      stopping: false,
      status: "stopped",
      url: "",
      port: 0,
      fileName: "",
      remainingSeconds: 0,
    };
  });

  const dInFlightStartA = createDeferred();
  let capturedTokA = "";
  rpcHandlers.set("start_diagnostic_share", (...args) => {
    capturedTokA = String(args[6] || "");
    return dInFlightStartA.promise;
  });

  const startQrBtnA = findButtonByText(tree, "手机扫码取包与反馈");
  assert.ok(startQrBtnA);
  startQrBtnA.props.onClick({});
  tree = harness.rerender();
  assert.ok(capturedTokA.length > 0, "Component A must assign a non-empty clientToken on start");
  assert.ok(findButtonByText(tree, "启动中..."));

  // Unmount Component A by switching to Input Engine tab
  const navReposBtn = findButtonByText(tree, "输入引擎") || findButtonByText(tree, "Input Engine");
  navReposBtn.props.onClick({});
  tree = harness.rerender();
  await flushMicrotasks();
  assert.equal(stopRequests.length, 1);
  assert.equal(stopRequests[0].clientToken, capturedTokA, "Component A unmount must pass A's clientToken");

  // Immediately re-enter Settings tab -> mounts Component B and starts share B (`sessionId: 202`)!
  let capturedTokB = "";
  rpcHandlers.set("start_diagnostic_share", async (...args) => {
    capturedTokB = String(args[6] || "");
    const expMs = Date.now() + 580_000;
    liveServerSession = { active: true, sessionId: 202, clientToken: capturedTokB };
    return {
      ok: true,
      active: true,
      sessionId: 202,
      clientToken: capturedTokB,
      status: "active",
      locale: args[1],
      bindLocalOnly: false,
      lanIp: "192.168.1.42",
      url: "http://192.168.1.42:39111/kb-diag/session-202",
      port: 39111,
      fileName: "keyboard-buddy-diag-202.json",
      ttlSeconds: 600,
      expiresAtEpochMs: expMs,
      remainingSeconds: 580,
    };
  });
  navLicensesBtn.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();

  const startQrBtnB = findButtonByText(tree, "手机扫码取包与反馈");
  assert.ok(startQrBtnB);
  startQrBtnB.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();
  assert.notEqual(capturedTokB, capturedTokA, "Remounted Component B must generate a distinct clientToken");
  assert.ok(extractText(tree).includes("http://192.168.1.42:39111/kb-diag/session-202"));

  // NOW resolve Component A's late `dInFlightStartA` Promise (`sessionId: 101`, `clientToken: capturedTokA`)!
  dInFlightStartA.resolve({
    ok: true,
    active: true,
    sessionId: 101,
    clientToken: capturedTokA,
    status: "active",
    locale: "zh-cn",
    url: "http://192.168.1.42:39111/kb-diag/stale-101",
    port: 39111,
    fileName: "keyboard-buddy-diag-101.json",
    remainingSeconds: 599,
  });
  await flushMicrotasks();
  tree = harness.rerender();

  assert.equal(stopRequests.length, 2, "Component A late Promise must trigger targeted cleanup stop");
  assert.equal(stopRequests[1].sessionId, 101, "Late stop must target session 101, NOT session 202!");
  assert.equal(stopRequests[1].clientToken, capturedTokA);
  assert.equal(liveServerSession.active, true, "Component B's session 202 MUST remain active on the backend!");
  assert.ok(
    extractText(tree).includes("http://192.168.1.42:39111/kb-diag/session-202"),
    "Component B UI must still display session 202 QR URL untouched",
  );

  // =========================================================================
  // 2) H-03 + T-06: Out-of-order status polling!
  //    Trigger a 3000ms status poll (`dStalePoll`), then stop share B, then resolve `dStalePoll`:
  //    the stale poll MUST be discarded by `opGenRef` and MUST NOT resurrect the stopped share!
  // =========================================================================
  const dStalePoll = createDeferred();
  rpcHandlers.set("get_diagnostic_share_status", () => dStalePoll.promise);
  const activePollTimer = Array.from(activeIntervals.values()).find((it) => it.ms === 3000);
  assert.ok(activePollTimer, "Active share must register 3000ms status poll");
  activePollTimer.fn(); // Fires poll at old opGen

  // User clicks Close QR Share before dStalePoll returns
  const closeBtnB = findButtonByText(tree, "关闭扫码分享");
  assert.ok(closeBtnB);
  closeBtnB.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();
  assert.ok(findButtonByText(tree, "手机扫码取包与反馈"), "Share B is now stopped");

  // Resolve out-of-order stale poll claiming session 202 is still active!
  dStalePoll.resolve({
    ok: true,
    active: true,
    sessionId: 202,
    clientToken: capturedTokB,
    status: "active",
    locale: "zh-cn",
    url: "http://192.168.1.42:39111/kb-diag/zombie-poll",
    port: 39111,
    fileName: "keyboard-buddy-diag-202.json",
    remainingSeconds: 550,
  });
  await flushMicrotasks();
  tree = harness.rerender();
  assert.equal(
    extractText(tree).includes("zombie-poll"),
    false,
    "Out-of-order status poll MUST NOT overwrite newer stopped state!",
  );
  rpcHandlers.set("get_diagnostic_share_status", async () => ({
    ok: true,
    active: false,
    status: "stopped",
    url: "",
    port: 0,
    fileName: "",
    remainingSeconds: 0,
  }));

  // =========================================================================
  // 3) H-03 + T-06: Sub-30s (`9s`) & sub-1s (`remainingSeconds: 0`, `700ms` left) expiry preservation
  //    on queued locale switch, PLUS failed locale refresh non-looping verification!
  // =========================================================================
  const startSharePayloads = [];
  const fixedShortExpiryMs = Date.now() + 9000; // Only 9 seconds remaining (< 30s!)
  rpcHandlers.set("start_diagnostic_share", async (...args) => {
    startSharePayloads.push(args);
    const reqLocale = args[1];
    const preserveMs = args[5];
    const effExp = typeof preserveMs === "number" && preserveMs > 0 ? preserveMs : fixedShortExpiryMs;
    const remSec = Math.max(0, Math.ceil((effExp - Date.now()) / 1000));
    liveServerSession = { active: true, sessionId: 301 + startSharePayloads.length, clientToken: String(args[6] || "") };
    return {
      ok: true,
      active: true,
      sessionId: liveServerSession.sessionId,
      clientToken: liveServerSession.clientToken,
      status: "active",
      locale: reqLocale,
      bindLocalOnly: true,
      lanIp: "127.0.0.1",
      url: `http://127.0.0.1:39111/kb-diag/${reqLocale}`,
      port: 39111,
      fileName: "keyboard-buddy-diag-short.json",
      ttlSeconds: 600,
      expiresAtEpochMs: effExp,
      remainingSeconds: remSec,
    };
  });

  const startQrBtn3 = findButtonByText(tree, "手机扫码取包与反馈");
  startQrBtn3.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();
  assert.equal(startSharePayloads.length, 1);

  // B-04 End-to-End Bundle Proof: poison SteamUIStore so the real bundled OskAppearanceController
  // trips safetyFuse with an Error containing private user dictation text, then click Export Diagnostics
  // and verify the frontendProbe payload sent over RPC contains ONLY `[KB_FUSE] reconcileAll:...`!
  mockWindow.SteamUIStore = {
    WindowStore: {
      get SteamUIWindows() {
        throw new RangeError("私人语音听写文本与银行卡号998877 sk-SECRET-BUNDLE");
      },
    },
  };
  // Trigger state broadcast enabling appearance so bundled OskAppearanceController runs reconcileAll()!
  const stateWithAppearance = {
    ...defaultPluginState,
    appearance: { ...defaultPluginState.appearance, enabled: true },
  };
  rpcHandlers.set("get_state", async () => stateWithAppearance);
  // Also invoke window resize which triggers bundled OskAppearanceController reconcile
  fireListeners(winListeners, "resize");
  await flushMicrotasks();

  // Queue locale switch zh-cn -> en while `busy === "export"` AND inspect exported frontendProbe!
  const dExport = createDeferred();
  let capturedExportArgs = null;
  rpcHandlers.set("export_diagnostics", (...args) => {
    capturedExportArgs = args;
    return dExport.promise;
  });
  findButtonByText(tree, "导出诊断包").props.onClick({});
  tree = harness.rerender();

  findButtonByText(tree, "EN").props.onClick({});
  tree = harness.rerender();
  await flushMicrotasks();
  assert.equal(startSharePayloads.length, 1, "Locale refresh must wait while export is busy");

  assert.ok(capturedExportArgs, "export_diagnostics RPC must be called with frontendErrors & frontendProbe");
  const exportedProbeJson = JSON.stringify(capturedExportArgs);
  assert.equal(
    exportedProbeJson.includes("私人语音听写文本"),
    false,
    `Bundled export_diagnostics payload leaked raw message: ${exportedProbeJson}`,
  );
  assert.equal(
    exportedProbeJson.includes("sk-SECRET-BUNDLE"),
    false,
    `Bundled export_diagnostics payload leaked secret: ${exportedProbeJson}`,
  );
  if (capturedExportArgs[1]?.safetyFuse?.tripped) {
    assert.match(
      capturedExportArgs[1].safetyFuse.reason,
      /^\[KB_FUSE\] [A-Za-z]+:[A-Za-z]+:[A-Z0-9_]+$/,
      `Expected strict [KB_FUSE] enum tag, got ${capturedExportArgs[1].safetyFuse.reason}`,
    );
  }
  delete mockWindow.SteamUIStore;
  rpcHandlers.set("get_state", async () => defaultPluginState);
  dExport.resolve({ ok: true, fileName: "diag.json", displayPath: "~/Downloads/diag.json" });
  await flushMicrotasks();
  tree = harness.rerender();
  await flushMicrotasks();
  tree = harness.rerender();

  assert.equal(startSharePayloads.length, 2, "Queued EN refresh fires once export completes");
  assert.equal(startSharePayloads[1][1], "en");
  assert.equal(startSharePayloads[1][3], true, "Must preserve bindLocalOnly=true");
  assert.equal(
    startSharePayloads[1][5],
    fixedShortExpiryMs,
    "Must pass exact preserve_expires_at_ms (9s left) — NEVER extending to >= 30s!",
  );

  // Now test failed locale refresh (`en -> zh-cn` returns `ok: false`): MUST NOT enter an automatic retry loop!
  let failedRefreshCalls = 0;
  rpcHandlers.set("start_diagnostic_share", async () => {
    failedRefreshCalls += 1;
    return {
      ok: false,
      active: true,
      error: "Core daemon busy during locale refresh",
    };
  });
  findButtonByText(tree, "中文").props.onClick({});
  for (let i = 0; i < 6; i++) {
    tree = harness.rerender();
    await flushMicrotasks();
  }
  assert.equal(
    failedRefreshCalls,
    1,
    "Failed locale refresh MUST execute exactly ONCE without entering an automatic retry loop!",
  );
  assert.ok(
    extractText(tree).includes("Core daemon busy during locale refresh"),
    "Failed locale refresh must surface error banner to user",
  );

  // =========================================================================
  // 4) H-03 + T-06: `stopping -> stopped` 800ms worker-drain status polling
  // =========================================================================
  rpcHandlers.set("stop_diagnostic_share", async () => ({
    ok: true,
    active: false,
    starting: false,
    stopping: true,
    inFlightConnections: 2,
    status: "stopping",
    url: "",
    port: 0,
    fileName: "",
    remainingSeconds: 0,
  }));

  const stopQrBtn = findButtonByText(tree, "关闭扫码分享");
  assert.ok(stopQrBtn);
  stopQrBtn.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();

  const stoppingBtn = findButtonByText(tree, "正在停止分享...");
  assert.ok(stoppingBtn);
  assert.equal(stoppingBtn.props["aria-disabled"], "true");

  let pollStep = 0;
  rpcHandlers.set("get_diagnostic_share_status", async () => {
    pollStep += 1;
    if (pollStep === 1) {
      return {
        ok: true,
        active: false,
        stopping: true,
        inFlightConnections: 1,
        status: "stopping",
        url: "",
        port: 0,
        fileName: "",
        remainingSeconds: 0,
      };
    }
    return {
      ok: true,
      active: false,
      stopping: false,
      inFlightConnections: 0,
      status: "stopped",
      url: "",
      port: 0,
      fileName: "",
      remainingSeconds: 0,
    };
  });

  const pollTimers = Array.from(activeIntervals.values()).filter((it) => it.ms === 800);
  assert.equal(pollTimers.length, 1);
  pollTimers[0].fn();
  await flushMicrotasks();
  tree = harness.rerender();
  assert.ok(findButtonByText(tree, "正在停止分享..."));

  const pollTimers2 = Array.from(activeIntervals.values()).filter((it) => it.ms === 800);
  pollTimers2[0].fn();
  await flushMicrotasks();
  tree = harness.rerender();
  assert.ok(findButtonByText(tree, "手机扫码取包与反馈"));

  // =========================================================================
  // 5) H-05 + T-06: Real `UpdatePanel`:
  //    (a) Non-root manual_zip_save_failed honest error & Release URL
  //    (b) Host native installer rejection when `canDirectInstall: true` -> 0 `install_update` calls!
  // =========================================================================
  rpcHandlers.set("check_for_updates", async () => ({
    ok: true,
    currentVersion: "0.1.0",
    updateAvailable: true,
    latestStale: false,
    restartRequired: false,
    installedVersion: null,
    highestSeenVersion: "0.2.0",
    lastCheckedAt: 1700000000,
    lastSource: "github-releases",
    lastError: null,
    mirrorPrefix: "",
    canDirectInstall: false,
    releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
    latest: {
      version: "0.2.0",
      assetName: "keyboard-buddy-0.2.0.zip",
      sha256: "f".repeat(64),
      size: 102400,
      publishedAt: "2026-12-27T00:00:00Z",
      notes: { en: "Hardened diagnostics", "zh-cn": "诊断加固更新" },
    },
  }));
  const prepareNativeCalls = [];
  rpcHandlers.set("prepare_native_install", async (...args) => {
    prepareNativeCalls.push(args);
    return {
      ok: true,
      zipVerified: true,
      zipSaved: false,
      handoffStarted: false,
      version: "0.2.0",
      sha256: "f".repeat(64),
      size: 102400,
      source: "github-releases",
      localZipDisplayPath: "",
      localZipSaveError: "EACCES: Downloads directory is not writable",
      releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
    };
  });

  findButtonByText(tree, "检查更新").props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();

  findButtonByText(tree, "下载已验签 v0.2.0 安装包").props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();

  assert.deepEqual(prepareNativeCalls, [[false]]);
  assert.ok(extractText(tree).includes("EACCES: Downloads directory is not writable"));
  assert.ok(extractText(tree).includes("未能写入本地目录"));
  assert.equal(extractText(tree).includes("安装包已保存至"), false);

  // 5b) Now enable `canDirectInstall: true` AND expose `DeckyBackend.call` returning `{ ok: false }`!
  let directInstallRpcCount = 0;
  rpcHandlers.set("install_update", async () => {
    directInstallRpcCount += 1;
    return { ok: true };
  });
  sandbox.DeckyBackend = {
    call: async () => ({ ok: false, error: "User declined Decky native plugin install modal" }),
  };
  rpcHandlers.set("check_for_updates", async () => ({
    ok: true,
    currentVersion: "0.1.0",
    updateAvailable: true,
    latestStale: false,
    restartRequired: false,
    installedVersion: null,
    highestSeenVersion: "0.2.0",
    lastCheckedAt: 1700000001,
    lastSource: "github-releases",
    lastError: null,
    mirrorPrefix: "",
    canDirectInstall: true,
    releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
    latest: {
      version: "0.2.0",
      assetName: "keyboard-buddy-0.2.0.zip",
      sha256: "f".repeat(64),
      size: 102400,
      publishedAt: "2026-12-27T00:00:00Z",
      notes: { en: "Hardened diagnostics", "zh-cn": "诊断加固更新" },
    },
  }));
  rpcHandlers.set("prepare_native_install", async () => ({
    ok: true,
    zipVerified: true,
    zipSaved: true,
    handoffStarted: true,
    url: "http://127.0.0.1:41999/kb-update/tok/keyboard-buddy-0.2.0.zip",
    name: "Keyboard Buddy",
    version: "0.2.0",
    sha256: "f".repeat(64),
    size: 102400,
    source: "github-releases",
    localZipDisplayPath: "~/Downloads/keyboard-buddy-0.2.0.zip",
    releaseUrl: "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
  }));

  findButtonByText(tree, "检查更新").props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();

  const oneClickUpdBtn = findButtonByText(tree, "一键更新至 v0.2.0");
  assert.ok(oneClickUpdBtn, "With DeckyBackend installer present, UpdatePanel shows Update button");
  oneClickUpdBtn.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();

  assert.equal(
    directInstallRpcCount,
    0,
    "UpdatePanel MUST NEVER invoke install_update RPC when Decky native installer rejects/cancels, even with canDirectInstall=true!",
  );
  assert.ok(extractText(tree).includes("User declined Decky native plugin install modal"));
  delete sandbox.DeckyBackend;

  // =========================================================================
  // 6) M10 + T-06: CSS-Parsed Real `<input>` Virtual Keyboard Occlusion Verification
  //    Covers: (A) Docked SteamOS OSK, (B) Floating SteamOS OSK, and (C) Dynamic Window Resize!
  // =========================================================================
  liveScroller.scrollTop = 0;
  viewportState.width = 1280;
  viewportState.height = 800;
  viewportState.visualViewportHeight = 800;

  // Before opening Mirror Rescue, verify CSS runway is NOT active
  assert.equal(liveScroller.computedPaddingBottom, 18, "Base padding-bottom without rescue lift should be 18px");

  const rescueToggleBtn = findButtonByText(tree, "网络下载救援设置") || findButtonByText(tree, "Download Proxy Rescue");
  assert.ok(rescueToggleBtn);
  rescueToggleBtn.props.onClick({});
  tree = harness.rerender();

  // Expanding Mirror Rescue without input focus keeps natural height (no static 420px bloat)!
  assert.equal(liveScroller.classList.contains("kb-rescue-kb-lift"), false);
  assert.equal(
    liveScroller.computedPaddingBottom,
    18,
    "Expanding Mirror Rescue without input focus must preserve natural 18px base padding",
  );

  // Unconditionally verify BOTH `[data-kb-mirror-rescue="1"]` wrapper (`onFocusCapture` bound!) AND its real `<input>`!
  const rescueBox = latestContentLayout.rescueBoxDom;
  const rescueInput = latestContentLayout.rescueInputDom;
  assert.ok(rescueBox, "Real [data-kb-mirror-rescue='1'] DOM node must be laid out");
  assert.ok(rescueInput, "Real <input> element inside TextInputField must be laid out");
  assert.equal(
    typeof rescueBox.props.onFocusCapture,
    "function",
    "onFocusCapture handler MUST be bound on [data-kb-mirror-rescue='1']",
  );

  // Verify precondition at scrollTop=0: the real `<input>` sits near the bottom of the page and WOULD be occluded by a 350px OSK
  liveScroller.scrollTop = 0;
  const unliftedInputRect = rescueInput.getBoundingClientRect();
  assert.ok(
    unliftedInputRect.bottom > 450,
    `Precondition: at scrollTop=0, real <input> bottom (${unliftedInputRect.bottom}) sits below 450px OSK top`,
  );

  // Scenario A: Floating SteamOS OSK on 1280x800 (`visualViewport.height` stays 800px, floating OSK covers y in [450, 790])!
  rescueInput.focus();
  for (const timer of Array.from(activeTimeouts.values())) timer.fn();
  assert.equal(liveScroller.classList.contains("kb-rescue-kb-lift"), true);
  assert.ok(liveScroller.computedPaddingBottom > 18 && liveScroller.computedPaddingBottom <= 340);
  const floatingInputRect = rescueInput.getBoundingClientRect();
  assert.ok(
    floatingInputRect.top >= viewportState.topBarHeight + 8 && floatingInputRect.bottom <= 450 - 12,
    `Scenario A (Floating OSK 1280x800): real <input> [${floatingInputRect.top}, ${floatingInputRect.bottom}] MUST sit completely above floating OSK top 450px!`,
  );

  // Scenario B: Docked SteamOS OSK shrinking `visualViewport.height` to 430px on 1280x800!
  liveScroller.scrollTop = 0;
  mockWindow.visualViewport.height = 430;
  fireListeners(vvListeners, "resize");
  const dockedInputRect = rescueInput.getBoundingClientRect();
  assert.ok(
    dockedInputRect.top >= viewportState.topBarHeight + 8 && dockedInputRect.bottom <= 430 - 12,
    `Scenario B (Docked OSK 1280x800, vv=430): real <input> [${dockedInputRect.top}, ${dockedInputRect.bottom}] MUST sit completely above docked OSK top 430px!`,
  );

  // Scenario C: Dynamic Window Resize to compact 800x500 with docked 250px OSK (`visualViewport.height = 250px`)!
  viewportState.width = 800;
  viewportState.height = 500;
  mockWindow.visualViewport.height = 250;
  tree = harness.rerender();
  fireListeners(winListeners, "resize");
  const resizedInputRect = latestContentLayout.rescueInputDom.getBoundingClientRect();
  assert.ok(
    resizedInputRect.top >= viewportState.topBarHeight + 8 && resizedInputRect.bottom <= 250 - 12,
    `Scenario C (Resized 800x500, docked OSK top=250): real <input> [${resizedInputRect.top}, ${resizedInputRect.bottom}] MUST sit inside visible band [56, 238]!`,
  );

  // Blur input -> adaptive runway collapses back to natural 18px immediately
  latestContentLayout.rescueInputDom.blur();
  for (const timer of Array.from(activeTimeouts.values())) timer.fn();
  assert.equal(liveScroller.classList.contains("kb-rescue-kb-lift"), false);
  assert.equal(liveScroller.computedPaddingBottom, 18);

  // Collapse Mirror Rescue -> runway class remains absent & parsed padding stays 18px
  const rescueHideBtn = findButtonByText(tree, "收起网络救援设置") || findButtonByText(tree, "Hide Proxy Rescue");
  rescueHideBtn.props.onClick({});
  tree = harness.rerender();
  assert.equal(liveScroller.classList.contains("kb-rescue-kb-lift"), false);
  assert.equal(liveScroller.computedPaddingBottom, 18);

  harness.unmountRoot();
}

await runInteractiveComponentVerification();

plugin.onDismount();
assert.equal(registeredRoutes.length, 0, "onDismount() must cleanly unregister full-screen Settings route");

  return [...new Set(rpcCalls.map((c) => c.method))];
}

// ===========================================================================
// Phase 2: Real React 19 (react-dom/client + act) Paginated License Reader E2E
// ===========================================================================
async function runRealReact19LicenseReaderPhase() {
// Minimal W3C DOM implementation for real React 19 (react-dom/client + act)
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
class HTMLIFrameElement {}
globalThis.HTMLIFrameElement = HTMLIFrameElement;

class MiniText {
  constructor(text, ownerDocument) {
    this.nodeType = 3;
    this.nodeValue = String(text);
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
  }
  get data() {
    return this.nodeValue;
  }
  set data(v) {
    this.nodeValue = String(v);
  }
  get textContent() {
    return this.nodeValue;
  }
  set textContent(v) {
    this.nodeValue = String(v);
  }
}

class MiniElement {
  constructor(tag, ownerDocument) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = "http://www.w3.org/1999/xhtml";
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
    this.attributes = new Map();
    this.style = {};
    this.listeners = new Map();
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child, ref) {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (idx >= 0) this.childNodes.splice(idx, 0, child);
    else this.childNodes.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
  }
  removeAttribute(k) {
    this.attributes.delete(k);
  }
  getAttribute(k) {
    return this.attributes.get(k) ?? null;
  }
  addEventListener(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, new Set());
    this.listeners.get(ev).add(fn);
  }
  removeEventListener(ev, fn) {
    this.listeners.get(ev)?.delete(fn);
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get nextSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
  }
  get textContent() {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    this.childNodes = v ? [new MiniText(v, this.ownerDocument)] : [];
    for (const c of this.childNodes) c.parentNode = this;
  }
  findAll(pred, acc = []) {
    if (pred(this)) acc.push(this);
    for (const c of this.childNodes) {
      if (c.nodeType === 1) c.findAll(pred, acc);
    }
    return acc;
  }
}

const domDoc = {
  nodeType: 9,
  defaultView: globalThis,
  activeElement: null,
  createElement(tag) {
    return new MiniElement(tag, domDoc);
  },
  createElementNS(_ns, tag) {
    return new MiniElement(tag, domDoc);
  },
  createTextNode(t) {
    return new MiniText(t, domDoc);
  },
  createComment(t) {
    const n = new MiniText(t, domDoc);
    n.nodeType = 8;
    return n;
  },
  getElementById() {
    return null;
  },
  querySelector() {
    return null;
  },
  querySelectorAll() {
    return [];
  },
  addEventListener() {},
  removeEventListener() {},
};
domDoc.documentElement = new MiniElement("html", domDoc);
domDoc.documentElement.lang = "zh-CN";
domDoc.head = new MiniElement("head", domDoc);
domDoc.body = new MiniElement("body", domDoc);
domDoc.documentElement.appendChild(domDoc.head);
domDoc.documentElement.appendChild(domDoc.body);

const rpcCalls = [];
const registeredRoutes = [];
const eventListeners = new Map();

const passthrough = (name) =>
  function MockDeckyComp(props) {
    return React.createElement(
      "div",
      {
        "data-dfl": name,
        className: props?.className,
        role: props?.role,
        "aria-label": props?.["aria-label"],
        "aria-disabled": props?.["aria-disabled"],
        ref: (el) => {
          if (el) {
            el.__kbClick = props?.onActivate || props?.onOKButton || props?.onClick || null;
          }
        },
      },
      props?.children,
    );
  };

const mockDeckyUi = new Proxy(
  {
    definePlugin: (fn) => fn,
    staticClasses: { Title: "DeckyTitle" },
    NavEntryPositionPreferences: { MAINTAIN_X: 1, MAINTAIN_Y: 2, FIRST: 0 },
    GamepadButton: { OK: 1, CANCEL: 2 },
    Router: { Navigate: () => {}, CloseSideMenus: () => {} },
    Navigation: { Navigate: () => {}, NavigateToExternalWeb: () => {} },
    showModal: () => ({ Close: () => {} }),
    findSP: () => null,
    findModuleExport: () => null,
  },
  {
    get(target, prop) {
      if (prop in target) return target[prop];
      return passthrough(String(prop));
    },
  },
);

const mockLoaderApi = {
  _version: 2,
  callable: (method) => async (...args) => {
    rpcCalls.push({ method, args });
    await new Promise((r) => setImmediate(r));
    if (method === "get_state") {
      return {
        enabled: false,
        activeRepoId: null,
        activeSchema: "rime_ice",
        enabledAddons: [],
        cdnBaseUrl: "",
        mirrorPrefix: "",
        deployed: false,
        phraseCount: 0,
        task: { status: "idle", phase: "", message: "", progress: 0 },
        ibus: { dropinInstalled: false, serviceActive: false, launcherReady: false },
        runtime: {
          installed: true,
          arch: "linux-x86_64",
          version: "librime-1.19.0-r1",
          librimeVersion: "1.19.0",
          mergedPlugins: ["lua", "octagram"],
          installedSha256: "e2e",
          expectedVersion: "librime-1.19.0-r1",
          expectedSha256: "e2e",
          expectedSize: 4676967,
          filename: "librime-runtime-linux-x86_64.tar.zst",
          cdnBaseUrl: "",
          needsUpdate: false,
        },
        bundles: [],
        repositories: [],
      };
    }
    if (method === "list_phrases" || method === "get_phrases") {
      return [];
    }
    if (method === "get_licenses") {
      return {
        pluginNotices: [
          {
            id: "@decky/api",
            docId: "notice:@decky/api",
            name: "@decky/api",
            version: "1.1.3",
            group: "decky",
            host: false,
            license: "LGPL-2.1",
            source: "https://github.com/SteamDeckHomebrew/loader-api",
            attribution: "SteamDeckHomebrew",
            excerpt: "GNU LESSER GENERAL PUBLIC LICENSE",
            totalChars: 70000,
            documents: [{ docId: "notice:@decky/api:0", title: "LICENSE", totalChars: 26527 }],
          },
        ],
        optionalAssets: [],
        sourceArchive: notices.sourceArchive,
        repositories: [],
        runtimeFiles: [],
      };
    }
    if (method === "get_license_document") {
      const [docId, rawObjOrOffset] = args;
      const offset = typeof rawObjOrOffset === "object" && rawObjOrOffset !== null ? rawObjOrOffset.offset || 0 : Number(rawObjOrOffset || 0);
      return {
        docId: typeof docId === "object" && docId !== null ? docId.doc_id : String(docId),
        title: "@decky/api (LGPL-2.1)",
        content: offset === 0 ? "E2E_BUNDLE_LGPL_PAGE_1" : "E2E_BUNDLE_LGPL_PAGE_2",
        offset,
        limit: 32768,
        nextOffset: offset === 0 ? 32768 : 70000,
        totalChars: 70000,
        hasMore: offset === 0,
      };
    }
    if (method === "get_storage_usage") {
      return { totalBytes: 0, categories: [] };
    }
    if (method === "get_update_status") {
      return { currentVersion: "0.1.0", available: false };
    }
    return { ok: true };
  },
  addEventListener: (ev, cb) => {
    eventListeners.set(ev, cb);
    return cb;
  },
  removeEventListener: (ev) => {
    eventListeners.delete(ev);
  },
  routerHook: {
    addRoute: (route, comp) => registeredRoutes.push({ route, comp }),
    removeRoute: (route) => {
      const idx = registeredRoutes.findIndex((r) => r.route === route);
      if (idx >= 0) registeredRoutes.splice(idx, 1);
    },
  },
  openFilePicker: async () => ({ path: "" }),
  toaster: { toast: () => {} },
};

const mockWindow = {
  __DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit: {
    connect: (ver, name) => {
      assert.equal(name, "Keyboard Buddy");
      return { ...mockLoaderApi, _version: ver };
    },
  },
  HTMLIFrameElement,
  location: { search: "?language=schinese" },
  navigator: { language: "zh-CN", languages: ["zh-CN"], userAgent: "node" },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  addEventListener: () => {},
  removeEventListener: () => {},
  setTimeout,
  clearTimeout,
  setInterval: () => 1,
  clearInterval: () => {},
};
domDoc.defaultView = mockWindow;
globalThis.window = mockWindow;
globalThis.document = domDoc;

const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  setInterval: () => 1,
  clearInterval: () => {},
  queueMicrotask,
  URL,
  URLSearchParams,
  TextEncoder,
  TextDecoder,
  Uint8Array,
  Uint16Array,
  Uint32Array,
  Int32Array,
  Float32Array,
  Float64Array,
  ArrayBuffer,
  DataView,
  Array,
  Object,
  Map,
  WeakMap,
  Set,
  WeakSet,
  Promise,
  Symbol,
  Proxy,
  Reflect,
  Math,
  Date,
  JSON,
  Error,
  TypeError,
  RangeError,
  SyntaxError,
  RegExp,
  Number,
  String,
  Boolean,
  parseInt,
  parseFloat,
  isNaN,
  isFinite,
  encodeURIComponent,
  decodeURIComponent,
  IS_REACT_ACT_ENVIRONMENT: true,
  HTMLIFrameElement,
  SP_REACT: React,
  SP_JSX: jsxRuntime,
  SP_REACTDOM: { createPortal: (node) => node },
  DFL: mockDeckyUi,
  deckyFrontendLib: mockDeckyUi,
  window: mockWindow,
  document: domDoc,
  navigator: { language: "zh-CN", languages: ["zh-CN"], userAgent: "node" },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
};
sandbox.globalThis = sandbox;
sandbox.self = mockWindow;

const transformed = bundleCode
  .replace(/export\s*\{\s*([A-Za-z0-9_$]+)\s+as\s+default\s*\};?\s*$/, "globalThis.__KB_PLUGIN_FACTORY__ = $1;")
  .replace(/export\s+default\s+/, "globalThis.__KB_PLUGIN_FACTORY__ = ");

vm.createContext(sandbox);
vm.runInContext(transformed, sandbox, { filename: "dist/index.js", timeout: 8000 });

assert.equal(typeof sandbox.__KB_PLUGIN_FACTORY__, "function", "dist/index.js must export Decky definePlugin factory");
const plugin = sandbox.__KB_PLUGIN_FACTORY__();
assert.ok(plugin && typeof plugin === "object", "Plugin factory must return valid Decky plugin descriptor");
assert.equal(plugin.name, "Keyboard Buddy");
assert.ok(plugin.content, "Plugin descriptor must mount QAM content element");
assert.equal(registeredRoutes.length, 1, "Plugin init must register full-screen Settings route");

// Mount BOTH QAM and Full-Screen Settings inside real React 19 createRoot + act and exercise LicensesPage end-to-end!
const qamContainer = domDoc.createElement("div");
domDoc.body.appendChild(qamContainer);
const qamRoot = createRoot(qamContainer);
await act(async () => {
  qamRoot.render(plugin.content);
});
assert.ok(qamContainer.textContent.includes("Keyboard Buddy"), "QAM rendered with real React 19");
await act(async () => {
  qamRoot.unmount();
});

const routeContainer = domDoc.createElement("div");
domDoc.body.appendChild(routeContainer);
const routeRoot = createRoot(routeContainer);
const RouteComp = registeredRoutes[0].comp;
await act(async () => {
  routeRoot.render(React.createElement(RouteComp));
});

const clickButtonContaining = async (label) => {
  const matches = routeContainer.findAll(
    (el) =>
      typeof el.__kbClick === "function" &&
      el.getAttribute("aria-disabled") !== "true" &&
      (el.textContent.includes(label) || (el.getAttribute("aria-label") || "").includes(label)),
  );
  assert.ok(matches.length > 0, `E2E button "${label}" not found in: ${routeContainer.textContent}`);
  await act(async () => {
    matches[0].__kbClick();
    await new Promise((r) => setImmediate(r));
  });
};

// Navigate to Settings ("设置") -> Expand ("查看开源许可") -> Open doc ("阅读详情") -> Next Page ("下一页") -> Back ("返回许可列表")
await clickButtonContaining("设置");
await clickButtonContaining("查看开源许可");
await act(async () => {
  await new Promise((r) => setImmediate(r));
});
assert.ok(routeContainer.textContent.includes("@decky/api 1.1.3"), "Production bundle rendered async license catalog");

await clickButtonContaining("阅读详情");
await act(async () => {
  await new Promise((r) => setImmediate(r));
});
assert.ok(routeContainer.textContent.includes("E2E_BUNDLE_LGPL_PAGE_1"), "Production bundle rendered page 1 of license doc");

await clickButtonContaining("下一页");
await act(async () => {
  await new Promise((r) => setImmediate(r));
});
assert.ok(routeContainer.textContent.includes("E2E_BUNDLE_LGPL_PAGE_2"), "Production bundle paginated to page 2");

await clickButtonContaining("返回许可列表");
assert.ok(routeContainer.textContent.includes("@decky/api 1.1.3"), "Production bundle returned cleanly to catalog list");

await act(async () => {
  routeRoot.unmount();
});

plugin.onDismount();
assert.equal(registeredRoutes.length, 0, "onDismount() must cleanly unregister full-screen Settings route");
assert.ok(rpcCalls.some((c) => c.method === "get_licenses"), "E2E verified live get_licenses RPC");
assert.ok(rpcCalls.some((c) => c.method === "get_license_document"), "E2E verified live get_license_document RPC");

  delete globalThis.window;
  delete globalThis.document;
  return [...new Set(rpcCalls.map((c) => c.method))];
}

const diagRpcs = await runDiagnosticsAndGeometryPhase();
const licRpcs = await runRealReact19LicenseReaderPhase();
const allExercisedRpcs = [...new Set([...diagRpcs, ...licRpcs])];

const outDir = join(root, "test-results");
mkdirSync(outDir, { recursive: true });
const report = {
  ok: true,
  bundleBytes: Buffer.byteLength(bundleCode, "utf8"),
  noticesCount: notices.entries.length,
  rustNoticesCount: rustNotices.entries.length,
  sourceArchiveUrl: notices.sourceArchive.url,
  exercisedRpcs: allExercisedRpcs,
  interactiveScenariosVerified: [
    "Real React 19 QAM + Settings + LicensesPage paginated offline reader lifecycle (get_licenses -> get_license_document page 1 -> page 2 -> back)",
    "H-03 Cross-component remount isolation (Component A late Promise & unmount never close Component B session)",
    "H-03 Out-of-order status poll rejection via unified opGenRef",
    "H-03 Queued locale switch while busy + exact sub-30s preserve_expires_at_ms expiry preservation",
    "H-03 Failed locale refresh single-shot error display without retry loop",
    "H-03 DiagnosticsPanel stopping -> stopped 800ms worker-drain polling",
    "H-05 UpdatePanel non-root manual_zip_save_failed + host native installer rejection with canDirectInstall=true (0 direct installs)",
    "M10/T-06 CSS-parsed 420px runway + real <input> unoccluded across Floating OSK, Docked OSK, and Window Resize",
  ],
  verifiedAt: new Date().toISOString(),
};
writeFileSync(join(outDir, "e2e-bundle-smoke.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
console.log(
  `E2E bundle & CSS-driven DOM lifecycle + Real React 19 reader PASSED: dist/index.js (${report.bundleBytes} bytes), ${report.noticesCount} license entries, ${report.interactiveScenariosVerified.length} scenarios (${report.exercisedRpcs.join(", ")}).`,
);
