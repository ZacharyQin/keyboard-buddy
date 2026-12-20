export const kbStyles = `
.kb-qam, .kb-fullpage {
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
  color: var(--kb-text);
  font-variant-numeric: tabular-nums;
}
.kb-qam button.DialogButton:is(:active, :enabled:active, :enabled:active:hover),
.kb-fullpage button.DialogButton:is(:active, :enabled:active, :enabled:active:hover) {
  scale: none !important;
}
.kb-qam button.kb-compact-button.DialogButton,
.kb-qam button.kb-compact-button.DialogButton:enabled,
.kb-qam button.kb-compact-button.DialogButton:active,
.kb-qam button.kb-compact-button.DialogButton:enabled:active,
.kb-qam button.kb-compact-button.DialogButton:enabled:active:hover,
.kb-fullpage button.kb-compact-button.DialogButton,
.kb-fullpage button.kb-compact-button.DialogButton:enabled,
.kb-fullpage button.kb-compact-button.DialogButton:active,
.kb-fullpage button.kb-compact-button.DialogButton:enabled:active,
.kb-fullpage button.kb-compact-button.DialogButton:enabled:active:hover {
  box-sizing: border-box;
  width: auto;
  min-width: 0;
  min-height: 28px;
  padding: 5px 10px;
  font-size: 11px;
  line-height: 16px;
  font-weight: 700;
  border-radius: 8px;
  margin: 0;
  background: rgba(255, 255, 255, 0.055);
  color: #dbe5f0;
  border: 1px solid rgba(255, 255, 255, 0.11);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.kb-qam button.kb-compact-button.DialogButton:disabled,
.kb-fullpage button.kb-compact-button.DialogButton:disabled {
  opacity: 0.44;
}
.kb-qam button.kb-compact-button.DialogButton:is(.gpfocus, :focus-visible, :hover, :active),
.kb-qam button.kb-compact-button.DialogButton:enabled:active:hover,
.kb-fullpage button.kb-compact-button.DialogButton:is(.gpfocus, :focus-visible, :hover, :active),
.kb-fullpage button.kb-compact-button.DialogButton:enabled:active:hover {
  background: rgba(255, 255, 255, 0.11) !important;
  color: #fff !important;
  border-color: rgba(123, 220, 197, 0.85) !important;
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important;
  outline: none !important;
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
  margin-bottom: 6px;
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
.kb-qam button.kb-nav-pill.DialogButton,
.kb-qam button.kb-nav-pill.DialogButton:enabled {
  border-radius: 999px;
  min-height: 25px;
  padding: 3px 9px;
  font-size: 10px;
}
.kb-qam button.kb-nav-pill.active.DialogButton,
.kb-qam button.kb-nav-pill.active.DialogButton:enabled {
  color: var(--kb-mint);
  border-color: rgba(123, 220, 197, 0.55);
  background: rgba(123, 220, 197, 0.14);
}
.kb-qam .kb-toggle-row, .kb-fullpage .kb-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 9px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(6, 9, 14, 0.28);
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
.kb-fullpage .kb-page-nav button.kb-rail-btn.DialogButton,
.kb-fullpage .kb-page-nav button.kb-rail-btn.DialogButton:enabled,
.kb-fullpage .kb-page-nav button.kb-rail-btn.DialogButton:active,
.kb-fullpage .kb-page-nav button.kb-rail-btn.DialogButton:enabled:active,
.kb-fullpage .kb-page-nav button.kb-rail-btn.DialogButton:enabled:active:hover {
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
.kb-fullpage .kb-page-nav button.kb-rail-btn.DialogButton:is(:hover, .gpfocus, :focus-visible, :active),
.kb-fullpage .kb-page-nav button.kb-rail-btn.DialogButton:enabled:active:hover {
  background: rgba(255, 255, 255, 0.08) !important;
  color: #fff !important;
  border-color: rgba(123, 220, 197, 0.85) !important;
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important;
}
.kb-fullpage .kb-page-nav button.kb-rail-current.DialogButton,
.kb-fullpage .kb-page-nav button.kb-rail-current.DialogButton:enabled:active:hover {
  background: linear-gradient(90deg, rgba(123, 220, 197, 0.16), rgba(98, 217, 245, 0.06)) !important;
  border-color: rgba(123, 220, 197, 0.36) !important;
  color: #fff !important;
  box-shadow: inset 2.5px 0 0 var(--kb-mint) !important;
}
.kb-fullpage .kb-page-nav button.kb-rail-current.DialogButton:is(.gpfocus, :focus-visible) {
  border-color: rgba(123, 220, 197, 0.85) !important;
  box-shadow: inset 2.5px 0 0 var(--kb-mint), 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important;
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
  gap: 10px;
}
.kb-fullpage .kb-field-wrap {
  margin-top: 8px;
}
.kb-fullpage .kb-field-wrap .DialogInputLabelGroup {
  margin-bottom: 0;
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
@container kb-page (min-width: 1120px) {
  .kb-fullpage .kb-page-nav {
    width: clamp(172px, 14cqi, 214px);
    flex-basis: clamp(172px, 14cqi, 214px);
    padding: 12px 10px;
  }
}
`;

export function KeyboardBuddyStyles() {
  return <style data-keyboard-buddy-styles="1">{kbStyles}</style>;
}
