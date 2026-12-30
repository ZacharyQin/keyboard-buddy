---
name: verify-kb-feature-gates
description: 验证 Keyboard Buddy 五大模块（词库、滑词、语音与空格光标、外观舞台、远端网页调参）的界面整块置灰门控与后端状态机依赖一致性。改动 src/oskState.ts、LockedSection、各设置页/QAM 门控、feature_gates.py、rpc_lexicon/rpc_swipe/rpc_voice 或 lan_input 调参权限时运行。
---

# 验证功能依赖与整块门控状态机

**守护约定：**
1. **初始化前禁止孤立资产变更（`NoPreInitLexiconAssets`）**：核心运行时与主方案部署就绪前，主力方案切换、萌娘百科扩展词库与个人短语在界面整块置灰，后端拒绝独立写入，避免跳过编译产生“假就绪”脏状态。
2. **初始化后暂关仍可预切方案（`PostInitOfflineSchemaSwitchable`）**：核心引擎初始化完成后，临时关闭“词库增强”总开关不会锁死主力方案、扩展词库或个人短语；用户可在暂关态切换其他词库方案，下次重新开启时直接加载新选方案。
3. **英文滑词词库零死锁（`NoEnglishSwipeDeadlock`）**：独立英文滑动词库作为滑词根解锁源之一，在未安装 Rime 且未开启滑词时始终保持独立可装可开。
4. **CTC 神经解码双前置约束（`CtcRequiresPinyinSwipe`）**：TCN-CTC 神经轨迹编码器仅加速中文拼音滑行，必须在中文词库与滑动输入同时生效时才解锁。
5. **零幽灵开启（`NoPhantomActiveFeature`）**：词库、滑词、语音任一底层引擎未就绪时，界面开关、舞台预览与键盘拦截钩子均不得呈激活态；空格滑动光标保持完全正交独立。
6. **跨端门控等价（`AllSurfacesAgreeOnGates`）**：QAM 快捷面板、全屏设置页、键盘运行时控制器、扫码远端网页调参及 Python/Rust 后端 RPC 共享同一组门控真值。
7. **容器级整块置灰一致性（`WholeBlockHierarchyCoherence`）**：父开关或子模式关闭时，下属功能分区按完整容器块一次性降暗并切断手柄焦点树，不出现“半亮半灰”或逐个控件零散叠灰。
8. **编译部署事务快照隔离（`NoTornMidDeployVisibility`）**：多步异步 Rime 编译期间（即使 `rime_deployer` 已在早期写出 `build/default.yaml`），未提交引导部署不得提前翻转 `coreReady`、不得中途卸载进度条卡片或闪出假“已停用”标签。
9. **启用类按钮后置状态对齐（`EnableActionEstablishesActive`）**：凡由“一键下载并启用”、“下载并启用”、“切换启用”触发并提交的动作，落点必须满足 `CoreLexiconActive = TRUE`（“当前启用”），中途失败必须回滚。
10. **滑行 50 MB 编译缓存按需存在与依赖联动回收（`SwipeCacheMatchesActiveNeed`）**：中文词图缓存（`pinyin-ptrie-v5.bin` 与 `rime-embedded-en-v1.json`）当且仅当中文 Rime 与滑动输入同时激活时存在；关闭滑行或停用/删除 Rime 依赖均须立即回收缓存。
11. **滑行依赖清空后重装落回关闭态（`NoDormantSwipeOnDependencyRestore`）**：当所有可滑行词库依赖均被停用或卸载（`~CanEnableSwipe`）时，持久化偏好 `swipeEnabled` 必须同步归零，确保后续重新启用或重装词库时滑动输入严格落在关闭态而非幽灵自启。

## 源码映射

