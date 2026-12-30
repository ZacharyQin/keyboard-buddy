export const kbLayoutUtilityStyles = `
/* Fullpage SteamOS chrome safe-area inset: drop 40px bottom footer inset when SteamOS shrinks kb-page above docked OSK */
.kb-fullpage > .kb-page-frame {
  box-sizing: border-box;
  padding: 40px 0px;
}
@container kb-page (max-height: 480px) {
  .kb-fullpage > .kb-page-frame {
    padding-bottom: 0px;
  }
}

/* QAM <-> Fullpage typography & row spacing parity (prevents QuickAccess 16px body inheritance) */
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) {
  font-size: 11px;
  line-height: 1.45;
}
.kb-qam .kb-list-title {
  font-size: 11.5px;
  line-height: 16px;
  font-weight: 700;
  color: #eef3f8;
}
.kb-qam .kb-list-desc {
  color: var(--kb-muted);
  font-size: 9.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.kb-qam .kb-qam-action-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.085);
  background: rgba(6, 9, 14, 0.32);
}
.kb-qam :is(.kb-toggle-row, .kb-qam-action-row) + :is(.kb-toggle-row, .kb-qam-action-row) {
  margin-top: 6px;
}
.kb-qam .kb-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 0px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.055);
}
.kb-qam .kb-row:last-child {
  border-bottom: 0px;
}
.kb-qam .kb-bento-tile {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 7px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.086);
  background: rgba(6, 9, 14, 0.34);
  min-width: 0px;
}
.kb-qam .kb-studio-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0px, 1fr));
  gap: 7px;
}
.kb-qam .kb-qam-cta-btn {
  width: 100%;
}

/* Scoped zero-drift pixel layout utilities */
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-row { display: flex; align-items: center; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-between { display: flex; align-items: center; justify-content: space-between; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-col { display: flex; flex-direction: column; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-wrap { flex-wrap: wrap; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-gap-4 { gap: 4px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-gap-6 { gap: 6px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-gap-8 { gap: 8px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-gap-10 { gap: 10px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-gap-12 { gap: 12px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-minw0 { min-width: 0; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-shrink0 { flex-shrink: 0; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-mt-5 { margin-top: 5px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-mt-6 { margin-top: 6px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-mt-8 { margin-top: 8px; }
:where(.kb-qam, .kb-fullpage, .kb-modal-shell) .kb-u-mt-10 { margin-top: 10px; }

.kb-fullpage .kb-voice-chip-row,
.kb-qam .kb-voice-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.kb-fullpage .kb-voice-test-banner {
  margin-top: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  font-size: 11px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.1);
}
.kb-fullpage .kb-voice-test-banner.is-ok {
  border-color: rgba(80, 227, 164, 0.45);
  color: #b7f8da;
}
.kb-fullpage .kb-voice-test-banner.is-err {
  border-color: rgba(255, 110, 105, 0.5);
  color: #ffd0ce;
}
.kb-fullpage .kb-voice-model-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-top: 3px;
}
.kb-fullpage .kb-voice-model-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-family: var(--kb-mono);
  font-size: 9.2px;
  font-weight: 650;
  color: var(--kb-muted);
  background: rgba(6, 9, 14, 0.52);
  border: 1px solid rgba(255, 255, 255, 0.1);
  cursor: pointer;
  user-select: none;
  transition: all 130ms ease;
}
.kb-fullpage .kb-voice-model-pill.active {
  color: var(--kb-mint);
  background: rgba(123, 220, 197, 0.14);
  border-color: rgba(123, 220, 197, 0.52);
}
.kb-fullpage .kb-voice-model-pill:is(:hover, .gpfocus, :focus-visible) {
  color: #fff;
  border-color: rgba(123, 220, 197, 0.9);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.42);
  outline: none;
}
.kb-fullpage .kb-voice-subhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 9.8px;
  font-weight: 750;
  letter-spacing: 0.03em;
  color: var(--kb-muted);
  padding: 0 2px;
}

/* Voice & Cursor Studio Stage Choreography (appended outside kbCoreStyles) */
.kb-fullpage .kb-sim-osk .kb-osk-layer-voice {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  pointer-events: none;
  transition: opacity 150ms ease;
}
.kb-fullpage .kb-sim-osk[data-kb-voice-active="1"] .kb-osk-layer-voice {
  opacity: 1;
}
.kb-fullpage .kb-sim-keycap,
.kb-fullpage .kb-sim-ime-pill {
  position: relative;
  z-index: 2;
}
.kb-fullpage .kb-sim-osk .kb-osk-voice-border {
  position: absolute;
  inset: -8px;
  width: calc(100% + 16px);
  height: calc(100% + 16px);
  pointer-events: none;
  z-index: 1;
  opacity: 0;
  transition: opacity 150ms ease;
}
.kb-fullpage .kb-sim-osk[data-kb-voice-active="1"] .kb-osk-voice-border {
  opacity: 1;
}
.kb-fullpage .kb-sim-osk .kb-osk-voice-pill {
  position: absolute;
  top: 5px;
  right: 8px;
  padding: 1.5px 7px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #e9f9ff;
  background: rgba(12, 18, 28, 0.86);
  border: 1px solid rgba(98, 217, 245, 0.28);
  pointer-events: none;
  z-index: 22;
  opacity: 0;
  transform: translateY(-3px);
  transition: opacity 140ms ease, transform 140ms ease;
}
.kb-fullpage .kb-sim-osk .kb-osk-voice-pill[data-kb-open="1"] {
  opacity: 0.76;
  transform: translateY(0);
}
.kb-fullpage .kb-sim-osk[data-kb-voice-sweep="1"] .kb-sim-keycap {
  border-color: color-mix(in srgb, var(--kb-voice-wave-color, #62d9f5) 22%, rgba(255, 255, 255, 0.14)) !important;
}
.kb-fullpage .kb-sim-keycap.is-sim-voice-armed::after {
  content: "";
  position: absolute;
  top: 3.5px;
  right: 4px;
  width: 4.5px;
  height: 4.5px;
  border-radius: 999px;
  background: var(--sim-accent, #62d9f5);
  box-shadow: 0 0 5px var(--sim-accent, #62d9f5);
  opacity: 0.82;
  pointer-events: none;
}
@keyframes kbSimVoiceBreathe {
  0%, 100% {
    border-color: rgba(98, 217, 245, 0.48);
    box-shadow: 0 0 0 1px rgba(98, 217, 245, 0.18), inset 0 0 8px rgba(98, 217, 245, 0.14);
  }
  50% {
    border-color: rgba(123, 220, 197, 0.98);
    box-shadow: 0 0 14px rgba(98, 217, 245, 0.46), inset 0 0 12px rgba(123, 220, 197, 0.34);
  }
}
@keyframes kbSimVoiceRipple {
  0% {
    inset: 1px;
    opacity: 0.82;
  }
  100% {
    inset: -6px;
    opacity: 0;
  }
}
.kb-fullpage .kb-sim-osk[data-sim-spotlight="hold-key"] .kb-sim-keycap:not(.is-sim-voice-spotlight) {
  filter: brightness(0.62) saturate(0.84);
  transition: filter 160ms ease;
}
.kb-fullpage .kb-sim-keycap.is-sim-voice-spotlight,
.kb-fullpage .kb-sim-keycap.is-sim-voice-held {
  z-index: 2;
  animation: kbSimVoiceBreathe 1.65s ease-in-out infinite;
  background-color: color-mix(in srgb, var(--sim-accent, #62d9f5) 28%, rgba(24, 33, 48, 0.97)) !important;
}
.kb-fullpage .kb-sim-voice-key-ripple {
  position: absolute;
  inset: 1px;
  z-index: 1;
  border: 1.5px solid var(--sim-accent, #62d9f5);
  box-shadow: 0 0 8px color-mix(in srgb, var(--sim-accent, #62d9f5) 55%, transparent);
  pointer-events: none;
  animation: kbSimVoiceRipple 1.55s cubic-bezier(0.16, 1, 0.3, 1) infinite;
}
.kb-fullpage .kb-sim-voice-key-ripple.is-live-hold {
  animation-duration: 1.05s;
}
.kb-fullpage .kb-sim-key-callout {
  position: absolute;
  bottom: calc(100% + 7px);
  left: 50%;
  transform: translateX(-50%);
  padding: 2.5px 8px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 750;
  white-space: nowrap;
  color: #ebfffb;
  background: rgba(10, 18, 29, 0.94);
  border: 1px solid rgba(123, 220, 197, 0.65);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.48);
  pointer-events: none;
  z-index: 25;
}
.kb-fullpage .kb-sim-key-callout::after {
  content: "";
  position: absolute;
  top: 100%;
  left: 50%;
  transform: translateX(-50%);
  border-width: 4px 4px 0 4px;
  border-style: solid;
  border-color: rgba(123, 220, 197, 0.65) transparent transparent transparent;
}
.kb-fullpage .kb-sim-phys-callout {
  position: absolute;
  top: -28px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 11px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 750;
  white-space: nowrap;
  color: #ebfffb;
  background: rgba(10, 18, 29, 0.93);
  border: 1px solid rgba(98, 217, 245, 0.56);
  box-shadow: 0 5px 14px rgba(0, 0, 0, 0.46);
  pointer-events: none;
  z-index: 25;
}
.kb-fullpage .kb-sim-phys-pill {
  padding: 0.5px 5px;
  border-radius: 4px;
  font-family: var(--kb-mono);
  font-size: 9px;
  color: var(--kb-mint);
  background: rgba(123, 220, 197, 0.16);
  border: 1px solid rgba(123, 220, 197, 0.45);
}
.kb-fullpage .kb-sim-osk[data-sim-spotlight="space-cursor"] .kb-sim-keycap:not(.is-sim-space-spotlight) {
  filter: brightness(0.64) saturate(0.85);
  transition: filter 160ms ease;
}
.kb-fullpage .kb-sim-osk[data-sim-space-scrub="1"] .kb-sim-keycap:not(.is-sim-space-key) {
  opacity: 0.28 !important;
  transition: opacity 110ms ease;
}
.kb-fullpage .kb-sim-keycap.is-sim-space-spotlight,
.kb-fullpage .kb-sim-osk[data-sim-space-scrub="1"] .kb-sim-keycap.is-sim-space-key {
  animation: kbSimVoiceBreathe 1.8s ease-in-out infinite;
}
.kb-fullpage .kb-sim-space-guide {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 9.8px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--kb-cyan);
  pointer-events: none;
}

/* Unified Tabbed Service Panel, Key Warning Badge, Bespoke Select Box & Non-Selectable Wave Audition Bar */
.kb-fullpage .kb-voice-service-shell {
  display: flex;
  flex-direction: column;
}
.kb-fullpage .kb-voice-proto-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px;
  position: relative;
  z-index: 2;
}
.kb-fullpage .kb-voice-proto-tabs {
  display: inline-flex;
  align-items: flex-end;
  gap: 4px;
}
.kb-fullpage .kb-voice-proto-tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 31px;
  padding: 0 13px;
  border-radius: 9px 9px 0 0;
  font-size: 11px;
  font-weight: 750;
  color: var(--kb-muted);
  background: rgba(6, 9, 14, 0.34);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-bottom-color: rgba(255, 255, 255, 0.11);
  margin-bottom: -1px;
  cursor: pointer;
  user-select: none;
  transition: color 130ms ease, background 130ms ease, border-color 130ms ease, box-shadow 130ms ease;
}
.kb-fullpage .kb-voice-proto-tab.active {
  color: #f2fffd;
  background: rgba(13, 19, 29, 0.96);
  border-color: rgba(123, 220, 197, 0.44);
  border-bottom-color: rgba(13, 19, 29, 0.98);
}
.kb-fullpage .kb-voice-proto-tab:is(:hover, .gpfocus, :focus-visible) {
  color: #ffffff;
  border-color: rgba(123, 220, 197, 0.9);
  box-shadow: 0 -1px 0 1px rgba(123, 220, 197, 0.35);
  outline: none;
}
.kb-fullpage .kb-voice-proto-body {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: 0 10px 10px 10px;
  background: rgba(13, 19, 29, 0.92);
  border: 1px solid rgba(123, 220, 197, 0.32);
}
.kb-fullpage .kb-voice-proto-route {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 2px 3px 1px;
  font-size: 9.6px;
  color: var(--kb-muted);
}
.kb-fullpage .kb-voice-proto-route code {
  font-family: var(--kb-mono);
  font-size: 9.5px;
  color: var(--kb-cyan);
  background: rgba(98, 217, 245, 0.1);
  border: 1px solid rgba(98, 217, 245, 0.24);
  padding: 1px 6px;
  border-radius: 5px;
}
.kb-fullpage .kb-key-status-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 23px;
  margin-bottom: 4px;
  padding: 0 9px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 750;
  white-space: nowrap;
}
.kb-fullpage .kb-key-status-badge.is-ok {
  color: var(--kb-mint);
  background: rgba(123, 220, 197, 0.12);
  border: 1px solid rgba(123, 220, 197, 0.46);
}
.kb-fullpage .kb-key-status-badge.is-warn {
  color: #ffc266;
  background: rgba(255, 176, 59, 0.15);
  border: 1px solid rgba(255, 184, 77, 0.62);
  box-shadow: 0 0 10px rgba(255, 176, 59, 0.12);
}
.kb-fullpage .kb-select-trigger {
  flex: 1 1 0;
  min-width: 0;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 4px 0 2px;
  cursor: pointer;
  color: #f2f7fd;
  font-family: var(--kb-mono);
  font-size: 11px;
  font-weight: 600;
  user-select: none;
}
.kb-fullpage .kb-select-trigger:is(:hover, .gpfocus, :focus-visible) {
  color: #ffffff;
  outline: none;
}
.kb-fullpage .kb-field-box.is-select-box:is(:focus-within, .gpfocuswithin) {
  border-color: rgba(123, 220, 197, 0.88);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.38);
}
.kb-fullpage .kb-select-val {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}
.kb-fullpage .kb-select-audio-tag {
  flex-shrink: 0;
  padding: 0.5px 5px;
  border-radius: 4px;
  font-family: inherit;
  font-size: 8.8px;
  font-weight: 750;
  color: var(--kb-mint);
  background: rgba(123, 220, 197, 0.15);
  border: 1px solid rgba(123, 220, 197, 0.38);
}
.kb-fullpage .kb-field-mini-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border-radius: 7px;
  font-size: 9.8px;
  font-weight: 700;
  color: var(--kb-text-2);
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.12);
  cursor: pointer;
  flex-shrink: 0;
  user-select: none;
  transition: all 130ms ease;
}
.kb-fullpage .kb-field-mini-btn:is(:hover, .gpfocus, :focus-visible) {
  color: #ffffff;
  border-color: rgba(123, 220, 197, 0.88);
  background: rgba(123, 220, 197, 0.14);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.38);
  outline: none;
}
.kb-fullpage .kb-wave-audition-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 9px;
  background: rgba(6, 10, 16, 0.46);
  border: 1px dashed rgba(98, 217, 245, 0.26);
}
.kb-fullpage .kb-wave-audition-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  font-weight: 650;
  color: var(--kb-muted);
}
.kb-fullpage .kb-wave-audition-steps {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.kb-fullpage .kb-wave-step-arrow {
  font-size: 10px;
  color: rgba(139, 155, 176, 0.55);
  user-select: none;
}
.kb-fullpage .kb-wave-step-sep {
  width: 1px;
  height: 14px;
  margin: 0 3px;
  background: rgba(255, 255, 255, 0.12);
}
.kb-fullpage .kb-wave-play-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  color: var(--kb-text-2);
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid rgba(255, 255, 255, 0.11);
  cursor: pointer;
  user-select: none;
  transition: all 130ms ease;
}
.kb-fullpage .kb-wave-play-pill.is-playing {
  color: #ebfffb;
  background: rgba(98, 217, 245, 0.16);
  border-color: rgba(98, 217, 245, 0.65);
}
.kb-fullpage .kb-wave-play-pill:is(:hover, .gpfocus, :focus-visible) {
  color: #ffffff;
  background: rgba(123, 220, 197, 0.14);
  border-color: rgba(123, 220, 197, 0.88);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.38);
  outline: none;
}

/* Dual-Mode Voice Workflow (Local 5-Stage Offline Pipeline vs Online Service) */
.kb-fullpage .kb-offline-pipeline {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 5px;
}
.kb-fullpage .kb-offline-node {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 7px;
  border-radius: 8px;
  background: rgba(6, 11, 18, 0.66);
  border: 1px solid rgba(98, 217, 245, 0.18);
  min-width: 0;
}
.kb-fullpage .kb-offline-node.is-ready {
  border-color: rgba(123, 220, 197, 0.32);
  background: linear-gradient(180deg, rgba(16, 30, 38, 0.72), rgba(8, 14, 22, 0.8));
  transition: border-color 140ms ease, box-shadow 140ms ease, background 140ms ease;
}
.kb-fullpage .kb-offline-node.is-active-stage {
  border-color: #62d9f5;
  background: linear-gradient(180deg, rgba(24, 58, 76, 0.92), rgba(10, 24, 36, 0.94));
  box-shadow: 0 0 0 1.5px rgba(98, 217, 245, 0.72), 0 0 14px rgba(98, 217, 245, 0.32);
}
.kb-fullpage .kb-offline-node.is-stage-done {
  border-color: rgba(123, 220, 197, 0.62);
}
.kb-fullpage .kb-offline-node.is-stage-released {
  border-color: rgba(82, 229, 168, 0.56);
}
.kb-fullpage .kb-offline-step-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
}
.kb-fullpage .kb-offline-stage-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 4px;
  border-radius: 4px;
  font-size: 8px;
  font-weight: 750;
  line-height: 1.25;
  white-space: nowrap;
}
.kb-fullpage .kb-offline-stage-tag.is-running {
  color: #e6fbff;
  background: rgba(98, 217, 245, 0.24);
  border: 1px solid rgba(98, 217, 245, 0.62);
}
.kb-fullpage .kb-offline-stage-tag.is-released {
  color: #dcfff0;
  background: rgba(82, 229, 168, 0.18);
  border: 1px solid rgba(82, 229, 168, 0.5);
}
.kb-fullpage .kb-offline-stage-metrics {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.09);
  font-family: var(--kb-mono);
}
.kb-fullpage .kb-offline-metric-running {
  font-size: 8.5px;
  font-weight: 700;
  color: #7ee6ff;
}
.kb-fullpage .kb-offline-metric-time {
  font-size: 9px;
  font-weight: 750;
  color: #eafaf6;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kb-fullpage .kb-offline-metric-res {
  font-size: 8px;
  color: rgba(190, 224, 232, 0.88);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kb-fullpage .kb-offline-live-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 750;
  white-space: nowrap;
}
.kb-fullpage .kb-offline-live-pill.is-running {
  color: #e8fcff;
  background: rgba(98, 217, 245, 0.2);
  border: 1px solid rgba(98, 217, 245, 0.65);
}
.kb-fullpage .kb-offline-live-pill.is-released {
  color: #dcfff0;
  background: rgba(82, 229, 168, 0.16);
  border: 1px solid rgba(82, 229, 168, 0.52);
}
.kb-fullpage .kb-offline-selftest-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 9px;
  padding: 8px 11px;
  border-radius: 9px;
  background: rgba(7, 13, 21, 0.52);
  border: 1px solid rgba(98, 217, 245, 0.18);
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.kb-fullpage .kb-offline-selftest-row.is-running {
  border-color: rgba(98, 217, 245, 0.62);
  box-shadow: 0 0 0 1px rgba(98, 217, 245, 0.28);
}
.kb-fullpage .kb-offline-step-num {
  font-family: var(--kb-mono);
  font-size: 8.5px;
  font-weight: 750;
  letter-spacing: 0.04em;
  color: var(--kb-cyan);
  opacity: 0.88;
}
.kb-fullpage .kb-offline-step-title {
  font-size: 10px;
  font-weight: 750;
  color: #f0fafc;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kb-fullpage .kb-offline-step-desc {
  font-size: 8.8px;
  color: var(--kb-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kb-fullpage .kb-offline-status-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 9px;
  padding: 9px 11px;
  border-radius: 9px;
  background: rgba(7, 13, 21, 0.62);
  border: 1px solid rgba(255, 255, 255, 0.1);
}
.kb-fullpage .kb-offline-status-card.is-ready {
  border-color: rgba(123, 220, 197, 0.38);
  background: rgba(14, 28, 34, 0.56);
}
.kb-fullpage .kb-offline-prog-track {
  width: 100%;
  height: 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
  margin-top: 4px;
}
.kb-fullpage .kb-offline-prog-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--kb-cyan), var(--kb-mint));
  transition: width 180ms ease;
}
.kb-fullpage .kb-voice-subproto-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 7px;
  padding-bottom: 4px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.kb-fullpage .kb-voice-subproto-pills {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.kb-fullpage .kb-voice-subproto-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 27px;
  padding: 0 10px;
  border-radius: 7px;
  font-size: 10.4px;
  font-weight: 720;
  color: var(--kb-muted);
  background: rgba(6, 10, 16, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.1);
  cursor: pointer;
  user-select: none;
  transition: all 130ms ease;
}
.kb-fullpage .kb-voice-subproto-pill.active {
  color: #ebfffb;
  background: rgba(123, 220, 197, 0.15);
  border-color: rgba(123, 220, 197, 0.52);
}
.kb-fullpage .kb-voice-subproto-pill:is(:hover, .gpfocus, :focus-visible) {
  color: #ffffff;
  border-color: rgba(123, 220, 197, 0.9);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.38);
  outline: none;
}

/* Dual-State & Micro-Animated Feature Icons (zero CPU when QAM/Manager unmounted) */
.kb-qam .kb-tile-icon,
.kb-fullpage .kb-tile-icon {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  transition: background 160ms ease, border-color 160ms ease, color 160ms ease, box-shadow 160ms ease;
}
.kb-qam .kb-tile-icon.is-on,
.kb-fullpage .kb-tile-icon.is-on {
  background: linear-gradient(135deg, rgba(123, 220, 197, 0.2), rgba(98, 217, 245, 0.12));
  border-color: rgba(123, 220, 197, 0.48);
  color: var(--kb-mint);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 0 10px rgba(98, 217, 245, 0.12);
}
.kb-qam .kb-tile-icon.is-off,
.kb-fullpage .kb-tile-icon.is-off {
  background: rgba(255, 255, 255, 0.038);
  border-color: rgba(255, 255, 255, 0.09);
  color: rgba(149, 165, 186, 0.72);
  box-shadow: none;
}
@keyframes kbIcoFloat {
  0%, 100% { transform: translateY(0.7px); }
  50% { transform: translateY(-1.2px); }
}
@keyframes kbIcoCaret {
  0%, 100% { transform: translateX(-2.6px); }
  50% { transform: translateX(2.6px); }
}
@keyframes kbIcoWave {
  0%, 100% { opacity: 0.34; transform: scaleY(0.86); }
  50% { opacity: 1; transform: scaleY(1.06); }
}
@keyframes kbIcoTrail {
  0% { stroke-dashoffset: 24; }
  100% { stroke-dashoffset: 0; }
}
@keyframes kbIcoSparkle {
  0%, 100% { opacity: 0.48; transform: scale(0.84); }
  50% { opacity: 1; transform: scale(1.12); }
}
.kb-ficon.is-on .kb-ico-float-card {
  animation: kbIcoFloat 2.4s ease-in-out infinite;
}
.kb-ficon.is-on .kb-ico-caret {
  animation: kbIcoCaret 2.1s ease-in-out infinite;
}
.kb-ficon.is-on .kb-ico-wave-l {
  transform-origin: center;
  animation: kbIcoWave 1.45s ease-in-out infinite;
}
.kb-ficon.is-on .kb-ico-wave-r {
  transform-origin: center;
  animation: kbIcoWave 1.45s ease-in-out 0.22s infinite;
}
.kb-ficon.is-on .kb-ico-trail-flow {
  stroke-dasharray: 10 14;
  animation: kbIcoTrail 1.75s linear infinite;
}
.kb-ficon.is-on .kb-ico-trail-tip,
.kb-ficon.is-on .kb-ico-sparkle {
  transform-box: fill-box;
  transform-origin: center;
  animation: kbIcoSparkle 2s ease-in-out infinite;
}
@keyframes kbIcoQrBeam {
  0%, 100% { transform: translateY(-4.6px); opacity: 0.55; }
  50% { transform: translateY(4.6px); opacity: 1; }
}
.kb-ficon.is-on .kb-ico-qr-beam {
  animation: kbIcoQrBeam 1.9s ease-in-out infinite;
}
.kb-qam-qr-box {
  margin: 4px 0 6px;
  padding: 9px 10px;
  border-radius: 11px;
  background: rgba(9, 15, 24, 0.72);
  border: 1px solid rgba(123, 220, 197, 0.22);
  display: flex;
  align-items: center;
  gap: 11px;
}
.kb-qam-qr-box.is-live {
  border-color: rgba(123, 220, 197, 0.48);
  background: rgba(14, 28, 28, 0.68);
}
.kb-qam-qr-svg {
  width: 108px;
  height: 108px;
  padding: 5px;
  border-radius: 9px;
  background: #ffffff;
  flex-shrink: 0;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
}
.kb-qam-qr-meta {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.kb-qam-qr-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  align-self: flex-start;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  color: #7bdcc5;
  background: rgba(123, 220, 197, 0.14);
  border: 1px solid rgba(123, 220, 197, 0.3);
}
.kb-qam-qr-addr {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 9.5px;
  color: rgba(214, 228, 246, 0.78);
  word-break: break-all;
  line-height: 1.35;
}

.kb-qam-qr-pin-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.kb-qam-qr-pin {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.6px;
  color: #62d9f5;
  background: rgba(98, 217, 245, 0.14);
  border: 1px solid rgba(98, 217, 245, 0.36);
}
.kb-sim-dragbar {
  width: 96px !important;
}
.kb-sim-resize-btn {
  position: absolute;
  right: 2px;
  top: 50%;
  transform: translateY(-50%);
  width: 14px;
  height: 14px;
  border-radius: 999px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(235, 243, 252, 0.36);
  background: transparent;
  border: 1px solid transparent;
  box-shadow: none;
  cursor: pointer;
  pointer-events: auto;
  transition: color 150ms ease, background 150ms ease, border-color 150ms ease, box-shadow 150ms ease;
}
.kb-sim-dragbar:hover:not(.is-dragging) .kb-sim-resize-btn {
  color: rgba(235, 243, 252, 0.68);
}
.kb-sim-resize-btn:hover {
  color: var(--sim-accent, #62d9f5);
  background: rgba(255, 255, 255, 0.08);
  border-color: rgba(98, 217, 245, 0.32);
}
.kb-sim-dragbar.is-resize-unlocked .kb-sim-resize-btn {
  color: var(--sim-accent, #62d9f5);
  background: rgba(98, 217, 245, 0.14);
  border-color: rgba(98, 217, 245, 0.44);
  box-shadow: 0 0 8px rgba(98, 217, 245, 0.22);
}
.kb-sim-osk[data-sim-resize-mode="1"] {
  box-shadow: 0 0 0 1.5px var(--sim-accent, #62d9f5), 0 16px 42px rgba(0, 0, 0, 0.56) !important;
}
.kb-sim-resize-handle {
  position: absolute;
  bottom: -4px;
  width: 24px;
  height: 24px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 3px;
  color: var(--sim-accent, #62d9f5);
  background: rgba(12, 17, 25, 0.92);
  border: 1.5px solid var(--sim-accent, #62d9f5);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.52);
  touch-action: none;
  user-select: none;
  z-index: 26;
}
.kb-sim-resize-handle.is-bl {
  left: -4px;
  border-radius: 7px 9px 7px 10px;
  cursor: nesw-resize;
}
.kb-sim-resize-handle.is-br {
  right: -4px;
  border-radius: 9px 7px 10px 7px;
  cursor: nwse-resize;
}
.kb-sim-resize-hud {
  position: absolute;
  top: 4px;
  left: 50%;
  transform: translateX(-50%);
  padding: 1.5px 7px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--sim-accent, #62d9f5);
  background: rgba(11, 16, 24, 0.92);
  border: 1px solid rgba(98, 217, 245, 0.45);
  pointer-events: none;
  z-index: 27;
}
@media (prefers-reduced-motion: reduce) {
  .kb-ficon.is-on * {
    animation: none !important;
  }
}

/* Unified block-level dependency lock: whole-block grey-out without piecemeal child dimming */
.kb-section-locked {
  opacity: 0.42;
  filter: saturate(0.28);
  pointer-events: none;
  user-select: none;
  transition: opacity 0.16s ease, filter 0.16s ease;
}
.kb-section-lock-bar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  margin-bottom: 5px;
}
.kb-lock-reason-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 9.5px;
  line-height: 14px;
  font-weight: 600;
  color: #b4c2d1;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.12);
  white-space: nowrap;
}

/* Shuangpin Settings Page & 26-Key Mnemonic Keymap Diagram (px-only) */
.kb-sp-bootstrap-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 2px;
}
.kb-sp-bootstrap-info {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 200px;
}
.kb-sp-toggle-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}
.kb-sp-scheme-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 7px;
}
.kb-sp-scheme-card {
  display: flex;
  align-items: center;
  padding: 8px 11px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid rgba(255, 255, 255, 0.09);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}
.kb-sp-scheme-card.is-selected {
  background: rgba(98, 217, 245, 0.11);
  border-color: rgba(98, 217, 245, 0.56);
  box-shadow: inset 0 0 0 1px rgba(98, 217, 245, 0.16);
}
.kb-sp-scheme-card.gpfocus,
.kb-sp-scheme-card:hover,
.kb-sp-scheme-card:focus-visible {
  border-color: #62d9f5;
  box-shadow: 0 0 0 2px rgba(98, 217, 245, 0.36);
  outline: none;
}
.kb-sp-scheme-top {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.kb-sp-scheme-name {
  font-size: 11.5px;
  font-weight: 700;
  color: #eef4fb;
  white-space: nowrap;
}
.kb-sp-scheme-radio {
  width: 13px;
  height: 13px;
  border-radius: 999px;
  border: 1.5px solid rgba(255, 255, 255, 0.28);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.kb-sp-scheme-radio i {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: transparent;
}
.kb-sp-scheme-radio.is-on {
  border-color: #62d9f5;
}
.kb-sp-scheme-radio.is-on i {
  background: #62d9f5;
}

/* Single-Bezel Self-Evident Top Hero Stage (px-only) */
.kb-sp-hero-section {
  border-radius: 12px;
  background: linear-gradient(180deg, rgba(14, 21, 32, 0.92), rgba(8, 12, 20, 0.96));
  border: 1px solid rgba(98, 217, 245, 0.22);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.06);
  padding: 9px 10px;
}
.kb-sp-keymap-stage {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.kb-sp-keymap-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.kb-sp-head-left,
.kb-sp-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.kb-sp-drill-chars {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.kb-sp-drill-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.09);
  transition: border-color 0.14s ease, background 0.14s ease;
}
.kb-sp-drill-chip.is-current {
  background: rgba(98, 217, 245, 0.13);
  border-color: rgba(98, 217, 245, 0.64);
}
.kb-sp-drill-chip.is-done {
  background: rgba(82, 229, 168, 0.13);
  border-color: rgba(82, 229, 168, 0.54);
}
.kb-sp-drill-hanzi {
  font-size: 13.5px;
  line-height: 16px;
  font-weight: 800;
  color: #f3f8fe;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.kb-sp-drill-check {
  font-size: 8.5px;
  color: #52e5a8;
}
.kb-sp-drill-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.kb-sp-drill-py {
  font-size: 9px;
  line-height: 11px;
  color: #93a7bc;
}
.kb-sp-drill-code {
  padding: 1px 4px;
  border-radius: 4px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 9.5px;
  line-height: 12px;
  font-weight: 700;
  color: #62d9f5;
  background: rgba(98, 217, 245, 0.13);
}
.kb-sp-drill-chip.is-done .kb-sp-drill-code {
  color: #52e5a8;
  background: rgba(82, 229, 168, 0.16);
}

.kb-sp-live-console {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 32px;
  padding: 4px 8px;
  border-radius: 8px;
  background: rgba(4, 7, 12, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.1);
}
.kb-sp-console-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.kb-sp-live-buffer {
  min-height: 22px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.kb-sp-committed {
  font-size: 13px;
  line-height: 18px;
  font-weight: 700;
  color: #f2f7fd;
}
.kb-sp-composing {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(98, 217, 245, 0.14);
  border: 1px solid rgba(98, 217, 245, 0.36);
}
.kb-sp-composing code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  font-weight: 700;
  color: #62d9f5;
}
.kb-sp-preedit-sub {
  font-size: 9.5px;
  color: #9cb2c9;
}
.kb-sp-caret {
  width: 2px;
  height: 14px;
  border-radius: 1px;
  background: #62d9f5;
  display: inline-block;
  opacity: 0.85;
}
.kb-sp-cand-ribbon {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.kb-sp-cand-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.055);
  border: 1px solid rgba(255, 255, 255, 0.11);
  cursor: pointer;
  user-select: none;
  transition: border-color 0.12s ease, background 0.12s ease;
}
.kb-sp-cand-chip.is-top {
  background: rgba(98, 217, 245, 0.14);
  border-color: rgba(98, 217, 245, 0.44);
}
.kb-sp-cand-chip.is-guide-next {
  border-color: #52e5a8;
  box-shadow: 0 0 0 1.5px rgba(82, 229, 168, 0.42);
}
.kb-sp-cand-chip.gpfocus,
.kb-sp-cand-chip:hover,
.kb-sp-cand-chip:focus-visible {
  border-color: #62d9f5;
  background: rgba(98, 217, 245, 0.2);
  outline: none;
}
.kb-sp-cand-idx {
  font-size: 9px;
  font-weight: 700;
  color: #88a0b8;
}
.kb-sp-cand-txt {
  font-size: 11px;
  font-weight: 700;
  color: #eef5fc;
}
.kb-sp-cand-pager,
.kb-sp-cand-expand-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 5px;
  box-sizing: border-box;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.055);
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: #dbe8f6;
  font-size: 12px;
  font-weight: 750;
  line-height: 1;
  cursor: pointer;
  user-select: none;
  flex-shrink: 0;
  transition: border-color 0.12s ease, background 0.12s ease, color 0.12s ease;
}
.kb-sp-cand-pager.gpfocus,
.kb-sp-cand-pager:hover,
.kb-sp-cand-pager:focus-visible,
.kb-sp-cand-expand-btn.gpfocus,
.kb-sp-cand-expand-btn:hover,
.kb-sp-cand-expand-btn:focus-visible {
  border-color: #62d9f5;
  background: rgba(98, 217, 245, 0.22);
  color: #ffffff;
  outline: none;
}
.kb-sp-cand-expand-btn.is-expanded {
  border-color: rgba(98, 217, 245, 0.56);
  background: rgba(98, 217, 245, 0.16);
  color: #62d9f5;
}
.kb-sp-cand-expand-icon {
  pointer-events: none;
  transition: transform 0.14s ease;
}
.kb-sp-cand-expand-btn.is-expanded .kb-sp-cand-expand-icon {
  transform: rotate(180deg);
}
.kb-sp-cand-expanded-sheet {
  position: absolute;
  inset: 0;
  max-height: 100%;
  padding: 7px 8px;
  box-sizing: border-box;
  border-radius: 8px;
  background: rgba(8, 13, 22, 0.94);
  border: 1px solid rgba(98, 217, 245, 0.34);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-width: thin;
  touch-action: pan-y;
  z-index: 8;
}
.kb-sp-cand-expanded-grid {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  align-content: flex-start;
  gap: 6px;
}
.kb-fullpage .kb-sim-ime-cell:is(:hover, .gpfocus, :focus-visible) > .kb-sim-ime-pill,
.kb-fullpage .kb-sim-ime-expand-btn:is(.gpfocus, :focus-visible) {
  border-color: var(--sim-accent, #62d9f5) !important;
  box-shadow: 0 0 0 1.5px rgba(98, 217, 245, 0.42) !important;
  outline: none;
}
.kb-sp-stage-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.kb-sp-keymap-rows {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
  touch-action: none;
  user-select: none;
}
.kb-sp-keymap-row {
  display: flex;
  gap: 5px;
}
.kb-sp-keymap-row.row-2 {
  padding-left: 16px;
  padding-right: 16px;
}
.kb-sp-keymap-row.row-2.has-semi {
  padding-left: 8px;
  padding-right: 4px;
}
.kb-sp-keymap-row.row-3 {
  padding-left: 42px;
  padding-right: 54px;
}
.kb-sp-key,
.kb-sp-semi-key {
  min-width: 0;
  min-height: 38px;
  padding: 3px 5px 4px;
  border-radius: 7px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  cursor: pointer;
  transition: transform 0.08s ease, border-color 0.12s ease, background 0.12s ease, box-shadow 0.12s ease;
}
.kb-sp-key {
  flex: 1 1 0;
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid rgba(255, 255, 255, 0.09);
}
.kb-sp-semi-key {
  flex: 0.85 1 0;
  background: rgba(246, 193, 119, 0.075);
  border: 1px solid rgba(246, 193, 119, 0.34);
}
.kb-sp-key.has-special-init {
  background: rgba(98, 217, 245, 0.075);
  border-color: rgba(98, 217, 245, 0.36);
}
.kb-sp-key.has-zero-init {
  background: rgba(246, 193, 119, 0.07);
  border-color: rgba(246, 193, 119, 0.38);
}
.kb-sp-key.gpfocus,
.kb-sp-key:hover,
.kb-sp-key:focus-visible,
.kb-sp-semi-key.gpfocus,
.kb-sp-semi-key:hover,
.kb-sp-semi-key:focus-visible {
  border-color: #62d9f5;
  box-shadow: 0 0 0 1.5px rgba(98, 217, 245, 0.38);
  outline: none;
}
.kb-sp-key.is-pressed,
.kb-sp-semi-key.is-pressed {
  transform: scale(0.96);
  background: rgba(98, 217, 245, 0.24);
  border-color: #62d9f5;
}
.kb-sp-key.is-guide-next,
.kb-sp-semi-key.is-guide-next {
  background: rgba(82, 229, 168, 0.15);
  border-color: #52e5a8;
  box-shadow: 0 0 0 1.5px rgba(82, 229, 168, 0.44);
}
.kb-sp-key-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 3px;
}
.kb-sp-key-letter {
  font-size: 10.5px;
  line-height: 12px;
  font-weight: 800;
  color: #eef4fb;
}
.kb-sp-key-badges {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.kb-sp-key-badge {
  padding: 0px 4px;
  border-radius: 4px;
  font-size: 8.5px;
  line-height: 11px;
  font-weight: 700;
}
.kb-sp-key-badge.is-init {
  color: #62d9f5;
  background: rgba(98, 217, 245, 0.16);
}
.kb-sp-key-badge.is-zero {
  color: #f6c177;
  background: rgba(246, 193, 119, 0.16);
}
.kb-sp-key-badge.is-guide {
  color: #061510;
  background: #52e5a8;
}
.kb-sp-key-finals {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
  margin-top: 1px;
}
.kb-sp-key-final-line {
  font-size: 9px;
  line-height: 10.5px;
  font-weight: 600;
  color: #a6bbd0;
  white-space: nowrap;
}
.kb-sp-swipe-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 4;
}
.kb-sp-swipe-svg polyline {
  fill: none;
  stroke: rgba(98, 217, 245, 0.86);
  stroke-width: 3.2px;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.kb-fullpage .kb-sim-keycap[data-sim-sp-init]::before {
  content: attr(data-sim-sp-init);
  position: absolute;
  top: 1.5px;
  right: 2px;
  font-size: var(--sim-sp-init-size, 6.2px);
  line-height: 1;
  font-weight: 750;
  letter-spacing: -0.02em;
  color: color-mix(in srgb, var(--sim-accent, #62d9f5) 82%, currentColor);
  opacity: 0.94;
  pointer-events: none;
  white-space: nowrap;
}
.kb-fullpage .kb-sim-osk[data-sim-stock-hover="1"] [data-sim-pad-hover="1"] .kb-sim-keycap[data-sim-sp-init]::before {
  color: color-mix(in srgb, currentColor 55%, #38bdf8);
}
.kb-fullpage .kb-sim-keycap[data-sim-sp-sub]::after {
  content: attr(data-sim-sp-sub);
  position: absolute;
  left: 1px;
  right: 1px;
  bottom: 1.5px;
  text-align: center;
  font-size: var(--sim-sp-sub-size, 6.5px);
  line-height: 1;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: currentColor;
  opacity: 0.72;
  pointer-events: none;
  white-space: nowrap;
  overflow: hidden;
}

/* Self-contained Portal Confirm Modal overrides (defeats Steam GenericConfirmDialog & CSS-Loader Glance double-frame) */
.kb-modal-pos .DialogContent._DialogLayout.kb-modal-shell,
.DialogContent._DialogLayout.GenericConfirmDialog.kb-modal-shell,
.DialogContent.GenericConfirmDialog.kb-modal-shell,
.kb-modal-shell {
  box-sizing: border-box !important;
  width: auto !important;
  max-width: min(444px, 90vw) !important;
  min-width: 0px !important;
  margin: auto !important;
  padding: 0px !important;
  border: 0px !important;
  border-radius: 14px !important;
  background: transparent !important;
  background-color: transparent !important;
  background-image: none !important;
  -webkit-backdrop-filter: none !important;
  backdrop-filter: none !important;
  clip-path: none !important;
  box-shadow: none !important;
  overflow: visible !important;
}
.kb-modal-pos .DialogContent_InnerWidth,
.kb-modal-shell .DialogContent_InnerWidth,
.kb-modal-shell .DialogContent_InnerWidth > form {
  box-sizing: border-box !important;
  width: auto !important;
  max-width: none !important;
  min-width: 0px !important;
  margin: 0px !important;
  padding: 0px !important;
  border: 0px !important;
  background: transparent !important;
  box-shadow: none !important;
  overflow: visible !important;
}
.kb-modal-pos .ModalPosition_TopBar,
.kb-modal-pos .ModalPosition_Dismiss {
  display: none !important;
}
.kb-modal-shell .kb-modal-card {
  box-sizing: border-box !important;
  width: min(432px, 88vw) !important;
  max-height: min(86vh, 470px) !important;
  margin: 0px auto !important;
  padding: 18px 20px !important;
  border-radius: 14px !important;
  background:
    radial-gradient(300px 150px at 10% 0%, rgba(255, 107, 59, 0.14), transparent 70%),
    linear-gradient(180deg, rgba(19, 27, 40, 0.96) 0%, rgba(11, 16, 24, 0.98) 100%) !important;
  -webkit-backdrop-filter: blur(16px) !important;
  backdrop-filter: blur(16px) !important;
  border: 1px solid rgba(255, 107, 59, 0.42) !important;
  box-shadow: 0 24px 56px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 255, 255, 0.09) !important;
  display: flex !important;
  flex-direction: column !important;
  gap: 10px !important;
  color: #eef3f8 !important;
  overflow: hidden !important;
}
.kb-modal-shell .kb-modal-scroll-body {
  display: flex;
  flex-direction: column;
  gap: 9px;
  flex: 1 1 auto;
  min-height: 0px;
  overflow-x: hidden;
  overflow-y: auto;
  padding-right: 2px;
}
.kb-modal-shell .kb-modal-cascade-box {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 11px;
  border-radius: 10px;
  background: rgba(255, 107, 59, 0.085);
  border: 1px solid rgba(255, 107, 59, 0.28);
}
.kb-modal-shell .kb-modal-cascade-head {
  font-size: 10px;
  line-height: 14px;
  font-weight: 800;
  color: #ffc2ad;
  letter-spacing: 0.02em;
}
.kb-modal-shell .kb-modal-cascade-list {
  margin: 0px;
  padding: 0px;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.kb-modal-shell .kb-modal-cascade-item {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-size: 10.5px;
  line-height: 15px;
  color: #eef3f8;
}
.kb-modal-shell .kb-modal-cascade-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: #ff7a52;
  margin-top: 5px;
  flex-shrink: 0;
}
.kb-modal-shell .kb-modal-actions {
  display: flex !important;
  align-items: center !important;
  justify-content: flex-end !important;
  gap: 10px !important;
  margin-top: 4px !important;
  flex-shrink: 0 !important;
}
.kb-modal-shell .kb-modal-actions .kb-compact-button {
  min-width: 82px !important;
  min-height: 31px !important;
  padding: 6px 14px !important;
  border-radius: 9px !important;
  font-size: 11.5px !important;
}
.kb-modal-shell .kb-modal-actions .kb-compact-button.kb-btn-default {
  background: rgba(255, 255, 255, 0.07) !important;
  border: 1px solid rgba(255, 255, 255, 0.14) !important;
  color: #e4edf7 !important;
  box-shadow: none !important;
}
.kb-modal-shell .kb-modal-actions .kb-compact-button.kb-btn-danger {
  background: rgba(255, 107, 59, 0.16) !important;
  border: 1px solid rgba(255, 107, 59, 0.46) !important;
  color: #ffc2ad !important;
  box-shadow: none !important;
}
.kb-modal-shell .kb-modal-actions .kb-compact-button.kb-btn-default:not(.disabled):is(.gpfocus, :focus-visible, :hover, :active) {
  background: rgba(255, 255, 255, 0.15) !important;
  border-color: rgba(123, 220, 197, 0.92) !important;
  color: #ffffff !important;
  box-shadow: 0 0 0 2px rgba(123, 220, 197, 0.44) !important;
}
.kb-modal-shell .kb-modal-actions .kb-compact-button.kb-btn-danger:not(.disabled):is(.gpfocus, :focus-visible, :hover, :active) {
  background: rgba(255, 107, 59, 0.32) !important;
  border-color: #ff8c69 !important;
  color: #ffffff !important;
  box-shadow: 0 0 0 2px rgba(255, 107, 59, 0.48) !important;
}

/* Paginated Offline License Reader & Metadata Badges (px-only) */
.kb-lic-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.kb-lic-badges {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.kb-lic-badge-host,
.kb-lic-badge-installed,
.kb-lic-badge-missing {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 9px;
  line-height: 13px;
  font-weight: 700;
  white-space: nowrap;
}
.kb-lic-badge-host {
  color: #f6c177;
  background: rgba(246, 193, 119, 0.14);
  border: 1px solid rgba(246, 193, 119, 0.36);
}
.kb-lic-badge-installed {
  color: #52e5a8;
  background: rgba(82, 229, 168, 0.13);
  border: 1px solid rgba(82, 229, 168, 0.38);
}
.kb-lic-badge-missing {
  color: #9bb0c5;
  background: rgba(255, 255, 255, 0.055);
  border: 1px solid rgba(255, 255, 255, 0.12);
}
.kb-lic-attr {
  font-size: 9.5px;
  line-height: 13.5px;
  color: #c3d3e4;
  word-break: break-word;
}
.kb-lic-reader-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 9px;
  margin-bottom: 8px;
  border-radius: 9px;
  background: rgba(9, 15, 24, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.1);
}
.kb-lic-subdocs {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.kb-lic-error-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: 9px;
  background: rgba(255, 107, 59, 0.12);
  border: 1px solid rgba(255, 107, 59, 0.38);
  color: #ffd0c0;
  font-size: 10.5px;
  line-height: 15px;
}
/* Mirror Rescue adaptive bottom input scroll runway active only while mirror input is focused (px-only) */
.kb-fullpage .kb-content.kb-rescue-kb-lift {
  padding-bottom: var(--kb-rescue-lift-pad, 0px) !important;
  scroll-padding-bottom: var(--kb-rescue-lift-pad, 0px) !important;
}
.kb-diag-nic-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
}

/* Bare ToggleRow inside .kb-bento-tile: zero padding/margin/border/background, focus routed to switch & title */
.kb-qam .kb-toggle-row.kb-toggle-bare,
.kb-fullpage .kb-toggle-row.kb-toggle-bare,
.kb-qam .kb-toggle-row.kb-toggle-bare:is(:hover, .gpfocus, .gpfocuswithin, :focus-visible),
.kb-fullpage .kb-toggle-row.kb-toggle-bare:is(:hover, .gpfocus, .gpfocuswithin, :focus-visible) {
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  outline: none;
}
.kb-qam .kb-toggle-row.kb-toggle-bare.disabled,
.kb-fullpage .kb-toggle-row.kb-toggle-bare.disabled {
  pointer-events: none;
}
.kb-qam .kb-toggle-row.kb-toggle-bare:is(:hover, .gpfocus, .gpfocuswithin, :focus-visible) .kb-mini-toggle,
.kb-fullpage .kb-toggle-row.kb-toggle-bare:is(:hover, .gpfocus, .gpfocuswithin, :focus-visible) .kb-mini-toggle {
  border-color: rgba(123, 220, 197, 0.92);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45);
}
.kb-qam .kb-toggle-row.kb-toggle-bare:is(:hover, .gpfocus, .gpfocuswithin, :focus-visible) .kb-list-title,
.kb-fullpage .kb-toggle-row.kb-toggle-bare:is(:hover, .gpfocus, .gpfocuswithin, :focus-visible) .kb-list-title {
  color: #fff;
}

/* Plugin OTA Release Notes Markdown Reader (bounded scroll box, touch + gamepad scrollable) */
.kb-fullpage .kb-updater-notes,
.kb-qam .kb-updater-notes {
  box-sizing: border-box;
  max-height: 188px;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  margin-bottom: 10px;
  padding: 9px 11px;
  border-radius: 9px;
  border: 1px solid rgba(123, 220, 197, 0.22);
  background: rgba(6, 10, 16, 0.62);
  color: #d6e3f0;
  font-size: 10.5px;
  line-height: 1.52;
  word-break: break-word;
  overflow-wrap: anywhere;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.kb-fullpage .kb-updater-notes:is(:hover, .gpfocus, :focus-visible),
.kb-qam .kb-updater-notes:is(:hover, .gpfocus, :focus-visible) {
  border-color: rgba(123, 220, 197, 0.86);
  box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.34);
  outline: none;
}
.kb-fullpage .kb-updater-notes::-webkit-scrollbar,
.kb-qam .kb-updater-notes::-webkit-scrollbar {
  width: 5px;
}
.kb-fullpage .kb-updater-notes::-webkit-scrollbar-track,
.kb-qam .kb-updater-notes::-webkit-scrollbar-track {
  background: rgba(255, 255, 255, 0.04);
  border-radius: 999px;
}
.kb-fullpage .kb-updater-notes::-webkit-scrollbar-thumb,
.kb-qam .kb-updater-notes::-webkit-scrollbar-thumb {
  background: rgba(123, 220, 197, 0.36);
  border-radius: 999px;
}
.kb-fullpage .kb-upd-notes-cat,
.kb-qam .kb-upd-notes-cat {
  font-size: 10.5px;
  font-weight: 750;
  color: #8ce5cf;
  letter-spacing: 0.02em;
  margin-top: 3px;
  padding-bottom: 2px;
  border-bottom: 1px solid rgba(123, 220, 197, 0.16);
}
.kb-fullpage .kb-upd-notes-cat:first-child,
.kb-qam .kb-upd-notes-cat:first-child {
  margin-top: 0px;
}
.kb-fullpage .kb-upd-notes-item,
.kb-qam .kb-upd-notes-item {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  min-width: 0px;
}
.kb-fullpage .kb-upd-notes-item.is-sub,
.kb-qam .kb-upd-notes-item.is-sub {
  padding-left: 12px;
}
.kb-fullpage .kb-upd-notes-dot,
.kb-qam .kb-upd-notes-dot {
  width: 4.5px;
  height: 4.5px;
  border-radius: 999px;
  background: rgba(123, 220, 197, 0.82);
  margin-top: 6px;
  flex-shrink: 0;
}
.kb-fullpage .kb-upd-notes-body,
.kb-qam .kb-upd-notes-body {
  flex: 1 1 0%;
  min-width: 0px;
}
.kb-fullpage .kb-upd-notes-p,
.kb-qam .kb-upd-notes-p {
  margin: 0px;
  color: #cbd9e8;
}
.kb-fullpage .kb-upd-notes-strong,
.kb-qam .kb-upd-notes-strong {
  font-weight: 700;
  color: #f2f8ff;
}
.kb-fullpage .kb-upd-notes-code,
.kb-qam .kb-upd-notes-code {
  font-family: var(--kb-mono);
  font-size: 9.5px;
  color: #9be8ff;
  background: rgba(98, 217, 245, 0.11);
  border: 1px solid rgba(98, 217, 245, 0.24);
  border-radius: 4px;
  padding: 0.5px 4.5px;
}
.kb-fullpage .kb-upd-notes-link,
.kb-qam .kb-upd-notes-link {
  color: #8ce5cf;
  text-decoration: underline;
}
`;
