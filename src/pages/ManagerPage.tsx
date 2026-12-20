import { useEffect, useState } from "react";
import {
  ButtonItem,
  DialogButton,
  Field,
  Focusable,
  PanelSection,
  PanelSectionRow,
  ProgressBarWithInfo,
  SidebarNavigation,
  TextField,
  ToggleField,
} from "@decky/ui";
import {
  activateRepo,
  getCustomPhrases,
  getLicenses,
  getState,
  importLocalRuntime,
  installAndActivateRepo,
  installRuntime,
  LicenseInfo,
  PhraseItem,
  PluginState,
  previewCandidates,
  PreviewResult,
  redeployRime,
  removeCustomPhrase,
  removeRuntimeBundle,
  RepoItem,
  saveCustomPhrase,
  setCdnBaseUrl,
  setEnabled,
  uninstallRepo,
} from "../api";

export const MANAGER_ROUTE = "/keyboard-buddy";

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "未知";
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function RepositoriesPane({
  state,
  busy,
  runAction,
}: {
  state: PluginState | null;
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
}) {
  const schemaPacks = (state?.repositories || []).filter((r) => r.kind === "schema-pack");
  const addons = (state?.repositories || []).filter((r) => r.kind === "dict-addon");

  const renderRepoRow = (repo: RepoItem) => {
    const isSchema = repo.kind === "schema-pack";
    return (
      <PanelSection key={repo.id} title={`${repo.name}${repo.recommended ? " · 推荐" : ""}`}>
        <PanelSectionRow>
          <Field
            label={isSchema ? "主方案仓库" : "扩展词典"}
            description={`${repo.description}（上游：${repo.repository} · 许可：${repo.license}）`}
            focusable={false}
          >
            {repo.active ? "使用中" : repo.installed ? "已安装" : "未安装"}
          </Field>
        </PanelSectionRow>

        <PanelSectionRow>
          <Focusable style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
            <DialogButton
              style={{ width: "auto", minWidth: "140px" }}
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  await installAndActivateRepo(repo.id);
                })
              }
            >
              {repo.installed ? "重新拉取更新" : "一键安装并启用"}
            </DialogButton>

            {repo.installed && isSchema && !repo.active && (
              <DialogButton
                style={{ width: "auto", minWidth: "140px" }}
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    await activateRepo(repo.id, true);
                  })
                }
              >
                切换为此方案
              </DialogButton>
            )}

            {repo.installed && !isSchema && (
              <DialogButton
                style={{ width: "auto", minWidth: "140px" }}
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    await activateRepo(repo.id, !repo.active);
                  })
                }
              >
                {repo.active ? "停用扩展词典" : "挂接扩展词典"}
              </DialogButton>
            )}

            {repo.installed && !repo.active && (
              <DialogButton
                style={{ width: "auto", minWidth: "120px" }}
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    await uninstallRepo(repo.id);
                  })
                }
              >
                删除本地缓存
              </DialogButton>
            )}
          </Focusable>
        </PanelSectionRow>
      </PanelSection>
    );
  };

  return (
    <div>
      <PanelSection title="状态与总控">
        <PanelSectionRow>
          <ToggleField
            label="启用 Keyboard Buddy 原生候选栏增强"
            description="关闭时立即回退系统原生 ibus-engine-pinyin，无需重启 Steam"
            checked={Boolean(state?.enabled)}
            disabled={busy || !state}
            onChange={(checked) =>
              void runAction(async () => {
                await setEnabled(checked);
              })
            }
          />
        </PanelSectionRow>

        {state?.task.status === "running" && (
          <PanelSectionRow>
            <ProgressBarWithInfo
              nProgress={state.task.progress}
              sOperationText={state.task.message}
            />
          </PanelSectionRow>
        )}

        <PanelSectionRow>
          <ButtonItem
            layout="below"
            disabled={busy || !state?.runtime.installed || !state?.activeRepoId}
            onClick={() =>
              void runAction(async () => {
                await redeployRime();
              })
            }
          >
            重新编译部署当前 Rime 工作区
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>

      {schemaPacks.map(renderRepoRow)}
      {addons.map(renderRepoRow)}
    </div>
  );
}

