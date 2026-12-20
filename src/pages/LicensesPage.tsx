import { useEffect, useState } from "react";
import { getLicenses } from "../backend";
import type { LicenseInfo } from "../types";
import { t } from "../i18n";
import { ActionButton, Card, EmptyState } from "../components";

export function LicensesPage() {
  const [info, setInfo] = useState<LicenseInfo | null>(null); const [selected, setSelected] = useState<{ name: string; text: string } | null>(null);
  useEffect(() => { void getLicenses().then(setInfo).catch(() => undefined); }, []);
  if (selected) return <Card title={selected.name}><div style={{ whiteSpace: "pre-wrap", lineHeight: 1.5, fontSize: 10 }}>{selected.text || t("licensesNoDetails")}</div><div style={{ marginTop: 12 }}><ActionButton onClick={() => setSelected(null)}>{t("licensesBackList")}</ActionButton></div></Card>;
  return <><Card title={t("licensesRepos")}>{info?.repositories.length ? info.repositories.map((item) => <div className="kb-row" key={item.id}><div><div className="kb-list-title">{item.name}</div><div className="kb-list-desc">{item.license} · {item.url}</div></div></div>) : <EmptyState>{t("commonNone")}</EmptyState>}</Card><Card title={t("licensesRuntime")}>{info?.runtimeFiles.length ? info.runtimeFiles.map((item) => <div className="kb-row" key={item.name}><div><div className="kb-list-title">{item.name}</div><div className="kb-list-desc">{item.excerpt.slice(0, 180)}</div></div><ActionButton onClick={() => setSelected({ name: item.name, text: item.excerpt })}>{t("licensesRead")}</ActionButton></div>) : <EmptyState>{t("licensesNotInstalled")}</EmptyState>}</Card></>;
}
