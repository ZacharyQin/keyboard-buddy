import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import esbuild from "esbuild";
import React, { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { rollup } from "rollup";

import licenseNoticesPlugin, {
  buildNoticesFromModules,
  isRecognizedLicenseExpression,
  normalizeSourceUrl,
  packageEntryFromDir,
  verifySubstantiveLicenseDocuments,
} from "../scripts/license-notices.mjs";
import { kbCoreStyles } from "../src/styles/index.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const requireCjs = createRequire(import.meta.url);

// Full verbatim audited MIT and Apache-2.0 texts (never truncated stubs!)
const FULL_MIT_TEXT_A = fs
  .readFileSync(path.join(rootDir, "licenses/React-MIT.txt"), "utf8")
  .replace("Meta Platforms, Inc. and affiliates.", "Alpha Contributors");
const FULL_MIT_TEXT_B = fs
  .readFileSync(path.join(rootDir, "licenses/React-MIT.txt"), "utf8")
  .replace("Meta Platforms, Inc. and affiliates.", "Beta Fork Contributors");
const FULL_APACHE_2_TEXT = `                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   Copyright 2026 Second Version Authors
`;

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

test("H-A01 & H2-A03: strict SPDX recursive-descent grammar and substantive clause verification", () => {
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
    "LicenseRef-FunASR-Model-1.1",
    "Apache-2.0 OR MIT; Unicode-3.0; BSD-2-Clause",
  ]) {
    assert.equal(
      isRecognizedLicenseExpression(invalidExpr),
      false,
      `Expected SPDX parser to reject: ${JSON.stringify(invalidExpr)}`,
    );
  }

  // H2-A03: Substantive clause checks MUST reject truncated MIT/Apache headers or 1000-char arbitrary prose!
  assert.equal(verifySubstantiveLicenseDocuments("MIT", [{ title: "LICENSE", text: FULL_MIT_TEXT_A }]).ok, true);
  assert.equal(
    verifySubstantiveLicenseDocuments("Apache-2.0", [{ title: "LICENSE", text: FULL_APACHE_2_TEXT }]).ok,
    true,
  );
  const truncatedMitGrantOnly = `MIT License\n\nCopyright (c) 2026 Stub\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction.`;
  assert.equal(
    verifySubstantiveLicenseDocuments("MIT", [{ title: "LICENSE", text: truncatedMitGrantOnly }]).ok,
    false,
    "Truncated MIT lacking retention condition & AS-IS disclaimer must be rejected",
  );
  const apacheBoilerplateNotice = `Apache License, Version 2.0, January 2004\nCopyright 2026 Stub\nLicensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License.`;
  assert.equal(
    verifySubstantiveLicenseDocuments("Apache-2.0", [{ title: "LICENSE", text: apacheBoilerplateNotice }]).ok,
    false,
    "Short Apache-2.0 header boilerplate lacking full terms must be rejected",
  );
  assert.equal(
    verifySubstantiveLicenseDocuments("MIT", [{ title: "LICENSE", text: "Arbitrary non-license prose. ".repeat(60) }])
      .ok,
    false,
  );
  // Mismatched declaration (declares BSD-3-Clause, provides MIT text) -> MUST fail!
  assert.equal(
    verifySubstantiveLicenseDocuments("BSD-3-Clause", [{ title: "LICENSE", text: FULL_MIT_TEXT_A }]).ok,
    false,
  );
});

