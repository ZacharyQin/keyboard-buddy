---- MODULE FeatureDependencyGates ----
EXTENDS Naturals

CONSTANTS Mutation, ChartScope

VARIABLES
  runtimeInstalled,       \* librime.so present on disk
  activeRepo,             \* committed state.activeRepoId: "none" | "rime_ice" | "rime_wanxiang"
  buildYamlOnDisk,        \* rime-user/build/default.yaml written on disk (emitted early by rime_deployer!)
  deployPhase,            \* "idle" | "compiling" | "early_yaml"
  pendingRepo,            \* target repo during multi-step async Rime compilation
  uncommittedCoreDeploy,  \* HostContext._uncommitted_core_deploy snapshot-isolation guard
  wasAlreadyConfigured,   \* whether activeRepo # "none" held when current deploy started
  lastEnableCommit,       \* TRUE immediately after an Enable-verb action commits
  lexiconEnabled,         \* state.enabled (master Lexicon switch)
  mandarinSwipeCache,     \* ~50 MB pinyin-ptrie-v5.bin + rime-embedded-en-v1.json on disk & mmap
  addonActive,            \* "moegirl" \in enabledAddons
  phraseCount,            \* 0..1 custom_phrase.txt entries
  enSwipeActive,          \* swipe-en-lexicon installed /\ enabled
  swipePref,              \* state.swipeEnabled stored preference
  ctcPref,                \* swipe-ctc-encoder installed /\ enabled preference
  voiceMode,              \* "local" | "online"
  voiceOfflineReady,      \* voice-zh-offline bundle ready on disk
  voiceOnlineReady,       \* hasApiKey \/ custom non-default baseUrl
  voicePref,              \* state.voice.enabled stored preference
  spaceCursorOn,          \* state.cursor.spaceCursorEnabled
  appearanceOn,           \* state.appearance.enabled
  floatingOn,             \* state.appearance.floating
  directPadOn,            \* state.appearance.trackpadDirectEnabled
  wallpaperSet            \* state.appearance.wallpaperId # ""

vars == <<
  runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
  uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
  lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
  enSwipeActive, swipePref, ctcPref,
  voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
  appearanceOn, floatingOn, directPadOn, wallpaperSet
>>

\* --- Observable System & UI Predicates (as seen by concurrent 350ms get_state() polls) ---

ObservedDeployed ==
  IF Mutation = "torn-mid-deploy" THEN buildYamlOnDisk
  ELSE (~uncommittedCoreDeploy /\ buildYamlOnDisk)

