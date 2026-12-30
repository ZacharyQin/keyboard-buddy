export const title = "Keyboard Buddy 功能依赖、部署事务隔离与缓存回收状态机";

export const colors = {
  未初始化: "tan",
  编译部署中: "amber",
  离线配置态: "purple",
  拼音或双语激活: "teal",
  纯英文滑行: "blue",
};

function isObservedReady(v: Record<string, any>): boolean {
  return Boolean(v.runtimeInstalled && v.activeRepo !== "none" && !v.uncommittedCoreDeploy && v.buildYamlOnDisk);
}

export function group(v: Record<string, any>): string {
  if (v.deployPhase !== "idle") return "编译部署中";
  const ready = isObservedReady(v);
  if (!ready && !v.enSwipeActive) return "未初始化";
  if (ready && !v.lexiconEnabled && !v.enSwipeActive) return "离线配置态";
  if (ready && v.lexiconEnabled) return "拼音或双语激活";
  return "纯英文滑行";
}

export function state(v: Record<string, any>): string {
  const ready = isObservedReady(v);
  const lex = v.deployPhase !== "idle"
    ? `部署中(${v.pendingRepo}:${v.deployPhase})`
    : !ready
      ? (v.runtimeInstalled ? "仅留运行时(主词库未装)" : "核心未装")
      : v.lexiconEnabled
        ? `词库开启(${v.activeRepo})`
        : `词库暂关(${v.activeRepo})`;

  const canSwipe = (ready && v.lexiconEnabled) || v.enSwipeActive;
  const swipe = !canSwipe
    ? "滑词锁定"
    : v.swipePref
      ? `滑词开启${v.mandarinSwipeCache ? "(词图50M)" : ""}`
      : "滑词关闭(0B)";

  return `${lex} · ${swipe}`;
}

export function step(action: string, _from: Record<string, any>, to: Record<string, any>): string {
  switch (action) {
    case "BeginEnableDeploy":
      return `开始编译并启用(${to.pendingRepo})`;
    case "DeployEmitEarlyDefaultYaml":
      return "rime_deployer 提前生成 default.yaml";
    case "CommitEnableDeploy":
      return `原子提交启用(${to.activeRepo})`;
    case "AbortEnableDeploy":
      return "部署失败回滚";
    case "ToggleCoreLexicon":
      return to.lexiconEnabled ? "开启词库总开关" : "关闭词库总开关";
    case "OfflinePreSwitchSchema":
      return "暂关态预切方案";
    case "UninstallPrimarySchema":
      return "单删主词库(保留运行时)";
    case "RemoveCoreRuntime":
      return "卸载核心运行时";
    case "ToggleEnglishSwipeLexicon":
      return to.enSwipeActive ? "启用独立英文滑行词库" : "关闭/删除英文滑行词库";
    case "ToggleSwipeInput":
      return to.swipePref ? "开启滑动输入(按需建图)" : "关闭滑动输入(清理缓存)";
    case "ToggleCtcEncoder":
      return to.ctcPref ? "启用 CTC 神经解码" : "关闭 CTC 神经解码";
    default:
      return action;
  }
}
