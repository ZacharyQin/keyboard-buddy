import { asRecord, isEditableTextTarget, resolveFocusedEditableElement } from "../osk-core/index.ts";

export { isEditableTextTarget, resolveFocusedEditableElement };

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

export function applyClampedDomCursorStep(
  el: unknown,
  steps: number,
  shifted = false,
): "handled" | "unhandled" {
  if (!isEditableTextTarget(el)) return "unhandled";
  const rec = asRecord(el)!;
  const tag = String(rec.nodeName ?? rec.tagName ?? "").toUpperCase();

  if (tag === "INPUT" || tag === "TEXTAREA") {
    try {
      if (typeof rec.selectionStart === "number" && typeof rec.setSelectionRange === "function") {
        const val = typeof rec.value === "string" ? rec.value : "";
        const len = val.length;
        const start = Math.max(0, Math.min(len, rec.selectionStart));
        const end = Math.max(
          start,
          Math.min(len, typeof rec.selectionEnd === "number" ? rec.selectionEnd : start),
        );
        if (steps === 0) return "handled";

        if (!shifted) {
          const target =
            steps < 0
              ? start !== end
                ? Math.max(0, start + steps + 1)
                : Math.max(0, start + steps)
              : start !== end
                ? Math.min(len, end + steps - 1)
                : Math.min(len, end + steps);
          if (target !== start || target !== end) {
            rec.setSelectionRange(target, target, "none");
          }
          return "handled";
        }

        const dir = rec.selectionDirection === "backward" ? "backward" : "forward";
        const anchor = start === end ? start : dir === "backward" ? end : start;
        const active = start === end ? end : dir === "backward" ? start : end;
        const nextActive = Math.max(0, Math.min(len, active + steps));
        const nextStart = Math.min(anchor, nextActive);
        const nextEnd = Math.max(anchor, nextActive);
        const nextDir = nextActive < anchor ? "backward" : nextActive > anchor ? "forward" : "none";
        if (nextStart !== start || nextEnd !== end || nextDir !== rec.selectionDirection) {
          rec.setSelectionRange(nextStart, nextEnd, nextDir);
        }
        return "handled";
      }
    } catch {
      /* fall through to Selection.modify */
    }
  }

  try {
    const sel = asRecord(asRecord(rec.ownerDocument)?.defaultView)?.getSelection?.();
    if (sel && typeof sel.modify === "function") {
      const count = Math.min(16, Math.abs(steps));
      const alter = shifted ? "extend" : "move";
      const direction = steps < 0 ? "backward" : "forward";
      for (let i = 0; i < count; i++) {
        sel.modify(alter, direction, "character");
      }
      return "handled";
    }
  } catch {
    /* fall through */
  }

  return "unhandled";
}
