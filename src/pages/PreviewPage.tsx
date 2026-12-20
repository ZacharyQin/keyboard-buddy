import { useRef, useState } from "react";
import { previewCandidates } from "../backend";
import type { PluginState, PreviewResult } from "../types";
import { t } from "../i18n";
import { ActionButton, Card, EmptyState } from "../components";
import { computeCandidateWindow } from "../oskState";

const samples = ["rgzn", "hshwk", "womenzaiwanshenmeyouxi", "guojihua"];
export function PreviewPage({ state }: { state: PluginState | null }) {
  const [input, setInput] = useState("rgzn"); const [traditional, setTraditional] = useState(false); const [result, setResult] = useState<PreviewResult | null>(null); const [error, setError] = useState(""); const [loading, setLoading] = useState(false); const inFlight = useRef(false);
  const run = async (value = input, trad = traditional) => { if (inFlight.current || !value.trim()) return; inFlight.current = true; setLoading(true); setError(""); try { setResult(await previewCandidates(value.trim(), trad)); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { inFlight.current = false; setLoading(false); } };
  const first = result ? computeCandidateWindow(result.candidates.slice(0, 5), 0, result.candidates.length <= 5, 0, 5).entries.filter(Boolean) : []; const second = result ? computeCandidateWindow(result.candidates.slice(5, 10), 1, result.candidates.length <= 10, 0, 5).entries.filter(Boolean) : [];
  return <Card title={t("previewTitle")}>
    <label className="kb-field"><span>{t("previewInput")}</span><input value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void run(); }} /></label>
    <div className="kb-row"><span className="kb-list-title">{t("previewTraditional")}</span><input type="checkbox" checked={traditional} onChange={(e) => { setTraditional(e.target.checked); void run(input, e.target.checked); }} /></div>
    <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 10 }}><ActionButton disabled={loading || !state?.deployed} onClick={() => void run()}>{loading ? t("previewRunning") : t("previewRun")}</ActionButton><span className="kb-muted">{t("previewSamples")}</span>{samples.map((sample) => <ActionButton key={sample} disabled={loading || !state?.deployed} onClick={() => { setInput(sample); void run(sample); }}>{sample}</ActionButton>)}</div>
    {error && <div className="kb-list-desc" style={{ color: "var(--kb-coral)", marginTop: 9 }}>{error}</div>}
    {result ? <><div className="kb-card" style={{ margin: "12px 0 0" }}><div className="kb-kpi-label">{t("previewAuxiliary")}</div><div className="kb-kpi-value">{result.preedit || t("commonNone")}</div></div><div className="kb-card" style={{ margin: "8px 0 0" }}><div className="kb-kpi-label">{t("previewFirst")}</div><div className="kb-kpi-value">{first.length ? first.map((item, index) => `${index + 1}. ${item}`).join("  ") : t("previewNoCandidates")}</div><div className="kb-kpi-label" style={{ marginTop: 9 }}>{t("previewSecond")}</div><div className="kb-kpi-value">{second.length ? second.map((item, index) => `${index + 6}. ${item}`).join("  ") : t("previewNoCandidates")}</div></div></> : <EmptyState>{t("previewNoCandidates")}</EmptyState>}
  </Card>;
}
