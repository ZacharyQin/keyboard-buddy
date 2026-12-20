// @ts-expect-error Node test runner resolves explicit TypeScript modules.
import { GeometryTemplateCache, type TemplateStore } from "./geometry-template-cache.ts";

export type SwipeLanguage = "en" | "pinyin";
export type Hand = "touch" | "left" | "right";
export interface Point { x: number; y: number }
export interface KeyGeometry { key: string; x: number; y: number; width: number; height: number }
export interface SwipeGeometry { keys: readonly KeyGeometry[] }
export interface TracePoint extends Point { time: number; mapped: boolean; rawX?: number; rawY?: number; controller?: number; contact?: number }
export interface TraceEvent { time: number; hand: Hand; kind: "contact-down" | "contact-up" | "press-down" | "press-up" | "cancel"; controller?: number; source?: number; button?: number; contact?: number }
export interface InputTrace {
  bindingId: number;
  mode: "touch" | "pads";
  startedAt: number;
  endedAt?: number;
  status: "recording" | "completed" | "canceled";
  reason?: string;
  points: Record<Hand, TracePoint[]>;
  contacts: Array<{ hand: Hand; down: boolean; time: number; controller?: number }>;
  events: TraceEvent[];
}
export interface SwipeCandidate { word: string; score: number; id?: string }
export interface WeightedWord { word: string; frequency: number }
export type VocabularyWord = string | WeightedWord | readonly [string, number];

const SAMPLES = 32;
const DUAL_SCORE_CACHE_LIMIT = 4096;
const templateCache = new GeometryTemplateCache();
const squared = (a: Point, b: Point) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
export const compactSpelling = (word: string): string => word.replace(/(.)\1+/g, "$1");
export const releaseDecoderCaches = (): void => templateCache.clear();

export function resample(path: readonly Point[], count = SAMPLES): Point[] {
  if (!path.length || count < 2) return [];
  const clean = path.filter((point, index) => index === 0 || squared(point, path[index - 1]) > 1e-10);
  if (clean.length === 1) return Array.from({ length: count }, () => ({ ...clean[0] }));
  const lengths = [0];
  for (let index = 1; index < clean.length; index++) lengths.push(lengths[index - 1] + Math.sqrt(squared(clean[index], clean[index - 1])));
  const total = lengths[lengths.length - 1];
  if (total === 0) return Array.from({ length: count }, () => ({ ...clean[0] }));
  let segment = 1;
  return Array.from({ length: count }, (_, index) => {
    const distance = total * index / (count - 1);
    while (segment < clean.length - 1 && lengths[segment] < distance) segment++;
    const span = lengths[segment] - lengths[segment - 1];
    const fraction = span > 0 ? (distance - lengths[segment - 1]) / span : 0;
    const a = clean[segment - 1], b = clean[segment];
    return { x: a.x + fraction * (b.x - a.x), y: a.y + fraction * (b.y - a.y) };
  });
}

function shapeScore(path: readonly Point[], template: readonly Point[], letters: string, templates?: TemplateStore): number {
  if (!path.length || !template.length) return Infinity;
  const cached = templates?.get(letters);
  if (cached) {
    let sum = 0;
    for (let index = 0; index < SAMPLES; index++) sum += (path[index].x - cached[index * 2]) ** 2 + (path[index].y - cached[index * 2 + 1]) ** 2;
    const first = squared(path[0], { x: cached[0], y: cached[1] });
    const last = squared(path[SAMPLES - 1], { x: cached[(SAMPLES - 1) * 2], y: cached[(SAMPLES - 1) * 2 + 1] });
    return sum / SAMPLES + 0.8 * (first + last);
  }
  const sampled = resample(template);
  if (!sampled.length) return Infinity;
  templates?.put(letters, sampled);
  const shape = path.reduce((sum, point, index) => sum + squared(point, sampled[index]), 0) / SAMPLES;
  return shape + 0.8 * (squared(path[0], sampled[0]) + squared(path[SAMPLES - 1], sampled[SAMPLES - 1]));
}

