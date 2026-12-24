export type Hand = "touch" | "left" | "right";

export interface TracePoint {
  time: number;
  x: number;
  y: number;
  seg?: number;
  mapped?: boolean;
  contact?: number;
  controller?: number;
  rawX?: number;
  rawY?: number;
}

export interface FeedbackRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FeedbackKey {
  element: HTMLElement;
  rect: FeedbackRect;
}

interface Point {
  x: number;
  y: number;
  seg?: number;
}

interface TrailPoint extends Point {
  at: number;
}

interface Stroke {
  points: TrailPoint[];
  down: boolean;
}

const HANDS: readonly Hand[] = ["touch", "left", "right"];
const COLORS: Record<Hand, string> = { touch: "#62d9f5", left: "#7bdcc5", right: "#c2a5ff" };
export const TAIL_MS = 320;
export const KEY_MS = 100;
const MAX_POINTS = 128;
const SVG = "http://www.w3.org/2000/svg";

const finite = (point: Point) => Number.isFinite(point.x) && Number.isFinite(point.y);
const coordinate = (value: number) => Number(value.toFixed(2));

function parseHexRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || "").trim());
  if (!m) return [98, 217, 245];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function smoothContiguousRun(points: readonly Point[]): string {
  if (!points.length) return "";
  const pair = (point: Point) => `${coordinate(point.x)} ${coordinate(point.y)}`;
  let path = `M ${pair(points[0])}`;
  for (let index = 1; index < points.length - 1; index++) {
    const a = points[index], b = points[index + 1];
    path += ` Q ${pair(a)} ${pair({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })}`;
  }
  if (points.length > 1) path += ` L ${pair(points[points.length - 1])}`;
  return path;
}

export function smoothPath(points: readonly Point[]): string {
  if (!points.length || points.some(point => !finite(point))) return "";
  const runs: Point[][] = [];
  for (const pt of points) {
    const lastRun = runs[runs.length - 1];
    if (!lastRun || (pt.seg !== undefined && lastRun[0].seg !== undefined && pt.seg !== lastRun[0].seg)) {
      runs.push([pt]);
    } else {
      lastRun.push(pt);
    }
  }
  return runs.map(smoothContiguousRun).filter(Boolean).join(" ");
}

export function crossesKey(a: Point, b: Point, rect: FeedbackRect): boolean {
  if (!finite(a) || !finite(b) || !Number.isFinite(rect.x) || !Number.isFinite(rect.y) || rect.width <= 0 || rect.height <= 0) return false;
  let first = 0, last = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - rect.x], [dx, rect.x + rect.width - a.x], [-dy, a.y - rect.y], [dy, rect.y + rect.height - a.y]]) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const ratio = q / p;
    if (p < 0) first = Math.max(first, ratio);
    else last = Math.min(last, ratio);
    if (first > last) return false;
  }
  return true;
}

export interface CaptureFeedback {
  point(hand: Hand, point: TracePoint): void;
  release(hand: Hand): void;
  finish(status: "completed" | "canceled"): void;
}

/** Visual-only 60fps curve and key highlight layer aligned in getBoundingClientRect() space. */
export class KeyboardFeedback implements CaptureFeedback {
  private readonly view: Window;
  private readonly id = `kb-swipe-${Math.random().toString(36).slice(2)}`;
  private readonly style: HTMLStyleElement;
  private readonly svg: SVGSVGElement;
  private readonly strokes = new Map<Hand, Stroke>();
  private readonly hits = new Map<HTMLElement, number>();
  private readonly painted = new Set<HTMLElement>();
  private readonly paths = new Map<Hand, SVGPathElement[]>();
  private readonly heads = new Map<Hand, SVGCircleElement>();
  private frame: number | undefined;
  private ended = false;
  private disposed = false;

  readonly root: HTMLElement;
  private readonly keys: readonly FeedbackKey[];
  private readonly valid: () => boolean;

