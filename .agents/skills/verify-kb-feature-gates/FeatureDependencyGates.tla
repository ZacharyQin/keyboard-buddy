---- MODULE FeatureDependencyGates ----
EXTENDS Naturals

CONSTANTS Mutation, ChartScope

VARIABLES
  coreReady,          \* runtime.installed /\ activeRepoId # null /\ deployed
  activeSchema,       \* "none" | "rime_ice" | "rime_wanxiang"
  lexiconEnabled,     \* state.enabled (master Lexicon switch)
  addonActive,        \* "moegirl" \in enabledAddons
  phraseCount,        \* 0..1 custom_phrase.txt entries
  enSwipeActive,      \* swipe-en-lexicon installed /\ enabled
  swipePref,          \* state.swipe.enabled stored preference
  ctcPref,            \* swipe-ctc-encoder installed /\ enabled preference
  voiceMode,          \* "local" | "online"
  voiceOfflineReady,  \* voice-zh-offline bundle ready on disk
  voiceOnlineReady,   \* hasApiKey \/ custom non-default baseUrl
  voicePref,          \* state.voice.enabled stored preference
  spaceCursorOn,      \* state.cursor.spaceCursorEnabled
  appearanceOn,       \* state.appearance.enabled
  floatingOn,         \* state.appearance.floating
  directPadOn,        \* state.appearance.trackpadDirectEnabled
  wallpaperSet        \* state.appearance.wallpaperId # ""

vars == <<
  coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
  enSwipeActive, swipePref, ctcPref,
  voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
  appearanceOn, floatingOn, directPadOn, wallpaperSet
>>

\* --- Canonical System State-Machine Predicates ---

CoreLexiconActive == coreReady /\ lexiconEnabled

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
  /\ coreReady = FALSE
  /\ activeSchema = "none"
  /\ lexiconEnabled = FALSE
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

\* --- State Transitions ---

BootstrapCoreEngine ==
  /\ ~coreReady
  /\ coreReady' = TRUE
  /\ activeSchema' = "rime_ice"
  /\ lexiconEnabled' = TRUE
  /\ UNCHANGED <<
       addonActive, phraseCount, enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleCoreLexicon ==
  /\ coreReady
  /\ LET nextLex == ~lexiconEnabled
         keepSwipe == IF ~nextLex /\ ~enSwipeActive THEN FALSE ELSE swipePref
     IN /\ lexiconEnabled' = nextLex
        /\ swipePref' = keepSwipe
  /\ UNCHANGED <<
       coreReady, activeSchema, addonActive, phraseCount,
       enSwipeActive, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

\* Switch primary Pinyin schema (allowed whenever coreReady = TRUE, even if lexiconEnabled = FALSE!)
SwitchPrimarySchema ==
  /\ UiLexiconAssetsUnlocked
  /\ RpcLexiconAssetsAllowed
  /\ coreReady
  /\ activeSchema' = (IF activeSchema = "rime_ice" THEN "rime_wanxiang" ELSE "rime_ice")
  /\ UNCHANGED <<
       coreReady, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleDictAddon ==
  /\ UiLexiconAssetsUnlocked
  /\ RpcLexiconAssetsAllowed
  /\ addonActive' = ~addonActive
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

SaveOrClearCustomPhrase ==
  /\ UiLexiconAssetsUnlocked
  /\ RpcLexiconAssetsAllowed
  /\ phraseCount' = 1 - phraseCount
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

