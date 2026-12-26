import { Focusable } from "@decky/ui";
import { FaDownload } from "react-icons/fa";
import { bootstrapCoreEngine, setShuangpinConfig } from "../backend";
import {
  ActionButton,
  Card,
  FocusGrid,
  StatusPill,
  ToggleRow,
  useSectionLocked,
} from "../components";
import {
  RimeCoreBootstrapIcon,
  ShuangpinKeymapIcon,
  SwipeTrailIcon,
} from "../FeatureIcons";
import { t } from "../i18n";
import {
  canConfigureShuangpin,
  isCoreLexiconActive,
  isShuangpinEffectivelyActive,
  resolveShuangpinScheme,
} from "../oskState";
import {
  SHUANGPIN_SCHEMES,
  getShuangpinSchemeSpec,
  type ShuangpinSchemeSpec,
} from "../shuangpin";
import type { PluginState, ShuangpinSchemeId } from "../types";
import { updateView } from "../viewState";

function SchemeOptionTile({
  spec,
  selected,
  disabled,
  onSelect,
}: {
  spec: ShuangpinSchemeSpec;
  selected: boolean;
  disabled: boolean;
  onSelect: (id: ShuangpinSchemeId) => void;
}) {
  const sectionLocked = useSectionLocked();
  const effDisabled = disabled || sectionLocked;
  const body = (
    <>
      <div className="kb-sp-scheme-top">
        <span className="kb-sp-scheme-name">{t(spec.nameKey)}</span>
        <span className={`kb-sp-scheme-radio${selected ? " is-on" : ""}`} aria-hidden="true">
          <i />
        </span>
      </div>
      <div className="kb-sp-scheme-desc">{t(spec.descKey)}</div>
    </>
  );

  if (effDisabled) {
    return (
      <div
        className={`kb-sp-scheme-card${selected ? " is-selected" : ""}`}
        aria-disabled="true"
      >
        {body}
      </div>
    );
  }

  const fire = () => {
    if (!selected) {
      onSelect(spec.id);
    }
  };

  return (
    <Focusable
      noFocusRing
      className={`kb-sp-scheme-card${selected ? " is-selected" : ""}`}
      onActivate={fire}
      onOKButton={fire}
      onOKActionDescription={t(spec.nameKey)}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
      }}
      onClick={fire}
      role="radio"
      aria-checked={selected}
      aria-label={t(spec.nameKey)}
    >
      {body}
    </Focusable>
  );
}

