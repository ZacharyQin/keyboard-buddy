import { Focusable, GamepadButton, ModalRoot, NavEntryPositionPreferences, TextField, showModal } from "@decky/ui";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { t } from "./i18n";
import { KeyboardBuddyStyles } from "./styles";

const SectionLockContext = createContext<boolean>(false);

export function useSectionLocked(): boolean {
  return useContext(SectionLockContext);
}

export function LockReasonPill({ children }: { children: ReactNode }) {
  return (
    <span className="kb-lock-reason-pill">
      <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <rect x="2.2" y="5.3" width="7.6" height="5.4" rx="1.4" stroke="currentColor" strokeWidth="1.2" />
        <path d="M3.9 5.3V3.8C3.9 2.64 4.84 1.7 6 1.7C7.16 1.7 8.1 2.64 8.1 3.8V5.3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      </svg>
      <span>{children}</span>
    </span>
  );
}

export function LockedSection({
  locked,
  reason,
  inline = false,
  className = "",
  style,
  children,
}: {
  locked: boolean;
  reason?: ReactNode;
  inline?: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const parentLocked = useSectionLocked();
  const effectiveLocked = locked || parentLocked;
  if (!effectiveLocked) {
    if (className || style) {
      return (
        <div className={className || undefined} style={style}>
          {children}
        </div>
      );
    }
    return <>{children}</>;
  }
  return (
    <SectionLockContext.Provider value={true}>
      {reason && !inline && !parentLocked && (
        <div className="kb-section-lock-bar">
          <LockReasonPill>{reason}</LockReasonPill>
        </div>
      )}
      <div
        className={`kb-section-locked ${className}`.trim()}
        style={style}
        data-kb-locked="1"
        aria-disabled="true"
      >
        {children}
      </div>
    </SectionLockContext.Provider>
  );
}

export function LockableFocusable({
  children,
  className,
  style,
  ...rest
}: ComponentProps<typeof Focusable>) {
  const sectionLocked = useSectionLocked();
  if (sectionLocked) {
    return (
      <div className={className} style={style} aria-disabled="true">
        {children}
      </div>
    );
  }
  return (
    <Focusable className={className} style={style} {...rest}>
      {children}
    </Focusable>
  );
}

export function FocusGrid({
  children,
  className = "",
  style,
  focusable = true,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  focusable?: boolean;
}) {
  const sectionLocked = useSectionLocked();
  if (!focusable || sectionLocked) {
    return (
      <div className={className || undefined} style={style}>
        {children}
      </div>
    );
  }
  return (
    <Focusable
      className={className || undefined}
      style={style}
      flow-children="grid"
      navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
    >
      {children}
    </Focusable>
  );
}

export function Card({
  title,
  right,
  children,
  className = "",
  locked = false,
  lockedReason,
}: {
  title?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  locked?: boolean;
  lockedReason?: ReactNode;
}) {
  const headerRight = locked && lockedReason ? <LockReasonPill>{lockedReason}</LockReasonPill> : right;
  return (
    <section className={`kb-card ${className}`.trim()} data-kb-card-locked={locked ? "1" : undefined}>
      {(title || headerRight) && (
        <div className="kb-card-head">
          {title && <div className="kb-card-title">{title}</div>}
          {headerRight}
        </div>
      )}
      {locked ? (
        <SectionLockContext.Provider value={true}>
          <div className="kb-section-locked" data-kb-locked="1" aria-disabled="true">
            {children}
          </div>
        </SectionLockContext.Provider>
      ) : (
        children
      )}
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
  const sectionLocked = useSectionLocked();
  const cls = `kb-compact-button kb-btn-${variant}${disabled && !sectionLocked ? " disabled" : ""} ${className}`.trim();
  if (disabled || sectionLocked) {
    return (
      <div className={cls} aria-label={ariaLabel} aria-disabled="true" role="button">
        {children}
      </div>
    );
  }
  const fire = () => {
    onClick?.();
  };
  return (
    <Focusable
      noFocusRing
      className={cls}
      onActivate={fire}
      onOKButton={fire}
      onOKActionDescription={description || ariaLabel}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
      }}
      onClick={fire}
      aria-label={ariaLabel}
      aria-disabled={false}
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
  const sectionLocked = useSectionLocked();
  if (disabled || sectionLocked) {
    return (
      <div
        className={`kb-seg-switch${disabled && !sectionLocked ? " disabled" : ""}`}
        aria-disabled="true"
        style={disabled && !sectionLocked ? { opacity: 0.45, pointerEvents: "none" } : undefined}
      >
        {options.map((opt) => (
          <span key={opt.id} className={`kb-seg-pill${opt.id === value ? " active" : ""}`}>
            {opt.label}
          </span>
        ))}
      </div>
    );
  }
  return (
    <Focusable
      className="kb-seg-switch"
      flow-children="row"
      navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
    >
      {options.map((opt) => {
        const active = opt.id === value;
        const choose = () => {
          if (opt.id !== value) onChange(opt.id);
        };
        return (
          <Focusable
            key={opt.id}
            noFocusRing
            className={`kb-seg-pill${active ? " active" : ""}`}
            onActivate={choose}
            onOKButton={choose}
            onClick={choose}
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
  badge,
  description,
  icon,
  iconActive,
  checked,
  disabled = false,
  bare = false,
  onChange,
  onPreviewFocus,
}: {
  title: string;
  badge?: ReactNode;
  description?: string;
  icon?: ReactNode;
  iconActive?: boolean;
  checked: boolean;
  disabled?: boolean;
  bare?: boolean;
  onChange: (next: boolean) => void;
  onPreviewFocus?: () => void;
}) {
  const sectionLocked = useSectionLocked();
  const isIconOn = iconActive ?? checked;
  const rowCls = `kb-toggle-row${bare ? " kb-toggle-bare" : ""}`;
  const inner = bare ? (
    <>
      <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 10 }}>
        {icon && <span className={`kb-tile-icon${isIconOn ? " is-on" : " is-off"}`}>{icon}</span>}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span className="kb-list-title">{title}</span>
            {badge}
          </div>
          {description && (
            <div className="kb-list-desc" style={{ marginTop: 3 }}>
              {description}
            </div>
          )}
        </div>
      </div>
      <span className={`kb-mini-toggle${checked ? " on" : ""}`} role="switch" aria-checked={checked}>
        <i />
      </span>
    </>
  ) : (
    <>
      <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 9 }}>
        {icon && <span className={`kb-tile-icon${isIconOn ? " is-on" : " is-off"}`}>{icon}</span>}
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span className="kb-list-title">{title}</span>
            {badge}
          </div>
          {description && <div className="kb-muted">{description}</div>}
        </div>
      </div>
      <span className={`kb-mini-toggle${checked ? " on" : ""}`} role="switch" aria-checked={checked}>
        <i />
      </span>
    </>
  );
  if (disabled || sectionLocked) {
    return (
      <div className={`${rowCls}${disabled && !sectionLocked ? " disabled" : ""}`} aria-label={title} aria-disabled="true">
        {inner}
      </div>
    );
  }
  const toggle = () => {
    onChange(!checked);
  };
  return (
    <Focusable
      noFocusRing
      className={rowCls}
      onFocus={onPreviewFocus ? () => onPreviewFocus() : undefined}
      onMouseEnter={onPreviewFocus ? () => onPreviewFocus() : undefined}
      onActivate={toggle}
      onOKButton={toggle}
      onOKActionDescription={title}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
        onPreviewFocus?.();
      }}
      onClick={toggle}
      aria-label={title}
    >
      {inner}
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
  const sectionLocked = useSectionLocked();
  const effDisabled = disabled || sectionLocked;
  const fieldRowBody = (
    <>
      <div className="kb-field-box">
        {prefix && <span className="kb-field-prefix">{prefix}</span>}
        <div className={`kb-field-core${mono ? " mono" : ""}`}>
          <TextField
            value={value}
            disabled={effDisabled}
            mustBeNumeric={mustBeNumeric}
            {...(placeholder ? ({ placeholder } as Record<string, unknown>) : {})}
            onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key === "Enter") onEnter?.();
            }}
          />
        </div>
        {clearable && Boolean(value) && !effDisabled && (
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
    </>
  );

  return (
    <div className={`kb-field-tile${invalid ? " invalid" : ""}${disabled && !sectionLocked ? " disabled" : ""}`}>
      {(label || hint) && (
        <div className="kb-field-top">
          {label && <span className="kb-field-label">{label}</span>}
          {hint && <span className="kb-field-hint">{hint}</span>}
        </div>
      )}
      {sectionLocked ? (
        <div className="kb-field-row">{fieldRowBody}</div>
      ) : (
        <Focusable
          className="kb-field-row"
          flow-children="row"
          navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
        >
          {fieldRowBody}
        </Focusable>
      )}
    </div>
  );
}

