import { useEffect, useState } from "react";
import {
  ButtonItem,
  Field,
  Navigation,
  PanelSection,
  PanelSectionRow,
  ProgressBarWithInfo,
  ToggleField,
} from "@decky/ui";
import { getState, PluginState, setEnabled } from "../api";
import { MANAGER_ROUTE } from "../pages/ManagerPage";

export function QuickPanel() {
  const [state, setState] = useState<PluginState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>("");

  const refresh = async () => {
    try {
      const next = await getState();
      setState(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, 2500);
    return () => window.clearInterval(timer);
  }, []);

  const handleToggle = async (checked: boolean) => {
    setBusy(true);
    setError("");
    try {
      const next = await setEnabled(checked);
      setState(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const activeRepo = state?.repositories.find((r) => r.id === state.activeRepoId);
  const runtimeReady = Boolean(state?.runtime.installed);
  const schemaText = activeRepo
    ? `${activeRepo.name}${state && state.enabledAddons.length > 0 ? ` (+${state.enabledAddons.length} 扩展)` : ""}`
    : "未安装词库方案";

  return (
    <>
      <PanelSection title="原生键盘选词增强">
        <PanelSectionRow>
          <ToggleField
            label="启用 Rime 候选增强"
            description={
              !runtimeReady
                ? "需先在管理页安装 librime 运行时与词库方案"
                : state?.enabled
                  ? "已接管原生拼音候选栏（商店 / 聊天 / 游戏内通用）"
                  : "已关闭，当前使用 SteamOS 原生拼音"
            }
            checked={Boolean(state?.enabled)}
            disabled={busy || !state}
            onChange={(val) => void handleToggle(val)}
          />
        </PanelSectionRow>

        {state?.task.status === "running" && (
          <PanelSectionRow>
            <ProgressBarWithInfo
              nProgress={state.task.progress}
              sOperationText={state.task.message || "正在执行后台任务..."}
            />
          </PanelSectionRow>
        )}

        {error && (
          <PanelSectionRow>
            <Field label="提示" description={error} focusable={false} />
          </PanelSectionRow>
        )}

        <PanelSectionRow>
          <Field label="当前词库" focusable={false}>
            {schemaText}
          </Field>
        </PanelSectionRow>

        <PanelSectionRow>
          <Field label="Rime 运行时" focusable={false}>
            {runtimeReady
              ? `librime ${state?.runtime.librimeVersion || "已安装"}`
              : "未安装"}
          </Field>
        </PanelSectionRow>

        <PanelSectionRow>
          <ButtonItem
            layout="below"
            onClick={() => {
              Navigation.CloseSideMenus();
              Navigation.Navigate(MANAGER_ROUTE);
            }}
          >
            打开完整管理页
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    </>
  );
}
