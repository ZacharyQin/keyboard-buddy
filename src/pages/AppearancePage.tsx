import { openFilePicker, type FileSelectionType } from "@decky/api";
import { Focusable } from "@decky/ui";
import { useEffect, useState, type ReactNode } from "react";
import { kbApp } from "../effect/live.ts";
import { SimulatedOskPreview } from "../appearance/SimulatedOskPreview";
import {
  AccelCurveGlyph,
  BlurGlyph,
  FocalYGlyph,
  FormFactorGlyph,
  GapGlyph,
  HeightGlyph,
  OpacityGlyph,
  PointerGlyph,
  RadiusGlyph,
  StudioNavIcon,
  ThemeSwatchGlyph,
  TriggerPullGlyph,
  WidthGlyph,
} from "../appearance/StudioIcons";
import {
  buildLayoutPresetPatch,
  buildTrackpadPresetPatch,
  DEFAULT_APPEARANCE_CONFIG,
} from "../appearance/themes";
import {
  importKeyboardWallpaper,
  removeKeyboardWallpaper,
} from "../backend.ts";
import { ActionButton, confirmDestructive, FocusGrid, KbSliderTile, LockableFocusable, LockedSection, SegmentedSwitch } from "../components";
import { t } from "../i18n";
import { formatBytes, resolveAppearanceLocks } from "../oskState";
import type {
  AppearanceConfig,
  AppearanceState,
  AppearanceThemeId,
  OskLayoutPresetId,
  PluginState,
  TrackpadCurvePresetId,
} from "../types";

const FILE_SELECTION_FILE = 0 as FileSelectionType;

