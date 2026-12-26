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

interface ResolvedFeedbackKey {
  face: HTMLElement;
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
  wasDrawnNonEmpty: boolean;
}

const HANDS: readonly Hand[] = ["touch", "left", "right"];
const COLORS: Record<Hand, string> = { touch: "#62d9f5", left: "#7bdcc5", right: "#c2a5ff" };
export const TAIL_MS = 320;
export const KEY_MS = 100;
const MAX_POINTS = 96;
const SVG = "http://www.w3.org/2000/svg";
const SHARED_STYLE_ATTR = "data-kb-swipe-shared-style";

const finite = (point: Point) => Number.isFinite(point.x) && Number.isFinite(point.y);
const coordinate = (value: number) => Number(value.toFixed(1));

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

interface PooledSvgEntry {
  svg: SVGSVGElement;
  paths: Map<Hand, SVGPathElement[]>;
  heads: Map<Hand, SVGCircleElement>;
  owner?: KeyboardFeedback;
  lastBoxKey: string;
  lastStrokeScale: number;
  lastColors: Record<Hand, string>;
}

const pooledSvgs = new Map<Document, PooledSvgEntry>();
const mountedStyles = new Set<HTMLStyleElement>();

function ensureSharedSwipeStyle(doc: Document): void {
  if (!doc.head) return;
  const existing = doc.head.querySelector<HTMLStyleElement>(`style[${SHARED_STYLE_ATTR}="1"]`);
  if (existing) {
    mountedStyles.add(existing);
    return;
  }
  const style = doc.createElement("style");
  style.setAttribute(SHARED_STYLE_ATTR, "1");
  style.setAttribute("data-kb-injected", "1");
  style.textContent =
    `[data-kb-swipe-key="1"]{` +
    `background-color:var(--kb-swipe-key-bg,rgba(98,217,245,.64))!important;` +
    `box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.82)!important;` +
    `transition:none!important}`;
  doc.head.append(style);
  mountedStyles.add(style);
}

function acquirePooledSvg(doc: Document): PooledSvgEntry {
  const existing = pooledSvgs.get(doc);
  if (existing && existing.svg.isConnected) {
    return existing;
  }
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("data-kb-swipe-trail", "pooled");
  svg.setAttribute("data-kb-injected", "1");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText =
    "position:fixed;left:0px;top:0px;width:0px;height:0px;opacity:0;pointer-events:none;overflow:hidden;contain:strict;z-index:2147483646";

  const paths = new Map<Hand, SVGPathElement[]>();
  const heads = new Map<Hand, SVGCircleElement>();
  const specs: Array<[number, number]> = [
    [4.4, 0.28],
    [2.1, 0.92],
  ];
  for (const hand of HANDS) {
    const color = COLORS[hand];
    const handPaths: SVGPathElement[] = [];
    for (const [w, op] of specs) {
      const path = doc.createElementNS(SVG, "path");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", color);
      path.setAttribute("stroke-width", String(w));
      path.setAttribute("stroke-opacity", String(op));
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      svg.append(path);
      handPaths.push(path);
    }
    paths.set(hand, handPaths);
    const head = doc.createElementNS(SVG, "circle");
    head.setAttribute("fill", color);
    head.setAttribute("r", "4.2");
    head.setAttribute("opacity", "0");
    svg.append(head);
    heads.set(hand, head);
  }

  doc.body?.append(svg);
  const entry: PooledSvgEntry = {
    svg,
    paths,
    heads,
    lastBoxKey: "",
    lastStrokeScale: 1,
    lastColors: { ...COLORS },
  };
  pooledSvgs.set(doc, entry);
  return entry;
}

export function cleanupSharedSwipeFeedback(): void {
  for (const entry of pooledSvgs.values()) {
    entry.owner?.dispose();
    entry.svg.remove();
  }
  pooledSvgs.clear();
  for (const style of mountedStyles) {
    style.remove();
  }
  mountedStyles.clear();
}

/**
 * Zero-DOM-Churn 60fps requestAnimationFrame-coalesced swipe curve & key highlight layer.
 * - Reuses a single persistent `<style>` and `<svg>` per Document so starting/ending swipes causes
 *   ZERO `document.head` StyleEngine invalidations and ZERO `document.body` MutationObserver storms.
 */
export class KeyboardFeedback implements CaptureFeedback {
  private readonly view: Window;
  private readonly pool: PooledSvgEntry;
  private readonly strokes = new Map<Hand, Stroke>();
  private readonly dirtyHands = new Set<Hand>();
  private readonly hits = new Map<HTMLElement, number>();
  private readonly painted = new Set<HTMLElement>();
  private readonly resolvedKeys: readonly ResolvedFeedbackKey[];
  private frame: number | undefined;
  private ended = false;
  private disposed = false;

