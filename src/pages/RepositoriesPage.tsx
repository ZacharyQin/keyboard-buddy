import { Focusable } from "@decky/ui";
import { useMemo } from "react";
import { activateRepo, installAndActivateRepo, redeployRime, setEnabled, uninstallRepo } from "../backend";
import { ActionButton, Card, confirmDestructive, EmptyState, FocusGrid, StatusPill, ToggleRow } from "../components";
import { t } from "../i18n";
import type { PluginState, RepoItem } from "../types";

export function RepositoriesPage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<PluginState | void>) => Promise<void>;
}) {
  const schemaPacks = useMemo(() => (state?.repositories || []).filter((repo) => repo.kind === "schema-pack"), [state]);
  const addons = useMemo(() => (state?.repositories || []).filter((repo) => repo.kind === "dict-addon"), [state]);

  const renderRepo = (repo: RepoItem) => {
    const isSchema = repo.kind === "schema-pack";
    const remove = () =>
      confirmDestructive({
        title: t("repoConfirmTitle"),
        description: t("repoConfirmDesc"),
        okText: t("commonDelete"),
        cancelText: t("commonCancel"),
        onConfirm: () => void runAction(() => uninstallRepo(repo.id)),
      });

    return (
      <div className={`kb-bento-tile${repo.active ? " highlight" : ""}`} key={repo.id}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="kb-list-title">{repo.name}</span>
              {repo.recommended && <span className="kb-preset-badge">{t("repoRecommended")}</span>}
              <span className="kb-mono-tag">{repo.license}</span>
            </div>
            <div className="kb-list-desc" style={{ marginTop: 3 }}>
              {repo.description}
            </div>
            <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px", marginTop: 2, opacity: 0.78 }}>
              {repo.repository}
            </div>
          </div>
          <StatusPill ok={repo.active || repo.installed}>
            {repo.active ? t("repoActive") : repo.installed ? t("repoInstalled") : t("repoNotInstalled")}
          </StatusPill>
        </div>

        <FocusGrid style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <ActionButton
            variant={!repo.installed ? "primary" : "default"}
            description={isSchema ? t("repoSchema") : t("repoAddon")}
            onClick={() => void runAction(() => installAndActivateRepo(repo.id))}
          >
            {repo.installed ? t("repoUpdate") : t("repoInstall")}
          </ActionButton>
          {repo.installed && isSchema && !repo.active && (
            <ActionButton variant="primary" onClick={() => void runAction(() => activateRepo(repo.id, true))}>
              {t("repoSwitch")}
            </ActionButton>
          )}
          {repo.installed && !isSchema && (
            <ActionButton
              variant={repo.active ? "default" : "primary"}
              onClick={() => void runAction(() => activateRepo(repo.id, !repo.active))}
            >
              {repo.active ? t("repoDetach") : t("repoAttach")}
            </ActionButton>
          )}
          {repo.installed && !repo.active && (
            <ActionButton variant="danger" onClick={remove}>
              {t("repoUninstall")}
            </ActionButton>
          )}
        </FocusGrid>
      </div>
    );
  };

  return (
    <>
      <Card title={t("repoControl")}>
        <FocusGrid className="kb-studio-grid-2" style={{ alignItems: "stretch" }} focusable={Boolean(state)}>
          <ToggleRow
            title={t("repoEnabled")}
            description={t("repoEnabledDesc")}
            checked={Boolean(state?.enabled)}
            disabled={!state}
            onChange={(next) => void runAction(() => setEnabled(next))}
          />

          <div className="kb-bento-tile">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div className="kb-list-title">{t("repoWorkspaceTile")}</div>
                <div className="kb-muted">{t("repoWorkspaceDesc")}</div>
              </div>
              <ActionButton
                variant="primary"
                disabled={!state?.runtime.installed || !state.activeRepoId}
                onClick={() => void runAction(() => redeployRime())}
              >
                {t("repoRedeploy")}
              </ActionButton>
            </div>
            {state?.task.status === "running" && (
              <div>
                <div className="kb-progress">
                  <span style={{ width: `${Math.max(0, Math.min(100, state.task.progress))}%` }} />
                </div>
                <div className="kb-muted" style={{ marginTop: 4 }}>
                  {state.task.message}
                </div>
              </div>
            )}
          </div>
        </FocusGrid>
      </Card>

      <Card title={t("repoSchema")}>
        {schemaPacks.length ? (
          <FocusGrid className={schemaPacks.length > 1 ? "kb-studio-grid-2" : undefined} style={schemaPacks.length === 1 ? { display: "flex", flexDirection: "column", gap: 8 } : undefined}>
            {schemaPacks.map(renderRepo)}
          </FocusGrid>
        ) : (
          <EmptyState>{t("commonNone")}</EmptyState>
        )}
      </Card>

      <Card title={t("repoAddon")}>
        {addons.length ? (
          <FocusGrid className={addons.length > 1 ? "kb-studio-grid-2" : undefined} style={addons.length === 1 ? { display: "flex", flexDirection: "column", gap: 8 } : undefined}>
            {addons.map(renderRepo)}
          </FocusGrid>
        ) : (
          <EmptyState>{t("commonNone")}</EmptyState>
        )}
      </Card>
    </>
  );
}
