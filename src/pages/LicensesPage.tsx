import { useEffect, useRef, useState } from "react";
import { FaChevronDown, FaChevronUp, FaExternalLinkAlt, FaFileContract } from "react-icons/fa";
import { getLicenses, setMirrorPrefix } from "../backend";
import { ActionButton, Card, EmptyState, FocusGrid, TextInputField } from "../components";
import { computeRescueScrollTop } from "../diagnosticsProbe";
import { t, useLocale } from "../i18n";
import { canNavigateExternalWeb, openExternalWeb } from "../navigation";
import type { LicenseInfo, PluginState } from "../types";
import { DiagnosticsPanel, StorageUsagePanel, UpdatePanel } from "./MaintenancePanels";

function isHttpUrl(raw: string | undefined): boolean {
  return typeof raw === "string" && /^https?:\/\//i.test(raw.trim());
}

export function LicensesPage({
  state,
  runAction,
}: {
  state?: PluginState | null;
  runAction?: (action: () => Promise<PluginState | void>) => Promise<void>;
} = {}) {
  const locale = useLocale();
  const [info, setInfo] = useState<LicenseInfo | null>(null);
  const [selected, setSelected] = useState<{ name: string; text: string } | null>(null);
  const [showLicenses, setShowLicenses] = useState(false);
  const [showRescue, setShowRescue] = useState(false);
  const [prefixInput, setPrefixInput] = useState(state?.mirrorPrefix || "");

  const rescueBoxRef = useRef<HTMLDivElement | null>(null);
  const liftTimersRef = useRef<number[]>([]);

  const clearLiftTimers = () => {
    for (const id of liftTimersRef.current) {
      window.clearTimeout(id);
    }
    liftTimersRef.current = [];
  };

  const liftRescueAboveKeyboard = (behavior: ScrollBehavior = "smooth") => {
    const box = rescueBoxRef.current;
    const scroller = (box?.closest(".kb-content") ??
      document.querySelector(".kb-fullpage .kb-content")) as HTMLElement | null;
    if (!box || !scroller) return;
    const boxRect = box.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const inputEl =
      (typeof box.querySelector === "function" ? (box.querySelector("input") as HTMLElement | null) : null) ?? box;
    const inputRect = inputEl.getBoundingClientRect();
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const vvBottom = vv ? (vv.offsetTop || 0) + vv.height : scrollerRect.bottom;
    const winH = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : scrollerRect.bottom;
    // Account for BOTH docked OSK (visualViewport shrinks) AND floating SteamOS OSK (~340px overlay at bottom)
    const floatingSafeTop = Math.max(scrollerRect.top + 96, winH - 350);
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
    if (typeof scroller.scrollTo === "function") {
      scroller.scrollTo({ top: targetTop, behavior });
    } else {
      scroller.scrollTop = targetTop;
    }
  };

  const scheduleRescueLift = () => {
    clearLiftTimers();
    liftRescueAboveKeyboard("smooth");
    liftTimersRef.current = [
      window.setTimeout(() => liftRescueAboveKeyboard("smooth"), 120),
      window.setTimeout(() => liftRescueAboveKeyboard("smooth"), 360),
    ];
  };

  useEffect(() => {
    const box = rescueBoxRef.current;
    const scroller = (box?.closest(".kb-content") ??
      (typeof document !== "undefined" ? document.querySelector(".kb-fullpage .kb-content") : null)) as HTMLElement | null;
    if (!showRescue) {
      clearLiftTimers();
      scroller?.classList.remove("kb-rescue-kb-lift");
      return;
    }
    scroller?.classList.add("kb-rescue-kb-lift");
    scheduleRescueLift();
    const onViewportResize = () => liftRescueAboveKeyboard("auto");
    window.addEventListener("resize", onViewportResize);
    window.visualViewport?.addEventListener("resize", onViewportResize);
    return () => {
      clearLiftTimers();
      window.removeEventListener("resize", onViewportResize);
      window.visualViewport?.removeEventListener("resize", onViewportResize);
      scroller?.classList.remove("kb-rescue-kb-lift");
    };
  }, [showRescue, locale]);

  useEffect(() => {
    if (!showLicenses || info) return;
    void getLicenses().then(setInfo).catch(() => undefined);
  }, [showLicenses, info]);

  useEffect(() => {
    if (state?.mirrorPrefix !== undefined) {
      setPrefixInput(state.mirrorPrefix);
    }
  }, [state?.mirrorPrefix]);

  if (selected) {
    return (
      <Card
        title={selected.name}
        right={
          <ActionButton variant="primary" onClick={() => setSelected(null)}>
            {t("licensesBackList")}
          </ActionButton>
        }
      >
        <div className="kb-code-reader">{selected.text || t("licensesNoDetails")}</div>
      </Card>
    );
  }

  const activeMirror = (state?.mirrorPrefix || "").trim();
  const externalWebReady = canNavigateExternalWeb();

  return (
    <>
      <UpdatePanel />
      <StorageUsagePanel state={state} runAction={runAction} />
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
              onFocusCapture={() => scheduleRescueLift()}
              onClick={() => liftRescueAboveKeyboard("smooth")}
            >
              <Card title={t("mirrorRescueToggle")}>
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
          <Card title={t("licensesPlugin")}>
            {info?.pluginNotices?.length ? (
              <FocusGrid
                className="kb-studio-grid-2"
                focusable={Boolean(
                  info.pluginNotices.some(
                    (item) => Boolean(item.text) || (externalWebReady && isHttpUrl(item.source)),
                  ),
                )}
              >
                {info.pluginNotices.map((item) => (
                  <div className="kb-bento-tile" key={item.id}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span className="kb-list-title">
                        {item.name}
                        {item.version ? ` ${item.version}` : ""}
                      </span>
                      <span className="kb-mono-tag">{item.license}</span>
                    </div>
                    <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px" }}>
                      {item.source}
                    </div>
                    {(item.text || (externalWebReady && isHttpUrl(item.source))) && (
                      <FocusGrid style={{ display: "flex", justifyContent: "flex-end", gap: 6, flexWrap: "wrap" }}>
                        {externalWebReady && isHttpUrl(item.source) && (
                          <ActionButton onClick={() => void openExternalWeb(item.source)}>
                            <FaExternalLinkAlt aria-hidden="true" /> {t("licensesOpenLink")}
                          </ActionButton>
                        )}
                        {item.text && (
                          <ActionButton
                            onClick={() => setSelected({ name: `${item.name} (${item.license})`, text: item.text })}
                          >
                            {t("licensesRead")}
                          </ActionButton>
                        )}
                      </FocusGrid>
                    )}
                  </div>
                ))}
              </FocusGrid>
            ) : (
              <EmptyState>{t("commonNone")}</EmptyState>
            )}
            {info?.sourceArchive && (
              <div className="kb-bento-tile" style={{ marginTop: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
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

          <Card title={t("licensesRepos")}>
            {info?.repositories.length ? (
              <FocusGrid
                className="kb-studio-grid-2"
                focusable={Boolean(externalWebReady && info.repositories.some((item) => isHttpUrl(item.url)))}
              >
                {info.repositories.map((item) => (
                  <div className="kb-bento-tile" key={item.id}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span className="kb-list-title">{item.name}</span>
                      <span className="kb-mono-tag">{item.license}</span>
                    </div>
                    <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px" }}>
                      {item.url}
                    </div>
                    {externalWebReady && isHttpUrl(item.url) && (
                      <div style={{ display: "flex", justifyContent: "flex-end" }}>
                        <ActionButton onClick={() => void openExternalWeb(item.url)}>
                          <FaExternalLinkAlt aria-hidden="true" /> {t("licensesOpenLink")}
                        </ActionButton>
                      </div>
                    )}
                  </div>
                ))}
              </FocusGrid>
            ) : (
              <EmptyState>{t("commonNone")}</EmptyState>
            )}
          </Card>

          <Card title={t("licensesRuntime")}>
            {info?.runtimeFiles.length ? (
              <FocusGrid className="kb-studio-grid-2">
                {info.runtimeFiles.map((item) => (
                  <div className="kb-bento-tile" key={item.name}>
                    <div className="kb-list-title">{item.name}</div>
                    <div className="kb-list-desc">{item.excerpt.slice(0, 140)}</div>
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                      <ActionButton onClick={() => setSelected({ name: item.name, text: item.excerpt })}>
                        {t("licensesRead")}
                      </ActionButton>
                    </div>
                  </div>
                ))}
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