function RuntimePane({
  state,
  busy,
  runAction,
}: {
  state: PluginState | null;
  busy: boolean;
  runAction: (fn: () => Promise<void>) => Promise<void>;
}) {
  const [cdnUrl, setCdnUrl] = useState(state?.cdnBaseUrl || "");
  const [directUrl, setDirectUrl] = useState("");
  const [localPath, setLocalPath] = useState("/home/deck/Downloads/librime-runtime-linux-x86_64.tar.gz");

  useEffect(() => {
    if (state?.cdnBaseUrl !== undefined && !cdnUrl) {
      setCdnUrl(state.cdnBaseUrl);
    }
  }, [state?.cdnBaseUrl]);

  const rt = state?.runtime;

  return (
    <div>
      <PanelSection title="librime 运行时状态">
        <PanelSectionRow>
          <Field label="当前状态" focusable={false}>
            {rt?.installed
              ? `已安装（librime ${rt.librimeVersion} · 插件：${rt.mergedPlugins.join(", ") || "core"}）`
              : "未安装（插件安装包不内置 .so，需从 CDN 按需拉取或离线导入）"}
          </Field>
        </PanelSectionRow>
        <PanelSectionRow>
          <Field
            label="清单目标产物"
            description={rt?.expectedSha256 ? `期望 SHA-256: ${rt.expectedSha256.slice(0, 24)}...` : undefined}
            focusable={false}
          >
            {rt ? `${rt.filename} (${formatBytes(rt.expectedSize)})` : "-"}
          </Field>
        </PanelSectionRow>
      </PanelSection>

      <PanelSection title="从 CDN 按需下载（SHA-256 强校验）">
        <PanelSectionRow>
          <TextField
            label="CDN 基础地址（cdnBaseUrl）"
            description="例如 https://cdn.example.com/keyboard-buddy/runtime"
            value={cdnUrl}
            onChange={(e) => setCdnUrl(e.target.value)}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <Focusable style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
            <DialogButton
              style={{ width: "auto", minWidth: "150px" }}
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  await setCdnBaseUrl(cdnUrl);
                })
              }
            >
              保存 CDN 地址
            </DialogButton>
            <DialogButton
              style={{ width: "auto", minWidth: "180px" }}
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  await setCdnBaseUrl(cdnUrl);
                  await installRuntime("");
                })
              }
            >
              {rt?.installed ? "从 CDN 重新下载更新" : "从 CDN 下载并校验安装"}
            </DialogButton>
          </Focusable>
        </PanelSectionRow>

        <PanelSectionRow>
          <TextField
            label="或指定完整产物直链 URL"
            value={directUrl}
            onChange={(e) => setDirectUrl(e.target.value)}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            disabled={busy || !directUrl.trim()}
            onClick={() =>
              void runAction(async () => {
                await installRuntime(directUrl.trim());
              })
            }
          >
            通过直链下载安装
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>

      <PanelSection title="本地离线导入与清理">
        <PanelSectionRow>
          <TextField
            label="本地 tar.gz 绝对路径"
            value={localPath}
            onChange={(e) => setLocalPath(e.target.value)}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <Focusable style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
            <DialogButton
              style={{ width: "auto", minWidth: "160px" }}
              disabled={busy || !localPath.trim()}
              onClick={() =>
                void runAction(async () => {
                  await importLocalRuntime(localPath.trim());
                })
              }
            >
              校验并导入本地包
            </DialogButton>
            {rt?.installed && (
              <DialogButton
                style={{ width: "auto", minWidth: "140px" }}
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    await removeRuntimeBundle();
                  })
                }
              >
                移除本地运行时
              </DialogButton>
            )}
          </Focusable>
        </PanelSectionRow>
      </PanelSection>
    </div>
  );
}