function strokes(trace: InputTrace, hand: Hand): Point[][] {
  const points = trace.points[hand] || [];
  if (points.some(point => point.mapped === false || !Number.isFinite(point.x) || !Number.isFinite(point.y))) return [];
  const boundaries = trace.events.filter(event => event.hand === hand && (event.kind === "contact-down" || event.kind === "contact-up"));
  if (!boundaries.length) return points.length ? [points] : [];
  const groups: Point[][] = [];
  let start: number | undefined;
  for (const event of boundaries) {
    if (event.kind === "contact-down") {
      if (start !== undefined) return [];
      start = event.time;
    } else if (start !== undefined) {
      const group = points.filter(point => point.time >= start! && point.time <= event.time);
      if (group.length) groups.push(group);
      start = undefined;
    }
  }
  return start === undefined ? groups : [];
}

interface PreparedHand {
  path: readonly Point[];
  nearest: Map<string, readonly { index: number; distance: number }[]>;
  score(letters: string): number;
}
function prepareHand(points: readonly Point[], keys: Map<string, Point>, templates?: TemplateStore): PreparedHand {
  const path = points.length ? resample(points) : [];
  const scoringPath = path.length ? resample(path) : [];
  const nearest = new Map<string, readonly { index: number; distance: number }[]>();
  for (const [letter, keyPoint] of keys) {
    const suffix = new Array<{ index: number; distance: number }>(path.length);
    let index = -1, distance = Infinity;
    for (let cursor = path.length - 1; cursor >= 0; cursor--) {
      const value = squared(path[cursor], keyPoint);
      if (value <= distance) { distance = value; index = cursor; }
      suffix[cursor] = { index, distance };
    }
    nearest.set(letter, suffix);
  }
  const scores = new Map<string, number>();
  return {
    path,
    nearest,
    score: letters => {
      const cached = scores.get(letters);
      if (cached !== undefined) return cached;
      const score = shapeScore(scoringPath, [...letters].map(letter => keys.get(letter)!), letters, templates);
      if (scores.size < DUAL_SCORE_CACHE_LIMIT) scores.set(letters, score);
      return score;
    },
  };
}
interface Beam { left: string; right: string; leftAt: number; rightAt: number; cost: number }
interface DualMatcher { hands: readonly [PreparedHand, PreparedHand]; previous: string; stack: Array<readonly Beam[]> }
function prepareDual(left: readonly Point[], right: readonly Point[], keys: Map<string, Point>, templates?: TemplateStore): DualMatcher {
  return { hands: [prepareHand(left, keys, templates), prepareHand(right, keys, templates)], previous: "", stack: [[{ left: "", right: "", leftAt: 0, rightAt: 0, cost: 0 }]] };
}
function dualScore(matcher: DualMatcher, letters: string): number {
  let shared = 0;
  while (shared < letters.length && shared < matcher.previous.length && letters[shared] === matcher.previous[shared]) shared++;
  matcher.stack.length = shared + 1;
  let beam = matcher.stack[shared];
  for (const letter of letters.slice(shared)) {
    const next: Beam[] = [];
    for (const state of beam) for (const side of [0, 1] as const) {
      const hand = matcher.hands[side];
      if (!hand.path.length) continue;
      const position = side === 0 ? state.leftAt : state.rightAt;
      const candidates = hand.nearest.get(letter);
      if (!candidates?.length) continue;
      const match = candidates[Math.max(0, Math.min(candidates.length - 1, position - 1))];
      const at = match.index < 0 ? position : match.index;
      next.push({
        left: side === 0 ? state.left + letter : state.left,
        right: side === 1 ? state.right + letter : state.right,
        leftAt: side === 0 ? at : state.leftAt,
        rightAt: side === 1 ? at : state.rightAt,
        cost: state.cost + match.distance,
      });
    }
    next.sort((a, b) => a.cost - b.cost);
    beam = next.slice(0, 24);
    matcher.stack.push(beam);
  }
  matcher.previous = letters;
  let score = Infinity;
  for (const state of beam) {
    let total = 0;
    for (const side of [0, 1] as const) {
      const hand = matcher.hands[side];
      if (!hand.path.length) continue;
      const word = side === 0 ? state.left : state.right;
      if (!word) { total = Infinity; break; }
      total += hand.score(compactSpelling(word));
    }
    score = Math.min(score, total);
  }
  return score;
}

