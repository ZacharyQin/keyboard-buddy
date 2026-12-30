import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FaChevronDown, FaChevronUp, FaExternalLinkAlt, FaFileContract } from "react-icons/fa";
import { getLicenseDocument, getLicenses, setDownloadRegion, setMirrorPrefix } from "../backend";
import { ActionButton, Card, EmptyState, FocusGrid, SegmentedSwitch, StatusPill, TextInputField } from "../components";
import { computeAdaptiveRescueLiftPad, computeRescueScrollTop } from "../diagnosticsProbe";
import { t, useLocale } from "../i18n";
import { canNavigateExternalWeb, openExternalWeb } from "../navigation";
import type {
  DownloadRegionMode,
  LicenseDocumentPage,
  LicenseInfo,
  LicenseSubDocumentItem,
  PluginState,
} from "../types";
import { DiagnosticsPanel, StorageUsagePanel, UpdatePanel } from "./MaintenancePanels";

const LICENSE_PAGE_CHARS = 32768;
const MAX_INLINE_APPEND_CHARS = 196608;

function isHttpUrl(raw: string | undefined): boolean {
  return typeof raw === "string" && /^https?:\/\//i.test(raw.trim());
}

interface SelectedReaderTarget {
  docId: string;
  rootDocId: string;
  title: string;
  subDocs?: LicenseSubDocumentItem[];
}

interface ReaderViewState {
  docId: string;
  title: string;
  content: string;
  viewStart: number;
  viewEnd: number;
  totalChars: number;
  hasMore: boolean;
}

interface PendingSliceRequest {
  docId: string;
  offset: number;
  append: boolean;
}

export function computeInstalledAssetsSignature(state?: PluginState | null): string {
  const rtPart = state?.runtime?.installed
    ? `rt:1:${state.runtime.version || ""}:${state.runtime.installedSha256 || ""}`
    : "rt:0";
  const bundlePart = (state?.bundles || [])
    .map((b) =>
      b.installed
        ? `${b.id}:1:${b.version || ""}@${b.installedSha256 || "1"}`
        : `${b.id}:0`,
    )
    .sort()
    .join(",");
  const repoPart = (state?.repositories || [])
    .map((r) =>
      r.installed
        ? `${r.id}:1:${r.versionRef || ""}@${r.installedAtNs ?? r.installedAt ?? ""}#${r.installSeq ?? ""}:${r.contentSha256 || ""}`
        : `${r.id}:0`,
    )
    .sort()
    .join(",");
  return `${rtPart}|${bundlePart}|${repoPart}`;
}

