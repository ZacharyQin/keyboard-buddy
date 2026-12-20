import { DialogButton, Focusable } from "@decky/ui";
import { getLocale, setLocale, t, useLocale } from "./i18n";

export function LocaleSwitcher() {
  const locale = useLocale();
  return (
    <Focusable className="kb-locale-switcher" flow-children="row" onActivate={() => setLocale(getLocale() === "zh-cn" ? "en" : "zh-cn")} onOKButton={() => setLocale(getLocale() === "zh-cn" ? "en" : "zh-cn")} onOKActionDescription={t("localeEnglish")}>
      <DialogButton className={`kb-locale-option${locale === "zh-cn" ? " active" : ""}`} onClick={() => setLocale("zh-cn")} aria-pressed={locale === "zh-cn"}>{t("localeChinese")}</DialogButton>
      <DialogButton className={`kb-locale-option${locale === "en" ? " active" : ""}`} onClick={() => setLocale("en")} aria-pressed={locale === "en"}>{t("localeEnglish")}</DialogButton>
    </Focusable>
  );
}
