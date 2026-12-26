import { Focusable } from "@decky/ui";
import { ActionButton, Card, MetricGrid, StatusPill } from "../components";
import { t } from "../i18n";
import { openManager } from "../navigation";
import type { ManagerPageId, PluginState } from "../types";

export function QamDetailSheet({
  page,
  state,
  onClose,
}: {
  page: ManagerPageId;
  state: PluginState | null;
  onClose: () => void;
}) {
  if (!page) return null;
  const active = state?.repositories.find((repo) => repo.id === state.activeRepoId);
  const titleKey: Parameters<typeof t>[0] =
    page === "repos"
      ? "pageReposTitle"
      : page === "swipe"
        ? "pageSwipeTitle"
        : page === "voice"
          ? "pageVoiceTitle"
          : page === "appearance"
          ? "pageAppearanceTitle"
          : page === "runtime"
            ? "pageRuntimeTitle"
            : page === "phrases"
              ? "pagePhrasesTitle"
              : page === "preview"
                ? "pagePreviewTitle"
                : "pageLicensesTitle";

  const metrics =
    page === "repos"
      ? [
          { label: t("qamCurrentSchema"), value: active?.name || t("commonNone") },
          { label: t("qamAddons"), value: state?.enabledAddons.length || 0 },
        ]
      : page === "swipe"
        ? [
            { label: t("swipePinyinIndex"), value: state?.swipe?.pinyinSpellingsCount || 0 },
            { label: t("swipeIpc"), value: state?.swipe?.ipcSocketReady ? t("qamReady") : t("qamNotReady") },
            { label: t("swipeTraceShort"), value: `${state?.swipe?.traceCount ?? 0}/${state?.swipe?.traceMaxCount ?? 5000}` },
          ]
        : page === "voice"
          ? state?.voice?.mode === "local"
            ? [
                {
                  label: t("voiceModeLabel"),
                  value: t("voiceModeLocalShort"),
                },
                {
                  label: t("qamReady"),
                  value: state?.voice?.offlineInstalled ? t("qamReady") : t("qamNotReady"),
                },
              ]
            : [
                {
                  label: t("voiceModeLabel"),
                  value:
                    state?.voice?.provider === "elevenlabs"
                      ? "ElevenLabs"
                      : "OpenAI Compat",
                },
                {
                  label: t("voiceModel"),
                  value: state?.voice?.model || "gpt-4o-mini-transcribe",
                },
                {
                  label: t("voiceApiKey"),
                  value: state?.voice?.hasApiKey
                    ? (state.voice.apiKeyPreview || t("qamReady"))
                    : t("voiceKeyUnset"),
                },
              ]
          : page === "appearance"
          ? [
              {
                label: t("appearanceFloating"),
                value: state?.appearance?.floating
                  ? `${state.appearance.widthPct ?? 54}%`
                  : t("appearanceModeDocked"),
              },
              {
                label: t("appearanceWallpaperTitle"),
                value: state?.appearance?.wallpaperId ? t("commonEnabled") : t("commonNone"),
              },
            ]
          : page === "runtime"
            ? [
                { label: t("qamRuntime"), value: state?.runtime.librimeVersion || t("runtimeNotInstalled") },
                { label: t("statusTask"), value: state?.task.status || t("commonUnknown") },
              ]
            : page === "phrases"
              ? [
                  { label: t("navPhrases"), value: state?.phraseCount || 0 },
                  { label: t("statusIbus"), value: state?.ibus.serviceActive ? t("qamReady") : t("qamNotReady") },
                ]
              : page === "preview"
                ? [
                    { label: t("previewInput"), value: t("previewEngine") },
                    { label: t("qamReady"), value: state?.deployed ? t("commonEnabled") : t("qamNotReady") },
                  ]
                : [
                    { label: t("licensesRepos"), value: state?.repositories.length || 0 },
                    { label: t("licensesRuntime"), value: state?.runtime.installed ? t("qamReady") : t("qamNotReady") },
                  ];

  return (
    <Focusable
      noFocusRing
      onCancel={(event) => {
        event?.stopPropagation?.();
        event?.preventDefault?.();
        onClose();
      }}
    >
      <Card
        title={t(titleKey)}
        className="kb-detail-sheet"
        right={<StatusPill ok={Boolean(state?.enabled)}>{state?.enabled ? t("commonEnabled") : t("commonDisabled")}</StatusPill>}
      >
        <MetricGrid items={metrics} />
        <Focusable style={{ display: "flex", gap: 7, marginTop: 10 }} flow-children="row">
          <ActionButton variant="primary" onClick={() => openManager(page, true)}>{t("qamOpenTab", { name: t(titleKey) })}</ActionButton>
          <ActionButton onClick={onClose}>{t("commonBack")}</ActionButton>
        </Focusable>
      </Card>
    </Focusable>
  );
}
