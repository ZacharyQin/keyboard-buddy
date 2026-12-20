import { ConfirmModal, DialogButtonSecondary, Focusable, TextField, showModal } from "@decky/ui";
import type { ChangeEvent, KeyboardEvent, ReactNode } from "react";
import { t } from "./i18n";

export function Card({ title, right, children, className = "" }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`kb-card ${className}`.trim()}>
      {(title || right) && (
        <div className="kb-card-head">
          {title && <div className="kb-card-title">{title}</div>}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function StatusPill({ ok, children }: { ok: boolean; children: ReactNode }) {
  return <span className={`kb-status-pill ${ok ? "ok" : "warn"}`}>{children}</span>;
}

export function MetricGrid({ items }: { items: Array<{ label: string; value: ReactNode }> }) {
  return (
    <div className="kb-kpi-grid">
      {items.map((item) => (
        <div className="kb-kpi" key={item.label}>
          <div className="kb-kpi-label">{item.label}</div>
          <div className="kb-kpi-value">{item.value}</div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({ children }: { children?: ReactNode }) {
  return <div className="kb-muted" style={{ padding: "12px 0" }}>{children || t("commonNone")}</div>;
}

export function ErrorBanner({ error }: { error?: string }) {
  return error ? (
    <div className="kb-card" role="alert" style={{ color: "var(--kb-coral)", borderColor: "rgba(255, 107, 59, 0.4)" }}>
      {t("statusError")} · {error}
    </div>
  ) : null;
}

export function ActionButton({
  children,
  onClick,
  disabled = false,
  ariaLabel,
  description,
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  ariaLabel?: string;
  description?: string;
  className?: string;
}) {
  return (
    <Focusable onOKActionDescription={description || ariaLabel}>
      <DialogButtonSecondary
        className={`kb-compact-button ${className}`.trim()}
        disabled={disabled}
        aria-label={ariaLabel}
        onGamepadFocus={(event) => {
          (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
        }}
        onClick={() => {
          if (!disabled) onClick?.();
        }}
      >
        {children}
      </DialogButtonSecondary>
    </Focusable>
  );
}

export function ToggleRow({
  title,
  description,
  checked,
  disabled = false,
  onChange,
}: {
  title: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  const toggle = () => {
    if (!disabled) onChange(!checked);
  };
  return (
    <Focusable
      noFocusRing
      className={`kb-toggle-row${disabled ? " disabled" : ""}`}
      onActivate={toggle}
      onOKButton={toggle}
      onOKActionDescription={title}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
      }}
      onClick={toggle}
      aria-label={title}
    >
      <div style={{ minWidth: 0 }}>
        <div className="kb-list-title">{title}</div>
        {description && <div className="kb-muted">{description}</div>}
      </div>
      <span className={`kb-mini-toggle${checked ? " on" : ""}`} role="switch" aria-checked={checked}>
        <i />
      </span>
    </Focusable>
  );
}

export function TextInputField({
  label,
  value,
  placeholder,
  disabled = false,
  mustBeNumeric = false,
  onChange,
  onEnter,
}: {
  label: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  mustBeNumeric?: boolean;
  onChange: (next: string) => void;
  onEnter?: () => void;
}) {
  return (
    <div className="kb-field-wrap">
      <TextField
        label={label}
        value={value}
        disabled={disabled}
        mustBeNumeric={mustBeNumeric}
        description={placeholder}
        onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key === "Enter") onEnter?.();
        }}
      />
    </div>
  );
}

export function confirmDestructive({
  title,
  description,
  okText,
  cancelText,
  onConfirm,
}: {
  title: string;
  description: string;
  okText: string;
  cancelText: string;
  onConfirm: () => void;
}) {
  showModal(
    <ConfirmModal
      bDestructiveWarning
      strTitle={title}
      strDescription={description}
      strOKButtonText={okText}
      strCancelButtonText={cancelText}
      onOK={onConfirm}
    />
  );
}
