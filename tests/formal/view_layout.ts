export const title = "Keyboard Buddy 双模态键盘与 SteamOS 页面/QAM/好友聊天 布局状态机 (TLC 穷举验证)";

export const colors = {
  "键盘收起": "blue",
  "窄尺寸悬浮态 (页面零上抬)": "teal",
  "原厂全宽态 (页面上抬让位)": "orange",
};

export const group = (v: Record<string, any>) => {
  if (!v.oskOpen) return "键盘收起";
  return v.regime === "floating" ? "窄尺寸悬浮态 (页面零上抬)" : "原厂全宽态 (页面上抬让位)";
};

export const state = (v: Record<string, any>) => {
  const inQam = v.surface !== "main_page";
  if (!v.oskOpen) {
    return inQam ? "QAM/好友界面打开 (454px 全高, 键盘收起)" : "主界面/好友页打开 (534px 全高, 键盘收起)";
  }
  if (v.regime === "docked") {
    return inQam
      ? "原厂全宽键盘 + QAM/好友聊天上缩让位 (255px/227px)"
      : "原厂全宽键盘 + 主界面/好友页上抬让位 (295px)";
  }
  if (!inQam) {
    return "窄悬浮键盘 + 纯悬浮于主界面上方 (页面零上抬)";
  }
  if (v.dragging) {
    return "窄悬浮键盘 + 拖拽移动中 (零上抬 + 全视口透传)";
  }
  return "窄悬浮键盘 + 纯悬浮于 QAM/好友界面上方 (零上抬 + 镂空透传)";
};

export const step = (action: string, _from: Record<string, any>, to: Record<string, any>) => {
  switch (action) {
    case "OpenKeyboardOnMain":
      return to.regime === "floating" ? "点击主界面输入框 [窄悬浮]" : "点击主界面输入框 [原厂全宽]";
    case "OpenQamNarrow":
    case "OpenQamFriends":
      return "打开或切换 QAM / 好友聊天";
    case "OpenKeyboardInQam":
      return to.regime === "floating" ? "点击好友聊天/QAM 输入框 [窄悬浮]" : "点击好友聊天/QAM 输入框 [原厂全宽]";
    case "ToggleImeCandidates":
      return "拼音候选栏 .Row_IME 弹出或收起";
    case "BeginDragFloatingKeyboard":
      return "按住顶部拖拽条移动悬浮键盘";
    case "EndDragFloatingKeyboard":
      return "松开拖拽条固定悬浮位置";
    case "SwitchToFloating":
      return "切换为窄尺寸悬浮键盘";
    case "SwitchToDocked":
      return "切换为原厂全宽停靠键盘";
    case "CloseKeyboard":
      return "收起虚拟键盘";
    case "CloseQam":
      return "关闭 QAM 返回主界面";
    default:
      return action;
  }
};
