export interface SegmentationBudget { remaining: number }
export interface Segmentation { paths: readonly (readonly string[])[]; partial: boolean }

/** Bounded suffix DP. The budget is checked before every branch expansion. */
export function segmentPinyin(spelling: string, syllables: ReadonlySet<string>, budget: SegmentationBudget, maxPaths = 16): Segmentation {
  if (!/^[a-z]{1,96}$/.test(spelling) || !Number.isFinite(budget.remaining) || budget.remaining < 0) return { paths: [], partial: true };
  const paths: string[][][] = Array.from({ length: spelling.length + 1 }, () => []);
  paths[spelling.length] = [[]];
  let partial = false;
  for (let start = spelling.length - 1; start >= 0; start--) {
    for (let end = Math.min(spelling.length, start + 8); end > start; end--) {
      if (--budget.remaining < 0) return { paths: paths[0].map(path => Object.freeze(path)), partial: true };
      const part = spelling.slice(start, end);
      if (!syllables.has(part)) continue;
      for (const suffix of paths[end]) {
        if (--budget.remaining < 0) return { paths: paths[0].map(path => Object.freeze(path)), partial: true };
        if (suffix.length >= 12) { partial = true; continue; }
        if (paths[start].length >= maxPaths) { partial = true; break; }
        paths[start].push([part, ...suffix]);
      }
    }
  }
  return { paths: paths[0].map(path => Object.freeze(path)), partial };
}
