import { useEffect, useState } from "react";
import { FaChevronDown, FaChevronUp, FaFileContract } from "react-icons/fa";
import { getLicenses, setMirrorPrefix } from "../backend";
import { ActionButton, Card, EmptyState, FocusGrid, TextInputField } from "../components";
import { t } from "../i18n";
import type { LicenseInfo, PluginState } from "../types";
import { DiagnosticsPanel, StorageUsagePanel, UpdatePanel } from "./MaintenancePanels";

export function LicensesPage({
  state,
  actionBusy = false,
  runAction,
}: {
  state?: PluginState | null;
  actionBusy?: boolean;
  runAction?: (action: () => Promise<PluginState | void>) => Promise<void>;
} = {}) {
  const [info, setInfo] = useState<LicenseInfo | null>(null);
  const [selected, setSelected] = useState<{ name: string; text: string } | null>(null);
  const [showLicenses, setShowLicenses] = useState(false);
  const [showRescue, setShowRescue] = useState(false);
  const [prefixInput, setPrefixInput] = useState(state?.mirrorPrefix || "");

  useEffect(() => {
    if (!showLicenses || info) return;
    void getLicenses().then(setInfo).catch(() => undefined);
  }, [showLicenses, info]);

  useEffect(() => {
    if (state?.mirrorPrefix !== undefined) {
      setPrefixInput(state.mirrorPrefix);
    }
  }, [state?.mirrorPrefix]);

  if (selected) {
    return (
      <Card
        title={selected.name}
        right={
          <ActionButton variant="primary" onClick={() => setSelected(null)}>
            {t("licensesBackList")}
          </ActionButton>
        }
      >
        <div className="kb-code-reader">{selected.text || t("licensesNoDetails")}</div>
      </Card>
    );
  }

  const activeMirror = (state?.mirrorPrefix || "").trim();

  return (
    <>
      <UpdatePanel />
      <StorageUsagePanel state={state} actionBusy={actionBusy} runAction={runAction} />
      <DiagnosticsPanel />

      {runAction && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <FocusGrid style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
            <ActionButton variant="ghost" onClick={() => setShowRescue((prev) => !prev)}>
              {showRescue ? t("mirrorRescueHide") : t("mirrorRescueToggle")}
            </ActionButton>
            <ActionButton
              variant="ghost"
              onClick={() => setShowLicenses((prev) => !prev)}
              ariaLabel={showLicenses ? t("licensesSectionToggleHide") : t("licensesSectionToggleShow")}
            >
              <FaFileContract aria-hidden="true" />{" "}
              {showLicenses ? t("licensesSectionToggleHide") : t("licensesSectionToggleShow")}{" "}
              {showLicenses ? <FaChevronUp aria-hidden="true" /> : <FaChevronDown aria-hidden="true" />}
            </ActionButton>
          </FocusGrid>

          {showRescue && (
            <Card title={t("mirrorRescueToggle")}>
              <div className="kb-list-desc" style={{ marginBottom: 6 }}>
                {t("mirrorRescueHint")}
              </div>
              <div className="kb-muted" style={{ marginBottom: 8 }}>
                {activeMirror ? t("mirrorRescueActive", { url: activeMirror }) : t("mirrorRescueDefault")}
              </div>
              <TextInputField
                label={t("mirrorRescueLabel")}
                prefix="HTTPS"
                mono
                value={prefixInput}
                placeholder={t("mirrorRescuePlaceholder")}
                onChange={setPrefixInput}
              />
              <FocusGrid style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
                {activeMirror && (
                  <ActionButton
                    onClick={() => {
                      setPrefixInput("");
                      void runAction(() => setMirrorPrefix(""));
                    }}
                  >
                    {t("mirrorRescueClear")}
                  </ActionButton>
                )}
                <ActionButton
                  variant="primary"
                  onClick={() => void runAction(() => setMirrorPrefix(prefixInput.trim()))}
                >
                  {t("mirrorRescueSave")}
                </ActionButton>
              </FocusGrid>
            </Card>
          )}
        </div>
      )}

      {!runAction && (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <ActionButton
            variant="ghost"
            onClick={() => setShowLicenses((prev) => !prev)}
            ariaLabel={showLicenses ? t("licensesSectionToggleHide") : t("licensesSectionToggleShow")}
          >
            <FaFileContract aria-hidden="true" />{" "}
            {showLicenses ? t("licensesSectionToggleHide") : t("licensesSectionToggleShow")}{" "}
            {showLicenses ? <FaChevronUp aria-hidden="true" /> : <FaChevronDown aria-hidden="true" />}
          </ActionButton>
        </div>
      )}

      {showLicenses && (
        <>
          <Card title={t("licensesPlugin")}>
            {info?.pluginNotices?.length ? (
              <FocusGrid
                className="kb-studio-grid-2"
                focusable={Boolean(info.pluginNotices.some((item) => Boolean(item.text)))}
              >
                {info.pluginNotices.map((item) => (
                  <div className="kb-bento-tile" key={item.id}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span className="kb-list-title">
                        {item.name}
                        {item.version ? ` ${item.version}` : ""}
                      </span>
                      <span className="kb-mono-tag">{item.license}</span>
                    </div>
                    <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px" }}>
                      {item.source}
                    </div>
                    {item.text && (
                      <div style={{ display: "flex", justifyContent: "flex-end" }}>
                        <ActionButton onClick={() => setSelected({ name: `${item.name} (${item.license})`, text: item.text })}>
                          {t("licensesRead")}
                        </ActionButton>
                      </div>
                    )}
                  </div>
                ))}
              </FocusGrid>
            ) : (
              <EmptyState>{t("commonNone")}</EmptyState>
            )}
            {info?.sourceArchive && (
              <div className="kb-bento-tile" style={{ marginTop: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <span className="kb-list-title">{t("licensesSourceArchiveTitle")}</span>
                  <span className="kb-mono-tag">{info.sourceArchive.name}</span>
                </div>
                <div className="kb-list-desc">{t("licensesSourceArchiveHint")}</div>
                <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px", marginTop: 2 }}>
                  {info.sourceArchive.url}
                </div>
              </div>
            )}
          </Card>

          <Card title={t("licensesRepos")}>
            {info?.repositories.length ? (
              <div className="kb-studio-grid-2">
                {info.repositories.map((item) => (
                  <div className="kb-bento-tile" key={item.id}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span className="kb-list-title">{item.name}</span>
                      <span className="kb-mono-tag">{item.license}</span>
                    </div>
                    <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px" }}>
                      {item.url}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState>{t("commonNone")}</EmptyState>
            )}
          </Card>

          <Card title={t("licensesRuntime")}>
            {info?.runtimeFiles.length ? (
              <FocusGrid className="kb-studio-grid-2">
                {info.runtimeFiles.map((item) => (
                  <div className="kb-bento-tile" key={item.name}>
                    <div className="kb-list-title">{item.name}</div>
                    <div className="kb-list-desc">{item.excerpt.slice(0, 140)}</div>
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                      <ActionButton onClick={() => setSelected({ name: item.name, text: item.excerpt })}>
                        {t("licensesRead")}
                      </ActionButton>
                    </div>
                  </div>
                ))}
              </FocusGrid>
            ) : (
              <EmptyState>{t("licensesNotInstalled")}</EmptyState>
            )}
          </Card>
        </>
      )}
    </>
  );
}
