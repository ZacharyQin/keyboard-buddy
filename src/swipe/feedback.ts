import type { Hand, TracePoint } from "./decoder";

export interface FeedbackRect { x: number; y: number; width: number; height: number }
export interface FeedbackKey { element: HTMLElement; rect: FeedbackRect }
interface Point { x: number; y: number }
interface TrailPoint extends Point { at: number }
interface Stroke { points: TrailPoint[]; down: boolean }
const HANDS: readonly Hand[] = ["touch", "left", "right"];
const COLORS: Record<Hand, string> = { touch: "#62d9f5", left: "#7bdcc5", right: "#c2a5ff" };
const TAIL_MS = 320;
const KEY_MS = 100;
const MAX_POINTS = 128;
const SVG = "http://www.w3.org/2000/svg";
const finite = (point: Point) => Number.isFinite(point.x) && Number.isFinite(point.y);
const coordinate = (value: number) => Number(value.toFixed(2));

export function smoothPath(points: readonly Point[]): string {
  if (!points.length || points.some(point => !finite(point))) return "";
  const pair = (point: Point) => `${coordinate(point.x)} ${coordinate(point.y)}`;
  let path = `M ${pair(points[0])}`;
  for (let index = 1; index < points.length - 1; index++) {
    const a = points[index], b = points[index + 1];
    path += ` Q ${pair(a)} ${pair({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })}`;
  }
  if (points.length > 1) path += ` L ${pair(points[points.length - 1])}`;
  return path;
}

export function crossesKey(a: Point, b: Point, rect: FeedbackRect): boolean {
  if (!finite(a) || !finite(b) || !Number.isFinite(rect.x) || !Number.isFinite(rect.y) || rect.width <= 0 || rect.height <= 0) return false;
  let first = 0, last = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - rect.x], [dx, rect.x + rect.width - a.x], [-dy, a.y - rect.y], [dy, rect.y + rect.height - a.y]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const ratio = q / p;
    if (p < 0) first = Math.max(first, ratio); else last = Math.min(last, ratio);
    if (first > last) return false;
  }
  return true;
}

export interface CaptureFeedback { point(hand: Hand, point: TracePoint): void; release(hand: Hand): void; finish(status: "completed" | "canceled"): void }

