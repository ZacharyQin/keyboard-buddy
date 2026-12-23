import { openFilePicker, type FileSelectionType } from "@decky/api";
const FILE_SELECTION_FILE = 0 as FileSelectionType;
import { Focusable, SliderField } from "@decky/ui";
import { useEffect, useState } from "react";
import {
  importKeyboardWallpaper,
  removeKeyboardWallpaper,
  setAppearanceConfig,
} from "../backend";
import { DEFAULT_APPEARANCE_CONFIG } from "../appearance/themes";
import { ActionButton, Card, StatusPill, TextInputField, ToggleRow } from "../components";
import { t } from "../i18n";
import { formatBytes } from "../oskState";
import type { AppearanceConfig, AppearanceThemeId, OskAnchorPreset, PluginState } from "../types";

const ANCHOR_ITEMS: Array<{ id: OskAnchorPreset; labelKey: Parameters<typeof t>[0] }> = [
  { id: "center-bottom", labelKey: "appearanceAnchorBottom" },
  { id: "center-top", labelKey: "appearanceAnchorTop" },
  { id: "lower-left", labelKey: "appearanceAnchorLowerLeft" },
  { id: "lower-right", labelKey: "appearanceAnchorLowerRight" },
  { id: "upper-left", labelKey: "appearanceAnchorUpperLeft" },
  { id: "upper-right", labelKey: "appearanceAnchorUpperRight" },
];

const THEME_ITEMS: Array<{ id: AppearanceThemeId; labelKey: Parameters<typeof t>[0] }> = [
  { id: "native-compat", labelKey: "appearanceThemeNative" },
  { id: "kb-slate-glass", labelKey: "appearanceThemeSlate" },
  { id: "custom", labelKey: "appearanceThemeCustom" },
];