  readonly root: HTMLElement;
  private readonly valid: () => boolean;

  constructor(
    root: HTMLElement,
    keys: readonly FeedbackKey[],
    valid: () => boolean,
    rectToViewportScale = 1,
    strokeScale = 1,
  ) {
    this.root = root;
    this.valid = valid;
    this.resolvedKeys = keys.map(k => {
      let face: HTMLElement = k.element;
      for (const rawCh of Array.from(k.element.children || [])) {
        const ch = rawCh as HTMLElement;
        if (
          ch.tagName === "DIV" &&
          !ch.hasAttribute("parent-row") &&
          ch.getAttribute("data-kb-ext-row") !== "1" &&
          !(typeof ch.querySelector === "function" && ch.querySelector("[parent-row]"))
        ) {
          face = ch;
        }
      }
      return { face, rect: k.rect };
    });

    const document = root.ownerDocument;
    if (!document.defaultView) throw new Error("native keyboard document unavailable");
    this.view = document.defaultView;
    const targetPanel =
      (typeof root.querySelector === "function" ? root.querySelector<HTMLElement>('[data-kb-osk-panel="1"]') : null) ||
      root;
    const rect = targetPanel.getBoundingClientRect();
    const scale = Number.isFinite(rectToViewportScale) && rectToViewportScale > 0 ? rectToViewportScale : 1;
    const sScale = Number.isFinite(strokeScale) && strokeScale > 0 ? strokeScale : 1;

    const customColors: Record<Hand, string> = {
      touch: root.style?.getPropertyValue?.("--kb-trail-touch")?.trim() || COLORS.touch,
      left: root.style?.getPropertyValue?.("--kb-trail-left")?.trim() || COLORS.left,
      right: root.style?.getPropertyValue?.("--kb-trail-right")?.trim() || COLORS.right,
    };
    const [tr, tg, tb] = parseHexRgb(customColors.touch || COLORS.touch);

    ensureSharedSwipeStyle(document);
    const desiredKeyBg = `rgba(${tr},${tg},${tb},.64)`;
    if (targetPanel.style?.getPropertyValue?.("--kb-swipe-key-bg") !== desiredKeyBg) {
      targetPanel.style?.setProperty?.("--kb-swipe-key-bg", desiredKeyBg);
    }

    const pool = acquirePooledSvg(document);
    if (pool.owner && pool.owner !== this) {
      pool.owner.dispose();
    }
    pool.owner = this;
    this.pool = pool;

    const isFloating =
      root.getAttribute?.("data-kb-floating") === "1" || targetPanel.classList?.contains?.("floating");
    const radiusPx = isFloating ? Math.max(8, Math.round(16 * sScale)) : 0;
    const rx = Number(rect.x.toFixed(1));
    const ry = Number(rect.y.toFixed(1));
    const rw = Number(rect.width.toFixed(1));
    const rh = Number(rect.height.toFixed(1));
    const boxKey = `${rx},${ry},${rw},${rh},${scale},${radiusPx}`;

    if (pool.lastBoxKey !== boxKey) {
      pool.lastBoxKey = boxKey;
      pool.svg.setAttribute("viewBox", `${rx} ${ry} ${rw} ${rh}`);
      pool.svg.style.left = `${rx * scale}px`;
      pool.svg.style.top = `${ry * scale}px`;
      pool.svg.style.width = `${rw * scale}px`;
      pool.svg.style.height = `${rh * scale}px`;
      pool.svg.style.borderRadius = radiusPx > 0 ? `${radiusPx}px` : "0px";
    }
    pool.svg.style.opacity = "1";

    const specs: readonly number[] = [4.4, 2.1];
    const scaleChanged = Math.abs(pool.lastStrokeScale - sScale) > 0.01;
    if (scaleChanged) pool.lastStrokeScale = sScale;

    for (const hand of HANDS) {
      const strokeColor = customColors[hand] || COLORS[hand];
      const colorChanged = pool.lastColors[hand] !== strokeColor;
      if (colorChanged) pool.lastColors[hand] = strokeColor;
      const handPaths = pool.paths.get(hand) || [];
      for (let i = 0; i < handPaths.length; i++) {
        const p = handPaths[i];
        p.setAttribute("d", "");
        if (colorChanged) p.setAttribute("stroke", strokeColor);
        if (scaleChanged) p.setAttribute("stroke-width", String(Number((specs[i] * sScale).toFixed(2))));
      }
      const head = pool.heads.get(hand);
      if (head) {
        head.setAttribute("opacity", "0");
        if (colorChanged) head.setAttribute("fill", strokeColor);
        if (scaleChanged) head.setAttribute("r", String(Number((4.2 * sScale).toFixed(2))));
      }
      this.strokes.set(hand, { points: [], down: false, wasDrawnNonEmpty: false });
    }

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
    if (prev && prev.seg === point.seg && Math.hypot(point.x - prev.x, point.y - prev.y) < 1.2 && now - prev.at < 8) {
      return;
    }
    const sameSeg = prev && (point.seg === undefined || prev.seg === undefined || point.seg === prev.seg);
    stroke.down = true;
    stroke.points.push({ x: point.x, y: point.y, seg: point.seg, at: now });
    if (stroke.points.length > MAX_POINTS) stroke.points.splice(0, stroke.points.length - MAX_POINTS);
    this.paintKey(sameSeg ? prev : undefined, point, now);
    this.dirtyHands.add(hand);
    this.schedule();
  }