/** Visual-only curve and key highlight layer. */
export class KeyboardFeedback implements CaptureFeedback {
  private readonly view: Window;
  private readonly id = `kb-swipe-${Math.random().toString(36).slice(2)}`;
  private readonly style: HTMLStyleElement;
  private readonly svg: SVGSVGElement;
  private readonly bounds: FeedbackRect;
  private readonly strokes = new Map<Hand, Stroke>();
  private readonly current = new Map<Hand, HTMLElement>();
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
  constructor(root: HTMLElement, keys: readonly FeedbackKey[], valid: () => boolean) {
    this.root = root; this.keys = keys; this.valid = valid;
    const document = root.ownerDocument;
    if (!document.defaultView) throw new Error("native keyboard document unavailable");
    this.view = document.defaultView;
    const rect = root.getBoundingClientRect();
    this.bounds = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    this.style = document.createElement("style");
    this.style.textContent = `[data-kb-swipe-key="${this.id}"]{background-color:rgba(98,217,245,.72)!important;box-shadow:inset 0 0 0 2px rgba(194,236,255,.9),inset 0 -3px 0 rgba(0,0,0,.24)!important;filter:brightness(1.2)!important;transform:translateY(2px) scale(.96)!important;transform-origin:center!important}`;
    this.svg = document.createElementNS(SVG, "svg");
    this.svg.setAttribute("data-kb-swipe-trail", this.id);
    this.svg.setAttribute("aria-hidden", "true");
    this.svg.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);
    this.svg.style.cssText = `position:fixed;left:${rect.x}px;top:${rect.y}px;width:${rect.width}px;height:${rect.height}px;pointer-events:none;overflow:hidden;z-index:2147483646`;
    for (const hand of HANDS) {
      const paths: SVGPathElement[] = [];
      for (let layer = 0; layer < 3; layer++) {
        const path = document.createElementNS(SVG, "path");
        path.setAttribute("fill", "none"); path.setAttribute("stroke", COLORS[hand]); path.setAttribute("stroke-width", String(2 + layer * 1.5));
        path.setAttribute("stroke-linecap", "round"); path.setAttribute("stroke-linejoin", "round"); this.svg.append(path); paths.push(path);
      }
      this.paths.set(hand, paths);
      const head = document.createElementNS(SVG, "circle"); head.setAttribute("fill", COLORS[hand]); head.setAttribute("r", "4"); head.setAttribute("opacity", "0"); this.svg.append(head); this.heads.set(hand, head);
      this.strokes.set(hand, { points: [], down: false });
    }
    document.head.append(this.style); document.body.append(this.svg);
    document.addEventListener("visibilitychange", this.onVisibility); this.view.addEventListener("blur", this.onBlur);
  }

  private alive(): boolean {
    if (this.disposed) return false;
    try {
      if (this.root.isConnected && this.valid() && this.root.ownerDocument.visibilityState !== "hidden") return true;
    } catch { /* cleanup below */ }
    this.dispose(); return false;
  }
  point(hand: Hand, point: TracePoint): void {
    if (this.ended || !point.mapped || !finite(point) || !this.alive()) return;
    const stroke = this.strokes.get(hand); if (!stroke) return;
    const now = performance.now(); stroke.down = true; stroke.points.push({ x: point.x, y: point.y, at: now });
    if (stroke.points.length > MAX_POINTS) stroke.points.splice(0, stroke.points.length - MAX_POINTS);
    this.paintKey(point.x, point.y, now); this.draw(hand); this.schedule();
  }
  release(hand: Hand): void { const stroke = this.strokes.get(hand); if (!stroke) return; stroke.down = false; this.draw(hand); this.schedule(); }
  finish(status: "completed" | "canceled"): void { if (this.ended) return; this.ended = true; for (const hand of HANDS) this.release(hand); if (status === "canceled") this.dispose(); else this.schedule(); }
  private paintKey(x: number, y: number, now: number): void {
    for (const key of this.keys) {
      if (x < key.rect.x || x > key.rect.x + key.rect.width || y < key.rect.y || y > key.rect.y + key.rect.height) continue;
      this.current.set("touch", key.element); key.element.setAttribute("data-kb-swipe-key", this.id); this.hits.set(key.element, now + KEY_MS); this.painted.add(key.element);
    }
  }
  private draw(hand: Hand): void {
    const points = this.strokes.get(hand)?.points || [], path = smoothPath(points);
    for (const node of this.paths.get(hand) || []) node.setAttribute("d", path);
    const head = this.heads.get(hand); const last = points[points.length - 1];
    if (head && last) { head.setAttribute("cx", String(last.x - this.bounds.x)); head.setAttribute("cy", String(last.y - this.bounds.y)); head.setAttribute("opacity", "1"); }
  }
  private schedule(): void { if (this.frame === undefined) this.frame = this.view.requestAnimationFrame(() => { this.frame = undefined; this.tick(); }); }
  private tick(): void {
    if (this.disposed) return;
    const now = performance.now();
    for (const [element, until] of this.hits) if (until <= now) { element.removeAttribute("data-kb-swipe-key"); this.hits.delete(element); this.painted.delete(element); }
    for (const hand of HANDS) { const stroke = this.strokes.get(hand)!; stroke.points = stroke.points.filter(point => point.at + TAIL_MS > now); this.draw(hand); }
    if (this.ended && !this.hits.size && HANDS.every(hand => !this.strokes.get(hand)!.points.length)) { this.dispose(); return; }
    this.schedule();
  }
  private clearSoon(): void { this.schedule(); }
  private onVisibility = (): void => { if (this.root.ownerDocument.visibilityState === "hidden") this.dispose(); };
  private onBlur = (): void => this.dispose();
  dispose(): void {
    if (this.disposed) return; this.disposed = true; if (this.frame !== undefined) this.view.cancelAnimationFrame(this.frame);
    this.view.removeEventListener("blur", this.onBlur); this.root.ownerDocument.removeEventListener("visibilitychange", this.onVisibility);
    for (const element of this.painted) element.removeAttribute("data-kb-swipe-key"); this.painted.clear(); this.style.remove(); this.svg.remove();
  }
}