test("H2-A03: buildNoticesFromModules enforces substantive texts, virtual module allowlist, node_modules boundary stop, and distinct IDs on same-name same-version differing materials -> Python offline catalog roundtrip", () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "kb-lic-h2a03-"));
  try {
    const proj = path.join(tmpBase, "proj");
    fs.mkdirSync(path.join(proj, "node_modules/@decky"), { recursive: true });
    fs.mkdirSync(path.join(proj, "config/dicts"), { recursive: true });
    fs.mkdirSync(path.join(proj, "dist"), { recursive: true });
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

    // 1. Package with ONLY NOTICE -> MUST THROW
    const noticeOnlyDir = path.join(proj, "node_modules/pkg-notice-only");
    fs.mkdirSync(noticeOnlyDir, { recursive: true });
    fs.writeFileSync(
      path.join(noticeOnlyDir, "package.json"),
      JSON.stringify({ name: "pkg-notice-only", version: "1.0.0", license: "MIT", author: "Notice Author" }),
    );
    fs.writeFileSync(
      path.join(noticeOnlyDir, "NOTICE"),
      "Copyright (c) 2026 Notice Author\nThis product includes software developed by Notice Author.",
    );
    fs.writeFileSync(path.join(noticeOnlyDir, "index.js"), "export const x = 1;\n");
    assert.throws(
      () => packageEntryFromDir(noticeOnlyDir, "bundled", false, { baseRoot: proj }),
      /missing a primary LICENSE\/COPYING grant document/,
    );

    // 2. Package with >200 chars arbitrary prose or truncated MIT LICENSE -> MUST THROW substantive verification!
    const bogusProseDir = path.join(proj, "node_modules/pkg-bogus-prose");
    fs.mkdirSync(bogusProseDir, { recursive: true });
    fs.writeFileSync(
      path.join(bogusProseDir, "package.json"),
      JSON.stringify({ name: "pkg-bogus-prose", version: "1.0.0", license: "MIT", author: "Bogus Author" }),
    );
    fs.writeFileSync(
      path.join(bogusProseDir, "LICENSE"),
      "Copyright (c) 2026 Bogus Author.\n" + "This file has plenty of characters but zero MIT license clauses. ".repeat(20),
    );
    fs.writeFileSync(path.join(bogusProseDir, "index.js"), "export const y = 2;\n");
    assert.throws(
      () =>
        buildNoticesFromModules([path.join(bogusProseDir, "index.js")], {
          projectRoot: proj,
          requireNativeNotices: false,
        }),
      /failed substantive license text verification/,
    );

    // 3. Unallowlisted Rollup `\0` virtual module -> MUST THROW (never silently skip!)
    assert.throws(
      () =>
        buildNoticesFromModules(["\0unattributed-third-party-plugin:secret-bundle.js"], {
          projectRoot: proj,
          requireNativeNotices: false,
        }),
      /Unrecognized or unattributable Rollup virtual module/,
    );

    // Allowlisted synthetic Rollup helper `\0commonjsHelpers.js` IS permitted without error
    const helperOnly = buildNoticesFromModules(["\0commonjsHelpers.js"], {
      projectRoot: proj,
      requireNativeNotices: false,
    });
    assert.ok(helperOnly.payload.entries.some((e) => e.id === "project"));

    // 4. Third-party file inside `proj/node_modules/...` lacking `package.json` (or with empty `name`)
    //    MUST NOT walk past `node_modules` and masquerade as `keyboard-buddy`!
    const nameless3pDir = path.join(proj, "node_modules/nameless-vendor");
    fs.mkdirSync(nameless3pDir, { recursive: true });
    fs.writeFileSync(path.join(nameless3pDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
    fs.writeFileSync(path.join(nameless3pDir, "index.js"), "export const z = 3;\n");
    assert.throws(
      () =>
        buildNoticesFromModules([path.join(nameless3pDir, "index.js")], {
          projectRoot: proj,
          requireNativeNotices: false,
        }),
      /crossed node_modules boundary/,
    );

    const noPkg3pDir = path.join(proj, "node_modules/raw-unpacked-vendor");
    fs.mkdirSync(noPkg3pDir, { recursive: true });
    fs.writeFileSync(path.join(noPkg3pDir, "helper.js"), "export const w = 4;\n");
    assert.throws(
      () =>
        buildNoticesFromModules([path.join(noPkg3pDir, "helper.js")], {
          projectRoot: proj,
          requireNativeNotices: false,
        }),
      /crossed node_modules boundary/,
    );

    // 5. Same-name DIFFERENT-version (`1.0.0` MIT vs `2.0.0` Apache-2.0) AND
    //    Same-name SAME-version (`1.0.0` Alpha MIT vs `1.0.0` Beta MIT) -> MUST emit 3 globally unique IDs
    //    and roundtrip cleanly through Python `licenses_catalog.read_whitelisted_license_document`!
    const sameVerA = path.join(proj, "node_modules/nested-a/node_modules/twin-pkg");
    const sameVerB = path.join(proj, "node_modules/nested-b/node_modules/twin-pkg");
    const diffVerC = path.join(proj, "node_modules/nested-c/node_modules/twin-pkg");
    for (const d of [sameVerA, sameVerB, diffVerC]) fs.mkdirSync(d, { recursive: true });

    fs.writeFileSync(
      path.join(sameVerA, "package.json"),
      JSON.stringify({ name: "twin-pkg", version: "1.0.0", license: "MIT", author: "Alpha" }),
    );
    fs.writeFileSync(path.join(sameVerA, "LICENSE"), FULL_MIT_TEXT_A);
    fs.writeFileSync(path.join(sameVerA, "index.js"), "export const a = 1;\n");

    fs.writeFileSync(
      path.join(sameVerB, "package.json"),
      JSON.stringify({ name: "twin-pkg", version: "1.0.0", license: "MIT", author: "Beta" }),
    );
    fs.writeFileSync(path.join(sameVerB, "LICENSE"), FULL_MIT_TEXT_B);
    fs.writeFileSync(path.join(sameVerB, "index.js"), "export const b = 2;\n");

    fs.writeFileSync(
      path.join(diffVerC, "package.json"),
      JSON.stringify({ name: "twin-pkg", version: "2.0.0", license: "Apache-2.0", author: "Gamma" }),
    );
    fs.writeFileSync(path.join(diffVerC, "LICENSE"), FULL_APACHE_2_TEXT);
    fs.writeFileSync(path.join(diffVerC, "index.js"), "export const c = 3;\n");

    const multiRes = buildNoticesFromModules(
      [
        path.join(sameVerA, "index.js"),
        path.join(sameVerB, "index.js"),
        path.join(diffVerC, "index.js"),
      ],
      { projectRoot: proj, requireNativeNotices: false },
    );
    const byId = new Map(multiRes.payload.entries.map((e) => [e.id, e]));
    assert.equal(byId.size, multiRes.payload.entries.length, "Every notice entry ID must be unique");
    assert.ok(byId.has("twin-pkg@1.0.0#1"));
    assert.ok(byId.has("twin-pkg@1.0.0#2"));
    assert.ok(byId.has("twin-pkg@2.0.0"));
    assert.match(byId.get("twin-pkg@1.0.0#1").attribution, /Alpha Contributors/);
    assert.match(byId.get("twin-pkg@1.0.0#2").attribution, /Beta Fork Contributors/);
    assert.equal(byId.get("twin-pkg@2.0.0").license, "Apache-2.0");

    // Verify end-to-end roundtrip into Python offline catalog reader (`licenses_catalog.py`)
    fs.writeFileSync(path.join(proj, "dist/notices.json"), JSON.stringify(multiRes.payload, null, 2));
    fs.symlinkSync(path.join(rootDir, "config/recommended-repos.json"), path.join(proj, "config/recommended-repos.json"));
    fs.symlinkSync(path.join(rootDir, "config/bundles-manifest.json"), path.join(proj, "config/bundles-manifest.json"));
    fs.symlinkSync(path.join(rootDir, "config/runtime-manifest.json"), path.join(proj, "config/runtime-manifest.json"));

    const pyRoundtrip = spawnSync(
      "python3",
      [
        "-c",
        `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.join(rootDir, "py_modules"))})
from keyboard_buddy.licenses_catalog import build_licenses_catalog, read_whitelisted_license_document
from keyboard_buddy.paths import KBPaths

proj = Path(${JSON.stringify(proj)})
paths = KBPaths.resolve(proj / "kb-data")
cat = build_licenses_catalog(proj, paths)
ids = [n["id"] for n in cat["pluginNotices"]]
assert len(ids) == len(set(ids)), f"Duplicate pluginNotices IDs: {ids}"
d1 = read_whitelisted_license_document(proj, paths, "notice:twin-pkg@1.0.0#1", 0, 4096)
d2 = read_whitelisted_license_document(proj, paths, "notice:twin-pkg@1.0.0#2", 0, 4096)
d3 = read_whitelisted_license_document(proj, paths, "notice:twin-pkg@2.0.0", 0, 16384)
assert "Alpha Contributors" in d1["content"] and "Beta Fork Contributors" not in d1["content"]
assert "Beta Fork Contributors" in d2["content"] and "Alpha Contributors" not in d2["content"]
assert "Apache License" in d3["content"]
print("PYTHON_ROUNDTRIP_OK")
        `,
      ],
      { encoding: "utf8" },
    );
    assert.equal(pyRoundtrip.status, 0, `Python roundtrip failed: ${pyRoundtrip.stderr}`);
    assert.match(pyRoundtrip.stdout, /PYTHON_ROUNDTRIP_OK/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test("Real Rollup generateBundle module-discovery graph test & URL normalization", async () => {
  assert.equal(
    normalizeSourceUrl("git+ssh://git@github.com:react-icons/react-icons.git"),
    "https://github.com/react-icons/react-icons",
  );
  assert.equal(
    normalizeSourceUrl("git+https://github.com/SteamDeckHomebrew/decky-frontend-lib.git"),
    "https://github.com/SteamDeckHomebrew/decky-frontend-lib",
  );

  // Run real Rollup bundling on an entry importing @decky/api, effect, react-icons/fa, AND unused tslib
  // (tree-shaken to renderedLength === 0) to prove actual Rollup `generateBundle` discovery!
  const tmpEntry = path.join(os.tmpdir(), `kb-rollup-graph-probe-${process.pid}.mjs`);
  fs.writeFileSync(
    tmpEntry,
    [
      `import { callable } from ${JSON.stringify(path.join(rootDir, "node_modules/@decky/api/dist/index.js"))};`,
      `import { pipe } from ${JSON.stringify(path.join(rootDir, "node_modules/effect/dist/index.js"))};`,
      `import { FaKeyboard } from ${JSON.stringify(path.join(rootDir, "node_modules/react-icons/fa/index.mjs"))};`,
      `import { __assign } from ${JSON.stringify(path.join(rootDir, "node_modules/tslib/tslib.es6.mjs"))};`,
      `void __assign;`, // unused pure symbol -> renderedLength === 0 in Rollup!
      `export default [callable, pipe, FaKeyboard];`,
    ].join("\n"),
  );
  let discoveredModules = [];
  try {
    const bundle = await rollup({
      input: tmpEntry,
      external: ["react", "react-dom", "react/jsx-runtime", "@decky/ui"],
      treeshake: { preset: "smallest", moduleSideEffects: false },
      plugins: [
        {
          name: "capture-rendered-modules",
          generateBundle(_opts, outBundle) {
            discoveredModules = Object.values(outBundle)
              .filter((it) => it.type === "chunk")
              .flatMap((chunk) =>
                Object.entries(chunk.modules)
                  .filter(([, info]) => info.renderedLength > 0)
                  .map(([id]) => id),
              );
          },
        },
      ],
    });
    await bundle.generate({ format: "esm" });
    await bundle.close();
  } finally {
    fs.rmSync(tmpEntry, { force: true });
  }

  // Feed the Rollup-discovered non-entry modules into buildNoticesFromModules
  const filteredForProject = discoveredModules.filter((id) => id !== tmpEntry);
  assert.ok(filteredForProject.length >= 3, `Expected Rollup to discover >=3 modules, got ${filteredForProject}`);
  const { payload } = buildNoticesFromModules(filteredForProject, {
    projectRoot: rootDir,
    requireNativeNotices: false,
  });
  const byId = new Map(payload.entries.map((e) => [e.id, e]));

  assert.equal(byId.has("tslib"), false, "Tree-shaken tslib (renderedLength===0) must be excluded");
  assert.equal(byId.get("@decky/api")?.license, "LGPL-2.1");
  assert.equal(byId.get("font-awesome-5")?.license, "CC-BY-4.0");
  assert.equal(byId.get("font-awesome-5")?.attribution, "Fonticons, Inc.");
  assert.match(byId.get("react-icons")?.attribution || "", /kamijin_fanta/);
  assert.doesNotMatch(byId.get("react-icons")?.attribution || "", /Meta Platforms/);
  assert.equal(byId.get("effect")?.attribution, "Copyright (c) 2023 Effectful Technologies Inc");
  assert.ok(byId.get("effect")?.documents.some((d) => d.title === "THIRD_PARTY_NOTICES.md"));
  assert.equal(byId.get("@decky/ui")?.host, true);
  assert.equal(byId.get("react")?.host, true);
  assert.equal(byId.get("hanzi-pinyin-base")?.license, "CC-BY-SA-4.0");
  assert.equal(typeof licenseNoticesPlugin, "function");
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

test("B-A02, H-A03 & M2-A01: Real React 19 lifecycle proves first load, failure retry, append-mode retry preservation, page response docId/offset guard, and same-second different-content repo reinstall", async () => {
  assert.equal(kbCoreStyles.length, 52162);
  const doc = installMiniDom();

  // 0. Harness self-verification for B-A02 self-cancelling effect anti-pattern
  {
    const d = createDeferred();
    function BuggySelfCancel({ open }) {
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(false);
      useEffect(() => {
        if (!open || data || loading) return;
        let cancelled = false;
        setLoading(true);
        void d.promise
          .then((v) => {
            if (!cancelled) setData(v);
          })
          .finally(() => {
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
    assert.equal(c0.textContent, "STUCK_LOADING");
    await act(async () => {
      r0.unmount();
    });
  }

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
    setDownloadRegion: async () => ({}),
  };

  const { LicensesPage, computeInstalledAssetsSignature } = await compileLicensesPageForReactTest(backendMock);

  // M2-A01: Same-second (`installedAt === 1700001000` identical!) reinstall with different `contentSha256` / `installSeq`
  const sigSameSec1 = computeInstalledAssetsSignature({
    repositories: [
      {
        id: "zhwiki-web-slang",
        installed: true,
        versionRef: "local",
        installedAt: 1700001000,
        installSeq: 1,
        contentSha256: "aaaa1111",
      },
    ],
  });
  const sigSameSec2 = computeInstalledAssetsSignature({
    repositories: [
      {
        id: "zhwiki-web-slang",
        installed: true,
        versionRef: "local",
        installedAt: 1700001000, // IDENTICAL second!
        installSeq: 2,
        contentSha256: "bbbb2222",
      },
    ],
  });
  assert.notEqual(
    sigSameSec1,
    sigSameSec2,
    "Same-second reinstall with different contentSha256/installSeq must invalidate signature",
  );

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
    repositories: [
      {
        id: "rime-ice",
        installed: true,
        versionRef: "main",
        installedAt: 1700001000,
        installSeq: 1,
        contentSha256: "sha_v1",
      },
    ],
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
  assert.equal(catalogQueue.length, 0);

  // Expand -> First request fails -> Retry -> Collapse -> Reopen -> Succeeds
  await act(async () => {
    findButton("View Open-Source Licenses").__kbClick();
  });
  assert.equal(catalogQueue.length, 1);
  await act(async () => {
    catalogQueue[0].reject(new Error("Simulated daemon failure"));
    try {
      await catalogQueue[0].promise;
    } catch {}
  });
  assert.match(container.textContent, /Simulated daemon failure/);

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
  assert.equal(catalogQueue.length, 3);
  await act(async () => {
    catalogQueue[2].resolve(sampleCatalog);
    await catalogQueue[2].promise;
  });
  assert.match(container.textContent, /libdbus-sys 0.2.7/);

  // Out-of-order subdoc race + M2-A01 append-mode failure & Retry preserving append=true!
  await act(async () => {
    findButton("Read details").__kbClick();
  });
  await act(async () => {
    findButton("AFL-2.1").__kbClick();
  });
  await act(async () => {
    docQueue[1].resolve({
      docId: "notice:rust:libdbus-sys:0.2.7:1",
      title: "libdbus-sys — AFL-2.1",
      content: "AFL_CHUNK_ONE_",
      offset: 0,
      limit: 32768,
      nextOffset: 32768,
      totalChars: 68950,
      hasMore: true,
    });
    await docQueue[1].promise;
  });
  assert.match(container.textContent, /AFL_CHUNK_ONE_/);

  // Late response from Req 0 ignored
  await act(async () => {
    docQueue[0].resolve({
      docId: "notice:rust:libdbus-sys:0.2.7",
      title: "stale",
      content: "STALE_COMBINED",
      offset: 0,
      limit: 32768,
      nextOffset: 32768,
      totalChars: 70000,
      hasMore: true,
    });
    await docQueue[0].promise;
  });
  assert.doesNotMatch(container.textContent, /STALE_COMBINED/);

  // M2-A01 Test 1: Click "Load Next Chunk" (append=true, offset=32768) -> FAIL -> Click "Retry" -> MUST APPEND `AFL_CHUNK_TWO` to `AFL_CHUNK_ONE_`!
  await act(async () => {
    findButton("Load Next Chunk").__kbClick();
  });
  assert.equal(docQueue.length, 3);
  assert.equal(docQueue[2].offset, 32768);
  await act(async () => {
    docQueue[2].reject(new Error("Transient chunk timeout"));
    try {
      await docQueue[2].promise;
    } catch {}
  });
  assert.match(container.textContent, /Transient chunk timeout/);
  // Existing chunk 1 must still be visible while error banner is shown
  assert.match(container.textContent, /AFL_CHUNK_ONE_/);

  await act(async () => {
    findButton("Retry").__kbClick();
  });
  assert.equal(docQueue.length, 4);
  assert.equal(docQueue[3].docId, "notice:rust:libdbus-sys:0.2.7:1");
  assert.equal(docQueue[3].offset, 32768);

  await act(async () => {
    docQueue[3].resolve({
      docId: "notice:rust:libdbus-sys:0.2.7:1",
      title: "libdbus-sys — AFL-2.1",
      content: "AFL_CHUNK_TWO_APPENDED",
      offset: 32768,
      limit: 32768,
      nextOffset: 65536,
      totalChars: 68950,
      hasMore: true,
    });
    await docQueue[3].promise;
  });
  // BOTH chunk 1 AND chunk 2 must be present side-by-side (`AFL_CHUNK_ONE_AFL_CHUNK_TWO_APPENDED`)!
  assert.match(
    container.textContent,
    /AFL_CHUNK_ONE_AFL_CHUNK_TWO_APPENDED/,
    "Retrying a failed 'Load Next Chunk' request must preserve append=true instead of replacing chunk 1!",
  );

  // M2-A01 Test 2: Backend returning mismatched `page.offset` or `page.docId` must be rejected cleanly
  await act(async () => {
    findButton("Next Page").__kbClick();
  });
  assert.equal(docQueue.length, 5);
  assert.equal(docQueue[4].offset, 65536);
  await act(async () => {
    docQueue[4].resolve({
      docId: "notice:rust:libdbus-sys:0.2.7:1",
      title: "libdbus-sys — AFL-2.1",
      content: "WRONG_OFFSET_PAYLOAD",
      offset: 0, // Mismatched offset (expected 65536)!
      limit: 32768,
      nextOffset: 32768,
      totalChars: 68950,
      hasMore: true,
    });
    await docQueue[4].promise;
  });
  assert.doesNotMatch(container.textContent, /WRONG_OFFSET_PAYLOAD/);
  assert.match(container.textContent, /Mismatched license document page response/);

  await act(async () => {
    findButton("Back to license list").__kbClick();
  });

  // M2-A01 Test 3: Same-second repo reinstall (`installedAt: 1700001000` IDENTICAL, `contentSha256` changed `sha_v1` -> `sha_v2`)
  // MUST trigger immediate catalog refetch!
  const sameSecondReinstallState = {
    ...baseState,
    repositories: [
      {
        id: "rime-ice",
        installed: true,
        versionRef: "main",
        installedAt: 1700001000, // SAME SECOND!
        installSeq: 1, // Even if installSeq were unchanged, contentSha256 change alone must trigger!
        contentSha256: "sha_v2_different_content",
      },
    ],
  };
  await act(async () => {
    root.render(React.createElement(LicensesPage, { state: sameSecondReinstallState }));
  });
  assert.equal(
    catalogQueue.length,
    4,
    "Same-second repo reinstall with new contentSha256 must invalidate catalog cache and trigger getLicenses()",
  );
  await act(async () => {
    catalogQueue[3].resolve(sampleCatalog);
    await catalogQueue[3].promise;
  });

  await act(async () => {
    root.unmount();
  });
});
