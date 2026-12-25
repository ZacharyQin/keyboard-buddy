export const kbStudioStyles = `/* Collapsible Left Navigation Rail */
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
