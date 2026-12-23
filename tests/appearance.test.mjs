import assert from "node:assert/strict";
import test from "node:test";
import {
  buildLayoutPresetPatch,
  computeFloatingPlacement,
  DEFAULT_APPEARANCE_CONFIG,
  resolveOskTheme,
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
  assert.ok(clamped.top >= 0 && clamped.top + clamped.scaledHeight <= 534);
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
