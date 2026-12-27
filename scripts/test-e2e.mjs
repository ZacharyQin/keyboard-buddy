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

const outDir = join(root, "test-results");
mkdirSync(outDir, { recursive: true });
const report = {
  ok: true,
  bundleBytes: Buffer.byteLength(bundleCode, "utf8"),
  noticesCount: notices.entries.length,
  rustNoticesCount: rustNotices.entries.length,
  sourceArchiveUrl: notices.sourceArchive.url,
  exercisedRpcs: [...new Set(rpcCalls.map((c) => c.method))],
  verifiedAt: new Date().toISOString(),
};
writeFileSync(join(outDir, "e2e-bundle-smoke.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
console.log(
  `E2E bundle smoke PASSED: dist/index.js (${report.bundleBytes} bytes), ${report.noticesCount} license entries, real React 19 QAM + Settings + LicensesPage reader exercised (${report.exercisedRpcs.join(", ")}).`,
);
