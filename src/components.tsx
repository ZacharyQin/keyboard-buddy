import { Focusable, ModalRoot, TextField, showModal } from "@decky/ui";
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";
import { t } from "./i18n";
import { KeyboardBuddyStyles } from "./styles";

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

export function MetricGrid({
  items,
  columns = 2,
}: {
  items: Array<{ label: string; value: ReactNode }>;
  columns?: 2 | 3;
}) {
  return (
    <div
      className={columns === 3 ? "kb-studio-grid-3" : "kb-kpi-grid"}
    >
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
  return <div className="kb-muted" style={{ padding: "10px 2px" }}>{children || t("commonNone")}</div>;
}

export function ErrorBanner({ error }: { error?: string }) {
  return error ? (
    <div className="kb-card" role="alert" style={{ color: "var(--kb-coral)", borderColor: "rgba(255, 107, 59, 0.4)" }}>
      {t("statusError")} · {error}
    </div>
  ) : null;
}

export type ButtonVariant = "default" | "primary" | "danger" | "active" | "ghost";

export function ActionButton({
  children,
  onClick,
  disabled = false,
  ariaLabel,
  description,
  variant = "default",
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  ariaLabel?: string;
  description?: string;
  variant?: ButtonVariant;
  className?: string;
}) {
  const fire = () => {
    if (!disabled) onClick?.();
  };
  return (
    <Focusable
      noFocusRing
      className={`kb-compact-button kb-btn-${variant}${disabled ? " disabled" : ""} ${className}`.trim()}
      onActivate={disabled ? undefined : fire}
      onOKButton={disabled ? undefined : fire}
      onOKActionDescription={disabled ? undefined : description || ariaLabel}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
      }}
      onClick={disabled ? undefined : fire}
      aria-label={ariaLabel}
      aria-disabled={disabled}
      role="button"
    >
      {children}
    </Focusable>
  );
}

export function SegmentedSwitch<T extends string>({
  value,
  options,
  disabled = false,
  onChange,
}: {
  value: T;
  options: Array<{ id: T; label: ReactNode }>;
  disabled?: boolean;
  onChange: (next: T) => void;
}) {
  return (
    <Focusable className="kb-seg-switch" flow-children="row" style={disabled ? { opacity: 0.45, pointerEvents: "none" } : undefined}>
      {options.map((opt) => {
        const active = opt.id === value;
        const choose = () => {
          if (!disabled && opt.id !== value) onChange(opt.id);
        };
        return (
          <Focusable
            key={opt.id}
            noFocusRing
            className={`kb-seg-pill${active ? " active" : ""}`}
            onActivate={disabled ? undefined : choose}
            onOKButton={disabled ? undefined : choose}
            onClick={disabled ? undefined : choose}
            aria-pressed={active}
            role="button"
          >
            {opt.label}
          </Focusable>
        );
      })}
    </Focusable>
  );
}

export function ToggleRow({
  title,
  description,
  icon,
  checked,
  disabled = false,
  onChange,
}: {
  title: string;
  description?: string;
  icon?: ReactNode;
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
      onActivate={disabled ? undefined : toggle}
      onOKButton={disabled ? undefined : toggle}
      onOKActionDescription={disabled ? undefined : title}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
      }}
      onClick={disabled ? undefined : toggle}
      aria-label={title}
    >
      <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 8 }}>
        {icon && <span className="kb-tile-icon">{icon}</span>}
        <div style={{ minWidth: 0 }}>
          <div className="kb-list-title">{title}</div>
          {description && <div className="kb-muted">{description}</div>}
        </div>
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
  hint,
  prefix,
  trailing,
  mono = false,
  invalid = false,
  clearable = true,
  disabled = false,
  mustBeNumeric = false,
  onChange,
  onEnter,
}: {
  label?: string;
  value: string;
  placeholder?: string;
  hint?: ReactNode;
  prefix?: ReactNode;
  trailing?: ReactNode;
  mono?: boolean;
  invalid?: boolean;
  clearable?: boolean;
  disabled?: boolean;
  mustBeNumeric?: boolean;
  onChange: (next: string) => void;
  onEnter?: () => void;
}) {
  return (
    <div className={`kb-field-tile${invalid ? " invalid" : ""}${disabled ? " disabled" : ""}`}>
      {(label || hint) && (
        <div className="kb-field-top">
          {label && <span className="kb-field-label">{label}</span>}
          {hint && <span className="kb-field-hint">{hint}</span>}
        </div>
      )}
      <Focusable className="kb-field-row" flow-children="row">
        <div className="kb-field-box">
          {prefix && <span className="kb-field-prefix">{prefix}</span>}
          <div className={`kb-field-core${mono ? " mono" : ""}`}>
            <TextField
              value={value}
              disabled={disabled}
              mustBeNumeric={mustBeNumeric}
              {...(placeholder ? ({ placeholder } as Record<string, unknown>) : {})}
              onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
              onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                if (event.key === "Enter") onEnter?.();
              }}
            />
          </div>
          {clearable && Boolean(value) && !disabled && (
            <Focusable
              noFocusRing
              className="kb-field-clear"
              onActivate={() => onChange("")}
              onOKButton={() => onChange("")}
              onOKActionDescription={t("commonClear")}
              onClick={(e) => {
                e.stopPropagation();
                onChange("");
              }}
              aria-label={t("commonClear")}
              role="button"
            >
              ×
            </Focusable>
          )}
        </div>
        {trailing}
      </Focusable>
    </div>
  );
}

