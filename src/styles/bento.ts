export const kbBentoStyles = `/* Bento Sub-Tiles (Repos, Phrases, Bundles, Licenses, Typing Lab Candidate Keycaps) */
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


`;
