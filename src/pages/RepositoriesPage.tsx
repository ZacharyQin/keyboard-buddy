import { useEffect, useMemo, useRef, useState } from "react";
import { FaCheck, FaDownload, FaSyncAlt, FaTools, FaTrashAlt } from "react-icons/fa";
import {
  activateRepo,
  bootstrapCoreEngine,
  getCustomPhrases,
  installAndActivateRepo,
  installBundle,
  redeployRime,
  removeBundle,
  removeCustomPhrase,
  removeRuntimeBundle,
  saveCustomPhrase,
  setBundleEnabled,
  setEnabled,
  uninstallRepo,
  updateRepo,
} from "../backend";
import { DownloadTaskControls, isTaskMatchingTarget } from "../DownloadTaskControls";
import {
  ActionButton,
  Card,
  confirmDestructive,
  EmptyState,
  FocusGrid,
  SegmentedSwitch,
  StatusPill,
  TextInputField,
  ToggleRow,
} from "../components";
import {
  CustomPhraseIcon,
  LexiconSparkIcon,
  MoegirlAddonIcon,
  RimeCoreBootstrapIcon,
  RimeRuntimeChipIcon,
  RimeSchemaIcon,
  RimeWorkspaceIcon,
  WanxiangGramIcon,
} from "../FeatureIcons";
import { t } from "../i18n";
import {
  canConfigureLexiconAssets,
  computeAssetUninstallPlan,
  computePrimaryRepoUninstallCascadeKeys,
  formatCompactSize,
  isCoreEngineReady,
  isWanxiangGramEffectivelyActive,
  isWanxiangGramTaskMessage,
  WANXIANG_GRAM_BUNDLE_ID,
} from "../oskState";
import type { PhraseItem, PluginState, RepoItem } from "../types";