  constructor(
    root: HTMLElement,
    keys: readonly FeedbackKey[],
    valid: () => boolean,
    rectToViewportScale = 1,
    strokeScale = 1,
  ) {
    this.root = root;
    this.keys = keys;
    this.valid = valid;
    const document = root.ownerDocument;
    if (!document.defaultView) throw new Error("native keyboard document unavailable");
    this.view = document.defaultView;
    const targetPanel = (typeof root.querySelector === "function" ? root.querySelector<HTMLElement>('[data-kb-osk-panel="1"]') : null) || root;
    const rect = targetPanel.getBoundingClientRect();
    const scale = Number.isFinite(rectToViewportScale) && rectToViewportScale > 0 ? rectToViewportScale : 1;
    const sScale = Number.isFinite(strokeScale) && strokeScale > 0 ? strokeScale : 1;

    const customColors: Record<Hand, string> = {
      touch: root.style?.getPropertyValue?.("--kb-trail-touch")?.trim() || COLORS.touch,
      left: root.style?.getPropertyValue?.("--kb-trail-left")?.trim() || COLORS.left,
      right: root.style?.getPropertyValue?.("--kb-trail-right")?.trim() || COLORS.right,
    };
    const [tr, tg, tb] = parseHexRgb(customColors.touch || COLORS.touch);

    this.style = document.createElement("style");
    this.style.textContent =
      `[data-kb-swipe-key="${this.id}"]{` +
      `background-color:rgba(${tr},${tg},${tb},.72)!important;` +
      `box-shadow:inset 0 0 0 2px rgba(255,255,255,.78),inset 0 -3px 0 rgba(0,0,0,.24)!important;` +
      `filter:brightness(1.18)!important;` +
      `transform:translateY(2px) scale(.96)!important;` +
      `transform-origin:center!important}`;

    this.svg = document.createElementNS(SVG, "svg");
    this.svg.setAttribute("data-kb-swipe-trail", this.id);
    this.svg.setAttribute("aria-hidden", "true");
    this.svg.setAttribute("viewBox", `${rect.x} ${rect.y} ${rect.width} ${rect.height}`);
    let radiusCss = "";
    try {
      const br = this.view.getComputedStyle(targetPanel)?.borderRadius;
      if (br && br !== "0px") radiusCss = `border-radius:${br};`;
    } catch {
      /* ignore */
    }
    this.svg.style.cssText = `position:fixed;left:${rect.x * scale}px;top:${rect.y * scale}px;width:${rect.width * scale}px;height:${rect.height * scale}px;${radiusCss}pointer-events:none;overflow:hidden;z-index:2147483646`;

    for (const hand of HANDS) {
      const strokeColor = customColors[hand] || COLORS[hand];
      const paths: SVGPathElement[] = [];
      for (let layer = 0; layer < 3; layer++) {
        const path = document.createElementNS(SVG, "path");
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", strokeColor);
        path.setAttribute("stroke-width", String(Number(((2 + layer * 1.5) * sScale).toFixed(2))));
        path.setAttribute("stroke-opacity", String(layer === 0 ? 0.92 : layer === 1 ? 0.45 : 0.2));
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        this.svg.append(path);
        paths.push(path);
      }
      this.paths.set(hand, paths);
      const head = document.createElementNS(SVG, "circle");
      head.setAttribute("fill", strokeColor);
      head.setAttribute("r", String(Number((4.5 * sScale).toFixed(2))));
      head.setAttribute("opacity", "0");
      this.svg.append(head);
      this.heads.set(hand, head);
      this.strokes.set(hand, { points: [], down: false });
    }
    document.head.append(this.style);
    document.body.append(this.svg);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.view.addEventListener("blur", this.onBlur);
  }

  private alive(): boolean {
    if (this.disposed) return false;
    try {
      if (this.root.isConnected && this.valid() && this.root.ownerDocument.visibilityState !== "hidden") return true;
    } catch {
      /* cleanup below */
    }
    this.dispose();
    return false;
  }

