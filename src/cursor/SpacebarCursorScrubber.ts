import { applyClampedDomCursorStep, isEditableTextTarget, resolveFocusedEditableElement } from "../osk-core/index.ts";

export { applyClampedDomCursorStep, isEditableTextTarget, resolveFocusedEditableElement };

export const SPACE_CURSOR_HOLD_MS = 230;
export const SPACE_CURSOR_EARLY_DRAG_PX = 12;

export class SpacebarCursorScrubber {
  private active = false;
  private latched = false;
  private startX = 0;
  private startY = 0;
  private lastX = 0;
  private lastAt = 0;
  private accumPx = 0;
  private lastDir: -1 | 0 | 1 = 0;
  private allowEarlyDrag = true;

  begin(x: number, y: number, nowMs: number, hasActiveImeCandidates = false): void {
    this.active = true;
    this.latched = false;
    this.startX = x;
    this.startY = y;
    this.lastX = x;
    this.lastAt = nowMs;
    this.accumPx = 0;
    this.lastDir = 0;
    this.allowEarlyDrag = !hasActiveImeCandidates;
  }

  isActive(): boolean {
    return this.active;
  }

  isLatched(): boolean {
    return this.latched;
  }

  latchByTimer(nowMs: number): boolean {
    if (!this.active || this.latched) return false;
    this.latched = true;
    this.lastAt = nowMs;
    this.accumPx = 0;
    return true;
  }

  move(x: number, y: number, nowMs: number): { newlyLatched: boolean; steps: number } {
    if (!this.active) return { newlyLatched: false, steps: 0 };

    let newlyLatched = false;
    if (!this.latched) {
      const totalDx = x - this.startX;
      const totalDy = y - this.startY;
      if (
        this.allowEarlyDrag &&
        Math.abs(totalDx) >= SPACE_CURSOR_EARLY_DRAG_PX &&
        Math.abs(totalDx) >= Math.abs(totalDy) * 1.15
      ) {
        this.latched = true;
        newlyLatched = true;
        this.lastX = x;
        this.lastAt = nowMs;
        this.lastDir = totalDx > 0 ? 1 : -1;
        this.accumPx = 0;
        return { newlyLatched: true, steps: this.lastDir };
      }
      if (nowMs - this.lastAt >= SPACE_CURSOR_HOLD_MS && Math.hypot(totalDx, totalDy) < SPACE_CURSOR_EARLY_DRAG_PX) {
        this.latched = true;
        newlyLatched = true;
        this.lastX = x;
        this.lastAt = nowMs;
        return { newlyLatched: true, steps: 0 };
      }
      return { newlyLatched: false, steps: 0 };
    }

    const dx = x - this.lastX;
    const dt = Math.max(1, nowMs - this.lastAt);
    this.lastX = x;
    this.lastAt = nowMs;

    if (Math.abs(dx) < 0.05) return { newlyLatched, steps: 0 };

    const dir: -1 | 1 = dx > 0 ? 1 : -1;
    if (this.lastDir !== 0 && dir !== this.lastDir) {
      if (Math.abs(this.accumPx + dx) < 3.5) {
        this.accumPx = 0;
        return { newlyLatched, steps: 0 };
      }
      this.accumPx = 0;
    }
    this.lastDir = dir;
    this.accumPx += dx;

    const speedPxPerSec = (Math.abs(dx) / dt) * 1000;
    const stepPx =
      speedPxPerSec >= 480
        ? 6.5
        : speedPxPerSec <= 120
          ? 14.0
          : 14.0 - ((speedPxPerSec - 120) / 360) * 7.5;

    const steps = Math.trunc(this.accumPx / stepPx);
    if (steps !== 0) {
      this.accumPx -= steps * stepPx;
    }
    return { newlyLatched, steps };
  }

  end(): { shouldTypeNativeSpace: boolean } {
    if (!this.active) return { shouldTypeNativeSpace: false };
    const shouldTypeNativeSpace = !this.latched;
    this.reset();
    return { shouldTypeNativeSpace };
  }

  reset(): void {
    this.active = false;
    this.latched = false;
    this.accumPx = 0;
    this.lastDir = 0;
  }
}
