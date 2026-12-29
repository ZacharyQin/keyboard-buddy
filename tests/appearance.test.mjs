import assert from "node:assert/strict";
import test from "node:test";
import {
  computeQamFloatingOverlayPlan,
  resolveKeyboardViewportRegime,
} from "../src/appearance/qam-aperture.ts";
import {
  buildLayoutPresetPatch,
  computeFloatingPlacement,
  computeSimStageVerticalMetrics,
  DEFAULT_APPEARANCE_CONFIG,
  isPureNativeStockConfig,
  resolveOskTheme,
  DRAGBAR_TAP_DEADZONE_PX,
  isGamescopeCursorParkWarp,
  SIM_STAGE_TOP_HUD_PX,
  STEAM_SCREEN_W,
  STEAM_TOP_STATUS_BAR_PX,
  STEAM_USABLE_WORKSPACE_H,
} from "../src/appearance/themes.ts";

test("computeFloatingPlacement keeps iPhone-narrow 54% width and all 6 anchors inside 854x534 viewport", () => {
  const phonePatch = buildLayoutPresetPatch("phone-compact");
  assert.equal(phonePatch.floating, true);
  assert.equal(phonePatch.compactLayout, true);
  assert.equal(phonePatch.passiveTouchFocus, true);
  assert.equal(phonePatch.widthPct, 54);

  const anchors = [
    "center-bottom",
    "center-top",
    "lower-left",
    "lower-right",
    "upper-left",
    "upper-right",
  ];
  for (const anchor of anchors) {
    const placed = computeFloatingPlacement({
      viewportWidth: 854,
      viewportHeight: 534,
      panelHeight: 248,
      widthPct: 54,
      anchor,
      customX: 0.5,
      customY: 0.95,
    });
    assert.equal(placed.targetWidth, Math.round(854 * 0.54));
    assert.ok(placed.left >= 0, `${anchor} left >= 0`);
    assert.ok(placed.top >= 0, `${anchor} top >= 0`);
    assert.ok(placed.left + placed.scaledWidth <= 854, `${anchor} right within 854`);
    assert.ok(placed.top + placed.scaledHeight <= 534, `${anchor} bottom within 534`);
  }

  const clamped = computeFloatingPlacement({
    viewportWidth: 854,
    viewportHeight: 534,
    panelHeight: 220,
    widthPct: 120,
    anchor: "custom",
    customX: 1.5,
    customY: -0.4,
  });
  assert.ok(clamped.left >= 0 && clamped.left + clamped.scaledWidth <= 854);
  assert.ok(clamped.top >= STEAM_TOP_STATUS_BAR_PX + 4 && clamped.top + clamped.scaledHeight <= 534);
  assert.equal(clamped.normY, 0);
});

test("resolveOskTheme preserves native colors in native-compat and synchronizes trail colors in custom mode", () => {
  const compat = resolveOskTheme({ ...DEFAULT_APPEARANCE_CONFIG, themeId: "native-compat" });
  assert.equal(compat.respectNativeColors, true);

  const custom = resolveOskTheme({
    ...DEFAULT_APPEARANCE_CONFIG,
    themeId: "custom",
    customAccentColor: "#ff8844",
    customBackplateColor: "#10141c",
    customKeyColor: "#1e2634",
  });
  assert.equal(custom.respectNativeColors, false);
  assert.equal(custom.trailTouchHex, "#ff8844");
  assert.equal(custom.waveformHex, "#ff8844");
});

test("native-docked preset and disabled engine align strictly with Stock SteamOS DefaultTheme", () => {
  const docked = { ...DEFAULT_APPEARANCE_CONFIG, ...buildLayoutPresetPatch("native-docked") };
  assert.equal(isPureNativeStockConfig(docked), true);
  assert.equal(docked.keyRadiusPx, 0);
  assert.equal(docked.backdropBlurPx, 0);
  assert.deepEqual(resolveOskTheme(docked).backplateRgb, [35, 38, 46]);
  assert.deepEqual(resolveOskTheme(docked).keyRgb, [14, 20, 27]);
  assert.deepEqual(resolveOskTheme(docked).metaKeyRgb, [0, 0, 0]);

  const phone = { ...DEFAULT_APPEARANCE_CONFIG, ...buildLayoutPresetPatch("phone-compact") };
  assert.equal(isPureNativeStockConfig(phone), false);
  assert.equal(isPureNativeStockConfig({ ...phone, enabled: false }), true);
});

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

test("Zero-Hash & Blink O(1) RuleSet selector performance guard across src/ and py_modules/", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const hashTokenRe = /(?<![A-Za-z0-9_-])[A-Za-z0-9_][A-Za-z0-9_-]{9,12}-(?![A-Za-z0-9_-])/g;

  const walk = (dir) => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== "__pycache__") out.push(...walk(full));
      } else if (/\.(ts|tsx|css|py)$/.test(ent.name)) {
        out.push(full);
      }
    }
    return out;
  };

  const hashedFindings = [];
  for (const folder of ["src", "py_modules"]) {
    for (const file of walk(path.join(rootDir, folder))) {
      const content = fs.readFileSync(file, "utf8");
      const matches = (content.match(hashTokenRe) || []).filter((m) => /[A-Z0-9]/.test(m));
      if (matches.length > 0) {
        hashedFindings.push(`${path.relative(rootDir, file)}: ${matches.join(", ")}`);
      }
    }
  }
  assert.deepEqual(hashedFindings, [], "Entire codebase must have 0 hardcoded hashed SteamUI CSS classes");

  const oskCssGuardFiles = [
    ...walk(path.join(rootDir, "src/appearance")).map((f) => path.relative(rootDir, f)),
    ...walk(path.join(rootDir, "src/voice")).map((f) => path.relative(rootDir, f)),
    ...walk(path.join(rootDir, "src/cursor")).map((f) => path.relative(rootDir, f)),
    "src/swipe/feedback.ts",
  ];
  for (const rel of oskCssGuardFiles) {
    const src = fs.readFileSync(path.join(rootDir, rel), "utf8");
    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.equal(stripped.includes(":has("), false, `${rel} must not use relational :has() selectors`);
    assert.equal(stripped.includes("[class*="), false, `${rel} must not use [class*=...] substring scans`);
    assert.equal(/>\s*(div|span|svg|img)\s*[,{]/.test(stripped), false, `${rel} must not pollute global tag buckets`);
  }
});

