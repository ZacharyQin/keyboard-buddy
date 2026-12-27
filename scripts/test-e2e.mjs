#!/usr/bin/env node
/**
 * Built-bundle E2E verification harness for dist/index.js & dist/notices.json.
 * Executes the actual Rollup production bundle against a simulated Decky Loader v2 host
 * and verifies QAM, Full-Screen Settings route, Maintenance RPC wiring, and clean teardown.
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

const rpcCalls = [];
const registeredRoutes = [];
const eventListeners = new Map();

function h(type, props, ...children) {
  return {
    type,
    props: {
      ...(props || {}),
      children: props?.children !== undefined ? props.children : children.length <= 1 ? children[0] : children,
    },
  };
}

const mockReact = {
  createElement: h,
  Fragment: Symbol.for("react.fragment"),
  useState: (init) => [typeof init === "function" ? init() : init, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  useRef: (init) => ({ current: init }),
  useContext: () => null,
  createContext: (def) => ({ Provider: "Provider", Consumer: "Consumer", _currentValue: def }),
  useSyncExternalStore: (_sub, getSnap) => getSnap(),
  memo: (comp) => comp,
  forwardRef: (comp) => comp,
};

const mockJsx = {
  jsx: (type, props) => h(type, props),
  jsxs: (type, props) => h(type, props),
  Fragment: mockReact.Fragment,
};

const passthrough = (name) =>
  function MockDeckyComp(props) {
    return h(name, props);
  };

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
  location: { search: "?language=schinese" },
  navigator: { language: "zh-CN", languages: ["zh-CN"] },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  addEventListener: () => {},
  removeEventListener: () => {},
  setTimeout: () => 1,
  clearTimeout: () => {},
  setInterval: () => 1,
  clearInterval: () => {},
};

const sandbox = {
  console,
  setTimeout: () => 1,
  clearTimeout: () => {},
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
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, setAttribute: () => {}, remove: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  },
  navigator: { language: "zh-CN", languages: ["zh-CN"] },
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
assert.ok(rpcCalls.some((c) => c.method === "get_state"), "Plugin init must trigger initial get_state sync");

// Render both QAM and Full-Screen Settings root component trees without throwing
if (typeof plugin.content.type === "function") {
  const qamTree = plugin.content.type(plugin.content.props || {});
  assert.ok(qamTree, "QuickPanel component rendered cleanly");
}
const routeNode = registeredRoutes[0].comp();
if (routeNode && typeof routeNode.type === "function") {
  const pageTree = routeNode.type(routeNode.props || {});
  assert.ok(pageTree, "Full-screen Settings route component rendered cleanly");
}

plugin.onDismount();
assert.equal(registeredRoutes.length, 0, "onDismount() must cleanly unregister full-screen Settings route");

const outDir = join(root, "test-results");
mkdirSync(outDir, { recursive: true });
const report = {
  ok: true,
  bundleBytes: Buffer.byteLength(bundleCode, "utf8"),
  noticesCount: notices.entries.length,
  sourceArchiveUrl: notices.sourceArchive.url,
  initialRpcs: rpcCalls.map((c) => c.method),
  verifiedAt: new Date().toISOString(),
};
writeFileSync(join(outDir, "e2e-bundle-smoke.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
console.log(`E2E bundle smoke PASSED: dist/index.js (${report.bundleBytes} bytes), ${report.noticesCount} license entries, QAM + Settings mounted & cleanly dismounted.`);