RemoveCoreRuntime ==
  /\ coreReady
  /\ coreReady' = FALSE
  /\ activeSchema' = "none"
  /\ lexiconEnabled' = FALSE
  /\ addonActive' = FALSE
  /\ phraseCount' = 0
  /\ swipePref' = (IF enSwipeActive THEN swipePref ELSE FALSE)
  /\ UNCHANGED <<
       enSwipeActive, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleEnglishSwipeLexicon ==
  /\ UiEnSwipeLexiconUnlocked
  /\ LET nextEn == ~enSwipeActive
         keepSwipe == IF ~nextEn /\ ~(coreReady /\ lexiconEnabled) THEN FALSE ELSE swipePref
     IN /\ enSwipeActive' = nextEn
        /\ swipePref' = keepSwipe
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleSwipeInput ==
  /\ (QamSwipeUnlockable \/ SettingsSwipeUnlockable \/ TunerSwipeCanEnable \/ swipePref)
  /\ LET canTurnOn == (QamSwipeUnlockable \/ SettingsSwipeUnlockable \/ TunerSwipeCanEnable)
     IN swipePref' = (IF swipePref THEN FALSE ELSE canTurnOn)
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleCtcEncoder ==
  /\ UiCtcUnlocked
  /\ RpcCtcAllowed
  /\ ctcPref' = ~ctcPref
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, swipePref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

SwitchVoiceMode ==
  /\ voiceMode' = (IF voiceMode = "local" THEN "online" ELSE "local")
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleOfflineVoiceBundle ==
  /\ voiceOfflineReady' = ~voiceOfflineReady
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleOnlineVoiceCredentials ==
  /\ voiceOnlineReady' = ~voiceOnlineReady
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleVoiceMaster ==
  /\ (QamVoiceUnlockable \/ SettingsVoiceUnlockable \/ TunerVoiceCanEnable \/ voicePref)
  /\ LET canTurnOn == (QamVoiceUnlockable \/ SettingsVoiceUnlockable \/ TunerVoiceCanEnable)
     IN voicePref' = (IF voicePref THEN FALSE ELSE canTurnOn)
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleSpaceCursor ==
  /\ spaceCursorOn' = ~spaceCursorOn
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref,
       appearanceOn, floatingOn, directPadOn, wallpaperSet
     >>

ToggleAppearanceMaster ==
  /\ appearanceOn' = ~appearanceOn
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       floatingOn, directPadOn, wallpaperSet
     >>

ToggleFloatingMode ==
  /\ appearanceOn
  /\ floatingOn' = ~floatingOn
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, directPadOn, wallpaperSet
     >>

ToggleDirectTrackpad ==
  /\ appearanceOn
  /\ directPadOn' = ~directPadOn
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, wallpaperSet
     >>

ToggleWallpaperSelection ==
  /\ appearanceOn
  /\ wallpaperSet' = ~wallpaperSet
  /\ UNCHANGED <<
       coreReady, activeSchema, lexiconEnabled, addonActive, phraseCount,
       enSwipeActive, swipePref, ctcPref,
       voiceMode, voiceOfflineReady, voiceOnlineReady, voicePref, spaceCursorOn,
       appearanceOn, floatingOn, directPadOn
     >>

Idle == UNCHANGED vars

FullOnly == ChartScope = "full"

Next ==
  \/ BootstrapCoreEngine
  \/ ToggleCoreLexicon
  \/ SwitchPrimarySchema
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

\* --- Safety & UI-System Alignment Invariants ---

NoPreInitLexiconAssets ==
  ~coreReady =>
    /\ activeSchema = "none"
    /\ ~addonActive
    /\ phraseCount = 0
    /\ ~UiLexiconAssetsUnlocked
    /\ ~RpcLexiconAssetsAllowed

PostInitOfflineSchemaSwitchable ==
  coreReady =>
    /\ UiLexiconAssetsUnlocked
    /\ RpcLexiconAssetsAllowed
    /\ activeSchema \in {"rime_ice", "rime_wanxiang"}

NoEnglishSwipeDeadlock ==
  UiEnSwipeLexiconUnlocked

CtcRequiresPinyinSwipe ==
  /\ (UiCtcUnlocked => (CoreLexiconActive /\ SwipeEffective))
  /\ (RpcCtcAllowed => (CoreLexiconActive /\ SwipeEffective))
  /\ (CtcEffective => (CoreLexiconActive /\ SwipeEffective))

NoPhantomActiveFeature ==
  /\ (CoreLexiconActive => coreReady)
  /\ (SwipeEffective => CanEnableSwipe)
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

====
