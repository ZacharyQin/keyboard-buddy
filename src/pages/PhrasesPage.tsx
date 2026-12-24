import { Focusable } from "@decky/ui";
import { useEffect, useState } from "react";
import { getCustomPhrases, removeCustomPhrase, saveCustomPhrase } from "../backend";
import { ActionButton, Card, confirmDestructive, EmptyState, FocusGrid, SegmentedSwitch, StatusPill, TextInputField } from "../components";
import { t } from "../i18n";
import type { PhraseItem } from "../types";

export function PhrasesPage({ runAction }: { runAction: (action: () => Promise<unknown>) => Promise<void> }) {
  const [phrases, setPhrases] = useState<PhraseItem[]>([]);
  const [word, setWord] = useState("");
  const [code, setCode] = useState("");
  const [weight, setWeight] = useState("100000");

  useEffect(() => {
    void getCustomPhrases().then(setPhrases).catch(() => undefined);
  }, []);

  const canSave = Boolean(word.trim() && code.trim());

  const save = () => {
    if (!canSave) return;
    void runAction(async () => {
      const next = await saveCustomPhrase(word.trim(), code.trim(), Number(weight) || 100000);
      setPhrases(next);
      setWord("");
      setCode("");
      return next;
    });
  };

  const remove = (item: PhraseItem) =>
    confirmDestructive({
      title: t("phraseDeleteTitle"),
      description: t("phraseDeleteDesc"),
      okText: t("commonDelete"),
      cancelText: t("commonCancel"),
      onConfirm: () =>
        void runAction(async () => {
          const next = await removeCustomPhrase(item.word, item.code);
          setPhrases(next);
          return next;
        }),
    });

  const weightTier = weight === "200000" ? "200000" : weight === "10000" ? "10000" : "100000";

  return (
    <>
      <Card
        title={t("phraseAdd")}
        right={
          <FocusGrid style={{ display: "flex", gap: 7, alignItems: "center", flexWrap: "wrap" }}>
            <SegmentedSwitch
              value={weightTier}
              options={[
                { id: "200000", label: t("phrasePresetTop") },
                { id: "100000", label: t("phrasePresetNormal") },
                { id: "10000", label: t("phrasePresetLow") },
              ]}
              onChange={(val) => setWeight(val)}
            />
            <ActionButton variant="primary" disabled={!canSave} onClick={save}>
              {t("phraseSave")}
            </ActionButton>
          </FocusGrid>
        }
      >
        <FocusGrid className="kb-phrase-form-grid">
          <TextInputField
            label={t("phraseWord")}
            value={word}
            placeholder={t("phraseWordHint")}
            onChange={setWord}
            onEnter={save}
          />
          <TextInputField
            label={t("phraseCode")}
            prefix="PY"
            mono
            value={code}
            placeholder={t("phraseCodeHint")}
            onChange={setCode}
            onEnter={save}
          />
          <TextInputField
            label={t("phraseWeight")}
            prefix="#"
            mono
            clearable={false}
            value={weight}
            mustBeNumeric
            onChange={setWeight}
            onEnter={save}
          />
        </FocusGrid>
      </Card>

      <Card
        title={t("phraseSaved", { count: phrases.length })}
        right={<StatusPill ok={phrases.length > 0}>{phrases.length}</StatusPill>}
      >
        {phrases.length ? (
          <FocusGrid className="kb-studio-grid-2">
            {phrases.map((item) => (
              <div
                className="kb-bento-tile"
                key={`${item.code}:${item.word}`}
                style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="kb-list-title">{item.word}</div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4, flexWrap: "wrap" }}>
                    <span className="kb-mono-tag">{item.code}</span>
                    <span className="kb-muted">#{item.weight}</span>
                  </div>
                </div>
                <ActionButton variant="danger" onClick={() => remove(item)}>
                  {t("commonDelete")}
                </ActionButton>
              </div>
            ))}
          </FocusGrid>
        ) : (
          <EmptyState>{t("phraseEmpty")}</EmptyState>
        )}
      </Card>
    </>
  );
}
