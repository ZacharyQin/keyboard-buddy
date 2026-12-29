import { addEventListener, removeEventListener } from "@decky/api";
import { Effect, Layer } from "effect";
import * as backend from "../backend.ts";
import { KbRpcError } from "./errors.ts";
import { createKeyboardBuddyApp } from "./runtime.ts";
import type { LanInputActionEvent, LanInputSessionState, PluginState, VoiceStateEvent } from "../types.ts";
import { KbEvents, KbRpc, type LanConfigListener, type LanInputActionListener, type LanInputStateListener, type SoftTriggerListener, type VoiceStateListener } from "./services.ts";

function wrapRpc<A>(method: string, thunk: () => Promise<A>): Effect.Effect<A, KbRpcError> {
  return Effect.tryPromise({
    try: thunk,
    catch: (cause) =>
      new KbRpcError({
        method,
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });
}

export const LiveKbRpcLayer = Layer.succeed(KbRpc, {
  getState: () => wrapRpc("get_state", () => backend.getState()),
  setEnabled: (enabled) => wrapRpc("set_enabled", () => backend.setEnabled(enabled)),
  setCdnBaseUrl: (url) => wrapRpc("set_cdn_base_url", () => backend.setCdnBaseUrl(url)),
  setDownloadRegion: (region) => wrapRpc("set_download_region", () => backend.setDownloadRegion(region)),
  installRuntime: (url, sha) => wrapRpc("install_runtime", () => backend.installRuntime(url, sha)),
  importLocalRuntime: (p) => wrapRpc("import_local_runtime", () => backend.importLocalRuntime(p)),
  removeRuntimeBundle: () => wrapRpc("remove_runtime_bundle", () => backend.removeRuntimeBundle()),
  removeRimeCoreAssets: () => wrapRpc("remove_rime_core_assets", () => backend.removeRimeCoreAssets()),
  installAndActivateRepo: (id) => wrapRpc("install_and_activate_repo", () => backend.installAndActivateRepo(id)),
  activateRepo: (id, en) => wrapRpc("activate_repo", () => backend.activateRepo(id, en)),
  updateRepo: (id) => wrapRpc("update_repo", () => backend.updateRepo(id)),
  uninstallRepo: (id) => wrapRpc("uninstall_repo", () => backend.uninstallRepo(id)),
  redeployRime: () => wrapRpc("redeploy_rime", () => backend.redeployRime()),
  setShuangpinConfig: (patch) => wrapRpc("set_shuangpin_config", () => backend.setShuangpinConfig(patch)),
  getCustomPhrases: () => wrapRpc("get_custom_phrases", () => backend.getCustomPhrases()),
  saveCustomPhrase: (w, c, wt) => wrapRpc("save_custom_phrase", () => backend.saveCustomPhrase(w, c, wt)),
  removeCustomPhrase: (w, c) => wrapRpc("remove_custom_phrase", () => backend.removeCustomPhrase(w, c)),
  previewCandidates: (py, trad, sc) => wrapRpc("preview_candidates", () => backend.previewCandidates(py, trad, sc)),
  getLicenses: () => wrapRpc("get_licenses", () => backend.getLicenses()),
  getLicenseDocument: (docId, offset, limit) => wrapRpc("get_license_document", () => backend.getLicenseDocument(docId, offset, limit)),
  setSwipeConfig: (en, touch, pads, trail, enLex, traceRec) =>
    wrapRpc("set_swipe_config", () => backend.setSwipeConfig(en, touch, pads, trail, enLex, traceRec)),
  setSwipeTraceRecording: (en) => wrapRpc("set_swipe_trace_recording", () => backend.setSwipeTraceRecording(en)),
  clearSwipeTraces: () => wrapRpc("clear_swipe_traces", () => backend.clearSwipeTraces()),
  installBundle: (id, url, sha) => wrapRpc("install_bundle", () => backend.installBundle(id, url, sha)),
  importLocalBundle: (id, p) => wrapRpc("import_local_bundle", () => backend.importLocalBundle(id, p)),
  removeBundle: (id) => wrapRpc("remove_bundle", () => backend.removeBundle(id)),
  swipeDecodeTrace: (lang, tr, keys) => wrapRpc("swipe_decode_trace", () => backend.swipeDecodeTrace(lang, tr, keys)),
  previewSwipeDecode: (lang, tr, keys, sc) => wrapRpc("preview_swipe_decode", () => backend.previewSwipeDecode(lang, tr, keys, sc)),
  swipeInjectPinyin: (py) => wrapRpc("swipe_inject_pinyin", () => backend.swipeInjectPinyin(py)),
  ibusCommitText: (txt) => wrapRpc("ibus_commit_text", () => backend.ibusCommitText(txt)),
  ibusClearComposition: (tok) => wrapRpc("ibus_clear_composition", () => backend.ibusClearComposition(tok)),
  setAppearanceConfig: (patch) => wrapRpc("set_appearance_config", () => backend.setAppearanceConfig(patch)),
  importKeyboardWallpaper: (p) => wrapRpc("import_keyboard_wallpaper", () => backend.importKeyboardWallpaper(p)),
  removeKeyboardWallpaper: (id) => wrapRpc("remove_keyboard_wallpaper", () => backend.removeKeyboardWallpaper(id)),
  getKeyboardWallpaperData: (id) => wrapRpc("get_keyboard_wallpaper_data", () => backend.getKeyboardWallpaperData(id)),
  setTriggerWatch: (active, pct) => wrapRpc("set_trigger_watch", () => backend.setTriggerWatch(active, pct)),
  setVoiceConfig: (patch) => wrapRpc("set_voice_config", () => backend.setVoiceConfig(patch)),
  testVoiceConnection: (ov) => wrapRpc("test_voice_connection", () => backend.testVoiceConnection(ov)),
  voiceStart: (src, sens, ctx) => wrapRpc("voice_start", () => backend.voiceStart(src, sens, ctx)),
  voiceStop: () => wrapRpc("voice_stop", () => backend.voiceStop()),
  voiceCancel: () => wrapRpc("voice_cancel", () => backend.voiceCancel()),
  setCursorConfig: (patch) => wrapRpc("set_cursor_config", () => backend.setCursorConfig(patch)),
  lanInputStart: (ttl, loc, local) => wrapRpc("lan_input_start", () => backend.lanInputStart(ttl, loc, local)),
  lanInputStop: () => wrapRpc("lan_input_stop", () => backend.lanInputStop()),
  lanInputStatus: () => wrapRpc("lan_input_status", () => backend.lanInputStatus()),
});

export const LiveKbEventsLayer = Layer.succeed(KbEvents, {
  subscribeSoftTrigger: (listener: SoftTriggerListener) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const rawHandler = (side: unknown, isDown: unknown) => {
          if (side === "left" || side === "right") {
            listener(side, Boolean(isDown));
          }
        };
        try {
          addEventListener<[string, boolean]>("kb_soft_trigger", rawHandler);
        } catch {
          /* safe outside Decky runtime */
        }
        return rawHandler;
      }),
      (rawHandler) =>
        Effect.sync(() => {
          try {
            removeEventListener<[string, boolean]>("kb_soft_trigger", rawHandler);
          } catch {
            /* ignore */
          }
        }),
    ).pipe(Effect.asVoid),
  subscribeVoiceState: (listener: VoiceStateListener) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const rawHandler = (payload: unknown) => {
          if (payload && typeof payload === "object" && "phase" in (payload as Record<string, unknown>)) {
            listener(payload as VoiceStateEvent);
          }
        };
        try {
          addEventListener<[unknown]>("kb_voice_state", rawHandler);
        } catch {
          /* safe outside Decky runtime */
        }
        return rawHandler;
      }),
      (rawHandler) =>
        Effect.sync(() => {
          try {
            removeEventListener<[unknown]>("kb_voice_state", rawHandler);
          } catch {
            /* ignore */
          }
        }),
    ).pipe(Effect.asVoid),
  subscribeLanInputState: (listener: LanInputStateListener) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const rawHandler = (payload: unknown) => {
          if (payload && typeof payload === "object" && "active" in (payload as Record<string, unknown>)) {
            listener(payload as LanInputSessionState);
          }
        };
        try {
          addEventListener<[unknown]>("kb_lan_input_state", rawHandler);
        } catch {
          /* safe outside Decky runtime */
        }
        return rawHandler;
      }),
      (rawHandler) =>
        Effect.sync(() => {
          try {
            removeEventListener<[unknown]>("kb_lan_input_state", rawHandler);
          } catch {
            /* ignore */
          }
        }),
    ).pipe(Effect.asVoid),
  subscribeLanInputAction: (listener: LanInputActionListener) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const rawHandler = (payload: unknown) => {
          if (payload && typeof payload === "object" && "kind" in (payload as Record<string, unknown>)) {
            listener(payload as LanInputActionEvent);
          }
        };
        try {
          addEventListener<[unknown]>("kb_lan_input_action", rawHandler);
        } catch {
          /* safe outside Decky runtime */
        }
        return rawHandler;
      }),
      (rawHandler) =>
        Effect.sync(() => {
          try {
            removeEventListener<[unknown]>("kb_lan_input_action", rawHandler);
          } catch {
            /* ignore */
          }
        }),
    ).pipe(Effect.asVoid),
  subscribeLanConfig: (listener: LanConfigListener) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const rawHandler = (payload: unknown) => {
          if (payload && typeof payload === "object" && "enabled" in (payload as Record<string, unknown>)) {
            listener(payload as PluginState);
          }
        };
        try {
          addEventListener<[unknown]>("kb_lan_config", rawHandler);
        } catch {
          /* safe outside Decky runtime */
        }
        return rawHandler;
      }),
      (rawHandler) =>
        Effect.sync(() => {
          try {
            removeEventListener<[unknown]>("kb_lan_config", rawHandler);
          } catch {
            /* ignore */
          }
        }),
    ).pipe(Effect.asVoid),
});

export const LiveKbAppLayer = Layer.mergeAll(LiveKbRpcLayer, LiveKbEventsLayer);

export const kbApp = createKeyboardBuddyApp(LiveKbAppLayer);