export function RepositoriesPage({
  state,
  loading = false,
  refresh,
  runAction,
}: {
  state: PluginState | null;
  loading?: boolean;
  refresh?: () => Promise<unknown>;
  runAction: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const [showMaint, setShowMaint] = useState(false);
  const [pendingTarget, setPendingTarget] = useState<string>("");
  const [updateFeedback, setUpdateFeedback] = useState<Record<string, "up-to-date" | "updated">>({});
  const feedbackTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const mountedRef = useRef(true);
  const [phrases, setPhrases] = useState<PhraseItem[]>([]);
  const [word, setWord] = useState("");
  const [code, setCode] = useState("");
  const [weight, setWeight] = useState("100000");

  useEffect(() => {
    mountedRef.current = true;
    void getCustomPhrases().then(setPhrases).catch(() => undefined);
    return () => {
      mountedRef.current = false;
      for (const timer of Object.values(feedbackTimersRef.current)) {
        clearTimeout(timer);
      }
      feedbackTimersRef.current = {};
    };
  }, []);

  const schemaPacks = useMemo(() => (state?.repositories || []).filter((repo) => repo.kind === "schema-pack"), [state]);
  const addons = useMemo(() => (state?.repositories || []).filter((repo) => repo.kind === "dict-addon"), [state]);
  const activeSchemaRepo = useMemo(
    () => schemaPacks.find((repo) => repo.id === state?.activeRepoId) || schemaPacks.find((repo) => repo.active),
    [schemaPacks, state?.activeRepoId],
  );

  const taskRunning = state?.task?.status === "running";
  const coreReady = isCoreEngineReady(state);
  const lexiconAssetsUnlocked = canConfigureLexiconAssets(state);

  const runTracked = (targetId: string, fn: () => Promise<unknown>) => {
    setPendingTarget(targetId);
    void runAction(fn).finally(() => setPendingTarget(""));
  };

  const triggerRepoUpdate = (repoId: string, runUpdate: () => Promise<PluginState> = () => updateRepo(repoId)) => {
    const existingTimer = feedbackTimersRef.current[repoId];
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
      delete feedbackTimersRef.current[repoId];
    }
    setUpdateFeedback((prev) => {
      if (!(repoId in prev)) return prev;
      const copy = { ...prev };
      delete copy[repoId];
      return copy;
    });
    runTracked(repoId, async () => {
      const next = await runUpdate();
      const phase = next?.task?.phase;
      if (mountedRef.current && (phase === "up_to_date" || phase === "done")) {
        setUpdateFeedback((prev) => ({
          ...prev,
          [repoId]: phase === "up_to_date" ? "up-to-date" : "updated",
        }));
        feedbackTimersRef.current[repoId] = setTimeout(() => {
          delete feedbackTimersRef.current[repoId];
          setUpdateFeedback((prev) => {
            if (!(repoId in prev)) return prev;
            const copy = { ...prev };
            delete copy[repoId];
            return copy;
          });
        }, 12000);
      }
      return next;
    });
  };

  const renderUpdateBtn = (
    targetId: string,
    isThisBusy: boolean,
    runUpdate: () => Promise<PluginState>,
    targetTitle?: string,
    defaultResumable = false,
    actionKind?: string,
  ) => {
    const fb = !isThisBusy ? updateFeedback[targetId] : undefined;
    const label = fb
      ? fb === "up-to-date"
        ? t("updaterUpToDate")
        : t("repoUpdatedShortBtn")
      : isThisBusy
        ? t("repoUpdatingBtn")
        : t("repoUpdateShortBtn");
    return (
      <DownloadTaskControls
        targetId={targetId}
        actionKind={actionKind}
        task={state?.task}
        optimisticBusy={pendingTarget === targetId && Boolean(actionKind)}
        defaultResumable={defaultResumable}
        onResume={() => triggerRepoUpdate(targetId, runUpdate)}
        idleNode={
          <ActionButton
            variant={fb ? "active" : "ghost"}
            disabled={taskRunning}
            ariaLabel={targetTitle ? `${label} ${targetTitle}` : undefined}
            onClick={() => triggerRepoUpdate(targetId, runUpdate)}
          >
            {fb ? <FaCheck aria-hidden="true" /> : <FaSyncAlt aria-hidden="true" />} {label}
          </ActionButton>
        }
      />
    );
  };

  const renderRepoUpdateBtn = (repo: RepoItem, isThisBusy: boolean) =>
    renderUpdateBtn(repo.id, isThisBusy, () => updateRepo(repo.id), repo.name, false, "repo_update");

  const canSavePhrase = Boolean(word.trim() && code.trim());
  const savePhrase = () => {
    if (!canSavePhrase) return;
    void runAction(async () => {
      const next = await saveCustomPhrase(word.trim(), code.trim(), Number(weight) || 100000);
      setPhrases(next);
      setWord("");
      setCode("");
      return next;
    });
  };

  const removePhrase = (item: PhraseItem) =>
    confirmDestructive({
      title: t("phraseDeleteTitle"),
      description: t("phraseDeleteDesc"),
      okText: t("commonDelete"),
      cancelText: t("commonCancel"),
      onConfirm: () =>
        void runAction(async () => {
          const next = await removeCustomPhrase(item.word, item.code);
          setPhrases(next);
          return next;
        }),
    });

  const weightTier = weight === "200000" ? "200000" : weight === "10000" ? "10000" : "100000";
  const tierLabel = (w: number) =>
    w >= 180000 ? t("phrasePresetTop") : w <= 20000 ? t("phrasePresetLow") : t("phrasePresetNormal");

  if (!state) {
    return (
      <Card
        title={loading ? t("statusConnecting") : t("statusDisconnected")}
        right={
          !loading && refresh ? (
            <ActionButton variant="primary" onClick={() => void refresh()}>
              <FaSyncAlt aria-hidden="true" /> {t("statusReconnect")}
            </ActionButton>
          ) : undefined
        }
      >
        <div className="kb-list-desc">{loading ? t("commonLoading") : t("statusDisconnectedDesc")}</div>
      </Card>
    );
  }

  const taskPaused = state.task?.status === "paused";
  const renderProgressBlock = (optimisticBusy = false, allowPaused = false) => {
    const activeShow = taskRunning || (allowPaused && taskPaused) || optimisticBusy;
    if (!activeShow) return null;
    const hasServerProgress = taskRunning || (allowPaused && taskPaused);
    const pct = hasServerProgress ? Math.max(4, Math.min(100, state.task.progress || 8)) : 6;
    const msg = (hasServerProgress && state.task.message) ? state.task.message : t("assetDownloading");
    return (
      <div style={{ marginTop: 8 }}>
        <div className="kb-progress">
          <span style={{ width: `${pct}%` }} />
        </div>
        <div
          className="kb-muted"
          style={{
            marginTop: 4,
            display: "flex",
            justifyContent: "space-between",
            gap: 8,
            color: allowPaused && taskPaused ? "#f6c177" : undefined,
          }}
        >
          <span>{msg}</span>
          <span>{pct}%</span>
        </div>
      </div>
    );
  };

  const renderWanxiangGram = () => {
    const gramBundle = (state.bundles || []).find((b) => b.id === WANXIANG_GRAM_BUNDLE_ID);
    const gramPlan = computeAssetUninstallPlan(state, WANXIANG_GRAM_BUNDLE_ID);
    const effectiveRegion = state.effectiveDownloadRegion ?? (state.mirrorPrefix ? "cn" : "global");
    const dlSizeText = formatCompactSize(gramBundle?.expectedSize || 383997996);
    const diskSizeText = formatCompactSize(gramBundle?.unpackedSize || 384020000);
    const taskMsg = state.task.message || "";
    const taskMsgLower = taskMsg.toLowerCase();
    const gramBundleNameLower = (gramBundle?.name || "").trim().toLowerCase();
    const gramMsgFallback =
      taskRunning &&
      (isWanxiangGramTaskMessage(taskMsg) ||
        (gramBundleNameLower.length > 0 && taskMsgLower.includes(gramBundleNameLower)) ||
        taskMsgLower.includes(t("gramModelTitle").toLowerCase()) ||
        taskMsgLower.includes(t("storageCatRimeGrammar").toLowerCase()) ||
        taskMsgLower.includes(t("gramTaskKeyword").toLowerCase()));
    const isGramBusy =
      pendingTarget === WANXIANG_GRAM_BUNDLE_ID ||
      isTaskMatchingTarget(state.task, WANXIANG_GRAM_BUNDLE_ID, undefined, gramMsgFallback);

    const confirmRemoveGram = () =>
      confirmDestructive({
        title: t("storageAssetGramRemoveTitle"),
        description: t("storageAssetGramRemoveDesc"),
        cascadeItems: gramPlan.cascadeKeys.map((k) => t(k)),
        okText: gramPlan.hasResidue ? t("storageCleanResidueBtn") : t("storageUninstallBtn"),
        cancelText: t("commonCancel"),
        onConfirm: () => runTracked(WANXIANG_GRAM_BUNDLE_ID, () => removeBundle(WANXIANG_GRAM_BUNDLE_ID)),
      });

    if (!gramPlan.installed) {
      const unmanagedActive = isWanxiangGramEffectivelyActive(state);
      const iconActive = Boolean(isGramBusy || unmanagedActive);
      return (
        <div className="kb-bento-tile" key={WANXIANG_GRAM_BUNDLE_ID}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <div className="kb-u-minw0" style={{ flex: 1, display: "flex", alignItems: "center", gap: 10 }}>
              <span className={`kb-tile-icon ${iconActive ? "is-on" : "is-off"}`}>
                <WanxiangGramIcon active={iconActive} />
              </span>
              <div className="kb-u-minw0" style={{ flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span className="kb-list-title">{t("gramModelTitle")}</span>
                  <span className="kb-mono-tag">
                    {t("gramSizeCapsuleFmt", { download: dlSizeText, disk: diskSizeText })}
                  </span>
                  <span className="kb-preset-badge">
                    {effectiveRegion === "cn" ? t("gramMirrorBadgeCn") : t("gramMirrorBadgeGlobal")}
                  </span>
                  {gramPlan.hasResidue && <StatusPill ok={false}>{t("storageResidueBadge")}</StatusPill>}
                  {Boolean(state.unmanagedWanxiangGram) && (
                    <StatusPill ok={unmanagedActive}>{t("gramUnmanagedDetectedBadge")}</StatusPill>
                  )}
                </div>
                <div className="kb-list-desc" style={{ marginTop: 3 }}>
                  {t("gramModelDesc")}
                </div>
              </div>
            </div>
            <FocusGrid style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {gramPlan.hasResidue && (
                <ActionButton
                  variant="danger"
                  disabled={taskRunning}
                  ariaLabel={`${t("storageCleanResidueBtn")} ${t("gramModelTitle")}`}
                  onClick={confirmRemoveGram}
                >
                  <FaTrashAlt aria-hidden="true" /> {t("storageCleanResidueBtn")}
                </ActionButton>
              )}
              <DownloadTaskControls
                targetId={WANXIANG_GRAM_BUNDLE_ID}
                task={state.task}
                optimisticBusy={pendingTarget === WANXIANG_GRAM_BUNDLE_ID}
                defaultResumable={true}
                fallbackMatch={gramMsgFallback}
                onResume={() => runTracked(WANXIANG_GRAM_BUNDLE_ID, () => installBundle(WANXIANG_GRAM_BUNDLE_ID))}
                idleNode={
                  <ActionButton
                    variant="primary"
                    disabled={taskRunning}
                    onClick={() => runTracked(WANXIANG_GRAM_BUNDLE_ID, () => installBundle(WANXIANG_GRAM_BUNDLE_ID))}
                  >
                    <FaDownload aria-hidden="true" /> {t("assetDownloadPlainBtn")}
                  </ActionButton>
                }
              />
            </FocusGrid>
          </div>
          {isGramBusy && renderProgressBlock(pendingTarget === WANXIANG_GRAM_BUNDLE_ID, true)}
        </div>
      );
    }

    const displaySize = formatCompactSize(gramPlan.displayBytes);
    return (
      <div className={`kb-bento-tile${gramBundle?.enabled ? " highlight" : ""}`} key={WANXIANG_GRAM_BUNDLE_ID}>
        <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <ToggleRow
              bare
              iconActive={gramPlan.effectivelyActive}
              icon={<WanxiangGramIcon active={gramPlan.effectivelyActive} />}
              title={t("gramModelTitle")}
              badge={
                <>
                  {displaySize && <span className="kb-mono-tag">{displaySize}</span>}
                </>
              }
              description={
                gramPlan.effectivelyActive
                  ? t("gramInstalledEnabledDesc", { size: displaySize })
                  : gramBundle?.enabled
                    ? t("gramInstalledStandbyDesc", { size: displaySize })
                    : t("gramInstalledDisabledDesc", { size: displaySize })
              }
              checked={Boolean(gramBundle?.enabled)}
              disabled={taskRunning}
              onChange={(next) =>
                runTracked(WANXIANG_GRAM_BUNDLE_ID, () => setBundleEnabled(WANXIANG_GRAM_BUNDLE_ID, next))
              }
            />
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {renderUpdateBtn(
              WANXIANG_GRAM_BUNDLE_ID,
              isGramBusy,
              () => installBundle(WANXIANG_GRAM_BUNDLE_ID, "__check_update__"),
              t("gramModelTitle"),
              true,
              "bundle_update",
            )}
            <ActionButton
              variant="danger"
              disabled={taskRunning}
              onClick={confirmRemoveGram}
              ariaLabel={`${t("assetDeleteBtn")} ${t("gramModelTitle")}`}
            >
              <FaTrashAlt aria-hidden="true" /> {t("assetDeleteBtn")}
            </ActionButton>
          </div>
        </FocusGrid>
        {isGramBusy && renderProgressBlock(pendingTarget === WANXIANG_GRAM_BUNDLE_ID, true)}
      </div>
    );
  };

  const renderAddon = (repo: RepoItem) => {
    const addonBytes = (repo.diskBytes && repo.diskBytes > 0 ? repo.diskBytes : repo.estimatedSize) || 0;
    const sizeText = addonBytes ? formatCompactSize(addonBytes) : "";
    const addonFallback = taskRunning && state.task.message.includes(repo.name);
    const isThisBusy =
      pendingTarget === repo.id ||
      isTaskMatchingTarget(state.task, repo.id, undefined, addonFallback);
    const addonDefaultResumable = repo.id !== "deck-tech-gaming" && repo.id !== "steam-local-library";
    const isAddonEnabled = Boolean(repo.active || (state.enabledAddons || []).includes(repo.id));
    const addonCascadeKey = state.runtime.installed
      ? "repoAddonUninstallCascadeFmt"
      : "repoAddonUninstallOfflineCascadeFmt";
    const confirmRemove = () =>
      confirmDestructive({
        title: t("repoConfirmTitle"),
        description: t("repoConfirmDesc"),
        cascadeItems: isAddonEnabled ? [t(addonCascadeKey, { name: repo.name })] : undefined,
        okText: t("commonDelete"),
        cancelText: t("commonCancel"),
        onConfirm: () => runTracked(repo.id, () => uninstallRepo(repo.id)),
      });

    if (!repo.installed) {
      return (
        <div className="kb-bento-tile" key={repo.id}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <div className="kb-u-minw0" style={{ flex: 1, display: "flex", alignItems: "center", gap: 10 }}>
              <span className={`kb-tile-icon ${isThisBusy ? "is-on" : "is-off"}`}>
                <MoegirlAddonIcon repoId={repo.id} active={isThisBusy} />
              </span>
              <div className="kb-u-minw0" style={{ flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span className="kb-list-title">{repo.name}</span>
                  {repo.recommended && <span className="kb-preset-badge">{t("repoRecommended")}</span>}
                  {sizeText && <span className="kb-mono-tag">{sizeText}</span>}
                </div>
                <div className="kb-list-desc" style={{ marginTop: 3 }}>
                  {repo.description}
                </div>
              </div>
            </div>
            <FocusGrid style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <DownloadTaskControls
                targetId={repo.id}
                actionKind="repo"
                task={state.task}
                optimisticBusy={pendingTarget === repo.id}
                defaultResumable={addonDefaultResumable}
                fallbackMatch={addonFallback}
                onResume={() => runTracked(repo.id, () => installAndActivateRepo(repo.id))}
                idleNode={
                  <ActionButton
                    variant="primary"
                    disabled={taskRunning}
                    onClick={() => runTracked(repo.id, () => installAndActivateRepo(repo.id))}
                  >
                    <FaDownload aria-hidden="true" /> {t("assetDownloadPlainBtn")}
                  </ActionButton>
                }
              />
            </FocusGrid>
          </div>
          {isThisBusy && renderProgressBlock(pendingTarget === repo.id, true)}
        </div>
      );
    }

    const addonVisualOn = Boolean(repo.active && state.enabled);
    return (
      <div className={`kb-bento-tile${repo.active ? " highlight" : ""}`} key={repo.id}>
        <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <ToggleRow
              bare
              iconActive={addonVisualOn}
              icon={<MoegirlAddonIcon repoId={repo.id} active={addonVisualOn} />}
              title={repo.name}
              badge={
                <>
                  {repo.recommended && <span className="kb-preset-badge">{t("repoRecommended")}</span>}
                  {sizeText && <span className="kb-mono-tag">{sizeText}</span>}
                </>
              }
              description={repo.description}
              checked={Boolean(repo.active)}
              disabled={taskRunning}
              onChange={(next) => runTracked(repo.id, () => activateRepo(repo.id, next))}
            />
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {renderRepoUpdateBtn(repo, isThisBusy)}
            <ActionButton variant="danger" disabled={taskRunning} onClick={confirmRemove} ariaLabel={t("assetDeleteBtn")}>
              <FaTrashAlt aria-hidden="true" /> {t("assetDeleteBtn")}
            </ActionButton>
          </div>
        </FocusGrid>
        {isThisBusy && renderProgressBlock()}
      </div>
    );
  };

  const renderSchema = (repo: RepoItem) => {
    const sizeBytes = (repo.diskBytes && repo.diskBytes > 0 ? repo.diskBytes : repo.estimatedSize) || 0;
    const sizeText = sizeBytes ? formatCompactSize(sizeBytes) : "";
    const schemaFallback = taskRunning && state.task.message.includes(repo.name);
    const isThisBusy =
      pendingTarget === repo.id ||
      isTaskMatchingTarget(state.task, repo.id, undefined, schemaFallback);
    const schemaDefaultResumable = repo.id === "rime-ice";
    const isPrimarySelected = repo.id === state.activeRepoId || repo.active;
    const confirmRemove = () =>
      confirmDestructive({
        title: isPrimarySelected ? t("storageRepoPrimaryRemoveTitleFmt", { name: repo.name }) : t("repoConfirmTitle"),
        description: isPrimarySelected
          ? t("storageRepoPrimaryRemoveDescFmt", { id: repo.id })
          : t("storageRepoPrimaryInactiveRemoveDescFmt", { id: repo.id }),
        cascadeItems: isPrimarySelected
          ? computePrimaryRepoUninstallCascadeKeys(state).map((k) => t(k))
          : undefined,
        okText: t("commonDelete"),
        cancelText: t("commonCancel"),
        onConfirm: () => runTracked(repo.id, () => uninstallRepo(repo.id)),
      });

    const schemaVisualOn = Boolean((repo.active && state.enabled) || isThisBusy);
    return (
      <div className={`kb-bento-tile${repo.active ? " highlight" : ""}`} key={repo.id}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <div className="kb-u-minw0" style={{ flex: 1, display: "flex", alignItems: "center", gap: 10 }}>
            <span className={`kb-tile-icon ${schemaVisualOn ? "is-on" : "is-off"}`}>
              <RimeSchemaIcon repoId={repo.id} active={schemaVisualOn} />
            </span>
            <div className="kb-u-minw0" style={{ flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span className="kb-list-title">{repo.name}</span>
                {repo.recommended && <span className="kb-preset-badge">{t("repoRecommended")}</span>}
                {sizeText && <span className="kb-mono-tag">{sizeText}</span>}
              </div>
              <div className="kb-list-desc" style={{ marginTop: 3 }}>
                {repo.description}
              </div>
            </div>
          </div>

          <FocusGrid style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {!repo.installed ? (
              <DownloadTaskControls
                targetId={repo.id}
                actionKind="repo"
                task={state.task}
                optimisticBusy={pendingTarget === repo.id}
                defaultResumable={schemaDefaultResumable}
                fallbackMatch={schemaFallback}
                onResume={() => runTracked(repo.id, () => installAndActivateRepo(repo.id))}
                idleNode={
                  <ActionButton
                    variant="primary"
                    disabled={taskRunning}
                    onClick={() => runTracked(repo.id, () => installAndActivateRepo(repo.id))}
                  >
                    <FaDownload aria-hidden="true" /> {t("assetDownloadPlainBtn")}
                  </ActionButton>
                }
              />
            ) : repo.active ? (
              <>
                <StatusPill ok={Boolean(state.enabled)}>
                  {state.enabled ? t("repoActive") : t("commonDisabled")}
                </StatusPill>
                {renderRepoUpdateBtn(repo, isThisBusy)}
                <ActionButton variant="danger" disabled={taskRunning} onClick={confirmRemove} ariaLabel={t("assetDeleteBtn")}>
                  <FaTrashAlt aria-hidden="true" /> {t("assetDeleteBtn")}
                </ActionButton>
              </>
            ) : (
              <>
                <ActionButton
                  variant="primary"
                  disabled={taskRunning}
                  onClick={() => runTracked(repo.id, () => activateRepo(repo.id, true))}
                >
                  {t("assetSwitchBtn")}
                </ActionButton>
                {renderRepoUpdateBtn(repo, isThisBusy)}
                <ActionButton variant="danger" disabled={taskRunning} onClick={confirmRemove} ariaLabel={t("assetDeleteBtn")}>
                  <FaTrashAlt aria-hidden="true" /> {t("assetDeleteBtn")}
                </ActionButton>
              </>
            )}
          </FocusGrid>
        </div>
        {isThisBusy && renderProgressBlock(pendingTarget === repo.id, true)}
      </div>
    );
  };

  const isBootstrapTaskActive =
    pendingTarget === "bootstrap" ||
    isTaskMatchingTarget(state.task, "bootstrap", undefined, taskRunning && !pendingTarget);

  return (
    <>
      {!coreReady ? (
        <Card
          title={t("engineBootstrapTitle")}
          right={<span className="kb-preset-badge">{t("engineBootstrapRequiredTag")}</span>}
        >
          <div className="kb-bento-tile highlight">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <div className="kb-u-minw0" style={{ flex: "1 1 260px", display: "flex", alignItems: "center", gap: 10 }}>
                <span className="kb-tile-icon is-on">
                  <RimeCoreBootstrapIcon active={true} />
                </span>
                <div className="kb-u-minw0" style={{ flex: 1 }}>
                  <div className="kb-list-title">{t("engineBootstrapItems")}</div>
                  <div className="kb-list-desc" style={{ marginTop: 4 }}>
                    {t("engineBootstrapDesc")}
                  </div>
                </div>
              </div>
              <FocusGrid style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <DownloadTaskControls
                  targetId="bootstrap"
                  task={state.task}
                  optimisticBusy={pendingTarget === "bootstrap"}
                  defaultResumable={true}
                  fallbackMatch={taskRunning && !pendingTarget}
                  onResume={() => runTracked("bootstrap", () => bootstrapCoreEngine("rime-ice"))}
                  idleNode={
                    <ActionButton
                      variant="primary"
                      disabled={taskRunning}
                      onClick={() => runTracked("bootstrap", () => bootstrapCoreEngine("rime-ice"))}
                    >
                      <FaDownload aria-hidden="true" /> {t("engineBootstrapBtn")}
                    </ActionButton>
                  }
                />
              </FocusGrid>
            </div>
            {isBootstrapTaskActive && renderProgressBlock(pendingTarget === "bootstrap", true)}
          </div>
        </Card>
      ) : (
        <Card
          title={t("repoControl")}
          right={
            <div className="kb-u-row kb-u-gap-6">
              <StatusPill ok={Boolean(state.runtime.installed)}>
                librime {state.runtime.librimeVersion || "1.19"}
              </StatusPill>
              {activeSchemaRepo && <StatusPill ok={Boolean(state.enabled)}>{activeSchemaRepo.name}</StatusPill>}
            </div>
          }
        >
          <ToggleRow
            icon={<RimeRuntimeChipIcon active={Boolean(state.enabled)} />}
            title={t("repoEnabled")}
            description={t("repoEnabledDesc")}
            checked={Boolean(state.enabled)}
            disabled={taskRunning}
            onChange={(next) => runTracked("toggle-master", () => setEnabled(next))}
          />
          {pendingTarget === "toggle-master" || pendingTarget === "redeploy" || pendingTarget === "bootstrap" || (taskRunning && state.task.phase === "deploying") ? renderProgressBlock() : null}
        </Card>
      )}

      <Card title={t("engineSchemasTitle")} locked={!lexiconAssetsUnlocked} lockedReason={t("lockNeedCoreInit")}>
        {schemaPacks.length ? (
          <FocusGrid style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {schemaPacks.map(renderSchema)}
          </FocusGrid>
        ) : (
          <EmptyState>{t("commonNone")}</EmptyState>
        )}
      </Card>

      <Card title={t("engineEnhancementsTitle")} locked={!lexiconAssetsUnlocked} lockedReason={t("lockNeedCoreInit")}>
        <FocusGrid style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {renderWanxiangGram()}
          {addons.map(renderAddon)}
        </FocusGrid>
      </Card>

      <Card
        title={t("phraseSectionTitle")}
        locked={!lexiconAssetsUnlocked}
        lockedReason={t("lockNeedCoreInit")}
        right={
          <FocusGrid style={{ display: "flex", gap: 7, alignItems: "center", flexWrap: "wrap" }}>
            <StatusPill ok={phrases.length > 0}>{t("phraseSaved", { count: phrases.length })}</StatusPill>
            <SegmentedSwitch
              value={weightTier}
              options={[
                { id: "200000", label: t("phrasePresetTop") },
                { id: "100000", label: t("phrasePresetNormal") },
                { id: "10000", label: t("phrasePresetLow") },
              ]}
              onChange={(val) => setWeight(val)}
            />
            <ActionButton variant="primary" disabled={!canSavePhrase} onClick={savePhrase}>
              {t("phraseSave")}
            </ActionButton>
          </FocusGrid>
        }
      >
        <FocusGrid className="kb-studio-grid-2">
          <TextInputField
            label={t("phraseWord")}
            value={word}
            placeholder={t("phraseWordHint")}
            onChange={setWord}
            onEnter={savePhrase}
          />
          <TextInputField
            label={t("phraseCode")}
            prefix="PY"
            mono
            value={code}
            placeholder={t("phraseCodeHint")}
            onChange={setCode}
            onEnter={savePhrase}
          />
        </FocusGrid>

        {coreReady && !state.enabled && (
          <div className="kb-muted" style={{ marginTop: 8 }}>
            {t("phraseInactiveHint")}
          </div>
        )}

        {phrases.length > 0 ? (
          <FocusGrid className="kb-studio-grid-2" style={{ marginTop: 10 }}>
            {phrases.map((item) => (
              <div
                className="kb-bento-tile"
                key={`${item.code}:${item.word}`}
                style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}
              >
                <div className="kb-u-minw0" style={{ display: "flex", alignItems: "center", gap: 9, flex: 1 }}>
                  <span className={`kb-tile-icon ${coreReady && state.enabled ? "is-on" : "is-off"}`}>
                    <CustomPhraseIcon active={Boolean(coreReady && state.enabled)} />
                  </span>
                  <div className="kb-u-minw0">
                    <div className="kb-list-title">{item.word}</div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4, flexWrap: "wrap" }}>
                      <span className="kb-mono-tag">{item.code}</span>
                      <span className="kb-muted">{tierLabel(item.weight)}</span>
                    </div>
                  </div>
                </div>
                <ActionButton variant="danger" onClick={() => removePhrase(item)}>
                  <FaTrashAlt aria-hidden="true" /> {t("commonDelete")}
                </ActionButton>
              </div>
            ))}
          </FocusGrid>
        ) : (
          <div style={{ marginTop: 8 }}>
            <EmptyState>{t("phraseEmpty")}</EmptyState>
          </div>
        )}
      </Card>

      {coreReady && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <ActionButton variant="ghost" onClick={() => setShowMaint((prev) => !prev)}>
              <FaTools aria-hidden="true" />{" "}
              {showMaint ? t("engineMaintenanceHide") : t("engineMaintenanceToggle")}
            </ActionButton>
          </div>
          {showMaint && (
            <Card title={t("engineMaintenanceToggle")}>
              <FocusGrid className="kb-studio-grid-2" style={{ alignItems: "center" }}>
                <div className="kb-bento-tile" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div className="kb-u-minw0" style={{ display: "flex", alignItems: "center", gap: 9, flex: 1 }}>
                    <span className={`kb-tile-icon ${state.deployed ? "is-on" : "is-off"}`}>
                      <RimeWorkspaceIcon active={Boolean(state.deployed)} />
                    </span>
                    <div className="kb-u-minw0">
                      <div className="kb-list-title">{t("repoWorkspaceTile")}</div>
                      <div className="kb-muted">{t("repoWorkspaceDesc")}</div>
                    </div>
                  </div>
                  <ActionButton
                    disabled={taskRunning}
                    onClick={() => runTracked("redeploy", () => redeployRime())}
                  >
                    {t("repoRedeploy")}
                  </ActionButton>
                </div>
                <div className="kb-bento-tile" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div className="kb-u-minw0" style={{ display: "flex", alignItems: "center", gap: 9, flex: 1 }}>
                    <span className={`kb-tile-icon ${state.runtime.installed ? "is-on" : "is-off"}`}>
                      <RimeRuntimeChipIcon active={Boolean(state.runtime.installed)} />
                    </span>
                    <div className="kb-u-minw0">
                      <div className="kb-list-title">{t("qamRuntime")}</div>
                      <div className="kb-muted">librime {state.runtime.librimeVersion || t("commonUnknown")}</div>
                    </div>
                  </div>
                  <ActionButton
                    variant="danger"
                    disabled={taskRunning}
                    onClick={() =>
                      confirmDestructive({
                        title: t("runtimeRemoveTitle"),
                        description: t("runtimeRemoveDesc"),
                        cascadeItems: computeAssetUninstallPlan(state, "rime-runtime-only").cascadeKeys.map((k) => t(k)),
                        okText: t("runtimeRemove"),
                        cancelText: t("commonCancel"),
                        onConfirm: () => runTracked("remove-runtime", () => removeRuntimeBundle()),
                      })
                    }
                  >
                    <FaTrashAlt aria-hidden="true" /> {t("runtimeRemove")}
                  </ActionButton>
                </div>
              </FocusGrid>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
