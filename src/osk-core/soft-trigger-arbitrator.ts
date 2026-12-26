import {
  asRecord,
  BUTTON_LPAD_CLICK,
  BUTTON_RPAD_CLICK,
  BUTTON_TRIGGER_LEFT,
  BUTTON_TRIGGER_RIGHT,
  DEFAULT_LPAD_TOUCH,
  DEFAULT_RPAD_TOUCH,
  normalizePadButtonArgs,
  unregisterSubscription,
  type PadButtonCallbackArg,
  type Subscription,
  type TrackpadInput,
} from "./fiber-probe.ts";
import { installSafeCallbackInterceptor, type SafeInterceptorHandle } from "./safety-contract.ts";

export type SoftTriggerSide = "left" | "right";

export interface SoftTriggerArbitratorOptions {
  isEnabled: () => boolean;
  isPadTouched?: (side: SoftTriggerSide) => boolean;
  onBeforePhysicalButtonDown?: (btn: number, src?: number, ctrl?: number, rep?: boolean) => void;
  onSyntheticTriggerEdge?: (btnCode: number, isDown: boolean, side: SoftTriggerSide) => void;
  preTouchWindowMs?: number;
}

/**
 * Single-layer idempotent L2/R2 half-pull & physical-click arbitrator (uses `installSafeCallbackInterceptor`
 * so `m_ButtonDownCallbacks` and `m_ButtonUpCallbacks` never exceed wrapper depth 1 and never clobber 3P plugins).
 */
export class SoftTriggerArbitrator {
  private readonly opts: SoftTriggerArbitratorOptions;
  private readonly btnDownList?: Record<string, any>;
  private readonly btnUpList?: Record<string, any>;
  private downInterceptor?: SafeInterceptorHandle;
  private upInterceptor?: SafeInterceptorHandle;
  private origDownRef?: (...args: any[]) => any;
  private origUpRef?: (...args: any[]) => any;
  private analogSub?: Subscription;
  private readonly touching: Record<SoftTriggerSide, boolean> = { left: false, right: false };
  private readonly touchTimers: { left?: ReturnType<typeof setTimeout>; right?: ReturnType<typeof setTimeout> } = {};
  private readonly softDown: Record<SoftTriggerSide, boolean> = { left: false, right: false };
  private readonly softDownAt: Record<SoftTriggerSide, number> = { left: 0, right: 0 };
  private readonly nativeDown: Record<SoftTriggerSide, boolean> = { left: false, right: false };
  private readonly logicalDown: Record<SoftTriggerSide, boolean> = { left: false, right: false };
  private lastCtrlIdx = 0;
  private inSyntheticDispatch = false;
  private detached = false;

  constructor(tpInput: Record<string, any>, opts: SoftTriggerArbitratorOptions) {
    this.opts = opts;
    const downList = asRecord(tpInput?.m_ButtonDownCallbacks);
    const upList = asRecord(tpInput?.m_ButtonUpCallbacks);
    this.btnDownList = downList;
    this.btnUpList = upList;

    if (downList && typeof downList.Dispatch === "function") {
      this.downInterceptor = installSafeCallbackInterceptor(downList, (origDown, args) => {
        this.origDownRef = origDown;
        const [btn, src, ctrl, rep] = args as [number, number | undefined, number | undefined, boolean | undefined];
        if (typeof ctrl === "number" && ctrl >= 0) this.lastCtrlIdx = ctrl;
        if (btn === DEFAULT_LPAD_TOUCH) this.touching.left = true;
        else if (btn === DEFAULT_RPAD_TOUCH) this.touching.right = true;

        if (!this.inSyntheticDispatch) {
          this.opts.onBeforePhysicalButtonDown?.(btn, src, ctrl, rep);
          if (btn === BUTTON_TRIGGER_LEFT || btn === BUTTON_TRIGGER_RIGHT) {
            const side: SoftTriggerSide = btn === BUTTON_TRIGGER_LEFT ? "left" : "right";
            if (!rep) {
              this.nativeDown[side] = true;
              if (this.logicalDown[side]) {
                return;
              }
              this.logicalDown[side] = true;
            }
          }
        }
        return origDown.apply(downList, args);
      });
    }

    if (upList && typeof upList.Dispatch === "function") {
      this.upInterceptor = installSafeCallbackInterceptor(upList, (origUp, args) => {
        this.origUpRef = origUp;
        const [btn, , ctrl] = args as [number, number | undefined, number | undefined];
        if (typeof ctrl === "number" && ctrl >= 0) this.lastCtrlIdx = ctrl;
        if (btn === DEFAULT_LPAD_TOUCH) {
          this.touching.left = false;
          this.clearTouchTimer("left");
        } else if (btn === DEFAULT_RPAD_TOUCH) {
          this.touching.right = false;
          this.clearTouchTimer("right");
        }

        if (!this.inSyntheticDispatch && (btn === BUTTON_TRIGGER_LEFT || btn === BUTTON_TRIGGER_RIGHT)) {
          const side: SoftTriggerSide = btn === BUTTON_TRIGGER_LEFT ? "left" : "right";
          this.nativeDown[side] = false;
          if (this.softDown[side] && this.logicalDown[side] && this.opts.isEnabled()) {
            return;
          }
          if (!this.logicalDown[side]) {
            return;
          }
          this.logicalDown[side] = false;
        }
        return origUp.apply(upList, args);
      });
    }

    if (typeof tpInput?.RegisterForAnalog === "function") {
      this.analogSub = tpInput.RegisterForAnalog((pad: number, ctrl: number) => {
        if (this.detached) return;
        const side: SoftTriggerSide | undefined =
          pad === DEFAULT_LPAD_TOUCH ? "left" : pad === DEFAULT_RPAD_TOUCH ? "right" : undefined;
        if (!side) return;
        if (typeof ctrl === "number" && ctrl >= 0) this.lastCtrlIdx = ctrl;
        this.touching[side] = true;
        this.armTouchTimer(side);

        if (
          this.softDown[side] &&
          !this.logicalDown[side] &&
          this.opts.isEnabled() &&
          Date.now() - this.softDownAt[side] <= (this.opts.preTouchWindowMs ?? 280)
        ) {
          this.engageSoftDown(side);
        }
      });
    }
  }