export function AppearancePage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<PluginState | void>) => Promise<void>;
}) {
  const cfg = state?.appearance ?? { ...DEFAULT_APPEARANCE_CONFIG, wallpapers: [] };
  const [accentHex, setAccentHex] = useState(cfg.customAccentColor);
  const [backHex, setBackHex] = useState(cfg.customBackplateColor);
  const [keyHex, setKeyHex] = useState(cfg.customKeyColor);

  useEffect(() => {
    setAccentHex(cfg.customAccentColor);
    setBackHex(cfg.customBackplateColor);
    setKeyHex(cfg.customKeyColor);
  }, [cfg.customAccentColor, cfg.customBackplateColor, cfg.customKeyColor]);

  const patch = (updates: Partial<AppearanceConfig>) => {
    void runAction(() => setAppearanceConfig(updates));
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

  const activeWp = cfg.wallpapers.find(w => w.id === cfg.wallpaperId);
  const validHex = (v: string) => /^#[0-9a-fA-F]{6}$/.test(v.trim());

  return (
    <>
      <Card
        title={t("appearanceLayoutTitle")}
        right={
          <StatusPill ok={Boolean(cfg.enabled)}>
            {cfg.floating ? t("appearanceModeFloating") : t("appearanceModeDocked")}
          </StatusPill>
        }
      >
        <ToggleRow
          title={t("appearanceEnable")}
          description={t("appearanceEnableDesc")}
          checked={Boolean(cfg.enabled)}
          disabled={!state}
          onChange={next => patch({ enabled: next })}
        />
        <ToggleRow
          title={t("appearanceFloating")}
          description={t("appearanceFloatingDesc")}
          checked={Boolean(cfg.floating)}
          disabled={!state || !cfg.enabled}
          onChange={next => patch({ floating: next })}
        />
        <ToggleRow
          title={t("appearanceDragBar")}
          description={t("appearanceDragBarDesc")}
          checked={Boolean(cfg.dragBarEnabled)}
          disabled={!state || !cfg.enabled || !cfg.floating}
          onChange={next => patch({ dragBarEnabled: next })}
        />
        <SliderField
          label={t("appearanceScale")}
          description={t("appearanceScaleDesc")}
          value={Math.round(cfg.scale * 100)}
          min={55}
          max={115}
          step={5}
          resetValue={85}
          showValue
          valueSuffix="%"
          disabled={!state || !cfg.enabled || !cfg.floating}
          onChange={val => patch({ scale: Number((val / 100).toFixed(2)) })}
        />
        <div className="kb-list-desc" style={{ marginTop: 8 }}>
          {t("appearanceAnchorLabel")}
          {cfg.anchor === "custom" ? ` · ${t("appearanceAnchorCustom")}` : ""}
        </div>
        <Focusable style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 8 }} flow-children="row">
          {ANCHOR_ITEMS.map(item => (
            <ActionButton
              key={item.id}
              className={cfg.anchor === item.id ? "kb-rail-current" : ""}
              disabled={!state || !cfg.enabled || !cfg.floating}
              onClick={() => patch({ anchor: item.id })}
            >
              {t(item.labelKey)}
            </ActionButton>
          ))}
          <ActionButton
            disabled={!state || !cfg.enabled}
            onClick={() =>
              patch({
                scale: DEFAULT_APPEARANCE_CONFIG.scale,
                anchor: "center-bottom",
                customX: DEFAULT_APPEARANCE_CONFIG.customX,
                customY: DEFAULT_APPEARANCE_CONFIG.customY,
              })
            }
          >
            {t("appearanceResetLayout")}
          </ActionButton>
        </Focusable>
      </Card>

      <Card title={t("appearanceThemeTitle")}>
        <div className="kb-list-desc">{t("appearanceThemeDesc")}</div>
        <Focusable style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 8, marginBottom: 8 }} flow-children="row">
          {THEME_ITEMS.map(item => (
            <ActionButton
              key={item.id}
              className={cfg.themeId === item.id ? "kb-rail-current" : ""}
              disabled={!state || !cfg.enabled}
              onClick={() => patch({ themeId: item.id })}
            >
              {t(item.labelKey)}
            </ActionButton>
          ))}
        </Focusable>

        {cfg.themeId === "custom" && (
          <div style={{ marginBottom: 10 }}>
            <TextInputField label={t("appearanceCustomAccent")} value={accentHex} placeholder="#62d9f5" onChange={setAccentHex} />
            <TextInputField label={t("appearanceCustomBackplate")} value={backHex} placeholder="#181d26" onChange={setBackHex} />
            <TextInputField label={t("appearanceCustomKey")} value={keyHex} placeholder="#232a36" onChange={setKeyHex} />
            <div style={{ marginTop: 8 }}>
              <ActionButton
                disabled={!validHex(accentHex) || !validHex(backHex) || !validHex(keyHex)}
                onClick={() =>
                  patch({
                    customAccentColor: accentHex.trim(),
                    customBackplateColor: backHex.trim(),
                    customKeyColor: keyHex.trim(),
                  })
                }
              >
                {t("appearanceApplyColors")}
              </ActionButton>
            </div>
          </div>
        )}

        <SliderField
          label={t("appearanceBgOpacity")}
          value={Math.round(cfg.bgOpacity * 100)}
          min={5}
          max={100}
          step={5}
          resetValue={92}
          showValue
          valueSuffix="%"
          disabled={!state || !cfg.enabled}
          onChange={val => patch({ bgOpacity: Number((val / 100).toFixed(2)) })}
        />
        <SliderField
          label={t("appearanceKeyOpacity")}
          value={Math.round(cfg.keyOpacity * 100)}
          min={15}
          max={100}
          step={5}
          resetValue={94}
          showValue
          valueSuffix="%"
          disabled={!state || !cfg.enabled}
          onChange={val => patch({ keyOpacity: Number((val / 100).toFixed(2)) })}
        />
        <SliderField
          label={t("appearancePointerOpacity")}
          value={Math.round(cfg.pointerOpacity * 100)}
          min={0}
          max={100}
          step={5}
          resetValue={90}
          showValue
          valueSuffix="%"
          disabled={!state || !cfg.enabled}
          onChange={val => patch({ pointerOpacity: Number((val / 100).toFixed(2)) })}
        />
        <SliderField
          label={t("appearanceBackdropBlur")}
          value={cfg.backdropBlurPx}
          min={0}
          max={28}
          step={2}
          resetValue={12}
          showValue
          valueSuffix=" px"
          disabled={!state || !cfg.enabled}
          onChange={val => patch({ backdropBlurPx: Math.round(val) })}
        />
        <SliderField
          label={t("appearanceKeyRadius")}
          value={cfg.keyRadiusPx}
          min={0}
          max={22}
          step={1}
          resetValue={8}
          showValue
          valueSuffix=" px"
          disabled={!state || !cfg.enabled}
          onChange={val => patch({ keyRadiusPx: Math.round(val) })}
        />
        <SliderField
          label={t("appearanceKeyGap")}
          description={t("appearanceKeyGapDesc")}
          value={cfg.keyGapPx}
          min={0}
          max={10}
          step={1}
          resetValue={3}
          showValue
          valueSuffix=" px"
          disabled={!state || !cfg.enabled}
          onChange={val => patch({ keyGapPx: Math.round(val) })}
        />
      </Card>

      <Card
        title={t("appearanceWallpaperTitle")}
        right={
          <StatusPill ok={Boolean(activeWp)}>
            {activeWp ? activeWp.name : t("commonNone")}
          </StatusPill>
        }
      >
        <div className="kb-list-desc">{t("appearanceWallpaperDesc")}</div>
        <Focusable style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 10 }} flow-children="row">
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
          <div style={{ marginTop: 10 }}>
            <div className="kb-list-desc">{t("appearanceSavedWallpapers", { count: cfg.wallpapers.length })}</div>
            {cfg.wallpapers.map(wp => {
              const isCurrent = wp.id === cfg.wallpaperId;
              return (
                <div className="kb-row" key={wp.id} style={{ marginTop: 6 }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="kb-list-title" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                      {wp.name}
                    </div>
                    <div className="kb-muted">{formatBytes(wp.sizeBytes)}</div>
                  </div>
                  <Focusable style={{ display: "flex", gap: 6 }} flow-children="row">
                    <ActionButton
                      className={isCurrent ? "kb-rail-current" : ""}
                      onClick={() => patch({ wallpaperId: isCurrent ? "" : wp.id })}
                    >
                      {isCurrent ? t("repoActive") : t("appearanceUseWallpaper")}
                    </ActionButton>
                    <ActionButton onClick={() => void runAction(() => removeKeyboardWallpaper(wp.id))}>
                      {t("commonDelete")}
                    </ActionButton>
                  </Focusable>
                </div>
              );
            })}
          </div>
        )}

        <SliderField
          label={t("appearanceWallpaperScrim")}
          value={Math.round(cfg.wallpaperScrim * 100)}
          min={0}
          max={90}
          step={5}
          resetValue={45}
          showValue
          valueSuffix="%"
          disabled={!state || !cfg.enabled || !cfg.wallpaperId}
          onChange={val => patch({ wallpaperScrim: Number((val / 100).toFixed(2)) })}
        />
        <SliderField
          label={t("appearanceWallpaperBlur")}
          value={cfg.wallpaperBlurPx}
          min={0}
          max={20}
          step={1}
          resetValue={2}
          showValue
          valueSuffix=" px"
          disabled={!state || !cfg.enabled || !cfg.wallpaperId}
          onChange={val => patch({ wallpaperBlurPx: Math.round(val) })}
        />
        <SliderField
          label={t("appearanceWallpaperPosY")}
          value={cfg.wallpaperPosY}
          min={0}
          max={100}
          step={5}
          resetValue={50}
          showValue
          valueSuffix="%"
          disabled={!state || !cfg.enabled || !cfg.wallpaperId}
          onChange={val => patch({ wallpaperPosY: Math.round(val) })}
        />
        <Focusable style={{ display: "flex", gap: 7, marginTop: 8 }} flow-children="row">
          <ActionButton
            className={cfg.wallpaperFit === "cover" ? "kb-rail-current" : ""}
            disabled={!state || !cfg.enabled || !cfg.wallpaperId}
            onClick={() => patch({ wallpaperFit: "cover" })}
          >
            {t("appearanceFitCover")}
          </ActionButton>
          <ActionButton
            className={cfg.wallpaperFit === "contain" ? "kb-rail-current" : ""}
            disabled={!state || !cfg.enabled || !cfg.wallpaperId}
            onClick={() => patch({ wallpaperFit: "contain" })}
          >
            {t("appearanceFitContain")}
          </ActionButton>
        </Focusable>
      </Card>
    </>
  );
}
