export const title = "Keyboard Buddy 功能依赖与整块门控状态机";

export const colors = {
  未初始化: "tan",
  离线配置态: "purple",
  拼音或双语激活: "teal",
  纯英文滑行: "blue",
};

export function group(v: Record<string, any>): string {
  if (!v.coreReady && !v.enSwipeActive) return "未初始化";
  if (v.coreReady && !v.lexiconEnabled && !v.enSwipeActive) return "离线配置态";
  if (v.coreReady && v.lexiconEnabled) return "拼音或双语激活";
  return "纯英文滑行";
}

export function state(v: Record<string, any>): string {
  const lex = !v.coreReady
    ? "核心未装(方案与短语锁定)"
    : v.lexiconEnabled
      ? "词库开启"
      : "词库暂关(仍可换方案与短语)";

  const canSwipe = (v.coreReady && v.lexiconEnabled) || v.enSwipeActive;
  const swipe = !canSwipe
    ? "滑词锁定"
    : v.swipePref
      ? v.coreReady && v.lexiconEnabled && v.ctcPref
        ? "滑词+CTC"
        : "滑词开启"
      : "滑词就绪";

  return `${lex} · ${swipe}`;
}

export function step(action: string, from: Record<string, any>, to: Record<string, any>): string {
  switch (action) {
    case "BootstrapCoreEngine":
      return "一键初始化核心词库";
    case "ToggleCoreLexicon":
      return to.lexiconEnabled ? "开启词库总开关" : "关闭词库总开关";
    case "SwitchPrimarySchema":
      return from.lexiconEnabled ? "在线切换主力方案" : "暂关状态下预切方案";
    case "RemoveCoreRuntime":
      return "移除核心运行时";
    case "ToggleEnglishSwipeLexicon":
      return to.enSwipeActive ? "启用独立英文滑行词库" : "关闭英文滑行词库";
    case "ToggleSwipeInput":
      return to.swipePref ? "开启滑动输入" : "关闭滑动输入";
    case "ToggleCtcEncoder":
      return to.ctcPref ? "启用 CTC 神经解码" : "关闭 CTC 神经解码";
    default:
      return action;
  }
}