| 模型谓词 / 动作 | 源码对应位置 |
|---|---|
| `coreReady`, `CoreLexiconActive`, `UiLexiconAssetsUnlocked` | `src/oskState.ts` 的 `isCoreEngineReady`、`isCoreLexiconActive`、`canConfigureLexiconAssets`；`src/pages/RepositoriesPage.tsx` 三张 `<Card locked={!lexiconAssetsUnlocked}>` |
| `RpcLexiconAssetsAllowed`, `SwitchPrimarySchema`, `ToggleDictAddon`, `SaveOrClearCustomPhrase` | `py_modules/keyboard_buddy/feature_gates.py` 的 `is_core_assets_configurable`；`rpc_lexicon.py` 的 `install_and_activate_repo`、`activate_repo`、`save_custom_phrase`、`remove_custom_phrase` |
| `CanEnableSwipe`, `SwipeEffective`, `UiCtcUnlocked`, `RpcCtcAllowed` | `src/oskState.ts` 的 `canEnableSwipeInput`、`isSwipeEffectivelyActive`、`canConfigureSwipeCtc`；`src/pages/SwipePage.tsx`；`py_modules/keyboard_buddy/rpc_swipe.py` |
| `VoiceReady`, `SettingsVoiceShownOn`, `ControllerVoiceHooksAttached` | `src/oskState.ts` 的 `resolveVoiceMode`、`isOnlineVoiceConfigured`、`isVoiceEngineReady`、`isVoiceEffectivelyActive`；`QuickPanel.tsx`、`VoicePage.tsx`、`ManagerPage.tsx`、`VoiceController.ts`、`rpc_voice.py` |
| `TunerSwipeCanEnable`, `TunerVoiceCanEnable` | `backend-rs/src/voice.rs` 的 `ResolvedVoiceConfig::is_engine_ready`；`backend-rs/src/lan_input.rs` 的 `read_safe_remote_config` 与 `apply_safe_remote_config_patch`；`lan_input_page.rs` |
| `WholeBlockHierarchyCoherence` | `src/components.tsx` 的 `SectionLockContext`、`LockedSection`、`LockableFocusable`、`Card`；`src/styles/layout.ts` 的 `.kb-section-locked`；`src/pages/AppearancePage.tsx` 的 `resolveAppearanceLocks` |

**同步锚点：** `f30f45f84d0f73436707c5ee69fa5665ccb3cbf6`。每次修改上述覆盖文件后，必须重跑本技能确认模型与源码真值表一致，确认无误后方可前移同步锚点。

**验证范围与边界：**
- 全量模型（`FeatureDependencyGates.cfg`）穷举 24 个物理状态变量的 **339,456** 个可达状态（含多步非原子编译中间态与单删主词库路径）；核心投影配置（`FeatureDependencyGatesChart.cfg`，136 个状态）用于生成可读状态图。
- 源码对齐测试（`tests/feature_gate_alignment.test.mjs` 与 `tests/test_feature_gates.py`）穷举 **8,192** 组输入真值表、跨端组件静态接线审计以及 Python RPC / Rust 远端 HTTP `/config` 实时拦截验证。
- 本技能不覆盖压缩包流式 SHA-256 校验、SteamOS 原生 `NavTree` 异常熔断（由 `tests/formal/OskSafetyHardened.tla` 覆盖）及浮动视口坐标夹取（由 `tests/formal/OskViewportLayout.tla` 覆盖）。

## 运行方式

需要 Python 3、Node.js ≥ 22.6、Java 11+ 与 [TLC 1.7.4](https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar)（脚本自动校验 SHA-256，支持 `TLA2TOOLS` 与 `JAVA` 环境变量覆盖）：

```bash
python3 .agents/skills/verify-kb-feature-gates/verify.py --mutations --source --prove-break
```

- 默认跑完整有界 TLC 模型；`--mutations` 并行验证 `mutations.tsv` 中全部 13 类故障变体均触发对应不变式反例（退出码 12）。
- `--source` 运行前后端真值表等价与远端 HTTP 门控测试；`--prove-break` 在仓外临时副本中注入 5 处真实源码门控与事务退化，确认测试集均能捕获后再清理临时副本。
- 查看状态图或把反例翻译为中文最短路径时使用 `/statechart`（配合本目录下的 `FeatureDependencyGatesChart.cfg` 与 `view.ts` 在仓外临时目录运行）。
- 覆盖文件在未跑本技能的情况下发生合入或重构后，使用 `/maintain-formal-verification-skill` 比对 `f30f45f84d0f73436707c5ee69fa5665ccb3cbf6..HEAD` 的源码差异，区分模型漂移与真实产品缺陷后再更新同步锚点。