export interface ConfirmDestructiveOptions {
  title: string;
  description: string;
  cascadeItems?: readonly string[];
  okText: string;
  cancelText: string;
  onConfirm: () => void;
}

export function KbConfirmDialog({
  title,
  description,
  cascadeItems,
  okText,
  cancelText,
  onConfirm,
  closeModal,
}: ConfirmDestructiveOptions & {
  closeModal?: () => void;
}) {
  const closedRef = useRef(false);
  const dismiss = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    closeModal?.();
  };
  const accept = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    try {
      onConfirm();
    } finally {
      closeModal?.();
    }
  };
  const validCascades = (cascadeItems || []).filter((item) => Boolean(item && item.trim()));
  return (
    <ModalRoot
      onCancel={dismiss}
      closeModal={dismiss}
      bHideCloseIcon
      className="kb-modal-shell"
      modalClassName="kb-modal-pos"
    >
      <KeyboardBuddyStyles />
      <div className="kb-modal-card" role="alertdialog" aria-label={title}>
        <span className="kb-modal-badge">{t("appName")}</span>
        <div className="kb-modal-title">{title}</div>
        <div className="kb-modal-scroll-body">
          <div className="kb-modal-desc">{description}</div>
          {validCascades.length > 0 && (
            <div className="kb-modal-cascade-box">
              <div className="kb-modal-cascade-head">{t("confirmCascadeHeader")}</div>
              <ul className="kb-modal-cascade-list">
                {validCascades.map((line) => (
                  <li className="kb-modal-cascade-item" key={line}>
                    <span className="kb-modal-cascade-dot" aria-hidden="true" />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <Focusable
          className="kb-modal-actions"
          flow-children="row"
          navEntryPreferPosition={NavEntryPositionPreferences.FIRST}
        >
          <ActionButton onClick={dismiss} ariaLabel={cancelText} description={cancelText}>
            {cancelText}
          </ActionButton>
          <ActionButton variant="danger" onClick={accept} ariaLabel={okText} description={okText}>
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
  cascadeItems,
  okText,
  cancelText,
  onConfirm,
}: ConfirmDestructiveOptions) {
  showModal(
    <KbConfirmDialog
      title={title}
      description={description}
      cascadeItems={cascadeItems}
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
  onPreviewFocus,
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
  onPreviewFocus?: () => void;
}) {
  const sectionLocked = useSectionLocked();
  const effDisabled = disabled || sectionLocked;
  const [draft, setDraft] = useState(value);
  const [adjusting, setAdjusting] = useState(false);
  const dragging = useRef(false);
  const lastEmittedRef = useRef(value);
  const railRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<{
    pointerId: number;
    mode: "track" | "step";
    stepDelta: number;
    startX: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    if (!dragging.current) {
      setDraft(value);
      lastEmittedRef.current = value;
    }
  }, [value]);

  useEffect(() => {
    if (effDisabled && adjusting) {
      setAdjusting(false);
    }
  }, [effDisabled, adjusting]);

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
    const el = railRef.current;
    if (!el || effDisabled) return;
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

  const body = (
    <>
      <div className="kb-slider-top">
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          {icon}
          <div className="kb-list-title" style={{ fontSize: "10.5px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</div>
        </div>
        <span
          className="kb-slider-val"
          onClick={(e) => {
            e.stopPropagation();
            if (!effDisabled && defaultValue !== undefined) commit(defaultValue);
          }}
        >
          {adjusting ? `◀ ${draft}${unit} ▶` : `${draft}${unit}`}
        </span>
      </div>
      <div
        className="kb-slider-ctrl"
        onPointerDown={(e) => {
          if (effDisabled) return;
          e.stopPropagation();
          try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* ignore synthetic/CEF pointerId */ }
          const stepEl = (e.target as HTMLElement | null)?.closest?.("[data-step-dir]") as HTMLElement | null;
          if (stepEl) {
            const dir = stepEl.getAttribute("data-step-dir") === "-1" ? -1 : 1;
            gestureRef.current = {
              pointerId: e.pointerId,
              mode: "step",
              stepDelta: dir * step,
              startX: e.clientX,
              moved: false,
            };
            return;
          }
          dragging.current = true;
          gestureRef.current = {
            pointerId: e.pointerId,
            mode: "track",
            stepDelta: 0,
            startX: e.clientX,
            moved: true,
          };
          updateFromClientX(e.clientX, false);
        }}
        onPointerMove={(e) => {
          const g = gestureRef.current;
          if (!g || g.pointerId !== e.pointerId || effDisabled) return;
          if (g.mode === "step") {
            if (Math.abs(e.clientX - g.startX) >= 5) {
              g.mode = "track";
              g.moved = true;
              dragging.current = true;
              updateFromClientX(e.clientX, false);
            }
            return;
          }
          updateFromClientX(e.clientX, false);
        }}
        onPointerUp={(e) => {
          const g = gestureRef.current;
          if (!g || g.pointerId !== e.pointerId) return;
          gestureRef.current = null;
          if (g.mode === "step" && !g.moved) {
            if (!effDisabled) commit(draft + g.stepDelta);
            return;
          }
          dragging.current = false;
          updateFromClientX(e.clientX, true);
        }}
        onPointerCancel={(e) => {
          const g = gestureRef.current;
          if (!g || g.pointerId !== e.pointerId) return;
          gestureRef.current = null;
          if (dragging.current) {
            dragging.current = false;
            onChange(draft);
          }
        }}
      >
        <span
          className="kb-step-btn"
          data-step-dir="-1"
          role="button"
          aria-label={`${label} -`}
          onClick={(e) => e.stopPropagation()}
        >
          −
        </span>
        <div className="kb-slider-track-wrap">
          <div className="kb-slider-track">
            <div
              className="kb-slider-fill"
              style={{ width: `calc(14px + (100% - 14px) * ${(pct / 100).toFixed(4)})` }}
            />
            <div ref={railRef} className="kb-slider-rail">
              <div className="kb-slider-thumb" style={{ left: `${pct}%` }} />
            </div>
          </div>
        </div>
        <span
          className="kb-step-btn"
          data-step-dir="1"
          role="button"
          aria-label={`${label} +`}
          onClick={(e) => e.stopPropagation()}
        >
          +
        </span>
      </div>
      {hint && <div className="kb-muted" style={{ fontSize: "9px", lineHeight: 1.35 }}>{hint}</div>}
    </>
  );

  if (effDisabled) {
    return (
      <div className={`kb-slider-tile${disabled && !sectionLocked ? " disabled" : ""}`} aria-label={label} aria-disabled="true">
        {body}
      </div>
    );
  }

  const exitAdjust = (evt?: Event) => {
    evt?.stopPropagation?.();
    evt?.preventDefault?.();
    setAdjusting(false);
  };

  return (
    <Focusable
      noFocusRing
      className={`kb-slider-tile${adjusting ? " adjusting" : ""}`}
      onFocus={onPreviewFocus ? () => onPreviewFocus() : undefined}
      onMouseEnter={onPreviewFocus ? () => onPreviewFocus() : undefined}
      onOKActionDescription={adjusting ? t("sliderDoneAdjust") : t("sliderEnterAdjust")}
      onOKButton={(evt) => {
        evt?.stopPropagation?.();
        setAdjusting((prev) => !prev);
      }}
      onCancel={adjusting ? exitAdjust : undefined}
      onCancelButton={adjusting ? exitAdjust : undefined}
      onCancelActionDescription={adjusting ? t("commonBack") : undefined}
      onSecondaryActionDescription={defaultValue !== undefined ? t("sliderResetDefault") : undefined}
      onSecondaryButton={
        defaultValue !== undefined
          ? (evt) => {
              evt?.stopPropagation?.();
              commit(defaultValue);
            }
          : undefined
      }
      onButtonDown={(evt) => {
        const btn = evt?.detail?.button;
        if (btn === GamepadButton.BUMPER_LEFT) {
          evt.stopPropagation();
          commit(draft - step);
        } else if (btn === GamepadButton.BUMPER_RIGHT) {
          evt.stopPropagation();
          commit(draft + step);
        }
      }}
      onGamepadDirection={(evt: CustomEvent) => {
        if (!adjusting) return false;
        const dir = (evt as any)?.detail?.button;
        if (dir === GamepadButton.DIR_LEFT) {
          commit(draft - step);
          return true;
        }
        if (dir === GamepadButton.DIR_RIGHT) {
          commit(draft + step);
          return true;
        }
        if (dir === GamepadButton.DIR_UP || dir === GamepadButton.DIR_DOWN) {
          setAdjusting(false);
          return false;
        }
        return false;
      }}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
        onPreviewFocus?.();
      }}
      onGamepadBlur={() => {
        setAdjusting(false);
      }}
      aria-label={label}
    >
      {body}
    </Focusable>
  );
}
