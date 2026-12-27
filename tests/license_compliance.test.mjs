import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import esbuild from "esbuild";
import React, { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  buildNoticesFromModules,
  isRecognizedLicenseExpression,
  normalizeSourceUrl,
  packageEntryFromDir,
} from "../scripts/license-notices.mjs";
import { kbCoreStyles } from "../src/styles/index.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requireCjs = createRequire(import.meta.url);

const VALID_MIT_TEXT = `MIT License

Copyright (c) 2026 Test Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software.`;

const VALID_APACHE_TEXT = `Apache License, Version 2.0, January 2004
http://www.apache.org/licenses/
Copyright 2026 Second Version Authors
Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.`;

function installMiniDom() {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  class HTMLIFrameElement {}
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
  const doc = {
    nodeType: 9,
    defaultView: globalThis,
    activeElement: null,
    createElement(tag) {
      return new MiniElement(tag, doc);
    },
    createElementNS(_ns, tag) {
      return new MiniElement(tag, doc);
    },
    createTextNode(t) {
      return new MiniText(t, doc);
    },
    createComment(t) {
      const n = new MiniText(t, doc);
      n.nodeType = 8;
      return n;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.HTMLIFrameElement = HTMLIFrameElement;
  doc.documentElement = new MiniElement("html", doc);
  doc.body = new MiniElement("body", doc);
  doc.documentElement.appendChild(doc.body);
  globalThis.window = globalThis;
  globalThis.document = doc;
  Object.defineProperty(globalThis, "navigator", {
    value: { language: "en-US", languages: ["en-US"], userAgent: "node" },
    configurable: true,
  });
  Object.defineProperty(globalThis, "location", {
    value: { search: "?language=english" },
    configurable: true,
  });
  return doc;
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("H-A01: strict SPDX recursive-descent grammar rejects malformed expressions, non-exceptions, and unknown LicenseRef", () => {
  // Valid SPDX expressions
  assert.equal(isRecognizedLicenseExpression("MIT"), true);
  assert.equal(isRecognizedLicenseExpression("Apache-2.0 OR MIT AND AFL-2.1"), true);
  assert.equal(isRecognizedLicenseExpression("(Apache-2.0 OR MIT) AND Unicode-3.0 AND BSD-2-Clause"), true);
  assert.equal(
    isRecognizedLicenseExpression(
      "BSD-3-Clause AND LGPL-3.0-only AND Apache-2.0 AND MIT AND BSL-1.0 AND (BSD-2-Clause OR LGPL-2.1-or-later)",
    ),
    true,
  );
  assert.equal(isRecognizedLicenseExpression("GPL-2.0-only WITH Classpath-exception-2.0"), true);
  assert.equal(
    isRecognizedLicenseExpression("LicenseRef-FunASR-Model-1.1 AND Apache-2.0", {
      allowedLicenseRefs: ["LicenseRef-FunASR-Model-1.1"],
    }),
    true,
  );

  // Invalid / bypass attempts highlighted by Astra H-A01
  for (const invalidExpr of [
    "",
    "   ",
    "UNLICENSED",
    "UNKNOWN",
    "SEE LICENSE IN LICENSE.md",
    "Proprietary",
    "MIT OR",
    "OR MIT",
    "AND MIT",
    "MIT AND",
    "MIT Apache-2.0",
    "(MIT",
    "MIT)",
    "()",
    "(MIT OR )",
    "MIT WITH MIT",
    "MIT WITH Apache-2.0",
    "MIT WITH",
    "LicenseRef-Unknown-Proprietary",
    "LicenseRef-FunASR-Model-1.1", // not in default empty allowedLicenseRefs
    "Apache-2.0 OR MIT; Unicode-3.0; BSD-2-Clause", // semicolons are invalid SPDX syntax
  ]) {
    assert.equal(
      isRecognizedLicenseExpression(invalidExpr),
      false,
      `Expected SPDX parser to reject: ${JSON.stringify(invalidExpr)}`,
    );
  }
});

test("H-A01: buildNoticesFromModules rejects NOTICE-only packages, multi-version unlicensed masking, short stubs, and unattributable modules", () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "kb-lic-ha01-"));
  try {
    // Prepare minimal project fixture pointing host @decky/ui, react, licenses, and hanzi_pinyin_base.tsv to repo
    const proj = path.join(tmpBase, "proj");
    fs.mkdirSync(path.join(proj, "node_modules/@decky"), { recursive: true });
    fs.mkdirSync(path.join(proj, "config/dicts"), { recursive: true });
    fs.symlinkSync(path.join(rootDir, "licenses"), path.join(proj, "licenses"));
    fs.symlinkSync(path.join(rootDir, "LICENSE"), path.join(proj, "LICENSE"));
    fs.symlinkSync(
      path.join(rootDir, "config/dicts/hanzi_pinyin_base.tsv"),
      path.join(proj, "config/dicts/hanzi_pinyin_base.tsv"),
    );
    fs.symlinkSync(path.join(rootDir, "node_modules/@decky/ui"), path.join(proj, "node_modules/@decky/ui"));
    fs.symlinkSync(path.join(rootDir, "node_modules/react"), path.join(proj, "node_modules/react"));
    fs.writeFileSync(
      path.join(proj, "package.json"),
      JSON.stringify({ name: "keyboard-buddy", version: "0.1.0", license: "BSD-3-Clause" }),
    );

    // 1. Package with ONLY NOTICE (and copyright + author) but NO primary LICENSE/COPYING -> MUST THROW
    const noticeOnlyDir = path.join(proj, "node_modules/pkg-notice-only");
    fs.mkdirSync(noticeOnlyDir, { recursive: true });
    fs.writeFileSync(
      path.join(noticeOnlyDir, "package.json"),
      JSON.stringify({ name: "pkg-notice-only", version: "1.0.0", license: "MIT", author: "Notice Author" }),
    );
    fs.writeFileSync(
      path.join(noticeOnlyDir, "NOTICE"),
      "Copyright (c) 2026 Notice Author\nThis product includes software developed by Notice Author (not a license grant).",
    );
    fs.writeFileSync(path.join(noticeOnlyDir, "index.js"), "export const x = 1;\n");
    assert.throws(
      () => packageEntryFromDir(noticeOnlyDir, "bundled", false, { baseRoot: proj }),
      /missing a primary LICENSE\/COPYING grant document/,
    );
    assert.throws(
      () =>
        buildNoticesFromModules([path.join(noticeOnlyDir, "index.js")], {
          projectRoot: proj,
          requireNativeNotices: false,
        }),
      /missing a primary LICENSE\/COPYING grant document/,
    );

    // 2. Package with stub <80-char LICENSE -> MUST THROW
    const shortLicDir = path.join(proj, "node_modules/pkg-short-lic");
    fs.mkdirSync(shortLicDir, { recursive: true });
    fs.writeFileSync(
      path.join(shortLicDir, "package.json"),
      JSON.stringify({ name: "pkg-short-lic", version: "1.0.0", license: "MIT", author: "Short" }),
    );
    fs.writeFileSync(path.join(shortLicDir, "LICENSE"), "Copyright (c) 2026 Short. MIT.");
    fs.writeFileSync(path.join(shortLicDir, "index.js"), "export const y = 2;\n");
    assert.throws(
      () =>
        buildNoticesFromModules([path.join(shortLicDir, "index.js")], {
          projectRoot: proj,
          requireNativeNotices: false,
        }),
      /too short/,
    );

    // 3. Same-name dual-version where v1 lacks LICENSE and v2 is valid MIT -> v2 MUST NOT overwrite/mask v1!
    const dupV1Bad = path.join(proj, "node_modules/nested-a/node_modules/dup-lib");
    const dupV2Good = path.join(proj, "node_modules/nested-b/node_modules/dup-lib");
    fs.mkdirSync(dupV1Bad, { recursive: true });
    fs.mkdirSync(dupV2Good, { recursive: true });
    fs.writeFileSync(
      path.join(dupV1Bad, "package.json"),
      JSON.stringify({ name: "dup-lib", version: "1.0.0", license: "MIT", author: "Author1" }),
    );
    fs.writeFileSync(path.join(dupV1Bad, "index.js"), "export const v = 1;\n");
    fs.writeFileSync(
      path.join(dupV2Good, "package.json"),
      JSON.stringify({ name: "dup-lib", version: "2.0.0", license: "MIT", author: "Author2" }),
    );
    fs.writeFileSync(path.join(dupV2Good, "LICENSE"), VALID_MIT_TEXT);
    fs.writeFileSync(path.join(dupV2Good, "index.js"), "export const v = 2;\n");

    assert.throws(
      () =>
        buildNoticesFromModules(
          [path.join(dupV1Bad, "index.js"), path.join(dupV2Good, "index.js")],
          { projectRoot: proj, requireNativeNotices: false },
        ),
      /missing a primary LICENSE\/COPYING grant document/,
    );

    // 4. Same-name dual-version where BOTH v1 (MIT) and v2 (Apache-2.0) are valid -> BOTH must be emitted!
    fs.writeFileSync(path.join(dupV1Bad, "LICENSE"), VALID_MIT_TEXT);
    fs.writeFileSync(
      path.join(dupV2Good, "package.json"),
      JSON.stringify({ name: "dup-lib", version: "2.0.0", license: "Apache-2.0", author: "Author2" }),
    );
    fs.writeFileSync(path.join(dupV2Good, "LICENSE"), VALID_APACHE_TEXT);

    const dualRes = buildNoticesFromModules(
      [path.join(dupV1Bad, "index.js"), path.join(dupV2Good, "index.js")],
      { projectRoot: proj, requireNativeNotices: false },
    );
    const dualIds = new Map(dualRes.payload.entries.map((e) => [e.id, e]));
    assert.equal(dualIds.get("dup-lib@1.0.0")?.license, "MIT");
    assert.equal(dualIds.get("dup-lib@2.0.0")?.license, "Apache-2.0");

    // 5. Unresolvable non-virtual module path -> MUST THROW (never silently skip)
    assert.throws(
      () =>
        buildNoticesFromModules([path.join(proj, "node_modules/ghost-pkg/missing.js")], {
          projectRoot: proj,
          requireNativeNotices: false,
        }),
      /cannot be resolved to an attributed file on disk/,
    );

    // 6. Orphan file outside any package.json -> MUST THROW
    const orphanJs = path.join(tmpBase, "orphan.js");
    fs.writeFileSync(orphanJs, "export default 42;\n");
    assert.throws(
      () =>
        buildNoticesFromModules([orphanJs], {
          projectRoot: proj,
          requireNativeNotices: false,
        }),
      /No package\.json metadata found/,
    );
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test("Unconditional frontend notices graph check (zero conditional skip) & URL normalization", () => {
  assert.equal(
    normalizeSourceUrl("git+ssh://git@github.com:react-icons/react-icons.git"),
    "https://github.com/react-icons/react-icons",
  );
  assert.equal(
    normalizeSourceUrl("git+https://github.com/SteamDeckHomebrew/decky-frontend-lib.git"),
    "https://github.com/SteamDeckHomebrew/decky-frontend-lib",
  );

  // Unconditionally build frontend notices from the actual installed module files (works pre-build & post-build!)
  const realFrontendModules = [
    fs.realpathSync(path.join(rootDir, "node_modules/@decky/api/dist/index.js")),
    fs.realpathSync(path.join(rootDir, "node_modules/effect/dist/index.js")),
    fs.realpathSync(path.join(rootDir, "node_modules/react-icons/fa/index.mjs")),
  ];
  const { payload } = buildNoticesFromModules(realFrontendModules, {
    projectRoot: rootDir,
    requireNativeNotices: false,
  });
  const byId = new Map(payload.entries.map((e) => [e.id, e]));

  assert.equal(byId.has("tslib"), false, "Tree-shaken tslib must be excluded");
  assert.equal(byId.get("@decky/api")?.license, "LGPL-2.1");
  assert.equal(byId.get("font-awesome-5")?.license, "CC-BY-4.0");
  assert.equal(byId.get("font-awesome-5")?.attribution, "Fonticons, Inc.");
  assert.match(byId.get("react-icons")?.attribution || "", /kamijin_fanta/);
  assert.doesNotMatch(byId.get("react-icons")?.attribution || "", /Meta Platforms/);

  const effectEntry = byId.get("effect");
  assert.equal(effectEntry?.attribution, "Copyright (c) 2023 Effectful Technologies Inc");
  assert.ok(effectEntry?.documents.some((d) => d.title === "THIRD_PARTY_NOTICES.md"));

  assert.equal(byId.get("@decky/ui")?.host, true);
  assert.equal(byId.get("@decky/ui")?.license, "LGPL-2.1");
  assert.equal(byId.get("react")?.host, true);
  assert.equal(byId.get("react")?.license, "MIT");
  assert.equal(byId.get("hanzi-pinyin-base")?.license, "CC-BY-SA-4.0");

  for (const entry of payload.entries) {
    assert.equal(isRecognizedLicenseExpression(entry.license), true, `Invalid SPDX on ${entry.id}: ${entry.license}`);
    assert.doesNotMatch(entry.source, /^git\+|git@|\.git$/);
  }
});

async function compileLicensesPageForReactTest(backendMock) {
  const virtualPlugin = {
    name: "kb-test-mocks",
    setup(build) {
      build.onResolve({ filter: /^react$|^react\/jsx-runtime$|^@decky\/ui$/ }, (args) => ({
        path: args.path,
        namespace: "kb-ext",
      }));
      build.onResolve({ filter: /\.\.\/backend$/ }, () => ({
        path: "backend",
        namespace: "kb-ext",
      }));
      build.onResolve({ filter: /\.\/MaintenancePanels$/ }, () => ({
        path: "maintenance",
        namespace: "kb-ext",
      }));
      build.onLoad({ filter: /.*/, namespace: "kb-ext" }, (args) => {
        if (args.path === "react") {
          return { contents: "module.exports = globalThis.__KB_TEST_REACT__;", loader: "js" };
        }
        if (args.path === "react/jsx-runtime") {
          return { contents: "module.exports = globalThis.__KB_TEST_JSX__;", loader: "js" };
        }
        if (args.path === "@decky/ui") {
          return { contents: "module.exports = globalThis.__KB_TEST_DFL__;", loader: "js" };
        }
        if (args.path === "backend") {
          return { contents: "module.exports = globalThis.__KB_TEST_BACKEND__;", loader: "js" };
        }
        if (args.path === "maintenance") {
          return {
            contents: `
              const React = globalThis.__KB_TEST_REACT__;
              exports.UpdatePanel = () => React.createElement("div", null, "UpdatePanel");
              exports.StorageUsagePanel = () => React.createElement("div", null, "StorageUsagePanel");
              exports.DiagnosticsPanel = () => React.createElement("div", null, "DiagnosticsPanel");
            `,
            loader: "js",
          };
        }
        return null;
      });
    },
  };

  const out = await esbuild.build({
    entryPoints: [path.join(rootDir, "src/pages/LicensesPage.tsx")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "browser",
    jsx: "automatic",
    plugins: [virtualPlugin],
  });

  globalThis.__KB_TEST_REACT__ = React;
  globalThis.__KB_TEST_JSX__ = requireCjs("react/jsx-runtime");
  globalThis.__KB_TEST_BACKEND__ = backendMock;
  globalThis.__KB_TEST_DFL__ = {
    NavEntryPositionPreferences: { MAINTAIN_X: 1, MAINTAIN_Y: 2, FIRST: 0 },
    GamepadButton: { OK: 1, CANCEL: 2 },
    showModal: () => ({ Close: () => {} }),
    ModalRoot: ({ children }) => React.createElement("div", null, children),
    TextField: (props) => React.createElement("input", { value: props.value || "" }),
    Focusable: (props) =>
      React.createElement(
        "div",
        {
          className: props.className,
          role: props.role,
          "aria-label": props["aria-label"],
          "aria-disabled": props["aria-disabled"],
          ref: (el) => {
            if (el) {
              el.__kbClick = props.onActivate || props.onClick || null;
            }
          },
        },
        props.children,
      ),
  };

  const mod = { exports: {} };
  const fn = new Function("exports", "require", "module", out.outputFiles[0].text);
  fn(mod.exports, requireCjs, mod);
  return mod.exports;
}

test("B-A02 & H-A03: Real React 19 lifecycle & concurrency test proves first load, failure retry, collapse/reopen, out-of-order subdoc races, asset uninstall, and same-branch reinstall", async () => {
  assert.equal(kbCoreStyles.length, 52162);
  const doc = installMiniDom();

  // 0. Harness self-verification: confirm this exact React 19 harness catches the B-A02 self-cancelling effect anti-pattern!
  {
    const d = createDeferred();
    function BuggySelfCancel({ open }) {
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(false);
      useEffect(() => {
        if (!open || data || loading) return;
        let cancelled = false;
        setLoading(true);
        void d.promise.then((v) => {
          if (!cancelled) setData(v);
        }).finally(() => {
          if (!cancelled) setLoading(false);
        });
        return () => {
          cancelled = true;
        };
      }, [open, data, loading]);
      return React.createElement("div", null, loading && !data ? "STUCK_LOADING" : data || "IDLE");
    }
    const c0 = doc.createElement("div");
    doc.body.appendChild(c0);
    const r0 = createRoot(c0);
    await act(async () => {
      r0.render(React.createElement(BuggySelfCancel, { open: true }));
    });
    await act(async () => {
      d.resolve("RESOLVED_PAYLOAD");
      await d.promise;
    });
    // Because `loading` was in deps, setLoading(true) triggered cleanup (`cancelled = true`), freezing in STUCK_LOADING!
    assert.equal(c0.textContent, "STUCK_LOADING", "React 19 harness must genuinely execute useEffect cleanups");
    await act(async () => {
      r0.unmount();
    });
  }

  // 1. Mount real compiled LicensesPage in React 19 with controllable deferred RPCs
  const catalogQueue = [];
  const docQueue = [];
  const backendMock = {
    getLicenses: () => {
      const d = createDeferred();
      catalogQueue.push(d);
      return d.promise;
    },
    getLicenseDocument: (docId, offset, limit) => {
      const d = createDeferred();
      docQueue.push({ docId, offset, limit, ...d });
      return d.promise;
    },
    setMirrorPrefix: async () => {},
  };

  const { LicensesPage, computeInstalledAssetsSignature } = await compileLicensesPageForReactTest(backendMock);

  // Verify signature sensitivity to same-branch reinstall (versionRef unchanged, installedAt updated)
  const sig1 = computeInstalledAssetsSignature({
    repositories: [{ id: "rime-ice", installed: true, versionRef: "main", installedAt: 1700001000 }],
  });
  const sig2 = computeInstalledAssetsSignature({
    repositories: [{ id: "rime-ice", installed: true, versionRef: "main", installedAt: 1700002000 }],
  });
  assert.notEqual(sig1, sig2, "Same-branch reinstall with new installedAt must change installedAssetsSignature");

  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container);

  const findButton = (needle) => {
    const btns = container.findAll(
      (el) =>
        typeof el.__kbClick === "function" &&
        el.getAttribute("aria-disabled") !== "true" &&
        (el.textContent.includes(needle) || (el.getAttribute("aria-label") || "").includes(needle)),
    );
    assert.ok(btns.length > 0, `Clickable button containing "${needle}" not found in: ${container.textContent}`);
    return btns[0];
  };

  const baseState = {
    runtime: { installed: true, version: "librime-1.19.0-r1", installedSha256: "abc1" },
    bundles: [{ id: "voice-zh-offline", installed: true, version: "2026.05.2", installedSha256: "def2" }],
    repositories: [{ id: "rime-ice", installed: true, versionRef: "main", installedAt: 1700001000 }],
  };

  const sampleCatalog = {
    pluginNotices: [
      {
        id: "rust:libdbus-sys:0.2.7",
        docId: "notice:rust:libdbus-sys:0.2.7",
        name: "libdbus-sys",
        version: "0.2.7",
        group: "bundled",
        host: false,
        license: "Apache-2.0 OR MIT AND AFL-2.1",
        source: "https://crates.io/crates/libdbus-sys/0.2.7",
        attribution: "Copyright (C) 2002 Red Hat, Inc.",
        excerpt: "Academic Free License...",
        totalChars: 70000,
        documents: [
          { docId: "notice:rust:libdbus-sys:0.2.7:0", title: "LICENSE-MIT", totalChars: 1050 },
          { docId: "notice:rust:libdbus-sys:0.2.7:1", title: "AFL-2.1", totalChars: 68950 },
        ],
      },
    ],
    optionalAssets: [
      {
        id: "voice-zh-offline",
        kind: "bundle",
        name: "Offline Speech",
        version: "2026.05.2",
        license: "LicenseRef-FunASR-Model-1.1 AND Apache-2.0 AND MIT AND BSD-3-Clause",
        source: "https://huggingface.co/ASLP-lab/WSChuan-ASR/tree/main/Paraformer-large-Chuan",
        installed: true,
      },
    ],
    sourceArchive: {
      name: "keyboard-buddy-0.1.0-sources.zip",
      url: "https://github.com/ZacharyQin/keyboard-buddy/raw/sources/keyboard-buddy-0.1.0-sources.zip",
    },
    repositories: [
      {
        id: "rime-ice",
        name: "Rime Ice",
        license: "GPL-3.0",
        url: "https://github.com/iDvel/rime-ice",
        installed: true,
        documents: [{ docId: "repo:rime-ice:Credits.md", name: "Credits.md", excerpt: "Credits", totalChars: 500 }],
      },
    ],
    runtimeFiles: [
      {
        docId: "runtime:libboost1.83-copyright.txt",
        name: "libboost1.83-copyright.txt",
        excerpt: "Boost Software License",
        totalChars: 80000,
      },
    ],
  };

  await act(async () => {
    root.render(React.createElement(LicensesPage, { state: baseState }));
  });
  assert.equal(catalogQueue.length, 0, "Collapsed LicensesPage must not fire getLicenses eagerly");

  // Step A: Expand -> First request fails -> Must show error & Retry button without infinite retry loop!
  await act(async () => {
    findButton("View Open-Source Licenses").__kbClick();
  });
  assert.equal(catalogQueue.length, 1);
  assert.match(container.textContent, /Loading offline license catalog/);

  await act(async () => {
    catalogQueue[0].reject(new Error("Simulated daemon failure"));
    try {
      await catalogQueue[0].promise;
    } catch {}
  });
  assert.equal(catalogQueue.length, 1, "Failed getLicenses must not auto-loop infinitely");
  assert.match(container.textContent, /Simulated daemon failure/);

  // Step B: Click Retry -> Request #2 starts; collapse while in-flight -> stale response ignored; re-open -> Request #3 succeeds!
  await act(async () => {
    findButton("Retry").__kbClick();
  });
  assert.equal(catalogQueue.length, 2);

  await act(async () => {
    findButton("Hide Open-Source Licenses").__kbClick();
  });
  await act(async () => {
    catalogQueue[1].resolve(sampleCatalog);
    await catalogQueue[1].promise;
  });

  await act(async () => {
    findButton("View Open-Source Licenses").__kbClick();
  });
  assert.equal(catalogQueue.length, 3, "Re-opening after cancelled in-flight request must trigger fresh getLicenses");

  await act(async () => {
    catalogQueue[2].resolve(sampleCatalog);
    await catalogQueue[2].promise;
  });
  assert.doesNotMatch(container.textContent, /Loading offline license catalog/);
  assert.match(container.textContent, /libdbus-sys 0.2.7/);
  assert.match(container.textContent, /ASLP-lab\/WSChuan-ASR/);

  // Step C: H-A03 Out-of-order document slice race:
  // Open combined doc (Req A, slow), switch to AFL-2.1 sub-doc (Req B, fast). B resolves first, A resolves late.
  await act(async () => {
    findButton("Read details").__kbClick();
  });
  assert.equal(docQueue.length, 1);
  assert.equal(docQueue[0].docId, "notice:rust:libdbus-sys:0.2.7");

  await act(async () => {
    findButton("AFL-2.1").__kbClick();
  });
  assert.equal(docQueue.length, 2);
  assert.equal(docQueue[1].docId, "notice:rust:libdbus-sys:0.2.7:1");

  await act(async () => {
    docQueue[1].resolve({
      docId: "notice:rust:libdbus-sys:0.2.7:1",
      title: "libdbus-sys — AFL-2.1",
      content: "AFL_PAGE_1_CONTENT",
      offset: 0,
      limit: 32768,
      nextOffset: 32768,
      totalChars: 68950,
      hasMore: true,
    });
    await docQueue[1].promise;
  });
  assert.match(container.textContent, /AFL_PAGE_1_CONTENT/);

  // Now resolve stale Req A late -> MUST NOT overwrite AFL_PAGE_1_CONTENT!
  await act(async () => {
    docQueue[0].resolve({
      docId: "notice:rust:libdbus-sys:0.2.7",
      title: "libdbus-sys (combined)",
      content: "STALE_COMBINED_CONTENT_MUST_BE_IGNORED",
      offset: 0,
      limit: 32768,
      nextOffset: 32768,
      totalChars: 70000,
      hasMore: true,
    });
    await docQueue[0].promise;
  });
  assert.match(container.textContent, /AFL_PAGE_1_CONTENT/);
  assert.doesNotMatch(container.textContent, /STALE_COMBINED_CONTENT_MUST_BE_IGNORED/);

  // Step D: Pagination (Next Page -> Page 2 -> Back to license list while Req is in-flight)
  await act(async () => {
    findButton("Next Page").__kbClick();
  });
  assert.equal(docQueue.length, 3);
  assert.equal(docQueue[2].offset, 32768);
  await act(async () => {
    docQueue[2].resolve({
      docId: "notice:rust:libdbus-sys:0.2.7:1",
      title: "libdbus-sys — AFL-2.1",
      content: "AFL_PAGE_2_CONTENT",
      offset: 32768,
      limit: 32768,
      nextOffset: 65536,
      totalChars: 68950,
      hasMore: true,
    });
    await docQueue[2].promise;
  });
  assert.match(container.textContent, /AFL_PAGE_2_CONTENT/);
  assert.match(container.textContent, /Page 2 \/ 3/);

  // Trigger Previous Page, then click Back to license list BEFORE Previous Page resolves
  await act(async () => {
    findButton("Previous Page").__kbClick();
  });
  assert.equal(docQueue.length, 4);
  await act(async () => {
    findButton("Back to license list").__kbClick();
  });
  await act(async () => {
    docQueue[3].resolve({
      docId: "notice:rust:libdbus-sys:0.2.7:1",
      title: "libdbus-sys — AFL-2.1",
      content: "LATE_AFTER_BACK_MUST_NOT_REOPEN_READER",
      offset: 0,
      limit: 32768,
      nextOffset: 32768,
      totalChars: 68950,
      hasMore: true,
    });
    await docQueue[3].promise;
  });
  assert.doesNotMatch(container.textContent, /LATE_AFTER_BACK_MUST_NOT_REOPEN_READER/);
  assert.match(container.textContent, /libdbus-sys 0.2.7/);

  // Step E: Open runtime Boost doc, then simulate uninstalling runtime while reading -> reader closes & catalog reloads!
  const runtimeReadBtns = container.findAll(
    (el) => typeof el.__kbClick === "function" && el.textContent.trim() === "Read details",
  );
  await act(async () => {
    runtimeReadBtns[runtimeReadBtns.length - 1].__kbClick();
  });
  assert.equal(docQueue.length, 5);
  assert.equal(docQueue[4].docId, "runtime:libboost1.83-copyright.txt");

  const uninstalledState = {
    ...baseState,
    runtime: { installed: false, version: "librime-1.19.0-r1", installedSha256: "" },
  };
  await act(async () => {
    root.render(React.createElement(LicensesPage, { state: uninstalledState }));
  });
  assert.equal(catalogQueue.length, 4, "Uninstalling runtime while reading must invalidate reader and refetch catalog");
  await act(async () => {
    docQueue[4].resolve({
      docId: "runtime:libboost1.83-copyright.txt",
      title: "libboost1.83-copyright.txt",
      content: "STALE_BOOST_AFTER_UNINSTALL",
      offset: 0,
      limit: 32768,
      nextOffset: 32768,
      totalChars: 80000,
      hasMore: true,
    });
    await docQueue[4].promise;
    catalogQueue[3].resolve({ ...sampleCatalog, runtimeFiles: [] });
    await catalogQueue[3].promise;
  });
  assert.doesNotMatch(container.textContent, /STALE_BOOST_AFTER_UNINSTALL/);

  // Step F: Same-branch repo reinstall (`versionRef: "main"` unchanged, `installedAt` updated) triggers catalog refresh!
  const reinstalledSameBranchState = {
    ...uninstalledState,
    repositories: [{ id: "rime-ice", installed: true, versionRef: "main", installedAt: 1700009999 }],
  };
  await act(async () => {
    root.render(React.createElement(LicensesPage, { state: reinstalledSameBranchState }));
  });
  assert.equal(catalogQueue.length, 5, "Same-branch reinstall must invalidate catalog cache via installedAt");
  await act(async () => {
    catalogQueue[4].resolve({ ...sampleCatalog, runtimeFiles: [] });
    await catalogQueue[4].promise;
  });

  await act(async () => {
    root.unmount();
  });
});
