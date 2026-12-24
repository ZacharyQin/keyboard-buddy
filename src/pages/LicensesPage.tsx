import { useEffect, useState } from "react";
import { getLicenses } from "../backend";
import { ActionButton, Card, EmptyState, FocusGrid } from "../components";
import { t } from "../i18n";
import type { LicenseInfo } from "../types";

export function LicensesPage() {
  const [info, setInfo] = useState<LicenseInfo | null>(null);
  const [selected, setSelected] = useState<{ name: string; text: string } | null>(null);

  useEffect(() => {
    void getLicenses().then(setInfo).catch(() => undefined);
  }, []);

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

  return (
    <>
      <Card title={t("licensesPlugin")}>
        {info?.pluginNotices?.length ? (
          <FocusGrid className="kb-studio-grid-2" focusable={Boolean(info.pluginNotices.some((item) => Boolean(item.text)))}>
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
  );
}