  release(hand: Hand): void {
    const stroke = this.strokes.get(hand);
    if (!stroke) return;
    stroke.down = false;
    this.dirtyHands.add(hand);
    this.schedule();
  }

  finish(status: "completed" | "canceled"): void {
    if (this.ended) return;
    this.ended = true;
    for (const hand of HANDS) {
      const s = this.strokes.get(hand);
      if (s && (s.down || s.points.length > 0)) {
        s.down = false;
        this.dirtyHands.add(hand);
      }
    }
    if (status === "canceled") this.dispose();
    else this.schedule();
  }

  private paintKey(prev: Point | undefined, curr: Point, now: number): void {
    const until = now + KEY_MS;
    for (let i = 0; i < this.resolvedKeys.length; i++) {
      const key = this.resolvedKeys[i];
      const r = key.rect;
      const hit = prev
        ? crossesKey(prev, curr, r)
        : curr.x >= r.x && curr.x <= r.x + r.width && curr.y >= r.y && curr.y <= r.y + r.height;
      if (!hit) continue;
      const face = key.face;
      if (!this.painted.has(face)) {
        face.setAttribute("data-kb-swipe-key", "1");
        this.painted.add(face);
      }
      this.hits.set(face, until);
    }
  }

  private draw(hand: Hand): void {
    if (this.pool.owner !== this) return;
    const stroke = this.strokes.get(hand);
    if (!stroke) return;
    const points = stroke.points;
    if (!points.length && !stroke.wasDrawnNonEmpty && !this.dirtyHands.has(hand)) {
      return;
    }
    const path = points.length ? smoothPath(points) : "";
    for (const node of this.pool.paths.get(hand) || []) node.setAttribute("d", path);
    const head = this.pool.heads.get(hand);
    const last = points[points.length - 1];
    if (head) {
      if (last && stroke.down) {
        head.setAttribute("cx", String(coordinate(last.x)));
        head.setAttribute("cy", String(coordinate(last.y)));
        head.setAttribute("opacity", "1");
      } else if (stroke.wasDrawnNonEmpty || this.dirtyHands.has(hand)) {
        head.setAttribute("opacity", "0");
      }
    }
    stroke.wasDrawnNonEmpty = points.length > 0;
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
    let anyActivePoints = false;
    for (const hand of HANDS) {
      const stroke = this.strokes.get(hand)!;
      if (stroke.points.length > 0) {
        const cutoff = now - TAIL_MS;
        let dropCount = 0;
        while (dropCount < stroke.points.length && stroke.points[dropCount].at <= cutoff) {
          dropCount++;
        }
        if (dropCount > 0) {
          stroke.points.splice(0, dropCount);
          this.dirtyHands.add(hand);
        }
      }
      if (stroke.points.length > 0) anyActivePoints = true;
      if (this.dirtyHands.has(hand) || stroke.points.length > 0 || stroke.wasDrawnNonEmpty) {
        this.draw(hand);
      }
    }
    this.dirtyHands.clear();

    if (this.ended && !this.hits.size && !anyActivePoints) {
      this.dispose();
      return;
    }
    if (anyActivePoints || this.hits.size > 0) {
      this.schedule();
    }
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
    this.hits.clear();
    this.dirtyHands.clear();
    if (this.pool.owner === this) {
      this.pool.owner = undefined;
      this.pool.svg.style.opacity = "0";
      for (const hand of HANDS) {
        for (const p of this.pool.paths.get(hand) || []) p.setAttribute("d", "");
        this.pool.heads.get(hand)?.setAttribute("opacity", "0");
      }
    }
  }
}