type StudioDockId = "layout" | "geometry" | "trackpad" | "theme" | "wallpaper";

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
  const draftCfg: AppearanceState = state?.appearance ?? { ...DEFAULT_APPEARANCE_CONFIG, wallpapers: [] };
  const [dock, setDock] = useState<StudioDockId>("layout");

  useEffect(() => {
    return () => {
      void kbApp.flushAppearanceNow();
    };
  }, []);

  const patchLive = (updates: Partial<AppearanceConfig>, flushImmediate = false) => {
    kbApp.patchAppearanceLive(updates, flushImmediate);
  };

  const pickWallpaper = async (startDir: string) => {
    await kbApp.flushAppearanceNow();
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

  const effWidthPct = draftCfg.floating ? draftCfg.widthPct : 100;
  const physicalMm = Math.round(150 * (effWidthPct / 100));

  const activePreset: OskLayoutPresetId = !draftCfg.floating
    ? "native-docked"
    : draftCfg.layoutPreset === "phone-compact" || (draftCfg.compactLayout && draftCfg.widthPct <= 62)
      ? "phone-compact"
      : draftCfg.layoutPreset === "balanced-float" && !draftCfg.compactLayout
        ? "balanced-float"
        : "custom";

  const docks: Array<{ id: StudioDockId; labelKey: Parameters<typeof t>[0]; icon: ReactNode }> = [
    { id: "layout", labelKey: "appearanceDockLayout", icon: <StudioNavIcon kind="layout" /> },
    { id: "geometry", labelKey: "appearanceDockGeometry", icon: <StudioNavIcon kind="geometry" /> },
    { id: "trackpad", labelKey: "appearanceDockTrackpad", icon: <StudioNavIcon kind="trackpad" /> },
    { id: "theme", labelKey: "appearanceDockTheme", icon: <StudioNavIcon kind="theme" /> },
    { id: "wallpaper", labelKey: "appearanceDockWallpaper", icon: <StudioNavIcon kind="wallpaper" /> },
  ];

  const activeTrackpadPreset: TrackpadCurvePresetId | "custom" = !(draftCfg.trackpadDirectEnabled ?? true)
    ? "stock-linear"
    : Math.abs((draftCfg.trackpadScaleX ?? 1.65) - 1.65) < 0.02 &&
        Math.abs((draftCfg.trackpadScaleY ?? 1.55) - 1.55) < 0.02 &&
        Math.abs((draftCfg.trackpadThumbBias ?? 0.06) - 0.06) < 0.02
      ? "direct-sweetspot"
      : Math.abs((draftCfg.trackpadScaleX ?? 1.65) - 1.95) < 0.02 &&
          Math.abs((draftCfg.trackpadScaleY ?? 1.55) - 1.75) < 0.02 &&
          Math.abs((draftCfg.trackpadThumbBias ?? 0.06) - 0.08) < 0.02
        ? "direct-compact"
        : "custom";

  const trackpadPresets: Array<{
    id: TrackpadCurvePresetId;
    kind: "magic" | "agile" | "linear";
    titleKey: Parameters<typeof t>[0];
    badge: string;
  }> = [
    { id: "direct-sweetspot", kind: "magic", titleKey: "trackpadPresetBalanced", badge: t("trackpadBadgeBalanced") },
    { id: "direct-compact", kind: "agile", titleKey: "trackpadPresetAgile", badge: t("trackpadBadgeAgile") },
    { id: "stock-linear", kind: "linear", titleKey: "trackpadPresetLinear", badge: t("trackpadBadgeLinear") },
  ];

  const locks = resolveAppearanceLocks(draftCfg);

  const floatingQuickChips: Array<{
    id: string;
    labelKey: Parameters<typeof t>[0];
    active: boolean;
    icon: ReactNode;
    onToggle: () => void;
  }> = [
    {
      id: "nofocus",
      labelKey: "appearanceChipNoFocus",
      active: Boolean(draftCfg.passiveTouchFocus),
      icon: <StudioNavIcon kind="nofocus" />,
      onToggle: () => patchLive({ passiveTouchFocus: !draftCfg.passiveTouchFocus }, true),
    },
    {
      id: "10col",
      labelKey: "appearanceChip10Col",
      active: Boolean(draftCfg.compactLayout),
      icon: <StudioNavIcon kind="compact" />,
      onToggle: () => patchLive({ compactLayout: !draftCfg.compactLayout, layoutPreset: "custom" }, true),
    },
    {
      id: "drag",
      labelKey: "appearanceChipDrag",
      active: Boolean(draftCfg.dragBarEnabled),
      icon: <StudioNavIcon kind="drag" />,
      onToggle: () => patchLive({ dragBarEnabled: !draftCfg.dragBarEnabled }, true),
    },
  ];

  const presets: Array<{
    id: OskLayoutPresetId;
    kind: "phone" | "balanced" | "docked";
    titleKey: Parameters<typeof t>[0];
    badge: string;
  }> = [
    { id: "phone-compact", kind: "phone", titleKey: "appearancePresetPhone", badge: "54% · 10col" },
    { id: "balanced-float", kind: "balanced", titleKey: "appearancePresetBalanced", badge: "76% · Full" },
    { id: "native-docked", kind: "docked", titleKey: "appearancePresetDocked", badge: "100%" },
  ];

  const themes: Array<{
    id: AppearanceThemeId;
    labelKey: Parameters<typeof t>[0];
    dots: [string, string, string];
  }> = [
    { id: "native-compat", labelKey: "appearanceThemeNative", dots: ["#23262e", "#0e141b", "#62d9f5"] },
    { id: "kb-slate-glass", labelKey: "appearanceThemeSlate", dots: ["#121720", "#202836", "#62d9f5"] },
    { id: "custom", labelKey: "appearanceThemeCustom", dots: [draftCfg.customBackplateColor, draftCfg.customKeyColor, draftCfg.customAccentColor] },
  ];

  return (
    <Focusable className="kb-wysiwyg-studio" flow-children="column">
      {/* Upper Pinned Live Simulator Stage — ALWAYS stays in view while adjusting any slider below */}
      <SimulatedOskPreview cfg={draftCfg} trailEnabled={state?.swipe?.trailEnabled ?? true} onLivePatch={patchLive} />

      {/* Middle Iconic Studio Dock Switcher + Quick Toggle Chips */}
      <FocusGrid className="kb-studio-dockbar">
        <div className="kb-dock-tabs">
          {docks.map((d) => {
            const isAct = dock === d.id;
            return (
              <Focusable
                key={d.id}
                noFocusRing
                className={`kb-dock-tab${isAct ? " active" : ""}`}
                onActivate={() => setDock(d.id)}
                onOKButton={() => setDock(d.id)}
                onClick={() => setDock(d.id)}
                onOKActionDescription={t(d.labelKey)}
                role="tab"
                aria-selected={isAct}
              >
                {d.icon}
                <span>{t(d.labelKey)}</span>
              </Focusable>
            );
          })}
        </div>

        <div className="kb-quick-chips">
          <LockedSection
            locked={!state || locks.floatingGroupLocked}
            inline
            style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
          >
            {floatingQuickChips.map((chip) => (
              <LockableFocusable
                key={chip.id}
                noFocusRing
                className={`kb-icon-chip${chip.active ? " on" : ""}`}
                onActivate={chip.onToggle}
                onOKButton={chip.onToggle}
                onClick={chip.onToggle}
                onOKActionDescription={t(chip.labelKey)}
                role="switch"
                aria-checked={chip.active}
              >
                {chip.icon}
                <span>{t(chip.labelKey)}</span>
              </LockableFocusable>
            ))}
          </LockedSection>

          {!state ? (
            <div className="kb-icon-chip disabled" role="switch" aria-checked={false} aria-disabled="true">
              <StudioNavIcon kind="engine" />
              <span>{t("appearanceChipMaster")}</span>
            </div>
          ) : (
            <Focusable
              noFocusRing
              className={`kb-icon-chip${draftCfg.enabled ? " on" : ""}`}
              onActivate={() => patchLive({ enabled: !draftCfg.enabled }, true)}
              onOKButton={() => patchLive({ enabled: !draftCfg.enabled }, true)}
              onClick={() => patchLive({ enabled: !draftCfg.enabled }, true)}
              onOKActionDescription={t("appearanceChipMaster")}
              role="switch"
              aria-checked={Boolean(draftCfg.enabled)}
            >
              <StudioNavIcon kind="engine" />
              <span>{t("appearanceChipMaster")}</span>
            </Focusable>
          )}
        </div>
      </FocusGrid>

      {/* Lower Active Control Dock — Fits directly below the live keyboard with zero off-screen scrolling */}
      <div className="kb-studio-dock-pane">
        <LockedSection locked={!state || locks.masterLocked} reason={t("lockNeedAppearanceOn")}>
          {dock === "layout" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              <FocusGrid className="kb-studio-grid-3">
                {presets.map((p) => {
                  const isAct = activePreset === p.id;
                  return (
                    <LockableFocusable
                      key={p.id}
                      noFocusRing
                      className={`kb-iconic-card${isAct ? " active" : ""}`}
                      onActivate={() => patchLive(buildLayoutPresetPatch(p.id), true)}
                      onOKButton={() => patchLive(buildLayoutPresetPatch(p.id), true)}
                      onOKActionDescription={t(p.titleKey)}
                      onClick={() => patchLive(buildLayoutPresetPatch(p.id), true)}
                    >
                      <FormFactorGlyph kind={p.kind} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="kb-list-title" style={{ fontSize: "11px" }}>{t(p.titleKey)}</div>
                        <span className="kb-preset-badge" style={{ marginTop: 2, display: "inline-block" }}>{p.badge}</span>
                      </div>
                    </LockableFocusable>
                  );
                })}
              </FocusGrid>

              <LockedSection locked={locks.floatingGroupLocked} reason={t("lockNeedFloatingMode")}>
                <FocusGrid
                  className="kb-studio-grid-2"
                  focusable={Boolean(state && !locks.floatingGroupLocked)}
                >
                  <KbSliderTile
                    icon={<WidthGlyph widthPct={draftCfg.widthPct} />}
                    label={t("appearanceWidthPct")}
                    value={draftCfg.widthPct}
                    min={44}
                    max={100}
                    step={2}
                    unit="%"
                    defaultValue={54}
                    onChange={(val) => patchLive({ widthPct: val, scale: Number((val / 100).toFixed(2)), layoutPreset: "custom" })}
                  />
                  <KbSliderTile
                    icon={<HeightGlyph heightPx={draftCfg.keyHeightPx} />}
                    label={t("appearanceKeyHeight")}
                    value={draftCfg.keyHeightPx}
                    min={30}
                    max={54}
                    step={2}
                    unit=" px"
                    defaultValue={42}
                    onChange={(val) => patchLive({ keyHeightPx: val, layoutPreset: "custom" })}
                  />
                </FocusGrid>
              </LockedSection>
            </div>
          )}

          {dock === "geometry" && (
            <FocusGrid className="kb-studio-grid-3" focusable={Boolean(state && !locks.masterLocked)}>
              <KbSliderTile
                icon={<RadiusGlyph radiusPx={draftCfg.keyRadiusPx} />}
                label={t("appearanceKeyRadius")}
                value={draftCfg.keyRadiusPx}
                min={0}
                max={22}
                step={1}
                unit=" px"
                defaultValue={9}
                onChange={(val) => patchLive({ keyRadiusPx: val })}
              />
              <KbSliderTile
                icon={<GapGlyph gapPx={draftCfg.keyGapPx} />}
                label={t("appearanceKeyGap")}
                value={draftCfg.keyGapPx}
                min={0}
                max={10}
                step={1}
                unit=" px"
                defaultValue={4}
                onChange={(val) => patchLive({ keyGapPx: val })}
              />
              <KbSliderTile
                icon={<BlurGlyph blurPx={draftCfg.backdropBlurPx} />}
                label={t("appearanceBackdropBlur")}
                value={draftCfg.backdropBlurPx}
                min={0}
                max={28}
                step={2}
                unit=" px"
                defaultValue={12}
                onChange={(val) => patchLive({ backdropBlurPx: val })}
              />
              <KbSliderTile
                icon={<OpacityGlyph alpha={draftCfg.bgOpacity} />}
                label={t("appearanceBgOpacity")}
                value={Math.round(draftCfg.bgOpacity * 100)}
                min={5}
                max={100}
                step={5}
                unit="%"
                defaultValue={92}
                onChange={(val) => patchLive({ bgOpacity: Number((val / 100).toFixed(2)) })}
              />
              <KbSliderTile
                icon={<OpacityGlyph alpha={draftCfg.keyOpacity} accent="var(--kb-cyan)" />}
                label={t("appearanceKeyOpacity")}
                value={Math.round(draftCfg.keyOpacity * 100)}
                min={15}
                max={100}
                step={5}
                unit="%"
                defaultValue={94}
                onChange={(val) => patchLive({ keyOpacity: Number((val / 100).toFixed(2)) })}
              />
              <KbSliderTile
                icon={<PointerGlyph alpha={draftCfg.pointerOpacity} />}
                label={t("appearancePointerOpacity")}
                value={Math.round(draftCfg.pointerOpacity * 100)}
                min={0}
                max={100}
                step={5}
                unit="%"
                defaultValue={90}
                onChange={(val) => patchLive({ pointerOpacity: Number((val / 100).toFixed(2)) })}
              />
            </FocusGrid>
          )}

          {dock === "trackpad" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              <FocusGrid className="kb-studio-grid-3">
                {trackpadPresets.map((p) => {
                  const isAct = activeTrackpadPreset === p.id;
                  return (
                    <LockableFocusable
                      key={p.id}
                      noFocusRing
                      className={`kb-iconic-card${isAct ? " active" : ""}`}
                      onActivate={() => patchLive(buildTrackpadPresetPatch(p.id), true)}
                      onOKButton={() => patchLive(buildTrackpadPresetPatch(p.id), true)}
                      onOKActionDescription={t(p.titleKey)}
                      onClick={() => patchLive(buildTrackpadPresetPatch(p.id), true)}
                    >
                      <AccelCurveGlyph kind={p.kind} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="kb-list-title" style={{ fontSize: "11px" }}>{t(p.titleKey)}</div>
                        <span className="kb-preset-badge" style={{ marginTop: 2, display: "inline-block" }}>{p.badge}</span>
                      </div>
                    </LockableFocusable>
                  );
                })}
              </FocusGrid>

              <LockedSection locked={locks.directTrackpadGroupLocked} reason={t("lockNeedDirectTrackpad")}>
                <FocusGrid
                  className="kb-studio-grid-3"
                  focusable={Boolean(state && !locks.directTrackpadGroupLocked)}
                >
                  <KbSliderTile
                    icon={<WidthGlyph widthPct={Math.min(100, Math.round(44 + ((draftCfg.trackpadScaleX ?? 1.65) - 1.0) * 40))} />}
                    label={t("trackpadScaleXLabel")}
                    value={Math.round((draftCfg.trackpadScaleX ?? 1.65) * 100)}
                    min={100}
                    max={240}
                    step={5}
                    unit="%"
                    defaultValue={165}
                    onChange={(val) => patchLive({ trackpadDirectEnabled: true, trackpadScaleX: Number((val / 100).toFixed(2)) })}
                  />
                  <KbSliderTile
                    icon={<HeightGlyph heightPx={Math.min(54, Math.round(30 + ((draftCfg.trackpadScaleY ?? 1.55) - 1.0) * 20))} />}
                    label={t("trackpadScaleYLabel")}
                    value={Math.round((draftCfg.trackpadScaleY ?? 1.55) * 100)}
                    min={100}
                    max={220}
                    step={5}
                    unit="%"
                    defaultValue={155}
                    onChange={(val) => patchLive({ trackpadDirectEnabled: true, trackpadScaleY: Number((val / 100).toFixed(2)) })}
                  />
                  <KbSliderTile
                    icon={<PointerGlyph alpha={0.95} />}
                    label={t("trackpadBiasLabel")}
                    value={Math.round((draftCfg.trackpadThumbBias ?? 0.06) * 100)}
                    min={-18}
                    max={18}
                    step={1}
                    unit="%"
                    defaultValue={6}
                    onChange={(val) => patchLive({ trackpadDirectEnabled: true, trackpadThumbBias: Number((val / 100).toFixed(2)) })}
                  />
                </FocusGrid>
              </LockedSection>

              <FocusGrid focusable={Boolean(state && !locks.masterLocked)}>
                <KbSliderTile
                  icon={<TriggerPullGlyph pullPct={draftCfg.trackpadTriggerSoftPullPct ?? 35} />}
                  label={t("trackpadTriggerPullLabel")}
                  value={draftCfg.trackpadTriggerSoftPullPct ?? 35}
                  min={15}
                  max={95}
                  step={5}
                  unit="%"
                  defaultValue={35}
                  onChange={(val) => patchLive({ trackpadTriggerSoftPullPct: val })}
                />
              </FocusGrid>
            </div>
          )}

          {dock === "theme" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <FocusGrid className="kb-studio-grid-3">
                {themes.map((item) => {
                  const isAct = draftCfg.themeId === item.id;
                  return (
                    <LockableFocusable
                      key={item.id}
                      noFocusRing
                      className={`kb-iconic-card${isAct ? " active" : ""}`}
                      onActivate={() => patchLive({ themeId: item.id }, true)}
                      onOKButton={() => patchLive({ themeId: item.id }, true)}
                      onOKActionDescription={t(item.labelKey)}
                      onClick={() => patchLive({ themeId: item.id }, true)}
                    >
                      <ThemeSwatchGlyph dots={item.dots} />
                      <span className="kb-list-title" style={{ fontSize: "10.8px" }}>{t(item.labelKey)}</span>
                    </LockableFocusable>
                  );
                })}
              </FocusGrid>

              <FocusGrid style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {CURATED_ORIGINAL_TRIADS.map((triad) => {
                  const activeTriad =
                    draftCfg.themeId === "custom" &&
                    draftCfg.customAccentColor.toLowerCase() === triad.accent.toLowerCase();
                  const pick = () =>
                    patchLive(
                      {
                        themeId: "custom",
                        customAccentColor: triad.accent,
                        customBackplateColor: triad.backplate,
                        customKeyColor: triad.key,
                      },
                      true,
                    );
                  return (
                    <LockableFocusable
                      key={triad.id}
                      noFocusRing
                      className={`kb-color-chip${activeTriad ? " active" : ""}`}
                      onActivate={pick}
                      onOKButton={pick}
                      onClick={pick}
                    >
                      <i className="kb-swatch-dot" style={{ background: triad.accent }} />
                      {t(triad.labelKey)}
                    </LockableFocusable>
                  );
                })}
              </FocusGrid>
            </div>
          )}

          {dock === "wallpaper" && (
            <div className="kb-wallpaper-dock">
              <div className="kb-bento-tile" style={{ gap: 6, padding: "8px 10px" }}>
                <FocusGrid
                  style={{ display: "flex", gap: 5, flexWrap: "wrap", alignItems: "center" }}
                  focusable={Boolean(state && !locks.masterLocked)}
                >
                  <ActionButton
                    variant="primary"
                    onClick={() => void pickWallpaper("/home/deck/Pictures")}
                  >
                    {t("appearancePickPicturesShort")}
                  </ActionButton>
                  <ActionButton
                    onClick={() => void pickWallpaper("/home/deck/.local/share/Steam/userdata")}
                  >
                    {t("appearancePickScreenshotsShort")}
                  </ActionButton>
                  {draftCfg.wallpaperId && (
                    <ActionButton onClick={() => patchLive({ wallpaperId: "" }, true)}>
                      {t("appearanceClearShort")}
                    </ActionButton>
                  )}
                </FocusGrid>

                {draftCfg.wallpapers.length > 0 && (
                  <FocusGrid className="kb-wp-strip" focusable={Boolean(state && !locks.masterLocked)}>
                    {draftCfg.wallpapers.map((wp) => {
                      const isCurrent = wp.id === draftCfg.wallpaperId;
                      const toggleWp = () => patchLive({ wallpaperId: isCurrent ? "" : wp.id }, true);
                      const deleteWp = () =>
                        confirmDestructive({
                          title: t("storageWallpaperRemoveTitle"),
                          description: t("storageWallpaperRemoveDescFmt", { name: wp.name }),
                          cascadeItems: [
                            t(isCurrent ? "storageWallpaperCascadeActive" : "storageWallpaperCascadeInactive"),
                          ],
                          okText: t("commonDelete"),
                          cancelText: t("commonCancel"),
                          onConfirm: () => void runAction(() => removeKeyboardWallpaper(wp.id)),
                        });
                      return (
                        <div key={wp.id} className={`kb-wp-pill${isCurrent ? " active" : ""}`}>
                          {locks.masterLocked ? (
                            <div className="kb-wp-name" aria-disabled="true">
                              {wp.name} · {formatBytes(wp.sizeBytes)}
                            </div>
                          ) : (
                            <Focusable
                              noFocusRing
                              className="kb-wp-name"
                              role="button"
                              onActivate={toggleWp}
                              onOKButton={toggleWp}
                              onOKActionDescription={wp.name}
                              onClick={toggleWp}
                              aria-pressed={isCurrent}
                            >
                              {wp.name} · {formatBytes(wp.sizeBytes)}
                            </Focusable>
                          )}
                          {locks.masterLocked ? (
                            <div className="kb-wp-del" aria-disabled="true">×</div>
                          ) : (
                            <Focusable
                              noFocusRing
                              className="kb-wp-del"
                              role="button"
                              aria-label={t("commonDelete")}
                              onActivate={deleteWp}
                              onOKButton={deleteWp}
                              onOKActionDescription={t("commonDelete")}
                              onClick={deleteWp}
                            >
                              ×
                            </Focusable>
                          )}
                        </div>
                      );
                    })}
                  </FocusGrid>
                )}
              </div>

              <LockedSection locked={locks.wallpaperGroupLocked} reason={t("lockNeedWallpaperSelected")}>
                <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                  <FocusGrid focusable={Boolean(state && !locks.wallpaperGroupLocked)}>
                    <SegmentedSwitch
                      value={draftCfg.wallpaperFit === "contain" ? "contain" : "cover"}
                      options={[
                        { id: "cover", label: "Cover" },
                        { id: "contain", label: "Contain" },
                      ]}
                      onChange={(fit) => patchLive({ wallpaperFit: fit }, true)}
                    />
                  </FocusGrid>

                  <FocusGrid
                    className="kb-studio-grid-3"
                    focusable={Boolean(state && !locks.wallpaperGroupLocked)}
                  >
                    <KbSliderTile
                      icon={<OpacityGlyph alpha={draftCfg.wallpaperScrim} accent="var(--kb-amber)" />}
                      label={t("appearanceWallpaperScrim")}
                      value={Math.round(draftCfg.wallpaperScrim * 100)}
                      min={0}
                      max={90}
                      step={5}
                      unit="%"
                      defaultValue={45}
                      onChange={(val) => patchLive({ wallpaperScrim: Number((val / 100).toFixed(2)) })}
                    />
                    <KbSliderTile
                      icon={<BlurGlyph blurPx={draftCfg.wallpaperBlurPx} />}
                      label={t("appearanceWallpaperBlur")}
                      value={draftCfg.wallpaperBlurPx}
                      min={0}
                      max={24}
                      step={1}
                      unit=" px"
                      defaultValue={0}
                      onChange={(val) => patchLive({ wallpaperBlurPx: val })}
                    />
                    <KbSliderTile
                      icon={<FocalYGlyph posY={draftCfg.wallpaperPosY} />}
                      label={t("appearanceWallpaperPosY")}
                      value={draftCfg.wallpaperPosY}
                      min={0}
                      max={100}
                      step={5}
                      unit="%"
                      defaultValue={50}
                      onChange={(val) => patchLive({ wallpaperPosY: val })}
                    />
                  </FocusGrid>
                </div>
              </LockedSection>
            </div>
          )}
        </LockedSection>
      </div>
    </Focusable>
  );
}
