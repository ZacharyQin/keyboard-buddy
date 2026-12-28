#!/usr/bin/env node
/**
 * Built-bundle E2E & Interactive Component Lifecycle verification harness for dist/index.js & dist/notices.json.
 * Executes the actual Rollup production bundle inside a stateful React hooks + Decky Loader v2 runtime
 * and verifies:
 *  1) QAM + Full-Screen Settings route registration & clean teardown
 *  2) H-03 DiagnosticsPanel unmount during in-flight `starting` + late Promise cancellation
 *  3) H-03 DiagnosticsPanel `stopping -> stopped` worker-drain status polling
 *  4) H-03 DiagnosticsPanel queued locale switch while `busy === "export"` + serial convergence preserving bindLocalOnly & TTL
 *  5) H-05 UpdatePanel non-root manual ZIP save failure (`manual_zip_save_failed`) without fake local path claims
 *  6) M10 / T-06 LicensesPage Mirror Rescue expansion + virtual keyboard focus scroll lifting boxRect.bottom strictly above 260px OSK
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import vm from "node:vm";

const root = resolve(import.meta.dirname, "..");
const distIndex = join(root, "dist/index.js");
const distNotices = join(root, "dist/notices.json");

assert.ok(existsSync(distIndex), "dist/index.js is missing — run `pnpm build` before `pnpm test:e2e`");
assert.ok(existsSync(distNotices), "dist/notices.json is missing — run `pnpm build` before `pnpm test:e2e`");

const bundleCode = readFileSync(distIndex, "utf8");
const notices = JSON.parse(readFileSync(distNotices, "utf8"));
assert.ok(Array.isArray(notices.entries) && notices.entries.length >= 3, "notices.json must contain plugin & Rust license entries");
assert.match(
  notices.sourceArchive?.url || "",
  /^https:\/\/github\.com\/ZacharyQin\/keyboard-buddy\/raw\/sources\/keyboard-buddy-.+-sources\.zip$/,
  "notices.json must embed matching sources branch URL",
);
assert.doesNotMatch(bundleCode, /sourceMappingURL=/);
assert.match(bundleCode, /updaterCardTitle/);
assert.match(bundleCode, /storageCardTitle/);
assert.match(bundleCode, /diagCardTitle/);

function createDeferred() {
  let resolveFn;
  let rejectFn;
  const promise = new Promise((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  return { promise, resolve: resolveFn, reject: rejectFn };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

// --- Stateful React Hooks Reconciler + Simulated Viewport Geometry ---
let nextTimerId = 1;
const activeIntervals = new Map();
const activeTimeouts = new Map();
const winListeners = new Map();
const vvListeners = new Map();
const storageMap = new Map();

// Simulated `.kb-fullpage .kb-content` scroll container & `[data-kb-mirror-rescue="1"]` card geometry:
// Viewport: 800x500, top bar = 48px -> scroller viewport y in [48, 500].
// Docked SteamOS Virtual Keyboard height = 260px -> keyboardTop = 240px (unoccluded visible y in [48, 240]).
const fakeScroller = {
  scrollTop: 0,
  baseContentHeight: 820,
  clientHeight: 452,
  classes: new Set(["kb-content"]),
  classList: {
    add(c) {
      fakeScroller.classes.add(c);
    },
    remove(c) {
      fakeScroller.classes.delete(c);
    },
    contains(c) {
      return fakeScroller.classes.has(c);
    },
  },
  get maxScrollTop() {
    const extraRunway = fakeScroller.classes.has("kb-rescue-kb-lift") ? 340 : 0;
    return Math.max(0, fakeScroller.baseContentHeight + extraRunway - fakeScroller.clientHeight);
  },
  scrollTo(opts) {
    const target = typeof opts === "number" ? opts : Number(opts?.top ?? 0);
    fakeScroller.scrollTop = Math.max(0, Math.min(fakeScroller.maxScrollTop, target));
  },
  addEventListener() {},
  removeEventListener() {},
  contains() { return true; },
  getBoundingClientRect() {
    return { top: 48, bottom: 500, left: 0, right: 800, width: 800, height: 452 };
  },
};

const fakeRescueDomBox = {
  offsetTopInScroller: 620,
  boxHeight: 156,
  closest(sel) {
    return sel === ".kb-content" ? fakeScroller : null;
  },
  getBoundingClientRect() {
    const top = 48 + this.offsetTopInScroller - fakeScroller.scrollTop;
    return {
      top,
      bottom: top + this.boxHeight,
      left: 24,
      right: 776,
      width: 752,
      height: this.boxHeight,
    };
  },
};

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

      // Unmount any component instances no longer present in the rendered tree!
      for (const [id, inst] of Array.from(this.instances.entries())) {
        if (!this.seenPaths.has(id)) {
          this._unmountInstance(inst);
          this.instances.delete(id);
        }
      }

      // Run pending useEffect hooks after commit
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

    // Host / Mock Decky element: attach fakeRescueDomBox when ref is on `[data-kb-mirror-rescue="1"]`
    if (props && props["data-kb-mirror-rescue"] === "1" && props.ref && typeof props.ref === "object") {
      props.ref.current = fakeRescueDomBox;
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
  totalBytes: 1024,
  reclaimableBytes: 0,
  compiledSwipeCacheBytes: 0,
  categories: [],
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
  location: { search: "?language=schinese" },
  navigator: { language: "zh-CN", languages: ["zh-CN"] },
  localStorage: mockLocalStorage,
  visualViewport: {
    height: 500,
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
    head: { appendChild: () => {} },
    body: { appendChild: () => {} },
    getElementById: () => null,
    querySelector: (sel) => (sel === ".kb-fullpage .kb-content" ? fakeScroller : null),
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, setAttribute: () => {}, remove: () => {} }),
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

// Tree inspection helpers
function extractText(node) {
  if (node === null || node === undefined) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (typeof node === "object" && node.props) return extractText(node.props.children);
  return "";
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
    (n) => (typeof n.props?.onClick === "function" || n.props?.role === "button") && (extractText(n).includes(snippet) || String(n.props?.["aria-label"] || "").includes(snippet)),
  );
  return btns[btns.length - 1] || null;
}

// --- Run Interactive Real-Component Behavioral & Occlusion Tests (T-06) ---
async function runInteractiveComponentVerification() {
  // Render QAM smoke first
  if (typeof plugin.content.type === "function") {
    const qamTree = harness.renderRoot(plugin.content.type, plugin.content.props || {});
    assert.ok(qamTree, "QuickPanel component rendered cleanly");
    harness.unmountRoot();
  }

  // Mount Full-Screen ManagerPage route
  const RouteWrapper = registeredRoutes[0].comp;
  let tree = harness.renderRoot(RouteWrapper, {});
  await flushMicrotasks();
  tree = harness.rerender();

  // Navigate to "维护与许可" / Licenses & Maintenance tab
  const navLicensesBtn = findButtonByText(tree, "设置") || findButtonByText(tree, "Settings");
  assert.ok(navLicensesBtn, `Expected Maintenance/Licenses nav button in ManagerPage: ${extractText(tree).slice(0, 300)}`);
  navLicensesBtn.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();
  assert.ok(extractText(tree).includes("白名单隐私诊断与手机扫码反馈"), "LicensesPage + DiagnosticsPanel must mount");

  // =========================================================================
  // 1) H-03 + T-06: Unmount while `start_diagnostic_share` is STILL IN FLIGHT (`starting`),
  //    plus late Promise resolution after unmount!
  // =========================================================================
  let stopCalls = 0;
  rpcHandlers.set("stop_diagnostic_share", async () => {
    stopCalls += 1;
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
  const dInFlightStart = createDeferred();
  rpcHandlers.set("start_diagnostic_share", () => dInFlightStart.promise);

  const startQrBtn1 = findButtonByText(tree, "手机扫码取包与反馈");
  assert.ok(startQrBtn1, "QR start button must render");
  startQrBtn1.props.onClick({});
  tree = harness.rerender();
  assert.ok(findButtonByText(tree, "启动中..."), "Button must enter `starting` state while RPC is in flight");

  // Navigate away to Repositories tab BEFORE start_diagnostic_share resolves -> unmounts DiagnosticsPanel!
  const navReposBtn = findButtonByText(tree, "输入引擎") || findButtonByText(tree, "Input Engine");
  assert.ok(navReposBtn, "Repos nav button must exist");
  navReposBtn.props.onClick({});
  tree = harness.rerender();
  await flushMicrotasks();
  assert.equal(stopCalls, 1, "Unmounting DiagnosticsPanel during `starting` MUST immediately call stop_diagnostic_share");

  // Now resolve the late start_diagnostic_share Promise AFTER DiagnosticsPanel unmounted!
  dInFlightStart.resolve({
    ok: true,
    active: true,
    status: "active",
    locale: "zh-cn",
    url: "http://192.168.1.42:39111/kb-diag/late-token",
    port: 39111,
    fileName: "keyboard-buddy-diag-late.json",
    remainingSeconds: 599,
  });
  await flushMicrotasks();
  assert.equal(
    stopCalls,
    2,
    "Late-resolving active share after unmount MUST trigger defensive stop_diagnostic_share without crashing",
  );

  // =========================================================================
  // 2) H-03 + T-06: Queued Locale Switch during `busy === "export"`, preserving
  //    `bindLocalOnly` & `remainingSeconds`, plus rapid chained locale switch!
  // =========================================================================
  navLicensesBtn.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();

  const startSharePayloads = [];
  rpcHandlers.set("start_diagnostic_share", async (...args) => {
    startSharePayloads.push(args);
    const reqLocale = args[1];
    return {
      ok: true,
      active: true,
      starting: false,
      stopping: false,
      status: "active",
      locale: reqLocale,
      bindLocalOnly: true,
      lanIp: "127.0.0.1",
      url: `http://127.0.0.1:39111/kb-diag/${reqLocale}`,
      port: 39111,
      fileName: "keyboard-buddy-diag-1.json",
      ttlSeconds: args[2] || 600,
      remainingSeconds: 412,
    };
  });

  const startQrBtn2 = findButtonByText(tree, "手机扫码取包与反馈");
  assert.ok(startQrBtn2);
  startQrBtn2.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();
  assert.equal(startSharePayloads.length, 1);
  assert.equal(startSharePayloads[0][1], "zh-cn");
  assert.ok(extractText(tree).includes("http://127.0.0.1:39111/kb-diag/zh-cn"));

  // Start a slow `export_diagnostics` so `busy === "export"`!
  const dExport = createDeferred();
  rpcHandlers.set("export_diagnostics", () => dExport.promise);
  const exportBtn = findButtonByText(tree, "导出诊断包");
  assert.ok(exportBtn);
  exportBtn.props.onClick({});
  tree = harness.rerender();
  assert.ok(findButtonByText(tree, "导出中..."), "DiagnosticsPanel must be busy exporting");

  // Switch locale zh-cn -> en WHILE `busy === "export"` via real LocaleSwitcher button!
  const enBtn = findButtonByText(tree, "EN");
  assert.ok(enBtn, "LocaleSwitcher EN button must exist");
  enBtn.props.onClick({});
  tree = harness.rerender();
  await flushMicrotasks();
  assert.equal(
    startSharePayloads.length,
    1,
    "Locale refresh must wait while `busy === \"export\"` rather than racing",
  );

  // Now hold the upcoming EN refresh in a deferred Promise so we can ALSO test rapid en -> zh-cn chaining!
  const dRefreshEn = createDeferred();
  let refreshCallIdx = 0;
  rpcHandlers.set("start_diagnostic_share", (...args) => {
    startSharePayloads.push(args);
    refreshCallIdx += 1;
    if (refreshCallIdx === 1) return dRefreshEn.promise;
    return Promise.resolve({
      ok: true,
      active: true,
      status: "active",
      locale: args[1],
      bindLocalOnly: args[3],
      url: `http://127.0.0.1:39111/kb-diag/${args[1]}`,
      port: 39111,
      fileName: "keyboard-buddy-diag-2.json",
      ttlSeconds: args[2],
      remainingSeconds: args[2],
    });
  });

  // Finish export -> busy becomes null -> queued EN refresh MUST fire automatically!
  dExport.resolve({ ok: true, fileName: "keyboard-buddy-diag-exp.json", displayPath: "~/Downloads/keyboard-buddy-diag-exp.json" });
  await flushMicrotasks();
  tree = harness.rerender();
  await flushMicrotasks();

  assert.equal(startSharePayloads.length, 2, "Queued locale switch during busy export MUST replay once idle");
  assert.equal(startSharePayloads[1][1], "en", "Replayed share must request locale=en");
  assert.equal(startSharePayloads[1][2], 412, "Replayed share must preserve remainingSeconds (412s)");
  assert.equal(startSharePayloads[1][3], true, "Replayed share must preserve bindLocalOnly=true");

  // While EN refresh is still in flight, user switches back to 中文 (`zh-cn`)!
  const zhBtn = findButtonByText(tree, "中文");
  assert.ok(zhBtn, "LocaleSwitcher 中文 button must exist");
  zhBtn.props.onClick({});
  tree = harness.rerender();

  // Resolve EN refresh -> serial queue MUST immediately dispatch zh-cn refresh!
  dRefreshEn.resolve({
    ok: true,
    active: true,
    status: "active",
    locale: "en",
    bindLocalOnly: true,
    url: "http://127.0.0.1:39111/kb-diag/en",
    port: 39111,
    fileName: "keyboard-buddy-diag-en.json",
    ttlSeconds: 412,
    remainingSeconds: 410,
  });
  await flushMicrotasks();
  tree = harness.rerender();
  await flushMicrotasks();
  tree = harness.rerender();

  assert.equal(startSharePayloads.length, 3, "Chained locale switch during in-flight refresh must serially converge");
  assert.equal(startSharePayloads[2][1], "zh-cn");
  assert.ok(extractText(tree).includes("http://127.0.0.1:39111/kb-diag/zh-cn"));

  // =========================================================================
  // 3) H-03 + T-06: `stopping` UI state & polling until in-flight HTTP workers exit!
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
  assert.ok(stoppingBtn, "UI must display `正在停止分享...` while HTTP worker threads are still draining");
  assert.equal(stoppingBtn.props["aria-disabled"], "true", "Stopping button must remain disabled while draining");
  assert.equal(stoppingBtn.props.onClick, undefined);

  // Poll tick 1: 1 worker still draining -> remains in `stopping`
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
  assert.equal(pollTimers.length, 1, "DiagnosticsPanel must poll at 800ms while stopping");
  pollTimers[0].fn();
  await flushMicrotasks();
  tree = harness.rerender();
  assert.ok(findButtonByText(tree, "正在停止分享..."), "Must remain `stopping` while inFlightConnections === 1");

  // Poll tick 2: 0 workers left -> transitions cleanly to `stopped`!
  const pollTimers2 = Array.from(activeIntervals.values()).filter((it) => it.ms === 800);
  pollTimers2[0].fn();
  await flushMicrotasks();
  tree = harness.rerender();
  assert.ok(findButtonByText(tree, "手机扫码取包与反馈"), "Must transition to stopped once all workers exit");
  assert.equal(
    Array.from(activeIntervals.values()).filter((it) => it.ms === 800).length,
    0,
    "800ms stopping poll interval must be cleared once stopped",
  );

  // =========================================================================
  // 4) H-05 + T-06: Real `UpdatePanel` non-root manual ZIP save failure
  //    (NEVER falsely claims saved local ZIP; displays save error + Release URL)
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

  const checkUpdBtn = findButtonByText(tree, "检查更新");
  assert.ok(checkUpdBtn);
  checkUpdBtn.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();

  const dlManualBtn = findButtonByText(tree, "下载已验签 v0.2.0 安装包");
  assert.ok(dlManualBtn, "Non-root UpdatePanel without native installer must show verified ZIP button");
  dlManualBtn.props.onClick({});
  await flushMicrotasks();
  tree = harness.rerender();

  assert.deepEqual(prepareNativeCalls, [[false]], "UpdatePanel must call prepare_native_install(false) without native installer");
  const fullUpdateText = extractText(tree);
  assert.ok(fullUpdateText.includes("EACCES: Downloads directory is not writable"), "Must render real save error");
  assert.ok(fullUpdateText.includes("未能写入本地目录"), "Must render honest save-failed Release guidance");
  assert.ok(fullUpdateText.includes("https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0"));
  assert.equal(fullUpdateText.includes("安装包已保存至"), false, "Must NEVER falsely claim ZIP was saved locally");

  // =========================================================================
  // 5) M10 + T-06: Real `LicensesPage` Mirror Rescue Virtual Keyboard Occlusion Test
  // =========================================================================
  fakeScroller.scrollTop = 0;
  const keyboardTopY = 240; // 500px screen height - 260px docked SteamOS Virtual Keyboard
  const beforeRect = fakeRescueDomBox.getBoundingClientRect();
  assert.ok(
    beforeRect.bottom > keyboardTopY,
    `Precondition: before scroll lift, rescue box bottom (${beforeRect.bottom}) is occluded below keyboardTop (${keyboardTopY})`,
  );

  const rescueToggleBtn = findButtonByText(tree, "网络下载救援设置") || findButtonByText(tree, "Download Proxy Rescue");
  assert.ok(rescueToggleBtn, "Mirror Rescue toggle button must exist on LicensesPage");
  rescueToggleBtn.props.onClick({});
  tree = harness.rerender();

  assert.equal(
    fakeScroller.classList.contains("kb-rescue-kb-lift"),
    true,
    "Expanding Mirror Rescue must attach 340px bottom runway class .kb-rescue-kb-lift",
  );

  const rescueWrapper = findNodes(tree, (n) => n.props?.["data-kb-mirror-rescue"] === "1")[0];
  assert.ok(rescueWrapper, "Mounted [data-kb-mirror-rescue='1'] box must exist");

  // Simulate focusing the HTTPS input field & SteamOS OSK resizing visualViewport to 240px!
  if (typeof rescueWrapper.props.onFocusCapture === "function") {
    rescueWrapper.props.onFocusCapture({});
  }
  mockWindow.visualViewport.height = keyboardTopY;
  fireListeners(vvListeners, "resize");

  // Flush scheduled 120ms & 360ms OSK animation lift timers
  for (const timer of Array.from(activeTimeouts.values())) {
    timer.fn();
  }

  const afterRect = fakeRescueDomBox.getBoundingClientRect();
  assert.equal(fakeScroller.scrollTop, 602, "Scroller must lift Mirror Rescue box to 18px top margin");
  assert.ok(
    afterRect.top >= 48 && afterRect.bottom <= keyboardTopY,
    `Mirror Rescue box [${afterRect.top}, ${afterRect.bottom}] MUST sit completely inside visible viewport [48, ${keyboardTopY}] above the 260px virtual keyboard!`,
  );

  // Collapse Mirror Rescue -> runway class & listeners cleaned up
  const rescueHideBtn = findButtonByText(tree, "收起网络救援设置") || findButtonByText(tree, "Hide Proxy Rescue");
  rescueHideBtn.props.onClick({});
  tree = harness.rerender();
  assert.equal(fakeScroller.classList.contains("kb-rescue-kb-lift"), false);

  harness.unmountRoot();
}

await runInteractiveComponentVerification();

plugin.onDismount();
assert.equal(registeredRoutes.length, 0, "onDismount() must cleanly unregister full-screen Settings route");

const outDir = join(root, "test-results");
mkdirSync(outDir, { recursive: true });
const report = {
  ok: true,
  bundleBytes: Buffer.byteLength(bundleCode, "utf8"),
  noticesCount: notices.entries.length,
  sourceArchiveUrl: notices.sourceArchive.url,
  interactiveScenariosVerified: [
    "DiagnosticsPanel unmount during starting + late Promise defense",
    "DiagnosticsPanel queued locale switch while busy + chained convergence preserving bindLocalOnly & TTL",
    "DiagnosticsPanel stopping -> stopped worker-drain polling",
    "UpdatePanel non-root manual_zip_save_failed honest error & Release fallback",
    "LicensesPage Mirror Rescue focus scroll above 260px virtual keyboard (boxRect.bottom=222 <= keyboardTop=240)",
  ],
  verifiedAt: new Date().toISOString(),
};
writeFileSync(join(outDir, "e2e-bundle-smoke.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
console.log(
  `E2E bundle & interactive lifecycle tests PASSED: dist/index.js (${report.bundleBytes} bytes), ${report.interactiveScenariosVerified.length} interactive lifecycle/occlusion scenarios verified.`,
);
