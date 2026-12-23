import assert from "node:assert/strict";
import test from "node:test";
import {
  computeFloatingPlacement,
  DEFAULT_APPEARANCE_CONFIG,
  resolveOskTheme,
} from "../src/appearance/themes.ts";

test("computeFloatingPlacement keeps all 6 anchors and custom drag strictly inside 854x534 viewport", () => {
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
      panelWidth: 858,
      panelHeight: 286, // Expanded with Row_IME 5-slot candidate bar
      scale: 0.85,
      anchor,
      customX: 0.5,
      customY: 0.95,
    });
    assert.ok(placed.left >= 0, `${anchor} left >= 0`);
    assert.ok(placed.top >= 0, `${anchor} top >= 0`);
    assert.ok(placed.left + placed.scaledWidth <= 854, `${anchor} right within 854`);
    assert.ok(placed.top + placed.scaledHeight <= 534, `${anchor} bottom within 534`);
  }

  // Oversized scale auto-clamps to fit viewport without clipping
  const big = computeFloatingPlacement({
    viewportWidth: 854,
    viewportHeight: 534,
    panelWidth: 858,
    panelHeight: 239,
    scale: 1.15,
    anchor: "custom",
    customX: 1.5,
    customY: -0.4,
  });
  assert.ok(big.left >= 0 && big.left + big.scaledWidth <= 854);
  assert.ok(big.top >= 0 && big.top + big.scaledHeight <= 534);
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
