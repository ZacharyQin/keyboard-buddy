import type { KeyboardBuddyApp } from "../effect/runtime.ts";
import { base64ToBytes } from "./dom-stamper.ts";
import { getAppearanceRuntimeApp } from "./softTriggerBridge.ts";

interface WindowWallpaperSlot {
  wallpaperId: string;
  objectUrl: string;
  win: Window & typeof globalThis;
}

export class OskWallpaperCache {
  private readonly app?: KeyboardBuddyApp;

  constructor(app?: KeyboardBuddyApp) {
    this.app = app;
  }

  private readonly bytesCache = new Map<string, { mime: string; bytes: Uint8Array }>();
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly windowObjectUrls = new Map<Document, WindowWallpaperSlot>();
  private disposed = false;

  has(wallpaperId: string): boolean {
    return this.bytesCache.has(wallpaperId);
  }

  async ensureLoaded(
    wallpaperId: string,
    getActiveWallpaperId: () => string,
    onLoaded: () => void,
  ): Promise<void> {
    if (this.disposed || !wallpaperId || this.bytesCache.has(wallpaperId) || this.inflight.has(wallpaperId)) {
      return;
    }
    const task = (async () => {
      try {
        const app = this.app ?? getAppearanceRuntimeApp();
        if (!app) return;
        const res = await app.runRpc((rpc) => rpc.getKeyboardWallpaperData(wallpaperId));
        if (this.disposed || !res?.ok || !res.base64 || !res.mime) return;
        this.bytesCache.set(wallpaperId, {
          mime: res.mime,
          bytes: base64ToBytes(res.base64),
        });
        while (this.bytesCache.size > 3) {
          const oldest = this.bytesCache.keys().next().value;
          if (!oldest || oldest === getActiveWallpaperId()) break;
          this.bytesCache.delete(oldest);
        }
        onLoaded();
      } catch {
        /* ignore transient IPC error */
      } finally {
        this.inflight.delete(wallpaperId);
      }
    })();
    this.inflight.set(wallpaperId, task);
    await task;
  }

  resolveWindowUrl(
    doc: Document,
    wallpaperId: string,
    enabled: boolean,
    onLoaded: () => void,
  ): string {
    const existing = this.windowObjectUrls.get(doc);
    if (!wallpaperId || !enabled) {
      if (existing) {
        try {
          existing.win.URL.revokeObjectURL(existing.objectUrl);
        } catch {
          /* ignore */
        }
        this.windowObjectUrls.delete(doc);
      }
      return "none";
    }
    if (existing && existing.wallpaperId === wallpaperId) {
      return `url("${existing.objectUrl}")`;
    }
    const cached = this.bytesCache.get(wallpaperId);
    const win = doc.defaultView as (Window & typeof globalThis) | null;
    if (!cached || !win || typeof win.Blob !== "function" || typeof win.URL?.createObjectURL !== "function") {
      void this.ensureLoaded(wallpaperId, () => wallpaperId, onLoaded);
      return "none";
    }
    if (existing) {
      try {
        existing.win.URL.revokeObjectURL(existing.objectUrl);
      } catch {
        /* ignore */
      }
      this.windowObjectUrls.delete(doc);
    }
    try {
      const blob = new win.Blob([cached.bytes as BlobPart], { type: cached.mime });
      const objectUrl = win.URL.createObjectURL(blob);
      this.windowObjectUrls.set(doc, { wallpaperId, objectUrl, win });
      return `url("${objectUrl}")`;
    } catch {
      return "none";
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const slot of this.windowObjectUrls.values()) {
      try {
        slot.win.URL.revokeObjectURL(slot.objectUrl);
      } catch {
        /* ignore */
      }
    }
    this.windowObjectUrls.clear();
    this.bytesCache.clear();
    this.inflight.clear();
  }
}
