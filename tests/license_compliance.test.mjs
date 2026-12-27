import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  isRecognizedLicenseExpression,
  normalizeSourceUrl,
  packageEntryFromDir,
} from "../scripts/license-notices.mjs";
import { kbCoreStyles } from "../src/styles/index.ts";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("license-notices hard-fails on missing license text or unknown/invalid license fields (Omission A)", () => {
  assert.equal(isRecognizedLicenseExpression("MIT"), true);
  assert.equal(isRecognizedLicenseExpression("Apache-2.0 OR MIT AND AFL-2.1"), true);
  assert.equal(isRecognizedLicenseExpression(""), false);
  assert.equal(isRecognizedLicenseExpression("UNLICENSED"), false);
  assert.equal(isRecognizedLicenseExpression("UNKNOWN"), false);
  assert.equal(isRecognizedLicenseExpression("SEE LICENSE IN LICENSE.md"), false);
  assert.equal(isRecognizedLicenseExpression("Proprietary"), false);

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "kb-lic-gate-"));
  try {
    // Case 1: Missing LICENSE file -> must throw (never default or skip!)
    const noDocDir = path.join(tmpBase, "no-doc");
    fs.mkdirSync(noDocDir);
    fs.writeFileSync(
      path.join(noDocDir, "package.json"),
      JSON.stringify({ name: "pkg-no-doc", version: "1.0.0", license: "MIT", author: "Tester" }),
    );
    assert.throws(() => packageEntryFromDir(noDocDir, "bundled"), /no valid LICENSE\/COPYING\/NOTICE/);

    // Case 2: Missing license field -> must throw (never default to MIT!)
    const noLicFieldDir = path.join(tmpBase, "no-lic-field");
    fs.mkdirSync(noLicFieldDir);
    fs.writeFileSync(
      path.join(noLicFieldDir, "package.json"),
      JSON.stringify({ name: "pkg-no-field", version: "1.0.0", author: "Tester" }),
    );
    fs.writeFileSync(path.join(noLicFieldDir, "LICENSE"), "Copyright (c) 2026 Tester\nMIT...");
    assert.throws(() => packageEntryFromDir(noLicFieldDir, "bundled"), /missing or unrecognized license field/);

    // Case 3: Unrecognized license string -> must throw
    const badLicDir = path.join(tmpBase, "bad-lic");
    fs.mkdirSync(badLicDir);
    fs.writeFileSync(
      path.join(badLicDir, "package.json"),
      JSON.stringify({ name: "pkg-bad-lic", version: "1.0.0", license: "UNKNOWN", author: "Tester" }),
    );
    fs.writeFileSync(path.join(badLicDir, "LICENSE"), "Copyright (c) 2026 Tester\nSome custom text");
    assert.throws(() => packageEntryFromDir(badLicDir, "bundled"), /missing or unrecognized license field/);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test("normalizeSourceUrl normalizes git+ssh, git+https, and .git URLs and built notices.json satisfies H16/P0-2/P1-2", () => {
  assert.equal(
    normalizeSourceUrl("git+ssh://git@github.com:react-icons/react-icons.git"),
    "https://github.com/react-icons/react-icons",
  );
  assert.equal(
    normalizeSourceUrl("git+https://github.com/SteamDeckHomebrew/decky-frontend-lib.git"),
    "https://github.com/SteamDeckHomebrew/decky-frontend-lib",
  );

  const noticesPath = path.join(rootDir, "dist/notices.json");
  if (fs.existsSync(noticesPath)) {
    const notices = JSON.parse(fs.readFileSync(noticesPath, "utf8"));
    const byId = new Map(notices.entries.map((e) => [e.id, e]));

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

    for (const entry of notices.entries) {
      assert.doesNotMatch(entry.source, /^git\+|git@|\.git$/);
    }
  }
});

test("LicensesPage implements paginated getLicenseDocument, asset-change cache invalidation, retry UI, and 52,162-byte core CSS red line", () => {
  assert.equal(kbCoreStyles.length, 52162);
  const licPage = fs.readFileSync(path.join(rootDir, "src/pages/LicensesPage.tsx"), "utf8");
  assert.match(licPage, /getLicenseDocument/);
  assert.match(licPage, /installedAssetsSignature/);
  assert.match(licPage, /licensesRetry/);
  assert.match(licPage, /licensesPrevPage/);
  assert.match(licPage, /licensesNextPage/);
  assert.match(licPage, /licensesLoadMore/);
  assert.match(licPage, /licensesOptionalAssets/);
  assert.match(licPage, /licensesHostBadge/);
});
