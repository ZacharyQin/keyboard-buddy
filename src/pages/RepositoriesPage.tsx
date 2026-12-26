import { useMemo, useState } from "react";
import { FaDownload, FaSyncAlt, FaTools, FaTrashAlt } from "react-icons/fa";
import {
  activateRepo,
  bootstrapCoreEngine,
  installAndActivateRepo,
  redeployRime,
  removeRuntimeBundle,
  setEnabled,
  uninstallRepo,
} from "../backend";
import { ActionButton, Card, confirmDestructive, EmptyState, FocusGrid, StatusPill, ToggleRow } from "../components";
import { t } from "../i18n";
import { formatBytes } from "../oskState";
import type { PluginState, RepoItem } from "../types";

export function RepositoriesPage({
  state,
  loading = false,
  refresh,
  runAction,
}: {
  state: PluginState | null;
  loading?: boolean;
  refresh?: () => Promise<unknown>;
  runAction: (action: () => Promise<PluginState | void>) => Promise<void>;
}) {
  const [showMaint, setShowMaint] = useState(false);
  const [pendingTarget, setPendingTarget] = useState<string>("");

  const schemaPacks = useMemo(() => (state?.repositories || []).filter((repo) => repo.kind === "schema-pack"), [state]);
  const addons = useMemo(() => (state?.repositories || []).filter((repo) => repo.kind === "dict-addon"), [state]);
  const activeSchemaRepo = useMemo(
    () => schemaPacks.find((repo) => repo.id === state?.activeRepoId) || schemaPacks.find((repo) => repo.active),
    [schemaPacks, state?.activeRepoId],
  );

  const taskRunning = state?.task?.status === "running";
  const coreReady = Boolean(state?.runtime.installed && state?.activeRepoId);

  const runTracked = (targetId: string, fn: () => Promise<PluginState | void>) => {
    setPendingTarget(targetId);
    void runAction(fn).finally(() => setPendingTarget(""));
  };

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

  const renderProgressBlock = () => {
    if (!taskRunning) return null;
    const pct = Math.max(4, Math.min(100, state.task.progress || 8));
    return (
      <div style={{ marginTop: 8 }}>
        <div className="kb-progress">
          <span style={{ width: `${pct}%` }} />
        </div>
        <div className="kb-muted" style={{ marginTop: 4, display: "flex", justifyContent: "space-between", gap: 8 }}>
          <span>{state.task.message || t("assetDownloading")}</span>
          <span>{pct}%</span>
        </div>
      </div>
    );
  };

  const renderAddon = (repo: RepoItem) => {
    const sizeText = repo.estimatedSize ? formatBytes(repo.estimatedSize) : "";
    const isThisBusy = taskRunning && (pendingTarget === repo.id || state.task.message.includes(repo.name));
    const confirmRemove = () =>
      confirmDestructive({
        title: t("repoConfirmTitle"),
        description: t("repoConfirmDesc"),
        okText: t("commonDelete"),
        cancelText: t("commonCancel"),
        onConfirm: () => runTracked(repo.id, () => uninstallRepo(repo.id)),
      });

    if (!repo.installed) {
      return (
        <div className="kb-bento-tile" key={repo.id}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <div className="kb-u-minw0" style={{ flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span className="kb-list-title">{repo.name}</span>
                {repo.recommended && <span className="kb-preset-badge">{t("repoRecommended")}</span>}
                <span className="kb-mono-tag">{repo.license}</span>
              </div>
              <div className="kb-list-desc" style={{ marginTop: 3 }}>
                {repo.description}
              </div>
            </div>
            <ActionButton
              variant="primary"
              disabled={taskRunning}
              onClick={() => runTracked(repo.id, () => installAndActivateRepo(repo.id))}
            >
              <FaDownload aria-hidden="true" />{" "}
              {sizeText ? t("assetDownloadBtn", { size: sizeText }) : t("assetDownloadPlainBtn")}
            </ActionButton>
          </div>
          {isThisBusy && renderProgressBlock()}
        </div>
      );
    }

    return (
      <div className={`kb-bento-tile${repo.active ? " highlight" : ""}`} key={repo.id}>
        <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <ToggleRow
              title={repo.name}
              description={repo.description}
              checked={Boolean(repo.active)}
              disabled={taskRunning}
              onChange={(next) => runTracked(repo.id, () => activateRepo(repo.id, next))}
            />
          </div>
          <ActionButton variant="danger" disabled={taskRunning} onClick={confirmRemove} ariaLabel={t("assetDeleteBtn")}>
            <FaTrashAlt aria-hidden="true" /> {t("assetDeleteBtn")}
          </ActionButton>
        </FocusGrid>
        {isThisBusy && renderProgressBlock()}
      </div>
    );
  };

  const renderSchema = (repo: RepoItem) => {
    const sizeText = repo.estimatedSize ? formatBytes(repo.estimatedSize) : "";
    const isThisBusy = taskRunning && (pendingTarget === repo.id || state.task.message.includes(repo.name));
    const confirmRemove = () =>
      confirmDestructive({
        title: t("repoConfirmTitle"),
        description: t("repoConfirmDesc"),
        okText: t("commonDelete"),
        cancelText: t("commonCancel"),
        onConfirm: () => runTracked(repo.id, () => uninstallRepo(repo.id)),
      });

    return (
      <div className={`kb-bento-tile${repo.active ? " highlight" : ""}`} key={repo.id}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div className="kb-u-minw0" style={{ flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="kb-list-title">{repo.name}</span>
              {repo.recommended && <span className="kb-preset-badge">{t("repoRecommended")}</span>}
              <span className="kb-mono-tag">{repo.license}</span>
            </div>
            <div className="kb-list-desc" style={{ marginTop: 3 }}>
              {repo.description}
            </div>
          </div>

          <FocusGrid style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            {!repo.installed ? (
              <ActionButton
                variant="primary"
                disabled={taskRunning}
                onClick={() => runTracked(repo.id, () => installAndActivateRepo(repo.id))}
              >
                <FaDownload aria-hidden="true" />{" "}
                {sizeText ? t("assetDownloadBtn", { size: sizeText }) : t("assetDownloadPlainBtn")}
              </ActionButton>
            ) : repo.active ? (
              <StatusPill ok>{t("repoActive")}</StatusPill>
            ) : (
              <>
                <ActionButton
                  variant="primary"
                  disabled={taskRunning}
                  onClick={() => runTracked(repo.id, () => activateRepo(repo.id, true))}
                >
                  {t("assetSwitchBtn")}
                </ActionButton>
                <ActionButton variant="danger" disabled={taskRunning} onClick={confirmRemove}>
                  <FaTrashAlt aria-hidden="true" /> {t("assetDeleteBtn")}
                </ActionButton>
              </>
            )}
          </FocusGrid>
        </div>
        {isThisBusy && renderProgressBlock()}
      </div>
    );
  };

  return (
    <>
      {!coreReady ? (
        <Card
          title={t("engineBootstrapTitle")}
          right={<span className="kb-preset-badge">{t("engineBootstrapRequiredTag")}</span>}
        >
          <div className="kb-bento-tile highlight">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <div className="kb-u-minw0" style={{ flex: "1 1 260px" }}>
                <div className="kb-list-title">{t("engineBootstrapItems")}</div>
                <div className="kb-list-desc" style={{ marginTop: 4 }}>
                  {t("engineBootstrapDesc")}
                </div>
              </div>
              <ActionButton
                variant="primary"
                disabled={taskRunning}
                onClick={() => runTracked("bootstrap", () => bootstrapCoreEngine("rime-ice"))}
              >
                <FaDownload aria-hidden="true" />{" "}
                {taskRunning ? t("assetDownloading") : t("engineBootstrapBtn")}
              </ActionButton>
            </div>
            {renderProgressBlock()}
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
            title={t("repoEnabled")}
            description={t("repoEnabledDesc")}
            checked={Boolean(state.enabled)}
            disabled={taskRunning}
            onChange={(next) => runTracked("toggle-master", () => setEnabled(next))}
          />
          {pendingTarget === "toggle-master" || pendingTarget === "redeploy" ? renderProgressBlock() : null}
        </Card>
      )}

      <Card title={t("engineEnhancementsTitle")}>
        {addons.length ? (
          <FocusGrid style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {addons.map(renderAddon)}
          </FocusGrid>
        ) : (
          <EmptyState>{t("commonNone")}</EmptyState>
        )}
      </Card>

      <Card title={t("engineSchemasTitle")}>
        {schemaPacks.length ? (
          <FocusGrid className={schemaPacks.length > 1 ? "kb-studio-grid-2" : undefined} style={schemaPacks.length === 1 ? { display: "flex", flexDirection: "column", gap: 8 } : undefined}>
            {schemaPacks.map(renderSchema)}
          </FocusGrid>
        ) : (
          <EmptyState>{t("commonNone")}</EmptyState>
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
                  <div className="kb-u-minw0">
                    <div className="kb-list-title">{t("repoWorkspaceTile")}</div>
                    <div className="kb-muted">{t("repoWorkspaceDesc")}</div>
                  </div>
                  <ActionButton
                    disabled={taskRunning}
                    onClick={() => runTracked("redeploy", () => redeployRime())}
                  >
                    {t("repoRedeploy")}
                  </ActionButton>
                </div>
                <div className="kb-bento-tile" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div className="kb-u-minw0">
                    <div className="kb-list-title">{t("qamRuntime")}</div>
                    <div className="kb-muted">librime {state.runtime.librimeVersion || t("commonUnknown")}</div>
                  </div>
                  <ActionButton
                    variant="danger"
                    disabled={taskRunning}
                    onClick={() =>
                      confirmDestructive({
                        title: t("runtimeRemoveTitle"),
                        description: t("runtimeRemoveDesc"),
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