export function LicensesPage({
  state,
  actionBusy = false,
  runAction,
}: {
  state?: PluginState | null;
  actionBusy?: boolean;
  runAction?: (action: () => Promise<PluginState | void>) => Promise<void>;
} = {}) {
  const locale = useLocale();
  const [info, setInfo] = useState<LicenseInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [selected, setSelected] = useState<SelectedReaderTarget | null>(null);
  const [readerView, setReaderView] = useState<ReaderViewState | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [lastSliceReq, setLastSliceReq] = useState<PendingSliceRequest | null>(null);

  const [showLicenses, setShowLicenses] = useState(false);
  const [showRescue, setShowRescue] = useState(false);
  const [prefixInput, setPrefixInput] = useState(state?.mirrorPrefix || "");

  const installedAssetsSignature = useMemo(
    () => computeInstalledAssetsSignature(state),
    [state?.runtime, state?.bundles, state?.repositories],
  );

  const latestAssetsSigRef = useRef(installedAssetsSignature);
  latestAssetsSigRef.current = installedAssetsSignature;

  const selectedDocIdRef = useRef<string | null>(null);
  selectedDocIdRef.current = selected?.docId ?? null;

  const catalogReqSeqRef = useRef(0);
  const docReqSeqRef = useRef(0);
  const loadedCatalogKeyRef = useRef<string | null>(null);

  const prevSignatureRef = useRef(installedAssetsSignature);

  const rescueBoxRef = useRef<HTMLDivElement | null>(null);
  const liftTimersRef = useRef<number[]>([]);
  const appliedLiftPadRef = useRef(0);
  const rescueInputFocusedRef = useRef(false);

  const resolveRescueScroller = (): HTMLElement | null => {
    const box = rescueBoxRef.current;
    return (box?.closest(".kb-content") ??
      (typeof document !== "undefined" && typeof document.querySelector === "function"
        ? document.querySelector(".kb-fullpage .kb-content")
        : null)) as HTMLElement | null;
  };

  const clearLiftTimers = () => {
    for (const id of liftTimersRef.current) {
      window.clearTimeout(id);
    }
    liftTimersRef.current = [];
  };

  const clearRescueLiftPadding = () => {
    const scroller = resolveRescueScroller();
    appliedLiftPadRef.current = 0;
    if (scroller) {
      scroller.classList.remove("kb-rescue-kb-lift");
      scroller.style?.removeProperty?.("--kb-rescue-lift-pad");
    }
  };

  const revealRescueCardNaturally = () => {
    const box = rescueBoxRef.current;
    const scroller = resolveRescueScroller();
    if (!box || !scroller) return;
    const boxRect = box.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    if (boxRect.bottom > scrollerRect.bottom - 12) {
      const delta = Math.min(
        boxRect.bottom - scrollerRect.bottom + 16,
        Math.max(0, boxRect.top - scrollerRect.top - 12),
      );
      if (delta > 1) {
        const nextTop = Math.round(scroller.scrollTop + delta);
        if (typeof scroller.scrollTo === "function") {
          scroller.scrollTo({ top: nextTop, behavior: "smooth" });
        } else {
          scroller.scrollTop = nextTop;
        }
      }
    }
  };

  const liftRescueAboveKeyboard = (behavior: ScrollBehavior = "smooth") => {
    if (!rescueInputFocusedRef.current) return;
    const box = rescueBoxRef.current;
    const scroller = resolveRescueScroller();
    if (!box || !scroller) return;
    const boxRect = box.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const inputEl =
      (typeof box.querySelector === "function" ? (box.querySelector("input") as HTMLElement | null) : null) ?? box;
    const inputRect = inputEl.getBoundingClientRect();
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const vvBottom = vv ? (vv.offsetTop || 0) + vv.height : scrollerRect.bottom;
    const winH = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : scrollerRect.bottom;
    const dockedShrunk = Boolean(vv && vv.height < winH - 80);
    const floatingSafeTop = dockedShrunk
      ? vvBottom
      : Math.max(scrollerRect.top + 96, Math.round(winH * 0.56));
    const visibleBottomLimit = Math.min(scrollerRect.bottom, vvBottom, floatingSafeTop);
    const targetTop = computeRescueScrollTop(
      scroller.scrollTop,
      boxRect.top,
      scrollerRect.top,
      18,
      inputRect.bottom,
      visibleBottomLimit,
      16,
    );
    const naturalScrollHeight = Math.max(0, scroller.scrollHeight - appliedLiftPadRef.current);
    const adaptivePad = computeAdaptiveRescueLiftPad(
      targetTop,
      naturalScrollHeight,
      scroller.clientHeight,
      true,
    );
    appliedLiftPadRef.current = adaptivePad;
    if (adaptivePad > 0) {
      scroller.style?.setProperty?.("--kb-rescue-lift-pad", `${adaptivePad}px`);
      scroller.classList.add("kb-rescue-kb-lift");
    } else {
      scroller.classList.remove("kb-rescue-kb-lift");
      scroller.style?.removeProperty?.("--kb-rescue-lift-pad");
    }
    if (typeof scroller.scrollTo === "function") {
      scroller.scrollTo({ top: targetTop, behavior });
    } else {
      scroller.scrollTop = targetTop;
    }
  };

  const scheduleRescueLift = () => {
    if (!rescueInputFocusedRef.current) return;
    clearLiftTimers();
    liftRescueAboveKeyboard("smooth");
    liftTimersRef.current = [
      window.setTimeout(() => liftRescueAboveKeyboard("smooth"), 120),
      window.setTimeout(() => liftRescueAboveKeyboard("smooth"), 360),
    ];
  };

  useEffect(() => {
    if (!showRescue) {
      rescueInputFocusedRef.current = false;
      clearLiftTimers();
      clearRescueLiftPadding();
      return;
    }
    if (!rescueInputFocusedRef.current) {
      clearRescueLiftPadding();
      const revealId = window.setTimeout(() => revealRescueCardNaturally(), 24);
      const onViewportResize = () => {
        if (rescueInputFocusedRef.current) liftRescueAboveKeyboard("auto");
      };
      window.addEventListener("resize", onViewportResize);
      window.visualViewport?.addEventListener("resize", onViewportResize);
      return () => {
        window.clearTimeout(revealId);
        clearLiftTimers();
        window.removeEventListener("resize", onViewportResize);
        window.visualViewport?.removeEventListener("resize", onViewportResize);
        clearRescueLiftPadding();
      };
    }
    const onViewportResize = () => {
      if (rescueInputFocusedRef.current) liftRescueAboveKeyboard("auto");
    };
    window.addEventListener("resize", onViewportResize);
    window.visualViewport?.addEventListener("resize", onViewportResize);
    return () => {
      clearLiftTimers();
      window.removeEventListener("resize", onViewportResize);
      window.visualViewport?.removeEventListener("resize", onViewportResize);
      clearRescueLiftPadding();
    };
  }, [showRescue, locale]);

  useEffect(() => {
    if (prevSignatureRef.current !== installedAssetsSignature) {
      prevSignatureRef.current = installedAssetsSignature;
      catalogReqSeqRef.current += 1;
      docReqSeqRef.current += 1;
      loadedCatalogKeyRef.current = null;
      selectedDocIdRef.current = null;
      setInfo(null);
      setLoadError(null);
      setLoading(false);
      setSelected(null);
      setReaderView(null);
      setDocError(null);
      setDocLoading(false);
      setLastSliceReq(null);
    }
  }, [installedAssetsSignature]);

  useEffect(() => {
    if (!showLicenses) {
      catalogReqSeqRef.current += 1;
      setLoading(false);
      return;
    }
    const requestKey = `${installedAssetsSignature}::${reloadNonce}`;
    if (loadedCatalogKeyRef.current === requestKey) {
      return;
    }
    const reqId = ++catalogReqSeqRef.current;
    const reqSig = installedAssetsSignature;
    setLoading(true);
    setLoadError(null);
    void getLicenses()
      .then((res) => {
        if (catalogReqSeqRef.current !== reqId || latestAssetsSigRef.current !== reqSig) {
          return;
        }
        loadedCatalogKeyRef.current = requestKey;
        setInfo(res);
        setLoadError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (catalogReqSeqRef.current !== reqId || latestAssetsSigRef.current !== reqSig) {
          return;
        }
        const msg = err instanceof Error ? err.message : String(err || "RPC error");
        setLoadError(msg);
        setLoading(false);
      });
    return () => {
      if (catalogReqSeqRef.current === reqId) {
        catalogReqSeqRef.current += 1;
      }
    };
  }, [showLicenses, installedAssetsSignature, reloadNonce]);

  const closeDocument = useCallback(() => {
    docReqSeqRef.current += 1;
    selectedDocIdRef.current = null;
    setSelected(null);
    setReaderView(null);
    setDocError(null);
    setDocLoading(false);
    setLastSliceReq(null);
  }, []);

  const fetchDocumentSlice = useCallback(
    async (docId: string, offset: number, append: boolean) => {
      const reqId = ++docReqSeqRef.current;
      const reqSig = latestAssetsSigRef.current;
      setDocLoading(true);
      setDocError(null);
      setLastSliceReq({ docId, offset, append });
      try {
        const page: LicenseDocumentPage = await getLicenseDocument(docId, offset, LICENSE_PAGE_CHARS);
        if (
          docReqSeqRef.current !== reqId ||
          latestAssetsSigRef.current !== reqSig ||
          selectedDocIdRef.current !== docId
        ) {
          return;
        }
        if (page.docId !== docId || page.offset !== offset) {
          setDocError("Mismatched license document page response");
          setDocLoading(false);
          return;
        }
        setLastSliceReq(null);
        setReaderView((prev) => {
          if (
            append &&
            prev &&
            prev.docId === page.docId &&
            prev.viewEnd === page.offset &&
            prev.content.length + page.content.length <= MAX_INLINE_APPEND_CHARS
          ) {
            return {
              docId: page.docId,
              title: page.title || prev.title,
              content: prev.content + page.content,
              viewStart: prev.viewStart,
              viewEnd: page.nextOffset,
              totalChars: page.totalChars,
              hasMore: page.hasMore,
            };
          }
          return {
            docId: page.docId,
            title: page.title,
            content: page.content,
            viewStart: page.offset,
            viewEnd: page.nextOffset,
            totalChars: page.totalChars,
            hasMore: page.hasMore,
          };
        });
        setDocLoading(false);
      } catch (err: unknown) {
        if (
          docReqSeqRef.current !== reqId ||
          latestAssetsSigRef.current !== reqSig ||
          selectedDocIdRef.current !== docId
        ) {
          return;
        }
        const msg = err instanceof Error ? err.message : String(err || "RPC error");
        setDocError(msg);
        setDocLoading(false);
      }
    },
    [],
  );

  const openDocument = useCallback(
    (target: SelectedReaderTarget) => {
      selectedDocIdRef.current = target.docId;
      setSelected(target);
      setReaderView(null);
      setDocError(null);
      void fetchDocumentSlice(target.docId, 0, false);
    },
    [fetchDocumentSlice],
  );

  useEffect(() => {
    if (state?.mirrorPrefix !== undefined) {
      setPrefixInput(state.mirrorPrefix);
    }
  }, [state?.mirrorPrefix]);

  if (selected) {
    const totalChars = readerView?.totalChars ?? 0;
    const viewStart = readerView?.viewStart ?? 0;
    const viewEnd = readerView?.viewEnd ?? 0;
    const totalPages = Math.max(1, Math.ceil(Math.max(1, totalChars) / LICENSE_PAGE_CHARS));
    const currentPage = Math.min(totalPages, Math.floor(viewStart / LICENSE_PAGE_CHARS) + 1);
    const canPrev = viewStart > 0 && !docLoading;
    const canNext = Boolean(readerView?.hasMore) && !docLoading;
    const canAppend =
      Boolean(readerView?.hasMore) &&
      !docLoading &&
      (readerView?.content.length ?? 0) + LICENSE_PAGE_CHARS <= MAX_INLINE_APPEND_CHARS;

    return (
      <Card
        title={readerView?.title || selected.title}
        right={
          <ActionButton variant="primary" onClick={closeDocument}>
            {t("licensesBackList")}
          </ActionButton>
        }
      >
        {selected.subDocs && selected.subDocs.length > 1 && (
          <FocusGrid className="kb-lic-subdocs">
            <ActionButton
              variant={selected.docId === selected.rootDocId ? "primary" : "default"}
              onClick={() => openDocument({ ...selected, docId: selected.rootDocId })}
            >
              {t("licensesCombinedDoc")}
            </ActionButton>
            {selected.subDocs.map((sd) => (
              <ActionButton
                key={sd.docId}
                variant={selected.docId === sd.docId ? "primary" : "default"}
                onClick={() => openDocument({ ...selected, docId: sd.docId })}
              >
                {sd.title} ({sd.totalChars.toLocaleString()})
              </ActionButton>
            ))}
          </FocusGrid>
        )}

        <div className="kb-lic-reader-bar">
          <div className="kb-lic-badges">
            <span className="kb-mono-tag">
              {totalChars > 0
                ? t("licensesRangeFmt", {
                    start: (viewStart + 1).toLocaleString(),
                    end: viewEnd.toLocaleString(),
                    total: totalChars.toLocaleString(),
                  })
                : t("licensesCharsFmt", { count: 0 })}
            </span>
            {totalPages > 1 && (
              <span className="kb-mono-tag">
                {t("licensesPageFmt", { page: currentPage, pages: totalPages })}
              </span>
            )}
          </div>
          {(viewStart > 0 || readerView?.hasMore) && (
            <FocusGrid style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <ActionButton
                disabled={!canPrev}
                onClick={() =>
                  void fetchDocumentSlice(selected.docId, Math.max(0, viewStart - LICENSE_PAGE_CHARS), false)
                }
              >
                {t("licensesPrevPage")}
              </ActionButton>
              {canAppend && (
                <ActionButton
                  onClick={() => void fetchDocumentSlice(selected.docId, viewEnd, true)}
                >
                  {t("licensesLoadMore")}
                </ActionButton>
              )}
              <ActionButton
                variant="primary"
                disabled={!canNext}
                onClick={() => void fetchDocumentSlice(selected.docId, viewEnd, false)}
              >
                {t("licensesNextPage")}
              </ActionButton>
            </FocusGrid>
          )}
        </div>

        {docError && (
          <div className="kb-lic-error-box" style={{ marginBottom: 8 }}>
            <span>{t("licensesLoadFailedFmt", { error: docError })}</span>
            <ActionButton
              variant="primary"
              onClick={() => {
                const retryDocId = lastSliceReq?.docId || selected.docId;
                const retryOffset = lastSliceReq?.offset ?? 0;
                const retryAppend = lastSliceReq?.append ?? false;
                void fetchDocumentSlice(retryDocId, retryOffset, retryAppend);
              }}
            >
              {t("licensesRetry")}
            </ActionButton>
          </div>
        )}

        <div className="kb-code-reader">
          {docLoading && !readerView
            ? t("licensesDocLoading")
            : readerView?.content || t("licensesNoDetails")}
        </div>
      </Card>
    );
  }

  const activeMirror = (state?.mirrorPrefix || "").trim();
  const downloadRegionMode: DownloadRegionMode = state?.downloadRegion || "auto";
  const effectiveDownloadRegion = state?.effectiveDownloadRegion ?? (activeMirror ? "cn" : "global");
  const regionSwitchDisabled = actionBusy || state?.task?.status === "running";
  const externalWebReady = canNavigateExternalWeb();

  return (
    <>
      <UpdatePanel />
      <StorageUsagePanel state={state} actionBusy={actionBusy} runAction={runAction} />
      <DiagnosticsPanel />

      {runAction && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <FocusGrid style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
            <ActionButton variant="ghost" onClick={() => setShowRescue((prev) => !prev)}>
              {showRescue ? t("mirrorRescueHide") : t("mirrorRescueToggle")}
            </ActionButton>
            <ActionButton
              variant="ghost"
              onClick={() => setShowLicenses((prev) => !prev)}
              ariaLabel={showLicenses ? t("licensesSectionToggleHide") : t("licensesSectionToggleShow")}
            >
              <FaFileContract aria-hidden="true" />{" "}
              {showLicenses ? t("licensesSectionToggleHide") : t("licensesSectionToggleShow")}{" "}
              {showLicenses ? <FaChevronUp aria-hidden="true" /> : <FaChevronDown aria-hidden="true" />}
            </ActionButton>
          </FocusGrid>

          {showRescue && (
            <div
              ref={rescueBoxRef}
              data-kb-mirror-rescue="1"
              onFocusCapture={(ev) => {
                const tag = (ev.target as HTMLElement | null)?.tagName;
                if (tag === "INPUT" || tag === "TEXTAREA") {
                  rescueInputFocusedRef.current = true;
                  scheduleRescueLift();
                }
              }}
              onBlurCapture={() => {
                window.setTimeout(() => {
                  const activeEl = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
                  const box = rescueBoxRef.current;
                  const stillInInput = Boolean(
                    box && activeEl && box.contains(activeEl) && (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA"),
                  );
                  if (!stillInInput) {
                    rescueInputFocusedRef.current = false;
                    clearLiftTimers();
                    clearRescueLiftPadding();
                  }
                }, 40);
              }}
            >
              <Card
                title={t("mirrorRescueToggle")}
                right={
                  <StatusPill ok={true}>
                    {effectiveDownloadRegion === "cn"
                      ? t("mirrorRegionEffectiveCn")
                      : t("mirrorRegionEffectiveGlobal")}
                  </StatusPill>
                }
              >
                <div className="kb-bento-tile" style={{ marginBottom: 10 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <span className="kb-list-title">{t("mirrorRegionLabel")}</span>
                    <SegmentedSwitch
                      value={downloadRegionMode}
                      disabled={regionSwitchDisabled}
                      options={[
                        { id: "auto", label: t("mirrorRegionAuto") },
                        { id: "cn", label: t("mirrorRegionCn") },
                        { id: "global", label: t("mirrorRegionGlobal") },
                      ]}
                      onChange={(val) => void runAction(() => setDownloadRegion(val as DownloadRegionMode))}
                    />
                  </div>
                  <div className="kb-list-desc" style={{ marginTop: 4 }}>
                    {t("mirrorRegionHint")}
                  </div>
                </div>
                <div className="kb-list-desc" style={{ marginBottom: 6 }}>
                  {t("mirrorRescueHint")}
                </div>
                <div className="kb-muted" style={{ marginBottom: 8 }}>
                  {activeMirror ? t("mirrorRescueActive", { url: activeMirror }) : t("mirrorRescueDefault")}
                </div>
                <TextInputField
                  label={t("mirrorRescueLabel")}
                  prefix="HTTPS"
                  mono
                  value={prefixInput}
                  placeholder={t("mirrorRescuePlaceholder")}
                  onChange={(next) => {
                    setPrefixInput(next);
                    liftRescueAboveKeyboard("auto");
                  }}
                  onEnter={() => void runAction(() => setMirrorPrefix(prefixInput.trim()))}
                />
                <FocusGrid style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 8 }}>
                  {activeMirror && (
                    <ActionButton
                      onClick={() => {
                        setPrefixInput("");
                        void runAction(() => setMirrorPrefix(""));
                      }}
                    >
                      {t("mirrorRescueClear")}
                    </ActionButton>
                  )}
                  <ActionButton
                    variant="primary"
                    onClick={() => void runAction(() => setMirrorPrefix(prefixInput.trim()))}
                  >
                    {t("mirrorRescueSave")}
                  </ActionButton>
                </FocusGrid>
              </Card>
            </div>
          )}
        </div>
      )}

      {!runAction && (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <ActionButton
            variant="ghost"
            onClick={() => setShowLicenses((prev) => !prev)}
            ariaLabel={showLicenses ? t("licensesSectionToggleHide") : t("licensesSectionToggleShow")}
          >
            <FaFileContract aria-hidden="true" />{" "}
            {showLicenses ? t("licensesSectionToggleHide") : t("licensesSectionToggleShow")}{" "}
            {showLicenses ? <FaChevronUp aria-hidden="true" /> : <FaChevronDown aria-hidden="true" />}
          </ActionButton>
        </div>
      )}

      {showLicenses && (
        <>
          {loadError && (
            <Card title={t("statusError")}>
              <div className="kb-lic-error-box">
                <span>{t("licensesLoadFailedFmt", { error: loadError })}</span>
                <ActionButton
                  variant="primary"
                  onClick={() => {
                    setLoadError(null);
                    setReloadNonce((n) => n + 1);
                  }}
                >
                  {t("licensesRetry")}
                </ActionButton>
              </div>
            </Card>
          )}

          <Card title={t("licensesPlugin")}>
            {loading && !info ? (
              <EmptyState>{t("licensesLoading")}</EmptyState>
            ) : info?.pluginNotices?.length ? (
              <FocusGrid
                className="kb-studio-grid-2"
                focusable={Boolean(
                  info.pluginNotices.some(
                    (item) => Boolean(item.docId) || (externalWebReady && isHttpUrl(item.source)),
                  ),
                )}
              >
                {info.pluginNotices.map((item) => {
                  const firstAttrLine = (item.attribution || "").split("\n")[0];
                  return (
                    <div className="kb-bento-tile" key={item.id}>
                      <div className="kb-lic-meta-row">
                        <span className="kb-list-title">
                          {item.name}
                          {item.version ? ` ${item.version}` : ""}
                        </span>
                        <span className="kb-lic-badges">
                          {item.host && <span className="kb-lic-badge-host">{t("licensesHostBadge")}</span>}
                          <span className="kb-mono-tag">{item.license}</span>
                        </span>
                      </div>
                      {firstAttrLine && <div className="kb-lic-attr">{firstAttrLine}</div>}
                      <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px" }}>
                        {item.source}
                      </div>
                      <div className="kb-lic-meta-row" style={{ marginTop: 2 }}>
                        <span className="kb-muted" style={{ fontSize: "9px" }}>
                          {t("licensesCharsFmt", { count: (item.totalChars || 0).toLocaleString() })}
                        </span>
                        {(item.docId || (externalWebReady && isHttpUrl(item.source))) && (
                          <FocusGrid style={{ display: "flex", justifyContent: "flex-end", gap: 6, flexWrap: "wrap" }}>
                            {externalWebReady && isHttpUrl(item.source) && (
                              <ActionButton onClick={() => void openExternalWeb(item.source)}>
                                <FaExternalLinkAlt aria-hidden="true" /> {t("licensesOpenLink")}
                              </ActionButton>
                            )}
                            {item.docId && (
                              <ActionButton
                                onClick={() =>
                                  openDocument({
                                    docId: item.docId,
                                    rootDocId: item.docId,
                                    title: `${item.name} (${item.license})`,
                                    subDocs: item.documents,
                                  })
                                }
                              >
                                {t("licensesRead")}
                              </ActionButton>
                            )}
                          </FocusGrid>
                        )}
                      </div>
                    </div>
                  );
                })}
              </FocusGrid>
            ) : (
              <EmptyState>{t("commonNone")}</EmptyState>
            )}
            {info?.sourceArchive && (
              <div className="kb-bento-tile" style={{ marginTop: 8 }}>
                <div className="kb-lic-meta-row">
                  <span className="kb-list-title">{t("licensesSourceArchiveTitle")}</span>
                  <span className="kb-mono-tag">{info.sourceArchive.name}</span>
                </div>
                <div className="kb-list-desc">{t("licensesSourceArchiveHint")}</div>
                <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px", marginTop: 2 }}>
                  {info.sourceArchive.url}
                </div>
                {externalWebReady && isHttpUrl(info.sourceArchive.url) && (
                  <FocusGrid style={{ display: "flex", justifyContent: "flex-end", marginTop: 4 }}>
                    <ActionButton onClick={() => void openExternalWeb(info.sourceArchive?.url || "")}>
                      <FaExternalLinkAlt aria-hidden="true" /> {t("licensesOpenLink")}
                    </ActionButton>
                  </FocusGrid>
                )}
              </div>
            )}
          </Card>

          <Card title={t("licensesOptionalAssets")}>
            {info?.optionalAssets?.length ? (
              <FocusGrid
                className="kb-studio-grid-2"
                focusable={Boolean(externalWebReady && info.optionalAssets.some((a) => isHttpUrl(a.source)))}
              >
                {info.optionalAssets.map((asset) => (
                  <div className="kb-bento-tile" key={asset.id}>
                    <div className="kb-lic-meta-row">
                      <span className="kb-list-title">
                        {asset.name}
                        {asset.version ? ` (${asset.version})` : ""}
                      </span>
                      <span className="kb-lic-badges">
                        <span className={asset.installed ? "kb-lic-badge-installed" : "kb-lic-badge-missing"}>
                          {asset.installed ? t("licensesInstalledBadge") : t("licensesUninstalledBadge")}
                        </span>
                        <span className="kb-mono-tag">{asset.license}</span>
                      </span>
                    </div>
                    <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px" }}>
                      {asset.source}
                    </div>
                    {externalWebReady && isHttpUrl(asset.source) && (
                      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 4 }}>
                        <ActionButton onClick={() => void openExternalWeb(asset.source)}>
                          <FaExternalLinkAlt aria-hidden="true" /> {t("licensesOpenLink")}
                        </ActionButton>
                      </div>
                    )}
                  </div>
                ))}
              </FocusGrid>
            ) : (
              <EmptyState>{loading ? t("licensesLoading") : t("commonNone")}</EmptyState>
            )}
          </Card>

          <Card title={t("licensesRepos")}>
            {info?.repositories.length ? (
              <FocusGrid
                className="kb-studio-grid-2"
                focusable={Boolean(
                  info.repositories.some(
                    (r) => Boolean(r.documents?.length) || (externalWebReady && isHttpUrl(r.url)),
                  ),
                )}
              >
                {info.repositories.map((item) => (
                  <div className="kb-bento-tile" key={item.id}>
                    <div className="kb-lic-meta-row">
                      <span className="kb-list-title">{item.name}</span>
                      <span className="kb-lic-badges">
                        {item.installed && (
                          <span className="kb-lic-badge-installed">{t("licensesInstalledBadge")}</span>
                        )}
                        <span className="kb-mono-tag">{item.license}</span>
                      </span>
                    </div>
                    <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px" }}>
                      {item.url}
                    </div>
                    {(Boolean(item.documents?.length) || (externalWebReady && isHttpUrl(item.url))) && (
                      <FocusGrid style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end", marginTop: 4 }}>
                        {externalWebReady && isHttpUrl(item.url) && (
                          <ActionButton onClick={() => void openExternalWeb(item.url)}>
                            <FaExternalLinkAlt aria-hidden="true" /> {t("licensesOpenLink")}
                          </ActionButton>
                        )}
                        {item.documents?.map((doc) => (
                          <ActionButton
                            key={doc.docId}
                            onClick={() =>
                              openDocument({
                                docId: doc.docId,
                                rootDocId: doc.docId,
                                title: `${item.name} — ${doc.name}`,
                              })
                            }
                          >
                            {t("licensesReadFileFmt", { name: doc.name })} ({doc.totalChars.toLocaleString()})
                          </ActionButton>
                        ))}
                      </FocusGrid>
                    )}
                  </div>
                ))}
              </FocusGrid>
            ) : (
              <EmptyState>{loading ? t("licensesLoading") : t("commonNone")}</EmptyState>
            )}
          </Card>

          <Card title={t("licensesRuntime")}>
            {info?.runtimeFiles.length ? (
              <FocusGrid className="kb-studio-grid-2">
                {info.runtimeFiles.map((item) => {
                  const docId = item.docId || "";
                  return (
                    <div className="kb-bento-tile" key={docId || item.name}>
                      <div className="kb-lic-meta-row">
                        <span className="kb-list-title">{item.name}</span>
                        {typeof item.totalChars === "number" && (
                          <span className="kb-mono-tag">
                            {t("licensesCharsFmt", { count: item.totalChars.toLocaleString() })}
                          </span>
                        )}
                      </div>
                      <div className="kb-list-desc">{item.excerpt.slice(0, 140)}</div>
                      {docId && (
                        <div style={{ display: "flex", justifyContent: "flex-end" }}>
                          <ActionButton
                            onClick={() =>
                              openDocument({
                                docId,
                                rootDocId: docId,
                                title: item.name,
                              })
                            }
                          >
                            {t("licensesRead")}
                          </ActionButton>
                        </div>
                      )}
                    </div>
                  );
                })}
              </FocusGrid>
            ) : (
              <EmptyState>{t("licensesNotInstalled")}</EmptyState>
            )}
          </Card>
        </>
      )}
    </>
  );
}
