import { ConfirmModal, DialogButton, Focusable, showModal } from "@decky/ui";
import type { ReactNode } from "react";
import { t } from "./i18n";

export function Card({ title, children, className = "" }: { title?: string; children: ReactNode; className?: string }) {
  return <section className={`kb-card ${className}`}>{title && <div className="kb-card-head"><div className="kb-card-title">{title}</div></div>}{children}</section>;
}

export function StatusPill({ ok, children }: { ok: boolean; children: ReactNode }) { return <span className={`kb-status-pill ${ok ? "ok" : "warn"}`}>{children}</span>; }

export function MetricGrid({ items }: { items: Array<{ label: string; value: ReactNode }> }) {
  return <div className="kb-kpi-grid">{items.map((item) => <div className="kb-kpi" key={item.label}><div className="kb-kpi-label">{item.label}</div><div className="kb-kpi-value">{item.value}</div></div>)}</div>;
}

export function EmptyState({ children }: { children?: ReactNode }) { return <div className="kb-muted" style={{ padding: "14px 0" }}>{children || t("commonNone")}</div>; }
export function ErrorBanner({ error }: { error?: string }) { return error ? <div className="kb-card" role="alert" style={{ color: "var(--kb-coral)" }}>{t("statusError")} · {error}</div> : null; }

export function ActionButton({ children, onClick, disabled = false, ariaLabel, description, className = "" }: { children: ReactNode; onClick?: () => void; disabled?: boolean; ariaLabel?: string; description?: string; className?: string }) {
  const activate = () => { if (!disabled) onClick?.(); };
  return <Focusable className="kb-action-focus" onActivate={activate} onOKButton={activate} onOKActionDescription={description || ariaLabel} onGamepadFocus={(event) => { const target = event.currentTarget as HTMLElement; target.scrollIntoView?.({ block: "nearest" }); }}>
    <DialogButton className={`kb-action ${className}`} disabled={disabled} aria-label={ariaLabel} onClick={activate}>{children}</DialogButton>
  </Focusable>;
}

export function confirmDestructive({ title, description, okText, cancelText, onConfirm }: { title: string; description: string; okText: string; cancelText: string; onConfirm: () => void }) {
  showModal(<ConfirmModal bDestructiveWarning strTitle={title} strDescription={description} strOKButtonText={okText} strCancelButtonText={cancelText} onOK={onConfirm} />);
}
