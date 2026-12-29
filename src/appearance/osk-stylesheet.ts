export function buildOskStyleSheetText(): string {
    return `
/* Zero-Hash & O(1) Blink RuleSet-Bucketed Stylesheet */
body[data-kb-floating-mode="1"] [data-kb-qam-host="1"] {
  height: auto !important;
}
body[data-kb-floating-mode="1"] [data-kb-qam-embedded="1"]:not([data-kb-qam-ingame="1"]) {
  height: calc(100% - 80px) !important;
}
body[data-kb-floating-mode="1"] [data-kb-qam-embedded="1"][data-kb-qam-ingame="1"] {
  height: 100% !important;
}
body[data-kb-floating-mode="1"] [data-kb-qam-embedded-inner="1"] {
  transform: translateY(var(--kb-qam-lift, 0px));
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}
body[data-kb-floating-osk-open="1"] #MouseHoverBlockerHack {
  pointer-events: none !important;
}

/* Floating root uses pure pointer-events: none so 1.5x DPI Gamescope X11 ShapeInput stays intact across all 1280x800 physical pixels */
[data-kb-floating="1"] {
  position: fixed !important;
  inset: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  z-index: 7500 !important;
  pointer-events: none !important;
  background: transparent !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"] {
  position: relative;
  background: transparent !important;
  background-color: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
[data-kb-floating="1"] [data-kb-osk-panel="1"] {
  position: fixed !important;
  right: auto !important;
  bottom: auto !important;
  margin: 0 !important;
  padding: 5px 5px 6px !important;
  min-height: var(--kb-std-body-height) !important;
  box-sizing: border-box !important;
  pointer-events: auto !important;
  -valve-app-region: no-drag !important;
  border-radius: 16px !important;
  box-shadow: 0 16px 42px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(255, 255, 255, 0.14) !important;
  overflow: visible !important;
  contain: layout style;
}
[data-kb-floating="1"] {
  transform: none !important;
}
[data-kb-floating="1"]:not([data-kb-pos-dragging="1"]) [data-kb-osk-panel="1"] {
  transform: none !important;
}

/* 60fps GPU-composited drag & active trackpad mode: zero backdrop-blur re-sampling & zero CSS transition lag */
[data-kb-dragging="1"] [data-kb-osk-panel="1"],
[data-kb-dragging="1"] [data-kb-keycap="1"],
[data-kb-osk-panel="1"][data-kb-pad-active="1"] [data-kb-keycap="1"] {
  transition: none !important;
}
[data-kb-pos-dragging="1"] [data-kb-osk-panel="1"] {
  will-change: transform !important;
}
[data-kb-dragging="1"] .kb-osk-underlay-stack {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}

/* Width-Adaptive Single-Pad Coverage Span (Frame-0 .Panel fallback + stamped [data-kb-pad-layer="1"]) */
[data-kb-styled="1"] [data-kb-pad-layer="1"],
[data-kb-styled="1"] [data-kb-std-layout="1"] > .Panel:not(.Row_0):not(.Row_1):not(.Row_2):not(.Row_3):not(.Row_4):not(.Row_IME) {
  width: var(--kb-pad-span-pct, 55%) !important;
  z-index: 9 !important;
  pointer-events: none !important;
}

/* Suppress white key focus ring at rest in Passive Touch-First mode, while keeping active trackpad hover crisp */
[data-kb-no-focus="1"] [data-kb-osk-panel="1"]:not([data-kb-pad-active="1"]) {
  --key-focused-background-color: var(--key-background-color) !important;
  --key-focused-color: var(--key-color) !important;
  --key-focused-shift-label-color: var(--key-shift-label-color) !important;
}
[data-kb-no-focus="1"] [data-kb-osk-panel="1"]:not([data-kb-pad-active="1"]) [data-kb-key-img="1"] {
  filter: none !important;
}

/* Fluid Row & Symmetric Horizontal/Vertical Key Spacing */
[data-kb-styled="1"] [data-kb-row] {
  position: relative;
  z-index: 1;
  background: transparent !important;
  background-color: transparent !important;
  margin: 0 !important;
}
[data-kb-styled="1"] [data-kb-subpanel="1"] {
  position: relative;
  z-index: 1;
  background: transparent !important;
  background-color: transparent !important;
}
[data-kb-styled="1"] [data-kb-key="1"] {
  padding: var(--kb-key-pad, 1.5px) !important;
  margin: 0 !important;
  box-sizing: border-box !important;
}
[data-kb-floating="1"] [data-kb-row] [data-kb-key="1"] {
  height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
  min-height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
  max-height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
}
[data-kb-styled="1"] [data-kb-key="1"]:active {
  z-index: 999 !important;
}
[data-kb-styled="1"] [data-kb-keycap="1"] {
  position: relative !important;
  display: flex !important;
  flex-direction: row !important;
  align-items: center !important;
  justify-content: center !important;
  width: 100% !important;
  height: 100% !important;
  min-height: 0 !important;
  max-height: none !important;
  margin: 0 !important;
  box-sizing: border-box !important;
  pointer-events: none !important;
  border-radius: var(--kb-key-radius, 0px) !important;
  border: 1px solid var(--kb-key-border, transparent) !important;
  box-shadow: var(--kb-key-shadow, none) !important;
  transition: border-radius 120ms ease, background-color 90ms ease, border-color 90ms ease;
}

/* Proportional Keycap Typography, Top-Right Secondary Symbols & VKClose Cleanup */
[data-kb-styled="1"] [data-kb-key-label="1"] {
  font-size: var(--kb-key-font-size, 14.5px) !important;
  font-weight: 600 !important;
  line-height: 1.08 !important;
  margin: 0 !important;
  transform: none !important;
  text-align: center !important;
  pointer-events: none !important;
}
[data-kb-styled="1"] [data-kb-num-main="1"] {
  font-size: var(--kb-key-num-font-size, 13.4px) !important;
  transform: translateY(2px) !important;
}
[data-kb-styled="1"] [data-kb-arrow-span="1"] {
  position: static !important;
  margin: 0 !important;
  transform: none !important;
  opacity: 1 !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}
[data-kb-styled="1"] [data-kb-arrow-empty="1"],
[data-kb-styled="1"] [data-kb-close-sub="1"] {
  display: none !important;
}
[data-kb-styled="1"] [data-kb-key-sub="1"] {
  position: absolute !important;
  top: 2px !important;
  right: 3px !important;
  margin: 0 !important;
  transform: none !important;
  font-size: var(--kb-key-sub-font-size, 8.2px) !important;
  font-weight: 500 !important;
  line-height: 1 !important;
  opacity: 0.66 !important;
  pointer-events: none !important;
}
[data-kb-styled="1"] [data-kb-key-svg="1"] {
  width: var(--kb-key-icon-size, 17px) !important;
  height: var(--kb-key-icon-size, 17px) !important;
  margin: auto !important;
  flex-shrink: 0 !important;
}
[data-kb-styled="1"] .kb-osk-sym-key [data-kb-key-svg="1"][data-kb-sym-svg-mod="1"] {
  width: calc(var(--kb-key-icon-size, 15px) * 1.08) !important;
  height: calc(var(--kb-key-icon-size, 15px) * 1.08) !important;
  opacity: 0.94 !important;
}
[data-kb-styled="1"] [data-kb-key-img="1"] {
  max-width: var(--kb-key-icon-size, 16px) !important;
  max-height: var(--kb-key-icon-size, 16px) !important;
}
[data-kb-styled="1"] [data-kb-mod-label="1"] {
  font-size: var(--kb-key-mod-font-size, 11px) !important;
  font-weight: 650 !important;
  letter-spacing: -0.02em !important;
}

/* Shrunk-Keyboard React-Safe Modifier Vector Icons (zero DOM mutation, inherits currentColor) */
[data-kb-styled="1"][data-kb-mod-icons="1"] [data-kb-keycap="1"][data-kb-mod-icon] [data-kb-key-label="1"],
[data-kb-styled="1"][data-kb-mod-icons="1"] [data-kb-keycap="1"][data-kb-mod-icon] [data-kb-key-sub="1"] {
  opacity: 0 !important;
  font-size: 0 !important;
}
[data-kb-styled="1"][data-kb-mod-icons="1"] [data-kb-keycap="1"][data-kb-mod-icon] [data-kb-key-img="1"] {
  display: none !important;
}
[data-kb-styled="1"][data-kb-mod-icons="1"] [data-kb-keycap="1"][data-kb-mod-icon]::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  width: calc(var(--kb-key-icon-size, 15px) * 1.08);
  height: calc(var(--kb-key-icon-size, 15px) * 1.08);
  transform: translate(-50%, -50%);
  background-color: currentColor;
  opacity: 0.92;
  pointer-events: none;
  -webkit-mask-position: center;
  -webkit-mask-size: contain;
  -webkit-mask-repeat: no-repeat;
  mask-position: center;
  mask-size: contain;
  mask-repeat: no-repeat;
}
[data-kb-styled="1"][data-kb-mod-icons="1"] [data-kb-keycap="1"][data-kb-mod-icon="backspace"]::after {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M7.3 4.8 L2.4 10 L7.3 15.2 H16.2 A1.5 1.5 0 0 0 17.7 13.7 V6.3 A1.5 1.5 0 0 0 16.2 4.8 Z M10.1 7.9 L14.1 12.1 M14.1 7.9 L10.1 12.1' stroke='black' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M7.3 4.8 L2.4 10 L7.3 15.2 H16.2 A1.5 1.5 0 0 0 17.7 13.7 V6.3 A1.5 1.5 0 0 0 16.2 4.8 Z M10.1 7.9 L14.1 12.1 M14.1 7.9 L10.1 12.1' stroke='black' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
}
[data-kb-styled="1"][data-kb-mod-icons="1"] [data-kb-keycap="1"][data-kb-mod-icon="enter"]::after {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M15.8 5.2 V10.2 A1.8 1.8 0 0 1 14 12 H4.4 M7.8 8.7 L4.2 12 L7.8 15.3' stroke='black' stroke-width='1.95' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M15.8 5.2 V10.2 A1.8 1.8 0 0 1 14 12 H4.4 M7.8 8.7 L4.2 12 L7.8 15.3' stroke='black' stroke-width='1.95' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
}
[data-kb-styled="1"][data-kb-mod-icons="1"] [data-kb-keycap="1"][data-kb-mod-icon="shift"]::after {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M10 3.5 L3.8 10.2 H7.3 V15.8 H12.7 V10.2 H16.2 Z' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M10 3.5 L3.8 10.2 H7.3 V15.8 H12.7 V10.2 H16.2 Z' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
}
[data-kb-styled="1"][data-kb-mod-icons="1"] [data-kb-keycap="1"][data-kb-mod-icon="tab"]::after {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M3.2 10 H13.4 M9.8 6.4 L13.6 10 L9.8 13.6 M16.4 5.4 V14.6' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M3.2 10 H13.4 M9.8 6.4 L13.6 10 L9.8 13.6 M16.4 5.4 V14.6' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
}
[data-kb-styled="1"][data-kb-mod-icons="1"] [data-kb-keycap="1"][data-kb-mod-icon="caps"]::after {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M10 3.0 L4.4 9.0 H7.5 V13.0 H12.5 V9.0 H15.6 Z M7.2 16.2 H12.8' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M10 3.0 L4.4 9.0 H7.5 V13.0 H12.5 V9.0 H15.6 Z M7.2 16.2 H12.8' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
}
[data-kb-styled="1"][data-kb-mod-icons="1"] [data-kb-keycap="1"][data-kb-mod-icon="paste"]::after {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M7.2 4.8 H5.6 A1.4 1.4 0 0 0 4.2 6.2 V15.6 A1.4 1.4 0 0 0 5.6 17 H14.4 A1.4 1.4 0 0 0 15.8 15.6 V6.2 A1.4 1.4 0 0 0 14.4 4.8 H12.8 M7.6 3.4 H12.4 V5.8 H7.6 Z' stroke='black' stroke-width='1.85' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none'%3E%3Cpath d='M7.2 4.8 H5.6 A1.4 1.4 0 0 0 4.2 6.2 V15.6 A1.4 1.4 0 0 0 5.6 17 H14.4 A1.4 1.4 0 0 0 15.8 15.6 V6.2 A1.4 1.4 0 0 0 14.4 4.8 H12.8 M7.6 3.4 H12.4 V5.8 H7.6 Z' stroke='black' stroke-width='1.85' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
}

/* Apple iOS 2-Tier Pinyin Syllable Lip + Non-Truncating Scroll Ribbon + Expandable Candidate Sheet */
[data-kb-styled="1"] [data-kb-ime-aux="1"],
[data-kb-styled="1"] [data-kb-ime-empty="1"] {
  display: none !important;
}
[data-kb-styled="1"] [data-kb-ime-row="1"] {
  position: relative;
  z-index: 2;
  display: flex !important;
  flex-wrap: nowrap !important;
  overflow-x: auto !important;
  overflow-y: hidden !important;
  scrollbar-width: none !important;
  min-height: calc(var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px)) !important;
  max-height: calc(var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px)) !important;
  margin: 0 var(--kb-ime-right-guard, 28px) var(--kb-ime-bottom-gap, 5px) 0 !important;
  padding: 0 !important;
  box-sizing: border-box !important;
  align-items: stretch !important;
  background: transparent !important;
  background-color: transparent !important;
}
[data-kb-styled="1"] [data-kb-ime-row="1"]::-webkit-scrollbar {
  display: none !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-ime-has-aux="1"] [data-kb-ime-row="1"] {
  margin-top: var(--kb-ime-preedit-band, 15px) !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-has-ime="1"][data-kb-ime-expanded="1"] {
  padding-top: calc(var(--kb-panel-pad, 5px) + var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px) + var(--kb-ime-bottom-gap, 5px)) !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-has-ime="1"][data-kb-ime-has-aux="1"][data-kb-ime-expanded="1"] {
  padding-top: calc(var(--kb-panel-pad, 5px) + var(--kb-ime-preedit-band, 15px) + var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px) + var(--kb-ime-bottom-gap, 5px)) !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-ime-expanded="1"] [data-kb-ime-row="1"] {
  position: absolute !important;
  left: var(--kb-panel-pad, 5px) !important;
  right: var(--kb-panel-pad, 5px) !important;
  top: var(--kb-panel-pad, 5px) !important;
  bottom: var(--kb-panel-pad, 5px) !important;
  height: auto !important;
  min-height: 0 !important;
  max-height: none !important;
  margin: 0 !important;
  padding: 4px 30px 6px 4px !important;
  z-index: 7 !important;
  flex-wrap: wrap !important;
  align-content: flex-start !important;
  overflow-x: hidden !important;
  overflow-y: auto !important;
  background: var(--kb-scrim-fill, rgba(16, 22, 31, 0.95)) !important;
  backdrop-filter: blur(14px) !important;
  -webkit-backdrop-filter: blur(14px) !important;
  border-radius: calc(var(--kb-key-radius, 8px) * 0.9) !important;
  border: 1px solid var(--kb-key-border, rgba(255, 255, 255, 0.14)) !important;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45) !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-ime-has-aux="1"][data-kb-ime-expanded="1"] [data-kb-ime-row="1"] {
  top: calc(var(--kb-panel-pad, 5px) + var(--kb-ime-preedit-band, 15px)) !important;
}
[data-kb-styled="1"] [data-kb-ime-slot="1"] {
  background: transparent !important;
  background-color: transparent !important;
  height: calc(var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px)) !important;
  min-height: 0 !important;
  max-height: none !important;
  padding: var(--kb-key-pad, 1.5px) !important;
  margin: 0 !important;
  box-sizing: border-box !important;
}
[data-kb-styled="1"] [data-kb-ime-cell="1"] {
  flex: 1 0 auto !important;
  width: auto !important;
  max-width: none !important;
  min-width: 34px !important;
}
[data-kb-styled="1"] [data-kb-ime-pager="1"] {
  flex: 0 0 24px !important;
  width: 24px !important;
  max-width: 24px !important;
  min-width: 24px !important;
}
[data-kb-styled="1"] [data-kb-ime-pill="1"] {
  pointer-events: none !important;
  width: 100% !important;
  height: 100% !important;
  min-height: 0 !important;
  max-height: none !important;
  margin: 0 !important;
  padding: 0 8px !important;
  box-sizing: border-box !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
  background: var(--kb-ime-pill-bg, rgba(20, 27, 38, 0.72)) !important;
  background-color: var(--kb-ime-pill-bg, rgba(20, 27, 38, 0.72)) !important;
  border-radius: calc(var(--kb-key-radius, 0px) * 0.82) !important;
  border: 1px solid var(--kb-key-border, rgba(255, 255, 255, 0.13)) !important;
  box-shadow: var(--kb-key-shadow, none) !important;
}
[data-kb-styled="1"] [data-kb-ime-pager="1"] [data-kb-ime-pill="1"] {
  padding: 0 2px !important;
}
[data-kb-styled="1"] [data-kb-ime-primary="1"] {
  border-color: var(--kb-ime-primary-border, rgba(123, 220, 197, 0.48)) !important;
}
[data-kb-styled="1"] [data-kb-ime-text="1"] {
  pointer-events: none !important;
  font-size: var(--kb-ime-font-size, 11.8px) !important;
  line-height: 1.2 !important;
  font-weight: 650 !important;
  color: var(--kb-key-fg, #f2f6fc) !important;
  margin: 0 !important;
  letter-spacing: -0.01em !important;
  white-space: nowrap !important;
  overflow: visible !important;
  text-overflow: clip !important;
}
[data-kb-styled="1"] .kb-osk-ime-chrome {
  position: absolute;
  left: var(--kb-panel-pad, 5px);
  right: var(--kb-panel-pad, 5px);
  top: var(--kb-panel-pad, 5px);
  height: 0;
  pointer-events: none;
  z-index: 8;
  display: none;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-has-ime="1"] .kb-osk-ime-chrome {
  display: block;
}
[data-kb-styled="1"] .kb-osk-ime-preedit-lip {
  display: none;
  height: var(--kb-ime-preedit-band, 15px);
  line-height: var(--kb-ime-preedit-band, 15px);
  padding: 0 30px 0 4px;
  font-size: var(--kb-ime-preedit-size, 10.5px);
  font-weight: 750;
  letter-spacing: 0.01em;
  color: var(--kb-accent-color, #62d9f5);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-ime-has-aux="1"] .kb-osk-ime-preedit-lip {
  display: block;
}
[data-kb-styled="1"] .kb-osk-ime-expand-btn {
  display: none;
  position: absolute;
  right: 1px;
  top: var(--kb-key-pad, 1.5px);
  width: 24px;
  height: calc(var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px) - (var(--kb-key-pad, 1.5px) * 2));
  align-items: center;
  justify-content: center;
  pointer-events: auto;
  cursor: pointer;
  user-select: none;
  box-sizing: border-box;
  border-radius: calc(var(--kb-key-radius, 6px) * 0.82);
  border: 1px solid var(--kb-key-border, rgba(255, 255, 255, 0.16));
  background: var(--kb-ime-pill-bg, rgba(20, 27, 38, 0.82));
  color: var(--kb-key-fg, #f2f6fc);
  transition: background-color 90ms ease, border-color 90ms ease;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-ime-has-aux="1"] .kb-osk-ime-expand-btn {
  top: calc(var(--kb-ime-preedit-band, 15px) + var(--kb-key-pad, 1.5px));
}
[data-kb-styled="1"] .kb-osk-ime-expand-btn[data-kb-visible="1"] {
  display: flex;
}
[data-kb-styled="1"] .kb-osk-ime-expand-btn:hover,
[data-kb-styled="1"] .kb-osk-ime-expand-btn[data-kb-pad-hover="1"] {
  border-color: var(--kb-accent-color, #62d9f5) !important;
  background: color-mix(in srgb, var(--kb-accent-color, #62d9f5) 32%, rgba(20, 27, 38, 0.9)) !important;
}
[data-kb-styled="1"] .kb-osk-ime-chevron {
  width: 13px;
  height: 13px;
  pointer-events: none;
  transition: transform 130ms ease;
}
[data-kb-styled="1"] .kb-osk-ime-expand-btn[data-kb-expanded="1"] .kb-osk-ime-chevron {
  transform: rotate(180deg);
}

/* iPhone Portrait 10-Column Compact Ergonomic Mode (single O(1) rules) */
[data-kb-compact="1"] [data-kb-key-img="1"],
[data-kb-compact="1"] [data-kb-compact-hide="1"] {
  display: none !important;
}
[data-kb-floating="1"][data-kb-compact="1"] [data-kb-row0-key="1"] {
  height: calc(var(--kb-key-height, 42px) * 0.96 + var(--kb-key-gap, 4px)) !important;
  min-height: calc(var(--kb-key-height, 42px) * 0.96 + var(--kb-key-gap, 4px)) !important;
  max-height: calc(var(--kb-key-height, 42px) * 0.96 + var(--kb-key-gap, 4px)) !important;
}
[data-kb-compact="1"] [data-kb-compact-bs="1"] {
  flex-grow: 0 !important;
  width: 14.5% !important;
}
[data-kb-compact="1"] [data-kb-row="1"] {
  padding: 0 1% !important;
  box-sizing: border-box !important;
}
[data-kb-compact="1"] [data-kb-row="2"] {
  padding-left: 1.8% !important;
  box-sizing: border-box !important;
}
[data-kb-compact="1"] [data-kb-compact-enter="1"] {
  flex-grow: 0 !important;
  width: 10% !important;
}
[data-kb-compact="1"] [data-kb-compact-lshift="1"] {
  flex-grow: 0 !important;
  width: 11.8% !important;
}
[data-kb-compact="1"][data-kb-sp-semi="1"] .Layout_schinese [data-kb-compact-semi="1"] {
  display: block !important;
}
[data-kb-compact="1"][data-kb-sp-semi="1"] .Layout_schinese [data-kb-row="2"] {
  padding-left: 0.4% !important;
}
[data-kb-compact="1"][data-kb-sp-semi="1"] .Layout_schinese [data-kb-compact-enter="1"] {
  width: 9.2% !important;
}



/* 10-Column Compact Secondary Symbol Panel (?123 <-> #+= <-> ABC) */
.kb-osk-sym-trigger,
.kb-osk-sym-panel {
  display: none;
}
[data-kb-compact="1"] [data-kb-osk-panel="1"][data-kb-std-layout="1"]:not([data-kb-sym-open="1"]) [data-kb-row="4"] {
  padding-left: 12.2% !important;
  box-sizing: border-box !important;
}
[data-kb-compact="1"] [data-kb-osk-panel="1"][data-kb-std-layout="1"]:not([data-kb-sym-open="1"]) > .kb-osk-sym-trigger {
  position: absolute !important;
  left: var(--kb-panel-pad, 5px) !important;
  bottom: var(--kb-panel-pad-bottom, 6px) !important;
  width: calc((100% - (var(--kb-panel-pad, 5px) * 2)) * 0.122) !important;
  height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
  display: flex !important;
  align-items: stretch !important;
  justify-content: center !important;
  z-index: 4 !important;
  cursor: pointer !important;
  user-select: none !important;
  touch-action: none !important;
}
[data-kb-compact="1"] [data-kb-osk-panel="1"][data-kb-sym-open="1"] [data-kb-row] {
  visibility: hidden !important;
  pointer-events: none !important;
}
[data-kb-compact="1"] [data-kb-osk-panel="1"][data-kb-sym-open="1"] > .kb-osk-sym-panel {
  position: absolute !important;
  left: var(--kb-panel-pad, 5px) !important;
  right: var(--kb-panel-pad, 5px) !important;
  bottom: var(--kb-panel-pad-bottom, 6px) !important;
  display: flex !important;
  flex-direction: column !important;
  z-index: 5 !important;
  background: transparent !important;
  pointer-events: auto !important;
  user-select: none !important;
  touch-action: none !important;
}
[data-kb-compact="1"] [data-kb-osk-panel="1"][data-kb-sym-open="1"][data-kb-ime-expanded="1"] > .kb-osk-sym-panel {
  pointer-events: none !important;
}
[data-kb-compact="1"] .kb-osk-sym-row {
  display: flex !important;
  flex-direction: row !important;
  align-items: stretch !important;
  width: 100% !important;
  margin: 0 !important;
  box-sizing: border-box !important;
}
[data-kb-compact="1"] .kb-osk-sym-row[data-kb-sym-row="1"] {
  padding: 0 1% !important;
}
[data-kb-compact="1"] .kb-osk-sym-row[data-kb-sym-row="2"] {
  padding-left: 1.8% !important;
}
[data-kb-compact="1"] .kb-osk-sym-key {
  height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
  min-height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
  max-height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
  min-width: 0 !important;
  cursor: pointer !important;
}
[data-kb-compact="1"] .kb-osk-sym-key[data-kb-row0-key="1"] {
  height: calc(var(--kb-key-height, 42px) * 0.96 + var(--kb-key-gap, 4px)) !important;
  min-height: calc(var(--kb-key-height, 42px) * 0.96 + var(--kb-key-gap, 4px)) !important;
  max-height: calc(var(--kb-key-height, 42px) * 0.96 + var(--kb-key-gap, 4px)) !important;
}
.kb-osk-sym-trigger > [data-kb-keycap="1"],
.kb-osk-sym-key > [data-kb-keycap="1"] {
  background-color: var(--kb-key-bg, rgba(14, 20, 27, 0.94)) !important;
  color: var(--kb-key-fg, #ffffff) !important;
  font-weight: 600 !important;
  -webkit-font-smoothing: antialiased !important;
}
[data-kb-styled="1"] .kb-osk-sym-key > [data-kb-keycap="1"]:not([data-kb-meta-keycap="1"]) > [data-kb-key-label="1"] {
  font-weight: 600 !important;
}
[data-kb-styled="1"] .kb-osk-sym-trigger [data-kb-mod-label="1"],
[data-kb-styled="1"] .kb-osk-sym-key [data-kb-mod-label="1"] {
  font-weight: 650 !important;
}
.kb-osk-sym-trigger > [data-kb-meta-keycap="1"],
.kb-osk-sym-key > [data-kb-meta-keycap="1"] {
  background-color: var(--kb-meta-key-bg, rgba(0, 0, 0, 0.96)) !important;
}
[data-kb-styled="1"] [data-kb-keycap="1"][data-kb-sym-accent="1"] {
  border-color: color-mix(in srgb, var(--kb-accent-color, #62d9f5) 44%, var(--kb-key-border, rgba(255, 255, 255, 0.16))) !important;
  color: color-mix(in srgb, var(--kb-accent-color, #62d9f5) 76%, var(--kb-key-fg, #f2f6fc)) !important;
}
[data-kb-osk-panel="1"][data-kb-pad-active="1"] .kb-osk-sym-trigger[data-kb-pad-hover="1"] > [data-kb-keycap="1"],
[data-kb-osk-panel="1"][data-kb-pad-active="1"] .kb-osk-sym-key[data-kb-pad-hover="1"] > [data-kb-keycap="1"],
[data-kb-styled="1"] [data-kb-sym-pressed="1"] > [data-kb-keycap="1"],
[data-kb-styled="1"] [data-kb-sym-focus="1"] > [data-kb-keycap="1"],
[data-kb-styled="1"] [data-kb-sym-focus="1"] > [data-kb-ime-pill="1"] {
  background-color: color-mix(in srgb, var(--kb-accent-color, #62d9f5) 38%, var(--kb-key-bg, rgba(32, 40, 54, 0.94))) !important;
  border-color: color-mix(in srgb, var(--kb-accent-color, #62d9f5) 86%, rgba(255, 255, 255, 0.44)) !important;
  color: #ffffff !important;
}

/* Long-Press Extended Character / Accent / Tint Callout Bar & Stacking Context */
[data-kb-styled="1"] [data-kb-row-ext="1"] {
  z-index: 40 !important;
}
[data-kb-styled="1"] [data-kb-has-ext="1"] {
  z-index: 45 !important;
  overflow: visible !important;
}
[data-kb-styled="1"] [data-kb-ext-row="1"] {
  position: absolute !important;
  z-index: 50 !important;
  top: calc(-1 * (var(--kb-key-height, 42px) + 6px)) !important;
  bottom: auto !important;
  display: inline-flex !important;
  flex-direction: row !important;
  flex-wrap: nowrap !important;
  align-items: stretch !important;
  width: max-content !important;
  min-width: max-content !important;
  max-width: none !important;
  height: calc(var(--kb-key-height, 42px) + 6px) !important;
  padding: 2px 3px 4px !important;
  gap: 2px !important;
  box-sizing: border-box !important;
  border-radius: calc(var(--kb-key-radius, 8px) + 2px) !important;
  background: rgba(16, 22, 32, 0.97) !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.6) !important;
  pointer-events: auto !important;
}
[data-kb-styled="1"] [data-kb-ext-row="1"][data-kb-ext-below="1"] {
  top: calc(100% - 2px) !important;
  padding: 4px 3px 2px !important;
}
[data-kb-styled="1"] [data-kb-ext-key="1"] {
  flex: 0 0 auto !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  width: auto !important;
  min-width: clamp(32px, calc(var(--kb-key-height, 42px) * 0.96), 46px) !important;
  max-width: none !important;
  height: 100% !important;
  min-height: 0 !important;
  max-height: none !important;
  padding: 0 6px !important;
  margin: 0 !important;
  box-sizing: border-box !important;
  border-radius: var(--kb-key-radius, 7px) !important;
  pointer-events: auto !important;
}
[data-kb-styled="1"] [data-kb-ext-label="1"] {
  font-size: var(--kb-key-font-size, 14.5px) !important;
  line-height: 1.1 !important;
  font-weight: 600 !important;
  white-space: nowrap !important;
  pointer-events: none !important;
}

/* Emoji & Steam Items Top Category Header Bar Alignment in Floating / 10-Column Compact Views */
[data-kb-styled="1"] [data-kb-emoji-header="1"] {
  position: relative;
  z-index: 2;
  display: flex !important;
  flex-direction: row !important;
  align-items: center !important;
  justify-content: space-between !important;
  gap: 2px !important;
  width: 100% !important;
  min-width: 0 !important;
  padding: 0 2px 2px !important;
  margin: 0 !important;
  box-sizing: border-box !important;
  background: transparent !important;
}
[data-kb-styled="1"] [data-kb-emoji-bumper="1"] {
  flex: 0 0 auto !important;
  width: 18px !important;
  height: 18px !important;
  margin: 0 3px !important;
  align-self: center !important;
  object-fit: contain !important;
}
[data-kb-compact="1"] [data-kb-emoji-bumper="1"],
[data-kb-compact="1"] [data-kb-emoji-spacer="1"] {
  display: none !important;
}
[data-kb-styled="1"] [data-kb-emoji-tablist="1"] {
  flex: 1 1 0 !important;
  min-width: 0 !important;
  display: flex !important;
  flex-direction: row !important;
  flex-wrap: nowrap !important;
  align-items: center !important;
  overflow-x: auto !important;
  overflow-y: hidden !important;
  scrollbar-width: none !important;
  gap: 1px !important;
  margin: 0 !important;
  padding: 0 !important;
  background: transparent !important;
}
[data-kb-styled="1"] [data-kb-emoji-tablist="1"]::-webkit-scrollbar {
  display: none !important;
}
[data-kb-styled="1"] [data-kb-emoji-tab="1"] {
  flex: 1 0 30px !important;
  width: auto !important;
  min-width: 30px !important;
  max-width: none !important;
  height: calc(var(--kb-key-height, 36px) * 0.92 + var(--kb-key-gap, 4px)) !important;
  min-height: calc(var(--kb-key-height, 36px) * 0.92 + var(--kb-key-gap, 4px)) !important;
  max-height: calc(var(--kb-key-height, 36px) * 0.92 + var(--kb-key-gap, 4px)) !important;
}
[data-kb-styled="1"] [data-kb-emoji-body="1"] {
  position: relative;
  width: 100% !important;
  min-width: 0 !important;
  box-sizing: border-box !important;
}
[data-kb-floating="1"] [data-kb-osk-panel="1"]:not([data-kb-std-layout="1"]) {
  display: flex !important;
  flex-direction: column !important;
  height: var(--kb-std-body-height) !important;
  min-height: var(--kb-std-body-height) !important;
  max-height: var(--kb-std-body-height) !important;
}
[data-kb-floating="1"] [data-kb-osk-panel="1"]:not([data-kb-std-layout="1"]) > [data-kb-emoji-header="1"] {
  flex: 0 0 auto !important;
}
[data-kb-floating="1"] [data-kb-osk-panel="1"]:not([data-kb-std-layout="1"]) > [data-kb-subpanel="1"],
[data-kb-floating="1"] [data-kb-osk-panel="1"]:not([data-kb-std-layout="1"]) > [data-kb-emoji-body="1"] {
  flex: 1 1 auto !important;
  min-height: 0 !important;
}
[data-kb-floating="1"] [data-kb-osk-panel="1"]:not([data-kb-std-layout="1"]) > [data-kb-row="4"] {
  flex: 0 0 auto !important;
  margin-top: auto !important;
}

/* Underlay Stack: Wallpaper -> Dimming Scrim -> Reserved Voice Waveform Light-Guide */
[data-kb-styled="1"] .kb-osk-underlay-stack {
  position: absolute;
  inset: 0;
  z-index: 0;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
  contain: strict;
  transform: translateZ(0);
  backdrop-filter: blur(var(--kb-backdrop-blur, 0px));
  -webkit-backdrop-filter: blur(var(--kb-backdrop-blur, 0px));
}
[data-kb-styled="1"] .kb-osk-layer-wallpaper {
  position: absolute;
  inset: 0;
  background-image: var(--kb-wallpaper-url, none);
  background-repeat: no-repeat;
  background-size: var(--kb-wallpaper-fit, cover);
  background-position: 50% var(--kb-wallpaper-posy, 50%);
  filter: blur(var(--kb-wallpaper-blur, 0px));
  transform: scale(var(--kb-wallpaper-overscan, 1));
  transform-origin: center;
}
[data-kb-styled="1"] .kb-osk-layer-scrim {
  position: absolute;
  inset: 0;
  background: var(--kb-scrim-fill, rgba(35, 38, 46, 1));
}
[data-kb-styled="1"] .kb-osk-layer-voice {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  transition: opacity 160ms ease;
}
[data-kb-styled="1"][data-kb-voice-active="1"] .kb-osk-layer-voice {
  opacity: 1;
}

/* Theme Key Colors & O(1) Trackpad Hover Highlight */
[data-kb-custom-colors="1"] [data-kb-keycap="1"] {
  background-color: var(--kb-key-bg) !important;
  color: var(--kb-key-fg) !important;
}
[data-kb-custom-colors="1"] [data-kb-meta-keycap="1"] {
  background-color: var(--kb-meta-key-bg) !important;
}
[data-kb-custom-colors="1"] [data-kb-osk-panel="1"][data-kb-pad-active="1"] [data-kb-pad-hover="1"] > [data-kb-keycap="1"],
[data-kb-custom-colors="1"] [data-kb-osk-panel="1"][data-kb-pad-active="1"] [data-kb-pad-hover="1"] > [data-kb-ime-pill="1"] {
  background-color: color-mix(in srgb, var(--kb-accent-color, #62d9f5) 36%, var(--kb-key-bg, rgba(46, 55, 70, 0.92))) !important;
  border-color: color-mix(in srgb, var(--kb-accent-color, #62d9f5) 76%, rgba(255, 255, 255, 0.36)) !important;
  color: #ffffff !important;
}
[data-kb-custom-colors="0"] [data-kb-keycap="1"] {
  opacity: var(--kb-native-key-opacity, 1);
}

/* Non-Intrusive Auto-Dimming Top Drag Handle (flush 22px touch hit zone above panel) */
[data-kb-floating="1"] .kb-osk-dragbar {
  position: absolute;
  top: -22px;
  left: 50%;
  transform: translateX(-50%);
  width: 132px;
  height: 22px;
  border-radius: 999px;
  background: rgba(15, 20, 29, 0.04);
  border: 1px solid transparent;
  box-shadow: none;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  touch-action: none;
  user-select: none;
  pointer-events: auto;
  -valve-app-region: no-drag !important;
  z-index: 20;
  transition: background 170ms ease, border-color 170ms ease, box-shadow 170ms ease, transform 170ms cubic-bezier(0.22, 1, 0.36, 1);
}
[data-kb-floating="1"] .kb-osk-dragbar::after {
  content: "";
  width: 36px;
  height: 3.5px;
  border-radius: 999px;
  background: rgba(235, 243, 252, 0.34);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.26);
  transition: width 170ms cubic-bezier(0.22, 1, 0.36, 1), height 170ms ease, background 170ms ease, box-shadow 170ms ease, opacity 170ms ease;
}
[data-kb-floating="1"] .kb-osk-dragbar:hover:not(.is-dragging):not(:active) {
  background: rgba(15, 20, 29, 0.36);
  border-color: rgba(255, 255, 255, 0.11);
}
[data-kb-floating="1"] .kb-osk-dragbar:hover:not(.is-dragging):not(:active)::after {
  width: 40px;
  background: rgba(235, 243, 252, 0.58);
}
[data-kb-floating="1"] .kb-osk-dragbar.is-dragging,
[data-kb-floating="1"] .kb-osk-dragbar:active {
  cursor: grabbing;
  background: rgba(14, 19, 28, 0.94);
  border-color: rgba(255, 255, 255, 0.24);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.54);
  transform: translateX(-50%) scale(1.04);
}
[data-kb-floating="1"] .kb-osk-dragbar.is-dragging::after,
[data-kb-floating="1"] .kb-osk-dragbar:active::after {
  width: 46px;
  height: 4px;
  background: var(--kb-accent-color, #62d9f5);
  box-shadow: 0 0 10px var(--kb-accent-color, #62d9f5);
}
[data-kb-floating="1"] .kb-osk-resize-btn {
  position: absolute;
  right: 2px;
  top: 1px;
  width: 18px;
  height: 18px;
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
[data-kb-floating="1"] .kb-osk-dragbar:hover:not(.is-dragging):not(:active) .kb-osk-resize-btn {
  color: rgba(235, 243, 252, 0.68);
}
[data-kb-floating="1"] .kb-osk-resize-btn:hover {
  color: var(--kb-accent-color, #62d9f5);
  background: rgba(255, 255, 255, 0.08);
  border-color: rgba(98, 217, 245, 0.32);
}
[data-kb-floating="1"][data-kb-resize-mode="1"] .kb-osk-resize-btn {
  color: var(--kb-accent-color, #62d9f5);
  background: rgba(98, 217, 245, 0.14);
  border-color: rgba(98, 217, 245, 0.44);
  box-shadow: 0 0 8px rgba(98, 217, 245, 0.24);
}
[data-kb-floating="1"][data-kb-resize-mode="1"] [data-kb-osk-panel="1"] {
  box-shadow: 0 0 0 1.5px var(--kb-accent-color, #62d9f5), 0 16px 42px rgba(0, 0, 0, 0.56) !important;
}
.kb-osk-resize-handle {
  position: absolute;
  bottom: -5px;
  width: 30px;
  height: 30px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 4px;
  color: var(--kb-accent-color, #62d9f5);
  background: rgba(12, 17, 25, 0.88);
  border: 1.5px solid var(--kb-accent-color, #62d9f5);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.52);
  opacity: 0;
  pointer-events: none;
  touch-action: none;
  user-select: none;
  -valve-app-region: no-drag !important;
  z-index: 26;
  transition: opacity 140ms ease, transform 120ms ease;
}
.kb-osk-resize-handle.is-bl {
  left: -5px;
  border-radius: 8px 10px 8px 12px;
  cursor: nesw-resize;
}
.kb-osk-resize-handle.is-br {
  right: -5px;
  border-radius: 10px 8px 12px 8px;
  cursor: nwse-resize;
}
[data-kb-floating="1"][data-kb-resize-mode="1"] .kb-osk-resize-handle {
  opacity: 1;
  pointer-events: auto;
}
.kb-osk-resize-hud {
  position: absolute;
  top: 6px;
  left: 50%;
  transform: translateX(-50%);
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--kb-accent-color, #62d9f5);
  background: rgba(11, 16, 24, 0.92);
  border: 1px solid rgba(98, 217, 245, 0.45);
  pointer-events: none;
  opacity: 0;
  z-index: 27;
  transition: opacity 130ms ease;
}
[data-kb-floating="1"][data-kb-resize-mode="1"] .kb-osk-resize-hud {
  opacity: 1;
}

/* Voice Acoustic Border Rim, Keycap Mic Badge & iOS Spacebar Full-Surface Trackpad Scrub Mode */
.kb-osk-voice-border {
  position: absolute;
  inset: -8px;
  width: calc(100% + 16px);
  height: calc(100% + 16px);
  pointer-events: none;
  z-index: 19;
  opacity: 0;
  transition: opacity 150ms ease;
}
[data-kb-voice-active="1"] .kb-osk-voice-border {
  opacity: 1;
}
.kb-osk-voice-gap-fallback {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
  border-radius: inherit;
  pointer-events: none;
  opacity: 0;
  transition: opacity 150ms ease;
}
[data-kb-voice-active="1"] .kb-osk-voice-gap-fallback {
  opacity: 1;
}
[data-kb-voice-active="1"]:not([data-kb-styled="1"]) > .Panel {
  position: relative;
  z-index: 1;
  background: transparent !important;
}
[data-kb-styled="1"][data-kb-voice-sweep="1"] [data-kb-keycap="1"] {
  border-color: color-mix(in srgb, var(--kb-voice-wave-color, #62d9f5) 20%, var(--kb-key-border, rgba(255, 255, 255, 0.14))) !important;
  transition: border-color 140ms ease !important;
}
.kb-osk-voice-pill {
  position: absolute;
  top: 6px;
  right: 10px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #e9f9ff;
  background: rgba(12, 18, 28, 0.88);
  border: 1px solid rgba(98, 217, 245, 0.26);
  box-shadow: 0 3px 12px rgba(0, 0, 0, 0.45);
  pointer-events: none;
  z-index: 22;
  opacity: 0;
  transform: translateY(-3px);
  transition: opacity 140ms ease, transform 140ms ease;
}
.kb-osk-voice-pill[data-kb-open="1"] {
  opacity: 0.74;
  transform: translateY(0);
}
.kb-osk-voice-pill[data-kb-tone="err"] {
  color: #ffd8d6;
  border-color: rgba(255, 110, 105, 0.72);
}
[data-kb-voice-key="1"] {
  position: relative;
}
[data-kb-voice-key="1"]::after {
  content: "";
  position: absolute;
  top: 5px;
  right: 6px;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--kb-voice-wave-color, #62d9f5);
  opacity: 0.72;
  box-shadow: 0 0 6px var(--kb-voice-wave-color, #62d9f5);
  pointer-events: none;
}
[data-kb-voice-active="1"] [data-kb-voice-key="1"]::after {
  opacity: 1;
  transform: scale(1.35);
}
[data-kb-sp-hints="1"] .Layout_schinese [data-kb-keycap="1"][data-kb-sp-sub],
[data-kb-sp-hints="1"] .Layout_schinese [data-kb-keycap="1"][data-kb-sp-init] {
  position: relative !important;
}
[data-kb-sp-hints="1"][data-kb-styled="1"] .Layout_schinese [data-kb-keycap="1"][data-kb-sp-sub] [data-kb-key-label="1"] {
  transform: translateY(-3.5px) !important;
}
[data-kb-sp-hints="1"][data-kb-styled="1"][data-kb-sp-compact="1"] .Layout_schinese [data-kb-keycap="1"][data-kb-sp-init] [data-kb-key-label="1"] {
  transform: translate(-3.5px, -3.5px) !important;
}
[data-kb-sp-hints="1"] .Layout_schinese [data-kb-keycap="1"][data-kb-sp-init]::before {
  content: attr(data-kb-sp-init);
  position: absolute;
  top: 2px;
  right: 3px;
  font-size: var(--kb-sp-init-font-size, 8.2px);
  line-height: 1;
  font-weight: 750;
  letter-spacing: -0.02em;
  color: color-mix(in srgb, currentColor 52%, #38bdf8);
  opacity: 0.94;
  pointer-events: none;
  white-space: nowrap;
}
[data-kb-sp-hints="1"][data-kb-styled="1"] .Layout_schinese [data-kb-keycap="1"][data-kb-sp-init]::before {
  color: color-mix(in srgb, var(--kb-accent-color, #62d9f5) 84%, currentColor);
}
[data-kb-sp-hints="1"][data-kb-sp-compact="1"] .Layout_schinese [data-kb-keycap="1"][data-kb-sp-init]::before {
  top: 1.5px;
  right: 2px;
}
[data-kb-sp-hints="1"] .Layout_schinese [data-kb-keycap="1"][data-kb-sp-sub]::after {
  content: attr(data-kb-sp-sub);
  position: absolute;
  left: 1px;
  right: 1px;
  bottom: 3px;
  text-align: center;
  font-size: var(--kb-sp-sub-font-size, 9.2px);
  line-height: 1;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: currentColor;
  opacity: 0.68;
  pointer-events: none;
  white-space: nowrap;
  overflow: hidden;
}
[data-kb-sp-hints="1"][data-kb-styled="1"] .Layout_schinese [data-kb-keycap="1"][data-kb-sp-sub]::after {
  bottom: 2px;
  opacity: 0.74;
}
[data-kb-sp-hints="1"][data-kb-sp-compact="1"] .Layout_schinese [data-kb-keycap="1"][data-kb-sp-sub]::after {
  bottom: 1.5px;
  letter-spacing: -0.03em;
}
[data-kb-cursor-scrub="1"] [data-kb-key-label="1"],
[data-kb-cursor-scrub="1"] [data-kb-key-sub="1"],
[data-kb-cursor-scrub="1"] [data-kb-key-svg="1"],
[data-kb-cursor-scrub="1"] [data-kb-arrow-span="1"],
[data-kb-cursor-scrub="1"] [data-kb-keycap="1"][data-kb-sp-init]::before,
[data-kb-cursor-scrub="1"] [data-kb-keycap="1"][data-kb-sp-sub]::after,
[data-kb-cursor-scrub="1"] [data-kb-keycap="1"][data-kb-mod-icon]::after {
  opacity: 0.18 !important;
  transition: opacity 110ms ease !important;
}
[data-kb-cursor-scrub="1"] [data-key=" "]::after {
  content: "◀   ●   ▶";
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  color: var(--kb-accent-color, #62d9f5);
  pointer-events: none;
}
`;
  }