function ShuangpinVisualKeymap({ spec }: { spec: ShuangpinSchemeSpec }) {
  return (
    <div className="kb-sp-keymap-stage" aria-label={t(spec.nameKey)}>
      <div className="kb-sp-keymap-head">
        <div className="kb-sp-legend-group">
          <span className="kb-sp-legend-item is-init">
            <i />
            {t("spKeymapLegendInit")} V=zh · I=ch · U=sh
          </span>
          {spec.usesOZeroInitial && (
            <span className="kb-sp-legend-item is-zero">
              <i />
              {t("spKeymapLegendZero")} O
            </span>
          )}
          <span className="kb-sp-legend-item is-final">
            <i />
            {t("spKeymapLegendFinal")}
          </span>
        </div>
        <div className="kb-sp-example-group">
          {spec.examples.map((ex) => (
            <span className="kb-sp-example-chip" key={ex.word}>
              <b>{ex.word}</b>
              <code>{ex.keys}</code>
            </span>
          ))}
        </div>
      </div>

      <div className="kb-sp-keymap-rows">
        {spec.rows.map((row, rIdx) => (
          <div className={`kb-sp-keymap-row row-${rIdx + 1}`} key={rIdx}>
            {row.map((cell) => {
              const cls = [
                "kb-sp-key",
                cell.specialInitial ? "has-special-init" : "",
                cell.zeroInitialLead ? "has-zero-init" : "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <div className={cls} key={cell.key}>
                  <div className="kb-sp-key-top">
                    <span className="kb-sp-key-letter">{cell.key}</span>
                    {cell.specialInitial && (
                      <span className="kb-sp-key-badge is-init">{cell.specialInitial}</span>
                    )}
                    {cell.zeroInitialLead && (
                      <span className="kb-sp-key-badge is-zero">{t("spKeymapZeroBadge")}</span>
                    )}
                  </div>
                  <div className="kb-sp-key-finals">
                    {cell.finals.map((fin) => (
                      <span className="kb-sp-key-final-line" key={fin}>
                        {fin}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div className="kb-sp-keymap-foot">
        <span>
          {spec.usesOZeroInitial ? t("spKeymapZeroONote") : t("spKeymapZeroVowelNote")}
        </span>
        {spec.usesSemicolonIng && <span>{t("spKeymapCompactIngNote")}</span>}
      </div>
    </div>
  );
}

export function ShuangpinPage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const coreReady = canConfigureShuangpin(state);
  const coreActive = isCoreLexiconActive(state);
  const shuangpinPrefOn = Boolean(state?.shuangpin?.enabled);
  const shuangpinEffectiveOn = isShuangpinEffectivelyActive(state);
  const schemeId = resolveShuangpinScheme(state);
  const activeSpec = getShuangpinSchemeSpec(schemeId);
  const swipeFollow = Boolean(state?.shuangpin?.swipeFollow);
  const taskRunning = state?.task?.status === "running";

  const activeRepo = state?.repositories?.find((r) => r.id === state.activeRepoId);
  const baseRepoShort = activeRepo?.name
    ? activeRepo.name.replace(/\s*[（(].*?[)）]/g, "")
    : "";

  const subCardsLocked = !coreReady || !shuangpinPrefOn;
  const subLockReason = !coreReady ? t("lockNeedCoreInit") : t("lockNeedShuangpinOn");

  return (
    <div className="kb-page-stack">
      <Card
        title={t("spMasterCardTitle")}
        right={
          <div className="kb-u-row kb-u-gap-6">
            {coreReady && baseRepoShort && (
              <StatusPill ok={coreActive}>
                {t("spBaseLexiconPrefix")} · {baseRepoShort}
              </StatusPill>
            )}
            <StatusPill ok={shuangpinEffectiveOn}>
              {shuangpinPrefOn
                ? `${t(activeSpec.nameKey)} · ${t("spStatusActiveFmt")}`
                : t("spStatusFullPinyin")}
            </StatusPill>
          </div>
        }
      >
        {!coreReady ? (
          <div className="kb-sp-bootstrap-box">
            <div className="kb-sp-bootstrap-info">
              <span className="kb-tile-icon is-off">
                <RimeCoreBootstrapIcon active={false} />
              </span>
              <div className="kb-u-minw0">
                <div className="kb-list-title">{t("spNeedCoreTitle")}</div>
                <div className="kb-muted">{t("spNeedCoreDesc")}</div>
              </div>
            </div>
            <div className="kb-u-row kb-u-gap-8">
              <ActionButton
                onClick={() => updateView({ page: "repos", focus: "content" })}
              >
                {t("spGoEnginePageBtn")}
              </ActionButton>
              <ActionButton
                variant="primary"
                disabled={taskRunning}
                onClick={() => void runAction(() => bootstrapCoreEngine("rime-ice"))}
              >
                <FaDownload aria-hidden="true" />{" "}
                {taskRunning ? t("assetDownloading") : t("spGoInitBtn")}
              </ActionButton>
            </div>
          </div>
        ) : (
          <>
            <ToggleRow
              icon={<ShuangpinKeymapIcon active={shuangpinPrefOn} />}
              title={t("spMasterToggleTitle")}
              badge={
                shuangpinPrefOn ? (
                  <span className="kb-mono-tag">{t(activeSpec.shortNameKey)}</span>
                ) : undefined
              }
              description={t("spMasterToggleDesc")}
              checked={shuangpinPrefOn}
              disabled={!state || taskRunning}
              onChange={(next) =>
                void runAction(() => setShuangpinConfig({ enabled: next }))
              }
            />
            {shuangpinPrefOn && !coreActive && (
              <div className="kb-sp-paused-hint">{t("spPausedEngineHint")}</div>
            )}
          </>
        )}
      </Card>

      <Card
        title={t("spSchemeCardTitle")}
        locked={subCardsLocked}
        lockedReason={subLockReason}
        right={
          !subCardsLocked ? (
            <span className="kb-mono-tag">{activeSpec.rimeSchemaId}</span>
          ) : undefined
        }
      >
        <FocusGrid className="kb-sp-scheme-grid">
          {SHUANGPIN_SCHEMES.map((spec) => (
            <SchemeOptionTile
              key={spec.id}
              spec={spec}
              selected={spec.id === schemeId}
              disabled={!state || taskRunning}
              onSelect={(nextScheme) =>
                void runAction(() => setShuangpinConfig({ scheme: nextScheme }))
              }
            />
          ))}
        </FocusGrid>
        <ShuangpinVisualKeymap spec={activeSpec} />
      </Card>

      <Card
        title={t("spSwipeCardTitle")}
        locked={subCardsLocked}
        lockedReason={subLockReason}
        right={
          !subCardsLocked ? (
            <StatusPill ok={true}>
              {swipeFollow ? t("spSwipeModeAllSp") : t("spSwipeModeTapSpSwipePy")}
            </StatusPill>
          ) : undefined
        }
      >
        <ToggleRow
          icon={<SwipeTrailIcon active={swipeFollow} />}
          title={t("spSwipeFollowTitle")}
          description={t("spSwipeFollowDesc")}
          checked={swipeFollow}
          disabled={!state || taskRunning}
          onChange={(next) =>
            void runAction(() => setShuangpinConfig({ swipeFollow: next }))
          }
        />
      </Card>
    </div>
  );
}
