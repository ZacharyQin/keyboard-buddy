import { openFilePicker, type FileSelectionType } from "@decky/api";
import { Focusable } from "@decky/ui";
import { useEffect, useState } from "react";
import { importLocalRuntime, installRuntime, removeRuntimeBundle, setCdnBaseUrl } from "../backend";
import { ActionButton, Card, confirmDestructive, FocusGrid, MetricGrid, StatusPill, TextInputField } from "../components";
import { t } from "../i18n";
import { formatBytes, isValidSha256, runtimeNeedsUpdate } from "../oskState";
import type { PluginState } from "../types";

const FILE_SELECTION_FILE = 0 as FileSelectionType;

export function RuntimePage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<PluginState | void>) => Promise<void>;
}) {
  const runtime = state?.runtime;
  const [cdn, setCdn] = useState(state?.cdnBaseUrl || "");
  const [direct, setDirect] = useState("");
  const [sha, setSha] = useState("");
  const [local, setLocal] = useState("/home/deck/Downloads/librime-runtime-linux-x86_64.tar.gz");

  useEffect(() => {
    if (state?.cdnBaseUrl !== undefined) setCdn(state.cdnBaseUrl);
  }, [state?.cdnBaseUrl]);

  const pickRuntimeArchive = async () => {
    const res = await openFilePicker(
      FILE_SELECTION_FILE,
      "/home/deck/Downloads",
      true,
      true,
      undefined,
      ["gz", "tgz", "tar", "xz"],
    );
    const chosen = res?.realpath || res?.path;
    if (chosen) setLocal(chosen);
  };

  const remove = () =>
    confirmDestructive({
      title: t("runtimeRemoveTitle"),
      description: t("runtimeRemoveDesc"),
      okText: t("runtimeRemove"),
      cancelText: t("commonCancel"),
      onConfirm: () => void runAction(() => removeRuntimeBundle()),
    });

  const shaOkay = !sha.trim() || isValidSha256(sha);
  const ready = Boolean(runtime && !runtimeNeedsUpdate(runtime));

  return (
    <>
      <Card
        title={t("runtimeHealth")}
        right={
          <FocusGrid style={{ display: "flex", gap: 6, alignItems: "center" }} focusable={Boolean(runtime?.installed)}>
            <StatusPill ok={ready}>{ready ? t("qamReady") : t("qamNotReady")}</StatusPill>
            {runtime?.installed && (
              <ActionButton variant="danger" onClick={remove}>
                {t("runtimeRemove")}
              </ActionButton>
            )}
          </FocusGrid>
        }
      >
        <MetricGrid
          columns={3}
          items={[
            {
              label: runtime?.installed ? t("runtimeInstalled") : t("runtimeNotInstalled"),
              value: runtime
                ? t("runtimeLibrime", { version: runtime.librimeVersion || runtime.version || t("commonUnknown") })
                : t("runtimeNotInstalled"),
            },
            {
              label: t("qamRuntime"),
              value: runtime?.mergedPlugins?.length ? runtime.mergedPlugins.join(", ") : t("runtimeCore"),
            },
            {
              label: t("runtimeArtifact"),
              value: `${runtime?.filename || t("commonUnknown")} · ${formatBytes(runtime?.expectedSize || 0)}`,
            },
          ]}
        />
      </Card>

      <Card title={t("runtimeCdn")}>
        <FocusGrid className="kb-studio-grid-2" style={{ alignItems: "start" }}>
          <div className="kb-bento-tile">
            <TextInputField
              label={t("runtimeCdnLabel")}
              prefix="CDN"
              mono
              value={cdn}
              placeholder={t("runtimeCdnHint")}
              onChange={setCdn}
            />
            <FocusGrid style={{ display: "flex", gap: 7, flexWrap: "wrap", justifyContent: "flex-end" }} focusable={Boolean(cdn.trim())}>
              <ActionButton disabled={!cdn.trim()} onClick={() => void runAction(() => setCdnBaseUrl(cdn.trim()))}>
                {t("runtimeSaveCdn")}
              </ActionButton>
              <ActionButton
                variant="primary"
                disabled={!cdn.trim()}
                onClick={() =>
                  void runAction(async () => {
                    const next = await setCdnBaseUrl(cdn.trim());
                    await installRuntime("", sha.trim() || undefined);
                    return next;
                  })
                }
              >
                {runtime?.installed ? t("runtimeRedownload") : t("runtimeDownload")}
              </ActionButton>
            </FocusGrid>
          </div>

          <div className="kb-bento-tile">
            <TextInputField
              label={t("runtimeOffline")}
              prefix="TAR"
              mono
              value={local}
              placeholder={t("runtimePath")}
              onChange={setLocal}
              trailing={
                <ActionButton variant="ghost" onClick={() => void pickRuntimeArchive()}>
                  {t("commonBrowse")}
                </ActionButton>
              }
            />
            <FocusGrid style={{ display: "flex", gap: 7, flexWrap: "wrap", justifyContent: "flex-end" }} focusable={Boolean(local.trim())}>
              <ActionButton
                variant="primary"
                disabled={!local.trim()}
                onClick={() => void runAction(() => importLocalRuntime(local.trim()))}
              >
                {t("runtimeImport")}
              </ActionButton>
            </FocusGrid>
          </div>
        </FocusGrid>

        <div className="kb-bento-tile" style={{ marginTop: 8 }}>
          <FocusGrid className="kb-studio-grid-2">
            <TextInputField
              label={t("runtimeDirect")}
              prefix="URL"
              mono
              value={direct}
              placeholder="https://.../librime-runtime-linux-x86_64.tar.gz"
              onChange={setDirect}
            />
            <TextInputField
              label={t("runtimeSha")}
              prefix="SHA"
              mono
              invalid={!shaOkay}
              hint={!shaOkay ? t("runtimeShaInvalid") : undefined}
              value={sha}
              placeholder="64-hex SHA-256"
              onChange={setSha}
            />
          </FocusGrid>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <ActionButton
              variant="primary"
              disabled={!direct.trim() || !shaOkay}
              onClick={() => void runAction(() => installRuntime(direct.trim(), sha.trim() || undefined))}
            >
              {t("runtimeDirectInstall")}
            </ActionButton>
          </div>
        </div>
      </Card>
    </>
  );
}
