export const kbPrimitiveStyles = `/* Bespoke Keyboard Buddy ActionButton (zero stock .DialogButton dependency) */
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

`;
