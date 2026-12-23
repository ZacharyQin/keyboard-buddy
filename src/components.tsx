import { ConfirmModal, DialogButtonSecondary, Focusable, TextField, showModal } from "@decky/ui";
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";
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

export function KbSliderTile({
  label,
  hint,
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
  const trackRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!dragging.current) setDraft(value);
  }, [value]);

  const snap = (raw: number) => {
    const clamped = Math.max(min, Math.min(max, raw));
    const stepped = Math.round((clamped - min) / step) * step + min;
    return Number(Math.max(min, Math.min(max, stepped)).toFixed(2));
  };

  const commit = (nextRaw: number) => {
    const next = snap(nextRaw);
    setDraft(next);
    if (next !== value) onChange(next);
  };

  const pct = Math.max(0, Math.min(100, ((draft - min) / Math.max(1e-6, max - min)) * 100));

  const updateFromClientX = (clientX: number, shouldCommit: boolean) => {
    const el = trackRef.current;
    if (!el || disabled) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const next = snap(min + ratio * (max - min));
    setDraft(next);
    if (shouldCommit) onChange(next);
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
        // SteamUI DIR_LEFT=11, DIR_RIGHT=12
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
        <div className="kb-list-title" style={{ fontSize: "10.5px" }}>{label}</div>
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