  point(hand: Hand, point: TracePoint): void {
    if (this.ended || point.mapped === false || !finite(point) || !this.alive()) return;
    const stroke = this.strokes.get(hand);
    if (!stroke) return;
    const now = performance.now();
    const prev = stroke.points[stroke.points.length - 1];
    const sameSeg = prev && (point.seg === undefined || prev.seg === undefined || point.seg === prev.seg);
    stroke.down = true;
    stroke.points.push({ x: point.x, y: point.y, seg: point.seg, at: now });
    if (stroke.points.length > MAX_POINTS) stroke.points.splice(0, stroke.points.length - MAX_POINTS);
    this.paintKey(sameSeg ? prev : undefined, point, now);
    this.draw(hand);
    this.schedule();
  }

  release(hand: Hand): void {
    const stroke = this.strokes.get(hand);
    if (!stroke) return;
    stroke.down = false;
    this.draw(hand);
    this.schedule();
  }

  finish(status: "completed" | "canceled"): void {
    if (this.ended) return;
    this.ended = true;
    for (const hand of HANDS) this.release(hand);
    if (status === "canceled") this.dispose();
    else this.schedule();
  }

  private paintKey(prev: Point | undefined, curr: Point, now: number): void {
    for (const key of this.keys) {
      const hit = prev
        ? crossesKey(prev, curr, key.rect)
        : curr.x >= key.rect.x && curr.x <= key.rect.x + key.rect.width && curr.y >= key.rect.y && curr.y <= key.rect.y + key.rect.height;
      if (!hit) continue;
      const firstChild = key.element.firstElementChild as HTMLElement | null;
      const face =
        firstChild && firstChild.tagName === "DIV" && !firstChild.hasAttribute("parent-row")
          ? firstChild
          : key.element;
      face.setAttribute("data-kb-swipe-key", this.id);
      this.hits.set(face, now + KEY_MS);
      this.painted.add(face);
    }
  }

  private draw(hand: Hand): void {
    const stroke = this.strokes.get(hand);
    const points = stroke?.points || [];
    const path = smoothPath(points);
    for (const node of this.paths.get(hand) || []) node.setAttribute("d", path);
    const head = this.heads.get(hand);
    const last = points[points.length - 1];
    if (head) {
      if (last && stroke?.down) {
        head.setAttribute("cx", String(coordinate(last.x)));
        head.setAttribute("cy", String(coordinate(last.y)));
        head.setAttribute("opacity", "1");
      } else {
        head.setAttribute("opacity", "0");
      }
    }
  }

  private schedule(): void {
    if (this.frame === undefined) {
      this.frame = this.view.requestAnimationFrame(() => {
        this.frame = undefined;
        this.tick();
      });
    }
  }

  private tick(): void {
    if (this.disposed) return;
    const now = performance.now();
    for (const [element, until] of this.hits) {
      if (until <= now) {
        element.removeAttribute("data-kb-swipe-key");
        this.hits.delete(element);
        this.painted.delete(element);
      }
    }
    for (const hand of HANDS) {
      const stroke = this.strokes.get(hand)!;
      stroke.points = stroke.points.filter(point => point.at + TAIL_MS > now);
      this.draw(hand);
    }
    if (this.ended && !this.hits.size && HANDS.every(hand => !this.strokes.get(hand)!.points.length)) {
      this.dispose();
      return;
    }
    this.schedule();
  }

  private onVisibility = (): void => {
    if (this.root.ownerDocument.visibilityState === "hidden") this.dispose();
  };

  private onBlur = (): void => this.dispose();

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.frame !== undefined) this.view.cancelAnimationFrame(this.frame);
    this.view.removeEventListener("blur", this.onBlur);
    this.root.ownerDocument.removeEventListener("visibilitychange", this.onVisibility);
    for (const element of this.painted) element.removeAttribute("data-kb-swipe-key");
    this.painted.clear();
    this.style.remove();
    this.svg.remove();
  }
}
