import type { Point } from "./decoder";

export interface TemplateSamples { readonly length: number; readonly [index: number]: number }
export interface TemplateStore {
  get(letters: string): TemplateSamples | undefined;
  put(letters: string, samples: readonly Point[]): boolean;
}
interface Bucket { templates: Map<string, Float64Array>; bytes: number }

/** A small LRU cache shared by the two swipe languages. */
export class GeometryTemplateCache {
  private buckets = new Map<string, Bucket>();
  private bytes = 0;
  private readonly maxBytes: number;
  private readonly maxGeometries: number;
  constructor(maxBytes = 8 * 1024 * 1024, maxGeometries = 2) {
    this.maxBytes = maxBytes;
    this.maxGeometries = maxGeometries;
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isSafeInteger(maxGeometries) || maxGeometries <= 0) {
      throw new RangeError("Invalid template cache budget");
    }
  }

  begin(keys: ReadonlyMap<string, Point>): TemplateStore | undefined {
    if ([...keys.values()].some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return undefined;
    const signature = JSON.stringify([...keys].sort(([a], [b]) => a.localeCompare(b)).map(([key, point]) => [key, point.x, point.y]));
    let bucket = this.buckets.get(signature);
    if (!bucket) {
      const bytes = signature.length * 2 + 128;
      if (bytes > this.maxBytes) return undefined;
      while (this.buckets.size >= this.maxGeometries || this.bytes + bytes > this.maxBytes) {
        const oldest = this.buckets.keys().next().value;
        if (oldest === undefined) break;
        this.evict(oldest);
      }
      bucket = { templates: new Map(), bytes };
      this.buckets.set(signature, bucket);
      this.bytes += bytes;
      return undefined;
    }
    this.buckets.delete(signature);
    this.buckets.set(signature, bucket);
    const active = bucket;
    return {
      get: letters => this.buckets.get(signature) === active ? active.templates.get(letters) : undefined,
      put: (letters, samples) => {
        if (this.buckets.get(signature) !== active || active.templates.has(letters) || !samples.length) return false;
        const bytes = samples.length * 2 * Float64Array.BYTES_PER_ELEMENT + letters.length * 2 + 256;
        if (this.bytes + bytes > this.maxBytes) return false;
        const packed = new Float64Array(samples.length * 2);
        for (let i = 0; i < samples.length; i++) {
          if (!Number.isFinite(samples[i].x) || !Number.isFinite(samples[i].y)) return false;
          packed[i * 2] = samples[i].x;
          packed[i * 2 + 1] = samples[i].y;
        }
        active.templates.set(letters, packed);
        active.bytes += bytes;
        this.bytes += bytes;
        return true;
      },
    };
  }

  stats(): Readonly<{ estimatedBytes: number; geometries: number; templates: number }> {
    return {
      estimatedBytes: this.bytes,
      geometries: this.buckets.size,
      templates: [...this.buckets.values()].reduce((sum, bucket) => sum + bucket.templates.size, 0),
    };
  }

  private evict(signature: string): void {
    const bucket = this.buckets.get(signature);
    if (!bucket) return;
    this.bytes -= bucket.bytes;
    bucket.templates.clear();
    this.buckets.delete(signature);
  }

  clear(): void {
    for (const signature of [...this.buckets.keys()]) this.evict(signature);
  }
}