function frequencyOf(entry: VocabularyWord, language: SwipeLanguage): { word: string; frequency: number } | undefined {
  if (typeof entry === "string") return { word: entry, frequency: language === "en" ? 0 : 0 };
  if (Array.isArray(entry)) return typeof entry[0] === "string" && Number.isFinite(entry[1]) && entry[1] >= 0 ? { word: entry[0], frequency: entry[1] } : undefined;
  if (typeof entry === "object" && entry !== null && "word" in entry) {
    const weighted = entry as WeightedWord;
    return typeof weighted.word === "string" && Number.isFinite(weighted.frequency) && weighted.frequency >= 0 ? { word: weighted.word, frequency: weighted.frequency } : undefined;
  }
  return undefined;
}

export function rankSwipeSpellings(trace: InputTrace, geometry: SwipeGeometry, language: SwipeLanguage, words: readonly VocabularyWord[] = []): SwipeCandidate[] {
  if (trace.status !== "completed" || !Array.isArray(words) || !geometry?.keys?.length) return [];
  const widths = geometry.keys.map(key => key.width).filter(width => Number.isFinite(width) && width > 0).sort((a, b) => a - b);
  if (!widths.length) return [];
  const scale = widths[Math.floor(widths.length / 2)];
  const keys = new Map<string, Point>();
  for (const key of geometry.keys) {
    const label = key.key.toLowerCase();
    if (!/^[a-z]$/.test(label) || ![key.x, key.y, key.width, key.height].every(Number.isFinite) || key.width <= 0 || key.height <= 0) continue;
    if (keys.has(label)) return [];
    keys.set(label, { x: (key.x + key.width / 2) / scale, y: (key.y + key.height / 2) / scale });
  }
  const handStrokes = (hand: Hand) => strokes(trace, hand).map(group => group.map(point => ({ x: point.x / scale, y: point.y / scale })));
  const touch = handStrokes("touch"), left = handStrokes("left"), right = handStrokes("right");
  if (trace.mode === "touch" ? touch.length !== 1 : left.length > 1 || right.length > 1 || (!left.length && !right.length)) return [];
  const touchSamples = trace.mode === "touch" ? resample(touch[0]) : [];
  const templates = templateCache.begin(keys);
  const dual = trace.mode === "pads" ? prepareDual(left[0] || [], right[0] || [], keys, templates) : undefined;
  const frequencies = new Map<string, number>();
  for (const entry of words) {
    const value = frequencyOf(entry, language);
    if (!value || !/^[a-z]+$/i.test(value.word)) continue;
    const word = value.word.toLowerCase();
    frequencies.set(word, Math.max(frequencies.get(word) || 0, value.frequency));
  }
  const ordered = [...frequencies.keys()].map(word => ({ word, letters: compactSpelling(word) }));
  if (trace.mode === "pads") ordered.sort((a, b) => a.letters.localeCompare(b.letters));
  const candidates: SwipeCandidate[] = [];
  for (const { word, letters } of ordered) {
    if (!/^[a-z]+$/.test(letters) || ![...letters].every(letter => keys.has(letter))) continue;
    let score: number;
    if (trace.mode === "touch") {
      const template = [...letters].map(letter => keys.get(letter)!);
      const path = touch[0];
      if (squared(path[0], template[0]) > 2.25 || squared(path[path.length - 1], template[template.length - 1]) > 2.25) continue;
      score = shapeScore(touchSamples, template, letters, templates);
    } else score = dualScore(dual!, letters);
    if (Number.isFinite(score) && score <= (trace.mode === "touch" ? 4 : 6)) candidates.push({ word, score });
  }
  return candidates.sort((a, b) => a.score - b.score || frequencies.get(b.word)! - frequencies.get(a.word)! || a.word.localeCompare(b.word));
}

export function decodeSwipe(trace: InputTrace, geometry: SwipeGeometry, language: SwipeLanguage, words: readonly VocabularyWord[] = []): SwipeCandidate[] {
  return rankSwipeSpellings(trace, geometry, language, words).slice(0, 5);
}
