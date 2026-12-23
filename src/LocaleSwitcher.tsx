import { Focusable } from "@decky/ui";
import { setLocale, t, useLocale, type Locale } from "./i18n";

function star(cx: number, cy: number, radius: number): string {
  const points: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    const outer = -Math.PI / 2 + i * (2 * Math.PI / 5);
    const inner = outer + Math.PI / 5;
    points.push(`${cx + Math.cos(outer) * radius},${cy + Math.sin(outer) * radius}`);
    points.push(`${cx + Math.cos(inner) * radius * 0.382},${cy + Math.sin(inner) * radius * 0.382}`);
  }
  return points.join(" ");
}

function ChinaFlag() {
  return (
    <svg viewBox="0 0 30 20" aria-hidden="true">
      <rect width="30" height="20" fill="#DE2910" />
      <polygon points={star(5, 5, 3)} fill="#FFDE00" />
      <polygon points={star(10.2, 2.2, 1)} fill="#FFDE00" />
      <polygon points={star(12.2, 4.4, 1)} fill="#FFDE00" />
      <polygon points={star(12.2, 7.2, 1)} fill="#FFDE00" />
      <polygon points={star(10.2, 9.2, 1)} fill="#FFDE00" />
    </svg>
  );
}

function UsFlag() {
  return (
    <svg viewBox="0 0 30 20" aria-hidden="true">
      {Array.from({ length: 13 }, (_, index) => (
        <rect key={index} y={(index * 20) / 13} width="30" height={20 / 13 + 0.2} fill={index % 2 === 0 ? "#B22234" : "#fff"} />
      ))}
      <rect width="12" height={(20 * 7) / 13} fill="#3C3B6E" />
    </svg>
  );
}

const OPTIONS: Array<{ id: Locale; key: "localeChinese" | "localeEnglish" }> = [
  { id: "zh-cn", key: "localeChinese" },
  { id: "en", key: "localeEnglish" },
];

export function LocaleSwitcher({ compact = false }: { compact?: boolean }) {
  const locale = useLocale();
  if (compact) {
    const nextLocale: Locale = locale === "zh-cn" ? "en" : "zh-cn";
    const toggle = () => setLocale(nextLocale);
    return (
      <Focusable
        noFocusRing
        className="kb-locale-pill active"
        style={{ justifyContent: "center", width: "100%", padding: 0, height: 26 }}
        onActivate={toggle}
        onOKButton={toggle}
        onClick={toggle}
        onOKActionDescription={locale === "zh-cn" ? "EN" : "中文"}
        aria-label={locale === "zh-cn" ? "中文" : "EN"}
        role="button"
      >
        {locale === "zh-cn" ? <ChinaFlag /> : <UsFlag />}
      </Focusable>
    );
  }
  return (
    <Focusable className="kb-locale-switcher" flow-children="row">
      {OPTIONS.map((opt) => {
        const active = locale === opt.id;
        const choose = () => setLocale(opt.id);
        return (
          <Focusable
            key={opt.id}
            noFocusRing
            className={`kb-locale-pill${active ? " active" : ""}`}
            onActivate={choose}
            onOKButton={choose}
            onClick={choose}
            onOKActionDescription={t(opt.key)}
            aria-pressed={active}
          >
            {opt.id === "zh-cn" ? <ChinaFlag /> : <UsFlag />}
            <span>{t(opt.key)}</span>
          </Focusable>
        );
      })}
    </Focusable>
  );
}