coreReady ==
  runtimeInstalled /\ (activeRepo # "none") /\ ObservedDeployed

CoreLexiconActive == coreReady /\ lexiconEnabled

UiBootstrapCardMounted == ~coreReady
UiSchemaShowsDisabledPill == coreReady /\ ~lexiconEnabled

CanEnableSwipe == CoreLexiconActive \/ enSwipeActive

SwipeEffective == swipePref /\ CanEnableSwipe

VoiceReady ==
  IF voiceMode = "local" THEN voiceOfflineReady ELSE voiceOnlineReady

CanonicalVoiceEffective == VoiceReady /\ voicePref

\* --- Per-Surface UI & Backend Gate Projections (with Fault Injection) ---

UiLexiconAssetsUnlocked ==
  IF Mutation = "moegirl-preinit" THEN TRUE
  ELSE IF Mutation = "lock-after-init-off" THEN (coreReady /\ lexiconEnabled)
  ELSE coreReady

RpcLexiconAssetsAllowed ==
  IF Mutation \in {"moegirl-preinit", "rpc-addon-preinit"} THEN TRUE
  ELSE coreReady

UiEnSwipeLexiconUnlocked ==
  IF Mutation = "deadlock-en-lexicon" THEN SwipeEffective
  ELSE TRUE

QamSwipeUnlockable == CanEnableSwipe
SettingsSwipeUnlockable == CanEnableSwipe
TunerSwipeCanEnable == CanEnableSwipe

UiCtcUnlocked ==
  IF Mutation = "ctc-without-pinyin" THEN TRUE
  ELSE (CoreLexiconActive /\ SwipeEffective)

RpcCtcAllowed ==
  IF Mutation = "ctc-without-pinyin" THEN TRUE
  ELSE (CoreLexiconActive /\ SwipeEffective)

CtcEffective ==
  IF Mutation = "ctc-without-pinyin" THEN ctcPref
  ELSE (ctcPref /\ CoreLexiconActive /\ SwipeEffective)

QamVoiceUnlockable == VoiceReady

SettingsVoiceUnlockable ==
  IF Mutation = "voice-phantom-on" THEN TRUE
  ELSE VoiceReady

TunerVoiceCanEnable ==
  IF Mutation = "tuner-voice-bypass" THEN TRUE
  ELSE VoiceReady

QamVoiceShownOn == CanonicalVoiceEffective

SettingsVoiceShownOn ==
  IF Mutation = "voice-phantom-on" THEN voicePref
  ELSE CanonicalVoiceEffective

ControllerVoiceHooksAttached ==
  IF Mutation = "voice-phantom-on" THEN voicePref
  ELSE CanonicalVoiceEffective

\* --- Whole-Block Subtree Lock Projections ---

SwipeSubOptionsBlockLocked == ~SwipeEffective

VoiceTriggerBlockLocked == ~SettingsVoiceShownOn
VoiceWaveBlockLocked == ~SettingsVoiceShownOn

AppearanceSlidersLocked == ~appearanceOn
AppearanceThemeCardsLocked ==
  IF Mutation = "half-locked-appearance" THEN FALSE
  ELSE ~appearanceOn

FloatingGroupLocked == (~appearanceOn) \/ (~floatingOn)
DirectPadGroupLocked == (~appearanceOn) \/ (~directPadOn)
WallpaperGroupLocked == (~appearanceOn) \/ (~wallpaperSet)

\* --- Initial State (Fresh Uninitialized Install) ---

Init ==
  /\ runtimeInstalled = FALSE
  /\ activeRepo = "none"
  /\ buildYamlOnDisk = FALSE
  /\ deployPhase = "idle"
  /\ pendingRepo = "none"
  /\ uncommittedCoreDeploy = FALSE
  /\ wasAlreadyConfigured = FALSE
  /\ lastEnableCommit = FALSE
  /\ lexiconEnabled = FALSE
  /\ mandarinSwipeCache = FALSE
  /\ addonActive = FALSE
  /\ phraseCount = 0
  /\ enSwipeActive = FALSE
  /\ swipePref = FALSE
  /\ ctcPref = FALSE
  /\ voiceMode = "local"
  /\ voiceOfflineReady = FALSE
  /\ voiceOnlineReady = FALSE
  /\ voicePref = TRUE
  /\ spaceCursorOn = TRUE
  /\ appearanceOn = TRUE
  /\ floatingOn = FALSE
  /\ directPadOn = TRUE
  /\ wallpaperSet = FALSE

\* Single-flight mutation lock (models host.lock() + kbApp.runAction busy guard;
\* read-only 350ms UI polls inspect every intermediate state while deployPhase # "idle")
Quiescent == deployPhase = "idle"

\* --- Multi-Step Async Enable/Deploy Transitions ("一键下载并启用" / "下载并启用" / "切换启用") ---

BeginEnableDeploy(target) ==
  /\ Quiescent
  /\ ( (~coreReady /\ target = "rime_ice")
       \/ (UiLexiconAssetsUnlocked /\ RpcLexiconAssetsAllowed /\ target \in {"rime_ice", "rime_wanxiang"}) )
  /\ LET wasReady == coreReady
         hadRepo == (activeRepo # "none")
     IN /\ runtimeInstalled' = TRUE
        /\ deployPhase' = "compiling"
        /\ pendingRepo' = target
        /\ uncommittedCoreDeploy' = (~wasReady)
        /\ wasAlreadyConfigured' = hadRepo
        /\ lastEnableCommit' = FALSE
        \* Fault injection "torn-mid-deploy": reproduces legacy premature save_state({"activeRepoId": target}) before rime_deployer
        /\ activeRepo' = (IF Mutation = "torn-mid-deploy" THEN target ELSE activeRepo)
  /\ UNCHANGED <<
       buildYamlOnDisk, lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

\* Models rime_deployer emitting rime-user/build/default.yaml ~1s into a 12s table compilation
DeployEmitEarlyDefaultYaml ==
  /\ deployPhase = "compiling"
  /\ deployPhase' = "early_yaml"
  /\ buildYamlOnDisk' = TRUE
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, pendingRepo, uncommittedCoreDeploy,
       wasAlreadyConfigured, lastEnableCommit, lexiconEnabled, mandarinSwipeCache,
       addonActive, phraseCount, enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

\* Atomic post-deploy commit + reconcile_ibus
CommitEnableDeploy ==
  /\ deployPhase = "early_yaml"
  /\ pendingRepo # "none"
  /\ LET nextLex ==
           IF Mutation = "install-activate-stays-disabled" /\ wasAlreadyConfigured
           THEN lexiconEnabled
           ELSE TRUE
         nextCoreActive == runtimeInstalled /\ nextLex
         nextSwipeEff == swipePref /\ (nextCoreActive \/ enSwipeActive)
     IN /\ activeRepo' = pendingRepo
        /\ buildYamlOnDisk' = TRUE
        /\ deployPhase' = "idle"
        /\ pendingRepo' = "none"
        /\ uncommittedCoreDeploy' = FALSE
        /\ wasAlreadyConfigured' = FALSE
        /\ lastEnableCommit' = TRUE
        /\ lexiconEnabled' = nextLex
        /\ mandarinSwipeCache' = (nextCoreActive /\ nextSwipeEff)
  /\ UNCHANGED <<
       runtimeInstalled, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

\* Transactional rollback when rime_deployer or check_reconcile_ibus fails mid-flight
AbortEnableDeploy ==
  /\ deployPhase \in {"compiling", "early_yaml"}
  /\ ~wasAlreadyConfigured
  /\ activeRepo' = "none"
  /\ buildYamlOnDisk' = FALSE
  /\ deployPhase' = "idle"
  /\ pendingRepo' = "none"
  /\ uncommittedCoreDeploy' = FALSE
  /\ wasAlreadyConfigured' = FALSE
  /\ lastEnableCommit' = FALSE
  /\ UNCHANGED <<
       runtimeInstalled, lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

\* --- Lexicon & Schema Management Transitions ---

ToggleCoreLexicon ==
  /\ Quiescent
  /\ coreReady
  /\ LET nextLex == ~lexiconEnabled
         keepSwipe ==
           IF ~nextLex /\ ~enSwipeActive THEN
             (IF Mutation = "stale-swipe-pref-on-dep-delete" THEN swipePref ELSE FALSE)
           ELSE swipePref
         nextCache ==
           IF ~nextLex THEN
             (IF Mutation = "leak-swipe-cache-on-dep-delete" /\ enSwipeActive /\ swipePref
              THEN mandarinSwipeCache
              ELSE FALSE)
           ELSE keepSwipe
     IN /\ lexiconEnabled' = nextLex
        /\ swipePref' = keepSwipe
        /\ mandarinSwipeCache' = nextCache
        /\ lastEnableCommit' = FALSE
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, addonActive, phraseCount,
       enSwipeActive, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

\* Programmatic offline schema pre-selection (activate_repo(repo_id, enabled=False))
OfflinePreSwitchSchema ==
  /\ Quiescent
  /\ UiLexiconAssetsUnlocked
  /\ RpcLexiconAssetsAllowed
  /\ coreReady
  /\ ~lexiconEnabled
  /\ activeRepo' = (IF activeRepo = "rime_ice" THEN "rime_wanxiang" ELSE "rime_ice")
  /\ lastEnableCommit' = FALSE
  /\ UNCHANGED <<
       runtimeInstalled, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lexiconEnabled, mandarinSwipeCache,
       addonActive, phraseCount, enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

\* Uninstall ONLY the primary schema repository while keeping librime runtime installed!
UninstallPrimarySchema ==
  /\ Quiescent
  /\ activeRepo # "none"
  /\ LET keepSwipe ==
           IF enSwipeActive THEN swipePref
           ELSE (IF Mutation = "stale-swipe-pref-on-dep-delete" THEN swipePref ELSE FALSE)
         nextCache ==
           IF Mutation = "leak-swipe-cache-on-dep-delete" THEN mandarinSwipeCache ELSE FALSE
     IN /\ activeRepo' = "none"
        /\ buildYamlOnDisk' = FALSE
        /\ lexiconEnabled' = FALSE
        /\ ctcPref' = FALSE
        /\ swipePref' = keepSwipe
        /\ mandarinSwipeCache' = nextCache
        /\ lastEnableCommit' = FALSE
  /\ UNCHANGED <<
       runtimeInstalled, deployPhase, pendingRepo, uncommittedCoreDeploy,
       wasAlreadyConfigured, addonActive, phraseCount, enSwipeActive,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

RemoveCoreRuntime ==
  /\ Quiescent
  /\ (runtimeInstalled \/ activeRepo # "none")
  /\ LET keepSwipe ==
           IF enSwipeActive THEN swipePref
           ELSE (IF Mutation = "stale-swipe-pref-on-dep-delete" THEN swipePref ELSE FALSE)
     IN /\ runtimeInstalled' = FALSE
        /\ activeRepo' = "none"
        /\ buildYamlOnDisk' = FALSE
        /\ lexiconEnabled' = FALSE
        /\ addonActive' = FALSE
        /\ phraseCount' = 0
        /\ ctcPref' = FALSE
        /\ swipePref' = keepSwipe
        /\ mandarinSwipeCache' = FALSE
        /\ lastEnableCommit' = FALSE
  /\ UNCHANGED <<
       deployPhase, pendingRepo, uncommittedCoreDeploy, wasAlreadyConfigured,
       enSwipeActive,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleDictAddon ==
  /\ Quiescent
  /\ UiLexiconAssetsUnlocked
  /\ RpcLexiconAssetsAllowed
  /\ addonActive' = ~addonActive
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

SaveOrClearCustomPhrase ==
  /\ Quiescent
  /\ UiLexiconAssetsUnlocked
  /\ RpcLexiconAssetsAllowed
  /\ phraseCount' = 1 - phraseCount
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, addonActive,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

\* --- Swipe, English Swipe Bundle & CTC Transitions ---

ToggleEnglishSwipeLexicon ==
  /\ Quiescent
  /\ UiEnSwipeLexiconUnlocked
  /\ LET nextEn == ~enSwipeActive
         keepSwipe ==
           IF ~nextEn /\ ~CoreLexiconActive THEN
             (IF Mutation = "stale-swipe-pref-on-dep-delete" THEN swipePref ELSE FALSE)
           ELSE swipePref
     IN /\ enSwipeActive' = nextEn
        /\ swipePref' = keepSwipe
        /\ mandarinSwipeCache' = (CoreLexiconActive /\ keepSwipe)
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, addonActive, phraseCount, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleSwipeInput ==
  /\ Quiescent
  /\ (QamSwipeUnlockable \/ SettingsSwipeUnlockable \/ TunerSwipeCanEnable \/ swipePref)
  /\ LET canTurnOn == (QamSwipeUnlockable \/ SettingsSwipeUnlockable \/ TunerSwipeCanEnable)
         nextSwipe == IF swipePref THEN FALSE ELSE canTurnOn
         nextCache ==
           IF ~nextSwipe THEN
             (IF Mutation = "leak-swipe-cache-on-off" THEN mandarinSwipeCache ELSE FALSE)
           ELSE (CoreLexiconActive /\ nextSwipe)
     IN /\ swipePref' = nextSwipe
        /\ mandarinSwipeCache' = nextCache
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, addonActive, phraseCount, enSwipeActive, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleCtcEncoder ==
  /\ Quiescent
  /\ UiCtcUnlocked
  /\ RpcCtcAllowed
  /\ ctcPref' = ~ctcPref
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

\* --- Voice, Cursor & Appearance Transitions ---

SwitchVoiceMode ==
  /\ Quiescent
  /\ voiceMode' = (IF voiceMode = "local" THEN "online" ELSE "local")
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleOfflineVoiceBundle ==
  /\ Quiescent
  /\ voiceOfflineReady' = ~voiceOfflineReady
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleOnlineVoiceCredentials ==
  /\ Quiescent
  /\ voiceOnlineReady' = ~voiceOnlineReady
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleVoiceMaster ==
  /\ Quiescent
  /\ (QamVoiceUnlockable \/ SettingsVoiceUnlockable \/ TunerVoiceCanEnable \/ voicePref)
  /\ LET canTurnOn == (QamVoiceUnlockable \/ SettingsVoiceUnlockable \/ TunerVoiceCanEnable)
     IN voicePref' = (IF voicePref THEN FALSE ELSE canTurnOn)
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleSpaceCursor ==
  /\ Quiescent
  /\ spaceCursorOn' = ~spaceCursorOn
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleAppearanceMaster ==
  /\ Quiescent
  /\ appearanceOn' = ~appearanceOn
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       floatingOn, directPadOn, wallpaperSet
     >>

ToggleFloatingMode ==
  /\ Quiescent
  /\ appearanceOn
  /\ floatingOn' = ~floatingOn
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, directPadOn, wallpaperSet
     >>

ToggleDirectTrackpad ==
  /\ Quiescent
  /\ appearanceOn
  /\ directPadOn' = ~directPadOn
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, wallpaperSet
     >>

ToggleWallpaperSelection ==
  /\ Quiescent
  /\ appearanceOn
  /\ wallpaperSet' = ~wallpaperSet
  /\ UNCHANGED <<
       runtimeInstalled, activeRepo, buildYamlOnDisk, deployPhase, pendingRepo,
       uncommittedCoreDeploy, wasAlreadyConfigured, lastEnableCommit,
       lexiconEnabled, mandarinSwipeCache, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn
     >>

Idle == UNCHANGED vars

FullOnly == ChartScope = "full"

Next ==
  \/ BeginEnableDeploy("rime_ice")
  \/ BeginEnableDeploy("rime_wanxiang")
  \/ DeployEmitEarlyDefaultYaml
  \/ CommitEnableDeploy
  \/ AbortEnableDeploy
  \/ ToggleCoreLexicon
  \/ OfflinePreSwitchSchema
  \/ UninstallPrimarySchema
  \/ RemoveCoreRuntime
  \/ ToggleEnglishSwipeLexicon
  \/ ToggleSwipeInput
  \/ ToggleCtcEncoder
  \/ ToggleOfflineVoiceBundle
  \/ ToggleVoiceMaster
  \/ (FullOnly /\ (
       \/ ToggleDictAddon
       \/ SaveOrClearCustomPhrase
       \/ SwitchVoiceMode
       \/ ToggleOnlineVoiceCredentials
       \/ ToggleSpaceCursor
       \/ ToggleAppearanceMaster
       \/ ToggleFloatingMode
       \/ ToggleDirectTrackpad
       \/ ToggleWallpaperSelection))
  \/ Idle

\* --- Safety, Transaction Isolation, Cache Reclamation & UI-Outcome Invariants ---

NoPreInitLexiconAssets ==
  (~coreReady /\ ~runtimeInstalled) =>
    /\ activeRepo = "none"
    /\ ~addonActive
    /\ phraseCount = 0
    /\ ~UiLexiconAssetsUnlocked
    /\ ~RpcLexiconAssetsAllowed

PostInitOfflineSchemaSwitchable ==
  coreReady =>
    /\ UiLexiconAssetsUnlocked
    /\ RpcLexiconAssetsAllowed
    /\ activeRepo \in {"rime_ice", "rime_wanxiang"}

NoEnglishSwipeDeadlock ==
  UiEnSwipeLexiconUnlocked

CtcRequiresPinyinSwipe ==
  /\ (UiCtcUnlocked => (CoreLexiconActive /\ SwipeEffective))
  /\ (RpcCtcAllowed => (CoreLexiconActive /\ SwipeEffective))
  /\ (CtcEffective => (CoreLexiconActive /\ SwipeEffective))

NoPhantomActiveFeature ==
  /\ (CoreLexiconActive => coreReady)
  /\ (SwipeEffective => CanEnableSwipe)
  /\ (~coreReady => (~UiLexiconAssetsUnlocked \/ Mutation = "moegirl-preinit"))
  /\ (SettingsVoiceShownOn => VoiceReady)
  /\ (ControllerVoiceHooksAttached => VoiceReady)
  /\ (QamVoiceShownOn => VoiceReady)

AllSurfacesAgreeOnGates ==
  /\ QamSwipeUnlockable = SettingsSwipeUnlockable
  /\ SettingsSwipeUnlockable = TunerSwipeCanEnable
  /\ QamVoiceUnlockable = SettingsVoiceUnlockable
  /\ SettingsVoiceUnlockable = TunerVoiceCanEnable
  /\ QamVoiceShownOn = SettingsVoiceShownOn
  /\ SettingsVoiceShownOn = ControllerVoiceHooksAttached
  /\ UiLexiconAssetsUnlocked = RpcLexiconAssetsAllowed
  /\ UiCtcUnlocked = RpcCtcAllowed

WholeBlockHierarchyCoherence ==
  /\ (~appearanceOn =>
        /\ AppearanceSlidersLocked
        /\ AppearanceThemeCardsLocked
        /\ FloatingGroupLocked
        /\ DirectPadGroupLocked
        /\ WallpaperGroupLocked)
  /\ ((appearanceOn /\ ~floatingOn) => FloatingGroupLocked)
  /\ ((appearanceOn /\ ~directPadOn) => DirectPadGroupLocked)
  /\ ((appearanceOn /\ ~wallpaperSet) => WallpaperGroupLocked)
  /\ (~SwipeEffective => SwipeSubOptionsBlockLocked)
  /\ (~SettingsVoiceShownOn => (VoiceTriggerBlockLocked /\ VoiceWaveBlockLocked))

\* [NEW I8] Snapshot isolation during multi-step async Rime deployment:
\* While an uninitialized core deployment is compiling (even after rime_deployer writes build/default.yaml early),
\* get_state() MUST NEVER prematurely flip coreReady, unmount the bootstrap progress card, or flash "已停用".
NoTornMidDeployVisibility ==
  uncommittedCoreDeploy =>
    /\ ~coreReady
    /\ UiBootstrapCardMounted
    /\ ~UiSchemaShowsDisabledPill

\* [NEW I9] Button-intent postcondition fidelity:
\* Every Enable-verb commit ("一键下载并启用", "下载并启用", "切换启用") MUST establish CoreLexiconActive = TRUE
\* ("当前启用"), never landing in "已停用".
EnableActionEstablishesActive ==
  lastEnableCommit =>
    /\ coreReady
    /\ lexiconEnabled
    /\ CoreLexiconActive
    /\ ~UiSchemaShowsDisabledPill

\* [NEW I10] Zero-waste Mandarin swipe cache (~50 MB) lifecycle:
\* Compiled Mandarin PTrie & embedded EN index exist iff Chinese Rime AND Swipe Input are both active.
\* Turning Swipe off OR disabling/deleting its Rime dependency MUST immediately reclaim the 50 MB cache.
SwipeCacheMatchesActiveNeed ==
  Quiescent => (mandarinSwipeCache <=> (CoreLexiconActive /\ SwipeEffective))

\* [NEW I11] Dependency removal resets stored swipeEnabled preference:
\* Whenever all swipe-capable lexicon dependencies are disabled or deleted (~CanEnableSwipe),
\* stored swipePref MUST reset to FALSE so re-installing/re-enabling a lexicon lands cleanly in the OFF state.
NoDormantSwipeOnDependencyRestore ==
  ~CanEnableSwipe => ~swipePref

====