function KbConfirmDialog({
  title,
  description,
  okText,
  cancelText,
  onConfirm,
  closeModal,
}: {
  title: string;
  description: string;
  okText: string;
  cancelText: string;
  onConfirm: () => void;
  closeModal?: () => void;
}) {
  const dismiss = () => closeModal?.();
  const accept = () => {
    onConfirm();
    closeModal?.();
  };
  return (
    <ModalRoot onCancel={dismiss} closeModal={dismiss} bHideCloseIcon className="kb-modal-shell">
      <KeyboardBuddyStyles />
      <div className="kb-modal-card" role="alertdialog" aria-label={title}>
        <span className="kb-modal-badge">{t("appName")}</span>
        <div className="kb-modal-title">{title}</div>
        <div className="kb-modal-desc">{description}</div>
        <Focusable className="kb-modal-actions" flow-children="row">
          <ActionButton onClick={dismiss} ariaLabel={cancelText}>
            {cancelText}
          </ActionButton>
          <ActionButton variant="danger" onClick={accept} ariaLabel={okText}>
            {okText}
          </ActionButton>
        </Focusable>
      </div>
    </ModalRoot>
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
    <KbConfirmDialog
      title={title}
      description={description}
      okText={okText}
      cancelText={cancelText}
      onConfirm={onConfirm}
    />
  );
}

export function KbSliderTile({
  label,
  hint,
  icon,
  value,
  min,
  max,
  step = 1,
  unit = "",
  defaultValue,
  disabled = false,
  onChange,
}: {
  label: string;
  hint?: string;
  icon?: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  defaultValue?: number;
  disabled?: boolean;
  onChange: (next: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  const dragging = useRef(false);
  const lastEmittedRef = useRef(value);
  const trackRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!dragging.current) {
      setDraft(value);
      lastEmittedRef.current = value;
    }
  }, [value]);

  const snap = (raw: number) => {
    const clamped = Math.max(min, Math.min(max, raw));
    const stepped = Math.round((clamped - min) / step) * step + min;
    return Number(Math.max(min, Math.min(max, stepped)).toFixed(2));
  };

  const commit = (nextRaw: number) => {
    const next = snap(nextRaw);
    setDraft(next);
    if (next !== lastEmittedRef.current) {
      lastEmittedRef.current = next;
      onChange(next);
    }
  };

  const pct = Math.max(0, Math.min(100, ((draft - min) / Math.max(1e-6, max - min)) * 100));

  const updateFromClientX = (clientX: number, forceCommit: boolean) => {
    const el = trackRef.current;
    if (!el || disabled) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const next = snap(min + ratio * (max - min));
    setDraft(next);
    if (forceCommit || next !== lastEmittedRef.current) {
      lastEmittedRef.current = next;
      onChange(next);
    }
  };

  return (
    <Focusable
      noFocusRing
      className={`kb-slider-tile${disabled ? " disabled" : ""}`}
      onOKActionDescription={defaultValue !== undefined ? `${label} (Reset)` : label}
      onOKButton={() => {
        if (!disabled && defaultValue !== undefined) commit(defaultValue);
      }}
      onGamepadDirection={(evt: CustomEvent) => {
        if (disabled) return false;
        const dir = (evt as any)?.detail?.button;
        if (dir === 11) {
          commit(draft - step);
          return true;
        }
        if (dir === 12) {
          commit(draft + step);
          return true;
        }
        return false;
      }}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
      }}
    >
      <div className="kb-slider-top">
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          {icon}
          <div className="kb-list-title" style={{ fontSize: "10.5px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</div>
        </div>
        <span
          className="kb-slider-val"
          onClick={() => {
            if (!disabled && defaultValue !== undefined) commit(defaultValue);
          }}
        >
          {draft}{unit}
        </span>
      </div>
      <div className="kb-slider-ctrl">
        <span
          className="kb-step-btn"
          role="button"
          aria-label={`${label} -`}
          onClick={(e) => {
            e.stopPropagation();
            if (!disabled) commit(draft - step);
          }}
        >
          −
        </span>
        <div
          ref={trackRef}
          className="kb-slider-track-wrap"
          onPointerDown={(e) => {
            if (disabled) return;
            e.stopPropagation();
            dragging.current = true;
            (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
            updateFromClientX(e.clientX, false);
          }}
          onPointerMove={(e) => {
            if (!dragging.current || disabled) return;
            updateFromClientX(e.clientX, false);
          }}
          onPointerUp={(e) => {
            if (!dragging.current) return;
            dragging.current = false;
            updateFromClientX(e.clientX, true);
          }}
          onPointerCancel={() => {
            if (!dragging.current) return;
            dragging.current = false;
            onChange(draft);
          }}
        >
          <div className="kb-slider-track">
            <div className="kb-slider-fill" style={{ width: `${pct}%` }} />
            <div className="kb-slider-thumb" style={{ left: `${pct}%` }} />
          </div>
        </div>
        <span
          className="kb-step-btn"
          role="button"
          aria-label={`${label} +`}
          onClick={(e) => {
            e.stopPropagation();
            if (!disabled) commit(draft + step);
          }}
        >
          +
        </span>
      </div>
      {hint && <div className="kb-muted" style={{ fontSize: "9px", lineHeight: 1.35 }}>{hint}</div>}
    </Focusable>
  );
}