  private clearTouchTimer(side: SoftTriggerSide): void {
    const t = this.touchTimers[side];
    if (t !== undefined) {
      clearTimeout(t);
      delete this.touchTimers[side];
    }
  }

  private armTouchTimer(side: SoftTriggerSide): void {
    this.clearTouchTimer(side);
    this.touchTimers[side] = setTimeout(() => {
      delete this.touchTimers[side];
      if (!this.opts.isPadTouched?.(side)) {
        this.touching[side] = false;
      }
    }, 130);
  }

  private isPadActiveNow(side: SoftTriggerSide): boolean {
    return Boolean(this.touching[side] || this.opts.isPadTouched?.(side));
  }

  private engageSoftDown(side: SoftTriggerSide): void {
    if (this.detached || this.logicalDown[side]) return;
    this.logicalDown[side] = true;
    const btnCode = side === "left" ? BUTTON_TRIGGER_LEFT : BUTTON_TRIGGER_RIGHT;
    if (this.btnDownList && typeof this.btnDownList.Dispatch === "function") {
      this.inSyntheticDispatch = true;
      try {
        const fn = this.origDownRef ?? this.btnDownList.Dispatch;
        fn.call(this.btnDownList, btnCode, 1, this.lastCtrlIdx, false);
      } finally {
        this.inSyntheticDispatch = false;
      }
    }
    this.opts.onSyntheticTriggerEdge?.(btnCode, true, side);
  }

  private releaseSoftUp(side: SoftTriggerSide): void {
    if (this.detached || !this.logicalDown[side]) return;
    this.logicalDown[side] = false;
    const btnCode = side === "left" ? BUTTON_TRIGGER_LEFT : BUTTON_TRIGGER_RIGHT;
    if (this.btnUpList && typeof this.btnUpList.Dispatch === "function") {
      this.inSyntheticDispatch = true;
      try {
        const fn = this.origUpRef ?? this.btnUpList.Dispatch;
        fn.call(this.btnUpList, btnCode, 1, this.lastCtrlIdx);
      } finally {
        this.inSyntheticDispatch = false;
      }
    }
    this.opts.onSyntheticTriggerEdge?.(btnCode, false, side);
  }

  handleSoftTrigger(side: SoftTriggerSide, isDown: boolean, nowMs = Date.now()): void {
    if (this.detached) return;
    if (isDown) {
      this.softDown[side] = true;
      this.softDownAt[side] = nowMs;
      if (!this.logicalDown[side] && this.opts.isEnabled() && this.isPadActiveNow(side)) {
        this.engageSoftDown(side);
      }
    } else {
      this.softDown[side] = false;
      this.nativeDown[side] = false;
      if (this.logicalDown[side]) {
        this.releaseSoftUp(side);
      }
    }
  }

  releaseAllHeld(): void {
    for (const side of ["left", "right"] as const) {
      this.softDown[side] = false;
      this.nativeDown[side] = false;
      if (this.logicalDown[side]) {
        this.releaseSoftUp(side);
      }
    }
  }

  detach(): void {
    if (this.detached) return;
    this.releaseAllHeld();
    this.detached = true;
    this.clearTouchTimer("left");
    this.clearTouchTimer("right");
    try {
      this.analogSub?.Unregister?.();
      this.analogSub?.unregister?.();
    } catch {
      /* ignore */
    }
    this.analogSub = undefined;
    this.downInterceptor?.uninstall();
    this.upInterceptor?.uninstall();
    this.downInterceptor = undefined;
    this.upInterceptor = undefined;
  }
}