test("Pstack 2D geometric focus hierarchy & slider non-trap invariants across all UI pages", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const read = (rel) => fs.readFileSync(path.join(rootDir, rel), "utf8");

  const managerSrc = read("src/pages/ManagerPage.tsx");
  assert.match(managerSrc, /<Focusable\s+className="kb-page-main"\s+flow-children="column">/);

  const simSrc = read("src/appearance/SimulatedOskPreview.tsx");
  assert.match(simSrc, /className="kb-screen-anchor-row is-top"[\s\S]*?flow-children="row"[\s\S]*?NavEntryPositionPreferences\.MAINTAIN_X/);
  assert.match(simSrc, /className="kb-screen-anchor-row is-bottom"[\s\S]*?flow-children="row"[\s\S]*?NavEntryPositionPreferences\.MAINTAIN_X/);
  assert.match(simSrc, /<Focusable[\s\S]*?className="kb-sim-hud-clear"/);
  assert.match(simSrc, /<Focusable[\s\S]*?className="kb-sim-ime-cell"/);

  const compSrc = read("src/components.tsx");
  assert.match(compSrc, /flow-children="grid"[\s\S]*?NavEntryPositionPreferences\.MAINTAIN_X/);
  assert.match(compSrc, /if\s*\(!adjusting\)\s*return\s*false;/);
  assert.match(compSrc, /onCancel=\{adjusting\s*\?\s*exitAdjust\s*:\s*undefined\}/);

  const appSrc = read("src/pages/AppearancePage.tsx");
  assert.match(appSrc, /<Focusable\s+className="kb-wysiwyg-studio"\s+flow-children="column">/);
  assert.match(appSrc, /<FocusGrid\s+className="kb-studio-dockbar">/);
  assert.match(appSrc, /<Focusable[\s\S]*?className="kb-wp-name"/);
  assert.match(appSrc, /<Focusable[\s\S]*?className="kb-wp-del"/);

  for (const pageRel of [
    "src/pages/RepositoriesPage.tsx",
    "src/pages/SwipePage.tsx",
    "src/pages/VoicePage.tsx",
    "src/pages/LicensesPage.tsx",
  ]) {
    assert.match(read(pageRel), /<FocusGrid/, `${pageRel} must use 2D FocusGrid for multi-column/wrapped controls`);
  }
});

function readTreeCombined(rootDir, relPath) {
  const full = path.join(rootDir, relPath);
  if (fs.statSync(full).isFile()) return fs.readFileSync(full, "utf8");
  return fs
    .readdirSync(full)
    .sort()
    .filter((f) => /\.(ts|tsx|css)$/.test(f))
    .map((f) => fs.readFileSync(path.join(full, f), "utf8"))
    .join("\n");
}

test("KbSliderTile supports edge-safe drag promotion off -/+ buttons and inset frosted rail", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const compSrc = fs.readFileSync(path.join(rootDir, "src/components.tsx"), "utf8");
  const stylesSrc = readTreeCombined(rootDir, "src/styles");

  assert.match(compSrc, /className="kb-slider-ctrl"[\s\S]*?onPointerDown=/);
  assert.match(compSrc, /Math\.abs\(e\.clientX - g\.startX\) >= 5/);
  assert.match(compSrc, /className="kb-slider-rail"/);
  assert.match(stylesSrc, /\.kb-fullpage \.kb-slider-rail/);
});

test("Apple iOS 2-tier Pinyin preedit lip, non-truncating horizontal scroll ribbon, and expandable multi-row candidate sheet", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const ctrlSrc = readTreeCombined(rootDir, "src/appearance");
  const simSrc = readTreeCombined(rootDir, "src/appearance");
  const stylesSrc = readTreeCombined(rootDir, "src/styles");

  // Real SteamOS OSK: top preedit lip, 0-shrink candidate pills with overflow: visible, fixed-width pagers, expandable sheet
  assert.match(ctrlSrc, /kb-osk-ime-preedit-lip/);
  assert.match(ctrlSrc, /kb-osk-ime-expand-btn/);
  assert.match(ctrlSrc, /\[data-kb-styled="1"\] \[data-kb-ime-cell="1"\][\s\S]*?flex: 1 0 auto !important/);
  assert.match(ctrlSrc, /\[data-kb-styled="1"\] \[data-kb-ime-pager="1"\][\s\S]*?flex: 0 0 24px !important/);
  assert.match(ctrlSrc, /\[data-kb-styled="1"\] \[data-kb-ime-text="1"\][\s\S]*?overflow: visible !important/);

  // Hero Simulator: 1:1 parity
  assert.match(simSrc, /kb-sim-ime-preedit-lip/);
  assert.match(simSrc, /kb-sim-ime-expand-btn/);
  assert.match(stylesSrc, /\.kb-fullpage \.kb-sim-ime-cell[\s\S]*?flex: 1 0 auto/);
  assert.match(stylesSrc, /\.kb-fullpage \.kb-sim-ime-pill > span[\s\S]*?overflow: visible/);
});

test("10-column compact mode enforces uniform 9.80% letter key width across QWERTY, ASDF, and ZXCV rows", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const ctrlSrc = readTreeCombined(rootDir, "src/appearance");
  const simSrc = readTreeCombined(rootDir, "src/appearance");

  // Row 1: 1% + 10 * 9.8% + 1% = 100%; Row 2: 1.8% + 9 * 9.8% + 10% = 100%; Row 3: 11.8% + 9 * 9.8% = 100%
  assert.match(ctrlSrc, /\[data-kb-compact="1"\] \[data-kb-row="1"\][\s\S]*?padding: 0 1% !important/);
  assert.match(ctrlSrc, /\[data-kb-compact="1"\] \[data-kb-row="2"\][\s\S]*?padding-left: 1\.8% !important/);
  assert.match(ctrlSrc, /\[data-kb-compact="1"\] \[data-kb-compact-enter="1"\][\s\S]*?width: 10% !important/);
  assert.match(ctrlSrc, /\[data-kb-compact="1"\] \[data-kb-compact-lshift="1"\][\s\S]*?width: 11\.8% !important/);

  assert.match(simSrc, /id: "Enter", label: "Enter", meta: true, widthPct: "10%"/);
  assert.match(simSrc, /id: "Shift", label: "Shift", meta: true, widthPct: "11\.8%"/);
  assert.match(
    ctrlSrc,
    /\[data-kb-compact="1"\]\[data-kb-sp-semi="1"\] \.Layout_schinese \[data-kb-compact-semi="1"\][\s\S]*?display: block !important/,
  );
});

