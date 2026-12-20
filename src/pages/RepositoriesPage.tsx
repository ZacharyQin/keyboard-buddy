import { Focusable } from "@decky/ui";
import { useMemo } from "react";
import { activateRepo, installAndActivateRepo, redeployRime, setEnabled, uninstallRepo } from "../backend";
import { ActionButton, Card, confirmDestructive, StatusPill, ToggleRow } from "../components";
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
      <div className="kb-row" key={repo.id}>
        <div style={{ minWidth: 0, flex: "1 1 0" }}>
          <div className="kb-list-title">
            {repo.name}
            {repo.recommended ? ` · ${t("repoRecommended")}` : ""}
          </div>
          <div className="kb-list-desc">
            {repo.description} · {repo.repository} · {repo.license}
          </div>
        </div>
        <Focusable style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }} flow-children="row">
          <StatusPill ok={repo.active || repo.installed}>
            {repo.active ? t("repoActive") : repo.installed ? t("repoInstalled") : t("repoNotInstalled")}
          </StatusPill>
          <ActionButton description={isSchema ? t("repoSchema") : t("repoAddon")} onClick={() => void runAction(() => installAndActivateRepo(repo.id))}>
            {repo.installed ? t("repoUpdate") : t("repoInstall")}
          </ActionButton>
          {repo.installed && isSchema && !repo.active && (
            <ActionButton onClick={() => void runAction(() => activateRepo(repo.id, true))}>{t("repoSwitch")}</ActionButton>
          )}
          {repo.installed && !isSchema && (
            <ActionButton onClick={() => void runAction(() => activateRepo(repo.id, !repo.active))}>
              {repo.active ? t("repoDetach") : t("repoAttach")}
            </ActionButton>
          )}
          {repo.installed && !repo.active && <ActionButton onClick={remove}>{t("repoUninstall")}</ActionButton>}
        </Focusable>
      </div>
    );
  };

  return (
    <>
      <Card title={t("repoControl")}>
        <ToggleRow
          title={t("repoEnabled")}
          description={t("repoEnabledDesc")}
          checked={Boolean(state?.enabled)}
          disabled={!state}
          onChange={(next) => void runAction(() => setEnabled(next))}
        />
        <div style={{ marginTop: 10 }}>
          <ActionButton disabled={!state?.runtime.installed || !state.activeRepoId} onClick={() => void runAction(() => redeployRime())}>
            {t("repoRedeploy")}
          </ActionButton>
        </div>
        {state?.task.status === "running" && (
          <>
            <div className="kb-progress">
              <span style={{ width: `${Math.max(0, Math.min(100, state.task.progress))}%` }} />
            </div>
            <div className="kb-muted" style={{ marginTop: 5 }}>
              {state.task.message}
            </div>
          </>
        )}
      </Card>
      <Card title={t("repoSchema")}>{schemaPacks.length ? schemaPacks.map(renderRepo) : <div className="kb-muted">{t("commonNone")}</div>}</Card>
      <Card title={t("repoAddon")}>{addons.length ? addons.map(renderRepo) : <div className="kb-muted">{t("commonNone")}</div>}</Card>
    </>
  );
}
