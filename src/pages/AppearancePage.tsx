import { openFilePicker, type FileSelectionType } from "@decky/api";
import { Focusable } from "@decky/ui";
import {
  importKeyboardWallpaper,
  removeKeyboardWallpaper,
  setAppearanceConfig,
} from "../backend";
import {
  buildLayoutPresetPatch,
  computeFloatingPlacement,
  DEFAULT_APPEARANCE_CONFIG,
  resolveOskTheme,
  rgbaString,
} from "../appearance/themes";
import { ActionButton, Card, KbSliderTile, SegmentedSwitch, StatusPill, ToggleRow } from "../components";
import { t } from "../i18n";
import { formatBytes } from "../oskState";
import type {
  AppearanceConfig,
  AppearanceThemeId,
  OskAnchorPreset,
  OskLayoutPresetId,
  PluginState,
} from "../types";

const FILE_SELECTION_FILE = 0 as FileSelectionType;

const ANCHOR_HOTSPOTS: Array<{
  id: OskAnchorPreset;
  labelKey: Parameters<typeof t>[0];
  style: { left?: string; right?: string; top?: string; bottom?: string; transform?: string };
}> = [
  { id: "upper-left", labelKey: "appearanceAnchorUpperLeft", style: { left: "6px", top: "16px" } },
  { id: "center-top", labelKey: "appearanceAnchorTop", style: { left: "50%", top: "16px", transform: "translateX(-50%)" } },
  { id: "upper-right", labelKey: "appearanceAnchorUpperRight", style: { right: "6px", top: "16px" } },
  { id: "lower-left", labelKey: "appearanceAnchorLowerLeft", style: { left: "6px", bottom: "6px" } },
  { id: "center-bottom", labelKey: "appearanceAnchorBottom", style: { left: "50%", bottom: "6px", transform: "translateX(-50%)" } },
  { id: "lower-right", labelKey: "appearanceAnchorLowerRight", style: { right: "6px", bottom: "6px" } },
];

const CURATED_ORIGINAL_TRIADS: Array<{
  id: string;
  labelKey: Parameters<typeof t>[0];
  accent: string;
  backplate: string;
  key: string;
}> = [
  { id: "cyan", labelKey: "appearancePaletteCyan", accent: "#62d9f5", backplate: "#141923", key: "#222a38" },
  { id: "mint", labelKey: "appearancePaletteMint", accent: "#7bdcc5", backplate: "#121b1b", key: "#1e2c2d" },
  { id: "amber", labelKey: "appearancePaletteAmber", accent: "#f2b179", backplate: "#1c1714", key: "#2c2420" },
  { id: "violet", labelKey: "appearancePaletteViolet", accent: "#c2a5ff", backplate: "#171524", key: "#262238" },
  { id: "coral", labelKey: "appearancePaletteCoral", accent: "#ff7a59", backplate: "#1d1517", key: "#2e2125" },
  { id: "oled", labelKey: "appearancePaletteOled", accent: "#8ad8ff", backplate: "#07090d", key: "#131720" },
];

