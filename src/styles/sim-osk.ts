export const kbSimOskStyles = `/* Interactive Simulated Virtual Keyboard Preview Stage in Appearance Studio */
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


`;
