export const title = "Keyboard Buddy 向后兼容与防砖熔断状态机 (TLC 验证)";

export const colors = {
  "空闲零驻留": "blue",
  "完整增强工作": "teal",
  "原厂安全回退": "orange",
};

export const group = (v: Record<string, any>) => {
  if (!v.oskOpen) return "空闲零驻留";
  if (v.fuseTripped || !v.bridgeActive) return "原厂安全回退";
  return "完整增强工作";
};

export const state = (v: Record<string, any>) => {
  if (!v.oskOpen) {
    return v.apiStatus === "full"
      ? "键盘收起 (0句柄 / 原厂待机)"
      : "键盘收起 (新版SteamUI接口变更)";
  }
  if (v.fuseTripped || !v.bridgeActive) {
    return "原厂安全模式 (NavTree开启, 键盘100%可用)";
  }
  if (v.logicalDown) {
    return "半扣绘轨进行中 (直指+防断触)";
  }
  if (v.dispatchMode === "kb_under_ext") {
    return "增强就绪 (与第三方键盘插件共存)";
  }
  return "增强就绪 (无焦点触控+甜区直指)";
};

export const step = (action: string, from: Record<string, any>, to: Record<string, any>) => {
  switch (action) {
    case "OpenOrReconcileKeyboard":
      return to.bridgeActive
        ? "呼出键盘 [全量契约自检通过]"
        : "呼出键盘 [接口缺失或已熔断 -> 原厂回退]";
    case "ExternalPluginWraps":
      return "第三方插件包裹 Dispatch";
    case "HalfPullPress":
      return "轻扣 L2/R2 (35%半扣落笔)";
    case "HalfPullRelease":
      return "松回 L2/R2 (<23%收笔上屏)";
    case "HidrawFaultOrBypassMidHold":
      return "休眠断连或关闭半扣 [自动释放防卡键]";
    case "RuntimeHookExceptionTripsFuse":
      return "内部调用异常 [触发熔断并秒开 NavTree]";
    case "CloseOrUnloadPlugin":
      return from.dispatchMode === "kb_under_ext"
        ? "收起/卸载 [原位旁路, 不破坏第三方插件]"
        : "收起/卸载 [100%还原原厂引用与关闭句柄]";
    case "SteamOsVersionChangeWhileClosed":
      return to.apiStatus === "partialBreak"
        ? "SteamOS大更重命名内部方法"
        : "SteamOS兼容重载";
    default:
      return action;
  }
};
