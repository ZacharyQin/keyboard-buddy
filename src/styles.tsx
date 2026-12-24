export const kbStyles = `
.kb-qam, .kb-fullpage, .kb-modal-shell {
  --kb-bg: #0b1018;
  --kb-surface: rgba(255, 255, 255, 0.038);
  --kb-surface-hi: rgba(255, 255, 255, 0.066);
  --kb-dark: rgba(6, 9, 14, 0.54);
  --kb-border: rgba(255, 255, 255, 0.088);
  --kb-border-hi: rgba(255, 255, 255, 0.22);
  --kb-text: #eef3f8;
  --kb-text-2: #b9c6d6;
  --kb-muted: #8b9bb0;
  --kb-mint: #7bdcc5;
  --kb-cyan: #62d9f5;
  --kb-gold: #e6d58a;
  --kb-amber: #f2b179;
  --kb-coral: #ff6b3b;
  --kb-violet: #c2a5ff;
  --kb-mono: ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", monospace;
  color: var(--kb-text);
  font-variant-numeric: tabular-nums;
}

/* Bespoke Keyboard Buddy ActionButton (zero stock .DialogButton dependency) */
.kb-qam .kb-compact-button,
.kb-fullpage .kb-compact-button,
.kb-modal-shell .kb-compact-button {
  box-sizing: border-box;
  width: auto;
  min-width: 0;
  min-height: 28px;
  padding: 5px 11px;
  font-size: 11px;
  line-height: 16px;
  font-weight: 700;
  border-radius: 8px;
  margin: 0;
  background: rgba(255, 255, 255, 0.055);
  color: #dbe5f0;
  border: 1px solid rgba(255, 255, 255, 0.115);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  user-select: none;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}
.kb-qam .kb-compact-button.kb-btn-primary,
.kb-fullpage .kb-compact-button.kb-btn-primary,
.kb-modal-shell .kb-compact-button.kb-btn-primary {
  background: linear-gradient(135deg, rgba(123, 220, 197, 0.22), rgba(98, 217, 245, 0.14));
  border-color: rgba(123, 220, 197, 0.52);
  color: #ebfffb;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12);
}
.kb-qam .kb-compact-button.kb-btn-danger,
.kb-fullpage .kb-compact-button.kb-btn-danger,
.kb-modal-shell .kb-compact-button.kb-btn-danger {
  background: rgba(255, 107, 59, 0.11);
  border-color: rgba(255, 107, 59, 0.38);
  color: #ffb9a3;
}
.kb-qam .kb-compact-button.kb-btn-active,
.kb-fullpage .kb-compact-button.kb-btn-active,
.kb-modal-shell .kb-compact-button.kb-btn-active {
  background: rgba(123, 220, 197, 0.16);
  border-color: rgba(123, 220, 197, 0.56);
  color: var(--kb-mint);
}
.kb-qam .kb-compact-button.kb-btn-ghost,
.kb-fullpage .kb-compact-button.kb-btn-ghost,
.kb-modal-shell .kb-compact-button.kb-btn-ghost {
  background: rgba(6, 9, 14, 0.36);
  border-color: rgba(255, 255, 255, 0.085);
  color: var(--kb-text-2);
}
.kb-qam .kb-compact-button.disabled,
.kb-fullpage .kb-compact-button.disabled,
.kb-modal-shell .kb-compact-button.disabled {
  opacity: 0.4;
  cursor: default;
  pointer-events: none;
}
.kb-qam .kb-compact-button:not(.disabled):is(.gpfocus, :focus-visible, :hover, :active),
.kb-fullpage .kb-compact-button:not(.disabled):is(.gpfocus, :focus-visible, :hover, :active),
.kb-modal-shell .kb-compact-button:not(.disabled):is(.gpfocus, :focus-visible, :hover, :active) {
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
  border-color: rgba(123, 220, 197, 0.88);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.44);
  outline: none;
}
.kb-qam .kb-compact-button.kb-btn-primary:not(.disabled):is(.gpfocus, :focus-visible, :hover, :active),
.kb-fullpage .kb-compact-button.kb-btn-primary:not(.disabled):is(.gpfocus, :focus-visible, :hover, :active),
.kb-modal-shell .kb-compact-button.kb-btn-primary:not(.disabled):is(.gpfocus, :focus-visible, :hover, :active) {
  background: linear-gradient(135deg, rgba(123, 220, 197, 0.34), rgba(98, 217, 245, 0.24));
  border-color: var(--kb-mint);
  color: #fff;
}
.kb-qam .kb-compact-button.kb-btn-danger:not(.disabled):is(.gpfocus, :focus-visible, :hover, :active),
.kb-fullpage .kb-compact-button.kb-btn-danger:not(.disabled):is(.gpfocus, :focus-visible, :hover, :active),
.kb-modal-shell .kb-compact-button.kb-btn-danger:not(.disabled):is(.gpfocus, :focus-visible, :hover, :active) {
  background: rgba(255, 107, 59, 0.24);
  border-color: rgba(255, 122, 89, 0.92);
  box-shadow: 0 0 0 1.5px rgba(255, 107, 59, 0.44);
  color: #fff;
}

/* Bespoke KbTextField (strips all stock Steam DialogInput grey boxes while keeping SteamOS OSK hook) */
.kb-qam .kb-field-tile,
.kb-fullpage .kb-field-tile {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.088);
  background: rgba(6, 9, 14, 0.32);
  min-width: 0;
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}
.kb-qam .kb-field-tile.disabled,
.kb-fullpage .kb-field-tile.disabled {
  opacity: 0.45;
  pointer-events: none;
}
.kb-qam .kb-field-tile:is(:hover, :focus-within, .gpfocus, .gpfocuswithin),
.kb-fullpage .kb-field-tile:is(:hover, :focus-within, .gpfocus, .gpfocuswithin) {
  border-color: rgba(123, 220, 197, 0.72);
  background: rgba(255, 255, 255, 0.045);
}
.kb-qam .kb-field-tile.invalid,
.kb-fullpage .kb-field-tile.invalid {
  border-color: rgba(255, 107, 59, 0.68);
  background: rgba(255, 107, 59, 0.05);
}
.kb-qam .kb-field-top,
.kb-fullpage .kb-field-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.kb-qam .kb-field-label,
.kb-fullpage .kb-field-label {
  font-size: 10.5px;
  line-height: 14px;
  font-weight: 700;
  color: #e4edf7;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kb-qam .kb-field-hint,
.kb-fullpage .kb-field-hint {
  font-size: 9px;
  line-height: 13px;
  font-weight: 600;
  color: var(--kb-muted);
  flex-shrink: 0;
}
.kb-qam .kb-field-tile.invalid .kb-field-hint,
.kb-fullpage .kb-field-tile.invalid .kb-field-hint {
  color: var(--kb-coral);
}
.kb-qam .kb-field-row,
.kb-fullpage .kb-field-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.kb-qam .kb-field-box,
.kb-fullpage .kb-field-box {
  flex: 1 1 0;
  min-width: 0;
  min-height: 30px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.105);
  background: rgba(3, 6, 11, 0.56);
  display: flex;
  align-items: center;
  gap: 6px;
  transition: border-color 0.14s ease, box-shadow 0.14s ease, background 0.14s ease;
}
.kb-qam .kb-field-box:is(:focus-within, .gpfocus, .gpfocuswithin),
.kb-fullpage .kb-field-box:is(:focus-within, .gpfocus, .gpfocuswithin) {
  border-color: rgba(123, 220, 197, 0.92);
  background: rgba(4, 8, 15, 0.84);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.4);
}
.kb-qam .kb-field-tile.invalid .kb-field-box:is(:focus-within, .gpfocus, .gpfocuswithin),
.kb-fullpage .kb-field-tile.invalid .kb-field-box:is(:focus-within, .gpfocus, .gpfocuswithin) {
  border-color: var(--kb-coral);
  box-shadow: 0 0 0 1.5px rgba(255, 107, 59, 0.42);
}
.kb-qam .kb-field-prefix,
.kb-fullpage .kb-field-prefix {
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.03em;
  padding: 1.5px 5px;
  border-radius: 5px;
  color: var(--kb-cyan);
  background: rgba(98, 217, 245, 0.12);
  border: 1px solid rgba(98, 217, 245, 0.25);
  flex-shrink: 0;
  user-select: none;
}
.kb-qam .kb-field-core,
.kb-fullpage .kb-field-core {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  align-items: center;
}
.kb-qam .kb-field-core .DialogInputLabelGroup,
.kb-qam .kb-field-core .DialogInput_Wrapper,
.kb-qam .kb-field-core label,
.kb-fullpage .kb-field-core .DialogInputLabelGroup,
.kb-fullpage .kb-field-core .DialogInput_Wrapper,
.kb-fullpage .kb-field-core label {
  display: flex !important;
  align-items: center !important;
  flex: 1 1 0 !important;
  width: 100% !important;
  min-width: 0 !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  background: transparent !important;
  box-shadow: none !important;
  color: inherit !important;
}
.kb-qam .kb-field-core .DialogLabel,
.kb-qam .kb-field-core .DialogInputRequirementLabel,
.kb-fullpage .kb-field-core .DialogLabel,
.kb-fullpage .kb-field-core .DialogInputRequirementLabel {
  display: none !important;
}
.kb-qam .kb-field-core input,
.kb-qam .kb-field-core input.DialogInput,
.kb-fullpage .kb-field-core input,
.kb-fullpage .kb-field-core input.DialogInput {
  box-sizing: border-box !important;
  width: 100% !important;
  min-width: 0 !important;
  height: 28px !important;
  min-height: 28px !important;
  margin: 0 !important;
  padding: 0 2px !important;
  border: 0 !important;
  border-radius: 0 !important;
  background: transparent !important;
  background-color: transparent !important;
  box-shadow: none !important;
  outline: none !important;
  color: #f2f7fd !important;
  font-size: 11.5px !important;
  line-height: 16px !important;
  font-weight: 600 !important;
}
.kb-qam .kb-field-core.mono input,
.kb-qam .kb-field-core.mono input.DialogInput,
.kb-fullpage .kb-field-core.mono input,
.kb-fullpage .kb-field-core.mono input.DialogInput {
  font-family: var(--kb-mono) !important;
  font-size: 11px !important;
}
.kb-qam .kb-field-core input::placeholder,
.kb-fullpage .kb-field-core input::placeholder {
  color: rgba(139, 155, 176, 0.56) !important;
  font-weight: 500 !important;
}
.kb-qam .kb-field-clear,
.kb-fullpage .kb-field-clear {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.07);
  color: var(--kb-text-2);
  font-size: 11px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  user-select: none;
}
.kb-qam .kb-field-clear:is(:hover, .gpfocus, :focus-visible),
.kb-fullpage .kb-field-clear:is(:hover, .gpfocus, :focus-visible) {
  background: rgba(255, 107, 59, 0.22);
  border-color: var(--kb-coral);
  color: #fff;
  outline: none;
}

/* Bespoke Segmented Pill Switch */
.kb-qam .kb-seg-switch,
.kb-fullpage .kb-seg-switch {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px;
  border-radius: 999px;
  border: 1px solid var(--kb-border);
  background: var(--kb-dark);
}
.kb-qam .kb-seg-pill,
.kb-fullpage .kb-seg-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 9px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  color: var(--kb-muted);
  border: 1px solid transparent;
  cursor: pointer;
  user-select: none;
  transition: all 0.14s ease;
}
.kb-qam .kb-seg-pill.active,
.kb-fullpage .kb-seg-pill.active {
  color: var(--kb-mint);
  background: rgba(123, 220, 197, 0.15);
  border-color: rgba(123, 220, 197, 0.48);
}
.kb-qam .kb-seg-pill:is(:hover, .gpfocus, :focus-visible),
.kb-fullpage .kb-seg-pill:is(:hover, .gpfocus, :focus-visible) {
  color: #fff;
  border-color: rgba(123, 220, 197, 0.85);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.42);
  outline: none;
}

/* Bespoke Destructive Confirm Modal */
.kb-modal-shell,
.kb-modal-shell .DialogContent,
.kb-modal-shell .DialogContent_InnerWidth {
  background: transparent !important;
  box-shadow: none !important;
  padding: 0 !important;
  border: 0 !important;
}
.kb-modal-shell .kb-modal-card {
  box-sizing: border-box;
  width: min(420px, 90vw);
  margin: 0 auto;
  padding: 16px 18px;
  border-radius: 14px;
  background:
    radial-gradient(280px 140px at 12% 0%, rgba(255, 107, 59, 0.12), transparent 68%),
    linear-gradient(180deg, #121925 0%, #0b1018 100%);
  border: 1px solid rgba(255, 107, 59, 0.36);
  box-shadow: 0 22px 54px rgba(0, 0, 0, 0.68), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.kb-modal-shell .kb-modal-badge {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 800;
  color: #ffb49b;
  background: rgba(255, 107, 59, 0.14);
  border: 1px solid rgba(255, 107, 59, 0.36);
}
.kb-modal-shell .kb-modal-title {
  font-size: 14px;
  line-height: 19px;
  font-weight: 800;
  color: #fff;
}
.kb-modal-shell .kb-modal-desc {
  font-size: 11px;
  line-height: 1.5;
  color: var(--kb-text-2);
}
.kb-modal-shell .kb-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}

.kb-qam {
  background:
    radial-gradient(360px 200px at 14% 0%, rgba(123, 220, 197, 0.08), transparent 60%),
    var(--kb-bg);
  padding: 6px 0 12px;
}
.kb-qam .kb-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px 4px;
}
.kb-qam .kb-title, .kb-fullpage .kb-title {
  font-size: 14px;
  line-height: 18px;
  font-weight: 800;
  letter-spacing: -0.01em;
  color: #fff;
}
.kb-qam .kb-subtitle, .kb-fullpage .kb-subtitle {
  color: var(--kb-muted);
  font-size: 10px;
  line-height: 14px;
  margin-top: 1px;
}
.kb-qam .kb-card, .kb-fullpage .kb-card {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.044), rgba(255, 255, 255, 0.024));
  border: 1px solid var(--kb-border);
  border-radius: 11px;
  padding: 10px 12px;
  margin: 7px 12px;
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.14);
}
.kb-qam .kb-detail-sheet {
  border-color: rgba(123, 220, 197, 0.34);
  background: linear-gradient(180deg, rgba(123, 220, 197, 0.075), rgba(255, 255, 255, 0.026));
}
.kb-qam .kb-card-head, .kb-fullpage .kb-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}
.kb-qam .kb-card-title, .kb-fullpage .kb-card-title {
  font-size: 11.5px;
  line-height: 16px;
  font-weight: 750;
  color: #eef3f8;
}
.kb-qam .kb-muted, .kb-fullpage .kb-muted {
  color: var(--kb-muted);
  font-size: 10px;
  line-height: 1.45;
}
.kb-qam .kb-status-pill, .kb-fullpage .kb-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--kb-border);
  border-radius: 999px;
  padding: 2px 8px;
  font-size: 9.5px;
  font-weight: 700;
  color: var(--kb-muted);
  background: var(--kb-dark);
}
.kb-qam .kb-status-pill::before, .kb-fullpage .kb-status-pill::before {
  content: "";
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}
.kb-qam .kb-status-pill.ok, .kb-fullpage .kb-status-pill.ok {
  color: var(--kb-mint);
  border-color: rgba(123, 220, 197, 0.42);
  background: rgba(123, 220, 197, 0.1);
}
.kb-qam .kb-status-pill.warn, .kb-fullpage .kb-status-pill.warn {
  color: var(--kb-amber);
  border-color: rgba(242, 177, 121, 0.42);
  background: rgba(242, 177, 121, 0.08);
}
.kb-qam .kb-mono-tag, .kb-fullpage .kb-mono-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 6px;
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 700;
  color: var(--kb-cyan);
  background: rgba(98, 217, 245, 0.11);
  border: 1px solid rgba(98, 217, 245, 0.26);
}
.kb-qam .kb-kpi-grid, .kb-fullpage .kb-kpi-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}
.kb-qam .kb-kpi, .kb-fullpage .kb-kpi {
  border: 1px solid var(--kb-border);
  border-radius: 9px;
  padding: 8px 9px;
  background: rgba(6, 9, 14, 0.34);
  min-width: 0;
}
.kb-qam .kb-kpi-label, .kb-fullpage .kb-kpi-label {
  color: var(--kb-muted);
  font-size: 9px;
  line-height: 13px;
  margin-bottom: 3px;
}
.kb-qam .kb-kpi-value, .kb-fullpage .kb-kpi-value {
  font-size: 11.5px;
  line-height: 16px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kb-qam .kb-nav-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding: 4px 12px 2px;
}
.kb-qam .kb-compact-button.kb-nav-pill {
  border-radius: 999px;
  min-height: 25px;
  padding: 3px 9px;
  font-size: 10px;
}
.kb-qam .kb-compact-button.kb-nav-pill.active {
  color: var(--kb-mint);
  border-color: rgba(123, 220, 197, 0.55);
  background: rgba(123, 220, 197, 0.14);
}
.kb-qam .kb-toggle-row, .kb-fullpage .kb-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.085);
  background: rgba(6, 9, 14, 0.32);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}
.kb-qam .kb-toggle-row.disabled, .kb-fullpage .kb-toggle-row.disabled {
  opacity: 0.48;
  cursor: default;
}
.kb-qam .kb-toggle-row:is(:hover, .gpfocus, .gpfocuswithin, :focus-visible),
.kb-fullpage .kb-toggle-row:is(:hover, .gpfocus, .gpfocuswithin, :focus-visible) {
  border-color: rgba(123, 220, 197, 0.85);
  background: rgba(255, 255, 255, 0.075);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45);
  outline: none;
}
.kb-qam .kb-mini-toggle, .kb-fullpage .kb-mini-toggle {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 28px;
  height: 15px;
  border-radius: 99px;
  flex-shrink: 0;
  background: rgba(255, 255, 255, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.14);
  transition: background 0.14s ease, border-color 0.14s ease;
}
.kb-qam .kb-mini-toggle.on, .kb-fullpage .kb-mini-toggle.on {
  background: rgba(123, 220, 197, 0.34);
  border-color: rgba(123, 220, 197, 0.58);
}
.kb-qam .kb-mini-toggle i, .kb-fullpage .kb-mini-toggle i {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  margin-left: 1.5px;
  background: #cdd8e4;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
  transition: transform 0.14s ease, background 0.14s ease;
}
.kb-qam .kb-mini-toggle.on i, .kb-fullpage .kb-mini-toggle.on i {
  transform: translateX(12px);
  background: var(--kb-mint);
}
.kb-qam .kb-locale-switcher, .kb-fullpage .kb-locale-switcher {
  display: inline-flex;
  gap: 3px;
  border: 1px solid var(--kb-border);
  border-radius: 999px;
  padding: 2px;
  background: var(--kb-dark);
}
.kb-qam .kb-locale-pill, .kb-fullpage .kb-locale-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 700;
  color: var(--kb-muted);
  cursor: pointer;
  border: 1px solid transparent;
  transition: all 0.14s ease;
}
.kb-qam .kb-locale-pill svg, .kb-fullpage .kb-locale-pill svg {
  width: 13px;
  height: 9px;
  border-radius: 1.5px;
  flex-shrink: 0;
  display: block;
}
.kb-qam .kb-locale-pill.active, .kb-fullpage .kb-locale-pill.active {
  color: var(--kb-mint);
  background: rgba(123, 220, 197, 0.15);
  border-color: rgba(123, 220, 197, 0.45);
}
.kb-qam .kb-locale-pill:is(:hover, .gpfocus, :focus-visible),
.kb-fullpage .kb-locale-pill:is(:hover, .gpfocus, :focus-visible) {
  color: #fff;
  border-color: rgba(123, 220, 197, 0.85);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45);
  outline: none;
}
.kb-qam .kb-progress, .kb-fullpage .kb-progress {
  height: 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  overflow: hidden;
  margin-top: 8px;
}
.kb-qam .kb-progress > span, .kb-fullpage .kb-progress > span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--kb-mint), var(--kb-cyan));
}

.kb-fullpage {
  container: kb-page / size;
  background:
    radial-gradient(620px 360px at 14% 0%, rgba(123, 220, 197, 0.09), transparent 58%),
    radial-gradient(480px 320px at 90% 8%, rgba(98, 217, 245, 0.07), transparent 55%),
    var(--kb-bg);
}
.kb-fullpage .kb-page-frame {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
.kb-fullpage .kb-page-nav {
  box-sizing: border-box;
  width: 148px;
  flex: 0 0 148px;
  transition: width 190ms cubic-bezier(0.22, 1, 0.36, 1), flex-basis 190ms cubic-bezier(0.22, 1, 0.36, 1), padding 190ms ease;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 8px;
  background: linear-gradient(180deg, rgba(13, 18, 26, 0.94), rgba(9, 13, 20, 0.98));
  border-right: 1px solid rgba(255, 255, 255, 0.07);
}
.kb-fullpage .kb-rail-brand {
  padding: 2px 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  margin-bottom: 4px;
}
.kb-fullpage .kb-rail-title {
  margin: 0;
  font-size: 12px;
  line-height: 16px;
  font-weight: 800;
  color: #fff;
}
.kb-fullpage .kb-rail-rec {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 9px;
  font-weight: 700;
  color: var(--kb-mint);
}
.kb-fullpage .kb-rail-rec.warn {
  color: var(--kb-amber);
}
.kb-fullpage .kb-rail-rec i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 6px currentColor;
  display: inline-block;
}
.kb-fullpage .kb-rail-sub {
  font-size: 8.5px;
  color: #6e8096;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kb-fullpage .kb-page-nav .kb-compact-button.kb-rail-btn {
  width: 100%;
  min-height: 32px;
  padding: 6px 9px;
  justify-content: flex-start;
  text-align: left;
  border-radius: 8px;
  font-size: 10.5px;
  line-height: 15px;
  margin: 0;
  background: transparent;
  border: 1px solid transparent;
  color: #9db0c4;
}
.kb-fullpage .kb-page-nav .kb-compact-button.kb-rail-btn:is(:hover, .gpfocus, :focus-visible, :active) {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
  border-color: rgba(123, 220, 197, 0.85);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45);
}
.kb-fullpage .kb-page-nav .kb-compact-button.kb-rail-current,
.kb-fullpage .kb-compact-button.kb-rail-current {
  background: linear-gradient(90deg, rgba(123, 220, 197, 0.16), rgba(98, 217, 245, 0.06));
  border-color: rgba(123, 220, 197, 0.38);
  color: #fff;
}
.kb-fullpage .kb-page-nav .kb-compact-button.kb-rail-current {
  box-shadow: inset 2.5px 0 0 var(--kb-mint);
}
.kb-fullpage .kb-page-nav .kb-compact-button.kb-rail-current:is(:gpfocus, .gpfocus, :focus-visible) {
  border-color: rgba(123, 220, 197, 0.85);
  box-shadow: inset 2.5px 0 0 var(--kb-mint), 0 0 0 1.5px rgba(123, 220, 197, 0.45);
}
.kb-fullpage .kb-rail-footer {
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.kb-fullpage .kb-page-main {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
}
.kb-fullpage .kb-main-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px 6px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.055);
}
.kb-fullpage .kb-content {
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: none;
  padding: 8px 16px 26px;
}
.kb-fullpage .kb-content::-webkit-scrollbar {
  display: none;
}
.kb-fullpage .kb-content > .kb-card {
  margin: 0 0 10px;
}
.kb-fullpage .kb-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.kb-fullpage .kb-phrase-form-grid {
  display: grid;
  grid-template-columns: 1.2fr 1.2fr 0.85fr;
  gap: 8px;
}
.kb-fullpage .kb-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.055);
}
.kb-fullpage .kb-row:last-child {
  border-bottom: 0;
}
.kb-fullpage .kb-list-title {
  font-size: 11.5px;
  font-weight: 700;
  color: #eef3f8;
}
.kb-fullpage .kb-list-desc {
  color: var(--kb-muted);
  font-size: 9.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

/* Bento Sub-Tiles (Repos, Phrases, Bundles, Licenses, Typing Lab Candidate Keycaps) */
.kb-fullpage .kb-bento-tile {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 7px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.088);
  background: rgba(6, 9, 14, 0.34);
  min-width: 0;
}
.kb-fullpage .kb-bento-tile.highlight {
  border-color: rgba(123, 220, 197, 0.42);
  background: linear-gradient(180deg, rgba(123, 220, 197, 0.085), rgba(6, 9, 14, 0.36));
}
.kb-fullpage .kb-cand-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.kb-fullpage .kb-cand-key {
  position: relative;
  flex: 1 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 38px;
  min-width: 56px;
  padding: 6px 12px 5px 18px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.11);
  background: linear-gradient(180deg, rgba(32, 41, 56, 0.78), rgba(18, 24, 34, 0.86));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.07), 0 3px 8px rgba(0, 0, 0, 0.25);
}
.kb-fullpage .kb-cand-key.primary {
  border-color: rgba(123, 220, 197, 0.55);
  background: linear-gradient(180deg, rgba(123, 220, 197, 0.2), rgba(20, 32, 38, 0.88));
}
.kb-fullpage .kb-cand-key.empty {
  opacity: 0.36;
  background: rgba(6, 9, 14, 0.28);
  box-shadow: none;
}
.kb-fullpage .kb-cand-idx {
  position: absolute;
  left: 6px;
  top: 4px;
  font-family: var(--kb-mono);
  font-size: 8.5px;
  font-weight: 800;
  color: var(--kb-cyan);
  opacity: 0.85;
}
.kb-fullpage .kb-cand-word {
  font-size: 12.5px;
  font-weight: 750;
  color: #f4f8fc;
  white-space: nowrap;
  padding-top: 4px;
}
.kb-fullpage .kb-cand-key.primary .kb-cand-word {
  color: #ecfffb;
}
.kb-fullpage .kb-code-reader {
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.088);
  background: rgba(4, 7, 12, 0.58);
  font-family: var(--kb-mono);
  font-size: 10px;
  line-height: 1.55;
  color: var(--kb-text-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.kb-fullpage .kb-studio-hero {
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr);
  gap: 12px;
  align-items: stretch;
}
@container kb-page (max-width: 660px) {
  .kb-fullpage .kb-studio-hero {
    grid-template-columns: 1fr;
  }
}
.kb-fullpage .kb-studio-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.kb-fullpage .kb-studio-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.kb-fullpage .kb-studio-grid-4 {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
}
@container kb-page (max-width: 560px) {
  .kb-fullpage .kb-studio-grid-2,
  .kb-fullpage .kb-studio-grid-3,
  .kb-fullpage .kb-studio-grid-4,
  .kb-fullpage .kb-phrase-form-grid {
    grid-template-columns: 1fr;
  }
}
.kb-fullpage .kb-screen-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  border-radius: 10px;
  background:
    radial-gradient(140px 90px at 78% 18%, rgba(98, 217, 245, 0.13), transparent 70%),
    linear-gradient(180deg, #0d1420 0%, #090d14 100%);
  border: 1px solid rgba(255, 255, 255, 0.13);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 8px 20px rgba(0, 0, 0, 0.34);
  overflow: hidden;
}
.kb-fullpage .kb-screen-topbar {
  height: 11%;
  background: rgba(255, 255, 255, 0.045);
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  display: flex;
  align-items: center;
  padding: 0 7px;
  gap: 4px;
}
.kb-fullpage .kb-screen-topbar i {
  width: 18px;
  height: 3px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.16);
}
.kb-fullpage .kb-screen-mock-lines {
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  opacity: 0.38;
  pointer-events: none;
}
.kb-fullpage .kb-screen-mock-lines span {
  display: block;
  height: 5px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.12);
}
.kb-fullpage .kb-screen-anchor-dot {
  position: absolute;
  width: 14px;
  height: 14px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  background: rgba(11, 16, 24, 0.72);
  cursor: pointer;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.14s ease, border-color 0.14s ease, background 0.14s ease;
}
.kb-fullpage .kb-screen-anchor-dot::after {
  content: "";
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.48);
}
.kb-fullpage .kb-screen-anchor-dot.active {
  border-color: var(--kb-mint);
  background: rgba(123, 220, 197, 0.24);
  box-shadow: 0 0 8px rgba(123, 220, 197, 0.5);
}
.kb-fullpage .kb-screen-anchor-dot.active::after {
  background: var(--kb-mint);
}
.kb-fullpage .kb-screen-anchor-dot:is(:hover, .gpfocus, :focus-visible) {
  transform: scale(1.22);
  border-color: var(--kb-cyan);
  outline: none;
}
.kb-fullpage .kb-mini-osk {
  position: absolute;
  z-index: 3;
  box-sizing: border-box;
  padding: 3px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 2px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.55);
  transition: all 0.16s cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
}
.kb-fullpage .kb-mini-osk-row {
  display: flex;
  flex: 1;
  gap: var(--mini-gap, 1.5px);
}
.kb-fullpage .kb-mini-osk-key {
  flex: 1;
  border-radius: var(--mini-radius, 2px);
  background: var(--mini-key-bg, rgba(35, 43, 56, 0.94));
}
.kb-fullpage .kb-preset-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 6px;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(6, 9, 14, 0.34);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}
.kb-fullpage .kb-preset-card.active {
  border-color: rgba(123, 220, 197, 0.62);
  background: linear-gradient(180deg, rgba(123, 220, 197, 0.13), rgba(98, 217, 245, 0.04));
  box-shadow: inset 0 1px 0 rgba(123, 220, 197, 0.22);
}
.kb-fullpage .kb-preset-card:is(:hover, .gpfocus, :focus-visible) {
  border-color: rgba(123, 220, 197, 0.9);
  background: rgba(255, 255, 255, 0.075);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45);
  outline: none;
}
.kb-fullpage .kb-preset-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.kb-fullpage .kb-preset-badge {
  font-size: 9px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  color: var(--kb-cyan);
  background: rgba(98, 217, 245, 0.12);
  border: 1px solid rgba(98, 217, 245, 0.28);
}
.kb-fullpage .kb-slider-tile {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.085);
  background: rgba(6, 9, 14, 0.32);
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}
.kb-fullpage .kb-slider-tile.disabled {
  opacity: 0.44;
  pointer-events: none;
}
.kb-fullpage .kb-slider-tile:is(:hover, .gpfocus, .gpfocuswithin, :focus-visible) {
  border-color: rgba(123, 220, 197, 0.85);
  background: rgba(255, 255, 255, 0.06);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.42);
  outline: none;
}
.kb-fullpage .kb-slider-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.kb-fullpage .kb-slider-val {
  font-size: 10px;
  font-weight: 800;
  color: var(--kb-mint);
  background: rgba(123, 220, 197, 0.11);
  border: 1px solid rgba(123, 220, 197, 0.28);
  border-radius: 6px;
  padding: 1px 6px;
  flex-shrink: 0;
}
.kb-fullpage .kb-slider-ctrl {
  display: flex;
  align-items: center;
  gap: 8px;
  touch-action: none;
  user-select: none;
}
.kb-fullpage .kb-step-btn {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.055);
  color: #dbe5f0;
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  user-select: none;
  touch-action: none;
}
.kb-fullpage .kb-step-btn:hover,
.kb-fullpage .kb-step-btn:active {
  background: rgba(123, 220, 197, 0.22);
  border-color: var(--kb-mint);
  color: #fff;
}
.kb-fullpage .kb-slider-track-wrap {
  position: relative;
  flex: 1;
  height: 24px;
  display: flex;
  align-items: center;
  cursor: pointer;
  touch-action: none;
}
.kb-fullpage .kb-slider-track {
  position: relative;
  width: 100%;
  height: 14px;
  padding: 0 7px;
  box-sizing: border-box;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.075);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.36);
  overflow: hidden;
  display: flex;
  align-items: center;
}
.kb-fullpage .kb-slider-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: 999px;
  background: linear-gradient(90deg, rgba(123, 220, 197, 0.52), rgba(98, 217, 245, 0.62));
  pointer-events: none;
}
.kb-fullpage .kb-slider-rail {
  position: relative;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.kb-fullpage .kb-slider-thumb {
  position: absolute;
  top: 50%;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  background: #fff;
  border: 2px solid var(--kb-cyan);
  box-shadow: 0 1px 5px rgba(0, 0, 0, 0.45), 0 0 7px rgba(98, 217, 245, 0.65);
}
.kb-fullpage .kb-swatch-row {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.kb-fullpage .kb-swatch-dot {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.28);
  display: inline-block;
}
.kb-fullpage .kb-color-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(6, 9, 14, 0.4);
  font-size: 10px;
  font-weight: 700;
  color: var(--kb-text-2);
  cursor: pointer;
}
.kb-fullpage .kb-color-chip.active {
  border-color: var(--kb-mint);
  color: #fff;
  background: rgba(123, 220, 197, 0.15);
}
.kb-fullpage .kb-color-chip:is(:hover, .gpfocus, :focus-visible) {
  border-color: var(--kb-cyan);
  box-shadow: 0 0 0 1.5px rgba(98, 217, 245, 0.4);
  outline: none;
}


/* Interactive Simulated Virtual Keyboard Preview Stage in Appearance Studio */
.kb-fullpage .kb-sim-stage {
  position: relative;
  width: 100%;
  height: clamp(252px, calc(100vh - 282px), 440px);
  border-radius: 11px;
  background:
    radial-gradient(280px 140px at 18% 22%, rgba(98, 217, 245, 0.16), transparent 72%),
    radial-gradient(260px 150px at 82% 30%, rgba(194, 165, 255, 0.14), transparent 72%),
    linear-gradient(180deg, #0f1826 0%, #090e17 100%);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 10px 26px rgba(0, 0, 0, 0.38);
  overflow: hidden;
  user-select: none;
}
.kb-fullpage .kb-sim-hud {
  position: relative;
  z-index: 14;
  height: 28px;
  padding: 0 8px;
  gap: 6px;
  background: rgba(6, 10, 16, 0.68);
  border-bottom: 1px solid rgba(255, 255, 255, 0.075);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.kb-fullpage .kb-sim-hud-scale {
  flex-shrink: 0;
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 750;
  color: var(--kb-muted);
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 999px;
  padding: 1px 7px;
  line-height: 15px;
  user-select: none;
}
.kb-fullpage .kb-sim-hud-output {
  position: relative;
  flex: 1 1 0;
  min-width: 140px;
  max-width: 460px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 21px;
  padding: 0 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.048);
  border: 1px solid rgba(255, 255, 255, 0.11);
  transition: border-color 140ms ease, background 140ms ease, box-shadow 140ms ease;
}
.kb-fullpage .kb-sim-hud-output.has-text {
  background: rgba(12, 18, 28, 0.78);
  border-color: rgba(123, 220, 197, 0.36);
}
.kb-fullpage .kb-sim-hud-output:is(:focus-within, .gpfocus, .gpfocuswithin),
.kb-fullpage .kb-sim-hud-output.is-live-osk {
  background: rgba(10, 17, 27, 0.92);
  border-color: rgba(98, 217, 245, 0.85);
  box-shadow: 0 0 0 1.5px rgba(98, 217, 245, 0.38);
}
.kb-fullpage .kb-sim-hud-input-core {
  flex: 1 1 0;
  min-width: 0;
  height: 19px;
}
.kb-fullpage .kb-sim-hud-input-core input,
.kb-fullpage .kb-sim-hud-input-core input.DialogInput {
  height: 19px !important;
  min-height: 19px !important;
  font-size: 10.5px !important;
  font-weight: 650 !important;
  line-height: 19px !important;
  text-align: center !important;
  color: #f3f8ff !important;
  padding: 0 2px !important;
}
.kb-fullpage .kb-sim-hud-input-core input::placeholder {
  font-size: 9.6px !important;
  font-weight: 500 !important;
  color: rgba(188, 202, 219, 0.54) !important;
}
.kb-fullpage .kb-sim-hud-composing {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  color: var(--kb-cyan);
  text-decoration: underline;
  text-underline-offset: 2px;
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kb-fullpage .kb-sim-hud-clear {
  flex-shrink: 0;
  font-size: 11.5px;
  line-height: 1;
  color: var(--kb-muted);
  cursor: pointer;
  padding: 1px 3px;
}
.kb-fullpage .kb-sim-hud-clear:hover {
  color: var(--kb-coral);
}
.kb-fullpage .kb-sim-hud-realbtn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 21px;
  padding: 0 9px;
  border-radius: 999px;
  font-size: 9.6px;
  font-weight: 750;
  color: #e6f2ff;
  background: rgba(98, 217, 245, 0.13);
  border: 1px solid rgba(98, 217, 245, 0.36);
  cursor: pointer;
  user-select: none;
  transition: all 130ms ease;
}
.kb-fullpage .kb-sim-hud-realbtn.active {
  color: #09131c;
  background: linear-gradient(90deg, var(--kb-mint), var(--kb-cyan));
  border-color: transparent;
  box-shadow: 0 0 10px rgba(98, 217, 245, 0.45);
}
.kb-fullpage .kb-sim-hud-realbtn:is(:hover, .gpfocus, :focus-visible) {
  border-color: #ffffff;
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.72);
  outline: none;
}
.kb-fullpage .kb-sim-osk.is-yielded {
  opacity: 0.28;
  pointer-events: none;
}
.kb-fullpage .kb-sim-backdrop {
  position: absolute;
  inset: 34px 16px 12px;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  pointer-events: none;
  z-index: 1;
}
.kb-fullpage .kb-sim-workshop-card {
  border-radius: 9px;
  padding: 7px;
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid rgba(255, 255, 255, 0.075);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.kb-fullpage .kb-sim-workshop-card .kb-sim-art {
  flex: 1;
  min-height: 68px;
  border-radius: 6px;
}
.kb-fullpage .kb-sim-workshop-card.c1 .kb-sim-art {
  background: linear-gradient(135deg, rgba(52, 168, 216, 0.52), rgba(28, 76, 132, 0.42), rgba(123, 220, 197, 0.36));
}
.kb-fullpage .kb-sim-workshop-card.c2 .kb-sim-art {
  background: linear-gradient(135deg, rgba(242, 145, 95, 0.5), rgba(168, 62, 88, 0.42), rgba(242, 196, 121, 0.35));
}
.kb-fullpage .kb-sim-workshop-card.c3 .kb-sim-art {
  background: linear-gradient(135deg, rgba(154, 118, 245, 0.5), rgba(64, 88, 182, 0.44), rgba(98, 217, 245, 0.34));
}
.kb-fullpage .kb-sim-workshop-card > span {
  display: block;
  height: 5px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.16);
}
.kb-fullpage .kb-sim-osk {
  position: absolute;
  z-index: 5;
  box-sizing: border-box;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  touch-action: none;
  cursor: crosshair;
}
.kb-fullpage .kb-sim-osk.docked {
  left: 0 !important;
  right: 0 !important;
  bottom: 0 !important;
  width: 100% !important;
}
.kb-fullpage .kb-sim-underlay {
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
}
.kb-fullpage .kb-sim-wallpaper {
  position: absolute;
  inset: 0;
  background-repeat: no-repeat;
  transform-origin: center;
}
.kb-fullpage .kb-sim-scrim {
  position: absolute;
  inset: 0;
}
.kb-fullpage .kb-sim-dragbar {
  position: absolute;
  top: -13px;
  left: 50%;
  transform: translateX(-50%);
  width: 84px;
  height: 12px;
  border-radius: 999px;
  background: rgba(15, 20, 29, 0.04);
  border: 1px solid transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  touch-action: none;
  z-index: 10;
  transition: all 160ms cubic-bezier(0.22, 1, 0.36, 1);
}
.kb-fullpage .kb-sim-dragbar::after {
  content: "";
  width: 28px;
  height: 2.5px;
  border-radius: 999px;
  background: rgba(235, 243, 252, 0.25);
  transition: all 160ms cubic-bezier(0.22, 1, 0.36, 1);
}
.kb-fullpage .kb-sim-dragbar:hover:not(.is-dragging) {
  background: rgba(15, 20, 29, 0.38);
  border-color: rgba(255, 255, 255, 0.12);
}
.kb-fullpage .kb-sim-dragbar:hover:not(.is-dragging)::after {
  width: 34px;
  background: rgba(235, 243, 252, 0.6);
}
.kb-fullpage .kb-sim-dragbar.is-dragging {
  cursor: grabbing;
  background: rgba(14, 19, 28, 0.94);
  border-color: rgba(255, 255, 255, 0.25);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.52);
  transform: translateX(-50%) scale(1.05);
}
.kb-fullpage .kb-sim-dragbar.is-dragging::after {
  width: 38px;
  height: 3.5px;
  background: var(--sim-accent, #62d9f5);
  box-shadow: 0 0 8px var(--sim-accent, #62d9f5);
}
.kb-fullpage .kb-sim-ime-shell {
  position: relative;
  width: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  z-index: 9;
}
.kb-fullpage .kb-sim-ime-preedit-lip {
  width: 100%;
  padding: 0 26px 1px 4px;
  box-sizing: border-box;
  font-weight: 750;
  line-height: 1.15;
  letter-spacing: 0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}
.kb-fullpage .kb-sim-ime-row {
  display: flex;
  flex-wrap: nowrap;
  align-items: stretch;
  box-sizing: border-box;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  touch-action: pan-x;
}
.kb-fullpage .kb-sim-ime-row::-webkit-scrollbar {
  display: none;
}
.kb-fullpage .kb-sim-ime-row.is-expanded {
  flex-wrap: wrap;
  align-content: flex-start;
  overflow-x: hidden;
  overflow-y: auto;
  touch-action: pan-y;
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.48);
}
.kb-fullpage .kb-sim-ime-cell {
  flex: 1 0 auto;
  width: auto;
  min-width: 28px;
  box-sizing: border-box;
  cursor: pointer;
}
.kb-fullpage .kb-sim-ime-pill {
  width: 100%;
  height: 100%;
  padding: 0 7px;
  box-sizing: border-box;
  border: 1px solid rgba(255, 255, 255, 0.13);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.09);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 650;
}
.kb-fullpage .kb-sim-ime-pill > span {
  overflow: visible;
  text-overflow: clip;
  white-space: nowrap;
}
.kb-fullpage .kb-sim-ime-expand-btn {
  position: absolute;
  right: 1px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-sizing: border-box;
  border: 1px solid rgba(255, 255, 255, 0.15);
  background: rgba(18, 25, 36, 0.78);
  color: #e6effa;
  z-index: 11;
  user-select: none;
  transition: background-color 90ms ease, border-color 90ms ease;
}
.kb-fullpage .kb-sim-ime-expand-btn:hover,
.kb-fullpage .kb-sim-ime-expand-btn[data-sim-pad-hover="1"] {
  border-color: var(--kb-cyan);
  background: rgba(98, 217, 245, 0.24);
  color: #ffffff;
}
.kb-fullpage .kb-sim-row {
  display: flex;
  align-items: stretch;
  width: 100%;
  box-sizing: border-box;
}
.kb-fullpage .kb-sim-key-wrap {
  box-sizing: border-box;
  min-width: 0;
}
.kb-fullpage .kb-sim-keycap {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  border: 1px solid rgba(255, 255, 255, 0.14);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 650;
  line-height: 1;
  transition: border-color 70ms ease, box-shadow 70ms ease;
}
.kb-fullpage .kb-sim-keycap > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
}
.kb-fullpage .kb-sim-keycap > .kb-sim-sublabel {
  position: absolute;
  top: 1.5px;
  right: 2.5px;
  line-height: 1;
  opacity: 0.56;
  font-weight: 500;
  pointer-events: none;
}
.kb-fullpage .kb-sim-trail-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 8;
}
.kb-fullpage .kb-sim-pad-layer {
  position: absolute;
  top: 0;
  bottom: 0;
  pointer-events: none;
  overflow: hidden;
  border-radius: inherit;
  contain: layout paint;
  z-index: 12;
}
.kb-fullpage .kb-sim-pad-layer.is-left {
  left: 0;
}
.kb-fullpage .kb-sim-pad-layer.is-right {
  right: 0;
}
.kb-fullpage .kb-sim-pad-cursor {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
  will-change: transform, opacity;
  filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.36));
  transition: opacity 70ms ease;
}
.kb-fullpage .kb-sim-osk[data-sim-stock-hover="1"] [data-sim-pad-hover="1"] > .kb-sim-keycap,
.kb-fullpage .kb-sim-osk[data-sim-stock-hover="1"] [data-sim-pad-hover="1"] > .kb-sim-ime-pill {
  background: #ffffff !important;
  border-color: #ffffff !important;
  color: #0e141b !important;
}
.kb-fullpage .kb-sim-osk[data-sim-stock-hover="0"] [data-sim-pad-hover="1"] > .kb-sim-keycap,
.kb-fullpage .kb-sim-osk[data-sim-stock-hover="0"] [data-sim-pad-hover="1"] > .kb-sim-ime-pill {
  background-color: color-mix(in srgb, var(--sim-accent, #62d9f5) 38%, rgba(34, 42, 56, 0.92)) !important;
  border-color: color-mix(in srgb, var(--sim-accent, #62d9f5) 78%, rgba(255, 255, 255, 0.38)) !important;
  color: #ffffff !important;
}


/* Collapsible Left Navigation Rail */
.kb-fullpage .kb-page-nav.collapsed {
  width: 48px !important;
  flex: 0 0 48px !important;
  padding: 8px 5px !important;
}
.kb-fullpage .kb-page-nav.collapsed .kb-rail-brand {
  padding: 0 0 6px;
}
.kb-fullpage .kb-page-nav .kb-rail-collapse-btn {
  min-height: 24px !important;
  width: 24px !important;
  padding: 0 !important;
  border-radius: 6px !important;
  flex-shrink: 0;
}
.kb-fullpage .kb-page-nav.collapsed .kb-compact-button.kb-rail-btn {
  justify-content: center !important;
  padding: 6px 0 !important;
}

/* Tile Icons & Reactive Micro-Glyphs */
.kb-qam .kb-tile-icon,
.kb-fullpage .kb-tile-icon {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: rgba(123, 220, 197, 0.11);
  border: 1px solid rgba(123, 220, 197, 0.24);
  color: var(--kb-mint);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  flex-shrink: 0;
}
.kb-fullpage .kb-glyph {
  flex-shrink: 0;
  color: var(--kb-text-2);
}

/* Single-Screen Pinned WYSIWYG Appearance Studio */
.kb-fullpage .kb-content.kb-content-studio {
  padding: 6px 12px 6px !important;
  overflow-y: auto;
}
.kb-fullpage .kb-wysiwyg-studio {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 100%;
}
.kb-fullpage .kb-studio-dockbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.kb-fullpage .kb-dock-tabs {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2.5px;
  border-radius: 10px;
  background: rgba(6, 9, 14, 0.62);
  border: 1px solid rgba(255, 255, 255, 0.1);
}
.kb-fullpage .kb-dock-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border-radius: 7.5px;
  font-size: 10.5px;
  font-weight: 750;
  color: var(--kb-muted);
  border: 1px solid transparent;
  cursor: pointer;
  user-select: none;
  transition: all 140ms ease;
}
.kb-fullpage .kb-dock-tab.active {
  color: #ebfffb;
  background: linear-gradient(135deg, rgba(123, 220, 197, 0.22), rgba(98, 217, 245, 0.12));
  border-color: rgba(123, 220, 197, 0.5);
}
.kb-fullpage .kb-dock-tab:is(:hover, .gpfocus, :focus-visible) {
  color: #fff;
  border-color: rgba(123, 220, 197, 0.88);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.42);
  outline: none;
}
.kb-fullpage .kb-quick-chips {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.kb-fullpage .kb-icon-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 9.8px;
  font-weight: 700;
  color: var(--kb-muted);
  background: rgba(6, 9, 14, 0.45);
  border: 1px solid rgba(255, 255, 255, 0.09);
  cursor: pointer;
  user-select: none;
  transition: all 140ms ease;
}
.kb-fullpage .kb-icon-chip.on {
  color: var(--kb-mint);
  background: rgba(123, 220, 197, 0.13);
  border-color: rgba(123, 220, 197, 0.46);
}
.kb-fullpage .kb-icon-chip.disabled {
  opacity: 0.38;
  pointer-events: none;
}
.kb-fullpage .kb-icon-chip:is(:hover, .gpfocus, :focus-visible) {
  color: #fff;
  border-color: rgba(123, 220, 197, 0.88);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.4);
  outline: none;
}
.kb-fullpage .kb-studio-dock-pane {
  padding: 6px 9px;
  border-radius: 11px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.042), rgba(255, 255, 255, 0.02));
  border: 1px solid var(--kb-border);
}
.kb-fullpage .kb-studio-dock-pane .kb-bento-tile {
  padding: 5px 9px;
  gap: 3px;
}
.kb-fullpage .kb-studio-dock-pane .kb-studio-grid-3 {
  gap: 5px;
}
.kb-fullpage .kb-iconic-card {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 10px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(6, 9, 14, 0.36);
  color: var(--kb-text-2);
  cursor: pointer;
  transition: all 140ms ease;
}
.kb-fullpage .kb-iconic-card.active {
  color: #fff;
  border-color: rgba(123, 220, 197, 0.62);
  background: linear-gradient(135deg, rgba(123, 220, 197, 0.14), rgba(98, 217, 245, 0.05));
}
.kb-fullpage .kb-iconic-card:is(:hover, .gpfocus, :focus-visible) {
  border-color: rgba(123, 220, 197, 0.9);
  background: rgba(255, 255, 255, 0.08);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.44);
  outline: none;
}
.kb-fullpage .kb-wallpaper-dock {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.kb-fullpage .kb-wp-strip {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.kb-fullpage .kb-wp-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 650;
  color: var(--kb-text-2);
  background: rgba(6, 9, 14, 0.5);
  border: 1px solid rgba(255, 255, 255, 0.11);
}
.kb-fullpage .kb-wp-pill.active {
  color: var(--kb-mint);
  border-color: rgba(123, 220, 197, 0.52);
  background: rgba(123, 220, 197, 0.12);
}
.kb-fullpage .kb-wp-name {
  cursor: pointer;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kb-fullpage .kb-wp-del {
  cursor: pointer;
  color: var(--kb-muted);
  font-size: 11px;
  padding: 0 2px;
}
.kb-fullpage .kb-wp-del:hover {
  color: var(--kb-coral);
}

@container kb-page (min-width: 1120px) {
  .kb-fullpage .kb-page-nav:not(.collapsed) {
    width: clamp(172px, 14cqi, 214px);
    flex-basis: clamp(172px, 14cqi, 214px);
    padding: 12px 10px;
  }
}
.kb-fullpage .kb-screen-anchor-row {
  position: absolute;
  left: 0;
  right: 0;
  height: 14px;
  pointer-events: none;
  z-index: 6;
}
.kb-fullpage .kb-screen-anchor-row.is-top {
  top: 32px;
}
.kb-fullpage .kb-screen-anchor-row.is-bottom {
  bottom: 8px;
}
.kb-fullpage .kb-screen-anchor-row .kb-screen-anchor-dot {
  pointer-events: auto;
}
.kb-fullpage .kb-slider-tile.adjusting {
  border-color: var(--kb-cyan) !important;
  background: linear-gradient(180deg, rgba(98, 217, 245, 0.14), rgba(6, 9, 14, 0.48)) !important;
  box-shadow: 0 0 0 2px rgba(98, 217, 245, 0.52), 0 6px 18px rgba(0, 0, 0, 0.34) !important;
}
.kb-fullpage .kb-slider-tile.adjusting .kb-slider-val {
  color: #fff;
  background: rgba(98, 217, 245, 0.24);
  border-color: var(--kb-cyan);
}
.kb-fullpage .kb-slider-tile.adjusting .kb-slider-thumb {
  transform: translate(-50%, -50%) scale(1.22);
  border-color: var(--kb-mint);
  box-shadow: 0 0 12px rgba(123, 220, 197, 0.88);
}
.kb-fullpage .kb-sim-hud-clear:is(:hover, .gpfocus, :focus-visible) {
  color: #fff;
  background: rgba(255, 107, 59, 0.28);
  border-radius: 999px;
  box-shadow: 0 0 0 1.5px var(--kb-coral);
  outline: none;
}
.kb-fullpage .kb-sim-ime-cell:is(:hover, .gpfocus, :focus-visible) {
  outline: none;
}
.kb-fullpage .kb-sim-ime-cell:is(:hover, .gpfocus, :focus-visible) .kb-sim-ime-pill {
  border-color: var(--kb-cyan) !important;
  box-shadow: 0 0 0 1.5px rgba(98, 217, 245, 0.55) !important;
}
.kb-fullpage .kb-wp-name:is(:hover, .gpfocus, :focus-visible) {
  color: #fff;
  background: rgba(123, 220, 197, 0.2);
  border-radius: 999px;
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.78);
  outline: none;
}
.kb-fullpage .kb-wp-del:is(:hover, .gpfocus, :focus-visible) {
  color: #fff;
  background: rgba(255, 107, 59, 0.28);
  border-radius: 999px;
  box-shadow: 0 0 0 1.5px var(--kb-coral);
  outline: none;
}

`;

export function KeyboardBuddyStyles() {
  return <style data-keyboard-buddy-styles="1">{kbStyles}</style>;
}