export function AppearancePage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<PluginState | void>) => Promise<void>;
}) {
  const cfg = state?.appearance ?? { ...DEFAULT_APPEARANCE_CONFIG, wallpapers: [] };
  const resolvedTheme = resolveOskTheme(cfg);

  const patch = (updates: Partial<AppearanceConfig>) => {
    void runAction(() => setAppearanceConfig(updates));
  };

  const applyPreset = (preset: OskLayoutPresetId) => {
    patch(buildLayoutPresetPatch(preset));
  };

  const pickWallpaper = async (startDir: string) => {
    const res = await openFilePicker(
      FILE_SELECTION_FILE,
      startDir,
      true,
      true,
      undefined,
      ["png", "jpg", "jpeg", "webp", "gif"],
    );
    const chosen = res?.realpath || res?.path;
    if (chosen) {
      await runAction(() => importKeyboardWallpaper(chosen));
    }
  };

  // Compute live proportional preview inside a virtual 854x534 screen
  const effWidthPct = cfg.floating ? cfg.widthPct : 100;
  const effPanelH = cfg.floating ? Math.round(cfg.keyHeightPx * (cfg.compactLayout ? 4.9 : 5.2)) : 239;
  const sim = cfg.floating
    ? computeFloatingPlacement({
        viewportWidth: 854,
        viewportHeight: 534,
        panelHeight: effPanelH,
        widthPct: effWidthPct,
        anchor: cfg.anchor,
        customX: cfg.customX,
        customY: cfg.customY,
      })
    : { left: 0, top: 295, targetWidth: 854, scaledHeight: 239 };

  const miniLeftPct = ((sim.left / 854) * 100).toFixed(1);
  const miniTopPct = ((sim.top / 534) * 100).toFixed(1);
  const miniWidthPct = ((sim.targetWidth / 854) * 100).toFixed(1);
  const miniHeightPct = ((sim.scaledHeight / 534) * 100).toFixed(1);
  const physicalMm = Math.round(150 * (effWidthPct / 100));

  const activePreset: OskLayoutPresetId = !cfg.floating
    ? "native-docked"
    : cfg.layoutPreset === "phone-compact" || (cfg.compactLayout && cfg.widthPct <= 62)
      ? "phone-compact"
      : cfg.layoutPreset === "balanced-float" && !cfg.compactLayout
        ? "balanced-float"
        : "custom";

  const activeWp = cfg.wallpapers.find(w => w.id === cfg.wallpaperId);

  const presets: Array<{
    id: OskLayoutPresetId;
    titleKey: Parameters<typeof t>[0];
    descKey: Parameters<typeof t>[0];
    badge: string;
  }> = [
    {
      id: "phone-compact",
      titleKey: "appearancePresetPhone",
      descKey: "appearancePresetPhoneDesc",
      badge: "54% · 10col",
    },
    {
      id: "balanced-float",
      titleKey: "appearancePresetBalanced",
      descKey: "appearancePresetBalancedDesc",
      badge: "76% · Full",
    },
    {
      id: "native-docked",
      titleKey: "appearancePresetDocked",
      descKey: "appearancePresetDockedDesc",
      badge: "100%",
    },
  ];

  const themes: Array<{
    id: AppearanceThemeId;
    labelKey: Parameters<typeof t>[0];
    descKey: Parameters<typeof t>[0];
    dots: [string, string, string];
  }> = [
    {
      id: "native-compat",
      labelKey: "appearanceThemeNative",
      descKey: "appearanceThemeNativeShort",
      dots: ["#23262e", "#0e141b", "#62d9f5"],
    },
    {
      id: "kb-slate-glass",
      labelKey: "appearanceThemeSlate",
      descKey: "appearanceThemeSlateShort",
      dots: ["#121720", "#202836", "#62d9f5"],
    },
    {
      id: "custom",
      labelKey: "appearanceThemeCustom",
      descKey: "appearanceThemeCustomShort",
      dots: [cfg.customBackplateColor, cfg.customKeyColor, cfg.customAccentColor],
    },
  ];

  return (
    <>
      <Card
        title={t("appearanceLayoutTitle")}
        right={
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <StatusPill ok={Boolean(cfg.floating && cfg.passiveTouchFocus)}>
              {cfg.floating ? `${effWidthPct}% · ≈${physicalMm}mm` : t("appearanceModeDocked")}
            </StatusPill>
            <ActionButton
              variant="primary"
              disabled={!state}
              onClick={() => patch(buildLayoutPresetPatch("phone-compact"))}
            >
              {t("appearanceQuickPhone")}
            </ActionButton>
          </div>
        }
      >
        <div className="kb-studio-hero">
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div className="kb-screen-stage" aria-label={t("appearancePreviewStage")}>
              <div className="kb-screen-topbar">
                <i />
                <i style={{ width: 32 }} />
              </div>
              <div className="kb-screen-mock-lines">
                <span style={{ width: "62%" }} />
                <span style={{ width: "84%" }} />
                <span style={{ width: "48%" }} />
              </div>

              {cfg.floating &&
                ANCHOR_HOTSPOTS.map(spot => (
                  <Focusable
                    key={spot.id}
                    noFocusRing
                    className={`kb-screen-anchor-dot${cfg.anchor === spot.id ? " active" : ""}`}
                    style={spot.style}
                    onActivate={() => patch({ anchor: spot.id })}
                    onOKButton={() => patch({ anchor: spot.id })}
                    onOKActionDescription={t(spot.labelKey)}
                    onClick={() => patch({ anchor: spot.id })}
                    aria-label={t(spot.labelKey)}
                  ><span /></Focusable>
                ))}

              <div
                className="kb-mini-osk"
                style={{
                  left: `${miniLeftPct}%`,
                  top: `${miniTopPct}%`,
                  width: `${miniWidthPct}%`,
                  height: `${miniHeightPct}%`,
                  borderRadius: cfg.floating ? "6px" : "0px",
                  background: rgbaString(resolvedTheme.backplateRgb, Math.max(0.35, cfg.bgOpacity)),
                  borderColor: cfg.floating ? resolvedTheme.accentHex : "rgba(255,255,255,0.16)",
                  ["--mini-radius" as any]: `${Math.max(1, Math.round(cfg.keyRadiusPx * 0.22))}px`,
                  ["--mini-gap" as any]: `${Math.max(1, Number((cfg.keyGapPx * 0.35).toFixed(1)))}px`,
                  ["--mini-key-bg" as any]: rgbaString(resolvedTheme.keyRgb, Math.max(0.4, cfg.keyOpacity)),
                }}
              >
                {[0, 1, 2, 3].map(r => (
                  <div className="kb-mini-osk-row" key={r}>
                    {Array.from({ length: r === 3 ? 5 : cfg.compactLayout ? 10 : 13 }).map((_, c) => (
                      <span
                        className="kb-mini-osk-key"
                        key={c}
                        style={r === 3 && c === 2 ? { flex: 3.4, borderBottom: `1px solid ${resolvedTheme.accentHex}` } : undefined}
                      />
                    ))}
                  </div>
                ))}
              </div>
            </div>
            <div className="kb-muted" style={{ fontSize: "9px", textAlign: "center" }}>
              {cfg.floating ? t("appearancePreviewHintFloat") : t("appearancePreviewHintDocked")}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
            <Focusable className="kb-studio-grid-3" flow-children="row">
              {presets.map(p => {
                const isAct = activePreset === p.id;
                return (
                  <Focusable
                    key={p.id}
                    noFocusRing
                    className={`kb-preset-card${isAct ? " active" : ""}`}
                    onActivate={() => applyPreset(p.id)}
                    onOKButton={() => applyPreset(p.id)}
                    onOKActionDescription={t(p.titleKey)}
                    onClick={() => applyPreset(p.id)}
                  >
                    <div className="kb-preset-head">
                      <span className="kb-list-title" style={{ fontSize: "11px" }}>{t(p.titleKey)}</span>
                      <span className="kb-preset-badge">{p.badge}</span>
                    </div>
                    <div className="kb-muted" style={{ fontSize: "9px", lineHeight: 1.35 }}>{t(p.descKey)}</div>
                  </Focusable>
                );
              })}
            </Focusable>

            <div className="kb-studio-grid-2">
              <ToggleRow
                title={t("appearancePassiveFocus")}
                description={t("appearancePassiveFocusDesc")}
                checked={Boolean(cfg.passiveTouchFocus)}
                disabled={!state || !cfg.enabled || !cfg.floating}
                onChange={next => patch({ passiveTouchFocus: next })}
              />
              <ToggleRow
                title={t("appearanceCompactKeys")}
                description={t("appearanceCompactKeysDesc")}
                checked={Boolean(cfg.compactLayout)}
                disabled={!state || !cfg.enabled || !cfg.floating}
                onChange={next => patch({ compactLayout: next, layoutPreset: "custom" })}
              />
              <ToggleRow
                title={t("appearanceDragBar")}
                description={t("appearanceDragBarShort")}
                checked={Boolean(cfg.dragBarEnabled)}
                disabled={!state || !cfg.enabled || !cfg.floating}
                onChange={next => patch({ dragBarEnabled: next })}
              />
              <ToggleRow
                title={t("appearanceEnable")}
                description={t("appearanceEnableShort")}
                checked={Boolean(cfg.enabled)}
                disabled={!state}
                onChange={next => patch({ enabled: next })}
              />
            </div>
          </div>
        </div>

        <div className="kb-studio-grid-2" style={{ marginTop: 10 }}>
          <KbSliderTile
            label={t("appearanceWidthPct")}
            hint={t("appearanceWidthPctHint", { mm: physicalMm })}
            value={cfg.widthPct}
            min={44}
            max={100}
            step={2}
            unit="%"
            defaultValue={54}
            disabled={!state || !cfg.enabled || !cfg.floating}
            onChange={val => patch({ widthPct: val, scale: Number((val / 100).toFixed(2)), layoutPreset: "custom" })}
          />
          <KbSliderTile
            label={t("appearanceKeyHeight")}
            hint={t("appearanceKeyHeightHint")}
            value={cfg.keyHeightPx}
            min={30}
            max={54}
            step={2}
            unit=" px"
            defaultValue={42}
            disabled={!state || !cfg.enabled || !cfg.floating}
            onChange={val => patch({ keyHeightPx: val, layoutPreset: "custom" })}
          />
        </div>
      </Card>

      <Card title={t("appearanceThemeTitle")}>
        <Focusable className="kb-studio-grid-3" flow-children="row">
          {themes.map(item => {
            const isAct = cfg.themeId === item.id;
            return (
              <Focusable
                key={item.id}
                noFocusRing
                className={`kb-preset-card${isAct ? " active" : ""}`}
                onActivate={() => patch({ themeId: item.id })}
                onOKButton={() => patch({ themeId: item.id })}
                onOKActionDescription={t(item.labelKey)}
                onClick={() => patch({ themeId: item.id })}
              >
                <div className="kb-preset-head">
                  <span className="kb-list-title" style={{ fontSize: "11px" }}>{t(item.labelKey)}</span>
                  <span className="kb-swatch-row">
                    {item.dots.map((hex, i) => (
                      <i className="kb-swatch-dot" key={i} style={{ background: hex }} />
                    ))}
                  </span>
                </div>
                <div className="kb-muted" style={{ fontSize: "9px" }}>{t(item.descKey)}</div>
              </Focusable>
            );
          })}
        </Focusable>

        {cfg.themeId === "custom" && (
          <Focusable style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 9 }} flow-children="row">
            {CURATED_ORIGINAL_TRIADS.map(triad => {
              const activeTriad = cfg.customAccentColor.toLowerCase() === triad.accent.toLowerCase();
              return (
                <Focusable
                  key={triad.id}
                  noFocusRing
                  className={`kb-color-chip${activeTriad ? " active" : ""}`}
                  onActivate={() =>
                    patch({
                      customAccentColor: triad.accent,
                      customBackplateColor: triad.backplate,
                      customKeyColor: triad.key,
                    })
                  }
                  onOKButton={() =>
                    patch({
                      customAccentColor: triad.accent,
                      customBackplateColor: triad.backplate,
                      customKeyColor: triad.key,
                    })
                  }
                  onClick={() =>
                    patch({
                      customAccentColor: triad.accent,
                      customBackplateColor: triad.backplate,
                      customKeyColor: triad.key,
                    })
                  }
                >
                  <i className="kb-swatch-dot" style={{ background: triad.accent }} />
                  {t(triad.labelKey)}
                </Focusable>
              );
            })}
          </Focusable>
        )}

        <div className="kb-studio-grid-3" style={{ marginTop: 10 }}>
          <KbSliderTile
            label={t("appearanceKeyRadius")}
            value={cfg.keyRadiusPx}
            min={0}
            max={22}
            step={1}
            unit=" px"
            defaultValue={9}
            disabled={!state || !cfg.enabled}
            onChange={val => patch({ keyRadiusPx: val })}
          />
          <KbSliderTile
            label={t("appearanceKeyGap")}
            value={cfg.keyGapPx}
            min={0}
            max={10}
            step={1}
            unit=" px"
            defaultValue={4}
            disabled={!state || !cfg.enabled}
            onChange={val => patch({ keyGapPx: val })}
          />
          <KbSliderTile
            label={t("appearanceBackdropBlur")}
            value={cfg.backdropBlurPx}
            min={0}
            max={28}
            step={2}
            unit=" px"
            defaultValue={12}
            disabled={!state || !cfg.enabled}
            onChange={val => patch({ backdropBlurPx: val })}
          />
          <KbSliderTile
            label={t("appearanceBgOpacity")}
            value={Math.round(cfg.bgOpacity * 100)}
            min={5}
            max={100}
            step={5}
            unit="%"
            defaultValue={92}
            disabled={!state || !cfg.enabled}
            onChange={val => patch({ bgOpacity: Number((val / 100).toFixed(2)) })}
          />
          <KbSliderTile
            label={t("appearanceKeyOpacity")}
            value={Math.round(cfg.keyOpacity * 100)}
            min={15}
            max={100}
            step={5}
            unit="%"
            defaultValue={94}
            disabled={!state || !cfg.enabled}
            onChange={val => patch({ keyOpacity: Number((val / 100).toFixed(2)) })}
          />
          <KbSliderTile
            label={t("appearancePointerOpacity")}
            value={Math.round(cfg.pointerOpacity * 100)}
            min={0}
            max={100}
            step={5}
            unit="%"
            defaultValue={90}
            disabled={!state || !cfg.enabled}
            onChange={val => patch({ pointerOpacity: Number((val / 100).toFixed(2)) })}
          />
        </div>
      </Card>

      <Card
        title={t("appearanceWallpaperTitle")}
        right={
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <StatusPill ok={Boolean(activeWp)}>{activeWp ? activeWp.name : t("commonNone")}</StatusPill>
            <SegmentedSwitch
              value={cfg.wallpaperFit === "contain" ? "contain" : "cover"}
              disabled={!state || !cfg.enabled || !cfg.wallpaperId}
              options={[
                { id: "cover", label: "Cover" },
                { id: "contain", label: "Contain" },
              ]}
              onChange={(fit) => patch({ wallpaperFit: fit })}
            />
          </div>
        }
      >
        <div className="kb-studio-grid-2" style={{ alignItems: "start" }}>
          <div>
            <div className="kb-muted">{t("appearanceWallpaperDesc")}</div>
            <Focusable style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }} flow-children="row">
              <ActionButton disabled={!state || !cfg.enabled} onClick={() => void pickWallpaper("/home/deck/Pictures")}>
                {t("appearancePickPictures")}
              </ActionButton>
              <ActionButton
                disabled={!state || !cfg.enabled}
                onClick={() => void pickWallpaper("/home/deck/.local/share/Steam/userdata")}
              >
                {t("appearancePickScreenshots")}
              </ActionButton>
              {cfg.wallpaperId && (
                <ActionButton disabled={!state} onClick={() => patch({ wallpaperId: "" })}>
                  {t("appearanceClearWallpaper")}
                </ActionButton>
              )}
            </Focusable>

            {cfg.wallpapers.length > 0 && (
              <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 5 }}>
                {cfg.wallpapers.map(wp => {
                  const isCurrent = wp.id === cfg.wallpaperId;
                  return (
                    <div
                      key={wp.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        padding: "5px 8px",
                        borderRadius: 8,
                        background: "rgba(6, 9, 14, 0.34)",
                        border: `1px solid ${isCurrent ? "rgba(123, 220, 197, 0.45)" : "rgba(255,255,255,0.07)"}`,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div className="kb-list-title" style={{ fontSize: "10.5px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {wp.name}
                        </div>
                        <div className="kb-muted" style={{ fontSize: "9px" }}>{formatBytes(wp.sizeBytes)}</div>
                      </div>
                      <Focusable style={{ display: "flex", gap: 5 }} flow-children="row">
                        <ActionButton
                          variant={isCurrent ? "active" : "primary"}
                          onClick={() => patch({ wallpaperId: isCurrent ? "" : wp.id })}
                        >
                          {isCurrent ? t("repoActive") : t("appearanceUseWallpaper")}
                        </ActionButton>
                        <ActionButton variant="danger" onClick={() => void runAction(() => removeKeyboardWallpaper(wp.id))}>
                          {t("commonDelete")}
                        </ActionButton>
                      </Focusable>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="kb-studio-grid-3" style={{ gridTemplateColumns: "repeat(1, minmax(0, 1fr))" }}>
            <div className="kb-studio-grid-2">
              <KbSliderTile
                label={t("appearanceWallpaperScrim")}
                value={Math.round(cfg.wallpaperScrim * 100)}
                min={0}
                max={90}
                step={5}
                unit="%"
                defaultValue={45}
                disabled={!state || !cfg.enabled || !cfg.wallpaperId}
                onChange={val => patch({ wallpaperScrim: Number((val / 100).toFixed(2)) })}
              />
              <KbSliderTile
                label={t("appearanceWallpaperBlur")}
                value={cfg.wallpaperBlurPx}
                min={0}
                max={20}
                step={1}
                unit=" px"
                defaultValue={2}
                disabled={!state || !cfg.enabled || !cfg.wallpaperId}
                onChange={val => patch({ wallpaperBlurPx: val })}
              />
            </div>
            <KbSliderTile
              label={t("appearanceWallpaperPosY")}
              value={cfg.wallpaperPosY}
              min={0}
              max={100}
              step={5}
              unit="%"
              defaultValue={50}
              disabled={!state || !cfg.enabled || !cfg.wallpaperId}
              onChange={val => patch({ wallpaperPosY: val })}
            />
          </div>
        </div>
      </Card>
    </>
  );
}