function CustomPhrasesPane({ busy }: { busy: boolean }) {
  const [phrases, setPhrases] = useState<PhraseItem[]>([]);
  const [word, setWord] = useState("");
  const [code, setCode] = useState("");
  const [weight, setWeight] = useState("100000");
  const [msg, setMsg] = useState("");

  const load = async () => {
    try {
      setPhrases(await getCustomPhrases());
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleSave = async () => {
    setMsg("");
    try {
      const next = await saveCustomPhrase(word, code, Number(weight) || 100000);
      setPhrases(next);
      setWord("");
      setCode("");
      setMsg("已写入 custom_phrase.txt 并通知引擎热重载");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div>
      <PanelSection title="新增 / 更新个人置顶短语（custom_phrase）">
        <PanelSectionRow>
          <TextField
            label="目标词条"
            description="例如：黑神话悟空"
            value={word}
            onChange={(e) => setWord(e.target.value)}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <TextField
            label="拼音或简拼编码"
            description="支持简拼或空格分词全拼，如 hshwk 或 hei shen hua"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <TextField
            label="排序权重"
            mustBeNumeric
            value={weight}
            onChange={(e) => setWeight(e.target.value)}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            disabled={busy || !word.trim() || !code.trim()}
            onClick={() => void handleSave()}
          >
            保存个人短语
          </ButtonItem>
        </PanelSectionRow>
        {msg && (
          <PanelSectionRow>
            <Field label="状态" description={msg} focusable={false} />
          </PanelSectionRow>
        )}
      </PanelSection>

      <PanelSection title={`已保存短语（${phrases.length}）`}>
        {phrases.length === 0 ? (
          <PanelSectionRow>
            <Field label="暂无个人置顶短语" focusable={false} />
          </PanelSectionRow>
        ) : (
          phrases.map((item) => (
            <PanelSectionRow key={`${item.code}:${item.word}`}>
              <Field
                label={item.word}
                description={`编码：${item.code} · 权重：${item.weight}`}
              >
                <DialogButton
                  style={{ width: "auto", minWidth: "90px" }}
                  onClick={() =>
                    void (async () => {
                      const next = await removeCustomPhrase(item.word, item.code);
                      setPhrases(next);
                    })()
                  }
                >
                  删除
                </DialogButton>
              </Field>
            </PanelSectionRow>
          ))
        )}
      </PanelSection>
    </div>
  );
}

function PreviewPane({ state }: { state: PluginState | null }) {
  const [input, setInput] = useState("rgzn");
  const [traditional, setTraditional] = useState(false);
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);

  const runPreview = async (query: string, trad: boolean) => {
    setLoading(true);
    setErr("");
    try {
      const res = await previewCandidates(query, trad);
      setResult(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const samples = [
    { label: "简拼：rgzn", value: "rgzn" },
    { label: "游戏：hshwk", value: "hshwk" },
    { label: "整句：womenzaiwanshenmeyouxi", value: "womenzaiwanshenmeyouxi" },
    { label: "简繁：guojihua", value: "guojihua" },
  ];

  return (
    <div>
      <PanelSection title="Rime 引擎即时候选试打验证">
        <PanelSectionRow>
          <TextField
            label="输入测试拼音编码"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label="繁体中文输出模式（mode.simp = 繁）"
            checked={traditional}
            onChange={(val) => {
              setTraditional(val);
              void runPreview(input, val);
            }}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <Focusable style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <DialogButton
              style={{ width: "auto", minWidth: "130px" }}
              disabled={loading || !state?.deployed}
              onClick={() => void runPreview(input, traditional)}
            >
              {loading ? "查询中..." : "查询候选结果"}
            </DialogButton>
            {samples.map((s) => (
              <DialogButton
                key={s.value}
                style={{ width: "auto" }}
                disabled={loading || !state?.deployed}
                onClick={() => {
                  setInput(s.value);
                  void runPreview(s.value, traditional);
                }}
              >
                {s.label}
              </DialogButton>
            ))}
          </Focusable>
        </PanelSectionRow>

        {err && (
          <PanelSectionRow>
            <Field label="试打提示" description={err} focusable={false} />
          </PanelSectionRow>
        )}

        {result && (
          <>
            <PanelSectionRow>
              <Field label="编码切分（Auxiliary）" focusable={false}>
                {result.preedit || "-"}
              </Field>
            </PanelSectionRow>
            <PanelSectionRow>
              <Field
                label="Steam OSK 首屏 5 候选"
                description={
                  result.candidates.length > 5
                    ? `次屏候选：${result.candidates.slice(5, 10).join(" · ")}`
                    : undefined
                }
                focusable={false}
              >
                {result.candidates.slice(0, 5).map((c, idx) => `${idx + 1}.${c}`).join("  ") || "无候选"}
              </Field>
            </PanelSectionRow>
          </>
        )}
      </PanelSection>
    </div>
  );
}

function LicensesPane() {
  const [info, setInfo] = useState<LicenseInfo | null>(null);

  useEffect(() => {
    void getLicenses().then(setInfo).catch(() => {});
  }, []);

  return (
    <div>
      <PanelSection title="推荐词库上游开源许可证">
        {(info?.repositories || []).map((r) => (
          <PanelSectionRow key={r.id}>
            <Field label={r.name} description={r.url} focusable={false}>
              {r.license}
            </Field>
          </PanelSectionRow>
        ))}
      </PanelSection>

      <PanelSection title="librime 运行时第三方许可声明">
        {!info || info.runtimeFiles.length === 0 ? (
          <PanelSectionRow>
            <Field
              label="运行时未安装"
              description="安装 librime 运行时后，随附的 BSD-3-Clause / LGPL / OpenCC / Boost 等许可证全文将展示于此。"
              focusable={false}
            />
          </PanelSectionRow>
        ) : (
          info.runtimeFiles.map((f) => (
            <PanelSectionRow key={f.name}>
              <Field label={f.name} description={f.excerpt.slice(0, 260)} focusable={false} />
            </PanelSectionRow>
          ))
        )}
      </PanelSection>
    </div>
  );
}

export function ManagerPage() {
  const [state, setState] = useState<PluginState | null>(null);
  const [busy, setBusy] = useState(false);
  const [bannerError, setBannerError] = useState("");

  const refresh = async () => {
    try {
      setState(await getState());
    } catch (e) {
      setBannerError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, 2000);
    return () => window.clearInterval(timer);
  }, []);

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setBannerError("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setBannerError(e instanceof Error ? e.message : String(e));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <SidebarNavigation
      title="Keyboard Buddy"
      showTitle
      pages={[
        {
          title: "词库方案",
          identifier: "repos",
          content: (
            <>
              {bannerError && (
                <PanelSection>
                  <PanelSectionRow>
                    <Field label="操作异常" description={bannerError} focusable={false} />
                  </PanelSectionRow>
                </PanelSection>
              )}
              <RepositoriesPane state={state} busy={busy} runAction={runAction} />
            </>
          ),
        },
        {
          title: "运行时管理",
          identifier: "runtime",
          content: <RuntimePane state={state} busy={busy} runAction={runAction} />,
        },
        {
          title: "个人短语",
          identifier: "phrases",
          content: <CustomPhrasesPane busy={busy} />,
        },
        {
          title: "试打验证",
          identifier: "preview",
          content: <PreviewPane state={state} />,
        },
        {
          title: "开源许可",
          identifier: "licenses",
          content: <LicensesPane />,
        },
      ]}
    />
  );
}
