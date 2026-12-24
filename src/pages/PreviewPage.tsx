import { Focusable } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import { previewCandidates } from "../backend";
import { ActionButton, Card, EmptyState, FocusGrid, SegmentedSwitch, StatusPill, TextInputField } from "../components";
import { t } from "../i18n";
import { computeCandidateWindow } from "../oskState";
import type { PluginState, PreviewResult } from "../types";

const SAMPLES = ["rgzn", "hshwk", "womenzaiwanshenmeyouxi", "guojihua"];

export function PreviewPage({ state }: { state: PluginState | null }) {
  const [input, setInput] = useState("rgzn");
  const [traditional, setTraditional] = useState(false);
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const inFlight = useRef(false);
  const autoRan = useRef(false);

  const run = async (value = input, trad = traditional) => {
    if (inFlight.current || !value.trim()) return;
    inFlight.current = true;
    setLoading(true);
    setError("");
    try {
      setResult(await previewCandidates(value.trim(), trad));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  };

  useEffect(() => {
    if (state?.deployed && !autoRan.current && !result) {
      autoRan.current = true;
      void run(input, traditional);
    }
  }, [state?.deployed]);

  const firstSlots = result
    ? computeCandidateWindow(result.candidates.slice(0, 5), 0, result.candidates.length <= 5, 0, 5).entries
    : [];
  const secondSlots = result
    ? computeCandidateWindow(result.candidates.slice(5, 10), 1, result.candidates.length <= 10, 0, 5).entries
    : [];

  return (
    <Card
      title={t("previewTitle")}
      right={
        <div style={{ display: "flex", gap: 7, alignItems: "center", flexWrap: "wrap" }}>
          <StatusPill ok={Boolean(state?.deployed)}>
            {t("previewEngine")} · {state?.deployed ? t("qamReady") : t("qamNotReady")}
          </StatusPill>
          <SegmentedSwitch
            value={traditional ? "trad" : "simp"}
            options={[
              { id: "simp", label: t("previewSimplifiedShort") },
              { id: "trad", label: t("previewTraditionalShort") },
            ]}
            onChange={(mode) => {
              const nextTrad = mode === "trad";
              setTraditional(nextTrad);
              if (state?.deployed && input.trim()) void run(input, nextTrad);
            }}
          />
        </div>
      }
    >
      <FocusGrid className="kb-studio-grid-2" style={{ alignItems: "stretch" }}>
        <TextInputField
          label={t("previewInput")}
          prefix="PY"
          mono
          value={input}
          placeholder={t("previewInputPlaceholder")}
          onChange={setInput}
          onEnter={() => void run()}
          trailing={
            <ActionButton
              variant="primary"
              disabled={loading || !state?.deployed || !input.trim()}
              onClick={() => void run()}
            >
              {loading ? t("previewRunning") : t("previewRun")}
            </ActionButton>
          }
        />

        <div className="kb-bento-tile">
          <div className="kb-field-top">
            <span className="kb-field-label">{t("previewSamples")}</span>
            {result && (
              <span className="kb-field-hint">
                {t("previewCandidateCount", { count: result.candidates.length })}
              </span>
            )}
          </div>
          <FocusGrid style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }} focusable={Boolean(!loading && state?.deployed)}>
            {SAMPLES.map((sample) => {
              const isCurrent = input.trim() === sample;
              return (
                <ActionButton
                  key={sample}
                  variant={isCurrent ? "active" : "ghost"}
                  disabled={loading || !state?.deployed}
                  onClick={() => {
                    setInput(sample);
                    void run(sample);
                  }}
                >
                  <span style={{ fontFamily: "var(--kb-mono)", fontSize: "10.5px" }}>{sample}</span>
                </ActionButton>
              );
            })}
          </FocusGrid>
        </div>
      </FocusGrid>

      {error && (
        <div className="kb-list-desc" style={{ color: "var(--kb-coral)", marginTop: 8 }}>
          {error}
        </div>
      )}

      {result ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
          <div className="kb-bento-tile highlight" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <div className="kb-kpi-label" style={{ margin: 0 }}>{t("previewAuxiliary")}</div>
            <span className="kb-mono-tag" style={{ fontSize: "11px", padding: "2px 9px" }}>
              {result.preedit || input || t("commonNone")}
            </span>
          </div>

          <div className="kb-bento-tile">
            <div className="kb-kpi-label" style={{ marginBottom: 2 }}>{t("previewFirst")}</div>
            <div className="kb-cand-strip">
              {Array.from({ length: 5 }, (_, idx) => {
                const word = firstSlots[idx] || "";
                return (
                  <div
                    key={idx}
                    className={`kb-cand-key${idx === 0 && word ? " primary" : ""}${!word ? " empty" : ""}`}
                  >
                    <span className="kb-cand-idx">{idx + 1}</span>
                    <span className="kb-cand-word">{word || "·"}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="kb-bento-tile">
            <div className="kb-kpi-label" style={{ marginBottom: 2 }}>{t("previewSecond")}</div>
            <div className="kb-cand-strip">
              {Array.from({ length: 5 }, (_, idx) => {
                const word = secondSlots[idx] || "";
                return (
                  <div
                    key={idx}
                    className={`kb-cand-key${!word ? " empty" : ""}`}
                  >
                    <span className="kb-cand-idx">{idx + 6}</span>
                    <span className="kb-cand-word">{word || "·"}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <div style={{ marginTop: 8 }}>
          <EmptyState>{t("previewNoCandidates")}</EmptyState>
        </div>
      )}
    </Card>
  );
}