test("Appearance Studio HUD exposes live scale ratio badge, interactive TextField, and in-place 1:1 Real OSK toggle", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const simSrc = readTreeCombined(rootDir, "src/appearance");

  assert.match(simSrc, /className="kb-sim-hud"[\s\S]*?flow-children="row"/);
  assert.match(simSrc, /className="kb-sim-hud-scale"/);
  assert.match(simSrc, /<TextField[\s\S]*?value=\{typedText\}/);
  assert.match(simSrc, /className=\{`kb-sim-hud-realbtn/);
});

test("Appearance Studio floating dragbar keeps stage height fixed at 252px until keyboard overflows and decouples unitScale from keyHeightPx", () => {
  const calc = (keyHeightPx, stageW = 782, stageH = 252, floating = true, keyGapPx = 3) => {
    const imeRowBaseH = Math.max(25, Math.min(33, Math.round(keyHeightPx * 0.66)));
    const compactLayout = floating;
    const pureStock = !floating;
    const panelPadBase = pureStock ? 2.5 : 5;
    const row0BaseH = compactLayout ? Math.round(keyHeightPx * 0.96) : keyHeightPx;
    const keysBodyBaseH = panelPadBase * 2 + (row0BaseH + keyGapPx) + 4 * (keyHeightPx + keyGapPx);
    const totalWithImeBaseH = keysBodyBaseH + (imeRowBaseH + keyGapPx + (floating ? 5 : 3));
    return computeSimStageVerticalMetrics({
      stageW,
      stageH, // Base floor height on Steam Deck 854x534 logical viewport
      floating,
      isVoiceStage: false,
      dragBarEnabled: true,
      compactLayout,
      pureStock,
      keyHeightPx,
      keyGapPx,
      totalWithImeBaseH,
    });
  };

  const m30 = calc(30);
  const m36 = calc(36);
  const m38At783 = calc(38, 783, 252, true, 4);
  const m42 = calc(42);
  const m54 = calc(54);
  const mDocked44 = calc(44, 782, 252, false, 3);
  const mDocked44At783 = calc(44, 783, 252, false, 3);
  const mExpandedSidebar30 = calc(30, 612, 252, true);

  // 1. unitScale is permanently locked to stageW / STEAM_SCREEN_W (782 / 854 = 0.9157), invariant across keyHeightPx and floating
  assert.equal(m30.unitScale, Number((782 / STEAM_SCREEN_W).toFixed(4)));
  assert.equal(m30.unitScale, 0.9157);
  assert.equal(m30.unitScale, m36.unitScale);
  assert.equal(m30.unitScale, m42.unitScale);
  assert.equal(m42.unitScale, m54.unitScale);
  assert.equal(mDocked44.unitScale, m42.unitScale);
  assert.ok(m30.simKeysBodyH < m36.simKeysBodyH && m36.simKeysBodyH < m42.simKeysBodyH && m42.simKeysBodyH < m54.simKeysBodyH);

  // 2. Zero proportional stage-height coupling when keyboard fits inside baseFloorH (252px):
  //    30px..38px floating keys and 44px docked keys (keyGapPx=3) all keep effectiveStageH === 252
  assert.equal(mExpandedSidebar30.effectiveStageH, 252);
  assert.equal(m30.effectiveStageH, 252);
  assert.equal(m36.effectiveStageH, 252);
  assert.equal(m38At783.effectiveStageH, 252);
  assert.equal(mDocked44.effectiveStageH, 252);
  assert.equal(mDocked44At783.effectiveStageH, 252);

  // 3. Stage expands ONLY when the keyboard physical height overflows 252px (m54 > m42 > 252)
  assert.ok(
    m42.effectiveStageH > 252 && m54.effectiveStageH > m42.effectiveStageH,
    `expected m54 (${m54.effectiveStageH}) > m42 (${m42.effectiveStageH}) > 252`,
  );

  // 4. When neededStageH < 252 (30px, 36px), vertical drag travel equals natural free vertical room inside 252px;
  //    when neededStageH >= 252 (42px, 54px), bodyMaxY >= bodyMinY with zero top/bottom clipping
  const travel30 = m30.bodyMaxY - m30.bodyMinY;
  const travel36 = m36.bodyMaxY - m36.bodyMinY;
  assert.ok(travel30 >= 35, `compact 30px key height inside 252px stage must retain >=35px natural vertical travel, got ${travel30}`);
  assert.ok(travel30 > travel36 && travel36 > 0, `expected travel30 (${travel30}) > travel36 (${travel36}) > 0`);
  assert.equal(travel30, 252 - (m30.minSimPanelTop + m30.simKeysBodyH + 6));
  assert.equal(travel36, 252 - (m36.minSimPanelTop + m36.simKeysBodyH + 6));

  for (const m of [m42, m54]) {
    assert.ok(m.bodyMaxY >= m.bodyMinY);
    assert.ok(m.bodyMinY - 13 >= SIM_STAGE_TOP_HUD_PX, `dragbar top (${m.bodyMinY - 13}) must stay below HUD (${SIM_STAGE_TOP_HUD_PX})`);
    assert.equal(m.bodyMaxY + m.simKeysBodyH + 6, m.effectiveStageH);
  }
});

test("Real OSK floating stylesheet avoids -valve-app-region: pass-through X11 ShapeInput DPI hole and keeps dragbar reachable", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const oskCss = fs.readFileSync(path.join(rootDir, "src/appearance/osk-stylesheet.ts"), "utf8");
  const ctrlSrc = fs.readFileSync(path.join(rootDir, "src/appearance/OskAppearanceController.ts"), "utf8");

  assert.doesNotMatch(oskCss, /-valve-app-region:\s*pass-through/);
  assert.match(oskCss, /\[data-kb-floating="1"\][\s\S]*?pointer-events:\s*none\s*!important/);
  assert.match(oskCss, /\[data-kb-floating="1"\] \.kb-osk-dragbar[\s\S]*?top:\s*-22px;[\s\S]*?height:\s*22px;/);
  assert.match(ctrlSrc, /bar\.addEventListener\("pointerdown",\s*onPointerDown/);
  assert.match(ctrlSrc, /const topFloor = this\.cfg\.dragBarEnabled \? 22 : 4;/);
});

test("Gamescope (1279,799)->(852.7,532.7) cursor-hide warp and touch/mouse cross-talk never teleport dragbar", () => {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const ctrlSrc = fs.readFileSync(path.join(rootDir, "src/appearance/OskAppearanceController.ts"), "utf8");
  const simSrc = fs.readFileSync(path.join(rootDir, "src/appearance/SimulatedOskPreview.tsx"), "utf8");

  // 1. Instantaneous jump from center (427, 220) to Gamescope hidden-cursor corner (852.7, 532.7) is rejected
  assert.equal(isGamescopeCursorParkWarp(852.7, 532.7, 427, 220, 854, 534), true);
  // Smooth normal drag into the bottom-right corner (small step <= 96px) is allowed
  assert.equal(isGamescopeCursorParkWarp(851, 531, 835, 518, 854, 534), false);
  // Fast drag to middle/top coordinates is never mistaken for cursor parking
  assert.equal(isGamescopeCursorParkWarp(300, 140, 620, 400, 854, 534), false);
  assert.equal(DRAGBAR_TAP_DEADZONE_PX, 3);

  // 2. Both Real OSK and Appearance Studio isolate touch drags from mouse warps and skip persistence on pure taps
  assert.match(ctrlSrc, /if \(dragState\.modality === "touch"\)[\s\S]*?if \(e\.pointerType === "mouse"\) return;/);
  assert.match(ctrlSrc, /if \(!st\.moved\) \{[\s\S]*?return;\s*\}/);
  assert.match(simSrc, /if \(orig\.modality === "touch"\)[\s\S]*?if \(pointerType === "mouse"\) return false;/);
});


import { stampKeyboardStructure } from "../src/appearance/dom-stamper.ts";
import { buildOskStyleSheetText } from "../src/appearance/osk-stylesheet.ts";

function makeMockNode(tag, attrs = {}, cls = []) {
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
  const classSet = new Set(cls);
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    children: [],
    parentElement: null,
    textContent: "",
    childElementCount: 0,
    style: {
      transform: "",
      removeProperty(k) {
        if (k === "transform") this.transform = "";
      },
    },
    ownerDocument: { defaultView: { innerWidth: 854 } },
    classList: {
      contains: (c) => classSet.has(c),
      add: (...cs) => cs.forEach((c) => classSet.add(c)),
      remove: (...cs) => cs.forEach((c) => classSet.delete(c)),
    },
    get firstElementChild() {
      return this.children[0] ?? null;
    },
    hasAttribute: (k) => attrMap.has(k),
    getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
    setAttribute: (k, v) => attrMap.set(k, String(v)),
    removeAttribute: (k) => attrMap.delete(k),
    getBoundingClientRect: () => ({ left: 120, top: 260, right: 390, bottom: 296, width: 270, height: 36 }),
    appendChild(ch) {
      ch.parentElement = this;
      this.children.push(ch);
      this.childElementCount = this.children.length;
      return ch;
    },
    querySelectorAll(sel) {
      const out = [];
      const visit = (cur) => {
        for (const ch of cur.children) {
          let match = false;
          if (sel === '[role="button"][data-key]') {
            match = ch.getAttribute("role") === "button" && ch.hasAttribute("data-key");
          } else if (sel === "[parent-row]") {
            match = ch.hasAttribute("parent-row");
          } else if (sel === '[role="tablist"]') {
            match = ch.getAttribute("role") === "tablist";
          } else if (sel === "svg") {
            match = ch.tagName === "SVG";
          } else if (sel === "img") {
            match = ch.tagName === "IMG";
          } else if (sel === "span") {
            match = ch.tagName === "SPAN";
          } else if (sel.startsWith("[data-kb-")) {
            match = sel
              .split(",")
              .some((part) => ch.hasAttribute(part.trim().slice(1, -1)));
          }
          if (match) out.push(ch);
          visit(ch);
        }
      };
      visit(this);
      return out;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] ?? null;
    },
  };
  return node;
}

test("stampKeyboardStructure preserves keycap face when extended popup mounts as firstElementChild and styles 10-col Emoji category tabbar", () => {
  const panel = makeMockNode("div", { "data-kb-osk-panel": "1" });

  // Row 0 with '1' key hosting an open extendedKeyRow ('1', '!') as firstElementChild before the real keycap DIV
  const row0 = makeMockNode("div", { role: "row" }, ["Row_0", "Panel"]);
  const btn1 = makeMockNode("div", { role: "button", "data-key": "1", "data-key-row": "0", "data-key-col": "1" });
  const extRow1 = makeMockNode("div", { "data-kb-keycap": "1" }); // simulate stale mis-stamp too
  for (const [idx, ch] of ["1", "!"].entries()) {
    const extItem = makeMockNode("div", { role: "button", "data-key": ch, "data-key-col": idx, "parent-row": "0", "parent-col": "1" });
    const sp = makeMockNode("span");
    sp.textContent = ch;
    extItem.appendChild(sp);
    extRow1.appendChild(extItem);
  }
  const face1 = makeMockNode("div");
  const sub1 = makeMockNode("span"); sub1.textContent = "!";
  const main1 = makeMockNode("span"); main1.textContent = "1";
  face1.appendChild(sub1);
  face1.appendChild(main1);
  btn1.appendChild(extRow1);
  btn1.appendChild(face1);
  row0.appendChild(btn1);
  panel.appendChild(row0);

  // Row 1 with 'o' key hosting 9-item vowel extended row ('o','ó','ò','ô','õ','ö','ø','ō','œ')
  const row1 = makeMockNode("div", { role: "row" }, ["Row_1", "Panel"]);
  const btnO = makeMockNode("div", { role: "button", "data-key": "o", "data-key-row": "1", "data-key-col": "9" });
  const extRowO = makeMockNode("div");
  const vowelOpts = ["o", "ó", "ò", "ô", "õ", "ö", "ø", "ō", "œ"];
  vowelOpts.forEach((ch, idx) => {
    const extItem = makeMockNode("div", { role: "button", "data-key": ch, "data-key-col": idx, "parent-row": "1", "parent-col": "9" });
    const sp = makeMockNode("span"); sp.textContent = ch;
    extItem.appendChild(sp);
    extRowO.appendChild(extItem);
  });
  const faceO = makeMockNode("div");
  const mainO = makeMockNode("span"); mainO.textContent = "o";
  faceO.appendChild(mainO);
  btnO.appendChild(extRowO);
  btnO.appendChild(faceO);
  row1.appendChild(btnO);
  panel.appendChild(row1);

  // Emoji header bar with L1 bumper img + role="tablist" (category tab + spacer) + R1 bumper img
  const emojiHeader = makeMockNode("div", {}, ["Panel"]);
  const l1Img = makeMockNode("img");
  const tablist = makeMockNode("div", { role: "tablist" }, ["Row_-1", "Panel"]);
  const tabWrap = makeMockNode("div", { role: "tab" });
  const tabBtn = makeMockNode("div", { role: "button", "data-key": "SwitchKeys_Emoticons", "data-key-row": "-1", "data-key-col": "1" });
  const tabFace = makeMockNode("div");
  const tabIconImg = makeMockNode("img");
  tabFace.appendChild(tabIconImg);
  tabBtn.appendChild(tabFace);
  tabWrap.appendChild(tabBtn);
  const spacerSlot = makeMockNode("div", { role: "tab" });
  tablist.appendChild(tabWrap);
  tablist.appendChild(spacerSlot);
  const r1Img = makeMockNode("img");
  emojiHeader.appendChild(l1Img);
  emojiHeader.appendChild(tablist);
  emojiHeader.appendChild(r1Img);
  panel.appendChild(emojiHeader);

  stampKeyboardStructure(panel);

  // 1A: '1' keycap face stays stamped data-kb-keycap="1", while extRow1 is NEVER stamped data-kb-keycap!
  assert.equal(face1.getAttribute("data-kb-keycap"), "1");
  assert.equal(extRow1.getAttribute("data-kb-keycap"), null);
  assert.equal(extRow1.getAttribute("data-kb-ext-row"), "1");
  assert.equal(btn1.getAttribute("data-kb-has-ext"), "1");
  assert.equal(row0.getAttribute("data-kb-row-ext"), "1");

  // 1B: 'o' 9-option vowel row stamps all 9 items with data-kb-ext-key="1" for natural max-content expansion
  assert.equal(faceO.getAttribute("data-kb-keycap"), "1");
  assert.equal(extRowO.getAttribute("data-kb-keycap"), null);
  assert.equal(extRowO.getAttribute("data-kb-ext-row"), "1");
  assert.equal(extRowO.children.filter((c) => c.getAttribute("data-kb-ext-key") === "1").length, 9);

  // 1C: Emoji top header bar stamps header, bumpers, tablist, tabs, spacer, and preserves tab icon img in compact mode
  assert.equal(emojiHeader.getAttribute("data-kb-emoji-header"), "1");
  assert.equal(l1Img.getAttribute("data-kb-emoji-bumper"), "1");
  assert.equal(r1Img.getAttribute("data-kb-emoji-bumper"), "1");
  assert.equal(tablist.getAttribute("data-kb-emoji-tablist"), "1");
  assert.equal(tabBtn.getAttribute("data-kb-emoji-tab"), "1");
  assert.equal(tabIconImg.getAttribute("data-kb-key-img"), null, "Emoji category tab icon must not be hidden as controller badge");
  assert.equal(spacerSlot.getAttribute("data-kb-emoji-spacer"), "1");

  const css = buildOskStyleSheetText();
  assert.match(css, /\[data-kb-ext-row="1"\][\s\S]*?width:\s*max-content\s*!important/);
  assert.match(css, /\[data-kb-ext-key="1"\][\s\S]*?flex:\s*0 0 auto\s*!important/);
  assert.match(css, /\[data-kb-emoji-tablist="1"\][\s\S]*?overflow-x:\s*auto\s*!important/);
});


test("Appearance Studio preview stage locks unitScale to stageW / STEAM_SCREEN_W, adaptively expands effectiveStageH, and preserves 1:1 isotropic keyboard aspect ratio", () => {
  // Real SteamOS OSK geometry constants stay exported intact for OskAppearanceController
  assert.equal(STEAM_SCREEN_W, 854);
  assert.equal(STEAM_USABLE_WORKSPACE_H, 494);

  for (const [stageW, stageH] of [[612, 252], [780, 252], [782, 252], [783, 252], [783, 253], [960, 252]]) {
    const expectedScale = Number((stageW / STEAM_SCREEN_W).toFixed(4));
    if (stageW === 782) assert.equal(expectedScale, 0.9157);
    if (stageW === 783) assert.equal(expectedScale, 0.9169);

    for (const floating of [true, false]) {
      for (const widthPct of [44, 54, 62, 76, 85, 100]) {
        for (const keyHeightPx of [30, 40, 44, 54]) {
          const effWidthPct = floating ? widthPct : 100;
          const compactLayout = floating && widthPct <= 62;
          const pureStock = !floating;
          const panelPadBase = pureStock ? 2.5 : 5;
          const keyGapPx = floating ? 4 : 3;
          const row0BaseH = compactLayout ? Math.round(keyHeightPx * 0.96) : keyHeightPx;
          const keysBodyBaseH = panelPadBase * 2 + (row0BaseH + keyGapPx) + 4 * (keyHeightPx + keyGapPx);

          const m = computeSimStageVerticalMetrics({
            stageW,
            stageH,
            floating,
            isVoiceStage: false,
            dragBarEnabled: true,
            compactLayout,
            pureStock,
            keyHeightPx,
            keyGapPx,
            totalWithImeBaseH: keysBodyBaseH + 36,
          });

          const baseFloorH = Math.max(252, stageH);
          const expectedNeededH = floating
            ? m.minSimPanelTop + m.simKeysBodyH + 6
            : SIM_STAGE_TOP_HUD_PX + 4 + m.simKeysBodyH;
          assert.equal(m.unitScale, expectedScale, "unitScale must permanently equal stageW / STEAM_SCREEN_W");
          assert.equal(
            m.effectiveStageH,
            Math.max(baseFloorH, expectedNeededH),
            "effectiveStageH must stay fixed at baseFloorH unless keyboard physically overflows",
          );
          if (stageW <= 783 && stageH === 252 && ((floating && keyHeightPx === 30) || (!floating && keyHeightPx <= 44))) {
            assert.equal(m.effectiveStageH, 252);
          }
          assert.equal(m.simScreenW, stageW, "stage workspace must span 100% of stageW without sidebars");
          assert.equal(m.simScreenLeft, 0, "stage workspace must have zero horizontal letterbox inset");
          assert.equal(m.simScreenTop, SIM_STAGE_TOP_HUD_PX);
          assert.equal(m.simScreenH, m.effectiveStageH - SIM_STAGE_TOP_HUD_PX);

          // 1:1 Isotropic keyboard aspect ratio invariant (both effective widthPct & direct widthPct within <= 3% rounding tolerance)
          for (const pct of [effWidthPct, widthPct]) {
            const realW = STEAM_SCREEN_W * (pct / 100);
            const simPanelW = Math.round(STEAM_SCREEN_W * (pct / 100) * m.unitScale);
            if (pct === 100) {
              assert.equal(simPanelW, stageW, `widthPct=100% must span exact full stageW (${stageW})`);
            }
            const realAspect = realW / keysBodyBaseH;
            const simAspect = simPanelW / m.simKeysBodyH;
            const relErr = Math.abs(simAspect - realAspect) / realAspect;
            assert.ok(
              relErr <= 0.03,
              `stage=${stageW}x${stageH} floating=${floating} pct=${pct}% keyH=${keyHeightPx}px must stay isotropic within <=3% (sim=${simAspect.toFixed(4)} vs real=${realAspect.toFixed(4)}, err=${(relErr * 100).toFixed(2)}%)`,
            );
          }
        }
      }
    }
  }

  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const simOskCss = fs.readFileSync(path.join(rootDir, "src/styles/sim-osk.ts"), "utf8");
  const layoutCss = fs.readFileSync(path.join(rootDir, "src/styles/layout.ts"), "utf8");
  const simPreviewSrc = fs.readFileSync(path.join(rootDir, "src/appearance/SimulatedOskPreview.tsx"), "utf8");
  const themesSrc = fs.readFileSync(path.join(rootDir, "src/appearance/themes.ts"), "utf8");

  assert.doesNotMatch(themesSrc, /floatDragHeadroom/, "stage height must not add artificial floatDragHeadroom when keyboard fits inside 252px");
  assert.match(simPreviewSrc, /const\s+neededWithImeH\s*=\s*effFloating/);
  assert.match(simPreviewSrc, /const\s+appearanceStageHeightPx\s*=\s*Math\.max\(effectiveStageH,\s*neededWithImeH\)/);

  assert.match(simOskCss, /\.kb-fullpage\s+\.kb-sim-stage\s*\{[\s\S]*?height:\s*clamp\(252px,\s*calc\(100vh\s*-\s*282px\),\s*440px\);/);
  assert.doesNotMatch(layoutCss, /\.kb-sim-stage:not\(\.is-voice-stage\)/);
  assert.doesNotMatch(layoutCss, /\.kb-sim-screen-frame/);
  assert.doesNotMatch(layoutCss, /\.kb-sim-footer-bar/);
  assert.doesNotMatch(layoutCss, /\.kb-sim-screen-aspect-tag/);

  assert.match(simPreviewSrc, /useState\(\{\s*w:\s*780,\s*h:\s*252\s*\}\)/);
  assert.doesNotMatch(simPreviewSrc, /el\.clientHeight/, "ResizeObserver must not feed el.clientHeight back into stageSize.h");
  assert.match(simPreviewSrc, /Math\.max\(252,\s*Math\.min\(440,\s*vh\s*-\s*282\)\)/);
  assert.match(simPreviewSrc, /height:\s*`\$\{voiceStudio\s*\?\s*voiceStageHeightPx\s*:\s*appearanceStageHeightPx\}px`/);
  assert.match(simPreviewSrc, /flexShrink:\s*0/);
  assert.match(simPreviewSrc, /width:\s*`\$\{simPanelW\}px`/);
  assert.match(simPreviewSrc, /STEAM_SCREEN_W\s*\*\s*\(\(effFloating\s*\?\s*effWidthPct\s*:\s*100\)\s*\/\s*100\)\s*\*\s*unitScale/);
  assert.match(simPreviewSrc, /scaleX:\s*Math\.max\(0\.25,\s*unitScale\)/);
  assert.match(simPreviewSrc, /scaleY:\s*Math\.max\(0\.25,\s*unitScale\)/);
  assert.doesNotMatch(simPreviewSrc, /width:\s*`\$\{effWidthPct\}%`/);
  assert.doesNotMatch(simPreviewSrc, /width:\s*"100%"/);
  assert.doesNotMatch(simPreviewSrc, /scaleX:\s*Math\.max\(0\.25,\s*simScreenW\s*\/\s*STEAM_SCREEN_W\)/);
  assert.doesNotMatch(simPreviewSrc, /854×494/);
  assert.doesNotMatch(simPreviewSrc, /kb-sim-screen-aspect-tag/);
  assert.doesNotMatch(simPreviewSrc, /kb-sim-footer-bar/);
  assert.doesNotMatch(simPreviewSrc, /kb-sim-screen-frame/);
});


test("Dual-regime viewport contract: narrow floating keyboard keeps 0px page lift with Top-order pass-through aperture, while docked full-width restores native SteamOS lift", () => {
  // Regime classification
  assert.equal(resolveKeyboardViewportRegime({ enabled: true, floating: true }), "floating-overlay");
  assert.equal(resolveKeyboardViewportRegime({ enabled: true, floating: false }), "docked-full-width");
  assert.equal(resolveKeyboardViewportRegime({ enabled: false, floating: true }), "docked-full-width");

  const qamBounds = { left: 0, top: 40, width: 854, height: 454 };
  const panelBox = { left: 239, top: 346, right: 615, bottom: 525.8, radiusPx: 15 };
  const dragBarBox = { left: 366.3, top: 324, right: 487.7, bottom: 347.3, radiusPx: 11 };

  // 1. Narrow floating keyboard overlapping Friends Chat textarea MUST NEVER lift the page (liftPx === 0)
  const basePlan = computeQamFloatingOverlayPlan({
    qamBounds,
    qamViewportWidth: 854,
    qamViewportHeight: 454,
    apertureBoxesInSp: [panelBox, dragBarBox],
    dragging: false,
  });

  assert.equal(basePlan.liftPx, 0);
  assert.equal(basePlan.liftCss, "0px");

  // Two pairwise-disjoint horizontal slabs in qamDoc coordinates (dragbar [284..306] + panel [306..454])
  assert.equal(basePlan.slabsInQam.length, 2);
  const [dragSlab, panelSlab] = basePlan.slabsInQam;
  assert.equal(dragSlab.bottom, panelSlab.top, "touching slabs must share exact horizontal boundary with 0 overlap");
  assert.equal(dragSlab.rTL, 11);
  assert.equal(dragSlab.rTR, 11);
  assert.equal(dragSlab.rBL, 0);
  assert.equal(dragSlab.rBR, 0);
  assert.equal(panelSlab.rTL, 15);
  assert.equal(panelSlab.rTR, 15);
  assert.equal(panelSlab.rBL, 0, "panel clamped at qam bottom (454) must keep square bottom corners");
  assert.equal(panelSlab.rBR, 0);
  assert.match(basePlan.clipPathCss, /^path\("M 0 0 H 854 V 454 H 0 Z M /);
  assert.equal(basePlan.passthroughBoxesInQam.length, 2);

  // 2. Long-press extended popup overlapping both dragbar and panel Row 0 produces strictly disjoint slabs & 0px lift
  const extPopupBox = { left: 235, top: 290, right: 480, bottom: 352, radiusPx: 10 };
  const extPlan = computeQamFloatingOverlayPlan({
    qamBounds,
    qamViewportWidth: 854,
    qamViewportHeight: 454,
    apertureBoxesInSp: [panelBox, dragBarBox, extPopupBox],
    dragging: false,
  });
  assert.equal(extPlan.liftPx, 0);
  for (let i = 0; i < extPlan.slabsInQam.length; i++) {
    for (let j = i + 1; j < extPlan.slabsInQam.length; j++) {
      const a = extPlan.slabsInQam[i];
      const b = extPlan.slabsInQam[j];
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      assert.ok(!(overlapX > 0 && overlapY > 0), `slabs ${i} and ${j} must have zero interior overlap`);
    }
  }

  // 3. Dragging floating keyboard expands drag pass-through to full viewport while keeping 0px page lift
  const topLeftPanel = { left: 12, top: 68, right: 388, bottom: 248, radiusPx: 15 };
  const topLeftDrag = { left: 139, top: 46, right: 261, bottom: 69, radiusPx: 11 };
  const dragPlan = computeQamFloatingOverlayPlan({
    qamBounds,
    qamViewportWidth: 854,
    qamViewportHeight: 454,
    apertureBoxesInSp: [topLeftPanel, topLeftDrag],
    dragging: true,
  });
  assert.equal(dragPlan.liftPx, 0);
  assert.deepEqual(dragPlan.passthroughBoxesInQam, [{ left: 0, top: 0, right: 854, bottom: 454 }]);
  assert.equal(dragPlan.slabsInQam[1].rBL, 15);
  assert.equal(dragPlan.slabsInQam[1].rBR, 15);

  // 4. Hard controller invariants:
  //    - NEVER put qamBrowser into Underlay (SetWindowStackingOrder(2))
  //    - NEVER apply translateY lift to .BasicUI inside QAM
  //    - Reset m_bIsVirtualKeyboardModal.Set(false) and sync shrunk QAM SetBounds when switching to docked-full-width
  const ctrlSrc = fs.readFileSync(new URL("../src/appearance/OskAppearanceController.ts", import.meta.url), "utf8");
  assert.doesNotMatch(ctrlSrc, /qamBrowser\.SetWindowStackingOrder\(\s*(?:2|kbOwnedByQam)/);
  assert.doesNotMatch(ctrlSrc, /\.BasicUI\s*\{[\s\S]*?translateY/);
  assert.match(ctrlSrc, /qamBrowser\.SetWindowStackingOrder\(1\)/);
  assert.match(ctrlSrc, /vkm\.m_bIsVirtualKeyboardModal\?\.Set\?\.\(false\)/);
  assert.match(ctrlSrc, /wasFloating && qamOpen && host && qamBrowser/);
});

test("Shuangpin keycap mnemonics stamp 2-tier adaptive initial/final attributes and support pure stock & shifted modes", async () => {
  const { shouldUseCompactShuangpinHints, lookupShuangpinKeycapHint } = await import("../src/shuangpin.ts");

  // 1. Threshold adapts between wide/stock (>= 48px/key) and shrunk compact (< 48px/key)
  assert.equal(shouldUseCompactShuangpinHints(100, false, false), false, "100% stock 14-col uses full finals");
  assert.equal(shouldUseCompactShuangpinHints(65, true, false), false, "65% 10-col uses full finals");
  assert.equal(shouldUseCompactShuangpinHints(54, true, false), true, "54% phone-compact uses merged finals");
  assert.equal(shouldUseCompactShuangpinHints(44, true, false), true, "44% extreme shrunk uses merged finals");
  assert.equal(shouldUseCompactShuangpinHints(44, true, true), true, "44% MS/Sogou 11-col uses merged finals");

  // 2. Every compact final across all 4 schemes fits in <= 7 narrow glyphs
  for (const scheme of ["flypy", "zrm", "ms", "sogou"]) {
    for (const code of "abcdefghijklmnopqrstuvwxyz;") {
      const h = lookupShuangpinKeycapHint(scheme, code);
      if (!h) continue;
      assert.ok(h.subCompact.length <= 7, `${scheme}:${code} subCompact "${h.subCompact}" must be <= 7 chars`);
    }
  }

  // 3. DOM stamper stamps full vs compact & clears on shifted uppercase or disabled hints
  const panel = makeMockNode("div", { "data-kb-osk-panel": "1" }, ["Layout_schinese"]);
  const row1 = makeMockNode("div", { role: "row" }, ["Row_1", "Panel"]);
  const row2 = makeMockNode("div", { role: "row" }, ["Row_2", "Panel"]);
  const makeKey = (row, dk, txt = dk) => {
    const btn = makeMockNode("div", { role: "button", "data-key": dk });
    const face = makeMockNode("div");
    const sp = makeMockNode("span");
    sp.textContent = txt;
    face.appendChild(sp);
    btn.appendChild(face);
    row.appendChild(btn);
    return { btn, face, sp };
  };
  const kU = makeKey(row1, "u");
  const kO = makeKey(row1, "o");
  const kS = makeKey(row2, "s");
  const kL = makeKey(row2, "l");
  const kSemi = makeKey(row2, ";");
  panel.appendChild(row1);
  panel.appendChild(row2);

  // Full flypy (stock 100%)
  stampKeyboardStructure(panel, { active: true, scheme: "flypy", compact: false });
  assert.equal(kU.face.getAttribute("data-kb-sp-init"), "sh");
  assert.equal(kU.face.getAttribute("data-kb-sp-sub"), "u");
  assert.equal(kO.face.getAttribute("data-kb-sp-init"), null);
  assert.equal(kS.face.getAttribute("data-kb-sp-sub"), "ong/iong");
  assert.equal(kL.face.getAttribute("data-kb-sp-sub"), "iang/uang");
  assert.equal(kSemi.face.getAttribute("data-kb-sp-sub"), null);

  // Compact flypy (44% x 30px shrunk)
  stampKeyboardStructure(panel, { active: true, scheme: "flypy", compact: true });
  assert.equal(kS.face.getAttribute("data-kb-sp-sub"), "(i)ong");
  assert.equal(kL.face.getAttribute("data-kb-sp-sub"), "i/uang");

  // MS scheme stamps zero-initial lead on O and 'ing' on ';'
  stampKeyboardStructure(panel, { active: true, scheme: "ms", compact: true });
  assert.equal(kO.face.getAttribute("data-kb-sp-init"), "零");
  assert.equal(kSemi.face.getAttribute("data-kb-sp-sub"), "ing");

  // Shifted uppercase hides hints cleanly
  kU.sp.textContent = "U";
  stampKeyboardStructure(panel, { active: true, scheme: "ms", compact: true });
  assert.equal(kU.face.getAttribute("data-kb-sp-init"), null);
  assert.equal(kU.face.getAttribute("data-kb-sp-sub"), null);

  // Turning hints OFF removes all stamped attributes
  kU.sp.textContent = "u";
  stampKeyboardStructure(panel, { active: false, scheme: "ms", compact: true });
  assert.equal(kO.face.getAttribute("data-kb-sp-init"), null);
  assert.equal(kSemi.face.getAttribute("data-kb-sp-sub"), null);

  // Stylesheet scopes rules strictly to [data-kb-sp-hints="1"] .Layout_schinese via ::before / ::after
  const css = buildOskStyleSheetText();
  assert.match(css, /\[data-kb-sp-hints="1"\] \.Layout_schinese \[data-kb-keycap="1"\]\[data-kb-sp-init\]::before/);
  assert.match(css, /\[data-kb-sp-hints="1"\] \.Layout_schinese \[data-kb-keycap="1"\]\[data-kb-sp-sub\]::after/);
});

test("Shrunk floating keyboard replaces cramped modifier text with React-safe currentColor vector icons and respects native SVGs", async () => {
  const { shouldUseCompactModifierIcons, unstampKeyboardStructure } = await import("../src/appearance/dom-stamper.ts");

  assert.equal(shouldUseCompactModifierIcons(false, 44, 30, true), false, "Docked/stock 100% keeps native text & badges");
  assert.equal(shouldUseCompactModifierIcons(true, 80, 42, true), false, "Wide 80% compact keeps text");
  assert.equal(shouldUseCompactModifierIcons(true, 54, 42, true), true, "54% phone-compact switches to icons");
  assert.equal(shouldUseCompactModifierIcons(true, 44, 30, true), true, "44% x 30px shrunk switches to icons");
  assert.equal(shouldUseCompactModifierIcons(true, 72, 42, false), true, "72% 14-column shrunk switches to icons");

  const panel = makeMockNode("div", { "data-kb-osk-panel": "1" });
  const row0 = makeMockNode("div", { role: "row" }, ["Row_0", "Panel"]);
  const row2 = makeMockNode("div", { role: "row" }, ["Row_2", "Panel"]);

  // Standard SteamOS text-based Backspace key (with controller glyph img)
  const bsBtn = makeMockNode("div", { role: "button", "data-key": "Backspace", "data-key-row": "0" });
  const bsFace = makeMockNode("div");
  const bsGlyphWrap = makeMockNode("div");
  bsGlyphWrap.appendChild(makeMockNode("img"));
  const bsSpan = makeMockNode("span");
  bsSpan.textContent = "Backspace";
  bsFace.appendChild(bsGlyphWrap);
  bsFace.appendChild(bsSpan);
  bsBtn.appendChild(bsFace);
  row0.appendChild(bsBtn);

  // Hypothetical future SteamOS / 3P theme Enter key that ALREADY contains an inline <svg>
  const enterSvgBtn = makeMockNode("div", { role: "button", "data-key": "Enter", "data-key-row": "2" });
  const enterSvgFace = makeMockNode("div");
  enterSvgFace.appendChild(makeMockNode("svg"));
  enterSvgBtn.appendChild(enterSvgFace);
  row2.appendChild(enterSvgBtn);

  panel.appendChild(row0);
  panel.appendChild(row2);

  stampKeyboardStructure(panel);
  assert.equal(bsFace.getAttribute("data-kb-mod-icon"), "backspace", "Text Backspace stamps data-kb-mod-icon");
  assert.equal(bsSpan.textContent, "Backspace", "React-owned span textContent must NEVER be mutated");
  assert.equal(enterSvgFace.getAttribute("data-kb-mod-icon"), null, "Native/3P inline <svg> key must NOT double-stamp mod icon");

  unstampKeyboardStructure(panel);
  assert.equal(bsFace.getAttribute("data-kb-mod-icon"), null, "unstamp cleans data-kb-mod-icon cleanly");

  const css = buildOskStyleSheetText();
  assert.match(css, /\[data-kb-styled="1"\]\[data-kb-mod-icons="1"\] \[data-kb-keycap="1"\]\[data-kb-mod-icon="backspace"\]::after/);
  assert.match(css, /\[data-kb-styled="1"\]\[data-kb-mod-icons="1"\] \[data-kb-keycap="1"\]\[data-kb-mod-icon="enter"\]::after/);
  assert.match(css, /\[data-kb-styled="1"\]\[data-kb-mod-icons="1"\] \[data-kb-keycap="1"\]\[data-kb-mod-icon="shift"\]::after/);
});
