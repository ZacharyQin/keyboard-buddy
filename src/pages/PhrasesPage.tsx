import { useEffect, useState } from "react";
import { getCustomPhrases, removeCustomPhrase, saveCustomPhrase } from "../backend";
import { ActionButton, Card, confirmDestructive, EmptyState, TextInputField } from "../components";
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

  const save = () =>
    void runAction(async () => {
      const next = await saveCustomPhrase(word.trim(), code.trim(), Number(weight) || 100000);
      setPhrases(next);
      setWord("");
      setCode("");
      return next;
    });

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

  return (
    <>
      <Card title={t("phraseAdd")}>
        <div className="kb-form-grid">
          <TextInputField label={t("phraseWord")} value={word} placeholder={t("phraseWordHint")} onChange={setWord} />
          <TextInputField label={t("phraseCode")} value={code} placeholder={t("phraseCodeHint")} onChange={setCode} />
        </div>
        <TextInputField label={t("phraseWeight")} value={weight} mustBeNumeric onChange={setWeight} />
        <div style={{ marginTop: 10 }}>
          <ActionButton disabled={!word.trim() || !code.trim()} onClick={save}>
            {t("phraseSave")}
          </ActionButton>
        </div>
      </Card>

      <Card title={t("phraseSaved", { count: phrases.length })}>
        {phrases.length ? (
          phrases.map((item) => (
            <div className="kb-row" key={`${item.code}:${item.word}`}>
              <div>
                <div className="kb-list-title">{item.word}</div>
                <div className="kb-list-desc">
                  {item.code} · {item.weight}
                </div>
              </div>
              <ActionButton onClick={() => remove(item)}>{t("commonDelete")}</ActionButton>
            </div>
          ))
        ) : (
          <EmptyState>{t("phraseEmpty")}</EmptyState>
        )}
      </Card>
    </>
  );
}
