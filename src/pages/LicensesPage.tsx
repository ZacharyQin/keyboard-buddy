import { useEffect, useState } from "react";
import { getLicenses } from "../backend";
import { ActionButton, Card, EmptyState } from "../components";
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
        right={<ActionButton onClick={() => setSelected(null)}>{t("licensesBackList")}</ActionButton>}
      >
        <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.5, fontSize: 10, color: "var(--kb-text-2)" }}>
          {selected.text || t("licensesNoDetails")}
        </div>
      </Card>
    );
  }

  return (
    <>
      <Card title={t("licensesPlugin")}>
        {info?.pluginNotices?.length ? (
          info.pluginNotices.map((item) => (
            <div className="kb-row" key={item.id}>
              <div style={{ minWidth: 0, flex: "1 1 0" }}>
                <div className="kb-list-title">
                  {item.name}
                  {item.version ? ` ${item.version}` : ""}
                </div>
                <div className="kb-list-desc">
                  {item.license} · {item.source}
                </div>
              </div>
              {item.text && (
                <ActionButton onClick={() => setSelected({ name: `${item.name} (${item.license})`, text: item.text })}>
                  {t("licensesRead")}
                </ActionButton>
              )}
            </div>
          ))
        ) : (
          <EmptyState>{t("commonNone")}</EmptyState>
        )}
      </Card>

      <Card title={t("licensesRepos")}>
        {info?.repositories.length ? (
          info.repositories.map((item) => (
            <div className="kb-row" key={item.id}>
              <div style={{ minWidth: 0 }}>
                <div className="kb-list-title">{item.name}</div>
                <div className="kb-list-desc">
                  {item.license} · {item.url}
                </div>
              </div>
            </div>
          ))
        ) : (
          <EmptyState>{t("commonNone")}</EmptyState>
        )}
      </Card>

      <Card title={t("licensesRuntime")}>
        {info?.runtimeFiles.length ? (
          info.runtimeFiles.map((item) => (
            <div className="kb-row" key={item.name}>
              <div style={{ minWidth: 0, flex: "1 1 0" }}>
                <div className="kb-list-title">{item.name}</div>
                <div className="kb-list-desc">{item.excerpt.slice(0, 180)}</div>
              </div>
              <ActionButton onClick={() => setSelected({ name: item.name, text: item.excerpt })}>
                {t("licensesRead")}
              </ActionButton>
            </div>
          ))
        ) : (
          <EmptyState>{t("licensesNotInstalled")}</EmptyState>
        )}
      </Card>
    </>
  );
}
